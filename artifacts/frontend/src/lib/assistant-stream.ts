// The review assistant's run stream (design 8.4, 8.6). Shared logic: teams use it, they do not change it.
//
// The run route is a POST that streams server-sent events and takes the researcher's key in a request header, so
// it is read with fetch and a stream reader (EventSource cannot POST or send headers). Everything here is framework
// free: `useAssistantRun` (hooks/use-assistant-run.ts) wraps `AssistantRunController` for React.
//
// The key is passed in per start() call and only ever placed in the `x-provider-key` header of that one request. It
// is not kept on the controller, not put in its state, not logged, and never written to any storage (M1).

import {
  getStartHarmonizeAssistantRunUrl,
  getStopHarmonizeAssistantRunUrl,
  type AssistantDoneData,
  type AssistantErrorData,
  type AssistantListedItem,
  type AssistantRunRequest,
  type AssistantStartedData,
  type AssistantStreamEvent,
  type AssistantSuggestionData,
  type AssistantTextData,
  type AssistantToolCallData,
} from "@workspace/api-client-react";
import { errorMessage } from "@/lib/harmonize";

export const PROVIDER_KEY_HEADER = "x-provider-key";

// ---------------------------------------------------------------------------
// Server-sent event parsing
// ---------------------------------------------------------------------------

export interface RawSseEvent {
  event: string;
  data: string;
}

/**
 * An incremental SSE parser. Feed it decoded text in chunks of any size (a chunk may end in the middle of a line,
 * of a "\r\n" pair or of a blank line); it returns the events completed so far. Comment lines (": keepalive") are
 * skipped; several data lines join with "\n"; an event with no data line is dropped, as the SSE spec does.
 */
export class SseParser {
  private buffer = "";
  private eventName = "";
  private dataLines: string[] = [];

  feed(chunk: string): RawSseEvent[] {
    this.buffer += chunk;
    const out: RawSseEvent[] = [];
    for (;;) {
      const m = /\r\n|\r|\n/.exec(this.buffer);
      if (!m) break;
      // A lone "\r" at the very end may be the first half of "\r\n": wait for the next chunk.
      if (m[0] === "\r" && m.index === this.buffer.length - 1) break;
      const line = this.buffer.slice(0, m.index);
      this.buffer = this.buffer.slice(m.index + m[0].length);
      const ev = this.line(line);
      if (ev) out.push(ev);
    }
    return out;
  }

  /** End of stream: a trailing event without its blank line is incomplete and is dropped. */
  end(): RawSseEvent[] {
    const rest = this.buffer;
    this.buffer = "";
    const out: RawSseEvent[] = [];
    if (rest) {
      const ev = this.line(rest.replace(/\r$/, ""));
      if (ev) out.push(ev);
    }
    this.eventName = "";
    this.dataLines = [];
    return out;
  }

  private line(line: string): RawSseEvent | null {
    if (line === "") {
      const ev = this.dataLines.length ? { event: this.eventName || "message", data: this.dataLines.join("\n") } : null;
      this.eventName = "";
      this.dataLines = [];
      return ev;
    }
    if (line.startsWith(":")) return null;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") this.eventName = value;
    else if (field === "data") this.dataLines.push(value);
    return null;
  }
}

const EVENT_NAMES = new Set(["started", "tool_call", "suggestion", "text", "progress", "error", "done"]);

