from __future__ import annotations

from collections import defaultdict
import time
from typing import Dict, List, Optional, Set, Tuple
import uuid

from .domain import build_solver_units, normalize_problem_guests
from .engines import CpSatEngine, _table_refs
from .explainer import explain_all_guests
from .generated_models import (
    Assignment,
    Guest,
    MoveEntry,
    Party,
    RepairDiff,
    RsvpChange,
    SeatingPlan,
    SeatingProblem,
    TableDerived,
)
from .geometry import compute_table_hop_distances, derive_tables
from .seat_allocator import SeatAllocator
from .validator import compute_score_breakdown, validate_plan


def apply_rsvp_change(problem: SeatingProblem, change: RsvpChange) -> SeatingProblem:
    prob = problem.model_copy(deep=True)

    if change.changeType == "ADD_PARTY":
        if not change.newParty or not change.newGuests:
            raise ValueError("ADD_PARTY requires newParty and newGuests")
        party_obj = Party(**change.newParty)
        if not any(p.id == party_obj.id for p in prob.parties):
            prob.parties.append(party_obj)
        existing_ids = {g.id for g in prob.guests}
        for raw_g in change.newGuests:
            g = Guest(**raw_g)
            if g.id not in existing_ids:
                prob.guests.append(g)
                existing_ids.add(g.id)
        return normalize_problem_guests(prob)

    if change.changeType == "CANCEL_PARTY":
        if not change.partyId:
            raise ValueError("CANCEL_PARTY requires partyId")
        removed_ids = {g.id for g in prob.guests if g.partyId == change.partyId}
        prob.guests = [g for g in prob.guests if g.partyId != change.partyId]
        prob.parties = [p for p in prob.parties if p.id != change.partyId]
        prob.rules.keepApart = [
            r for r in (prob.rules.keepApart or [])
            if r.guestA not in removed_ids and r.guestB not in removed_ids
        ]
        prob.rules.pins = [p for p in (prob.rules.pins or []) if p.guestId not in removed_ids]
        return normalize_problem_guests(prob)

    if change.changeType == "CHANGE_HEADCOUNT":
        if not change.partyId or change.deltaHeadcount is None:
            raise ValueError("CHANGE_HEADCOUNT requires partyId and deltaHeadcount")
        delta = int(change.deltaHeadcount)
        if delta > 0:
            template = next((g for g in prob.guests if g.partyId == change.partyId), None)
            base_age = template.age if template else 32
            for k in range(delta):
                prob.guests.append(
                    Guest(
                        id=f"{change.partyId}_extra_{uuid.uuid4().hex[:5]}",
                        partyId=change.partyId,
                        name=f"Added Guest ({change.partyId} #{k + 1})",
                        age=base_age,
                        meal=template.meal if template else "VEG",
                    )
                )
        elif delta < 0:
            to_drop = abs(delta)
            kept: List[Guest] = []
            party_members = [g for g in prob.guests if g.partyId == change.partyId]
            drop_ids = {
                g.id
                for g in reversed(party_members)
                if not g.pinnedTable
            }
            chosen_drop: Set[str] = set()
            for g in reversed(party_members):
                if len(chosen_drop) >= to_drop:
                    break
                if g.id in drop_ids:
                    chosen_drop.add(g.id)
            for g in prob.guests:
                if g.id not in chosen_drop:
                    kept.append(g)
            prob.guests = kept
        return normalize_problem_guests(prob)

    if change.changeType == "ADD_WHEELCHAIR":
        target = next(
            (
                g for g in prob.guests
                if (change.guestId and g.id == change.guestId)
                or (not change.guestId and change.partyId and g.partyId == change.partyId and not g.wheelchair)
            ),
            None,
        )
        if not target:
            raise ValueError("ADD_WHEELCHAIR could not find matching guest")
        target.wheelchair = True
        return normalize_problem_guests(prob)

    if change.changeType == "ADD_ELDER":
        target = next(
            (
                g for g in prob.guests
                if (change.guestId and g.id == change.guestId)
                or (not change.guestId and change.partyId and g.partyId == change.partyId)
            ),
            None,
        )
        if not target:
            raise ValueError("ADD_ELDER could not find matching guest")
        target.age = max(target.age, 75)
        target.coldSensitive = True
        return normalize_problem_guests(prob)

    raise ValueError(f"Unsupported changeType: {change.changeType}")


