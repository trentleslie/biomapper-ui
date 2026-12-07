/**
 * Provider key header tests: the real app.ts wiring in front of a local stub upstream.
 *
 * `x-provider-key` (the researcher's own LLM key for the review assistant) must reach the
 * Python API on `POST /api/harmonize/runs/:jobId/assistant/runs` only, and never appear in the
 * Express logs. Fake key strings only.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { Writable } from "node:stream";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const CANARY = "sk-FAKE-express-canary-5c1d0e9aNOTAREALKEY";

vi.mock("@clerk/express", () => ({
  clerkMiddleware: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  getAuth: (req: http.IncomingMessage) => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? "");
    return { userId: m ? m[1] : null };
  },
}));

const logged: string[] = [];
vi.mock("../src/lib/logger", async () => {
  const { default: pino } = await import("pino");
  const sink = new Writable({
    write(chunk, _enc, cb) {
      logged.push(chunk.toString());
      cb();
    },
  });
  return { logger: pino({ level: "trace" }, sink) };
});

type Seen = { method: string; url: string; headers: http.IncomingHttpHeaders };
let upstream: http.Server;
let seen: Seen[] = [];
let appServer: http.Server | undefined;

beforeAll(async () => {
  upstream = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      seen.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
  process.env.PYTHON_API_PORT = String((upstream.address() as AddressInfo).port);
});

afterAll(async () => {
  await new Promise<void>((r) => upstream.close(() => r()));
});

afterEach(async () => {
  seen = [];
  if (appServer) {
    appServer.closeAllConnections();
    await new Promise<void>((r) => appServer!.close(() => r()));
    appServer = undefined;
  }
});

async function startApp(): Promise<number> {
  process.env.CLERK_SECRET_KEY = "sk_test_stub";
  vi.resetModules();
  const { default: app } = await import("../src/app");
  appServer = http.createServer(app);
  await new Promise<void>((r) => appServer!.listen(0, "127.0.0.1", r));
  return (appServer.address() as AddressInfo).port;
}

function send(port: number, method: string, path: string, key: string = CANARY): Promise<number> {
  const body = method === "GET" ? "" : JSON.stringify({ provider: "openai" });
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path,
        method,
        headers: {
          authorization: "Bearer user_real",
          "x-provider-key": key,
          ...(body ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) } : {}),
        },
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode ?? 0));
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

describe("provider key header", () => {
  it("reaches the assistant-run route", async () => {
    const port = await startApp();
    expect(await send(port, "POST", "/api/harmonize/runs/abc123/assistant/runs")).toBe(200);
    expect(await send(port, "POST", "/api/harmonize/runs/abc123/assistant/runs?x=1")).toBe(200);
    expect(seen.map((s) => s.url)).toEqual([
      "/harmonize/runs/abc123/assistant/runs",
      "/harmonize/runs/abc123/assistant/runs?x=1",
    ]);
    for (const s of seen) expect(s.headers["x-provider-key"]).toBe(CANARY);
  });

  const OTHER: [string, string][] = [
    ["GET", "/api/harmonize/runs/abc123/assistant/runs"],
    ["POST", "/api/harmonize/runs/abc123/assistant/runs/arun-1/stop"],
    ["GET", "/api/harmonize/assistant/providers"],
    ["GET", "/api/harmonize/runs/abc123/suggestions"],
    ["PUT", "/api/harmonize/runs/abc123/decisions/jref-1"],
    ["POST", "/api/harmonize/cohorts"],
    ["POST", "/api/map/batch"],
    ["GET", "/api/jobs"],
    ["POST", "/api/feedback"],
    ["GET", "/api/benchmark"],
    ["POST", "/api/discovery/vocabularies"],
    ["GET", "/api/flags"],
  ];

  it.each(OTHER)("%s %s: the header is dropped", async (method, path) => {
    const port = await startApp();
    await send(port, method, path);
    expect(seen).toHaveLength(1);
    expect(seen[0].headers).not.toHaveProperty("x-provider-key");
  });

  it("refuses an oversized or malformed key before the proxy", async () => {
    const port = await startApp();
    const route = "/api/harmonize/runs/abc123/assistant/runs";
    expect(await send(port, "POST", route, "k".repeat(513))).toBe(400);
    expect(await send(port, "POST", route, "sk-has space-inside")).toBe(400);
    expect(await send(port, "POST", route, "sk-tab\there")).toBe(400);
    expect(seen).toHaveLength(0);
    expect(await send(port, "POST", route, "k".repeat(512))).toBe(200);
    expect(seen).toHaveLength(1);
  });

  it("is never written to the Express logs", async () => {
    logged.length = 0;
    const port = await startApp();
    await send(port, "POST", "/api/harmonize/runs/abc123/assistant/runs");
    await send(port, "GET", "/api/harmonize/runs/abc123/suggestions");
    expect(logged.length).toBeGreaterThan(0);
    const all = logged.join("\n");
    for (const frag of [CANARY, CANARY.slice(0, 12), CANARY.slice(-12)]) {
      expect(all).not.toContain(frag);
    }
  });
});
