from pathlib import Path
import sys

import pytest

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts.winter_hall import ACCESSIBLE, DRAUGHT, WARM, build_winter_hall_problem
from seating_core.engines import CpSatEngine
from seating_core.generated_models import Assignment, RsvpChange
from seating_core.repair import apply_rsvp_change, compute_repair_diff, repair, repair_table_closure


@pytest.fixture(scope="module")
def baseline():
    problem = build_winter_hall_problem()
    plan = CpSatEngine().solve(problem)
    return problem, plan


def test_winter_hall_counts():
    problem = build_winter_hall_problem()
    tables = problem.venue.tables
    assert len(tables) == 56
    assert len(WARM) == 12 and len(DRAUGHT) == 8 and len(ACCESSIBLE) == 6
    assert len(tables) - len(WARM | DRAUGHT | ACCESSIBLE) == 30
    assert sum(t.capacity for t in tables) == 436
    assert len(problem.guests) == 400
    assert 110 <= len(problem.parties) <= 120
    assert sum(bool(g.wheelchair) for g in problem.guests) == 10
    assert sum(bool(g.coldSensitive) for g in problem.guests) == 40
    assert sum(bool(g.prefersWarm) for g in problem.guests) == 120


def test_winter_baseline_feasible(baseline):
    problem, plan = baseline
    assert plan.status in ("FEASIBLE", "OPTIMAL")
    assert len(plan.assignments) == len(problem.guests) == 400
    assert not [v for v in plan.violations if v.severity == "HARD"]
    assert plan.warmRequestsUnmet >= plan.warmRequestLowerBound


def test_late_four_counts_added_not_moved(baseline):
    problem, plan = baseline
    change = RsvpChange(
        changeId="late_four", changeType="ADD_PARTY",
        newParty={"id": "P_LATE4", "name": "Late family", "side": "both", "closeness": 1, "keepTogether": True, "maxSplit": 1},
        newGuests=[{"id": f"G_LATE_{i}", "partyId": "P_LATE4", "name": f"Late guest {i}", "age": 35} for i in range(4)],
    )
    # Check whether baseline happens to have a normal table with 4 free seats
    from collections import Counter
    occ = Counter(a.tableId for a in plan.assignments.values())
    has_4_free = any(
        (not t.closed) and t.id not in (WARM | DRAUGHT | ACCESSIBLE) and (t.capacity - occ[t.id] >= 4)
        for t in problem.venue.tables
    )
    revised = repair(problem, plan, [change])
    assert revised.status in ("FEASIBLE", "OPTIMAL")
    assert revised.diff["addedGuestCount"] == 4
    assert revised.diff["removedGuestCount"] == 0
    if has_4_free:
        assert revised.diff["movedGuestCount"] == 0
    else:
        assert revised.diff["movedGuestCount"] <= 4
        # Also verify deterministic (4, 0, 0) when a normal table explicitly has 4 free seats
        target_tid = next(t.id for t in problem.venue.tables if t.id not in (WARM | DRAUGHT | ACCESSIBLE) and not t.closed)
        removed_gids = {gid for gid, a in plan.assignments.items() if a.tableId == target_tid}
        p_free = problem.model_copy(deep=True)
        p_free.guests = [g for g in p_free.guests if g.id not in removed_gids]
        remaining_pids = {g.partyId for g in p_free.guests}
        p_free.parties = [p for p in p_free.parties if p.id in remaining_pids]
        plan_free = plan.model_copy(update={"assignments": {gid: a for gid, a in plan.assignments.items() if gid not in removed_gids}})
        revised_free = repair(p_free, plan_free, [change])
        assert revised_free.status in ("FEASIBLE", "OPTIMAL")
        assert (revised_free.diff["addedGuestCount"], revised_free.diff["movedGuestCount"], revised_free.diff["removedGuestCount"]) == (4, 0, 0)


def test_closing_occupied_table_moves_existing_guest(baseline):
    problem, plan = baseline
    party = next(p for p in problem.parties if len([g for g in problem.guests if g.partyId == p.id]) == 4 and not any(g.wheelchair for g in problem.guests if g.partyId == p.id))
    members = [g for g in problem.guests if g.partyId == party.id]
    small = problem.model_copy(deep=True)
    small.guests = members
    small.parties = [party]
    small.rules.keepApart = []
    small.rules.mustSitTogether = []
    small.venue.tables = [t.model_copy(update={"closed": t.id == "T01"}) for t in small.venue.tables if t.id in {"T01", "T02"}]
    old_assignments = {g.id: Assignment(tableId="T01", seatIndex=i) for i, g in enumerate(members)}
    old = plan.model_copy(update={"assignments": old_assignments})
    revised = CpSatEngine().solve(small, base_assignments=old_assignments, source="REPAIR")
    assert revised.status in ("FEASIBLE", "OPTIMAL")
    diff = compute_repair_diff(small, old, revised.assignments, "L3")
    assert diff.movedGuestCount > 0
    assert diff.addedGuestCount == diff.removedGuestCount == 0
    assert not [v for v in revised.violations if v.severity == "HARD"]


