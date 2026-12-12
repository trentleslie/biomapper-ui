import { describe, expect, it } from "vitest";
import type { AssistantStreamEvent, HarmonizeReviewItemSummary, ReviewDecision, ReviewSuggestion } from "@workspace/api-client-react";
import {
  DEFAULT_FILTER,
  bulkOutcome,
  bulkPlan,
  bulkTargets,
  decisionStamp,
  partialOutcome,
  stampsOf,
  unchangedSince,
  reasonsIn,
  suggestionMatches,
  INITIAL_WORKSPACE,
  createWorkspaceStore,
  feedEntry,
  filterQueue,
  initialStep,
  isFiltered,
  neighbour,
  percent,
  reasonText,
  reviewTally,
  scopePreview,
  scopeRequest,
  startBlocker,
  suggestedCount,
  suggestionFacts,
  choiceText,
  shortChoice,
} from "./workspace";

const item = (ref: string, kind: "row" | "link", label = ref, extra: Partial<HarmonizeReviewItemSummary> = {}): HarmonizeReviewItemSummary => ({
  ref,
  kind,
  impact: 1,
  label,
  reasons: [],
  engineChoice: kind === "row" ? "CHEBI:1" : null,
  nodes: kind === "link" ? ["RM:1", "RM:1"] : [],
  nRows: 1,
  cohorts: ["a"],
  evidence: "present",
  ...extra,
});
const sugg = (ref: string, choice: string): ReviewSuggestion => ({
  ref,
  kind: "row",
  label: ref,
  suggestionId: `s-${ref}`,
  choice,
  choiceSource: "candidate",
  reason: "r",
  recordedAt: "2026-12-11T00:00:00Z",
  byAssistant: true,
  provider: "scripted",
  model: "scripted-v1",
  assistantRunId: "arun-1",
});
const dec = (ref: string, status: ReviewDecision["status"]): ReviewDecision => ({
  ref,
  status,
  answer: status === "settled" ? "none" : null,
  suggestionId: null,
  matchesSuggestion: null,
  note: "",
  decidedAt: "2026-12-11T00:00:00Z",
});

const ITEMS = [item("r1", "row", "Fish oil"), item("r2", "row", "Omega-3", { engineChoice: "RM:9" }), item("l1", "link", "Creatinine | Creatinine"), item("r3", "row", "###")];
const SUGG = new Map([["r1", sugg("r1", "CHEBI:1")], ["l1", sugg("l1", "same")]]);
const DEC = new Map([["r1", dec("r1", "settled")], ["r3", dec("r3", "send_to_expert")]]);

describe("filterQueue", () => {
  it("keeps everything with the default filter", () => {
    expect(filterQueue(ITEMS, DEFAULT_FILTER, SUGG, DEC).map((i) => i.ref)).toEqual(["r1", "r2", "l1", "r3"]);
    expect(isFiltered(DEFAULT_FILTER)).toBe(false);
  });
  it("filters by kind, suggestion, decision and text together", () => {
    expect(filterQueue(ITEMS, { ...DEFAULT_FILTER, kind: "link" }, SUGG, DEC).map((i) => i.ref)).toEqual(["l1"]);
    expect(filterQueue(ITEMS, { ...DEFAULT_FILTER, suggestion: "without" }, SUGG, DEC).map((i) => i.ref)).toEqual(["r2", "r3"]);
    expect(filterQueue(ITEMS, { ...DEFAULT_FILTER, decision: "undecided" }, SUGG, DEC).map((i) => i.ref)).toEqual(["r2", "l1"]);
    expect(filterQueue(ITEMS, { ...DEFAULT_FILTER, decision: "send_to_expert" }, SUGG, DEC).map((i) => i.ref)).toEqual(["r3"]);
    expect(filterQueue(ITEMS, { ...DEFAULT_FILTER, text: "rm:9" }, SUGG, DEC).map((i) => i.ref)).toEqual(["r2"]);
    expect(filterQueue(ITEMS, { ...DEFAULT_FILTER, kind: "row", suggestion: "with" }, SUGG, DEC).map((i) => i.ref)).toEqual(["r1"]);
    expect(isFiltered({ ...DEFAULT_FILTER, text: "  " })).toBe(false);
  });
  it("filters by the suggestion's value", () => {
    const s = new Map([
      ["r1", sugg("r1", "CHEBI:1")],
      ["r2", sugg("r2", "none")],
      ["l1", sugg("l1", "same")],
    ]);
    const refs = (suggestion: Parameters<typeof suggestionMatches>[0]) => filterQueue(ITEMS, { ...DEFAULT_FILTER, suggestion }, s, DEC).map((i) => i.ref);
    expect(refs("candidate")).toEqual(["r1"]);
    expect(refs("none")).toEqual(["r2"]);
    expect(refs("same")).toEqual(["l1"]);
    expect(refs("different")).toEqual([]);
    expect(refs("cannot_tell")).toEqual([]);
    expect(refs("without")).toEqual(["r3"]);
    expect(suggestionMatches("candidate", null)).toBe(false);
    expect(suggestionMatches("candidate", "cannot_tell")).toBe(false);
  });
  it("filters by why an item is under review", () => {
    const its = [item("a", "row", "a", { reasons: ["contradicted"] }), item("b", "row", "b", { reasons: ["uncorroborated", "contradicted"] }), item("c", "link", "c", { reasons: ["ambiguous"] })];
    expect(reasonsIn(its)).toEqual(["contradicted", "uncorroborated", "ambiguous"]);
    expect(filterQueue(its, { ...DEFAULT_FILTER, reason: "contradicted" }, new Map(), new Map()).map((i) => i.ref)).toEqual(["a", "b"]);
    expect(isFiltered({ ...DEFAULT_FILTER, reason: "ambiguous" })).toBe(true);
  });
});

