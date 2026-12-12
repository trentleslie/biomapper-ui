// One review item as a card in the conversation: why it is under review, BioMapper's side (the engine's choice, or a
// link's two nodes), the stored candidates, the assistant's suggestion with its reason, and the researcher's decision
// with the controls to make it. Three authors, kept apart and labelled (M6). Every name and every reason is rendered
// as a plain text node (M7).

import { useState } from "react";
import { Bot, Check, ChevronDown, ChevronRight, Link2, MessageSquarePlus, Rows3, UserCheck } from "lucide-react";
import type { HarmonizeReviewItemSummary, ReviewDecision, ReviewDecisionStatus, ReviewSuggestion } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useReviewCandidates, type useReviewDecisions } from "@/hooks/use-review";
import { cn } from "@/lib/utils";
import { errorMessage, formatWhen } from "@/lib/harmonize";
import { LINK_ANSWERS, LINK_ANSWER_LABEL, NONE_ANSWER, answerText, decisionMatchesText } from "@/lib/review-decisions";
import { Mono, Untrusted } from "../common";
import { DECISION_WORD } from "./conversation";

export interface CardSuggestion {
  suggestionId: string;
  choice: string;
  reason: string;
  provider: string | null;
  model: string | null;
  byAssistant: boolean;
  recordedAt: string;
}

export function fromServerSuggestion(s: ReviewSuggestion): CardSuggestion {
  return { suggestionId: s.suggestionId, choice: s.choice, reason: s.reason, provider: s.provider, model: s.model, byAssistant: s.byAssistant, recordedAt: s.recordedAt };
}

type Decisions = ReturnType<typeof useReviewDecisions>;

export function decisionLine(d: ReviewDecision | undefined): string {
  if (!d) return "No decision yet";
  if (d.status === "settled") return `Settled: ${answerText(d.answer)}`;
  return DECISION_WORD[d.status];
}

const DECISION_TONE: Record<ReviewDecisionStatus | "none", string> = {
  none: "border-neutral-200 bg-neutral-50 text-neutral-600",
  settled: "border-success-border bg-success-bg text-success",
  send_to_expert: "border-info-border bg-info-bg text-info",
  left: "border-warning-border bg-warning-bg text-warning",
};

export function DecisionPill({ decision, className }: { decision: ReviewDecision | undefined; className?: string }) {
  return (
    <span
      className={cn("inline-flex max-w-full items-center gap-1 rounded-sm border px-2 py-0.5 text-xs font-medium [overflow-wrap:anywhere]", DECISION_TONE[decision?.status ?? "none"], className)}
      data-testid="decision-pill"
    >
      {decision ? <UserCheck aria-hidden size={12} className="shrink-0" /> : null}
      {decision ? `Your decision: ${decisionLine(decision)}` : "No decision yet"}
    </span>
  );
}

function who(s: CardSuggestion, providerName: (id: string) => string = (id) => id): string {
  if (!s.byAssistant) return "Suggested outside this app's assistant";
  const by = [s.provider ? providerName(s.provider) : null, s.model].filter(Boolean).join(" · ");
  return by ? `Assistant's suggestion · ${by}` : "Assistant's suggestion";
}

