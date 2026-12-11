# review_small: pins

- biomapper (package, runner and MCP server): **1.9.0** (PyPI). A different version may send
  different request bodies; the replay then misses and the build fails visibly.
- Engine: `https://biomapper.expertintheloop.io/api/v1`, `/health` version 1.5.3.
- Kestrel: `https://kestrel.krakenkg.com/api`, kestrel 0.7.0, KG build 2.3.0 (git 3dd08a5b,
  built 2026-09-25).
- App commit the recording was made on: `4f31b66` (branch `review-comp/base`).
- Command: `python scripts/record_review_examples.py --record review_small` from `artifacts/python-api`.
- Recording 1 of 3 (2026-12-07 03:08 UTC, both examples in one invocation). This example's cassette is from it.
- Check without the network: `python scripts/record_review_examples.py review_small`.
