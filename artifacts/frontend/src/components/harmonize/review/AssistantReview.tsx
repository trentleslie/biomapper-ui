// PLACEHOLDER Review-stage assistant view (design 8.6). Plain on purpose: it exercises every capability line of the
// review gate (docs/harmonization/review-gate-checklist.md) so the gate can be walked. Teams replace this file.
//
// Shared logic it uses and teams keep: useProviderKey (contexts/provider-key-context), useAssistantRun
// (hooks/use-assistant-run), the review hooks (hooks/use-review) and lib/review-decisions.
//
// Every piece of model output (reasons, assistant text, tool messages) and of cohort or knowledge-graph text is
// rendered as a plain text node: never HTML, Markdown or a link (M7). A suggestion is always labelled as the
// assistant's, never as BioMapper's resolution or the researcher's decision (M6).

import { useState, type ReactNode } from "react";
import { Link } from "wouter";
import { Download, Play, Square } from "lucide-react";
import type {
  AssistantProvider,
  AssistantRunRequest,
  AssistantStreamEvent,
  HarmonizeRunStatus,
  HarmonizeReviewItemSummary,
  ReviewDecision,
  ReviewSuggestion,
} from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Textarea } from "@/components/ui/textarea";
import { useProviderKey } from "@/contexts/provider-key-context";
import { useAssistantRun } from "@/hooks/use-assistant-run";
import {
  useAllReviewItems,
  useAssistantProviders,
  useReviewCandidates,
  useReviewDecisions,
  useReviewSuggestions,
} from "@/hooks/use-review";
import { errorMessage, formatWhen, plural } from "@/lib/harmonize";
import {
  DECISION_STATUS_LABEL,
  answerOptions,
  answerText,
  countByStatus,
  decisionMatchesText,
  suggestionAuthor,
  undecidedItems,
} from "@/lib/review-decisions";
import { EmptyState, ErrorPanel, LoadingBlock, Mono, Note, Panel, Untrusted } from "../common";
import { stageHref } from "../StageRail";

const SELECT = "h-9 rounded border border-neutral-300 bg-white px-2 text-sm text-neutral-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ph-navy";

type ScopeChoice = "all" | "row" | "link" | "unsuggested" | "selected";

