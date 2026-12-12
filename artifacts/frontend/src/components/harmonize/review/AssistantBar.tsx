// Starting, following and stopping the assistant, above the table. What it runs on follows the table: by default
// the checked rows, else the rows the filter shows, else every item. Progress is handled of listed; the activity
// log shows each tool call, suggestion and any text the model writes, as plain text (M7).

import { useState } from "react";
import { Bot, ChevronDown, ChevronRight, Loader2, Play, Square } from "lucide-react";
import type { AssistantRunRequest } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useProviderKey } from "@/contexts/provider-key-context";
import type { UseAssistantRun } from "@/hooks/use-assistant-run";
import { useAssistantProviders } from "@/hooks/use-review";
import { plural } from "@/lib/harmonize";
import { cn } from "@/lib/utils";
import { Note } from "../common";
import { FIELD_SELECT, useChosenProvider } from "./AssistantReview";
import { useJobMemory } from "./job-memory";
import { DONE_WORDS, eventLine, pct, scopePlan, type ScopeChoice } from "./table-model";

type ScopeOption = ScopeChoice | "auto";

const STATUS_WORDS: Record<string, string> = {
  idle: "Not started",
  starting: "Starting",
  running: "Working",
  stopping: "Stopping",
  finished: "Finished",
  stopped: "Stopped",
  failed: "Ended with a problem",
};