def compute_repair_diff(
    problem_after: SeatingProblem,
    base_plan: SeatingPlan,
    new_assignments: Dict[str, Assignment],
    level_used: str,
) -> RepairDiff:
    guest_map = {g.id: g for g in problem_after.guests}
    moves: List[MoveEntry] = []
    unchanged = 0
    added = 0
    moved_count = 0
    removed = 0
    moved_parties: Set[str] = set()

    for gid, g in guest_map.items():
        old_a = base_plan.assignments.get(gid)
        new_a = new_assignments.get(gid)
        if old_a is None and new_a is not None:
            added += 1
            moves.append(
                MoveEntry(
                    guestId=gid,
                    guestName=g.name,
                    partyId=g.partyId,
                    fromTableId=None,
                    fromSeatIndex=None,
                    toTableId=new_a.tableId,
                    toSeatIndex=new_a.seatIndex,
                    reason=f"Newly added guest placed at {new_a.tableId} ({level_used})",
                )
            )
        elif old_a is not None and new_a is not None:
            if old_a.tableId != new_a.tableId:
                moved_count += 1
                moves.append(
                    MoveEntry(
                        guestId=gid,
                        guestName=g.name,
                        partyId=g.partyId,
                        fromTableId=old_a.tableId,
                        fromSeatIndex=old_a.seatIndex,
                        toTableId=new_a.tableId,
                        toSeatIndex=new_a.seatIndex,
                        reason=f"Relocated from {old_a.tableId} to {new_a.tableId} via {level_used}",
                    )
                )
                moved_parties.add(g.partyId)
            else:
                unchanged += 1

    # Also note cancelled guests removed from base_plan
    for gid, old_a in base_plan.assignments.items():
        if gid not in guest_map:
            removed += 1
            moves.append(
                MoveEntry(
                    guestId=gid,
                    guestName=gid,
                    partyId="",
                    fromTableId=old_a.tableId,
                    fromSeatIndex=old_a.seatIndex,
                    toTableId=None,
                    toSeatIndex=None,
                    reason="Cancelled / removed from seating chart",
                )
            )

    return RepairDiff(
        levelUsed=level_used,  # type: ignore[arg-type]
        addedGuestCount=added,
        movedGuestCount=moved_count,
        removedGuestCount=removed,
        movedPartyCount=len(moved_parties),
        unchangedGuestCount=unchanged,
        moves=moves,
    )


def _affected_parties(problem_after: SeatingProblem, change_set: List[RsvpChange], base_plan: SeatingPlan) -> Set[str]:
    affected: Set[str] = set()
    guest_map = {g.id: g for g in problem_after.guests}
    for ch in change_set:
        if ch.partyId:
            affected.add(ch.partyId)
        if ch.newParty and "id" in ch.newParty:
            affected.add(str(ch.newParty["id"]))
        if ch.guestId and ch.guestId in guest_map:
            affected.add(guest_map[ch.guestId].partyId)
    return affected


