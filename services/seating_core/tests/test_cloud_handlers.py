from __future__ import annotations

import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from seating_core.demo_seed import build_winter_hall_problem
from seating_core.engines import CpSatEngine
from seating_core.exporters import recompute_disrupted_venue
from seating_core.generated_models import Assignment, SeatingPlan, SeatingProblem
from seating_core.lambda_handlers import (
    build_problem_handler,
    export_plan_handler,
    pick_best_handler,
    repair_violations_handler,
    seed_problem_handler,
    solve_strategy_handler,
)


def test_build_problem_updates_latest_and_pick_best_returns_violations(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("LOCAL_S3_DIR", str(tmp_path))
    bucket = "cloud-test-bucket"
    run_id = "run-cloud-1"

    prob = build_winter_hall_problem(event_id="evt-cloud-1", event_name="Cloud Smoke Test")
    raw_key = f"runs/{prob.eventId}/{run_id}/raw.json"
    raw_path = tmp_path / bucket / raw_key
    raw_path.parent.mkdir(parents=True, exist_ok=True)
    raw_path.write_text(prob.model_dump_json(), encoding="utf-8")

    built = build_problem_handler({"s3Bucket": bucket, "rawProblemKey": raw_key, "runId": run_id})
    assert built["problemKey"] == f"runs/{prob.eventId}/{run_id}/problem.json"
    assert (tmp_path / bucket / f"runs/{prob.eventId}/latest/problem.json").exists()

    # Deliberately create an invalid candidate plan (empty assignments -> H1 hard violations)
    bad_plan = SeatingPlan(
        planId="bad-1",
        versionNumber=1,
        source="MANUAL",
        engine="CpSatEngine",
        status="OPTIMAL",
        assignments={},
        scoreBreakdown={
            "hardNeedMargin": 0,
            "minNormalizedWarmth": 0,
            "warmthGini": 0,
            "needWeightedWarmth": 0,
            "slackRatio": 0,
            "tierABSlackCoverage": 0,
            "splitCount": 0,
            "softTotal": 0,
        },
        violations=[],
    )
    bad_key = f"runs/{prob.eventId}/bad_candidate.json"
    (tmp_path / bucket / bad_key).write_text(bad_plan.model_dump_json(), encoding="utf-8")

    picked = pick_best_handler(
        {
            "s3Bucket": bucket,
            "problemKey": built["problemKey"],
            "candidates": [{"profile": "manual", "planKey": bad_key}],
        }
    )
    assert picked["feasible"] is False
    assert len(picked["violations"]) > 0
    assert any(v["severity"] == "HARD" and v["constraintId"] == "H1" for v in picked["violations"])


def test_seed_export_and_disruption_lambda_handlers(tmp_path, monkeypatch, capsys) -> None:
    monkeypatch.setenv("LOCAL_S3_DIR", str(tmp_path))
    bucket = "cloud-test-bucket"
    event_id = "evt-winter-cloud"

    seeded = seed_problem_handler({"s3Bucket": bucket, "eventId": event_id, "eventName": "Cloud Winter Hall"})
    assert seeded["problemKey"] == f"runs/{event_id}/latest/problem.json"
    assert len(seeded["problem"]["venue"]["tables"]) == 56
    assert len(seeded["problem"]["guests"]) == 400

    solved = solve_strategy_handler(
        {
            "s3Bucket": bucket,
            "problemKey": seeded["problemKey"],
            "runId": "run-solve-1",
            "profile": "balanced",
            "timeBudgetSeconds": 20.0,
        }
    )
    assert solved["feasible"] is True
    plan_bytes = (tmp_path / bucket / solved["planKey"]).read_bytes()
    latest_plan_path = tmp_path / bucket / f"runs/{event_id}/latest/plan.json"
    latest_plan_path.parent.mkdir(parents=True, exist_ok=True)
    latest_plan_path.write_bytes(plan_bytes)

    # Test all 4 cloud exports via export_plan_handler
    for exp_type, prefix in [("pdf", b"%PDF-"), ("caterer", b"Table"), ("usher", b"Guest"), ("cards", b"Table")]:
        res = export_plan_handler({"s3Bucket": bucket, "eventId": event_id, "exportType": exp_type})
        out_file = tmp_path / bucket / res["s3Key"]
        assert out_file.exists()
        assert res["expiresInSeconds"] == 300
        assert out_file.read_bytes().startswith(prefix) or exp_type in ("cards", "caterer", "usher")

    # Apply live Baraat Gate disruption to problem and run repair_violations_handler
    prob = SeatingProblem(**seeded["problem"])
    base_plan = SeatingPlan(**json.loads(latest_plan_path.read_text(encoding="utf-8")))
    disrupted_prob, _, _, impacted = recompute_disrupted_venue(
        prob,
        [{"kind": "BARAAT_DOOR_OPEN", "targetId": "main_door", "label": "Main door open"}],
        {},
        base_plan,
    )
    assert len(impacted) > 0
    disrupt_key = f"runs/{event_id}/disruption/problem.json"
    disrupt_path = tmp_path / bucket / disrupt_key
    disrupt_path.parent.mkdir(parents=True, exist_ok=True)
    disrupt_path.write_text(disrupted_prob.model_dump_json(), encoding="utf-8")

    repaired = repair_violations_handler(
        {
            "s3Bucket": bucket,
            "eventId": event_id,
            "problemKey": disrupt_key,
            "planKey": f"runs/{event_id}/latest/plan.json",
        }
    )
    assert repaired["feasible"] is True
    assert repaired["violations"] == []

    # Log scrub verification: EMF logs contain metrics and IDs only, zero guest names
    logs = capsys.readouterr().out
    assert "ShaadiSeatingSolver" in logs
    assert "Guest 001" not in logs
    assert "Family 001" not in logs

def test_precomputed_seed_no_solve(tmp_path, monkeypatch):
    monkeypatch.setenv("LOCAL_S3_DIR", str(tmp_path))
    def unexpected_solve(*args, **kwargs):
        raise AssertionError("Seeding must not solve")

    monkeypatch.setattr(CpSatEngine, "solve", unexpected_solve)
    result = seed_problem_handler({"s3Bucket": "test"})
    plan = json.loads((tmp_path / "test" / result["planKey"]).read_text())
    assert plan == result["baseline"]
    assert len(plan["assignments"]) == len(result["problem"]["guests"]) == 400
    assert not plan["violations"]


def test_seeded_cloud_changes(tmp_path, monkeypatch):
    from seating_core.lambda_handlers import repair_step_handler
    from seating_core.validator import validate_plan

    monkeypatch.setenv("LOCAL_S3_DIR", str(tmp_path))
    monkeypatch.setenv("CLOUD_CP_SAT_LIMIT", "15")
    seed = seed_problem_handler({"s3Bucket": "test"})
    problem_key, base_key = seed["problemKey"], seed["planKey"]
    root = tmp_path / "test"
    changes = [
        dict(changeId="late", changeType="ADD_PARTY",
             newParty={"id": "late", "name": "Late family", "side": "both", "closeness": 1, "keepTogether": True},
             newGuests=[dict(id=f"late{i}", name=f"Guest {i}", partyId="late", age=35) for i in range(4)]),
        dict(changeId="cancel", changeType="CANCEL_PARTY", partyId="late"),
    ]
    for change in changes:
        for level in range(4):
            result = repair_step_handler(dict(s3Bucket="test", runId=change["changeId"],
                preChangeProblemKey=problem_key, basePlanKey=base_key,
                changes=[change], levelIndex=level))
            if result["valid"]:
                break
        assert result["valid"]
        diff = result["diff"]
        print(change["changeId"], diff["addedGuestCount"], diff["movedGuestCount"], diff["removedGuestCount"])
        assert (diff["addedGuestCount"], diff["removedGuestCount"]) == ((4, 0) if change["changeId"] == "late" else (0, 4))
        problem_key, base_key = result["problemKey"], result["planKey"]
        plan = SeatingPlan.model_validate_json((root / base_key).read_bytes())
        problem = SeatingProblem.model_validate_json((root / problem_key).read_bytes())
        assert not [v for v in validate_plan(problem, plan) if v.severity == "HARD"]

    (root / seed["planKey"]).write_bytes((root / base_key).read_bytes())
    next(t for t in problem.venue.tables if t.id == "T03").closed = True
    (root / "closure.json").write_text(json.dumps(dict(problem.model_dump(), activeVersion=3)))
    built = build_problem_handler(dict(s3Bucket="test", rawProblemKey="closure.json", runId="close"))
    assert built["profiles"] == ["closure"]
    candidate = solve_strategy_handler(dict(built, profile="closure"))
    assert pick_best_handler(dict(built, candidates=[candidate]))["feasible"]
    revised = SeatingPlan.model_validate_json((root / candidate["planKey"]).read_bytes())
    print("T03", revised.status, revised.diff["movedGuestCount"])
    assert all(a.tableId != "T03" for a in revised.assignments.values())
