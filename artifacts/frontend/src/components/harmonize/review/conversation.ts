// The conversation with the review assistant: what the researcher asked, what each assistant run did, and the item
// cards the researcher opened. Pure helpers plus a small in-memory store, kept per harmonization run for the life of
// the tab, so the conversation survives switching tabs and stages (never written to browser storage; it holds no key).

import type {
  AssistantRunRequest,
  AssistantStreamEvent,
  AssistantToolCallData,
  HarmonizeReviewItemSummary,
  ReviewDecision,
  ReviewDecisionStatus,
  ReviewSuggestion,
} from "@workspace/api-client-react";
import type { AssistantRunState } from "@/lib/assistant-stream";
import { plural } from "@/lib/harmonize";

// ---------------------------------------------------------------------------
// Scope
// ---------------------------------------------------------------------------

export type ScopeChoice = "all" | "row" | "link" | "unsuggested" | "chosen";

export const SCOPE_CHOICES: ScopeChoice[] = ["all", "row", "link", "unsuggested", "chosen"];

export const SCOPE_NAME: Record<ScopeChoice, string> = {
  all: "All items",
  row: "Rows only",
  link: "Links only",
  unsuggested: "No suggestion yet",
  chosen: "Chosen items",
};

export interface ScopeCounts {
  all: number;
  row: number;
  link: number;
  unsuggested: number;
  chosen: number;
}

/** How many items each scope matches, from the run's review items, the current suggestions and the chosen set. */
export function scopeCounts(
  items: readonly Pick<HarmonizeReviewItemSummary, "ref" | "kind">[],
  suggested: { has: (ref: string) => boolean },
  chosen: ReadonlySet<string>,
): ScopeCounts {
  let row = 0;
  let link = 0;
  let unsuggested = 0;
  for (const it of items) {
    if (it.kind === "link") link += 1;
    else row += 1;
    if (!suggested.has(it.ref)) unsuggested += 1;
  }
  return { all: items.length, row, link, unsuggested, chosen: chosen.size };
}

/** The request scope for a choice. Chosen refs keep the run's impact order when `order` is given. */
export function scopeRequest(choice: ScopeChoice, chosen: Iterable<string>, order?: readonly string[]): AssistantRunRequest["scope"] {
  switch (choice) {
    case "row":
    case "link":
      return { kind: choice };
    case "unsuggested":
      return { unsuggestedOnly: true };
    case "chosen": {
      const set = new Set(chosen);
      const refs = order ? order.filter((r) => set.has(r)) : [...set];
      if (order) for (const r of set) if (!refs.includes(r)) refs.push(r);
      return { refs };
    }
    default:
      return {};
  }
}

/** Why the scope cannot be sent as it is, or null when it can. */
export function scopeProblem(choice: ScopeChoice, counts: ScopeCounts, maxItems: number): string | null {
  if (choice === "chosen") {
    if (counts.chosen === 0) return "Choose at least one item in the item list first.";
    if (counts.chosen > maxItems) return `Choose at most ${maxItems} items: one run lists at most ${maxItems}.`;
    return null;
  }
  if (counts[choice] === 0) {
    return choice === "unsuggested" ? "Every item already has a suggestion." : `This run has no ${choice === "row" ? "row" : "link"} items.`;
  }
  return null;
}

/** The scope in words, as it shows on the researcher's message. */
export function scopeSentence(choice: ScopeChoice, counts: ScopeCounts, maxItems: number): string {
  const n = counts[choice];
  const capped = n > maxItems ? ` (the first ${maxItems} by impact)` : "";
  switch (choice) {
    case "all":
      return `All items: ${plural(n, "item")}${capped}`;
    case "row":
      return `Rows only: ${plural(n, "row")}${capped}`;
    case "link":
      return `Links only: ${plural(n, "link")}${capped}`;
    case "unsuggested":
      return `Items with no suggestion yet: ${plural(n, "item")}${capped}`;
    case "chosen":
      return `Chosen items: ${plural(n, "item")}`;
  }
}

// ---------------------------------------------------------------------------
// Turns
// ---------------------------------------------------------------------------

/** The researcher's request: an assistant run. */
export interface AskTurn {
  type: "ask";
  id: string;
  at: string;
  message: string;
  scope: ScopeChoice;
  scopeText: string;
  providerLabel: string;
  model: string;
  /** The run as last seen; null until it starts. */
  run: AssistantRunState | null;
  /** The page or tab closed while it ran, which cancels a run. */
  interrupted: boolean;
}

/** The researcher asked to see items (from the item list or the opening message); no model is called. */
export interface ShowTurn {
  type: "show";
  id: string;
  at: string;
  text: string;
  refs: string[];
}

export type Turn = AskTurn | ShowTurn;

export interface Conversation {
  turns: Turn[];
  /** Named in a follow-up so the assistant continues the same conversation. */
  conversationId: string | null;
  /** The ask turn the live assistant run belongs to. */
  liveTurnId: string | null;
  draft: { message: string; scope: ScopeChoice };
  chosen: string[];
}