def _try_fast_l0_insert(
    updated: SeatingProblem,
    tables: List[TableDerived],
    hops: Dict[Tuple[str, str], int],
    base_plan: SeatingPlan,
    affected_pids: Set[str],
    change_set: List[RsvpChange],
    next_ver: int,
) -> Optional[SeatingPlan]:
    """Sub-second L0 insertion: keeps all existing guests at their exact tables and seats new/changed guests into free capacity."""
    t0 = time.perf_counter()
    if any(c.changeType in ("ADD_WHEELCHAIR", "ADD_ELDER") for c in change_set):
        # First check if existing table still passes validator with zero moves
        kept = {
            g.id: base_plan.assignments[g.id]
            for g in updated.guests
            if g.id in base_plan.assignments
        }
        cand = SeatingPlan(
            planId=f"plan-{uuid.uuid4().hex[:8]}",
            versionNumber=next_ver,
            parentVersion=base_plan.versionNumber,
            source="REPAIR",
            engine="CpSatEngine",
            weightProfile=updated.weightProfile or "balanced",
            status="FEASIBLE",
            wallTimeSeconds=0.01,
            assignments=kept,
            derivedTables=_table_refs(tables),
            scoreBreakdown=compute_score_breakdown(updated, tables, kept, hops),
            violations=[],
            explanations={},
        )
        if not [v for v in validate_plan(updated, cand, tables, hops) if v.severity == "HARD"]:
            diff = compute_repair_diff(updated, base_plan, kept, "L0")
            return cand.model_copy(
                update={
                    "wallTimeSeconds": round(time.perf_counter() - t0, 3),
                    "explanations": explain_all_guests(updated, cand, tables),
                    "diff": diff.model_dump(),
                }
            )
        return None

    units, _, _ = build_solver_units(updated, tables)
    table_map = {t.id: t for t in tables}
    warmth_floor = updated.warmthFloor if updated.warmthFloor is not None else 6.0
    max_walk = updated.maxWalkMeters if updated.maxWalkMeters is not None else 16.0

    guest_table_map: Dict[str, str] = {}
    used_eq: Dict[str, int] = defaultdict(int)
    used_wc: Dict[str, int] = defaultdict(int)
    unseated_units = []

    for u in units:
        existing_tids = {
            base_plan.assignments[gid].tableId
            for gid in u.guest_ids
            if gid in base_plan.assignments
        }
        if len(existing_tids) == 1 and u.party_id not in affected_pids:
            tid = next(iter(existing_tids))
            used_eq[tid] += u.seat_equivalents
            used_wc[tid] += u.wheelchair_count
            for gid in u.guest_ids:
                guest_table_map[gid] = tid
        elif len(existing_tids) == 1 and all(gid in base_plan.assignments for gid in u.guest_ids):
            tid = next(iter(existing_tids))
            used_eq[tid] += u.seat_equivalents
            used_wc[tid] += u.wheelchair_count
            for gid in u.guest_ids:
                guest_table_map[gid] = tid
        elif len(existing_tids) == 1 and u.party_id in affected_pids:
            # Headcount increased in existing party: keep existing members anchored if table fits
            tid = next(iter(existing_tids))
            t = table_map.get(tid)
            if t and not t.closed and used_eq[tid] + u.seat_equivalents <= t.capacity:
                used_eq[tid] += u.seat_equivalents
                used_wc[tid] += u.wheelchair_count
                for gid in u.guest_ids:
                    guest_table_map[gid] = tid
            else:
                return None
        else:
            unseated_units.append(u)

    # Place unseated units into open tables with sufficient free seats
    for u in unseated_units:
        cands = []
        for t in tables:
            if t.closed:
                continue
            if u.pinned_tables and t.id not in u.pinned_tables:
                continue
            if used_eq[t.id] + u.seat_equivalents > t.capacity:
                continue
            if u.wheelchair_count > 0 and (not t.accessible or t.draughtRisk or used_wc[t.id] + u.wheelchair_count > t.wheelchairSlots):
                continue
            if u.has_cold_sensitive and (t.draughtRisk or t.warmth < warmth_floor):
                continue
            if u.has_mobility_walk_limit and (not t.accessible or t.distEntrance > max_walk or t.distRestroom > max_walk):
                continue
            cands.append(t)
        if not cands:
            return None
        chosen = max(cands, key=lambda tb: (u.need_score * tb.warmth, tb.capacity - used_eq[tb.id]))
        used_eq[chosen.id] += u.seat_equivalents
        used_wc[chosen.id] += u.wheelchair_count
        for gid in u.guest_ids:
            guest_table_map[gid] = chosen.id

    assignments = SeatAllocator().allocate(tables, updated.guests, guest_table_map, updated.rules)
    cand = SeatingPlan(
        planId=f"plan-{uuid.uuid4().hex[:8]}",
        versionNumber=next_ver,
        parentVersion=base_plan.versionNumber,
        source="REPAIR",
        engine="CpSatEngine",
        weightProfile=updated.weightProfile or "balanced",
        status="FEASIBLE",
        wallTimeSeconds=round(time.perf_counter() - t0, 3),
        assignments=assignments,
        derivedTables=_table_refs(tables),
        scoreBreakdown=compute_score_breakdown(updated, tables, assignments, hops),
        violations=[],
        explanations={},
    )
    violations = validate_plan(updated, cand, derived_tables=tables, hop_distances=hops)
    if [v for v in violations if v.severity == "HARD"]:
        return None
    diff = compute_repair_diff(updated, base_plan, assignments, "L0")
    return cand.model_copy(
        update={
            "violations": violations,
            "explanations": explain_all_guests(updated, cand, derived_tables=tables),
            "diff": diff.model_dump(),
        }
    )


