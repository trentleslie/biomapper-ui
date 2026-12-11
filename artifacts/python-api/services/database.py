import json
import logging
import os
import time
from pathlib import Path
from typing import Any

import aiosqlite

logger = logging.getLogger("entity-linker")

_DEFAULT_DB_PATH = Path(__file__).resolve().parent.parent / "data" / "biomapper.db"

_CREATE_TABLE = """
CREATE TABLE IF NOT EXISTS jobs (
    job_id       TEXT PRIMARY KEY,
    user_id      TEXT,
    display_name TEXT,
    status       TEXT NOT NULL DEFAULT 'pending',
    total        INTEGER NOT NULL DEFAULT 0,
    completed    INTEGER NOT NULL DEFAULT 0,
    error_count  INTEGER NOT NULL DEFAULT 0,
    error_message TEXT,
    results      TEXT,
    config       TEXT,
    env          TEXT NOT NULL DEFAULT 'production',
    created_at   REAL NOT NULL,
    updated_at   REAL NOT NULL
)
"""

_CREATE_INDEX = """
CREATE INDEX IF NOT EXISTS idx_jobs_user_created
ON jobs (user_id, created_at DESC)
"""

_CREATE_FLAGGED_NAMES_TABLE = """
CREATE TABLE IF NOT EXISTS flagged_names (
    user_id    TEXT NOT NULL,
    name       TEXT NOT NULL,
    created_at REAL NOT NULL,
    PRIMARY KEY (user_id, name)
)
"""

_CREATE_BENCHMARK_RUNS_TABLE = """
CREATE TABLE IF NOT EXISTS benchmark_runs (
    run_id         TEXT PRIMARY KEY,
    user_id        TEXT,
    display_name   TEXT,
    dataset_name   TEXT,
    status         TEXT NOT NULL DEFAULT 'pending',
    error_message  TEXT,
    config         TEXT,
    vocabularies   TEXT,
    sdk_version    TEXT,
    env            TEXT NOT NULL DEFAULT 'production',
    base_url       TEXT,
    order_asserted INTEGER NOT NULL DEFAULT 0,
    input_names    TEXT,
    corpus_metrics TEXT,
    total          INTEGER NOT NULL DEFAULT 0,
    created_at     REAL NOT NULL,
    updated_at     REAL NOT NULL
)
"""

_CREATE_BENCHMARK_RUNS_INDEX = """
CREATE INDEX IF NOT EXISTS idx_bench_user_created
ON benchmark_runs (user_id, created_at DESC)
"""

_CREATE_BENCHMARK_ROW_LOGS_TABLE = """
CREATE TABLE IF NOT EXISTS benchmark_row_logs (
    run_id       TEXT NOT NULL,
    name         TEXT NOT NULL,
    vocabulary   TEXT NOT NULL,
    ground_truth TEXT,
    returned_ids TEXT,
    hit_ranks    TEXT,
    category     TEXT NOT NULL,
    first_hit    INTEGER
)
"""

_CREATE_BENCHMARK_ROW_LOGS_INDEX = """
CREATE INDEX IF NOT EXISTS idx_bench_rowlog_run
ON benchmark_row_logs (run_id)
"""


_CREATE_HARMONIZE_RUNS_TABLE = """
CREATE TABLE IF NOT EXISTS harmonize_runs (
    job_id     TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL,
    kind       TEXT NOT NULL,
    labels     TEXT NOT NULL,
    entity     TEXT NOT NULL,
    upload_id  TEXT NOT NULL,
    created_at TEXT NOT NULL
)
"""

_CREATE_HARMONIZE_RUNS_INDEX = """
CREATE INDEX IF NOT EXISTS idx_harmonize_user_created
ON harmonize_runs (user_id, created_at DESC)
"""

# Organizer overrides of biomapper's suggested flag, per run and user. An item with no row is
# flagged exactly when biomapper suggested it.
_CREATE_HARMONIZE_FLAGS_TABLE = """
CREATE TABLE IF NOT EXISTS harmonize_flags (
    job_id   TEXT,
    user_id  TEXT,
    item_ref TEXT,
    flagged  INTEGER NOT NULL,
    PRIMARY KEY (job_id, user_id, item_ref)
)
"""

