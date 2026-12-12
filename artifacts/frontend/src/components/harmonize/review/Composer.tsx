// What the researcher writes: which items the request is about, and the message. Sending it starts an assistant run;
// while one runs, Stop takes Send's place.

import { forwardRef } from "react";
import { Send, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { SCOPE_CHOICES, SCOPE_NAME, type ScopeChoice, type ScopeCounts } from "./conversation";

export const Composer = forwardRef<
  HTMLTextAreaElement,
  {
    message: string;
    onMessage: (m: string) => void;
    scope: ScopeChoice;
    onScope: (s: ScopeChoice) => void;
    counts: ScopeCounts | null;
    maxChars: number;
    maxItems: number;
    active: boolean;
    stopping: boolean;
    /** Why Send is unavailable, in words; null when it can be sent. */
    blocked: string | null;
    following: boolean;
    onSend: () => void;
    onStop: () => void;
    onNewConversation: () => void;
    canReset: boolean;
  }
>(function Composer(
  { message, onMessage, scope, onScope, counts, maxChars, maxItems, active, stopping, blocked, following, onSend, onStop, onNewConversation, canReset },
  ref,
) {
  const over = message.length > maxChars;
  const disabled = active || !!blocked || over;
  return (
    <div className="space-y-3 border-t border-neutral-200 bg-neutral-50 px-4 py-3" data-testid="composer">
      <fieldset>
        <legend className="mb-1.5 text-xs font-medium text-neutral-700">Ask about</legend>
        <div className="flex flex-wrap gap-1.5">
          {SCOPE_CHOICES.map((s) => {
            const n = counts ? counts[s] : null;
            const id = `scope-${s}`;
            return (
              <span key={s}>
                <input type="radio" id={id} name="assistant-scope" value={s} checked={scope === s} onChange={() => onScope(s)} className="peer sr-only" />
                <label
                  htmlFor={id}
                  className={cn(
                    "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                    "peer-focus-visible:ring-2 peer-focus-visible:ring-ph-navy peer-focus-visible:ring-offset-2",
                    scope === s ? "border-ph-navy bg-ph-navy text-white" : "border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-100",
                  )}
                >
                  {SCOPE_NAME[s]}
                  {n != null && <span className={cn("tabular-nums", scope === s ? "text-white/80" : "text-neutral-500")}>{n}</span>}
                </label>
              </span>
            );
          })}
        </div>
        {counts && scope !== "chosen" && counts[scope] > maxItems && (
          <p className="mt-1 text-xs text-neutral-600">
            One request takes the first {maxItems} by impact; the reply says how many were left out.
          </p>
        )}
        {scope === "chosen" && <p className="mt-1 text-xs text-neutral-600">Tick items in the Review items list to choose them (at most {maxItems}).</p>}
      </fieldset>

      <div>
        <label htmlFor="assistant-message" className="sr-only">
          Message to the assistant (optional)
        </label>
        <Textarea
          ref={ref}
          id="assistant-message"
          rows={2}
          value={message}
          onChange={(e) => onMessage(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              if (!disabled) onSend();
            }
          }}
          placeholder="Optional. For example: Start with the links, and say which evidence decided each pick."
          aria-describedby="assistant-message-help"
          className="resize-y bg-white"
        />
        <div id="assistant-message-help" className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs text-neutral-500">
          <span>
            {following ? "A follow-up in this conversation: the assistant remembers it for 30 minutes." : "Without a message the assistant suggests an answer, with a reason, for each item."}{" "}
            Ctrl+Enter sends.
          </span>
          <span className={cn("tabular-nums", over && "font-medium text-danger")}>
            {message.length.toLocaleString()} / {maxChars.toLocaleString()}
          </span>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-h-5 text-xs text-neutral-600" data-testid="send-blocked">
          {!active && (over ? `The message is ${message.length - maxChars} characters too long.` : blocked)}
        </div>
        <div className="flex items-center gap-2">
          {canReset && !active && (
            <Button size="sm" variant="ghost" onClick={onNewConversation}>
              New conversation
            </Button>
          )}
          {active ? (
            <Button onClick={onStop} variant="secondary" disabled={stopping}>
              <Square aria-hidden />
              {stopping ? "Stopping…" : "Stop the assistant"}
            </Button>
          ) : (
            <Button onClick={onSend} disabled={disabled}>
              <Send aria-hidden />
              {following ? "Send follow-up" : "Ask the assistant"}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
});
