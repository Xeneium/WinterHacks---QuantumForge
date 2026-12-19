from __future__ import annotations

import csv
import io
import math
import os
from pathlib import Path
import sys
from typing import Any, Dict, List, Optional
import uuid

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, PlainTextResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from reportlab.lib.pagesizes import landscape, letter
from reportlab.pdfgen import canvas

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts.seed import build_seed_problem
from scripts.winter_hall import build_winter_hall_problem
from seating_core.domain import normalize_problem_guests
from seating_core.engines import CpSatEngine
from seating_core.explainer import explain_all_guests
from seating_core.generated_models import (
    Assignment,
    Guest,
    KeepApartRule,
    MustSitTogetherRule,
    Party,
    PinRule,
    RsvpChange,
    SeatingPlan,
    SeatingProblem,
    Venue,
)
from seating_core.geometry import compute_table_hop_distances, derive_tables
from seating_core.lambda_handlers import apply_relaxations_handler
from seating_core.local_store import LocalStateStore
from seating_core.repair import apply_rsvp_change, repair, repair_table_closure, repair_violations
from seating_core.validator import compute_score_breakdown, validate_plan
from seating_core.whatsapp_parser import parse_whatsapp_rsvp


app = FastAPI(title="Shaadi Seating Solver v2 API", version="2.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _default_db_path() -> Path:
    return Path(os.environ.get("SHAADI_STATE_DB", str(ROOT / ".local_state" / "shaadi_state.db")))


class StateHolder:
    def __init__(self, db_path: Optional[Path] = None) -> None:
        self.store = LocalStateStore(db_path or _default_db_path())
        self.problem: SeatingProblem = build_winter_hall_problem()
        self.derived_tables = derive_tables(self.problem)
        self.versions: List[SeatingPlan] = []
        self.active_plan: Optional[SeatingPlan] = None
        self.pending_repair: Optional[SeatingPlan] = None
        self.pending_changes: List[RsvpChange] = []
        self.run_stage: str = "IDLE"
        self.run_status: str = "IDLE"
        self.profile_scores: Dict[str, Any] = {}
        self.pending_diagnosis: Optional[Dict[str, Any]] = None
        self.active_disruptions: List[Dict[str, Any]] = []
        self.baseline_table_overrides: Dict[str, Dict[str, Any]] = {}
        if not self.load():
            self.save()

    def load(self) -> bool:
        snap = self.store.load_snapshot()
        if not snap:
            return False
        self.problem = snap["problem"]
        self.derived_tables = derive_tables(self.problem)
        self.active_plan = snap["active_plan"]
        self.versions = snap["versions"]
        self.pending_repair = snap["pending_repair"]
        self.pending_changes = snap["pending_changes"]
        self.pending_diagnosis = snap["pending_diagnosis"]
        self.run_stage = snap["run_stage"]
        self.run_status = snap["run_status"]
        self.profile_scores = snap["profile_scores"]
        self.active_disruptions = snap.get("active_disruptions", [])
        self.baseline_table_overrides = snap.get("baseline_table_overrides", {})
        return True

    def save(self) -> None:
        self.store.save_snapshot(
            problem=self.problem,
            active_plan=self.active_plan,
            versions=self.versions,
            pending_repair=self.pending_repair,
            pending_changes=self.pending_changes,
            pending_diagnosis=self.pending_diagnosis,
            run_stage=self.run_stage,
            run_status=self.run_status,
            profile_scores=self.profile_scores,
            active_disruptions=self.active_disruptions,
            baseline_table_overrides=self.baseline_table_overrides,
        )

    def reset_seed(self, preset: str = "winter56") -> None:
        self.problem = build_seed_problem() if preset == "legacy46" else build_winter_hall_problem()
        self.derived_tables = derive_tables(self.problem)
        self.versions = []
        self.active_plan = None
        self.pending_repair = None
        self.pending_changes = []
        self.run_stage = "IDLE"
        self.run_status = "IDLE"
        self.profile_scores = {}
        self.pending_diagnosis = None
        self.active_disruptions = []
        self.baseline_table_overrides = {}
        self.save()


STATE = StateHolder()


def _serialize_state() -> Dict[str, Any]:
    return {
        "problem": STATE.problem.model_dump(),
        "derivedTables": [t.model_dump() for t in STATE.derived_tables],
        "activePlan": STATE.active_plan.model_dump() if STATE.active_plan else None,
        "versions": [v.model_dump() for v in reversed(STATE.versions)],
        "pendingRepair": STATE.pending_repair.model_dump() if STATE.pending_repair else None,
        "pendingDiagnosis": STATE.pending_diagnosis,
        "activeDisruptions": STATE.active_disruptions,
        "runState": {
            "stage": STATE.run_stage,
            "status": STATE.run_status,
            "profileScores": STATE.profile_scores,
        },
    }


class CreateEventReq(BaseModel):
    eventName: str
    useSeed: bool = True
    weightProfile: str = "balanced"
    preset: str = "winter56"


class SolveReq(BaseModel):
    weightProfile: Optional[str] = None
    runAllProfiles: bool = False


class ValidateEditReq(BaseModel):
    guestId: str
    targetTableId: str
    targetSeatIndex: Optional[int] = None


class PinReq(BaseModel):
    guestId: str
    tableId: Optional[str] = None


class ParseRuleReq(BaseModel):
    promptText: str


class DecideRepairReq(BaseModel):
    approved: bool


class RelaxReq(BaseModel):
    kind: str
    params: Dict[str, Any] = {}


class DisruptionReq(BaseModel):
    kind: str  # "HEATER_OUT" | "BARAAT_DOOR_OPEN" | "RESTORE"
    targetId: Optional[str] = None
    autoRebalance: bool = False


class WhatsAppParseReq(BaseModel):
    message: str


@app.get("/api/health")
def health() -> Dict[str, Any]:
    return {
        "status": "ok",
        "guests": len(STATE.problem.guests),
        "tables": len(STATE.problem.venue.tables),
        "persistence": "sqlite",
        "versionsSaved": len(STATE.versions),
    }


@app.get("/api/state")
def get_state() -> Dict[str, Any]:
    return _serialize_state()


@app.post("/api/events")
def create_or_update_event(req: CreateEventReq) -> Dict[str, Any]:
    if req.preset not in ("winter56", "legacy46"):
        raise HTTPException(status_code=422, detail="Unknown venue preset")
    if req.useSeed:
        STATE.reset_seed(req.preset)
        STATE.problem = STATE.problem.model_copy(
            update={"eventName": req.eventName, "weightProfile": req.weightProfile}  # type: ignore[arg-type]
        )
    else:
        base = build_seed_problem() if req.preset == "legacy46" else build_winter_hall_problem()
        STATE.problem = base.model_copy(
            update={
                "eventId": f"evt-{uuid.uuid4().hex[:6]}",
                "eventName": req.eventName,
                "weightProfile": req.weightProfile,  # type: ignore[arg-type]
                "parties": [],
                "guests": [],
                "rules": {"keepApart": [], "mustSitTogether": [], "pins": [], "closedTables": []},
            }
        )
        STATE.derived_tables = derive_tables(STATE.problem)
        STATE.active_plan = None
        STATE.versions = []
        STATE.pending_repair = None
        STATE.pending_changes = []
        STATE.pending_diagnosis = None
        STATE.run_stage = "IDLE"
        STATE.run_status = "IDLE"
        STATE.profile_scores = {}
    STATE.save()
    return _serialize_state()


@app.put("/api/venue")
def update_venue(venue: Venue) -> Dict[str, Any]:
    STATE.problem = STATE.problem.model_copy(update={"venue": venue})
    STATE.derived_tables = derive_tables(STATE.problem)
    if STATE.active_plan:
        violations = validate_plan(STATE.problem, STATE.active_plan, STATE.derived_tables)
        STATE.active_plan = STATE.active_plan.model_copy(update={"violations": violations})
    STATE.save()
    return _serialize_state()


@app.post("/api/guests/import-csv")
async def import_guests_csv(file: UploadFile = File(...)) -> Dict[str, Any]:
    text = (await file.read()).decode("utf-8-sig")
    reader = csv.DictReader(io.StringIO(text))
    parties_by_id: Dict[str, Party] = {p.id: p for p in STATE.problem.parties}
    new_guests: List[Guest] = list(STATE.problem.guests)
    existing_gids = {g.id for g in new_guests}

    for idx, row in enumerate(reader, start=1):
        name = (row.get("name") or row.get("Name") or "").strip()
        if not name:
            continue
        pid = (row.get("partyId") or row.get("party") or f"P_IMP_{idx}").strip()
        if pid not in parties_by_id:
            parties_by_id[pid] = Party(
                id=pid,
                name=(row.get("partyName") or pid).strip(),
                side=(row.get("side") or "both").lower(),  # type: ignore[arg-type]
                closeness=int(row.get("closeness") or 1),
                keepTogether=(str(row.get("keepTogether") or "true").lower() in ("true", "1", "yes")),
                maxSplit=int(row.get("maxSplit") or 2),
            )
        gid = (row.get("id") or f"G_IMP_{uuid.uuid4().hex[:6]}").strip()
        if gid in existing_gids:
            gid = f"{gid}_{idx}"
        existing_gids.add(gid)
        age = int(row.get("age") or 35)
        wc = str(row.get("wheelchair") or "").lower() in ("true", "1", "yes")
        wk = str(row.get("walker") or "").lower() in ("true", "1", "yes")
        lm = str(row.get("lowMobility") or "").lower() in ("true", "1", "yes")
        inf = str(row.get("infant") or "").lower() in ("true", "1", "yes")
        cs = str(row.get("coldSensitive") or "").lower() in ("true", "1", "yes")
        new_guests.append(
            Guest(
                id=gid,
                partyId=pid,
                name=name,
                age=age,
                wheelchair=wc,
                walker=wk,
                lowMobility=lm,
                infant=inf,
                coldSensitive=cs,
                prefersWarm=str(row.get("prefersWarm") or "").lower() in ("true", "1", "yes"),
                needsConfirmedByOrganizer=str(row.get("needsConfirmedByOrganizer") or "").lower() in ("true", "1", "yes"),
                needsRestroomAccess=cs or wc or wk,
                isParent=str(row.get("isParent") or "").lower() in ("true", "1", "yes"),
                meal=(row.get("meal") or "VEG").upper(),
                pinnedTable=(row.get("pinnedTable") or "").strip() or None,
            )
        )

    STATE.problem = normalize_problem_guests(
        STATE.problem.model_copy(update={"parties": list(parties_by_id.values()), "guests": new_guests})
    )
    STATE.save()
    return _serialize_state()


@app.post("/api/rules/keep-apart")
def add_keep_apart(rule: KeepApartRule) -> Dict[str, Any]:
    if not rule.id:
        rule = rule.model_copy(update={"id": f"ka_{uuid.uuid4().hex[:6]}"})
    rules = STATE.problem.rules.model_copy(
        update={"keepApart": list(STATE.problem.rules.keepApart or []) + [rule]}
    )
    STATE.problem = STATE.problem.model_copy(update={"rules": rules})
    STATE.save()
    return _serialize_state()


@app.delete("/api/rules/keep-apart/{rule_id}")
def delete_keep_apart(rule_id: str) -> Dict[str, Any]:
    rules = STATE.problem.rules.model_copy(
        update={"keepApart": [r for r in (STATE.problem.rules.keepApart or []) if r.id != rule_id]}
    )
    STATE.problem = STATE.problem.model_copy(update={"rules": rules})
    STATE.save()
    return _serialize_state()


@app.post("/api/rules/parse-natural")
def parse_natural_rules(req: ParseRuleReq) -> Dict[str, Any]:
    """Deterministic mirror of the Bedrock rule parser for human confirmation."""
    import re

    keep_apart = []
    comfort = []
    must_together = []
    for clause in [c.strip() for c in re.split(r"[,.;\n]+", req.promptText) if c.strip()]:
        low = clause.lower()
        m_ka = re.search(r"keep\s+(.+?)\s+and\s+(.+?)\s+(?:apart|separate)(?:.*?(\d+)\s+tables?)?", clause, re.I)
        if m_ka:
            keep_apart.append(
                {
                    "guestAName": m_ka.group(1).strip(),
                    "guestBName": m_ka.group(2).strip(),
                    "minTableDistance": max(1, int(m_ka.group(3))) if m_ka.group(3) else 2,
                    "reason": clause,
                }
            )
            continue
        m_tog = re.search(r"(?:seat|keep|put)\s+(.+?)\s+and\s+(.+?)\s+together", clause, re.I)
        if m_tog:
            must_together.append({"guestNames": [m_tog.group(1).strip(), m_tog.group(2).strip()], "reason": clause})
            continue
        if any(w in low for w in ("heater", "warm", "away from", "door")):
            comfort.append(
                {
                    "targetName": "Elder / Cold-Sensitive Guest",
                    "preference": clause,
                    "nearHeater": "heater" in low or "warm" in low,
                    "awayFromDoor": "away from" in low and ("door" in low or "window" in low or "draught" in low),
                }
            )
    return {
        "source": "deterministic_bedrock_fallback",
        "keepApart": keep_apart,
        "comfortRequests": comfort,
        "mustSitTogether": must_together,
        "requiresHumanConfirmation": True,
    }


@app.post("/api/pin")
def update_pin(req: PinReq) -> Dict[str, Any]:
    updated_guests = []
    for g in STATE.problem.guests:
        if g.id == req.guestId:
            updated_guests.append(g.model_copy(update={"pinnedTable": req.tableId}))
        else:
            updated_guests.append(g)
    pins = [p for p in (STATE.problem.rules.pins or []) if p.guestId != req.guestId]
    if req.tableId:
        pins.append(PinRule(id=f"pin_{req.guestId}", guestId=req.guestId, tableId=req.tableId, reason="Host pin"))
    rules = STATE.problem.rules.model_copy(update={"pins": pins})
    STATE.problem = STATE.problem.model_copy(update={"guests": updated_guests, "rules": rules})
    STATE.save()
    return _serialize_state()


@app.post("/api/solve")
def run_solve(req: SolveReq) -> Dict[str, Any]:
    STATE.run_stage = "VALIDATING"
    STATE.run_status = "RUNNING"
    STATE.pending_diagnosis = None

    profile = req.weightProfile or STATE.problem.weightProfile or "balanced"
    prob = STATE.problem.model_copy(update={"weightProfile": profile})
    next_ver = len(STATE.versions) + 1

    closed_tids = {t.id for t in STATE.derived_tables if t.closed}
    if (
        STATE.active_plan is not None
        and not req.runAllProfiles
        and closed_tids
        and any(a.tableId in closed_tids for a in STATE.active_plan.assignments.values())
    ):
        STATE.run_stage = "REPAIR_LADDER"
        repaired = repair_table_closure(prob, STATE.active_plan)
        hard_v = [v for v in repaired.violations if v.severity == "HARD"]
        STATE.profile_scores = {
            profile: {
                "status": repaired.status,
                "hardViolations": len(hard_v),
                "minNormalizedWarmth": repaired.scoreBreakdown.minNormalizedWarmth,
                "warmthGini": repaired.scoreBreakdown.warmthGini,
                "softTotal": repaired.scoreBreakdown.softTotal,
                "wallTimeSeconds": repaired.wallTimeSeconds,
            }
        }
        if repaired.status in ("OPTIMAL", "FEASIBLE") and not hard_v:
            indep_hard = [
                v for v in validate_plan(prob, repaired, STATE.derived_tables) if v.severity == "HARD"
            ]
            if indep_hard:
                raise HTTPException(status_code=400, detail="Validator rejected repaired plan.")
            STATE.problem = prob
            STATE.active_plan = repaired
            STATE.versions.append(repaired)
            STATE.run_stage = "COMPLETED"
            STATE.run_status = "SUCCEEDED"
        else:
            STATE.pending_diagnosis = repaired.diagnosis
            STATE.run_status = "UNKNOWN" if repaired.status == "UNKNOWN" else "WAITING_RELAXATION"
            STATE.run_stage = "TIME_LIMIT" if repaired.status == "UNKNOWN" else "INFEASIBLE_DIAGNOSIS"
        STATE.save()
        return _serialize_state()

    profiles = ["comfort_first", "family_cohesion_first", "balanced"] if req.runAllProfiles else [profile]
    candidates: List[SeatingPlan] = []
    scores: Dict[str, Any] = {}

    STATE.run_stage = "SOLVING_STRATEGIES"
    for p in profiles:
        cand = CpSatEngine().solve(
            prob.model_copy(update={"weightProfile": p}),  # type: ignore[arg-type]
            time_budget_s=30.0 if len(prob.guests) > 150 else 8.0,
            version_number=next_ver,
            source="SOLVE",
        )
        hard_v = [v for v in cand.violations if v.severity == "HARD"]
        scores[p] = {
            "status": cand.status,
            "hardViolations": len(hard_v),
            "minNormalizedWarmth": cand.scoreBreakdown.minNormalizedWarmth,
            "warmthGini": cand.scoreBreakdown.warmthGini,
            "softTotal": cand.scoreBreakdown.softTotal,
            "wallTimeSeconds": cand.wallTimeSeconds,
        }
        if cand.status in ("OPTIMAL", "FEASIBLE") and not hard_v:
            candidates.append(cand)
        elif cand.diagnosis:
            STATE.pending_diagnosis = cand.diagnosis

    STATE.profile_scores = scores
    STATE.run_stage = "PICK_BEST"

    if not candidates:
        STATE.run_status = "UNKNOWN" if any(s["status"] == "UNKNOWN" for s in scores.values()) else "WAITING_RELAXATION"
        STATE.run_stage = "TIME_LIMIT" if STATE.run_status == "UNKNOWN" else "INFEASIBLE_DIAGNOSIS"
        STATE.save()
        return _serialize_state()

    best = max(
        candidates,
        key=lambda c: (-c.warmRequestsUnmet, c.scoreBreakdown.softTotal),
    )
    # Never persist a plan that fails independent validator
    hard_check = [v for v in validate_plan(prob, best, STATE.derived_tables) if v.severity == "HARD"]
    if hard_check:
        raise HTTPException(status_code=400, detail="Validator rejected candidate plan.")

    STATE.problem = prob
    STATE.active_plan = best
    STATE.versions.append(best)
    STATE.run_stage = "COMPLETED"
    STATE.run_status = "SUCCEEDED"
    STATE.save()
    return _serialize_state()


@app.post("/api/relax")
def apply_relaxation_and_solve(req: RelaxReq) -> Dict[str, Any]:
    tmp_dir = Path(os.environ.get("TEMP", "/tmp")) / "shaadi_relax"
    tmp_dir.mkdir(parents=True, exist_ok=True)
    os.environ["LOCAL_S3_DIR"] = str(tmp_dir)
    bucket = "local"
    pkey = "problem.json"
    pfile = tmp_dir / bucket / pkey
    pfile.parent.mkdir(parents=True, exist_ok=True)
    pfile.write_text(STATE.problem.model_dump_json(), encoding="utf-8")

    out = apply_relaxations_handler(
        {
            "s3Bucket": bucket,
            "problemKey": pkey,
            "runId": "local",
            "relaxation": {"kind": req.kind, "params": req.params},
        }
    )
    relaxed_raw = (tmp_dir / bucket / out["problemKey"]).read_text(encoding="utf-8")
    STATE.problem = SeatingProblem.model_validate_json(relaxed_raw)
    STATE.derived_tables = derive_tables(STATE.problem)
    STATE.save()
    return run_solve(SolveReq())


def _apply_edit_assignments(req: ValidateEditReq) -> tuple[Dict[str, Assignment], List[Dict[str, Any]]]:
    assert STATE.active_plan is not None
    asgns = {gid: a.model_copy(deep=True) for gid, a in STATE.active_plan.assignments.items()}
    table = next((t for t in STATE.derived_tables if t.id == req.targetTableId), None)
    if not table:
        raise HTTPException(status_code=404, detail="Table not found")

    occupants = {a.seatIndex: gid for gid, a in asgns.items() if a.tableId == req.targetTableId and gid != req.guestId}
    chosen_seat = req.targetSeatIndex
    if chosen_seat is None:
        chosen_seat = next((s for s in range(table.capacity) if s not in occupants), 0)
    elif chosen_seat in occupants and req.guestId in asgns:
        old = asgns[req.guestId]
        swap_gid = occupants[chosen_seat]
        asgns[swap_gid] = Assignment(tableId=old.tableId, seatIndex=old.seatIndex)

    asgns[req.guestId] = Assignment(tableId=req.targetTableId, seatIndex=chosen_seat)
    temp_plan = STATE.active_plan.model_copy(update={"assignments": asgns})
    violations = validate_plan(STATE.problem, temp_plan, STATE.derived_tables)
    return asgns, [v.model_dump() for v in violations]


@app.post("/api/validate-edit")
def validate_manual_edit(req: ValidateEditReq) -> Dict[str, Any]:
    if not STATE.active_plan:
        return {"valid": False, "violations": [{"constraintId": "H1", "severity": "HARD", "message": "No active plan"}]}
    _, violations = _apply_edit_assignments(req)
    hard = [v for v in violations if v["severity"] == "HARD"]
    return {"valid": len(hard) == 0, "violations": violations}


@app.post("/api/commit-edit")
def commit_manual_edit(req: ValidateEditReq) -> Dict[str, Any]:
    if not STATE.active_plan:
        raise HTTPException(status_code=400, detail="No active plan")
    asgns, raw_v = _apply_edit_assignments(req)
    hard = [v for v in raw_v if v["severity"] == "HARD"]
    if hard:
        raise HTTPException(status_code=400, detail=f"Blocked by validator: {hard[0]['message']}")

    hops = compute_table_hop_distances(STATE.derived_tables)
    new_plan = SeatingPlan(
        planId=f"plan-{uuid.uuid4().hex[:8]}",
        versionNumber=len(STATE.versions) + 1,
        parentVersion=STATE.active_plan.versionNumber,
        source="MANUAL",
        engine="ManualEdit",
        weightProfile=STATE.active_plan.weightProfile,
        status="OPTIMAL",
        wallTimeSeconds=0.0,
        assignments=asgns,
        derivedTables=STATE.active_plan.derivedTables,
        scoreBreakdown=compute_score_breakdown(STATE.problem, STATE.derived_tables, asgns, hops),
        violations=[],
        explanations=explain_all_guests(STATE.problem, STATE.active_plan.model_copy(update={"assignments": asgns}), STATE.derived_tables),
    )
    STATE.active_plan = new_plan
    STATE.versions.append(new_plan)
    STATE.save()
    return _serialize_state()


@app.post("/api/rsvp")
def submit_rsvp(change: RsvpChange) -> Dict[str, Any]:
    if not STATE.active_plan:
        raise HTTPException(status_code=400, detail="Run initial solve before submitting late RSVP changes.")
    STATE.run_stage = "REPAIR_LADDER"
    STATE.run_status = "RUNNING"

    repaired = repair(STATE.problem, STATE.active_plan, [change])
    if repaired.status in ("INFEASIBLE", "UNKNOWN"):
        STATE.pending_diagnosis = repaired.diagnosis
        STATE.run_status = "UNKNOWN" if repaired.status == "UNKNOWN" else "WAITING_RELAXATION"
        STATE.run_stage = "TIME_LIMIT" if repaired.status == "UNKNOWN" else "INFEASIBLE_DIAGNOSIS"
        STATE.save()
        return _serialize_state()

    STATE.pending_changes = [change]
    STATE.pending_repair = repaired
    STATE.run_status = "WAITING_APPROVAL"
    STATE.run_stage = "AWAITING_HOST_APPROVAL"
    STATE.save()
    return _serialize_state()


@app.post("/api/rsvp/decide")
def decide_rsvp(req: DecideRepairReq) -> Dict[str, Any]:
    if not STATE.pending_repair:
        raise HTTPException(status_code=400, detail="No pending repair proposal.")
    if req.approved:
        hard_v = [v for v in STATE.pending_repair.violations if v.severity == "HARD"]
        if hard_v:
            raise HTTPException(status_code=400, detail="Cannot persist plan with hard violations.")
        updated_prob = STATE.problem
        for ch in STATE.pending_changes:
            updated_prob = apply_rsvp_change(updated_prob, ch)
        indep_hard = [
            v
            for v in validate_plan(updated_prob, STATE.pending_repair, derive_tables(updated_prob))
            if v.severity == "HARD"
        ]
        if indep_hard:
            raise HTTPException(status_code=400, detail="Validator rejected pending repair plan.")
        STATE.problem = updated_prob
        STATE.derived_tables = derive_tables(updated_prob)
        STATE.active_plan = STATE.pending_repair
        STATE.versions.append(STATE.pending_repair)
        STATE.run_status = "SUCCEEDED"
        STATE.run_stage = "COMPLETED"
    else:
        STATE.run_status = "SUCCEEDED"
        STATE.run_stage = "REJECTED_BY_HOST"
    STATE.pending_repair = None
    STATE.pending_changes = []
    STATE.save()
    return _serialize_state()


def _recompute_disrupted_venue() -> List[str]:
    base_map = STATE.baseline_table_overrides
    features = {f.id: f for f in STATE.problem.venue.features}
    impacted: set[str] = set()
    updated_tables = []

    for t in STATE.problem.venue.tables:
        base = base_map.get(t.id, {})
        base_w = base.get("warmthOverride", t.warmthOverride)
        base_d = base.get("draughtRiskOverride", t.draughtRiskOverride)
        cur_w = base_w if base_w is not None else 6.2
        cur_d = bool(base_d) if base_d is not None else False
        was_changed = False

        for d in STATE.active_disruptions:
            kind = d.get("kind")
            feat = features.get(str(d.get("targetId") or ""))
            if kind == "HEATER_OUT" and feat is not None:
                dist = math.hypot(t.x - feat.x, t.y - feat.y)
                if dist <= 3.6:
                    cur_w = max(2.0, round(cur_w - 3.8, 1))
                    was_changed = True
                elif dist <= 5.2:
                    cur_w = max(2.0, round(cur_w - 3.1, 1))
                    was_changed = True
                elif dist <= 7.0:
                    cur_w = max(2.0, round(cur_w - 1.8, 1))
                    was_changed = True
            elif kind == "BARAAT_DOOR_OPEN" and feat is not None:
                dist = math.hypot(t.x - feat.x, t.y - feat.y)
                if dist <= 7.8:
                    cur_d = True
                    cur_w = min(cur_w, 3.6)
                    was_changed = True

        if was_changed:
            impacted.add(t.id)
            updated_tables.append(t.model_copy(update={"warmthOverride": cur_w, "draughtRiskOverride": cur_d}))
        else:
            updated_tables.append(t.model_copy(update={"warmthOverride": base_w, "draughtRiskOverride": base_d}))

    new_venue = STATE.problem.venue.model_copy(update={"tables": updated_tables})
    STATE.problem = STATE.problem.model_copy(update={"venue": new_venue})
    STATE.derived_tables = derive_tables(STATE.problem)
    if STATE.active_plan:
        violations = validate_plan(STATE.problem, STATE.active_plan, STATE.derived_tables)
        STATE.active_plan = STATE.active_plan.model_copy(update={"violations": violations})
    return sorted(impacted)


@app.post("/api/disruption")
def trigger_disruption(req: DisruptionReq) -> Dict[str, Any]:
    if req.kind == "RESTORE":
        STATE.active_disruptions = []
        _recompute_disrupted_venue()
        STATE.baseline_table_overrides = {}
        STATE.pending_repair = None
        STATE.pending_changes = []
        STATE.pending_diagnosis = None
        if STATE.active_plan:
            STATE.run_status = "SUCCEEDED"
            STATE.run_stage = "COMPLETED"
        STATE.save()
        return _serialize_state()

    if req.kind not in ("HEATER_OUT", "BARAAT_DOOR_OPEN"):
        raise HTTPException(status_code=422, detail=f"Unsupported disruption kind: {req.kind}")

    if not STATE.baseline_table_overrides:
        STATE.baseline_table_overrides = {
            t.id: {"warmthOverride": t.warmthOverride, "draughtRiskOverride": t.draughtRiskOverride}
            for t in STATE.problem.venue.tables
        }

    default_kind = "heater" if req.kind == "HEATER_OUT" else "door"
    target = next(
        (
            f
            for f in STATE.problem.venue.features
            if (req.targetId and f.id == req.targetId) or (not req.targetId and f.kind == default_kind)
        ),
        None,
    )
    if target is None:
        raise HTTPException(status_code=404, detail=f"Venue feature not found for {req.kind}")

    # Toggle off if already active, otherwise activate.
    existing_idx = next(
        (i for i, d in enumerate(STATE.active_disruptions) if d.get("kind") == req.kind and d.get("targetId") == target.id),
        None,
    )
    if existing_idx is not None:
        STATE.active_disruptions.pop(existing_idx)
        _recompute_disrupted_venue()
        if not STATE.active_disruptions:
            STATE.baseline_table_overrides = {}
    else:
        label = (
            f"{target.name} offline"
            if req.kind == "HEATER_OUT"
            else f"{target.name} open for baraat"
        )
        STATE.active_disruptions.append({"kind": req.kind, "targetId": target.id, "label": label})
        impacted_ids = _recompute_disrupted_venue()
        STATE.active_disruptions[-1]["affectedTableIds"] = impacted_ids

    STATE.pending_repair = None
    STATE.pending_changes = []
    STATE.pending_diagnosis = None
    if req.autoRebalance and STATE.active_plan and STATE.active_disruptions:
        return rebalance_disruption()
    STATE.save()
    return _serialize_state()


@app.post("/api/disruption/rebalance")
def rebalance_disruption() -> Dict[str, Any]:
    if not STATE.active_plan:
        raise HTTPException(status_code=400, detail="Generate an initial seating plan first.")
    STATE.run_stage = "REPAIR_LADDER"
    STATE.run_status = "RUNNING"
    repaired = repair_violations(STATE.problem, STATE.active_plan)
    if repaired.status in ("INFEASIBLE", "UNKNOWN"):
        STATE.pending_diagnosis = repaired.diagnosis
        STATE.run_status = "UNKNOWN" if repaired.status == "UNKNOWN" else "WAITING_RELAXATION"
        STATE.run_stage = "TIME_LIMIT" if repaired.status == "UNKNOWN" else "INFEASIBLE_DIAGNOSIS"
        STATE.save()
        return _serialize_state()

    indep_hard = [
        v for v in validate_plan(STATE.problem, repaired, STATE.derived_tables) if v.severity == "HARD"
    ]
    if indep_hard:
        raise HTTPException(status_code=400, detail="Validator rejected disruption repair plan.")

    STATE.pending_changes = []
    STATE.pending_repair = repaired
    STATE.run_status = "WAITING_APPROVAL"
    STATE.run_stage = "AWAITING_HOST_APPROVAL"
    STATE.save()
    return _serialize_state()


@app.post("/api/rsvp/parse-whatsapp")
def parse_whatsapp_message(req: WhatsAppParseReq) -> Dict[str, Any]:
    if not req.message.strip():
        raise HTTPException(status_code=422, detail="WhatsApp message cannot be empty.")
    return parse_whatsapp_rsvp(req.message, STATE.problem.parties)


@app.get("/api/family-card/{party_id}")
def get_family_share_card(party_id: str, lang: str = "en", usePending: bool = False) -> Dict[str, Any]:
    plan = STATE.pending_repair if (usePending and STATE.pending_repair) else STATE.active_plan
    if not plan:
        raise HTTPException(status_code=400, detail="Generate a seating plan first.")

    # Support previewing newly proposed parties from pending_changes before approval
    problem = STATE.problem
    if usePending and STATE.pending_changes:
        for ch in STATE.pending_changes:
            problem = apply_rsvp_change(problem, ch)
    derived = derive_tables(problem)
    table_map = {t.id: t for t in derived}

    party = next((p for p in problem.parties if p.id == party_id), None)
    if not party:
        raise HTTPException(status_code=404, detail="Party not found.")

    members = [g for g in problem.guests if g.partyId == party_id]
    seats: List[Dict[str, Any]] = []
    assigned_tables: List[str] = []
    needs_step_free = False
    for g in members:
        a = plan.assignments.get(g.id)
        if not a:
            continue
        tb = table_map.get(a.tableId)
        assigned_tables.append(a.tableId)
        if g.wheelchair or (tb and tb.accessible):
            needs_step_free = True
        seats.append(
            {
                "name": g.name,
                "tableId": a.tableId,
                "tableName": tb.name if tb else a.tableId,
                "seatNumber": a.seatIndex + 1,
                "meal": g.meal or "VEG",
            }
        )

    unique_tables = sorted(dict.fromkeys(assigned_tables))
    table_names = [table_map[tid].name if tid in table_map else tid for tid in unique_tables]
    table_str = ", ".join(table_names) if table_names else "TBD"
    has_warm = any(table_map[tid].tier == "A" and not table_map[tid].draughtRisk for tid in unique_tables if tid in table_map)

    if lang == "hi":
        route_note = (
            f"साइड रैंप (W) से प्रवेश करें → स्टेप-फ्री हरे रास्ते से {table_str} तक पहुँचें।"
            if needs_step_free
            else f"मुख्य प्रवेश द्वार से अंदर आकर सीधे {table_str} पर जाएँ।"
        )
        comfort_note = "यह टेबल गरम और हवा से सुरक्षित ज़ोन में है।" if has_warm else ""
        whatsapp_text = (
            f"नमस्ते {party.name}! {STATE.problem.eventName} में आपका स्वागत है।\n"
            f"आपकी टेबल: {table_str}\n"
            f"{route_note}"
            + (f"\n{comfort_note}" if comfort_note else "")
            + "\nकृपया अपने नाम के अनुसार सीट संख्या देख लें। जल्द मिलते हैं!"
        )
    else:
        route_note = (
            f"Enter via Side Ramp (W) → follow the step-free dashed green route directly to {table_str}."
            if needs_step_free
            else f"Enter via Main Entrance and proceed straight to {table_str}."
        )
        comfort_note = "Assigned in a warm, draught-protected zone." if has_warm else ""
        whatsapp_text = (
            f"Namaste {party.name}! Welcome to {STATE.problem.eventName}.\n"
            f"Your table: {table_str}\n"
            f"{route_note}"
            + (f"\n{comfort_note}" if comfort_note else "")
            + "\nSeats: "
            + ", ".join(f"{s['name']} (Seat #{s['seatNumber']})" for s in seats)
            + "\nLooking forward to celebrating with you!"
        )

    return {
        "partyId": party.id,
        "partyName": party.name,
        "eventName": STATE.problem.eventName,
        "planVersion": plan.versionNumber,
        "lang": "hi" if lang == "hi" else "en",
        "tables": table_names,
        "seats": seats,
        "routeNote": route_note,
        "comfortNote": comfort_note,
        "whatsappText": whatsapp_text,
        "privacyScoped": True,
        "omittedFields": ["otherGuests", "keepApartRules", "medicalFlags", "plannerNotes"],
    }


@app.get("/api/exports/caterer.csv", response_class=PlainTextResponse)
def export_caterer_csv() -> PlainTextResponse:
    if not STATE.active_plan:
        return PlainTextResponse("Table,GuestCount,Meals\n")
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["Table ID", "Table Name", "Guest Count", "VEG", "JAIN", "VEGAN", "NON_VEG", "KIDS"])
    guests_by_t: Dict[str, List[Guest]] = {}
    for g in STATE.problem.guests:
        a = STATE.active_plan.assignments.get(g.id)
        if a:
            guests_by_t.setdefault(a.tableId, []).append(g)
    for t in STATE.derived_tables:
        gs = guests_by_t.get(t.id, [])
        meals = {m: sum(1 for g in gs if (g.meal or "VEG") == m) for m in ("VEG", "JAIN", "VEGAN", "NON_VEG", "KIDS")}
        w.writerow([t.id, t.name, len(gs), meals["VEG"], meals["JAIN"], meals["VEGAN"], meals["NON_VEG"], meals["KIDS"]])
    return PlainTextResponse(buf.getvalue(), media_type="text/csv", headers={"Content-Disposition": "attachment; filename=caterer-sheet.csv"})


