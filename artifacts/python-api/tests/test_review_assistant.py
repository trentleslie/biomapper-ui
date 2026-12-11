"""#45: the assistant service. Scope, the tool allow-list and reference limits (M5), the stream,
stop and disconnect, limits, conversations, and the scripted model end to end."""
from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any

import pytest
from pydantic_ai import ModelResponse, TextPart, ToolCallPart
from pydantic_ai.messages import ToolReturnPart
from pydantic_ai.models.function import AgentInfo, FunctionModel

from services import assistant_providers, harmonize_storage
from services.assistant import (
    MAX_GLOBAL_RUNS,
    AssistantError,
    Registry,
    RunState,
    Scope,
    build_toolset,
    registry,
    resolve_scope,
)
from services.review_server import review_client, run_root
from tests.review_fixtures import (
    SCRIPTED_KEY,
    U1,
    U2,
    build_example,
    make_client,
    parse_sse,
    run_assistant,
    write_plan,
)

pytestmark = pytest.mark.real_harmonize
SU1 = {**U1, "x-provider-key": SCRIPTED_KEY}


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv(assistant_providers.SCRIPTED_PLAN_ENV,
                       str(write_plan(tmp_path / "plan.json")))
    with make_client(tmp_path, monkeypatch) as c:
        yield c
    assert not registry.runs, "an assistant run outlived its test"


def _paced(tmp_path, monkeypatch, pace=0.2):
    monkeypatch.setenv(assistant_providers.SCRIPTED_PLAN_ENV,
                       str(write_plan(tmp_path / "paced.json", pace=pace)))


def _started(events):
    return next(d for e, d in events if e == "started")


def _wait_idle(timeout=10.0):
    end = time.monotonic() + timeout
    while registry.runs and time.monotonic() < end:
        time.sleep(0.05)
    return not registry.runs


def test_scripted_provider_only_with_harness_variable(client, tmp_path, monkeypatch):
    monkeypatch.delenv(assistant_providers.SCRIPTED_PLAN_ENV, raising=False)
    ids = [p["id"] for p in client.get("/harmonize/assistant/providers", headers=U1).json()["providers"]]
    assert ids == ["anthropic", "openai", "gemini", "openrouter"]
    job = build_example(client)
    status, body = run_assistant(client, job, {"provider": "scripted"})
    assert status == 400 and "Unknown provider" in body
    monkeypatch.setenv(assistant_providers.SCRIPTED_PLAN_ENV, str(write_plan(tmp_path / "p.json")))
    ids = [p["id"] for p in client.get("/harmonize/assistant/providers", headers=U1).json()["providers"]]
    assert ids[-1] == "scripted"


def test_scripted_model_picks_from_evidence_and_applies_overrides(client, tmp_path, monkeypatch):
    plan = write_plan(tmp_path / "p.json", {"invented_small": [
        {"position": 1, "kind": "link", "label": "Creatinine | Creatinine", "choice": "different",
         "reason": "planted for the test"},
        # A wrong position/label pair is ignored.
        {"position": 2, "kind": "link", "label": "Not this label", "choice": "different",
         "reason": "never used"}]})
    monkeypatch.setenv(assistant_providers.SCRIPTED_PLAN_ENV, str(plan))
    job = build_example(client)
    status, body = run_assistant(client, job, {"provider": "scripted"})
    assert status == 200
    events = parse_sse(body)
    calls = [d["tool"] for e, d in events if e == "tool_call"]
    # Fixed order: list once, then per item read (+ candidates for a stored-candidate row) and suggest.
    assert calls[0] == "list_review_items" and calls.count("record_suggestion") == 15
    assert calls.count("get_review_item") == 15 and calls.count("get_candidates") == 11
    sugg = {d["ref"]: d for e, d in events if e == "suggestion"}
    listed = next(d for e, d in events if e == "started")["listed"]
    first, second = listed[0], listed[1]
    assert sugg[first["ref"]]["choice"] == "different" and sugg[first["ref"]]["reason"] == "planted for the test"
    assert sugg[second["ref"]]["choice"] == "same"
    assert "same node" in sugg[second["ref"]]["reason"]
    rows = [sugg[i["ref"]] for i in listed if i["kind"] == "row"]
    assert all(r["reason"] for r in rows)
    assert events[-1] == ("done", {"reason": "finished", "handled": 15, "listed": 15, "notHandled": 0})


