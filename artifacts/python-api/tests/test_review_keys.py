"""#46: the researcher's key. Header on the run route only; never written anywhere (M1 canary);
no fallback to a server or environment key (M2); no endpoint from the user (M3); a bad key gets a
fixed message; the provider/model list is the server's."""
from __future__ import annotations

import logging
from pathlib import Path

import pytest
from pydantic_ai import Agent

from services import assistant_providers as providers
from services import harmonize_storage
from services.assistant import registry
from tests.review_fixtures import (
    CANARY,
    ENV_CANARY,
    KEY_ENV_VARS,
    U1,
    StubProvider,
    build_example,
    make_client,
    parse_sse,
    run_assistant,
)

pytestmark = pytest.mark.real_harmonize
FRAGMENTS = (CANARY, CANARY[:8], CANARY[-4:] + "\"", CANARY[3:20], CANARY[8:16], CANARY[-10:])


@pytest.fixture(autouse=True)
def env_canary(monkeypatch):
    for var in KEY_ENV_VARS:
        monkeypatch.setenv(var, ENV_CANARY)


@pytest.fixture
def client(tmp_path, monkeypatch):
    with make_client(tmp_path, monkeypatch) as c:
        yield c
    assert not registry.runs


def _all_bytes(root: Path) -> bytes:
    return b"".join(p.read_bytes() for p in sorted(root.rglob("*")) if p.is_file())


def _assert_no_canary(where: str, data: str | bytes) -> None:
    text = data.decode("utf-8", "replace") if isinstance(data, bytes) else data
    for frag in (CANARY, CANARY[:12], CANARY[-12:], CANARY[6:18]):
        assert frag not in text, f"key fragment {frag!r} found in {where}"


# ---------------------------------------------------------------------------
# Provider list (server-side, current models, no endpoint field)
# ---------------------------------------------------------------------------


def test_provider_list_is_server_side(client):
    body = client.get("/harmonize/assistant/providers", headers=U1).json()
    by_id = {p["id"]: p for p in body["providers"]}
    assert list(by_id) == ["anthropic", "openai", "gemini", "openrouter"]
    assert by_id["anthropic"]["defaultModel"] == "claude-sonnet-5-5"
    assert "claude-sonnet-4-5" not in str(body)  # retired 2026-11-30
    assert all(p["needsKey"] for p in body["providers"])
    for word in ("url", "endpoint", "baseUrl"):
        assert word not in str(body).lower().replace("keyhint", "")
    assert body["maxItems"] == 50 and body["maxMessageChars"] == 2000


def test_unknown_model_and_endpoint_field_are_refused(client):
    job = build_example(client)
    status, body = run_assistant(client, job, {"provider": "openai", "model": "gpt-made-up"},
                                 key=CANARY)
    assert status == 400 and "Unknown model" in body
    for field in ("baseUrl", "endpoint", "url", "apiBase"):
        status, body = run_assistant(client, job, {"provider": "openai", field: "http://169.254.169.254/"},
                                     key=CANARY)
        assert status == 400, field  # M3: no endpoint field; unknown fields are refused


def test_key_in_body_is_refused(client):
    job = build_example(client)
    status, _ = run_assistant(client, job, {"provider": "openai", "apiKey": CANARY})
    assert status == 400


# ---------------------------------------------------------------------------
# M2: no server key, no environment fallback
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("provider", ["anthropic", "openai", "gemini", "openrouter"])
def test_empty_key_refused_before_any_provider_object(provider):
    model = providers.PROVIDERS[provider]["models"][0]["id"]
    for empty in ("", "   ", None):
        with pytest.raises(providers.AssistantSetupError):
            providers.build_model(provider, model, empty)


@pytest.mark.parametrize("provider", ["anthropic", "openai", "gemini", "openrouter"])
def test_route_without_key_is_refused_even_with_env_keys(client, provider):
    job = build_example(client)
    for key in (None, "", "  "):
        status, body = run_assistant(client, job, {"provider": provider}, key=key)
        assert status == 400 and "API key is required" in body


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", ["anthropic", "openai", "gemini", "openrouter"])
async def test_outbound_call_carries_the_users_key_not_the_env_key(provider):
    stub = StubProvider("deny")
    base = stub.url + ("" if provider == "anthropic" else "/v1")
    try:
        model = providers.build_model(provider, providers.PROVIDERS[provider]["models"][0]["id"],
                                      CANARY, _base_url=base)
        with pytest.raises(Exception) as ei:
            await Agent(model).run("hi")
    finally:
        stub.close()
    assert stub.seen and all(s["key"] == CANARY for s in stub.seen)
    failure = providers.to_failure(ei.value, CANARY)
    assert failure.kind == "bad_key" and failure.message == providers.FIXED_MESSAGES["bad_key"]
    _assert_no_canary("failure", str(failure))


def test_scrub_removes_key_fragments():
    text = f"bad key {CANARY} or {CANARY[:8]}...{CANARY[-6:]} and sk-other-abcdef123456"
    out = providers.scrub(text, CANARY)
    _assert_no_canary("scrub", out)
    assert CANARY[-6:] not in out and "sk-other" not in out


def test_gemini_400_api_key_is_a_bad_key():
    from pydantic_ai.exceptions import ModelHTTPError

    exc = ModelHTTPError(400, "gemini-3.8-flash",
                         body={"error": {"message": f"API key not valid: {CANARY}"}})
    f = providers.to_failure(exc, CANARY)
    assert f.kind == "bad_key"
    _assert_no_canary("gemini failure", f.message)


