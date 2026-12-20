from __future__ import annotations

import json
import os
from pathlib import Path
import time
from typing import Any, Dict, List

from .demo_seed import build_winter_hall_problem
from .domain import normalize_problem_guests
from .engines import CpSatEngine, LocalSearchEngine, _build_suggestions
from .exporters import (
    export_caterer_csv,
    export_seating_pdf_bytes,
    export_table_cards_txt,
    export_usher_csv,
)
from .generated_models import RsvpChange, SeatingPlan, SeatingProblem
from .geometry import derive_tables
from .repair import apply_rsvp_change, repair, repair_table_closure, repair_violations
from .validator import validate_plan


def _read_json(bucket: str, key: str) -> Dict[str, Any]:
    local_dir = os.environ.get("LOCAL_S3_DIR")
    if local_dir:
        path = Path(local_dir) / bucket / key
        return json.loads(path.read_text(encoding="utf-8"))
    import boto3

    obj = boto3.client("s3").get_object(Bucket=bucket, Key=key)
    return json.loads(obj["Body"].read().decode("utf-8"))


def _write_json(bucket: str, key: str, data: Dict[str, Any]) -> Dict[str, str]:
    body = json.dumps(data)
    _write_bytes(bucket, key, body.encode("utf-8"), content_type="application/json")
    return {"s3Bucket": bucket, "s3Key": key}


def _write_bytes(bucket: str, key: str, data: bytes, content_type: str = "application/octet-stream") -> Dict[str, str]:
    local_dir = os.environ.get("LOCAL_S3_DIR")
    if local_dir:
        path = Path(local_dir) / bucket / key
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return {"s3Bucket": bucket, "s3Key": key}
    import boto3

    boto3.client("s3").put_object(
        Bucket=bucket,
        Key=key,
        Body=data,
        ContentType=content_type,
        ServerSideEncryption="AES256",
    )
    return {"s3Bucket": bucket, "s3Key": key}


def _emit_solver_emf(
    event_id: str,
    run_id: str,
    status: str,
    objective: float,
    wall_time_s: float,
    conflicts: int,
) -> None:
    """Emit structured CloudWatch EMF metrics without PII (IDs only, zero guest names)."""
    payload = {
        "_aws": {
            "Timestamp": int(time.time() * 1000),
            "CloudWatchMetrics": [
                {
                    "Namespace": "ShaadiSeatingSolver",
                    "Dimensions": [["EventId"]],
                    "Metrics": [
                        {"Name": "SolverObjective", "Unit": "None"},
                        {"Name": "SolverWallTimeSeconds", "Unit": "Seconds"},
                        {"Name": "SolverConflicts", "Unit": "Count"},
                    ],
                }
            ],
        },
        "EventId": event_id,
        "RunId": run_id,
        "SolverStatus": status,
        "SolverObjective": objective,
        "SolverWallTimeSeconds": wall_time_s,
        "SolverConflicts": conflicts,
    }
    print(json.dumps(payload))


def validate_event_handler(event: Dict[str, Any], _ctx: Any = None) -> Dict[str, Any]:
    bucket = event["s3Bucket"]
    raw = _read_json(bucket, event["rawProblemKey"])
    errors: List[str] = []
    try:
        problem = normalize_problem_guests(SeatingProblem(**raw))
    except Exception as exc:
        return {"valid": False, "errors": [f"Schema validation error: {exc}"]}

    tables = derive_tables(problem)
    open_cap = sum(t.capacity for t in tables if not t.closed)
    total_eq = sum(2 if g.wheelchair else 1 for g in problem.guests)
    if total_eq > open_cap:
        errors.append(f"Impossible capacity: {total_eq} seat-equivalents > {open_cap} open seats.")

    ka_by_pair = {(r.guestA, r.guestB) for r in (problem.rules.keepApart or [])}
    for a, b in ka_by_pair:
        if a == b:
            errors.append(f"Keep-apart cycle on guest ID {a}.")
    for mst in problem.rules.mustSitTogether or []:
        gset = set(mst.guestIds)
        for a, b in ka_by_pair:
            if a in gset and b in gset:
                errors.append(f"Cycle conflict: {a} and {b} appear in both keepApart and mustSitTogether.")

    return {"valid": len(errors) == 0, "errors": errors, "eventId": problem.eventId}


