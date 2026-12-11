"""Providers and models for the review assistant, built from the researcher's own key.

The provider list, every model id and every base URL are server-side constants: a request names a
provider id and a model id from :data:`PROVIDERS` and nothing else (must-not M3, no endpoint URL
from the user). The key is passed into the provider object for that one request and is never
read from the environment (M2): every Pydantic AI provider class falls back to its
``<PROVIDER>_API_KEY`` variable when ``api_key`` is empty, so an empty key is refused here before
any provider object exists.

Errors (spike #43, section 17.3 of the design): a rejected key (401, 403, or Gemini's 400 "API
key") gets a fixed message, never provider text, because OpenAI echoes the key's first 8 and last
4 characters. Any other provider text is scrubbed of the key and of every 6+ character piece of
it. The raw exception is never logged or shown.

Model ids were chosen on 2026-12-06 from Pydantic AI 2.79.0's known-model list and the providers'
public model pages; they are checked with real keys only in the live check (design 8.7).

The ``scripted`` provider is the harness's stand-in model (``services.scripted_model``). It is
offered only while the harness-only variable :data:`SCRIPTED_PLAN_ENV` names a plan file.
"""
from __future__ import annotations

import os
import re
from dataclasses import dataclass
from typing import Any

from pydantic_ai.exceptions import (ModelAPIError, ModelAuthenticationError, ModelConnectionError,
                                    ModelHTTPError, ModelQuotaExceededError, ModelRateLimitError,
                                    ModelRequestRejectedError, ModelRequestTimeout,
                                    ModelServerError, ModelUnavailableError)
from pydantic_ai.models import Model

GEMINI_OPENAI_URL = "https://generativelanguage.googleapis.com/v1beta/openai/"
# Harness only: the path of the scripted model's plan. Unset in every real deployment.
SCRIPTED_PLAN_ENV = "BIOMAPPER_REVIEW_SCRIPTED_PLAN"
SCRIPTED = "scripted"

# Order matters: the first model of each provider is its default.
PROVIDERS: dict[str, dict[str, Any]] = {
    "anthropic": {"label": "Anthropic", "models": [
        {"id": "claude-sonnet-5-5", "label": "Claude Sonnet 5.5"},
        {"id": "claude-opus-5-5", "label": "Claude Opus 5.5"},
        {"id": "claude-haiku-5-5", "label": "Claude Haiku 5.5"},
    ]},
    "openai": {"label": "OpenAI", "models": [
        {"id": "gpt-6.2-sol", "label": "GPT-6.2 Sol"},
        {"id": "gpt-6.2-astra", "label": "GPT-6.2 Astra"},
    ]},
    "gemini": {"label": "Google Gemini", "models": [
        {"id": "gemini-3.8-flash", "label": "Gemini 3.8 Flash"},
        {"id": "gemini-4-argon", "label": "Gemini 4 Argon"},
    ]},
    "openrouter": {"label": "OpenRouter", "models": [
        {"id": "anthropic/claude-sonnet-5.5", "label": "Claude Sonnet 5.5 (via OpenRouter)"},
        {"id": "openai/gpt-6.2-sol", "label": "GPT-6.2 Sol (via OpenRouter)"},
        {"id": "google/gemini-3.8-flash", "label": "Gemini 3.8 Flash (via OpenRouter)"},
    ]},
}
_SCRIPTED_ENTRY = {"label": "Scripted model (test harness)", "models": [
    {"id": "scripted-v1", "label": "Scripted model"}]}

# What a key looks like to each provider: only used for the UI hint, never for validation.
KEY_HINTS = {"anthropic": "sk-ant-…", "openai": "sk-…", "gemini": "AIza…", "openrouter": "sk-or-…",
             SCRIPTED: "scripted-…"}

# Harness only: the scripted provider takes a key like a real one, so a browser walk can exercise
# every key path offline with dummy strings. A key starting with SCRIPTED_REJECT_PREFIX is rejected
# by the "provider" on its first request (HTTP 401, the same path and fixed message as a real bad
# key); one starting with SCRIPTED_PROVIDER_ERROR_PREFIX fails with HTTP 500 after a few items
# have a suggestion; any other non-empty key works. The key itself never reaches the model.
SCRIPTED_REJECT_PREFIX = "scripted-reject-"
SCRIPTED_PROVIDER_ERROR_PREFIX = "scripted-provider-error-"


def scripted_key_mode(api_key: str | None) -> str:
    """``reject``, ``provider_error`` or ``ok`` for a scripted-provider key (never the key)."""
    k = check_key(api_key)
    if k.startswith(SCRIPTED_REJECT_PREFIX):
        return "reject"
    if k.startswith(SCRIPTED_PROVIDER_ERROR_PREFIX):
        return "provider_error"
    return "ok"


class AssistantSetupError(ValueError):
    """The request names no key, or an unknown provider or model. Written for the end user."""


