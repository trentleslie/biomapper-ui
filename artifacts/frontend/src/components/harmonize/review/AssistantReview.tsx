// The Review stage's assistant review, as a conversation (design 8.6). The researcher writes to the assistant: which
// items (the scope) and what they want (the message). Each reply streams in under the request: its steps, any text it
// writes, and one card per suggestion, tied to its item, carrying the evidence and the controls to decide it.
// Follow-ups continue the same conversation. Beside it: how much review is left, every item, and the download.
//
// Shared logic used unchanged: useProviderKey (the key, in memory only, M1), useAssistantRun, the review hooks and
// lib/review-decisions. Model output and every cohort or knowledge-graph name is a plain text node (M7). A suggestion
// is always labelled as the assistant's, never as BioMapper's resolution or the researcher's decision (M6).

import { forwardRef, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { CheckCheck, KeyRound, ListChecks, MessageSquarePlus, Undo2 } from "lucide-react";
import type { AssistantProvider, AssistantRunRequest, HarmonizeRunStatus, HarmonizeReviewItemSummary } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useProviderKey } from "@/contexts/provider-key-context";
import { useAssistantRun } from "@/hooks/use-assistant-run";
import { useAllReviewItems, useAssistantProviders, useReviewDecisions, useReviewSuggestions } from "@/hooks/use-review";
import { isActive } from "@/lib/assistant-stream";
import { errorMessage, plural } from "@/lib/harmonize";
import { EmptyState, ErrorPanel, LoadingBlock } from "../common";
import { Composer } from "./Composer";
import {
  addAsk,
  addShow,
  bulkSentence,
  conversations,
  endSentence,
  interruptLive,
  lastAsk,
  reviewTally,
  scopeCounts,
  scopeProblem,
  scopeRequest,
  scopeSentence,
  suggestedRefs,
  syncLiveRun,
  turnId,
  type AskTurn,
  type Conversation,
  type ScopeChoice,
} from "./conversation";
import { ProgressPanel } from "./ProgressPanel";
import { AskTurnView, Bubble, ShowTurnView, type ThreadContext } from "./Thread";

export function AssistantReview({ run }: { run: HarmonizeRunStatus }) {
  if (run.kind === "harmonize_results") {
    return (
      <EmptyState
        title="No review items"
        description="This run harmonized two finished mapping jobs, so there are no review items for the assistant."
      />
    );
  }
  return <ConversationView jobId={run.jobId} />;
}

function useConversation(jobId: string) {
  const get = useCallback(() => conversations.get(jobId), [jobId]);
  const convo = useSyncExternalStore(conversations.subscribe, get, get);
  const update = useCallback((fn: (c: Conversation) => Conversation) => conversations.update(jobId, fn), [jobId]);
  return { convo, update, reset: () => conversations.reset(jobId) };
}

