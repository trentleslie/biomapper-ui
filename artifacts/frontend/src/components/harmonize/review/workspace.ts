// The Review stage's assistant workspace: its in-memory state per run and the pure helpers its screens share.
//
// The workspace state (step, filters, checked items, open item, scope and message draft) lives in a module-level
// store for the life of the tab, so leaving the Review stage and coming back finds the work where it was left. It is
// never written to browser storage or the URL, and it never holds the provider key (M1): the key stays in the shared
// key context. Decisions and suggestions are the server's and are read back from it.

import type {
  AssistantScope,
  AssistantStreamEvent,
  HarmonizeLinkDetail,
  HarmonizeReviewItemSummary,
  ReviewCandidate,
  ReviewDecision,
  ReviewDecisionStatus,
  ReviewSuggestion,
} from "@workspace/api-client-react";
import { plural } from "@/lib/harmonize";
import { NONE_ANSWER, answerText } from "@/lib/review-decisions";

export type Step = "connect" | "run" | "decide";
export const STEPS: { id: Step; title: string }[] = [
  { id: "connect", title: "Connect your assistant" },
  { id: "run", title: "Run the assistant" },
  { id: "decide", title: "Decide each item" },
];

/** Which review items an assistant run lists. "unsuggested" first: a second run then reaches what a first left. */
export type ScopeChoice = "unsuggested" | "all" | "row" | "link" | "checked";

/**
 * Which suggestions the queue shows: any, with or without one, or by the suggestion's value (a link answer, none, or a
 * stored candidate on a row).
 */
export type SuggestionFilter = "all" | "with" | "without" | "same" | "different" | "cannot_tell" | "none" | "candidate";

export interface QueueFilter {
  kind: "all" | "row" | "link";
  suggestion: SuggestionFilter;
  decision: "all" | "undecided" | ReviewDecisionStatus;
  /** One of the package's review reasons (item.reasons), or "all". */
  reason: string;
  text: string;
}

export const DEFAULT_FILTER: QueueFilter = { kind: "all", suggestion: "all", decision: "all", reason: "all", text: "" };

export interface WorkspaceState {
  /** Null until the researcher or the screen picks a step; the screen then chooses one from what is set. */
  step: Step | null;
  filter: QueueFilter;
  checked: string[];
  openRef: string | null;
  scope: ScopeChoice;
  message: string;
  continueConversation: boolean;
  /** Unsaved note drafts per item ref (memory only, like the rest of the workspace). */
  notes: Record<string, string>;
  /** Items the researcher has opened in this tab, so the bulk bar can say how many checked items were never opened. */
  opened: string[];
  /** First item of the queue page shown. */
  queueOffset: number;
}

export const INITIAL_WORKSPACE: WorkspaceState = {
  step: null,
  filter: DEFAULT_FILTER,
  checked: [],
  openRef: null,
  scope: "unsuggested",
  message: "",
  continueConversation: false,
  notes: {},
  opened: [],
  queueOffset: 0,
};

// ---------------------------------------------------------------------------
// Store (memory only)
// ---------------------------------------------------------------------------

export interface WorkspaceStore {
  get(jobId: string): WorkspaceState;
  patch(jobId: string, patch: Partial<WorkspaceState> | ((s: WorkspaceState) => Partial<WorkspaceState>)): void;
  subscribe(fn: () => void): () => void;
}

