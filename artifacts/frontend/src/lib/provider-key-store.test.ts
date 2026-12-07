import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AssistantRunController } from "./assistant-stream";
import { createProviderKeyStore } from "./provider-key-store";

const KEY = "canary-key-not-real-abcdef123456";

/** A storage double whose every method records a call. */
function spyStorage() {
  return { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn(), clear: vi.fn(), key: vi.fn(), length: 0 };
}

describe("provider key store", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sets, replaces and clears a key per provider, and the snapshot never holds the key", () => {
    const s = createProviderKeyStore();
    const seen = vi.fn();
    s.subscribe(seen);
    s.setProvider("anthropic");
    s.setKey("anthropic", `  ${KEY}  `);
    expect(s.keyFor("anthropic")).toBe(KEY);
    expect(s.keyFor("openai")).toBeNull();
    expect(s.getSnapshot().withKey).toEqual(["anthropic"]);
    expect(JSON.stringify(s.getSnapshot())).not.toContain(KEY);
    s.setKey("anthropic", "second-dummy-key");
    expect(s.keyFor("anthropic")).toBe("second-dummy-key");
    s.setKey("openai", "dummy-openai");
    s.clearKey("anthropic");
    expect(s.getSnapshot().withKey).toEqual(["openai"]);
    s.setKey("openai", "   ");
    expect(s.getSnapshot().withKey).toEqual([]);
    s.setKey("gemini", "x");
    s.clearKey();
    expect(s.getSnapshot().withKey).toEqual([]);
    expect(seen).toHaveBeenCalled();
  });

  it("changing provider drops the chosen model, keeping the keys", () => {
    const s = createProviderKeyStore();
    s.setProvider("anthropic");
    s.setModel("m1");
    s.setKey("anthropic", KEY);
    s.setProvider("openai");
    expect(s.getSnapshot()).toEqual({ withKey: ["anthropic"], provider: "openai", model: null });
  });

  it("a new store (a reload) starts with no key", () => {
    createProviderKeyStore().setKey("anthropic", KEY);
    expect(createProviderKeyStore().keyFor("anthropic")).toBeNull();
  });

  it("never touches browser storage, cookies or the URL while a key is set, used and cleared", async () => {
    const local = spyStorage();
    const session = spyStorage();
    const idbOpen = vi.fn();
    const cookieSet = vi.fn();
    const pushState = vi.fn();
    const replaceState = vi.fn();
    vi.stubGlobal("localStorage", local);
    vi.stubGlobal("sessionStorage", session);
    vi.stubGlobal("indexedDB", { open: idbOpen });
    vi.stubGlobal("document", {
      get cookie() {
        return "";
      },
      set cookie(v: string) {
        cookieSet(v);
      },
    });
    vi.stubGlobal("history", { pushState, replaceState });

    const s = createProviderKeyStore();
    s.setProvider("anthropic");
    s.setKey("anthropic", KEY);
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ detail: "no" }), { status: 400, headers: { "Content-Type": "application/json" } }),
    );
    await new AssistantRunController({ fetchImpl }).start({
      jobId: "j",
      request: { provider: "anthropic" },
      providerKey: s.keyFor("anthropic"),
    });
    s.setKey("anthropic", "replacement-dummy");
    s.clearKey();

    for (const m of [local, session]) {
      expect(m.setItem).not.toHaveBeenCalled();
      expect(m.getItem).not.toHaveBeenCalled();
    }
    expect(idbOpen).not.toHaveBeenCalled();
    expect(cookieSet).not.toHaveBeenCalled();
    expect(pushState).not.toHaveBeenCalled();
    expect(replaceState).not.toHaveBeenCalled();
  });
});

describe("source scan (M1, M7)", () => {
  // The key path and the placeholder must never reach for browser storage, and model text must never be HTML.
  const root = path.resolve(import.meta.dirname, "..");
  const files = [
    "lib/provider-key-store.ts",
    "contexts/provider-key-context.tsx",
    "lib/assistant-stream.ts",
    "hooks/use-assistant-run.ts",
    "hooks/use-review.ts",
    "lib/review-decisions.ts",
    // Every file a Review-stage team may change.
    "components/harmonize/ReviewStage.tsx",
    "components/harmonize/ReviewSummary.tsx",
    "components/harmonize/FlagItems.tsx",
    ...(existsSync(path.join(root, "components/harmonize/review")) ? readdirSync(path.join(root, "components/harmonize/review"), { recursive: true }) : [])
      .map(String)
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
      .map((f) => `components/harmonize/review/${f}`),
  ];

  it.each(files)("%s uses no browser storage and no raw HTML", (rel) => {
    const src = readFileSync(path.join(root, rel), "utf8")
      // Comments may name what is forbidden.
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");
    expect(src).not.toMatch(/localStorage|sessionStorage|indexedDB|idb-keyval|document\.cookie|pushState|replaceState/);
    expect(src).not.toMatch(/dangerouslySetInnerHTML|innerHTML/);
  });
});

describe("the placeholder key input never invites a password manager (security review N3)", () => {
  const src = readFileSync(
    path.join(import.meta.dirname, "..", "components", "harmonize", "review", "AssistantReview.tsx"),
    "utf8",
  ).replace(/(^|[^:])\/\/.*$/gm, "$1");
  const input = /<Input\s+id="assistant-key-input"[\s\S]*?\/>/.exec(src)?.[0] ?? "";

  it("has the key input", () => {
    expect(input).toContain('type="password"');
  });

  it("asks password managers not to save or fill it", () => {
    expect(input).toContain('autoComplete="new-password"');
    expect(input).toMatch(/data-1p-ignore/);
    expect(input).toMatch(/data-lpignore="true"/);
  });

  it("sits in no form and nothing submits it", () => {
    expect(src).not.toMatch(/<form\b/);
    expect(src).not.toMatch(/type="submit"/);
    expect(src).not.toMatch(/onSubmit/);
  });
});
