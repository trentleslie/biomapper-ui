// The queue beside the item in focus: every review item in impact order with its state at a glance (suggestion,
// decision, and where the assistant is), a filter, checkboxes for a scoped assistant run or a bulk decision, and
// the bulk decisions themselves. Up and Down arrows move between items.

import { useRef, useState, type KeyboardEvent } from "react";
import { Bot, Check, CircleDashed, ClipboardCheck, Link2, Rows3, Send, Sparkles } from "lucide-react";
import type { ReviewDecision, ReviewSuggestion } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import type { UseAssistantRun } from "@/hooks/use-assistant-run";
import type { useReviewDecisions } from "@/hooks/use-review";
import { errorMessage, plural } from "@/lib/harmonize";
import { answerText } from "@/lib/review-decisions";
import { cn } from "@/lib/utils";
import { useRemembered } from "./memory";
import { FILTER_LABEL, filterItems, type QueueFilter, type QueueItem } from "./queue";

type Decisions = ReturnType<typeof useReviewDecisions>;

export function QueueList({
  className,
  jobId,
  items,
  focusRef,
  onFocus,
  suggestions,
  suggestionsReady,
  decisions,
  checked,
  setChecked,
  assistant,
  allDecided,
  onSummary,
}: {
  className?: string;
  jobId: string;
  items: QueueItem[];
  focusRef: string | null;
  onFocus: (ref: string) => void;
  suggestions: Map<string, ReviewSuggestion>;
  suggestionsReady: boolean;
  decisions: Decisions;
  checked: string[];
  setChecked: (next: string[] | ((prev: string[]) => string[])) => void;
  assistant: UseAssistantRun;
  allDecided: boolean;
  onSummary: () => void;
}) {
  const [filter, setFilter] = useRemembered<QueueFilter>(jobId, "filter", "all");
  const [bulkMessage, setBulkMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const shown = filterItems(items, filter, decisions.byRef, suggestions);
  const checkedSet = new Set(checked);
  const decisionsReady = decisions.isSuccess;
  const busy = decisions.writing;

  // Where the assistant is in its current run: items listed but not yet suggested, and the one it last read.
  const runListed = assistant.active ? new Set(assistant.listed.map((l) => l.ref)) : new Set<string>();
  const runDone = new Set(assistant.suggestions.map((s) => s.ref));
  const lastCall = assistant.active ? assistant.toolCalls[assistant.toolCalls.length - 1] : undefined;
  const reading = new Set(lastCall && lastCall.tool !== "record_suggestion" && lastCall.tool !== "list_review_items" ? lastCall.refs : []);

  const toggle = (ref: string) => setChecked((prev) => (prev.includes(ref) ? prev.filter((r) => r !== ref) : [...prev, ref]));
  const allShownChecked = shown.length > 0 && shown.every((i) => checkedSet.has(i.ref));

  const bulk = async (label: string, fn: () => Promise<{ skipped?: string[] } | unknown>) => {
    setBulkMessage(null);
    const n = checked.length;
    try {
      const res = (await fn()) as { skipped?: string[] } | undefined;
      const skipped = res?.skipped?.length ?? 0;
      setBulkMessage({
        tone: "ok",
        text: `${label}: ${plural(n - skipped, "item")} done.${skipped ? ` ${plural(skipped, "item")} had no suggestion and ${skipped === 1 ? "was" : "were"} skipped.` : ""}`,
      });
    } catch (err) {
      setBulkMessage({ tone: "error", text: `${label} failed: ${errorMessage(err)}` });
    }
  };

  const onListKey = (e: KeyboardEvent<HTMLUListElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") return;
    const buttons = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>("button[data-item]") ?? []);
    if (!buttons.length) return;
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    let next = at;
    if (e.key === "ArrowDown") next = Math.min(buttons.length - 1, at + 1);
    else if (e.key === "ArrowUp") next = Math.max(0, at - 1);
    else if (e.key === "Home") next = 0;
    else next = buttons.length - 1;
    e.preventDefault();
    buttons[next]?.focus();
  };

  return (
    <section aria-labelledby="queue-list-title" className={cn("flex min-w-0 flex-col self-start rounded border border-neutral-200 bg-white xl:sticky xl:top-4 xl:max-h-[calc(100vh-6rem)]", className)} data-testid="queue-list">
      <div className="space-y-2 border-b border-neutral-200 px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <h2 id="queue-list-title" className="text-sm font-semibold text-neutral-900">
            Review items
          </h2>
          <span className="text-xs tabular-nums text-neutral-500" data-testid="queue-shown">
            {shown.length === items.length ? plural(items.length, "item") : `${shown.length} of ${items.length}`}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <Label htmlFor="queue-filter" className="sr-only">
            Show
          </Label>
          <select
            id="queue-filter"
            className="h-8 min-w-0 flex-1 rounded border border-neutral-300 bg-white px-2 text-sm text-neutral-900"
            value={filter}
            onChange={(e) => setFilter(e.target.value as QueueFilter)}
          >
            {(Object.keys(FILTER_LABEL) as QueueFilter[]).map((f) => (
              <option key={f} value={f}>
                {FILTER_LABEL[f]}
              </option>
            ))}
          </select>
          <label className="flex shrink-0 items-center gap-1.5 text-xs text-neutral-700">
            <input
              type="checkbox"
              className="accent-ph-navy"
              checked={allShownChecked}
              disabled={shown.length === 0}
              onChange={() =>
                setChecked((prev) => (allShownChecked ? prev.filter((r) => !shown.some((i) => i.ref === r)) : Array.from(new Set([...prev, ...shown.map((i) => i.ref)]))))
              }
            />
            Check all shown
          </label>
        </div>
      </div>

      {checked.length > 0 && (
        <div className="space-y-2 border-b border-neutral-200 bg-neutral-50 px-4 py-3" data-testid="bulk-bar">
          <p className="text-xs font-medium text-neutral-900">
            {plural(checked.length, "item")} checked
            <Button variant="link" size="sm" className="ml-2 h-auto text-xs" onClick={() => setChecked([])}>
              Uncheck all
            </Button>
          </p>
          <div className="flex flex-wrap gap-1.5">
            <Button
              size="sm"
              disabled={!decisionsReady || busy}
              onClick={() => bulk("Settled with the assistant's suggestions", () => decisions.bulkDecide({ refs: checked, status: "settled", useSuggestion: true }))}
            >
              <Sparkles aria-hidden /> Settle with their suggestions
            </Button>
            <Button size="sm" variant="secondary" disabled={!decisionsReady || busy} onClick={() => bulk("Sent to an expert", () => decisions.bulkDecide({ refs: checked, status: "send_to_expert" }))}>
              Send to an expert
            </Button>
            <Button size="sm" variant="secondary" disabled={!decisionsReady || busy} onClick={() => bulk("Left", () => decisions.bulkDecide({ refs: checked, status: "left" }))}>
              Leave
            </Button>
            <Button size="sm" variant="ghost" disabled={!decisionsReady || busy} onClick={() => bulk("Decisions cleared", () => decisions.clearDecisions(checked))}>
              Clear decisions
            </Button>
          </div>
          <p className="text-xs text-neutral-500">To ask the assistant about only these, choose “The items I checked” in the assistant's settings.</p>
        </div>
      )}
      {bulkMessage && (
        <p role={bulkMessage.tone === "error" ? "alert" : "status"} className={cn("border-b border-neutral-200 px-4 py-2 text-xs", bulkMessage.tone === "error" ? "text-danger" : "text-neutral-700")} data-testid="bulk-message">
          {bulkMessage.text}
        </p>
      )}

      <ul ref={listRef} className="scroll-visible max-h-[28rem] min-h-0 flex-1 divide-y divide-neutral-100 xl:max-h-none" aria-label="Review items in impact order" onKeyDown={onListKey} data-testid="queue-items">
        {shown.length === 0 && <li className="px-4 py-6 text-center text-sm text-neutral-500">No item matches “{FILTER_LABEL[filter]}”.</li>}
        {shown.map((it) => {
          const d = decisions.byRef.get(it.ref);
          const s = suggestions.get(it.ref);
          const current = it.ref === focusRef;
          const position = items.indexOf(it) + 1;
          const queued = runListed.has(it.ref) && !runDone.has(it.ref);
          return (
            <li key={it.ref} className={cn("flex items-start gap-2 px-3 py-2", current ? "bg-neutral-100 shadow-[inset_3px_0_0_var(--color-ph-navy)]" : "hover:bg-neutral-50")}>
              <input
                type="checkbox"
                className="mt-1 accent-ph-navy"
                aria-label={`Check item ${position}`}
                checked={checkedSet.has(it.ref)}
                onChange={() => toggle(it.ref)}
              />
              <button
                type="button"
                data-item={it.ref}
                aria-current={current ? "true" : undefined}
                className="min-w-0 flex-1 rounded-sm text-left"
                onClick={() => onFocus(it.ref)}
                data-testid="queue-item"
              >
                <span className="flex items-center gap-1.5 text-xs text-neutral-500">
                  <span className="tabular-nums">{position}</span>
                  {it.kind === "link" ? <Link2 aria-hidden size={12} /> : <Rows3 aria-hidden size={12} />}
                  <span>{it.kind === "link" ? "Link" : "Row"}</span>
                </span>
                <span className={cn("block truncate text-sm", current ? "font-semibold text-neutral-900" : "text-neutral-900")} title={it.label}>
                  {it.label || "No name"}
                </span>
                <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                  {!decisionsReady ? (
                    <span className="text-neutral-400">Decision loading</span>
                  ) : d ? (
                    <DecisionMark d={d} />
                  ) : (
                    <span className="inline-flex items-center gap-1 text-neutral-500">
                      <CircleDashed aria-hidden size={12} /> No decision
                    </span>
                  )}
                  {reading.has(it.ref) ? (
                    <span className="inline-flex items-center gap-1 text-info">
                      <Bot aria-hidden size={12} /> Assistant reading
                    </span>
                  ) : s ? (
                    <span className="inline-flex items-center gap-1 text-ph-navy" title={`Assistant suggests ${answerText(s.choice)}`}>
                      <Sparkles aria-hidden size={12} /> Suggestion
                    </span>
                  ) : queued ? (
                    <span className="inline-flex items-center gap-1 text-neutral-500">
                      <Bot aria-hidden size={12} /> Queued for the assistant
                    </span>
                  ) : suggestionsReady ? (
                    <span className="text-neutral-400">No suggestion</span>
                  ) : null}
                </span>
              </button>
            </li>
          );
        })}
      </ul>

      <div className="border-t border-neutral-200 px-4 py-2">
        <Button variant={allDecided ? "default" : "ghost"} size="sm" className="w-full justify-start" onClick={onSummary} data-testid="open-summary">
          <ClipboardCheck aria-hidden /> Summary and download
        </Button>
      </div>
    </section>
  );
}

function DecisionMark({ d }: { d: ReviewDecision }) {
  if (d.status === "settled") {
    return (
      <span className="inline-flex items-center gap-1 font-medium text-success">
        <Check aria-hidden size={12} /> Settled
      </span>
    );
  }
  if (d.status === "send_to_expert") {
    return (
      <span className="inline-flex items-center gap-1 font-medium text-ph-navy">
        <Send aria-hidden size={12} /> To an expert
      </span>
    );
  }
  return <span className="font-medium text-neutral-600">Left</span>;
}
