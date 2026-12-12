import { describe, expect, it } from "vitest";
import type { AssistantStreamEvent, ReviewDecision, ReviewSuggestion } from "@workspace/api-client-react";
import {
  activityLine,
  filterItems,
  initialRef,
  itemQuestion,
  neighbour,
  nextUndecided,
  pct,
  queueCounts,
  reasonSentences,
  scopePreview,
  scopeProblem,
  scopeRequest,
  scoreText,
  scoreWidths,
  type QueueItem,
} from "./queue";

const item = (ref: string, kind: "row" | "link" = "row"): QueueItem => ({
  ref,
  kind,
  impact: 1,
  label: `label ${ref}`,
  reasons: [],
  engineChoice: null,
  nodes: [],
  nRows: 1,
  cohorts: ["a"],
  evidence: "present",
});
const items = [item("a", "link"), item("b"), item("c"), item("d", "link")];
const dec = (ref: string, status: ReviewDecision["status"] = "settled", matchesSuggestion: boolean | null = null): ReviewDecision => ({
  ref,
  status,
  answer: status === "settled" ? "none" : null,
  suggestionId: null,
  matchesSuggestion,
  note: "",
  decidedAt: "2026-12-06T00:00:00Z",
});
const sug = (ref: string): ReviewSuggestion => ({
  ref,
  kind: "row",
  label: ref,
  suggestionId: `s-${ref}`,
  choice: "none",
  choiceSource: "none",
  reason: "r",
  recordedAt: "2026-12-06T00:00:00Z",
  byAssistant: true,
  provider: "scripted",
  model: "m",
  assistantRunId: null,
});
const decMap = (...ds: ReviewDecision[]) => new Map(ds.map((d) => [d.ref, d]));
const sugMap = (...ss: ReviewSuggestion[]) => new Map(ss.map((s) => [s.ref, s]));

describe("navigation", () => {
  it("starts on the wanted item when it exists, else the first undecided, else the first", () => {
    expect(initialRef(items, decMap(), "c")).toBe("c");
    expect(initialRef(items, decMap(dec("a")), "gone")).toBe("b");
    expect(initialRef(items, decMap(dec("a"), dec("b"), dec("c"), dec("d")))).toBe("a");
    expect(initialRef([], decMap())).toBeNull();
  });

  it("moves to the next undecided item after the current one, wrapping, and skips the one just decided", () => {
    expect(nextUndecided(items, decMap(dec("c")), "b")).toBe("d");
    expect(nextUndecided(items, decMap(dec("b"), dec("c")), "d")).toBe("a");
    // The decision list has not refreshed yet: the item just decided must not come back.
    expect(nextUndecided(items, decMap(dec("b"), dec("c"), dec("d")), "a", "a")).toBeNull();
    expect(nextUndecided(items, decMap(), "c", "c")).toBe("d");
    expect(nextUndecided([], decMap(), null)).toBeNull();
  });

  it("finds neighbours without wrapping", () => {
    expect(neighbour(items, "a", -1)).toBeNull();
    expect(neighbour(items, "a", 1)).toBe("b");
    expect(neighbour(items, "d", 1)).toBeNull();
  });
});

describe("filters and counts", () => {
  const ds = decMap(dec("a", "settled", true), dec("b", "send_to_expert"), dec("c", "settled", false));
  const ss = sugMap(sug("a"), sug("d"));

  it("filters by decision and suggestion", () => {
    expect(filterItems(items, "undecided", ds, ss).map((i) => i.ref)).toEqual(["d"]);
    expect(filterItems(items, "decided", ds, ss).map((i) => i.ref)).toEqual(["a", "b", "c"]);
    expect(filterItems(items, "suggested", ds, ss).map((i) => i.ref)).toEqual(["a", "d"]);
    expect(filterItems(items, "unsuggested", ds, ss).map((i) => i.ref)).toEqual(["b", "c"]);
    expect(filterItems(items, "expert", ds, ss).map((i) => i.ref)).toEqual(["b"]);
    expect(filterItems(items, "all", ds, ss)).toHaveLength(4);
  });

  it("counts decisions, suggestions and agreement with the suggestion", () => {
    expect(queueCounts(items, ds, ss)).toEqual({
      total: 4,
      undecided: 1,
      settled: 2,
      expert: 1,
      left: 0,
      suggested: 2,
      tookSuggestion: 1,
      overrode: 1,
    });
  });

  it("ignores decisions on refs that are not review items", () => {
    expect(queueCounts(items, decMap(dec("zzz")), sugMap()).undecided).toBe(4);
  });

  it("gives percentages without dividing by zero", () => {
    expect(pct(1, 3)).toBe(33.3);
    expect(pct(0, 0)).toBe(0);
  });
});

