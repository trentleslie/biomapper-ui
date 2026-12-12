import { useState } from "react";
import { ChevronLeft, ChevronRight, Sparkles, UserRound } from "lucide-react";
import {
  getGetHarmonizeReviewItemQueryKey,
  useGetHarmonizeReviewItem,
  type HarmonizeLinkDetail,
  type HarmonizeReviewItemDetail,
  type HarmonizeReviewItemSummary,
  type HarmonizeSideDetail,
  type ReviewCandidate,
  type ReviewDecision,
  type ReviewSuggestion,
} from "@workspace/api-client-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { useReviewDecisions } from "@/hooks/use-review";
import { useReviewCandidates } from "@/hooks/use-review";
import { errorMessage, formatWhen } from "@/lib/harmonize";
import { DECISION_STATUS_LABEL, LINK_ANSWERS, LINK_ANSWER_LABEL, NONE_ANSWER, answerOptions, decisionMatchesText, suggestionAuthor } from "@/lib/review-decisions";
import { cn } from "@/lib/utils";
import { LoadingBlock, Mono, Untrusted } from "../common";
import { choiceText, formatScore, reasonText, suggestionFacts } from "./workspace";

type Decisions = ReturnType<typeof useReviewDecisions>;
interface DetailQuery {
  data?: HarmonizeReviewItemDetail;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
}
const enc = encodeURIComponent;

function SectionTitle({ icon, children, who }: { icon?: React.ReactNode; children: React.ReactNode; who: string }) {
  return (
    <div className="mb-2 flex flex-wrap items-center gap-2">
      {icon}
      <h4 className="text-sm font-semibold text-neutral-900">{children}</h4>
      <span className="text-xs text-neutral-500">{who}</span>
    </div>
  );
}

