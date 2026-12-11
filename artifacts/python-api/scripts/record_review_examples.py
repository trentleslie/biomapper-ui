"""Record (or check) the invented review examples' engine responses.

    python scripts/record_review_examples.py --record review_small review_large
    python scripts/record_review_examples.py review_small review_large      # replay check

``--record`` runs the package's real runner against the public engine and Kestrel through a
recording proxy and overwrites ``data/harmonize_examples/<kind>/cassette.json``. Without it the
example is built offline from the cassette. Either way the run is built in a temporary folder
(kept, and printed) and its review item counts are shown. Invented names only.
"""
from __future__ import annotations

import argparse
import asyncio
import sys
import tempfile
import time
from importlib.metadata import version
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from biomapper.jobs import HarmonizeJobs  # noqa: E402

from services.review_examples import CASSETTE, build_example_run, example_dir  # noqa: E402


async def main(kinds: list[str], record: bool) -> None:
    root = Path(tempfile.mkdtemp(prefix="review_examples_"))
    print(f"biomapper {version('biomapper')}; building under {root}")
    for kind in kinds:
        run_dir = root / "runs" / kind
        for sub in ("inputs", "out", "store"):
            (run_dir / sub).mkdir(parents=True, exist_ok=True)
        t0 = time.monotonic()
        status = await build_example_run(kind, home=root / "home", runs_root=root / "runs",
                                         run_dir=run_dir, record=record,
                                         cassette=example_dir(kind) / CASSETTE)
        async with HarmonizeJobs(root / "home", [root / "runs"],
                                 base_url="http://127.0.0.1:9", kestrel_url="http://127.0.0.1:9") as jobs:
            items, offset = [], 0
            while offset is not None:
                page = jobs.review_items(status.job_id, offset=offset, limit=50)
                items += page.items
                offset = page.next_offset
        kinds_n = {k: sum(1 for i in items if i.kind == k) for k in ("row", "link")}
        print(f"{kind}: {status.state} in {time.monotonic() - t0:.1f}s; review items "
              f"{len(items)} {kinds_n}; kg_build {status.summary.get('kg_build') if status.summary else '?'}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("kinds", nargs="+")
    ap.add_argument("--record", action="store_true")
    a = ap.parse_args()
    asyncio.run(main(a.kinds, a.record))
