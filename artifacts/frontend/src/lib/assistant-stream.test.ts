import { describe, expect, it, vi } from "vitest";
import {
  AssistantRunController,
  INITIAL_RUN_STATE,
  PROVIDER_KEY_HEADER,
  SseParser,
  applyEvent,
  toAssistantEvent,
} from "./assistant-stream";

const KEY = "canary-key-not-real-0123456789";

function sse(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

const STARTED = {
  assistantRunId: "ar-1",
  conversationId: "conv-1",
  turn: 1,
  provider: "scripted",
  model: "scripted-v1",
  listed: [
    { ref: "r1", kind: "row", label: "Créatinine", evidence: "present", engineChoice: "HMDB:1", position: 1 },
    { ref: "l1", kind: "link", label: "A | B", evidence: "names_captured", engineChoice: null, position: 2 },
  ],
  listedCount: 2,
  beyond: 9,
};
const SUGGESTION = {
  ref: "r1",
  suggestionId: "s1",
  choice: "HMDB:1",
  choiceSource: "candidate",
  reason: "<img src=x onerror=alert(1)> named like the label",
  provider: "scripted",
  model: "scripted-v1",
  recordedAt: "2026-12-06T00:00:00Z",
};

const FULL_RUN =
  ": keepalive\n\n" +
  sse("started", STARTED) +
  sse("progress", { handled: 0, listed: 2 }) +
  sse("tool_call", { tool: "get_review_item", refs: ["r1"], outcome: "ok", message: "" }) +
  sse("suggestion", SUGGESTION) +
  sse("progress", { handled: 1, listed: 2 }) +
  sse("text", { text: "Done with the first item — next, the link." }) +
  sse("done", { reason: "finished", handled: 1, listed: 2, notHandled: 1 });

/** A streaming Response whose body yields the given byte chunks and errors (like fetch) when the signal aborts. */
function streamResponse(chunks: Uint8Array[], signal?: AbortSignal | null, opts: { hang?: boolean } = {}): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(c);
      if (!opts.hang) controller.close();
      signal?.addEventListener("abort", () => {
        try {
          controller.error(new DOMException("The operation was aborted.", "AbortError"));
        } catch {
          /* already closed */
        }
      });
    },
  });
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

/** Split bytes into pieces of the given sizes (cycled), so chunk borders fall mid-line and mid-character. */
function splitBytes(bytes: Uint8Array, sizes: number[]): Uint8Array[] {
  const out: Uint8Array[] = [];
  let i = 0;
  let k = 0;
  while (i < bytes.length) {
    const n = sizes[k++ % sizes.length];
    out.push(bytes.slice(i, i + n));
    i += n;
  }
  return out;
}

function fakeFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => handler(String(input), init ?? {}));
}

const REQUEST = { provider: "scripted", model: "scripted-v1", scope: { kind: "row" as const } };

describe("SseParser", () => {
  it("gives the same events however the text is split, with LF, CRLF and CR line ends", () => {
    for (const eol of ["\n", "\r\n", "\r"]) {
      const text = FULL_RUN.replace(/\n/g, eol);
      const wp = new SseParser();
      const whole = [...wp.feed(text), ...wp.end()];
      expect(whole.map((e) => e.event)).toEqual(["started", "progress", "tool_call", "suggestion", "progress", "text", "done"]);
      for (let cut = 1; cut < text.length; cut += 7) {
        const p = new SseParser();
        const got = [...p.feed(text.slice(0, cut)), ...p.feed(text.slice(cut)), ...p.end()];
        expect(got).toEqual(whole);
      }
      // One character at a time.
      const p = new SseParser();
      const got = [...[...text].flatMap((ch) => p.feed(ch)), ...p.end()];
      expect(got).toEqual(whole);
    }
  });

  it("joins several data lines, skips comments and drops an unfinished trailing event", () => {
    const p = new SseParser();
    expect(p.feed(": hi\nevent: text\ndata: a\ndata: b\n\nevent: text\ndata: {")).toEqual([{ event: "text", data: "a\nb" }]);
    expect(p.end()).toEqual([]);
  });

  it("ignores unknown events and unreadable data", () => {
    expect(toAssistantEvent({ event: "ping", data: "{}" })).toBeNull();
    expect(toAssistantEvent({ event: "text", data: "not json" })).toBeNull();
    expect(toAssistantEvent({ event: "text", data: '{"text":"x"}' })).toEqual({ event: "text", data: { text: "x" } });
  });
});

