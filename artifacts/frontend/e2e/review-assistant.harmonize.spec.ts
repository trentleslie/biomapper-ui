import { test, expect, type Route } from "@playwright/test";
import { goto, isolate, type Stub } from "./helpers";

// The Review stage's assistant review as a conversation, against stubbed /api answers: connect a model, a rejected
// key, a working key, the reply's cards with their evidence, deciding rows and links, a follow-up in the same
// conversation, a bulk decision and the download. The keys are invented test strings.

const JOB = "job0042";
const RUN = {
  jobId: JOB,
  kind: "harmonize_cohorts",
  labels: ["invented_a", "invented_b"],
  entity: "metabolites",
  createdAt: "2026-12-06T06:42:25Z",
  state: "complete",
  reason: null,
  stage: "done",
  progress: null,
  cohorts: [
    { label: "invented_a", rows: 10 },
    { label: "invented_b", rows: 10 },
  ],
  kgBuild: "2.3.0 (3dd08a5b)",
  kgVerified: true,
};

const ITEMS = [
  { ref: "link-1", kind: "link", impact: 3, label: "Creatinine | Creatinine", reasons: ["ambiguous"], engineChoice: null, nodes: ["RM:1", "RM:1"], nRows: 2, cohorts: ["invented_a", "invented_b"], evidence: "n/a" },
  { ref: "row-1", kind: "row", impact: 2, label: "Vitamin B", reasons: ["uncorroborated"], engineChoice: "CHEBI:10", nodes: [], nRows: 1, cohorts: ["invented_a"], evidence: "present" },
  { ref: "row-2", kind: "row", impact: 1, label: "Fish oil", reasons: ["unresolved"], engineChoice: null, nodes: [], nRows: 1, cohorts: ["invented_b"], evidence: "present" },
];

const PROVIDERS = {
  maxItems: 50,
  maxMessageChars: 2000,
  providers: [
    { id: "anthropic", label: "Anthropic", needsKey: true, keyHint: "sk-ant-…", defaultModel: "claude-sonnet", models: [{ id: "claude-sonnet", label: "Claude Sonnet" }] },
    { id: "openai", label: "OpenAI", needsKey: true, keyHint: "sk-…", defaultModel: "gpt", models: [{ id: "gpt", label: "GPT" }] },
    { id: "gemini", label: "Google Gemini", needsKey: true, keyHint: "AIza…", defaultModel: "gem", models: [{ id: "gem", label: "Gemini" }] },
    { id: "openrouter", label: "OpenRouter", needsKey: true, keyHint: "sk-or-…", defaultModel: "or", models: [{ id: "or", label: "OR model" }] },
    { id: "scripted", label: "Scripted model (test harness)", needsKey: true, keyHint: "any", defaultModel: "scripted-v1", models: [{ id: "scripted-v1", label: "Scripted model" }] },
  ],
};

const MARKUP_REASON = "<b>bold</b> and [a link](http://example.invalid) stay as typed.";

function sse(events: [string, unknown][]): string {
  return events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join("");
}

interface Decision {
  ref: string;
  status: string;
  answer: string | null;
  suggestionId: string | null;
  matchesSuggestion: boolean | null;
  note: string;
  decidedAt: string;
}

