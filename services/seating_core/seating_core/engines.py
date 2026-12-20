from __future__ import annotations

from abc import ABC, abstractmethod
from collections import defaultdict
import math
import os
import random
import time
from typing import Dict, List, Optional, Set, Tuple
import uuid

from ortools.sat.python import cp_model

from .domain import PartyUnit, build_solver_units, normalize_problem_guests
from .explainer import explain_all_guests
from .generated_models import (
    Assignment,
    Guest,
    InfeasibilityDiagnosis,
    RelaxationSuggestion,
    SeatingPlan,
    SeatingProblem,
    TableDerived,
    TableDerivedRef,
)
from .geometry import compute_table_hop_distances, derive_tables
from .seat_allocator import SeatAllocator
from .validator import compute_score_breakdown, validate_plan


PROFILE_WEIGHTS: Dict[str, Dict[str, int]] = {
    "comfort_first": {
        "warmth": 18,
        "stage": 6,
        "side": 4,
        "restroom": 14,
        "slack": 10,
        "split": 14,
    },
    "family_cohesion_first": {
        "warmth": 10,
        "stage": 8,
        "side": 14,
        "restroom": 8,
        "slack": 8,
        "split": 28,
    },
    "balanced": {
        "warmth": 14,
        "stage": 8,
        "side": 8,
        "restroom": 11,
        "slack": 12,
        "split": 18,
    },
}


class SolverEngine(ABC):
    @abstractmethod
    def solve(
        self,
        problem: SeatingProblem,
        base_assignments: Optional[Dict[str, Assignment]] = None,
        fixed_guests: Optional[Dict[str, str]] = None,
        allowed_tables: Optional[Set[str]] = None,
        max_moved_parties: Optional[int] = None,
        time_budget_s: Optional[float] = None,
        version_number: int = 1,
        source: str = "SOLVE",
    ) -> SeatingPlan:
        raise NotImplementedError


def _table_refs(tables: List[TableDerived]) -> List[TableDerivedRef]:
    return [
        TableDerivedRef(
            id=t.id,
            warmth=t.warmth,
            draughtRisk=t.draughtRisk,
            tier=t.tier,
            accessible=t.accessible,
        )
        for t in tables
    ]


def _build_suggestions(
    problem: SeatingProblem,
    tables: List[TableDerived],
    failed_groups: List[str],
) -> Tuple[str, List[RelaxationSuggestion]]:
    open_tables = [t for t in tables if not t.closed]
    closed_tables = [t for t in tables if t.closed]
    open_cap = sum(t.capacity for t in open_tables)
    total_eq = sum(2 if g.wheelchair else 1 for g in problem.guests)

    draught_free_tables = [t for t in open_tables if not t.draughtRisk and t.warmth >= (problem.warmthFloor or 6.0)]
    draught_free_acc = [t for t in draught_free_tables if t.accessible]

    cold_parties = len({g.partyId for g in problem.guests if g.coldSensitive})
    wc_needed = sum(1 for g in problem.guests if g.wheelchair)
    wc_slots = sum(t.wheelchairSlots for t in draught_free_acc)
    open_doors = [f for f in problem.venue.features if f.kind in ("door", "window", "tentFlap") and (f.isOpen if f.isOpen is not None else True)]

    parts: List[str] = []
    if total_eq > open_cap:
        parts.append(
            f"Need {total_eq} seat-equivalents across open tables, but only {open_cap} exist (shortfall of {total_eq - open_cap} seats)."
        )
    if cold_parties > len(draught_free_tables) or "draught" in failed_groups:
        parts.append(
            f"{cold_parties} parties require draught-free warm tables (>= {problem.warmthFloor or 6.0}), "
            f"while {len(draught_free_tables)} draught-free open tables exist."
        )
    if wc_needed > wc_slots or "wheelchair" in failed_groups:
        parts.append(
            f"{wc_needed} wheelchair users need draught-free accessible slots ({wc_slots} available)."
        )
    if not parts:
        parts.append(f"Constraints in groups {failed_groups} cannot be satisfied simultaneously.")

    suggestions: List[RelaxationSuggestion] = []
    if closed_tables:
        suggestions.append(
            RelaxationSuggestion(
                id="rel_open_tables",
                title=f"Re-open {len(closed_tables)} closed table(s)",
                description="Removes closed-table blocks to recover extra seating capacity.",
                kind="OPEN_CLOSED_TABLES",
                params={"tableIds": [t.id for t in closed_tables]},
            )
        )
    if open_doors:
        suggestions.append(
            RelaxationSuggestion(
                id="rel_close_draught",
                title="Close open tent flap / entrance doors",
                description="Eliminates draught exposure so perimeter tables become safe for cold-sensitive elders.",
                kind="CLOSE_DRAUGHT_SOURCES",
                params={"featureIds": [f.id for f in open_doors[:2]]},
            )
        )
    suggestions.append(
        RelaxationSuggestion(
            id="rel_warmth_floor",
            title="Lower elder warmth floor by 1.5 points",
            description="Allows cold-sensitive parties at mid-hall Tier B tables if heaters are relocated.",
            kind="LOWER_WARMTH_FLOOR",
            params={"newWarmthFloor": max(3.5, round((problem.warmthFloor or 6.0) - 1.5, 1))},
        )
    )
    if total_eq > open_cap:
        extra_needed = total_eq - open_cap + 12
        suggestions.append(
            RelaxationSuggestion(
                id="rel_add_tables",
                title=f"Add backup tables (+{extra_needed} seats)",
                description="Expands hall seating capacity to absorb additional guests.",
                kind="ADD_BACKUP_CAPACITY",
                params={"extraSeats": extra_needed},
            )
        )
    else:
        suggestions.append(
            RelaxationSuggestion(
                id="rel_relax_walk",
                title="Increase mobility walk radius by +6 m",
                description="Expands eligible tables for walker/low-mobility guests on step-free routes.",
                kind="INCREASE_WALK_METERS",
                params={"newMaxWalkMeters": (problem.maxWalkMeters or 16.0) + 6.0},
            )
        )

    return " ".join(parts), suggestions