# Harness only: lets the scripted provider run in an environment that looks like production.
HARNESS_FLAG_ENV = "BIOMAPPER_REVIEW_HARNESS"


def looks_like_production() -> bool:
    """The signals the deployment already carries: a Clerk secret (auth on) or NODE_ENV=production
    (both in deploy/*/.env, which main.py loads)."""
    return bool((os.environ.get("CLERK_SECRET_KEY") or "").strip()) or \
        (os.environ.get("NODE_ENV") or "").strip().lower() == "production"


def scripted_enabled() -> bool:
    """The scripted provider needs the plan variable, and in a production-looking environment
    also ``BIOMAPPER_REVIEW_HARNESS=1``."""
    if not (os.environ.get(SCRIPTED_PLAN_ENV) or "").strip():
        return False
    if looks_like_production():
        return (os.environ.get(HARNESS_FLAG_ENV) or "").strip() == "1"
    return True


def startup_warning() -> str | None:
    """A line for the startup log when the plan variable is set (enabled or refused)."""
    if not (os.environ.get(SCRIPTED_PLAN_ENV) or "").strip():
        return None
    if scripted_enabled():
        return ("The review assistant's SCRIPTED test provider is enabled "
                f"({SCRIPTED_PLAN_ENV} is set). It must never be enabled in a real deployment.")
    return (f"{SCRIPTED_PLAN_ENV} is set but ignored: this looks like production (Clerk secret or "
            f"NODE_ENV=production) and {HARNESS_FLAG_ENV}=1 is not set.")


def provider_table() -> dict[str, dict[str, Any]]:
    table = dict(PROVIDERS)
    if scripted_enabled():
        table[SCRIPTED] = _SCRIPTED_ENTRY
    return table


def provider_list() -> list[dict[str, Any]]:
    """The ``GET /harmonize/assistant/providers`` body: providers, their models, the default."""
    out = []
    for pid, entry in provider_table().items():
        out.append({
            "id": pid, "label": entry["label"], "needsKey": True,
            "keyHint": KEY_HINTS.get(pid, ""), "defaultModel": entry["models"][0]["id"],
            "models": [dict(m) for m in entry["models"]],
        })
    return out


def resolve(provider: str, model: str | None) -> tuple[str, str]:
    table = provider_table()
    if provider not in table:
        raise AssistantSetupError(f"Unknown provider '{provider}'. Providers: {', '.join(table)}.")
    ids = [m["id"] for m in table[provider]["models"]]
    chosen = model or ids[0]
    if chosen not in ids:
        raise AssistantSetupError(f"Unknown model '{chosen}' for {provider}. Models: {', '.join(ids)}.")
    return provider, chosen


ANTHROPIC_URL = "https://api.anthropic.com"
OPENAI_URL = "https://api.openai.com/v1"
OPENROUTER_URL = "https://openrouter.ai/api/v1"
MAX_KEY_CHARS = 512


def check_key(api_key: str | None) -> str:
    """The stripped key, or :class:`AssistantSetupError`: empty, longer than
    :data:`MAX_KEY_CHARS`, or not printable ASCII without spaces (no provider issues such keys)."""
    k = (api_key or "").strip()
    if not k:
        raise AssistantSetupError("An API key is required to run the assistant.")
    if len(k) > MAX_KEY_CHARS or not all("!" <= ch <= "~" for ch in k):
        raise AssistantSetupError("That does not look like an API key: a key is at most "
                                  f"{MAX_KEY_CHARS} printable characters with no spaces.")
    return k


def _no_env_org(provider: Any) -> None:
    """The OpenAI SDK reads OPENAI_ORG_ID / OPENAI_PROJECT_ID when they are not given, and sends
    them as headers: clear both so a server variable never attaches to a researcher's request."""
    client = provider.client
    client.organization = None
    client.project = None


def build_model(provider: str, model: str, api_key: str | None, *,
                _base_url: str | None = None) -> Model:
    """A Pydantic AI model for one request, holding ``api_key``. Never reads an env key (M2).

    Every base URL is explicit, so ``ANTHROPIC_BASE_URL`` / ``OPENAI_BASE_URL`` in the server
    environment cannot redirect a researcher's key. ``_base_url`` exists only so tests can aim a
    provider at a local stub; no route passes it.
    """
    if provider not in PROVIDERS:
        raise AssistantSetupError(f"Unknown provider '{provider}'.")
    api_key = check_key(api_key)
    if provider == "anthropic":
        from pydantic_ai.models.anthropic import AnthropicModel
        from pydantic_ai.providers.anthropic import AnthropicProvider
        return AnthropicModel(model, provider=AnthropicProvider(
            api_key=api_key, base_url=_base_url or ANTHROPIC_URL))
    if provider == "openrouter":
        from pydantic_ai.models.openrouter import OpenRouterModel
        from pydantic_ai.providers.openrouter import OpenRouterProvider
        prov = OpenRouterProvider(api_key=api_key, base_url=_base_url or OPENROUTER_URL,
                                  app_url=None, app_title="BioMapper review assistant")
        _no_env_org(prov)
        return OpenRouterModel(model, provider=prov)
    from pydantic_ai.models.openai import OpenAIChatModel
    from pydantic_ai.providers.openai import OpenAIProvider
    if provider == "gemini":
        # Gemini through its OpenAI-compatible endpoint: the native client needs httpx>=0.28.1,
        # which biomapper 1.9.0 excludes.
        prov = OpenAIProvider(api_key=api_key, base_url=_base_url or GEMINI_OPENAI_URL)
        _no_env_org(prov)
        return OpenAIChatModel(model, provider=prov)
    # OpenAI's reasoning models refuse tools over Chat Completions (live check 2026-12-10:
    # gpt-6.2-sol), so OpenAI itself goes through the Responses API.
    from pydantic_ai.models.openai import OpenAIResponsesModel
    prov = OpenAIProvider(api_key=api_key, base_url=_base_url or OPENAI_URL)
    _no_env_org(prov)
    return OpenAIResponsesModel(model, provider=prov)


