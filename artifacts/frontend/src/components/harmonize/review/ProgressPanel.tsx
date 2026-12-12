// Beside the conversation: how much review is left (decisions and suggestions), every review item with its state,
// choosing items for a request or a bulk decision, and the download. Review items only: flag items stay in their tab.

import { useState } from "react";
import { Download, Loader2, MessageSquarePlus } from "lucide-react";
import type { HarmonizeReviewItemSummary, ReviewDecision, ReviewSuggestion } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { useEnv } from "@/contexts/env-context";
import type { useReviewDecisions } from "@/hooks/use-review";
import { EXPORT_FORMATS, errorMessage, plural, type ExportFormat } from "@/lib/harmonize";
import { fetchExport, saveFile } from "@/lib/harmonize-export";
import { cn } from "@/lib/utils";
import { Untrusted } from "../common";
import { ITEM_FILTER_NAME, bulkSentence, filterItems, percentParts, type ItemFilter, type ReviewTally } from "./conversation";
import { decisionLine } from "./ItemCard";

const SELECT =
  "h-9 rounded border border-neutral-300 bg-white px-2 text-sm text-neutral-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ph-navy";

const FORMAT_LABEL: Record<ExportFormat, string> = { csv: "CSV", tsv: "TSV", json: "JSON" };