export function AssistantBar({
  jobId,
  assistant,
  checkedRefs,
  shownRefs,
  filtered,
  itemsReady,
  onReplaceKey,
}: {
  jobId: string;
  assistant: UseAssistantRun;
  checkedRefs: string[];
  shownRefs: string[];
  filtered: boolean;
  itemsReady: boolean;
  onReplaceKey: () => void;
}) {
  const keys = useProviderKey();
  const providers = useAssistantProviders();
  const { provider, model } = useChosenProvider();
  const maxItems = providers.data?.maxItems ?? 50;
  const maxChars = providers.data?.maxMessageChars ?? 2000;
  const [scope, setScope] = useJobMemory<ScopeOption>(jobId, "scope", "auto");
  const [message, setMessage] = useJobMemory<string>(jobId, "message", "");
  const [continueConversation, setContinueConversation] = useState(false);
  const [logOpen, setLogOpen] = useJobMemory<boolean>(jobId, "log-open", false);

  const autoChoice: ScopeChoice = checkedRefs.length > 0 ? "selected" : filtered ? "shown" : "all";
  const choice: ScopeChoice = scope === "auto" ? autoChoice : scope;
  const plan = scopePlan(choice, { selected: checkedRefs, shown: shownRefs, maxItems });
  const missingKey = !!provider?.needsKey && !keys.hasKey(provider.id);
  const canStart = !!provider && !assistant.active && !missingKey && !plan.blocked && itemsReady;

  const describe = (c: ScopeChoice): string => {
    switch (c) {
      case "all":
        return `All items (the first ${maxItems} in impact order)`;
      case "row":
        return "Rows only";
      case "link":
        return "Links only";
      case "unsuggested":
        return "Items with no suggestion yet";
      case "selected":
        return `The ${plural(checkedRefs.length, "checked row")}`;
      case "shown":
        return `The ${plural(shownRefs.length, "row")} the filter shows`;
    }
  };

  const start = () => {
    if (!provider || !canStart) return;
    const request: AssistantRunRequest = {
      provider: provider.id,
      model,
      message: message.trim() || null,
      conversationId: continueConversation ? assistant.conversationId : null,
      scope: plan.scope,
    };
    assistant.start(request);
  };

  const listedLabels = new Map(assistant.listed.map((i) => [i.ref, i.label]));
  const lines = assistant.events.map((ev) => eventLine(ev, listedLabels)).filter((l) => l !== null);
  const progress = assistant.progress ?? (assistant.started ? { handled: 0, listed: assistant.started.listedCount } : null);
  const share = progress ? pct(progress.handled, progress.listed) : 0;
  const status = assistant.status;
  const badKey = assistant.errors.some((e) => e.kind === "bad_key");

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-x-3 gap-y-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor="assistant-scope">Run on</Label>
          <select
            id="assistant-scope"
            className={cn(FIELD_SELECT, "max-w-[20rem]")}
            value={scope}
            disabled={assistant.active}
            onChange={(e) => setScope(e.target.value as ScopeOption)}
          >
            <option value="auto">Follow the table: {describe(autoChoice).replace(/^The /, "the ").replace(/^All/, "all")}</option>
            <option value="all">{describe("all")}</option>
            <option value="row">{describe("row")}</option>
            <option value="link">{describe("link")}</option>
            <option value="unsuggested">{describe("unsuggested")}</option>
            <option value="shown" disabled={!filtered}>
              {filtered ? describe("shown") : "The rows the filter shows (no filter is set)"}
            </option>
            <option value="selected" disabled={checkedRefs.length === 0}>
              {checkedRefs.length ? describe("selected") : "The checked rows (none checked)"}
            </option>
          </select>
        </div>
        <div className="flex min-w-[14rem] flex-1 flex-col gap-1">
          <div className="flex items-baseline justify-between gap-2">
            <Label htmlFor="assistant-message">Message to the assistant (optional)</Label>
            <span id="assistant-message-count" className="text-xs text-neutral-500" data-testid="message-count">
              {message.length} of {maxChars} characters
            </span>
          </div>
          <Input
            id="assistant-message"
            maxLength={maxChars}
            value={message}
            disabled={assistant.active}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && canStart) {
                e.preventDefault();
                start();
              }
            }}
            placeholder="For example: start with the links and explain each pick briefly."
            aria-describedby="assistant-message-count"
          />
        </div>
        {assistant.active ? (
          <Button variant="secondary" onClick={assistant.stop} disabled={status === "stopping"} data-testid="assistant-stop">
            <Square aria-hidden /> {status === "stopping" ? "Stopping…" : "Stop the assistant"}
          </Button>
        ) : (
          <Button onClick={start} disabled={!canStart} data-testid="assistant-start">
            <Play aria-hidden /> Start the assistant
          </Button>
        )}
      </div>

      {((assistant.conversationId && !assistant.active) || (!assistant.active && (missingKey || plan.blocked || !itemsReady))) && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          {assistant.conversationId && !assistant.active ? (
            <label className="flex items-center gap-2 text-sm text-neutral-700">
              <input
                type="checkbox"
                checked={continueConversation}
                onChange={(e) => setContinueConversation(e.target.checked)}
                className="h-4 w-4 accent-ph-navy"
              />
              Continue the last conversation (the assistant remembers it for 30 minutes)
            </label>
          ) : (
            <span />
          )}
          {!assistant.active && (missingKey || plan.blocked || !itemsReady) && (
            <span className="text-sm text-neutral-700" data-testid="assistant-start-blocked">
              {missingKey ? `Enter a key for ${provider?.label} to start.` : plan.blocked ? plan.blocked : "Waiting for the review items to load."}
            </span>
          )}
        </div>
      )}

      {/* Progress: handled of listed, live. */}
      <div className="rounded border border-neutral-200 bg-neutral-50 px-4 py-2.5" data-testid="assistant-status-box">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <p className="flex flex-wrap items-center gap-x-2 text-sm font-medium text-neutral-900" aria-live="polite" data-testid="assistant-status">
            {assistant.active ? <Loader2 aria-hidden size={14} className="animate-spin motion-reduce:animate-none" /> : <Bot aria-hidden size={14} />}
            <span>
              Assistant: {STATUS_WORDS[status]}
              {assistant.done && status === "failed" ? ` (${DONE_WORDS[assistant.done.reason] ?? assistant.done.reason})` : ""}.
            </span>
            {progress && (
              <span className="font-normal text-neutral-700" data-testid="assistant-progress">
                {progress.handled} of {plural(progress.listed, "listed item")} handled.
              </span>
            )}
            {!progress && <span className="font-normal text-neutral-500">Suggestions appear in the table's Assistant column as they arrive.</span>}
          </p>
          <div className="flex items-center gap-3">
            {assistant.started && (
              <span className="text-xs text-neutral-500" data-testid="assistant-listed">
                {assistant.started.turn > 1 ? `Follow-up, turn ${assistant.started.turn} · ` : ""}
                {plural(assistant.started.listedCount, "item")} listed · {assistant.started.provider} · {assistant.started.model}
              </span>
            )}
            <button
              type="button"
              className="flex items-center gap-1 rounded text-sm font-medium text-ph-navy hover:underline"
              aria-expanded={logOpen}
              aria-controls="assistant-log"
              onClick={() => setLogOpen(!logOpen)}
            >
              {logOpen ? <ChevronDown aria-hidden size={14} /> : <ChevronRight aria-hidden size={14} />}
              Activity ({lines.length})
            </button>
          </div>
        </div>
        {progress && (
          <div
            role="progressbar"
            aria-label="Assistant progress: items handled of listed"
            aria-valuemin={0}
            aria-valuemax={progress.listed}
            aria-valuenow={progress.handled}
            className="mt-2 h-2 w-full overflow-hidden rounded-full bg-neutral-200"
          >
            <div
              className={cn("h-full rounded-full transition-[width] duration-300", status === "failed" ? "bg-danger" : status === "stopped" ? "bg-warning" : "bg-ph-navy")}
              style={{ width: `${share}%` }}
            />
          </div>
        )}
        {!logOpen && lines.length > 0 && (
          <p className="mt-1.5 truncate text-xs text-neutral-500" data-testid="assistant-last-line">
            Latest: {lines[lines.length - 1]!.text}
          </p>
        )}
        {assistant.beyond > 0 && (
          <p className="mt-1.5 text-sm text-neutral-700" data-testid="assistant-beyond">
            {plural(assistant.beyond, "matching item")} {assistant.beyond === 1 ? "was" : "were"} left out: one run lists at most {maxItems}.{" "}
            {!assistant.active && (
              <Button variant="link" size="sm" className="h-auto p-0 text-sm" onClick={() => setScope("unsuggested")}>
                Run next on items with no suggestion yet
              </Button>
            )}
          </p>
        )}
        {assistant.done && (
          <p className="mt-1 text-sm text-neutral-700" data-testid="assistant-done">
            {assistant.done.notHandled > 0
              ? `${plural(assistant.done.notHandled, "listed item")} got no suggestion in this run.`
              : "Every listed item got a suggestion."}
          </p>
        )}
        {logOpen && (
          <ol id="assistant-log" className="scroll-visible mt-2 max-h-48 divide-y divide-neutral-100 rounded border border-neutral-200 bg-white text-sm" data-testid="assistant-log">
            {lines.length === 0 && <li className="px-3 py-1.5 text-neutral-500">Nothing yet.</li>}
            {lines.map((l, i) => (
              <li key={i} className="flex gap-2 px-3 py-1.5">
                <span
                  className={cn(
                    "mt-0.5 w-16 shrink-0 text-xs font-medium uppercase tracking-wider",
                    l.tone === "ok" || l.tone === "end" ? "text-success" : l.tone === "warn" ? "text-warning" : l.tone === "error" ? "text-danger" : l.tone === "text" ? "text-ph-navy" : "text-neutral-400",
                  )}
                >
                  {l.tone === "ok" ? "Suggests" : l.tone === "end" ? "End" : l.tone === "warn" ? "Note" : l.tone === "error" ? "Error" : l.tone === "text" ? "Says" : "Step"}
                </span>
                <span className="min-w-0 whitespace-pre-wrap text-neutral-700 [overflow-wrap:anywhere]">{l.text}</span>
              </li>
            ))}
          </ol>
        )}
      </div>

      {assistant.requestError && (
        <Note tone="danger" title="The assistant run did not start or was cut off" testId="assistant-request-error">
          {assistant.requestError}
        </Note>
      )}
      {assistant.errors.map((e, i) => (
        <Note
          key={i}
          tone="danger"
          title={e.kind === "bad_key" ? "The key was rejected" : "The assistant reported a problem"}
          testId="assistant-error"
          action={
            e.kind === "bad_key" && badKey && !assistant.active ? (
              <Button size="sm" variant="secondary" onClick={onReplaceKey}>
                Enter another key
              </Button>
            ) : undefined
          }
        >
          {e.message}
        </Note>
      ))}

    </div>
  );
}
