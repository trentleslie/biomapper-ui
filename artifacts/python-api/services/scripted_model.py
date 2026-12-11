"""The harness's stand-in model: a ``FunctionModel`` that drives the real review tools.

Selectable only while the harness-only variable ``BIOMAPPER_REVIEW_SCRIPTED_PLAN`` names a plan
file (see :mod:`services.assistant_providers`). It never calls a provider.

For each listed item, in the listed order and at a fixed pace, it calls the real tools through the
same hook as any model: ``list_review_items`` once, then ``get_review_item`` per item,
``get_candidates`` for a row whose candidates were stored, and ``record_suggestion``. Its pick and
reason are derived from the evidence it read, and every reason states only what that evidence
shows:

* a link whose two sides are the same node and whose rows carry the same name: ``same``;
  otherwise ``cannot_tell``;
* a row with a stored candidate named like the label (case and a trailing plural ``s``
  ignored): that candidate; otherwise ``none``.

The plan file may override the pick on a fixed set of items, by example and impact position::

    {"paceSeconds": 0.5,
     "overrides": {"invented_small": [
        {"position": 1, "kind": "link", "label": "Creatinine | Creatinine",
         "choice": "different", "reason": "..."}]}}

An override applies only when the listed item's cohorts start with the example key and its
position, kind and label all match. The plan lives outside the repository with the answer key.
"""
from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

from pydantic_ai import ModelResponse, TextPart, ToolCallPart
from pydantic_ai.exceptions import ModelHTTPError
from pydantic_ai.messages import ModelMessage, ModelRequest, ToolReturnPart, UserPromptPart
from pydantic_ai.models.function import AgentInfo, FunctionModel

from services.review_server import JOB_MARKER, LISTED_MARKER

DEFAULT_PACE_S = 0.5
# key_mode "provider_error": the stand-in provider fails after this many items have a suggestion.
PROVIDER_ERROR_AFTER = 3


def load_plan(path: str | Path) -> dict[str, Any]:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def _as_data(content: Any) -> Any:
    if isinstance(content, str):
        try:
            return json.loads(content)
        except ValueError:
            return content
    return content


def _norm(text: str) -> str:
    t = text.strip().casefold()
    return t[:-1] if t.endswith("s") else t


def _latest_prompt(messages: list[ModelMessage]) -> tuple[int, str]:
    for i in range(len(messages) - 1, -1, -1):
        m = messages[i]
        if isinstance(m, ModelRequest):
            for p in m.parts:
                if isinstance(p, UserPromptPart) and isinstance(p.content, str) \
                        and LISTED_MARKER in p.content:
                    return i, p.content
    raise ValueError("no listed items in the prompt")


def _parse_prompt(prompt: str) -> tuple[str, list[dict[str, Any]]]:
    job_id, listed = "", []
    for line in prompt.splitlines():
        if line.startswith(JOB_MARKER):
            job_id = line[len(JOB_MARKER):].strip()
        elif line.startswith(LISTED_MARKER):
            listed = json.loads(line[len(LISTED_MARKER):])
    return job_id, listed


def _override(plan: dict[str, Any], item: dict[str, Any]) -> dict[str, Any] | None:
    for example, entries in (plan.get("overrides") or {}).items():
        if not any(str(c).startswith(example) for c in item.get("cohorts") or []):
            continue
        for e in entries:
            if (e.get("position") == item["position"] and e.get("kind") == item["kind"]
                    and e.get("label") == item["label"]):
                return e
    return None


