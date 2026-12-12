// One review item opened in place, inside the table: BioMapper's side (its choice or the link's two nodes, why the
// item is here, the stored candidates), the assistant's suggestion with its full reason, and the researcher's
// decision with a note. Three boxes, three owners, never mixed (M6). All names are plain text (M7).

import { useState, type ReactNode } from "react";
import {
  getGetHarmonizeReviewItemQueryKey,
  useGetHarmonizeReviewItem,
  type HarmonizeSideDetail,
  type ReviewDecisionStatus,
} from "@workspace/api-client-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useReviewCandidates, type useReviewDecisions } from "@/hooks/use-review";
import { errorMessage, formatWhen } from "@/lib/harmonize";
import { answerText, decisionMatchesText, LINK_ANSWERS, LINK_ANSWER_LABEL, NONE_ANSWER } from "@/lib/review-decisions";
import { cn } from "@/lib/utils";
import { LoadingBlock, Mono, Untrusted } from "../common";
import { decisionWords, reasonWords, whoWords, type Row } from "./table-model";

type Decisions = ReturnType<typeof useReviewDecisions>;

function Box({ title, tone, children, testId }: { title: string; tone: "engine" | "assistant" | "you"; children: ReactNode; testId?: string }) {
  return (
    <div
      className={cn(
        "min-w-0 rounded border bg-white p-3",
        tone === "engine" ? "border-neutral-200" : tone === "assistant" ? "border-info-border" : "border-ph-navy/40",
      )}
      data-testid={testId}
    >
      <p
        className={cn(
          "mb-2 text-xs font-semibold uppercase tracking-wider",
          tone === "engine" ? "text-neutral-500" : tone === "assistant" ? "text-info" : "text-ph-navy",
        )}
      >
        {title}
      </p>
      <div className="space-y-2 text-sm text-neutral-900">{children}</div>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-neutral-500">{label}</p>
      <div className="[overflow-wrap:anywhere]">{children}</div>
    </div>
  );
}

