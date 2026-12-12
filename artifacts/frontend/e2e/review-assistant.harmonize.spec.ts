import { test, expect, type Route } from "@playwright/test";
import { goto, isolate, type Stub } from "./helpers";

// The assistant review (Review stage, "Assistant review" tab), walked against stubbed /api answers:
// connect with a rejected key then a working one, run the assistant, read a suggestion beside BioMapper's evidence,
// decide links and rows one by one and in bulk, add a note, clear, download, and reload (the key is gone, the
// decisions stay). Every name below is invented.

const JOB = "jobreview1";
const RUN = {
  jobId: JOB,
  kind: "harmonize_cohorts",
  labels: ["invented_a", "invented_b"],
  entity: "metabolites",
  createdAt: "2026-12-06T06:42:25Z",
  state: "complete",
  stage: "done",
  progress: null,
  reason: null,
  cohorts: [{ label: "invented_a", rows: 10 }, { label: "invented_b", rows: 10 }],
  kgBuild: "2.3.0 (test)",
  kgVerified: true,
};

type Kind = "row" | "link";
interface Item {
  ref: string;
  kind: Kind;
  impact: number;
  label: string;
  reasons: string[];
  engineChoice: string | null;
  nodes: string[];
  nRows: number;
  cohorts: string[];
  evidence: string;
  suggestion: null;
}
const ITEMS: Item[] = [
  { ref: "lref-1", kind: "link", impact: 2, label: "Creatinine | Creatinine", reasons: ["ambiguous"], engineChoice: null, nodes: ["RM:1", "RM:1"], nRows: 2, cohorts: ["invented_a", "invented_b"], evidence: "names_captured", suggestion: null },
  { ref: "jref-1", kind: "row", impact: 1, label: "Fish oil", reasons: ["uncorroborated"], engineChoice: "CHEBI:10", nodes: [], nRows: 1, cohorts: ["invented_a"], evidence: "present", suggestion: null },
  { ref: "jref-2", kind: "row", impact: 1, label: "Vitamin B", reasons: ["contradicted"], engineChoice: "CHEBI:20", nodes: [], nRows: 1, cohorts: ["invented_b"], evidence: "present", suggestion: null },
];
const CANDIDATES: Record<string, { curie: string; name: string; score: number; categories: string[]; synonyms: string[] }[]> = {
  "jref-1": [
    { curie: "CHEBI:11", name: "omega-3 fatty acid", score: 2.5, categories: [], synonyms: ["n-3 PUFA"] },
    { curie: "CHEBI:10", name: "fish oil extract", score: 1.1, categories: [], synonyms: [] },
  ],
  "jref-2": [{ curie: "CHEBI:20", name: "vitamin B complex", score: 0.9, categories: [], synonyms: [] }],
};
const DETAIL: Record<string, unknown> = {
  "lref-1": {
    ref: "lref-1",
    kind: "link",
    jobId: JOB,
    impact: 2,
    nextStep: "",
    row: null,
    link: {
      linkKind: "two_cohort",
      basis: "node",
      bases: ["node"],
      reviewReasons: ["ambiguous"],
      nRowPairs: 1,
      cohorts: ["invented_a", "invented_b"],
      question: "One row links to more than one row in the other cohort. Is this pair the same entity?",
      a: { node: "RM:1", nodeName: "Creatinine", rows: [{ cohort: "invented_a", key: "a1", name: "Creatinine" }], certificateStates: { corroborated: 1 } },
      b: { node: "RM:1", nodeName: "Creatinine", rows: [{ cohort: "invented_b", key: "b1", name: "Creatinine" }], certificateStates: { corroborated: 1 } },
    },
  },
  "jref-1": { ref: "jref-1", kind: "row", jobId: JOB, impact: 1, nextStep: "", link: null, row: { name: "Fish oil", engineChoice: "CHEBI:10", certificateState: "uncorroborated", rows: [{ cohort: "invented_a", key: "a2", name: "Fish oil" }], candidatesStatus: "present" } },
  "jref-2": { ref: "jref-2", kind: "row", jobId: JOB, impact: 1, nextStep: "", link: null, row: { name: "Vitamin B", engineChoice: "CHEBI:20", certificateState: "contradicted", rows: [{ cohort: "invented_b", key: "b2", name: "Vitamin B" }], candidatesStatus: "present" } },
};
const PROVIDERS = {
  maxItems: 50,
  maxMessageChars: 2000,
  providers: [
    { id: "anthropic", label: "Anthropic", needsKey: true, keyHint: "sk-ant-…", defaultModel: "claude-a", models: [{ id: "claude-a", label: "Claude A" }, { id: "claude-b", label: "Claude B" }] },
    { id: "openai", label: "OpenAI", needsKey: true, keyHint: "sk-…", defaultModel: "gpt-a", models: [{ id: "gpt-a", label: "GPT A" }] },
    { id: "gemini", label: "Google Gemini", needsKey: true, keyHint: "AIza…", defaultModel: "gem-a", models: [{ id: "gem-a", label: "Gemini A" }] },
    { id: "openrouter", label: "OpenRouter", needsKey: true, keyHint: "sk-or-…", defaultModel: "or-a", models: [{ id: "or-a", label: "OR A" }] },
    { id: "scripted", label: "Scripted model (test harness)", needsKey: true, keyHint: "scripted-…", defaultModel: "scripted-v1", models: [{ id: "scripted-v1", label: "Scripted model" }] },
  ],
};
// The reason carries markup and a web address: it must show as typed characters (M7).
const PICKS: Record<string, { choice: string; reason: string }> = {
  "lref-1": { choice: "different", reason: "Different sample types. <b>bold</b> https://example.invalid/x" },
  "jref-1": { choice: "CHEBI:11", reason: "The top-scoring candidate names the class." },
};

