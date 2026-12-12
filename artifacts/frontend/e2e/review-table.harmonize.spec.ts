import { readFileSync } from "node:fs";
import path from "node:path";
import { test, expect, type Route } from "@playwright/test";
import { goto, isolate, type Stub } from "./helpers";

// The Review stage's assistant review as a table (team larch), against stubbed /api answers: a rejected key then a
// working one, suggestions filling the table, a bulk decision by filter and checked rows, one row opened and
// decided with a candidate and a note, a clear, and the download. Data is invented.

const EXAMPLES = path.resolve(import.meta.dirname, "../../python-api/data/harmonize_examples");
const REPORT = JSON.parse(readFileSync(path.join(EXAMPLES, "two_cohort/recording/report.json"), "utf8"));
const JOB = "job0001";
const RUN = {
  jobId: JOB,
  kind: "harmonize_cohorts",
  labels: ["invented_a", "invented_b"],
  entity: "metabolites",
  createdAt: "2026-12-11T06:42:25Z",
  state: "complete",
  stage: "done",
  progress: null,
  reason: null,
  cohorts: [{ label: "invented_a", rows: 10 }, { label: "invented_b", rows: 10 }],
  kgBuild: "2.3.0 (3dd08a5b)",
  kgVerified: true,
};

const ITEMS = [
  { ref: "lref-1", kind: "link", impact: 2, label: "Creatinine | Creatinine", reasons: ["ambiguous"], engineChoice: null, nodes: ["RM:1", "RM:1"], nRows: 2, cohorts: ["invented_a", "invented_b"], evidence: "names_captured" },
  { ref: "lref-2", kind: "link", impact: 2, label: "Cholesterol | Cholesterol", reasons: ["ambiguous"], engineChoice: null, nodes: ["RM:2", "RM:2"], nRows: 2, cohorts: ["invented_a", "invented_b"], evidence: "names_captured" },
  { ref: "jref-3", kind: "row", impact: 1, label: "Fish oil", reasons: ["uncorroborated"], engineChoice: "CHEBI:140618", nodes: [], nRows: 1, cohorts: ["invented_b"], evidence: "present" },
  { ref: "jref-4", kind: "row", impact: 1, label: "Omega-3 <img src=x>", reasons: ["contradicted"], engineChoice: "RM:9", nodes: [], nRows: 1, cohorts: ["invented_a"], evidence: "present" },
];

interface Suggestion { ref: string; kind: string; label: string; suggestionId: string; choice: string; choiceSource: string; reason: string; recordedAt: string; byAssistant: boolean; provider: string; model: string; assistantRunId: string }
interface Decision { ref: string; status: string; answer: string | null; suggestionId: string | null; matchesSuggestion: boolean | null; note: string; decidedAt: string }

function sse(events: [string, unknown][]): string {
  return events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join("");
}