def repair(
    problem: SeatingProblem,
    base_plan: SeatingPlan,
    change_set: List[RsvpChange],
    level: Optional[str] = None,
    move_budget_parties: int = 6,
) -> SeatingPlan:
    """
    Late-RSVP Repair Ladder:
      L0: Direct insertion into free seats, 0 moves of existing guests
      L1: Free affected table(s) + k=2 same-tier neighbors
      L2: Free warm zone / movable parties within move_budget_parties, never moving pinned or coldSensitive parties
      L3: Full re-solve with heavy S9 stability penalty
    """
    updated = problem
    for ch in change_set:
        updated = apply_rsvp_change(updated, ch)
    updated = normalize_problem_guests(updated)
    tables = derive_tables(updated)
    hops = compute_table_hop_distances(tables)
    table_map = {t.id: t for t in tables}

    affected_pids = _affected_parties(updated, change_set, base_plan)
    engine = CpSatEngine()

    levels_to_try = [level] if level else ["L0", "L1", "L2", "L3"]
    last_plan: Optional[SeatingPlan] = None
    next_ver = base_plan.versionNumber + 1

    # Helper to identify which existing guests stay fixed at a level
    for lvl in levels_to_try:
        fixed_guests: Dict[str, str] = {}
        allowed_tables: Optional[Set[str]] = None
        budget_parties: Optional[int] = None
        time_lim = 12.0

        if lvl == "L0":
            fast_l0 = _try_fast_l0_insert(
                updated=updated,
                tables=tables,
                hops=hops,
                base_plan=base_plan,
                affected_pids=affected_pids,
                change_set=change_set,
                next_ver=next_ver,
            )
            if fast_l0 is not None:
                return fast_l0
            if level == "L0":
                return CpSatEngine().solve(
                    problem=updated,
                    base_assignments=base_plan.assignments,
                    fixed_guests={g.id: base_plan.assignments[g.id].tableId for g in updated.guests if g.id in base_plan.assignments and g.partyId not in affected_pids},
                    time_budget_s=2.0,
                    version_number=next_ver,
                    source="REPAIR",
                )
            continue

        elif lvl == "L1":
            time_lim = 10.0
            budget_parties = 1
            affected_tables = {
                base_plan.assignments[g.id].tableId
                for g in updated.guests
                if g.partyId in affected_pids and g.id in base_plan.assignments
            }
            target_tiers = {table_map[tid].tier for tid in affected_tables if tid in table_map}
            if not target_tiers:
                has_cold_aff = any(g.coldSensitive for g in updated.guests if g.partyId in affected_pids)
                target_tiers = {"A", "B"} if has_cold_aff else {"B", "C"}

            # Rank open tables by free seats + fewest existing parties so L1 minimizes displaced parties
            used_eq_base: Dict[str, int] = defaultdict(int)
            parties_at_table: Dict[str, Set[str]] = defaultdict(set)
            for g in updated.guests:
                a = base_plan.assignments.get(g.id)
                if a:
                    used_eq_base[a.tableId] += 2 if g.wheelchair else 1
                    parties_at_table[a.tableId].add(g.partyId)

            if affected_tables:
                anchor = next(iter(affected_tables))
                neighbor_cands = [
                    t.id
                    for t in sorted(
                        [tb for tb in tables if not tb.closed and tb.id not in affected_tables],
                        key=lambda x: (
                            0 if x.tier in target_tiers else 1,
                            hops.get((x.id, anchor), 99),
                            len(parties_at_table.get(x.id, set())),
                            -(x.capacity - used_eq_base.get(x.id, 0)),
                        ),
                    )
                ]
                freed_tables = affected_tables | set(neighbor_cands[:3])
            else:
                # Brand-new large party: pick warm tables with most free seats + adjacent neighbors
                warm_cands = sorted(
                    [tb for tb in tables if not tb.closed and tb.tier in target_tiers],
                    key=lambda x: (
                        -(x.capacity - used_eq_base.get(x.id, 0)),
                        len(parties_at_table.get(x.id, set())),
                        -x.warmth,
                    ),
                )
                anchor_t = warm_cands[0]
                adj_cands = [
                    tb.id
                    for tb in sorted(
                        [t for t in tables if not t.closed and t.id != anchor_t.id and hops.get((t.id, anchor_t.id), 99) <= 2],
                        key=lambda x: (
                            0 if hops.get((x.id, anchor_t.id), 99) == 1 else 1,
                            0 if x.tier in target_tiers else 1,
                            -(x.capacity - used_eq_base.get(x.id, 0)),
                            len(parties_at_table.get(x.id, set())),
                        ),
                    )
                ]
                freed_tables = {anchor_t.id} | set(adj_cands[:4])

            for g in updated.guests:
                if g.id in base_plan.assignments and g.partyId not in affected_pids:
                    tid = base_plan.assignments[g.id].tableId
                    if tid not in freed_tables:
                        fixed_guests[g.id] = tid

        elif lvl == "L2":
            time_lim = 20.0
            budget_parties = move_budget_parties
            # NEVER move pinned or coldSensitive parties
            cold_or_pinned_pids = {
                g.partyId for g in updated.guests if g.coldSensitive or g.pinnedTable
            }
            for g in updated.guests:
                if g.id in base_plan.assignments and g.partyId not in affected_pids and g.partyId in cold_or_pinned_pids:
                    fixed_guests[g.id] = base_plan.assignments[g.id].tableId

        elif lvl == "L3":
            time_lim = 30.0
            for g in updated.guests:
                if g.pinnedTable:
                    fixed_guests[g.id] = g.pinnedTable

        cand = engine.solve(
            problem=updated,
            base_assignments=base_plan.assignments,
            fixed_guests=fixed_guests if fixed_guests else None,
            allowed_tables=allowed_tables,
            max_moved_parties=budget_parties,
            time_budget_s=time_lim,
            version_number=next_ver,
            source="REPAIR",
        )
        hard_v = [v for v in cand.violations if v.severity == "HARD"]
        diff = compute_repair_diff(updated, base_plan, cand.assignments, lvl)
        cand = cand.model_copy(
            update={
                "parentVersion": base_plan.versionNumber,
                "diff": diff.model_dump(),
            }
        )
        last_plan = cand
        if cand.status in ("OPTIMAL", "FEASIBLE") and len(hard_v) == 0:
            return cand

    assert last_plan is not None
    return last_plan


