"""The package's MCP review server, as the review assistant connects to it (spike #43, point 1).

:func:`review_server` builds the package's server over the app's jobs home with no folders from
the environment (``env_roots=[]``) and with the engine and Kestrel URLs set to an address nothing
listens on, so a connection can only serve what a finished run stored and never calls the live
engine (design 17.1). Which run a connection may touch is decided by the one folder its client
declares as an MCP root: :func:`run_root` for the run's ``runs/<upload_id>/``.
"""
from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from biomapper.mcp.config import ServerConfig
from biomapper.mcp.server import build_server
from mcp import Client, types

# Port 9 (discard) on loopback: nothing listens, so any live engine/Kestrel call fails fast.
DEAD_URL = "http://127.0.0.1:9"
REVIEW_TOOLS = ("list_review_items", "get_review_item", "get_candidates", "record_suggestion")
STORED_CANDIDATES = 10
# Lines of the assistant's prompt that carry the run's job id and the listed items as JSON.
JOB_MARKER = "JOB_ID: "
LISTED_MARKER = "LISTED_ITEMS_JSON: "


def review_server(home: Path) -> Any:
    cfg = ServerConfig(home=Path(home), env_roots=[], base_url=DEAD_URL, kestrel_url=DEAD_URL)
    return build_server(cfg)


def run_root(runs_root: Path, upload_id: str) -> Path:
    """The run's folder, refusing anything that is not one folder directly under ``runs_root``."""
    root = Path(runs_root).resolve()
    p = (root / upload_id).resolve(strict=True)
    if p.parent != root or not p.is_dir():
        raise ValueError("upload id escapes the runs folder")
    return p


def roots_callback(folder: Path):
    """An MCP SDK v2 ``list_roots_callback`` declaring exactly one folder."""
    async def cb(_ctx: Any) -> types.ListRootsResult:
        return types.ListRootsResult(roots=[types.Root(uri=folder.as_uri(), name="run")])
    return cb


class ReviewToolError(RuntimeError):
    """A review tool refused or failed. The message is the package's, for the end user."""


@asynccontextmanager
async def review_client(home: Path, folder: Path) -> AsyncIterator[Client]:
    """A direct (non-model) in-process connection that declares ``folder`` only."""
    async with Client(review_server(home), list_roots_callback=roots_callback(folder)) as c:
        yield c


async def call(client: Client, name: str, args: dict[str, Any]) -> dict[str, Any]:
    """Call one review tool; return its structured result or raise :class:`ReviewToolError`."""
    if name not in REVIEW_TOOLS:
        raise ReviewToolError(f"Tool {name!r} is not available.")
    r = await client.call_tool(name, args)
    if r.is_error:
        text = " ".join(getattr(c, "text", "") for c in r.content or []).strip()
        raise ReviewToolError(text or f"{name} failed.")
    out = dict(r.structured_content or {})
    out.pop("choices_path", None)  # an absolute server path (design 17.2)
    return out


async def all_items(client: Client, job_id: str) -> list[dict[str, Any]]:
    """Every review item of the run, in the package's impact order."""
    items: list[dict[str, Any]] = []
    offset: int | None = 0
    while offset is not None:
        page = await call(client, "list_review_items", {"job_id": job_id, "offset": offset, "limit": 50})
        items += page.get("items") or []
        offset = page.get("next_offset")
    return items