export function ProgressPanel({
  jobId,
  items,
  tally,
  decisionsReady,
  suggestionsReady,
  decisionsByRef,
  suggestionsByRef,
  decisions,
  chosen,
  setChosen,
  onShow,
  onAskChosen,
  maxItems,
}: {
  jobId: string;
  items: HarmonizeReviewItemSummary[];
  tally: ReviewTally;
  decisionsReady: boolean;
  suggestionsReady: boolean;
  decisionsByRef: Map<string, ReviewDecision>;
  suggestionsByRef: Map<string, ReviewSuggestion>;
  decisions: ReturnType<typeof useReviewDecisions>;
  chosen: Set<string>;
  setChosen: (next: Set<string>) => void;
  onShow: (refs: string[]) => void;
  onAskChosen: () => void;
  maxItems: number;
}) {
  const [filter, setFilter] = useState<ItemFilter>("all");
  const [bulkMessage, setBulkMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const shown = filterItems(items, filter, decisionsByRef, suggestionsByRef);
  const chosenRefs = items.filter((i) => chosen.has(i.ref)).map((i) => i.ref);
  const busy = !decisionsReady || decisions.writing;

  const toggle = (ref: string) => {
    const next = new Set(chosen);
    if (next.has(ref)) next.delete(ref);
    else next.add(ref);
    setChosen(next);
  };
  const allShownChosen = shown.length > 0 && shown.every((i) => chosen.has(i.ref));
  const toggleShown = () => {
    const next = new Set(chosen);
    for (const i of shown) {
      if (allShownChosen) next.delete(i.ref);
      else next.add(i.ref);
    }
    setChosen(next);
  };

  const bulk = async (action: string, fn: () => Promise<{ decisions?: unknown[]; skipped?: string[] } | undefined>, sentence?: string) => {
    setBulkMessage(null);
    try {
      const res = await fn();
      setBulkMessage({ tone: "ok", text: sentence ?? bulkSentence(action, res?.decisions?.length ?? chosenRefs.length, res?.skipped?.length ?? 0) });
    } catch (err) {
      setBulkMessage({ tone: "error", text: `${action} failed: ${errorMessage(err)}` });
    }
  };

  const [settled, expert, left] = percentParts([tally.settled, tally.send_to_expert, tally.left], tally.total);
  const suggestedPct = tally.total > 0 ? (100 * tally.suggested) / tally.total : 0;

  return (
    <aside aria-label="Review progress and items" className="space-y-4" data-testid="progress-panel">
      <section aria-labelledby="progress-title" className="rounded border border-neutral-200 bg-white p-4">
        <h3 id="progress-title" className="text-sm font-semibold text-neutral-900">
          Review progress
        </h3>
        {!decisionsReady ? (
          <p className="mt-2 text-sm text-neutral-500" role="status">
            {decisions.isError ? "Your decisions did not load." : "Loading your decisions."}
          </p>
        ) : (
          <>
            <p className="mt-2 text-sm text-neutral-800" aria-live="polite" data-testid="decision-counts">
              <strong className="text-2xl font-semibold tabular-nums text-neutral-900" data-testid="undecided-count">
                {tally.undecided}
              </strong>{" "}
              of {plural(tally.total, "item")} {tally.undecided === 1 ? "has" : "have"} no decision
            </p>
            <div
              className="mt-2 flex h-2.5 w-full overflow-hidden rounded-full bg-neutral-100"
              role="img"
              aria-label={`Decided: ${tally.settled} settled, ${tally.send_to_expert} sent to an expert, ${tally.left} left; ${tally.undecided} with no decision`}
            >
              <span className="h-full bg-success" style={{ width: `${settled}%` }} />
              <span className="h-full bg-ph-navy" style={{ width: `${expert}%` }} />
              <span className="h-full bg-warning" style={{ width: `${left}%` }} />
            </div>
            <ul className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-neutral-600">
              <Legend swatch="bg-success" label="Settled" n={tally.settled} />
              <Legend swatch="bg-ph-navy" label="To an expert" n={tally.send_to_expert} />
              <Legend swatch="bg-warning" label="Left" n={tally.left} />
              <Legend swatch="bg-neutral-200" label="No decision" n={tally.undecided} />
            </ul>
            {tally.settled > 0 && (
              <p className="mt-2 text-xs text-neutral-500">
                {tally.tookSuggestion} of {plural(tally.settled, "settled item")} took the assistant's suggestion.
              </p>
            )}
          </>
        )}
        <div className="mt-3 border-t border-neutral-100 pt-3">
          {suggestionsReady ? (
            <>
              <p className="text-xs text-neutral-700" data-testid="suggestion-counts">
                The assistant has suggested an answer for {tally.suggested} of {plural(tally.total, "item")}.
              </p>
              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-neutral-100" aria-hidden>
                <div className="h-full bg-ph-teal" style={{ width: `${suggestedPct}%` }} />
              </div>
            </>
          ) : (
            <p className="text-xs text-neutral-500">Loading the suggestions.</p>
          )}
        </div>
      </section>

      <DownloadBox jobId={jobId} />

      <section aria-labelledby="items-title" className="rounded border border-neutral-200 bg-white">
        <div className="space-y-2 border-b border-neutral-200 p-4 pb-3">
          <h3 id="items-title" className="text-sm font-semibold text-neutral-900">
            Review items
          </h3>
          <div className="flex flex-col gap-1">
            <label htmlFor="item-filter" className="text-xs text-neutral-600">
              Show
            </label>
            <select id="item-filter" className={cn(SELECT, "h-8 w-full")} value={filter} onChange={(e) => setFilter(e.target.value as ItemFilter)}>
              {(Object.keys(ITEM_FILTER_NAME) as ItemFilter[]).map((f) => (
                <option key={f} value={f}>
                  {ITEM_FILTER_NAME[f]}
                </option>
              ))}
            </select>
          </div>
          <label className="flex items-center gap-2 text-xs text-neutral-700">
            <input type="checkbox" className="accent-ph-navy" checked={allShownChosen} disabled={shown.length === 0} onChange={toggleShown} />
            Choose all {shown.length} shown
          </label>
        </div>
        {shown.length === 0 ? (
          <p className="px-4 py-3 text-sm text-neutral-500">No item matches “{ITEM_FILTER_NAME[filter]}”.</p>
        ) : (
          <ul className="scroll-visible max-h-80 divide-y divide-neutral-100" data-testid="item-list" aria-label="Review items">
            {shown.map((it) => {
              const d = decisionsByRef.get(it.ref);
              const s = suggestionsByRef.get(it.ref);
              return (
                <li key={it.ref} className="flex items-start gap-2 px-3 py-2">
                  <input
                    type="checkbox"
                    className="mt-1 accent-ph-navy"
                    aria-label={`Choose ${it.label}`}
                    checked={chosen.has(it.ref)}
                    onChange={() => toggle(it.ref)}
                  />
                  <button type="button" className="min-w-0 flex-1 rounded px-1 text-left hover:bg-neutral-50" onClick={() => onShow([it.ref])}>
                    <span className="block text-sm text-neutral-900 [overflow-wrap:anywhere]">
                      <Untrusted value={it.label} />
                    </span>
                    <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-neutral-500">
                      <span>{it.kind === "link" ? "Link" : "Row"}</span>
                      <span className="inline-flex items-center gap-1">
                        <span aria-hidden className={cn("h-2 w-2 rounded-full", s ? "bg-ph-teal" : "border border-neutral-300")} />
                        {s ? "Suggested" : "No suggestion"}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <span
                          aria-hidden
                          className={cn(
                            "h-2 w-2 rounded-full",
                            !d ? "border border-neutral-300" : d.status === "settled" ? "bg-success" : d.status === "send_to_expert" ? "bg-ph-navy" : "bg-warning",
                          )}
                        />
                        {decisionsReady ? decisionLine(d) : "Loading"}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <div className="space-y-2 border-t border-neutral-200 p-4" role="group" aria-label="Chosen items">
          <p className="text-xs text-neutral-700" data-testid="chosen-count">
            {chosenRefs.length ? `${plural(chosenRefs.length, "item")} chosen.` : "Tick items to ask about them or to decide them together."}
          </p>
          {chosenRefs.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              <Button size="sm" variant="secondary" onClick={onAskChosen} disabled={chosenRefs.length > maxItems}>
                <MessageSquarePlus aria-hidden />
                Ask about these
              </Button>
              <Button size="sm" variant="secondary" onClick={() => onShow(chosenRefs)}>
                Show their cards
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => bulk("Settle with the assistant's suggestions", () => decisions.bulkDecide({ refs: chosenRefs, status: "settled", useSuggestion: true }))}
              >
                Accept their suggestions
              </Button>
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => bulk("Send to an expert", () => decisions.bulkDecide({ refs: chosenRefs, status: "send_to_expert" }))}>
                Send to an expert
              </Button>
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => bulk("Leave for now", () => decisions.bulkDecide({ refs: chosenRefs, status: "left" }))}>
                Leave for now
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() =>
                  bulk(
                    "Clear decisions",
                    async () => {
                      await decisions.clearDecisions(chosenRefs);
                      return undefined;
                    },
                    `Cleared the decisions on ${plural(chosenRefs.length, "item")}.`,
                  )
                }
              >
                Clear their decisions
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setChosen(new Set())}>
                Unchoose all
              </Button>
            </div>
          )}
          {chosenRefs.length > maxItems && <p className="text-xs text-warning">One request takes at most {maxItems} items.</p>}
          {bulkMessage && (
            <p role={bulkMessage.tone === "error" ? "alert" : "status"} className={cn("text-xs", bulkMessage.tone === "error" ? "text-danger" : "text-neutral-700")} data-testid="bulk-message">
              {bulkMessage.text}
            </p>
          )}
        </div>
      </section>

      <p className="px-1 text-xs text-neutral-500">
        Flag items are a separate list, in the Flag items tab. Deciding a review item here changes no flag, identifier or link.
      </p>
    </aside>
  );
}

function Legend({ swatch, label, n }: { swatch: string; label: string; n: number }) {
  return (
    <li className="flex items-center gap-1.5">
      <span aria-hidden className={cn("h-2 w-2 rounded-sm", swatch)} />
      {label} <span className="tabular-nums text-neutral-900">{n}</span>
    </li>
  );
}

function DownloadBox({ jobId }: { jobId: string }) {
  const { env } = useEnv();
  const [busy, setBusy] = useState<ExportFormat | null>(null);
  const [error, setError] = useState<string | null>(null);
  const download = async (format: ExportFormat) => {
    setBusy(format);
    setError(null);
    try {
      saveFile(await fetchExport(jobId, "review_items", format, { env }));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };
  return (
    <section aria-labelledby="download-title" className="rounded border border-neutral-200 bg-white p-4">
      <h3 id="download-title" className="text-sm font-semibold text-neutral-900">
        Download the reviewed table
      </h3>
      <p className="mt-1 text-xs text-neutral-500">Every review item with BioMapper's choice, the assistant's suggestion and your decision and note.</p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {EXPORT_FORMATS.map((f) => (
          <Button key={f} size="sm" variant="secondary" disabled={busy !== null} onClick={() => download(f)} aria-label={`Download the review items as ${FORMAT_LABEL[f]}`}>
            {busy === f ? <Loader2 aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Download aria-hidden />}
            {FORMAT_LABEL[f]}
          </Button>
        ))}
      </div>
      {error && (
        <p role="alert" className="mt-2 text-xs text-danger">
          The download failed: {error}
        </p>
      )}
    </section>
  );
}
