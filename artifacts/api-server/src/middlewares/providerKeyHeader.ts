import type { Request, Response, NextFunction, RequestHandler } from "express";

/**
 * The researcher's LLM provider key for the review assistant. It is sent as this header on one
 * route only, the assistant-run route, and nowhere else.
 */
export const PROVIDER_KEY_HEADER = "x-provider-key";

/** `POST /api/harmonize/runs/:jobId/assistant/runs`: the only route the key may reach. */
const ASSISTANT_RUN_PATH = /^\/api\/harmonize\/runs\/[^/?#]+\/assistant\/runs\/?$/;

/** Longest key accepted; every provider's keys are far shorter (security review S2). */
export const MAX_KEY_CHARS = 512;
const PRINTABLE_NO_SPACE = /^[\x21-\x7e]+$/;

/** Whether a provider key is acceptable: at most 512 printable ASCII characters, no spaces. */
export function isAcceptableKey(value: string): boolean {
  const key = value.trim();
  return key.length > 0 && key.length <= MAX_KEY_CHARS && PRINTABLE_NO_SPACE.test(key);
}

export function isAssistantRunRequest(method: string | undefined, originalUrl: string): boolean {
  const path = originalUrl.split("?")[0];
  return method === "POST" && ASSISTANT_RUN_PATH.test(path);
}

/**
 * providerKeyHeaderMiddleware: drops `x-provider-key` from every request except
 * `POST /api/harmonize/runs/:jobId/assistant/runs`, before any proxy copies the headers.
 *
 * Like the identity header, this rewrites `req.headers` rather than using a `proxyReq` hook,
 * because http-proxy skips that event for requests carrying `Expect`. The key is never logged:
 * the request logger records only method, path (without query) and status, and no proxy error
 * handler logs headers. It is mounted first so nothing before it sees the header either.
 */
export function providerKeyHeaderMiddleware(): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!isAssistantRunRequest(req.method, req.originalUrl)) {
      delete req.headers[PROVIDER_KEY_HEADER];
      next();
      return;
    }
    const raw = req.headers[PROVIDER_KEY_HEADER];
    if (raw !== undefined) {
      const value = Array.isArray(raw) ? raw.join(",") : raw;
      if (Array.isArray(raw) || !isAcceptableKey(value)) {
        // Refused here, before any proxy: an oversized or malformed key never reaches the API.
        delete req.headers[PROVIDER_KEY_HEADER];
        res.status(400).json({
          detail: `That does not look like an API key: a key is at most ${MAX_KEY_CHARS} printable characters with no spaces.`,
        });
        return;
      }
    }
    next();
  };
}