export function AssistantReview({ run }: { run: HarmonizeRunStatus }) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [openRef, setOpenRef] = useState<string | null>(null);

  if (run.kind === "harmonize_results") {
    return (
      <EmptyState
        title="No review items"
        description="This run harmonized two finished mapping jobs, so there are no review items for the assistant."
      />
    );
  }
  return (
    <div className="space-y-6" data-testid="assistant-review">
      <KeyPanel />
      <RunPanel jobId={run.jobId} selected={selected} />
      <ItemsPanel jobId={run.jobId} selected={selected} setSelected={setSelected} openRef={openRef} setOpenRef={setOpenRef} />
      <p className="text-sm text-neutral-700">
        <Link href={stageHref(run.jobId, "export")} className="font-medium text-ph-navy underline-offset-2 hover:underline">
          <Download aria-hidden className="mr-1 inline" size={14} />
          Download the review-items table (CSV, TSV or JSON) in Export
        </Link>
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Provider, model and key
// ---------------------------------------------------------------------------

function useChosenProvider(): { list: AssistantProvider[]; provider: AssistantProvider | null; model: string | null; loading: boolean; error: unknown } {
  const q = useAssistantProviders();
  const keys = useProviderKey();
  const list = q.data?.providers ?? [];
  const provider = list.find((p) => p.id === keys.provider) ?? list[0] ?? null;
  const model = provider ? (provider.models.some((m) => m.id === keys.model) ? keys.model : provider.defaultModel) : null;
  return { list, provider, model, loading: q.isLoading, error: q.error };
}

function KeyPanel() {
  const keys = useProviderKey();
  const { list, provider, model, loading, error } = useChosenProvider();
  const [draft, setDraft] = useState("");
  const [replacing, setReplacing] = useState(false);
  // A typed key belongs to the provider it was typed for: when the provider changes, drop the draft and the
  // replace state so one provider's key is never saved under (and sent to) another.
  const providerId = provider?.id ?? null;
  const [draftFor, setDraftFor] = useState(providerId);
  if (draftFor !== providerId) {
    setDraftFor(providerId);
    setDraft("");
    setReplacing(false);
  }
  const has = provider ? keys.hasKey(provider.id) : false;

  const applyKey = () => {
    if (!provider || !draft.trim() || draftFor !== provider.id) return;
    keys.setKey(provider.id, draft);
    setDraft("");
    setReplacing(false);
  };

  return (
    <Panel id="assistant-key" title="Assistant: provider, model and key" description="Your key is kept in this tab's memory only. It is sent with each assistant run and is gone when you reload.">
      {loading ? (
        <LoadingBlock lines={2} label="Loading providers" />
      ) : error || !provider ? (
        <ErrorPanel title="The provider list did not load" message={errorMessage(error)} />
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-4">
            <div className="flex flex-col gap-1">
              <Label htmlFor="assistant-provider">Provider</Label>
              <select id="assistant-provider" className={SELECT} value={provider.id} onChange={(e) => keys.setProvider(e.target.value)}>
                {list.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="assistant-model">Model</Label>
              <select id="assistant-model" className={SELECT} value={model ?? ""} onChange={(e) => keys.setModel(e.target.value)}>
                {provider.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {!provider.needsKey ? (
            <p className="text-sm text-neutral-700" data-testid="key-state">This provider needs no key.</p>
          ) : has && !replacing ? (
            <div className="flex flex-wrap items-center gap-3">
              <p className="text-sm text-neutral-700" data-testid="key-state">
                A key for {provider.label} is set for this tab.
              </p>
              <Button variant="secondary" size="sm" onClick={() => setReplacing(true)}>
                Replace key
              </Button>
              <Button variant="secondary" size="sm" onClick={() => keys.clearKey(provider.id)}>
                Clear key
              </Button>
            </div>
          ) : (
            // Not a <form> and no submit: a password field in a submitted form makes browsers offer
            // to save the key (browser storage, must-not M1). Enter applies the key instead.
            <div className="flex flex-wrap items-end gap-3">
              <div className="space-y-1">
                <Label htmlFor="assistant-key-input">{has ? `New key for ${provider.label}` : `Key for ${provider.label}`}</Label>
                <Input
                  id="assistant-key-input"
                  type="password"
                  autoComplete="new-password"
                  data-1p-ignore=""
                  data-lpignore="true"
                  data-form-type="other"
                  spellCheck={false}
                  className="w-80 max-w-full"
                  placeholder={provider.keyHint}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      if (draft.trim()) applyKey();
                    }
                  }}
                />
              </div>
              <Button type="button" size="sm" disabled={!draft.trim()} onClick={applyKey}>
                Use this key
              </Button>
              {has && (
                <Button type="button" variant="secondary" size="sm" onClick={() => { setReplacing(false); setDraft(""); }}>
                  Keep the current key
                </Button>
              )}
              {!has && <p className="w-full text-xs text-neutral-500" data-testid="key-state">No key is set for {provider.label}.</p>}
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// The assistant run
// ---------------------------------------------------------------------------

const STATUS_TEXT: Record<string, string> = {
  idle: "Not started.",
  starting: "Starting",
  running: "Working",
  stopping: "Stopping",
  finished: "Finished.",
  stopped: "Stopped.",
  failed: "Ended with a problem.",
};

function eventLine(ev: AssistantStreamEvent, labels: Map<string, string>): string | null {
  const name = (ref: string) => labels.get(ref) ?? ref;
  switch (ev.event) {
    case "started":
      return `Started: ${plural(ev.data.listedCount, "item")} listed (${ev.data.provider}, ${ev.data.model}).`;
    case "tool_call":
      return `Tool ${ev.data.tool}${ev.data.refs.length ? ` on ${ev.data.refs.map(name).join(", ")}` : ""}: ${ev.data.outcome}${ev.data.message ? `. ${ev.data.message}` : ""}`;
    case "suggestion":
      return `Assistant suggested ${answerText(ev.data.choice)} for ${name(ev.data.ref)}. Reason: ${ev.data.reason}`;
    case "text":
      return `Assistant: ${ev.data.text}`;
    case "error":
      return `Error (${ev.data.kind}): ${ev.data.message}`;
    case "done":
      return `Done (${ev.data.reason}): ${ev.data.handled} handled, ${ev.data.notHandled} not handled, of ${ev.data.listed} listed.`;
    default:
      return null;
  }
}

function RunPanel({ jobId, selected }: { jobId: string; selected: Set<string> }) {
  const keys = useProviderKey();
  const providers = useAssistantProviders();
  const { provider, model } = useChosenProvider();
  const runState = useAssistantRun(jobId);
  const [scope, setScope] = useState<ScopeChoice>("all");
  const [message, setMessage] = useState("");
  const [continueConversation, setContinueConversation] = useState(false);
  const maxItems = providers.data?.maxItems ?? 50;
  const maxChars = providers.data?.maxMessageChars ?? 2000;
  const labels = new Map(runState.listed.map((i) => [i.ref, i.label]));

  const missingKey = !!provider?.needsKey && !keys.hasKey(provider.id);
  const selectedRefs = [...selected];
  const scopeBlocked = scope === "selected" && (selectedRefs.length === 0 || selectedRefs.length > maxItems);

  const start = () => {
    if (!provider) return;
    const request: AssistantRunRequest = {
      provider: provider.id,
      model,
      message: message.trim() || null,
      conversationId: continueConversation ? runState.conversationId : null,
      scope:
        scope === "row" || scope === "link"
          ? { kind: scope }
          : scope === "unsuggested"
            ? { unsuggestedOnly: true }
            : scope === "selected"
              ? { refs: selectedRefs }
              : {},
    };
    runState.start(request);
  };

  const pct = runState.progress && runState.progress.listed > 0 ? (100 * runState.progress.handled) / runState.progress.listed : 0;
  const scopes: { id: ScopeChoice; label: string }[] = [
    { id: "all", label: `All review items (the first ${maxItems} in impact order)` },
    { id: "row", label: "Rows only" },
    { id: "link", label: "Links only" },
    { id: "unsuggested", label: "Only items with no suggestion yet" },
    { id: "selected", label: `The items checked below (${selectedRefs.length})` },
  ];

  return (
    <Panel id="assistant-run" title="Run the assistant" description={`The assistant suggests an answer and a reason for each listed item. It never decides: you do. One run lists at most ${maxItems} items.`}>
      <div className="space-y-4">
        <fieldset className="space-y-1">
          <legend className="text-sm font-medium text-neutral-900">Scope</legend>
          {scopes.map((s) => (
            <label key={s.id} className="flex items-center gap-2 text-sm text-neutral-700">
              <input type="radio" name="assistant-scope" value={s.id} checked={scope === s.id} onChange={() => setScope(s.id)} className="accent-ph-navy" />
              {s.label}
            </label>
          ))}
          {scope === "selected" && selectedRefs.length > maxItems && (
            <p className="text-xs text-danger">Check at most {maxItems} items.</p>
          )}
        </fieldset>
        <div className="space-y-1">
          <Label htmlFor="assistant-message">Message to the assistant (optional)</Label>
          <Textarea id="assistant-message" maxLength={maxChars} rows={2} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="For example: start with the links, and explain each pick briefly." />
          <p className="text-xs text-neutral-500">{message.length} of {maxChars} characters.</p>
        </div>
        {runState.conversationId && !runState.active && (
          <label className="flex items-center gap-2 text-sm text-neutral-700">
            <input type="checkbox" checked={continueConversation} onChange={(e) => setContinueConversation(e.target.checked)} className="accent-ph-navy" />
            Continue the last conversation (the assistant remembers it for 30 minutes)
          </label>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={start} disabled={runState.active || !provider || missingKey || scopeBlocked}>
            <Play aria-hidden /> Start the assistant
          </Button>
          <Button variant="secondary" onClick={runState.stop} disabled={!runState.active || runState.status === "stopping"}>
            <Square aria-hidden /> Stop
          </Button>
          {missingKey && <span className="text-sm text-neutral-500">Enter a key for {provider?.label} first.</span>}
        </div>

        <div className="space-y-2" aria-live="polite">
          <p className="text-sm text-neutral-900" data-testid="assistant-status">
            Status: {STATUS_TEXT[runState.status]}
            {runState.progress && (
              <span data-testid="assistant-progress">
                {" "}
                {runState.progress.handled} of {runState.progress.listed} listed items handled.
              </span>
            )}
          </p>
          {runState.progress && <Progress value={pct} aria-label="Assistant progress" />}
          {runState.beyond > 0 && (
            <p className="text-sm text-neutral-700" data-testid="assistant-beyond">
              {plural(runState.beyond, "matching item")} {runState.beyond === 1 ? "was" : "were"} left out: a run lists at most {maxItems}. Run again with “Only items with no suggestion yet” to reach them.
            </p>
          )}
          {runState.done && (
            <p className="text-sm text-neutral-700" data-testid="assistant-done">
              {runState.done.notHandled > 0
                ? `${plural(runState.done.notHandled, "listed item")} got no suggestion in this run.`
                : "Every listed item got a suggestion."}
            </p>
          )}
        </div>

        {runState.requestError && (
          <Note tone="danger" title="The assistant run did not complete" testId="assistant-request-error">
            {runState.requestError}
          </Note>
        )}
        {runState.errors.map((e, i) => (
          <Note key={i} tone="danger" title={e.kind === "bad_key" ? "The key was rejected" : "The assistant reported a problem"} testId="assistant-error">
            {e.message}
          </Note>
        ))}

        <div className="space-y-1">
          <p className="text-sm font-medium text-neutral-900">What the assistant is doing</p>
          <ol className="scroll-visible max-h-64 divide-y divide-neutral-100 rounded border border-neutral-200 text-sm" data-testid="assistant-log">
            {runState.events.length === 0 && <li className="px-3 py-1.5 text-neutral-500">Nothing yet.</li>}
            {runState.events.map((ev, i) => {
              const line = eventLine(ev, labels);
              return line ? (
                <li key={i} className="whitespace-pre-wrap px-3 py-1.5 text-neutral-700 [overflow-wrap:anywhere]">
                  {line}
                </li>
              ) : null;
            })}
          </ol>
        </div>
      </div>
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// Review items, suggestions and decisions
// ---------------------------------------------------------------------------

function decisionText(d: ReviewDecision | undefined): string {
  if (!d) return "No decision";
  if (d.status === "settled") return `Settled: ${answerText(d.answer)}`;
  return DECISION_STATUS_LABEL[d.status];
}

function ItemsPanel({
  jobId,
  selected,
  setSelected,
  openRef,
  setOpenRef,
}: {
  jobId: string;
  selected: Set<string>;
  setSelected: (s: Set<string>) => void;
  openRef: string | null;
  setOpenRef: (r: string | null) => void;
}) {
  const items = useAllReviewItems(jobId);
  const suggestions = useReviewSuggestions(jobId);
  const decisions = useReviewDecisions(jobId);
  const [bulkMessage, setBulkMessage] = useState<string | null>(null);

  if (items.isLoading) return <LoadingBlock lines={5} label="Loading review items" />;
  if (items.isError || !items.data) return <ErrorPanel title="Review items did not load" message={errorMessage(items.error)} onRetry={() => items.refetch()} />;

  const list = items.data.items;
  // Decision controls work only on a decision list that loaded: a failed or pending read is not "no decision".
  const decisionsReady = decisions.isSuccess;
  const undecided = undecidedItems(list, decisions.byRef);
  const counts = countByStatus(decisions.byRef);
  const refs = [...selected];
  const toggle = (ref: string) => {
    const next = new Set(selected);
    if (next.has(ref)) next.delete(ref);
    else next.add(ref);
    setSelected(next);
  };
  const bulk = async (label: string, fn: () => Promise<unknown>) => {
    setBulkMessage(null);
    try {
      const res = (await fn()) as { decisions?: unknown[]; skipped?: string[] } | undefined;
      const skipped = res?.skipped?.length ?? 0;
      setBulkMessage(`${label}: done${skipped ? `; ${plural(skipped, "item")} had no suggestion and ${skipped === 1 ? "was" : "were"} skipped` : ""}.`);
    } catch (err) {
      setBulkMessage(`${label} failed: ${errorMessage(err)}`);
    }
  };
  const open = list.find((i) => i.ref === openRef) ?? null;

  return (
    <Panel id="assistant-items" title="Review items" description="The engine's choice is BioMapper's. A suggestion is the assistant's. A decision is yours, and it changes no identifier, link or flag.">
      <div className="space-y-4">
        <p className="text-sm text-neutral-900" data-testid="decision-counts" aria-live="polite">
          {plural(list.length, "review item")}.{" "}
          {decisionsReady ? (
            <>
              <strong data-testid="undecided-count">{plural(undecided.length, "item")} with no decision</strong>. {counts.settled} settled, {counts.send_to_expert} sent to an expert, {counts.left} left.
            </>
          ) : decisions.isError ? (
            "Your decisions did not load."
          ) : (
            "Loading your decisions."
          )}{" "}
          {suggestions.isSuccess ? `${suggestions.byRef.size} with a suggestion.` : suggestions.isError ? "The suggestions did not load." : "Loading suggestions."}
        </p>
        {decisions.isError && (
          <ErrorPanel title="Your decisions did not load" message={errorMessage(decisions.error)} onRetry={() => decisions.refetch()} />
        )}
        {suggestions.isError && (
          <ErrorPanel title="The assistant's suggestions did not load" message={errorMessage(suggestions.error)} onRetry={() => suggestions.refetch()} />
        )}

        <div className="flex flex-wrap items-center gap-2 rounded border border-neutral-200 bg-neutral-50 px-3 py-2">
          <span className="text-sm text-neutral-700">{plural(refs.length, "item")} checked:</span>
          <Button size="sm" variant="secondary" disabled={!refs.length || !decisionsReady || decisions.writing} onClick={() => bulk("Settle with the assistant's suggestion", () => decisions.bulkDecide({ refs, status: "settled", useSuggestion: true }))}>
            Settle with the assistant's suggestion
          </Button>
          <Button size="sm" variant="secondary" disabled={!refs.length || !decisionsReady || decisions.writing} onClick={() => bulk("Send to an expert", () => decisions.bulkDecide({ refs, status: "send_to_expert" }))}>
            Send to an expert
          </Button>
          <Button size="sm" variant="secondary" disabled={!refs.length || !decisionsReady || decisions.writing} onClick={() => bulk("Leave", () => decisions.bulkDecide({ refs, status: "left" }))}>
            Leave
          </Button>
          <Button size="sm" variant="secondary" disabled={!refs.length || !decisionsReady || decisions.writing} onClick={() => bulk("Clear decisions", () => decisions.clearDecisions(refs))}>
            Clear decisions
          </Button>
          <Button size="sm" variant="ghost" disabled={!refs.length} onClick={() => setSelected(new Set())}>
            Uncheck all
          </Button>
          <Button size="sm" variant="ghost" disabled={!decisionsReady} onClick={() => setSelected(new Set(undecided.map((i) => i.ref)))}>
            Check items with no decision
          </Button>
        </div>
        {bulkMessage && <p role="status" className="text-sm text-neutral-700">{bulkMessage}</p>}

        <div className="scroll-visible max-h-[28rem] rounded border border-neutral-200">
          <table className="w-full text-sm">
            <caption className="sr-only">Review items with the assistant's suggestion and your decision</caption>
            <thead className="sticky top-0 z-10 bg-neutral-50">
              <tr className="border-b border-neutral-200">
                {["", "#", "Kind", "Label", "Engine's choice", "Assistant's suggestion", "Your decision", ""].map((h, i) => (
                  <th key={i} scope="col" className="whitespace-nowrap px-3 py-2 text-left text-xs font-medium uppercase tracking-wider text-neutral-500">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {list.map((it, idx) => {
                const s = suggestions.byRef.get(it.ref);
                const d = decisions.byRef.get(it.ref);
                return (
                  <tr key={it.ref} className={openRef === it.ref ? "border-b border-neutral-100 bg-neutral-100" : "border-b border-neutral-100"}>
                    <td className="px-3 py-2">
                      <input type="checkbox" aria-label={`Check ${it.label}`} checked={selected.has(it.ref)} onChange={() => toggle(it.ref)} className="accent-ph-navy" />
                    </td>
                    <td className="px-3 py-2 tabular-nums text-neutral-500">{idx + 1}</td>
                    <td className="px-3 py-2">{it.kind === "link" ? "Link" : "Row"}</td>
                    <td className="max-w-xs px-3 py-2 [overflow-wrap:anywhere]">
                      <Untrusted value={it.label} />
                    </td>
                    <td className="px-3 py-2">
                      <Mono>{it.kind === "link" ? it.nodes.join(" | ") || "None" : it.engineChoice || "None"}</Mono>
                    </td>
                    <td className="px-3 py-2">
                      {!suggestions.isSuccess ? (
                        <span className="text-neutral-400">{suggestions.isError ? "Not loaded" : "Loading"}</span>
                      ) : s ? (
                        answerText(s.choice)
                      ) : (
                        <span className="text-neutral-400">None yet</span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      {decisionsReady ? decisionText(d) : <span className="text-neutral-400">{decisions.isError ? "Not loaded" : "Loading"}</span>}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <Button size="sm" variant="secondary" onClick={() => setOpenRef(it.ref)} aria-label={`Open ${it.label}`}>
                        Open
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {open && !decisionsReady && (
          decisions.isError ? (
            <p className="text-sm text-danger">This item cannot be decided until your decisions load.</p>
          ) : (
            <LoadingBlock lines={3} label="Loading your decision" />
          )
        )}
        {open && decisionsReady && (
          <ItemDetail
            key={open.ref}
            jobId={jobId}
            item={open}
            suggestion={suggestions.byRef.get(open.ref)}
            decision={decisions.byRef.get(open.ref)}
            decisions={decisions}
            onClose={() => setOpenRef(null)}
          />
        )}
      </div>
    </Panel>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <p className="text-xs font-medium uppercase tracking-wider text-neutral-500">{label}</p>
      <div className="mt-0.5 text-sm text-neutral-900 [overflow-wrap:anywhere]">{children}</div>
    </div>
  );
}

function ItemDetail({
  jobId,
  item,
  suggestion,
  decision,
  decisions,
  onClose,
}: {
  jobId: string;
  item: HarmonizeReviewItemSummary;
  suggestion: ReviewSuggestion | undefined;
  decision: ReviewDecision | undefined;
  decisions: ReturnType<typeof useReviewDecisions>;
  onClose: () => void;
}) {
  const isRow = item.kind === "row";
  const cands = useReviewCandidates(jobId, isRow ? item.ref : null);
  const options = answerOptions(item.kind, item.engineChoice, cands.data?.candidates ?? []);
  const savedAnswer = decision?.answer ?? "";
  const savedNote = decision?.note ?? "";
  const [answer, setAnswer] = useState<string>(savedAnswer);
  const [note, setNote] = useState(savedNote);
  // When the saved decision changes (a refetch, a bulk decision), resync each field the researcher has not edited
  // since the last sync; an edited field keeps the researcher's text.
  const [synced, setSynced] = useState({ answer: savedAnswer, note: savedNote });
  if (synced.answer !== savedAnswer || synced.note !== savedNote) {
    if (answer === synced.answer) setAnswer(savedAnswer);
    if (note === synced.note) setNote(savedNote);
    setSynced({ answer: savedAnswer, note: savedNote });
  }
  const [error, setError] = useState<string | null>(null);

  const save = async (status: ReviewDecision["status"], ans?: string) => {
    setError(null);
    try {
      await decisions.setDecision(item.ref, { status, answer: status === "settled" ? ans : null, note: note || null });
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  const clear = async () => {
    setError(null);
    try {
      await decisions.clearDecisions([item.ref]);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <section aria-labelledby="item-detail-title" className="space-y-4 rounded border border-neutral-300 bg-white p-4" data-testid="item-detail">
      <div className="flex items-start justify-between gap-3">
        <h3 id="item-detail-title" className="text-base font-semibold text-neutral-900 [overflow-wrap:anywhere]">
          {isRow ? "Row" : "Link"}: <Untrusted value={item.label} />
        </h3>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Engine's choice (BioMapper)">
          <Mono>{isRow ? item.engineChoice || "None" : item.nodes.join(" | ") || "None"}</Mono>
        </Field>
        <Field label="Why it is here">{item.reasons.join(", ") || "Not given"}</Field>
        <Field label="Cohorts">{item.cohorts.join(", ")}</Field>
        <Field label="Reference">
          <Mono>{item.ref}</Mono>
        </Field>
      </div>

      {isRow && (
        <div className="space-y-1">
          <p className="text-sm font-medium text-neutral-900">Candidates the run stored</p>
          {cands.isLoading ? (
            <LoadingBlock lines={2} label="Loading candidates" />
          ) : cands.isError ? (
            <p className="text-sm text-danger">{errorMessage(cands.error)}</p>
          ) : !cands.data?.candidates.length ? (
            <p className="text-sm text-neutral-500">No candidates were stored for this row ({cands.data?.status ?? "unknown"}).</p>
          ) : (
            <ol className="scroll-visible max-h-48 divide-y divide-neutral-100 rounded border border-neutral-200 text-sm" data-testid="candidates">
              {cands.data.candidates.map((c) => (
                <li key={c.curie} className="px-3 py-1.5">
                  <Untrusted value={c.name} /> <Mono className="text-neutral-500">{c.curie}</Mono>
                  {c.score != null && <span className="ml-2 text-xs text-neutral-500">score {c.score}</span>}
                  {c.curie === item.engineChoice && <span className="ml-2 text-xs text-neutral-500">(the engine's choice)</span>}
                </li>
              ))}
            </ol>
          )}
        </div>
      )}

      <div className="rounded border border-neutral-200 bg-neutral-50 p-3" data-testid="assistant-suggestion">
        {suggestion ? (
          <div className="space-y-1">
            <p className="text-sm font-semibold text-neutral-900">{suggestionAuthor(suggestion)}</p>
            <p className="text-xs text-neutral-500">A suggestion only: not BioMapper's resolution and not your decision. Recorded {formatWhen(suggestion.recordedAt)}.</p>
            <p className="text-sm text-neutral-900">Suggests: {answerText(suggestion.choice)}</p>
            <p className="whitespace-pre-wrap text-sm text-neutral-700 [overflow-wrap:anywhere]">Reason: {suggestion.reason}</p>
          </div>
        ) : (
          <p className="text-sm text-neutral-500">The assistant has not suggested anything for this item yet.</p>
        )}
      </div>

      <div className="space-y-3">
        <p className="text-sm font-medium text-neutral-900" data-testid="item-decision">
          Your decision: {decisionText(decision)}
          {decision && ` (${formatWhen(decision.decidedAt)})`}
          {decision && decisionMatchesText(decision) && `. ${decisionMatchesText(decision)}.`}
          {decision?.note ? ` Note: ${decision.note}` : ""}
        </p>
        <div className="space-y-1">
          <Label htmlFor="decision-note">Note (optional)</Label>
          <Input id="decision-note" maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        {suggestion && (
          <Button size="sm" disabled={decisions.writing} onClick={() => save("settled", suggestion.choice)}>
            Settle with the assistant's suggestion ({answerText(suggestion.choice)})
          </Button>
        )}
        {isRow ? (
          <fieldset className="space-y-1">
            <legend className="text-sm text-neutral-900">Or settle with another answer</legend>
            {options.map((o) => (
              <label key={o.value} className="flex items-center gap-2 text-sm text-neutral-700">
                <input type="radio" name={`answer-${item.ref}`} value={o.value} checked={answer === o.value} onChange={() => setAnswer(o.value)} className="accent-ph-navy" />
                <span className="[overflow-wrap:anywhere]">{o.label}</span>
              </label>
            ))}
            <Button size="sm" variant="secondary" disabled={!answer || decisions.writing} onClick={() => save("settled", answer)}>
              Settle with the chosen answer
            </Button>
          </fieldset>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-neutral-900">Settle the link as:</span>
            {options.map((o) => (
              <Button key={o.value} size="sm" variant="secondary" disabled={decisions.writing} onClick={() => save("settled", o.value)}>
                {o.label}
              </Button>
            ))}
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" disabled={decisions.writing} onClick={() => save("send_to_expert")}>
            Send to an expert
          </Button>
          <Button size="sm" variant="secondary" disabled={decisions.writing} onClick={() => save("left")}>
            Leave for now
          </Button>
          <Button size="sm" variant="secondary" disabled={!decision || decisions.writing} onClick={clear}>
            Clear decision
          </Button>
        </div>
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
      </div>
    </section>
  );
}
