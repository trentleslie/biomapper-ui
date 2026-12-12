// The Review stage's assistant review: three steps under two progress readouts.
//
//   1. Connect: provider, model and the researcher's own key (held in the shared in-memory key context only, M1).
//   2. Run the assistant: scope, an optional message, start and stop, and the run's activity as it happens.
//   3. Decide: the review items in a queue, and per item BioMapper's evidence, the assistant's suggestion with its
//      reason, and the researcher's decision, each labelled with whose it is (M6).
//
// Every piece of model output and every name from cohort files or the knowledge graph is rendered as a plain text
// node: never HTML, Markdown or a link (M7). Review items are kept apart from the Flag items view: deciding here
// changes no flag (M13).

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, KeyRound } from "lucide-react";
import type { AssistantProvider, AssistantScope, HarmonizeRunStatus } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useProviderKey } from "@/contexts/provider-key-context";
import type { UseAssistantRun } from "@/hooks/use-assistant-run";
import { useAllReviewItems, useAssistantProviders, useReviewDecisions, useReviewSuggestions } from "@/hooks/use-review";
import { errorMessage } from "@/lib/harmonize";
import { cn } from "@/lib/utils";
import { EmptyState, ErrorPanel, LoadingBlock, Note, Panel } from "../common";
import { DecideStep } from "./DecideStep";
import { ProgressHeader } from "./ProgressHeader";
import { RunStep } from "./RunStep";
import { useWorkspace } from "./use-workspace";
import { STEPS, bulkPlan, filterQueue, initialStep, reviewTally, suggestedCount, type Step } from "./workspace";

export interface ChosenProvider {
  list: AssistantProvider[];
  provider: AssistantProvider | null;
  model: string | null;
  loading: boolean;
  error: unknown;
  /** The server's per-run item limit and message limit (50 and 2,000 until the list loads). */
  maxItems: number;
  maxMessageChars: number;
}

/** The provider and model the researcher chose, falling back to the first provider and its default model. */
export function useChosenProvider(): ChosenProvider {
  const q = useAssistantProviders();
  const keys = useProviderKey();
  const list = q.data?.providers ?? [];
  const provider = list.find((p) => p.id === keys.provider) ?? list[0] ?? null;
  const model = provider ? (provider.models.some((m) => m.id === keys.model) ? keys.model : provider.defaultModel) : null;
  return {
    list,
    provider,
    model,
    loading: q.isLoading,
    error: q.error,
    maxItems: q.data?.maxItems ?? 50,
    maxMessageChars: q.data?.maxMessageChars ?? 2000,
  };
}

export function AssistantReview({
  run,
  assistant,
  flaggedTotal = null,
}: {
  run: HarmonizeRunStatus;
  assistant: UseAssistantRun;
  flaggedTotal?: number | null;
}) {
  if (run.kind === "harmonize_results") {
    return (
      <EmptyState
        title="No review items"
        description="This run harmonized two finished mapping jobs, so there are no review items for the assistant."
      />
    );
  }
  return <Workspace jobId={run.jobId} assistant={assistant} flaggedTotal={flaggedTotal} />;
}