function stubs() {
  const suggestions = new Map<string, { ref: string; choice: string; reason: string; suggestionId: string }>();
  const decisions = new Map<string, Decision>();
  const runRequests: { key: string | null; body: Record<string, unknown>; url: string }[] = [];
  const decide = (ref: string, status: string, answer: string | null, note: string | null): Decision => {
    const s = suggestions.get(ref);
    const d = {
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
  const suggestionEvent = (ref: string, choice: string, reason: string, id: string) => {
    suggestions.set(ref, { ref, choice, reason, suggestionId: id });
    return ["suggestion", { ref, suggestionId: id, choice, choiceSource: "candidate", reason, provider: "scripted", model: "scripted-v1", recordedAt: "2026-12-06T06:50:00Z" }] as [string, unknown];
  };

  const map: Record<string, Stub> = {
    "/api/harmonize/runs": [RUN],
    [`/api/harmonize/runs/${JOB}`]: RUN,
    [`/api/harmonize/runs/${JOB}/report`]: {},
    [`/api/harmonize/runs/${JOB}/items`]: { total: 0, flaggedTotal: 2, items: [] },
    "/api/harmonize/assistant/providers": PROVIDERS,
    [`/api/harmonize/runs/${JOB}/review-items`]: { jobId: JOB, total: 3, counts: { row: 2, link: 1 }, skippedNoNode: 0, offset: 0, limit: 50, nextOffset: null, items: ITEMS },
    [`/api/harmonize/runs/${JOB}/review-items/row-1/candidates`]: {
      ref: "row-1",
      kind: "row",
      status: "present",
      engineChoice: "CHEBI:10",
      candidates: [
        { curie: "CHEBI:10", name: "Vitamin B complex", score: 0.9, categories: [], synonyms: [] },
        { curie: "CHEBI:20", name: "Thiamine", score: 0.7, categories: [], synonyms: [] },
      ],
    },
    [`/api/harmonize/runs/${JOB}/review-items/row-2/candidates`]: { ref: "row-2", kind: "row", status: "present", engineChoice: null, candidates: [{ curie: "CHEBI:30", name: "Omega-3 fatty acid", score: 0.5, categories: [], synonyms: [] }] },
    [`/api/harmonize/runs/${JOB}/suggestions`]: async (route: Route) =>
      route.fulfill({
        json: {
          jobId: JOB,
          suggestions: [...suggestions.values()].map((s) => ({ ...s, kind: s.ref.startsWith("link") ? "link" : "row", label: s.ref, choiceSource: "candidate", recordedAt: "2026-12-06T06:50:00Z", byAssistant: true, provider: "scripted", model: "scripted-v1", assistantRunId: "ar-1" })),
        },
      }),
    [`/api/harmonize/runs/${JOB}/decisions`]: async (route: Route) => route.fulfill({ json: { jobId: JOB, decisions: [...decisions.values()] } }),
    [`/api/harmonize/runs/${JOB}/decisions/bulk`]: async (route: Route) => {
      const body = route.request().postDataJSON() as { refs: string[]; status: string; useSuggestion?: boolean };
      const out: Decision[] = [];
      const skipped: string[] = [];
      for (const ref of body.refs) {
        const s = suggestions.get(ref);
        if (body.useSuggestion && !s) skipped.push(ref);
        else out.push(decide(ref, body.status, body.useSuggestion ? (s?.choice ?? null) : null, null));
      }
      return route.fulfill({ json: { jobId: JOB, decisions: out, skipped } });
    },
    [`/api/harmonize/runs/${JOB}/decisions/clear`]: async (route: Route) => {
      const body = route.request().postDataJSON() as { refs: string[] | null };
      for (const r of body.refs ?? [...decisions.keys()]) decisions.delete(r);
      return route.fulfill({ json: { jobId: JOB, cleared: (body.refs ?? []).length } });
    },
    [`/api/harmonize/runs/${JOB}/assistant/runs`]: async (route: Route) => {
      const req = route.request();
      const key = (await req.allHeaders())["x-provider-key"] ?? null;
      const body = req.postDataJSON() as Record<string, unknown>;
      runRequests.push({ key, body, url: req.url() });
      const listed = (refs: string[]) => refs.map((ref, i) => ({ ref, kind: ITEMS.find((x) => x.ref === ref)!.kind, label: ITEMS.find((x) => x.ref === ref)!.label, evidence: "present", engineChoice: null, position: i + 1 }));
      const started = (refs: string[]) => ["started", { assistantRunId: `ar-${runRequests.length}`, conversationId: "conv-1", turn: runRequests.length, provider: "scripted", model: "scripted-v1", listed: listed(refs), listedCount: refs.length, beyond: 0 }] as [string, unknown];
      let events: [string, unknown][];
      if (key?.startsWith("scripted-reject-")) {
        events = [
          started(["link-1", "row-1", "row-2"]),
          ["error", { kind: "bad_key", message: "The provider rejected this API key. Check the key and the provider, then try again." }],
          ["done", { reason: "error", handled: 0, listed: 3, notHandled: 3 }],
        ];
      } else if ((body.scope as { unsuggestedOnly?: boolean } | undefined)?.unsuggestedOnly) {
        events = [
          started(["row-2"]),
          ["tool_call", { tool: "get_candidates", refs: ["row-2"], outcome: "ok", message: "" }],
          suggestionEvent("row-2", "none", "No stored candidate is fish oil itself.", "s-3"),
          ["progress", { handled: 1, listed: 1 }],
          ["done", { reason: "finished", handled: 1, listed: 1, notHandled: 0 }],
        ];
      } else {
        events = [
          started(["link-1", "row-1", "row-2"]),
          ["tool_call", { tool: "get_review_item", refs: ["link-1"], outcome: "ok", message: "" }],
          suggestionEvent("link-1", "same", "Both sides resolve to RM:1 and carry the same name.", "s-1"),
          ["progress", { handled: 1, listed: 3 }],
          ["tool_call", { tool: "get_candidates", refs: ["row-1"], outcome: "ok", message: "" }],
          suggestionEvent("row-1", "CHEBI:20", MARKUP_REASON, "s-2"),
          ["progress", { handled: 2, listed: 3 }],
          ["text", { text: "I left **Fish oil** for later: see <i>notes</i>." }],
          ["done", { reason: "stopped", handled: 2, listed: 3, notHandled: 1 }],
        ];
      }
      return route.fulfill({ status: 200, headers: { "Content-Type": "text/event-stream" }, body: sse(events) });
    },
    [`/api/harmonize/runs/${JOB}/export`]: async (route: Route, url: URL) =>
      route.fulfill({
        status: 200,
        body: "ref,kind,label,engine_choice,certificate_state,assistant_choice,assistant_reason,assistant_provider,assistant_model,decision_status,decision_answer,decision_note,decided_at\r\n",
        headers: {
          "Content-Type": "text/csv",
          "Content-Disposition": `attachment; filename="review_items.${url.searchParams.get("format")}"`,
          "Access-Control-Expose-Headers": "Content-Disposition",
        },
      }),
  };
  // One decision route per ref (PUT).
  for (const it of ITEMS) {
    map[`/api/harmonize/runs/${JOB}/decisions/${it.ref}`] = async (route: Route) => {
      const body = route.request().postDataJSON() as { status: string; answer?: string | null; note?: string | null };
      return route.fulfill({ json: decide(it.ref, body.status, body.answer ?? null, body.note ?? null) });
    };
  }
  return { map, runRequests, decisions };
}

test.describe("review assistant conversation @app", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      window.setInterval(() => {
        for (const el of Array.from(document.querySelectorAll("vite-error-overlay"))) {
          if (/clerk/i.test(el.shadowRoot?.textContent ?? "")) el.remove();
        }
      }, 100);
    });
  });

  test("connect, a rejected key, a working key, decide from the cards, follow up, bulk and download", async ({ page }) => {
    const { map, runRequests, decisions } = stubs();
    await isolate(page, map);
    await goto(page, `/harmonize/runs/${JOB}/review?view=assistant`);

    const thread = page.getByTestId("thread");
    await expect(thread.getByText("This run left 3 items")).toBeVisible();
    // The four providers are offered; the composer explains why it cannot send yet.
    const provider = page.getByLabel("Provider");
    for (const name of ["Anthropic", "OpenAI", "Google Gemini", "OpenRouter"]) await expect(provider.locator("option", { hasText: name })).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Ask the assistant" })).toBeDisabled();
    await expect(page.getByTestId("send-blocked")).toContainText("Enter a key for Anthropic");
    await expect(page.getByTestId("undecided-count")).toHaveText("3");

    // A rejected key: the reply says the key was rejected and offers to replace it.
    await provider.selectOption({ label: "Scripted model (test harness)" });
    await page.getByLabel("Key for Scripted model (test harness)").fill("scripted-reject-walker");
    await page.getByRole("button", { name: "Use this key" }).click();
    await expect(page.getByTestId("key-state")).toContainText("key set for this tab");
    await expect(page.getByText("scripted-reject-walker")).toHaveCount(0);
    await page.getByRole("button", { name: "Ask the assistant" }).click();
    await expect(page.getByTestId("assistant-error")).toContainText("Your key was rejected");
    await expect(page.getByTestId("assistant-error")).toContainText("The provider rejected this API key.");
    await expect(page.getByTestId("item-card")).toHaveCount(0);

    // Replace it and ask again, with a message.
    await page.getByRole("button", { name: "Replace the key" }).click();
    await page.getByRole("button", { name: "Replace key" }).click();
    await page.getByLabel("New key for Scripted model (test harness)").fill("scripted-walker-key");
    await page.getByLabel("New key for Scripted model (test harness)").press("Enter");
    await page.getByLabel("Message to the assistant (optional)").fill("Start with the links.");
    await page.getByRole("button", { name: "Send follow-up" }).click();

    const reply = page.getByTestId("ask-turn").nth(1);
    await expect(reply.getByTestId("assistant-done")).toHaveText("Stopped. 2 of 3 listed items got a suggestion; 1 listed item got none.");
    await expect(reply.getByTestId("listed-count")).toHaveText("3 items");
    await expect(reply.getByTestId("assistant-progress")).toContainText("2 of 3 handled");
    expect(runRequests.map((r) => r.key)).toEqual(["scripted-reject-walker", "scripted-walker-key"]);
    expect(runRequests[1].body).toMatchObject({ provider: "scripted", model: "scripted-v1", message: "Start with the links.", conversationId: "conv-1", scope: {} });
    for (const r of runRequests) expect(r.url).not.toContain("scripted-");
    expect(page.url()).not.toContain("scripted-");

    // Model text and reasons are plain text: markup shows as typed.
    await expect(reply.getByTestId("assistant-text")).toHaveText("I left **Fish oil** for later: see <i>notes</i>.");
    const rowCard = reply.locator('[data-testid="item-card"][data-ref="row-1"]');
    await expect(rowCard.getByTestId("assistant-suggestion")).toContainText(MARKUP_REASON);
    await expect(rowCard.locator("b, i, a[href]")).toHaveCount(0);
    await expect(rowCard.getByTestId("assistant-suggestion")).toContainText("Assistant's suggestion · Scripted model (test harness) · scripted-v1");
    await expect(rowCard.getByTestId("assistant-suggestion")).toContainText("Thiamine (CHEBI:20)");
    // BioMapper's side and the stored candidates are on the card, labelled as BioMapper's.
    await expect(rowCard.getByText("BioMapper's choice").first()).toBeVisible();
    await expect(rowCard.getByTestId("candidates").locator("li")).toHaveCount(2);
    await expect(rowCard.getByText("uncorroborated")).toBeVisible();

    // Decide the row with the suggestion: the count of items with no decision drops by one.
    await rowCard.getByRole("button", { name: /Accept the suggestion/ }).click();
    await expect(page.getByTestId("undecided-count")).toHaveText("2");
    await expect(rowCard.getByTestId("decision-pill")).toContainText("Settled: CHEBI:20");
    expect(decisions.get("row-1")).toMatchObject({ status: "settled", answer: "CHEBI:20", matchesSuggestion: true });

    // Decide the link as different things, with a note.
    const linkCard = reply.locator('[data-testid="item-card"][data-ref="link-1"]');
    await linkCard.getByLabel(/Note/).fill("Different sample types.");
    await linkCard.getByRole("button", { name: "Different things" }).click();
    await expect(linkCard.getByTestId("decision-pill")).toContainText("Settled: Different things");
    expect(decisions.get("link-1")).toMatchObject({ answer: "different", note: "Different sample types.", matchesSuggestion: false });
    await expect(page.getByTestId("undecided-count")).toHaveText("1");

    // Clear it again: the item reads as having no decision.
    await linkCard.getByRole("button", { name: /^Unfold/ }).click();
    await linkCard.getByRole("button", { name: "Clear decision" }).click();
    await expect(linkCard.getByTestId("decision-pill")).toHaveText("No decision yet");
    await expect(page.getByTestId("undecided-count")).toHaveText("2");

    // Follow up on the item with no suggestion, in the same conversation.
    await reply.getByRole("button", { name: /Ask about the 1 item with no suggestion yet/ }).click();
    await expect(page.getByRole("radio", { name: /No suggestion yet/ })).toBeChecked();
    await page.getByRole("button", { name: "Send follow-up" }).click();
    const followUp = page.getByTestId("ask-turn").nth(2);
    await expect(followUp.getByTestId("assistant-done")).toHaveText("Finished. 1 of 1 listed item got a suggestion.");
    expect(runRequests[2].body).toMatchObject({ conversationId: "conv-1", scope: { unsuggestedOnly: true } });

    // Bulk: accept every suggestion of the reply on items with no decision.
    await followUp.getByRole("button", { name: /Accept the 1 suggestion on undecided items/ }).click();
    await expect(followUp.getByTestId("bulk-message")).toHaveText("Accepted the assistant's suggestions: 1 item decided.");
    expect(decisions.get("row-2")).toMatchObject({ status: "settled", answer: "none" });
    await expect(page.getByTestId("undecided-count")).toHaveText("1");

    // The download carries the review-items table.
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download the review items as CSV" }).click();
    expect((await download).suggestedFilename()).toBe("review_items.csv");
  });

  test("the item list opens an item's card in the conversation, and the conversation survives switching views", async ({ page }) => {
    const { map } = stubs();
    await isolate(page, map);
    await goto(page, `/harmonize/runs/${JOB}/review?view=assistant`);
    await page.getByRole("button", { name: /^Fish oil/ }).click();
    const card = page.locator('[data-testid="item-card"][data-ref="row-2"]');
    await expect(card).toBeVisible();
    await expect(card.getByTestId("assistant-suggestion")).toHaveText("The assistant has not suggested anything for this item yet.");
    await card.getByRole("button", { name: "Send to an expert" }).click();
    await expect(card.getByTestId("decision-pill")).toContainText("Sent to an expert");

    await page.getByRole("tab", { name: "Flag items" }).click();
    await page.getByRole("tab", { name: "Assistant review" }).click();
    await expect(page.locator('[data-testid="item-card"][data-ref="row-2"]')).toBeVisible();
  });
});
