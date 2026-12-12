// Pure logic behind the review table: merging the assistant's live suggestions into the stored ones, filtering,
// sorting, tallies for the progress bars, the assistant's scope, and the bulk actions. No React, no browser APIs.
//
// Three things stay apart everywhere: BioMapper's choice (the engine's), the assistant's suggestion (a model's,
// with provider and model) and the researcher's decision (M6).

import type {
  AssistantRunRequest,
  AssistantStreamEvent,
  AssistantSuggestionData,
  HarmonizeReviewItemSummary,
  ReviewDecision,
  ReviewDecisionStatus,
  ReviewSuggestion,
} from "@workspace/api-client-react";
import type { AssistantRunState } from "@/lib/assistant-stream";
import { answerText, DECISION_STATUS_LABEL } from "@/lib/review-decisions";

export type Item = HarmonizeReviewItemSummary;

// ---------------------------------------------------------------------------
// Suggestions: stored ones, with this run's arrivals laid over them
// ---------------------------------------------------------------------------

export interface SuggestionView {
  ref: string;
  choice: string;
  reason: string;
  byAssistant: boolean;
  provider: string | null;
  model: string | null;
  recordedAt: string;
  /** Arrived in the assistant run on screen (not yet, or just now, in the stored list). */
  fromThisRun: boolean;
}

/**
 * The current suggestion per item: the stored list, with each suggestion that arrived in the run on screen laid
 * over it when it is newer (the stored list is refetched after each arrival, so the overlay only bridges the gap).
 */
export function mergeSuggestions(
  stored: Map<string, ReviewSuggestion>,
  live: readonly AssistantSuggestionData[],
): Map<string, SuggestionView> {
  const out = new Map<string, SuggestionView>();
  for (const s of stored.values()) {
    out.set(s.ref, {
      ref: s.ref,
      choice: s.choice,
      reason: s.reason,
      byAssistant: s.byAssistant,
      provider: s.provider,
      model: s.model,
      recordedAt: s.recordedAt,
      fromThisRun: false,
    });
  }
  const liveIds = new Set<string>();
  for (const l of live) {
    liveIds.add(l.suggestionId);
    const have = out.get(l.ref);
    if (!have || l.recordedAt >= have.recordedAt) {
      out.set(l.ref, {
        ref: l.ref,
        choice: l.choice,
        reason: l.reason,
        byAssistant: true,
        provider: l.provider,
        model: l.model,
        recordedAt: l.recordedAt,
        fromThisRun: true,
      });
    }
  }
  // A stored suggestion that is one of this run's arrivals is still "from this run".
  for (const s of stored.values()) {
    const v = out.get(s.ref);
    if (v && !v.fromThisRun && liveIds.has(s.suggestionId)) v.fromThisRun = true;
  }
  return out;
}

// ---------------------------------------------------------------------------
// What the assistant is doing to each row right now
// ---------------------------------------------------------------------------

/** queued: listed in the run on screen, no suggestion yet. working: the assistant's last tool call named it. */
export type LiveState = "queued" | "working" | "done";

export function liveStates(state: Pick<AssistantRunState, "listed" | "suggestions" | "toolCalls">, active: boolean): Map<string, LiveState> {
  const out = new Map<string, LiveState>();
  const handled = new Set(state.suggestions.map((s) => s.ref));
  for (const it of state.listed) out.set(it.ref, handled.has(it.ref) ? "done" : active ? "queued" : "done");
  if (!active) {
    // A finished or stopped run leaves unhandled items as they were: drop them, keep only the handled ones.
    for (const it of state.listed) if (!handled.has(it.ref)) out.delete(it.ref);
    return out;
  }
  const last = state.toolCalls[state.toolCalls.length - 1];
  for (const ref of last?.refs ?? []) if (out.get(ref) === "queued") out.set(ref, "working");
  return out;
}

// ---------------------------------------------------------------------------
// Filters and sort
// ---------------------------------------------------------------------------

