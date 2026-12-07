# review_large: pins

- biomapper (package, runner and MCP server): **1.9.0** (PyPI). A different version may send
  different request bodies; the replay then misses and the build fails visibly.
- Engine: `https://biomapper.expertintheloop.io/api/v1`, `/health` version 1.5.3.
- Kestrel: `https://kestrel.krakenkg.com/api`, kestrel 0.7.0, KG build 2.3.0 (git 3dd08a5b,
  built 2026-09-25).
- App commit the recording was made on: `4f31b66` (branch `review-comp/base`).
- Command: `python scripts/record_review_examples.py --record review_large` from `artifacts/python-api`.
- Recording 2 of 3 (2026-12-07 03:13 UTC, this example only). Recording 1 was replaced: the public engine answered 3 capture requests with 429, so most items had no stored evidence. The recorder now spaces requests (1 s) and retries a 429/503 after a pause, so the cassette holds the answers.
- Check without the network: `python scripts/record_review_examples.py review_large`.