describe("bulk actions", () => {
  it("act on visible checked items, and by default only on those with no decision", () => {
    const shown = filterQueue(ITEMS, { ...DEFAULT_FILTER, kind: "row" }, SUGG, DEC);
    // l1 is checked but hidden by the filter; r1 and r3 are decided.
    const plan = bulkPlan(["l1", "r3", "r1", "r2"], shown, DEC);
    expect(plan).toEqual({ visible: ["r1", "r2", "r3"], hidden: ["l1"], undecided: ["r2"], decided: ["r1", "r3"] });
  });
  it("replace decided items only as approved: those refs, in the state approved", () => {
    const decs = new Map(DEC);
    const plan = bulkPlan(["r1", "r2", "r3"], ITEMS, decs);
    // Nothing approved: only the undecided one.
    expect(bulkTargets(plan, {}, decs)).toEqual({ targets: ["r2"], replacing: [], kept: ["r1", "r3"] });
    // r1 approved as it is now: it joins; r3 (never approved) is kept.
    const approved = stampsOf(["r1"], decs);
    expect(bulkTargets(plan, approved, decs)).toEqual({ targets: ["r1", "r2"], replacing: ["r1"], kept: ["r3"] });
    // r1 decided again by hand after the approval: the approval lapses.
    const later = new Map(decs);
    later.set("r1", { ...dec("r1", "left"), decidedAt: "2026-12-12T00:00:00Z" });
    expect(bulkTargets(bulkPlan(["r1", "r2", "r3"], ITEMS, later), approved, later).targets).toEqual(["r2"]);
    // A newly checked decided item is not covered by an older approval.
    const plan2 = bulkPlan(["r1", "r2", "r3", "l1"], ITEMS, new Map([...decs, ["l1", dec("l1", "left")]]));
    expect(bulkTargets(plan2, approved, new Map([...decs, ["l1", dec("l1", "left")]])).kept).toEqual(["l1", "r3"]);
  });
  it("retry only what is as it was when the action started", () => {
    const start = new Map(DEC);
    const before = stampsOf(["r1", "r2", "l1", "r3"], start);
    const now = new Map(start);
    now.set("r2", dec("r2", "send_to_expert")); // decided by hand meanwhile
    now.delete("r3"); // cleared by hand meanwhile
    expect(unchangedSince(["r1", "r2", "l1", "r3"], before, now)).toEqual({ send: ["r1", "l1"], changed: ["r2", "r3"] });
    expect(decisionStamp(undefined)).toBe("none");
  });
  it("say what was done, skipped and kept", () => {
    expect(bulkOutcome("Left", 2, 0, 0)).toBe("Left: 2 items done.");
    expect(bulkOutcome("Settled", 1, 1, 3)).toBe("Settled: 1 item done. 1 item had no suggestion and was skipped. 3 items already decided were kept.");
    expect(bulkOutcome("Left", 18, 0, 0, 2)).toBe("Left: 18 items done. 2 items changed since the first try and were left as they are.");
  });
  it("say what a part-way failure saved and what remains", () => {
    expect(partialOutcome("Left", "saved", 0, 700, "Server error")).toBe("Left did not complete: Server error");
    expect(partialOutcome("Left", "saved", 500, 200, "Server error")).toBe("Left stopped part way: 500 items were saved, 200 items remain. Server error");
    expect(partialOutcome("Clear decisions", "cleared", 1, 1, "x")).toBe("Clear decisions stopped part way: 1 item was cleared, 1 item remains. x");
  });
});

