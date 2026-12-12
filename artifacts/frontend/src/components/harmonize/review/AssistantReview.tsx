// The Review stage's assistant review, built as a queue: the researcher works one review item at a time. The screen
// centres on the item in focus (its question, BioMapper's evidence, the assistant's suggestion and reason, and the
// step that settles it and moves on). The assistant is started for a scope from the strip above, and its progress
// feeds the queue; the remaining count drives the screen.
//
// Every piece of model output (reasons, assistant text, tool messages) and of cohort or knowledge-graph text is
// rendered as a plain text node: never HTML, Markdown or a link (M7). A suggestion is always labelled as the
// assistant's, never as BioMapper's resolution or the researcher's decision (M6). The key lives only in the shared
// in-memory key context (M1): this file reads whether one is set and passes typed text straight to the context.

import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useLocation, useSearch } from "wouter";
import { ChevronDown, ChevronUp, KeyRound, Loader2, Play, Sparkles, Square } from "lucide-react";
import type { AssistantProvider, AssistantRunRequest, HarmonizeRunStatus } from "@workspace/api-client-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Textarea } from "@/components/ui/textarea";
import { useProviderKey } from "@/contexts/provider-key-context";
import type { UseAssistantRun } from "@/hooks/use-assistant-run";
import { useAllReviewItems, useAssistantProviders, useReviewDecisions, useReviewSuggestions } from "@/hooks/use-review";
import { errorMessage, plural } from "@/lib/harmonize";
import { cn } from "@/lib/utils";
import { EmptyState, ErrorPanel, LoadingBlock, Note } from "../common";
import { FinishPanel } from "./FinishPanel";
import { FocusItem, type DecidedInfo } from "./FocusItem";
import { useRemembered } from "./memory";
import { QueueList } from "./QueueList";
import { QueueProgress } from "./QueueProgress";
import {
  DONE_TEXT,
  SCOPE_LABEL,
  activityLine,
  initialRef,
  queueCounts,
  scopePreview,
  scopeProblem,
  scopeRequest,
  type ScopeChoice,
} from "./queue";

const SELECT =
  "h-9 w-full rounded border border-neutral-300 bg-white px-2 text-sm text-neutral-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ph-navy";

/** The focused item lives in the URL (?item=ref) so it survives switching tabs and stages; "done" is the summary. */
const ITEM_PARAM = "item";
const SUMMARY = "done";

export function AssistantReview({ run, assistant }: { run: HarmonizeRunStatus; assistant: UseAssistantRun }) {
  if (run.kind === "harmonize_results") {
    return (
      <EmptyState
        title="No review items"
        description="This run harmonized two finished mapping jobs, so there are no review items for the assistant or for you to decide."
      />
    );
  }
  return <Queue run={run} assistant={assistant} />;
}