export function ItemDetail({ jobId, row, decisions }: { jobId: string; row: Row; decisions: Decisions }) {
  const { item, suggestion, decision } = row;
  const isRow = item.kind === "row";
  const cands = useReviewCandidates(jobId, isRow ? item.ref : null);
  const savedNote = decision?.note ?? "";
  const [note, setNote] = useState(savedNote);
  // Resync the note when the saved one changes (a bulk action, a refetch) unless the researcher has edited it.
  const [syncedNote, setSyncedNote] = useState(savedNote);
  if (syncedNote !== savedNote) {
    if (note === syncedNote) setNote(savedNote);
    setSyncedNote(savedNote);
  }
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const busy = decisions.writing;
  const ready = decisions.isSuccess;

  const save = async (status: ReviewDecisionStatus, answer?: string | null, what?: string) => {
    setError(null);
    setSaved(null);
    try {
      await decisions.setDecision(item.ref, { status, answer: status === "settled" ? answer : null, note: note.trim() || null });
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
      setSaved("Decision cleared.");
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  const saveNote = () => (decision ? save(decision.status, decision.answer, "Note saved.") : undefined);

  const engineIs = (curie: string) => !!item.engineChoice && curie === item.engineChoice;
  const suggestedIs = (v: string) => !!suggestion && suggestion.choice === v;
  const decidedIs = (v: string) => decision?.status === "settled" && decision.answer === v;
  const candidates = cands.data?.candidates ?? [];
  const engineListed = candidates.some((c) => engineIs(c.curie));
  const scoreMax = Math.max(1, ...candidates.map((c) => c.score ?? 0));

  return (
    <div className="grid gap-3 bg-neutral-50 p-3 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)]" data-testid="item-detail">
      <Box title="BioMapper's side" tone="engine" testId="engine-box">
        <div className="grid grid-cols-2 gap-2">
          <Fact label={isRow ? "Engine's choice (BioMapper's)" : "The two nodes (BioMapper's)"}>
            {isRow ? <Mono>{item.engineChoice || "None"}</Mono> : <Mono>{item.nodes.length ? item.nodes.join("  ·  ") : "None"}</Mono>}
          </Fact>
          <Fact label="Why it is under review">{item.reasons.length ? item.reasons.map(reasonWords).join(", ") : "Not given"}</Fact>
          <Fact label="Cohorts">{item.cohorts.length ? item.cohorts.join(", ") : "Not given"}</Fact>
          <Fact label="Reference">
            <Mono className="text-neutral-500">{item.ref}</Mono>
          </Fact>
        </div>
        <ItemEvidence jobId={jobId} refId={item.ref} isRow={isRow} />
        {isRow && (
          <div className="space-y-1">
            <p className="text-xs text-neutral-500">Candidates the run stored (at most 10)</p>
            {cands.isLoading ? (
              <LoadingBlock lines={2} label="Loading candidates" />
            ) : cands.isError ? (
              <p role="alert" className="text-sm text-danger">
                {errorMessage(cands.error)}
              </p>
            ) : candidates.length === 0 ? (
              <p className="text-sm text-neutral-500">No candidates were stored for this row{cands.data?.status ? ` (${cands.data.status})` : ""}.</p>
            ) : (
              <ol className="scroll-visible max-h-56 divide-y divide-neutral-100 rounded border border-neutral-200" data-testid="candidates">
                {candidates.map((c) => (
                  <li key={c.curie} className={cn("flex items-start gap-2 px-2 py-1.5", decidedIs(c.curie) && "bg-ph-navy/5")}>
                    <div className="min-w-0 flex-1">
                      <p className="[overflow-wrap:anywhere]">
                        <Untrusted value={c.name} /> <Mono className="text-neutral-500">{c.curie}</Mono>
                      </p>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                        {c.score != null && (
                          <span className="flex items-center gap-1 text-xs tabular-nums text-neutral-500" title="Score from the run">
                            <span aria-hidden className="inline-block h-1.5 w-12 overflow-hidden rounded-full bg-neutral-200">
                              <span className="block h-full bg-neutral-500" style={{ width: `${Math.max(4, (100 * c.score) / scoreMax)}%` }} />
                            </span>
                            score {Number.isInteger(c.score) ? c.score : c.score.toFixed(3)}
                          </span>
                        )}
                        {engineIs(c.curie) && <Badge variant="neutral">BioMapper's choice</Badge>}
                        {suggestedIs(c.curie) && <Badge variant="info">Assistant suggests</Badge>}
                        {decidedIs(c.curie) && <Badge variant="brand">Your answer</Badge>}
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy || !ready || decidedIs(c.curie)}
                      onClick={() => save("settled", c.curie, `Settled with ${c.curie}.`)}
                      aria-label={`Settle with ${c.name ?? c.curie} (${c.curie})`}
                    >
                      Settle with this
                    </Button>
                  </li>
                ))}
              </ol>
            )}
            {!cands.isLoading && item.engineChoice && !engineListed && (
              <div className="flex items-center justify-between gap-2 rounded border border-neutral-200 px-2 py-1.5">
                <span>
                  <Mono>{item.engineChoice}</Mono> <Badge variant="neutral">BioMapper's choice</Badge>
                </span>
                <Button size="sm" variant="secondary" disabled={busy || !ready || decidedIs(item.engineChoice)} onClick={() => save("settled", item.engineChoice, `Settled with ${item.engineChoice}.`)}>
                  Settle with this
                </Button>
              </div>
            )}
          </div>
        )}
      </Box>

      <Box title="The assistant's suggestion" tone="assistant" testId="assistant-suggestion">
        {suggestion ? (
          <>
            <p className="text-xs text-neutral-500">
              By {whoWords(suggestion)}, {formatWhen(suggestion.recordedAt)}. A suggestion only: not BioMapper's resolution and not your decision.
            </p>
            <Fact label="Suggests">
              <span className="font-medium">{answerText(suggestion.choice)}</span>
            </Fact>
            <Fact label="Reason">
              <span className="whitespace-pre-wrap text-neutral-700">{suggestion.reason || "No reason was given."}</span>
            </Fact>
            <Button
              size="sm"
              disabled={busy || !ready || decidedIs(suggestion.choice)}
              onClick={() => save("settled", suggestion.choice, "Settled with the assistant's suggestion.")}
            >
              Settle with the suggestion
            </Button>
          </>
        ) : (
          <p className="text-neutral-500">No suggestion yet. Check this row and start the assistant on the checked rows to get one.</p>
        )}
      </Box>

      <Box title="Your decision" tone="you" testId="decision-box">
        <p data-testid="item-decision">
          <span className="font-medium">{decisionWords(decision)}</span>
          {decision && <span className="text-neutral-500"> · {formatWhen(decision.decidedAt)}</span>}
        </p>
        {decision && decisionMatchesText(decision) && (
          <p className={cn("text-xs", decision.matchesSuggestion ? "text-success" : "text-warning")}>{decisionMatchesText(decision)}.</p>
        )}
        {!isRow && (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Settle the link as">
            {LINK_ANSWERS.map((a) => (
              <Button key={a} size="sm" variant={decidedIs(a) ? "default" : "secondary"} disabled={busy || !ready} aria-pressed={decidedIs(a)} onClick={() => save("settled", a, `Settled: ${LINK_ANSWER_LABEL[a]}.`)}>
                {LINK_ANSWER_LABEL[a]}
              </Button>
            ))}
          </div>
        )}
        {isRow && (
          <Button size="sm" variant={decidedIs(NONE_ANSWER) ? "default" : "secondary"} disabled={busy || !ready} aria-pressed={decidedIs(NONE_ANSWER)} onClick={() => save("settled", NONE_ANSWER, "Settled: none of the candidates.")}>
            None of the candidates
          </Button>
        )}
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" variant={decision?.status === "send_to_expert" ? "default" : "secondary"} disabled={busy || !ready} onClick={() => save("send_to_expert", null, "Sent to an expert.")}>
            Send to an expert
          </Button>
          <Button size="sm" variant={decision?.status === "left" ? "default" : "secondary"} disabled={busy || !ready} onClick={() => save("left", null, "Left.")}>
            Leave
          </Button>
          <Button size="sm" variant="ghost" disabled={busy || !ready || !decision} onClick={clear}>
            Clear decision
          </Button>
        </div>
        <div className="space-y-1">
          <Label htmlFor={`note-${item.ref}`}>Note (saved with the decision)</Label>
          <div className="flex gap-1.5">
            <Input
              id={`note-${item.ref}`}
              maxLength={2000}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && decision && note !== savedNote) {
                  e.preventDefault();
                  void saveNote();
                }
              }}
              placeholder={decision ? "Why you decided this" : "Type a note, then decide"}
            />
            {decision && (
              <Button size="sm" variant="secondary" className="h-9" disabled={busy || note === savedNote} onClick={() => void saveNote()}>
                Save note
              </Button>
            )}
          </div>
          {savedNote && <p className="text-xs text-neutral-500 [overflow-wrap:anywhere]" data-testid="saved-note">Saved note: {savedNote}</p>}
        </div>
        <p className="text-xs text-neutral-500">A decision is a record. It changes no identifier, link or flag.</p>
        {!ready && <p className="text-xs text-neutral-500">{decisions.isError ? "Your decisions did not load, so this item cannot be decided now." : "Loading your decisions."}</p>}
        {saved && !error && (
          <p role="status" className="text-xs text-success">
            {saved}
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-danger [overflow-wrap:anywhere]">
            {error}
          </p>
        )}
      </Box>
    </div>
  );
}


