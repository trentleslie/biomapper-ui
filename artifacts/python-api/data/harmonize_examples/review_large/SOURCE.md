# review_large: source

**Invented for testing the review assistant.** `invented_large_a` and `invented_large_b` are not real studies. No
participant data and no data from any real cohort is included, and no row was copied from any
cohort's data file.

- Files: `a.tsv` (62 rows: `id`, `name`, `hmdb`, `kegg`), `b.tsv` (51 rows: `id`, `name`,
  `hmdb`), `spec.json`, `cassette.json`, `PINS.md`.
- Built run: 59 review items: 38 row, 21 link, every item with its evidence captured (row candidates `present`, link
  node names `names_captured`).

## What the run is for

It is a stand-in for the review assistant (issue #44): a finished run with review items that the
package's MCP review tools can answer on, offline, on any machine and path. It is not built from
any cohort and must never be read as data about one.

- Analyte names are common metabolite names, vague class names (each tends to give one weak row
  item), duplicated names (each duplicate gives ambiguous link items) and punctuation-only
  placeholders (unresolved rows). Identifiers are public HMDB and KEGG codes written from
  knowledge of those vocabularies and are not checked further.
- `spec.json` is the `/harmonize/cohorts` spec: `a` declares HMDB and KEGG, `b` declares HMDB.

## How it is built

`cassette.json` holds the engine's and Kestrel's HTTP responses, recorded against the public
deployment with `scripts/record_review_examples.py --record`. `POST /harmonize/example` with this
kind (and `services/review_examples.py`) replays them under the package's real job runner on the
app's own jobs home: no request leaves the machine, and an unrecorded request fails the build
visibly (a package upgrade that changes what the runner sends needs a new recording). Building it
on the machine is what makes the review tools work: a recorded home cannot be copied, because
references carry the OS user and jobs carry absolute paths. See `PINS.md`.