def build_problem_handler(event: Dict[str, Any], _ctx: Any = None) -> Dict[str, Any]:
    bucket = event["s3Bucket"]
    run_id = event["runId"]
    raw = _read_json(bucket, event["rawProblemKey"])
    problem = normalize_problem_guests(SeatingProblem(**raw))
    profiles = event.get("profiles") or ["comfort_first", "family_cohesion_first", "balanced"]
    closed = {t.id for t in problem.venue.tables if t.closed}
    if closed and raw.get("activeVersion"):
        base = SeatingPlan(**_read_json(bucket, f"runs/{problem.eventId}/latest/plan.json"))
        if any(a.tableId in closed for a in base.assignments.values()):
            profiles = ["closure"]
    dumped = problem.model_dump()
    out_key = f"runs/{problem.eventId}/{run_id}/problem.json"
    _write_json(bucket, out_key, dumped)
    # Keep latest problem pointer current for validatePlan & subsequent repair workflows
    _write_json(bucket, f"runs/{problem.eventId}/latest/problem.json", dumped)
    return {
        "s3Bucket": bucket,
        "problemKey": out_key,
        "eventId": problem.eventId,
        "runId": run_id,
        "profiles": profiles,
    }


def solve_strategy_handler(event: Dict[str, Any], _ctx: Any = None) -> Dict[str, Any]:
    bucket = event["s3Bucket"]
    problem_key = event["problemKey"]
    run_id = event["runId"]
    profile = event.get("profile", "balanced")

    raw = _read_json(bucket, problem_key)
    problem = SeatingProblem(**raw)
    if profile == "closure":
        base = SeatingPlan(**_read_json(bucket, f"runs/{problem.eventId}/latest/plan.json"))
        plan = repair_table_closure(problem, base)
    else:
        problem = problem.model_copy(update={"weightProfile": profile})
        plan = CpSatEngine().solve(problem, time_budget_s=min(15.0, float(event.get("timeBudgetSeconds", 15.0))))

    if profile != "closure" and plan.status == "UNKNOWN":
        plan = LocalSearchEngine().solve(problem)

    out_key = f"runs/{problem.eventId}/{run_id}/plan_{profile}.json"
    _write_json(bucket, out_key, plan.model_dump())

    hard_conflicts = len([v for v in plan.violations if v.severity == "HARD"])
    _emit_solver_emf(
        event_id=problem.eventId,
        run_id=run_id,
        status=plan.status,
        objective=plan.scoreBreakdown.softTotal,
        wall_time_s=plan.wallTimeSeconds,
        conflicts=hard_conflicts,
    )
    return {
        "profile": profile,
        "s3Bucket": bucket,
        "planKey": out_key,
        "status": plan.status,
        "feasible": plan.status in ("OPTIMAL", "FEASIBLE", "LOCAL_SEARCH") and hard_conflicts == 0,
        "hardNeedMargin": plan.scoreBreakdown.hardNeedMargin,
        "minNormalizedWarmth": plan.scoreBreakdown.minNormalizedWarmth,
        "softTotal": plan.scoreBreakdown.softTotal,
    }


