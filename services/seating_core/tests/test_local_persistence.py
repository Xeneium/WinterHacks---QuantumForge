from __future__ import annotations

from pathlib import Path
import sys

from fastapi import HTTPException
import pytest

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from seating_core import api_server
from seating_core.generated_models import RsvpChange, Venue


def test_sqlite_persistence_survives_state_reload_and_t3_closure(tmp_path: Path, monkeypatch) -> None:
    db_file = tmp_path / "shaadi_test.db"
    isolated = api_server.StateHolder(db_path=db_file)
    monkeypatch.setattr(api_server, "STATE", isolated)

    health = api_server.health()
    assert health["persistence"] == "sqlite"
    assert health["tables"] == 56

    # 1. Create event & solve Winter Hall baseline -> persisted as v1
    api_server.create_or_update_event(
        api_server.CreateEventReq(eventName="SQLite Winter Test", useSeed=True, preset="winter56")
    )
    solved = api_server.run_solve(api_server.SolveReq())
    assert solved["activePlan"] is not None
    assert solved["activePlan"]["status"] in ("OPTIMAL", "FEASIBLE")
    assert len(solved["versions"]) == 1

    # 2. Close T03 via PUT /api/venue and repair via POST /api/solve -> persisted as v2
    venue_dict = solved["problem"]["venue"]
    for tbl in venue_dict["tables"]:
        if tbl["id"] == "T03":
            tbl["closed"] = True
    api_server.update_venue(Venue.model_validate(venue_dict))
    repaired = api_server.run_solve(api_server.SolveReq())
    assert repaired["activePlan"]["status"] in ("OPTIMAL", "FEASIBLE")
    assert repaired["activePlan"]["versionNumber"] == 2
    assert all(a["tableId"] != "T03" for a in repaired["activePlan"]["assignments"].values())
    assert not [v for v in repaired["activePlan"]["violations"] if v["severity"] == "HARD"]
    assert len(repaired["versions"]) == 2

    # 3. Submit a late RSVP proposal (pending state should also persist across restart)
    rsvp_change = RsvpChange(
        changeId="rsvp_persist_1",
        changeType="ADD_PARTY",
        newParty={"id": "P_PERSIST", "name": "Persist Family", "side": "both", "closeness": 1, "keepTogether": True, "maxSplit": 1},
        newGuests=[{"id": "G_PERSIST_1", "partyId": "P_PERSIST", "name": "Persist Guest 1", "age": 34}],
    )
    pending = api_server.submit_rsvp(rsvp_change)
    assert pending["pendingRepair"] is not None

    # 4. Simulate server restart with a brand-new StateHolder reading the same SQLite DB
    reloaded = api_server.StateHolder(db_path=db_file)
    assert reloaded.problem.eventName == "SQLite Winter Test"
    assert any(t.id == "T03" and t.closed for t in reloaded.problem.venue.tables)
    assert reloaded.active_plan is not None
    assert reloaded.active_plan.versionNumber == 2
    assert len(reloaded.versions) == 2
    assert reloaded.pending_repair is not None
    assert len(reloaded.pending_changes) == 1
    assert reloaded.pending_changes[0].changeId == "rsvp_persist_1"


def test_decide_rsvp_rejects_invalid_plan_before_persist(tmp_path: Path, monkeypatch) -> None:
    db_file = tmp_path / "shaadi_guard.db"
    isolated = api_server.StateHolder(db_path=db_file)
    monkeypatch.setattr(api_server, "STATE", isolated)

    api_server.create_or_update_event(
        api_server.CreateEventReq(eventName="Guard Test", useSeed=True, preset="winter56")
    )
    solved = api_server.run_solve(api_server.SolveReq())
    assert solved["activePlan"] is not None

    # Corrupt pending_repair assignments by placing every guest on T01 (violates H1 capacity).
    bad_plan = isolated.active_plan.model_copy(deep=True)
    bad_plan.violations = []
    for gid in bad_plan.assignments:
        bad_plan.assignments[gid].tableId = "T01"
        bad_plan.assignments[gid].seatIndex = 0
    isolated.pending_repair = bad_plan
    isolated.pending_changes = []

    with pytest.raises(HTTPException) as exc_info:
        api_server.decide_rsvp(api_server.DecideRepairReq(approved=True))
    assert exc_info.value.status_code == 400
    assert len(isolated.versions) == 1
