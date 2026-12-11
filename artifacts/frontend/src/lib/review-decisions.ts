// Pure helpers for review items, the assistant's suggestions and the researcher's decisions (design 8.3).
// Shared logic: teams use it, they do not change it.
//
// Three things are kept apart everywhere: the engine's choice (BioMapper's), the assistant's suggestion (a model's,
// with provider and model), and the researcher's decision. A decision is a record only (M13).

import type {
  HarmonizeReviewItemSummary,
  ReviewCandidate,
  ReviewDecision,
  ReviewDecisionStatus,
  ReviewSuggestion,
} from "@workspace/api-client-react";

/** A row's "no candidate is right" answer, as the package writes it. */
export const NONE_ANSWER = "none";
/** A link's three answers. */
export const LINK_ANSWERS = ["same", "different", "cannot_tell"] as const;
export type LinkAnswer = (typeof LINK_ANSWERS)[number];

export const LINK_ANSWER_LABEL: Record<LinkAnswer, string> = {
  same: "Same thing",
  different: "Different things",
  cannot_tell: "Cannot tell",
};

export const DECISION_STATUS_LABEL: Record<ReviewDecisionStatus, string> = {
  settled: "Settled",
  send_to_expert: "Sent to an expert",
  left: "Left",
};

export function byRef<T extends { ref: string }>(rows: readonly T[] | undefined | null): Map<string, T> {
  const m = new Map<string, T>();
  for (const r of rows ?? []) m.set(r.ref, r);
  return m;
}

/** Items with no decision of any kind (settled, sent to an expert or left all count as a decision). */
export function undecidedItems<T extends { ref: string }>(items: readonly T[], decisions: Map<string, ReviewDecision>): T[] {
  return items.filter((it) => !decisions.has(it.ref));
}

export function countByStatus(decisions: Map<string, ReviewDecision>): Record<ReviewDecisionStatus, number> {
  const out: Record<ReviewDecisionStatus, number> = { settled: 0, send_to_expert: 0, left: 0 };
  for (const d of decisions.values()) out[d.status] = (out[d.status] ?? 0) + 1;
  return out;
}

export interface AnswerOption {
  value: string;
  label: string;
  /** Where the option comes from: a stored candidate, the engine's choice, none, or a link answer. */
  source: "candidate" | "engine" | "none" | "link";
}

/**
 * The answers a settled decision may take on an item: for a row, each stored candidate, the engine's choice and
 * none; for a link, same, different or cannot tell. The server checks the same set.
 */
export function answerOptions(
  kind: "row" | "link",
  engineChoice: string | null | undefined,
  candidates: readonly ReviewCandidate[] = [],
): AnswerOption[] {
  if (kind === "link") return LINK_ANSWERS.map((a) => ({ value: a, label: LINK_ANSWER_LABEL[a], source: "link" as const }));
  const out: AnswerOption[] = [];
  const seen = new Set<string>();
  for (const c of candidates) {
    if (!c.curie || seen.has(c.curie)) continue;
    seen.add(c.curie);
    out.push({ value: c.curie, label: c.name ? `${c.name} (${c.curie})` : c.curie, source: "candidate" });
  }
  if (engineChoice && !seen.has(engineChoice)) {
    seen.add(engineChoice);
    out.push({ value: engineChoice, label: `${engineChoice} (the engine's choice)`, source: "engine" });
  }
  out.push({ value: NONE_ANSWER, label: "None of these", source: "none" });
  return out;
}

/** An answer or suggestion choice in words: link answers spelled out, none spelled out, a CURIE as it is. */
export function answerText(answer: string | null | undefined): string {
  if (!answer) return "";
  if (answer === NONE_ANSWER) return "None of the candidates";
  if ((LINK_ANSWERS as readonly string[]).includes(answer)) return LINK_ANSWER_LABEL[answer as LinkAnswer];
  return answer;
}

/** Who made a suggestion, for its label: never BioMapper and never the researcher (M6). */
export function suggestionAuthor(s: Pick<ReviewSuggestion, "byAssistant" | "provider" | "model">): string {
  if (!s.byAssistant) return "Suggested outside this app's assistant";
  const who = [s.provider, s.model].filter(Boolean).join(", ");
  return who ? `The assistant's suggestion (${who})` : "The assistant's suggestion";
}

/** Whether a decision took the suggestion that was current when it was made. */
export function decisionMatchesText(d: ReviewDecision | undefined): string {
  if (!d || d.status !== "settled" || d.matchesSuggestion == null) return "";
  return d.matchesSuggestion ? "Takes the assistant's suggestion" : "Differs from the assistant's suggestion";
}

export type ReviewItem = HarmonizeReviewItemSummary;

/** The bulk-decision and clear routes take at most this many refs per request. */
export const MAX_REFS_PER_REQUEST = 500;

/** Split refs into request-sized batches, in order. */
export function chunkRefs(refs: readonly string[], size = MAX_REFS_PER_REQUEST): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < refs.length; i += size) out.push(refs.slice(i, i + size));
  return out;
}