def _table_type(t: TableDerived) -> str:
    if t.accessible:
        return "accessible"
    if t.draughtRisk:
        return "draught"
    if t.tier == "A":
        return "warm"
    return "normal"


def _try_fast_l0_closure(
    updated: SeatingProblem,
    tables: List[TableDerived],
    hops: Dict[Tuple[str, str], int],
    base_plan: SeatingPlan,
    displaced_pids: Set[str],
    next_ver: int,
    t_total: float,
) -> Optional[SeatingPlan]:
    """Sub-second displaced-only L0 closure: keep all non-displaced guests fixed and re-seat displaced units into free seats."""
    units, _, _ = build_solver_units(updated, tables)
    guest_by_id = {g.id: g for g in updated.guests}
    must_together_gids = {
        gid for mst in (updated.rules.mustSitTogether or []) for gid in mst.guestIds
    }
    displaced_units = [u for u in units if u.party_id in displaced_pids]
    if any(gid in must_together_gids for u in displaced_units for gid in u.guest_ids):
        return None

    warmth_floor = updated.warmthFloor if updated.warmthFloor is not None else 6.0
    max_walk = updated.maxWalkMeters if updated.maxWalkMeters is not None else 16.0
    table_map = {t.id: t for t in tables}

    guest_table_map: Dict[str, str] = {}
    used_eq: Dict[str, int] = defaultdict(int)
    used_wc: Dict[str, int] = defaultdict(int)

    for u in units:
        if u.party_id in displaced_pids:
            continue
        existing_tids = {
            base_plan.assignments[gid].tableId
            for gid in u.guest_ids
            if gid in base_plan.assignments
        }
        if len(existing_tids) != 1:
            return None
        tid = next(iter(existing_tids))
        tb = table_map.get(tid)
        if not tb or tb.closed:
            return None
        used_eq[tid] += u.seat_equivalents
        used_wc[tid] += u.wheelchair_count
        for gid in u.guest_ids:
            guest_table_map[gid] = tid

    # Place most-constrained displaced units first.
    displaced_units.sort(
        key=lambda u: (
            -u.wheelchair_count,
            -int(u.has_cold_sensitive),
            -int(u.has_mobility_walk_limit),
            -u.seat_equivalents,
            -u.need_score,
            u.unit_id,
        )
    )
    ka_rules = updated.rules.keepApart or []
    for u in displaced_units:
        u_gids = set(u.guest_ids)
        u_prefers_warm = any(guest_by_id[gid].prefersWarm for gid in u.guest_ids if gid in guest_by_id)
        cands = []
        for t in tables:
            if t.closed:
                continue
            if u.pinned_tables and t.id not in u.pinned_tables:
                continue
            if used_eq[t.id] + u.seat_equivalents > t.capacity:
                continue
            if u.wheelchair_count > 0 and (
                not t.accessible or t.draughtRisk or used_wc[t.id] + u.wheelchair_count > t.wheelchairSlots
            ):
                continue
            if u.has_cold_sensitive and (t.draughtRisk or t.warmth < warmth_floor):
                continue
            if u.has_mobility_walk_limit and (
                not t.accessible or t.distEntrance > max_walk or t.distRestroom > max_walk
            ):
                continue
            ka_blocked = False
            for r in ka_rules:
                min_d = r.minTableDistance if r.minTableDistance is not None else 2
                if r.guestA in u_gids and r.guestB in guest_table_map:
                    if hops.get((t.id, guest_table_map[r.guestB]), 99) < min_d:
                        ka_blocked = True
                        break
                elif r.guestB in u_gids and r.guestA in guest_table_map:
                    if hops.get((t.id, guest_table_map[r.guestA]), 99) < min_d:
                        ka_blocked = True
                        break
            if ka_blocked:
                continue
            cands.append(t)
        if not cands:
            return None
        chosen = max(
            cands,
            key=lambda tb: (
                1 if (u_prefers_warm and not tb.draughtRisk and tb.tier == "A") else 0,
                u.need_score * tb.warmth,
                tb.capacity - used_eq[tb.id],
                tb.id,
            ),
        )
        used_eq[chosen.id] += u.seat_equivalents
        used_wc[chosen.id] += u.wheelchair_count
        for gid in u.guest_ids:
            guest_table_map[gid] = chosen.id

    assignments = SeatAllocator().allocate(tables, updated.guests, guest_table_map, updated.rules)
    cand = SeatingPlan(
        planId=f"plan-{uuid.uuid4().hex[:8]}",
        versionNumber=next_ver,
        parentVersion=base_plan.versionNumber,
        source="REPAIR",
        engine="CpSatEngine",
        weightProfile=updated.weightProfile or "balanced",
        status="FEASIBLE",
        wallTimeSeconds=round(time.perf_counter() - t_total, 3),
        assignments=assignments,
        derivedTables=_table_refs(tables),
        scoreBreakdown=compute_score_breakdown(updated, tables, assignments, hops),
        violations=[],
        explanations={},
    )
    violations = validate_plan(updated, cand, derived_tables=tables, hop_distances=hops)
    if [v for v in violations if v.severity == "HARD"]:
        return None
    diff = compute_repair_diff(updated, base_plan, assignments, "L0")
    return cand.model_copy(
        update={
            "wallTimeSeconds": round(time.perf_counter() - t_total, 3),
            "violations": violations,
            "explanations": explain_all_guests(updated, cand, derived_tables=tables),
            "diff": diff.model_dump(),
        }
    )