export type KindFilter = "all" | "row" | "link";
export type SuggestionFilter = "all" | "has" | "none" | "this_run";
export type DecisionFilter = "all" | "none" | "decided" | ReviewDecisionStatus | "agrees" | "differs";
export type SortKey = "impact" | "kind" | "label" | "suggestion" | "decision";
export type SortDir = "asc" | "desc";

export interface TableView {
  kind: KindFilter;
  suggestion: SuggestionFilter;
  decision: DecisionFilter;
  /** One of the items' reasons, or "all". */
  reason: string;
  search: string;
  sortKey: SortKey;
  sortDir: SortDir;
}

export const DEFAULT_VIEW: TableView = {
  kind: "all",
  suggestion: "all",
  decision: "all",
  reason: "all",
  search: "",
  sortKey: "impact",
  sortDir: "asc",
};

export function isDefaultFilter(v: TableView): boolean {
  return v.kind === "all" && v.suggestion === "all" && v.decision === "all" && v.reason === "all" && v.search.trim() === "";
}

export interface Row {
  item: Item;
  /** 1-based position in the package's impact order. */
  position: number;
  suggestion: SuggestionView | undefined;
  decision: ReviewDecision | undefined;
}

export function buildRows(items: readonly Item[], suggestions: Map<string, SuggestionView>, decisions: Map<string, ReviewDecision>): Row[] {
  return items.map((item, i) => ({ item, position: i + 1, suggestion: suggestions.get(item.ref), decision: decisions.get(item.ref) }));
}

/** Every reason any item carries, sorted, for the reason filter. */
export function reasonOptions(items: readonly Item[]): string[] {
  const s = new Set<string>();
  for (const it of items) for (const r of it.reasons) if (r) s.add(r);
  return [...s].sort();
}

/** The text a search matches: label, reference, BioMapper's choice, nodes, cohorts, suggestion and its reason, note. */
function haystack(r: Row): string {
  return [
    r.item.label,
    r.item.ref,
    r.item.engineChoice ?? "",
    ...r.item.nodes,
    ...r.item.cohorts,
    ...r.item.reasons,
    r.suggestion?.choice ?? "",
    r.suggestion ? answerText(r.suggestion.choice) : "",
    r.suggestion?.reason ?? "",
    r.decision?.note ?? "",
  ]
    .join("\n")
    .toLowerCase();
}

export function matchesView(r: Row, v: TableView): boolean {
  if (v.kind !== "all" && r.item.kind !== v.kind) return false;
  if (v.suggestion === "has" && !r.suggestion) return false;
  if (v.suggestion === "none" && r.suggestion) return false;
  if (v.suggestion === "this_run" && !r.suggestion?.fromThisRun) return false;
  const d = r.decision;
  switch (v.decision) {
    case "none":
      if (d) return false;
      break;
    case "decided":
      if (!d) return false;
      break;
    case "settled":
    case "send_to_expert":
    case "left":
      if (d?.status !== v.decision) return false;
      break;
    case "agrees":
      if (!(d?.status === "settled" && d.matchesSuggestion === true)) return false;
      break;
    case "differs":
      if (!(d?.status === "settled" && d.matchesSuggestion === false)) return false;
      break;
  }
  if (v.reason !== "all" && !r.item.reasons.includes(v.reason)) return false;
  const q = v.search.trim().toLowerCase();
  if (q && !haystack(r).includes(q)) return false;
  return true;
}

const DECISION_ORDER: Record<string, number> = { none: 0, left: 1, send_to_expert: 2, settled: 3 };

function sortValue(r: Row, key: SortKey): string | number {
  switch (key) {
    case "impact":
      return r.position;
    case "kind":
      return r.item.kind;
    case "label":
      return r.item.label.toLowerCase();
    case "suggestion":
      return r.suggestion ? answerText(r.suggestion.choice).toLowerCase() : "￿";
    case "decision":
      return DECISION_ORDER[r.decision?.status ?? "none"];
  }
}

/** Filter and sort. Ties keep impact order, so a sort never shuffles equal rows. */
export function visibleRows(rows: readonly Row[], v: TableView): Row[] {
  const out = rows.filter((r) => matchesView(r, v));
  const sign = v.sortDir === "asc" ? 1 : -1;
  return out.sort((a, b) => {
    const x = sortValue(a, v.sortKey);
    const y = sortValue(b, v.sortKey);
    if (x < y) return -sign;
    if (x > y) return sign;
    return a.position - b.position;
  });
}

