# Review assistant gate checklist

The pass or fail gate for the Review-stage competition (design section 9.3). A fresh tester walks it top to bottom in a browser against each candidate, with no access to the code. One repair round; a capability still missing after it eliminates the candidate.

Each line is an outcome a person can see in the browser, with the route or field that backs it. Routes are under `/api/harmonize` (the Python app serves them under `/harmonize`). Stream events are those of `POST /runs/{jobId}/assistant/runs` (`started`, `tool_call`, `suggestion`, `text`, `progress`, `error`, `done`).

Conventions:

- Data: the invented example runs `review_small` (15 review items: 11 rows, 4 links) and `review_large` (59 items: 38 rows, 21 links), built by `POST /api/harmonize/example {"kind": "review_small" | "review_large"}` and found in the runs list.
- Model: the scripted model (provider "Scripted model (test harness)"), offered only when the API runs with `BIOMAPPER_REVIEW_SCRIPTED_PLAN` (and, where the environment looks like production, a Clerk secret or `NODE_ENV=production`, also `BIOMAPPER_REVIEW_HARNESS=1`; the API logs a warning at startup whenever the scripted provider is on). It never calls a provider, but it takes a key like a real provider does.
- Keys: dummy strings only, never a real credential, and the whole walk stays offline. With the scripted provider a key starting `scripted-reject-` is rejected (the same fixed message and path as a real rejected key), a key starting `scripted-provider-error-` makes the run fail with a provider error after 3 items have a suggestion, and any other non-empty key works (for example `scripted-walker-key`).
- Placeholder: the base ships a plain view (Review stage, "Assistant review" tab) that passes every line except the Branding ones, which it need not meet.

## Key

| Id | The user can | Backing |
|---|---|---|
| K-01 | See the four providers offered (Anthropic, OpenAI, Google Gemini, OpenRouter) and choose one. | `GET /assistant/providers` (`providers[].id`, `label`) |
| K-02 | Choose a model of the chosen provider; the provider's default is chosen until they pick another. | `providers[].models`, `defaultModel` |
| K-03 | Enter a key, typed into a masked field, and see that a key is set without the key being shown. | screen; key held in tab memory (design 8.2) |
| K-04 | Replace the key with another; the next run uses the new one. | `x-provider-key` header of `POST /runs/{jobId}/assistant/runs` |
| K-05 | Clear the key; the assistant then cannot be started until a key is entered (or the server answers "An API key is required to run the assistant."). | screen; 400 from the run route |
| K-06 | Reload the page and find the key gone. | screen (memory only) |
| K-07 | Never see the key in the address bar, in the page, or in a downloaded file. | screen; export files |
| K-08 | With the scripted provider and the key `scripted-reject-walker`, start the assistant and get a clear message that the key was rejected, naming the key as the problem, never provider text; no item gets a suggestion. | `error` event, `kind` `bad_key`, fixed `message`; `done.reason` `error`, `handled` 0 |
| K-09 | Then replace that key with `scripted-walker-key` and run the assistant successfully, without reloading. | `started`; `done.reason` `finished` |

## Assistant

| Id | The user can | Backing |
|---|---|---|
| A-01 | Choose a scope: all items, rows only, links only, only items with no suggestion yet, or chosen items. | request `scope` (`refs`, `kind`, `unsuggestedOnly`) |
| A-02 | Add an optional message to the assistant, up to 2,000 characters. | request `message`; `maxMessageChars` |
| A-03 | Start the assistant and see that it is working. | `started` event |
| A-04 | See how many items this run lists. | `started.listedCount` |
| A-05 | See its work as it happens: tool calls and suggestions appear one by one before the run ends. | `tool_call`, `suggestion` events |
| A-06 | See any text the assistant writes, as plain text. | `text` event |
| A-07 | Stop a run; it ends as stopped and the suggestions it already recorded stay. | `POST /runs/{jobId}/assistant/runs/{id}/stop`; `done.reason` `stopped`; `GET /runs/{jobId}/suggestions` |
| A-08 | Reload or leave the page during a run, come back, and start a new run (the old one was cancelled when the page closed). | stream close cancels the run; no 409 on the next start |
| A-09 | Not start a second run while one is going (the control is unavailable, or the refusal is shown in words). | 409 "You already have an assistant run going." |
| A-10 | On `review_large`, start on all items and be told that 50 are listed and 9 were left out by the 50-item limit. | `started.listedCount`, `started.beyond` |
| A-11 | Reach the items left out with a second run on items with no suggestion yet. | `scope.unsuggestedOnly`; `started.listedCount` 9 |
| A-12 | With the key `scripted-provider-error-walker`, start the assistant: after 3 suggestions the run ends with the provider error in words; the 3 suggestions stay; with an ordinary key a new run then starts and finishes. | `error` event `kind` `provider_error`; `done.reason` `error`, `handled` 3; `GET /runs/{jobId}/suggestions` |
| A-13 | Continue the last conversation with a follow-up run. | request `conversationId` from `started.conversationId` |
| A-14 | When a run ends, see how many listed items got no suggestion. | `done.notHandled` |

## Candidates and suggestions