def repair_table_closure(
    problem: SeatingProblem,
    base_plan: SeatingPlan,
) -> SeatingPlan:
    """
    Local-first repair when one or more tables are closed on an existing plan:
      1. L0 (displaced-only): fix every guest not in a displaced family to their current table.
      2. L1 (adjacent): also unfix guests at tables adjacent to the closed table(s).
      3. L2 (same-type): also unfix guests at all open tables of the same type as the closed table(s).
      4. L3 (all-tables stability): unfix all non-pinned guests while minimizing existing guests moved.
      5. L3 (full-solve fallback): only if step 4 returns UNKNOWN, run full solve without stability lock.
    """
    t_total = time.perf_counter()
    updated = normalize_problem_guests(problem)
    tables = derive_tables(updated)
    hops = compute_table_hop_distances(tables)
    table_map = {t.id: t for t in tables}
    closed_ids = {t.id for t in tables if t.closed}

    displaced_gids = {
        g.id
        for g in updated.guests
        if (g.id not in base_plan.assignments)
        or (base_plan.assignments[g.id].tableId in closed_ids)
    }
    displaced_pids = {g.partyId for g in updated.guests if g.id in displaced_gids}
    next_ver = base_plan.versionNumber + 1

    if not displaced_gids:
        kept = {
            g.id: base_plan.assignments[g.id]
            for g in updated.guests
            if g.id in base_plan.assignments
        }
        diff = compute_repair_diff(updated, base_plan, kept, "L0")
        cand = base_plan.model_copy(
            update={
                "versionNumber": next_ver,
                "parentVersion": base_plan.versionNumber,
                "source": "REPAIR",
                "status": "FEASIBLE",
                "wallTimeSeconds": round(time.perf_counter() - t_total, 3),
                "diff": diff.model_dump(),
            }
        )
        violations = validate_plan(updated, cand, derived_tables=tables, hop_distances=hops)
        if not [v for v in violations if v.severity == "HARD"]:
            return cand.model_copy(
                update={
                    "violations": violations,
                    "explanations": explain_all_guests(updated, cand, derived_tables=tables),
                }
            )

    fast_l0 = _try_fast_l0_closure(
        updated=updated,
        tables=tables,
        hops=hops,
        base_plan=base_plan,
        displaced_pids=displaced_pids,
        next_ver=next_ver,
        t_total=t_total,
    )
    if fast_l0 is not None:
        return fast_l0

    adj_tables = {
        adj_id
        for cid in closed_ids
        if cid in table_map
        for adj_id in table_map[cid].adjacentTableIds
        if adj_id in table_map and not table_map[adj_id].closed
    }
    closed_types = {_table_type(table_map[cid]) for cid in closed_ids if cid in table_map}
    same_type_tables = {
        t.id for t in tables if not t.closed and _table_type(t) in closed_types
    }

    steps: List[Tuple[str, Set[str], float, bool]] = [
        ("L0", set(), 2.0, True),
        ("L1", adj_tables, 4.0, True),
        ("L2", adj_tables | same_type_tables, 6.0, True),
        ("L3", {t.id for t in tables if not t.closed}, 12.0, True),
        ("L3", {t.id for t in tables if not t.closed}, 30.0, False),
    ]

    engine = CpSatEngine()
    last_plan: Optional[SeatingPlan] = None
    all_open_ids = {t.id for t in tables if not t.closed}

    for lvl, free_tables, time_lim, use_stability in steps:
        if free_tables == all_open_ids:
            fixed_guests: Optional[Dict[str, str]] = None
        else:
            fixed_guests = {
                g.id: base_plan.assignments[g.id].tableId
                for g in updated.guests
                if g.id in base_plan.assignments
                and g.partyId not in displaced_pids
                and base_plan.assignments[g.id].tableId not in free_tables
            }

        cand = engine.solve(
            problem=updated,
            base_assignments=base_plan.assignments if use_stability else None,
            fixed_guests=fixed_guests if fixed_guests else None,
            time_budget_s=time_lim,
            version_number=next_ver,
            source="REPAIR",
        )
        hard_v = [v for v in cand.violations if v.severity == "HARD"]
        diff = compute_repair_diff(updated, base_plan, cand.assignments, lvl)
        cand = cand.model_copy(
            update={
                "parentVersion": base_plan.versionNumber,
                "wallTimeSeconds": round(time.perf_counter() - t_total, 3),
                "diff": diff.model_dump(),
            }
        )
        last_plan = cand

        if cand.status in ("OPTIMAL", "FEASIBLE") and not hard_v:
            indep_hard = [
                v
                for v in validate_plan(updated, cand, derived_tables=tables, hop_distances=hops)
                if v.severity == "HARD"
            ]
            if not indep_hard:
                return cand
        # If all tables are free (no restricted neighborhood) and CP-SAT proved INFEASIBLE,
        # no wider step can succeed; return the proven infeasibility explanation immediately.
        if cand.status == "INFEASIBLE" and free_tables == all_open_ids:
            return cand

    assert last_plan is not None
    return last_plan