describe("tallies", () => {
  it("counts decisions over the run's items only", () => {
    const withStray = new Map(DEC);
    withStray.set("gone", dec("gone", "left"));
    expect(reviewTally(ITEMS, withStray)).toEqual({ total: 4, undecided: 2, settled: 1, send_to_expert: 1, left: 0 });
    expect(suggestedCount(ITEMS, SUGG)).toBe(2);
  });
  it("percent is bounded and never NaN", () => {
    expect(percent(1, 0)).toBe(0);
    expect(percent(5, 4)).toBe(100);
    expect(percent(1, 4)).toBe(25);
  });
});

describe("scope", () => {
  it("builds the request scope", () => {
    expect(scopeRequest("all", [])).toEqual({});
    expect(scopeRequest("row", [])).toEqual({ kind: "row" });
    expect(scopeRequest("link", [])).toEqual({ kind: "link" });
    expect(scopeRequest("unsuggested", ["x"])).toEqual({ unsuggestedOnly: true });
    expect(scopeRequest("checked", ["a", "b"])).toEqual({ refs: ["a", "b"] });
  });
  it("previews the per-run limit", () => {
    const many = Array.from({ length: 59 }, (_, i) => item(`r${i}`, i < 38 ? "row" : "link"));
    expect(scopePreview("all", many, new Map(), [], 50)).toEqual({ matching: 59, listed: 50, beyond: 9 });
    expect(scopePreview("link", many, new Map(), [], 50)).toEqual({ matching: 21, listed: 21, beyond: 0 });
    const suggested = new Map(many.slice(0, 50).map((i) => [i.ref, sugg(i.ref, "none")]));
    expect(scopePreview("unsuggested", many, suggested, [], 50)).toEqual({ matching: 9, listed: 9, beyond: 0 });
    expect(scopePreview("checked", many, new Map(), ["r1", "r2"], 50).listed).toBe(2);
  });
  it("says in words why a run cannot start", () => {
    const base = { active: false, hasProvider: true, needsKey: true, hasKey: true, scope: "all" as const, checkedCount: 0, maxItems: 50, matching: 3, messageChars: 0, maxMessageChars: 2000 };
    expect(startBlocker(base)).toBeNull();
    expect(startBlocker({ ...base, active: true })).toMatch(/already working/);
    expect(startBlocker({ ...base, hasKey: false })).toMatch(/key/);
    expect(startBlocker({ ...base, needsKey: false, hasKey: false })).toBeNull();
    expect(startBlocker({ ...base, scope: "checked", checkedCount: 0 })).toMatch(/Check the items/);
    expect(startBlocker({ ...base, scope: "checked", checkedCount: 51, matching: 51 })).toMatch(/at most 50/);
    expect(startBlocker({ ...base, matching: 0 })).toMatch(/No item/);
    expect(startBlocker({ ...base, messageChars: 2001 })).toMatch(/longer/);
  });
});

describe("initialStep", () => {
  it("opens where the researcher left off", () => {
    expect(initialStep({ hasKey: false, suggested: 0, decided: 0 })).toBe("connect");
    expect(initialStep({ hasKey: true, suggested: 0, decided: 0 })).toBe("run");
    expect(initialStep({ hasKey: false, suggested: 2, decided: 0 })).toBe("decide");
    expect(initialStep({ hasKey: false, suggested: 0, decided: 1 })).toBe("decide");
  });
});

describe("words", () => {
  it("explains the package's reasons and keeps unknown ones", () => {
    expect(reasonText("ambiguous")).toMatch(/more than one row/);
    expect(reasonText("new_reason")).toBe("new reason");
  });
  it("names a candidate choice, and spells out link answers and none", () => {
    const cands = [{ curie: "CHEBI:1", name: "fish oil", score: 1, categories: [], synonyms: [] }];
    expect(choiceText("CHEBI:1", cands)).toBe("fish oil (CHEBI:1)");
    expect(choiceText("same")).toBe("Same thing");
    expect(choiceText("none")).toBe("None of the candidates");
    expect(choiceText(null)).toBe("");
  });
  it("shortens choices for the queue's badges", () => {
    expect(["none", "same", "different", "cannot_tell", "CHEBI:1", null].map(shortChoice)).toEqual(["None", "Same", "Different", "Cannot tell", "CHEBI:1", ""]);
  });
});