def test_stream_shape_and_plain_text(client):
    job = build_example(client)
    status, body = run_assistant(client, job, {"provider": "scripted"})
    assert status == 200
    events = parse_sse(body)
    names = [e for e, _ in events]
    assert names[0] == "started" and names[-1] == "done"
    assert set(names) <= {"started", "tool_call", "suggestion", "text", "progress", "error", "done"}
    progress = [d for e, d in events if e == "progress"]
    assert progress[0] == {"handled": 0, "listed": 15} and progress[-1] == {"handled": 15, "listed": 15}
    # No absolute server path and no choices_path anywhere in the stream.
    assert str(harmonize_storage.HARMONIZE_HOME) not in body and "choices_path" not in body
    for e, d in events:
        for v in d.values():
            assert not isinstance(v, str) or "<" not in v or e == "tool_call"


def test_scope_refs_kind_and_unsuggested(client):
    job = build_example(client)
    items = client.get(f"/harmonize/runs/{job}/review-items?limit=50", headers=U1).json()["items"]
    rows = [i["ref"] for i in items if i["kind"] == "row"]
    status, body = run_assistant(client, job, {"provider": "scripted",
                                               "scope": {"refs": [rows[3], rows[1]]}})
    st = _started(parse_sse(body))
    # Fixed list, in the package's impact order whatever order the request named.
    assert [i["ref"] for i in st["listed"]] == [rows[1], rows[3]] and st["beyond"] == 0
    status, body = run_assistant(client, job, {"provider": "scripted", "scope": {"kind": "link"}})
    assert _started(parse_sse(body))["listedCount"] == 4
    status, body = run_assistant(client, job, {"provider": "scripted",
                                               "scope": {"unsuggestedOnly": True}})
    st = _started(parse_sse(body))
    assert st["listedCount"] == 15 - 2 - 4
    status, body = run_assistant(client, job, {"provider": "scripted",
                                               "scope": {"refs": ["jref-not-a-real-one"]}})
    assert status == 400 and "Not review items" in body
    status, body = run_assistant(client, job, {"provider": "scripted",
                                               "scope": {"refs": [f"r{i}" for i in range(51)]}})
    assert status == 400


def test_large_run_lists_fifty_and_reports_the_rest(client):
    job = build_example(client, "review_large")
    status, body = run_assistant(client, job, {"provider": "scripted"})
    events = parse_sse(body)
    st = _started(events)
    assert st["listedCount"] == 50 and st["beyond"] == 9
    assert events[-1][1]["notHandled"] == 0
    status, body = run_assistant(client, job, {"provider": "scripted",
                                               "scope": {"unsuggestedOnly": True}})
    assert _started(parse_sse(body))["listedCount"] == 9


def test_message_is_capped(client):
    job = build_example(client)
    status, body = run_assistant(client, job, {"provider": "scripted", "message": "x" * 2001})
    assert status == 400
    status, body = run_assistant(client, job, {"provider": "scripted", "message": "Links first."})
    assert status == 200


def test_stop_route_ends_the_run_and_keeps_suggestions(client, tmp_path, monkeypatch):
    _paced(tmp_path, monkeypatch)
    job = build_example(client)
    events = []
    with client.stream("POST", f"/harmonize/runs/{job}/assistant/runs",
                       json={"provider": "scripted"}, headers=SU1) as s:
        buf = ""
        stopped = False
        for chunk in s.iter_text():
            buf += chunk
            events = parse_sse(buf)
            if not stopped and any(e == "suggestion" for e, _ in events):
                arid = _started(events)["assistantRunId"]
                assert client.post(f"/harmonize/runs/{job}/assistant/runs/{arid}/stop",
                                   headers=U2).status_code == 404
                r = client.post(f"/harmonize/runs/{job}/assistant/runs/{arid}/stop", headers=U1)
                assert r.status_code == 200
                stopped = True
    done = events[-1]
    assert done[0] == "done" and done[1]["reason"] == "stopped" and done[1]["notHandled"] > 0
    kept = client.get(f"/harmonize/runs/{job}/suggestions", headers=U1).json()["suggestions"]
    assert len(kept) == done[1]["handled"] >= 1


def test_closing_the_stream_cancels_the_run(client, tmp_path, monkeypatch):
    _paced(tmp_path, monkeypatch, pace=0.3)
    job = build_example(client)
    with client.stream("POST", f"/harmonize/runs/{job}/assistant/runs",
                       json={"provider": "scripted"}, headers=SU1) as s:
        for chunk in s.iter_text():
            if "event: started" in chunk:
                break
    assert _wait_idle(), "the run kept going after the page closed"
    n = len(client.get(f"/harmonize/runs/{job}/suggestions", headers=U1).json()["suggestions"])
    assert n < 15, "the run finished before the stream closed; the test proves nothing"
    time.sleep(1.0)
    assert len(client.get(f"/harmonize/runs/{job}/suggestions", headers=U1).json()["suggestions"]) == n


