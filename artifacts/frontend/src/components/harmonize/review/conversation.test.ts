import { describe, expect, it } from "vitest";
import type { AssistantStreamEvent, ReviewDecision } from "@workspace/api-client-react";
import { INITIAL_RUN_STATE, type AssistantRunState } from "@/lib/assistant-stream";
import {
  EMPTY_CONVERSATION,
  addAsk,
  addShow,
  bulkSentence,
  createConversationStore,
  endSentence,
  filterItems,
  interruptLive,
  isCurrentSuggestion,
  lastAsk,
  percentParts,
  replyBlocks,
  reviewTally,
  scopeCounts,
  scopeProblem,
  scopeRequest,
  scopeSentence,
  suggestedRefs,
  syncLiveRun,
  toolCallText,
  type AskTurn,
} from "./conversation";

const items = [
  { ref: "r1", kind: "row" as const },
  { ref: "l1", kind: "link" as const },
  { ref: "r2", kind: "row" as const },
];
const has = (refs: string[]) => new Set(refs);

function ask(id: string): AskTurn {
  return { type: "ask", id, at: "2026-12-06T00:00:00Z", message: "", scope: "all", scopeText: "All items", providerLabel: "P", model: "m", run: null, interrupted: false };
}

function ev<E extends AssistantStreamEvent["event"]>(event: E, data: Extract<AssistantStreamEvent, { event: E }>["data"]): AssistantStreamEvent {
  return { event, data } as AssistantStreamEvent;
}

const suggestion = (ref: string, id = `s-${ref}`) =>
  ev("suggestion", { ref, suggestionId: id, choice: "same", choiceSource: "link", reason: "<b>why</b>", provider: "scripted", model: "v1", recordedAt: "2026-12-06T00:00:00Z" });
const tool = (tool: string, refs: string[] = [], outcome: "ok" | "refused" | "error" = "ok", message = "") => ev("tool_call", { tool, refs, outcome, message });

describe("scope", () => {
  it("counts each scope from items, suggestions and the chosen set", () => {
    expect(scopeCounts(items, has(["r1"]), has(["l1", "r2"]))).toEqual({ all: 3, row: 2, link: 1, unsuggested: 2, chosen: 2 });
  });

  it("builds the request scope for each choice", () => {
    expect(scopeRequest("all", [])).toEqual({});
    expect(scopeRequest("row", [])).toEqual({ kind: "row" });
    expect(scopeRequest("link", [])).toEqual({ kind: "link" });
    expect(scopeRequest("unsuggested", [])).toEqual({ unsuggestedOnly: true });
    // Chosen refs follow the run's impact order, whatever order they were ticked in.
    expect(scopeRequest("chosen", ["r2", "r1"], ["r1", "l1", "r2"])).toEqual({ refs: ["r1", "r2"] });
  });

  it("refuses an empty or oversized chosen scope and an empty filter, in words", () => {
    const counts = { all: 3, row: 2, link: 0, unsuggested: 0, chosen: 0 };
    expect(scopeProblem("chosen", counts, 50)).toMatch(/Choose at least one/);
    expect(scopeProblem("chosen", { ...counts, chosen: 51 }, 50)).toMatch(/at most 50/);
    expect(scopeProblem("link", counts, 50)).toMatch(/no link items/);
    expect(scopeProblem("unsuggested", counts, 50)).toMatch(/already has a suggestion/);
    expect(scopeProblem("all", counts, 50)).toBeNull();
  });

  it("says when a scope is capped by the 50-item limit", () => {
    expect(scopeSentence("all", { all: 59, row: 38, link: 21, unsuggested: 59, chosen: 0 }, 50)).toBe("All items: 59 items (the first 50 by impact)");
    expect(scopeSentence("link", { all: 59, row: 38, link: 21, unsuggested: 59, chosen: 0 }, 50)).toBe("Links only: 21 links");
  });
});

describe("turns", () => {
  it("follows the live run into its turn and lets go when it ends", () => {
    let c = addAsk(EMPTY_CONVERSATION, ask("a1"));
    expect(c.liveTurnId).toBe("a1");
    const running: AssistantRunState = { ...INITIAL_RUN_STATE, status: "running", conversationId: "conv-1" };
    c = syncLiveRun(c, running, false);
    expect(c.liveTurnId).toBe("a1");
    expect(c.conversationId).toBe("conv-1");
    expect((c.turns[0] as AskTurn).run?.status).toBe("running");
    c = syncLiveRun(c, { ...running, status: "finished" }, true);
    expect(c.liveTurnId).toBeNull();
    expect((c.turns[0] as AskTurn).run?.status).toBe("finished");
    // Nothing is live any more: later states do not touch the turn.
    expect(syncLiveRun(c, INITIAL_RUN_STATE, true)).toBe(c);
  });

  it("keeps the conversation id when a failed start carries none", () => {
    let c = { ...addAsk(EMPTY_CONVERSATION, ask("a1")), conversationId: "conv-1" };
    c = syncLiveRun(c, { ...INITIAL_RUN_STATE, status: "failed", requestError: "busy" }, true);
    expect(c.conversationId).toBe("conv-1");
  });

  it("marks a live turn interrupted when its page closes", () => {
    const c = interruptLive(addAsk(EMPTY_CONVERSATION, ask("a1")));
    expect(c.liveTurnId).toBeNull();
    expect((c.turns[0] as AskTurn).interrupted).toBe(true);
    expect(interruptLive(c)).toBe(c);
  });

  it("finds the last ask turn past show turns", () => {
    let c = addAsk(EMPTY_CONVERSATION, ask("a1"));
    c = addShow(c, { type: "show", id: "s1", at: "", text: "Show me", refs: ["r1"] });
    expect(lastAsk(c)?.id).toBe("a1");
    expect(lastAsk(EMPTY_CONVERSATION)).toBeNull();
  });

  it("store: one conversation per run, reset keeps the chosen items", () => {
    const store = createConversationStore();
    let calls = 0;
    store.subscribe(() => (calls += 1));
    store.update("job-a", (c) => ({ ...addAsk(c, ask("a1")), chosen: ["r1"] }));
    expect(store.get("job-a").turns).toHaveLength(1);
    expect(store.get("job-b")).toBe(EMPTY_CONVERSATION);
    store.update("job-a", (c) => c);
    expect(calls).toBe(1);
    store.reset("job-a");
    expect(store.get("job-a").turns).toHaveLength(0);
    expect(store.get("job-a").chosen).toEqual(["r1"]);
  });
});

