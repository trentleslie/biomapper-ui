"""Shared helpers for the review assistant tests: an app client on the real job runner, the
invented review examples, SSE parsing, a scripted-model plan, and a stub LLM provider."""
from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

U1 = {"x-clerk-user-id": "user-1"}
U2 = {"x-clerk-user-id": "user-2"}
# Fake strings only: never a real key.
CANARY = "sk-FAKE-canary-7f3a9c1e5b2d4086NOTAREALKEY"
ENV_CANARY = "sk-ENV-CANARY-must-never-be-sent-000000000000"
# The scripted provider takes a key like a real one (dummy strings; prefixes in assistant_providers).
SCRIPTED_KEY = "scripted-ok-dummy-key"
KEY_ENV_VARS = ("ANTHROPIC_API_KEY", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "GEMINI_API_KEY",
                "GOOGLE_API_KEY")


def make_client(tmp_path: Path, monkeypatch) -> TestClient:
    from services.database import database

    monkeypatch.setattr(database, "_path", tmp_path / "review.db")
    from main import app

    return TestClient(app)


def build_example(client: TestClient, kind: str = "review_small", headers=U1) -> str:
    r = client.post("/harmonize/example", json={"kind": kind}, headers=headers)
    assert r.status_code == 200, r.text
    assert r.json()["state"] == "complete"
    return r.json()["jobId"]


def write_plan(path: Path, overrides: dict[str, Any] | None = None, pace: float = 0.0) -> Path:
    path.write_text(json.dumps({"paceSeconds": pace, "overrides": overrides or {}}))
    return path


def parse_sse(text: str) -> list[tuple[str, dict[str, Any]]]:
    events = []
    for block in text.split("\n\n"):
        name, data = None, None
        for line in block.splitlines():
            if line.startswith("event: "):
                name = line[len("event: "):]
            elif line.startswith("data: "):
                data = json.loads(line[len("data: "):])
        if name is not None:
            events.append((name, data))
    return events


def run_assistant(client: TestClient, job_id: str, body: dict[str, Any], headers=U1,
                  key: str | None = None) -> tuple[int, str]:
    h = dict(headers)
    if key is None and body.get("provider") == "scripted":
        key = SCRIPTED_KEY
    if key is not None:
        h["x-provider-key"] = key
    with client.stream("POST", f"/harmonize/runs/{job_id}/assistant/runs", json=body,
                       headers=h) as s:
        return s.status_code, "".join(s.iter_text())


class StubProvider:
    """A local OpenAI-compatible chat endpoint.

    ``ok``: asks for one ``list_review_items`` call, then answers in text. ``deny``: 401 with the
    key echoed in full and in part (as OpenAI does). ``boom``: 500 echoing the key.
    Every request's key is recorded in ``seen``.
    """

    def __init__(self, mode: str, job_id: str = "") -> None:
        self.seen: list[dict[str, Any]] = []
        stub = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["content-length"])) or b"{}")
                key = (self.headers.get("x-api-key")
                       or (self.headers.get("authorization") or "").removeprefix("Bearer "))
                stub.seen.append({"path": self.path, "key": key, "body": body,
                                  "headers": {k.lower(): v for k, v in self.headers.items()}})
                if mode == "deny":
                    status, out = 401, {"error": {
                        "type": "authentication_error", "code": "invalid_api_key",
                        "message": f"Incorrect API key provided: {key}. ({key[:8]}****{key[-4:]})"}}
                elif mode == "boom":
                    status, out = 500, {"error": {"message": f"upstream exploded near {key[3:20]}"}}
                else:
                    has_tool = any(m.get("role") == "tool" for m in body.get("messages", []))
                    msg = ({"role": "assistant", "content": "Listed the items."} if has_tool else
                           {"role": "assistant", "content": None, "tool_calls": [{
                               "id": "call_1", "type": "function", "function": {
                                   "name": "list_review_items",
                                   "arguments": json.dumps({"job_id": job_id})}}]})
                    status, out = 200, {
                        "id": "x", "object": "chat.completion", "created": 0,
                        "model": body["model"],
                        "choices": [{"index": 0, "message": msg,
                                     "finish_reason": "stop" if has_tool else "tool_calls"}],
                        "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}}
                data = json.dumps(out).encode()
                self.send_response(status)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

        self.srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.url = f"http://127.0.0.1:{self.srv.server_address[1]}"
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def close(self) -> None:
        self.srv.shutdown()
        self.srv.server_close()