def pick_best_handler(event: Dict[str, Any], _ctx: Any = None) -> Dict[str, Any]:
    bucket = event["s3Bucket"]
    problem_key = event["problemKey"]
    candidates = event["candidates"]

    problem = SeatingProblem(**_read_json(bucket, problem_key))
    tables = derive_tables(problem)
    valid_candidates: List[Dict[str, Any]] = []
    last_violations: List[Dict[str, Any]] = []

    for c in candidates:
        plan_dict = _read_json(bucket, c["planKey"])
        plan = SeatingPlan(**plan_dict)
        all_v = validate_plan(problem, plan, derived_tables=tables)
        hard_v = [v for v in all_v if v.severity == "HARD"]
        if hard_v or plan.status not in ("OPTIMAL", "FEASIBLE", "LOCAL_SEARCH"):
            last_violations = [v.model_dump() for v in all_v]
            continue
        valid_candidates.append(
            {
                "profile": c["profile"],
                "planKey": c["planKey"],
                "s3Bucket": bucket,
                "rankTuple": (
                    -plan.warmRequestsUnmet,
                    plan.scoreBreakdown.softTotal,
                ),
                "scoreBreakdown": plan.scoreBreakdown.model_dump(),
            }
        )

    if not valid_candidates:
        return {
            "feasible": False,
            "s3Bucket": bucket,
            "problemKey": problem_key,
            "violations": last_violations,
        }

    best = max(valid_candidates, key=lambda x: x["rankTuple"])
    return {
        "feasible": True,
        "s3Bucket": bucket,
        "winningProfile": best["profile"],
        "planKey": best["planKey"],
        "scoreBreakdown": best["scoreBreakdown"],
        "violations": [],
    }


def diagnose_infeasibility_handler(event: Dict[str, Any], _ctx: Any = None) -> Dict[str, Any]:
    bucket = event["s3Bucket"]
    problem_key = event["problemKey"]
    run_id = event["runId"]
    problem = normalize_problem_guests(SeatingProblem(**_read_json(bucket, problem_key)))
    tables = derive_tables(problem)

    diag_msg, suggs = _build_suggestions(problem, tables, ["capacity", "draught", "wheelchair"])
    diag_data = {
        "summary": diag_msg,
        "failedConstraintGroups": ["capacity", "draught"],
        "suggestions": [s.model_dump() for s in suggs],
    }
    diag_key = f"runs/{problem.eventId}/{run_id}/diagnosis.json"
    _write_json(bucket, diag_key, diag_data)
    return {"s3Bucket": bucket, "diagnosisKey": diag_key, "diagnosis": diag_data}


def apply_relaxations_handler(event: Dict[str, Any], _ctx: Any = None) -> Dict[str, Any]:
    bucket = event["s3Bucket"]
    problem_key = event["problemKey"]
    run_id = event["runId"]
    choice = event["relaxation"]

    problem = SeatingProblem(**_read_json(bucket, problem_key))
    kind = choice.get("kind", "")
    params = choice.get("params", {})

    if kind == "OPEN_CLOSED_TABLES":
        to_open = set(params.get("tableIds", []))
        problem.rules.closedTables = [t for t in (problem.rules.closedTables or []) if t not in to_open]
        for tb in problem.venue.tables:
            if tb.id in to_open:
                tb.closed = False
    elif kind == "CLOSE_DRAUGHT_SOURCES":
        fids = set(params.get("featureIds", []))
        for feat in problem.venue.features:
            if feat.id in fids or not fids:
                if feat.kind in ("door", "window", "tentFlap"):
                    feat.isOpen = False
    elif kind == "LOWER_WARMTH_FLOOR":
        problem.warmthFloor = float(params.get("newWarmthFloor", max(3.5, (problem.warmthFloor or 6.0) - 1.5)))
    elif kind == "INCREASE_WALK_METERS":
        problem.maxWalkMeters = float(params.get("newMaxWalkMeters", (problem.maxWalkMeters or 16.0) + 6.0))
    elif kind == "ADD_BACKUP_CAPACITY":
        extra = int(params.get("extraSeats", 30))
        idx = len(problem.venue.tables) + 1
        added = 0
        while added < extra:
            problem.venue.tables.append(
                problem.venue.tables[0].model_copy(
                    update={"id": f"T_ADD_{idx}", "name": f"Backup Table {idx}", "capacity": 10, "x": 15.0, "y": 14.0, "closed": False}
                )
            )
            added += 10
            idx += 1

    relaxed_key = f"runs/{problem.eventId}/{run_id}/problem_relaxed.json"
    _write_json(bucket, relaxed_key, problem.model_dump())
    return {"s3Bucket": bucket, "problemKey": relaxed_key}