describe("reply blocks", () => {
  it("groups consecutive tool calls and keeps texts, suggestions and errors in order", () => {
    const events = [
      ev("started", { assistantRunId: "x", conversationId: "c", turn: 1, provider: "p", model: "m", listed: [], listedCount: 2, beyond: 0 }),
      tool("get_review_item", ["l1"]),
      tool("get_candidates", ["l1"], "refused", "not a row"),
      suggestion("l1"),
      ev("progress", { handled: 1, listed: 2 }),
      ev("text", { text: "  " }),
      ev("text", { text: "Checked [link](http://x)" }),
      tool("record_suggestion", ["r1"]),
      ev("error", { kind: "provider_error", message: "boom" }),
      ev("done", { reason: "error", handled: 1, listed: 2, notHandled: 1 }),
    ];
    const blocks = replyBlocks(events);
    expect(blocks.map((b) => b.type)).toEqual(["steps", "suggestion", "text", "steps", "error"]);
    expect(blocks[0].type === "steps" && blocks[0].calls).toHaveLength(2);
    // Model text is kept exactly as written: the view renders it as a text node.
    expect(blocks[2].type === "text" && blocks[2].text).toBe("Checked [link](http://x)");
    expect(suggestedRefs(events)).toEqual(["l1"]);
  });

  it("puts a tool call in words, with a refusal's reason", () => {
    const label = (r: string) => (r === "r1" ? "Vitamin B" : r);
    expect(toolCallText({ tool: "get_candidates", refs: ["r1"], outcome: "ok", message: "" }, label)).toBe("Read the stored candidates for Vitamin B");
    expect(toolCallText({ tool: "get_candidates", refs: ["r9"], outcome: "refused", message: "outside the list" }, label)).toBe(
      "Read the stored candidates for r9 (refused: outside the list)",
    );
    expect(toolCallText({ tool: "other_tool", refs: [], outcome: "error", message: "" }, label)).toBe("Called other_tool (error)");
  });

  it("says how a run ended and how many listed items got nothing", () => {
    const done = (reason: "finished" | "stopped" | "error", handled: number, listed: number) => ({
      ...INITIAL_RUN_STATE,
      done: { reason, handled, listed, notHandled: listed - handled },
    });
    expect(endSentence(INITIAL_RUN_STATE)).toBeNull();
    expect(endSentence(done("finished", 15, 15))).toBe("Finished. 15 of 15 listed items got a suggestion.");
    expect(endSentence(done("stopped", 4, 15))).toBe("Stopped. 4 of 15 listed items got a suggestion; 11 listed items got none.");
    expect(endSentence(done("error", 3, 15))).toMatch(/^Ended with an error\. 3 of 15/);
  });
});

describe("progress", () => {
  const dec = (status: ReviewDecision["status"], matchesSuggestion: boolean | null = null) => ({ status, matchesSuggestion });

  it("tallies decisions and suggestions over the run's items", () => {
    const decisions = new Map([
      ["r1", dec("settled", true)],
      ["l1", dec("send_to_expert")],
      ["gone", dec("left")],
    ]);
    expect(reviewTally(items, decisions, has(["r1", "r2"]))).toEqual({
      total: 3,
      undecided: 1,
      settled: 1,
      send_to_expert: 1,
      left: 0,
      suggested: 2,
      tookSuggestion: 1,
    });
  });

  it("splits a bar into percentages, and never divides by zero", () => {
    expect(percentParts([1, 1, 2], 4)).toEqual([25, 25, 50]);
    expect(percentParts([1, 2], 0)).toEqual([0, 0]);
  });

  it("filters the item list", () => {
    const d = has(["r1"]);
    const s = has(["l1"]);
    expect(filterItems(items, "undecided", d, s).map((i) => i.ref)).toEqual(["l1", "r2"]);
    expect(filterItems(items, "decided", d, s).map((i) => i.ref)).toEqual(["r1"]);
    expect(filterItems(items, "suggested", d, s).map((i) => i.ref)).toEqual(["l1"]);
    expect(filterItems(items, "unsuggested", d, s).map((i) => i.ref)).toEqual(["r1", "r2"]);
    expect(filterItems(items, "link", d, s).map((i) => i.ref)).toEqual(["l1"]);
    expect(filterItems(items, "all", d, s)).toHaveLength(3);
  });

  it("names skipped items in a bulk result", () => {
    expect(bulkSentence("Accepted", 3, 0)).toBe("Accepted: 3 items decided.");
    expect(bulkSentence("Accepted", 2, 1)).toBe("Accepted: 2 items decided; 1 item had no suggestion and was skipped.");
  });

  it("tells whether a card's suggestion is still current", () => {
    expect(isCurrentSuggestion("s1", undefined)).toBe(true);
    expect(isCurrentSuggestion("s1", { suggestionId: "s1" })).toBe(true);
    expect(isCurrentSuggestion("s1", { suggestionId: "s2" })).toBe(false);
  });
});
