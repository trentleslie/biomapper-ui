"""Review assistant routes, under ``/harmonize`` like every harmonization route (issues #45-#47).

* ``GET  /harmonize/assistant/providers``: the server-side provider and model list.
* ``POST /harmonize/runs/{job_id}/assistant/runs``: start an assistant run and stream its events
  (``text/event-stream``). The researcher's key travels in the ``x-provider-key`` header on this
  route only (the Express proxy strips it everywhere else), never in a URL, a body or a stored
  config. The body names provider, model, scope, an optional message and an optional
  conversation. It has no endpoint field (M3); unknown fields are refused.
* ``POST /harmonize/runs/{job_id}/assistant/runs/{assistant_run_id}/stop``: stop a run.
* ``GET  /harmonize/runs/{job_id}/review-items/{ref}/candidates``: a row item's stored candidates.
* ``GET  /harmonize/runs/{job_id}/suggestions``: current suggestions with authorship.
* ``GET  /harmonize/runs/{job_id}/decisions``; ``PUT .../decisions/{ref}``;
  ``POST .../decisions/bulk``; ``POST .../decisions/clear``: the researcher's decisions.

Every route takes ``x-clerk-user-id`` and checks ownership first (404 for another user's run,
M4). A run of kind ``harmonize_results`` has no review items (400). The assistant, candidates,
suggestions and decisions need a finished run on the package's job runner (409 otherwise).

Stream events (``event: <name>`` then one ``data:`` JSON line; documented in
``lib/api-spec/openapi.yaml`` as ``AssistantStreamEvent``). Every text field is plain text, to be
rendered as text only (M7): ``started``, ``tool_call``, ``suggestion``, ``text``, ``progress``,
``error``, ``done``. Comment lines (``: keepalive``) may appear between events.
"""
from __future__ import annotations

import os
from typing import Any, Literal

from biomapper.jobs import FINISHED_STATES, HarmonizeJobs, JobError
from fastapi import APIRouter, Header, HTTPException
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import StreamingResponse
from pydantic import Field

from routes.harmonize import (
    NO_REVIEW_ITEMS,
    _CamelModel,
    _is_results,
    _job_error,
    _owned_run,
    _require_user,
    scrub,
)
from services import assistant_providers as providers
from services.assistant import (
    MAX_ITEMS,
    MAX_MESSAGE,
    AssistantError,
    StartRequest,
    now_utc,
    registry,
    start_run,
)
from services.database import database
from services.harmonize_backend import get_backend
from services.review_records import (
    MAX_BULK,
    MAX_NOTE,
    DecisionError,
    build_decisions,
    current_suggestions,
    decision_json,
    stored_candidates,
    suggestions_json,
)
from services.review_server import ReviewToolError

router = APIRouter()

PROVIDER_KEY_HEADER = "x-provider-key"


# ---------------------------------------------------------------------------
# Bodies
# ---------------------------------------------------------------------------


class AssistantScope(_CamelModel):
    refs: list[str] | None = Field(default=None, max_length=MAX_ITEMS)
    kind: Literal["row", "link"] | None = None
    unsuggested_only: bool = False


class AssistantRunRequest(_CamelModel):
    provider: str
    model: str | None = None
    message: str | None = Field(default=None, max_length=MAX_MESSAGE)
    conversation_id: str | None = None
    scope: AssistantScope = AssistantScope()


DecisionStatus = Literal["settled", "send_to_expert", "left"]


class DecisionRequest(_CamelModel):
    status: DecisionStatus
    answer: str | None = None
    note: str | None = Field(default=None, max_length=MAX_NOTE)


class BulkDecisionRequest(_CamelModel):
    refs: list[str] = Field(min_length=1, max_length=MAX_BULK)
    status: DecisionStatus
    answer: str | None = None
    use_suggestion: bool = False
    note: str | None = Field(default=None, max_length=MAX_NOTE)


class ClearDecisionsRequest(_CamelModel):
    refs: list[str] | None = Field(default=None, max_length=MAX_BULK)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


async def _review_run(job_id: str, x_clerk_user_id: str | None) -> tuple[str, dict[str, Any]]:
    """The caller and their finished run on the job runner, or the HTTP error."""
    user_id = _require_user(x_clerk_user_id)
    run = await _owned_run(job_id, user_id)
    if _is_results(run):
        raise HTTPException(status_code=400, detail=NO_REVIEW_ITEMS)
    backend = get_backend()
    if not isinstance(backend, HarmonizeJobs):
        raise HTTPException(status_code=409, detail="The review assistant needs the harmonization "
                                                    "job runner, which is not running here.")
    try:
        status = await backend.status(job_id)
    except JobError as exc:
        raise _job_error(exc) from None
    if status.state not in FINISHED_STATES:
        raise HTTPException(status_code=409, detail=f"This run is {status.state}; review items "
                                                    "can be worked on once it has finished.")
    return user_id, run


