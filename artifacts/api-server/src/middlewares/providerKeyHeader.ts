import type { Request, Response, NextFunction, RequestHandler } from "express";

/**
 * The researcher's LLM provider key for the review assistant. It is sent as this header on one
 * route only, the assistant-run route, and nowhere else.
 */
export const PROVIDER_KEY_HEADER = "x-provider-key";

/** `POST /api/harmonize/runs/:jobId/assistant/runs`: the only route the key may reach. */
const ASSISTANT_RUN_PATH = /^\/api\/harmonize\/runs\/[^/?#]+\/assistant\/runs\/?$/;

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
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!isAssistantRunRequest(req.method, req.originalUrl)) {
      delete req.headers[PROVIDER_KEY_HEADER];
    }
    next();
  };
}