def test_gemini_400_api_key_as_typed_rejection_is_a_bad_key():
    # Live check 2026-12-10: Gemini's bad-key 400 arrives as a categorized ModelRequestRejectedError.
    from pydantic_ai.exceptions import ModelRequestRejectedError

    exc = ModelRequestRejectedError("gemini-3.8-flash", "rejected",
                                    body=[{"error": {"code": 400, "message": "Please pass a valid API key"}}])
    exc.status_code = 400
    f = providers.to_failure(exc, CANARY)
    assert f.kind == "bad_key" and f.message == providers.FIXED_MESSAGES["bad_key"]


def test_openai_uses_the_responses_api_and_gemini_chat_completions():
    from pydantic_ai.models.openai import OpenAIChatModel, OpenAIResponsesModel

    assert isinstance(providers.build_model("openai", "gpt-6.2-sol", CANARY), OpenAIResponsesModel)
    assert isinstance(providers.build_model("gemini", "gemini-3.8-flash", CANARY), OpenAIChatModel)


@pytest.mark.parametrize("cls_name, kind", [
    ("ModelAuthenticationError", "bad_key"),
    ("ModelQuotaExceededError", "out_of_credits"),
    ("ModelRateLimitError", "rate_limited"),
    ("ModelConnectionError", "provider_unreachable"),
    ("ModelServerError", "provider_error"),
    ("ModelUnavailableError", "provider_unreachable"),
    ("ModelNotFoundError", "provider_error"),
])
def test_typed_provider_errors_map_to_their_kind(cls_name, kind):
    # Live check 2026-12-10: OpenAI's insufficient_quota arrived as ModelQuotaExceededError,
    # which is not a ModelHTTPError and was shown as "could not be reached".
    import pydantic_ai.exceptions as pe

    exc = getattr(pe, cls_name)("gpt-6.2-sol", f"provider said {CANARY}",
                                body={"error": {"message": f"key {CANARY}"}})
    f = providers.to_failure(exc, CANARY)
    assert f.kind == kind
    if kind in providers.FIXED_MESSAGES:
        assert f.message == providers.FIXED_MESSAGES[kind]
    _assert_no_canary(cls_name, f.message)


# ---------------------------------------------------------------------------
# M1: the canary key through success and failure paths, then search everywhere
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("mode", ["ok", "deny", "boom"])
def test_canary_key_is_never_written(client, tmp_path, monkeypatch, caplog, mode):
    caplog.set_level(logging.DEBUG)
    job = build_example(client)
    stub = StubProvider(mode, job_id=job)
    # The only test hook: aim the Gemini route's fixed base URL at the local stub.
    monkeypatch.setattr(providers, "GEMINI_OPENAI_URL", stub.url + "/v1")
    try:
        status, body = run_assistant(client, job, {"provider": "gemini"}, key=CANARY)
    finally:
        stub.close()
    assert status == 200
    events = parse_sse(body)
    assert stub.seen and all(s["key"] == CANARY for s in stub.seen)  # the user's key went out
    assert not any(s["key"] == ENV_CANARY for s in stub.seen)
    if mode == "ok":
        tools = sorted(t["function"]["name"] for t in stub.seen[0]["body"]["tools"])
        assert tools == ["get_candidates", "get_review_item", "list_review_items",
                         "record_suggestion"]
        assert any(e == "tool_call" and d["tool"] == "list_review_items" for e, d in events)
        assert events[-1][1]["reason"] == "finished"
    else:
        err = next(d for e, d in events if e == "error")
        assert err["kind"] == ("bad_key" if mode == "deny" else "provider_error")
        assert events[-1][1]["reason"] == "error"
    # Stream, logs, database, every file under the harmonize home, the request bodies sent to
    # the provider (the key goes in a header, never in a prompt).
    _assert_no_canary("stream", body)
    _assert_no_canary("logs", "\n".join(f"{r.getMessage()} {r.exc_text or ''}" for r in caplog.records))
    _assert_no_canary("database", _all_bytes(tmp_path))
    _assert_no_canary("harmonize home", _all_bytes(Path(harmonize_storage.HARMONIZE_HOME)))
    _assert_no_canary("provider request bodies", str([s["body"] for s in stub.seen]))


@pytest.mark.parametrize("prefix", ["", providers.SCRIPTED_REJECT_PREFIX,
                                    providers.SCRIPTED_PROVIDER_ERROR_PREFIX])
def test_canary_key_is_never_written_by_the_scripted_provider(client, tmp_path, monkeypatch,
                                                               caplog, prefix):
    from tests.review_fixtures import write_plan

    caplog.set_level(logging.DEBUG)
    monkeypatch.setenv(providers.SCRIPTED_PLAN_ENV, str(write_plan(tmp_path / "plan.json")))
    job = build_example(client)
    key = prefix + CANARY
    status, body = run_assistant(client, job, {"provider": "scripted"}, key=key)
    assert status == 200
    events = parse_sse(body)
    assert events[-1][1]["reason"] == ("finished" if not prefix else "error")
    for k in (key, CANARY):
        for frag in (k, k[:12], k[-12:], k[6:18]):
            for where, data in (("stream", body),
                                ("logs", "\n".join(f"{r.getMessage()} {r.exc_text or ''}"
                                                   for r in caplog.records)),
                                ("database", _all_bytes(tmp_path).decode("utf-8", "replace")),
                                ("harmonize home", _all_bytes(Path(harmonize_storage.HARMONIZE_HOME))
                                 .decode("utf-8", "replace"))):
                assert frag not in data, f"key fragment {frag!r} found in {where}"