function ConversationView({ jobId }: { jobId: string }) {
  const items = useAllReviewItems(jobId);
  const suggestions = useReviewSuggestions(jobId);
  const decisions = useReviewDecisions(jobId);
  const providers = useAssistantProviders();
  const chosenProvider = useChosenProvider();
  const runState = useAssistantRun(jobId);
  const { convo, update, reset } = useConversation(jobId);

  const maxItems = providers.data?.maxItems ?? 50;
  const maxChars = providers.data?.maxMessageChars ?? 2000;
  const list = useMemo(() => items.data?.items ?? [], [items.data]);
  const itemsByRef = useMemo(() => new Map(list.map((i) => [i.ref, i] as [string, HarmonizeReviewItemSummary])), [list]);
  const chosen = useMemo(() => new Set(convo.chosen), [convo.chosen]);
  const counts = items.data && suggestions.isSuccess ? scopeCounts(list, suggestions.byRef, chosen) : null;
  const decisionsReady = decisions.isSuccess;
  const tally = reviewTally(list, decisions.byRef, suggestions.byRef);

  // A conversation left live by an earlier visit: that run was cancelled when its page closed.
  const mountedLive = useRef(convo.liveTurnId);
  useEffect(() => {
    if (mountedLive.current && !isActive(runState.status)) update(interruptLive);
    // Leaving the page cancels the live run (useAssistantRun closes its stream); the turn says so.
    return () => update(interruptLive);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobId]);

  // Copy the live run into its turn as it streams. A terminal state counts only after this turn has been active, so
  // the last run's leftover state never lands in a new turn.
  const seenActive = useRef(false);
  useEffect(() => {
    if (!convo.liveTurnId) return;
    const active = isActive(runState.status);
    if (active) seenActive.current = true;
    if (!seenActive.current) return;
    const { active: _a, start: _s, stop: _st, cancel: _c, reset: _r, ...state } = runState;
    update((c) => syncLiveRun(c, state, !active));
    if (!active) seenActive.current = false;
    // The hook returns a new object each render; the state's own fields are replaced only when an event arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runState.status, runState.events, runState.requestError, runState.progress, runState.done, runState.started, convo.liveTurnId]);

  // Thread scrolling: follow new content while the reader is at the bottom; jump to a card on request.
  const threadRef = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const onThreadScroll = () => {
    const el = threadRef.current;
    if (el) atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };
  const scrollToEnd = () => {
    const el = threadRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  };
  useEffect(() => {
    if (atBottom.current) scrollToEnd();
  }, [convo.turns]);

  const [highlight, setHighlight] = useState<string | null>(null);
  useEffect(() => {
    if (!highlight) return;
    const t = setTimeout(() => setHighlight(null), 2500);
    return () => clearTimeout(t);
  }, [highlight]);

  const composerRef = useRef<HTMLTextAreaElement>(null);
  const connectRef = useRef<HTMLDivElement>(null);
  const [connectOpen, setConnectOpen] = useState(false);

  const setDraft = (patch: Partial<Conversation["draft"]>) => update((c) => ({ ...c, draft: { ...c.draft, ...patch } }));
  const setChosen = (next: Set<string>) => update((c) => ({ ...c, chosen: [...next] }));

  const show = (refs: string[]) => {
    if (refs.length === 1) {
      const cards = threadRef.current?.querySelectorAll<HTMLElement>(`[data-ref="${CSS.escape(refs[0])}"]`);
      const card = cards && cards.length ? cards[cards.length - 1] : null;
      if (card) {
        card.scrollIntoView({ block: "nearest", behavior: "smooth" });
        card.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
        setHighlight(refs[0]);
        return;
      }
    }
    const names = refs.map((r) => itemsByRef.get(r)?.label || r);
    const text = refs.length === 1 ? `Show me “${names[0]}”.` : `Show me ${plural(refs.length, "item")}: ${names.slice(0, 3).join(", ")}${refs.length > 3 ? ", …" : ""}.`;
    atBottom.current = true;
    update((c) => addShow(c, { type: "show", id: turnId("show"), at: new Date().toISOString(), text, refs }));
  };

  const askAbout = (ref: string) => {
    setChosen(new Set([ref]));
    setDraft({ scope: "chosen" });
    composerRef.current?.focus();
  };
  const askChosen = () => {
    setDraft({ scope: "chosen" });
    composerRef.current?.focus();
  };

  const following = !!convo.conversationId;
  const scope = convo.draft.scope;
  const blocked = !chosenProvider.provider
    ? chosenProvider.loading
      ? "Loading the providers."
      : "The provider list did not load."
    : chosenProvider.missingKey
      ? `Enter a key for ${chosenProvider.provider.label} in “Connect your model” first.`
      : !counts
        ? "Loading the review items."
        : scopeProblem(scope, counts, maxItems);

  const send = () => {
    const provider = chosenProvider.provider;
    if (!provider || !counts || blocked || runState.active) return;
    const request: AssistantRunRequest = {
      provider: provider.id,
      model: chosenProvider.model,
      message: convo.draft.message.trim() || null,
      conversationId: convo.conversationId,
      scope: scopeRequest(scope, chosen, list.map((i) => i.ref)),
    };
    const turn: AskTurn = {
      type: "ask",
      id: turnId("ask"),
      at: new Date().toISOString(),
      message: convo.draft.message.trim(),
      scope,
      scopeText: scopeSentence(scope, counts, maxItems),
      providerLabel: provider.label,
      model: chosenProvider.modelLabel ?? "",
      run: null,
      interrupted: false,
    };
    seenActive.current = false;
    atBottom.current = true;
    update((c) => ({ ...addAsk(c, turn), draft: { message: "", scope: c.draft.scope } }));
    runState.start(request);
  };

  const newConversation = () => {
    if (runState.active) return;
    runState.reset();
    reset();
  };

  const ctx: ThreadContext = {
    jobId,
    itemsByRef,
    suggestionsByRef: suggestions.byRef,
    decisionsByRef: decisions.byRef,
    decisions,
    decisionsReady,
    highlight,
    maxItems,
    onAsk: askAbout,
    providerName: (id) => chosenProvider.list.find((p) => p.id === id)?.label ?? id,
  };

  const last = lastAsk(convo);
  const liveStatus = (() => {
    const r = convo.liveTurnId ? runState : last?.run;
    if (!r) return "";
    if (isActive(r.status)) return r.progress ? `Assistant working: ${r.progress.handled} of ${r.progress.listed} handled.` : "Assistant starting.";
    return endSentence(r) ?? (r.requestError ? `The assistant could not run: ${r.requestError}` : "");
  })();

  if (items.isLoading) return <LoadingBlock lines={6} label="Loading review items" />;
  if (items.isError || !items.data) return <ErrorPanel title="Review items did not load" message={errorMessage(items.error)} onRetry={() => items.refetch()} />;
  if (list.length === 0) {
    return <EmptyState title="Nothing to review" description="This run settled every item: it left no review items for you or the assistant." />;
  }
  const earlier = suggestions.isSuccess ? suggestions.byRef.size : 0;

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]" data-testid="assistant-review">
      <section aria-labelledby="conversation-title" className="flex min-w-0 flex-col self-start rounded border border-neutral-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-200 px-4 py-3">
          <div>
            <h2 id="conversation-title" className="text-base font-semibold text-neutral-900">
              Review with the assistant
            </h2>
            <p className="text-xs text-neutral-500">The assistant suggests; you decide. Your decisions change no identifier, link or flag.</p>
          </div>
        </div>

        <div
          ref={threadRef}
          onScroll={onThreadScroll}
          tabIndex={0}
          role="region"
          aria-label="Conversation"
          className="scroll-visible h-[min(70vh,56rem)] min-h-[26rem] px-4 py-4"
          data-testid="thread"
        >
          <ol className="space-y-6">
            <li>
              <Bubble who="app">
                <div className="space-y-3">
                  <div className="rounded-lg rounded-tl-sm border border-neutral-200 bg-neutral-50 px-3 py-2 text-sm text-neutral-800">
                    <p>
                      This run left <strong>{plural(list.length, "item")}</strong> that it could not settle:{" "}
                      {plural(items.data.items.filter((i) => i.kind === "row").length, "row")} with a weak match and{" "}
                      {plural(items.data.items.filter((i) => i.kind === "link").length, "link")} that may join different things.
                    </p>
                    <p className="mt-1">
                      Connect your model, then tell the assistant which items to look at and anything it should know. It suggests an answer with a reason for each
                      one; you decide, item by item or in bulk.
                    </p>
                    {earlier > 0 && (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <span>{plural(earlier, "item")} already {earlier === 1 ? "has" : "have"} a suggestion from an earlier request.</span>
                        <Button size="sm" variant="secondary" onClick={() => show(list.filter((i) => suggestions.byRef.has(i.ref)).map((i) => i.ref))}>
                          Show {earlier === 1 ? "it" : "them"}
                        </Button>
                      </div>
                    )}
                    {suggestions.isError && <p className="mt-2 text-danger">The suggestions did not load: {errorMessage(suggestions.error)}</p>}
                    {decisions.isError && (
                      <p className="mt-2 text-danger">
                        Your decisions did not load: {errorMessage(decisions.error)}{" "}
                        <Button size="sm" variant="link" onClick={() => decisions.refetch()}>
                          Try again
                        </Button>
                      </p>
                    )}
                  </div>
                  <ConnectCard ref={connectRef} open={connectOpen} onOpenChange={setConnectOpen} />
                </div>
              </Bubble>
            </li>

            {convo.turns.map((t, i) =>
              t.type === "show" ? (
                <ShowTurnView key={t.id} turn={t} ctx={ctx} />
              ) : (
                <AskTurnView
                  key={t.id}
                  turn={t}
                  ctx={ctx}
                  live={convo.liveTurnId === t.id}
                  onStop={runState.stop}
                  followUps={
                    t === last && i >= 0 ? (
                      <FollowUps
                        turn={t}
                        ctx={ctx}
                        unsuggested={counts?.unsuggested ?? 0}
                        onAskUnsuggested={() => {
                          setDraft({ scope: "unsuggested" });
                          composerRef.current?.focus();
                        }}
                        onChoose={(refs) => setChosen(new Set(refs))}
                        onFixKey={() => {
                          setConnectOpen(true);
                          connectRef.current?.scrollIntoView({ block: "nearest" });
                          connectRef.current?.focus();
                        }}
                      />
                    ) : null
                  }
                />
              ),
            )}
          </ol>
        </div>

        <p className="sr-only" aria-live="polite" data-testid="live-status">
          {liveStatus}
        </p>

        <Composer
          ref={composerRef}
          message={convo.draft.message}
          onMessage={(m) => setDraft({ message: m })}
          scope={scope}
          onScope={(s: ScopeChoice) => setDraft({ scope: s })}
          counts={counts}
          maxChars={maxChars}
          maxItems={maxItems}
          active={runState.active}
          stopping={runState.status === "stopping"}
          blocked={blocked}
          following={following}
          onSend={send}
          onStop={runState.stop}
          onNewConversation={newConversation}
          canReset={convo.turns.length > 0}
        />
      </section>

      <div className="lg:sticky lg:top-4 lg:self-start">
        <ProgressPanel
          jobId={jobId}
          items={list}
          tally={tally}
          decisionsReady={decisionsReady}
          suggestionsReady={suggestions.isSuccess}
          decisionsByRef={decisions.byRef}
          suggestionsByRef={suggestions.byRef}
          decisions={decisions}
          chosen={chosen}
          setChosen={setChosen}
          onShow={show}
          onAskChosen={askChosen}
          maxItems={maxItems}
        />
      </div>
    </div>
  );
}

