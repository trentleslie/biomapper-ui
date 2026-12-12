"""#47: candidates, suggestions with authorship, decisions (a record only, M13), the
review_items export table, ownership on every new route (M4), and the OpenAPI contract."""
from __future__ import annotations

import csv
import hashlib
import io
import json
from pathlib import Path

import pytest

from services import assistant_providers, harmonize_storage
from services.assistant import registry
from tests.review_fixtures import (
    U1,
    U2,
    build_example,
    make_client,
    parse_sse,
    run_assistant,
    write_plan,
)

pytestmark = pytest.mark.real_harmonize


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv(assistant_providers.SCRIPTED_PLAN_ENV,
                       str(write_plan(tmp_path / "plan.json")))
    with make_client(tmp_path, monkeypatch) as c:
        yield c
    assert not registry.runs


@pytest.fixture
def reviewed(client):
    """A small example run with a suggestion on every item from the scripted model."""
    job = build_example(client)
    status, body = run_assistant(client, job, {"provider": "scripted"})
    assert status == 200 and parse_sse(body)[-1][1]["notHandled"] == 0
    items = client.get(f"/harmonize/runs/{job}/review-items?limit=50", headers=U1).json()["items"]
    return job, items


def _snapshot(root: Path) -> dict[str, str]:
    return {str(p.relative_to(root)): hashlib.sha256(p.read_bytes()).hexdigest()
            for p in sorted(root.rglob("*")) if p.is_file()}


def test_every_new_route_is_owner_only(client, reviewed):
    job, items = reviewed
    ref = items[0]["ref"]
    calls = [
        ("post", f"/harmonize/runs/{job}/assistant/runs", {"provider": "scripted"}),
        ("post", f"/harmonize/runs/{job}/assistant/runs/arun-x/stop", None),
        ("get", f"/harmonize/runs/{job}/review-items/{ref}/candidates", None),
        ("get", f"/harmonize/runs/{job}/suggestions", None),
        ("get", f"/harmonize/runs/{job}/decisions", None),
        ("put", f"/harmonize/runs/{job}/decisions/{ref}", {"status": "left"}),
        ("post", f"/harmonize/runs/{job}/decisions/bulk", {"refs": [ref], "status": "left"}),
        ("post", f"/harmonize/runs/{job}/decisions/clear", {}),
        ("get", f"/harmonize/runs/{job}/export?table=review_items&format=json", None),
    ]
    for method, path, body in calls:
        kw = {"json": body} if body is not None else {}
        r = getattr(client, method)(path, headers=U2, **kw)
        assert r.status_code == 404, (path, r.status_code)
        r = getattr(client, method)(path, **kw)
        assert r.status_code == 400, (path, r.status_code)  # no identity header
    assert client.get(f"/harmonize/runs/{job}/decisions", headers=U1).json()["decisions"] == []


def test_candidates_are_stored_only(client, reviewed):
    job, items = reviewed
    row = next(i for i in items if i["kind"] == "row" and i["evidence"] == "present")
    link = next(i for i in items if i["kind"] == "link")
    body = client.get(f"/harmonize/runs/{job}/review-items/{row['ref']}/candidates", headers=U1).json()
    assert body["status"] == "present" and len(body["candidates"]) == 10
    assert set(body["candidates"][0]) == {"curie", "name", "score", "categories", "synonyms"}
    body = client.get(f"/harmonize/runs/{job}/review-items/{link['ref']}/candidates", headers=U1).json()
    assert body["candidates"] == [] and body["kind"] == "link"
    assert client.get(f"/harmonize/runs/{job}/review-items/nope/candidates", headers=U1).status_code == 404


def test_suggestions_carry_authorship(client, reviewed):
    job, items = reviewed
    sugg = client.get(f"/harmonize/runs/{job}/suggestions", headers=U1).json()["suggestions"]
    assert [s["ref"] for s in sugg] == [i["ref"] for i in items]
    assert all(s["byAssistant"] and s["provider"] == "scripted" and s["model"] == "scripted-v1"
               and s["assistantRunId"].startswith("arun-") and s["reason"] for s in sugg)