describe("applyEvent", () => {
  it("tracks listed, beyond, progress (handled of listed), conversation and the end reason", () => {
    let s = applyEvent({ ...INITIAL_RUN_STATE, status: "starting" }, { event: "started", data: STARTED } as never);
    expect(s.status).toBe("running");
    expect(s.beyond).toBe(9);
    expect(s.progress).toEqual({ handled: 0, listed: 2 });
    expect(s.conversationId).toBe("conv-1");
    s = applyEvent(s, { event: "progress", data: { handled: 1, listed: 2 } });
    expect(s.progress).toEqual({ handled: 1, listed: 2 });
    s = applyEvent(s, { event: "error", data: { kind: "rate_limited", message: "Slow down." } });
    s = applyEvent(s, { event: "done", data: { reason: "error", handled: 1, listed: 2, notHandled: 1 } });
    expect(s.status).toBe("failed");
    expect(s.errors).toHaveLength(1);
    expect(s.done?.notHandled).toBe(1);
  });
});

describe("AssistantRunController", () => {
  it("follows a whole run split into awkward chunks (mid-line and mid-UTF-8 character)", async () => {
    const bytes = new TextEncoder().encode(FULL_RUN);
    const onSuggestion = vi.fn();
    const onEnd = vi.fn();
    const fetchImpl = fakeFetch((_url, init) => streamResponse(splitBytes(bytes, [1, 3, 5, 2, 13]), init.signal));
    const c = new AssistantRunController({ fetchImpl, onSuggestion, onEnd });
    const seen: string[] = [];
    c.subscribe(() => seen.push(c.getState().status));
    await c.start({ jobId: "job-1", request: REQUEST, providerKey: null });
    const s = c.getState();
    expect(s.status).toBe("finished");
    expect(s.events.map((e) => e.event)).toEqual(["started", "progress", "tool_call", "suggestion", "progress", "text", "done"]);
    expect(s.listed[0].label).toBe("Créatinine");
    expect(s.texts[0].text).toBe("Done with the first item — next, the link.");
    expect(s.suggestions[0].reason).toBe(SUGGESTION.reason);
    expect(s.progress).toEqual({ handled: 1, listed: 2 });
    expect(s.beyond).toBe(9);
    expect(s.assistantRunId).toBe("ar-1");
    expect(onSuggestion).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(seen[0]).toBe("starting");
    expect(seen).toContain("running");
  });

  it("sends the key in the x-provider-key header only: not in the URL, the body or the state", async () => {
    const fetchImpl = fakeFetch((_url, init) => streamResponse([new TextEncoder().encode(FULL_RUN)], init.signal));
    const c = new AssistantRunController({ fetchImpl });
    await c.start({ jobId: "job 1", request: { ...REQUEST, provider: "anthropic" }, providerKey: KEY, env: "dev" });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(String(url)).toBe("/api/harmonize/runs/job%201/assistant/runs");
    expect(String(url)).not.toContain(KEY);
    expect(String(init?.body)).not.toContain(KEY);
    const headers = init?.headers as Record<string, string>;
    expect(headers[PROVIDER_KEY_HEADER]).toBe(KEY);
    expect(headers["X-Biomapper-Env"]).toBe("dev");
    expect(init?.method).toBe("POST");
    expect(JSON.stringify(c.getState())).not.toContain(KEY);
  });

  it("sends no key header for a keyless provider", async () => {
    const fetchImpl = fakeFetch((_url, init) => streamResponse([new TextEncoder().encode(FULL_RUN)], init.signal));
    await new AssistantRunController({ fetchImpl }).start({ jobId: "j", request: REQUEST, providerKey: null });
    const headers = fetchImpl.mock.calls[0][1]?.headers as Record<string, string>;
    expect(PROVIDER_KEY_HEADER in headers).toBe(false);
  });

  it("shows the server's message when the run is refused before the stream starts", async () => {
    const fetchImpl = fakeFetch(
      () =>
        new Response(JSON.stringify({ detail: "An API key is required to run the assistant." }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        }),
    );
    const c = new AssistantRunController({ fetchImpl });
    await c.start({ jobId: "j", request: REQUEST, providerKey: null });
    expect(c.getState().status).toBe("failed");
    expect(c.getState().requestError).toBe("An API key is required to run the assistant.");
    expect(c.getState().events).toEqual([]);
  });

  it("refuses a 200 that is not the event stream (a web page under a wrong path)", async () => {
    const fetchImpl = fakeFetch(() => new Response("<!doctype html><p>app</p>", { status: 200, headers: { "Content-Type": "text/html" } }));
    const c = new AssistantRunController({ fetchImpl });
    await c.start({ jobId: "j", request: REQUEST, providerKey: null });
    expect(c.getState().status).toBe("failed");
    expect(c.getState().requestError).toMatch(/did not answer with the assistant's stream/);
  });

  it("reports a network failure before the stream", async () => {
    const fetchImpl = fakeFetch(() => Promise.reject(new TypeError("Failed to fetch")));
    const c = new AssistantRunController({ fetchImpl });
    await c.start({ jobId: "j", request: REQUEST, providerKey: null });
    expect(c.getState().status).toBe("failed");
    expect(c.getState().requestError).toBeTruthy();
  });

  it("cancel closes the connection and ends as stopped, keeping what arrived", async () => {
    const head = new TextEncoder().encode(sse("started", STARTED) + sse("progress", { handled: 0, listed: 2 }));
    const fetchImpl = fakeFetch((_url, init) => streamResponse([head], init.signal, { hang: true }));
    const c = new AssistantRunController({ fetchImpl });
    const running = c.start({ jobId: "j", request: REQUEST, providerKey: null });
    await vi.waitFor(() => expect(c.getState().status).toBe("running"));
    c.cancel();
    await running;
    expect(c.getState().status).toBe("stopped");
    expect(c.getState().requestError).toMatch(/cancelled/);
    expect(c.getState().started?.assistantRunId).toBe("ar-1");
  });

  it("cancel before the server answers ends as stopped", async () => {
    const fetchImpl = fakeFetch(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
    );
    const c = new AssistantRunController({ fetchImpl });
    const running = c.start({ jobId: "j", request: REQUEST, providerKey: null });
    expect(c.getState().status).toBe("starting");
    await c.stop(); // no run id yet: closes the connection
    await running;
    expect(c.getState().status).toBe("stopped");
  });

  it("stop calls the stop route with the run id; the stream then ends with done (stopped)", async () => {
    const enc = new TextEncoder();
    let push: ((s: string) => void) | null = null;
    let close: (() => void) | null = null;
    const fetchImpl = fakeFetch((url, init) => {
      if (url.endsWith("/stop")) {
        push?.(sse("done", { reason: "stopped", handled: 0, listed: 2, notHandled: 2 }));
        close?.();
        return new Response(JSON.stringify({ assistantRunId: "ar-1", stopping: true }), { status: 200 });
      }
      const body = new ReadableStream<Uint8Array>({
        start(ctrl) {
          push = (s) => ctrl.enqueue(enc.encode(s));
          close = () => ctrl.close();
          ctrl.enqueue(enc.encode(sse("started", STARTED)));
          init.signal?.addEventListener("abort", () => ctrl.error(new DOMException("aborted", "AbortError")));
        },
      });
      return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    });
    const c = new AssistantRunController({ fetchImpl });
    const running = c.start({ jobId: "j", request: REQUEST, providerKey: KEY });
    await vi.waitFor(() => expect(c.getState().status).toBe("running"));
    await c.stop();
    await running;
    const stopCall = fetchImpl.mock.calls.find(([u]) => String(u).endsWith("/stop"));
    expect(String(stopCall?.[0])).toBe("/api/harmonize/runs/j/assistant/runs/ar-1/stop");
    expect(JSON.stringify(stopCall?.[1] ?? {})).not.toContain(KEY);
    expect(c.getState().status).toBe("stopped");
    expect(c.getState().done?.reason).toBe("stopped");
  });

  it("a stream that closes without done is a failure, with suggestions kept", async () => {
    const text = sse("started", STARTED) + sse("suggestion", SUGGESTION);
    const fetchImpl = fakeFetch((_url, init) => streamResponse([new TextEncoder().encode(text)], init.signal));
    const c = new AssistantRunController({ fetchImpl });
    await c.start({ jobId: "j", request: REQUEST, providerKey: null });
    expect(c.getState().status).toBe("failed");
    expect(c.getState().requestError).toMatch(/closed before it finished/);
    expect(c.getState().suggestions).toHaveLength(1);
  });

  it("an error event then done(error) ends as failed with the error listed", async () => {
    const text =
      sse("started", STARTED) +
      sse("error", { kind: "bad_key", message: "The provider rejected the API key." }) +
      sse("done", { reason: "error", handled: 0, listed: 2, notHandled: 2 });
    const fetchImpl = fakeFetch((_url, init) => streamResponse([new TextEncoder().encode(text)], init.signal));
    const c = new AssistantRunController({ fetchImpl });
    await c.start({ jobId: "j", request: REQUEST, providerKey: KEY });
    expect(c.getState().status).toBe("failed");
    expect(c.getState().errors[0]).toEqual({ kind: "bad_key", message: "The provider rejected the API key." });
  });

  it("ignores a second start while a run is active", async () => {
    const fetchImpl = fakeFetch((_url, init) => streamResponse([], init.signal, { hang: true }));
    const c = new AssistantRunController({ fetchImpl });
    const first = c.start({ jobId: "j", request: REQUEST, providerKey: null });
    await c.start({ jobId: "j", request: REQUEST, providerKey: null });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    c.cancel();
    await first;
  });
});