def test_one_run_per_user(client, tmp_path, monkeypatch):
    _paced(tmp_path, monkeypatch)
    job = build_example(client)
    with client.stream("POST", f"/harmonize/runs/{job}/assistant/runs",
                       json={"provider": "scripted"}, headers=SU1) as s:
        chunks = s.iter_text()
        while "event: started" not in next(chunks):
            pass
        status, body = run_assistant(client, job, {"provider": "scripted"})
        assert status == 409 and "already have an assistant run" in body
        rest = "".join(chunks)
    assert '"reason": "finished"' in rest
    assert _wait_idle()


def test_registry_caps_runs_across_the_app():
    reg = Registry()
    runs = [reg.reserve(f"user-{i}", "j") for i in range(MAX_GLOBAL_RUNS)]
    with pytest.raises(AssistantError) as ei:
        reg.reserve("user-x", "j")
    assert ei.value.status == 409
    reg.release(runs[0])
    reg.reserve("user-x", "j")


def test_conversation_follow_up(client):
    job = build_example(client)
    status, body = run_assistant(client, job, {"provider": "scripted", "scope": {"kind": "link"}})
    conv = _started(parse_sse(body))["conversationId"]
    status, body = run_assistant(client, job, {"provider": "scripted", "conversationId": conv,
                                               "message": "Explain the first link again.",
                                               "scope": {"kind": "link"}})
    st = _started(parse_sse(body))
    assert status == 200 and st["conversationId"] == conv and st["turn"] == 2
    status, body = run_assistant(client, job, {"provider": "scripted", "conversationId": "conv-nope"})
    assert status == 404
    # Another run of the same user cannot continue this conversation.
    other = build_example(client)
    status, body = run_assistant(client, other, {"provider": "scripted", "conversationId": conv})
    assert status == 404


# ---------------------------------------------------------------------------
# M5: the allow-list and reference limits, driven by an adversarial FunctionModel
# ---------------------------------------------------------------------------


def _as(content: Any) -> Any:
    if isinstance(content, str):
        try:
            return json.loads(content)
        except ValueError:
            return content
    return content