def apply_rsvp_change_handler(event: Dict[str, Any], _ctx: Any = None) -> Dict[str, Any]:
    bucket = event["s3Bucket"]
    run_id = event["runId"]
    problem = SeatingProblem(**_read_json(bucket, event["problemKey"]))
    raw_changes = event["changes"]
    changes = [RsvpChange(**c) for c in (raw_changes if isinstance(raw_changes, list) else [raw_changes])]
    updated = problem
    for ch in changes:
        updated = apply_rsvp_change(updated, ch)
    out_key = f"runs/{problem.eventId}/{run_id}/problem_after_rsvp.json"
    _write_json(bucket, out_key, updated.model_dump())
    return {
        "s3Bucket": bucket,
        "problemKey": out_key,
        "problemAfterKey": out_key,
        "basePlanKey": event["basePlanKey"],
        "changes": [c.model_dump() for c in changes],
        "levelIndex": 0,
    }


def repair_step_handler(event: Dict[str, Any], _ctx: Any = None) -> Dict[str, Any]:
    levels = ["L0", "L1", "L2", "L3"]
    idx = int(event.get("levelIndex", 0))
    lvl = levels[min(idx, len(levels) - 1)]

    bucket = event["s3Bucket"]
    run_id = event["runId"]
    problem = SeatingProblem(**_read_json(bucket, event["preChangeProblemKey"]))
    base_plan = SeatingPlan(**_read_json(bucket, event["basePlanKey"]))
    changes = [RsvpChange(**c) for c in event["changes"]]

    updated_prob = problem
    for ch in changes:
        updated_prob = apply_rsvp_change(updated_prob, ch)
    problem_after_key = f"runs/{problem.eventId}/{run_id}/problem_after_rsvp.json"
    _write_json(bucket, problem_after_key, updated_prob.model_dump())

    cand = repair(problem, base_plan, changes, level=lvl)
    hard_v = [v for v in cand.violations if v.severity == "HARD"]
    valid = cand.status in ("OPTIMAL", "FEASIBLE", "LOCAL_SEARCH") and len(hard_v) == 0

    plan_key = f"runs/{problem.eventId}/{run_id}/repair_{lvl}.json"
    _write_json(bucket, plan_key, cand.model_dump())

    moved_parties = (cand.diff or {}).get("movedPartyCount", 0)
    _emit_solver_emf(
        event_id=problem.eventId,
        run_id=run_id,
        status=cand.status,
        objective=cand.scoreBreakdown.softTotal,
        wall_time_s=cand.wallTimeSeconds,
        conflicts=len(hard_v),
    )
    return {
        "s3Bucket": bucket,
        "planKey": plan_key,
        "problemKey": problem_after_key,
        "levelUsed": lvl,
        "nextLevelIndex": idx + 1,
        "hasMoreLevels": idx + 1 < len(levels),
        "valid": valid,
        "movedPartyCount": moved_parties,
        "approvalNeeded": moved_parties > int(event.get("approvalThreshold", 4)),
        "diff": cand.diff,
    }


