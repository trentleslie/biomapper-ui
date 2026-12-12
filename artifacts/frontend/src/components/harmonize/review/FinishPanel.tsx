// The end of the queue: what was decided, by whom (the assistant's suggestion taken or not), the reduced list sent
// to an expert, and the review-items table to download (CSV, TSV or JSON) with every suggestion and decision.

import { useState } from "react";
import { Link } from "wouter";
import { ArrowRight, CheckCircle2, Download, Loader2, Send } from "lucide-react";
import type { ReviewDecision } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { useEnv } from "@/contexts/env-context";
import { errorMessage, plural, type ExportFormat } from "@/lib/harmonize";
import { fetchExport, saveFile } from "@/lib/harmonize-export";
import { Note, Stat, Untrusted } from "../common";
import { stageHref } from "../StageRail";
import type { QueueCounts, QueueItem } from "./queue";

const FORMATS: { id: ExportFormat; label: string }[] = [
  { id: "csv", label: "CSV" },
  { id: "tsv", label: "TSV" },
  { id: "json", label: "JSON" },
];

export function FinishPanel({
  jobId,
  counts,
  ready,
  items,
  decisions,
  onReview,
}: {
  jobId: string;
  counts: QueueCounts;
  ready: boolean;
  items: QueueItem[];
  decisions: Map<string, ReviewDecision>;
  onReview: (ref: string | null) => void;
}) {
  const expert = items.filter((i) => decisions.get(i.ref)?.status === "send_to_expert");
  const firstOpen = items.find((i) => !decisions.has(i.ref));
  const done = ready && counts.undecided === 0;

  return (
    <section aria-labelledby="finish-title" className="space-y-5 rounded border border-neutral-200 bg-white p-5" data-testid="finish-panel">
      <header className="flex items-start gap-3">
        {done && <CheckCircle2 aria-hidden size={24} strokeWidth={1.5} className="mt-0.5 shrink-0 text-success" />}
        <div>
          <h2 id="finish-title" className="text-xl font-semibold text-neutral-900">
            {!ready ? "Review summary" : done ? "Every review item has a decision" : `${plural(counts.undecided, "item")} still to decide`}
          </h2>
          <p className="mt-1 text-sm text-neutral-700">
            {done
              ? "Download the reviewed table below. Items sent to an expert form the reduced list for expert review."
              : "You can download the table now; items with no decision show as blank in it."}
          </p>
        </div>
      </header>

      {!done && firstOpen && (
        <Button onClick={() => onReview(firstOpen.ref)}>
          Continue with the next item <ArrowRight aria-hidden />
        </Button>
      )}

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Settled" value={counts.settled} hint={`${counts.tookSuggestion} took the suggestion, ${counts.overrode} chose otherwise`} />
        <Stat label="Sent to an expert" value={counts.expert} />
        <Stat label="Left" value={counts.left} />
        <Stat label="No decision" value={counts.undecided} hint={`${counts.suggested} of ${counts.total} have a suggestion`} />
      </div>

      <div className="space-y-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-neutral-900">
          <Send aria-hidden size={14} /> Sent to an expert ({expert.length})
        </h3>
        {expert.length === 0 ? (
          <p className="text-sm text-neutral-500">No item is sent to an expert.</p>
        ) : (
          <ul className="scroll-visible max-h-56 divide-y divide-neutral-100 rounded border border-neutral-200 text-sm" data-testid="expert-list">
            {expert.map((i) => (
              <li key={i.ref} className="flex items-center justify-between gap-3 px-3 py-1.5">
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  <span className="mr-2 text-xs text-neutral-500">{i.kind === "link" ? "Link" : "Row"}</span>
                  <Untrusted value={i.label} />
                  {decisions.get(i.ref)?.note && <span className="block text-xs text-neutral-500">Note: {decisions.get(i.ref)?.note}</span>}
                </span>
                <Button variant="ghost" size="sm" onClick={() => onReview(i.ref)} aria-label={`Open ${i.label}`}>
                  Open
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <Downloads jobId={jobId} />

      <p className="text-sm text-neutral-700">
        The Export stage has this table and the run's other tables.{" "}
        <Link href={stageHref(jobId, "export")} className="font-medium text-ph-navy underline-offset-2 hover:underline">
          Go to Export
        </Link>
      </p>
    </section>
  );
}

export function Downloads({ jobId }: { jobId: string }) {
  const { env } = useEnv();
  const [busy, setBusy] = useState<ExportFormat | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const download = async (format: ExportFormat) => {
    setBusy(format);
    setError(null);
    setSaved(null);
    try {
      const file = await fetchExport(jobId, "review_items", format, { env });
      saveFile(file);
      setSaved(file.filename);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="space-y-2" data-testid="review-downloads">
      <h3 className="text-sm font-semibold text-neutral-900">Download the reviewed table</h3>
      <p className="text-sm text-neutral-500">
        One row per review item: BioMapper's choice, the assistant's suggestion with its reason, provider and model, and your decision with its note.
      </p>
      <div className="flex flex-wrap gap-2">
        {FORMATS.map((f) => (
          <Button key={f.id} variant="secondary" disabled={busy !== null} onClick={() => download(f.id)} aria-label={`Download the review items table as ${f.label}`}>
            {busy === f.id ? <Loader2 aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Download aria-hidden />}
            {f.label}
          </Button>
        ))}
      </div>
      {saved && (
        <p role="status" className="text-sm text-neutral-700">
          Saved {saved}.
        </p>
      )}
      {error && (
        <Note tone="danger" title="The download failed">
          {error}
        </Note>
      )}
    </div>
  );
}
