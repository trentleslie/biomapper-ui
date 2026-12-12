import { useEffect, useMemo, useRef } from "react";
import { ArrowRight, Loader2, Play, Square } from "lucide-react";
import type { AssistantScope, HarmonizeReviewItemSummary, ReviewSuggestion } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Textarea } from "@/components/ui/textarea";
import type { UseAssistantRun } from "@/hooks/use-assistant-run";
import { plural } from "@/lib/harmonize";
import { cn } from "@/lib/utils";
import { Note, Panel } from "../common";
import type { ChosenProvider } from "./AssistantReview";
import {
  ERROR_TITLE,
  feedEntry,
  percent,
  scopePreview,
  scopeRequest,
  startBlocker,
  type FeedEntry,
  type ScopeChoice,
  type Step,
  type WorkspaceState,
} from "./workspace";

const SCOPES: { id: ScopeChoice; title: string; help: string }[] = [
  { id: "unsuggested", title: "Items with no suggestion yet", help: "The usual choice. A second run reaches what an earlier one left." },
  { id: "all", title: "All review items", help: "Asks again about items that already have a suggestion." },
  { id: "row", title: "Rows only", help: "Weak matches: an entity with candidates to choose from." },
  { id: "link", title: "Links only", help: "Two linked rows that may not be the same thing." },
  { id: "checked", title: "The items I checked", help: "Check items in step 3, then come back here. Checked items its filters hide are not included." },
];

const TONE_DOT: Record<FeedEntry["tone"], string> = {
  neutral: "bg-neutral-300",
  info: "bg-info",
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
};

