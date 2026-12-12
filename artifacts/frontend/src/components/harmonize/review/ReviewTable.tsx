// The review table: every review item of the run in one dense, sortable, filterable table. Progress bars on top
// (decisions, suggestions), then filters and the download, then the bulk bar acting on the checked rows, then the
// table. A row opens in place (Enter, or a click) to show its evidence and decide it alone.

import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronLeft } from "lucide-react";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronDown, ChevronRight, Download, Loader2, MessageSquareText, Search, X } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useEnv } from "@/contexts/env-context";
import type { useReviewDecisions, useReviewSuggestions } from "@/hooks/use-review";
import { fetchExport, saveFile } from "@/lib/harmonize-export";
import { EXPORT_FORMATS, errorMessage, plural, type ExportFormat } from "@/lib/harmonize";
import { answerText, LINK_ANSWERS, LINK_ANSWER_LABEL, NONE_ANSWER } from "@/lib/review-decisions";
import { cn } from "@/lib/utils";
import { EmptyState, ErrorPanel, Mono, Untrusted } from "../common";
import { FIELD_SELECT } from "./AssistantReview";
import { ItemDetail } from "./ItemDetail";
import { useJobMemory } from "./job-memory";
import {
  bulkActionWords,
  DEFAULT_VIEW,
  isDefaultFilter,
  pct,
  planBulk,
  reasonOptions,
  reasonWords,
  tally,
  whoWords,
  type BulkAction,
  type DecisionFilter,
  type LiveState,
  type Row,
  type SortKey,
  type TableView,
} from "./table-model";

type Decisions = ReturnType<typeof useReviewDecisions>;
type Suggestions = ReturnType<typeof useReviewSuggestions>;