@app.get("/api/exports/usher.csv", response_class=PlainTextResponse)
def export_usher_csv() -> PlainTextResponse:
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["Guest Name", "Party", "Table", "Seat #", "Access Notes"])
    if STATE.active_plan:
        for g in sorted(STATE.problem.guests, key=lambda x: x.name):
            a = STATE.active_plan.assignments.get(g.id)
            notes = []
            if g.wheelchair:
                notes.append("Wheelchair (step-free aisle)")
            if g.coldSensitive:
                notes.append("Warm zone")
            w.writerow([g.name, g.partyId, a.tableId if a else "-", (a.seatIndex + 1) if a else "-", "; ".join(notes)])
    return PlainTextResponse(buf.getvalue(), media_type="text/csv", headers={"Content-Disposition": "attachment; filename=usher-sheet.csv"})


@app.get("/api/exports/table-cards.txt", response_class=PlainTextResponse)
def export_table_cards() -> PlainTextResponse:
    lines: List[str] = []
    if STATE.active_plan:
        guests_by_t: Dict[str, List[Guest]] = {}
        for g in STATE.problem.guests:
            a = STATE.active_plan.assignments.get(g.id)
            if a:
                guests_by_t.setdefault(a.tableId, []).append(g)
        for t in STATE.derived_tables:
            gs = sorted(guests_by_t.get(t.id, []), key=lambda x: STATE.active_plan.assignments[x.id].seatIndex)
            if not gs:
                continue
            lines.append(f"=== {t.name} (Tier {t.tier}, Warmth {t.warmth}/10) ===")
            for g in gs:
                s = STATE.active_plan.assignments[g.id].seatIndex + 1
                lines.append(f"  Seat #{s}: {g.name} [{g.meal}]")
            lines.append("")
    return PlainTextResponse("\n".join(lines), media_type="text/plain", headers={"Content-Disposition": "attachment; filename=table-cards.txt"})