export function ItemDetail({
  jobId,
  item,
  position,
  total,
  suggestion,
  suggestionsReady,
  decision,
  decisions,
  assistantActive,
  hasKey,
  onAsk,
  prev,
  next,
  onOpen,
}: {
  jobId: string;
  item: HarmonizeReviewItemSummary;
  position: number;
  total: number;
  suggestion: ReviewSuggestion | undefined;
  suggestionsReady: boolean;
  decision: ReviewDecision | undefined;
  decisions: Decisions;
  assistantActive: boolean;
  hasKey: boolean;
  onAsk: () => void;
  prev: HarmonizeReviewItemSummary | null;
  next: HarmonizeReviewItemSummary | null;
  onOpen: (ref: string) => void;
}) {
  const isRow = item.kind === "row";
  const detail = useGetHarmonizeReviewItem(enc(jobId), enc(item.ref), {
    query: { queryKey: getGetHarmonizeReviewItemQueryKey(enc(jobId), enc(item.ref)), staleTime: Infinity, retry: 1 },
  });
  const cands = useReviewCandidates(jobId, isRow ? item.ref : null);
  const candidates = cands.data?.candidates ?? [];
  const link = detail.data?.link ?? null;

  return (
    <article aria-labelledby="item-detail-title" className="rounded border border-neutral-200 bg-white" data-testid="item-detail">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-neutral-200 px-5 py-3">
        <div className="min-w-0">
          <p className="text-xs text-neutral-500">
            Item {position} of {total} · {isRow ? "Row: a weak match" : "Link: two rows that may differ"}
          </p>
          <h3 id="item-detail-title" className="text-lg font-semibold text-neutral-900 [overflow-wrap:anywhere]">
            <Untrusted value={item.label} />
          </h3>
          <ul className="mt-1 flex flex-wrap gap-1" aria-label="Why it is under review" data-testid="item-reasons">
            {item.reasons.length === 0 ? (
              <li className="text-xs text-neutral-500">No reason given</li>
            ) : (
              item.reasons.map((r) => (
                <li key={r} className="rounded bg-warning-bg px-1.5 py-0.5 text-xs text-warning">
                  {reasonText(r)}
                </li>
              ))
            )}
          </ul>
        </div>
        <div className="flex gap-1">
          <Button size="sm" variant="secondary" disabled={!prev} onClick={() => prev && onOpen(prev.ref)} aria-label="Previous item">
            <ChevronLeft aria-hidden /> Previous
          </Button>
          <Button size="sm" variant="secondary" disabled={!next} onClick={() => next && onOpen(next.ref)} aria-label="Next item">
            Next <ChevronRight aria-hidden />
          </Button>
        </div>
      </header>

      <div className="space-y-5 p-5">
        {/* BioMapper's evidence */}
        <section aria-labelledby="evidence-title" data-testid="biomapper-evidence">
          <SectionTitle who="from the run, not the assistant">
            <span id="evidence-title">BioMapper's evidence</span>
          </SectionTitle>
          {isRow ? (
            <RowEvidence item={item} detail={detail} cands={cands} candidates={candidates} suggestion={suggestion} />
          ) : (
            <LinkEvidence item={item} detail={detail} link={link} />
          )}
        </section>

        {/* The assistant's suggestion */}
        <section
          aria-labelledby="suggestion-title"
          className="rounded border border-neutral-200 border-l-4 border-l-ph-teal bg-neutral-50 p-4"
          data-testid="assistant-suggestion"
        >
          <SectionTitle icon={<Sparkles aria-hidden className="h-4 w-4 text-ph-navy" />} who="a suggestion only: not BioMapper's resolution and not your decision">
            <span id="suggestion-title">Assistant's suggestion</span>
          </SectionTitle>
          {!suggestionsReady ? (
            <p className="text-sm text-neutral-500">Loading the suggestion.</p>
          ) : suggestion ? (
            <div className="space-y-2">
              <p className="text-xs text-neutral-500" data-testid="suggestion-author">
                {suggestionAuthor(suggestion)}, recorded {formatWhen(suggestion.recordedAt)}
              </p>
              <p className="text-base font-semibold text-neutral-900 [overflow-wrap:anywhere]" data-testid="suggestion-choice">
                {choiceText(suggestion.choice, candidates)}
              </p>
              <div>
                <p className="text-xs font-medium uppercase tracking-wider text-neutral-500">Its reason</p>
                <p className="whitespace-pre-wrap text-sm text-neutral-700 [overflow-wrap:anywhere]" data-testid="suggestion-reason">
                  {suggestion.reason || "No reason was given."}
                </p>
              </div>
              <SuggestionFacts item={item} suggestion={suggestion} candidates={cands.isSuccess ? candidates : null} link={link} />
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <p className="text-sm text-neutral-500">The assistant has not suggested anything for this item yet.</p>
              <Button size="sm" variant="secondary" onClick={onAsk} disabled={assistantActive}>
                {hasKey ? "Ask the assistant about this item" : "Connect the assistant to ask"}
              </Button>
            </div>
          )}
        </section>

        {/* The researcher's decision */}
        <DecisionPanel item={item} candidates={candidates} suggestion={suggestion} decision={decision} decisions={decisions} next={next} onOpen={onOpen} />
      </div>
    </article>
  );
}

