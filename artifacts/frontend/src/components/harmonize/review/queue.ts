// Pure logic for the review queue: which item comes next, what the counts are, what a scope will list, and the
// assistant's activity in words. No React here, so it is unit tested on its own (queue.test.ts).
//
// Three things stay apart everywhere: BioMapper's choice, the assistant's suggestion (a model's, with provider and
// model) and the researcher's decision (M6).

import type {
  AssistantScope,
  AssistantStreamEvent,
  HarmonizeReviewItemSummary,
  ReviewDecision,
  ReviewSuggestion,
} from "@workspace/api-client-react";
import { humanize, plural } from "@/lib/harmonize";
import { answerText } from "@/lib/review-decisions";

export type QueueItem = HarmonizeReviewItemSummary;

// ---------------------------------------------------------------------------
// Order and navigation
// ---------------------------------------------------------------------------

/**
 * The item to show when the researcher has not picked one (or picked one that is gone): the first item with no
 * decision, else the first item. Null for an empty run.
 */
export function initialRef(items: readonly QueueItem[], decisions: ReadonlyMap<string, unknown>, wanted?: string | null): string | null {
  if (wanted && items.some((i) => i.ref === wanted)) return wanted;
  return (items.find((i) => !decisions.has(i.ref)) ?? items[0])?.ref ?? null;
}

/**
 * The next item with no decision after `current`, in queue order, wrapping round to the start. `justDecided` counts
 * as decided even if the decision list has not refreshed yet. Null when nothing is left to decide.
 */
export function nextUndecided(
  items: readonly QueueItem[],
  decisions: ReadonlyMap<string, unknown>,
  current: string | null,
  justDecided?: string,
): string | null {
  const n = items.length;
  if (n === 0) return null;
  const start = Math.max(0, items.findIndex((i) => i.ref === current));
  for (let step = 1; step <= n; step++) {
    const it = items[(start + step) % n];
    if (it.ref === justDecided) continue;
    if (!decisions.has(it.ref)) return it.ref;
  }
  return null;
}

/** The item before or after `current` in the list shown (no wrap). Null at either end. */
export function neighbour(items: readonly QueueItem[], current: string | null, dir: 1 | -1): string | null {
  const i = items.findIndex((it) => it.ref === current);
  if (i === -1) return items[0]?.ref ?? null;
  return items[i + dir]?.ref ?? null;
}

// ---------------------------------------------------------------------------
// Filters for the item list
// ---------------------------------------------------------------------------

export type QueueFilter = "all" | "undecided" | "suggested" | "unsuggested" | "decided" | "expert";

export const FILTER_LABEL: Record<QueueFilter, string> = {
  all: "All items",
  undecided: "No decision yet",
  suggested: "With a suggestion",
  unsuggested: "No suggestion yet",
  decided: "Decided",
  expert: "Sent to an expert",
};

export function filterItems(
  items: readonly QueueItem[],
  filter: QueueFilter,
  decisions: ReadonlyMap<string, ReviewDecision>,
  suggestions: ReadonlyMap<string, ReviewSuggestion>,
): QueueItem[] {
  switch (filter) {
    case "undecided":
      return items.filter((i) => !decisions.has(i.ref));
    case "decided":
      return items.filter((i) => decisions.has(i.ref));
    case "suggested":
      return items.filter((i) => suggestions.has(i.ref));
    case "unsuggested":
      return items.filter((i) => !suggestions.has(i.ref));
    case "expert":
      return items.filter((i) => decisions.get(i.ref)?.status === "send_to_expert");
    default:
      return [...items];
  }
}

// ---------------------------------------------------------------------------
// Counts
// ---------------------------------------------------------------------------

export interface QueueCounts {
  total: number;
  undecided: number;
  settled: number;
  expert: number;
  left: number;
  suggested: number;
  /** Settled items whose answer is the assistant's suggestion of the time. */
  tookSuggestion: number;
  /** Settled items whose answer differs from the assistant's suggestion of the time. */
  overrode: number;
}

export function queueCounts(
  items: readonly QueueItem[],
  decisions: ReadonlyMap<string, ReviewDecision>,
  suggestions: ReadonlyMap<string, ReviewSuggestion>,
): QueueCounts {
  const c: QueueCounts = { total: items.length, undecided: 0, settled: 0, expert: 0, left: 0, suggested: 0, tookSuggestion: 0, overrode: 0 };
  for (const it of items) {
    if (suggestions.has(it.ref)) c.suggested++;
    const d = decisions.get(it.ref);
    if (!d) {
      c.undecided++;
      continue;
    }
    if (d.status === "settled") {
      c.settled++;
      if (d.matchesSuggestion === true) c.tookSuggestion++;
      else if (d.matchesSuggestion === false) c.overrode++;
    } else if (d.status === "send_to_expert") c.expert++;
    else c.left++;
  }
  return c;
}

/** Percent of `part` in `whole`, 0 for an empty whole. */
export function pct(part: number, whole: number): number {
  return whole > 0 ? Math.round((1000 * part) / whole) / 10 : 0;
}

// ---------------------------------------------------------------------------
// Assistant scope
// ---------------------------------------------------------------------------

export type ScopeChoice = "all" | "row" | "link" | "unsuggested" | "checked";

export const SCOPE_LABEL: Record<ScopeChoice, string> = {
  all: "All review items",
  row: "Rows only",
  link: "Links only",
  unsuggested: "Only items with no suggestion yet",
  checked: "The items I checked",
};