/** A raw event as a typed assistant event, or null for an unknown name or unreadable data. */
export function toAssistantEvent(raw: RawSseEvent): AssistantStreamEvent | null {
  if (!EVENT_NAMES.has(raw.event)) return null;
  try {
    const data = JSON.parse(raw.data) as unknown;
    if (!data || typeof data !== "object") return null;
    return { event: raw.event, data } as AssistantStreamEvent;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

/**
 * idle: nothing started. starting: request sent, no event yet. running: the stream is open. stopping: a stop was
 * asked for and the stream has not ended. finished / stopped / failed: the stream has ended.
 */
export type AssistantRunStatus = "idle" | "starting" | "running" | "stopping" | "finished" | "stopped" | "failed";

export interface AssistantRunState {
  status: AssistantRunStatus;
  /** Every event in arrival order (model text in it is plain text: render it as text only, M7). */
  events: AssistantStreamEvent[];
  started: AssistantStartedData | null;
  listed: AssistantListedItem[];
  /** Listed items with a suggestion recorded in this run, of the listed count. */
  progress: { handled: number; listed: number } | null;
  /** Matching items left out of this run because a run lists at most 50. */
  beyond: number;
  suggestions: AssistantSuggestionData[];
  toolCalls: AssistantToolCallData[];
  texts: AssistantTextData[];
  /** Errors the stream reported (bad key, rate limit, provider down, timeout, ...). */
  errors: AssistantErrorData[];
  /** Why the run could not start or the connection failed (the server's 400/404/409 message, or a network error). */
  requestError: string | null;
  done: AssistantDoneData | null;
  /** Name it in a follow-up start to continue the conversation. */
  conversationId: string | null;
  assistantRunId: string | null;
}

export const INITIAL_RUN_STATE: AssistantRunState = {
  status: "idle",
  events: [],
  started: null,
  listed: [],
  progress: null,
  beyond: 0,
  suggestions: [],
  toolCalls: [],
  texts: [],
  errors: [],
  requestError: null,
  done: null,
  conversationId: null,
  assistantRunId: null,
};

/** The state after one stream event. Pure. */
export function applyEvent(state: AssistantRunState, ev: AssistantStreamEvent): AssistantRunState {
  const events = [...state.events, ev];
  switch (ev.event) {
    case "started":
      return {
        ...state,
        events,
        status: state.status === "stopping" ? "stopping" : "running",
        started: ev.data,
        listed: ev.data.listed,
        beyond: ev.data.beyond,
        progress: { handled: 0, listed: ev.data.listedCount },
        conversationId: ev.data.conversationId,
        assistantRunId: ev.data.assistantRunId,
      };
    case "progress":
      return { ...state, events, progress: { handled: ev.data.handled, listed: ev.data.listed } };
    case "suggestion":
      return { ...state, events, suggestions: [...state.suggestions, ev.data] };
    case "tool_call":
      return { ...state, events, toolCalls: [...state.toolCalls, ev.data] };
    case "text":
      return { ...state, events, texts: [...state.texts, ev.data] };
    case "error":
      return { ...state, events, errors: [...state.errors, ev.data] };
    case "done": {
      const status: AssistantRunStatus =
        ev.data.reason === "finished" ? "finished" : ev.data.reason === "stopped" ? "stopped" : "failed";
      return {
        ...state,
        events,
        status,
        done: ev.data,
        progress: { handled: ev.data.handled, listed: ev.data.listed },
      };
    }
    default:
      return state;
  }
}

export function isActive(status: AssistantRunStatus): boolean {
  return status === "starting" || status === "running" || status === "stopping";
}

// ---------------------------------------------------------------------------
// Controller
// ---------------------------------------------------------------------------

export interface StartOptions {
  jobId: string;
  request: AssistantRunRequest;
  /** The provider key, sent in the x-provider-key header of this one request only. Null for a keyless provider. */
  providerKey: string | null;
  /** The API environment header the generated client sends (X-Biomapper-Env). */
  env?: string;
}

export interface ControllerDeps {
  fetchImpl?: typeof fetch;
  /** Called after each suggestion event and when a run ends, so cached suggestions and decisions can refresh. */
  onSuggestion?: (s: AssistantSuggestionData) => void;
  onEnd?: (state: AssistantRunState) => void;
}

const CONNECTION_CLOSED = "The connection to the assistant closed before it finished. Suggestions it recorded are kept.";
const CANCELLED = "The run was cancelled: the connection was closed. Suggestions it recorded are kept.";

/**
 * Starts, follows and stops one assistant run at a time. Subscribe to be told of every state change; the state is
 * replaced (never mutated), so it works as a useSyncExternalStore snapshot.
 */
export class AssistantRunController {
  private state: AssistantRunState = INITIAL_RUN_STATE;
  private listeners = new Set<() => void>();
  private abort: AbortController | null = null;
  private jobId: string | null = null;
  private env: string | undefined;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly deps: ControllerDeps = {}) {
    this.fetchImpl = deps.fetchImpl ?? ((...args) => fetch(...args));
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getState = (): AssistantRunState => this.state;

  private set(next: AssistantRunState): void {
    this.state = next;
    for (const fn of this.listeners) fn();
  }

  /** Forget the last run's events (only when no run is active). */
  reset(): void {
    if (isActive(this.state.status)) return;
    this.set(INITIAL_RUN_STATE);
  }

  /**
   * Start a run and follow its stream until done. Resolves when the stream ends, however it ends; never rejects.
   * A second start while a run is active is ignored (the server allows one run per user).
   */
  async start(opts: StartOptions): Promise<void> {
    if (isActive(this.state.status)) return;
    const abort = new AbortController();
    this.abort = abort;
    this.jobId = opts.jobId;
    this.env = opts.env;
    this.set({ ...INITIAL_RUN_STATE, status: "starting", conversationId: opts.request.conversationId ?? null });

    const headers: Record<string, string> = { "Content-Type": "application/json", Accept: "text/event-stream" };
    if (opts.env) headers["X-Biomapper-Env"] = opts.env;
    if (opts.providerKey) headers[PROVIDER_KEY_HEADER] = opts.providerKey;

    let res: Response;
    try {
      res = await this.fetchImpl(getStartHarmonizeAssistantRunUrl(encodeURIComponent(opts.jobId)), {
        method: "POST",
        headers,
        body: JSON.stringify(opts.request),
        signal: abort.signal,
      });
    } catch (err) {
      this.finish(abort, abort.signal.aborted ? { status: "stopped", requestError: CANCELLED } : { status: "failed", requestError: errorMessage(err) });
      return;
    }

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      let data: unknown = text;
      try {
        data = JSON.parse(text);
      } catch {
        /* keep the text */
      }
      this.finish(abort, {
        status: "failed",
        requestError: errorMessage({ data, status: res.status }, `The assistant did not start (HTTP ${res.status}).`),
      });
      return;
    }
    const type = (res.headers.get("Content-Type") ?? "").toLowerCase();
    if (!type.includes("text/event-stream") || !res.body) {
      this.finish(abort, { status: "failed", requestError: "The server did not answer with the assistant's stream." });
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    const parser = new SseParser();
    const take = (raws: RawSseEvent[]) => {
      for (const raw of raws) {
        const ev = toAssistantEvent(raw);
        if (!ev || this.abort !== abort) continue;
        this.set(applyEvent(this.state, ev));
        if (ev.event === "suggestion") this.deps.onSuggestion?.(ev.data);
      }
    };
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        take(parser.feed(decoder.decode(value, { stream: true })));
        if (this.state.done) break;
      }
      take(parser.feed(decoder.decode()));
      take(parser.end());
    } catch (err) {
      if (abort.signal.aborted) {
        this.finish(abort, { status: "stopped", requestError: this.state.done ? null : CANCELLED });
      } else {
        this.finish(abort, { status: "failed", requestError: this.state.done ? null : errorMessage(err, CONNECTION_CLOSED) });
      }
      return;
    } finally {
      reader.releaseLock?.();
    }
    if (this.state.done) {
      this.finish(abort, {});
    } else if (abort.signal.aborted) {
      this.finish(abort, { status: "stopped", requestError: CANCELLED });
    } else {
      this.finish(abort, { status: "failed", requestError: CONNECTION_CLOSED });
    }
  }

  private finish(abort: AbortController, patch: Partial<AssistantRunState>): void {
    if (this.abort !== abort) return;
    this.abort = null;
    this.set({ ...this.state, ...patch });
    this.deps.onEnd?.(this.state);
  }

  /**
   * Ask the server to stop the run; its stream then ends with done (reason stopped), and suggestions already recorded
   * stay. Before the run has an id, or if the stop route fails, the connection is closed instead, which the server
   * also treats as a cancel.
   */
  async stop(): Promise<void> {
    const { status, assistantRunId } = this.state;
    if (!isActive(status)) return;
    if (!assistantRunId || !this.jobId) {
      this.cancel();
      return;
    }
    this.set({ ...this.state, status: "stopping" });
    const headers: Record<string, string> = {};
    if (this.env) headers["X-Biomapper-Env"] = this.env;
    try {
      const res = await this.fetchImpl(
        getStopHarmonizeAssistantRunUrl(encodeURIComponent(this.jobId), encodeURIComponent(assistantRunId)),
        { method: "POST", headers },
      );
      if (!res.ok) this.cancel();
    } catch {
      this.cancel();
    }
  }

  /** Close the connection now. The server cancels the run within seconds. */
  cancel(): void {
    this.abort?.abort();
  }
}
