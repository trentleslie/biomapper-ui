// The conversation as it reads: the app's opening message, then each request the researcher wrote and the
// assistant's reply under it, with a card per suggestion. Model text is a plain text node everywhere (M7).

import { useState, type ReactNode } from "react";
import { Bot, ChevronDown, ChevronRight, Square, User, Wrench } from "lucide-react";
import type { AssistantToolCallData, HarmonizeReviewItemSummary, ReviewDecision, ReviewSuggestion } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import type { useReviewDecisions } from "@/hooks/use-review";
import { isActive } from "@/lib/assistant-stream";
import { formatWhen, plural } from "@/lib/harmonize";
import { cn } from "@/lib/utils";
import { Note } from "../common";
import { ERROR_TITLE, endSentence, replyBlocks, suggestedRefs, toolCallText, type AskTurn, type ReplyBlock, type ShowTurn } from "./conversation";
import { ItemCard, fromServerSuggestion } from "./ItemCard";

export interface ThreadContext {
  jobId: string;
  itemsByRef: Map<string, HarmonizeReviewItemSummary>;
  suggestionsByRef: Map<string, ReviewSuggestion>;
  decisionsByRef: Map<string, ReviewDecision>;
  decisions: ReturnType<typeof useReviewDecisions>;
  decisionsReady: boolean;
  highlight: string | null;
  maxItems: number;
  onAsk: (ref: string) => void;
  /** A provider id in words (the server's label). */
  providerName: (id: string) => string;
}

export function Bubble({ who, children, aside }: { who: "you" | "assistant" | "app"; children: ReactNode; aside?: ReactNode }) {
  const Icon = who === "you" ? User : Bot;
  const name = who === "you" ? "You" : who === "assistant" ? "Assistant" : "BioMapper";
  return (
    <div className={cn("flex gap-3", who === "you" && "flex-row-reverse")}>
      <span
        aria-hidden
        className={cn(
          "mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full",
          who === "you" ? "bg-ph-navy text-white" : who === "assistant" ? "bg-ph-teal/20 text-ph-navy" : "bg-neutral-100 text-ph-navy",
        )}
      >
        <Icon size={14} />
      </span>
      <div className={cn("min-w-0", who === "you" ? "max-w-[85%]" : "flex-1")}>
        <p className={cn("mb-1 flex flex-wrap items-center gap-2 text-xs text-neutral-500", who === "you" && "justify-end")}>
          <span className="font-semibold text-neutral-700">{name}</span>
          {aside}
        </p>
        {children}
      </div>
    </div>
  );
}

export function ShowTurnView({ turn, ctx }: { turn: ShowTurn; ctx: ThreadContext }) {
  return (
    <li className="space-y-3">
      <Bubble who="you" aside={<span>{formatWhen(turn.at)}</span>}>
        <p className="rounded-lg rounded-tr-sm bg-ph-navy px-3 py-2 text-sm text-white [overflow-wrap:anywhere]">{turn.text}</p>
      </Bubble>
      <Bubble who="app">
        <div className="space-y-3">
          {turn.refs.map((ref) => (
            <Card key={ref} itemRef={ref} ctx={ctx} />
          ))}
        </div>
      </Bubble>
    </li>
  );
}

function Card({ itemRef, ctx, fromReply }: { itemRef: string; ctx: ThreadContext; fromReply?: Extract<ReplyBlock, { type: "suggestion" }> }) {
  const current = ctx.suggestionsByRef.get(itemRef);
  const suggestion = fromReply
    ? { suggestionId: fromReply.suggestionId, choice: fromReply.choice, reason: fromReply.reason, provider: fromReply.provider, model: fromReply.model, byAssistant: true, recordedAt: fromReply.recordedAt }
    : current
      ? fromServerSuggestion(current)
      : undefined;
  return (
    <ItemCard
      jobId={ctx.jobId}
      itemRef={itemRef}
      item={ctx.itemsByRef.get(itemRef)}
      suggestion={suggestion}
      currentSuggestion={current}
      decision={ctx.decisionsByRef.get(itemRef)}
      decisions={ctx.decisions}
      decisionsReady={ctx.decisionsReady}
      onAsk={ctx.onAsk}
      highlight={ctx.highlight === itemRef}
      providerName={ctx.providerName}
    />
  );
}

const LIVE_TEXT: Record<string, string> = {
  starting: "Starting",
  running: "Working",
  stopping: "Stopping",
};

