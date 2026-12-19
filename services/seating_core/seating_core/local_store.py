"""Durable SQLite persistence for the local FastAPI demo server."""
from __future__ import annotations

from datetime import datetime, timezone
import json
from pathlib import Path
import sqlite3
from typing import Any, Dict, List, Optional

from .generated_models import RsvpChange, SeatingPlan, SeatingProblem


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


class LocalStateStore:
    """Persists local event state, pending proposals, and approved plan versions in SQLite."""

    def __init__(self, db_path: Path | str) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), timeout=10.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA synchronous=NORMAL;")
        return conn

    def _init_schema(self) -> None:
        with self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS app_state (
                    key TEXT PRIMARY KEY,
                    value_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS plan_versions (
                    version_number INTEGER PRIMARY KEY,
                    plan_id TEXT NOT NULL,
                    source TEXT NOT NULL,
                    status TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    plan_json TEXT NOT NULL
                );
                """
            )

    def has_state(self) -> bool:
        with self._connect() as conn:
            row = conn.execute("SELECT 1 FROM app_state WHERE key = 'problem'").fetchone()
            return row is not None

    def save_snapshot(
        self,
        *,
        problem: SeatingProblem,
        active_plan: Optional[SeatingPlan],
        versions: List[SeatingPlan],
        pending_repair: Optional[SeatingPlan],
        pending_changes: List[RsvpChange],
        pending_diagnosis: Optional[Dict[str, Any]],
        run_stage: str,
        run_status: str,
        profile_scores: Dict[str, Any],
        active_disruptions: Optional[List[Dict[str, Any]]] = None,
        baseline_table_overrides: Optional[Dict[str, Dict[str, Any]]] = None,
    ) -> None:
        now = _utc_now_iso()
        kv_entries = {
            "problem": problem.model_dump_json(),
            "active_plan": active_plan.model_dump_json() if active_plan else "null",
            "pending_repair": pending_repair.model_dump_json() if pending_repair else "null",
            "pending_changes": json.dumps([c.model_dump() for c in pending_changes]),
            "pending_diagnosis": json.dumps(pending_diagnosis),
            "run_meta": json.dumps(
                {
                    "run_stage": run_stage,
                    "run_status": run_status,
                    "profile_scores": profile_scores,
                    "active_disruptions": active_disruptions or [],
                    "baseline_table_overrides": baseline_table_overrides or {},
                }
            ),
        }
        with self._connect() as conn:
            for key, value_json in kv_entries.items():
                conn.execute(
                    """
                    INSERT INTO app_state (key, value_json, updated_at)
                    VALUES (?, ?, ?)
                    ON CONFLICT(key) DO UPDATE SET
                        value_json = excluded.value_json,
                        updated_at = excluded.updated_at
                    """,
                    (key, value_json, now),
                )
            conn.execute("DELETE FROM plan_versions")
            for plan in versions:
                conn.execute(
                    """
                    INSERT INTO plan_versions (version_number, plan_id, source, status, created_at, plan_json)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (
                        plan.versionNumber,
                        plan.planId,
                        plan.source,
                        plan.status,
                        now,
                        plan.model_dump_json(),
                    ),
                )

    def load_snapshot(self) -> Optional[Dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute("SELECT key, value_json FROM app_state").fetchall()
            if not rows:
                return None
            kv = {str(r["key"]): str(r["value_json"]) for r in rows}
            if "problem" not in kv:
                return None
            ver_rows = conn.execute(
                "SELECT plan_json FROM plan_versions ORDER BY version_number ASC"
            ).fetchall()

        problem = SeatingProblem.model_validate_json(kv["problem"])
        active_raw = kv.get("active_plan", "null")
        active_plan = SeatingPlan.model_validate_json(active_raw) if active_raw != "null" else None
        pending_rep_raw = kv.get("pending_repair", "null")
        pending_repair = (
            SeatingPlan.model_validate_json(pending_rep_raw)
            if pending_rep_raw != "null"
            else None
        )
        pending_changes_raw = json.loads(kv.get("pending_changes", "[]"))
        pending_changes = [RsvpChange.model_validate(item) for item in pending_changes_raw]
        pending_diagnosis = json.loads(kv.get("pending_diagnosis", "null"))
        run_meta = json.loads(kv.get("run_meta", "{}"))
        versions = [SeatingPlan.model_validate_json(str(r["plan_json"])) for r in ver_rows]

        return {
            "problem": problem,
            "active_plan": active_plan,
            "versions": versions,
            "pending_repair": pending_repair,
            "pending_changes": pending_changes,
            "pending_diagnosis": pending_diagnosis,
            "run_stage": run_meta.get("run_stage", "IDLE"),
            "run_status": run_meta.get("run_status", "IDLE"),
            "profile_scores": run_meta.get("profile_scores", {}),
            "active_disruptions": run_meta.get("active_disruptions", []),
            "baseline_table_overrides": run_meta.get("baseline_table_overrides", {}),
        }
