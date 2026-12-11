"""What the app keeps about review items (design 8.3): suggestion authorship and decisions, and
the ``review_items`` export table that carries both.

* **Suggestions** are the package's own: one file per suggestion beside its reference, with
  history (``biomapper.mcp.judgments``). The app adds authorship only (provider, model, user,
  time per ``suggestion_id``, table ``assistant_suggestions``). A suggestion is never shown as
  BioMapper's resolution or as the researcher's decision (M6).
* **Decisions** (table ``review_decisions``) are the researcher's, keyed by run, user and the
  package's reference: ``settled`` (with the answer taken), ``send_to_expert`` or ``left``; a
  note; whether the answer matches the suggestion current at the time, and that suggestion's id.
  A decision is a record only: it changes no identifier, no link and no flag (M13). Nothing in
  this module writes to the run's files, the package's store or ``harmonize_flags``.
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi.concurrency import run_in_threadpool

from biomapper.mcp.judgments import NONE_CHOICE, SuggestionStore
from biomapper.mcp.references import RefStore

from services import harmonize_storage
from services.database import database
from services.review_server import ReviewToolError, call, review_client, run_root

STATUSES = ("settled", "send_to_expert", "left")
LINK_ANSWERS = ("same", "different", "cannot_tell")
MAX_NOTE = 2000
MAX_BULK = 500


class DecisionError(ValueError):
    """A decision the app refuses. The message is written for the end user."""


def run_folder(run: dict[str, Any]) -> Path:
    return run_root(harmonize_storage.runs_root(), run["upload_id"])


# ---------------------------------------------------------------------------
# Suggestions
# ---------------------------------------------------------------------------


def _store() -> SuggestionStore:
    return SuggestionStore(RefStore(harmonize_storage.jobs_home()))


def current_suggestions(items: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """``{item ref: current suggestion}`` for review items (package summaries, snake_case).

    A row item is looked up under its superseding reference first, like the package does.
    """
    store = _store()
    out: dict[str, dict[str, Any]] = {}
    for it in items:
        ref = it["ref"]
        if it["kind"] == "link":
            s = store.current_link(ref)
            if s is not None:
                out[ref] = {"suggestion_id": s.suggestion_id, "choice": s.choice,
                            "choice_source": "link", "rationale": s.rationale,
                            "recorded_utc": s.recorded_utc}
            continue
        for r in (it.get("superseding_ref"), ref):
            if not r:
                continue
            row = store.current(r)
            if row is not None:
                out[ref] = {"suggestion_id": row.suggestion_id, "choice": row.choice,
                            "choice_source": row.choice_source, "rationale": row.rationale,
                            "recorded_utc": row.recorded_utc}
                break
    return out


async def suggestions_json(job_id: str, items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The run's current suggestions with authorship, in the items' impact order."""
    current = await run_in_threadpool(current_suggestions, items)
    authors = await database.list_assistant_suggestions(job_id)
    out = []
    for it in items:
        s = current.get(it["ref"])
        if s is None:
            continue
        a = authors.get(s["suggestion_id"])
        out.append({
            "ref": it["ref"], "kind": it["kind"], "label": it.get("label") or "",
            "suggestionId": s["suggestion_id"], "choice": s["choice"],
            "choiceSource": s["choice_source"], "reason": s["rationale"],
            "recordedAt": s["recorded_utc"],
            "byAssistant": a is not None,
            "provider": a["provider"] if a else None, "model": a["model"] if a else None,
            "assistantRunId": a["assistant_run_id"] if a else None,
        })
    return out


# ---------------------------------------------------------------------------
# Candidates
# ---------------------------------------------------------------------------


async def stored_candidates(run: dict[str, Any], item: dict[str, Any]) -> dict[str, Any]:
    """A row item's stored candidates (at most 10), never a live request.

    ``status`` is the item's ``evidence`` (``present``, ``not_captured``, ...); candidates are
    read only when it is ``present``. A link item has none.
    """
    out = {"ref": item["ref"], "kind": item["kind"], "status": item.get("evidence"),
           "engineChoice": item.get("engine_choice"), "candidates": []}
    if item["kind"] != "row" or item.get("evidence") != "present":
        return out
    async with review_client(harmonize_storage.jobs_home(), run_folder(run)) as client:
        res = await call(client, "get_candidates", {"refs": [item["ref"]], "n": 10})
    first = (res.get("results") or [{}])[0]
    out["status"] = first.get("status") or out["status"]
    out["candidates"] = [
        {"curie": c.get("curie"), "name": c.get("name"), "score": c.get("score"),
         "categories": c.get("categories") or [], "synonyms": (c.get("synonyms") or [])[:5]}
        for c in first.get("candidates") or []]
    return out


# ---------------------------------------------------------------------------
# Decisions
# ---------------------------------------------------------------------------


def decision_json(d: dict[str, Any]) -> dict[str, Any]:
    return {"ref": d["item_ref"], "status": d["status"], "answer": d.get("answer"),
            "suggestionId": d.get("suggestion_id"),
            "matchesSuggestion": d.get("matches_suggestion"), "note": d.get("note") or "",
            "decidedAt": d["decided_at"]}