def test_decisions_validate_and_record(client, reviewed):
    job, items = reviewed
    link = next(i for i in items if i["kind"] == "link")
    row = next(i for i in items if i["kind"] == "row" and i["engineChoice"])
    cands = client.get(f"/harmonize/runs/{job}/review-items/{row['ref']}/candidates", headers=U1).json()
    url = f"/harmonize/runs/{job}/decisions"
    sugg = {s["ref"]: s for s in client.get(f"/harmonize/runs/{job}/suggestions", headers=U1).json()["suggestions"]}
    d = client.put(f"{url}/{link['ref']}", json={"status": "settled", "answer": "same", "note": "ok"},
                   headers=U1).json()
    assert d["answer"] == "same" and d["suggestionId"] == sugg[link["ref"]]["suggestionId"]
    assert d["matchesSuggestion"] == (sugg[link["ref"]]["choice"] == "same")
    for answer in (cands["candidates"][3]["curie"], row["engineChoice"], "none"):
        d = client.put(f"{url}/{row['ref']}", json={"status": "settled", "answer": answer},
                       headers=U1).json()
        assert d["answer"] == answer
    bad = [
        (link["ref"], {"status": "settled", "answer": "maybe"}),
        (row["ref"], {"status": "settled", "answer": "CHEBI:0000000"}),
        (row["ref"], {"status": "settled"}),
        (row["ref"], {"status": "left", "answer": "none"}),
        (row["ref"], {"status": "done"}),
        (row["ref"], {"status": "left", "note": "x" * 2001}),
        ("jref-unknown", {"status": "left"}),
    ]
    for ref, body in bad:
        assert client.put(f"{url}/{ref}", json=body, headers=U1).status_code == 400, body
    d = client.put(f"{url}/{row['ref']}", json={"status": "send_to_expert", "note": "ask"}, headers=U1).json()
    assert d["status"] == "send_to_expert" and d["answer"] is None and d["matchesSuggestion"] is None
    all_ = client.get(url, headers=U1).json()["decisions"]
    assert {x["ref"] for x in all_} == {link["ref"], row["ref"]}
    # Bulk: take the suggestions as answers; then clear some, then all.
    refs = [i["ref"] for i in items]
    b = client.post(f"{url}/bulk", json={"refs": refs, "status": "settled", "useSuggestion": True},
                    headers=U1).json()
    assert b["skipped"] == [] and len(b["decisions"]) == len(refs)
    assert all(x["matchesSuggestion"] is True for x in b["decisions"])
    assert client.post(f"{url}/bulk", json={"refs": refs, "status": "left", "useSuggestion": True},
                       headers=U1).status_code == 400
    left = client.post(f"{url}/clear", json={"refs": refs[:5]}, headers=U1).json()["decisions"]
    assert len(left) == len(refs) - 5
    assert client.post(f"{url}/clear", json={}, headers=U1).json()["decisions"] == []


def test_bulk_without_a_note_keeps_each_existing_note(client, reviewed):
    job, items = reviewed
    url = f"/harmonize/runs/{job}/decisions"
    a, b, c = (i["ref"] for i in items[:3])
    client.put(f"{url}/{a}", json={"status": "left", "note": "keep me"}, headers=U1)
    client.put(f"{url}/{b}", json={"status": "send_to_expert", "note": "and me"}, headers=U1)

    def notes() -> dict[str, str]:
        return {d["ref"]: d["note"] for d in client.get(url, headers=U1).json()["decisions"]}

    # No note in the request (absent, then null): every item keeps the note it had.
    r = client.post(f"{url}/bulk", json={"refs": [a, b, c], "status": "send_to_expert"}, headers=U1)
    assert r.status_code == 200
    assert notes() == {a: "keep me", b: "and me", c: ""}
    r = client.post(f"{url}/bulk", json={"refs": [a, b], "status": "settled", "useSuggestion": True,
                                         "note": None}, headers=U1)
    assert r.status_code == 200 and r.json()["skipped"] == []
    assert notes()[a] == "keep me" and notes()[b] == "and me"
    # A note in the request replaces the notes; an explicit empty string clears them.
    client.post(f"{url}/bulk", json={"refs": [a, c], "status": "left", "note": "new"}, headers=U1)
    assert notes() == {a: "new", b: "and me", c: "new"}
    client.post(f"{url}/bulk", json={"refs": [a, b], "status": "left", "note": ""}, headers=U1)
    assert notes() == {a: "", b: "", c: "new"}