def export_plan_handler(event: Dict[str, Any], _ctx: Any = None) -> Dict[str, Any]:
    """Generate PDF/CSV/TXT exports into private S3 exports/* prefix and return a 5-min presigned URL."""
    bucket = event["s3Bucket"]
    event_id = event["eventId"]
    export_type = str(event.get("exportType", "pdf")).lower()
    problem_key = event.get("problemKey") or f"runs/{event_id}/latest/problem.json"
    plan_key = event.get("planKey") or f"runs/{event_id}/latest/plan.json"

    problem = SeatingProblem(**_read_json(bucket, problem_key))
    plan = SeatingPlan(**_read_json(bucket, plan_key))
    derived = derive_tables(problem)

    if export_type == "caterer":
        body = export_caterer_csv(problem, derived, plan).encode("utf-8")
        filename = "caterer-sheet.csv"
        ctype = "text/csv"
    elif export_type == "usher":
        body = export_usher_csv(problem, plan).encode("utf-8")
        filename = "usher-sheet.csv"
        ctype = "text/csv"
    elif export_type == "cards":
        body = export_table_cards_txt(problem, derived, plan).encode("utf-8")
        filename = "table-cards.txt"
        ctype = "text/plain"
    elif export_type == "pdf":
        body = export_seating_pdf_bytes(problem, derived, plan)
        filename = "seating-chart.pdf"
        ctype = "application/pdf"
    else:
        raise ValueError(f"Unsupported exportType: {export_type}")

    ts = int(time.time())
    s3_key = f"exports/{event_id}/{ts}-{filename}"
    _write_bytes(bucket, s3_key, body, content_type=ctype)

    local_dir = os.environ.get("LOCAL_S3_DIR")
    if local_dir:
        url = f"file://{(Path(local_dir) / bucket / s3_key).as_posix()}"
    else:
        import boto3

        url = boto3.client("s3").generate_presigned_url(
            "get_object",
            Params={
                "Bucket": bucket,
                "Key": s3_key,
                "ResponseContentDisposition": f'attachment; filename="{filename}"',
            },
            ExpiresIn=300,
        )

    return {
        "s3Bucket": bucket,
        "s3Key": s3_key,
        "filename": filename,
        "url": url,
        "expiresInSeconds": 300,
    }


def seed_problem_handler(event: Dict[str, Any], _ctx: Any = None) -> Dict[str, Any]:
    """Build deterministic 56-table Winter Hall seed inside container Lambda and persist S3 baseline."""
    bucket = event["s3Bucket"]
    event_id = str(event.get("eventId") or "demo-winter-hall-56")
    event_name = str(event.get("eventName") or "Winter Hall · 400 guest demo")
    problem = build_winter_hall_problem(event_id=event_id, event_name=event_name)
    dumped = problem.model_dump()
    out_key = f"runs/{event_id}/latest/problem.json"
    plan = SeatingPlan.model_validate_json(Path(__file__).with_name("winter_baseline.json").read_bytes())
    if set(plan.assignments) != {g.id for g in problem.guests} or any(
        v.severity == "HARD" for v in validate_plan(problem, plan, derive_tables(problem))
    ):
        raise ValueError("Precomputed baseline does not match this venue and guest list")
    plan_key = f"runs/{event_id}/latest/plan.json"
    _write_json(bucket, out_key, dumped)
    _write_json(bucket, plan_key, plan.model_dump())
    return {"s3Bucket": bucket, "problemKey": out_key, "problem": dumped,
            "planKey": plan_key, "baseline": plan.model_dump()}


def repair_violations_handler(event: Dict[str, Any], _ctx: Any = None) -> Dict[str, Any]:
    """Rebalance constraint violations caused by live venue disruptions (minimal-move solver)."""
    bucket = event["s3Bucket"]
    event_id = event["eventId"]
    problem_key = event.get("problemKey") or f"runs/{event_id}/latest/problem.json"
    plan_key = event.get("planKey") or f"runs/{event_id}/latest/plan.json"

    problem = SeatingProblem(**_read_json(bucket, problem_key))
    base_plan = SeatingPlan(**_read_json(bucket, plan_key))
    cand = repair_violations(problem, base_plan)
    derived = derive_tables(problem)
    hard_v = [v for v in validate_plan(problem, cand, derived) if v.severity == "HARD"]
    feasible = cand.status in ("OPTIMAL", "FEASIBLE", "LOCAL_SEARCH") and len(hard_v) == 0

    out_key = f"runs/{event_id}/disruption/repair_plan.json"
    _write_json(bucket, out_key, cand.model_dump())
    _emit_solver_emf(
        event_id=event_id,
        run_id=f"disrupt-{int(time.time())}",
        status=cand.status,
        objective=cand.scoreBreakdown.softTotal,
        wall_time_s=cand.wallTimeSeconds,
        conflicts=len(hard_v),
    )
    return {
        "feasible": feasible,
        "s3Bucket": bucket,
        "planKey": out_key,
        "plan": cand.model_dump(),
        "violations": [v.model_dump() for v in hard_v],
    }