async def _allowed_row_answers(run: dict[str, Any], items: list[dict[str, Any]],
                               refs: list[str]) -> dict[str, set[str]]:
    by_ref = {i["ref"]: i for i in items}
    out: dict[str, set[str]] = {}
    need = [r for r in refs if by_ref[r]["kind"] == "row"]
    if not need:
        return out
    async with review_client(harmonize_storage.jobs_home(), run_folder(run)) as client:
        for r in need:
            it = by_ref[r]
            allowed = {NONE_CHOICE}
            if it.get("engine_choice"):
                allowed.add(it["engine_choice"])
            if it.get("evidence") == "present":
                try:
                    res = await call(client, "get_candidates", {"refs": [r], "n": 10})
                    for c in (res.get("results") or [{}])[0].get("candidates") or []:
                        if c.get("curie"):
                            allowed.add(c["curie"])
                except ReviewToolError:
                    pass
            out[r] = allowed
    return out


async def build_decisions(run: dict[str, Any], items: list[dict[str, Any]],
                          requested: list[dict[str, Any]], decided_at: str) -> list[dict[str, Any]]:
    """Validate requested decisions (``ref``, ``status``, ``answer``, ``note``) into rows.

    Raises:
        DecisionError: an unknown ref, status or answer, or a note over the limit.
    """
    by_ref = {i["ref"]: i for i in items}
    unknown = [d["ref"] for d in requested if d["ref"] not in by_ref]
    if unknown:
        raise DecisionError(f"Not review items of this run: {', '.join(unknown[:5])}")
    settled = [d["ref"] for d in requested if d["status"] == "settled"]
    allowed = await _allowed_row_answers(run, items, settled)
    current = await run_in_threadpool(current_suggestions, [by_ref[d["ref"]] for d in requested])
    rows = []
    for d in requested:
        ref, status, answer = d["ref"], d["status"], d.get("answer")
        note = d.get("note") or ""
        if status not in STATUSES:
            raise DecisionError(f"Unknown status '{status}'. Statuses: {', '.join(STATUSES)}.")
        if len(note) > MAX_NOTE:
            raise DecisionError(f"A note is at most {MAX_NOTE} characters.")
        kind = by_ref[ref]["kind"]
        if status == "settled":
            if not answer:
                raise DecisionError(f"A settled decision needs an answer ({ref}).")
            ok = answer in LINK_ANSWERS if kind == "link" else answer in allowed.get(ref, set())
            if not ok:
                raise DecisionError(
                    f"'{answer}' is not an answer for {ref}: a link takes same, different or "
                    "cannot_tell; a row takes a stored candidate, the engine's choice or 'none'.")
        elif answer:
            raise DecisionError(f"Only a settled decision takes an answer ({ref}).")
        s = current.get(ref)
        rows.append({
            "item_ref": ref, "status": status, "answer": answer if status == "settled" else None,
            "suggestion_id": s["suggestion_id"] if s else None,
            "matches_suggestion": (answer == s["choice"]) if (s and status == "settled") else None,
            "note": note, "decided_at": decided_at,
        })
    return rows


# ---------------------------------------------------------------------------
# Export table
# ---------------------------------------------------------------------------

REVIEW_ITEMS_COLUMNS = [
    "ref", "kind", "label", "engine_choice", "certificate_state", "evidence",
    "assistant_choice", "assistant_reason", "assistant_provider", "assistant_model",
    "assistant_suggestion_id", "assistant_recorded_at",
    "decision_status", "decision_answer", "decision_matches_assistant",
    "decision_suggestion_id", "decision_note", "decided_at",
]


def certificate_of(detail: dict[str, Any]) -> str:
    """A row's certificate state, or each link side's states as ``a:state=n; b:state=n``."""
    if detail.get("row"):
        return str(detail["row"].get("certificate_state") or "")
    link = detail.get("link") or {}
    parts = []
    for side in ("a", "b"):
        states = (link.get(side) or {}).get("certificate_states") or {}
        if states:
            parts.append(f"{side}:" + ",".join(f"{k}={v}" for k, v in sorted(states.items())))
    return "; ".join(parts)


def review_item_rows(items: list[dict[str, Any]], details: dict[str, dict[str, Any]],
                     suggestions: dict[str, dict[str, Any]], authors: dict[str, dict[str, Any]],
                     decisions: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    rows = []
    for it in items:
        ref = it["ref"]
        s = suggestions.get(ref) or {}
        a = authors.get(s.get("suggestion_id") or "") or {}
        d = decisions.get(ref) or {}
        engine = it.get("engine_choice")
        if it["kind"] == "link":
            engine = " | ".join(str(n) for n in it.get("nodes") or [])
        rows.append({
            "ref": ref, "kind": it["kind"], "label": it.get("label") or "",
            "engine_choice": engine or "",
            "certificate_state": certificate_of(details.get(ref) or {}),
            "evidence": it.get("evidence") or "",
            "assistant_choice": s.get("choice") or "",
            "assistant_reason": s.get("rationale") or "",
            "assistant_provider": a.get("provider") or "",
            "assistant_model": a.get("model") or "",
            "assistant_suggestion_id": s.get("suggestion_id") or "",
            "assistant_recorded_at": s.get("recorded_utc") or "",
            "decision_status": d.get("status") or "",
            "decision_answer": d.get("answer") or "",
            # Against the suggestion exported in the assistant_* columns (the latest); the
            # suggestion current when the decision was made is decision_suggestion_id.
            "decision_matches_assistant": (
                str(d.get("answer") == s["choice"]).lower()
                if d.get("status") == "settled" and s.get("choice") else ""),
            "decision_suggestion_id": d.get("suggestion_id") or "",
            "decision_note": d.get("note") or "",
            "decided_at": d.get("decided_at") or "",
        })
    return rows