export function createWorkspaceStore(): WorkspaceStore {
  const states = new Map<string, WorkspaceState>();
  const listeners = new Set<() => void>();
  return {
    get: (jobId) => states.get(jobId) ?? INITIAL_WORKSPACE,
    patch(jobId, patch) {
      const cur = states.get(jobId) ?? INITIAL_WORKSPACE;
      const p = typeof patch === "function" ? patch(cur) : patch;
      states.set(jobId, { ...cur, ...p });
      for (const fn of listeners) fn();
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

/** The one store of this tab. */
export const workspaceStore = createWorkspaceStore();

// ---------------------------------------------------------------------------
// Items, suggestions and decisions
// ---------------------------------------------------------------------------

type Item = HarmonizeReviewItemSummary;

const LINK_VALUES = new Set(["same", "different", "cannot_tell"]);

/** Whether a suggestion's choice (null: no suggestion) passes the suggestion filter. */
export function suggestionMatches(filter: SuggestionFilter, choice: string | null): boolean {
  switch (filter) {
    case "all":
      return true;
    case "with":
      return choice !== null;
    case "without":
      return choice === null;
    case "candidate":
      return choice !== null && choice !== NONE_ANSWER && !LINK_VALUES.has(choice);
    default:
      return choice === filter;
  }
}

/** The review reasons present on these items, in first-seen order. */
export function reasonsIn(items: readonly Item[]): string[] {
  const out = new Set<string>();
  for (const it of items) for (const r of it.reasons) out.add(r);
  return [...out];
}

export function filterQueue(
  items: readonly Item[],
  filter: QueueFilter,
  suggestions: Map<string, ReviewSuggestion>,
  decisions: Map<string, ReviewDecision>,
): Item[] {
  const text = filter.text.trim().toLowerCase();
  return items.filter((it) => {
    if (filter.kind !== "all" && it.kind !== filter.kind) return false;
    if (!suggestionMatches(filter.suggestion, suggestions.get(it.ref)?.choice ?? null)) return false;
    if (filter.reason !== "all" && !it.reasons.includes(filter.reason)) return false;
    const d = decisions.get(it.ref);
    if (filter.decision === "undecided" && d) return false;
    if (filter.decision !== "all" && filter.decision !== "undecided" && d?.status !== filter.decision) return false;
    if (text) {
      const hay = [it.label, it.engineChoice ?? "", ...it.nodes, ...it.cohorts].join(" ").toLowerCase();
      if (!hay.includes(text)) return false;
    }
    return true;
  });
}

export function isFiltered(f: QueueFilter): boolean {
  return f.kind !== "all" || f.suggestion !== "all" || f.decision !== "all" || f.reason !== "all" || f.text.trim() !== "";
}

export interface ReviewTally {
  total: number;
  undecided: number;
  settled: number;
  send_to_expert: number;
  left: number;
}

/** Decisions counted over the run's review items only (a decision on a ref no longer listed is not counted). */
export function reviewTally(items: readonly Item[], decisions: Map<string, ReviewDecision>): ReviewTally {
  const t: ReviewTally = { total: items.length, undecided: 0, settled: 0, send_to_expert: 0, left: 0 };
  for (const it of items) {
    const d = decisions.get(it.ref);
    if (!d) t.undecided += 1;
    else t[d.status] += 1;
  }
  return t;
}

export function suggestedCount(items: readonly Item[], suggestions: Map<string, ReviewSuggestion>): number {
  return items.reduce((n, it) => n + (suggestions.has(it.ref) ? 1 : 0), 0);
}

/** Percent of `part` in `whole`, 0 to 100, never NaN. */
export function percent(part: number, whole: number): number {
  if (!whole || whole < 0) return 0;
  return Math.max(0, Math.min(100, (100 * part) / whole));
}

// ---------------------------------------------------------------------------
// Scope
// ---------------------------------------------------------------------------

export function scopeRequest(scope: ScopeChoice, checked: readonly string[]): AssistantScope {
  switch (scope) {
    case "row":
    case "link":
      return { kind: scope };
    case "unsuggested":
      return { unsuggestedOnly: true };
    case "checked":
      return { refs: [...checked] };
    default:
      return {};
  }
}

/** How many items a scope matches now, and what a run would list of them under the per-run limit. */
export function scopePreview(
  scope: ScopeChoice,
  items: readonly Item[],
  suggestions: Map<string, ReviewSuggestion>,
  checked: readonly string[],
  maxItems: number,
): { matching: number; listed: number; beyond: number } {
  let matching: number;
  switch (scope) {
    case "row":
    case "link":
      matching = items.filter((i) => i.kind === scope).length;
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
  const listed = Math.min(matching, maxItems);
  return { matching, listed, beyond: matching - listed };
}

/** Why the Start button is unavailable, in words, or null when a run can start. */
export function startBlocker(opts: {
  active: boolean;
  hasProvider: boolean;
  needsKey: boolean;
  hasKey: boolean;
  scope: ScopeChoice;
  checkedCount: number;
  maxItems: number;
  matching: number;
  messageChars: number;
  maxMessageChars: number;
}): string | null {
  if (opts.active) return "The assistant is already working. Stop it or wait for it to finish.";
  if (!opts.hasProvider) return "Choose a provider in step 1.";
  if (opts.needsKey && !opts.hasKey) return "Enter your key in step 1 first.";
  if (opts.scope === "checked" && opts.checkedCount === 0) return "Check the items you want in step 3 first.";
  if (opts.scope === "checked" && opts.checkedCount > opts.maxItems) return `Check at most ${opts.maxItems} items for one run.`;
  if (opts.matching === 0) return "No item matches this scope.";
  if (opts.messageChars > opts.maxMessageChars) return `The message is longer than ${opts.maxMessageChars.toLocaleString()} characters.`;
  return null;
}

/** The step to open when the researcher has not chosen one. */
export function initialStep(opts: { hasKey: boolean; suggested: number; decided: number }): Step {
  if (opts.suggested > 0 || opts.decided > 0) return "decide";
  return opts.hasKey ? "run" : "connect";
}

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

const REASON_TEXT: Record<string, string> = {
  unresolved: "No match was found for this name",
  uncorroborated: "The match has no independent evidence for it",
  contradicted: "Independent evidence contradicts the match",
  unavailable: "There was nothing to check the match against",
  ambiguous: "One row links to more than one row in the other cohort",
  superseded: "A later item replaces this one",
};

/** Why an item is under review, in words; an unknown reason is shown as the package wrote it. */
export function reasonText(reason: string): string {
  return REASON_TEXT[reason] ?? reason.replace(/_/g, " ");
}

/** A suggestion or answer in words, with the candidate's name when it is a stored candidate. */
export function choiceText(choice: string | null | undefined, candidates: readonly ReviewCandidate[] = []): string {
  if (!choice) return "";
  const c = candidates.find((x) => x.curie === choice);
  return c?.name ? `${c.name} (${choice})` : answerText(choice);
}

/** A choice in a few words, for the queue's badges: the CURIE as it is, link answers and none in one or two words. */
export function shortChoice(choice: string | null | undefined): string {
  if (!choice) return "";
  if (choice === NONE_ANSWER) return "None";
  if (choice === "same") return "Same";
  if (choice === "different") return "Different";
  if (choice === "cannot_tell") return "Cannot tell";
  return choice;
}

export function formatScore(score: number | null | undefined): string {
  if (score == null || Number.isNaN(score)) return "no score";
  return score.toFixed(2);
}

/**
 * Plain facts that put a suggestion beside BioMapper's evidence, so the researcher can check it rather than trust it.
 * They describe the evidence; they never judge the suggestion.
 */
export function suggestionFacts(opts: {
  kind: "row" | "link";
  choice: string;
  engineChoice?: string | null;
  candidates?: readonly ReviewCandidate[] | null;
  link?: HarmonizeLinkDetail | null;
}): string[] {
  const out: string[] = [];
  if (opts.kind === "row") {
    const cands = opts.candidates ?? null;
    const engine = opts.engineChoice ?? null;
    if (opts.choice === NONE_ANSWER) {
      out.push(cands ? `Rejects all ${plural(cands.length, "stored candidate")}${engine ? ", BioMapper's choice included" : ""}.` : "Rejects every candidate.");
    } else if (engine && opts.choice === engine) {
      out.push("Agrees with BioMapper's choice.");
    } else if (engine) {
      out.push(`Differs from BioMapper's choice (${engine}).`);
    } else {
      out.push("BioMapper made no choice for this row.");
    }
    if (cands && opts.choice !== NONE_ANSWER) {
      const idx = cands.findIndex((c) => c.curie === opts.choice);
      if (idx >= 0) out.push(`It is stored candidate ${idx + 1} of ${cands.length}, score ${formatScore(cands[idx].score)}.`);
      else if (opts.choice !== engine) out.push("It is not among the stored candidates.");
    }
    if (cands && cands.length > 0) {
      const top = cands.reduce((a, b) => ((b.score ?? -Infinity) > (a.score ?? -Infinity) ? b : a));
      if (top.curie !== opts.choice) out.push(`The highest-scoring candidate is ${top.curie} (score ${formatScore(top.score)}).`);
    }
  } else {
    const a = opts.link?.a?.node ?? null;
    const b = opts.link?.b?.node ?? null;
    if (a && b) out.push(a === b ? `Both sides resolve to the same node, ${a}.` : `The sides resolve to different nodes, ${a} and ${b}.`);
    else if (opts.link) out.push("At least one side has no node.");
  }
  return out;
}

// ---------------------------------------------------------------------------
// Activity feed
// ---------------------------------------------------------------------------

export interface FeedEntry {
  tone: "neutral" | "info" | "success" | "warning" | "danger";
  title: string;
  body?: string;
  ref?: string;
}

const TOOL_TEXT: Record<string, string> = {
  list_review_items: "Listed the review items",
  get_review_item: "Read",
  get_candidates: "Read the stored candidates of",
  record_suggestion: "Recorded a suggestion on",
};

const DONE_TEXT: Record<string, string> = {
  finished: "Finished",
  stopped: "Stopped",
  error: "Ended with an error",
  timeout: "Ran out of time",
  step_cap: "Reached its step limit",
};

export const ERROR_TITLE: Record<string, string> = {
  bad_key: "The key was rejected",
  out_of_credits: "The provider account is out of credit",
  rate_limited: "The provider is limiting requests",
  provider_unreachable: "The provider could not be reached",
  provider_error: "The provider reported an error",
  timeout: "The run ran out of time",
  step_cap: "The run reached its step limit",
  error: "The assistant reported a problem",
};

/** One stream event as a line of the activity feed, or null for events the feed does not show (progress). */
export function feedEntry(ev: AssistantStreamEvent, labels: Map<string, string>): FeedEntry | null {
  const name = (ref: string) => labels.get(ref) ?? ref;
  switch (ev.event) {
    case "started":
      return {
        tone: "info",
        title: `Started on ${plural(ev.data.listedCount, "item")}`,
        body: `${ev.data.provider}, ${ev.data.model}${ev.data.beyond > 0 ? `. ${plural(ev.data.beyond, "more matching item")} left out by the per-run limit.` : "."}`,
      };
    case "tool_call": {
      const verb = TOOL_TEXT[ev.data.tool] ?? `Called ${ev.data.tool}`;
      const on = ev.data.refs.length ? ` ${ev.data.refs.map(name).join(", ")}` : "";
      const outcome = ev.data.outcome === "ok" ? "" : ev.data.outcome === "refused" ? " (refused)" : " (failed)";
      return {
        tone: ev.data.outcome === "ok" ? "neutral" : "warning",
        title: `${verb}${on}${outcome}`,
        body: ev.data.message || undefined,
        ref: ev.data.refs.length === 1 ? ev.data.refs[0] : undefined,
      };
    }
    case "suggestion":
      return { tone: "success", title: `Suggested ${answerText(ev.data.choice)} for ${name(ev.data.ref)}`, body: ev.data.reason, ref: ev.data.ref };
    case "text":
      return { tone: "neutral", title: "The assistant wrote", body: ev.data.text };
    case "error":
      return { tone: "danger", title: ERROR_TITLE[ev.data.kind] ?? "The assistant reported a problem", body: ev.data.message };
    case "done":
      return {
        tone: ev.data.reason === "finished" ? "success" : ev.data.reason === "stopped" ? "warning" : "danger",
        title: DONE_TEXT[ev.data.reason] ?? `Ended (${ev.data.reason})`,
        body: `${ev.data.handled} of ${ev.data.listed} listed items got a suggestion; ${ev.data.notHandled} did not.`,
      };
    default:
      return null;
  }
}

/**
 * The item before or after `ref` in `list` (wrapping is off): null at either end. When `ref` is not in `list` (the
 * open item is hidden by the filters), `all` gives the full order and the nearest listed item in that direction is
 * returned; without `all` there is none.
 */
export function neighbour<T extends { ref: string }>(
  list: readonly T[],
  ref: string | null,
  dir: 1 | -1,
  all?: readonly { ref: string }[],
): T | null {
  if (!ref) return dir === 1 ? (list[0] ?? null) : null;
  const i = list.findIndex((x) => x.ref === ref);
  if (i >= 0) return list[i + dir] ?? null;
  if (!all) return null;
  const order = new Map(all.map((x, n) => [x.ref, n]));
  const at = order.get(ref);
  if (at === undefined) return null;
  if (dir === 1) return list.find((x) => (order.get(x.ref) ?? -1) > at) ?? null;
  for (let k = list.length - 1; k >= 0; k--) if ((order.get(list[k].ref) ?? Infinity) < at) return list[k];
  return null;
}

// ---------------------------------------------------------------------------
// Bulk actions
// ---------------------------------------------------------------------------

export interface BulkPlan {
  /** Checked items the filters show, in queue order: the only ones a bulk action may touch. */
  visible: string[];
  /** Checked items the filters hide. */
  hidden: string[];
  /** Visible checked items with no decision yet. */
  undecided: string[];
  /** Visible checked items that already have a decision. */
  decided: string[];
}

/** Split the checked items into what a bulk action acts on by default (visible, undecided) and the rest. */
export function bulkPlan(checked: readonly string[], shown: readonly Item[], decisions: Map<string, ReviewDecision>): BulkPlan {
  const isChecked = new Set(checked);
  const shownRefs = new Set(shown.map((i) => i.ref));
  const visible = shown.filter((i) => isChecked.has(i.ref)).map((i) => i.ref);
  return {
    visible,
    hidden: checked.filter((r) => !shownRefs.has(r)),
    undecided: visible.filter((r) => !decisions.has(r)),
    decided: visible.filter((r) => decisions.has(r)),
  };
}

/** A decision's state in one string ("none" for no decision), to tell whether it changed since a moment. */
export function decisionStamp(d: ReviewDecision | undefined): string {
  return d ? `${d.status}|${d.answer ?? ""}|${d.note}|${d.decidedAt}` : "none";
}

/** Each ref's decision stamp now. */
export function stampsOf(refs: readonly string[], decisions: Map<string, ReviewDecision>): Record<string, string> {
  return Object.fromEntries(refs.map((r) => [r, decisionStamp(decisions.get(r))]));
}

/**
 * What a bulk action acts on: the visible undecided items, plus the decided ones whose replacement the researcher
 * approved, while their decision is still the one approved. Approval is bound to those refs and that state: a newly
 * checked decided item, or one decided again since, is kept until approved too.
 */
export function bulkTargets(
  plan: BulkPlan,
  approved: Record<string, string>,
  decisions: Map<string, ReviewDecision>,
): { targets: string[]; replacing: string[]; kept: string[] } {
  const ok = (r: string) => approved[r] !== undefined && approved[r] === decisionStamp(decisions.get(r));
  const decided = new Set(plan.decided);
  return {
    targets: plan.visible.filter((r) => !decided.has(r) || ok(r)),
    replacing: plan.decided.filter(ok),
    kept: plan.decided.filter((r) => !ok(r)),
  };
}

/**
 * Of the refs a failed batch left, those whose decision is as it was when the action started (to retry) and those
 * changed since (decided or cleared by hand meanwhile: left as they are).
 */
export function unchangedSince(
  refs: readonly string[],
  before: Record<string, string>,
  decisions: Map<string, ReviewDecision>,
): { send: string[]; changed: string[] } {
  const send: string[] = [];
  const changed: string[] = [];
  for (const r of refs) (before[r] === decisionStamp(decisions.get(r)) ? send : changed).push(r);
  return { send, changed };
}

/** The sentence after a bulk decide: done, skipped for want of a suggestion (D-10), already-decided kept, changed since. */
export function bulkOutcome(label: string, done: number, skipped: number, kept: number, changed = 0): string {
  const parts = [`${label}: ${plural(done, "item")} done.`];
  if (skipped) parts.push(`${plural(skipped, "item")} had no suggestion and ${skipped === 1 ? "was" : "were"} skipped.`);
  if (kept) parts.push(`${plural(kept, "item")} already decided ${kept === 1 ? "was" : "were"} kept.`);
  if (changed) parts.push(changedText(changed));
  return parts.join(" ");
}

/** Items a retry left alone because their decision changed after the first try. */
export function changedText(changed: number): string {
  return `${plural(changed, "item")} changed since the first try and ${changed === 1 ? "was" : "were"} left as ${changed === 1 ? "it is" : "they are"}.`;
}

/** The sentence after a batched write that failed part way: what was saved, what remains (issue #64). */
export function partialOutcome(label: string, verb: "saved" | "cleared", done: number, remaining: number, message: string): string {
  if (done === 0) return `${label} did not complete: ${message}`;
  return `${label} stopped part way: ${plural(done, "item")} ${done === 1 ? "was" : "were"} ${verb}, ${plural(remaining, "item")} ${remaining === 1 ? "remains" : "remain"}. ${message}`;
}
