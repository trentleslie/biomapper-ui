import { describe, expect, it } from "vitest";
import type { AssistantSuggestionData, HarmonizeReviewItemSummary, ReviewDecision, ReviewSuggestion } from "@workspace/api-client-react";
import {
  buildRows,
  DEFAULT_VIEW,
  eventLine,
  isDefaultFilter,
  liveStates,
  mergeSuggestions,
  pct,
  planBulk,
  reasonOptions,
  scopePlan,
  tally,
  visibleRows,
  type Row,
} from "./table-model";

const item = (ref: string, kind: "row" | "link", label: string, extra: Partial<HarmonizeReviewItemSummary> = {}): HarmonizeReviewItemSummary => ({
  ref,
  kind,
  impact: 1,
  label,
  reasons: kind === "link" ? ["ambiguous"] : ["uncorroborated"],
  engineChoice: kind === "row" ? "CHEBI:1" : null,
  nodes: kind === "link" ? ["RM:1", "RM:1"] : [],
  nRows: 1,
  cohorts: ["a"],
  evidence: "present",
  ...extra,
});

const stored = (ref: string, choice: string, at = "2026-12-11T10:00:00Z", id = `s-${ref}`): ReviewSuggestion => ({
  ref,
  kind: "row",
  label: ref,
  suggestionId: id,
  choice,
  choiceSource: "candidate",
  reason: `because ${ref}`,
  recordedAt: at,
  byAssistant: true,
  provider: "anthropic",
  model: "m",
  assistantRunId: "r1",
});

const live = (ref: string, choice: string, at: string, id = `l-${ref}`): AssistantSuggestionData => ({
  ref,
  suggestionId: id,
  choice,
  choiceSource: "candidate",
  reason: `live ${ref}`,
  provider: "scripted",
  model: "v1",
  recordedAt: at,
});

const decision = (ref: string, status: ReviewDecision["status"], extra: Partial<ReviewDecision> = {}): ReviewDecision => ({
  ref,
  status,
  answer: status === "settled" ? "same" : null,
  suggestionId: null,
  matchesSuggestion: null,
  note: "",
  decidedAt: "2026-12-11T11:00:00Z",
  ...extra,
});

const ITEMS = [item("a", "link", "Creatinine | Creatinine"), item("b", "row", "Fish oil"), item("c", "row", "Omega-3", { reasons: ["contradicted"] }), item("d", "link", "Cholesterol | Cholesterol")];

describe("mergeSuggestions", () => {
  it("keeps stored suggestions and lays newer live ones over them", () => {
    const m = mergeSuggestions(
      new Map([["a", stored("a", "same")], ["b", stored("b", "CHEBI:1", "2026-12-11T10:00:00Z")]]),
      [live("b", "none", "2026-12-11T10:05:00Z"), live("c", "CHEBI:2", "2026-12-11T10:06:00Z")],
    );
    expect(m.get("a")).toMatchObject({ choice: "same", fromThisRun: false });
    expect(m.get("b")).toMatchObject({ choice: "none", fromThisRun: true, provider: "scripted" });
    expect(m.get("c")).toMatchObject({ choice: "CHEBI:2", fromThisRun: true });
  });

  it("an older live arrival does not replace a newer stored one", () => {
    const m = mergeSuggestions(new Map([["b", stored("b", "CHEBI:9", "2026-12-11T12:00:00Z")]]), [live("b", "none", "2026-12-11T10:00:00Z")]);
    expect(m.get("b")?.choice).toBe("CHEBI:9");
  });

  it("marks a stored suggestion from this run (same id) as from this run", () => {
    const m = mergeSuggestions(new Map([["b", stored("b", "none", "2026-12-11T10:05:00Z", "x1")]]), [live("b", "none", "2026-12-11T10:05:00Z", "x1")]);
    expect(m.get("b")?.fromThisRun).toBe(true);
  });
});

describe("liveStates", () => {
  const listed = ITEMS.map((i, n) => ({ ref: i.ref, kind: i.kind, label: i.label, evidence: "present", engineChoice: null, position: n }));
  it("marks queued, working and done while a run is active", () => {
    const s = liveStates(
      { listed, suggestions: [live("a", "same", "t")], toolCalls: [{ tool: "get_review_item", refs: ["b"], outcome: "ok", message: "" }] },
      true,
    );
    expect(s.get("a")).toBe("done");
    expect(s.get("b")).toBe("working");
    expect(s.get("c")).toBe("queued");
  });
  it("drops unhandled items once the run has ended", () => {
    const s = liveStates({ listed, suggestions: [live("a", "same", "t")], toolCalls: [] }, false);
    expect([...s.keys()]).toEqual(["a"]);
  });
});

