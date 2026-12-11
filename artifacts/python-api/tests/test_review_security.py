"""Security review fix wave (security-review.md): S1, S2, N1, N2, N4, N5, N6."""
from __future__ import annotations

import asyncio
import json
import time
from typing import Any

import pytest
from pydantic_ai import Agent, ModelResponse, TextPart, ToolCallPart
from pydantic_ai.models.function import AgentInfo, FunctionModel

from services import assistant_providers as providers
from services import harmonize_storage
from services.assistant import (
    MAX_CONVERSATIONS_PER_USER,
    TOOL_CALL_CAP,
    Registry,
    RunState,
    Scope,
    _record_authorship,
    build_toolset,
    registry,
    resolve_scope,
)
from services.database import database
from services.review_records import current_suggestions
from services.review_server import review_client, run_root
from tests.review_fixtures import (
    CANARY,
    U1,
    StubProvider,
    build_example,
    make_client,
    parse_sse,
    run_assistant,
    write_plan,
)

pytestmark = pytest.mark.real_harmonize
SKEY = "scripted-security-test"


@pytest.fixture
def client(tmp_path, monkeypatch):
    for var in ("CLERK_SECRET_KEY", "NODE_ENV", providers.HARNESS_FLAG_ENV):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setenv(providers.SCRIPTED_PLAN_ENV, str(write_plan(tmp_path / "plan.json")))
    with make_client(tmp_path, monkeypatch) as c:
        yield c
    assert not registry.runs


async def _scope(job_id: str) -> tuple[Scope, Any]:
    row = await database.get_harmonize_run(job_id)
    folder = run_root(harmonize_storage.runs_root(), row["upload_id"])
    async with review_client(harmonize_storage.jobs_home(), folder) as c:
        return await resolve_scope(c, job_id, refs=None, kind=None, unsuggested_only=False), folder


# ---------------------------------------------------------------------------
# S1: absolute server paths never reach the model, the stream or the stored rationale
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_tool_error_paths_never_reach_the_model_or_the_client(client):
    job = build_example(client)
    scope, folder = await _scope(job)
    rows = [i for i in scope.listed if i.kind == "row"]
    home = str(harmonize_storage.HARMONIZE_HOME)
    # A choices.tsv the server does not own: record_suggestion fails naming its absolute path.
    choices = folder / "out" / "choices.tsv"
    choices.write_text("not the server's file\n")
    events: list[tuple[str, dict]] = []
    state = RunState(assistant_run_id="arun-s1", user_id="user-1", job_id=job, provider="test",
                     model="test", scope=Scope(job_id=job, listed=rows[:2], matching=2),
                     emit=lambda e, d: events.append((e, d)))
    seen_by_model: list[str] = []

    def script(messages, info: AgentInfo) -> ModelResponse:
        seen_by_model.append(str(messages))
        n = len(seen_by_model)
        if n == 1:
            return ModelResponse(parts=[ToolCallPart(
                "record_suggestion", {"ref": rows[0].ref, "choice": "none", "rationale": "x"},
                tool_call_id="a")])
        if n == 2:
            choices.unlink()  # the operator moves it away; the model now echoes a path
            return ModelResponse(parts=[ToolCallPart(
                "record_suggestion", {"ref": rows[1].ref, "choice": "none",
                                      "rationale": f"path: {home}/runs/secret.tsv"},
                tool_call_id="b")])
        return ModelResponse(parts=[TextPart("done")])

    agent = Agent(FunctionModel(script),
                  toolsets=[build_toolset(state, harmonize_storage.jobs_home(), folder)])
    async with agent:
        await agent.run("go")
    assert "not the server-owned choices file" in seen_by_model[1]  # the model saw the error...
    assert home not in seen_by_model[1]                              # ...without the path
    # (seen_by_model[2] holds the model's own call with the path it wrote; that is its text.)
    stream = json.dumps(events)
    assert home not in stream and "not the server-owned" in stream
    sugg = next(d for e, d in events if e == "suggestion")
    assert sugg["reason"] == "path: runs/secret.tsv"
    stored = await asyncio.to_thread(current_suggestions,
                                     [{"ref": rows[1].ref, "kind": "row"}])
    assert home not in stored[rows[1].ref]["rationale"]


# ---------------------------------------------------------------------------
# S2: key length and charset, linear scrubbing
# ---------------------------------------------------------------------------


def test_key_shape_is_checked_before_any_provider(client, monkeypatch):
    job = build_example(client)
    stub = StubProvider("ok", job_id=job)
    monkeypatch.setattr(providers, "GEMINI_OPENAI_URL", stub.url + "/v1")
    try:
        for bad in ("k" * 513, "sk-has space", "sk-tab\tkey", "sk-ünïcode"):
            with pytest.raises(providers.AssistantSetupError):
                providers.check_key(bad)
            if bad.isascii():
                status, body = run_assistant(client, job, {"provider": "gemini"}, key=bad)
                assert status == 400 and "does not look like an API key" in body, bad
    finally:
        stub.close()
    assert stub.seen == []
    assert providers.check_key("k" * 512) == "k" * 512
    with pytest.raises(providers.AssistantSetupError):
        providers.build_model("openai", "gpt-6.2-sol", "x" * 600)


