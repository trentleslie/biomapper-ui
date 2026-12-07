"""Record/replay proxy for the BioMapper engine and Kestrel (from spike #43, point 4a).

Used to build the invented review examples (``services/review_examples.py``) offline.

A local HTTP server on 127.0.0.1. Point ``HarmonizeJobs(base_url=..., kestrel_url=...)`` at it:

    base_url    = f"{proxy.url}/engine"   (upstream https://biomapper.expertintheloop.io/api/v1)
    kestrel_url = f"{proxy.url}/kestrel"  (upstream https://kestrel.krakenkg.com/api)

Record mode forwards each request upstream and appends (request key -> response) to a cassette.
Replay mode answers from the cassette only and returns 599 for anything it has not seen, so a
replayed run can never reach the network. The key is method + path + query + sha256 of the
canonical JSON body, so it does not depend on host, port, user or file paths.
"""
from __future__ import annotations

import hashlib
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import httpx

UPSTREAMS = {
    "engine": "https://biomapper.expertintheloop.io/api/v1",
    "kestrel": "https://kestrel.krakenkg.com/api",
}
_DROP = {"content-encoding", "transfer-encoding", "content-length", "connection"}


def request_key(method: str, path: str, body: bytes) -> str:
    digest = ""
    if body:
        try:
            canon = json.dumps(json.loads(body), sort_keys=True, separators=(",", ":")).encode()
        except ValueError:
            canon = body
        digest = hashlib.sha256(canon).hexdigest()[:24]
    return f"{method} {path} {digest}".strip()


class Cassette:
    def __init__(self, path: Path, mode: str) -> None:
        self.path, self.mode = Path(path), mode
        self.lock = threading.Lock()
        self.entries: dict[str, list[dict[str, Any]]] = {}
        self.cursor: dict[str, int] = {}
        self.misses: list[str] = []
        if mode == "replay":
            self.entries = json.loads(self.path.read_text())["entries"]

    def save(self) -> None:
        if self.mode == "record":
            self.path.write_text(json.dumps({"entries": self.entries}, indent=1, sort_keys=True))

    def take(self, key: str) -> dict[str, Any] | None:
        with self.lock:
            seen = self.entries.get(key)
            if not seen:
                self.misses.append(key)
                return None
            i = self.cursor.get(key, 0)
            self.cursor[key] = i + 1
            return seen[min(i, len(seen) - 1)]

    def put(self, key: str, resp: dict[str, Any]) -> None:
        with self.lock:
            self.entries.setdefault(key, []).append(resp)


# Record mode only: the public engine answers bursts with 429, which the runner records as failed
# evidence. Space requests out and retry a 429/503 after a pause, so the cassette keeps the answer.
RECORD_MIN_GAP_S = 1.0
RECORD_RETRY_WAITS_S = (15, 30, 45, 60)
_record_lock = threading.Lock()
_last_sent = [0.0]


def _forward(upstream: httpx.Client, method: str, url: str, body: bytes,
             headers: dict[str, str]) -> httpx.Response:
    for wait in (0, *RECORD_RETRY_WAITS_S):
        if wait:
            time.sleep(wait)
        with _record_lock:
            gap = time.monotonic() - _last_sent[0]
            if gap < RECORD_MIN_GAP_S:
                time.sleep(RECORD_MIN_GAP_S - gap)
            _last_sent[0] = time.monotonic()
        r = upstream.request(method, url, content=body, headers=headers)
        if r.status_code not in (429, 503):
            return r
    return r


def _handler(cassette: Cassette, upstream: httpx.Client | None):
    class H(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *a: Any) -> None:  # quiet
            pass

        def _do(self) -> None:
            body = self.rfile.read(int(self.headers.get("content-length") or 0))
            key = request_key(self.command, self.path, body)
            if cassette.mode == "record":
                prefix, _, rest = self.path.lstrip("/").partition("/")
                url = f"{UPSTREAMS[prefix]}/{rest}"
                headers = {k: v for k, v in self.headers.items()
                           if k.lower() in ("content-type", "accept", "user-agent")}
                r = _forward(upstream, self.command, url, body, headers)
                resp = {"status": r.status_code, "body": r.text,
                        "headers": {k: v for k, v in r.headers.items() if k.lower() not in _DROP}}
                cassette.put(key, resp)
            else:
                resp = cassette.take(key) or {
                    "status": 599, "headers": {"content-type": "application/json"},
                    "body": json.dumps({"detail": f"not in cassette: {key}"})}
            data = resp["body"].encode()
            self.send_response(resp["status"])
            for k, v in resp["headers"].items():
                self.send_header(k, v)
            self.send_header("content-length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        do_GET = do_POST = _do

    return H


class CassetteProxy:
    def __init__(self, cassette_path: Path, mode: str) -> None:
        assert mode in ("record", "replay")
        self.cassette = Cassette(cassette_path, mode)
        self._upstream = httpx.Client(timeout=900) if mode == "record" else None
        self._srv = ThreadingHTTPServer(("127.0.0.1", 0), _handler(self.cassette, self._upstream))
        self.url = f"http://127.0.0.1:{self._srv.server_address[1]}"
        self._t = threading.Thread(target=self._srv.serve_forever, daemon=True)

    def __enter__(self) -> CassetteProxy:
        self._t.start()
        return self

    def __exit__(self, *exc: Any) -> None:
        self._srv.shutdown()
        self._srv.server_close()
        self.cassette.save()
        if self._upstream:
            self._upstream.close()
