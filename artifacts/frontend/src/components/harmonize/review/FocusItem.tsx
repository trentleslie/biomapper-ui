// The item in focus: its question, BioMapper's evidence (the engine's choice and stored candidates for a row, the two
// linked sides for a link), the assistant's suggestion with its reason, and the step that settles it and moves on.
//
// All names and model text are plain text nodes (M7). BioMapper's choice, the assistant's suggestion and the
// researcher's decision are each labelled as whose they are (M6).

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, Check, ChevronsRight, Link2, Rows3, Send, Sparkles, Undo2 } from "lucide-react";
import {
  getGetHarmonizeReviewItemQueryKey,
  useGetHarmonizeReviewItem,
  type HarmonizeReviewItemDetail,
  type HarmonizeSideDetail,
  type ReviewCandidate,
  type ReviewDecision,
  type ReviewDecisionStatus,
  type ReviewSuggestion,
} from "@workspace/api-client-react";
import { Badge, badgeVariants } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { UseAssistantRun } from "@/hooks/use-assistant-run";
import { useReviewCandidates, type useReviewDecisions } from "@/hooks/use-review";
import { errorMessage, formatWhen, humanize } from "@/lib/harmonize";
import { DECISION_STATUS_LABEL, LINK_ANSWERS, LINK_ANSWER_LABEL, NONE_ANSWER, answerText, decisionMatchesText, suggestionAuthor } from "@/lib/review-decisions";
import { cn } from "@/lib/utils";
import { ErrorPanel, LoadingBlock, Mono, Untrusted } from "../common";
import { useRemembered } from "./memory";
import { itemQuestion, neighbour, nextUndecided, reasonSentences, scoreText, scoreWidths, type QueueItem } from "./queue";

type Decisions = ReturnType<typeof useReviewDecisions>;

export interface DecidedInfo {
  ref: string;
  label: string;
  text: string;
  /** The decision before this one (null: there was none), so it can be undone. */
  previous: ReviewDecision | null;
}

const enc = encodeURIComponent;