function RowEvidence({
  item,
  detail,
  cands,
  candidates,
  suggestion,
}: {
  item: HarmonizeReviewItemSummary;
  detail: DetailQuery;
  cands: ReturnType<typeof useReviewCandidates>;
  candidates: ReviewCandidate[];
  suggestion: ReviewSuggestion | undefined;
}) {
  const row = detail.data?.row ?? null;
  const engine = item.engineChoice ?? null;
  const engineName = candidates.find((c) => c.curie === engine)?.name ?? null;
  return (
    <div className="space-y-3">
      <dl className="grid gap-3 text-sm sm:grid-cols-3">
        <div className="sm:col-span-2">
          <dt className="text-xs text-neutral-500">BioMapper's choice</dt>
          <dd className="text-neutral-900 [overflow-wrap:anywhere]" data-testid="engine-choice">
            {engine ? (
              <>
                <Mono>{engine}</Mono>
                {engineName && <span className="ml-2 text-neutral-700"><Untrusted value={engineName} /></span>}
              </>
            ) : (
              <span className="text-neutral-500">No choice: the name resolved to nothing</span>
            )}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-neutral-500">Certificate state</dt>
          <dd className="text-neutral-900">{row?.certificateState ? row.certificateState.replace(/_/g, " ") : detail.isLoading ? "Loading" : "Not given"}</dd>
        </div>
      </dl>

      {detail.isError ? (
        <p className="text-sm text-danger">The item's rows did not load: {errorMessage(detail.error)}</p>
      ) : row?.rows?.length ? (
        <div>
          <p className="text-xs text-neutral-500">Rows in the cohort files</p>
          <ul className="mt-1 space-y-0.5 text-sm">
            {row.rows.map((r, i) => (
              <li key={i} className="[overflow-wrap:anywhere]">
                <span className="text-neutral-500">{r.cohort}</span> <Mono>{r.key}</Mono> <Untrusted value={r.name} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div>
        <p className="text-xs text-neutral-500">Candidates the run stored (at most 10, best score first as the engine gave them)</p>
        {cands.isLoading ? (
          <LoadingBlock lines={3} label="Loading candidates" />
        ) : cands.isError ? (
          <p className="text-sm text-danger [overflow-wrap:anywhere]">{errorMessage(cands.error)}</p>
        ) : candidates.length === 0 ? (
          <p className="rounded border border-dashed border-neutral-200 px-3 py-2 text-sm text-neutral-500">
            No candidates were stored for this row{cands.data?.status ? ` (${cands.data.status.replace(/_/g, " ")})` : ""}.
          </p>
        ) : (
          <div className="scroll-visible mt-1 max-h-64 rounded border border-neutral-200" data-testid="candidates" tabIndex={0} role="region" aria-label="Stored candidates">
            <table className="w-full text-sm">
              <caption className="sr-only">Stored candidates</caption>
              <thead className="sticky top-0 z-10 bg-neutral-50">
                <tr className="border-b border-neutral-200">
                  {["#", "Name", "Identifier", "Score"].map((h, i) => (
                    <th key={i} scope="col" className="whitespace-nowrap px-3 py-1.5 text-left text-xs font-medium uppercase tracking-wider text-neutral-500">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {candidates.slice(0, 10).map((c, i) => (
                  <tr key={c.curie} className={cn("border-b border-neutral-100 last:border-b-0", c.curie === suggestion?.choice && "bg-info-bg/40")}>
                    <td className="px-3 py-1.5 align-top tabular-nums text-neutral-400">{i + 1}</td>
                    <td className="min-w-[12rem] px-3 py-1.5 align-top [overflow-wrap:anywhere]">
                      <Untrusted value={c.name} />
                      {c.synonyms.length > 0 && (
                        <span className="block text-xs text-neutral-500">
                          Also: {c.synonyms.slice(0, 3).join("; ")}
                          {c.synonyms.length > 3 ? ` and ${c.synonyms.length - 3} more` : ""}
                        </span>
                      )}
                      {(c.curie === item.engineChoice || c.curie === suggestion?.choice) && (
                        <span className="mt-1 flex flex-wrap gap-1">
                          {c.curie === item.engineChoice && <Badge variant="brand">BioMapper's choice</Badge>}
                          {c.curie === suggestion?.choice && <Badge variant="info">Assistant's suggestion</Badge>}
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-1.5 align-top"><Mono>{c.curie}</Mono></td>
                    <td className="whitespace-nowrap px-3 py-1.5 align-top tabular-nums">{formatScore(c.score)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function Side({ title, side }: { title: string; side: HarmonizeSideDetail | undefined }) {
  if (!side) return null;
  const states = Object.entries(side.certificateStates ?? {});
  return (
    <div className="min-w-0 rounded border border-neutral-200 p-3">
      <p className="text-xs font-medium uppercase tracking-wider text-neutral-500">{title}</p>
      <ul className="mt-1 space-y-0.5 text-sm">
        {(side.rows ?? []).map((r, i) => (
          <li key={i} className="[overflow-wrap:anywhere]">
            <span className="text-neutral-500">{r.cohort}</span> <Mono>{r.key}</Mono> <Untrusted value={r.name} />
          </li>
        ))}
      </ul>
      <p className="mt-2 text-sm [overflow-wrap:anywhere]">
        <span className="text-xs text-neutral-500">Node </span>
        {side.node ? <Mono>{side.node}</Mono> : <span className="text-neutral-500">None</span>}
        {side.nodeName && (
          <span className="ml-1 text-neutral-700">
            <Untrusted value={side.nodeName} />
          </span>
        )}
      </p>
      {states.length > 0 && (
        <p className="text-xs text-neutral-500">Certificate: {states.map(([k, n]) => `${k.replace(/_/g, " ")} ${n}`).join(", ")}</p>
      )}
    </div>
  );
}

function LinkEvidence({
  item,
  detail,
  link,
}: {
  item: HarmonizeReviewItemSummary;
  detail: DetailQuery;
  link: HarmonizeLinkDetail | null;
}) {
  if (detail.isLoading) return <LoadingBlock lines={3} label="Loading the link" />;
  if (detail.isError || !link) {
    return (
      <div className="space-y-1 text-sm">
        {detail.isError && <p className="text-danger [overflow-wrap:anywhere]">The link's detail did not load: {errorMessage(detail.error)}</p>}
        <p>
          <span className="text-xs text-neutral-500">Nodes </span>
          <Mono>{item.nodes.join(" | ") || "None"}</Mono>
        </p>
      </div>
    );
  }
  return (
    <div className="space-y-3" data-testid="link-evidence">
      {link.question && <p className="text-sm text-neutral-900">{link.question}</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Side title="One side" side={link.a} />
        <Side title="The other side" side={link.b} />
      </div>
      {link.bases && link.bases.length > 0 && (
        <p className="text-xs text-neutral-500">
          Linked on: {link.bases.map((b) => b.replace(/_/g, " ")).join(", ")}
        </p>
      )}
    </div>
  );
}

function SuggestionFacts({
  item,
  suggestion,
  candidates,
  link,
}: {
  item: HarmonizeReviewItemSummary;
  suggestion: ReviewSuggestion;
  candidates: ReviewCandidate[] | null;
  link: HarmonizeLinkDetail | null;
}) {
  const facts = suggestionFacts({ kind: item.kind, choice: suggestion.choice, engineChoice: item.engineChoice, candidates, link });
  if (!facts.length) return null;
  return (
    <div className="rounded border border-neutral-200 bg-white px-3 py-2" data-testid="suggestion-facts">
      <p className="text-xs font-medium uppercase tracking-wider text-neutral-500">Against the evidence</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-neutral-700">
        {facts.map((f, i) => (
          <li key={i} className="[overflow-wrap:anywhere]">{f}</li>
        ))}
      </ul>
    </div>
  );
}

/** What a decision took, beside its status badge: the answer for a settled item, nothing more for the others. */
function decisionAnswer(d: ReviewDecision, candidates: ReviewCandidate[]): string {
  return d.status === "settled" ? choiceText(d.answer, candidates) : "";
}

function DecisionPanel({
  item,
  candidates,
  suggestion,
  decision,
  decisions,
  next,
  onOpen,
}: {
  item: HarmonizeReviewItemSummary;
  candidates: ReviewCandidate[];
  suggestion: ReviewSuggestion | undefined;
  decision: ReviewDecision | undefined;
  decisions: Decisions;
  next: HarmonizeReviewItemSummary | null;
  onOpen: (ref: string) => void;
}) {
  const isRow = item.kind === "row";
  const options = answerOptions(item.kind, item.engineChoice, candidates);
  const savedNote = decision?.note ?? "";
  const [note, setNote] = useState(savedNote);
  const [noteSync, setNoteSync] = useState(savedNote);
  if (noteSync !== savedNote) {
    if (note === noteSync) setNote(savedNote);
    setNoteSync(savedNote);
  }
  const [answer, setAnswer] = useState<string>(isRow && decision?.status === "settled" ? decision.answer ?? "" : "");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const save = async (status: ReviewDecision["status"], ans?: string | null, what?: string) => {
    setError(null);
    setSaved(null);
    try {
      await decisions.setDecision(item.ref, { status, answer: status === "settled" ? ans ?? null : null, note: note.trim() || null });
      setSaved(what ?? "Saved.");
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  const clear = async () => {
    setError(null);
    setSaved(null);
    try {
      await decisions.clearDecisions([item.ref]);
      setSaved("Decision cleared. This item has no decision now.");
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  const busy = decisions.writing;
  const noteChanged = (decision?.note ?? "") !== note.trim();
  const matches = decisionMatchesText(decision);

  return (
    <section aria-labelledby="decision-title" className="rounded border border-neutral-200 border-l-4 border-l-ph-navy p-4" data-testid="your-decision">
      <SectionTitle icon={<UserRound aria-hidden className="h-4 w-4 text-ph-navy" />} who="recorded as yours; it changes no identifier, link or flag">
        <span id="decision-title">Your decision</span>
      </SectionTitle>

      <p className="mb-3 text-sm text-neutral-900" data-testid="item-decision">
        {decision ? (
          <>
            <Badge variant={decision.status === "settled" ? "success" : decision.status === "send_to_expert" ? "warning" : "neutral"} className="mr-2">
              {DECISION_STATUS_LABEL[decision.status]}
            </Badge>
            <span className="font-medium [overflow-wrap:anywhere]">{decisionAnswer(decision, candidates)}</span>
            <span className="text-neutral-500">{decision.status === "settled" ? " · " : ""}decided by you, {formatWhen(decision.decidedAt)}</span>
            {matches && <span className="text-neutral-500"> · {matches}</span>}
            {decision.note && (
              <span className="mt-1 block whitespace-pre-wrap text-neutral-700 [overflow-wrap:anywhere]" data-testid="decision-note-saved">
                Note: {decision.note}
              </span>
            )}
          </>
        ) : (
          <span className="text-neutral-500">No decision yet.</span>
        )}
      </p>

      <div className="space-y-3">
        {suggestion && (
          <Button
            disabled={busy}
            className="h-auto min-h-9 whitespace-normal py-2 text-left [overflow-wrap:anywhere]"
            onClick={() => save("settled", suggestion.choice, "Settled with the assistant's suggestion.")}
            data-testid="accept-suggestion"
          >
            Settle with the assistant's suggestion: {choiceText(suggestion.choice, candidates)}
          </Button>
        )}

        {isRow ? (
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-[16rem] flex-1 space-y-1">
              <Label htmlFor="decision-answer">{suggestion ? "Or settle with another answer" : "Settle with"}</Label>
              <Select value={answer} onValueChange={setAnswer}>
                <SelectTrigger id="decision-answer" aria-label="Answer to settle with">
                  <SelectValue placeholder="Choose a candidate, BioMapper's choice or none" />
                </SelectTrigger>
                <SelectContent>
                  {options.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                      {o.value === item.engineChoice && o.source === "candidate" ? " (BioMapper's choice)" : ""}
                      {o.value === suggestion?.choice ? " (assistant's suggestion)" : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Button variant="secondary" disabled={!answer || busy} onClick={() => save("settled", answer, "Settled.")} data-testid="settle-chosen">
              Settle
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => save("settled", NONE_ANSWER, "Settled as none of the candidates.")}>
              None of these
            </Button>
          </div>
        ) : (
          <div className="space-y-1">
            <p className="text-sm text-neutral-900">{suggestion ? "Or settle the link as" : "Settle the link as"}</p>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Settle the link as">
              {LINK_ANSWERS.map((a) => {
                const current = decision?.status === "settled" && decision.answer === a;
                return (
                  <Button key={a} variant={current ? "default" : "secondary"} aria-pressed={current} disabled={busy} onClick={() => save("settled", a, `Settled: ${LINK_ANSWER_LABEL[a]}.`)}>
                    {LINK_ANSWER_LABEL[a]}
                    {suggestion?.choice === a ? " (suggested)" : ""}
                  </Button>
                );
              })}
            </div>
          </div>
        )}

        <div className="flex flex-wrap gap-2 border-t border-neutral-200 pt-3">
          <Button variant={decision?.status === "send_to_expert" ? "default" : "secondary"} aria-pressed={decision?.status === "send_to_expert"} disabled={busy} onClick={() => save("send_to_expert", null, "Sent to an expert.")}>
            Send to an expert
          </Button>
          <Button variant={decision?.status === "left" ? "default" : "secondary"} aria-pressed={decision?.status === "left"} disabled={busy} onClick={() => save("left", null, "Left for now.")}>
            Leave for now
          </Button>
          <Button variant="ghost" disabled={!decision || busy} onClick={clear}>
            Clear decision
          </Button>
        </div>

        <div className="space-y-1">
          <Label htmlFor="decision-note">Note (saved with your decision)</Label>
          <Textarea id="decision-note" rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why you decided this, for whoever reads the table later." />
          {decision && noteChanged && (
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => save(decision.status, decision.answer, "Note saved.")} data-testid="save-note">
              Save the note
            </Button>
          )}
        </div>

        <div aria-live="polite" className="min-h-5">
          {saved && (
            <p className="flex flex-wrap items-center gap-2 text-sm text-success" data-testid="decision-saved">
              {saved}
              {next && (
                <Button size="sm" variant="link" onClick={() => onOpen(next.ref)}>
                  Next item <ChevronRight aria-hidden />
                </Button>
              )}
            </p>
          )}
        </div>
        {error && (
          <p role="alert" className="text-sm text-danger [overflow-wrap:anywhere]">
            {error}
          </p>
        )}
      </div>
    </section>
  );
}