| Id | The user can | Backing |
|---|---|---|
| C-01 | Open a weak row and see its stored candidates: name, identifier and score, at most 10. | `GET /runs/{jobId}/review-items/{ref}/candidates` |
| C-02 | See the engine's choice for a row, and the two nodes of a link, labelled as BioMapper's. | review-items `engineChoice`, `nodes` |
| C-03 | See why an item is under review. | review-items `reasons` |
| C-04 | See the assistant's suggestion on an item, with its reason. | `GET /runs/{jobId}/suggestions` (`choice`, `reason`) |
| C-05 | See the suggestion labelled as the assistant's, with provider and model, never as BioMapper's resolution or as the user's decision. | `suggestions[].byAssistant`, `provider`, `model` |
| C-06 | See which items have a suggestion and which do not. | `suggestions` by `ref` |
| C-07 | See reasons and assistant text as plain text: markup or a web address in it shows as typed characters, never as a link, image or formatting. | screen (M7; also verified at review) |

## Decisions

| Id | The user can | Backing |
|---|---|---|
| D-01 | Settle a row with the assistant's suggestion. | `PUT /runs/{jobId}/decisions/{ref}` `status` `settled`, `answer` = the suggestion's `choice` |
| D-02 | Settle a row with another stored candidate. | `answer` = a candidate `curie` |
| D-03 | Settle a row with none of the candidates. | `answer` `none` |
| D-04 | Settle a link as the same thing. | `answer` `same` |
| D-05 | Settle a link as different things. | `answer` `different` |
| D-06 | Settle a link as cannot tell. | `answer` `cannot_tell` |
| D-07 | Send an item to an expert. | `status` `send_to_expert` |
| D-08 | Leave an item. | `status` `left` |
| D-09 | Clear a decision; the item then reads as having none. | `POST /runs/{jobId}/decisions/clear` (`refs`) |
| D-10 | Decide several items at once, for example settle chosen items with their suggestions; items with no suggestion are reported as skipped. | `POST /runs/{jobId}/decisions/bulk` (`useSuggestion`, `skipped`) |
| D-11 | Add a note to a decision and see it again. | `note` |
| D-12 | See whether a settled decision took the assistant's suggestion. | `decisions[].matchesSuggestion` |
| D-13 | Reload the page and find every decision as left. | `GET /runs/{jobId}/decisions` |
| D-14 | Find the flags unchanged after deciding: the flagged total in Flag items is the same as before. | `GET /runs/{jobId}/items` `flaggedTotal` (M13) |

## Progress

| Id | The user can | Backing |
|---|---|---|
| P-01 | See the assistant's progress as handled of listed, changing during the run. | `progress` events (`handled`, `listed`) |
| P-02 | See how many items have no decision, and see it change by one when an item is decided or cleared. | review-items `total` against `GET /runs/{jobId}/decisions` |

## Download

| Id | The user can | Backing |
|---|---|---|
| X-01 | Download the review-items table as CSV. | `GET /runs/{jobId}/export?table=review_items&format=csv` |
| X-02 | Download it as TSV. | same, `format=tsv` |
| X-03 | Download it as JSON. | same, `format=json` |
| X-04 | Find in the file the columns `ref`, `kind`, `label`, `engine_choice`, `certificate_state`, `assistant_choice`, `assistant_reason`, `assistant_provider`, `assistant_model`, `decision_status`, `decision_answer`, `decision_note`, `decided_at`, with the decisions and notes made on screen. | export columns (design 8.4) |

## Branding

| Id | The user can | Backing |
|---|---|---|
| B-01 | See the page frame, left navigation and stage rail exactly as on the other stages. | screen (team) |
| B-02 | Find a visible scroll bar on every panel that can overflow (item list, activity, candidates), checked by shrinking the window or on `review_large`. | screen (team) |
| B-03 | Reach and use every control with the keyboard alone (Tab, Shift+Tab, Enter, Space, arrows), with a visible focus mark. | screen (team) |

## Regression

| Id | The user can | Backing |
|---|---|---|
| G-01 | Pass lines H-36 to H-52 (Review and flags, Exports) of `docs/harmonization/functionality-checklist.md`. | as written there |

## Verified at review (not checked by the browser walk)

Reviewers check these in the diff and the server, not the tester (design 8.7):

- M1: the key is never written to the database, logs, job files, error text, browser storage, cookies or a URL (canary tests in `artifacts/python-api/tests/test_review_keys.py`; `lib/provider-key-store.test.ts` and its source scan).
- M2: the server holds and falls back to no provider key of its own.
- M4: the assistant reads and writes only runs the signed-in user owns.
- M5: the model can call only `list_review_items`, `get_review_item`, `get_candidates` and `record_suggestion`.
- M7: model output is rendered only as text nodes: no `dangerouslySetInnerHTML`, Markdown renderer or auto-linking in the Review-stage files (the source scan covers them).
- M13: a decision changes no identifier, link or flag.
- Team files: only `ReviewStage.tsx`, `ReviewSummary.tsx`, `FlagItems.tsx`, files under `components/harmonize/review/` and the team's own tests change (M8); they use only the design tokens and existing components; the shared hooks, context and `lib/` modules are used unchanged; any new dependency has an exact pin (M11).