class CpSatEngine(SolverEngine):
    """
    Staged lexicographic OR-Tools CP-SAT solver:
      Stage 0: Feasibility with assumption literals -> sufficient_assumptions_for_infeasibility
      Stage 1: Maximize safety margin for hard-need parties
      Stage 2: Maximize S2 warmth fairness (min normalized warmth across equal-need parties)
      Stage 3: Optimize remaining weighted soft terms (S1, S3-S9)
    """

    DEFAULT_SEED = 42
    DEFAULT_WORKERS = 4

    @classmethod
    def _configure_solver(
        cls,
        solver: cp_model.CpSolver,
        max_time_s: float,
        relative_gap_limit: Optional[float] = None,
    ) -> None:
        solver.parameters.max_time_in_seconds = max_time_s
        solver.parameters.num_search_workers = cls.DEFAULT_WORKERS
        solver.parameters.random_seed = cls.DEFAULT_SEED
        solver.parameters.interleave_search = True
        if relative_gap_limit is not None:
            solver.parameters.relative_gap_limit = relative_gap_limit

    def solve(
        self,
        problem: SeatingProblem,
        base_assignments: Optional[Dict[str, Assignment]] = None,
        fixed_guests: Optional[Dict[str, str]] = None,
        allowed_tables: Optional[Set[str]] = None,
        max_moved_parties: Optional[int] = None,
        time_budget_s: Optional[float] = None,
        version_number: int = 1,
        source: str = "SOLVE",
    ) -> SeatingPlan:
        t_start = time.perf_counter()
        prob = normalize_problem_guests(problem)
        tables = derive_tables(prob)
        hops = compute_table_hop_distances(tables)
        units, guest_to_unit, _ = build_solver_units(prob, tables)

        budget = min(30.0, float(os.getenv("CLOUD_CP_SAT_LIMIT", "30")), float(time_budget_s if time_budget_s is not None else (prob.timeBudgetSeconds or 30.0)))
        open_tables = [t for t in tables if not t.closed]
        table_idx = {t.id: idx for idx, t in enumerate(tables)}
        open_t_indices = [idx for idx, t in enumerate(tables) if not t.closed]
        unit_idx = {u.unit_id: i for i, u in enumerate(units)}
        party_units: Dict[str, List[int]] = defaultdict(list)
        for ui, u in enumerate(units):
            party_units[u.party_id].append(ui)
        guest_by_id = {g.id: g for g in prob.guests}
        has_warm_requests = any(g.prefersWarm for g in prob.guests)
        warm_indices = {i for i, t in enumerate(tables) if not t.closed and not t.draughtRisk and t.tier == "A"}
        warm_requests = sum(bool(g.prefersWarm) for g in prob.guests)
        mandatory_warm_nonrequests = sum(
            1 for g in prob.guests
            if not g.prefersWarm and g.pinnedTable in {tables[i].id for i in warm_indices}
        )
        warm_lower_bound = max(0, warm_requests - max(0, sum(tables[i].capacity for i in warm_indices) - mandatory_warm_nonrequests))
        required_equivalents = sum(2 if g.wheelchair else 1 for g in prob.guests)
        open_capacity = sum(t.capacity for t in tables if not t.closed)
        if required_equivalents > open_capacity:
            summary, suggestions = _build_suggestions(prob, tables, ["capacity"])
            return SeatingPlan(
                planId=f"plan-{uuid.uuid4().hex[:8]}", versionNumber=version_number,
                source=source, engine="CpSatEngine", weightProfile=prob.weightProfile or "balanced",
                status="INFEASIBLE", wallTimeSeconds=round(time.perf_counter() - t_start, 3),
                assignments={}, derivedTables=_table_refs(tables),
                scoreBreakdown=compute_score_breakdown(prob, tables, {}), violations=[],
                explanations={}, diagnosis=InfeasibilityDiagnosis(
                    summary=summary, failedConstraintGroups=["capacity"], suggestions=suggestions,
                ).model_dump(),
            )

        # Pin / fixed constraints per unit
        fixed_unit_table: Dict[int, str] = {}
        for ui, u in enumerate(units):
            if u.pinned_tables:
                fixed_unit_table[ui] = next(iter(u.pinned_tables))
            elif fixed_guests:
                fixed_tids = {fixed_guests[gid] for gid in u.guest_ids if gid in fixed_guests}
                if len(fixed_tids) == 1:
                    fixed_unit_table[ui] = next(iter(fixed_tids))

        warmth_floor = prob.warmthFloor if prob.warmthFloor is not None else 6.0
        max_walk = prob.maxWalkMeters if prob.maxWalkMeters is not None else 16.0

        # --- Stage 0: Feasibility with per-group assumption literals ---
        def build_base_model(with_assumptions: bool):
            m = cp_model.CpModel()
            x: Dict[Tuple[int, int], cp_model.IntVar] = {}
            for ui, u in enumerate(units):
                for ti, t in enumerate(tables):
                    if allowed_tables is not None and t.id not in allowed_tables and fixed_unit_table.get(ui) != t.id:
                        continue
                    x[(ui, ti)] = m.new_bool_var(f"x_{ui}_{ti}")

            assump_map: Dict[int, str] = {}
            lits: Dict[str, cp_model.IntVar] = {}

            def get_lit(group: str) -> Optional[cp_model.IntVar]:
                if not with_assumptions:
                    return None
                if group not in lits:
                    v = m.new_bool_var(f"assump_{group}")
                    lits[group] = v
                    assump_map[v.index] = group
                    m.add_assumption(v)
                return lits[group]

            def add_c(expr, group: str) -> None:
                lit = get_lit(group)
                if lit is not None:
                    m.add(expr).only_enforce_if(lit)
                else:
                    m.add(expr)

            # Exactly 1 table per unit
            for ui in range(len(units)):
                row = [x[(ui, ti)] for ti in range(len(tables)) if (ui, ti) in x]
                if not row:
                    return m, x, assump_map
                m.add(sum(row) == 1)

            # Closed tables & pins (H6)
            for ui, u in enumerate(units):
                if ui in fixed_unit_table:
                    target_tid = fixed_unit_table[ui]
                    ti = table_idx.get(target_tid)
                    if ti is not None and (ui, ti) in x:
                        add_c(x[(ui, ti)] == 1, "pins")
                    else:
                        # Force false under pins assumption
                        lit = get_lit("pins")
                        if lit is not None:
                            m.add(lit == 0)
                for ti, t in enumerate(tables):
                    if t.closed and (ui, ti) in x:
                        add_c(x[(ui, ti)] == 0, "closed_tables")

            # MustSitTogether (H6)
            for mst in prob.rules.mustSitTogether or []:
                uids = sorted({guest_to_unit[gid] for gid in mst.guestIds if gid in guest_to_unit})
                if len(uids) > 1:
                    u0 = unit_idx[uids[0]]
                    for uid in uids[1:]:
                        uk = unit_idx[uid]
                        for ti in range(len(tables)):
                            if (u0, ti) in x and (uk, ti) in x:
                                add_c(x[(u0, ti)] == x[(uk, ti)], "pins")

            # H1 Capacity + H5 Wheelchair slots
            for ti, t in enumerate(tables):
                col = [(units[ui].seat_equivalents, x[(ui, ti)]) for ui in range(len(units)) if (ui, ti) in x]
                if col:
                    add_c(sum(c * v for c, v in col) <= t.capacity, "capacity")
                wc_col = [(units[ui].wheelchair_count, x[(ui, ti)]) for ui in range(len(units)) if units[ui].wheelchair_count > 0 and (ui, ti) in x]
                if wc_col:
                    allowed_wc = t.wheelchairSlots if (t.accessible and not t.draughtRisk) else 0
                    add_c(sum(c * v for c, v in wc_col) <= allowed_wc, "wheelchair")

            # H4 Draught & H5 Walk limit
            for ui, u in enumerate(units):
                if ui in fixed_unit_table:
                    continue
                for ti, t in enumerate(tables):
                    if (ui, ti) not in x:
                        continue
                    if u.has_cold_sensitive and (t.draughtRisk or t.warmth < warmth_floor):
                        add_c(x[(ui, ti)] == 0, "draught")
                    if u.has_mobility_walk_limit and (
                        not t.accessible or t.distEntrance > max_walk or t.distRestroom > max_walk
                    ):
                        add_c(x[(ui, ti)] == 0, "walk_limit")

            # H3 Keep-apart via table-pair exclusion
            for ka in prob.rules.keepApart or []:
                if ka.guestA not in guest_to_unit or ka.guestB not in guest_to_unit:
                    continue
                ua = unit_idx[guest_to_unit[ka.guestA]]
                ub = unit_idx[guest_to_unit[ka.guestB]]
                min_d = ka.minTableDistance if ka.minTableDistance is not None else 2
                if ua == ub:
                    lit = get_lit("keep_apart")
                    if lit is not None:
                        m.add(lit == 0)
                    continue
                for t1_i, t1 in enumerate(tables):
                    va = x.get((ua, t1_i))
                    if va is None:
                        continue
                    too_close = [
                        x[(ub, t2_i)]
                        for t2_i, t2 in enumerate(tables)
                        if (ub, t2_i) in x and hops.get((t1.id, t2.id), 99) < min_d
                    ]
                    if too_close:
                        add_c(va + sum(too_close) <= 1, "keep_apart")

            # H2 Split party adjacency (when not forced apart by internal keepApart)
            ka_pairs = {(r.guestA, r.guestB) for r in (prob.rules.keepApart or [])} | {(r.guestB, r.guestA) for r in (prob.rules.keepApart or [])}
            for pid, u_indices in party_units.items():
                if len(u_indices) <= 1:
                    continue
                p_guests = [gid for ui in u_indices for gid in units[ui].guest_ids]
                has_internal_ka = any((a, b) in ka_pairs for a in p_guests for b in p_guests if a != b)
                if has_internal_ka:
                    continue
                anchor = u_indices[0]
                for other in u_indices[1:]:
                    for t1_i, t1 in enumerate(tables):
                        va = x.get((anchor, t1_i))
                        if va is None:
                            continue
                        adj_vars = [
                            x[(other, t2_i)]
                            for t2_i, t2 in enumerate(tables)
                            if (other, t2_i) in x and hops.get((t1.id, t2.id), 99) <= 1
                        ]
                        if adj_vars:
                            add_c(va <= sum(adj_vars), "split_adjacency")

            # Optional L2 move budget across non-fixed parties
            if max_moved_parties is not None and base_assignments:
                moved_party_vars: List[cp_model.IntVar] = []
                for pid, u_indices in party_units.items():
                    base_tids = {
                        base_assignments[gid].tableId
                        for ui in u_indices
                        for gid in units[ui].guest_ids
                        if gid in base_assignments
                    }
                    if not base_tids:
                        continue
                    ui0 = u_indices[0]
                    if ui0 in fixed_unit_table:
                        continue
                    base_tid = next(iter(base_tids))
                    bt_i = table_idx.get(base_tid)
                    if bt_i is not None and (ui0, bt_i) in x:
                        mv = m.new_bool_var(f"mv_{pid}")
                        m.add(mv >= 1 - x[(ui0, bt_i)])
                        moved_party_vars.append(mv)
                if moved_party_vars:
                    add_c(sum(moved_party_vars) <= max_moved_parties, "move_budget")

            return m, x, assump_map

        model0, x0, assump_map = build_base_model(with_assumptions=True)
        if base_assignments:
            for ui, u in enumerate(units):
                if ui in fixed_unit_table:
                    continue
                prev_tids = {base_assignments[gid].tableId for gid in u.guest_ids if gid in base_assignments}
                if len(prev_tids) == 1:
                    ti = table_idx.get(next(iter(prev_tids)))
                    if ti is not None and not tables[ti].closed and (ui, ti) in x0:
                        model0.add_hint(x0[(ui, ti)], 1)
        # Quick check if any unit has zero allowed tables
        empty_units = [u.unit_id for ui, u in enumerate(units) if not any((ui, ti) in x0 for ti in range(len(tables)))]
        if empty_units:
            msg, suggs = _build_suggestions(prob, tables, ["capacity", "draught"])
            return SeatingPlan(
                planId=f"plan-{uuid.uuid4().hex[:8]}",
                versionNumber=version_number,
                source=source,  # type: ignore[arg-type]
                engine="CpSatEngine",
                weightProfile=prob.weightProfile or "balanced",
                status="INFEASIBLE",
                wallTimeSeconds=round(time.perf_counter() - t_start, 3),
                assignments={},
                derivedTables=_table_refs(tables),
                scoreBreakdown=compute_score_breakdown(prob, tables, {}),
                violations=[],
                explanations={},
                diagnosis=InfeasibilityDiagnosis(
                    summary=msg,
                    failedConstraintGroups=["capacity", "draught"],
                    suggestions=suggs,
                ).model_dump(),
            )

        solver0 = cp_model.CpSolver()
        self._configure_solver(solver0, max(3.0, budget * 0.5))
        st0 = solver0.solve(model0)

        if st0 not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            if st0 != cp_model.INFEASIBLE:
                return SeatingPlan(
                    planId=f"plan-{uuid.uuid4().hex[:8]}", versionNumber=version_number,
                    source=source, engine="CpSatEngine", weightProfile=prob.weightProfile or "balanced",
                    status="UNKNOWN", wallTimeSeconds=round(time.perf_counter() - t_start, 3),
                    assignments={}, derivedTables=_table_refs(tables),
                    scoreBreakdown=compute_score_breakdown(prob, tables, {}), violations=[],
                    explanations={}, diagnosis={"summary": "Feasibility was not established within the time limit; this is not a proof of infeasibility.", "failedConstraintGroups": [], "suggestions": []},
                )
            suff = solver0.sufficient_assumptions_for_infeasibility() if st0 == cp_model.INFEASIBLE else []
            failed_groups = sorted({assump_map[idx] for idx in suff if idx in assump_map}) or ["capacity"]
            msg, suggs = _build_suggestions(prob, tables, failed_groups)
            return SeatingPlan(
                planId=f"plan-{uuid.uuid4().hex[:8]}",
                versionNumber=version_number,
                source=source,  # type: ignore[arg-type]
                engine="CpSatEngine",
                weightProfile=prob.weightProfile or "balanced",
                status="INFEASIBLE",
                wallTimeSeconds=round(time.perf_counter() - t_start, 3),
                assignments={},
                derivedTables=_table_refs(tables),
                scoreBreakdown=compute_score_breakdown(prob, tables, {}),
                violations=[],
                explanations={},
                diagnosis=InfeasibilityDiagnosis(
                    summary=msg,
                    failedConstraintGroups=failed_groups,
                    suggestions=suggs,
                ).model_dump(),
            )

        best_table_map: Dict[int, int] = {}
        for ui in range(len(units)):
            for ti in range(len(tables)):
                v = x0.get((ui, ti))
                if v is not None and solver0.value(v) == 1:
                    best_table_map[ui] = ti
                    break

        # Build clean optimization model without assumption overhead, seeded with Stage 0 hint
        opt_model, x, _ = build_base_model(with_assumptions=False)

        # Symmetry breaking across identical unconstrained singletons (capped to pairs)
        buckets: Dict[Tuple, List[int]] = defaultdict(list)
        for ui, u in enumerate(units):
            if (
                u.seat_equivalents == 1
                and u.wheelchair_count == 0
                and not u.has_cold_sensitive
                and not u.has_mobility_walk_limit
                and ui not in fixed_unit_table
                and len(party_units[u.party_id]) == 1
            ):
                key = (u.side, u.closeness, round(u.need_score, 1))
                buckets[key].append(ui)
        ka_guests = {r.guestA for r in (prob.rules.keepApart or [])} | {r.guestB for r in (prob.rules.keepApart or [])}
        for _, grp in buckets.items():
            clean_grp = [ui for ui in grp if not any(gid in ka_guests for gid in units[ui].guest_ids)][:6]
            for k in range(len(clean_grp) - 1):
                u_a, u_b = clean_grp[k], clean_grp[k + 1]
                expr_a = sum(ti * x[(u_a, ti)] for ti in range(len(tables)) if (u_a, ti) in x)
                expr_b = sum(ti * x[(u_b, ti)] for ti in range(len(tables)) if (u_b, ti) in x)
                opt_model.add(expr_a <= expr_b)

        def apply_hints(t_map: Dict[int, int]) -> None:
            opt_model.clear_hints()
            for ui, ti in t_map.items():
                if (ui, ti) in x:
                    opt_model.add_hint(x[(ui, ti)], 1)

        # --- Stage 1: Maximize safety margin for hard-need units (skip in constrained repair to preserve sub-second repair latency) ---
        hard_need_units = [ui for ui, u in enumerate(units) if u.has_cold_sensitive or u.wheelchair_count > 0 or u.has_mobility_walk_limit]
        stage1_margin = opt_model.new_int_var(-50, 100, "stage1_margin")
        if hard_need_units and not fixed_guests and not has_warm_requests:
            for ui in hard_need_units:
                margin_expr = sum(
                    int(round((tables[ti].warmth - warmth_floor) * 10)) * x[(ui, ti)]
                    for ti in range(len(tables))
                    if (ui, ti) in x
                )
                opt_model.add(stage1_margin <= margin_expr)
            apply_hints(best_table_map)
            opt_model.maximize(stage1_margin)
            s1 = cp_model.CpSolver()
            self._configure_solver(s1, max(2.0, min(4.0, budget * 0.15)), relative_gap_limit=0.02)
            if s1.solve(opt_model) in (cp_model.OPTIMAL, cp_model.FEASIBLE):
                best_m = s1.value(stage1_margin)
                for ui in range(len(units)):
                    for ti in range(len(tables)):
                        if (ui, ti) in x and s1.value(x[(ui, ti)]) == 1:
                            best_table_map[ui] = ti
                            break
                opt_model.add(stage1_margin >= max(-50, best_m - 2))

        # --- Stage 2: Fairness (S2) ---
        high_need_units = [ui for ui, u in enumerate(units) if u.need_score >= 7.0]
        min_fair_warmth = opt_model.new_int_var(0, 100, "min_fair_warmth")
        if high_need_units and not fixed_guests and not has_warm_requests:
            for ui in high_need_units:
                w_expr = sum(
                    int(round(tables[ti].warmth * 10)) * x[(ui, ti)]
                    for ti in range(len(tables))
                    if (ui, ti) in x
                )
                opt_model.add(min_fair_warmth <= w_expr)
            apply_hints(best_table_map)
            opt_model.maximize(min_fair_warmth)
            s2 = cp_model.CpSolver()
            self._configure_solver(s2, max(2.0, min(4.0, budget * 0.15)), relative_gap_limit=0.02)
            if s2.solve(opt_model) in (cp_model.OPTIMAL, cp_model.FEASIBLE):
                best_f = s2.value(min_fair_warmth)
                for ui in range(len(units)):
                    for ti in range(len(tables)):
                        if (ui, ti) in x and s2.value(x[(ui, ti)]) == 1:
                            best_table_map[ui] = ti
                            break
                opt_model.add(min_fair_warmth >= max(0, best_f - 3))

        # --- Stage 3: Weighted soft objective (S1, S2 inversion penalty, S3-S9) ---
        pw = PROFILE_WEIGHTS.get(prob.weightProfile or "balanced", PROFILE_WEIGHTS["balanced"])
        obj_terms = []
        non_warm_pos_bound = 0
        total_warm_weight = 0
        max_req_weight = 100_000_000
        if has_warm_requests and not base_assignments:
            for g in prob.guests:
                if g.prefersWarm:
                    w_g = 200_000_000 if g.coldSensitive and g.needsConfirmedByOrganizer else 100_000_000
                    total_warm_weight += w_g
                    if w_g > max_req_weight:
                        max_req_weight = w_g

        for ui, u in enumerate(units):
            unit_max_non_warm = 0
            for ti, t in enumerate(tables):
                v = x.get((ui, ti))
                if v is None:
                    continue
                coeff = 0
                warm_coeff = 0
                # Explicit warmth requests outrank all legacy soft terms. A confirmed
                # draught-sensitive request has twice the preference weight.
                if has_warm_requests and ti in warm_indices:
                    warm_coeff = sum(
                        200_000_000 if guest_by_id[gid].coldSensitive and guest_by_id[gid].needsConfirmedByOrganizer else 100_000_000
                        for gid in u.guest_ids if guest_by_id[gid].prefersWarm
                    )
                    coeff += warm_coeff
                # S1: need * warmth
                coeff += int(round(u.need_score * t.warmth * pw["warmth"] / 10.0))
                # S2: extra reward for high closeness getting Tier A, penalty if Tier C
                if u.need_score >= 7.0:
                    if t.tier == "A":
                        coeff += u.closeness * 18
                    elif t.tier == "C":
                        coeff -= u.closeness * 25
                # S3: stage proximity for close parties
                coeff -= int(round((u.closeness + 1) * t.distStage * pw["stage"] / 10.0))
                # S5: elders near restroom & entrance
                if u.has_restroom_need or u.has_cold_sensitive:
                    coeff -= int(round((t.distRestroom + t.distEntrance * 0.5) * pw["restroom"] / 10.0))
                # S9: stability penalty in repair mode
                if base_assignments:
                    if has_warm_requests:
                        coeff += 100_000_000_000 * sum(
                            base_assignments[gid].tableId == t.id for gid in u.guest_ids if gid in base_assignments
                        )
                    else:
                        prev_tids = {base_assignments[gid].tableId for gid in u.guest_ids if gid in base_assignments}
                        if t.id in prev_tids:
                            stab = 4500 if (u.pinned_tables or u.has_cold_sensitive) else 1200
                            coeff += stab
                else:
                    unit_max_non_warm = max(unit_max_non_warm, coeff - warm_coeff)
                if coeff != 0:
                    obj_terms.append(coeff * v)
            non_warm_pos_bound += unit_max_non_warm

        # S4: Side clustering (minimize distinct tables per side beyond minimum)
        # Fairness tie-break: after the request count, prefer covering more
        # distinct families. This cannot override one weighted request.
        if has_warm_requests:
            for pid, u_indices in party_units.items():
                warm_vars = [x[(ui, ti)] for ui in u_indices for ti in warm_indices
                             if (ui, ti) in x and any(guest_by_id[gid].prefersWarm for gid in units[ui].guest_ids)]
                if warm_vars:
                    covered = opt_model.new_bool_var(f"warm_family_{pid}")
                    opt_model.add(covered <= sum(warm_vars))
                    obj_terms.append(10_000 * covered)
                    non_warm_pos_bound += 10_000
        for side_val in ("bride", "groom"):
            side_units = [ui for ui, u in enumerate(units) if u.side == side_val]
            if len(side_units) >= 2:
                for ti in open_t_indices:
                    sv = [x[(ui, ti)] for ui in side_units if (ui, ti) in x]
                    if sv:
                        sb = opt_model.new_bool_var(f"side_{side_val}_{ti}")
                        for v in sv:
                            opt_model.add(v <= sb)
                        obj_terms.append(-pw["side"] * 6 * sb)

        # S7: Late-RSVP slack (reward >= 1 free seat on Tier A & B tables, plus 4-seat buffer pockets for direct L0 drops)
        for ti in open_t_indices:
            t = tables[ti]
            col = [(units[ui].seat_equivalents, x[(ui, ti)]) for ui in range(len(units)) if (ui, ti) in x]
            if not col:
                continue
            if t.tier in ("A", "B"):
                has_free = opt_model.new_bool_var(f"free_{ti}")
                opt_model.add(sum(c * v for c, v in col) <= t.capacity - 1).only_enforce_if(has_free)
                obj_terms.append(pw["slack"] * 12 * has_free)
                non_warm_pos_bound += pw["slack"] * 12
            if t.capacity >= 8 and not t.draughtRisk:
                has_pocket = opt_model.new_bool_var(f"pocket4_{ti}")
                opt_model.add(sum(c * v for c, v in col) <= t.capacity - 4).only_enforce_if(has_pocket)
                obj_terms.append(pw["slack"] * 30 * has_pocket)
                non_warm_pos_bound += pw["slack"] * 30

        if obj_terms:
            opt_model.maximize(sum(obj_terms))

        apply_hints(best_table_map)
        remaining_s = max(0.1, budget - (time.perf_counter() - t_start))
        s3 = cp_model.CpSolver()
        s3_gap = 0.0 if base_assignments else 0.02
        self._configure_solver(s3, remaining_s, relative_gap_limit=s3_gap)
        st3 = s3.solve(opt_model)

        if st3 in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            for ui in range(len(units)):
                for ti in range(len(tables)):
                    if (ui, ti) in x and s3.value(x[(ui, ti)]) == 1:
                        best_table_map[ui] = ti
                        break
            status_str = "OPTIMAL" if st3 == cp_model.OPTIMAL else "FEASIBLE"
            solver_objective = float(s3.objective_value)
            solver_bound = float(s3.best_objective_bound)
            solver_gap = max(0.0, (solver_bound - solver_objective) / max(1.0, abs(solver_objective)))
        else:
            status_str = "FEASIBLE"
            solver_objective = None
            solver_bound = None
            solver_gap = None

        guest_table_map: Dict[str, str] = {}
        for ui, u in enumerate(units):
            tid = tables[best_table_map[ui]].id
            for gid in u.guest_ids:
                guest_table_map[gid] = tid

        assignments = SeatAllocator().allocate(tables, prob.guests, guest_table_map, prob.rules)
        breakdown = compute_score_breakdown(prob, tables, assignments, hops)

        warm_unmet = sum(
            bool(g.prefersWarm) and guest_table_map.get(g.id) not in {tables[i].id for i in warm_indices}
            for g in prob.guests
        )
        warm_requests_best_bound: Optional[int] = None
        if has_warm_requests and not base_assignments and solver_bound is not None:
            min_unmet_weight = max(0.0, total_warm_weight - (solver_bound - non_warm_pos_bound))
            raw_bound = math.ceil(max(0.0, round(min_unmet_weight, 4) / max_req_weight - 1e-9))
            warm_requests_best_bound = max(warm_lower_bound, min(warm_requests, raw_bound))

        plan = SeatingPlan(
            planId=f"plan-{uuid.uuid4().hex[:8]}",
            versionNumber=version_number,
            source=source,  # type: ignore[arg-type]
            engine="CpSatEngine",
            weightProfile=prob.weightProfile or "balanced",
            status=status_str,  # type: ignore[arg-type]
            wallTimeSeconds=round(time.perf_counter() - t_start, 3),
            solverObjective=solver_objective,
            solverBound=solver_bound,
            solverGap=solver_gap,
            warmRequestLowerBound=warm_lower_bound,
            warmRequestsBestBound=warm_requests_best_bound,
            warmRequestsUnmet=warm_unmet,
            assignments=assignments,
            derivedTables=_table_refs(tables),
            scoreBreakdown=breakdown,
            violations=[],
            explanations={},
        )
        violations = validate_plan(prob, plan, derived_tables=tables, hop_distances=hops)
        explanations = explain_all_guests(prob, plan, derived_tables=tables)
        return plan.model_copy(update={"violations": violations, "explanations": explanations})