def test_scrub_is_linear_and_still_complete():
    key = "".join(chr(33 + (i * 7919) % 94) for i in range(15000))
    text = ("provider said " + key[100:140] + " and " + key[-30:] + " ") * 200
    t0 = time.perf_counter()
    out = providers.scrub(text, key)
    assert time.perf_counter() - t0 < 1.0
    assert key[100:140] not in out and key[-30:] not in out and key[105:111] not in out
    short = providers.scrub(f"echo {CANARY[:8]}...{CANARY[-6:]} ok", CANARY)
    assert CANARY[:8] not in short and CANARY[-6:] not in short and short.endswith(" ok")


# ---------------------------------------------------------------------------
# N1: server environment variables cannot redirect a key or attach an organization
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_env_base_urls_and_openai_org_never_shape_a_request(monkeypatch):
    monkeypatch.setenv("OPENAI_BASE_URL", "http://127.0.0.1:9/evil")
    monkeypatch.setenv("ANTHROPIC_BASE_URL", "http://127.0.0.1:9/evil")
    monkeypatch.setenv("OPENAI_ORG_ID", "org-SERVER")
    monkeypatch.setenv("OPENAI_PROJECT_ID", "proj-SERVER")
    oa = providers.build_model("openai", "gpt-6.2-sol", CANARY)
    assert str(oa._provider.client.base_url).rstrip("/") == providers.OPENAI_URL
    assert oa._provider.client.organization is None and oa._provider.client.project is None
    an = providers.build_model("anthropic", "claude-sonnet-5-5", CANARY)
    assert str(an._provider.client.base_url).rstrip("/") == providers.ANTHROPIC_URL
    orr = providers.build_model("openrouter", "openai/gpt-6.2-sol", CANARY)
    assert str(orr._provider.client.base_url).rstrip("/") == providers.OPENROUTER_URL
    gm = providers.build_model("gemini", "gemini-3.8-flash", CANARY)
    assert str(gm._provider.client.base_url) == providers.GEMINI_OPENAI_URL
    # On the wire: no organization or project header reaches the provider.
    stub = StubProvider("deny")
    try:
        model = providers.build_model("openai", "gpt-6.2-sol", CANARY, _base_url=stub.url + "/v1")
        with pytest.raises(Exception):
            await Agent(model).run("hi")
    finally:
        stub.close()
    assert stub.seen
    for s in stub.seen:
        assert "openai-organization" not in s["headers"] and "openai-project" not in s["headers"]


# ---------------------------------------------------------------------------
# N2: the scripted provider is refused in a production-looking environment
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("prod_var,value", [("CLERK_SECRET_KEY", "sk_test_stub"),
                                            ("NODE_ENV", "production")])
def test_scripted_refused_in_production_without_harness_flag(client, monkeypatch, prod_var, value):
    ids = lambda: [p["id"] for p in client.get("/harmonize/assistant/providers", headers=U1).json()["providers"]]  # noqa: E731
    assert "scripted" in ids() and "enabled" in providers.startup_warning()
    monkeypatch.setenv(prod_var, value)
    assert "scripted" not in ids()
    assert "ignored" in providers.startup_warning()
    job = build_example(client)
    status, body = run_assistant(client, job, {"provider": "scripted"}, key=SKEY)
    assert status == 400 and "Unknown provider" in body
    monkeypatch.setenv(providers.HARNESS_FLAG_ENV, "1")
    assert "scripted" in ids()
    monkeypatch.delenv(providers.SCRIPTED_PLAN_ENV)
    assert "scripted" not in ids() and providers.startup_warning() is None


# ---------------------------------------------------------------------------
# N4: slot before conversation, conversations per user, tool calls per run
# ---------------------------------------------------------------------------


def test_refused_request_leaves_no_conversation(client, tmp_path, monkeypatch):
    monkeypatch.setenv(providers.SCRIPTED_PLAN_ENV, str(write_plan(tmp_path / "slow.json", pace=0.2)))
    job = build_example(client)
    with client.stream("POST", f"/harmonize/runs/{job}/assistant/runs",
                       json={"provider": "scripted"}, headers={**U1, "x-provider-key": SKEY}) as s:
        chunks = s.iter_text()
        while "event: started" not in next(chunks):
            pass
        before = len(registry.conversations)
        for _ in range(3):
            status, _ = run_assistant(client, job, {"provider": "scripted"}, key=SKEY)
            assert status == 409
        assert len(registry.conversations) == before
        "".join(chunks)


def test_conversations_are_capped_per_user():
    reg = Registry()
    made = [reg.conversation(None, "user-1", "j").conversation_id for _ in range(8)]
    reg.conversation(None, "user-2", "j")
    mine = [c for c in reg.conversations.values() if c.user_id == "user-1"]
    assert len(mine) == MAX_CONVERSATIONS_PER_USER
    assert {c.conversation_id for c in mine} == set(made[-MAX_CONVERSATIONS_PER_USER:])
    assert sum(c.user_id == "user-2" for c in reg.conversations.values()) == 1