describe("assistant scope", () => {
  it("builds the request scope for each choice", () => {
    expect(scopeRequest("all", [])).toEqual({});
    expect(scopeRequest("row", [])).toEqual({ kind: "row" });
    expect(scopeRequest("link", [])).toEqual({ kind: "link" });
    expect(scopeRequest("unsuggested", [])).toEqual({ unsuggestedOnly: true });
    expect(scopeRequest("checked", ["b", "c"])).toEqual({ refs: ["b", "c"] });
  });

  it("previews how many items a run lists and how many the limit leaves out", () => {
    const many = Array.from({ length: 59 }, (_, i) => item(`r${i}`, i < 21 ? "link" : "row"));
    expect(scopePreview("all", many, sugMap(), [], 50)).toEqual({ matching: 59, listed: 50, beyond: 9 });
    expect(scopePreview("link", many, sugMap(), [], 50)).toEqual({ matching: 21, listed: 21, beyond: 0 });
    const suggested = sugMap(...many.slice(0, 50).map((i) => sug(i.ref)));
    expect(scopePreview("unsuggested", many, suggested, [], 50)).toEqual({ matching: 9, listed: 9, beyond: 0 });
    expect(scopePreview("checked", many, sugMap(), ["r1", "r2"], 50).listed).toBe(2);
  });

  it("says why a scope cannot start", () => {
    expect(scopeProblem("checked", 0, 0, 50)).toMatch(/Check at least one item/);
    expect(scopeProblem("checked", 51, 51, 50)).toMatch(/at most 50 items: 51 items are checked/);
    expect(scopeProblem("unsuggested", 0, 0, 50)).toMatch(/already has a suggestion/);
    expect(scopeProblem("all", 4, 0, 50)).toBeNull();
  });
});

describe("text", () => {
  it("explains reasons in words, never empty", () => {
    expect(reasonSentences(["contradicted"])[0]).toMatch(/independent evidence disagrees/);
    expect(reasonSentences(["some_new_reason"])).toEqual(["Some new reason."]);
    expect(reasonSentences([])).toEqual(["BioMapper did not say why."]);
  });

  it("asks the item's question", () => {
    expect(itemQuestion({ kind: "row" })).toMatch(/Which identifier/);
    expect(itemQuestion({ kind: "link" }, "Is this pair the same entity?")).toBe("Is this pair the same entity?");
    expect(itemQuestion({ kind: "link" }, "  ")).toMatch(/same thing/);
  });

  it("writes the assistant's activity as plain lines, with names for refs", () => {
    const labels = new Map([["b", "Fish oil"]]);
    const ev = (e: AssistantStreamEvent) => activityLine(e, labels);
    expect(ev({ event: "suggestion", data: { ref: "b", suggestionId: "s", choice: "same", choiceSource: "", reason: "", provider: "p", model: "m", recordedAt: "" } })?.text).toBe(
      "Suggested Same thing for Fish oil.",
    );
    expect(ev({ event: "tool_call", data: { tool: "get_candidates", refs: ["b"], outcome: "ok", message: "" } })?.text).toBe("Read the stored candidates on Fish oil.");
    expect(ev({ event: "tool_call", data: { tool: "record_suggestion", refs: ["b"], outcome: "ok", message: "" } })).toBeNull();
    expect(ev({ event: "tool_call", data: { tool: "get_candidates", refs: ["x"], outcome: "refused", message: "Not in this run's list" } })).toEqual({
      tone: "warn",
      text: "Read the stored candidates on x: refused. Not in this run's list",
    });
    expect(ev({ event: "text", data: { text: "<b>hi</b> [x](http://e.test)" } })).toEqual({ tone: "text", text: "<b>hi</b> [x](http://e.test)" });
    expect(ev({ event: "progress", data: { handled: 1, listed: 2 } })).toBeNull();
    expect(ev({ event: "done", data: { reason: "stopped", handled: 1, listed: 4, notHandled: 3 } })?.text).toBe("Stopped: 1 of 4 listed items got a suggestion.");
  });

  it("formats scores and their bars relative to the best", () => {
    expect(scoreText(0.43639)).toBe("0.436");
    expect(scoreText(null)).toBeNull();
    expect(scoreWidths([0.5, 0.25, null])).toEqual([100, 50, 0]);
    expect(scoreWidths([0, 0])).toEqual([0, 0]);
  });
});