export const EMPTY_CONVERSATION: Conversation = {
  turns: [],
  conversationId: null,
  liveTurnId: null,
  draft: { message: "", scope: "all" },
  chosen: [],
};

let seq = 0;
export function turnId(prefix: string): string {
  seq += 1;
  return `${prefix}-${Date.now().toString(36)}-${seq}`;
}

export function addAsk(c: Conversation, turn: AskTurn): Conversation {
  return { ...c, turns: [...c.turns, turn], liveTurnId: turn.id };
}

export function addShow(c: Conversation, turn: ShowTurn): Conversation {
  return { ...c, turns: [...c.turns, turn] };
}

/** Copy the live run's state into its turn; once the run has ended the turn is no longer live. */
export function syncLiveRun(c: Conversation, run: AssistantRunState, ended: boolean): Conversation {
  if (!c.liveTurnId) return c;
  const id = c.liveTurnId;
  return {
    ...c,
    conversationId: run.conversationId ?? c.conversationId,
    liveTurnId: ended ? null : id,
    turns: c.turns.map((t) => (t.type === "ask" && t.id === id ? { ...t, run } : t)),
  };
}

/** The page closed while a run was live: the server cancels it, so the turn says so. */
export function interruptLive(c: Conversation): Conversation {
  if (!c.liveTurnId) return c;
  const id = c.liveTurnId;
  return {
    ...c,
    liveTurnId: null,
    turns: c.turns.map((t) => (t.type === "ask" && t.id === id ? { ...t, interrupted: true } : t)),
  };
}

/** The last ask turn's run, if any. */
export function lastAsk(c: Conversation): AskTurn | null {
  for (let i = c.turns.length - 1; i >= 0; i -= 1) {
    const t = c.turns[i];
    if (t.type === "ask") return t;
  }
  return null;
}

// ---------------------------------------------------------------------------
// The assistant's reply, as blocks in event order
// ---------------------------------------------------------------------------

export type ReplyBlock =
  | { type: "steps"; key: string; calls: AssistantToolCallData[] }
  | { type: "text"; key: string; text: string }
  | { type: "suggestion"; key: string; ref: string; suggestionId: string; choice: string; reason: string; provider: string; model: string; recordedAt: string }
  | { type: "error"; key: string; kind: string; message: string };

/**
 * The reply in the order it happened: consecutive tool calls grouped into one steps block, each text and each
 * suggestion its own block, errors where they occurred. started, progress and done are shown by the turn's header
 * and footer instead.
 */
export function replyBlocks(events: readonly AssistantStreamEvent[]): ReplyBlock[] {
  const out: ReplyBlock[] = [];
  events.forEach((ev, i) => {
    const key = `${ev.event}-${i}`;
    switch (ev.event) {
      case "tool_call": {
        const last = out[out.length - 1];
        if (last && last.type === "steps") last.calls = [...last.calls, ev.data];
        else out.push({ type: "steps", key, calls: [ev.data] });
        break;
      }
      case "text":
        if (ev.data.text.trim()) out.push({ type: "text", key, text: ev.data.text });
        break;
      case "suggestion":
        out.push({ type: "suggestion", key, ...ev.data });
        break;
      case "error":
        out.push({ type: "error", key, kind: ev.data.kind, message: ev.data.message });
        break;
      default:
        break;
    }
  });
  return out;
}

const TOOL_VERB: Record<string, string> = {
  list_review_items: "Listed the review items",
  get_review_item: "Read the item",
  get_candidates: "Read the stored candidates",
  record_suggestion: "Recorded a suggestion",
};

/** One tool call in words. Labels are untrusted text: the caller renders the result as a text node. */
export function toolCallText(call: AssistantToolCallData, label: (ref: string) => string): string {
  const verb = TOOL_VERB[call.tool] ?? `Called ${call.tool}`;
  const on = call.refs.length ? ` for ${call.refs.map(label).join(", ")}` : "";
  const outcome = call.outcome === "ok" ? "" : call.outcome === "refused" ? " (refused" : ` (${call.outcome}`;
  const why = call.outcome === "ok" ? "" : `${call.message ? `: ${call.message}` : ""})`;
  return `${verb}${on}${outcome}${why}`;
}