def test_decisions_change_no_identifier_link_or_flag(client, reviewed):
    """M13: a decision is a record only. Nothing on disk under the harmonize home changes, the
    report, review items, items and flags read the same, and harmonize_flags stays empty."""
    job, items = reviewed
    home = Path(harmonize_storage.HARMONIZE_HOME)
    before = _snapshot(home)
    report = client.get(f"/harmonize/runs/{job}/report", headers=U1).json()
    review = client.get(f"/harmonize/runs/{job}/review-items?limit=50", headers=U1).json()
    flag_items = client.get(f"/harmonize/runs/{job}/items?limit=1000", headers=U1).json()
    exports = {t: client.get(f"/harmonize/runs/{job}/export?table={t}&format=json", headers=U1).content
               for t in ("links", "groups", "review", "unresolved", "eitl_pairs")}
    url = f"/harmonize/runs/{job}/decisions"
    refs = [i["ref"] for i in items]
    client.post(f"{url}/bulk", json={"refs": refs, "status": "settled", "useSuggestion": True}, headers=U1)
    link = next(i for i in items if i["kind"] == "link")
    client.put(f"{url}/{link['ref']}", json={"status": "settled", "answer": "different"}, headers=U1)
    client.post(f"{url}/bulk", json={"refs": refs[5:], "status": "send_to_expert"}, headers=U1)
    client.post(f"{url}/clear", json={"refs": refs[:2]}, headers=U1)
    assert _snapshot(home) == before
    assert client.get(f"/harmonize/runs/{job}/report", headers=U1).json() == report
    assert client.get(f"/harmonize/runs/{job}/review-items?limit=50", headers=U1).json() == review
    assert client.get(f"/harmonize/runs/{job}/items?limit=1000", headers=U1).json() == flag_items
    for t, body in exports.items():
        assert client.get(f"/harmonize/runs/{job}/export?table={t}&format=json", headers=U1).content == body


@pytest.mark.parametrize("fmt", ["csv", "tsv", "json"])
def test_review_items_export(client, reviewed, fmt):
    from services.review_records import REVIEW_ITEMS_COLUMNS

    job, items = reviewed
    link = next(i for i in items if i["kind"] == "link")
    client.put(f"/harmonize/runs/{job}/decisions/{link['ref']}",
               json={"status": "settled", "answer": "same", "note": "=cmd|' /C calc'!A0"}, headers=U1)
    r = client.get(f"/harmonize/runs/{job}/export?table=review_items&format={fmt}", headers=U1)
    assert r.status_code == 200
    assert 'review_items.' + fmt in r.headers["content-disposition"]
    if fmt == "json":
        rows = json.loads(r.content)
        assert list(rows[0]) == REVIEW_ITEMS_COLUMNS
    else:
        rows = list(csv.DictReader(io.StringIO(r.text), delimiter="," if fmt == "csv" else "\t"))
        assert list(rows[0]) == REVIEW_ITEMS_COLUMNS
    assert [x["ref"] for x in rows] == [i["ref"] for i in items]
    first = next(x for x in rows if x["ref"] == link["ref"])
    assert first["assistant_provider"] == "scripted" and first["assistant_reason"]
    assert first["decision_status"] == "settled" and first["decision_answer"] == "same"
    if fmt != "json":
        assert first["decision_note"].startswith("'=")  # spreadsheet formula neutralized
    assert str(harmonize_storage.HARMONIZE_HOME) not in r.text


def test_unknown_table_lists_review_items(client, reviewed):
    job, _ = reviewed
    r = client.get(f"/harmonize/runs/{job}/export?table=nope&format=csv", headers=U1)
    assert r.status_code == 400 and "review_items" in r.json()["detail"]