function sse(events: [string, unknown][]): string {
  return events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join("");
}

function reviewStubs() {
  const suggestions = new Map<string, Record<string, unknown>>();
  const decisions = new Map<string, Record<string, unknown>>();
  const runRequests: { key: string | null; body: Record<string, unknown> }[] = [];
  const bulkRequests: Record<string, unknown>[] = [];
  let flagged = 3;

  // A null note keeps the note the item has (as the bulk route does when the request carries none).
  const decide = (ref: string, status: string, answer: string | null, note: string | null) => {
    const s = suggestions.get(ref);
    if (note === null) note = (decisions.get(ref)?.note as string | undefined) ?? "";
    decisions.set(ref, {
      ref,
      status,
      answer,
      suggestionId: s ? s.suggestionId : null,
      matchesSuggestion: status === "settled" && s ? s.choice === answer : null,
      note: note ?? "",
      decidedAt: "2026-12-06T07:00:00Z",
    });
  };

  const stubs: Record<string, Stub> = {
    "/api/harmonize/runs": [RUN],
    [`/api/harmonize/runs/${JOB}`]: RUN,
    [`/api/harmonize/runs/${JOB}/report`]: {},
    [`/api/harmonize/runs/${JOB}/items`]: async (route: Route) => route.fulfill({ json: { total: 5, flaggedTotal: flagged, items: [] } }),
    [`/api/harmonize/runs/${JOB}/review-items`]: { jobId: JOB, total: ITEMS.length, counts: { row: 2, link: 1 }, skippedNoNode: 0, offset: 0, limit: 50, nextOffset: null, items: ITEMS },
    "/api/harmonize/assistant/providers": PROVIDERS,
    [`/api/harmonize/runs/${JOB}/suggestions`]: async (route: Route) => route.fulfill({ json: { jobId: JOB, suggestions: [...suggestions.values()] } }),
    [`/api/harmonize/runs/${JOB}/decisions`]: async (route: Route) => route.fulfill({ json: { jobId: JOB, decisions: [...decisions.values()] } }),
    [`/api/harmonize/runs/${JOB}/decisions/bulk`]: async (route: Route) => {
      const body = route.request().postDataJSON() as { refs: string[]; status: string; useSuggestion?: boolean; answer?: string | null; note?: string | null };
      bulkRequests.push(body);
      const skipped: string[] = [];
      for (const ref of body.refs) {
        const s = suggestions.get(ref);
        if (body.useSuggestion && !s) {
          skipped.push(ref);
          continue;
        }
        decide(ref, body.status, body.status === "settled" ? (body.useSuggestion ? (s!.choice as string) : body.answer ?? null) : null, body.note ?? null);
      }
      return route.fulfill({ json: { jobId: JOB, decisions: body.refs.filter((r) => !skipped.includes(r)).map((r) => decisions.get(r)), skipped } });
    },
    [`/api/harmonize/runs/${JOB}/decisions/clear`]: async (route: Route) => {
      const body = route.request().postDataJSON() as { refs: string[] | null };
      for (const r of body.refs ?? [...decisions.keys()]) decisions.delete(r);
      return route.fulfill({ json: { jobId: JOB, cleared: body.refs?.length ?? 0 } });
    },
    [`/api/harmonize/runs/${JOB}/assistant/runs`]: async (route: Route) => {
      const key = route.request().headers()["x-provider-key"] ?? null;
      const body = route.request().postDataJSON() as Record<string, unknown>;
      runRequests.push({ key, body });
      const listed = ITEMS.map((i, n) => ({ ref: i.ref, kind: i.kind, label: i.label, evidence: i.evidence, engineChoice: i.engineChoice, position: n + 1 }));
      const started = { assistantRunId: "arun-1", conversationId: "conv-1", turn: 1, provider: "scripted", model: "scripted-v1", listed, listedCount: listed.length, beyond: 0 };
      if (!key) return route.fulfill({ status: 400, json: { detail: "An API key is required to run the assistant." } });
      if (key.startsWith("scripted-reject-")) {
        return route.fulfill({
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
          body: sse([
            ["started", started],
            ["error", { kind: "bad_key", message: "The provider rejected this API key. Check the key and the provider, then try again." }],
            ["done", { reason: "error", handled: 0, listed: 3, notHandled: 3 }],
          ]),
        });
      }
      const events: [string, unknown][] = [["started", started], ["progress", { handled: 0, listed: 3 }]];
      let handled = 0;
      for (const [ref, pick] of Object.entries(PICKS)) {
        const s = { ref, suggestionId: `sugg-${ref}`, choice: pick.choice, choiceSource: "candidate", reason: pick.reason, provider: "scripted", model: "scripted-v1", recordedAt: "2026-12-06T06:50:00Z" };
        const item = ITEMS.find((i) => i.ref === ref)!;
        suggestions.set(ref, { ...s, kind: item.kind, label: item.label, byAssistant: true, assistantRunId: "arun-1" });
        handled += 1;
        events.push(["tool_call", { tool: "get_review_item", refs: [ref], outcome: "ok", message: "" }], ["suggestion", s], ["progress", { handled, listed: 3 }]);
      }
      events.push(["text", { text: "Two of three done. *not markdown* <i>x</i>" }], ["done", { reason: "finished", handled, listed: 3, notHandled: 3 - handled }]);
      return route.fulfill({ status: 200, headers: { "Content-Type": "text/event-stream" }, body: sse(events) });
    },
    [`/api/harmonize/runs/${JOB}/export`]: async (route: Route, url: URL) => {
      expect(url.searchParams.get("table")).toBe("review_items");
      const header = "ref,kind,label,engine_choice,certificate_state,assistant_choice,assistant_reason,assistant_provider,assistant_model,decision_status,decision_answer,decision_note,decided_at";
      const lines = ITEMS.map((i) => {
        const s = suggestions.get(i.ref);
        const d = decisions.get(i.ref);
        return [i.ref, i.kind, i.label, i.engineChoice ?? "", "", s?.choice ?? "", s ? JSON.stringify(s.reason) : "", s ? "scripted" : "", s ? "scripted-v1" : "", d?.status ?? "", d?.answer ?? "", d?.note ?? "", d?.decidedAt ?? ""].join(",");
      });
      return route.fulfill({
        status: 200,
        body: [header, ...lines].join("\r\n"),
        headers: { "Content-Type": "text/csv", "Content-Disposition": `attachment; filename="review_items.${url.searchParams.get("format")}"` },
      });
    },
  };
  // One route per item for detail and candidates, and the decision writes.
  for (const i of ITEMS) {
    stubs[`/api/harmonize/runs/${JOB}/review-items/${i.ref}`] = DETAIL[i.ref];
    stubs[`/api/harmonize/runs/${JOB}/review-items/${i.ref}/candidates`] = { ref: i.ref, kind: i.kind, status: "present", engineChoice: i.engineChoice, candidates: CANDIDATES[i.ref] ?? [] };
    stubs[`/api/harmonize/runs/${JOB}/decisions/${i.ref}`] = async (route: Route) => {
      const body = route.request().postDataJSON() as { status: string; answer?: string | null; note?: string | null };
      decide(i.ref, body.status, body.answer ?? null, body.note ?? "");
      return route.fulfill({ json: decisions.get(i.ref) });
    };
  }
  return { stubs, runRequests, bulkRequests, decisions, flaggedTotal: () => flagged };
}