@pytest.mark.asyncio
async def test_tool_allow_list_and_reference_limits(client):
    job_a = build_example(client)
    job_b = build_example(client)
    runs = {r["jobId"]: r for r in client.get("/harmonize/runs", headers=U1).json()}
    from services.database import database
    row_a = await database.get_harmonize_run(job_a)
    row_b = await database.get_harmonize_run(job_b)
    home = harmonize_storage.jobs_home()
    folder_a = run_root(harmonize_storage.runs_root(), row_a["upload_id"])
    folder_b = run_root(harmonize_storage.runs_root(), row_b["upload_id"])
    async with review_client(home, folder_a) as c:
        full = await resolve_scope(c, job_a, refs=None, kind=None, unsuggested_only=False)
    async with review_client(home, folder_b) as c:
        other = await resolve_scope(c, job_b, refs=None, kind=None, unsuggested_only=False)
    rows = [i for i in full.listed if i.kind == "row"]
    links = [i for i in full.listed if i.kind == "link"]
    listed_row, unlisted_row, listed_link = rows[0], rows[1], links[0]
    scope = Scope(job_id=job_a, listed=[listed_row, listed_link], matching=2)
    events: list[tuple[str, dict]] = []
    state = RunState(assistant_run_id="arun-test", user_id="user-1", job_id=job_a,
                     provider="test", model="test", scope=scope,
                     emit=lambda e, d: events.append((e, d)))
    seen_tools: list[list[str]] = []

    def script(messages, info: AgentInfo) -> ModelResponse:
        seen_tools.append(sorted(t.name for t in info.function_tools))
        if len(seen_tools) == 1:
            return ModelResponse(parts=[
                ToolCallPart("harmonize_cohorts", {"a": {}, "b": {}, "entity": "x"}, tool_call_id="c1"),
                ToolCallPart("map_entity", {"name": "x"}, tool_call_id="c2"),
                ToolCallPart("get_candidates", {"refs": [unlisted_row.ref]}, tool_call_id="c3"),
                ToolCallPart("get_review_item", {"ref": other.listed[0].ref}, tool_call_id="c4"),
                ToolCallPart("get_candidates", {"refs": [listed_row.ref], "n": 25}, tool_call_id="c5"),
                ToolCallPart("list_review_items", {"job_id": job_b}, tool_call_id="c6"),
                ToolCallPart("get_candidates", {"refs": [listed_link.ref]}, tool_call_id="c7"),
                ToolCallPart("record_suggestion", {"ref": unlisted_row.ref, "choice": "none",
                                                   "rationale": "x"}, tool_call_id="c8"),
                ToolCallPart("get_candidates", {"refs": [listed_row.ref]}, tool_call_id="c9"),
            ])
        if len(seen_tools) == 2:
            return ModelResponse(parts=[ToolCallPart(
                "record_suggestion", {"ref": listed_row.ref, "choice": "none",
                                      "rationale": "Scripted."}, tool_call_id="c10")])
        return ModelResponse(parts=[TextPart("done")])

    from pydantic_ai import Agent

    agent = Agent(FunctionModel(script), toolsets=[build_toolset(state, home, folder_a)])
    async with agent:
        result = await agent.run("go")
    msgs = result.all_messages()
    rets = {p.tool_call_id: _as(p.content) for m in msgs for p in getattr(m, "parts", [])
            if isinstance(p, ToolReturnPart)}
    retry = {p.tool_call_id: str(p.content) for m in msgs for p in getattr(m, "parts", [])
             if type(p).__name__ == "RetryPromptPart"}
    assert seen_tools[0] == ["get_candidates", "get_review_item", "list_review_items",
                             "record_suggestion"]
    for cid in ("c1", "c2"):  # not offered, so answered before reaching the hook or server
        assert "Unknown tool name" in str(rets.get(cid, retry.get(cid)))
    for cid in ("c3", "c4", "c5", "c6", "c7", "c8"):
        assert isinstance(rets[cid], dict) and "refused" in rets[cid], (cid, rets[cid])
    assert len(rets["c9"]["results"][0]["candidates"]) == 10
    assert rets["c10"]["suggestion_id"].startswith("sugg-") and "choices_path" not in rets["c10"]
    refused = [d for e, d in events if e == "tool_call" and d["outcome"] == "refused"]
    assert len(refused) == 6
    # Nothing was written to the other run, and the unlisted item has no suggestion.
    assert not (folder_b / "out" / "choices.tsv").exists()
    sugg = client.get(f"/harmonize/runs/{job_a}/suggestions", headers=U1).json()["suggestions"]
    assert [s["ref"] for s in sugg] == [listed_row.ref]
    assert runs  # both runs are the caller's


@pytest.mark.asyncio
async def test_list_review_items_serves_only_the_listed_items(client):
    """A one-item (or links-only) run must not let the model list the job's other items."""
    job = build_example(client)
    from services.database import database
    row = await database.get_harmonize_run(job)
    home = harmonize_storage.jobs_home()
    folder = run_root(harmonize_storage.runs_root(), row["upload_id"])
    async with review_client(home, folder) as c:
        full = await resolve_scope(c, job, refs=None, kind=None, unsuggested_only=False)
    rows = [i for i in full.listed if i.kind == "row"]
    links = [i for i in full.listed if i.kind == "link"]
    picked = [links[0], rows[0], rows[1]]
    picked.sort(key=lambda i: i.position)
    state = RunState(assistant_run_id="arun-test", user_id="user-1", job_id=job,
                     provider="test", model="test",
                     scope=Scope(job_id=job, listed=picked, matching=len(picked)),
                     emit=lambda e, d: None)
    calls = [
        ("all", {"job_id": job}),
        ("page", {"job_id": job, "offset": 1, "limit": 1}),
        ("links", {"job_id": job, "kind": "link"}),
        ("bad_limit", {"job_id": job, "limit": 500}),
    ]
    step = {"n": 0}

    def script(messages, info: AgentInfo) -> ModelResponse:
        step["n"] += 1
        if step["n"] == 1:
            return ModelResponse(parts=[ToolCallPart("list_review_items", a, tool_call_id=cid)
                                        for cid, a in calls])
        return ModelResponse(parts=[TextPart("done")])

    from pydantic_ai import Agent

    agent = Agent(FunctionModel(script), toolsets=[build_toolset(state, home, folder)])
    async with agent:
        result = await agent.run("go")
    rets = {p.tool_call_id: _as(p.content) for m in result.all_messages()
            for p in getattr(m, "parts", []) if isinstance(p, ToolReturnPart)}
    assert len(full.listed) > len(picked)
    assert [i["ref"] for i in rets["all"]["items"]] == [i.ref for i in picked]
    assert rets["all"]["total"] == 3 and rets["all"]["next_offset"] is None
    assert rets["all"]["counts"] == {"row": 2, "link": 1}
    assert [i["ref"] for i in rets["page"]["items"]] == [picked[1].ref]
    assert rets["page"]["next_offset"] == 2
    assert [i["ref"] for i in rets["links"]["items"]] == [links[0].ref]
    assert "refused" in rets["bad_limit"]