def test_bodies_and_stream_events_match_the_openapi_spec(client):
    """Every new route's 200 body, and every stream event, validates against openapi.yaml."""
    from jsonschema import Draft202012Validator

    from tests.test_harmonize_openapi_conformance import COMPONENTS, check

    job = build_example(client)
    status, body = run_assistant(client, job, {"provider": "scripted", "scope": {"kind": "link"}})
    events = parse_sse(body)
    validator = Draft202012Validator({"$ref": "#/components/schemas/AssistantStreamEvent",
                                      "components": COMPONENTS})
    for name, data in events:
        errors = list(validator.iter_errors({"event": name, "data": data}))
        assert not errors, (name, [e.message[:200] for e in errors])
    assert {n for n, _ in events} >= {"started", "tool_call", "suggestion", "progress", "text", "done"}
    items = client.get(f"/harmonize/runs/{job}/review-items?limit=50", headers=U1).json()["items"]
    row = next(i for i in items if i["kind"] == "row")
    link = next(i for i in items if i["kind"] == "link")
    base = "/harmonize/runs/{jobId}"
    check("get", "/harmonize/assistant/providers",
          client.get("/harmonize/assistant/providers", headers=U1).json())
    check("get", base + "/review-items/{ref}/candidates",
          client.get(f"/harmonize/runs/{job}/review-items/{row['ref']}/candidates", headers=U1).json())
    check("get", base + "/review-items/{ref}/candidates",
          client.get(f"/harmonize/runs/{job}/review-items/{link['ref']}/candidates", headers=U1).json())
    check("get", base + "/suggestions", client.get(f"/harmonize/runs/{job}/suggestions", headers=U1).json())
    check("put", base + "/decisions/{ref}",
          client.put(f"/harmonize/runs/{job}/decisions/{link['ref']}",
                     json={"status": "settled", "answer": "same"}, headers=U1).json())
    check("put", base + "/decisions/{ref}",
          client.put(f"/harmonize/runs/{job}/decisions/{row['ref']}",
                     json={"status": "left"}, headers=U1).json())
    check("post", base + "/decisions/bulk",
          client.post(f"/harmonize/runs/{job}/decisions/bulk",
                      json={"refs": [i["ref"] for i in items], "status": "settled",
                            "useSuggestion": True}, headers=U1).json())
    check("get", base + "/decisions", client.get(f"/harmonize/runs/{job}/decisions", headers=U1).json())
    check("post", base + "/decisions/clear",
          client.post(f"/harmonize/runs/{job}/decisions/clear", json={"refs": [row["ref"]]},
                      headers=U1).json())
    check("post", "/harmonize/example", client.get(f"/harmonize/runs/{job}", headers=U1).json())


def test_export_match_uses_the_exported_suggestion():
    """decision_matches_assistant compares with the latest suggestion (the assistant_* columns);
    the suggestion current at decision time is decision_suggestion_id."""
    from services.review_records import REVIEW_ITEMS_COLUMNS, review_item_rows

    items = [{"ref": "r1", "kind": "row", "label": "x", "engine_choice": "A:1"},
             {"ref": "r2", "kind": "row", "label": "y", "engine_choice": "A:2"}]
    latest = {"r1": {"suggestion_id": "sugg-new", "choice": "A:1", "rationale": "r"},
              "r2": {"suggestion_id": "sugg-2", "choice": "none", "rationale": "r"}}
    decisions = {
        # Decided against an older suggestion ("none"); the latest now agrees with the answer.
        "r1": {"status": "settled", "answer": "A:1", "suggestion_id": "sugg-old",
               "matches_suggestion": False},
        "r2": {"status": "left", "answer": None, "suggestion_id": "sugg-2",
               "matches_suggestion": None},
    }
    rows = review_item_rows(items, {}, latest, {}, decisions)
    assert list(rows[0]) == REVIEW_ITEMS_COLUMNS
    assert rows[0]["assistant_suggestion_id"] == "sugg-new"
    assert rows[0]["decision_matches_assistant"] == "true"
    assert rows[0]["decision_suggestion_id"] == "sugg-old"
    assert rows[1]["decision_matches_assistant"] == ""
    assert rows[1]["decision_suggestion_id"] == "sugg-2"