def _items(job_id: str) -> list[dict[str, Any]]:
    """Every review item of the run in impact order (package summaries, snake_case)."""
    backend = get_backend()
    out: list[dict[str, Any]] = []
    offset: int | None = 0
    while offset is not None:
        page = backend.review_items(job_id, offset=offset, limit=50)
        out += [i.model_dump(mode="json") for i in page.items]
        offset = page.next_offset
    return out


async def _review_items(job_id: str) -> list[dict[str, Any]]:
    """Every review item with its superseding ref, read off the event loop (package file I/O)."""
    return await run_in_threadpool(lambda: _with_superseding(job_id, _items(job_id)))


def _with_superseding(job_id: str, items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    backend = get_backend()
    for it in items:
        if it["kind"] == "row":
            detail = backend.review_item(job_id, it["ref"])
            it["superseding_ref"] = detail.row.superseding_ref if detail.row else None
    return items


# ---------------------------------------------------------------------------
# Providers and assistant runs
# ---------------------------------------------------------------------------


@router.get("/assistant/providers")
async def list_providers(x_clerk_user_id: str | None = Header(None)) -> dict[str, Any]:
    _require_user(x_clerk_user_id)
    return {"providers": providers.provider_list(), "maxItems": MAX_ITEMS,
            "maxMessageChars": MAX_MESSAGE}


@router.post("/runs/{job_id}/assistant/runs")
async def start_assistant_run(
    job_id: str,
    body: AssistantRunRequest,
    x_clerk_user_id: str | None = Header(None),
    x_provider_key: str | None = Header(None, alias=PROVIDER_KEY_HEADER),
) -> StreamingResponse:
    user_id = _require_user(x_clerk_user_id)
    run = await _owned_run(job_id, user_id)
    if _is_results(run):
        raise HTTPException(status_code=400, detail=NO_REVIEW_ITEMS)
    try:
        provider, model = providers.resolve(body.provider, body.model)
    except providers.AssistantSetupError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None
    try:
        key = providers.check_key(x_provider_key)  # before any provider object exists (S2)
    except providers.AssistantSetupError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None
    user_id, run = await _review_run(job_id, x_clerk_user_id)

    def build_model() -> Any:
        if provider == providers.SCRIPTED:
            from services.scripted_model import load_plan, scripted_model

            return scripted_model(load_plan(os.environ[providers.SCRIPTED_PLAN_ENV]),
                                  key_mode=providers.scripted_key_mode(key))
        return providers.build_model(provider, model, key)

    try:
        _active, lines = await start_run(
            run_row=run, user_id=user_id,
            req=StartRequest(provider=provider, model=model, message=body.message,
                             conversation_id=body.conversation_id),
            build_model=build_model, api_key=key or None,
            refs=body.scope.refs, kind=body.scope.kind,
            unsuggested_only=body.scope.unsuggested_only)
    except providers.AssistantSetupError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None
    except AssistantError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.message) from None
    return StreamingResponse(lines, media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@router.post("/runs/{job_id}/assistant/runs/{assistant_run_id}/stop")
async def stop_assistant_run(job_id: str, assistant_run_id: str,
                             x_clerk_user_id: str | None = Header(None)) -> dict[str, Any]:
    user_id = _require_user(x_clerk_user_id)
    await _owned_run(job_id, user_id)
    if not registry.stop(assistant_run_id, user_id, job_id):
        raise HTTPException(status_code=404, detail="No such assistant run is going.")
    return {"assistantRunId": assistant_run_id, "stopping": True}


# ---------------------------------------------------------------------------
# Candidates and suggestions
# ---------------------------------------------------------------------------


@router.get("/runs/{job_id}/review-items/{ref}/candidates")
async def get_candidates(job_id: str, ref: str,
                         x_clerk_user_id: str | None = Header(None)) -> dict[str, Any]:
    _user, run = await _review_run(job_id, x_clerk_user_id)
    item = next((i for i in await run_in_threadpool(_items, job_id) if i["ref"] == ref), None)
    if item is None:
        raise HTTPException(status_code=404, detail="No such review item in this run.")
    try:
        return scrub(await stored_candidates(run, item))
    except ReviewToolError as exc:
        raise HTTPException(status_code=400, detail=scrub(str(exc))) from None


@router.get("/runs/{job_id}/suggestions")
async def list_suggestions(job_id: str,
                           x_clerk_user_id: str | None = Header(None)) -> dict[str, Any]:
    """Current suggestions, in impact order. A suggestion is a suggestion: never BioMapper's
    resolution and never the researcher's decision."""
    await _review_run(job_id, x_clerk_user_id)
    items = await _review_items(job_id)
    return {"jobId": job_id, "suggestions": scrub(await suggestions_json(job_id, items))}


# ---------------------------------------------------------------------------
# Decisions (a record only: no identifier, link or flag changes, M13)
# ---------------------------------------------------------------------------


async def _decisions_body(job_id: str, user_id: str) -> dict[str, Any]:
    rows = await database.list_review_decisions(job_id, user_id)
    return {"jobId": job_id, "decisions": [decision_json(d) for d in rows.values()]}


@router.get("/runs/{job_id}/decisions")
async def list_decisions(job_id: str,
                         x_clerk_user_id: str | None = Header(None)) -> dict[str, Any]:
    user_id, _run = await _review_run(job_id, x_clerk_user_id)
    return await _decisions_body(job_id, user_id)


async def _write(job_id: str, user_id: str, run: dict[str, Any],
                 requested: list[dict[str, Any]]) -> list[dict[str, Any]]:
    items = await _review_items(job_id)
    try:
        rows = await build_decisions(run, items, requested, now_utc())
    except DecisionError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None
    await database.write_review_decisions(job_id, user_id, upsert=rows, delete=[])
    return rows


@router.put("/runs/{job_id}/decisions/{ref}")
async def set_decision(job_id: str, ref: str, body: DecisionRequest,
                       x_clerk_user_id: str | None = Header(None)) -> dict[str, Any]:
    user_id, run = await _review_run(job_id, x_clerk_user_id)
    rows = await _write(job_id, user_id, run, [
        {"ref": ref, "status": body.status, "answer": body.answer, "note": body.note}])
    return decision_json(rows[0])


@router.post("/runs/{job_id}/decisions/bulk")
async def bulk_decisions(job_id: str, body: BulkDecisionRequest,
                         x_clerk_user_id: str | None = Header(None)) -> dict[str, Any]:
    """One status for many items. With ``useSuggestion`` (settled only), each item takes its
    current suggestion as the answer; items with no suggestion are skipped and listed.

    With no ``note`` (absent or null), each item keeps the note it already has; an explicit
    empty string clears it."""
    user_id, run = await _review_run(job_id, x_clerk_user_id)
    refs = list(dict.fromkeys(body.refs))
    skipped: list[str] = []
    existing = ({} if body.note is not None
                else await database.list_review_decisions(job_id, user_id))

    def note_for(ref: str) -> str | None:
        if body.note is not None:
            return body.note
        return (existing.get(ref) or {}).get("note") or None
    if body.use_suggestion:
        if body.status != "settled" or body.answer:
            raise HTTPException(status_code=400, detail="useSuggestion goes with status settled "
                                                        "and no answer.")
        items = await _review_items(job_id)
        by_ref = {i["ref"]: i for i in items}
        current = await run_in_threadpool(
            current_suggestions, [by_ref[r] for r in refs if r in by_ref])
        requested = []
        for r in refs:
            if r in by_ref and r not in current:
                skipped.append(r)
                continue
            requested.append({"ref": r, "status": "settled",
                              "answer": current[r]["choice"] if r in current else None,
                              "note": note_for(r)})
    else:
        requested = [{"ref": r, "status": body.status, "answer": body.answer,
                      "note": note_for(r)} for r in refs]
    rows = await _write(job_id, user_id, run, requested) if requested else []
    return {"jobId": job_id, "decisions": [decision_json(d) for d in rows], "skipped": skipped}


@router.post("/runs/{job_id}/decisions/clear")
async def clear_decisions(job_id: str, body: ClearDecisionsRequest,
                          x_clerk_user_id: str | None = Header(None)) -> dict[str, Any]:
    """Drop the caller's decisions on the run: all of them, or those for ``refs``."""
    user_id, _run = await _review_run(job_id, x_clerk_user_id)
    if body.refs is None:
        refs = list((await database.list_review_decisions(job_id, user_id)).keys())
    else:
        refs = body.refs
    await database.write_review_decisions(job_id, user_id, upsert=[], delete=refs)
    return await _decisions_body(job_id, user_id)