/** The refs this reply suggested for, in order, without repeats. */
export function suggestedRefs(events: readonly AssistantStreamEvent[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const ev of events) {
    if (ev.event === "suggestion" && !seen.has(ev.data.ref)) {
      seen.add(ev.data.ref);
      out.push(ev.data.ref);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// How a run ended, in words
// ---------------------------------------------------------------------------

export const ERROR_TITLE: Record<string, string> = {
  bad_key: "Your key was rejected",
  out_of_credits: "The provider account is out of credit",
  rate_limited: "The provider is limiting requests",
  provider_unreachable: "The provider could not be reached",
  provider_error: "The provider reported an error",
  timeout: "The run took too long",
  step_cap: "The run reached its step limit",
  error: "The assistant reported a problem",
};

export function endSentence(run: AssistantRunState): string | null {
  const d = run.done;
  if (!d) return null;
  const head = d.reason === "finished" ? "Finished" : d.reason === "stopped" ? "Stopped" : "Ended with an error";
  const handled = `${d.handled} of ${plural(d.listed, "listed item")} got a suggestion`;
  const left = d.notHandled > 0 ? `; ${plural(d.notHandled, "listed item")} got none` : "";
  return `${head}. ${handled}${left}.`;
}

// ---------------------------------------------------------------------------
// Review progress
// ---------------------------------------------------------------------------

export interface ReviewTally {
  total: number;
  undecided: number;
  settled: number;
  send_to_expert: number;
  left: number;
  suggested: number;
  /** Settled decisions that took the assistant's suggestion. */
  tookSuggestion: number;
}

export function reviewTally(
  items: readonly Pick<HarmonizeReviewItemSummary, "ref">[],
  decisions: ReadonlyMap<string, Pick<ReviewDecision, "status" | "matchesSuggestion">>,
  suggestions: { has: (ref: string) => boolean },
): ReviewTally {
  const t: ReviewTally = { total: items.length, undecided: 0, settled: 0, send_to_expert: 0, left: 0, suggested: 0, tookSuggestion: 0 };
  for (const it of items) {
    const d = decisions.get(it.ref);
    if (!d) t.undecided += 1;
    else {
      t[d.status] += 1;
      if (d.status === "settled" && d.matchesSuggestion) t.tookSuggestion += 1;
    }
    if (suggestions.has(it.ref)) t.suggested += 1;
  }
  return t;
}

/** Percent widths for a stacked bar; they sum to 100 when total > 0, else all 0. */
export function percentParts(parts: readonly number[], total: number): number[] {
  if (total <= 0) return parts.map(() => 0);
  return parts.map((p) => (100 * Math.max(0, p)) / total);
}

export type ItemFilter = "all" | "undecided" | "decided" | "suggested" | "unsuggested" | "row" | "link";

export const ITEM_FILTER_NAME: Record<ItemFilter, string> = {
  all: "All items",
  undecided: "No decision yet",
  decided: "Decided",
  suggested: "With a suggestion",
  unsuggested: "No suggestion yet",
  row: "Rows",
  link: "Links",
};

export function filterItems<T extends Pick<HarmonizeReviewItemSummary, "ref" | "kind">>(
  items: readonly T[],
  filter: ItemFilter,
  decisions: { has: (ref: string) => boolean },
  suggestions: { has: (ref: string) => boolean },
): T[] {
  switch (filter) {
    case "undecided":
      return items.filter((i) => !decisions.has(i.ref));
    case "decided":
      return items.filter((i) => decisions.has(i.ref));
    case "suggested":
      return items.filter((i) => suggestions.has(i.ref));
    case "unsuggested":
      return items.filter((i) => !suggestions.has(i.ref));
    case "row":
    case "link":
      return items.filter((i) => i.kind === filter);
    default:
      return [...items];
  }
}

/** A bulk result in words, naming skipped items (no current suggestion). */
export function bulkSentence(action: string, decided: number, skipped: number): string {
  const head = `${action}: ${plural(decided, "item")} decided`;
  if (!skipped) return `${head}.`;
  return `${head}; ${plural(skipped, "item")} had no suggestion and ${skipped === 1 ? "was" : "were"} skipped.`;
}

export const DECISION_WORD: Record<ReviewDecisionStatus, string> = {
  settled: "Settled",
  send_to_expert: "Sent to an expert",
  left: "Left for now",
};

/** Whether a turn card's suggestion is still the current one for its item. */
export function isCurrentSuggestion(cardSuggestionId: string, current: Pick<ReviewSuggestion, "suggestionId"> | undefined): boolean {
  return !current || current.suggestionId === cardSuggestionId;
}

// ---------------------------------------------------------------------------
// The store: one conversation per harmonization run, in memory for the tab
// ---------------------------------------------------------------------------

type Listener = () => void;

export function createConversationStore() {
  const byJob = new Map<string, Conversation>();
  const listeners = new Set<Listener>();
  const emit = () => {
    for (const fn of listeners) fn();
  };
  return {
    subscribe(fn: Listener) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    get(jobId: string): Conversation {
      return byJob.get(jobId) ?? EMPTY_CONVERSATION;
    },
    update(jobId: string, fn: (c: Conversation) => Conversation) {
      const prev = byJob.get(jobId) ?? EMPTY_CONVERSATION;
      const next = fn(prev);
      if (next === prev) return;
      byJob.set(jobId, next);
      emit();
    },
    reset(jobId: string) {
      const prev = byJob.get(jobId) ?? EMPTY_CONVERSATION;
      byJob.set(jobId, { ...EMPTY_CONVERSATION, chosen: prev.chosen });
      emit();
    },
  };
}

export type ConversationStore = ReturnType<typeof createConversationStore>;

/** The tab's conversations. Memory only: a reload starts a new conversation (decisions and suggestions stay on the server). */
export const conversations = createConversationStore();
