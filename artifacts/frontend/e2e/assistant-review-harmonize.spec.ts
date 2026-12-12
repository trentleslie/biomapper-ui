import { readFileSync } from "node:fs";
import path from "node:path";
import { test, expect, type Route } from "@playwright/test";
import { goto, isolate, type Stub } from "./helpers";

// The Review stage's assistant review, built as a queue, against stubbed /api answers: a rejected key then a working
// one, a run whose suggestions feed the queue, deciding the item in focus (it moves on), a link answer, a bulk
// decision with a skipped item, undo, a note, the summary and the download. Invented data only (M12).

const EXAMPLES = path.resolve(import.meta.dirname, "../../python-api/data/harmonize_examples");
const REPORT = JSON.parse(readFileSync(path.join(EXAMPLES, "two_cohort/recording/report.json"), "utf8"));
const JOB = "job0042";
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
  cohorts: [
    { label: "invented_a", rows: 3 },
    { label: "invented_b", rows: 3 },
  ],
  kgBuild: "2.3.0 (3dd08a5b)",
  kgVerified: true,
};

const ITEMS = [
  { ref: "lref-1", kind: "link", impact: 2, label: "Creatinine | Creatinine", reasons: ["ambiguous"], engineChoice: null, nodes: ["RM:1", "RM:1"], nRows: 2, cohorts: ["invented_a", "invented_b"], evidence: "names_captured" },
  { ref: "jref-2", kind: "row", impact: 1, label: "Fish oil", reasons: ["uncorroborated"], engineChoice: "CHEBI:1", nodes: [], nRows: 1, cohorts: ["invented_a"], evidence: "present" },
  { ref: "jref-3", kind: "row", impact: 1, label: "<b>Vitamin</b> [B](http://evil.test)", reasons: ["contradicted"], engineChoice: "CHEBI:3", nodes: [], nRows: 1, cohorts: ["invented_b"], evidence: "present" },
];

const side = (name: string, cohort: string, key: string) => ({
  node: "RM:1",
  nodeName: name,
  nodeNameStatus: "captured",
  rows: [{ cohort, key, name }],
  nRows: 1,
  certificateStates: { corroborated: 1 },
  identifiers: { HMDB: ["HMDB0000562"] },
});

const DETAIL: Record<string, unknown> = {
  "lref-1": {
    ref: "lref-1",
    kind: "link",
    jobId: JOB,
    impact: 2,
    row: null,
    link: { linkKind: "two_cohort", basis: "node", bases: ["node"], reviewReasons: ["ambiguous"], nRowPairs: 1, cohorts: ["invented_a", "invented_b"], question: "Is this pair the same entity?", a: side("Creatinine", "invented_a", "a05"), b: side("Creatinine", "invented_b", "b05") },
    nextStep: "",
  },
  "jref-2": { ref: "jref-2", kind: "row", jobId: JOB, impact: 1, row: { name: "Fish oil", weakTrigger: "uncorroborated", engineChoice: "CHEBI:1", certificateState: "uncorroborated", rows: [{ cohort: "invented_a", key: "a09", name: "Fish oil" }], nRows: 1, cohorts: ["invented_a"], candidatesStatus: "present", candidatesReason: null }, link: null, nextStep: "" },
  "jref-3": { ref: "jref-3", kind: "row", jobId: JOB, impact: 1, row: { name: "Vitamin B", weakTrigger: "contradicted", engineChoice: "CHEBI:3", certificateState: "contradicted", rows: [{ cohort: "invented_b", key: "b11", name: "Vitamin B" }], nRows: 1, cohorts: ["invented_b"], candidatesStatus: "present", candidatesReason: null }, link: null, nextStep: "" },
};

const CANDIDATES: Record<string, unknown> = {
  "jref-2": { ref: "jref-2", kind: "row", status: "present", engineChoice: "CHEBI:1", candidates: [
    { curie: "CHEBI:1", name: "fish oil", score: 0.91, categories: [], synonyms: ["oil of fish"] },
    { curie: "CHEBI:2", name: "omega-3 fatty acid", score: 0.55, categories: [], synonyms: [] },
  ] },
  "jref-3": { ref: "jref-3", kind: "row", status: "present", engineChoice: "CHEBI:3", candidates: [
    { curie: "CHEBI:3", name: "vitamin B1", score: 0.6, categories: [], synonyms: [] },
    { curie: "CHEBI:4", name: "vitamin B12", score: 0.58, categories: [], synonyms: [] },
  ] },
};