export function FocusItem({
  jobId,
  item,
  items,
  position,
  suggestion,
  suggestionsState,
  decisions,
  assistant,
  onFocus,
  onDecided,
}: {
  jobId: string;
  item: QueueItem;
  items: QueueItem[];
  position: number;
  suggestion: ReviewSuggestion | undefined;
  suggestionsState: "ready" | "loading" | "error";
  decisions: Decisions;
  assistant: UseAssistantRun;
  onFocus: (ref: string | null) => void;
  onDecided: (info: DecidedInfo) => void;
}) {
  const isRow = item.kind === "row";
  const detail = useGetHarmonizeReviewItem(enc(jobId), enc(item.ref), {
    query: { queryKey: getGetHarmonizeReviewItemQueryKey(enc(jobId), enc(item.ref)), staleTime: Infinity, retry: 1 },
  });
  const cands = useReviewCandidates(jobId, isRow ? item.ref : null);
  const candidates = cands.data?.candidates ?? [];
  const decision = decisions.byRef.get(item.ref);
  const decisionsReady = decisions.isSuccess;

  const [autoAdvance, setAutoAdvance] = useRemembered(jobId, "auto-advance", true);
  // The note draft is remembered until saved; with no draft the field shows the saved note.
  const savedNote = decision?.note ?? "";
  const [noteDraft, setNoteDraft] = useRemembered<string | null>(jobId, `note:${item.ref}`, null);
  const note = noteDraft ?? savedNote;
  const setNote = (v: string) => setNoteDraft(v);
  // A row's chosen answer: the saved one, else nothing until the researcher picks.
  const [answer, setAnswer] = useState<string>(decision?.status === "settled" ? decision.answer ?? "" : "");
  const [error, setError] = useState<string | null>(null);
  const [noteOpen, setNoteOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const busy = saving || decisions.writing || !decisionsReady;
  const queuedForAssistant = assistant.active && assistant.listed.some((l) => l.ref === item.ref);

  const save = async (status: ReviewDecisionStatus, ans?: string | null) => {
    if (busy) return;
    setError(null);
    setSaving(true);
    const previous = decision ?? null;
    try {
      await decisions.setDecision(item.ref, { status, answer: status === "settled" ? ans ?? null : null, note: note.trim() ? note : null });
      setNoteDraft(null);
      const text =
        status === "settled" ? `Settled “${item.label}” as ${answerWords(ans ?? "", candidates)}` : status === "send_to_expert" ? `Sent “${item.label}” to an expert` : `Left “${item.label}” for now`;
      onDecided({ ref: item.ref, label: item.label, text, previous });
      if (autoAdvance) onFocus(nextUndecided(items, decisions.byRef, item.ref, item.ref));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const saveNote = async () => {
    if (!decision || busy) return;
    setError(null);
    setSaving(true);
    try {
      await decisions.setDecision(item.ref, { status: decision.status, answer: decision.answer, note: note.trim() ? note : null });
      setNoteDraft(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const clear = async () => {
    if (!decision || busy) return;
    setError(null);
    setSaving(true);
    try {
      await decisions.clearDecisions([item.ref]);
      onDecided({ ref: item.ref, label: item.label, text: `Cleared the decision on “${item.label}”`, previous: decision });
      setAnswer("");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  // Keyboard: A takes the suggestion, E sends to an expert, L leaves, 1-3 answer a link, J/K move, N goes to the
  // next item with no decision. Ignored while typing in a field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.closest("input, textarea, select, [contenteditable='true']") || t.isContentEditable)) return;
      if (t?.closest("[role='dialog']")) return;
      // Only on this screen: the page itself, the tab panel holding the queue, or a control inside the queue.
      const root = document.querySelector("[data-testid='assistant-review']");
      if (t && t !== document.body && !(root && (root.contains(t) || t.contains(root)))) return;
      const k = e.key.toLowerCase();
      let handled = true;
      if (k === "a" && suggestion) void save("settled", suggestion.choice);
      else if (k === "e") void save("send_to_expert");
      else if (k === "l") void save("left");
      else if (k === "j") onFocus(neighbour(items, item.ref, 1) ?? item.ref);
      else if (k === "k") onFocus(neighbour(items, item.ref, -1) ?? item.ref);
      else if (k === "n") {
        const n = nextUndecided(items, decisions.byRef, item.ref);
        if (n) onFocus(n);
      } else if (!isRow && (k === "1" || k === "2" || k === "3")) void save("settled", LINK_ANSWERS[Number(k) - 1]);
      else handled = false;
      if (handled) e.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  // A new item in focus starts at its question: when the card's top is above the view (the researcher had scrolled
  // down to decide, or picked an item from the list below it), bring it back into view.
  const cardRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const el = cardRef.current;
    if (el && el.getBoundingClientRect().top < 0) el.scrollIntoView({ block: "start" });
  }, []);

  const prev = neighbour(items, item.ref, -1);
  const next = neighbour(items, item.ref, 1);
  const nextOpen = decisionsReady ? nextUndecided(items, decisions.byRef, item.ref) : null;
  const reasons = Array.from(new Set([...item.reasons, ...(detail.data?.link?.reviewReasons ?? [])]));

  return (
    <article ref={cardRef} aria-labelledby="focus-title" className="rounded border border-neutral-200 bg-white" data-testid="focus-item">
      {/* Where this item sits in the queue */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-200 px-5 py-2.5">
        <div className="flex items-center gap-2 text-sm text-neutral-500">
          <span className="tabular-nums" data-testid="focus-position">
            Item {position} of {items.length}
          </span>
          <Badge variant="neutral">
            {isRow ? <Rows3 aria-hidden size={12} /> : <Link2 aria-hidden size={12} />}
            {isRow ? "Row" : "Link"}
          </Badge>
          <span className="text-xs">Impact {item.impact}</span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Button variant="ghost" size="sm" disabled={!prev} onClick={() => prev && onFocus(prev)} aria-label="Previous item">
            <ArrowLeft aria-hidden /> Previous
          </Button>
          <Button variant="ghost" size="sm" disabled={!next} onClick={() => next && onFocus(next)} aria-label="Next item">
            Next <ArrowRight aria-hidden />
          </Button>
          <Button variant="secondary" size="sm" disabled={!nextOpen} onClick={() => nextOpen && onFocus(nextOpen)}>
            Next with no decision <ChevronsRight aria-hidden />
          </Button>
        </div>
      </div>

      <div className="space-y-5 px-5 py-5">
        {/* The question */}
        <header className="space-y-1">
          <h2 id="focus-title" className="text-xl font-semibold text-neutral-900 [overflow-wrap:anywhere]" data-testid="focus-label">
            <Untrusted value={item.label} />
          </h2>
          <p className="text-base text-neutral-700" data-testid="focus-question">
            {itemQuestion(item, detail.data?.link?.question)}
          </p>
          <ul className="space-y-0.5 text-sm text-neutral-500" data-testid="focus-why" aria-label="Why it is under review">
            {reasonSentences(reasons)
              .filter((r) => !itemQuestion(item, detail.data?.link?.question).startsWith(r.replace(/\.$/, "")))
              .map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </header>

        {/* Evidence */}
        {isRow ? (
          <RowEvidence
            item={item}
            detail={detail}
            cands={cands}
            candidates={candidates}
            suggestion={suggestion}
            answer={answer}
            setAnswer={setAnswer}
            disabled={busy}
          />
        ) : (
          <LinkEvidence detail={detail} />
        )}

        {/* The assistant's suggestion */}
        <SuggestionBox suggestion={suggestion} state={suggestionsState} queued={queuedForAssistant} candidates={candidates} />

        {/* A note, saved with the decision */}
        <div className="space-y-2">
          {noteOpen || note ? (
            <div className="space-y-1">
              <Label htmlFor={`note-${item.ref}`}>Note (optional, saved with the decision)</Label>
              <Textarea
                id={`note-${item.ref}`}
                rows={2}
                maxLength={2000}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                autoFocus={noteOpen && !note}
                placeholder="Why you decided this, for whoever reads the table later."
                data-testid="decision-note"
              />
              {decision && note !== savedNote && (
                <Button size="sm" variant="secondary" disabled={busy} onClick={saveNote}>
                  Save the note
                </Button>
              )}
            </div>
          ) : (
            <button type="button" className="text-sm font-medium text-ph-navy hover:underline" onClick={() => setNoteOpen(true)}>
              + Add a note (saved with the decision)
            </button>
          )}
        </div>

        {/* The decision: kept in view at the bottom while the evidence scrolls */}
        <section
          aria-labelledby="decide-title"
          className="-mx-5 -mb-5 space-y-2.5 border-t-2 border-ph-navy bg-white px-5 py-3 xl:sticky xl:bottom-0 xl:z-10 xl:shadow-[0_-4px_12px_rgba(11,21,45,0.08)]"
          data-testid="decide"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <h3 id="decide-title" className="text-sm font-semibold text-neutral-900">
              Your decision
            </h3>
            <p className="text-sm text-neutral-700" data-testid="item-decision" aria-live="polite">
              {!decisionsReady ? (
                decisions.isError ? "Your decisions did not load, so this item cannot be decided yet." : "Loading your decision"
              ) : decision ? (
                <>
                  <strong>{decision.status === "settled" ? `Settled: ${answerWords(decision.answer ?? "", candidates)}` : DECISION_STATUS_LABEL[decision.status]}</strong>
                  {decisionMatchesText(decision) && <span> · {decisionMatchesText(decision)}</span>}
                  <span className="text-neutral-500"> · {formatWhen(decision.decidedAt)}</span>
                  {decision.note && <span className="text-neutral-500"> · with a note</span>}
                </>
              ) : (
                "None yet"
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {suggestion && (
              <Button disabled={busy} onClick={() => save("settled", suggestion.choice)} data-testid="take-suggestion">
                <Sparkles aria-hidden /> Take the suggestion: <span className="max-w-[16rem] truncate">{answerWords(suggestion.choice, candidates)}</span>
              </Button>
            )}
            {isRow ? (
              <Button variant={suggestion ? "secondary" : "default"} disabled={busy || !answer} onClick={() => save("settled", answer)} data-testid="settle-chosen">
                <Check aria-hidden />
                {answer ? (
                  <>
                    Settle as <span className="max-w-[16rem] truncate">{answerWords(answer, candidates)}</span>
                  </>
                ) : (
                  "Pick an answer above to settle"
                )}
              </Button>
            ) : (
              <div className="flex flex-wrap gap-2" role="group" aria-label="Settle the link as">
                {LINK_ANSWERS.map((a, i) => (
                  <Button key={a} variant="secondary" disabled={busy} onClick={() => save("settled", a)}>
                    {LINK_ANSWER_LABEL[a]}
                    {suggestion?.choice === a && <span className="text-xs font-normal text-ph-navy">(suggested)</span>}
                    <Kbd aria-hidden>{i + 1}</Kbd>
                  </Button>
                ))}
              </div>
            )}
            <span aria-hidden className="mx-1 hidden h-6 w-px bg-neutral-200 xl:block" />
            <Button variant="secondary" disabled={busy} onClick={() => save("send_to_expert")}>
              <Send aria-hidden /> Send to an expert
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => save("left")}>
              Leave for now
            </Button>
            {decision && (
              <Button variant="ghost" disabled={busy} onClick={clear}>
                <Undo2 aria-hidden /> Clear decision
              </Button>
            )}
          </div>

          {error && (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-neutral-500">
            <label className="flex items-center gap-2 text-neutral-700">
              <input type="checkbox" className="accent-ph-navy" checked={autoAdvance} onChange={(e) => setAutoAdvance(e.target.checked)} />
              After deciding, go to the next item with no decision
            </label>
            <span>
              Keys: {suggestion && <><Kbd>A</Kbd> take suggestion · </>}
              <Kbd>E</Kbd> expert · <Kbd>L</Kbd> leave · <Kbd>J</Kbd>/<Kbd>K</Kbd> next/previous · <Kbd>N</Kbd> next undecided
            </span>
          </div>
        </section>
      </div>
    </article>
  );
}

/** An answer in words, with the candidate's name when it is one of the stored candidates. Plain text. */
function answerWords(answer: string, candidates: readonly ReviewCandidate[]): string {
  const c = candidates.find((x) => x.curie === answer);
  return c?.name ? `${c.name} (${c.curie})` : answerText(answer) || "no answer";
}

// ---------------------------------------------------------------------------
// Evidence
// ---------------------------------------------------------------------------

type DetailQuery = UseQueryResult<HarmonizeReviewItemDetail, unknown>;

function Field({ label, children, testId }: { label: string; children: ReactNode; testId?: string }) {
  return (
    <div data-testid={testId}>
      <p className="text-xs font-medium uppercase tracking-wider text-neutral-500">{label}</p>
      <div className="mt-0.5 text-sm text-neutral-900 [overflow-wrap:anywhere]">{children}</div>
    </div>
  );
}

function RowEvidence({
  item,
  detail,
  cands,
  candidates,
  suggestion,
  answer,
  setAnswer,
  disabled,
}: {
  item: QueueItem;
  detail: DetailQuery;
  cands: ReturnType<typeof useReviewCandidates>;
  candidates: ReviewCandidate[];
  suggestion: ReviewSuggestion | undefined;
  answer: string;
  setAnswer: (a: string) => void;
  disabled: boolean;
}) {
  const row = detail.data?.row;
  const engine = item.engineChoice ?? row?.engineChoice ?? null;
  const engineCand = candidates.find((c) => c.curie === engine);
  const widths = scoreWidths(candidates.map((c) => c.score));
  const engineMissing = !!engine && !engineCand;

  return (
    <section aria-labelledby="evidence-title" className="space-y-3">
      <h3 id="evidence-title" className="text-sm font-semibold text-neutral-900">
        Evidence from BioMapper
      </h3>
      <div className="grid gap-3 rounded border border-neutral-200 bg-neutral-50 p-3 sm:grid-cols-3" data-testid="engine-choice">
        <Field label="BioMapper's choice">
          {engine ? (
            <>
              <Mono>{engine}</Mono>
              {engineCand?.name && (
                <span className="block">
                  <Untrusted value={engineCand.name} />
                </span>
              )}
            </>
          ) : (
            <span className="text-neutral-500">No match chosen</span>
          )}
        </Field>
        <Field label="Certificate state">
          {detail.isLoading ? <span className="text-neutral-400">Loading</span> : row?.certificateState ? humanize(row.certificateState) : "Not reported"}
        </Field>
        <Field label="From">
          {detail.isLoading ? (
            <span className="text-neutral-400">Loading</span>
          ) : detail.isError ? (
            <span className="text-danger">{errorMessage(detail.error)}</span>
          ) : row?.rows?.length ? (
            <ul>
              {row.rows.map((r) => (
                <li key={`${r.cohort}:${r.key}`}>
                  <Untrusted value={r.name} /> <span className="text-xs text-neutral-500">({r.cohort}, row {r.key})</span>
                </li>
              ))}
            </ul>
          ) : (
            item.cohorts.join(", ") || "Not reported"
          )}
        </Field>
      </div>

      <fieldset className="space-y-2" data-testid="candidates-block">
        <legend className="text-sm font-medium text-neutral-900">
          Stored candidates <span className="font-normal text-neutral-500">(BioMapper's top matches, best first; pick one to settle with it)</span>
        </legend>
        {cands.isLoading ? (
          <LoadingBlock lines={3} label="Loading the candidates" />
        ) : cands.isError ? (
          <ErrorPanel title="The candidates did not load" message={errorMessage(cands.error)} onRetry={() => cands.refetch()} />
        ) : (
          <>
            {candidates.length === 0 && (
              <p className="rounded border border-dashed border-neutral-200 px-3 py-2 text-sm text-neutral-500">
                The run stored no candidates for this row ({humanize(cands.data?.status ?? "not reported")}
                {row?.candidatesReason ? `: ${row.candidatesReason}` : ""}).
              </p>
            )}
            <div className="scroll-visible max-h-80 rounded border border-neutral-200" data-testid="candidates">
              <ul className="divide-y divide-neutral-100">
                {candidates.map((c, i) => (
                  <CandidateOption
                    key={c.curie}
                    name={`answer-${item.ref}`}
                    value={c.curie}
                    checked={answer === c.curie}
                    onChange={setAnswer}
                    disabled={disabled}
                    title={<Untrusted value={c.name} />}
                    curie={c.curie}
                    score={scoreText(c.score)}
                    width={widths[i]}
                    tags={[c.curie === engine ? "BioMapper's choice" : null, suggestion?.choice === c.curie ? "Assistant's suggestion" : null]}
                    extra={c.synonyms.length ? `Also known as ${c.synonyms.slice(0, 3).join("; ")}${c.synonyms.length > 3 ? ` and ${c.synonyms.length - 3} more` : ""}` : null}
                  />
                ))}
                {engineMissing && engine && (
                  <CandidateOption
                    name={`answer-${item.ref}`}
                    value={engine}
                    checked={answer === engine}
                    onChange={setAnswer}
                    disabled={disabled}
                    title="BioMapper's choice (not among the stored candidates)"
                    curie={engine}
                    tags={["BioMapper's choice", suggestion?.choice === engine ? "Assistant's suggestion" : null]}
                  />
                )}
                <CandidateOption
                  name={`answer-${item.ref}`}
                  value={NONE_ANSWER}
                  checked={answer === NONE_ANSWER}
                  onChange={setAnswer}
                  disabled={disabled}
                  title="None of these"
                  tags={[suggestion?.choice === NONE_ANSWER ? "Assistant's suggestion" : null]}
                />
              </ul>
            </div>
          </>
        )}
      </fieldset>
    </section>
  );
}

function CandidateOption({
  name,
  value,
  checked,
  onChange,
  disabled,
  title,
  curie,
  score,
  width,
  tags,
  extra,
}: {
  name: string;
  value: string;
  checked: boolean;
  onChange: (v: string) => void;
  disabled: boolean;
  title: ReactNode;
  curie?: string;
  score?: string | null;
  width?: number;
  tags: (string | null)[];
  extra?: string | null;
}) {
  const shown = tags.filter((t): t is string => !!t);
  return (
    <li>
      <label className={cn("flex cursor-pointer items-start gap-3 px-3 py-2 has-[:focus-visible]:bg-neutral-50", checked && "bg-neutral-100")}>
        <input type="radio" name={name} value={value} checked={checked} disabled={disabled} onChange={() => onChange(value)} className="mt-1 accent-ph-navy" />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-sm font-medium text-neutral-900 [overflow-wrap:anywhere]">{title}</span>
            {curie && <Mono className="text-neutral-500">{curie}</Mono>}
            {shown.map((t) => (
              <span key={t} className={badgeVariants({ variant: t === "BioMapper's choice" ? "brand" : "info" })}>
                {t === "Assistant's suggestion" && <Sparkles aria-hidden size={10} />}
                {t}
              </span>
            ))}
          </span>
          {extra && <span className="mt-0.5 block text-xs text-neutral-500 [overflow-wrap:anywhere]">{extra}</span>}
        </span>
        {score != null && (
          <span className="flex w-28 shrink-0 flex-col items-end gap-1">
            <span className="text-xs tabular-nums text-neutral-700">score {score}</span>
            <span aria-hidden className="h-1.5 w-full overflow-hidden rounded-full bg-neutral-100">
              <span className="block h-full bg-ph-navy/70" style={{ width: `${width ?? 0}%` }} />
            </span>
          </span>
        )}
      </label>
    </li>
  );
}

function LinkEvidence({ detail }: { detail: DetailQuery }) {
  if (detail.isLoading) return <LoadingBlock lines={4} label="Loading the two linked sides" />;
  if (detail.isError || !detail.data?.link) {
    return <ErrorPanel title="The two linked sides did not load" message={detail.isError ? errorMessage(detail.error) : "The server sent no link detail for this item."} onRetry={() => detail.refetch()} />;
  }
  const link = detail.data.link;
  const bases = link.bases?.length ? link.bases : link.basis ? [link.basis] : [];
  return (
    <section aria-labelledby="evidence-title" className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="evidence-title" className="text-sm font-semibold text-neutral-900">
          Evidence from BioMapper: the two linked sides
        </h3>
        {bases.length > 0 && <p className="text-xs text-neutral-500">Linked by: {bases.map(humanize).join(", ")}</p>}
      </div>
      <div className="grid gap-3 md:grid-cols-2" data-testid="link-sides">
        <Side label="Side A" side={link.a} />
        <Side label="Side B" side={link.b} />
      </div>
    </section>
  );
}

function Side({ label, side }: { label: string; side: HarmonizeSideDetail | undefined }) {
  if (!side) return <p className="rounded border border-dashed border-neutral-200 p-3 text-sm text-neutral-500">{label}: not reported.</p>;
  const ids = Object.entries(side.identifiers ?? {});
  const certs = Object.entries(side.certificateStates ?? {});
  return (
    <div className="space-y-2 rounded border border-neutral-200 bg-neutral-50 p-3">
      <p className="text-xs font-medium uppercase tracking-wider text-neutral-500">{label}</p>
      <Field label="BioMapper's node">
        {side.node ? <Mono>{side.node}</Mono> : <span className="text-neutral-500">No node</span>}
        {side.nodeName && (
          <span className="block">
            <Untrusted value={side.nodeName} />
          </span>
        )}
      </Field>
      <Field label="Rows">
        {side.rows?.length ? (
          <ul>
            {side.rows.map((r) => (
              <li key={`${r.cohort}:${r.key}`}>
                <Untrusted value={r.name} /> <span className="text-xs text-neutral-500">({r.cohort}, row {r.key})</span>
              </li>
            ))}
          </ul>
        ) : (
          "None reported"
        )}
      </Field>
      {certs.length > 0 && <Field label="Certificate">{certs.map(([k, n]) => `${humanize(k)} (${n})`).join(", ")}</Field>}
      {ids.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-ph-navy">Identifiers of the node ({ids.reduce((n, [, v]) => n + v.length, 0)})</summary>
          <dl className="scroll-visible mt-1 max-h-40 space-y-0.5 rounded border border-neutral-200 bg-white p-2 text-xs">
            {ids.map(([vocab, values]) => (
              <div key={vocab} className="flex gap-2">
                <dt className="w-32 shrink-0 font-medium text-neutral-700">{vocab}</dt>
                <dd className="min-w-0 font-mono text-neutral-900 [overflow-wrap:anywhere]">{values.join(", ")}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Suggestion
// ---------------------------------------------------------------------------

function SuggestionBox({
  suggestion,
  state,
  queued,
  candidates,
}: {
  suggestion: ReviewSuggestion | undefined;
  state: "ready" | "loading" | "error";
  queued: boolean;
  candidates: ReviewCandidate[];
}) {
  return (
    <section
      aria-labelledby="suggestion-title"
      className="rounded border border-neutral-200 border-l-4 border-l-ph-teal bg-white p-4"
      data-testid="assistant-suggestion"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="suggestion-title" className="flex items-center gap-2 text-sm font-semibold text-neutral-900">
          <Sparkles aria-hidden size={16} className="text-ph-navy" /> Assistant's suggestion
        </h3>
        {suggestion && (
          <span className="text-xs text-neutral-500" data-testid="suggestion-author">
            {suggestionAuthor(suggestion)} · {formatWhen(suggestion.recordedAt)}
          </span>
        )}
      </div>
      {suggestion ? (
        <div className="mt-2 space-y-1.5">
          <p className="text-base font-medium text-neutral-900 [overflow-wrap:anywhere]" data-testid="suggestion-choice">
            {answerWords(suggestion.choice, candidates)}
          </p>
          <p className="whitespace-pre-wrap text-sm text-neutral-700 [overflow-wrap:anywhere]" data-testid="suggestion-reason">
            <span className="font-medium text-neutral-900">Reason: </span>
            {suggestion.reason || "The assistant gave no reason."}
          </p>
          <p className="text-xs text-neutral-500">A suggestion only: not BioMapper's resolution and not your decision. Check it against the evidence above.</p>
        </div>
      ) : state === "loading" ? (
        <p className="mt-2 text-sm text-neutral-500">Loading suggestions</p>
      ) : state === "error" ? (
        <p className="mt-2 text-sm text-danger">The suggestions did not load.</p>
      ) : queued ? (
        <p className="mt-2 text-sm text-neutral-700">The assistant has this item on its list and has not reached it yet. Its suggestion will appear here.</p>
      ) : (
        <p className="mt-2 text-sm text-neutral-500">No suggestion yet. Start the assistant above, or decide on your own from the evidence.</p>
      )}
    </section>
  );
}