def truthful_pick(item: dict[str, Any], detail: Any, cands: Any) -> tuple[str, str]:
    """The evidence-based pick and a reason that states only what the evidence shows."""
    if item["kind"] == "link":
        link = (detail or {}).get("link") if isinstance(detail, dict) else None
        if not link:
            return "cannot_tell", "The link's evidence could not be read."
        a, b = link.get("a") or {}, link.get("b") or {}
        names = [{_norm(str(r.get("name") or "")) for r in (s.get("rows") or [])} for s in (a, b)]
        if a.get("node") and a.get("node") == b.get("node"):
            name = a.get("node_name") or "unnamed"
            if names[0] and names[0] == names[1]:
                return "same", (f"Both sides resolve to the same node {a['node']} ({name}) and "
                                "the rows carry the same name.")
            return "cannot_tell", (f"Both sides resolve to the same node {a['node']} ({name}), "
                                   "but the rows carry different names, so the shared node may "
                                   "be a broad class.")
        return "cannot_tell", (f"The sides resolve to different nodes ({a.get('node')} and "
                               f"{b.get('node')}); the evidence does not settle whether they "
                               "measure the same thing.")
    label = item["label"]
    candidates = []
    if isinstance(cands, dict) and cands.get("results"):
        candidates = cands["results"][0].get("candidates") or []
    for c in candidates:
        if _norm(str(c.get("name") or "")) == _norm(label):
            return str(c["curie"]), (f"The stored candidate {c['curie']} is named "
                                     f"'{c.get('name')}', which matches '{label}'.")
    if candidates:
        return "none", (f"None of the {len(candidates)} stored candidates is named '{label}'.")
    return "none", "No stored candidates could be read for this item."


def scripted_model(plan: dict[str, Any], key_mode: str = "ok") -> FunctionModel:
    """``key_mode`` (from :func:`services.assistant_providers.scripted_key_mode`, never the key):
    ``reject`` fails the first request as a provider rejecting the key (HTTP 401);
    ``provider_error`` fails with HTTP 500 once :data:`PROVIDER_ERROR_AFTER` items have a
    suggestion. Both raise the same exception a real provider client raises, so the run takes the
    same error path (fixed message, ``error`` event, ``done`` with reason ``error``)."""
    pace = float(plan.get("paceSeconds", DEFAULT_PACE_S))

    async def step(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        await asyncio.sleep(pace)
        if key_mode == "reject":
            raise ModelHTTPError(status_code=401, model_name="scripted-v1",
                                 body={"error": {"message": "Invalid API key."}})
        start, prompt = _latest_prompt(messages)
        job_id, listed = _parse_prompt(prompt)
        called: set[str] = set()
        returns: dict[str, Any] = {}
        for m in messages[start:]:
            for p in getattr(m, "parts", []):
                if isinstance(p, ToolCallPart):
                    called.add(p.tool_call_id)
                elif isinstance(p, ToolReturnPart):
                    returns[p.tool_call_id] = _as_data(p.content)
        if "list" not in called:
            return ModelResponse(parts=[ToolCallPart(
                "list_review_items", {"job_id": job_id, "limit": 50}, tool_call_id="list")])
        done = 0
        for i, item in enumerate(listed):
            g, c, r = f"g{i}", f"c{i}", f"r{i}"
            if g not in called:
                return ModelResponse(parts=[ToolCallPart(
                    "get_review_item", {"ref": item["ref"]}, tool_call_id=g)])
            if item["kind"] == "row" and item.get("evidence") == "present" and c not in called:
                return ModelResponse(parts=[ToolCallPart(
                    "get_candidates", {"refs": [item["ref"]], "n": 10}, tool_call_id=c)])
            if r not in called:
                if key_mode == "provider_error" and done >= PROVIDER_ERROR_AFTER:
                    raise ModelHTTPError(status_code=500, model_name="scripted-v1",
                                         body={"error": {"message": "Internal server error."}})
                o = _override(plan, item)
                if o is not None:
                    choice, reason = str(o["choice"]), str(o["reason"])
                else:
                    choice, reason = truthful_pick(item, returns.get(g), returns.get(c))
                return ModelResponse(parts=[ToolCallPart(
                    "record_suggestion", {"ref": item["ref"], "choice": choice,
                                          "rationale": reason}, tool_call_id=r)])
            ret = returns.get(r)
            if isinstance(ret, dict) and ret.get("suggestion_id"):
                done += 1
        return ModelResponse(parts=[TextPart(
            f"Scripted review finished: {done} of {len(listed)} listed items have a suggestion.")])

    return FunctionModel(step, model_name="scripted-v1")
