import { describe, expect, it } from "vitest";
import type { ReviewDecision } from "@workspace/api-client-react";
import {
  answerOptions,
  answerText,
  byRef,
  countByStatus,
  decisionMatchesText,
  suggestionAuthor,
  undecidedItems,
} from "./review-decisions";

const dec = (ref: string, status: ReviewDecision["status"], extra: Partial<ReviewDecision> = {}): ReviewDecision => ({
  ref,
  status,
  answer: null,
  suggestionId: null,
  matchesSuggestion: null,
  note: "",
  decidedAt: "2026-12-06T00:00:00Z",
  ...extra,
});

describe("review decisions helpers", () => {
  it("counts items with no decision of any kind", () => {
    const items = [{ ref: "a" }, { ref: "b" }, { ref: "c" }, { ref: "d" }];
    const decisions = byRef([dec("a", "settled"), dec("b", "left"), dec("c", "send_to_expert")]);
    expect(undecidedItems(items, decisions).map((i) => i.ref)).toEqual(["d"]);
    expect(countByStatus(decisions)).toEqual({ settled: 1, send_to_expert: 1, left: 1 });
  });

  it("offers a row's candidates, the engine's choice and none, without repeats", () => {
    const opts = answerOptions("row", "HMDB:2", [
      { curie: "HMDB:1", name: "One", score: 1, categories: [], synonyms: [] },
      { curie: "HMDB:2", name: null, score: 0.5, categories: [], synonyms: [] },
      { curie: "HMDB:1", name: "One again", score: 0.1, categories: [], synonyms: [] },
    ]);
    expect(opts.map((o) => [o.value, o.source])).toEqual([
      ["HMDB:1", "candidate"],
      ["HMDB:2", "candidate"],
      ["none", "none"],
    ]);
    expect(answerOptions("row", "CHEBI:9", []).map((o) => o.value)).toEqual(["CHEBI:9", "none"]);
  });

  it("offers a link same, different or cannot tell", () => {
    expect(answerOptions("link", null).map((o) => o.value)).toEqual(["same", "different", "cannot_tell"]);
    expect(answerText("cannot_tell")).toBe("Cannot tell");
    expect(answerText("none")).toBe("None of the candidates");
    expect(answerText("HMDB:1")).toBe("HMDB:1");
  });

  it("labels a suggestion as the assistant's, never BioMapper's or the person's", () => {
    expect(suggestionAuthor({ byAssistant: true, provider: "anthropic", model: "m" })).toBe("The assistant's suggestion (anthropic, m)");
    expect(suggestionAuthor({ byAssistant: false, provider: null, model: null })).not.toMatch(/BioMapper|your/i);
  });

  it("says whether a settled decision took the suggestion", () => {
    expect(decisionMatchesText(dec("a", "settled", { matchesSuggestion: true }))).toMatch(/Takes/);
    expect(decisionMatchesText(dec("a", "settled", { matchesSuggestion: false }))).toMatch(/Differs/);
    expect(decisionMatchesText(dec("a", "left"))).toBe("");
  });
});

describe("chunkRefs", async () => {
  const { chunkRefs, MAX_REFS_PER_REQUEST } = await import("./review-decisions");
  it("splits a large selection into request-sized batches, in order", () => {
    const refs = Array.from({ length: 1203 }, (_, i) => `r${i}`);
    const parts = chunkRefs(refs);
    expect(parts.map((p) => p.length)).toEqual([MAX_REFS_PER_REQUEST, MAX_REFS_PER_REQUEST, 203]);
    expect(parts.flat()).toEqual(refs);
  });
  it("sends nothing for an empty selection", () => {
    expect(chunkRefs([])).toEqual([]);
  });
});