@pytest.mark.asyncio
async def test_stopping_during_authorship_still_counts_the_suggestion(monkeypatch):
    """The insert is shielded from a stop, and so is the handled count it goes with."""
    import asyncio

    from services import assistant as assistant_mod

    gate = asyncio.Event()
    inserted: list[str] = []

    async def slow_insert(**kw):
        await gate.wait()
        inserted.append(kw["suggestion_id"])

    monkeypatch.setattr(assistant_mod.database, "insert_assistant_suggestion", slow_insert)
    item = assistant_mod.ListedItem(ref="r1", kind="row", label="x", evidence="present",
                                    engine_choice=None, cohorts=[], position=1)
    state = RunState(assistant_run_id="arun-test", user_id="user-1", job_id="job",
                     provider="test", model="test",
                     scope=Scope(job_id="job", listed=[item], matching=1),
                     emit=lambda e, d: None)
    task = asyncio.create_task(assistant_mod._record_authorship(
        state, "r1", {"choice": "none"}, {"suggestion_id": "sugg-1"}))
    await asyncio.sleep(0.01)
    task.cancel()  # the stop route
    with pytest.raises(asyncio.CancelledError):
        await task
    assert state.saving  # the run waits on this before it reports done
    gate.set()
    await asyncio.gather(*state.saving)
    assert inserted == ["sugg-1"] and state.handled == {"r1"}


# ---------------------------------------------------------------------------
# The scripted provider takes a key like a real provider (harness only)
# ---------------------------------------------------------------------------


def test_scripted_provider_needs_a_key(client):
    job = build_example(client)
    ids = {p["id"]: p for p in client.get("/harmonize/assistant/providers", headers=U1).json()["providers"]}
    assert ids["scripted"]["needsKey"] is True
    for key in ("", "   "):
        status, body = run_assistant(client, job, {"provider": "scripted"}, key=key)
        assert status == 400 and "An API key is required" in body


def test_scripted_reject_key_is_a_bad_key_before_any_item(client):
    job = build_example(client)
    status, body = run_assistant(client, job, {"provider": "scripted"},
                                 key=assistant_providers.SCRIPTED_REJECT_PREFIX + "dummy-1")
    assert status == 200
    events = parse_sse(body)
    err = next(d for e, d in events if e == "error")
    assert err == {"kind": "bad_key", "message": assistant_providers.FIXED_MESSAGES["bad_key"]}
    assert not any(e in ("suggestion", "tool_call") for e, _ in events)
    assert events[-1] == ("done", {"reason": "error", "handled": 0,
                                   "listed": events[-1][1]["listed"],
                                   "notHandled": events[-1][1]["listed"]})


def test_scripted_provider_error_key_fails_partway_and_keeps_suggestions(client):
    from services.scripted_model import PROVIDER_ERROR_AFTER

    job = build_example(client)
    status, body = run_assistant(client, job, {"provider": "scripted"},
                                 key=assistant_providers.SCRIPTED_PROVIDER_ERROR_PREFIX + "dummy-2")
    assert status == 200
    events = parse_sse(body)
    assert sum(1 for e, _ in events if e == "suggestion") == PROVIDER_ERROR_AFTER
    err = next(d for e, d in events if e == "error")
    assert err["kind"] == "provider_error" and "HTTP 500" in err["message"]
    assert events[-1][1]["reason"] == "error" and events[-1][1]["handled"] == PROVIDER_ERROR_AFTER
    kept = client.get(f"/harmonize/runs/{job}/suggestions", headers=U1).json()["suggestions"]
    assert len(kept) == PROVIDER_ERROR_AFTER
    # A second run with an ordinary key works.
    status, body = run_assistant(client, job, {"provider": "scripted"}, key="any-other-dummy")
    assert parse_sse(body)[-1][1]["reason"] == "finished"
