"""#44: the invented review examples build offline under the real runner, and the scripted model
(harness only) drives the real tools with its evidence rule and plan overrides."""
from __future__ import annotations

import pytest

from services.review_examples import EXAMPLES_DIR, REVIEW_EXAMPLES, build_example_run
from services.review_server import all_items, review_client, run_root
from tests.review_fixtures import U1, build_example, make_client

pytestmark = pytest.mark.real_harmonize


@pytest.fixture
def client(tmp_path, monkeypatch):
    with make_client(tmp_path, monkeypatch) as c:
        yield c


def test_examples_are_labelled_invented_and_pinned():
    for kind in REVIEW_EXAMPLES:
        d = EXAMPLES_DIR / kind
        assert "Invented" in (d / "SOURCE.md").read_text()
        assert "biomapper" in (d / "PINS.md").read_text() and "1.9.0" in (d / "PINS.md").read_text()
        assert (d / "cassette.json").is_file()


async def _build(root, kind, uid):
    run_dir = root / "runs" / uid
    for sub in ("inputs", "out", "store"):
        (run_dir / sub).mkdir(parents=True)
    st = await build_example_run(kind, home=root / "home", runs_root=root / "runs", run_dir=run_dir)
    async with review_client(root / "home", run_root(root / "runs", uid)) as c:
        return st, await all_items(c, st.job_id)


@pytest.mark.asyncio
@pytest.mark.parametrize("kind,total,links", [("review_small", 15, 4), ("review_large", 59, 21)])
async def test_example_builds_offline_with_counts(tmp_path, kind, total, links):
    st, items = await _build(tmp_path / "a", kind, "x1")
    assert st.state == "complete"
    assert len(items) == total and sum(i["kind"] == "link" for i in items) == links
    assert all(i["evidence"] in ("present", "names_captured") for i in items)
    # Lower bounds from the design: small 12-20, large 40-60 with at least 10 links.
    assert (12 <= total <= 20) if kind == "review_small" else (40 <= total <= 60 and links >= 10)


@pytest.mark.asyncio
async def test_example_is_the_same_at_another_path(tmp_path):
    _, a = await _build(tmp_path / "first", "review_small", "x1")
    _, b = await _build(tmp_path / "second" / "deeper", "review_small", "y2")
    strip = lambda items: [(i["kind"], i["label"], i["evidence"], i["engine_choice"]) for i in items]  # noqa: E731
    assert strip(a) == strip(b)


def test_example_route_records_an_owned_finished_run(client):
    job = build_example(client)
    runs = client.get("/harmonize/runs", headers=U1).json()
    assert [r["jobId"] for r in runs] == [job]
    assert runs[0]["labels"] == ["invented_small_a", "invented_small_b"]
    assert client.get(f"/harmonize/runs/{job}", headers={"x-clerk-user-id": "user-2"}).status_code == 404