test.describe("review assistant @app", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      window.setInterval(() => {
        for (const el of Array.from(document.querySelectorAll("vite-error-overlay"))) {
          if (/clerk/i.test(el.shadowRoot?.textContent ?? "")) el.remove();
        }
      }, 100);
    });
  });

  test("connect, a rejected key then a working one, run, decide, download, reload", async ({ page }) => {
    test.setTimeout(90_000);
    const { stubs, runRequests, bulkRequests, decisions } = reviewStubs();
    await isolate(page, stubs);
    await goto(page, `/harmonize/runs/${JOB}/review?view=assistant`);

    // First screen: both progress readouts and step 1.
    await expect(page.getByTestId("review-progress")).toContainText("0 of 3 items with the assistant's suggestion");
    await expect(page.getByTestId("undecided-count")).toContainText("3 of 3 items with no decision yet");
    const steps = page.getByRole("navigation", { name: "Assistant review steps" });
    await expect(steps.getByRole("button", { name: /Connect your assistant/ })).toHaveAttribute("aria-current", "step");
    for (const name of ["Anthropic", "OpenAI", "Google Gemini", "OpenRouter"]) await expect(page.getByRole("radio", { name, exact: true })).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Model" })).toContainText("Claude A (default)");

    // A rejected key: named as the problem, nothing suggested.
    await page.getByRole("radio", { name: "Scripted model (test harness)" }).check();
    const keyInput = page.locator("#assistant-key-input");
    await expect(keyInput).toHaveAttribute("type", "password");
    await keyInput.fill("scripted-reject-walker");
    await page.getByRole("button", { name: "Use this key" }).click();
    await expect(steps.getByRole("button", { name: /Run the assistant/ })).toHaveAttribute("aria-current", "step");
    await expect(page.getByText("scripted-reject-walker")).toHaveCount(0);
    await page.getByRole("radio", { name: /All review items/ }).check();
    await page.getByRole("button", { name: "Start the assistant" }).click();
    await expect(page.getByTestId("assistant-error")).toContainText("The key was rejected");
    await expect(page.getByTestId("assistant-done")).toContainText("3 listed items got no suggestion");

    // Replace the key without reloading, then run again.
    await page.getByRole("button", { name: "Replace the key" }).click();
    await expect(page.getByTestId("connect-bad-key")).toBeVisible();
    await page.locator("#assistant-key-input").fill("scripted-walker-key");
    await page.locator("#assistant-key-input").press("Enter");
    await page.getByRole("textbox", { name: "Message to the assistant (optional)" }).fill("Start with the links.");
    await page.getByRole("button", { name: "Start the assistant" }).click();
    await expect(page.getByTestId("assistant-done")).toContainText("1 listed item got no suggestion");
    expect(runRequests.map((r) => r.key)).toEqual(["scripted-reject-walker", "scripted-walker-key"]);
    expect(runRequests[1].body).toMatchObject({ provider: "scripted", model: "scripted-v1", message: "Start with the links.", scope: {} });
    // Model text is plain text: the markup shows as typed and makes no element.
    const log = page.getByTestId("assistant-log");
    await expect(log).toContainText("Two of three done. *not markdown* <i>x</i>");
    await expect(log.locator("i, b, a, img")).toHaveCount(0);
    await expect(page.getByTestId("review-progress")).toContainText("2 of 3 items with the assistant's suggestion");

    // Open the link from the feed: evidence, then the suggestion labelled as the assistant's.
    await log.getByRole("button", { name: /Open item 1/ }).click();
    const detail = page.getByTestId("item-detail");
    await expect(detail.getByTestId("link-evidence")).toContainText("Node RM:1");
    await expect(detail.getByTestId("suggestion-author")).toContainText("The assistant's suggestion (scripted, scripted-v1)");
    await expect(detail.getByTestId("suggestion-reason")).toHaveText("Different sample types. <b>bold</b> https://example.invalid/x");
    await expect(detail.getByTestId("assistant-suggestion").locator("a, b")).toHaveCount(0);
    await expect(detail.getByTestId("suggestion-facts")).toContainText("Both sides resolve to the same node, RM:1.");

    // Decide the link as the same thing, with a note.
    await detail.getByRole("textbox", { name: "Note (saved with your decision)" }).fill("Same node on both sides.");
    await detail.getByRole("button", { name: "Same thing", exact: true }).click();
    await expect(detail.getByTestId("item-decision")).toContainText("Same thing");
    await expect(detail.getByTestId("item-decision")).toContainText("Differs from the assistant's suggestion");
    await expect(detail.getByTestId("decision-note-saved")).toHaveText("Note: Same node on both sides.");
    await expect(page.getByTestId("undecided-count")).toContainText("2 of 3 items with no decision yet");

    // Next: a row, its candidates and BioMapper's choice; settle with another candidate.
    await detail.getByRole("button", { name: "Next item" }).first().click();
    await expect(detail.getByRole("heading", { name: "Fish oil" })).toBeVisible();
    await expect(detail.getByTestId("engine-choice")).toContainText("CHEBI:10");
    await expect(detail.getByTestId("candidates")).toContainText("omega-3 fatty acid");
    await expect(detail.getByTestId("candidates")).toContainText("2.50");
    await detail.getByRole("combobox", { name: "Answer to settle with" }).click();
    await page.getByRole("option", { name: /fish oil extract/ }).click();
    await detail.getByRole("button", { name: "Settle", exact: true }).click();
    await expect(detail.getByTestId("item-decision")).toContainText("fish oil extract (CHEBI:10)");
    expect(decisions.get("jref-1")).toMatchObject({ status: "settled", answer: "CHEBI:10" });

    // Arrow keys move through the queue.
    const queue = page.getByTestId("review-queue");
    await queue.getByRole("button", { name: /^Item 2:/ }).focus();
    await page.keyboard.press("ArrowDown");
    await expect(detail.getByRole("heading", { name: "Vitamin B" })).toBeVisible();
    await expect(queue.getByRole("button", { name: /^Item 3:/ })).toBeFocused();

    // Bulk: check all, settle with the suggestions. By default the two already decided are kept and the row with no
    // suggestion is skipped.
    await page.getByRole("checkbox", { name: "Check all shown" }).check();
    const bar = page.getByTestId("bulk-bar");
    await expect(bar.getByTestId("bulk-decided")).toContainText("2 of the checked items shown already have a decision; they are kept.");
    await expect(bar.getByTestId("bulk-caution")).toContainText("Suggestions can be wrong");
    await expect(bar.getByTestId("bulk-caution")).toContainText("You have opened every item this would decide.");
    await bar.getByRole("button", { name: "Settle checked items with their suggestions" }).click();
    await expect(page.getByTestId("bulk-message")).toContainText("1 item had no suggestion and was skipped. 2 items already decided were kept.");
    expect(bulkRequests.at(-1)).toEqual({ refs: ["jref-2"], status: "settled", useSuggestion: true });
    expect(decisions.get("lref-1")).toMatchObject({ answer: "same", note: "Same node on both sides." });
    // Opt in to replace the decided ones, behind a confirmation naming the count; the note stays.
    await bar.getByRole("button", { name: "Replace them too" }).click();
    await expect(bar.getByTestId("bulk-decided")).toContainText("2 items already decided: their decision will be replaced");
    await bar.getByRole("button", { name: "Include the 2 decided items" }).click();
    await bar.getByRole("button", { name: "Settle checked items with their suggestions" }).click();
    await expect(page.getByTestId("bulk-message")).toContainText("2 items done. 1 item had no suggestion and was skipped.");
    expect(bulkRequests.at(-1)).toEqual({ refs: ["lref-1", "jref-1", "jref-2"], status: "settled", useSuggestion: true });
    expect(decisions.get("lref-1")).toMatchObject({ answer: "different", note: "Same node on both sides." });
    await expect(page.getByTestId("undecided-count")).toContainText("1 of 3 items with no decision yet");
    // Checked items hidden by a filter are named and left alone.
    await page.getByRole("button", { name: "Links 1" }).click();
    await expect(bar.getByTestId("bulk-count")).toContainText("3 items checked, 2 hidden by filters");
    await bar.getByRole("button", { name: "Uncheck the 2 hidden items" }).click();
    await expect(bar.getByTestId("bulk-count")).toContainText("1 item checked");
    await page.getByRole("button", { name: "All 3" }).click();
    // Send the undecided one to an expert, then clear it after a confirmation.
    await page.getByRole("button", { name: "Uncheck all" }).click();
    await page.getByRole("checkbox", { name: "Check item 3, Vitamin B" }).check();
    await bar.getByRole("button", { name: "Send checked items to an expert" }).click();
    await expect(page.getByTestId("undecided-count")).toContainText("0 of 3 items with no decision yet");
    await bar.getByRole("button", { name: "Clear decisions on checked items" }).click();
    await expect(bar.getByTestId("bulk-clear-confirm")).toContainText("Clear the 1 decision on the checked items shown?");
    await bar.getByRole("button", { name: "Clear 1 decision" }).click();
    await expect(page.getByTestId("undecided-count")).toContainText("1 of 3 items with no decision yet");

    // Download the reviewed table.
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download the review-items table as CSV" }).click();
    expect((await download).suggestedFilename()).toBe("review_items.csv");

    // Reload: the key is gone, decisions stay.
    await page.reload();
    await page.mouse.move(1200, 10);
    await expect(page.getByTestId("undecided-count")).toContainText("1 of 3 items with no decision yet");
    await page.getByRole("navigation", { name: "Assistant review steps" }).getByRole("button", { name: /Connect your assistant/ }).click();
    await page.getByRole("radio", { name: "Scripted model (test harness)" }).check();
    await expect(page.getByTestId("key-state")).toContainText("No key is set");
    expect(page.url()).not.toContain("scripted-walker-key");
  });

  test("the review items stay apart from flag items and the run blocks without a key", async ({ page }) => {
    const { stubs } = reviewStubs();
    await isolate(page, stubs);
    await goto(page, `/harmonize/runs/${JOB}/review?view=assistant`);
    await page.getByRole("navigation", { name: "Assistant review steps" }).getByRole("button", { name: /Run the assistant/ }).click();
    await expect(page.getByRole("button", { name: "Start the assistant" })).toBeDisabled();
    await expect(page.getByTestId("start-blocker")).toHaveText("Enter your key in step 1 first.");
    await page.getByRole("navigation", { name: "Assistant review steps" }).getByRole("button", { name: /Decide each item/ }).click();
    await expect(page.getByText("Separate from Flag items.")).toBeVisible();
    await expect(page.getByTestId("queue-item")).toHaveCount(3);
    // The selected segment shows a focus mark when reached by keyboard (B-03): its ring changes on focus.
    const allSegment = page.getByRole("button", { name: "All 3" });
    await expect(allSegment).toHaveAttribute("aria-pressed", "true");
    const shadow = () => allSegment.evaluate((el) => getComputedStyle(el).boxShadow);
    const unfocused = await shadow();
    await page.getByRole("button", { name: "Rows 2" }).focus();
    await page.keyboard.press("Shift+Tab");
    await expect(allSegment).toBeFocused();
    expect(await shadow()).not.toBe(unfocused);
    expect(await shadow()).toContain("rgb(17, 54, 130)");
    await page.getByRole("button", { name: "Links 1" }).click();
    await expect(page.getByTestId("queue-item")).toHaveCount(1);
    await expect(page.getByText("3 items flagged for expert review.")).toBeVisible();
  });

  test("the queue is one Tab stop, Space checks, Enter opens; a note draft survives switching items", async ({ page }) => {
    const { stubs } = reviewStubs();
    await isolate(page, stubs);
    await goto(page, `/harmonize/runs/${JOB}/review?view=assistant`);
    await page.getByRole("navigation", { name: "Assistant review steps" }).getByRole("button", { name: /Decide each item/ }).click();
    const queue = page.getByTestId("review-queue");
    const first = queue.getByRole("button", { name: /^Item 1:/ });
    await first.focus();
    // Space checks the item without opening it; Tab leaves the list in one step.
    await page.keyboard.press("Space");
    await expect(page.getByRole("checkbox", { name: "Check item 1, Creatinine | Creatinine" })).toBeChecked();
    await expect(page.getByTestId("item-detail")).toHaveCount(0);
    await page.keyboard.press("Tab");
    await expect(queue.locator(":focus")).toHaveCount(0);
    // Enter opens the item and puts focus on its heading.
    await first.focus();
    await page.keyboard.press("ArrowDown");
    await expect(queue.getByRole("button", { name: /^Item 2:/ })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "Fish oil" })).toBeFocused();
    // An unsaved note is kept per item while moving between items.
    const detail = page.getByTestId("item-detail");
    await detail.getByRole("textbox", { name: "Note (saved with your decision)" }).fill("Draft for fish oil");
    await detail.getByRole("button", { name: "Next item" }).click();
    await expect(page.getByRole("heading", { name: "Vitamin B" })).toBeFocused();
    await expect(detail.getByRole("textbox", { name: "Note (saved with your decision)" })).toHaveValue("");
    await detail.getByRole("button", { name: "Previous item" }).click();
    await expect(detail.getByRole("textbox", { name: "Note (saved with your decision)" })).toHaveValue("Draft for fish oil");
    // The certificate state is explained by the shared glossary.
    await expect(detail.getByTestId("glossary")).toContainText("Certificate state");
  });

  test("the Review queue view points to the Assistant review tab", async ({ page }) => {
    const { stubs } = reviewStubs();
    await isolate(page, stubs);
    await goto(page, `/harmonize/runs/${JOB}/review?view=queue`);
    const callout = page.getByTestId("assistant-review-callout");
    await expect(callout).toContainText("Decide these items with the assistant");
    await callout.getByRole("link", { name: "Open the Assistant review tab" }).click();
    await expect(page.getByTestId("assistant-review")).toBeVisible();
    expect(new URL(page.url()).searchParams.get("view")).toBe("assistant");
  });

  test("a large run pages the queue, and a bulk write that fails part way offers the rest again", async ({ page }) => {
    const { stubs } = reviewStubs();
    const many = Array.from({ length: 520 }, (_, n) => ({ ...ITEMS[1], ref: `jref-m${n}`, label: `Invented row ${n + 1}` }));
    const saved = new Map<string, string>();
    const bulkSizes: number[] = [];
    let calls = 0;
    stubs[`/api/harmonize/runs/${JOB}/review-items`] = { jobId: JOB, total: many.length, counts: { row: many.length }, skippedNoNode: 0, offset: 0, limit: 50, nextOffset: null, items: many };
    stubs[`/api/harmonize/runs/${JOB}/decisions`] = async (route: Route) =>
      route.fulfill({ json: { jobId: JOB, decisions: [...saved].map(([ref, status]) => ({ ref, status, answer: null, suggestionId: null, matchesSuggestion: null, note: "", decidedAt: "2026-12-06T07:00:00Z" })) } });
    stubs[`/api/harmonize/runs/${JOB}/decisions/bulk`] = async (route: Route) => {
      calls += 1;
      const body = route.request().postDataJSON() as { refs: string[] };
      bulkSizes.push(body.refs.length);
      // The second request fails once: the first batch of 500 is saved, the last 20 are not.
      if (calls === 2) return route.fulfill({ status: 500, json: { detail: "Invented server failure." } });
      for (const r of body.refs) saved.set(r, "left");
      return route.fulfill({ json: { jobId: JOB, decisions: [], skipped: [] } });
    };
    stubs[`/api/harmonize/runs/${JOB}/decisions/jref-m519`] = async (route: Route) => {
      saved.set("jref-m519", "send_to_expert");
      return route.fulfill({ json: { ref: "jref-m519", status: "send_to_expert", answer: null, suggestionId: null, matchesSuggestion: null, note: "", decidedAt: "2026-12-06T08:00:00Z" } });
    };
    await isolate(page, stubs);
    await goto(page, `/harmonize/runs/${JOB}/review?view=assistant`);
    await page.getByRole("navigation", { name: "Assistant review steps" }).getByRole("button", { name: /Decide each item/ }).click();
    await expect(page.getByTestId("queue-item")).toHaveCount(100);
    await expect(page.getByTestId("queue-count")).toContainText("520 of 520 shown");
    await page.getByRole("checkbox", { name: "Check all 520 matching (all pages)" }).check();
    await page.getByTestId("bulk-bar").getByRole("button", { name: "Leave checked items" }).click();
    const message = page.getByTestId("bulk-message");
    await expect(message).toContainText("Left stopped part way: 500 items were saved, 20 items remain.");
    await expect(message).toContainText("Invented server failure.");
    await expect(page.getByTestId("undecided-count")).toContainText("20 of 520 items with no decision yet");
    // Meanwhile one of the remaining items is decided by hand: the retry leaves it as it is.
    await page.getByRole("textbox", { name: "Find by name or identifier" }).fill("Invented row 520");
    await page.getByTestId("review-queue").getByRole("button", { name: /^Item 520:/ }).click();
    await page.getByTestId("item-detail").getByRole("button", { name: "Send to an expert" }).click();
    await expect(page.getByTestId("undecided-count")).toContainText("19 of 520 items with no decision yet");
    await message.getByRole("button", { name: "Retry the 20 remaining items" }).click();
    await expect(message).toContainText("Left: 19 items done. 1 item changed since the first try and was left as it is.");
    expect(bulkSizes.at(-1)).toBe(19);
    expect(saved.get("jref-m519")).toBe("send_to_expert");
    await expect(page.getByTestId("undecided-count")).toContainText("0 of 520 items with no decision yet");
  });
});
