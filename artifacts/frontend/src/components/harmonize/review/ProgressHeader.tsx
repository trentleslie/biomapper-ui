import { Loader2, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import type { UseAssistantRun } from "@/hooks/use-assistant-run";
import { plural } from "@/lib/harmonize";
import { cn } from "@/lib/utils";
import { percent, type ReviewTally } from "./workspace";

const SEGMENTS = [
  { key: "settled", label: "Settled", swatch: "bg-ph-navy" },
  { key: "send_to_expert", label: "For an expert", swatch: "bg-ph-teal" },
  { key: "left", label: "Left", swatch: "bg-neutral-400" },
] as const;

/**
 * The two progress readouts that stay above every step: the assistant's (suggestions over all items, or handled of
 * listed while a run is going) and the researcher's own (decisions over all items, by kind of decision).
 */
export function ProgressHeader({
  total,
  suggested,
  suggestionsReady,
  tally,
  decisionsReady,
  assistant,
  flaggedTotal = null,
}: {
  total: number;
  suggested: number;
  suggestionsReady: boolean;
  tally: ReviewTally;
  decisionsReady: boolean;
  assistant: UseAssistantRun;
  /** Flag items flagged on this run (a separate list), when known. */
  flaggedTotal?: number | null;
}) {
  const running = assistant.active;
  const p = assistant.progress;
  const decided = tally.total - tally.undecided;

  return (
    <section aria-label="Review progress" className="grid gap-4 rounded border border-neutral-200 bg-white p-5 md:grid-cols-2" data-testid="review-progress">
      <div className="min-w-0 space-y-2">
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs font-medium uppercase tracking-wider text-neutral-500">The assistant</p>
          {running && (
            <Button size="sm" variant="secondary" onClick={assistant.stop} disabled={assistant.status === "stopping"} data-testid="header-stop">
              <Square aria-hidden /> {assistant.status === "stopping" ? "Stopping" : "Stop"}
            </Button>
          )}
        </div>
        {running ? (
          <>
            <p className="flex items-center gap-2 text-sm text-neutral-900" data-testid="assistant-progress">
              <Loader2 aria-hidden className="h-4 w-4 animate-spin text-ph-navy motion-reduce:animate-none" />
              {assistant.status === "starting"
                ? "Starting the assistant"
                : p
                  ? `Working: ${p.handled} of ${p.listed} listed items have a suggestion`
                  : "Working"}
            </p>
            <Progress value={p ? percent(p.handled, p.listed) : 0} aria-label="Assistant run progress" className="bg-neutral-100" />
          </>
        ) : (
          <>
            <p className="text-sm text-neutral-900" data-testid="suggested-count">
              {suggestionsReady ? (
                <>
                  <span className="text-xl font-semibold tabular-nums">{suggested}</span>
                  <span className="text-neutral-500"> of {total}</span> items with the assistant's suggestion
                </>
              ) : (
                "Loading the assistant's suggestions"
              )}
            </p>
            <Progress value={percent(suggested, total)} aria-label="Items with a suggestion" className="bg-neutral-100" />
          </>
        )}
        <p className="text-xs text-neutral-500">Suggestions are the assistant's picks with a reason. They are never BioMapper's resolution and never your decision.</p>
      </div>

      <div className="min-w-0 space-y-2">
        <p className="text-xs font-medium uppercase tracking-wider text-neutral-500">Your review</p>
        <p className="text-sm text-neutral-900" aria-live="polite" data-testid="undecided-count">
          {decisionsReady ? (
            <>
              <span className="text-xl font-semibold tabular-nums">{tally.undecided}</span>
              <span className="text-neutral-500"> of {total}</span> items with no decision yet
            </>
          ) : (
            "Loading your decisions"
          )}
        </p>
        <div
          role="progressbar"
          aria-label="Items decided"
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={decided}
          aria-valuetext={`${decided} of ${total} decided: ${tally.settled} settled, ${tally.send_to_expert} for an expert, ${tally.left} left`}
          className="flex h-2 w-full overflow-hidden rounded-full bg-neutral-100"
        >
          {SEGMENTS.map((s) => (
            <div key={s.key} className={cn("h-full transition-all", s.swatch)} style={{ width: `${percent(tally[s.key], total)}%` }} />
          ))}
        </div>
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-neutral-700" data-testid="decision-legend">
          {SEGMENTS.map((s) => (
            <li key={s.key} className="flex items-center gap-1.5">
              <span aria-hidden className={cn("h-2 w-2 rounded-full", s.swatch)} />
              {s.label} <span className="font-semibold tabular-nums">{tally[s.key]}</span>
            </li>
          ))}
          <li className="flex items-center gap-1.5">
            <span aria-hidden className="h-2 w-2 rounded-full border border-neutral-300 bg-neutral-100" />
            No decision <span className="font-semibold tabular-nums">{tally.undecided}</span>
          </li>
        </ul>
        <p className="text-xs text-neutral-500" data-testid="flags-separate">
          {tally.send_to_expert > 0 ? `${plural(tally.send_to_expert, "item")} sent to an expert here. ` : ""}
          Decisions are records only: they change no identifier, link or flag.
          {flaggedTotal != null
            ? ` Flags are a separate list: ${plural(flaggedTotal, "item")} flagged in Flag items, not counted here.`
            : " Flags are a separate list, in Flag items, not counted here."}
        </p>
      </div>
    </section>
  );
}