export function ReviewTable({
  jobId,
  rows,
  shown,
  view,
  setView,
  checked,
  setChecked,
  live,
  assistantActive,
  suggestions,
  decisions,
}: {
  jobId: string;
  rows: Row[];
  shown: Row[];
  view: TableView;
  setView: (v: TableView | ((p: TableView) => TableView)) => void;
  checked: string[];
  setChecked: (v: string[] | ((p: string[]) => string[])) => void;
  live: Map<string, LiveState>;
  assistantActive: boolean;
  suggestions: Suggestions;
  decisions: Decisions;
}) {
  const [openRef, setOpenRef] = useJobMemory<string | null>(jobId, "open", null);
  const checkedSet = useMemo(() => new Set(checked), [checked]);
  const counts = useMemo(() => tally(rows), [rows]);
  const patch = (p: Partial<TableView>) => setView((v) => ({ ...v, ...p }));
  const openRow = openRef ? rows.find((r) => r.item.ref === openRef) ?? null : null;

  if (rows.length === 0) {
    return (
      <section className="rounded border border-neutral-200 bg-white">
        <EmptyState title="No review items" description="The run settled everything it could check: there is nothing to review." />
      </section>
    );
  }

  return (
    <section aria-labelledby="review-table-title" className="rounded border border-neutral-200 bg-white" data-testid="review-table-panel">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-neutral-200 px-5 py-3">
        <div className="min-w-[18rem] flex-1">
          <h2 id="review-table-title" className="text-base font-semibold text-neutral-900">
            Review items
          </h2>
          <p className="mt-0.5 text-sm text-neutral-500">
            What the run could not settle: weak rows, and links that may join different things. A separate list from Flag items. BioMapper's choice is
            the engine's, a suggestion is the assistant's, a decision is yours.
          </p>
        </div>
        <DownloadButtons jobId={jobId} />
      </div>

      <div className="space-y-3 px-5 py-4">
        <ProgressStrip counts={counts} view={view} onDecisionFilter={(d) => patch({ decision: view.decision === d ? "all" : d })} suggestionsLoaded={suggestions.isSuccess} decisionsLoaded={decisions.isSuccess} />
        {decisions.isError && <ErrorPanel title="Your decisions did not load" message={errorMessage(decisions.error)} onRetry={() => decisions.refetch()} />}
        {suggestions.isError && <ErrorPanel title="The assistant's suggestions did not load" message={errorMessage(suggestions.error)} onRetry={() => suggestions.refetch()} />}
        <FilterBar rows={rows} shown={shown} view={view} patch={patch} reset={() => setView({ ...DEFAULT_VIEW, sortKey: view.sortKey, sortDir: view.sortDir })} />
        <BulkBar rows={rows} shown={shown} checked={checked} setChecked={setChecked} decisions={decisions} />
        <Table
          shown={shown}
          view={view}
          setSort={(key) => patch(view.sortKey === key ? { sortDir: view.sortDir === "asc" ? "desc" : "asc" } : { sortKey: key, sortDir: "asc" })}
          checkedSet={checkedSet}
          setChecked={setChecked}
          openRef={openRef}
          setOpenRef={setOpenRef}
          live={live}
          assistantActive={assistantActive}
          suggestionsState={suggestions.isSuccess ? "ok" : suggestions.isError ? "error" : "loading"}
          decisionsState={decisions.isSuccess ? "ok" : decisions.isError ? "error" : "loading"}
          clearFilters={() => setView({ ...DEFAULT_VIEW, sortKey: view.sortKey, sortDir: view.sortDir })}
        />
        {openRow && (
          <DetailPane
            row={openRow}
            shown={shown}
            onOpen={setOpenRef}
            onClose={() => setOpenRef(null)}
          >
            <ItemDetail key={openRow.item.ref} jobId={jobId} row={openRow} decisions={decisions} />
          </DetailPane>
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Progress: decisions and suggestions
// ---------------------------------------------------------------------------

function ProgressStrip({
  counts,
  view,
  onDecisionFilter,
  suggestionsLoaded,
  decisionsLoaded,
}: {
  counts: ReturnType<typeof tally>;
  view: TableView;
  onDecisionFilter: (d: DecisionFilter) => void;
  suggestionsLoaded: boolean;
  decisionsLoaded: boolean;
}) {
  const segs: { key: DecisionFilter; label: string; n: number; cls: string; dot: string }[] = [
    { key: "settled", label: "Settled", n: counts.settled, cls: "bg-ph-navy", dot: "bg-ph-navy" },
    { key: "send_to_expert", label: "Sent to an expert", n: counts.sendToExpert, cls: "bg-ph-teal", dot: "bg-ph-teal" },
    { key: "left", label: "Left", n: counts.left, cls: "bg-neutral-400", dot: "bg-neutral-400" },
    { key: "none", label: "No decision", n: counts.undecided, cls: "bg-neutral-100", dot: "bg-neutral-100 border border-neutral-300" },
  ];
  const decided = counts.total - counts.undecided;
  return (
    <div className="grid gap-3 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]" data-testid="review-progress">
      <div className="rounded border border-neutral-200 px-4 py-2.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="text-sm font-medium text-neutral-900" aria-live="polite" data-testid="decision-counts">
            {decisionsLoaded ? (
              <>
                <span data-testid="undecided-count">{plural(counts.undecided, "item")} with no decision</span>
                <span className="font-normal text-neutral-500">
                  {" "}
                  · {decided} of {counts.total} decided
                </span>
              </>
            ) : (
              "Loading your decisions"
            )}
          </p>
          {decisionsLoaded && counts.settled > 0 && (
            <p className="text-xs text-neutral-500" data-testid="agreement">
              Of {counts.settled} settled: {counts.agrees} took the assistant's suggestion, {counts.differs} differ from it
              {counts.settled - counts.agrees - counts.differs > 0 ? `, ${counts.settled - counts.agrees - counts.differs} had none` : ""}.
            </p>
          )}
        </div>
        <div
          className="mt-2 flex h-3 w-full overflow-hidden rounded-full border border-neutral-200 bg-neutral-100"
          role="img"
          aria-label={`Decisions: ${segs.map((s) => `${s.label} ${s.n}`).join(", ")}`}
        >
          {decisionsLoaded &&
            segs
              .filter((s) => s.n > 0 && s.key !== "none")
              .map((s) => <div key={s.key} className={cn("h-full transition-[width] duration-300", s.cls)} style={{ width: `${pct(s.n, counts.total)}%` }} />)}
        </div>
        <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Show only items with this decision">
          {segs.map((s) => (
            <button
              key={s.key}
              type="button"
              aria-pressed={view.decision === s.key}
              onClick={() => onDecisionFilter(s.key)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-xs tabular-nums transition-colors",
                view.decision === s.key ? "border-ph-navy bg-ph-navy/5 text-ph-navy" : "border-neutral-200 text-neutral-700 hover:bg-neutral-50",
              )}
            >
              <span aria-hidden className={cn("h-2 w-2 rounded-full", s.dot)} />
              {s.label} <span className="font-medium">{decisionsLoaded ? s.n : "…"}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="rounded border border-neutral-200 px-4 py-2.5">
        <p className="text-sm font-medium text-neutral-900" data-testid="suggestion-counts">
          {suggestionsLoaded ? `${counts.suggested} of ${counts.total} have a suggestion` : "Loading suggestions"}
        </p>
        <div
          className="mt-2 h-3 w-full overflow-hidden rounded-full border border-info-border bg-neutral-100"
          role="img"
          aria-label={`Suggestions: ${counts.suggested} of ${counts.total} items`}
        >
          <div className="h-full bg-info transition-[width] duration-300" style={{ width: `${suggestionsLoaded ? pct(counts.suggested, counts.total) : 0}%` }} />
        </div>
        <p className="mt-2 text-xs text-neutral-500">{counts.total - counts.suggested} without one. The assistant suggests; it never decides.</p>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Filters and download
// ---------------------------------------------------------------------------

function FilterBar({ rows, shown, view, patch, reset }: { rows: Row[]; shown: Row[]; view: TableView; patch: (p: Partial<TableView>) => void; reset: () => void }) {
  const reasons = useMemo(() => reasonOptions(rows.map((r) => r.item)), [rows]);
  const nRows = rows.filter((r) => r.item.kind === "row").length;
  const nLinks = rows.length - nRows;
  return (
    <div className="flex flex-wrap items-end gap-x-3 gap-y-2" data-testid="filter-bar">
      <div className="flex flex-col gap-1">
        <Label htmlFor="rt-search">Search</Label>
        <div className="relative">
          <Search aria-hidden size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-neutral-400" />
          <Input id="rt-search" className="w-56 pl-8" value={view.search} onChange={(e) => patch({ search: e.target.value })} placeholder="Name, identifier, reason, note" />
        </div>
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor="rt-kind">Kind</Label>
        <select id="rt-kind" className={FIELD_SELECT} value={view.kind} onChange={(e) => patch({ kind: e.target.value as TableView["kind"] })}>
          <option value="all">Rows and links ({rows.length})</option>
          <option value="row">Rows ({nRows})</option>
          <option value="link">Links ({nLinks})</option>
        </select>
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor="rt-suggestion">Assistant</Label>
        <select id="rt-suggestion" className={FIELD_SELECT} value={view.suggestion} onChange={(e) => patch({ suggestion: e.target.value as TableView["suggestion"] })}>
          <option value="all">Any</option>
          <option value="has">Has a suggestion</option>
          <option value="none">No suggestion yet</option>
          <option value="this_run">Suggested in this run</option>
        </select>
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor="rt-decision">Your decision</Label>
        <select id="rt-decision" className={FIELD_SELECT} value={view.decision} onChange={(e) => patch({ decision: e.target.value as DecisionFilter })}>
          <option value="all">Any</option>
          <option value="none">No decision</option>
          <option value="decided">Any decision</option>
          <option value="settled">Settled</option>
          <option value="agrees">Settled, took the suggestion</option>
          <option value="differs">Settled, differs from the suggestion</option>
          <option value="send_to_expert">Sent to an expert</option>
          <option value="left">Left</option>
        </select>
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor="rt-reason">Why under review</Label>
        <select id="rt-reason" className={FIELD_SELECT} value={view.reason} onChange={(e) => patch({ reason: e.target.value })}>
          <option value="all">Any reason</option>
          {reasons.map((r) => (
            <option key={r} value={r}>
              {reasonWords(r)}
            </option>
          ))}
        </select>
      </div>
      <p className="pb-2 text-sm text-neutral-700" aria-live="polite" data-testid="shown-count">
        Showing {shown.length} of {rows.length}
      </p>
      {!isDefaultFilter(view) && (
        <Button variant="ghost" size="sm" className="mb-0.5" onClick={reset}>
          <X aria-hidden /> Clear filters
        </Button>
      )}
    </div>
  );
}

const FORMAT_LABEL: Record<ExportFormat, string> = { csv: "CSV", tsv: "TSV", json: "JSON" };

function DownloadButtons({ jobId }: { jobId: string }) {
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
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-1.5" role="group" aria-label="Download the review-items table">
        <span className="mr-1 text-xs text-neutral-500">Download table</span>
        {EXPORT_FORMATS.map((f) => (
          <Button key={f} size="sm" variant="secondary" disabled={busy !== null} onClick={() => void download(f)} aria-label={`Download the review-items table as ${FORMAT_LABEL[f]}`}>
            {busy === f ? <Loader2 aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Download aria-hidden />}
            {FORMAT_LABEL[f]}
          </Button>
        ))}
      </div>
      {error && (
        <p role="alert" className="max-w-sm text-right text-xs text-danger [overflow-wrap:anywhere]">
          {error}
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Bulk actions on the checked rows
// ---------------------------------------------------------------------------

function BulkBar({
  rows,
  shown,
  checked,
  setChecked,
  decisions,
}: {
  rows: Row[];
  shown: Row[];
  checked: string[];
  setChecked: (v: string[] | ((p: string[]) => string[])) => void;
  decisions: Decisions;
}) {
  const [note, setNote] = useState("");
  const [result, setResult] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [working, setWorking] = useState(false);
  const checkedSet = new Set(checked);
  const chosen = rows.filter((r) => checkedSet.has(r.item.ref));
  const hidden = chosen.length - shown.filter((r) => checkedSet.has(r.item.ref)).length;
  const links = chosen.filter((r) => r.item.kind === "link").length;
  const rowItems = chosen.length - links;
  const withSuggestion = chosen.filter((r) => r.suggestion).length;
  const withNote = chosen.filter((r) => r.decision?.note).length;
  const disabled = chosen.length === 0 || !decisions.isSuccess || working || decisions.writing;

  const run = async (action: BulkAction) => {
    const plan = planBulk(action, chosen, note);
    setResult(null);
    if (plan.bulkRefs.length === 0 && plan.singles.length === 0) {
      setResult({ tone: "error", text: `Nothing to do: none of the checked items is a ${action.type === "answer" ? action.kind : "match"}.` });
      return;
    }
    setWorking(true);
    let done = 0;
    let skipped = 0;
    try {
      if (plan.bulkRefs.length) {
        const res = await decisions.bulkDecide({
          refs: plan.bulkRefs,
          status: plan.status,
          answer: plan.useSuggestion ? null : plan.answer,
          useSuggestion: plan.useSuggestion,
          note: plan.note,
        });
        done += res.decisions.length;
        skipped += res.skipped.length;
      }
      for (const s of plan.singles) {
        await decisions.setDecision(s.ref, { status: plan.status, answer: plan.status === "settled" ? s.answer : null, note: s.note });
        done += 1;
      }
      const parts = [`${bulkActionWords(action)}: ${plural(done, "item")}`];
      if (skipped) parts.push(`${plural(skipped, "item")} had no suggestion and ${skipped === 1 ? "was" : "were"} skipped`);
      if (plan.skippedOtherKind) parts.push(`${plural(plan.skippedOtherKind, action.type === "answer" && action.kind === "link" ? "row" : "link")} skipped (that answer is for ${action.type === "answer" ? `${action.kind}s` : "other items"} only)`);
      setResult({ tone: "ok", text: `${parts.join("; ")}.` });
    } catch (err) {
      setResult({ tone: "error", text: `${done ? `${plural(done, "item")} done, then it failed: ` : "It failed: "}${errorMessage(err)}` });
    } finally {
      setWorking(false);
    }
  };

  const clear = async () => {
    setConfirmClear(false);
    setResult(null);
    setWorking(true);
    try {
      await decisions.clearDecisions(chosen.map((r) => r.item.ref));
      setResult({ tone: "ok", text: `Cleared the decisions on ${plural(chosen.length, "item")}.` });
    } catch (err) {
      setResult({ tone: "error", text: `Clearing failed: ${errorMessage(err)}` });
    } finally {
      setWorking(false);
    }
  };

  return (
    <div
      className={cn("rounded border px-3 py-2", chosen.length ? "border-ph-navy/40 bg-ph-navy/5" : "border-neutral-200 bg-neutral-50")}
      data-testid="bulk-bar"
      role="region"
      aria-label="Decide the checked items together"
    >
      <div className="flex flex-wrap items-center gap-2">
        <p className="mr-1 text-sm font-medium text-neutral-900" data-testid="checked-count">
          {chosen.length ? `${plural(chosen.length, "item")} checked` : "No item checked"}
          {hidden > 0 && <span className="font-normal text-neutral-500"> ({hidden} hidden by the filter)</span>}
        </p>
        <Button size="sm" variant="ghost" disabled={shown.length === 0} onClick={() => setChecked((prev) => [...new Set([...prev, ...shown.map((r) => r.item.ref)])])}>
          Check all {shown.length} shown
        </Button>
        <Button size="sm" variant="ghost" disabled={chosen.length === 0} onClick={() => setChecked([])}>
          Uncheck all
        </Button>
        <span aria-hidden className="mx-1 h-5 w-px bg-neutral-300" />
        <Button size="sm" disabled={disabled} onClick={() => void run({ type: "suggestion" })} title={chosen.length ? `${withSuggestion} of ${chosen.length} have a suggestion` : undefined}>
          Settle with the assistant's suggestion{chosen.length ? ` (${withSuggestion})` : ""}
        </Button>
        <Button size="sm" variant="secondary" disabled={disabled} onClick={() => void run({ type: "status", status: "send_to_expert" })}>
          Send to an expert
        </Button>
        <Button size="sm" variant="secondary" disabled={disabled} onClick={() => void run({ type: "status", status: "left" })}>
          Leave
        </Button>
        <Button size="sm" variant="ghost" disabled={disabled} onClick={() => setConfirmClear(true)}>
          Clear decisions
        </Button>
        {working && <Loader2 aria-label="Saving" className="animate-spin text-neutral-500 motion-reduce:animate-none" size={16} />}
      </div>
      {chosen.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {links > 0 && (
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={`Settle the ${links} checked links as`}>
              <span className="text-xs text-neutral-700">Settle the {plural(links, "checked link")} as:</span>
              {LINK_ANSWERS.map((a) => (
                <Button key={a} size="sm" variant="secondary" disabled={disabled} onClick={() => void run({ type: "answer", kind: "link", answer: a })}>
                  {LINK_ANSWER_LABEL[a]}
                </Button>
              ))}
            </div>
          )}
          {rowItems > 0 && (
            <Button size="sm" variant="secondary" disabled={disabled} onClick={() => void run({ type: "answer", kind: "row", answer: NONE_ANSWER })}>
              Settle the {plural(rowItems, "checked row")} as none of the candidates
            </Button>
          )}
          <div className="flex items-center gap-1.5">
            <Label htmlFor="bulk-note" className="text-xs">
              Note for these decisions
            </Label>
            <Input id="bulk-note" className="h-8 w-64 text-xs" maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" />
          </div>
          {withNote > 0 && !note.trim() && <span className="text-xs text-neutral-500">{plural(withNote, "checked item")} keep{withNote === 1 ? "s" : ""} its own note.</span>}
        </div>
      )}
      {result && (
        <p role={result.tone === "error" ? "alert" : "status"} className={cn("mt-2 text-sm [overflow-wrap:anywhere]", result.tone === "error" ? "text-danger" : "text-neutral-700")} data-testid="bulk-result">
          {result.text}
        </p>
      )}
      <AlertDialog open={confirmClear} onOpenChange={setConfirmClear}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Clear the decisions on {plural(chosen.length, "checked item")}?</AlertDialogTitle>
            <AlertDialogDescription>
              Their status, answer and note are removed and the items read as having no decision. Suggestions and flags stay as they are.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep them</AlertDialogCancel>
            <AlertDialogAction onClick={() => void clear()}>Clear decisions</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The table
// ---------------------------------------------------------------------------

const COLS: { key: SortKey | null; label: string; className?: string }[] = [
  { key: "impact", label: "#", className: "w-10" },
  { key: "label", label: "Item" },
  { key: null, label: "BioMapper's choice" },
  { key: "suggestion", label: "Assistant's suggestion" },
  { key: null, label: "Assistant's reason" },
  { key: "decision", label: "Your decision" },
];

function Table({
  shown,
  view,
  setSort,
  checkedSet,
  setChecked,
  openRef,
  setOpenRef,
  live,
  assistantActive,
  suggestionsState,
  decisionsState,
  clearFilters,
}: {
  shown: Row[];
  view: TableView;
  setSort: (k: SortKey) => void;
  checkedSet: Set<string>;
  setChecked: (v: string[] | ((p: string[]) => string[])) => void;
  openRef: string | null;
  setOpenRef: (r: string | null) => void;
  live: Map<string, LiveState>;
  assistantActive: boolean;
  suggestionsState: "ok" | "error" | "loading";
  decisionsState: "ok" | "error" | "loading";
  clearFilters: () => void;
}) {
  const allShownChecked = shown.length > 0 && shown.every((r) => checkedSet.has(r.item.ref));
  const someShownChecked = shown.some((r) => checkedSet.has(r.item.ref));
  const headerBox = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (headerBox.current) headerBox.current.indeterminate = someShownChecked && !allShownChecked;
  }, [someShownChecked, allShownChecked]);
  const bodyRef = useRef<HTMLTableSectionElement>(null);

  const toggle = (ref: string) => setChecked((prev) => (prev.includes(ref) ? prev.filter((r) => r !== ref) : [...prev, ref]));
  const toggleShown = () => {
    const refs = shown.map((r) => r.item.ref);
    setChecked((prev) => (allShownChecked ? prev.filter((r) => !refs.includes(r)) : [...new Set([...prev, ...refs])]));
  };
  // Arrow keys move between rows' open buttons; Home and End jump to the first and last.
  const onNavKey = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const buttons = Array.from(bodyRef.current?.querySelectorAll<HTMLButtonElement>("button[data-row-nav]") ?? []);
    let next = -1;
    if (e.key === "ArrowDown") next = Math.min(buttons.length - 1, index + 1);
    else if (e.key === "ArrowUp") next = Math.max(0, index - 1);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = buttons.length - 1;
    if (next >= 0) {
      e.preventDefault();
      buttons[next]?.focus();
    }
  };

  return (
    <div className={cn("scroll-visible rounded border border-neutral-200", openRef ? "max-h-[min(42vh,26rem)]" : "max-h-[min(70vh,44rem)]")} data-testid="review-table-scroll">
      <table className="w-full min-w-[54rem] text-sm" data-testid="review-table">
        <caption className="sr-only">
          Review items with BioMapper's choice, the assistant's suggestion and your decision. Sorted by {view.sortKey}, {view.sortDir === "asc" ? "ascending" : "descending"}.
        </caption>
        <thead className="sticky top-0 z-10 bg-neutral-50 shadow-[0_1px_0_var(--color-neutral-200)]">
          <tr>
            <th scope="col" className="w-9 px-2 py-2 text-left">
              <input
                ref={headerBox}
                type="checkbox"
                aria-label={allShownChecked ? "Uncheck every row shown" : "Check every row shown"}
                checked={allShownChecked}
                disabled={shown.length === 0}
                onChange={toggleShown}
                className="h-4 w-4 accent-ph-navy"
              />
            </th>
            <th scope="col" className="w-8 px-1 py-2">
              <span className="sr-only">Open</span>
            </th>
            {COLS.map((c) => {
              const active = c.key && view.sortKey === c.key;
              return (
                <th
                  key={c.label}
                  scope="col"
                  aria-sort={active ? (view.sortDir === "asc" ? "ascending" : "descending") : undefined}
                  className={cn("px-2 py-2 text-left align-bottom text-xs font-medium uppercase tracking-wider text-neutral-500", c.className)}
                >
                  {c.key ? (
                    <button type="button" className="inline-flex items-center gap-1 rounded text-left uppercase tracking-wider hover:text-neutral-900" onClick={() => setSort(c.key!)}>
                      {c.label}
                      {active ? view.sortDir === "asc" ? <ArrowUp aria-hidden size={12} /> : <ArrowDown aria-hidden size={12} /> : <ArrowUpDown aria-hidden size={12} className="opacity-40" />}
                      <span className="sr-only">, sort</span>
                    </button>
                  ) : (
                    c.label
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody ref={bodyRef}>
          {shown.length === 0 && (
            <tr>
              <td colSpan={COLS.length + 2}>
                <EmptyState compact title="No item matches the filters" action={<Button size="sm" variant="secondary" onClick={clearFilters}>Clear filters</Button>} />
              </td>
            </tr>
          )}
          {shown.map((row, index) => {
            const { item, suggestion, decision } = row;
            const isOpen = openRef === item.ref;
            const ls = live.get(item.ref);
            const isChecked = checkedSet.has(item.ref);
            return (
              <Fragment key={item.ref}>
                <tr
                  data-testid="review-row"
                  data-ref={item.ref}
                  className={cn(
                    "cursor-pointer border-b border-neutral-100 align-top transition-colors hover:bg-neutral-50",
                    isChecked && "bg-ph-navy/5",
                    isOpen && "bg-neutral-100 hover:bg-neutral-100",
                    ls === "working" && "bg-info-bg",
                  )}
                  onClick={(e) => {
                    if ((e.target as HTMLElement).closest("button, input, a, label, select")) return;
                    setOpenRef(isOpen ? null : item.ref);
                  }}
                >
                  <td className="px-2 py-2">
                    <input type="checkbox" aria-label={`Check ${item.label || item.ref}`} checked={isChecked} onChange={() => toggle(item.ref)} className="h-4 w-4 accent-ph-navy" />
                  </td>
                  <td className="px-1 py-1.5">
                    <button
                      type="button"
                      data-row-nav=""
                      aria-expanded={isOpen}
                      aria-controls={isOpen ? "review-item-detail" : undefined}
                      aria-label={`${isOpen ? "Close" : "Open"} ${item.label || item.ref}`}
                      onClick={() => setOpenRef(isOpen ? null : item.ref)}
                      onKeyDown={(e) => onNavKey(e, index)}
                      className="grid h-7 w-7 place-items-center rounded text-neutral-500 hover:bg-neutral-200 hover:text-neutral-900"
                    >
                      {isOpen ? <ChevronDown aria-hidden size={16} /> : <ChevronRight aria-hidden size={16} />}
                    </button>
                  </td>
                  <td className="px-2 py-2 tabular-nums text-neutral-500">{row.position}</td>
                  <td className="min-w-[10rem] max-w-[16rem] px-2 py-2">
                    <p className="font-medium text-neutral-900 [overflow-wrap:break-word]">
                      <Badge variant={item.kind === "link" ? "brand" : "neutral"} className="mr-1.5 px-1.5 py-0 align-[1px] text-[11px]">
                        {item.kind === "link" ? "Link" : "Row"}
                      </Badge>
                      <Untrusted value={item.label} />
                    </p>
                    <p className="text-xs text-neutral-500 [overflow-wrap:break-word]">
                      <span className="text-neutral-700">{item.reasons.length ? item.reasons.map(reasonWords).join(", ") : "Reason not given"}</span>
                      {item.cohorts.length > 0 && <> · {item.cohorts.join(", ")}</>}
                    </p>
                  </td>
                  <td className="max-w-[10rem] px-2 py-2">
                    <Mono className="[overflow-wrap:anywhere]">{item.kind === "link" ? (item.nodes.length ? item.nodes.join(" · ") : "None") : item.engineChoice || "None"}</Mono>
                  </td>
                  <td className="min-w-[9rem] max-w-[13rem] px-2 py-2" data-testid="suggestion-cell">
                    <SuggestionCell row={row} live={ls} assistantActive={assistantActive} state={suggestionsState} />
                  </td>
                  <td className="min-w-[11rem] max-w-[15rem] px-2 py-2 text-neutral-700">
                    {suggestion ? (
                      <p className="line-clamp-2 whitespace-pre-wrap [overflow-wrap:anywhere]" title={suggestion.reason}>
                        {suggestion.reason || "No reason was given."}
                      </p>
                    ) : (
                      <span className="text-neutral-400">None</span>
                    )}
                  </td>
                  <td className="min-w-[9rem] px-2 py-2" data-testid="decision-cell">
                    <DecisionCell decision={decision} state={decisionsState} />
                  </td>
                </tr>
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function SuggestionCell({ row, live, assistantActive, state }: { row: Row; live: LiveState | undefined; assistantActive: boolean; state: "ok" | "error" | "loading" }) {
  const s = row.suggestion;
  if (live === "working" && assistantActive) {
    return (
      <span className="inline-flex items-center gap-1.5 text-info">
        <Loader2 aria-hidden size={12} className="animate-spin motion-reduce:animate-none" /> Assistant is reading this
      </span>
    );
  }
  if (!s) {
    if (live === "queued" && assistantActive) return <span className="text-neutral-500">Queued for the assistant</span>;
    if (state !== "ok") return <span className="text-neutral-400">{state === "error" ? "Not loaded" : "Loading"}</span>;
    return <span className="text-neutral-400">No suggestion yet</span>;
  }
  return (
    <div className="space-y-0.5">
      <p className="flex flex-wrap items-center gap-1.5">
        <span className="font-medium text-info [overflow-wrap:anywhere]">{answerText(s.choice)}</span>
        {s.fromThisRun && (
          <Badge variant="info" className="px-1.5 py-0 text-[11px]">
            new
          </Badge>
        )}
      </p>
      <p className="text-xs text-neutral-500">Assistant · {whoWords(s)}</p>
    </div>
  );
}

function DecisionCell({ decision, state }: { decision: Row["decision"]; state: "ok" | "error" | "loading" }) {
  if (state !== "ok") return <span className="text-neutral-400">{state === "error" ? "Not loaded" : "Loading"}</span>;
  if (!decision) return <span className="text-neutral-400">No decision</span>;
  const label =
    decision.status === "settled" ? `Settled: ${answerText(decision.answer)}` : decision.status === "send_to_expert" ? "Sent to an expert" : "Left";
  return (
    <div className="space-y-0.5">
      <p className={cn("font-medium [overflow-wrap:anywhere]", decision.status === "settled" ? "text-ph-navy" : decision.status === "send_to_expert" ? "text-neutral-900" : "text-neutral-600")}>
        {label}
      </p>
      <p className="flex flex-wrap items-center gap-1.5 text-xs text-neutral-500">
        {decision.status === "settled" && decision.matchesSuggestion != null && (
          <span className={decision.matchesSuggestion ? "text-success" : "text-warning"}>{decision.matchesSuggestion ? "= suggestion" : "≠ suggestion"}</span>
        )}
        {decision.note && (
          <span className="inline-flex items-center gap-0.5" title={decision.note}>
            <MessageSquareText aria-hidden size={12} /> note
          </span>
        )}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The opened item, docked under the table
// ---------------------------------------------------------------------------

function DetailPane({ row, shown, onOpen, onClose, children }: { row: Row; shown: Row[]; onOpen: (ref: string) => void; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  const at = shown.findIndex((r) => r.item.ref === row.item.ref);
  const prev = at > 0 ? shown[at - 1] : null;
  const next = at >= 0 && at < shown.length - 1 ? shown[at + 1] : null;
  useEffect(() => {
    ref.current?.scrollIntoView?.({ block: "nearest" });
  }, [row.item.ref]);
  return (
    <section
      ref={ref}
      id="review-item-detail"
      aria-labelledby="review-item-detail-title"
      className="rounded border border-neutral-300 bg-white"
      data-testid="item-detail-pane"
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-200 px-3 py-2">
        <h3 id="review-item-detail-title" className="min-w-0 text-sm font-semibold text-neutral-900 [overflow-wrap:anywhere]">
          <span className="font-normal text-neutral-500">
            #{row.position} · {row.item.kind === "link" ? "Link" : "Row"}:{" "}
          </span>
          <Untrusted value={row.item.label} />
          {at < 0 && <span className="ml-2 text-xs font-normal text-neutral-500">(hidden by the filter)</span>}
        </h3>
        <div className="flex items-center gap-1.5">
          <Button size="sm" variant="secondary" disabled={!prev} onClick={() => prev && onOpen(prev.item.ref)}>
            <ChevronLeft aria-hidden /> Previous
          </Button>
          <Button size="sm" variant="secondary" disabled={!next} onClick={() => next && onOpen(next.item.ref)}>
            Next <ChevronRight aria-hidden />
          </Button>
          <Button size="sm" variant="ghost" onClick={onClose}>
            <X aria-hidden /> Close
          </Button>
        </div>
      </div>
      {children}
    </section>
  );
}
