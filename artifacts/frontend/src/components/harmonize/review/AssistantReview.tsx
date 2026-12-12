// The Review stage's assistant review, as one table (team larch). Every review item of the run sits in one dense,
// sortable, filterable table. The assistant, run on the researcher's own key, fills the suggestion column live;
// the researcher decides in bulk by filter or by checked rows, and opens any row in place for its evidence.
//
// Shared logic used unchanged: useProviderKey (contexts/provider-key-context), useAssistantRun
// (hooks/use-assistant-run, owned by ReviewStage so a run survives switching Review tabs), the review hooks
// (hooks/use-review) and lib/review-decisions.
//
// Every piece of model output (reasons, assistant text, tool messages) and of cohort or knowledge-graph text is
// rendered as a plain text node: never HTML, Markdown or a link (M7). A suggestion is always labelled as the
// assistant's, never as BioMapper's resolution or the researcher's decision (M6). The key lives only in the shared
// in-memory context (M1).

import { useEffect, useMemo, useRef, useState } from "react";
import { KeyRound } from "lucide-react";
import type { AssistantProvider, HarmonizeRunStatus } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useProviderKey } from "@/contexts/provider-key-context";
import type { UseAssistantRun } from "@/hooks/use-assistant-run";
import { useAllReviewItems, useAssistantProviders, useReviewDecisions, useReviewSuggestions } from "@/hooks/use-review";
import { errorMessage } from "@/lib/harmonize";
import { EmptyState, ErrorPanel, LoadingBlock } from "../common";
import { AssistantBar } from "./AssistantBar";
import { useJobMemory } from "./job-memory";
import { ReviewTable } from "./ReviewTable";
import { buildRows, DEFAULT_VIEW, liveStates, mergeSuggestions, visibleRows, type TableView } from "./table-model";

export const FIELD_SELECT =
  "h-9 rounded border border-neutral-300 bg-white px-2 text-sm text-neutral-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ph-navy disabled:opacity-50";

export function AssistantReview({ run, assistant }: { run: HarmonizeRunStatus; assistant: UseAssistantRun }) {
  if (run.kind === "harmonize_results") {
    return (
      <EmptyState
        title="No review items"
        description="This run harmonized two finished mapping jobs, so there are no review items for the assistant."
      />
    );
  }
  return <ReviewWorkspace jobId={run.jobId} assistant={assistant} />;
}

