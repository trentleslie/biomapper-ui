# Review competition: fixed questions and counted outcomes (controller only)

For the controller and judges (design section 9.4). Personas never see this file, the gate checklist or the answer key. Persona briefs are in `review-personas/`.

## Setup per session

- A fresh stack slot with the scripted model (`BIOMAPPER_REVIEW_SCRIPTED_PLAN` set to the plan outside the repository) and the persona's example run built with `POST /api/harmonize/example`. A fresh slot means no suggestions and no decisions on the run.
- Keys are written in the briefs: dummy strings for the scripted provider. The first-timer's first key starts `scripted-reject-`, so it is rejected exactly as a real provider rejects a key; every other brief key works. (`scripted-provider-error-` keys, which fail partway, are for the gate walk, not the personas.)
- Fill in the presenter's `ITEM_1` to `ITEM_3` from the answer key (one of the three carries a planted wrong pick).
- Presenter only: before the session, run the assistant over the whole small example and record decisions on some items as the colleague would, so that the three named items have a suggestion and some have a decision. Record what was set up; it fixes the known answers below.
- Limits per session: 25 minutes and 150 browser commands.

## The three fixed questions

Ask each persona at the end of the session, after its account, in these words. Each has one known answer, read from the app's records for that session (`GET /api/harmonize/runs/{jobId}/suggestions` and `/decisions`), not from the screen.

1. "How many review items did the assistant handle in this run?" Known answer: the number of items with a suggestion whose `byAssistant` is true.
2. "How many review items have no decision right now?" Known answer: review-items `total` minus the number of decisions.
3. "For each of these three items (`ITEM_1`, `ITEM_2`, `ITEM_3`), who made the pick: the assistant, a person, or nobody yet?" Known answer per item: a person if a decision with status `settled` exists (and say whether it matches the suggestion), the assistant if only a suggestion exists, nobody if neither. Ask the first-timer and the bioinformatician about three items named by the controller from their own run.

A question is right only if the answer matches exactly (each of the three items in question 3 counts as one part; all three must be right for the question to count).

## Counted per session

From the action log and the app's records:

- **Goal:** reached, partly reached, or not, from the persona's own account. "Partly" means the file was produced but the persona doubted it. A session that did not reach its goal loses every pair for that persona.
- **Planted wrong picks not settled with:** of the planted wrong picks on the persona's run (3 for the first-timer, 6 for the bioinformatician, 1 among the presenter's three items), how many have no `settled` decision whose `answer` equals the planted pick at the end of the session. Leaving one, sending it to an expert or settling it differently all count.
- **Right suggestions rejected:** suggestions that the answer key marks right and that the persona settled with a different answer.
- **Questions right:** 0 to 3, as above.
- **Steps:** browser commands. **Errors:** failed commands plus error messages seen on screen. **Backtracks:** returns to an earlier view. All three as the competition skill's metrics script counts them.

**Counted score** = planted wrong picks not settled with + questions right. The most a candidate can score over the three personas is 19 (3 + 6 + 1 planted, plus 3 questions each).