@app.get("/api/exports/seating-chart.pdf")
def export_seating_pdf() -> Response:
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=landscape(letter))
    c.setFont("Helvetica-Bold", 15)
    c.drawString(36, 570, f"{STATE.problem.eventName} — Seating Chart")
    c.setFont("Helvetica", 10)
    y = 545
    if STATE.active_plan:
        sb = STATE.active_plan.scoreBreakdown
        c.drawString(36, y, f"Version v{STATE.active_plan.versionNumber} | Min Norm Warmth: {sb.minNormalizedWarmth} | Gini: {sb.warmthGini} | Slack: {sb.slackRatio}")
        y -= 24
        guests_by_t: Dict[str, List[Guest]] = {}
        for g in STATE.problem.guests:
            a = STATE.active_plan.assignments.get(g.id)
            if a:
                guests_by_t.setdefault(a.tableId, []).append(g)
        for t in STATE.derived_tables:
            gs = guests_by_t.get(t.id, [])
            if y < 55:
                c.showPage()
                c.setFont("Helvetica", 10)
                y = 560
            names = ", ".join(g.name for g in gs[:6]) + (f" (+{len(gs) - 6})" if len(gs) > 6 else "")
            c.drawString(36, y, f"{t.id} (Tier {t.tier}, W={t.warmth}): {names}")
            y -= 15
    c.save()
    return Response(content=buf.getvalue(), media_type="application/pdf", headers={"Content-Disposition": "attachment; filename=seating-chart.pdf"})


_WEB_DIST = ROOT / "web" / "dist"
if _WEB_DIST.exists():
    @app.get("/{full_path:path}")
    def serve_spa(full_path: str) -> Response:
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="API route not found")
        candidate = (_WEB_DIST / full_path).resolve()
        try:
            candidate.relative_to(_WEB_DIST.resolve())
        except ValueError as exc:
            raise HTTPException(status_code=404, detail="Not found") from exc
        if full_path and candidate.is_file():
            return FileResponse(str(candidate))
        return FileResponse(str(_WEB_DIST / "index.html"))