function Workspace({ jobId, assistant, flaggedTotal }: { jobId: string; assistant: UseAssistantRun; flaggedTotal: number | null }) {
  const items = useAllReviewItems(jobId);
  const suggestions = useReviewSuggestions(jobId);
  const decisions = useReviewDecisions(jobId);
  const chosen = useChosenProvider();
  const keys = useProviderKey();
  const [ws, patch] = useWorkspace(jobId);
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const [focusStep, setFocusStep] = useState(false);

  useEffect(() => {
    if (focusStep) {
      stepHeading.current?.focus();
      setFocusStep(false);
    }
  }, [focusStep]);

  const provider = chosen.provider;
  const hasKey = !!provider && (!provider.needsKey || keys.hasKey(provider.id));
  const list = items.data?.items;
  // The first step is chosen once, when the items, suggestions and decisions have loaded, so the screen does not jump
  // from one step to another as they arrive (S1).
  const settledLoading = suggestions.isLoading || decisions.isLoading || chosen.loading;
  useEffect(() => {
    if (ws.step !== null || !list || settledLoading) return;
    const tally = reviewTally(list, decisions.byRef);
    patch({ step: initialStep({ hasKey, suggested: suggestedCount(list, suggestions.byRef), decided: tally.total - tally.undecided }) });
  }, [ws.step, list, settledLoading, hasKey, decisions.byRef, suggestions.byRef, patch]);

  // "Checked items" means the checked items the queue's filters show, in step 2 as in the bulk bar.
  const checkedShown = useMemo(
    () => bulkPlan(ws.checked, filterQueue(list ?? [], ws.filter, suggestions.byRef, decisions.byRef), decisions.byRef).visible,
    [ws.checked, ws.filter, list, suggestions.byRef, decisions.byRef],
  );

  // When a run ends, its Stop buttons go: if focus went with them, put it on the run's status (or the step heading).
  const wasActive = useRef(assistant.active);
  useEffect(() => {
    if (wasActive.current && !assistant.active) {
      const lost = !document.activeElement || document.activeElement === document.body;
      if (lost) (document.getElementById("assistant-run-status") ?? stepHeading.current)?.focus();
    }
    wasActive.current = assistant.active;
  }, [assistant.active]);

  if (items.isLoading) return <LoadingBlock lines={6} label="Loading review items" />;
  if (items.isError || !items.data) {
    return <ErrorPanel title="The review items did not load" message={errorMessage(items.error)} onRetry={() => items.refetch()} />;
  }
  if (!list) return null;
  if (list.length === 0) {
    return (
      <EmptyState
        title="Nothing to review"
        description="This run left no review items: every row and link it made was settled by the run itself."
      />
    );
  }

  if (ws.step === null) return <LoadingBlock lines={6} label="Loading your review" />;
  const step: Step = ws.step;
  const tally = reviewTally(list, decisions.byRef);
  const suggested = suggestedCount(list, suggestions.byRef);
  const goTo = (s: Step) => {
    patch({ step: s });
    setFocusStep(true);
  };
  const { maxItems, maxMessageChars: maxChars } = chosen;

  const start = (scope: AssistantScope, opts: { message?: string | null; conversationId?: string | null } = {}) => {
    if (!provider || assistant.active) return;
    patch({ step: "run" });
    assistant.start({ provider: provider.id, model: chosen.model, message: opts.message ?? null, conversationId: opts.conversationId ?? null, scope });
  };
  // A rejected key belongs to the provider the last run used: another provider's key is not suspect.
  const lastBadKey = assistant.errors.some((e) => e.kind === "bad_key") && (!assistant.started || assistant.started.provider === provider?.id);

  const stepStatus: Record<Step, string> = {
    connect: !provider
      ? "Loading providers"
      : assistant.active
        ? `${provider.label} key in use by the run`
        : hasKey
          ? `${provider.label} key set`
          : "No key yet",
    run: assistant.active
      ? assistant.progress
        ? `Working: ${assistant.progress.handled} of ${assistant.progress.listed}`
        : "Starting"
      : assistant.done
        ? `Last run: ${assistant.done.handled} of ${assistant.done.listed} suggested`
        : lastBadKey
          ? "Key rejected"
          : "Not run in this visit",
    decide: decisions.isSuccess ? `${tally.undecided} of ${tally.total} left to decide` : "Loading decisions",
  };
  const stepDone: Record<Step, boolean> = {
    connect: hasKey && !lastBadKey,
    run: !!assistant.done && assistant.done.reason === "finished",
    decide: decisions.isSuccess && tally.undecided === 0,
  };

  return (
    <div className="space-y-5" data-testid="assistant-review">
      <ProgressHeader
        total={list.length}
        suggested={suggested}
        suggestionsReady={suggestions.isSuccess}
        tally={tally}
        decisionsReady={decisions.isSuccess}
        assistant={assistant}
        flaggedTotal={flaggedTotal}
      />

      <nav aria-label="Assistant review steps" data-testid="review-steps">
        <ol className="grid gap-2 sm:grid-cols-3">
          {STEPS.map((s, i) => {
            const current = s.id === step;
            const done = stepDone[s.id];
            // The provider and key cannot change while a run is going (as "Change provider or key" in step 2).
            const locked = s.id === "connect" && assistant.active && !current;
            return (
              <li key={s.id} className="min-w-0">
                <button
                  type="button"
                  onClick={() => goTo(s.id)}
                  disabled={locked}
                  aria-current={current ? "step" : undefined}
                  className={cn(
                    "flex w-full items-start gap-3 rounded border px-3 py-2 text-left disabled:cursor-not-allowed disabled:opacity-60",
                    current ? "border-ph-navy bg-neutral-100" : "border-neutral-200 bg-white hover:bg-neutral-50",
                  )}
                >
                  <span
                    aria-hidden
                    className={cn(
                      "mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold tabular-nums",
                      current
                        ? "border-ph-navy bg-ph-navy text-white"
                        : done
                          ? "border-success bg-success-bg text-success"
                          : "border-neutral-300 bg-white text-neutral-700",
                    )}
                  >
                    {done && !current ? <Check className="h-3.5 w-3.5" /> : i + 1}
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-neutral-900">{s.title}</span>
                    <span className="block text-xs text-neutral-500">{stepStatus[s.id]}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      </nav>

      <h2 ref={stepHeading} tabIndex={-1} className="sr-only">
        Step {STEPS.findIndex((s) => s.id === step) + 1}: {STEPS.find((s) => s.id === step)?.title}
      </h2>

      {step === "connect" && (
        <ConnectStep
          chosen={chosen}
          badKey={lastBadKey && !assistant.active}
          onKeyApplied={() => {
            // A new key starts clean: the last run's "key rejected" state belongs to the old key (S2).
            if (!assistant.active) assistant.reset();
          }}
          onReady={() => goTo("run")}
          onSkip={() => goTo("decide")}
        />
      )}
      {step === "run" && (
        <RunStep
          items={list}
          suggestions={suggestions.byRef}
          chosen={chosen}
          hasKey={hasKey}
          assistant={assistant}
          maxItems={maxItems}
          maxChars={maxChars}
          ws={ws}
          checkedRefs={checkedShown}
          patch={patch}
          start={start}
          goTo={goTo}
        />
      )}
      {step === "decide" && (
        <DecideStep
          jobId={jobId}
          items={list}
          suggestions={suggestions}
          decisions={decisions}
          assistant={assistant}
          hasKey={hasKey}
          maxItems={maxItems}
          ws={ws}
          patch={patch}
          goTo={goTo}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Step 1: provider, model and key
// ---------------------------------------------------------------------------

function ConnectStep({
  chosen,
  badKey,
  onKeyApplied,
  onReady,
  onSkip,
}: {
  chosen: ChosenProvider;
  badKey: boolean;
  onKeyApplied: () => void;
  onReady: () => void;
  onSkip: () => void;
}) {
  const keys = useProviderKey();
  const { list, provider, model, loading, error } = chosen;
  const [draft, setDraft] = useState("");
  const [replacing, setReplacing] = useState(false);
  // A typed key belongs to the provider it was typed for: when the provider changes, drop the draft so one
  // provider's key is never saved under (and sent to) another.
  const providerId = provider?.id ?? null;
  const [draftFor, setDraftFor] = useState(providerId);
  if (draftFor !== providerId) {
    setDraftFor(providerId);
    setDraft("");
    setReplacing(false);
  }
  const has = provider ? keys.hasKey(provider.id) : false;
  const showInput = !!provider?.needsKey && (!has || replacing || badKey);

  const applyKey = () => {
    if (!provider || !draft.trim() || draftFor !== provider.id) return;
    keys.setKey(provider.id, draft);
    setDraft("");
    setReplacing(false);
    onKeyApplied();
    onReady();
  };

  return (
    <Panel
      id="assistant-connect"
      title="Connect your assistant"
      description="The assistant runs on your own account with a provider. Choose the provider and model, then paste your API key."
    >
      {loading ? (
        <LoadingBlock lines={3} label="Loading providers" />
      ) : error || !provider ? (
        <ErrorPanel title="The provider list did not load" message={errorMessage(error)} />
      ) : (
        <div className="space-y-5">
          <fieldset>
            <legend className="mb-2 text-sm font-medium text-neutral-900">Provider</legend>
            <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {list.map((p) => {
                const on = p.id === provider.id;
                return (
                  <label
                    key={p.id}
                    className={cn(
                      "flex cursor-pointer items-center gap-3 rounded border px-3 py-2.5 text-sm focus-within:ring-2 focus-within:ring-ph-navy focus-within:ring-offset-2",
                      on ? "border-ph-navy bg-neutral-100" : "border-neutral-200 bg-white hover:bg-neutral-50",
                    )}
                  >
                    <input
                      type="radio"
                      name="assistant-provider"
                      value={p.id}
                      aria-label={p.label}
                      checked={on}
                      onChange={() => keys.setProvider(p.id)}
                      className="accent-ph-navy focus-visible:ring-0 focus-visible:ring-offset-0"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium text-neutral-900">{p.label}</span>
                      <span className="block text-xs text-neutral-500">{keys.hasKey(p.id) ? "Key set for this tab" : p.needsKey ? "Needs your key" : "Needs no key"}</span>
                    </span>
                    {keys.hasKey(p.id) && <KeyRound aria-hidden className="h-4 w-4 text-success" />}
                  </label>
                );
              })}
            </div>
          </fieldset>

          <div className="space-y-1">
            <Label htmlFor="assistant-model">Model</Label>
            <Select value={model ?? ""} onValueChange={(v) => keys.setModel(v)}>
              <SelectTrigger id="assistant-model" aria-label="Model" className="w-80 max-w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {provider.models.map((m) => (
                  <SelectItem key={m.id} value={m.id}>
                    {m.label}
                    {m.id === provider.defaultModel ? " (default)" : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {badKey && (
            <Note tone="danger" title="Your key was rejected" testId="connect-bad-key">
              {provider.label} did not accept the key used for the last run. Paste a different key below; nothing was suggested with the rejected one.
            </Note>
          )}

          {!provider.needsKey ? (
            <p className="text-sm text-neutral-700" data-testid="key-state">This provider needs no key.</p>
          ) : !showInput ? (
            <div className="flex flex-wrap items-center gap-3 rounded border border-success-border bg-success-bg px-4 py-3">
              <KeyRound aria-hidden className="h-4 w-4 text-success" />
              <p className="flex-1 text-sm text-neutral-900" data-testid="key-state">
                A key for {provider.label} is set for this tab. It is not shown, and it is gone when you reload.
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
            <div className="space-y-2">
              <Label htmlFor="assistant-key-input">{has ? `New key for ${provider.label}` : `Your ${provider.label} API key`}</Label>
              <div className="flex flex-wrap items-center gap-3">
                <Input
                  id="assistant-key-input"
                  type="password"
                  autoComplete="new-password"
                  data-1p-ignore=""
                  data-lpignore="true"
                  data-form-type="other"
                  spellCheck={false}
                  className="w-96 max-w-full"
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
                <Button type="button" disabled={!draft.trim()} onClick={applyKey}>
                  Use this key
                </Button>
                {has && !badKey && (
                  <Button type="button" variant="secondary" onClick={() => { setReplacing(false); setDraft(""); }}>
                    Keep the current key
                  </Button>
                )}
              </div>
              <p className="text-xs text-neutral-500" data-testid={has ? undefined : "key-state"}>
                {has ? "The current key stays until you use a new one." : `No key is set for ${provider.label}.`} Your key is kept in this tab's
                memory only and sent with each assistant run. It is never saved, and it is gone when you reload.
              </p>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3 border-t border-neutral-200 pt-4">
            <Button onClick={onReady} disabled={(!has && provider.needsKey) || badKey}>
              Next: run the assistant
            </Button>
            <Button variant="link" onClick={onSkip}>
              Skip the assistant and decide by hand
            </Button>
          </div>
        </div>
      )}
    </Panel>
  );
}