def repair_violations(
    problem: SeatingProblem,
    base_plan: SeatingPlan,
) -> SeatingPlan:
    """
    Minimal-move repair after a live venue physics change (e.g., heater outage or open baraat door).
    Only parties currently experiencing a hard violation (plus unseated guests) are initially unfixed,
    escalating L0 -> L1 -> L2 -> L3 with independent validate_plan() gating.
    """
    t_total = time.perf_counter()
    updated = normalize_problem_guests(problem)
    tables = derive_tables(updated)
    hops = compute_table_hop_distances(tables)
    table_map = {t.id: t for t in tables}
    next_ver = base_plan.versionNumber + 1

    current_violations = validate_plan(updated, base_plan, derived_tables=tables, hop_distances=hops)
    hard_now = [v for v in current_violations if v.severity == "HARD"]
    if not hard_now:
        kept = {
            g.id: base_plan.assignments[g.id]
            for g in updated.guests
            if g.id in base_plan.assignments
        }
        diff = compute_repair_diff(updated, base_plan, kept, "L0")
        return base_plan.model_copy(
            update={
                "versionNumber": next_ver,
                "parentVersion": base_plan.versionNumber,
                "source": "REPAIR",
                "status": "FEASIBLE",
                "wallTimeSeconds": round(time.perf_counter() - t_total, 3),
                "violations": current_violations,
                "explanations": explain_all_guests(updated, base_plan, derived_tables=tables),
                "diff": diff.model_dump(),
            }
        )

    guest_by_id = {g.id: g for g in updated.guests}
    impacted_tids: Set[str] = set()
    displaced_pids: Set[str] = set()
    for v in hard_now:
        for tid in v.tableIds or []:
            impacted_tids.add(tid)
        for gid in v.guestIds or []:
            if gid in guest_by_id:
                displaced_pids.add(guest_by_id[gid].partyId)
    for g in updated.guests:
        a = base_plan.assignments.get(g.id)
        if a is None or a.tableId in impacted_tids:
            if a is None:
                displaced_pids.add(g.partyId)

    # Also treat any cold-sensitive or wheelchair guest currently on a violating table as displaced.
    for g in updated.guests:
        a = base_plan.assignments.get(g.id)
        if a and a.tableId in impacted_tids and (g.coldSensitive or g.wheelchair):
            displaced_pids.add(g.partyId)

    fast_l0 = _try_fast_l0_closure(
        updated=updated,
        tables=tables,
        hops=hops,
        base_plan=base_plan,
        displaced_pids=displaced_pids,
        next_ver=next_ver,
        t_total=t_total,
    )
    if fast_l0 is not None:
        return fast_l0

    adj_tables = {
        adj_id
        for tid in impacted_tids
        if tid in table_map
        for adj_id in table_map[tid].adjacentTableIds
        if adj_id in table_map and not table_map[adj_id].closed
    }
    safe_warm_tables = {
        t.id for t in tables if not t.closed and not t.draughtRisk and t.warmth >= (updated.warmthFloor or 6.0)
    }
    all_open_ids = {t.id for t in tables if not t.closed}

    steps: List[Tuple[str, Set[str], float, bool]] = [
        ("L0", set(), 3.0, True),
        ("L1", impacted_tids | adj_tables, 6.0, True),
        ("L2", impacted_tids | adj_tables | safe_warm_tables, 12.0, True),
        ("L3", all_open_ids, 18.0, True),
        ("L3", all_open_ids, 30.0, False),
    ]
    engine = CpSatEngine()
    last_plan: Optional[SeatingPlan] = None
    for lvl, free_tables, time_lim, use_stability in steps:
        if free_tables == all_open_ids:
            fixed_guests: Optional[Dict[str, str]] = None
        else:
            fixed_guests = {
                g.id: base_plan.assignments[g.id].tableId
                for g in updated.guests
                if g.id in base_plan.assignments
                and g.partyId not in displaced_pids
                and base_plan.assignments[g.id].tableId not in free_tables
            }
        cand = engine.solve(
            problem=updated,
            base_assignments=base_plan.assignments if use_stability else None,
            fixed_guests=fixed_guests if fixed_guests else None,
            time_budget_s=time_lim,
            version_number=next_ver,
            source="REPAIR",
        )
        hard_v = [v for v in cand.violations if v.severity == "HARD"]
        diff = compute_repair_diff(updated, base_plan, cand.assignments, lvl)
        cand = cand.model_copy(
            update={
                "parentVersion": base_plan.versionNumber,
                "wallTimeSeconds": round(time.perf_counter() - t_total, 3),
                "diff": diff.model_dump(),
            }
        )
        last_plan = cand
        if cand.status in ("OPTIMAL", "FEASIBLE") and not hard_v:
            indep_hard = [
                v
                for v in validate_plan(updated, cand, derived_tables=tables, hop_distances=hops)
                if v.severity == "HARD"
            ]
            if not indep_hard:
                return cand
        if cand.status == "INFEASIBLE" and free_tables == all_open_ids:
            return cand

    assert last_plan is not None
    return last_plan