# Review assistant (design 8.3). Authorship of each suggestion the assistant recorded through the
# package: the package keeps the suggestion itself (choice, rationale, history) under its
# suggestion_id; this table says which provider and model made it, for whom, when. No key.
_CREATE_ASSISTANT_SUGGESTIONS_TABLE = """
CREATE TABLE IF NOT EXISTS assistant_suggestions (
    suggestion_id    TEXT PRIMARY KEY,
    job_id           TEXT NOT NULL,
    user_id          TEXT NOT NULL,
    item_ref         TEXT NOT NULL,
    provider         TEXT NOT NULL,
    model            TEXT NOT NULL,
    assistant_run_id TEXT NOT NULL,
    created_at       TEXT NOT NULL
)
"""

_CREATE_ASSISTANT_SUGGESTIONS_INDEX = """
CREATE INDEX IF NOT EXISTS idx_assistant_suggestions_run
ON assistant_suggestions (job_id, user_id)
"""

# The researcher's decision per review item: a record only. It changes no identifier, no link and
# no flag (must-not M13).
_CREATE_REVIEW_DECISIONS_TABLE = """
CREATE TABLE IF NOT EXISTS review_decisions (
    job_id                 TEXT NOT NULL,
    user_id                TEXT NOT NULL,
    item_ref               TEXT NOT NULL,
    status                 TEXT NOT NULL,
    answer                 TEXT,
    suggestion_id          TEXT,
    matches_suggestion     INTEGER,
    note                   TEXT NOT NULL DEFAULT '',
    decided_at             TEXT NOT NULL,
    PRIMARY KEY (job_id, user_id, item_ref)
)
"""