function stubsFor() {
  const suggestions = new Map<string, Suggestion>();
  const decisions = new Map<string, Decision>();
  const keysSeen: string[] = [];
  const runBodies: unknown[] = [];
  const now = () => new Date().toISOString();
  const decide = (ref: string, status: string, answer: string | null, note: string | null): Decision => {
    const s = suggestions.get(ref);
    const d = { ref, status, answer: status === "settled" ? answer : null, suggestionId: s?.suggestionId ?? null, matchesSuggestion: s && status === "settled" ? s.choice === answer : null, note: note ?? "", decidedAt: now() };
    decisions.set(ref, d);
    return d;
  };
  const suggest = (ref: string, choice: string, reason: string): Suggestion => {
    const it = ITEMS.find((i) => i.ref === ref)!;
    const s = { ref, kind: it.kind, label: it.label, suggestionId: `s-${ref}`, choice, choiceSource: "candidate", reason, recordedAt: now(), byAssistant: true, provider: "scripted", model: "scripted-v1", assistantRunId: "ar-2" };
    suggestions.set(ref, s);
    return s;
  };
  const stubs: Record<string, Stub> = {
    "/api/harmonize/runs": [RUN],
    [`/api/harmonize/runs/${JOB}`]: RUN,
    [`/api/harmonize/runs/${JOB}/report`]: REPORT,
    [`/api/harmonize/runs/${JOB}/items`]: { total: 7, flaggedTotal: 3, items: [] },
    [`/api/harmonize/runs/${JOB}/review-items`]: { jobId: JOB, total: ITEMS.length, counts: { row: 2, link: 2 }, skippedNoNode: 0, offset: 0, limit: 50, nextOffset: null, items: ITEMS },
    "/api/harmonize/assistant/providers": {
      maxItems: 50,
      maxMessageChars: 2000,
      providers: [
        { id: "anthropic", label: "Anthropic", needsKey: true, keyHint: "sk-ant-...", defaultModel: "claude-a", models: [{ id: "claude-a", label: "Claude A" }, { id: "claude-b", label: "Claude B" }] },
        { id: "openai", label: "OpenAI", needsKey: true, keyHint: "sk-...", defaultModel: "gpt-a", models: [{ id: "gpt-a", label: "GPT A" }] },
        { id: "gemini", label: "Google Gemini", needsKey: true, keyHint: "AIza...", defaultModel: "gem-a", models: [{ id: "gem-a", label: "Gemini A" }] },
        { id: "openrouter", label: "OpenRouter", needsKey: true, keyHint: "sk-or-...", defaultModel: "or-a", models: [{ id: "or-a", label: "OR A" }] },
        { id: "scripted", label: "Scripted model (test harness)", needsKey: true, keyHint: "any", defaultModel: "scripted-v1", models: [{ id: "scripted-v1", label: "Scripted model" }] },
      ],
    },
    [`/api/harmonize/runs/${JOB}/suggestions`]: async (route: Route) => route.fulfill({ json: { jobId: JOB, suggestions: [...suggestions.values()] } }),
    [`/api/harmonize/runs/${JOB}/decisions`]: async (route: Route) => route.fulfill({ json: { jobId: JOB, decisions: [...decisions.values()] } }),
    [`/api/harmonize/runs/${JOB}/decisions/bulk`]: async (route: Route) => {
      const body = route.request().postDataJSON() as { refs: string[]; status: string; answer?: string | null; useSuggestion?: boolean; note?: string | null };
      const out: Decision[] = [];
      const skipped: string[] = [];
      for (const ref of body.refs) {
        if (body.useSuggestion) {
          const s = suggestions.get(ref);
          if (!s) skipped.push(ref);
          else out.push(decide(ref, "settled", s.choice, body.note ?? null));
        } else out.push(decide(ref, body.status, body.answer ?? null, body.note ?? null));
      }
      return route.fulfill({ json: { jobId: JOB, decisions: out, skipped } });
    },
    [`/api/harmonize/runs/${JOB}/decisions/clear`]: async (route: Route) => {
      const body = route.request().postDataJSON() as { refs: string[] | null };
      for (const r of body.refs ?? [...decisions.keys()]) decisions.delete(r);
      return route.fulfill({ json: { jobId: JOB, decisions: [...decisions.values()] } });
    },
    [`/api/harmonize/runs/${JOB}/review-items/jref-4/candidates`]: {
      ref: "jref-4",
      kind: "row",
      status: "present",
      engineChoice: "RM:9",
      candidates: [
        { curie: "RM:9", name: "omega-3-Arachidonic acid", score: 1.07, categories: [], synonyms: [] },
        { curie: "HMDB:HMDB0038203", name: "omega-Cadinene", score: 0.8, categories: [], synonyms: [] },
      ],
    },
    [`/api/harmonize/runs/${JOB}/assistant/runs`]: async (route: Route) => {
      const key = route.request().headers()["x-provider-key"] ?? "";
      keysSeen.push(key);
      runBodies.push(route.request().postDataJSON());
      const listed = ITEMS.slice(0, 3).map((i, n) => ({ ref: i.ref, kind: i.kind, label: i.label, evidence: i.evidence, engineChoice: i.engineChoice, position: n }));
      const started = { assistantRunId: "ar-2", conversationId: "conv-1", turn: 1, provider: "scripted", model: "scripted-v1", listed, listedCount: 3, beyond: 1 };
      let body: string;
      if (key.startsWith("scripted-reject-")) {
        body = sse([
          ["started", started],
          ["error", { kind: "bad_key", message: "The provider rejected this API key. Check the key and the provider, then try again." }],
          ["done", { reason: "error", handled: 0, listed: 3, notHandled: 3 }],
        ]);
      } else {
        const a = suggest("lref-1", "same", "Both sides resolve to RM:1 and carry the same name.");
        const b = suggest("jref-3", "CHEBI:140618", "castor oil is the engine's choice; see **docs** at https://example.org");
        body = sse([
          ["started", started],
          ["tool_call", { tool: "get_review_item", refs: ["lref-1"], outcome: "ok", message: "" }],
          ["suggestion", { ref: a.ref, suggestionId: a.suggestionId, choice: a.choice, choiceSource: "link", reason: a.reason, provider: "scripted", model: "scripted-v1", recordedAt: a.recordedAt }],
          ["progress", { handled: 1, listed: 3 }],
          ["suggestion", { ref: b.ref, suggestionId: b.suggestionId, choice: b.choice, choiceSource: "candidate", reason: b.reason, provider: "scripted", model: "scripted-v1", recordedAt: b.recordedAt }],
          ["progress", { handled: 2, listed: 3 }],
          ["text", { text: "Done with two. <a href='https://evil.example'>click</a>" }],
          ["done", { reason: "finished", handled: 2, listed: 3, notHandled: 1 }],
        ]);
      }
      return route.fulfill({ status: 200, headers: { "Content-Type": "text/event-stream" }, body });
    },
    [`/api/harmonize/runs/${JOB}/export`]: async (route: Route, url: URL) =>
      route.fulfill({
        status: 200,
        body: "ref,kind,label,engine_choice,certificate_state,assistant_choice,assistant_reason,assistant_provider,assistant_model,decision_status,decision_answer,decision_note,decided_at\r\n",
        headers: {
          "Content-Type": "text/csv",
          "Content-Disposition": `attachment; filename="harmonize_review_items.${url.searchParams.get("format")}"`,
          "Access-Control-Expose-Headers": "Content-Disposition",
        },
      }),
  };
  // Decision PUTs for each ref.
  for (const it of ITEMS) {
    stubs[`/api/harmonize/runs/${JOB}/decisions/${it.ref}`] = async (route: Route) => {
      const body = route.request().postDataJSON() as { status: string; answer?: string | null; note?: string | null };
      return route.fulfill({ json: decide(it.ref, body.status, body.answer ?? null, body.note ?? null) });
    };
  }
  return { stubs, keysSeen, runBodies, decisions };
}

