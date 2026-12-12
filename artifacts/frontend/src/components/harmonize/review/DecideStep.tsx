import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Download, ListChecks, Loader2, Search } from "lucide-react";
import type { HarmonizeReviewItemSummary, ReviewDecisionStatus } from "@workspace/api-client-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useEnv } from "@/contexts/env-context";
import type { UseAssistantRun } from "@/hooks/use-assistant-run";
import { BatchWriteError, type useReviewDecisions, type useReviewSuggestions } from "@/hooks/use-review";
import { errorMessage, plural, type ExportFormat } from "@/lib/harmonize";
import { fetchExport, saveFile } from "@/lib/harmonize-export";
import { DECISION_STATUS_LABEL, answerText } from "@/lib/review-decisions";
import { cn } from "@/lib/utils";
import { EmptyState, ErrorPanel, Mono, Note, Pager, Panel, TABLE_PAGE } from "../common";
import { ItemDetail } from "./ItemDetail";
import {
  DEFAULT_FILTER,
  bulkOutcome,
  bulkPlan,
  bulkTargets,
  changedText,
  stampsOf,
  unchangedSince,
  filterQueue,
  isFiltered,
  neighbour,
  partialOutcome,
  reasonText,
  reasonsIn,
  shortChoice,
  type QueueFilter,
  type Step,
  type WorkspaceState,
} from "./workspace";

type Suggestions = ReturnType<typeof useReviewSuggestions>;
type Decisions = ReturnType<typeof useReviewDecisions>;
type Patch = (p: Partial<WorkspaceState> | ((s: WorkspaceState) => Partial<WorkspaceState>)) => void;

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
  ["candidate", "Suggests a candidate"],
  ["none", "Suggests none of the candidates"],
  ["same", "Suggests same thing"],
  ["different", "Suggests different things"],
  ["cannot_tell", "Suggests cannot tell"],
];