_KEYISH = re.compile(r"\b(sk-[A-Za-z0-9_\-]{6,}|AIza[A-Za-z0-9_\-]{6,}|sk-ant-[A-Za-z0-9_\-]{6,})")


def scrub(text: str, key: str | None) -> str:
    """Remove the key, any 6+ character piece of it, and anything shaped like a provider key.

    Linear in ``len(text) + len(key)``: every 6-character window of the text that is also a
    window of the key is marked, and each run of marked characters becomes ``[key]`` (a 6+
    character piece of the key is exactly a run of overlapping key windows).
    """
    out = text
    k = (key or "").strip()
    if k:
        out = out.replace(k, "[key]")
        if len(k) >= 6 and len(out) >= 6:
            grams = {k[i:i + 6] for i in range(len(k) - 5)}
            marked = bytearray(len(out))
            for i in range(len(out) - 5):
                if out[i:i + 6] in grams:
                    marked[i:i + 6] = b"\x01" * 6
            if any(marked):
                parts, i = [], 0
                while i < len(out):
                    if marked[i]:
                        while i < len(out) and marked[i]:
                            i += 1
                        parts.append("[key]")
                    else:
                        parts.append(out[i])
                        i += 1
                out = "".join(parts)
    out = _KEYISH.sub("[key]", out)
    return re.sub(r"(\[key\])+", "[key]", out)


@dataclass
class ProviderFailure(Exception):
    """What the app shows: a kind, an HTTP status, and a message free of the key."""
    kind: str
    status: int | None
    message: str

    def __str__(self) -> str:
        return self.message


FIXED_MESSAGES = {
    "bad_key": "The provider rejected this API key. Check the key and the provider, then try again.",
    "rate_limited": "The provider is rate-limiting this key. Wait a minute and try again.",
    "out_of_credits": ("The provider says this key's account has no credits or quota left. "
                       "Add credits with the provider or use another key."),
    "provider_unreachable": "The provider could not be reached. Try again in a minute.",
}


def to_failure(exc: BaseException, key: str | None) -> ProviderFailure:
    """Map a provider exception to what the app shows. Never returns raw provider text with a key."""
    status = getattr(exc, "status_code", None)
    # Pydantic AI raises typed errors for what the provider explicitly said (a 401, OpenAI's
    # insufficient_quota, ...); none of them subclass ModelHTTPError, so check them first.
    if isinstance(exc, ModelAuthenticationError):
        kind = "bad_key"
    elif isinstance(exc, ModelQuotaExceededError):
        kind = "out_of_credits"
    elif isinstance(exc, ModelRateLimitError):
        kind = "rate_limited"
    elif isinstance(exc, (ModelConnectionError, ModelRequestTimeout, ModelUnavailableError)):
        kind = "provider_unreachable"
    elif isinstance(exc, (ModelRequestRejectedError, ModelServerError)):
        kind = "provider_error"
    elif isinstance(exc, ModelHTTPError):
        kind = ("bad_key" if status in (401, 403) else
                "rate_limited" if status == 429 else "provider_error")
    elif isinstance(exc, ModelAPIError):
        kind = "provider_unreachable"
    else:
        kind = "error"
    if status == 400 and "api key" in str(getattr(exc, "body", "")).lower():
        kind = "bad_key"  # Gemini answers a bad key with 400 INVALID_ARGUMENT (a typed rejection)
    if kind in FIXED_MESSAGES:
        return ProviderFailure(kind, status, FIXED_MESSAGES[kind])
    if kind == "provider_error":
        body = getattr(exc, "body", None)
        detail = scrub(f"{body}" if body is not None else "", key)[:300]
        msg = f"The provider returned an error (HTTP {status})."
        return ProviderFailure(kind, status, f"{msg} {detail}".strip())
    return ProviderFailure(kind, status, "The assistant stopped on an unexpected error.")
