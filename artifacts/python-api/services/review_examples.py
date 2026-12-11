"""The two invented review examples, built offline by the package's real runner.

``review_small`` and ``review_large`` (``data/harmonize_examples/<kind>/``) are invented two-cohort
runs made to exercise the review assistant: their ``SOURCE.md`` says what they are and ``PINS.md``
what they were recorded with. Each holds the cohort files, the ``/harmonize/cohorts`` spec, and
``cassette.json``: the engine and Kestrel HTTP responses recorded once against the public
deployment.

:func:`build_example_run` lays the files out in a new run folder and runs ``HarmonizeJobs`` on the
app's own jobs home with the engine and Kestrel URLs pointed at a replaying
:class:`~services.engine_cassette.CassetteProxy`. Replay mode has no upstream client: an unknown
request gets a 599 and the job fails visibly, so building an example never reaches the network.
Because the run is built by the real runner on this machine, its job record, review evidence and
references belong to the local OS user and paths, and the package's MCP review tools answer on it
like on any other run (a recorded home cannot simply be copied: references carry the OS user and
jobs carry absolute paths).

``scripts/record_review_examples.py`` is the only caller of record mode.
"""
from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

from biomapper.jobs import CohortSpec, HarmonizeJobs, HarmonizeStatus

from services.engine_cassette import CassetteProxy
from services.harmonize_storage import save_cohort_file

EXAMPLES_DIR = Path(__file__).resolve().parent.parent / "data" / "harmonize_examples"
REVIEW_EXAMPLES = ("review_small", "review_large")
CASSETTE = "cassette.json"
BUILD_TIMEOUT_S = 600

# One build at a time: each build runs its own HarmonizeJobs on the shared home.
_build_lock = asyncio.Lock()


class ExampleBuildError(RuntimeError):
    """The example could not be built offline. The message is written for the end user."""


def example_dir(kind: str) -> Path:
    if kind not in REVIEW_EXAMPLES:
        raise ValueError(f"unknown review example {kind!r}")
    return EXAMPLES_DIR / kind


def load_spec(kind: str) -> dict[str, Any]:
    return json.loads((example_dir(kind) / "spec.json").read_text(encoding="utf-8"))


def _cohort(spec: dict[str, Any], path: Path) -> CohortSpec:
    return CohortSpec(label=spec["label"], path=str(path), name_column=spec["nameColumn"],
                      key_column=spec.get("keyColumn"), vocabularies=spec.get("vocabularies") or {})


def lay_out(kind: str, run_dir: Path) -> tuple[CohortSpec, CohortSpec, str]:
    """Copy the example's cohort files into ``run_dir/inputs``; return both specs and the entity."""
    spec = load_spec(kind)
    src = example_dir(kind)
    specs = []
    for side, filename in (("a", "a.tsv"), ("b", "b.tsv")):
        path = save_cohort_file(run_dir, spec[side]["label"], filename,
                                (src / filename).read_bytes())
        specs.append(_cohort(spec[side], path))
    return specs[0], specs[1], spec["entity"]


async def build_example_run(
    kind: str, *, home: Path, runs_root: Path, run_dir: Path,
    record: bool = False, cassette: Path | None = None,
) -> HarmonizeStatus:
    """Run example ``kind`` to the end in ``run_dir`` (already created) under ``home``.

    Returns the finished status. Raises :class:`ExampleBuildError` when the replay misses a
    request (a package upgrade changed what the runner sends: record the example again) or the
    job does not complete; the job is cancelled first so no runner adopts it later.
    """
    a, b, entity = lay_out(kind, run_dir)
    cassette = cassette or example_dir(kind) / CASSETTE
    if not record and not cassette.is_file():
        raise ExampleBuildError("The review example is not installed.")
    async with _build_lock:
        with CassetteProxy(cassette, "record" if record else "replay") as proxy:
            async with HarmonizeJobs(
                Path(home), [Path(runs_root)],
                base_url=f"{proxy.url}/engine", kestrel_url=f"{proxy.url}/kestrel",
            ) as jobs:
                status = await jobs.submit_cohorts(a, b, entity=entity,
                                                   output_dir=run_dir / "out")
                try:
                    final = await jobs.wait(status.job_id, poll_s=0.2, timeout_s=BUILD_TIMEOUT_S)
                except TimeoutError:
                    final = None
                if final is None or final.state != "complete":
                    try:
                        await jobs.cancel(status.job_id)
                    except Exception:  # noqa: BLE001 - best effort; the error below is what matters
                        pass
                    misses = len(proxy.cassette.misses)
                    raise ExampleBuildError(
                        "The review example could not be built offline"
                        + (f" ({misses} engine request(s) were not recorded; the example needs "
                           "recording again for this package version)." if misses else ".")
                    )
    return final