export function scopeRequest(choice: ScopeChoice, checked: readonly string[]): AssistantScope {
  switch (choice) {
    case "row":
    case "link":
      return { kind: choice };
    case "unsuggested":
      return { unsuggestedOnly: true };
    case "checked":
      return { refs: [...checked] };
    default:
      return {};
  }
}

/**
 * How many items a scope matches now, and how many of those one run would list (at most `max`). The server makes
 * the final list; this is the preview shown before starting.
 */
export function scopePreview(
  choice: ScopeChoice,
  items: readonly QueueItem[],
  suggestions: ReadonlyMap<string, ReviewSuggestion>,
  checked: readonly string[],
  max: number,
): { matching: number; listed: number; beyond: number } {
  let matching: number;
  switch (choice) {
    case "row":
    case "link":
      matching = items.filter((i) => i.kind === choice).length;
      break;
    case "unsuggested":
      matching = items.filter((i) => !suggestions.has(i.ref)).length;
      break;
    case "checked":
      matching = checked.length;
      break;
    default:
      matching = items.length;
  }
  const listed = Math.min(matching, max);
  return { matching, listed, beyond: matching - listed };
}

/** Why a scope cannot be started, in words, or null when it can. */
export function scopeProblem(choice: ScopeChoice, matching: number, checked: number, max: number): string | null {
  if (choice === "checked") {
    if (checked === 0) return "Check at least one item in the list first.";
    if (checked > max) return `One run takes at most ${max} items: ${plural(checked, "item is", "items are")} checked.`;
  }
  if (matching === 0) return choice === "unsuggested" ? "Every item already has a suggestion." : "No item matches this scope.";
  return null;
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

const REASON_TEXT: Record<string, string> = {
  unresolved: "BioMapper found no confident match for this name.",
  uncorroborated: "BioMapper chose a match, but no independent evidence backs it.",
  contradicted: "BioMapper chose a match, and independent evidence disagrees with it.",
  unavailable: "BioMapper chose a match, but there was nothing independent to check it against.",
  ambiguous: "One row links to more than one row in the other cohort.",
  cross_node: "The two rows resolved to different knowledge-graph nodes.",
  broad: "One side resolved to a class-level entry, not a single entity.",
};

/** Why an item is under review, one sentence per reason. Never empty. */
export function reasonSentences(reasons: readonly string[]): string[] {
  const out = reasons.filter(Boolean).map((r) => REASON_TEXT[r] ?? `${humanize(r)}.`);
  return out.length ? out : ["BioMapper did not say why."];
}

/** The question a person answers for an item. */
export function itemQuestion(item: Pick<QueueItem, "kind">, linkQuestion?: string | null): string {
  if (item.kind === "link") return linkQuestion?.trim() || "Are the two linked rows the same thing?";
  return "Which identifier, if any, is this row?";
}

/** One line of the assistant's activity, or null for events not listed (progress). Plain text only (M7). */
export function activityLine(ev: AssistantStreamEvent, labels: ReadonlyMap<string, string>): { tone: "info" | "ok" | "warn" | "error" | "text"; text: string } | null {
  const name = (ref: string) => labels.get(ref) ?? ref;
  switch (ev.event) {
    case "started":
      return {
        tone: "info",
        text: `Started with ${ev.data.provider}, ${ev.data.model}: ${plural(ev.data.listedCount, "item")} listed${ev.data.beyond > 0 ? `, ${ev.data.beyond} left out by the limit` : ""}.`,
      };
    case "tool_call": {
      const on = ev.data.refs.length ? ` on ${ev.data.refs.map(name).join(", ")}` : "";
      const tool = TOOL_TEXT[ev.data.tool] ?? ev.data.tool;
      // A recorded suggestion has its own, fuller line (the suggestion event).
      if (ev.data.outcome === "ok" && ev.data.tool === "record_suggestion") return null;
      if (ev.data.outcome === "ok") return { tone: "info", text: `${tool}${on}.` };
      return { tone: "warn", text: `${tool}${on}: ${ev.data.outcome === "refused" ? "refused" : "failed"}${ev.data.message ? `. ${ev.data.message}` : ""}` };
    }
    case "suggestion":
      return { tone: "ok", text: `Suggested ${answerText(ev.data.choice)} for ${name(ev.data.ref)}.` };
    case "text":
      return { tone: "text", text: ev.data.text };
    case "error":
      return { tone: "error", text: ev.data.message };
    case "done":
      return {
        tone: ev.data.reason === "finished" ? "info" : "warn",
        text: `${DONE_TEXT[ev.data.reason] ?? "Ended"}: ${ev.data.handled} of ${ev.data.listed} listed items got a suggestion.`,
      };
    default:
      return null;
  }
}

const TOOL_TEXT: Record<string, string> = {
  list_review_items: "Read the list of review items",
  get_review_item: "Read the item",
  get_candidates: "Read the stored candidates",
  record_suggestion: "Recorded a suggestion",
};

export const DONE_TEXT: Record<string, string> = {
  finished: "Finished",
  stopped: "Stopped",
  error: "Ended with an error",
  timeout: "Ran out of time",
  step_cap: "Reached its step limit",
};

/** A score as a short number, or null. */
export function scoreText(score: number | null | undefined): string | null {
  if (score == null || Number.isNaN(score)) return null;
  return score.toFixed(3);
}

/** Candidate scores as widths of a bar, relative to the best score of the item (0..100). */
export function scoreWidths(scores: readonly (number | null | undefined)[]): number[] {
  const real = scores.filter((s): s is number => s != null && !Number.isNaN(s));
  const top = real.length ? Math.max(...real) : 0;
  return scores.map((s) => (s == null || Number.isNaN(s) || top <= 0 ? 0 : Math.max(2, Math.round((100 * s) / top))));
}