describe("suggestionFacts", () => {
  const cands = [
    { curie: "A:1", name: "a", score: 3, categories: [], synonyms: [] },
    { curie: "A:2", name: "b", score: 1.234, categories: [], synonyms: [] },
  ];
  it("places a row's suggestion against BioMapper's choice and the stored candidates", () => {
    expect(suggestionFacts({ kind: "row", choice: "A:2", engineChoice: "A:2", candidates: cands })).toEqual([
      "Agrees with BioMapper's choice.",
      "It is stored candidate 2 of 2, score 1.23.",
      "The highest-scoring candidate is A:1 (score 3.00).",
    ]);
    expect(suggestionFacts({ kind: "row", choice: "none", engineChoice: "A:2", candidates: cands })[0]).toBe(
      "Rejects all 2 stored candidates, BioMapper's choice included.",
    );
    expect(suggestionFacts({ kind: "row", choice: "X:9", engineChoice: "A:1", candidates: cands })).toContain("It is not among the stored candidates.");
  });
  it("states whether a link's sides share a node", () => {
    expect(suggestionFacts({ kind: "link", choice: "different", link: { a: { node: "RM:1" }, b: { node: "RM:1" } } })).toEqual([
      "Both sides resolve to the same node, RM:1.",
    ]);
    expect(suggestionFacts({ kind: "link", choice: "same", link: { a: { node: "RM:1" }, b: { node: "RM:2" } } })[0]).toMatch(/different nodes/);
    expect(suggestionFacts({ kind: "link", choice: "same", link: null })).toEqual([]);
  });
});

describe("feedEntry", () => {
  const labels = new Map([["r1", "item 1 (Fish oil)"]]);
  it("turns stream events into feed lines, and leaves progress out", () => {
    const ev = (e: unknown) => e as AssistantStreamEvent;
    expect(feedEntry(ev({ event: "progress", data: { handled: 1, listed: 2 } }), labels)).toBeNull();
    expect(feedEntry(ev({ event: "suggestion", data: { ref: "r1", choice: "none", reason: "<b>x</b>", suggestionId: "s", choiceSource: "none", provider: "p", model: "m", recordedAt: "" } }), labels)).toEqual({
      tone: "success",
      title: "Suggested None of the candidates for item 1 (Fish oil)",
      body: "<b>x</b>",
      ref: "r1",
    });
    expect(feedEntry(ev({ event: "tool_call", data: { tool: "get_candidates", refs: ["r9"], outcome: "refused", message: "not listed" } }), labels)).toMatchObject({
      tone: "warning",
      title: "Read the stored candidates of r9 (refused)",
      body: "not listed",
    });
    expect(feedEntry(ev({ event: "error", data: { kind: "bad_key", message: "rejected" } }), labels)).toMatchObject({ tone: "danger", title: "The key was rejected" });
    expect(feedEntry(ev({ event: "done", data: { reason: "stopped", handled: 3, listed: 50, notHandled: 47 } }), labels)?.body).toMatch(/3 of 50/);
    expect(feedEntry(ev({ event: "started", data: { listedCount: 50, beyond: 9, provider: "p", model: "m" } }), labels)?.body).toMatch(/9 more matching items/);
  });
});

describe("neighbour", () => {
  const list = [{ ref: "a" }, { ref: "b" }, { ref: "c" }];
  it("moves within the list and stops at the ends", () => {
    expect(neighbour(list, "b", 1)?.ref).toBe("c");
    expect(neighbour(list, "c", 1)).toBeNull();
    expect(neighbour(list, "a", -1)).toBeNull();
    expect(neighbour(list, null, 1)?.ref).toBe("a");
    expect(neighbour(list, "zz", 1)).toBeNull();
  });
  it("finds the nearest listed item when the open one is filtered out", () => {
    const all = [{ ref: "a" }, { ref: "b" }, { ref: "x" }, { ref: "c" }];
    expect(neighbour(list, "x", 1, all)?.ref).toBe("c");
    expect(neighbour(list, "x", -1, all)?.ref).toBe("b");
    expect(neighbour([{ ref: "a" }], "x", 1, all)).toBeNull();
    expect(neighbour([{ ref: "c" }], "x", -1, all)).toBeNull();
  });
});

describe("workspace store", () => {
  it("keeps state per run in memory and tells subscribers", () => {
    const store = createWorkspaceStore();
    let calls = 0;
    store.subscribe(() => (calls += 1));
    expect(store.get("j1")).toBe(INITIAL_WORKSPACE);
    store.patch("j1", { scope: "link", checked: ["x"] });
    store.patch("j1", (s) => ({ checked: [...s.checked, "y"] }));
    expect(store.get("j1")).toMatchObject({ scope: "link", checked: ["x", "y"] });
    expect(store.get("j2")).toBe(INITIAL_WORKSPACE);
    expect(calls).toBe(2);
  });
});