def test_cancelled_party_counts_removed_not_moved(baseline):
    problem, plan = baseline
    party = next(p for p in problem.parties if p.id not in {"P001", "P002"})
    change = RsvpChange(changeId="cancel", changeType="CANCEL_PARTY", partyId=party.id)
    updated = apply_rsvp_change(problem, change)
    remaining = {g.id for g in updated.guests}
    assignments = {gid: a for gid, a in plan.assignments.items() if gid in remaining}
    diff = compute_repair_diff(updated, plan, assignments, "L0")
    assert diff.addedGuestCount == diff.movedGuestCount == 0
    assert diff.removedGuestCount == sum(g.partyId == party.id for g in problem.guests)


def _with_closed_tables(problem, table_ids):
    closed_set = set(table_ids)
    p = problem.model_copy(deep=True)
    p.venue.tables = [
        t.model_copy(update={"closed": True if t.id in closed_set else t.closed})
        for t in p.venue.tables
    ]
    return p


def test_winter_baseline_reproducible_and_bounded(baseline):
    problem, plan = baseline
    plan2 = CpSatEngine().solve(problem)
    assert plan.status in ("FEASIBLE", "OPTIMAL")
    assert plan2.status in ("FEASIBLE", "OPTIMAL")
    assert plan2.warmRequestsUnmet == plan.warmRequestsUnmet
    assert plan2.warmRequestsBestBound == plan.warmRequestsBestBound
    assert len(plan2.assignments) == len(plan.assignments) == len(problem.guests)
    assert not [v for v in plan2.violations if v.severity == "HARD"]
    assert plan.warmRequestsBestBound is not None
    assert plan.warmRequestLowerBound <= plan.warmRequestsBestBound <= plan.warmRequestsUnmet


@pytest.mark.parametrize("closed_ids", [["T03"], ["T05"], ["T10"], ["T03", "T05"]])
def test_winter_table_closure_repair_scenarios(baseline, closed_ids):
    problem, plan = baseline
    closed_prob = _with_closed_tables(problem, closed_ids)
    displaced = sum(1 for a in plan.assignments.values() if a.tableId in set(closed_ids))
    revised = repair_table_closure(closed_prob, plan)
    assert revised.status in ("FEASIBLE", "OPTIMAL")
    assert not [v for v in revised.violations if v.severity == "HARD"]
    assert all(a.tableId not in set(closed_ids) for a in revised.assignments.values())
    assert revised.diff is not None
    assert revised.diff["addedGuestCount"] == 0
    assert revised.diff["removedGuestCount"] == 0
    assert revised.diff["movedGuestCount"] >= displaced


def test_close_all_accessible_tables_proved_infeasible(baseline):
    problem, plan = baseline
    acc_ids = [f"T{n:02d}" for n in sorted(ACCESSIBLE)]
    closed_prob = _with_closed_tables(problem, acc_ids)
    revised = repair_table_closure(closed_prob, plan)
    assert revised.status == "INFEASIBLE"
    assert revised.diagnosis is not None
    assert revised.diagnosis.get("summary")


def test_displaced_only_l0_table_closure_under_two_seconds(baseline):
    problem, plan = baseline
    # Remove one party at T10 so T10 has slack, then close another table whose party fits in T10
    p_at_t10 = next(
        p.id for p in problem.parties
        if all(plan.assignments[g.id].tableId == "T10" for g in problem.guests if g.partyId == p.id)
    )
    reduced_prob = apply_rsvp_change(problem, RsvpChange(changeId="drop_t10", changeType="CANCEL_PARTY", partyId=p_at_t10))
    reduced_gids = {g.id for g in reduced_prob.guests}
    reduced_plan = plan.model_copy(update={"assignments": {k: v for k, v in plan.assignments.items() if k in reduced_gids}})
    # Find a small non-cold, non-wheelchair party at another normal table and close that table if all its other parties fit
    # Even simpler: close a table where we also dropped its other party so only <=3 normal guests remain
    target_tid = "T11"
    t11_parties = list({g.partyId for g in reduced_prob.guests if reduced_plan.assignments[g.id].tableId == target_tid})
    for pid in t11_parties[1:]:
        reduced_prob = apply_rsvp_change(reduced_prob, RsvpChange(changeId=f"drop_{pid}", changeType="CANCEL_PARTY", partyId=pid))
    reduced_gids = {g.id for g in reduced_prob.guests}
    reduced_plan = reduced_plan.model_copy(update={"assignments": {k: v for k, v in reduced_plan.assignments.items() if k in reduced_gids}})
    closed_prob = _with_closed_tables(reduced_prob, [target_tid])
    displaced = sum(1 for a in reduced_plan.assignments.values() if a.tableId == target_tid)

    revised = repair_table_closure(closed_prob, reduced_plan)
    assert revised.status in ("FEASIBLE", "OPTIMAL")
    assert revised.wallTimeSeconds < 2.0
    assert revised.diff is not None
    assert revised.diff["levelUsed"] == "L0"
    assert revised.diff["movedGuestCount"] == displaced
    assert not [v for v in revised.violations if v.severity == "HARD"]