export function AskTurnView({
  turn,
  ctx,
  live,
  onStop,
  followUps,
}: {
  turn: AskTurn;
  ctx: ThreadContext;
  live: boolean;
  onStop: () => void;
  followUps: ReactNode;
}) {
  const run = turn.run;
  const label = (ref: string) => ctx.itemsByRef.get(ref)?.label || run?.listed.find((l) => l.ref === ref)?.label || ref;
  const blocks = run ? replyBlocks(run.events) : [];
  const active = live && !!run && isActive(run.status);
  const progress = run?.progress;
  const pct = progress && progress.listed > 0 ? (100 * progress.handled) / progress.listed : 0;
  const end = run ? endSentence(run) : null;
  const refsSuggested = run ? suggestedRefs(run.events) : [];

  return (
    <li className="space-y-3" data-testid="ask-turn">
      <Bubble who="you" aside={<span>{formatWhen(turn.at)}</span>}>
        <div className="rounded-lg rounded-tr-sm bg-ph-navy px-3 py-2 text-sm text-white">
          {turn.message ? (
            <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{turn.message}</p>
          ) : (
            <p className="italic text-white/80">Suggest an answer, with a reason, for each item.</p>
          )}
          <p className="mt-1.5 border-t border-white/20 pt-1.5 text-xs text-white/80">{turn.scopeText}</p>
        </div>
      </Bubble>

      <Bubble
        who="assistant"
        aside={
          <span>
            {turn.providerLabel} · {run?.started?.model ?? turn.model}
          </span>
        }
      >
        <div className="space-y-3">
          {/* The reply's header: how much it took on and how far it has got. */}
          <div className="rounded border border-neutral-200 bg-neutral-50 px-3 py-2" data-testid="reply-header">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-neutral-800" data-testid="assistant-status">
                {!run || run.status === "starting" ? (
                  "Starting the assistant…"
                ) : run.started ? (
                  <>
                    Took on <strong data-testid="listed-count">{plural(run.started.listedCount, "item")}</strong>
                    {progress && (
                      <span data-testid="assistant-progress">
                        {" "}
                        · {progress.handled} of {progress.listed} handled
                      </span>
                    )}
                  </>
                ) : run.requestError || run.errors.length ? (
                  "The assistant did not start."
                ) : (
                  LIVE_TEXT[run.status] ?? "Ended."
                )}
                {active && run && LIVE_TEXT[run.status] && run.started ? <span className="text-neutral-500"> · {LIVE_TEXT[run.status]}…</span> : null}
              </p>
              {active && (
                <Button size="sm" variant="secondary" onClick={onStop} disabled={run?.status === "stopping"}>
                  <Square aria-hidden />
                  {run?.status === "stopping" ? "Stopping…" : "Stop"}
                </Button>
              )}
            </div>
            {run?.started && progress && (
              <Progress value={pct} className="mt-2 h-1.5 bg-neutral-200" aria-label="Assistant progress: items handled of listed" aria-valuetext={`${progress.handled} of ${progress.listed} handled`} />
            )}
            {run && run.beyond > 0 && (
              <p className="mt-2 text-xs text-neutral-700" data-testid="assistant-beyond">
                {plural(run.beyond, "more matching item")} {run.beyond === 1 ? "was" : "were"} left out: one request takes at most {ctx.maxItems}. Ask
                again with “No suggestion yet” to reach {run.beyond === 1 ? "it" : "them"}.
              </p>
            )}
          </div>

          {blocks.map((b) => (
            <ReplyBlockView key={b.key} block={b} ctx={ctx} label={label} />
          ))}

          {run?.requestError && (
            <Note tone="danger" title="The assistant could not run" testId="assistant-request-error">
              {run.requestError}
            </Note>
          )}
          {turn.interrupted && (
            <Note tone="warning" title="This request was cancelled when you left the page" quiet>
              Leaving the page closes the assistant's connection, which cancels the run. Suggestions it recorded are kept. Ask again to carry on.
            </Note>
          )}
          {end && (
            <p className="text-sm font-medium text-neutral-900" data-testid="assistant-done">
              {end}
            </p>
          )}
          {!active && run?.done && followUps}
          {!active && refsSuggested.length === 0 && run?.done && run.done.listed > 0 && (
            <p className="text-xs text-neutral-500">No suggestion was recorded in this reply.</p>
          )}
        </div>
      </Bubble>
    </li>
  );
}

function ReplyBlockView({ block, ctx, label }: { block: ReplyBlock; ctx: ThreadContext; label: (ref: string) => string }) {
  switch (block.type) {
    case "steps":
      return <Steps calls={block.calls} label={label} />;
    case "text":
      return (
        <p className="whitespace-pre-wrap rounded-lg rounded-tl-sm border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-800 [overflow-wrap:anywhere]" data-testid="assistant-text">
          {block.text}
        </p>
      );
    case "suggestion":
      return <Card itemRef={block.ref} ctx={ctx} fromReply={block} />;
    case "error":
      return (
        <Note tone="danger" title={ERROR_TITLE[block.kind] ?? ERROR_TITLE.error} testId="assistant-error">
          {block.message}
          {block.kind === "bad_key" ? " Replace the key in “Your model” at the top of the conversation, then ask again." : ""}
        </Note>
      );
  }
}

function Steps({ calls, label }: { calls: AssistantToolCallData[]; label: (ref: string) => string }) {
  const [open, setOpen] = useState(false);
  const last = calls[calls.length - 1];
  const refused = calls.filter((c) => c.outcome !== "ok").length;
  return (
    <div className="text-xs text-neutral-500" data-testid="assistant-steps">
      <button
        type="button"
        className="inline-flex max-w-full items-center gap-1.5 rounded px-1 py-0.5 text-left hover:bg-neutral-100"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {open ? <ChevronDown aria-hidden size={12} /> : <ChevronRight aria-hidden size={12} />}
        <Wrench aria-hidden size={12} />
        <span className="[overflow-wrap:anywhere]">
          {plural(calls.length, "step")}
          {refused ? ` (${refused} refused or failed)` : ""}: {toolCallText(last, label)}
        </span>
      </button>
      {open && (
        <ol className="scroll-visible ml-5 mt-1 max-h-40 space-y-0.5 border-l border-neutral-200 pl-3">
          {calls.map((c, i) => (
            <li key={i} className={cn("[overflow-wrap:anywhere]", c.outcome !== "ok" && "text-warning")}>
              {toolCallText(c, label)}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