/** One-click next steps under the latest reply. */
function FollowUps({
  turn,
  ctx,
  unsuggested,
  onAskUnsuggested,
  onChoose,
  onFixKey,
}: {
  turn: AskTurn;
  ctx: ThreadContext;
  unsuggested: number;
  onAskUnsuggested: () => void;
  onChoose: (refs: string[]) => void;
  onFixKey: () => void;
}) {
  const run = turn.run;
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [undo, setUndo] = useState<string[] | null>(null);
  if (!run) return null;
  const refs = suggestedRefs(run.events);
  const undecided = refs.filter((r) => !ctx.decisionsByRef.has(r));
  const badKey = run.errors.some((e) => e.kind === "bad_key");
  const busy = !ctx.decisionsReady || ctx.decisions.writing;

  const acceptAll = async () => {
    setMessage(null);
    setUndo(null);
    try {
      const res = await ctx.decisions.bulkDecide({ refs: undecided, status: "settled", useSuggestion: true });
      setMessage({ tone: "ok", text: bulkSentence("Accepted the assistant's suggestions", res.decisions.length, res.skipped.length) });
      setUndo(res.decisions.map((d) => d.ref));
    } catch (err) {
      setMessage({ tone: "error", text: `Accepting the suggestions failed: ${errorMessage(err)}` });
    }
  };
  const undoAll = async () => {
    if (!undo) return;
    setMessage(null);
    try {
      await ctx.decisions.clearDecisions(undo);
      setMessage({ tone: "ok", text: `Undone: ${plural(undo.length, "item")} have no decision again.` });
      setUndo(null);
    } catch (err) {
      setMessage({ tone: "error", text: `Undo failed: ${errorMessage(err)}` });
    }
  };

  return (
    <div className="space-y-2" data-testid="follow-ups">
      <div className="flex flex-wrap gap-2">
        {badKey && (
          <Button size="sm" onClick={onFixKey}>
            Replace the key
          </Button>
        )}
        {undecided.length > 0 && (
          <Button size="sm" variant="secondary" disabled={busy} onClick={acceptAll}>
            <CheckCheck aria-hidden />
            Accept the {plural(undecided.length, "suggestion")} on undecided items
          </Button>
        )}
        {refs.length > 0 && (
          <Button size="sm" variant="ghost" onClick={() => onChoose(refs)}>
            <ListChecks aria-hidden />
            Choose these {plural(refs.length, "item")}
          </Button>
        )}
        {unsuggested > 0 && !badKey && (
          <Button size="sm" variant="ghost" onClick={onAskUnsuggested}>
            <MessageSquarePlus aria-hidden />
            Ask about the {plural(unsuggested, "item")} with no suggestion yet
          </Button>
        )}
      </div>
      {message && (
        <div className="flex flex-wrap items-center gap-2">
          <p role={message.tone === "error" ? "alert" : "status"} className={message.tone === "error" ? "text-sm text-danger" : "text-sm text-neutral-700"} data-testid="bulk-message">
            {message.text}
          </p>
          {undo && undo.length > 0 && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={undoAll}>
              <Undo2 aria-hidden />
              Undo
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// "Connect your model": provider, model and key, the first message of the conversation. The key goes only into the
// shared in-memory key context (M1): never storage, a URL or a log, and it is never shown.
// ---------------------------------------------------------------------------

const SELECT =
  "h-9 rounded border border-neutral-300 bg-white px-2 text-sm text-neutral-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ph-navy";

export interface ChosenProvider {
  list: AssistantProvider[];
  provider: AssistantProvider | null;
  model: string | null;
  modelLabel: string | null;
  loading: boolean;
  error: unknown;
  refetch: () => void;
  /** A key is needed and none is set. */
  missingKey: boolean;
}

/** The provider and model chosen in the shared key context, falling back to the first provider and its default model. */
export function useChosenProvider(): ChosenProvider {
  const q = useAssistantProviders();
  const keys = useProviderKey();
  const list = q.data?.providers ?? [];
  const provider = list.find((p) => p.id === keys.provider) ?? list[0] ?? null;
  const model = provider ? (provider.models.some((m) => m.id === keys.model) ? keys.model : provider.defaultModel) : null;
  const modelLabel = provider?.models.find((m) => m.id === model)?.label ?? model;
  return {
    list,
    provider,
    model,
    modelLabel,
    loading: q.isLoading,
    error: q.error,
    refetch: () => void q.refetch(),
    missingKey: !!provider?.needsKey && !keys.hasKey(provider.id),
  };
}

export const ConnectCard = forwardRef<HTMLDivElement, { open: boolean; onOpenChange: (open: boolean) => void }>(function ConnectCard(
  { open, onOpenChange },
  ref,
) {
  const keys = useProviderKey();
  const chosen = useChosenProvider();
  const { list, provider, model, modelLabel } = chosen;
  const [draft, setDraft] = useState("");
  const [replacing, setReplacing] = useState(false);
  // A typed key belongs to the provider it was typed for: when the provider changes, drop the draft.
  const providerId = provider?.id ?? null;
  const [draftFor, setDraftFor] = useState(providerId);
  if (draftFor !== providerId) {
    setDraftFor(providerId);
    setDraft("");
    setReplacing(false);
  }
  const has = provider ? keys.hasKey(provider.id) : false;
  const ready = !!provider && (!provider.needsKey || has);
  const expanded = open || !ready;

  const applyKey = () => {
    if (!provider || !draft.trim() || draftFor !== provider.id) return;
    keys.setKey(provider.id, draft);
    setDraft("");
    setReplacing(false);
  };

  return (
    <div ref={ref} tabIndex={-1} className="rounded border border-neutral-200 bg-white" data-testid="connect-card" aria-labelledby="connect-title">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <KeyRound aria-hidden size={16} className="shrink-0 text-ph-navy" />
          <p id="connect-title" className="text-sm font-semibold text-neutral-900">
            {ready ? "Your model" : "Connect your model"}
          </p>
          {ready && provider && (
            <p className="truncate text-sm text-neutral-600" data-testid="key-state">
              {provider.label} · {modelLabel} · {provider.needsKey ? "key set for this tab" : "needs no key"}
            </p>
          )}
        </div>
        {ready && (
          <Button size="sm" variant="ghost" aria-expanded={expanded} onClick={() => onOpenChange(!open)}>
            {open ? "Done" : "Change model or key"}
          </Button>
        )}
      </div>

      {expanded && (
        <div className="space-y-4 border-t border-neutral-200 px-4 py-4">
          <p className="text-sm text-neutral-600">
            The assistant runs on your own account with Anthropic, OpenAI, Google Gemini or OpenRouter. Your key stays in this tab's memory: it is
            sent with each request to the assistant, never saved, and gone when you reload.
          </p>
          {chosen.loading ? (
            <LoadingBlock lines={2} label="Loading providers" />
          ) : chosen.error || !provider ? (
            <ErrorPanel title="The provider list did not load" message={errorMessage(chosen.error)} onRetry={chosen.refetch} />
          ) : (
            <>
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
                        {m.id === provider.defaultModel ? " (default)" : ""}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {!provider.needsKey ? (
                <p className="text-sm text-neutral-700">This provider needs no key.</p>
              ) : has && !replacing ? (
                <div className="flex flex-wrap items-center gap-3">
                  <p className="text-sm text-neutral-700">A key for {provider.label} is set for this tab. It is not shown.</p>
                  <Button variant="secondary" size="sm" onClick={() => setReplacing(true)}>
                    Replace key
                  </Button>
                  <Button variant="secondary" size="sm" onClick={() => keys.clearKey(provider.id)}>
                    Clear key
                  </Button>
                </div>
              ) : (
                // Not a <form> and no submit: a password field in a submitted form makes browsers offer to save the key
                // (browser storage, M1). Enter applies the key instead.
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
                          applyKey();
                        }
                      }}
                    />
                  </div>
                  <Button type="button" size="sm" disabled={!draft.trim()} onClick={applyKey}>
                    Use this key
                  </Button>
                  {has && (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setReplacing(false);
                        setDraft("");
                      }}
                    >
                      Keep the current key
                    </Button>
                  )}
                  {!has && (
                    <p className="w-full text-xs text-neutral-500" data-testid="key-state">
                      No key is set for {provider.label}.
                    </p>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
});
