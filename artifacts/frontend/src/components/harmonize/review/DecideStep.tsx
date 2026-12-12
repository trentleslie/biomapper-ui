import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Download, ListChecks, Loader2, Search } from "lucide-react";
import type { HarmonizeReviewItemSummary } from "@workspace/api-client-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useEnv } from "@/contexts/env-context";
import type { UseAssistantRun } from "@/hooks/use-assistant-run";
import type { useReviewDecisions, useReviewSuggestions } from "@/hooks/use-review";
import { errorMessage, plural, type ExportFormat } from "@/lib/harmonize";
import { fetchExport, saveFile } from "@/lib/harmonize-export";
import { DECISION_STATUS_LABEL, answerText } from "@/lib/review-decisions";
import { cn } from "@/lib/utils";
import { EmptyState, ErrorPanel, Mono, Note, Panel } from "../common";
import { ItemDetail } from "./ItemDetail";
import { DEFAULT_FILTER, filterQueue, shortChoice, isFiltered, neighbour, type QueueFilter, type Step, type WorkspaceState } from "./workspace";

type Suggestions = ReturnType<typeof useReviewSuggestions>;
type Decisions = ReturnType<typeof useReviewDecisions>;

const DECISION_FILTERS: [QueueFilter["decision"], string][] = [
  ["all", "Any decision"],
  ["undecided", "No decision yet"],
  ["settled", "Settled"],
  ["send_to_expert", "Sent to an expert"],
  ["left", "Left"],
];
const SUGGESTION_FILTERS: [QueueFilter["suggestion"], string][] = [
  ["all", "With or without"],
  ["with", "Has a suggestion"],
  ["without", "No suggestion yet"],
];