class Database:
    """Async SQLite persistence layer for job history."""

    def __init__(self) -> None:
        db_path = os.environ.get("BIOMAPPER_DB_PATH", "").strip()
        self._path = Path(db_path) if db_path else _DEFAULT_DB_PATH
        self._db: aiosqlite.Connection | None = None

    async def initialize(self) -> None:
        existed = self._path.exists()
        self._path.parent.mkdir(parents=True, exist_ok=True)

        self._db = await aiosqlite.connect(str(self._path))
        self._db.row_factory = aiosqlite.Row

        await self._conn.execute("PRAGMA journal_mode=WAL")
        await self._conn.execute(_CREATE_TABLE)
        await self._conn.execute(_CREATE_INDEX)
        await self._conn.execute(_CREATE_FLAGGED_NAMES_TABLE)
        await self._conn.execute(_CREATE_BENCHMARK_RUNS_TABLE)
        await self._conn.execute(_CREATE_BENCHMARK_RUNS_INDEX)
        await self._conn.execute(_CREATE_BENCHMARK_ROW_LOGS_TABLE)
        await self._conn.execute(_CREATE_BENCHMARK_ROW_LOGS_INDEX)
        await self._conn.execute(_CREATE_HARMONIZE_RUNS_TABLE)
        await self._conn.execute(_CREATE_HARMONIZE_RUNS_INDEX)
        await self._conn.execute(_CREATE_HARMONIZE_FLAGS_TABLE)
        await self._conn.execute(_CREATE_ASSISTANT_SUGGESTIONS_TABLE)
        await self._conn.execute(_CREATE_ASSISTANT_SUGGESTIONS_INDEX)
        await self._conn.execute(_CREATE_REVIEW_DECISIONS_TABLE)
        await self._conn.commit()

        if existed:
            logger.info("Database loaded from %s", self._path)
        else:
            logger.info("Database created at %s (new file)", self._path)

    async def close(self) -> None:
        if self._db:
            await self._conn.close()
            self._db = None

    @property
    def _conn(self) -> aiosqlite.Connection:
        assert self._db is not None, "Database not initialized — call initialize() first"
        return self._db

    # ------------------------------------------------------------------
    # CRUD
    # ------------------------------------------------------------------

    async def insert_job(
        self,
        *,
        job_id: str,
        user_id: str | None,
        status: str = "pending",
        total: int = 0,
        env: str = "production",
        config: dict[str, Any] | None = None,
    ) -> None:
        now = time.time()
        config_json = json.dumps(config) if config is not None else None
        await self._conn.execute(
            """INSERT INTO jobs
               (job_id, user_id, status, total, completed, error_count,
                env, config, created_at, updated_at)
               VALUES (?, ?, ?, ?, 0, 0, ?, ?, ?, ?)""",
            (job_id, user_id, status, total, env, config_json, now, now),
        )
        await self._conn.commit()

    async def update_job(
        self,
        job_id: str,
        **fields: Any,
    ) -> None:
        if not fields:
            return

        allowed = {
            "status", "completed", "error_count", "error_message",
            "results", "config", "display_name",
        }
        parts: list[str] = []
        values: list[Any] = []
        for key, val in fields.items():
            if key not in allowed:
                continue
            if key in ("results", "config") and val is not None and not isinstance(val, str):
                val = json.dumps(val)
            parts.append(f"{key} = ?")
            values.append(val)

        if not parts:
            return

        parts.append("updated_at = ?")
        values.append(time.time())
        values.append(job_id)

        sql = f"UPDATE jobs SET {', '.join(parts)} WHERE job_id = ?"
        await self._conn.execute(sql, values)
        await self._conn.commit()

    async def get_job(self, job_id: str) -> dict[str, Any] | None:
        cursor = await self._conn.execute(
            "SELECT * FROM jobs WHERE job_id = ?", (job_id,)
        )
        row = await cursor.fetchone()
        if row is None:
            return None
        return self._row_to_dict(row, include_results=True)

    async def list_jobs(self, user_id: str) -> list[dict[str, Any]]:
        cursor = await self._conn.execute(
            """SELECT job_id, user_id, display_name, status, total, completed,
                      error_count, error_message, env, created_at, updated_at
               FROM jobs
               WHERE user_id = ?
               ORDER BY created_at DESC
               LIMIT 100""",
            (user_id,),
        )
        rows = await cursor.fetchall()
        return [self._row_to_dict(row, include_results=False) for row in rows]

    async def delete_job(self, job_id: str) -> bool:
        cursor = await self._conn.execute(
            "DELETE FROM jobs WHERE job_id = ?", (job_id,)
        )
        await self._conn.commit()
        return cursor.rowcount > 0

    async def recover_stale_jobs(self) -> int:
        cursor = await self._conn.execute(
            """UPDATE jobs
               SET status = 'error',
                   error_message = 'Job interrupted by server restart. Please re-run.',
                   updated_at = ?
               WHERE status IN ('pending', 'processing')""",
            (time.time(),),
        )
        await self._conn.commit()
        count = cursor.rowcount
        if count:
            logger.info("Recovered %d stale job(s) on startup", count)
        return count

    # ------------------------------------------------------------------
    # Flags CRUD
    # ------------------------------------------------------------------

    async def list_flags(self, user_id: str) -> list[str]:
        cursor = await self._conn.execute(
            "SELECT name FROM flagged_names WHERE user_id = ? ORDER BY created_at DESC",
            (user_id,),
        )
        rows = await cursor.fetchall()
        return [row[0] for row in rows]

    async def count_flags(self, user_id: str) -> int:
        cursor = await self._conn.execute(
            "SELECT COUNT(*) FROM flagged_names WHERE user_id = ?",
            (user_id,),
        )
        row = await cursor.fetchone()
        return row[0] if row else 0

    async def upsert_flag(self, user_id: str, name: str, cap: int = 1000) -> bool:
        """Insert flag if under cap. Returns True if inserted or already exists, False if cap reached."""
        cursor = await self._conn.execute(
            """INSERT OR IGNORE INTO flagged_names (user_id, name, created_at)
               SELECT ?, ?, ?
               WHERE (SELECT COUNT(*) FROM flagged_names WHERE user_id = ?) < ?""",
            (user_id, name, time.time(), user_id, cap),
        )
        await self._conn.commit()
        if cursor.rowcount > 0:
            return True  # Inserted
        # rowcount == 0: either duplicate (idempotent) or cap reached
        check = await self._conn.execute(
            "SELECT 1 FROM flagged_names WHERE user_id = ? AND name = ?",
            (user_id, name),
        )
        return (await check.fetchone()) is not None

    async def list_all_flags_aggregated(self) -> dict[str, Any]:
        """Return aggregated flag counts across all users, ordered by count descending."""
        cursor = await self._conn.execute(
            """WITH grouped AS (
                 SELECT name, COUNT(DISTINCT user_id) AS count
                 FROM flagged_names
                 GROUP BY name
               )
               SELECT name, count, COUNT(*) OVER () AS total
               FROM grouped
               ORDER BY count DESC
               LIMIT 1000"""
        )
        rows = list(await cursor.fetchall())
        if not rows:
            return {"items": [], "total": 0}
        total = rows[0][2]  # total from window function
        if len(rows) == 1000 and total > 1000:
            logger.debug("Flagged names truncated: returning 1000 of %d", total)
        items = [{"name": row[0], "count": row[1]} for row in rows]
        return {"items": items, "total": total}

    async def delete_flag(self, user_id: str, name: str) -> None:
        await self._conn.execute(
            "DELETE FROM flagged_names WHERE user_id = ? AND name = ?",
            (user_id, name),
        )
        await self._conn.commit()

    # ------------------------------------------------------------------
    # Benchmark runs CRUD
    # ------------------------------------------------------------------

    _BENCHMARK_JSON_FIELDS = ("config", "vocabularies", "input_names", "corpus_metrics")

    async def insert_benchmark_run(
        self,
        *,
        run_id: str,
        user_id: str | None,
        dataset_name: str | None,
        total: int,
        env: str,
        base_url: str | None,
        sdk_version: str | None,
        order_asserted: bool,
        config: dict[str, Any] | None,
        vocabularies: list[str] | None,
        input_names: list[str] | None,
        display_name: str | None = None,
        status: str = "pending",
    ) -> None:
        now = time.time()
        await self._conn.execute(
            """INSERT INTO benchmark_runs
               (run_id, user_id, display_name, dataset_name, status, config,
                vocabularies, sdk_version, env, base_url, order_asserted,
                input_names, total, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                run_id, user_id, display_name, dataset_name, status,
                json.dumps(config) if config is not None else None,
                json.dumps(vocabularies) if vocabularies is not None else None,
                sdk_version, env, base_url, 1 if order_asserted else 0,
                json.dumps(input_names) if input_names is not None else None,
                total, now, now,
            ),
        )
        await self._conn.commit()

    async def update_benchmark_run(self, run_id: str, **fields: Any) -> None:
        if not fields:
            return
        allowed = {
            "status", "error_message", "display_name", "corpus_metrics",
            "sdk_version", "order_asserted",
        }
        parts: list[str] = []
        values: list[Any] = []
        for key, val in fields.items():
            if key not in allowed:
                continue
            if key == "corpus_metrics" and val is not None and not isinstance(val, str):
                val = json.dumps(val)
            if key == "order_asserted":
                val = 1 if val else 0
            parts.append(f"{key} = ?")
            values.append(val)
        if not parts:
            return
        parts.append("updated_at = ?")
        values.append(time.time())
        values.append(run_id)
        await self._conn.execute(
            f"UPDATE benchmark_runs SET {', '.join(parts)} WHERE run_id = ?", values
        )
        await self._conn.commit()

    async def get_benchmark_run(self, run_id: str) -> dict[str, Any] | None:
        cursor = await self._conn.execute(
            "SELECT * FROM benchmark_runs WHERE run_id = ?", (run_id,)
        )
        row = await cursor.fetchone()
        if row is None:
            return None
        return self._benchmark_row_to_dict(row, include_heavy=True)

    async def list_benchmark_runs(self, user_id: str) -> list[dict[str, Any]]:
        cursor = await self._conn.execute(
            """SELECT run_id, user_id, display_name, dataset_name, status,
                      error_message, sdk_version, env, order_asserted, total,
                      corpus_metrics, created_at, updated_at
               FROM benchmark_runs
               WHERE user_id = ?
               ORDER BY created_at DESC
               LIMIT 100""",
            (user_id,),
        )
        rows = await cursor.fetchall()
        # input_names is intentionally excluded from the list response (can be up to 10k).
        return [self._benchmark_row_to_dict(row, include_heavy=False) for row in rows]

    async def delete_benchmark_run(self, run_id: str) -> bool:
        await self._conn.execute(
            "DELETE FROM benchmark_row_logs WHERE run_id = ?", (run_id,)
        )
        cursor = await self._conn.execute(
            "DELETE FROM benchmark_runs WHERE run_id = ?", (run_id,)
        )
        await self._conn.commit()
        return cursor.rowcount > 0

    async def insert_row_logs(self, run_id: str, rows: list[dict[str, Any]]) -> None:
        if not rows:
            return
        payload = []
        for r in rows:
            hit_ranks = r.get("hit_ranks", "")
            first = None
            if hit_ranks:
                try:
                    first = int(str(hit_ranks).split(";")[0])
                except (ValueError, IndexError):
                    first = None
            payload.append((
                run_id, r.get("name"), r.get("vocabulary"), r.get("ground_truth"),
                r.get("returned_ids"), hit_ranks, r.get("category"), first,
            ))
        await self._conn.executemany(
            """INSERT INTO benchmark_row_logs
               (run_id, name, vocabulary, ground_truth, returned_ids, hit_ranks,
                category, first_hit)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            payload,
        )
        await self._conn.commit()

    async def get_row_logs(
        self,
        run_id: str,
        *,
        limit: int = 500,
        category: str | None = None,
        vocabulary: str | None = None,
        rerankable: bool = False,
    ) -> list[dict[str, Any]]:
        clauses = ["run_id = ?"]
        params: list[Any] = [run_id]
        if category:
            clauses.append("category = ?")
            params.append(category)
        if vocabulary:
            clauses.append("vocabulary = ?")
            params.append(vocabulary)
        if rerankable:
            # hit exists, not at rank 0, within top 5 (0-indexed): 0 < first_hit < 5
            clauses.append("first_hit IS NOT NULL AND first_hit > 0 AND first_hit < 5")
        params.append(limit)
        cursor = await self._conn.execute(
            f"""SELECT name, vocabulary, ground_truth, returned_ids, hit_ranks, category
                FROM benchmark_row_logs
                WHERE {' AND '.join(clauses)}
                LIMIT ?""",
            params,
        )
        rows = await cursor.fetchall()
        return [dict(row) for row in rows]

    async def recover_stale_benchmark_runs(self) -> int:
        cursor = await self._conn.execute(
            """UPDATE benchmark_runs
               SET status = 'interrupted',
                   error_message = 'Run interrupted by server restart. Please re-run.',
                   updated_at = ?
               WHERE status IN ('pending', 'processing')""",
            (time.time(),),
        )
        await self._conn.commit()
        count = cursor.rowcount
        if count:
            logger.info("Recovered %d stale benchmark run(s) on startup", count)
        return count

    @staticmethod
    def _benchmark_row_to_dict(row: aiosqlite.Row, *, include_heavy: bool) -> dict[str, Any]:
        d: dict[str, Any] = dict(row)
        d["order_asserted"] = bool(d.get("order_asserted"))
        for field in ("config", "vocabularies", "input_names", "corpus_metrics"):
            if field in d:
                d[field] = json.loads(d[field]) if d.get(field) else None
        return d

    # ------------------------------------------------------------------
    # Harmonize runs (ownership of harmonization jobs)
    # ------------------------------------------------------------------

    async def insert_harmonize_run(
        self,
        *,
        job_id: str,
        user_id: str,
        kind: str,
        labels: list[str],
        entity: str,
        upload_id: str,
        created_at: str,
    ) -> None:
        await self._conn.execute(
            """INSERT INTO harmonize_runs
               (job_id, user_id, kind, labels, entity, upload_id, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (job_id, user_id, kind, json.dumps(labels), entity, upload_id, created_at),
        )
        await self._conn.commit()

    async def get_harmonize_run(self, job_id: str) -> dict[str, Any] | None:
        cursor = await self._conn.execute(
            "SELECT * FROM harmonize_runs WHERE job_id = ?", (job_id,)
        )
        row = await cursor.fetchone()
        return self._harmonize_row_to_dict(row) if row is not None else None

    async def list_harmonize_runs(self, user_id: str) -> list[dict[str, Any]]:
        """The user's runs, newest first."""
        cursor = await self._conn.execute(
            """SELECT * FROM harmonize_runs
               WHERE user_id = ?
               ORDER BY created_at DESC, rowid DESC""",
            (user_id,),
        )
        rows = await cursor.fetchall()
        return [self._harmonize_row_to_dict(row) for row in rows]

    @staticmethod
    def _harmonize_row_to_dict(row: aiosqlite.Row) -> dict[str, Any]:
        d: dict[str, Any] = dict(row)
        d["labels"] = json.loads(d["labels"])
        return d

    # ------------------------------------------------------------------
    # Harmonize flags (organizer overrides of biomapper's suggestions)
    # ------------------------------------------------------------------

    async def list_harmonize_flags(self, job_id: str, user_id: str) -> dict[str, bool]:
        """``{item_ref: flagged}`` for every override the user stored on the run."""
        cursor = await self._conn.execute(
            "SELECT item_ref, flagged FROM harmonize_flags WHERE job_id = ? AND user_id = ?",
            (job_id, user_id),
        )
        return {row[0]: bool(row[1]) for row in await cursor.fetchall()}

    async def write_harmonize_flags(
        self, job_id: str, user_id: str, *, upsert: dict[str, bool], delete: list[str],
    ) -> None:
        """Store the ``upsert`` overrides and drop the ``delete`` ones, then commit once.

        Like the rest of this class there is no rollback: the connection is shared, and a
        rollback would also discard another coroutine's uncommitted statements.
        """
        if upsert:
            await self._conn.executemany(
                """INSERT INTO harmonize_flags (job_id, user_id, item_ref, flagged)
                   VALUES (?, ?, ?, ?)
                   ON CONFLICT (job_id, user_id, item_ref)
                   DO UPDATE SET flagged = excluded.flagged""",
                [(job_id, user_id, ref, int(flag)) for ref, flag in upsert.items()],
            )
        if delete:
            await self._conn.executemany(
                "DELETE FROM harmonize_flags WHERE job_id = ? AND user_id = ? AND item_ref = ?",
                [(job_id, user_id, ref) for ref in delete],
            )
        await self._conn.commit()

    async def reset_harmonize_flags(
        self, job_id: str, user_id: str, refs: list[str] | None = None,
    ) -> None:
        """Drop the user's overrides on the run: all of them, or those for ``refs``."""
        if refs is None:
            await self._conn.execute(
                "DELETE FROM harmonize_flags WHERE job_id = ? AND user_id = ?", (job_id, user_id))
            await self._conn.commit()
        else:
            await self.write_harmonize_flags(job_id, user_id, upsert={}, delete=refs)

    # ------------------------------------------------------------------
    # Review assistant: suggestion authorship and the researcher's decisions
    # ------------------------------------------------------------------

    async def insert_assistant_suggestion(
        self, *, suggestion_id: str, job_id: str, user_id: str, item_ref: str, provider: str,
        model: str, assistant_run_id: str, created_at: str,
    ) -> None:
        await self._conn.execute(
            """INSERT OR REPLACE INTO assistant_suggestions
               (suggestion_id, job_id, user_id, item_ref, provider, model, assistant_run_id,
                created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            (suggestion_id, job_id, user_id, item_ref, provider, model, assistant_run_id,
             created_at),
        )
        await self._conn.commit()

    async def list_assistant_suggestions(self, job_id: str) -> dict[str, dict[str, Any]]:
        """``{suggestion_id: authorship}`` for every suggestion the assistant made on the run."""
        cursor = await self._conn.execute(
            "SELECT * FROM assistant_suggestions WHERE job_id = ?", (job_id,))
        return {row["suggestion_id"]: dict(row) for row in await cursor.fetchall()}

    async def list_review_decisions(self, job_id: str, user_id: str) -> dict[str, dict[str, Any]]:
        cursor = await self._conn.execute(
            "SELECT * FROM review_decisions WHERE job_id = ? AND user_id = ?", (job_id, user_id))
        out = {}
        for row in await cursor.fetchall():
            d = dict(row)
            if d["matches_suggestion"] is not None:
                d["matches_suggestion"] = bool(d["matches_suggestion"])
            out[d["item_ref"]] = d
        return out

    async def write_review_decisions(
        self, job_id: str, user_id: str, *, upsert: list[dict[str, Any]], delete: list[str],
    ) -> None:
        """Store ``upsert`` decisions (dicts with the table's columns) and drop ``delete`` refs."""
        if upsert:
            await self._conn.executemany(
                """INSERT INTO review_decisions
                   (job_id, user_id, item_ref, status, answer, suggestion_id,
                    matches_suggestion, note, decided_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT (job_id, user_id, item_ref) DO UPDATE SET
                     status = excluded.status, answer = excluded.answer,
                     suggestion_id = excluded.suggestion_id,
                     matches_suggestion = excluded.matches_suggestion,
                     note = excluded.note, decided_at = excluded.decided_at""",
                [(job_id, user_id, d["item_ref"], d["status"], d.get("answer"),
                  d.get("suggestion_id"),
                  None if d.get("matches_suggestion") is None else int(d["matches_suggestion"]),
                  d.get("note") or "", d["decided_at"]) for d in upsert],
            )
        if delete:
            await self._conn.executemany(
                "DELETE FROM review_decisions WHERE job_id = ? AND user_id = ? AND item_ref = ?",
                [(job_id, user_id, ref) for ref in delete],
            )
        await self._conn.commit()

    # ------------------------------------------------------------------
    # Helpers
    # ------------------------------------------------------------------

    @staticmethod
    def _row_to_dict(row: aiosqlite.Row, *, include_results: bool) -> dict[str, Any]:
        d: dict[str, Any] = dict(row)
        if include_results:
            if d.get("results"):
                d["results"] = json.loads(d["results"])
            else:
                d["results"] = []
            if d.get("config"):
                d["config"] = json.loads(d["config"])
            else:
                d["config"] = None
        return d


database = Database()