export function ItemCard({
  jobId,
  itemRef,
  item,
  suggestion,
  currentSuggestion,
  decision,
  decisions,
  decisionsReady,
  onAsk,
  highlight = false,
  providerName,
}: {
  jobId: string;
  itemRef: string;
  item: HarmonizeReviewItemSummary | undefined;
  /** The suggestion this card shows: the one this reply made, or the current one. */
  suggestion: CardSuggestion | undefined;
  /** The item's current suggestion on the server (a later run may have replaced this card's). */
  currentSuggestion: ReviewSuggestion | undefined;
  decision: ReviewDecision | undefined;
  decisions: Decisions;
  decisionsReady: boolean;
  onAsk?: (ref: string) => void;
  highlight?: boolean;
  providerName?: (id: string) => string;
}) {
  const [expanded, setExpanded] = useState<boolean | null>(null);
  // The note being written, shared by every control that saves a decision. When the saved note changes (a save, a
  // refetch), it follows unless the researcher has edited it since.
  const savedNote = decision?.note ?? "";
  const [note, setNote] = useState(savedNote);
  const [syncedNote, setSyncedNote] = useState(savedNote);
  if (syncedNote !== savedNote) {
    if (note === syncedNote) setNote(savedNote);
    setSyncedNote(savedNote);
  }
  const open = expanded ?? !decision;
  const isLink = item?.kind === "link";
  const label = item?.label ?? itemRef;
  const cands = useReviewCandidates(jobId, item && item.kind === "row" ? itemRef : null);
  const nameOf = (curie: string | null | undefined) => (curie ? cands.data?.candidates.find((c) => c.curie === curie)?.name ?? null : null);
  const replaced = !!suggestion && !!currentSuggestion && currentSuggestion.suggestionId !== suggestion.suggestionId;
  const titleId = `card-${cssId(itemRef)}-${suggestion?.suggestionId ?? "item"}`;

  return (
    <article
      aria-labelledby={titleId}
      data-testid="item-card"
      data-ref={itemRef}
      className={cn(
        "rounded border bg-white transition-shadow",
        highlight ? "border-ph-navy ring-2 ring-ph-navy/30" : "border-neutral-200",
      )}
    >
      <header className="flex flex-wrap items-start justify-between gap-2 px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-500">
            <span className="inline-flex items-center gap-1 rounded-sm border border-neutral-200 bg-neutral-50 px-1.5 py-0.5 font-medium text-neutral-700">
              {isLink ? <Link2 aria-hidden size={12} /> : <Rows3 aria-hidden size={12} />}
              {item ? (isLink ? "Link" : "Row") : "Item"}
            </span>
            {item && item.cohorts.length > 0 && <span className="[overflow-wrap:anywhere]">{item.cohorts.join(", ")}</span>}
          </div>
          <h4 id={titleId} className="mt-1 text-sm font-semibold text-neutral-900 [overflow-wrap:anywhere]">
            <Untrusted value={label} />
          </h4>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {decisionsReady && <DecisionPill decision={decision} />}
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={open}
            aria-label={open ? `Fold ${label}` : `Unfold ${label}`}
            onClick={() => setExpanded(!open)}
          >
            {open ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
            {open ? "Fold" : "Show"}
          </Button>
        </div>
      </header>

      {!open && (suggestion || decision?.note) && (
        <div className="space-y-0.5 border-t border-neutral-100 px-4 py-2 text-xs text-neutral-600 [overflow-wrap:anywhere]">
          {suggestion && (
            <p>
              {suggestion.byAssistant ? "Assistant suggested" : "Suggested outside this app's assistant"}:{" "}
              <span className="font-medium text-neutral-800">{choiceText(suggestion.choice, nameOf(suggestion.choice))}</span>
              {suggestion.byAssistant && suggestion.provider ? ` · ${providerName ? providerName(suggestion.provider) : suggestion.provider}${suggestion.model ? ` · ${suggestion.model}` : ""}` : ""}
            </p>
          )}
          {decision?.note && <p>Your note: {decision.note}</p>}
        </div>
      )}

      {open && (
        <div className="space-y-4 border-t border-neutral-100 px-4 py-4">
          {!item ? (
            <p className="text-sm text-neutral-500">This item's details are loading.</p>
          ) : (
            <>
              <div>
                <p className="text-xs font-medium uppercase tracking-wider text-neutral-500">Why it is under review</p>
                <p className="mt-0.5 text-sm text-neutral-800 [overflow-wrap:anywhere]">{item.reasons.length ? item.reasons.join("; ") : "No reason was given."}</p>
              </div>
              {isLink ? <LinkEvidence item={item} /> : <RowEvidence jobId={jobId} item={item} suggestion={suggestion} decision={decision} decisions={decisions} decisionsReady={decisionsReady} note={note} />}
            </>
          )}

          <SuggestionBox suggestion={suggestion} replaced={replaced} providerName={providerName} choiceName={suggestion ? nameOf(suggestion.choice) : null} />

          {item && (
            <DecisionControls
              item={item}
              suggestion={suggestion}
              decision={decision}
              decisions={decisions}
              decisionsReady={decisionsReady}
              onAsk={onAsk}
              note={note}
              setNote={setNote}
            />
          )}
        </div>
      )}
    </article>
  );
}

/** A choice in words, with the candidate's name when the run stored one (plain text). */
export function choiceText(choice: string, name: string | null | undefined): string {
  const text = answerText(choice);
  return name ? `${name} (${text})` : text;
}

function cssId(ref: string): string {
  return ref.replace(/[^A-Za-z0-9_-]/g, "_");
}

function SuggestionBox({
  suggestion,
  replaced,
  providerName,
  choiceName,
}: {
  suggestion: CardSuggestion | undefined;
  replaced: boolean;
  providerName?: (id: string) => string;
  choiceName: string | null;
}) {
  if (!suggestion) {
    return (
      <div className="rounded border border-dashed border-neutral-300 px-3 py-2 text-sm text-neutral-500" data-testid="assistant-suggestion">
        The assistant has not suggested anything for this item yet.
      </div>
    );
  }
  return (
    <div className="rounded border border-neutral-200 border-l-4 border-l-ph-teal bg-neutral-50 px-3 py-2" data-testid="assistant-suggestion">
      <p className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-neutral-700">
        <Bot aria-hidden size={14} className="text-ph-navy" />
        {who(suggestion, providerName)}
      </p>
      <p className="mt-1 text-sm text-neutral-900 [overflow-wrap:anywhere]">
        Suggests: <strong className="font-semibold">{choiceText(suggestion.choice, choiceName)}</strong>
      </p>
      <p className="mt-1 whitespace-pre-wrap text-sm text-neutral-700 [overflow-wrap:anywhere]">
        <span className="font-medium text-neutral-900">Reason: </span>
        {suggestion.reason || "No reason was given."}
      </p>
      <p className="mt-1 text-xs text-neutral-500">
        A suggestion only: not BioMapper's resolution and not your decision. Recorded {formatWhen(suggestion.recordedAt)}.
        {replaced ? " A later run has suggested something else for this item; the newest suggestion is the one a bulk decision uses." : ""}
      </p>
    </div>
  );
}

function LinkEvidence({ item }: { item: HarmonizeReviewItemSummary }) {
  const [a, b] = item.nodes;
  return (
    <div>
      <p className="text-xs font-medium uppercase tracking-wider text-neutral-500">BioMapper linked these</p>
      <div className="mt-1 grid gap-2 sm:grid-cols-[1fr_auto_1fr] sm:items-center">
        <div className="rounded border border-neutral-200 px-3 py-2 text-sm [overflow-wrap:anywhere]">
          <Mono>{a ?? "No node"}</Mono>
        </div>
        <span aria-hidden className="text-center text-neutral-400">
          ↔
        </span>
        <div className="rounded border border-neutral-200 px-3 py-2 text-sm [overflow-wrap:anywhere]">
          <Mono>{b ?? "No node"}</Mono>
        </div>
      </div>
      <p className="mt-1 text-xs text-neutral-500">{item.nRows > 0 ? `${item.nRows} rows are joined by this link.` : ""} The question: are these the same thing?</p>
    </div>
  );
}

function RowEvidence({
  jobId,
  item,
  suggestion,
  decision,
  decisions,
  decisionsReady,
  note,
}: {
  jobId: string;
  item: HarmonizeReviewItemSummary;
  suggestion: CardSuggestion | undefined;
  decision: ReviewDecision | undefined;
  decisions: Decisions;
  decisionsReady: boolean;
  note: string;
}) {
  const cands = useReviewCandidates(jobId, item.ref);
  const list = cands.data?.candidates ?? [];
  const top = Math.max(0, ...list.map((c) => c.score ?? 0));
  const [error, setError] = useState<string | null>(null);
  const settled = decision?.status === "settled" ? decision.answer : null;
  const settleWith = async (answer: string) => {
    setError(null);
    try {
      await decisions.setDecision(item.ref, { status: "settled", answer, note: note.trim() || null });
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  const engineInList = !!item.engineChoice && list.some((c) => c.curie === item.engineChoice);

  return (
    <div className="space-y-2">
      <div>
        <p className="text-xs font-medium uppercase tracking-wider text-neutral-500">BioMapper's choice</p>
        <p className="mt-0.5 text-sm">
          <Mono>{item.engineChoice || "None: BioMapper chose nothing"}</Mono>
        </p>
      </div>
      <div>
        <p className="text-xs font-medium uppercase tracking-wider text-neutral-500">Candidates the run stored</p>
        {cands.isLoading ? (
          <p className="mt-1 text-sm text-neutral-500" role="status">
            Loading the candidates.
          </p>
        ) : cands.isError ? (
          <p className="mt-1 text-sm text-danger" role="alert">
            The candidates did not load: {errorMessage(cands.error)}
          </p>
        ) : list.length === 0 ? (
          <p className="mt-1 text-sm text-neutral-500">No candidates were stored for this row ({cands.data?.status || "no status"}).</p>
        ) : (
          <ol className="scroll-visible mt-1 max-h-64 divide-y divide-neutral-100 rounded border border-neutral-200" data-testid="candidates">
            {list.map((c) => {
              const isEngine = c.curie === item.engineChoice;
              const isSuggested = c.curie === suggestion?.choice;
              const isSettled = c.curie === settled;
              return (
                <li key={c.curie} className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm", isSettled && "bg-success-bg")}>
                  <div className="min-w-0 flex-1">
                    <p className="[overflow-wrap:anywhere]">
                      <Untrusted value={c.name} /> <Mono className="text-neutral-500">{c.curie}</Mono>
                    </p>
                    <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-neutral-500">
                      {c.score != null && (
                        <span className="inline-flex items-center gap-1.5">
                          <span aria-hidden className="inline-block h-1.5 w-16 overflow-hidden rounded-full bg-neutral-100">
                            <span className="block h-full bg-ph-navy/60" style={{ width: `${top > 0 ? Math.round((100 * c.score) / top) : 0}%` }} />
                          </span>
                          score {c.score}
                        </span>
                      )}
                      {isEngine && <span className="rounded-sm border border-neutral-200 px-1">BioMapper's choice</span>}
                      {isSuggested && <span className="rounded-sm border border-ph-teal px-1 text-neutral-700">Assistant's suggestion</span>}
                      {isSettled && <span className="rounded-sm border border-success-border px-1 text-success">Your decision</span>}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!decisionsReady || decisions.writing || isSettled}
                    onClick={() => settleWith(c.curie)}
                    aria-label={`Settle ${item.label} with ${c.name ?? c.curie} (${c.curie})`}
                  >
                    {isSettled ? <Check aria-hidden /> : null}
                    {isSettled ? "Chosen" : "Settle with this"}
                  </Button>
                </li>
              );
            })}
          </ol>
        )}
        {item.engineChoice && !engineInList && !cands.isLoading && (
          <Button
            className="mt-2"
            size="sm"
            variant="secondary"
            disabled={!decisionsReady || decisions.writing || settled === item.engineChoice}
            onClick={() => settleWith(item.engineChoice as string)}
          >
            Settle with BioMapper's choice
          </Button>
        )}
        {error && (
          <p role="alert" className="mt-1 text-sm text-danger">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

function DecisionControls({
  item,
  suggestion,
  decision,
  decisions,
  decisionsReady,
  onAsk,
  note,
  setNote,
}: {
  item: HarmonizeReviewItemSummary;
  suggestion: CardSuggestion | undefined;
  decision: ReviewDecision | undefined;
  decisions: Decisions;
  decisionsReady: boolean;
  onAsk?: (ref: string) => void;
  note: string;
  setNote: (note: string) => void;
}) {
  const savedNote = decision?.note ?? "";
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const busy = !decisionsReady || decisions.writing;
  const isLink = item.kind === "link";
  const noteId = `note-${cssId(item.ref)}-${suggestion?.suggestionId ?? "item"}`;

  const save = async (status: ReviewDecisionStatus, answer?: string, what?: string) => {
    setError(null);
    setDone(null);
    try {
      await decisions.setDecision(item.ref, { status, answer: status === "settled" ? answer : null, note: note.trim() || null });
      setDone(what ?? "Saved.");
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  const clear = async () => {
    setError(null);
    setDone(null);
    try {
      await decisions.clearDecisions([item.ref]);
      setDone("Decision cleared. The item has no decision now.");
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  const settledAnswer = decision?.status === "settled" ? decision.answer : null;

  return (
    <div className="space-y-3 rounded border border-neutral-200 px-3 py-3" role="group" aria-label={`Your decision on ${item.label}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-medium uppercase tracking-wider text-neutral-500">Your decision</p>
        {decision && (
          <p className="text-xs text-neutral-500" data-testid="item-decision">
            {decisionLine(decision)} · {formatWhen(decision.decidedAt)}
            {decisionMatchesText(decision) ? ` · ${decisionMatchesText(decision)}` : ""}
          </p>
        )}
      </div>
      {!decisionsReady && <p className="text-sm text-neutral-500">Your decisions are loading; the controls wake up once they have.</p>}

      <div className="flex flex-wrap gap-2">
        {suggestion && (
          <Button size="sm" disabled={busy || settledAnswer === suggestion.choice} onClick={() => save("settled", suggestion.choice, "Settled with the assistant's suggestion.")}>
            <Check aria-hidden />
            Accept the suggestion ({answerText(suggestion.choice)})
          </Button>
        )}
        {isLink &&
          LINK_ANSWERS.map((a) => (
            <Button
              key={a}
              size="sm"
              variant="secondary"
              disabled={busy || settledAnswer === a}
              onClick={() => save("settled", a, `Settled: ${LINK_ANSWER_LABEL[a]}.`)}
            >
              {LINK_ANSWER_LABEL[a]}
            </Button>
          ))}
        {!isLink && (
          <Button size="sm" variant="secondary" disabled={busy || settledAnswer === NONE_ANSWER} onClick={() => save("settled", NONE_ANSWER, "Settled: none of the candidates.")}>
            None of the candidates
          </Button>
        )}
        <Button size="sm" variant="secondary" disabled={busy || decision?.status === "send_to_expert"} onClick={() => save("send_to_expert", undefined, "Sent to an expert.")}>
          Send to an expert
        </Button>
        <Button size="sm" variant="secondary" disabled={busy || decision?.status === "left"} onClick={() => save("left", undefined, "Left for now.")}>
          Leave for now
        </Button>
        {decision && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={clear}>
            Clear decision
          </Button>
        )}
        {onAsk && (
          <Button size="sm" variant="ghost" onClick={() => onAsk(item.ref)}>
            <MessageSquarePlus aria-hidden />
            Ask about this item
          </Button>
        )}
      </div>

      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-[12rem] flex-1 space-y-1">
          <label htmlFor={noteId} className="text-xs font-medium text-neutral-700">
            Note (optional, kept with your decision)
          </label>
          <Input id={noteId} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why you decided this way" />
        </div>
        {decision && note !== savedNote && (
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => save(decision.status, decision.answer ?? undefined, "Note saved.")}>
            Save note
          </Button>
        )}
      </div>
      {decision?.note && note === savedNote && <p className="text-xs text-neutral-500 [overflow-wrap:anywhere]">Saved note: {decision.note}</p>}

      {done && !error && (
        <p role="status" className="text-xs text-success">
          {done}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