export function DecideStep({
  jobId,
  items,
  suggestions,
  decisions,
  assistant,
  hasKey,
  maxItems,
  ws,
  patch,
  askAbout,
  goTo,
}: {
  jobId: string;
  items: HarmonizeReviewItemSummary[];
  suggestions: Suggestions;
  decisions: Decisions;
  assistant: UseAssistantRun;
  hasKey: boolean;
  maxItems: number;
  ws: WorkspaceState;
  patch: (p: Partial<WorkspaceState> | ((s: WorkspaceState) => Partial<WorkspaceState>)) => void;
  askAbout: (ref: string) => void;
  goTo: (s: Step) => void;
}) {
  const [bulkMessage, setBulkMessage] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const allCheck = useRef<HTMLInputElement>(null);

  const position = new Map(items.map((it, i) => [it.ref, i + 1]));
  const shown = filterQueue(items, ws.filter, suggestions.byRef, decisions.byRef);
  const checked = new Set(ws.checked);
  const shownChecked = shown.filter((i) => checked.has(i.ref)).length;
  const decisionsReady = decisions.isSuccess;
  const open = items.find((i) => i.ref === ws.openRef) ?? null;

  useEffect(() => {
    if (allCheck.current) allCheck.current.indeterminate = shownChecked > 0 && shownChecked < shown.length;
  }, [shownChecked, shown.length]);

  const setFilter = (f: Partial<QueueFilter>) => patch((s) => ({ filter: { ...s.filter, ...f } }));
  const toggle = (ref: string) =>
    patch((s) => ({ checked: s.checked.includes(ref) ? s.checked.filter((r) => r !== ref) : [...s.checked, ref] }));
  const toggleShown = () =>
    patch((s) => {
      const refs = new Set(s.checked);
      if (shownChecked === shown.length) for (const i of shown) refs.delete(i.ref);
      else for (const i of shown) refs.add(i.ref);
      return { checked: items.filter((i) => refs.has(i.ref)).map((i) => i.ref) };
    });
  const openItem = (ref: string, focus = false) => {
    patch({ openRef: ref });
    if (focus) {
      requestAnimationFrame(() => listRef.current?.querySelector<HTMLButtonElement>(`[data-ref="${CSS.escape(ref)}"]`)?.focus());
    }
  };
  const onRowKey = (e: KeyboardEvent<HTMLButtonElement>, ref: string) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const next =
      e.key === "Home" ? shown[0] : e.key === "End" ? shown[shown.length - 1] : neighbour(shown, ref, e.key === "ArrowDown" ? 1 : -1);
    if (next) openItem(next.ref, true);
  };

  const bulk = async (label: string, fn: () => Promise<{ skipped?: string[] } | unknown>) => {
    setBulkMessage(null);
    const n = ws.checked.length;
    try {
      const res = (await fn()) as { skipped?: string[] } | undefined;
      const skipped = res?.skipped?.length ?? 0;
      setBulkMessage({
        tone: "success",
        text: `${label}: ${plural(n - skipped, "item")} done.${skipped ? ` ${plural(skipped, "item")} had no suggestion and ${skipped === 1 ? "was" : "were"} skipped.` : ""}`,
      });
    } catch (err) {
      setBulkMessage({ tone: "danger", text: `${label} did not complete: ${errorMessage(err)}` });
    }
  };
  const refs = ws.checked;
  const bulkOff = !refs.length || !decisionsReady || decisions.writing;

  return (
    <div className="space-y-5">
      {decisions.isError && <ErrorPanel title="Your decisions did not load" message={errorMessage(decisions.error)} onRetry={() => decisions.refetch()} />}
      {suggestions.isError && (
        <ErrorPanel title="The assistant's suggestions did not load" message={errorMessage(suggestions.error)} onRetry={() => suggestions.refetch()} />
      )}

      <div className="grid gap-5 lg:grid-cols-[minmax(17rem,22rem)_minmax(0,1fr)]">
        <Panel
          id="review-queue"
          title="Review items"
          description="What the run could not settle. Separate from Flag items."
        >
          <div className="space-y-3">
            <div className="grid grid-cols-3 gap-1 rounded border border-neutral-200 bg-neutral-50 p-1" role="group" aria-label="Show kind">
              {(["all", "row", "link"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={ws.filter.kind === k}
                  onClick={() => setFilter({ kind: k })}
                  className={cn(
                    // The selected look uses a ring, which would replace the global focus mark: restate the focus mark
                    // after it so the selected segment shows focus too (B-03).
                    "rounded px-2 py-1 text-xs font-medium focus-visible:ring-2 focus-visible:ring-ph-navy focus-visible:ring-offset-2",
                    ws.filter.kind === k ? "bg-white text-ph-navy shadow-sm ring-1 ring-neutral-200" : "text-neutral-700 hover:bg-white",
                  )}
                >
                  {k === "all" ? `All ${items.length}` : k === "row" ? `Rows ${items.filter((i) => i.kind === "row").length}` : `Links ${items.filter((i) => i.kind === "link").length}`}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label htmlFor="queue-suggestion" className="text-xs text-neutral-500">Suggestion</Label>
                <Select value={ws.filter.suggestion} onValueChange={(v) => setFilter({ suggestion: v as QueueFilter["suggestion"] })}>
                  <SelectTrigger id="queue-suggestion" aria-label="Filter by suggestion" className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SUGGESTION_FILTERS.map(([v, l]) => (
                      <SelectItem key={v} value={v}>{l}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="queue-decision" className="text-xs text-neutral-500">Your decision</Label>
                <Select value={ws.filter.decision} onValueChange={(v) => setFilter({ decision: v as QueueFilter["decision"] })}>
                  <SelectTrigger id="queue-decision" aria-label="Filter by your decision" className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {DECISION_FILTERS.map(([v, l]) => (
                      <SelectItem key={v} value={v}>{l}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="relative">
              <Search aria-hidden className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-neutral-400" />
              <Input
                aria-label="Find by name or identifier"
                placeholder="Find by name or identifier"
                className="h-9 pl-8"
                value={ws.filter.text}
                onChange={(e) => setFilter({ text: e.target.value })}
              />
            </div>

            <div className="flex items-center justify-between gap-2 text-xs text-neutral-700">
              <label className="flex items-center gap-2">
                <input ref={allCheck} type="checkbox" className="accent-ph-navy" checked={shown.length > 0 && shownChecked === shown.length} onChange={toggleShown} disabled={!shown.length} />
                Check all shown
              </label>
              <span aria-live="polite" data-testid="queue-count">
                {shown.length} of {items.length} shown
                {isFiltered(ws.filter) && (
                  <Button variant="link" className="ml-2 text-xs" onClick={() => patch({ filter: DEFAULT_FILTER })}>
                    Show all
                  </Button>
                )}
              </span>
            </div>

            {refs.length > 0 && (
              <div className="space-y-2 rounded border border-ph-navy/30 bg-neutral-100 p-3" data-testid="bulk-bar">
                <p className="flex items-center gap-2 text-sm font-medium text-neutral-900">
                  <ListChecks aria-hidden className="h-4 w-4 text-ph-navy" />
                  {plural(refs.length, "item")} checked
                  {decisions.writing && <Loader2 aria-label="Saving" className="h-4 w-4 animate-spin text-neutral-500 motion-reduce:animate-none" />}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" disabled={bulkOff} onClick={() => bulk("Settled with the assistant's suggestion", () => decisions.bulkDecide({ refs, status: "settled", useSuggestion: true }))}>
                    Settle with the suggestions
                  </Button>
                  <Button size="sm" variant="secondary" disabled={bulkOff} onClick={() => bulk("Sent to an expert", () => decisions.bulkDecide({ refs, status: "send_to_expert" }))}>
                    Send to an expert
                  </Button>
                  <Button size="sm" variant="secondary" disabled={bulkOff} onClick={() => bulk("Left", () => decisions.bulkDecide({ refs, status: "left" }))}>
                    Leave
                  </Button>
                  <Button size="sm" variant="secondary" disabled={bulkOff} onClick={() => bulk("Decisions cleared", () => decisions.clearDecisions(refs))}>
                    Clear decisions
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={assistant.active || refs.length > maxItems}
                    title={refs.length > maxItems ? `One run lists at most ${maxItems} items` : undefined}
                    onClick={() => {
                      patch({ scope: "checked" });
                      goTo(hasKey ? "run" : "connect");
                    }}
                  >
                    Ask the assistant about these
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => patch({ checked: [] })}>
                    Uncheck all
                  </Button>
                </div>
              </div>
            )}
            {bulkMessage && (
              <p role="status" className={cn("text-sm", bulkMessage.tone === "danger" ? "text-danger" : "text-success")} data-testid="bulk-message">
                {bulkMessage.text}
              </p>
            )}

            {shown.length === 0 ? (
              <EmptyState compact title="No item matches" description="Change the filters or the search to see more items." />
            ) : (
              <ul ref={listRef} aria-label="Review items" className="scroll-visible max-h-[34rem] divide-y divide-neutral-100 rounded border border-neutral-200" data-testid="review-queue">
                {shown.map((it) => {
                  const s = suggestions.byRef.get(it.ref);
                  const d = decisions.byRef.get(it.ref);
                  const isOpen = it.ref === ws.openRef;
                  const pos = position.get(it.ref) ?? 0;
                  return (
                    <li key={it.ref} className={cn("flex items-stretch", isOpen ? "bg-neutral-100" : "bg-white")} data-testid="queue-item">
                      <span className={cn("w-1 shrink-0", isOpen ? "bg-ph-navy" : "bg-transparent")} aria-hidden />
                      <label className="flex items-center px-2">
                        <input
                          type="checkbox"
                          aria-label={`Check item ${pos}, ${it.label}`}
                          checked={checked.has(it.ref)}
                          onChange={() => toggle(it.ref)}
                          className="accent-ph-navy"
                        />
                      </label>
                      <button
                        type="button"
                        data-ref={it.ref}
                        aria-current={isOpen ? "true" : undefined}
                        aria-label={`Item ${pos}: ${it.kind === "link" ? "link" : "row"} ${it.label}. ${s ? `Assistant suggests ${answerText(s.choice)}` : "No suggestion"}. ${d ? DECISION_STATUS_LABEL[d.status] : "No decision"}.`}
                        onClick={() => openItem(it.ref)}
                        onKeyDown={(e) => onRowKey(e, it.ref)}
                        className="min-w-0 flex-1 px-2 py-2 text-left hover:bg-neutral-50 focus-visible:ring-inset focus-visible:ring-offset-0"
                      >
                        <span className="flex items-baseline gap-2">
                          <span className="w-6 shrink-0 text-xs tabular-nums text-neutral-400">{pos}</span>
                          <span className="min-w-0 flex-1 truncate text-sm font-medium text-neutral-900">{it.label || "No name"}</span>
                          <span className="shrink-0 text-xs text-neutral-500">{it.kind === "link" ? "Link" : "Row"}</span>
                        </span>
                        <span className="mt-1 flex flex-wrap items-center gap-1 pl-8">
                          {!suggestions.isSuccess ? null : s ? (
                            <Badge variant="info" className="max-w-full truncate">Assistant: {shortChoice(s.choice)}</Badge>
                          ) : (
                            <Badge variant="neutral" className="text-neutral-500">No suggestion</Badge>
                          )}
                          {!decisionsReady ? null : d ? (
                            <Badge variant={d.status === "settled" ? "success" : d.status === "send_to_expert" ? "warning" : "neutral"}>
                              {d.status === "settled" ? `You: ${shortChoice(d.answer)}` : DECISION_STATUS_LABEL[d.status]}
                            </Badge>
                          ) : (
                            <Badge variant="neutral" className="border-dashed bg-white text-neutral-500">No decision</Badge>
                          )}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            <p className="text-xs text-neutral-500">Up and down arrows move through the list. Items are in the run's impact order.</p>
          </div>
        </Panel>

        <div className="min-w-0">
          {!open ? (
            <div className="rounded border border-neutral-200 bg-white">
              <EmptyState
                title="Choose an item to review"
                description="Pick an item on the left to see BioMapper's evidence, the assistant's suggestion with its reason, and to record your decision."
                action={
                  shown[0] ? (
                    <Button onClick={() => openItem(shown[0].ref, true)}>Open the first item</Button>
                  ) : undefined
                }
              />
            </div>
          ) : !decisionsReady ? (
            decisions.isError ? (
              <Note tone="danger" title="This item cannot be decided until your decisions load" />
            ) : (
              <div className="rounded border border-neutral-200 bg-white p-6 text-sm text-neutral-500" role="status">Loading your decisions</div>
            )
          ) : (
            <ItemDetail
              key={open.ref}
              jobId={jobId}
              item={open}
              position={position.get(open.ref) ?? 0}
              total={items.length}
              suggestion={suggestions.byRef.get(open.ref)}
              suggestionsReady={suggestions.isSuccess}
              decision={decisions.byRef.get(open.ref)}
              decisions={decisions}
              assistantActive={assistant.active}
              hasKey={hasKey}
              onAsk={() => askAbout(open.ref)}
              prev={neighbour(shown, open.ref, -1)}
              next={neighbour(shown, open.ref, 1)}
              onOpen={(ref) => openItem(ref, false)}
            />
          )}
        </div>
      </div>

      <DownloadPanel jobId={jobId} />
    </div>
  );
}

const FORMATS: { id: ExportFormat; label: string }[] = [
  { id: "csv", label: "CSV" },
  { id: "tsv", label: "TSV" },
  { id: "json", label: "JSON" },
];

function DownloadPanel({ jobId }: { jobId: string }) {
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
    <Panel
      id="review-download"
      title="Download the reviewed table"
      description="One row per review item: BioMapper's choice, the assistant's suggestion with its reason, provider and model, and your decision with its note and time. The same file is in Export."
    >
      <div className="flex flex-wrap items-center gap-2" data-testid="review-download">
        {FORMATS.map((f) => (
          <Button key={f.id} variant="secondary" disabled={busy !== null} onClick={() => download(f.id)} aria-label={`Download the review-items table as ${f.label}`}>
            {busy === f.id ? <Loader2 aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Download aria-hidden />}
            {f.label}
          </Button>
        ))}
        <span className="text-xs text-neutral-500">
          Columns include <Mono>assistant_choice</Mono>, <Mono>assistant_reason</Mono>, <Mono>decision_status</Mono> and <Mono>decision_note</Mono>.
        </span>
      </div>
      {error && (
        <p role="alert" className="mt-3 text-sm text-danger [overflow-wrap:anywhere]">
          The download failed: {error}
        </p>
      )}
    </Panel>
  );
}