export function RunStep({
  items,
  suggestions,
  chosen,
  hasKey,
  assistant,
  maxItems,
  maxChars,
  ws,
  checkedRefs,
  patch,
  start,
  goTo,
}: {
  items: HarmonizeReviewItemSummary[];
  suggestions: Map<string, ReviewSuggestion>;
  chosen: ChosenProvider;
  hasKey: boolean;
  assistant: UseAssistantRun;
  maxItems: number;
  maxChars: number;
  ws: WorkspaceState;
  /** The checked items the Decide step's filters show: the "checked items" scope. */
  checkedRefs: string[];
  patch: (p: Partial<WorkspaceState>) => void;
  start: (scope: AssistantScope, opts?: { message?: string | null; conversationId?: string | null }) => void;
  goTo: (s: Step) => void;
}) {
  const { provider, model } = chosen;
  const modelLabel = provider?.models.find((m) => m.id === model)?.label ?? model ?? "";
  // Scope counts over every item, once per change of the items, suggestions or checked items (large runs, S8).
  const counts = useMemo(
    () => new Map(SCOPES.map((s) => [s.id, scopePreview(s.id, items, suggestions, checkedRefs, maxItems)])),
    [items, suggestions, checkedRefs, maxItems],
  );
  const preview = counts.get(ws.scope) ?? scopePreview(ws.scope, items, suggestions, checkedRefs, maxItems);
  const canContinue = !!assistant.conversationId && !assistant.active;
  const blocker = startBlocker({
    active: assistant.active,
    hasProvider: !!provider,
    needsKey: !!provider?.needsKey,
    hasKey,
    scope: ws.scope,
    checkedCount: checkedRefs.length,
    maxItems,
    matching: preview.matching,
    messageChars: ws.message.length,
    maxMessageChars: maxChars,
  });

  const run = () => {
    if (blocker) return;
    start(scopeRequest(ws.scope, checkedRefs), {
      message: ws.message.trim() || null,
      conversationId: canContinue && ws.continueConversation ? assistant.conversationId : null,
    });
  };
  const runLeftOut = () => {
    patch({ scope: "unsuggested" });
    start(
      { unsuggestedOnly: true },
      { message: ws.message.trim() || null, conversationId: canContinue && ws.continueConversation ? assistant.conversationId : null },
    );
  };

  // Several items can carry the same label: name each by its place in the run's impact order too.
  const labels = useMemo(() => new Map<string, string>(items.map((i, n) => [i.ref, `item ${n + 1} (${i.label || "no name"})`])), [items]);
  const keyRejected = assistant.errors.some((e) => e.kind === "bad_key");

  return (
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <Panel
        id="assistant-run"
        title="Run the assistant"
        description={`It reads each listed item and its stored evidence, then records a suggestion with a reason. It never decides: you do. One run lists at most ${maxItems} items.`}
      >
        <div className="space-y-5">
          <p className="text-sm text-neutral-700">
            Using <strong className="font-semibold text-neutral-900">{provider?.label ?? "no provider"}</strong>
            {modelLabel ? <>, {modelLabel}</> : null}.{" "}
            {provider?.needsKey && !hasKey ? <span className="text-danger">No key is set. </span> : null}
            <Button variant="link" onClick={() => goTo("connect")} disabled={assistant.active}>
              Change provider or key
            </Button>
          </p>

          <fieldset disabled={assistant.active}>
            <legend className="mb-2 text-sm font-medium text-neutral-900">Which items</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {SCOPES.map((s) => {
                const on = ws.scope === s.id;
                const count = counts.get(s.id)?.matching ?? 0;
                return (
                  <label
                    key={s.id}
                    className={cn(
                      "flex cursor-pointer items-start gap-3 rounded border px-3 py-2 text-sm focus-within:ring-2 focus-within:ring-ph-navy focus-within:ring-offset-2",
                      on ? "border-ph-navy bg-neutral-100" : "border-neutral-200 bg-white hover:bg-neutral-50",
                      assistant.active && "cursor-not-allowed opacity-60",
                    )}
                  >
                    <input
                      type="radio"
                      name="assistant-scope"
                      value={s.id}
                      aria-label={`${s.title}: ${count} ${count === 1 ? "item" : "items"}`}
                      aria-describedby={`scope-help-${s.id}`}
                      checked={on}
                      onChange={() => patch({ scope: s.id })}
                      className="mt-1 accent-ph-navy focus-visible:ring-0 focus-visible:ring-offset-0"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="font-medium text-neutral-900">{s.title}</span>
                        <span className="tabular-nums text-neutral-500">{count}</span>
                      </span>
                      <span id={`scope-help-${s.id}`} className="block text-xs text-neutral-500">{s.help}</span>
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>

          <p className="text-sm text-neutral-700" data-testid="scope-preview">
            {preview.matching === 0
              ? "No item matches this choice now."
              : preview.beyond > 0
                ? `${plural(preview.matching, "item")} match. This run will list the first ${preview.listed} in impact order; ${preview.beyond} will be left for a next run.`
                : `This run will list ${plural(preview.listed, "item")}.`}
          </p>

          <div className="space-y-1">
            <Label htmlFor="assistant-message">Message to the assistant (optional)</Label>
            <Textarea
              id="assistant-message"
              rows={3}
              value={ws.message}
              disabled={assistant.active}
              onChange={(e) => patch({ message: e.target.value.slice(0, maxChars) })}
              placeholder="For example: start with the links, and say which evidence decided each pick."
            />
            <p className={cn("text-xs", ws.message.length >= maxChars ? "text-warning" : "text-neutral-500")}>
              {ws.message.length.toLocaleString()} of {maxChars.toLocaleString()} characters. The message can steer the order and the explanations; it cannot add items or tools.
            </p>
          </div>

          {canContinue && (
            <label className="flex items-start gap-2 text-sm text-neutral-700">
              <input
                type="checkbox"
                checked={ws.continueConversation}
                onChange={(e) => patch({ continueConversation: e.target.checked })}
                className="mt-0.5 accent-ph-navy"
              />
              <span>
                Continue the last conversation: the assistant remembers what it was told and found (for 30 minutes).
              </span>
            </label>
          )}

          <div className="flex flex-wrap items-center gap-3">
            {assistant.active ? (
              <Button variant="secondary" onClick={assistant.stop} disabled={assistant.status === "stopping"} data-testid="assistant-stop">
                <Square aria-hidden /> {assistant.status === "stopping" ? "Stopping" : "Stop the assistant"}
              </Button>
            ) : (
              <Button onClick={run} disabled={!!blocker} data-testid="assistant-start">
                <Play aria-hidden /> Start the assistant
              </Button>
            )}
            {blocker && !assistant.active && <span className="text-sm text-neutral-500" data-testid="start-blocker">{blocker}</span>}
          </div>

          <RunStatus assistant={assistant} maxItems={maxItems} />

          {assistant.requestError && (
            // A refusal before the run's started event (a 409 for a second run, a missing key) means it never began.
            <Note tone="danger" title={assistant.started ? "The assistant run did not complete" : "The assistant run did not start"} testId="assistant-request-error">
              {assistant.requestError}
            </Note>
          )}
          {assistant.errors.map((e, i) => (
            <Note
              key={i}
              tone="danger"
              title={ERROR_TITLE[e.kind] ?? "The assistant reported a problem"}
              testId="assistant-error"
              action={
                e.kind === "bad_key" ? (
                  <Button size="sm" variant="secondary" onClick={() => goTo("connect")}>
                    Replace the key
                  </Button>
                ) : undefined
              }
            >
              {e.message}
            </Note>
          ))}

          {assistant.done && !assistant.active && (
            <div className="flex flex-wrap gap-2" data-testid="after-run">
              {!keyRejected && (
                <Button onClick={() => goTo("decide")}>
                  Decide the items <ArrowRight aria-hidden />
                </Button>
              )}
              {assistant.beyond > 0 && !keyRejected && (
                <Button variant="secondary" onClick={runLeftOut} disabled={!provider || !hasKey}>
                  Run again on the items with no suggestion
                </Button>
              )}
            </div>
          )}

          {assistant.active && (
            <p className="text-xs text-neutral-500">
              You can move to step 3 and decide while it works. Leaving the Review stage or reloading stops the run; what it already suggested is kept.
            </p>
          )}
        </div>
      </Panel>

      <ActivityFeed assistant={assistant} labels={labels} onOpen={(ref) => { patch({ openRef: ref }); goTo("decide"); }} />
    </div>
  );
}

function RunStatus({ assistant, maxItems }: { assistant: UseAssistantRun; maxItems: number }) {
  const p = assistant.progress;
  // The status line is the one live region of a run: it is always in the page, so its start, stop and finish are
  // announced; the counts below it are not (S7).
  const idle = assistant.status === "idle";
  const text = idle
    ? ""
    : assistant.status === "starting"
      ? "Starting the assistant."
      : assistant.status === "stopping"
        ? "Stopping. Suggestions already recorded are kept."
        : assistant.status === "running"
          ? "The assistant is working."
          : assistant.status === "finished"
            ? "The run finished."
            : assistant.status === "stopped"
              ? "The run was stopped. Suggestions it recorded are kept."
              : "The run ended with a problem. Suggestions it recorded are kept.";
  return (
    <div className={idle ? undefined : "space-y-2 rounded border border-neutral-200 bg-neutral-50 p-4"} data-testid={idle ? undefined : "assistant-status"}>
      <p id="assistant-run-status" tabIndex={-1} className={idle ? "sr-only" : "flex items-center gap-2 text-sm font-medium text-neutral-900"} aria-live="polite">
        {assistant.active && <Loader2 aria-hidden className="h-4 w-4 animate-spin text-ph-navy motion-reduce:animate-none" />}
        {text}
      </p>
      {assistant.started && (
        <p className="text-sm text-neutral-700" data-testid="assistant-listed">
          {plural(assistant.started.listedCount, "item")} listed for this run
          {assistant.started.turn > 1 ? `, continuing the conversation (turn ${assistant.started.turn})` : ""}.
          {assistant.beyond > 0 && (
            <span data-testid="assistant-beyond">
              {" "}
              {plural(assistant.beyond, "more matching item")} {assistant.beyond === 1 ? "was" : "were"} left out by the {maxItems}-item limit.
            </span>
          )}
        </p>
      )}
      {p && (
        <>
          <Progress value={percent(p.handled, p.listed)} aria-label="Listed items handled" className="bg-neutral-200" />
          <p className="text-sm tabular-nums text-neutral-700" data-testid="assistant-handled">
            {p.handled} of {p.listed} listed items handled.
          </p>
        </>
      )}
      {assistant.done && (
        <p className="text-sm text-neutral-900" data-testid="assistant-done">
          {assistant.done.notHandled > 0
            ? `${plural(assistant.done.notHandled, "listed item")} got no suggestion in this run.`
            : "Every listed item got a suggestion."}
        </p>
      )}
    </div>
  );
}

function ActivityFeed({ assistant, labels, onOpen }: { assistant: UseAssistantRun; labels: Map<string, string>; onOpen: (ref: string) => void }) {
  const entries = assistant.events.map((ev) => feedEntry(ev, labels)).filter((e): e is FeedEntry => e !== null);
  const box = useRef<HTMLOListElement>(null);
  const count = entries.length;
  // Keep the newest entry in view while the run goes, unless the reader has scrolled up to read.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 120) el.scrollTop = el.scrollHeight;
  }, [count]);

  return (
    <Panel id="assistant-activity" title="What the assistant is doing" description="Each step appears as it happens. Text from the assistant and from the data is shown exactly as written.">
      {count === 0 ? (
        <p className="rounded border border-dashed border-neutral-200 px-4 py-6 text-center text-sm text-neutral-500" data-testid="assistant-log-empty">
          {assistant.status === "starting" ? "Waiting for the assistant's first step." : "Nothing yet. Start the assistant to see its work here."}
        </p>
      ) : (
        <ol
          ref={box}
          aria-label="Assistant activity"
          tabIndex={0}
          className="scroll-visible max-h-[32rem] space-y-0 divide-y divide-neutral-100 rounded border border-neutral-200 text-sm"
          data-testid="assistant-log"
        >
          {entries.map((e, i) => (
            <li key={i} className="flex gap-3 px-3 py-2" data-testid={`feed-${e.tone}`}>
              <span aria-hidden className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", TONE_DOT[e.tone])} />
              <div className="min-w-0 flex-1">
                <p className="font-medium text-neutral-900 [overflow-wrap:anywhere]">{e.title}</p>
                {e.body && <p className="whitespace-pre-wrap text-neutral-700 [overflow-wrap:anywhere]">{e.body}</p>}
              </div>
              {e.ref && e.tone === "success" && (
                <Button size="sm" variant="ghost" className="shrink-0" onClick={() => onOpen(e.ref!)} aria-label={`Open ${labels.get(e.ref) ?? "this item"} to decide`}>
                  Open
                </Button>
              )}
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}