test.describe("assistant review table @app", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      window.setInterval(() => {
        for (const el of Array.from(document.querySelectorAll("vite-error-overlay"))) {
          if (/clerk/i.test(el.shadowRoot?.textContent ?? "")) el.remove();
        }
      }, 100);
    });
  });

  test("key, run, live suggestions, bulk and single decisions, clear and download", async ({ page }) => {
    const { stubs, keysSeen, runBodies, decisions } = stubsFor();
    await isolate(page, stubs);
    await goto(page, `/harmonize/runs/${JOB}/review?view=assistant`);

    // The table is there before any key: every item, BioMapper's choice, no suggestion, no decision.
    const rows = page.getByTestId("review-row");
    await expect(rows).toHaveCount(4);
    await expect(page.getByTestId("undecided-count")).toHaveText("4 items with no decision");
    await expect(page.getByTestId("suggestion-counts")).toHaveText("0 of 4 have a suggestion");
    // Names are text: the img tag in a label is shown as typed.
    await expect(rows.nth(3)).toContainText("Omega-3 <img src=x>");

    // Providers: the four, and the default model chosen.
    const provider = page.getByLabel("Provider");
    for (const label of ["Anthropic", "OpenAI", "Google Gemini", "OpenRouter"]) await expect(provider.locator("option", { hasText: label })).toHaveCount(1);
    await expect(page.getByLabel("Model")).toHaveValue("claude-a");
    await expect(page.getByTestId("assistant-start")).toBeDisabled();
    await expect(page.getByTestId("assistant-start-blocked")).toHaveText("Enter a key for Anthropic to start.");

    // A rejected key: a clear message, no suggestion.
    await provider.selectOption("scripted");
    const keyInput = page.getByLabel("Your Scripted model (test harness) key");
    await keyInput.fill("scripted-reject-walker");
    await keyInput.press("Enter");
    await expect(page.getByTestId("key-state")).toContainText("Key set for Scripted model (test harness)");
    await expect(page.getByText("scripted-reject-walker")).toHaveCount(0);
    await page.getByTestId("assistant-start").click();
    await expect(page.getByTestId("assistant-error")).toContainText("The key was rejected");
    await expect(page.getByTestId("assistant-error")).toContainText("The provider rejected this API key.");
    await expect(page.getByTestId("suggestion-counts")).toHaveText("0 of 4 have a suggestion");

    // Replace it from the error and run again without a reload.
    await page.getByRole("button", { name: "Enter another key" }).click();
    const newKey = page.getByLabel("New key for Scripted model (test harness)");
    await expect(newKey).toBeFocused();
    await newKey.fill("scripted-walker-key");
    await newKey.press("Enter");
    await page.getByLabel("Message to the assistant (optional)").fill("Start with the links.");
    await expect(page.getByTestId("message-count")).toHaveText("21 of 2000 characters");
    await page.getByTestId("assistant-start").click();
    await expect(page.getByTestId("assistant-status")).toContainText("Finished");
    await expect(page.getByTestId("assistant-progress")).toHaveText("2 of 3 listed items handled.");
    await expect(page.getByTestId("assistant-beyond")).toContainText("1 matching item was left out");
    await expect(page.getByTestId("assistant-done")).toHaveText("1 listed item got no suggestion in this run.");
    expect(keysSeen).toEqual(["scripted-reject-walker", "scripted-walker-key"]);
    expect(runBodies[1]).toMatchObject({ provider: "scripted", model: "scripted-v1", message: "Start with the links.", scope: {} });

    // Suggestions are in the table, labelled as the assistant's, reasons as plain text.
    await expect(page.getByTestId("suggestion-counts")).toHaveText("2 of 4 have a suggestion");
    await expect(rows.nth(0).getByTestId("suggestion-cell")).toContainText("Same thing");
    await expect(rows.nth(0).getByTestId("suggestion-cell")).toContainText("Assistant · scripted · scripted-v1");
    await expect(rows.nth(2)).toContainText("see **docs** at https://example.org");
    await expect(page.locator('[data-testid="review-table"] a')).toHaveCount(0);
    await page.getByRole("button", { name: /^Activity/ }).click();
    await expect(page.getByTestId("assistant-log")).toContainText("Done with two. <a href='https://evil.example'>click</a>");
    await expect(page.getByTestId("assistant-log").locator("a")).toHaveCount(0);

    // Bulk by filter: the links, settled with the suggestion; the one without is reported as skipped.
    await page.getByLabel("Kind").selectOption("link");
    await expect(page.getByTestId("shown-count")).toHaveText("Showing 2 of 4");
    await page.getByRole("button", { name: "Check all 2 shown" }).click();
    await expect(page.getByTestId("checked-count")).toHaveText("2 items checked");
    // The assistant's scope follows the checked rows.
    await expect(page.getByLabel("Run on")).toContainText("Follow the table: the 2 checked rows");
    await page.getByRole("button", { name: /^Settle with the assistant's suggestion/ }).click();
    await expect(page.getByTestId("bulk-result")).toHaveText("Settled with the assistant's suggestion: 1 item; 1 item had no suggestion and was skipped.");
    await expect(page.getByTestId("undecided-count")).toHaveText("3 items with no decision");
    await expect(rows.nth(0).getByTestId("decision-cell")).toContainText("Settled: Same thing");
    await expect(rows.nth(0).getByTestId("decision-cell")).toContainText("= suggestion");

    // The other link, as different, by its bulk answer.
    await page.getByRole("button", { name: "Uncheck all" }).click();
    await rows.nth(1).getByRole("checkbox").check();
    await page.getByRole("group", { name: /Settle the 1 checked links as/ }).getByRole("button", { name: "Different things" }).click();
    await expect(rows.nth(1).getByTestId("decision-cell")).toContainText("Settled: Different things");
    await expect(page.getByTestId("undecided-count")).toHaveText("2 items with no decision");

    // One row opened in place: candidates, the suggestion box, settle with a candidate and a note.
    await page.getByRole("button", { name: "Clear filters" }).first().click();
    await page.getByRole("button", { name: "Uncheck all" }).click();
    await page.getByRole("button", { name: "Open Omega-3 <img src=x>" }).click();
    const pane = page.getByTestId("item-detail-pane");
    await expect(pane.getByTestId("candidates")).toContainText("omega-Cadinene");
    await expect(pane.getByTestId("engine-box")).toContainText("BioMapper's choice");
    await expect(pane.getByTestId("assistant-suggestion")).toContainText("No suggestion yet");
    await pane.getByLabel("Note (saved with the decision)").fill("Checked by hand <b>x</b>");
    await pane.getByRole("button", { name: "Settle with omega-Cadinene (HMDB:HMDB0038203)" }).click();
    await expect(pane.getByTestId("item-decision")).toContainText("Settled: HMDB:HMDB0038203");
    await expect(pane.getByTestId("saved-note")).toHaveText("Saved note: Checked by hand <b>x</b>");
    expect(decisions.get("jref-4")).toMatchObject({ status: "settled", answer: "HMDB:HMDB0038203", note: "Checked by hand <b>x</b>" });
    await expect(page.getByTestId("undecided-count")).toHaveText("1 item with no decision");

    // Next row from the pane, then clear the decision there.
    await pane.getByRole("button", { name: "Previous" }).click();
    await expect(pane).toContainText("Fish oil");
    await pane.getByRole("button", { name: "Send to an expert" }).click();
    await expect(pane.getByTestId("item-decision")).toContainText("Sent to an expert");
    await expect(page.getByTestId("undecided-count")).toHaveText("0 items with no decision");
    await pane.getByRole("button", { name: "Clear decision" }).click();
    await expect(pane.getByTestId("item-decision")).toContainText("No decision");
    await expect(page.getByTestId("undecided-count")).toHaveText("1 item with no decision");

    // Bulk clear asks first.
    await page.getByRole("button", { name: "Check all 4 shown" }).click();
    await page.getByRole("button", { name: "Clear decisions" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Clear decisions" }).click();
    await expect(page.getByTestId("undecided-count")).toHaveText("4 items with no decision");

    // Download: the review-items table.
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download the review-items table as TSV" }).click();
    expect((await download).suggestedFilename()).toBe("harmonize_review_items.tsv");

    // Leaving the stage and coming back keeps filters and checked rows; the key is never in the URL.
    expect(page.url()).not.toContain("scripted-walker-key");
    await page.getByLabel("Kind").selectOption("row");
    await page.getByRole("tab", { name: "Summary" }).click();
    await page.getByRole("tab", { name: "Assistant review" }).click();
    await expect(page.getByLabel("Kind")).toHaveValue("row");
    await expect(page.getByTestId("checked-count")).toHaveText("4 items checked (2 hidden by the filter)");
  });

  test("arrow keys move between rows and Enter opens one", async ({ page }) => {
    const { stubs } = stubsFor();
    await isolate(page, stubs);
    await goto(page, `/harmonize/runs/${JOB}/review?view=assistant`);
    const first = page.getByRole("button", { name: "Open Creatinine | Creatinine" });
    await first.focus();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("button", { name: "Open Cholesterol | Cholesterol" })).toBeFocused();
    await page.keyboard.press("End");
    await expect(page.getByRole("button", { name: "Open Omega-3 <img src=x>" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("item-detail-pane")).toContainText("Omega-3 <img src=x>");
    await page.getByTestId("item-detail-pane").getByRole("button", { name: "Close" }).click();
    await expect(page.getByTestId("item-detail-pane")).toHaveCount(0);
  });
});