const enc = encodeURIComponent;

/** The item in full from the run: a link's question and both sides, or a row's certificate and source rows. */
function ItemEvidence({ jobId, refId, isRow }: { jobId: string; refId: string; isRow: boolean }) {
  const q = useGetHarmonizeReviewItem(enc(jobId), enc(refId), {
    query: { queryKey: getGetHarmonizeReviewItemQueryKey(enc(jobId), enc(refId)), staleTime: Infinity, retry: 1 },
  });
  if (q.isLoading) return <LoadingBlock lines={2} label="Loading the item's evidence" />;
  if (q.isError || !q.data) {
    return (
      <p role="alert" className="text-sm text-danger [overflow-wrap:anywhere]">
        The item's evidence did not load: {errorMessage(q.error)}
      </p>
    );
  }
  if (isRow) {
    const row = q.data.row;
    if (!row) return null;
    return (
      <div className="space-y-1" data-testid="row-evidence">
        {row.certificateState && (
          <Fact label="Certificate (BioMapper's)">
            <Mono>{row.certificateState}</Mono>
          </Fact>
        )}
        {row.rows && row.rows.length > 0 && <SourceRows rows={row.rows} />}
      </div>
    );
  }
  const link = q.data.link;
  if (!link) return null;
  return (
    <div className="space-y-2" data-testid="link-evidence">
      {link.question && <p className="text-sm text-neutral-700">{link.question}</p>}
      {link.bases && link.bases.length > 0 && <Fact label="Linked by">{link.bases.map(reasonWords).join(", ")}</Fact>}
      <div className="grid gap-2 sm:grid-cols-2">
        <Side title="Side A" side={link.a} />
        <Side title="Side B" side={link.b} />
      </div>
    </div>
  );
}

function Side({ title, side }: { title: string; side: HarmonizeSideDetail | undefined }) {
  if (!side) return null;
  const certs = Object.entries(side.certificateStates ?? {});
  return (
    <div className="min-w-0 rounded border border-neutral-200 p-2">
      <p className="text-xs font-medium text-neutral-500">{title}</p>
      <p className="[overflow-wrap:anywhere]">
        <Mono>{side.node || "No node"}</Mono> <Untrusted value={side.nodeName} empty="" />
      </p>
      {certs.length > 0 && <p className="text-xs text-neutral-500">Certificate: {certs.map(([k, v]) => `${reasonWords(k)} ${v}`).join(", ")}</p>}
      {side.rows && side.rows.length > 0 && <SourceRows rows={side.rows} />}
    </div>
  );
}

function SourceRows({ rows }: { rows: { cohort: string; key: string; name: string }[] }) {
  return (
    <ul className="scroll-visible max-h-28 text-xs text-neutral-700" aria-label="Source rows">
      {rows.map((r, i) => (
        <li key={`${r.cohort}-${r.key}-${i}`} className="[overflow-wrap:anywhere]">
          {r.cohort} · <Mono>{r.key}</Mono> · <Untrusted value={r.name} />
        </li>
      ))}
    </ul>
  );
}