function ReviewWorkspace({ jobId, assistant }: { jobId: string; assistant: UseAssistantRun }) {
  const items = useAllReviewItems(jobId);
  const suggestions = useReviewSuggestions(jobId);
  const decisions = useReviewDecisions(jobId);
  const [view, setView] = useJobMemory<TableView>(jobId, "view", DEFAULT_VIEW);
  const [selected, setSelected] = useJobMemory<string[]>(jobId, "selected", []);
  const [keyEditRequest, setKeyEditRequest] = useState(0);

  const merged = useMemo(() => mergeSuggestions(suggestions.byRef, assistant.suggestions), [suggestions.byRef, assistant.suggestions]);
  const rows = useMemo(() => buildRows(items.data?.items ?? [], merged, decisions.byRef), [items.data, merged, decisions.byRef]);
  const shown = useMemo(() => visibleRows(rows, view), [rows, view]);
  const live = useMemo(() => liveStates(assistant, assistant.active), [assistant]);

  // Checked refs that are no longer review items of this run (none should be) are dropped quietly.
  const known = useMemo(() => new Set(rows.map((r) => r.item.ref)), [rows]);
  const checked = useMemo(() => (items.data ? selected.filter((r) => known.has(r)) : selected), [items.data, selected, known]);

  return (
    <div className="space-y-4" data-testid="assistant-review">
      <section aria-labelledby="assistant-title" className="rounded border border-neutral-200 bg-white">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-neutral-200 px-5 py-3">
          <h2 id="assistant-title" className="text-base font-semibold text-neutral-900">
            Assistant
          </h2>
          <p className="text-sm text-neutral-500">
            Runs on your own key. It suggests an answer with a reason for each item; it never decides. You do, in the table below.
          </p>
        </div>
        <div className="space-y-3 px-5 py-3">
          <KeyRow editRequest={keyEditRequest} />
          <AssistantBar
            jobId={jobId}
            assistant={assistant}
            checkedRefs={checked}
            shownRefs={shown.map((r) => r.item.ref)}
            filtered={shown.length !== rows.length}
            itemsReady={items.isSuccess}
            onReplaceKey={() => setKeyEditRequest((n) => n + 1)}
          />
        </div>
      </section>

      {items.isLoading ? (
        <LoadingBlock lines={8} label="Loading review items" />
      ) : items.isError || !items.data ? (
        <ErrorPanel title="The review items did not load" message={errorMessage(items.error)} onRetry={() => items.refetch()} />
      ) : (
        <ReviewTable
          jobId={jobId}
          rows={rows}
          shown={shown}
          view={view}
          setView={setView}
          checked={checked}
          setChecked={setSelected}
          live={live}
          assistantActive={assistant.active}
          suggestions={suggestions}
          decisions={decisions}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Provider, model and key
// ---------------------------------------------------------------------------

export function useChosenProvider(): { list: AssistantProvider[]; provider: AssistantProvider | null; model: string | null; loading: boolean; error: unknown } {
  const q = useAssistantProviders();
  const keys = useProviderKey();
  const list = q.data?.providers ?? [];
  const provider = list.find((p) => p.id === keys.provider) ?? list[0] ?? null;
  const model = provider ? (provider.models.some((m) => m.id === keys.model) ? keys.model : provider.defaultModel) : null;
  return { list, provider, model, loading: q.isLoading, error: q.error };
}

function KeyRow({ editRequest }: { editRequest: number }) {
  const keys = useProviderKey();
  const providers = useAssistantProviders();
  const { list, provider, model, loading, error } = useChosenProvider();
  const [draft, setDraft] = useState("");
  const [replacing, setReplacing] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  // A typed key belongs to the provider it was typed for: when the provider changes, drop the draft and the
  // replace state so one provider's key is never saved under (and sent to) another.
  const providerId = provider?.id ?? null;
  const [draftFor, setDraftFor] = useState(providerId);
  if (draftFor !== providerId) {
    setDraftFor(providerId);
    setDraft("");
    setReplacing(false);
  }
  // Asked from elsewhere (a rejected key): open the field and put the cursor in it.
  const [seenRequest, setSeenRequest] = useState(editRequest);
  if (seenRequest !== editRequest) {
    setSeenRequest(editRequest);
    setReplacing(true);
  }
  useEffect(() => {
    if (editRequest > 0) inputRef.current?.focus();
  }, [editRequest]);

  const has = provider ? keys.hasKey(provider.id) : false;
  const applyKey = () => {
    if (!provider || !draft.trim() || draftFor !== provider.id) return;
    keys.setKey(provider.id, draft);
    setDraft("");
    setReplacing(false);
  };

  if (loading) return <LoadingBlock lines={1} label="Loading providers" />;
  if (error || !provider) {
    return (
      <ErrorPanel
        title="The provider list did not load"
        message={error ? errorMessage(error) : "The server offered no provider."}
        onRetry={() => providers.refetch()}
      />
    );
  }

  return (
    <div className="flex flex-wrap items-end gap-x-4 gap-y-3" data-testid="key-row">
      <div className="flex flex-col gap-1">
        <Label htmlFor="assistant-provider">Provider</Label>
        <select id="assistant-provider" className={FIELD_SELECT} value={provider.id} onChange={(e) => keys.setProvider(e.target.value)}>
          {list.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor="assistant-model">Model</Label>
        <select id="assistant-model" className={FIELD_SELECT} value={model ?? ""} onChange={(e) => keys.setModel(e.target.value)}>
          {provider.models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
              {m.id === provider.defaultModel ? " (default)" : ""}
            </option>
          ))}
        </select>
      </div>

      {!provider.needsKey ? (
        <p className="pb-2 text-sm text-neutral-700" data-testid="key-state">
          This provider needs no key.
        </p>
      ) : has && !replacing ? (
        <div className="flex flex-wrap items-center gap-2 pb-0.5">
          <span
            className="inline-flex h-9 items-center gap-2 rounded border border-success-border bg-success-bg px-3 text-sm text-success"
            data-testid="key-state"
          >
            <KeyRound aria-hidden size={14} /> Key set for {provider.label} (this tab only)
          </span>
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
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex flex-col gap-1">
            <Label htmlFor="assistant-key-input">{has ? `New key for ${provider.label}` : `Your ${provider.label} key`}</Label>
            <Input
              id="assistant-key-input"
              ref={inputRef}
              type="password"
              autoComplete="new-password"
              data-1p-ignore=""
              data-lpignore="true"
              data-form-type="other"
              spellCheck={false}
              className="w-72 max-w-full"
              placeholder={provider.keyHint}
              aria-describedby="assistant-key-help"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (draft.trim()) applyKey();
                }
                if (e.key === "Escape" && has) {
                  setReplacing(false);
                  setDraft("");
                }
              }}
            />
          </div>
          <Button type="button" size="sm" className="mb-0.5" disabled={!draft.trim()} onClick={applyKey}>
            Use this key
          </Button>
          {has && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="mb-0.5"
              onClick={() => {
                setReplacing(false);
                setDraft("");
              }}
            >
              Keep the current key
            </Button>
          )}
        </div>
      )}
      {provider.needsKey && (!has || replacing) && (
        <p id="assistant-key-help" className="w-full text-xs text-neutral-500">
          {!has && <span data-testid="key-state">No key is set for {provider.label}. </span>}
          The key stays in this tab's memory, is sent only with each assistant run, and is gone when you reload.
        </p>
      )}
    </div>
  );
}