// ---------------------------------------------------------------------------
// Tallies for the progress bars
// ---------------------------------------------------------------------------

export interface Tally {
  total: number;
  settled: number;
  sendToExpert: number;
  left: number;
  undecided: number;
  suggested: number;
  /** Settled with the answer the assistant suggested / with another answer. */
  agrees: number;
  differs: number;
}

export function tally(rows: readonly Row[]): Tally {
  const t: Tally = { total: rows.length, settled: 0, sendToExpert: 0, left: 0, undecided: 0, suggested: 0, agrees: 0, differs: 0 };
  for (const r of rows) {
    if (r.suggestion) t.suggested += 1;
    const d = r.decision;
    if (!d) t.undecided += 1;
    else if (d.status === "settled") {
      t.settled += 1;
      if (d.matchesSuggestion === true) t.agrees += 1;
      else if (d.matchesSuggestion === false) t.differs += 1;
    } else if (d.status === "send_to_expert") t.sendToExpert += 1;
    else t.left += 1;
  }
  return t;
}

/** A share as a whole percentage for a bar width (0 when the total is 0). */
export function pct(part: number, total: number): number {
  return total > 0 ? Math.round((1000 * part) / total) / 10 : 0;
}

// ---------------------------------------------------------------------------
// The assistant's scope
// ---------------------------------------------------------------------------

export type ScopeChoice = "all" | "row" | "link" | "unsuggested" | "selected" | "shown";

export interface ScopePlan {
  scope: NonNullable<AssistantRunRequest["scope"]>;
  /** Why this scope cannot start now, in words; null when it can. */
  blocked: string | null;
}

export function scopePlan(choice: ScopeChoice, ctx: { selected: readonly string[]; shown: readonly string[]; maxItems: number }): ScopePlan {
  const refsScope = (refs: readonly string[], what: string): ScopePlan => {
    if (refs.length === 0) return { scope: { refs: [] }, blocked: `No ${what}.` };
    if (refs.length > ctx.maxItems) return { scope: { refs: [...refs] }, blocked: `A run takes at most ${ctx.maxItems} items; ${refs.length} ${what === "rows checked" ? "are checked" : "are shown"}.` };
    return { scope: { refs: [...refs] }, blocked: null };
  };
  switch (choice) {
    case "row":
    case "link":
      return { scope: { kind: choice }, blocked: null };
    case "unsuggested":
      return { scope: { unsuggestedOnly: true }, blocked: null };
    case "selected":
      return refsScope(ctx.selected, "rows checked");
    case "shown":
      return refsScope(ctx.shown, "rows shown");
    default:
      return { scope: {}, blocked: null };
  }
}

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

export function decisionWords(d: ReviewDecision | undefined): string {
  if (!d) return "No decision";
  if (d.status === "settled") return `Settled: ${answerText(d.answer)}`;
  return DECISION_STATUS_LABEL[d.status];
}