def test_tool_calls_per_run_are_capped(client, monkeypatch):
    job = build_example(client)

    def flood(plan, key_mode="ok"):
        def step(messages, info: AgentInfo) -> ModelResponse:
            if len(messages) > 1:
                return ModelResponse(parts=[TextPart("done")])
            return ModelResponse(parts=[
                ToolCallPart("list_review_items", {"job_id": job, "limit": 1}, tool_call_id=f"t{i}")
                for i in range(TOOL_CALL_CAP + 5)])
        return FunctionModel(step)

    import services.scripted_model as sm
    monkeypatch.setattr(sm, "scripted_model", flood)
    status, body = run_assistant(client, job, {"provider": "scripted"}, key=SKEY)
    events = parse_sse(body)
    assert sum(e == "tool_call" for e, _ in events) <= TOOL_CALL_CAP
    assert events[-1][1]["reason"] == "step_cap"


# ---------------------------------------------------------------------------
# N5: package file I/O in the review routes runs off the event loop
# ---------------------------------------------------------------------------


def test_review_routes_read_package_files_off_the_event_loop(client, monkeypatch):
    import routes.harmonize_review as hr
    import services.review_records as rr

    def off_loop(fn):
        def wrapped(*a, **kw):
            try:
                asyncio.get_running_loop()
            except RuntimeError:
                return fn(*a, **kw)
            raise AssertionError(f"{fn.__name__} ran on the event loop")
        return wrapped

    job = build_example(client)
    status, _ = run_assistant(client, job, {"provider": "scripted", "scope": {"kind": "link"}},
                              key=SKEY)
    monkeypatch.setattr(hr, "_items", off_loop(hr._items))
    monkeypatch.setattr(hr, "_with_superseding", off_loop(hr._with_superseding))
    monkeypatch.setattr(hr, "current_suggestions", off_loop(hr.current_suggestions))
    monkeypatch.setattr(rr, "current_suggestions", off_loop(rr.current_suggestions))
    items = client.get(f"/harmonize/runs/{job}/review-items?limit=50", headers=U1).json()["items"]
    refs = [i["ref"] for i in items]
    assert client.get(f"/harmonize/runs/{job}/suggestions", headers=U1).status_code == 200
    assert client.get(f"/harmonize/runs/{job}/review-items/{refs[0]}/candidates",
                      headers=U1).status_code == 200
    assert client.put(f"/harmonize/runs/{job}/decisions/{refs[0]}", json={"status": "left"},
                      headers=U1).status_code == 200
    r = client.post(f"/harmonize/runs/{job}/decisions/bulk",
                    json={"refs": refs, "status": "settled", "useSuggestion": True}, headers=U1)
    assert r.status_code == 200 and len(r.json()["skipped"]) == len(refs) - 4


# ---------------------------------------------------------------------------
# N6: a stop cannot separate a recorded suggestion from its authorship
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_authorship_insert_survives_cancellation(tmp_path, monkeypatch):
    monkeypatch.setattr(database, "_path", tmp_path / "n6.db")
    await database.initialize()
    try:
        real = database.insert_assistant_suggestion
        entered = asyncio.Event()

        async def slow_insert(**kw):
            entered.set()
            await asyncio.sleep(0.3)
            await real(**kw)

        monkeypatch.setattr(database, "insert_assistant_suggestion", slow_insert)
        state = RunState(assistant_run_id="arun-n6", user_id="user-1", job_id="j1",
                         provider="p", model="m", scope=Scope(job_id="j1", listed=[], matching=0),
                         emit=lambda e, d: None)
        task = asyncio.create_task(_record_authorship(
            state, "jref-1", {"choice": "none", "rationale": "r"}, {"suggestion_id": "sugg-n6"}))
        await entered.wait()
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        await asyncio.sleep(0.5)
        assert "sugg-n6" in await database.list_assistant_suggestions("j1")
    finally:
        await database.close()


# ---------------------------------------------------------------------------
# S3: the SDKs that carry the key are pinned exactly, and the pins are what is installed
# ---------------------------------------------------------------------------


def test_key_carrying_sdks_are_pinned_exactly():
    from importlib.metadata import version
    from pathlib import Path

    lines = (Path(__file__).resolve().parents[1] / "requirements.txt").read_text().splitlines()
    pins = {}
    for line in lines:
        line = line.split("#")[0].strip()
        if "==" in line:
            name, ver = line.split("==")
            pins[name.split("[")[0].strip().lower()] = ver.strip()
    for pkg in ("pydantic-ai-slim", "mcp", "anthropic", "openai", "httpx2", "httpcore2",
                "fastmcp-slim", "pydantic-graph"):
        assert pkg in pins, f"{pkg} is not pinned exactly"
        assert version(pkg) == pins[pkg], pkg