type BulkMessage = { tone: "success" | "danger"; text: string; retry?: { label: string; run: () => void } };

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
  patch: Patch;
  goTo: (s: Step) => void;
}) {
  const [bulkMessage, setBulkMessage] = useState<BulkMessage | null>(null);
  // Decided items whose replacement the researcher approved, with the decision state approved (bulkTargets).
  const [approved, setApproved] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState<"include" | "clear" | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const allCheck = useRef<HTMLInputElement>(null);
  const focusAfter = useRef<{ ref: string; where: "row" | "detail" } | null>(null);

  const position = useMemo(() => new Map(items.map((it, i) => [it.ref, i + 1])), [items]);
  const counts = useMemo(
    () => ({ row: items.filter((i) => i.kind === "row").length, link: items.filter((i) => i.kind === "link").length }),
    [items],
  );
  const reasons = useMemo(() => reasonsIn(items), [items]);
  const shown = useMemo(
    () => filterQueue(items, ws.filter, suggestions.byRef, decisions.byRef),
    [items, ws.filter, suggestions.byRef, decisions.byRef],
  );
  const plan = useMemo(() => bulkPlan(ws.checked, shown, decisions.byRef), [ws.checked, shown, decisions.byRef]);
  const checked = useMemo(() => new Set(ws.checked), [ws.checked]);
  const opened = useMemo(() => new Set(ws.opened), [ws.opened]);
  const shownChecked = plan.visible.length;
  const decisionsReady = decisions.isSuccess;
  const open = items.find((i) => i.ref === ws.openRef) ?? null;

  // The queue in pages, so a large run stays quick (S8).
  const pageStart = Math.min(ws.queueOffset, Math.max(0, Math.floor((shown.length - 1) / TABLE_PAGE) * TABLE_PAGE));
  const page = shown.slice(pageStart, pageStart + TABLE_PAGE);
  // One Tab stop for the whole list: the open item's row when it is on this page, else the first row (S9).
  const tabStop = page.some((i) => i.ref === ws.openRef) ? ws.openRef : (page[0]?.ref ?? null);

  useEffect(() => {
    if (allCheck.current) allCheck.current.indeterminate = shownChecked > 0 && shownChecked < shown.length;
  }, [shownChecked, shown.length]);

  // Remember which items were opened (from the list, the detail or the activity feed), for the bulk bar's caution.
  useEffect(() => {
    const ref = ws.openRef;
    if (ref) patch((s) => (s.opened.includes(ref) ? {} : { opened: [...s.opened, ref] }));
  }, [ws.openRef, patch]);

  // Move focus once the item asked for is rendered: its row in the list, or the detail's heading.
  useEffect(() => {
    const f = focusAfter.current;
    if (!f || f.ref !== ws.openRef) return;
    focusAfter.current = null;
    if (f.where === "row") listRef.current?.querySelector<HTMLButtonElement>(`[data-ref="${CSS.escape(f.ref)}"]`)?.focus();
    else document.getElementById("item-detail-title")?.focus();
  });

  const setFilter = (f: Partial<QueueFilter>) => patch((s) => ({ filter: { ...s.filter, ...f }, queueOffset: 0 }));
  const toggle = (ref: string) =>
    patch((s) => ({ checked: s.checked.includes(ref) ? s.checked.filter((r) => r !== ref) : [...s.checked, ref] }));
  const toggleShown = () =>
    patch((s) => {
      const refs = new Set(s.checked);
      if (shownChecked === shown.length) for (const i of shown) refs.delete(i.ref);
      else for (const i of shown) refs.add(i.ref);
      return { checked: items.filter((i) => refs.has(i.ref)).map((i) => i.ref) };
    });
  const openItem = (ref: string, focus: "row" | "detail" | false = false) => {
    const at = shown.findIndex((i) => i.ref === ref);
    patch({ openRef: ref, ...(at >= 0 ? { queueOffset: Math.floor(at / TABLE_PAGE) * TABLE_PAGE } : {}) });
    if (focus) focusAfter.current = { ref, where: focus };
  };
  const onRowKey = (e: KeyboardEvent<HTMLButtonElement>, ref: string) => {
    if (e.key === " ") {
      // Space checks or unchecks the item; it does not open it.
      e.preventDefault();
      if (!e.repeat) toggle(ref);
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      openItem(ref, "detail");
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const next =
      e.key === "Home" ? shown[0] : e.key === "End" ? shown[shown.length - 1] : neighbour(shown, ref, e.key === "ArrowDown" ? 1 : -1);
    if (next) openItem(next.ref, "row");
  };

  // The decisions as they are now, for a retry started from an older render.
  const decisionsNow = useRef(decisions.byRef);
  decisionsNow.current = decisions.byRef;
  const finishBulk = () => {
    setApproved({});
    setConfirm(null);
  };
  /**
   * One status on many items, in batches; a failure part way says what was saved and offers the rest again (#64). A
   * retry sends only the items whose decision is as it was when the action started: one decided or cleared by hand
   * meanwhile is left as it is.
   */
  const decideMany = async (label: string, status: ReviewDecisionStatus, useSuggestion: boolean, refs: string[], kept: number, changed = 0) => {
    setBulkMessage(null);
    const before = stampsOf(refs, decisionsNow.current);
    if (refs.length === 0) {
      setBulkMessage({ tone: "success", text: `${label}: nothing left to do. ${changedText(changed)}` });
      finishBulk();
      return;
    }
    try {
      const res = await decisions.bulkDecide({ refs, status, ...(useSuggestion ? { useSuggestion: true } : {}) });
      setBulkMessage({ tone: "success", text: bulkOutcome(label, refs.length - res.skipped.length, res.skipped.length, kept, changed) });
    } catch (err) {
      if (err instanceof BatchWriteError && err.done.length > 0) {
        const remaining = err.remaining;
        const retry = () => {
          const { send, changed: moved } = unchangedSince(remaining, before, decisionsNow.current);
          void decideMany(label, status, useSuggestion, send, 0, moved.length);
        };
        setBulkMessage({
          tone: "danger",
          text: partialOutcome(label, "saved", err.done.length - err.skipped.length, remaining.length, err.message),
          retry: { label: `Retry the ${plural(remaining.length, "remaining item")}`, run: retry },
        });
      } else {
        setBulkMessage({ tone: "danger", text: `${label} did not complete: ${errorMessage(err)}` });
      }
    } finally {
      finishBulk();
    }
  };
  const clearMany = async (refs: string[], changed = 0) => {
    const label = "Clear decisions";
    setBulkMessage(null);
    const before = stampsOf(refs, decisionsNow.current);
    const moved = changed ? ` ${changedText(changed)}` : "";
    if (refs.length === 0) {
      setBulkMessage({ tone: "success", text: `${label}: nothing left to do.${moved}` });
      finishBulk();
      return;
    }
    try {
      await decisions.clearDecisions(refs);
      setBulkMessage({ tone: "success", text: `Decisions cleared on ${plural(refs.length, "item")}. They have no decision now.${moved}` });
    } catch (err) {
      if (err instanceof BatchWriteError && err.done.length > 0) {
        const remaining = err.remaining;
        const retry = () => {
          const { send, changed: since } = unchangedSince(remaining, before, decisionsNow.current);
          void clearMany(send, since.length);
        };
        setBulkMessage({
          tone: "danger",
          text: partialOutcome(label, "cleared", err.done.length, remaining.length, err.message),
          retry: { label: `Retry the ${plural(remaining.length, "remaining item")}`, run: retry },
        });
      } else {
        setBulkMessage({ tone: "danger", text: `${label} did not complete: ${errorMessage(err)}` });
      }
    } finally {
      finishBulk();
    }
  };

  // Bulk acts on checked items the filters show, and by default only on those with no decision yet (B1, S4).
  const { targets, replacing, kept: keptRefs } = bulkTargets(plan, approved, decisions.byRef);
  const kept = keptRefs.length;
  const unopened = targets.filter((r) => !opened.has(r)).length;
  const bulkOff = !targets.length || !decisionsReady || decisions.writing;
  const decideBulk = (label: string, status: ReviewDecisionStatus, useSuggestion = false) =>
    void decideMany(label, status, useSuggestion, targets, kept);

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
                    // after it so the selected segment shows focus too.
                    "rounded px-2 py-1 text-xs font-medium focus-visible:ring-2 focus-visible:ring-ph-navy focus-visible:ring-offset-2",
                    ws.filter.kind === k ? "bg-white text-ph-navy shadow-sm ring-1 ring-neutral-200" : "text-neutral-700 hover:bg-white",
                  )}
                >
                  {k === "all" ? `All ${items.length}` : k === "row" ? `Rows ${counts.row}` : `Links ${counts.link}`}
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
              <div className="col-span-2 space-y-1">
                <Label htmlFor="queue-reason" className="text-xs text-neutral-500">Why under review</Label>
                <Select value={ws.filter.reason} onValueChange={(v) => setFilter({ reason: v })}>
                  <SelectTrigger id="queue-reason" aria-label="Filter by why under review" className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Any reason</SelectItem>
                    {reasons.map((r) => (
                      <SelectItem key={r} value={r}>{reasonText(r)}</SelectItem>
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
                {shown.length > TABLE_PAGE ? `Check all ${shown.length.toLocaleString()} matching (all pages)` : "Check all shown"}
              </label>
              <span data-testid="queue-count">
                {shown.length} of {items.length} shown
                {isFiltered(ws.filter) && (
                  <Button variant="link" className="ml-2 text-xs" onClick={() => patch({ filter: DEFAULT_FILTER, queueOffset: 0 })}>
                    Show all
                  </Button>
                )}
              </span>
            </div>

            {ws.checked.length > 0 && (
              <div className="space-y-2 rounded border border-ph-navy/30 bg-neutral-100 p-3" data-testid="bulk-bar">
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium text-neutral-900" data-testid="bulk-count">
                  <ListChecks aria-hidden className="h-4 w-4 text-ph-navy" />
                  {plural(ws.checked.length, "item")} checked
                  {plan.hidden.length > 0 && <span className="font-normal text-neutral-700">, {plan.hidden.length} hidden by filters</span>}
                  {decisions.writing && <Loader2 aria-label="Saving" className="h-4 w-4 animate-spin text-neutral-500 motion-reduce:animate-none" />}
                </p>
                {plan.hidden.length > 0 && (
                  <p className="text-xs text-neutral-700">
                    Bulk actions act only on the checked items shown.{" "}
                    <Button
                      variant="link"
                      className="h-auto p-0 text-xs"
                      onClick={() => patch((s) => ({ checked: s.checked.filter((r) => !plan.hidden.includes(r)) }))}
                    >
                      Uncheck the {plural(plan.hidden.length, "hidden item")}
                    </Button>
                  </p>
                )}

                {plan.decided.length > 0 && (
                  <div className="space-y-1 text-xs text-neutral-700" data-testid="bulk-decided">
                    {replacing.length > 0 && (
                      <p>
                        The next bulk action replaces the decision on the {plural(replacing.length, "item")} already decided.{" "}
                        <Button variant="link" className="h-auto p-0 text-xs" onClick={() => setApproved({})}>
                          Keep their decisions
                        </Button>
                      </p>
                    )}
                    {kept > 0 &&
                      (confirm === "include" ? (
                        <div className="space-y-2 rounded border border-warning-border bg-warning-bg p-2">
                          <p className="text-neutral-900">
                            {plural(kept, "item")} already decided: {kept === 1 ? "its" : "their"} decision will be replaced by the next bulk action.
                            Notes are kept.
                          </p>
                          <div className="flex flex-wrap gap-2">
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => {
                                // Approve exactly these items in their present state.
                                setApproved((a) => ({ ...a, ...stampsOf(keptRefs, decisions.byRef) }));
                                setConfirm(null);
                              }}
                            >
                              Include the {plural(kept, "decided item")}
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => setConfirm(null)}>
                              Cancel
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <p>
                          {kept} of the checked items shown already {kept === 1 ? "has a decision; it is" : "have a decision; they are"} kept.{" "}
                          <Button variant="link" className="h-auto p-0 text-xs" onClick={() => setConfirm("include")}>
                            Replace {kept === 1 ? "it" : "them"} too
                          </Button>
                        </p>
                      ))}
                  </div>
                )}

                <p className="text-xs text-neutral-700" data-testid="bulk-caution">
                  Suggestions can be wrong: check the evidence first.{" "}
                  {targets.length === 0
                    ? "No checked item shown is left to decide."
                    : unopened === 0
                      ? "You have opened every item this would decide."
                      : `You have not opened ${unopened} of the ${plural(targets.length, "item")} this would decide.`}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" disabled={bulkOff} onClick={() => decideBulk("Settled with the assistant's suggestion", "settled", true)}>
                    Settle checked items with their suggestions
                  </Button>
                  <Button size="sm" variant="secondary" disabled={bulkOff} onClick={() => decideBulk("Sent to an expert", "send_to_expert")}>
                    Send checked items to an expert
                  </Button>
                  <Button size="sm" variant="secondary" disabled={bulkOff} onClick={() => decideBulk("Left", "left")}>
                    Leave checked items
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!plan.decided.length || !decisionsReady || decisions.writing}
                    onClick={() => setConfirm("clear")}
                  >
                    Clear decisions on checked items
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={assistant.active || !plan.visible.length || plan.visible.length > maxItems}
                    title={plan.visible.length > maxItems ? `One run lists at most ${maxItems} items` : undefined}
                    onClick={() => {
                      patch({ scope: "checked" });
                      goTo(hasKey ? "run" : "connect");
                    }}
                  >
                    Ask the assistant about checked items
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => patch({ checked: [] })}>
                    Uncheck all
                  </Button>
                </div>
                {confirm === "clear" && (
                  <div className="space-y-2 rounded border border-warning-border bg-warning-bg p-2 text-xs" data-testid="bulk-clear-confirm">
                    <p className="text-neutral-900">
                      Clear the {plural(plan.decided.length, "decision")} on the checked items shown? Each answer and note is removed.
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="secondary" disabled={decisions.writing} onClick={() => void clearMany(plan.decided)}>
                        Clear {plural(plan.decided.length, "decision")}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setConfirm(null)}>
                        Cancel
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}
            {bulkMessage && (
              <div role="status" className="space-y-1" data-testid="bulk-message">
                <p className={cn("text-sm", bulkMessage.tone === "danger" ? "text-danger" : "text-success")}>{bulkMessage.text}</p>
                {bulkMessage.retry && (
                  <Button size="sm" variant="secondary" disabled={decisions.writing} onClick={bulkMessage.retry.run}>
                    {bulkMessage.retry.label}
                  </Button>
                )}
              </div>
            )}

            {shown.length === 0 ? (
              <EmptyState compact title="No item matches" description="Change the filters or the search to see more items." />
            ) : (
              <>
                <ul ref={listRef} aria-label="Review items" className="scroll-visible max-h-[34rem] divide-y divide-neutral-100 rounded border border-neutral-200" data-testid="review-queue">
                  {page.map((it) => {
                    const s = suggestions.byRef.get(it.ref);
                    const d = decisions.byRef.get(it.ref);
                    const isOpen = it.ref === ws.openRef;
                    const isChecked = checked.has(it.ref);
                    const pos = position.get(it.ref) ?? 0;
                    return (
                      <li key={it.ref} className={cn("flex items-stretch", isOpen ? "bg-neutral-100" : "bg-white")} data-testid="queue-item">
                        <span className={cn("w-1 shrink-0", isOpen ? "bg-ph-navy" : "bg-transparent")} aria-hidden />
                        <label className="flex items-center px-2">
                          {/* Out of the Tab order: Space on the row checks it, so the list is one Tab stop. */}
                          <input
                            type="checkbox"
                            tabIndex={-1}
                            aria-label={`Check item ${pos}, ${it.label}`}
                            checked={isChecked}
                            onChange={() => toggle(it.ref)}
                            className="accent-ph-navy"
                          />
                        </label>
                        <button
                          type="button"
                          data-ref={it.ref}
                          tabIndex={it.ref === tabStop ? 0 : -1}
                          aria-current={isOpen ? "true" : undefined}
                          aria-label={`Item ${pos}: ${it.kind === "link" ? "link" : "row"} ${it.label}. ${s ? `Assistant suggests ${answerText(s.choice)}` : "No suggestion"}. ${d ? DECISION_STATUS_LABEL[d.status] : "No decision"}.${isChecked ? " Checked." : ""}`}
                          onClick={() => openItem(it.ref)}
                          onKeyDown={(e) => onRowKey(e, it.ref)}
                          onKeyUp={(e) => {
                            if (e.key === " ") e.preventDefault();
                          }}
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
                {shown.length > TABLE_PAGE && (
                  <Pager offset={pageStart} pageSize={TABLE_PAGE} total={shown.length} onOffset={(n) => patch({ queueOffset: n })} noun="review items" />
                )}
              </>
            )}
            <p className="text-xs text-neutral-500">
              The list is one Tab stop: up and down arrows move through it, Space checks an item, Enter opens it to decide. Items are in the
              run's impact order.
            </p>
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
                    <Button onClick={() => openItem(shown[0].ref, "detail")}>Open the first item</Button>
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
              noteDraft={ws.notes[open.ref]}
              setNoteDraft={(text, ifStill) =>
                patch((s) => {
                  // With ifStill, drop the draft only if it is still the text that was saved: text typed after the
                  // save started is kept.
                  if (ifStill && s.notes[open.ref] !== ifStill.draft) return {};
                  const notes = { ...s.notes };
                  if (text === undefined) delete notes[open.ref];
                  else notes[open.ref] = text;
                  return { notes };
                })
              }
              prev={neighbour(shown, open.ref, -1, items)}
              next={neighbour(shown, open.ref, 1, items)}
              onOpen={(ref) => openItem(ref, "detail")}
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