interface Decision { ref: string; status: string; answer: string | null; suggestionId: string | null; matchesSuggestion: boolean | null; note: string; decidedAt: string }
interface Suggestion { ref: string; kind: string; label: string; suggestionId: string; choice: string; choiceSource: string; reason: string; recordedAt: string; byAssistant: boolean; provider: string; model: string; assistantRunId: string }

function sse(events: [string, unknown][]): string {
  return events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join("");
}

function reviewStubs() {
  const suggestions: Suggestion[] = [];
  const decisions = new Map<string, Decision>();
  const keysSeen: string[] = [];
  const exports: string[] = [];
  const decide = (ref: string, status: string, answer: string | null, note: string | null) => {
    const s = suggestions.find((x) => x.ref === ref);
    const d: Decision = {
      ref,
      status,
      answer: status === "settled" ? answer : null,
      suggestionId: s?.suggestionId ?? null,
      matchesSuggestion: status === "settled" && s ? s.choice === answer : null,
      note: note ?? "",
      decidedAt: "2026-12-06T07:00:00Z",
    };
    decisions.set(ref, d);
    return d;
  };
  const stubs: Record<string, Stub> = {
    "/api/harmonize/runs": [RUN],
    [`/api/harmonize/runs/${JOB}`]: RUN,
    [`/api/harmonize/runs/${JOB}/report`]: REPORT,
    [`/api/harmonize/runs/${JOB}/items`]: { total: 0, flaggedTotal: 2, items: [] },
    [`/api/harmonize/runs/${JOB}/review-items`]: { jobId: JOB, total: 3, counts: { row: 2, link: 1 }, skippedNoNode: 0, offset: 0, limit: 50, nextOffset: null, items: ITEMS },
    "/api/harmonize/assistant/providers": {
      providers: [
        { id: "anthropic", label: "Anthropic", needsKey: true, keyHint: "sk-ant-…", defaultModel: "claude-sonnet-5-5", models: [{ id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" }] },
        { id: "scripted", label: "Scripted model (test harness)", needsKey: true, keyHint: "any", defaultModel: "scripted-v1", models: [{ id: "scripted-v1", label: "Scripted model" }] },
      ],
      maxItems: 50,
      maxMessageChars: 2000,
    },
    [`/api/harmonize/runs/${JOB}/suggestions`]: async (route: Route) => route.fulfill({ json: { jobId: JOB, suggestions } }),
    [`/api/harmonize/runs/${JOB}/decisions`]: async (route: Route) => route.fulfill({ json: { jobId: JOB, decisions: [...decisions.values()] } }),
    [`/api/harmonize/runs/${JOB}/decisions/bulk`]: async (route: Route) => {
      const body = route.request().postDataJSON() as { refs: string[]; status: string; useSuggestion?: boolean };
      const skipped: string[] = [];
      const out: Decision[] = [];
      for (const ref of body.refs) {
        const s = suggestions.find((x) => x.ref === ref);
        if (body.useSuggestion && !s) skipped.push(ref);
        else out.push(decide(ref, body.status, body.useSuggestion ? s!.choice : null, null));
      }
      return route.fulfill({ json: { jobId: JOB, decisions: out, skipped } });
    },
    [`/api/harmonize/runs/${JOB}/decisions/clear`]: async (route: Route) => {
      const body = route.request().postDataJSON() as { refs: string[] | null };
      for (const r of body.refs ?? [...decisions.keys()]) decisions.delete(r);
      return route.fulfill({ json: { jobId: JOB, decisions: [...decisions.values()] } });
    },
    [`/api/harmonize/runs/${JOB}/assistant/runs`]: async (route: Route) => {
      const key = route.request().headers()["x-provider-key"] ?? "";
      keysSeen.push(key);
      const req = route.request().postDataJSON() as { provider: string; model: string };
      const started = { assistantRunId: "ar-1", conversationId: "c-1", turn: 1, provider: req.provider, model: req.model, listed: ITEMS.map((i, n) => ({ ref: i.ref, kind: i.kind, label: i.label, evidence: i.evidence, engineChoice: i.engineChoice, position: n + 1 })), listedCount: 3, beyond: 0 };
      if (key.startsWith("scripted-reject-")) {
        return route.fulfill({
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
          body: sse([
            ["started", started],
            ["progress", { handled: 0, listed: 3 }],
            ["error", { kind: "bad_key", message: "The provider rejected the API key. Check the key and try again." }],
            ["done", { reason: "error", handled: 0, listed: 3, notHandled: 3 }],
          ]),
        });
      }
      const made = [
        { ref: "lref-1", choice: "different", reason: "Different sample types." },
        { ref: "jref-2", choice: "CHEBI:2", reason: "<script>alert(1)</script> **bold** see http://evil.test" },
      ].map((m, n) => ({ ...m, kind: ITEMS.find((i) => i.ref === m.ref)!.kind, label: m.ref, suggestionId: `s${n}`, choiceSource: "candidate", recordedAt: "2026-12-06T07:00:00Z", byAssistant: true, provider: req.provider, model: req.model, assistantRunId: "ar-1" }));
      suggestions.push(...made);
      return route.fulfill({
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
        body: sse([
          ["started", started],
          ["progress", { handled: 0, listed: 3 }],
          ["tool_call", { tool: "get_review_item", refs: ["lref-1"], outcome: "ok", message: "" }],
          ["suggestion", { ...made[0] }],
          ["progress", { handled: 1, listed: 3 }],
          ["tool_call", { tool: "get_candidates", refs: ["jref-2"], outcome: "ok", message: "" }],
          ["suggestion", { ...made[1] }],
          ["progress", { handled: 2, listed: 3 }],
          ["text", { text: "I could not judge [Vitamin](http://evil.test) <img src=x>." }],
          ["done", { reason: "finished", handled: 2, listed: 3, notHandled: 1 }],
        ]),
      });
    },
    [`/api/harmonize/runs/${JOB}/export`]: async (route: Route, url: URL) => {
      exports.push(`${url.searchParams.get("table")}.${url.searchParams.get("format")}`);
      return route.fulfill({
        status: 200,
        body: "ref,kind,label,engine_choice,certificate_state,assistant_choice,assistant_reason,assistant_provider,assistant_model,decision_status,decision_answer,decision_note,decided_at\r\n",
        headers: { "Content-Type": "text/csv", "Content-Disposition": `attachment; filename="review_items.${url.searchParams.get("format")}"`, "Access-Control-Expose-Headers": "Content-Disposition" },
      });
    },
  };
  for (const it of ITEMS) {
    stubs[`/api/harmonize/runs/${JOB}/review-items/${it.ref}`] = DETAIL[it.ref];
    if (CANDIDATES[it.ref]) stubs[`/api/harmonize/runs/${JOB}/review-items/${it.ref}/candidates`] = CANDIDATES[it.ref];
    stubs[`/api/harmonize/runs/${JOB}/decisions/${it.ref}`] = async (route: Route) => {
      const body = route.request().postDataJSON() as { status: string; answer: string | null; note: string | null };
      return route.fulfill({ json: decide(it.ref, body.status, body.answer, body.note) });
    };
  }
  return { stubs, keysSeen, decisions, exports };
}

test.describe("assistant review queue @app", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      window.setInterval(() => {
        for (const el of Array.from(document.querySelectorAll("vite-error-overlay"))) {
          if (/clerk/i.test(el.shadowRoot?.textContent ?? "")) el.remove();
        }
      }, 100);
    });
  });

  test("a rejected key, then a run whose suggestions feed the queue; deciding moves on; bulk, undo, note, summary, download", async ({ page }) => {
    const { stubs, keysSeen, decisions, exports } = reviewStubs();
    await isolate(page, stubs);
    await goto(page, `/harmonize/runs/${JOB}/review?view=assistant`);

    // The first screen: what is left, and the assistant to set up.
    await expect(page.getByTestId("undecided-count")).toHaveText("3");
    await expect(page.getByTestId("assistant-setup")).toBeVisible();
    await expect(page.getByTestId("assistant-start")).toBeDisabled();
    await expect(page.getByTestId("focus-label")).toHaveText("Creatinine | Creatinine");
    await expect(page.getByTestId("focus-question")).toHaveText("Is this pair the same entity?");
    await expect(page.getByTestId("link-sides")).toContainText("Side A");

    // A rejected key: a clear message naming the key, no suggestion.
    await page.getByLabel("Provider").selectOption("scripted");
    await page.locator("#assistant-key-input").fill("scripted-reject-walker");
    await page.getByRole("button", { name: "Use key" }).click();
    await expect(page.getByTestId("key-state")).toContainText("is set");
    await expect(page.getByText("scripted-reject-walker")).toHaveCount(0);
    await page.getByTestId("assistant-start").click();
    await expect(page.getByTestId("assistant-error")).toContainText("The key was rejected");
    await expect(page.getByTestId("assistant-error")).toContainText("rejected the API key");
    await expect(page.getByTestId("suggested-count")).toHaveText("0 of 3");

    // Replace the key and run without reloading.
    await page.getByRole("button", { name: "Enter another key" }).click();
    await expect(page.locator("#assistant-key-input")).toBeFocused();
    await page.locator("#assistant-key-input").fill("scripted-walker-key");
    await page.keyboard.press("Enter");
    await page.getByTestId("assistant-start").click();
    await expect(page.getByTestId("assistant-done")).toContainText("1 listed item got no suggestion");
    expect(keysSeen).toEqual(["scripted-reject-walker", "scripted-walker-key"]);
    await expect(page.getByTestId("assistant-progress")).toContainText("2 of 3");
    await expect(page.getByTestId("suggested-count")).toHaveText("2 of 3");
    expect(page.url()).not.toContain("scripted");

    // The activity shows model text as typed characters, never as a link or markup (M7).
    await page.getByRole("button", { name: /What the assistant did/ }).click();
    const log = page.getByTestId("assistant-log");
    await expect(log).toContainText("I could not judge [Vitamin](http://evil.test) <img src=x>.");
    await expect(log.locator("a, img")).toHaveCount(0);

    // The link in focus has the assistant's suggestion, labelled as the assistant's.
    const box = page.getByTestId("assistant-suggestion");
    await expect(box).toContainText("Different things");
    await expect(box).toContainText("The assistant's suggestion (scripted, scripted-v1)");
    await expect(box).toContainText("not BioMapper's resolution and not your decision");

    // Take it: the decision is saved and the queue moves to the next item.
    await page.getByTestId("take-suggestion").click();
    await expect(page.getByTestId("last-action")).toContainText("Settled “Creatinine | Creatinine” as Different things");
    await expect(page.getByTestId("focus-label")).toHaveText("Fish oil");
    await expect(page.getByTestId("undecided-count")).toHaveText("2");
    expect(decisions.get("lref-1")).toMatchObject({ status: "settled", answer: "different", matchesSuggestion: true });

    // The row: BioMapper's choice and stored candidates with scores; the reason is plain text.
    await expect(page.getByTestId("engine-choice")).toContainText("CHEBI:1");
    await expect(page.getByTestId("candidates")).toContainText("omega-3 fatty acid");
    await expect(page.getByTestId("candidates")).toContainText("score 0.910");
    await expect(page.getByTestId("suggestion-reason")).toContainText("<script>alert(1)</script> **bold** see http://evil.test");
    await expect(box.locator("a, script, strong")).toHaveCount(0);

    // Settle with another stored candidate, with a note.
    await page.getByRole("button", { name: /Add a note/ }).click();
    await page.getByLabel(/Note \(optional/).fill("Label says fish oil.");
    await page.getByRole("radio", { name: /fish oil/ }).check();
    await page.getByTestId("settle-chosen").click();
    await expect(page.getByTestId("focus-label")).toHaveText("<b>Vitamin</b> [B](http://evil.test)");
    expect(decisions.get("jref-2")).toMatchObject({ status: "settled", answer: "CHEBI:1", matchesSuggestion: false, note: "Label says fish oil." });

    // Undo brings the item back with no decision.
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByTestId("focus-label")).toHaveText("Fish oil");
    await expect(page.getByTestId("undecided-count")).toHaveText("2");
    expect(decisions.has("jref-2")).toBe(false);

    // Bulk: check both open items, settle with their suggestions; the one without a suggestion is skipped.
    await page.getByRole("checkbox", { name: "Check item 2" }).check();
    await page.getByRole("checkbox", { name: "Check item 3" }).check();
    await page.getByRole("button", { name: "Settle with their suggestions" }).click();
    await expect(page.getByTestId("bulk-message")).toContainText("1 item had no suggestion and was skipped");
    await expect(page.getByTestId("undecided-count")).toHaveText("1");

    // The last one by keyboard: E sends it to an expert, and the summary shows.
    await page.getByTestId("queue-item").nth(2).click();
    await page.getByTestId("focus-label").click();
    await page.keyboard.press("e");
    await expect(page.getByTestId("finish-panel")).toContainText("Every review item has a decision");
    await expect(page.getByTestId("expert-list")).toContainText("<b>Vitamin</b> [B](http://evil.test)");

    // Download the reviewed table.
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download the review items table as TSV" }).click();
    expect((await download).suggestedFilename()).toBe("review_items.tsv");
    expect(exports).toEqual(["review_items.tsv"]);

    // Decisions survive a reload; the key does not.
    await page.reload();
    await page.mouse.move(1200, 10);
    await expect(page.getByTestId("undecided-count")).toHaveText("0");
    await page.getByRole("button", { name: /Run the assistant again|Set up the assistant/ }).click();
    await page.getByLabel("Provider").selectOption("scripted");
    await expect(page.getByTestId("key-state")).toContainText("No key is set");
  });
});