class LocalSearchEngine(SolverEngine):
    """Pure-Python Simulated Annealing fallback solver & warm-start helper."""

    def __init__(self, seed: int = 42, steps: int = 900) -> None:
        self.seed = seed
        self.steps = steps

    def solve(
        self,
        problem: SeatingProblem,
        base_assignments: Optional[Dict[str, Assignment]] = None,
        fixed_guests: Optional[Dict[str, str]] = None,
        allowed_tables: Optional[Set[str]] = None,
        max_moved_parties: Optional[int] = None,
        time_budget_s: Optional[float] = None,
        version_number: int = 1,
        source: str = "SOLVE",
    ) -> SeatingPlan:
        t_start = time.perf_counter()
        rng = random.Random(self.seed)
        prob = normalize_problem_guests(problem)
        tables = derive_tables(prob)
        hops = compute_table_hop_distances(tables)
        units, guest_to_unit, _ = build_solver_units(prob, tables)

        open_tables = [t for t in tables if not t.closed and (allowed_tables is None or t.id in allowed_tables)]
        if not open_tables:
            open_tables = [t for t in tables if not t.closed]
        table_map = {t.id: t for t in tables}

        warmth_floor = prob.warmthFloor if prob.warmthFloor is not None else 6.0
        max_walk = prob.maxWalkMeters if prob.maxWalkMeters is not None else 16.0

        # Identify fixed units
        fixed_unit_tid: Dict[int, str] = {}
        for ui, u in enumerate(units):
            if u.pinned_tables:
                fixed_unit_tid[ui] = next(iter(u.pinned_tables))
            elif fixed_guests:
                ft = {fixed_guests[gid] for gid in u.guest_ids if gid in fixed_guests}
                if len(ft) == 1:
                    fixed_unit_tid[ui] = next(iter(ft))

        # Greedy feasible initialization (hard-need units first)
        order = sorted(
            range(len(units)),
            key=lambda ui: (
                0 if ui in fixed_unit_tid else 1,
                0 if units[ui].wheelchair_count > 0 else 1,
                0 if units[ui].has_cold_sensitive else 1,
                -units[ui].seat_equivalents,
            ),
        )
        cur_assign: Dict[int, str] = {}
        used_eq: Dict[str, int] = defaultdict(int)
        used_wc: Dict[str, int] = defaultdict(int)

        ka_edges: Dict[int, List[Tuple[int, int]]] = defaultdict(list)
        unit_idx = {u.unit_id: i for i, u in enumerate(units)}
        for ka in prob.rules.keepApart or []:
            if ka.guestA in guest_to_unit and ka.guestB in guest_to_unit:
                ua = unit_idx[guest_to_unit[ka.guestA]]
                ub = unit_idx[guest_to_unit[ka.guestB]]
                md = ka.minTableDistance or 2
                ka_edges[ua].append((ub, md))
                ka_edges[ub].append((ua, md))

        def feasible_tables_for(ui: int) -> List[TableDerived]:
            if ui in fixed_unit_tid:
                tid = fixed_unit_tid[ui]
                return [table_map[tid]] if tid in table_map else []
            u = units[ui]
            cands = []
            for t in open_tables:
                if u.has_cold_sensitive and (t.draughtRisk or t.warmth < warmth_floor):
                    continue
                if u.wheelchair_count > 0 and (not t.accessible or t.draughtRisk):
                    continue
                if u.has_mobility_walk_limit and (not t.accessible or t.distEntrance > max_walk or t.distRestroom > max_walk):
                    continue
                cands.append(t)
            return cands or open_tables

        for ui in order:
            u = units[ui]
            cands = feasible_tables_for(ui)
            best_t = None
            best_score = -1e9
            for t in cands:
                penalty = 0.0
                if used_eq[t.id] + u.seat_equivalents > t.capacity:
                    penalty += 10000.0 * (used_eq[t.id] + u.seat_equivalents - t.capacity)
                if u.wheelchair_count > 0 and used_wc[t.id] + u.wheelchair_count > t.wheelchairSlots:
                    penalty += 8000.0
                for other_ui, md in ka_edges.get(ui, []):
                    if other_ui in cur_assign and hops.get((t.id, cur_assign[other_ui]), 99) < md:
                        penalty += 9000.0
                sc = u.need_score * t.warmth - penalty + (100.0 if base_assignments and any(base_assignments.get(g) and base_assignments[g].tableId == t.id for g in u.guest_ids) else 0.0)
                if sc > best_score:
                    best_score = sc
                    best_t = t
            chosen = best_t or open_tables[0]
            cur_assign[ui] = chosen.id
            used_eq[chosen.id] += u.seat_equivalents
            used_wc[chosen.id] += u.wheelchair_count

        def energy(assign: Dict[int, str]) -> float:
            eq_t: Dict[str, int] = defaultdict(int)
            wc_t: Dict[str, int] = defaultdict(int)
            cost = 0.0
            for ui, tid in assign.items():
                u = units[ui]
                t = table_map[tid]
                eq_t[tid] += u.seat_equivalents
                wc_t[tid] += u.wheelchair_count
                if t.closed:
                    cost += 20000.0
                if u.has_cold_sensitive and (t.draughtRisk or t.warmth < warmth_floor):
                    cost += 12000.0
                if u.wheelchair_count > 0 and (not t.accessible or t.draughtRisk):
                    cost += 12000.0
                if u.has_mobility_walk_limit and (not t.accessible or t.distEntrance > max_walk or t.distRestroom > max_walk):
                    cost += 10000.0
                for other_ui, md in ka_edges.get(ui, []):
                    if other_ui > ui and hops.get((tid, assign[other_ui]), 99) < md:
                        cost += 15000.0
                cost -= u.need_score * t.warmth * 0.8
                cost += (u.closeness + 1) * t.distStage * 0.25
                if base_assignments and any(base_assignments.get(g) and base_assignments[g].tableId == tid for g in u.guest_ids):
                    cost -= 300.0
            for tid, eq in eq_t.items():
                cap = table_map[tid].capacity
                if eq > cap:
                    cost += 15000.0 * (eq - cap)
                if wc_t[tid] > table_map[tid].wheelchairSlots:
                    cost += 12000.0 * (wc_t[tid] - table_map[tid].wheelchairSlots)
            return cost

        movable = [ui for ui in range(len(units)) if ui not in fixed_unit_tid]
        cur_e = energy(cur_assign)
        best_assign = dict(cur_assign)
        best_e = cur_e

        budget = float(time_budget_s if time_budget_s is not None else 15.0)
        if movable:
            for step in range(self.steps):
                if time.perf_counter() - t_start > budget:
                    break
                temp = max(0.5, 40.0 * (1.0 - step / self.steps))
                ui = rng.choice(movable)
                old_t = cur_assign[ui]
                cands = feasible_tables_for(ui)
                new_t = rng.choice(cands).id
                if new_t == old_t:
                    continue
                cur_assign[ui] = new_t
                new_e = energy(cur_assign)
                delta = new_e - cur_e
                if delta <= 0 or rng.random() < math.exp(-delta / temp):
                    cur_e = new_e
                    if new_e < best_e:
                        best_e = new_e
                        best_assign = dict(cur_assign)
                else:
                    cur_assign[ui] = old_t

        guest_table_map: Dict[str, str] = {}
        for ui, u in enumerate(units):
            tid = best_assign[ui]
            for gid in u.guest_ids:
                guest_table_map[gid] = tid

        assignments = SeatAllocator().allocate(tables, prob.guests, guest_table_map, prob.rules)
        breakdown = compute_score_breakdown(prob, tables, assignments, hops)
        plan = SeatingPlan(
            planId=f"plan-{uuid.uuid4().hex[:8]}",
            versionNumber=version_number,
            source=source,  # type: ignore[arg-type]
            engine="LocalSearchEngine",
            weightProfile=prob.weightProfile or "balanced",
            status="LOCAL_SEARCH",
            wallTimeSeconds=round(time.perf_counter() - t_start, 3),
            assignments=assignments,
            derivedTables=_table_refs(tables),
            scoreBreakdown=breakdown,
            violations=[],
            explanations={},
        )
        violations = validate_plan(prob, plan, derived_tables=tables, hop_distances=hops)
        hard_v = [v for v in violations if v.severity == "HARD"]
        explanations = explain_all_guests(prob, plan, derived_tables=tables)
        return plan.model_copy(
            update={
                "status": "INFEASIBLE" if hard_v else "LOCAL_SEARCH",
                "violations": violations,
                "explanations": explanations,
            }
        )
