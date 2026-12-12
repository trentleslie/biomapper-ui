// The remaining count and how review is going: one stacked bar of decisions (settled, sent to an expert, left,
// still to decide) and one bar of how many items carry an assistant suggestion. Compact, so the item in focus stays
// the main surface.

import { cn } from "@/lib/utils";
import { plural } from "@/lib/harmonize";
import { pct, type QueueCounts } from "./queue";

const SEGMENTS = [
  { key: "settled", label: "Settled", swatch: "bg-ph-navy" },
  { key: "expert", label: "Sent to an expert", swatch: "bg-ph-teal" },
  { key: "left", label: "Left", swatch: "bg-neutral-400" },
  { key: "undecided", label: "No decision yet", swatch: "bg-neutral-200" },
] as const;

export function QueueProgress({ counts, ready }: { counts: QueueCounts; ready: boolean }) {
  const decided = counts.total - counts.undecided;
  return (
    <section aria-labelledby="queue-progress-title" className="rounded border border-neutral-200 bg-white px-5 py-3" data-testid="queue-progress">
      <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
        <div className="shrink-0">
          <h2 id="queue-progress-title" className="text-xs font-medium uppercase tracking-wider text-neutral-500">
            Left to decide
          </h2>
          <p className="text-neutral-900" aria-live="polite" data-testid="remaining">
            {ready ? (
              <>
                <span className="text-3xl font-semibold tabular-nums" data-testid="undecided-count">
                  {counts.undecided.toLocaleString()}
                </span>{" "}
                <span className="ml-1 text-sm text-neutral-500">of {plural(counts.total, "review item")}</span>
              </>
            ) : (
              <span className="text-sm text-neutral-500">Loading your decisions</span>
            )}
          </p>
        </div>

        <div className="min-w-[16rem] flex-1 space-y-1.5">
          <div
            className="flex h-3 w-full overflow-hidden rounded-full bg-neutral-100"
            role="img"
            aria-label={
              ready
                ? `${decided} of ${counts.total} decided: ${counts.settled} settled, ${counts.expert} sent to an expert, ${counts.left} left.`
                : "Loading your decisions"
            }
          >
            {ready &&
              SEGMENTS.filter((s) => s.key !== "undecided").map((s) => (
                <div key={s.key} className={cn("h-full transition-all motion-reduce:transition-none", s.swatch)} style={{ width: `${pct(counts[s.key], counts.total)}%` }} />
              ))}
          </div>
          <dl className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs" data-testid="decision-counts">
            {SEGMENTS.map((s) => (
              <div key={s.key} className="flex items-center gap-1.5">
                <span aria-hidden className={cn("h-2 w-2 rounded-sm", s.swatch, s.key === "undecided" && "border border-neutral-300")} />
                <dt className="text-neutral-500">{s.label}</dt>
                <dd className="font-medium tabular-nums text-neutral-900">{ready ? counts[s.key] : "…"}</dd>
              </div>
            ))}
          </dl>
        </div>

        <div className="w-56 shrink-0 space-y-1.5">
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-neutral-100" role="img" aria-label={`${counts.suggested} of ${counts.total} items have an assistant suggestion`}>
            <div className="h-full bg-ph-teal transition-all motion-reduce:transition-none" style={{ width: `${pct(counts.suggested, counts.total)}%` }} />
          </div>
          <p className="text-xs text-neutral-500">
            <span className="font-medium tabular-nums text-neutral-900" data-testid="suggested-count">
              {counts.suggested} of {counts.total}
            </span>{" "}
            have an assistant suggestion
          </p>
          {ready && counts.settled > 0 && (
            <p className="text-xs text-neutral-500" data-testid="agreement">
              Settled: took the suggestion on {counts.tookSuggestion}, chose otherwise on {counts.overrode}
              {counts.settled - counts.tookSuggestion - counts.overrode > 0 && `, no suggestion on ${counts.settled - counts.tookSuggestion - counts.overrode}`}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