describe("filters and sort", () => {
  const sugg = mergeSuggestions(new Map([["a", stored("a", "same")], ["b", stored("b", "CHEBI:1")]]), []);
  const decs = new Map([
    ["a", decision("a", "settled", { matchesSuggestion: true })],
    ["c", decision("c", "send_to_expert", { note: "ask Mike" })],
  ]);
  const rows = buildRows(ITEMS, sugg, decs);

  it("filters by kind, suggestion, decision, reason and search", () => {
    const refs = (v: Partial<typeof DEFAULT_VIEW>) => visibleRows(rows, { ...DEFAULT_VIEW, ...v }).map((r) => r.item.ref);
    expect(refs({ kind: "link" })).toEqual(["a", "d"]);
    expect(refs({ suggestion: "none" })).toEqual(["c", "d"]);
    expect(refs({ decision: "none" })).toEqual(["b", "d"]);
    expect(refs({ decision: "decided" })).toEqual(["a", "c"]);
    expect(refs({ decision: "agrees" })).toEqual(["a"]);
    expect(refs({ decision: "differs" })).toEqual([]);
    expect(refs({ reason: "contradicted" })).toEqual(["c"]);
    expect(refs({ search: "ask mike" })).toEqual(["c"]);
    expect(refs({ search: "fish" })).toEqual(["b"]);
  });

  it("sorts and keeps impact order for ties", () => {
    const byLabel = visibleRows(rows, { ...DEFAULT_VIEW, sortKey: "label" }).map((r) => r.item.ref);
    expect(byLabel).toEqual(["d", "a", "b", "c"]);
    const byDecisionDesc = visibleRows(rows, { ...DEFAULT_VIEW, sortKey: "decision", sortDir: "desc" }).map((r) => r.item.ref);
    expect(byDecisionDesc).toEqual(["a", "c", "b", "d"]);
  });

  it("knows the default filter and the reasons on offer", () => {
    expect(isDefaultFilter(DEFAULT_VIEW)).toBe(true);
    expect(isDefaultFilter({ ...DEFAULT_VIEW, search: "  " })).toBe(true);
    expect(isDefaultFilter({ ...DEFAULT_VIEW, kind: "row" })).toBe(false);
    expect(reasonOptions(ITEMS)).toEqual(["ambiguous", "contradicted", "uncorroborated"]);
  });

  it("tallies decisions and suggestions", () => {
    expect(tally(rows)).toEqual({ total: 4, settled: 1, sendToExpert: 1, left: 0, undecided: 2, suggested: 2, agrees: 1, differs: 0 });
    expect(pct(1, 3)).toBe(33.3);
    expect(pct(1, 0)).toBe(0);
  });
});

describe("scopePlan", () => {
  const ctx = { selected: ["a", "b"], shown: ["a", "b", "c"], maxItems: 2 };
  it("maps each choice to the request scope", () => {
    expect(scopePlan("all", ctx)).toEqual({ scope: {}, blocked: null });
    expect(scopePlan("link", ctx).scope).toEqual({ kind: "link" });
    expect(scopePlan("unsuggested", ctx).scope).toEqual({ unsuggestedOnly: true });
    expect(scopePlan("selected", ctx)).toEqual({ scope: { refs: ["a", "b"] }, blocked: null });
  });
  it("blocks an empty or oversized list in words", () => {
    expect(scopePlan("shown", ctx).blocked).toMatch(/at most 2/);
    expect(scopePlan("selected", { ...ctx, selected: [] }).blocked).toBe("No rows checked.");
  });
});

describe("planBulk", () => {
  const sugg = mergeSuggestions(new Map([["a", stored("a", "same")], ["b", stored("b", "CHEBI:1")]]), []);
  const decs = new Map([["b", decision("b", "left", { note: "keep me" })]]);
  const rows: Row[] = buildRows(ITEMS, sugg, decs);

  it("settle with suggestion: sends every item in bulk, keeps notes one by one, counts the unsuggested", () => {
    const p = planBulk({ type: "suggestion" }, rows, "");
    expect(p.useSuggestion).toBe(true);
    expect(p.bulkRefs).toEqual(["a", "c", "d"]);
    expect(p.singles).toEqual([{ ref: "b", answer: "CHEBI:1", note: "keep me" }]);
    expect(p.skippedNoSuggestion).toBe(2);
  });

  it("a bulk note goes on every item", () => {
    const p = planBulk({ type: "status", status: "send_to_expert" }, rows, " check ");
    expect(p).toMatchObject({ status: "send_to_expert", note: "check", bulkRefs: ["a", "b", "c", "d"], singles: [] });
  });

  it("a link answer applies to links only", () => {
    const p = planBulk({ type: "answer", kind: "link", answer: "different" }, rows, "");
    expect(p).toMatchObject({ status: "settled", answer: "different", bulkRefs: ["a", "d"], skippedOtherKind: 2 });
  });
});

describe("eventLine", () => {
  const labels = new Map([["a", "Creatinine"]]);
  it("writes events as plain sentences and hides progress", () => {
    expect(eventLine({ event: "suggestion", data: live("a", "same", "t") }, labels)?.text).toBe("Suggested Same thing for Creatinine. Reason: live a");
    expect(eventLine({ event: "progress", data: { handled: 1, listed: 2 } }, labels)).toBeNull();
    expect(eventLine({ event: "error", data: { kind: "bad_key", message: "The provider rejected this API key." } }, labels)).toEqual({ tone: "error", text: "The provider rejected this API key." });
    expect(eventLine({ event: "done", data: { reason: "stopped", handled: 1, listed: 2, notHandled: 1 } }, labels)?.text).toMatch(/stopped by you/);
  });
});
