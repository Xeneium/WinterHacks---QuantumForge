"""Shared export generators (PDF, CSV, TXT), share card builder, and venue disruption helpers."""
from __future__ import annotations

import csv
import io
import math
from typing import Any, Dict, List, Optional, Tuple

from reportlab.lib.pagesizes import landscape, letter
from reportlab.pdfgen import canvas

from .generated_models import Guest, SeatingPlan, SeatingProblem, TableDerived
from .geometry import derive_tables
from .validator import validate_plan


def export_caterer_csv(
    problem: SeatingProblem,
    derived_tables: List[TableDerived],
    plan: Optional[SeatingPlan],
) -> str:
    if not plan:
        return "Table,GuestCount,Meals\n"
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["Table ID", "Table Name", "Guest Count", "VEG", "JAIN", "VEGAN", "NON_VEG", "KIDS"])
    guests_by_t: Dict[str, List[Guest]] = {}
    for g in problem.guests:
        a = plan.assignments.get(g.id)
        if a:
            guests_by_t.setdefault(a.tableId, []).append(g)
    for t in derived_tables:
        gs = guests_by_t.get(t.id, [])
        meals = {m: sum(1 for g in gs if (g.meal or "VEG") == m) for m in ("VEG", "JAIN", "VEGAN", "NON_VEG", "KIDS")}
        w.writerow([t.id, t.name, len(gs), meals["VEG"], meals["JAIN"], meals["VEGAN"], meals["NON_VEG"], meals["KIDS"]])
    return buf.getvalue()


def export_usher_csv(problem: SeatingProblem, plan: Optional[SeatingPlan]) -> str:
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["Guest Name", "Party", "Table", "Seat #", "Access Notes"])
    if plan:
        for g in sorted(problem.guests, key=lambda x: x.name):
            a = plan.assignments.get(g.id)
            notes = []
            if g.wheelchair:
                notes.append("Wheelchair (step-free aisle)")
            if g.coldSensitive:
                notes.append("Warm zone")
            w.writerow([g.name, g.partyId, a.tableId if a else "-", (a.seatIndex + 1) if a else "-", "; ".join(notes)])
    return buf.getvalue()


def export_table_cards_txt(
    problem: SeatingProblem,
    derived_tables: List[TableDerived],
    plan: Optional[SeatingPlan],
) -> str:
    lines: List[str] = []
    if plan:
        guests_by_t: Dict[str, List[Guest]] = {}
        for g in problem.guests:
            a = plan.assignments.get(g.id)
            if a:
                guests_by_t.setdefault(a.tableId, []).append(g)
        for t in derived_tables:
            gs = sorted(guests_by_t.get(t.id, []), key=lambda x: plan.assignments[x.id].seatIndex)
            if not gs:
                continue
            lines.append(f"=== {t.name} (Tier {t.tier}, Warmth {t.warmth}/10) ===")
            for g in gs:
                s = plan.assignments[g.id].seatIndex + 1
                lines.append(f"  Seat #{s}: {g.name} [{g.meal}]")
            lines.append("")
    return "\n".join(lines)


def export_seating_pdf_bytes(
    problem: SeatingProblem,
    derived_tables: List[TableDerived],
    plan: Optional[SeatingPlan],
) -> bytes:
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=landscape(letter))
    c.setFont("Helvetica-Bold", 15)
    c.drawString(36, 570, f"{problem.eventName} — Seating Chart")
    c.setFont("Helvetica", 10)
    y = 545
    if plan:
        sb = plan.scoreBreakdown
        c.drawString(
            36,
            y,
            f"Version v{plan.versionNumber} | Min Norm Warmth: {sb.minNormalizedWarmth} | Gini: {sb.warmthGini} | Slack: {sb.slackRatio}",
        )
        y -= 24
        guests_by_t: Dict[str, List[Guest]] = {}
        for g in problem.guests:
            a = plan.assignments.get(g.id)
            if a:
                guests_by_t.setdefault(a.tableId, []).append(g)
        for t in derived_tables:
            gs = guests_by_t.get(t.id, [])
            if y < 55:
                c.showPage()
                c.setFont("Helvetica", 10)
                y = 560
            names = ", ".join(g.name for g in gs[:6]) + (f" (+{len(gs) - 6})" if len(gs) > 6 else "")
            c.drawString(36, y, f"{t.id} (Tier {t.tier}, W={t.warmth}): {names}")
            y -= 15
    c.save()
    return buf.getvalue()


def recompute_disrupted_venue(
    problem: SeatingProblem,
    active_disruptions: List[Dict[str, Any]],
    baseline_overrides: Dict[str, Dict[str, Any]],
    active_plan: Optional[SeatingPlan] = None,
) -> Tuple[SeatingProblem, List[TableDerived], Optional[SeatingPlan], List[str]]:
    features = {f.id: f for f in problem.venue.features}
    impacted: set[str] = set()
    updated_tables = []

    for t in problem.venue.tables:
        base = baseline_overrides.get(t.id, {})
        base_w = base.get("warmthOverride", t.warmthOverride)
        base_d = base.get("draughtRiskOverride", t.draughtRiskOverride)
        cur_w = base_w if base_w is not None else 6.2
        cur_d = bool(base_d) if base_d is not None else False
        was_changed = False

        for d in active_disruptions:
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

    new_venue = problem.venue.model_copy(update={"tables": updated_tables})
    new_problem = problem.model_copy(update={"venue": new_venue})
    derived = derive_tables(new_problem)
    new_plan = active_plan
    if active_plan is not None:
        violations = validate_plan(new_problem, active_plan, derived)
        new_plan = active_plan.model_copy(update={"violations": violations})
    return new_problem, derived, new_plan, sorted(impacted)


def build_family_share_card(
    problem: SeatingProblem,
    plan: SeatingPlan,
    party_id: str,
    lang: str = "en",
) -> Optional[Dict[str, Any]]:
    derived = derive_tables(problem)
    table_map = {t.id: t for t in derived}
    party = next((p for p in problem.parties if p.id == party_id), None)
    if not party:
        return None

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
    has_warm = any(
        table_map[tid].tier == "A" and not table_map[tid].draughtRisk for tid in unique_tables if tid in table_map
    )

    if lang == "hi":
        route_note = (
            f"साइड रैंप (W) से प्रवेश करें → स्टेप-फ्री हरे रास्ते से {table_str} तक पहुँचें।"
            if needs_step_free
            else f"मुख्य प्रवेश द्वार से अंदर आकर सीधे {table_str} पर जाएँ।"
        )
        comfort_note = "यह टेबल गरम और हवा से सुरक्षित ज़ोन में है।" if has_warm else ""
        whatsapp_text = (
            f"नमस्ते {party.name}! {problem.eventName} में आपका स्वागत है।\n"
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
            f"Namaste {party.name}! Welcome to {problem.eventName}.\n"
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
        "eventName": problem.eventName,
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