function Queue({ run, assistant }: { run: HarmonizeRunStatus; assistant: UseAssistantRun }) {
  const jobId = run.jobId;
  const items = useAllReviewItems(jobId);
  const suggestions = useReviewSuggestions(jobId);
  const decisions = useReviewDecisions(jobId);
  const [checked, setChecked] = useRemembered<string[]>(jobId, "checked", []);
  const [last, setLast] = useState<DecidedInfo | null>(null);
  const [undoError, setUndoError] = useState<string | null>(null);

  const search = useSearch();
  const [location, navigate] = useLocation();
  const wanted = new URLSearchParams(search).get(ITEM_PARAM);
  const setFocus = (ref: string | null) => {
    const next = new URLSearchParams(search);
    next.set(ITEM_PARAM, ref ?? SUMMARY);
    navigate(`${location}?${next.toString()}`, { replace: true });
  };

  const list = useMemo(() => items.data?.items ?? [], [items.data]);
  const counts = useMemo(() => queueCounts(list, decisions.byRef, suggestions.byRef), [list, decisions.byRef, suggestions.byRef]);

  if (items.isLoading) return <LoadingBlock lines={6} label="Loading the review items" />;
  if (items.isError || !items.data) {
    return <ErrorPanel title="The review items did not load" message={errorMessage(items.error)} onRetry={() => items.refetch()} />;
  }
  if (list.length === 0) {
    return (
      <EmptyState
        title="Nothing to review"
        description="The run left no review items: every row resolved with backing evidence and no link needs a person's look."
      />
    );
  }

  const decisionsReady = decisions.isSuccess;
  const allDecided = decisionsReady && counts.undecided === 0;
  // The summary shows when asked for, or when nothing is left and no item was picked.
  const showSummary = wanted === SUMMARY || (!wanted && allDecided);
  const focusRef = showSummary ? null : initialRef(list, decisions.byRef, wanted === SUMMARY ? null : wanted);
  const focusItem = list.find((i) => i.ref === focusRef) ?? null;
  const labels = new Map(list.map((i) => [i.ref, i.label]));

  const undo = async () => {
    if (!last) return;
    setUndoError(null);
    try {
      const p = last.previous;
      if (p) await decisions.setDecision(last.ref, { status: p.status, answer: p.answer, note: p.note || null });
      else await decisions.clearDecisions([last.ref]);
      setFocus(last.ref);
      setLast(null);
    } catch (err) {
      setUndoError(errorMessage(err));
    }
  };

  return (
    <div className="space-y-4" data-testid="assistant-review">
      <QueueProgress counts={counts} ready={decisionsReady} />

      {decisions.isError && (
        <ErrorPanel title="Your decisions did not load" message={errorMessage(decisions.error)} onRetry={() => decisions.refetch()} />
      )}
      {suggestions.isError && (
        <ErrorPanel title="The assistant's suggestions did not load" message={errorMessage(suggestions.error)} onRetry={() => suggestions.refetch()} />
      )}

      <AssistantPanel
        jobId={jobId}
        assistant={assistant}
        items={list}
        suggestions={suggestions.byRef}
        checked={checked}
        labels={labels}
        noSuggestionsYet={suggestions.isSuccess && suggestions.byRef.size === 0}
      />

      <div className="grid gap-4 xl:grid-cols-[minmax(16rem,20rem)_minmax(0,1fr)]">
        <QueueList
          className="order-2 xl:order-1"
          jobId={jobId}
          items={list}
          focusRef={focusRef}
          onFocus={(ref) => setFocus(ref)}
          suggestions={suggestions.byRef}
          suggestionsReady={suggestions.isSuccess}
          decisions={decisions}
          checked={checked}
          setChecked={setChecked}
          assistant={assistant}
          allDecided={allDecided}
          onSummary={() => setFocus(null)}
        />
        <div className="order-1 min-w-0 space-y-3 xl:order-2">
          {last && (
            <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded border border-success-border bg-success-bg px-4 py-2 text-sm text-neutral-900" data-testid="last-action">
              <span className="min-w-0 [overflow-wrap:anywhere]">{last.text}.</span>
              <span className="flex gap-2">
                <Button size="sm" variant="secondary" onClick={undo} disabled={decisions.writing}>
                  Undo
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setLast(null)} aria-label="Dismiss">
                  Dismiss
                </Button>
              </span>
              {undoError && <span className="w-full text-danger">{undoError}</span>}
            </div>
          )}
          {showSummary || !focusItem ? (
            <FinishPanel jobId={jobId} counts={counts} ready={decisionsReady} onReview={(ref) => setFocus(ref)} items={list} decisions={decisions.byRef} />
          ) : (
            <FocusItem
              key={focusItem.ref}
              jobId={jobId}
              item={focusItem}
              items={list}
              position={list.indexOf(focusItem) + 1}
              suggestion={suggestions.byRef.get(focusItem.ref)}
              suggestionsState={suggestions.isSuccess ? "ready" : suggestions.isError ? "error" : "loading"}
              decisions={decisions}
              assistant={assistant}
              onFocus={(ref) => setFocus(ref)}
              onDecided={setLast}
            />
          )}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The assistant: provider, model and key; scope and message; start, progress, stop and activity
// ---------------------------------------------------------------------------

function useChosenProvider(): { list: AssistantProvider[]; provider: AssistantProvider | null; model: string | null; loading: boolean; error: unknown; refetch: () => void } {
  const q = useAssistantProviders();
  const keys = useProviderKey();
  const list = q.data?.providers ?? [];
  const provider = list.find((p) => p.id === keys.provider) ?? list[0] ?? null;
  const model = provider ? (provider.models.some((m) => m.id === keys.model) ? keys.model : provider.defaultModel) : null;
  return { list, provider, model, loading: q.isLoading, error: q.error, refetch: () => void q.refetch() };
}

const STATUS_BADGE: Record<UseAssistantRun["status"], { label: string; variant: "neutral" | "info" | "success" | "warning" | "danger" }> = {
  idle: { label: "Not started", variant: "neutral" },
  starting: { label: "Starting", variant: "info" },
  running: { label: "Working", variant: "info" },
  stopping: { label: "Stopping", variant: "warning" },
  finished: { label: "Finished", variant: "success" },
  stopped: { label: "Stopped", variant: "warning" },
  failed: { label: "Ended with a problem", variant: "danger" },
};

const ERROR_TITLE: Record<string, string> = {
  bad_key: "The key was rejected",
  out_of_credits: "The provider account is out of credit",
  rate_limited: "The provider is limiting requests",
  provider_unreachable: "The provider could not be reached",
  provider_error: "The provider reported an error",
  timeout: "The run ran out of time",
  step_cap: "The run reached its step limit",
  error: "The assistant reported a problem",
};

function AssistantPanel({
  jobId,
  assistant,
  items,
  suggestions,
  checked,
  labels,
  noSuggestionsYet,
}: {
  jobId: string;
  assistant: UseAssistantRun;
  items: Parameters<typeof scopePreview>[1];
  suggestions: Parameters<typeof scopePreview>[2];
  checked: string[];
  labels: Map<string, string>;
  noSuggestionsYet: boolean;
}) {
  const providers = useAssistantProviders();
  const chosen = useChosenProvider();
  const keys = useProviderKey();
  const maxItems = providers.data?.maxItems ?? 50;
  const maxChars = providers.data?.maxMessageChars ?? 2000;
  const [scope, setScope] = useRemembered<ScopeChoice>(jobId, "scope", "all");
  const [message, setMessage] = useRemembered(jobId, "message", "");
  const [continueConversation, setContinueConversation] = useState(false);
  const [showMessage, setShowMessage] = useState(false);
  const [open, setOpen] = useRemembered<boolean | null>(jobId, "assistant-open", null);
  const [showActivity, setShowActivity] = useRemembered(jobId, "activity-open", false);
  const keyInputRef = useRef<HTMLInputElement | null>(null);
  const [replacing, setReplacing] = useState(false);

  const { provider, model } = chosen;
  const missingKey = !!provider?.needsKey && !keys.hasKey(provider.id);
  const preview = scopePreview(scope, items, suggestions, checked, maxItems);
  const problem = scopeProblem(scope, preview.matching, checked.length, maxItems);
  const st = assistant.status;
  const badKey = assistant.errors.some((e) => e.kind === "bad_key");
  // The setup is open by default until there are suggestions; the researcher can open or close it.
  const setupOpen = assistant.active ? false : open ?? ((noSuggestionsYet && st === "idle") || badKey);

  const start = (choice: ScopeChoice = scope) => {
    if (!provider) return;
    const request: AssistantRunRequest = {
      provider: provider.id,
      model,
      message: message.trim() || null,
      conversationId: continueConversation ? assistant.conversationId : null,
      scope: scopeRequest(choice, checked),
    };
    setContinueConversation(false);
    assistant.start(request);
  };

  const pctDone = assistant.progress && assistant.progress.listed > 0 ? (100 * assistant.progress.handled) / assistant.progress.listed : 0;
  const lines = assistant.events.map((ev) => activityLine(ev, labels)).filter((l): l is NonNullable<typeof l> => l !== null);
  const badge = STATUS_BADGE[st];
  const haveSuggestion = items.filter((i) => suggestions.has(i.ref)).length;
  const hasBody = st !== "idle" || setupOpen || !!assistant.requestError || assistant.errors.length > 0;

  return (
    <section aria-labelledby="assistant-panel-title" className="rounded border border-neutral-200 bg-white" data-testid="assistant-panel">
      <div className={cn("flex flex-wrap items-center justify-between gap-3 px-5 py-3", hasBody && "border-b border-neutral-200")}>
        <div className="flex min-w-0 items-center gap-3">
          <Sparkles aria-hidden size={18} strokeWidth={1.5} className="shrink-0 text-ph-navy" />
          <div className="min-w-0">
            <h2 id="assistant-panel-title" className="text-base font-semibold text-neutral-900">
              Assistant
            </h2>
            <p className="text-xs text-neutral-500" data-testid="assistant-idle">
              {st === "idle" && !setupOpen && haveSuggestion > 0
                ? haveSuggestion === items.length
                  ? "Every item has a suggestion from an earlier run."
                  : `${haveSuggestion} of ${plural(items.length, "item")} have a suggestion from an earlier run. Set up the assistant to suggest for the rest.`
                : "Suggests an answer and a reason for each item, on your own key. You decide."}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={badge.variant} data-testid="assistant-status">
            {assistant.active && <Loader2 aria-hidden size={12} className="animate-spin motion-reduce:animate-none" />}
            {badge.label}
          </Badge>
          {provider && (
            <span className="text-xs text-neutral-500" data-testid="assistant-who">
              {provider.label} · {provider.models.find((m) => m.id === model)?.label ?? model} ·{" "}
              {!provider.needsKey ? "no key needed" : missingKey ? "no key set" : "key set"}
            </span>
          )}
          {!assistant.active && (
            <Button variant="secondary" size="sm" aria-expanded={setupOpen} aria-controls="assistant-setup" onClick={() => setOpen(!setupOpen)}>
              {setupOpen ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
              {setupOpen ? "Hide settings" : st === "idle" ? "Set up the assistant" : "Run the assistant again"}
            </Button>
          )}
        </div>
      </div>

      {hasBody && (
      <div className="space-y-4 px-5 py-4">
        {/* Progress of the current or last run */}
        {st !== "idle" && (
          <div className="space-y-2" aria-live="polite" data-testid="assistant-run-progress">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-neutral-900">
                {assistant.progress ? (
                  <span data-testid="assistant-progress">
                    <strong className="tabular-nums">{assistant.progress.handled}</strong> of{" "}
                    <strong className="tabular-nums">{assistant.progress.listed}</strong> listed items handled
                  </span>
                ) : st === "starting" ? (
                  "Starting the assistant"
                ) : (
                  "The assistant did not start."
                )}
                {assistant.started && (
                  <span className="text-neutral-500" data-testid="assistant-listed">
                    {" "}
                    · this run lists {plural(assistant.started.listedCount, "item")}
                  </span>
                )}
              </p>
              {assistant.active && (
                <Button variant="secondary" size="sm" onClick={assistant.stop} disabled={st === "stopping"}>
                  <Square aria-hidden /> {st === "stopping" ? "Stopping" : "Stop the assistant"}
                </Button>
              )}
            </div>
            {assistant.progress && <Progress value={pctDone} aria-label="Assistant progress: items handled of listed" className="h-2 bg-neutral-100" />}
            {assistant.active && (
              <p className="text-xs text-neutral-500">
                Suggestions appear on the items as they arrive; you can keep deciding meanwhile. Leaving the Review stage or closing the page stops the
                assistant; what it already suggested stays.
              </p>
            )}
            {assistant.beyond > 0 && (
              <Note tone="info" title={`${plural(assistant.beyond, "matching item")} left out by the ${maxItems}-item limit`} testId="assistant-beyond">
                One run lists at most {maxItems} items. {assistant.active ? "When this run ends, run" : "Run"} the assistant on the items with no suggestion yet to reach the rest.
                {!assistant.active && (
                  <div className="mt-2">
                    <Button size="sm" onClick={() => { setScope("unsuggested"); start("unsuggested"); }} disabled={!provider || missingKey}>
                      <Play aria-hidden /> Run on the items with no suggestion yet
                    </Button>
                  </div>
                )}
              </Note>
            )}
            {assistant.done && (
              <p className="text-sm text-neutral-700" data-testid="assistant-done">
                {DONE_TEXT[assistant.done.reason] ?? "Ended"}.{" "}
                {assistant.done.notHandled > 0
                  ? `${plural(assistant.done.notHandled, "listed item")} got no suggestion in this run.`
                  : "Every listed item got a suggestion."}
              </p>
            )}
          </div>
        )}

        {assistant.requestError && (
          <Note tone="danger" title="The assistant did not run" testId="assistant-request-error">
            {assistant.requestError}
          </Note>
        )}
        {assistant.errors.map((e, i) => (
          <Note
            key={i}
            tone="danger"
            title={ERROR_TITLE[e.kind] ?? ERROR_TITLE.error}
            testId="assistant-error"
            action={
              e.kind === "bad_key" && !assistant.active ? (
                <Button size="sm" variant="secondary" onClick={() => { setOpen(true); setReplacing(true); window.setTimeout(() => keyInputRef.current?.focus(), 0); }}>
                  <KeyRound aria-hidden /> Enter another key
                </Button>
              ) : undefined
            }
          >
            {e.message}
          </Note>
        ))}

        {/* Activity */}
        {st !== "idle" && (
          <div>
            <button
              type="button"
              className="flex items-center gap-1 text-sm font-medium text-ph-navy hover:underline"
              aria-expanded={showActivity}
              aria-controls="assistant-activity"
              onClick={() => setShowActivity(!showActivity)}
            >
              {showActivity ? <ChevronUp aria-hidden size={14} /> : <ChevronDown aria-hidden size={14} />}
              What the assistant did ({lines.length})
            </button>
            {!showActivity && lines.length > 0 && (
              <p className="mt-1 truncate text-sm text-neutral-700" data-testid="assistant-latest" title={lines[lines.length - 1].text}>
                <span className="text-neutral-500">Latest: </span>
                {lines[lines.length - 1].text}
              </p>
            )}
            {showActivity && (
              <ol id="assistant-activity" className="scroll-visible mt-2 max-h-56 divide-y divide-neutral-100 rounded border border-neutral-200 text-sm" data-testid="assistant-log" aria-label="Assistant activity">
                {lines.length === 0 && <li className="px-3 py-1.5 text-neutral-500">Nothing yet.</li>}
                {lines.map((l, i) => (
                  <li
                    key={i}
                    className={cn(
                      "whitespace-pre-wrap px-3 py-1.5 [overflow-wrap:anywhere]",
                      l.tone === "error" ? "text-danger" : l.tone === "warn" ? "text-warning" : l.tone === "text" ? "bg-neutral-50 text-neutral-900" : "text-neutral-700",
                    )}
                  >
                    {l.tone === "text" && <span className="mr-1 text-xs font-medium uppercase tracking-wider text-neutral-500">Assistant wrote:</span>}
                    {l.text}
                  </li>
                ))}
              </ol>
            )}
          </div>
        )}

        {/* Setup */}
        {setupOpen && (
          <div id="assistant-setup" className="space-y-4 rounded border border-neutral-200 bg-neutral-50 p-4" data-testid="assistant-setup">
            {chosen.loading ? (
              <LoadingBlock lines={2} label="Loading providers" />
            ) : chosen.error || !provider ? (
              <ErrorPanel title="The provider list did not load" message={errorMessage(chosen.error)} onRetry={chosen.refetch} />
            ) : (
              <>
                <div className="grid gap-4 md:grid-cols-3">
                  <div className="space-y-1">
                    <Label htmlFor="assistant-provider">Provider</Label>
                    <select id="assistant-provider" className={SELECT} value={provider.id} onChange={(e) => keys.setProvider(e.target.value)}>
                      {chosen.list.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="assistant-model">Model</Label>
                    <select id="assistant-model" className={SELECT} value={model ?? ""} onChange={(e) => keys.setModel(e.target.value)}>
                      {provider.models.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                          {m.id === provider.defaultModel ? " (default)" : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                  <KeyField provider={provider} inputRef={keyInputRef} replacing={replacing} setReplacing={setReplacing} />
                </div>

                <fieldset className="space-y-2">
                  <legend className="text-sm font-medium text-neutral-900">Which items</legend>
                  <div className="flex flex-wrap gap-2" role="presentation">
                    {(Object.keys(SCOPE_LABEL) as ScopeChoice[]).map((s) => (
                      <label
                        key={s}
                        className={cn(
                          "flex cursor-pointer items-center gap-2 rounded border px-3 py-1.5 text-sm has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ph-navy",
                          scope === s ? "border-ph-navy bg-white text-neutral-900" : "border-neutral-300 bg-white text-neutral-700",
                        )}
                      >
                        <input type="radio" name="assistant-scope" value={s} checked={scope === s} onChange={() => setScope(s)} className="accent-ph-navy" />
                        {SCOPE_LABEL[s]}
                        {s === "checked" && ` (${checked.length})`}
                      </label>
                    ))}
                  </div>
                  <p className="text-sm text-neutral-700" data-testid="scope-preview">
                    {problem ?? (
                      <>
                        This run will list {plural(preview.listed, "item")} in impact order
                        {preview.beyond > 0 && `; ${preview.beyond} more ${preview.beyond === 1 ? "matches" : "match"} but ${preview.beyond === 1 ? "is" : "are"} beyond the ${maxItems}-item limit of one run`}.
                      </>
                    )}
                  </p>
                </fieldset>

                {showMessage || message ? (
                  <div className="space-y-1">
                    <Label htmlFor="assistant-message">Message to the assistant (optional)</Label>
                    <Textarea
                      id="assistant-message"
                      maxLength={maxChars}
                      rows={2}
                      value={message}
                      onChange={(e) => setMessage(e.target.value)}
                      placeholder="For example: start with the links, and explain each pick in one sentence."
                      className="bg-white"
                      autoFocus={showMessage && !message}
                    />
                    <p className="text-xs text-neutral-500">
                      {message.length.toLocaleString()} of {maxChars.toLocaleString()} characters. It can set the order or ask for explanations; it cannot
                      widen the list or the tools.
                    </p>
                  </div>
                ) : (
                  <button type="button" className="text-sm font-medium text-ph-navy hover:underline" onClick={() => setShowMessage(true)} aria-expanded={false}>
                    + Add a message to the assistant (optional)
                  </button>
                )}
                {assistant.conversationId && !assistant.active && st !== "idle" && (
                  <label className="flex items-center gap-2 text-sm text-neutral-700">
                    <input type="checkbox" checked={continueConversation} onChange={(e) => setContinueConversation(e.target.checked)} className="accent-ph-navy" />
                    Continue the last conversation (a follow-up: the assistant remembers it for 30 minutes)
                  </label>
                )}

                <div className="flex flex-wrap items-center gap-3">
                  <Button onClick={() => start()} disabled={assistant.active || missingKey || !!problem} data-testid="assistant-start">
                    <Play aria-hidden /> Start the assistant
                  </Button>
                  {missingKey && <span className="text-sm text-neutral-700">Enter a key for {provider.label} first.</span>}
                </div>
              </>
            )}
          </div>
        )}
      </div>
      )}
    </section>
  );
}

/** The key: a masked field until a key is set, then "A key is set" with replace and clear. */
function KeyField({
  provider,
  inputRef,
  replacing,
  setReplacing,
}: {
  provider: AssistantProvider;
  inputRef: RefObject<HTMLInputElement | null>;
  replacing: boolean;
  setReplacing: (b: boolean) => void;
}) {
  const keys = useProviderKey();
  const [draft, setDraft] = useState("");
  // A typed key belongs to the provider it was typed for: a provider change drops the draft.
  const [draftFor, setDraftFor] = useState(provider.id);
  if (draftFor !== provider.id) {
    setDraftFor(provider.id);
    setDraft("");
  }
  useEffect(() => {
    setReplacing(false);
  }, [provider.id, setReplacing]);
  const has = keys.hasKey(provider.id);
  useEffect(() => {
    if (replacing) inputRef.current?.focus();
  }, [replacing, inputRef]);

  const apply = () => {
    if (!draft.trim() || draftFor !== provider.id) return;
    keys.setKey(provider.id, draft);
    setDraft("");
    setReplacing(false);
  };

  if (!provider.needsKey) {
    return (
      <div className="space-y-1">
        <p className="text-sm font-medium text-neutral-900">Key</p>
        <p className="text-sm text-neutral-700" data-testid="key-state">
          This provider needs no key.
        </p>
      </div>
    );
  }
  if (has && !replacing) {
    return (
      <div className="space-y-1">
        <p className="text-sm font-medium text-neutral-900">Key</p>
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-sm text-success" data-testid="key-state">
            <KeyRound aria-hidden size={14} /> A key for {provider.label} is set
          </span>
          <Button variant="secondary" size="sm" onClick={() => setReplacing(true)}>
            Replace
          </Button>
          <Button variant="ghost" size="sm" onClick={() => keys.clearKey(provider.id)}>
            Clear
          </Button>
        </div>
        <p className="text-xs text-neutral-500">Kept in this tab's memory only, and gone when you reload.</p>
      </div>
    );
  }
  // Not a form and nothing submits: a password field in a submitted form makes browsers offer to save the key
  // (browser storage, M1). Enter applies the key instead.
  return (
    <div className="space-y-1">
      <Label htmlFor="assistant-key-input">{has ? `New key for ${provider.label}` : `Key for ${provider.label}`}</Label>
      <div className="flex gap-2">
        <Input
          id="assistant-key-input"
          ref={inputRef}
          type="password"
          autoComplete="new-password"
          data-1p-ignore=""
          data-lpignore="true"
          data-form-type="other"
          spellCheck={false}
          className="min-w-0 flex-1 bg-white"
          placeholder={provider.keyHint}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              apply();
            } else if (e.key === "Escape" && has) {
              setDraft("");
              setReplacing(false);
            }
          }}
        />
        <Button type="button" size="default" disabled={!draft.trim()} onClick={apply}>
          Use key
        </Button>
      </div>
      <p className="text-xs text-neutral-500" data-testid={has ? undefined : "key-state"}>
        {has ? (
          <button type="button" className="text-ph-navy hover:underline" onClick={() => { setDraft(""); setReplacing(false); }}>
            Keep the current key
          </button>
        ) : (
          `No key is set for ${provider.label}. It is kept in this tab's memory only.`
        )}
      </p>
    </div>
  );
}