export function reasonWords(reason: string): string {
  const s = reason.replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function whoWords(s: Pick<SuggestionView, "byAssistant" | "provider" | "model">): string {
  if (!s.byAssistant) return "suggested outside this app's assistant";
  return [s.provider, s.model].filter(Boolean).join(" · ") || "assistant";
}

export type LogTone = "info" | "ok" | "warn" | "error" | "text" | "end";

/** One line of the activity log for an event, or null for events the log does not show (progress). */
export function eventLine(ev: AssistantStreamEvent, labels: Map<string, string>): { tone: LogTone; text: string } | null {
  const name = (ref: string) => labels.get(ref) ?? ref;
  switch (ev.event) {
    case "started":
      return {
        tone: "info",
        text: `Started with ${ev.data.provider} · ${ev.data.model}: ${ev.data.listedCount} item${ev.data.listedCount === 1 ? "" : "s"} listed${ev.data.beyond ? `, ${ev.data.beyond} left out by the limit` : ""}.`,
      };
    case "tool_call": {
      const on = ev.data.refs.length ? ` on ${ev.data.refs.map(name).join(", ")}` : "";
      const outcome = ev.data.outcome === "ok" ? "" : ` (${ev.data.outcome})`;
      return { tone: ev.data.outcome === "ok" ? "info" : "warn", text: `${ev.data.tool}${on}${outcome}${ev.data.message ? `: ${ev.data.message}` : ""}` };
    }
    case "suggestion":
      return { tone: "ok", text: `Suggested ${answerText(ev.data.choice)} for ${name(ev.data.ref)}. Reason: ${ev.data.reason}` };
    case "text":
      return { tone: "text", text: ev.data.text };
    case "error":
      return { tone: "error", text: ev.data.message };
    case "done":
      return {
        tone: ev.data.reason === "finished" ? "end" : ev.data.reason === "stopped" ? "warn" : "error",
        text: `Ended (${DONE_WORDS[ev.data.reason] ?? ev.data.reason}): ${ev.data.handled} of ${ev.data.listed} handled, ${ev.data.notHandled} with no suggestion.`,
      };
    default:
      return null;
  }
}

export const DONE_WORDS: Record<string, string> = {
  finished: "finished",
  stopped: "stopped by you",
  error: "with an error",
  timeout: "timed out",
  step_cap: "reached its step limit",
};

// ---------------------------------------------------------------------------
// Planning a bulk decision
// ---------------------------------------------------------------------------

export type BulkAction =
  | { type: "suggestion" }
  /** Settle with one answer: a link answer for links, "none" for rows. Items of the other kind are skipped. */
  | { type: "answer"; kind: "row" | "link"; answer: string }
  | { type: "status"; status: "send_to_expert" | "left" };

export interface BulkPlan {
  status: ReviewDecisionStatus;
  /** The answer every bulk ref takes (one answer for all), or null. */
  answer: string | null;
  useSuggestion: boolean;
  note: string | null;
  /** Sent in one bulk request (batched by the hook). With useSuggestion the server skips and lists items with no suggestion. */
  bulkRefs: string[];
  /**
   * Sent one by one: items whose decision carries a note when no bulk note was given. The bulk route writes the
   * request's note onto every item, so these keep their own note this way.
   */
  singles: { ref: string; answer: string | null; note: string }[];
  /** Checked items with no suggestion as the screen sees them (settle-with-suggestion skips them). */
  skippedNoSuggestion: number;
  /** Checked items of the other kind (an answer for links skips rows, and the other way round). */
  skippedOtherKind: number;
}

export function planBulk(action: BulkAction, rows: readonly Row[], bulkNote: string): BulkPlan {
  const note = bulkNote.trim() ? bulkNote.trim() : null;
  const plan: BulkPlan = {
    status: action.type === "status" ? action.status : "settled",
    answer: action.type === "answer" ? action.answer : null,
    useSuggestion: action.type === "suggestion",
    note,
    bulkRefs: [],
    singles: [],
    skippedNoSuggestion: 0,
    skippedOtherKind: 0,
  };
  for (const r of rows) {
    let answer: string | null = null;
    if (action.type === "suggestion") {
      if (!r.suggestion) {
        // Left to the server, which skips it and says so.
        plan.skippedNoSuggestion += 1;
        plan.bulkRefs.push(r.item.ref);
        continue;
      }
      answer = r.suggestion.choice;
    } else if (action.type === "answer") {
      if (r.item.kind !== action.kind) {
        plan.skippedOtherKind += 1;
        continue;
      }
      answer = action.answer;
    }
    const keep = r.decision?.note ?? "";
    if (!note && keep) plan.singles.push({ ref: r.item.ref, answer, note: keep });
    else plan.bulkRefs.push(r.item.ref);
  }
  return plan;
}

export function bulkActionWords(action: BulkAction): string {
  if (action.type === "suggestion") return "Settled with the assistant's suggestion";
  if (action.type === "answer") return `Settled as "${answerText(action.answer)}"`;
  return action.status === "send_to_expert" ? "Sent to an expert" : "Left";
}
