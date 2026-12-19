import React, { useState } from "react";
import {
  Accessibility,
  AlertTriangle,
  Armchair,
  ArrowRightLeft,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Flame,
  HelpCircle,
  Lock,
  Snowflake,
  Unlock,
  Users,
  Wind,
} from "lucide-react";
import { Guest, SeatingPlan, SeatingProblem, TableDerived } from "../generated/types";
import { classifyTable, formatTableLabel, getRawTable, seatSummaryText } from "../lib/hallData";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";

interface TableDetailPanelProps {
  table: TableDerived | null;
  problem: SeatingProblem;
  activePlan: SeatingPlan | null;
  editableVenue?: boolean;
  busy?: boolean;
  onPrevTable?: () => void;
  onNextTable?: () => void;
  onToggleClosed?: (tableId: string) => void;
  onToggleDraughtOverride?: (tableId: string) => void;
  onMoveGuest?: (guest: Guest) => void;
  movingGuestId?: string | null;
  showPhoto?: boolean;
  embedded?: boolean;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] || "") + (parts[1]?.[0] || "")).toUpperCase() || "G";
}

function buildGuestReason(
  guest: Guest,
  table: TableDerived,
  partyName: string,
  storedExplanation?: string
): string {
  if (storedExplanation && storedExplanation.trim().length > 0) {
    return storedExplanation;
  }
  const reasons: string[] = [];
  if (guest.wheelchair && table.accessible) {
    reasons.push("On step-free wheelchair route with wider space");
  }
  if (guest.coldSensitive && !table.draughtRisk) {
    reasons.push("Kept away from open doors and cold draughts");
  }
  if (guest.prefersWarm && table.warmth >= 6) {
    reasons.push(`Warm zone near heaters (comfort ${table.warmth.toFixed(1)}/10)`);
  }
  if (partyName) {
    reasons.push(`Seated together with ${partyName}`);
  }
  return reasons.join(" · ") || "Balanced fit for capacity and family grouping";
}

export const TableDetailPanel: React.FC<TableDetailPanelProps> = ({
  table,
  problem,
  activePlan,
  editableVenue = false,
  busy = false,
  onPrevTable,
  onNextTable,
  onToggleClosed,
  onToggleDraughtOverride,
  onMoveGuest,
  movingGuestId = null,
  showPhoto = false,
  embedded = false,
}) => {
  const [expandedGuestId, setExpandedGuestId] = useState<string | null>(null);

  const shellClass = embedded
    ? "flex flex-col"
    : "overflow-hidden rounded-3xl border border-[#DFD2BC] bg-white shadow-[0_14px_38px_-18px_rgba(15,27,51,0.16)] flex flex-col";

  if (!table) {
    return (
      <div className={shellClass}>
        <div className="bg-[#0F1B33] px-5 py-4 text-ivory-50">
          <h3 className="font-serif text-xl font-semibold">Pick a table</h3>
        </div>
        <div className="p-5 text-sm text-navy-700/75 leading-relaxed">
          Tap any numbered table on the hall map to see who sits there, why this spot was chosen, and how warm or accessible it is.
        </div>
      </div>
    );
  }

  const cat = classifyTable(table);
  const rawTable = getRawTable(problem.venue.tables, table.id);

  const guestMap = new Map<string, Guest>(problem.guests.map((g) => [g.id, g]));
  const partyMap = new Map(problem.parties.map((p) => [p.id, p.name]));

  const seatedGuests: Array<{ guest: Guest; seatIndex: number }> = [];
  if (activePlan) {
    for (const [gid, asgn] of Object.entries(activePlan.assignments)) {
      if (asgn.tableId === table.id) {
        const g = guestMap.get(gid);
        if (g) seatedGuests.push({ guest: g, seatIndex: asgn.seatIndex });
      }
    }
    seatedGuests.sort((a, b) => a.seatIndex - b.seatIndex);
  }

  const tableViolations =
    activePlan?.violations.filter(
      (v) =>
        v.tableIds?.includes(table.id) ||
        v.guestIds?.some((gid) => seatedGuests.some((sg) => sg.guest.id === gid))
    ) ?? [];
  const hardViolations = tableViolations.filter((v) => v.severity === "HARD");
  const occupancyPct = activePlan
    ? Math.min(100, Math.round((seatedGuests.length / Math.max(1, table.capacity)) * 100))
    : 0;
  const warmthPct = Math.min(100, Math.max(5, Math.round((table.warmth / 10) * 100)));

  const typeBadge =
    cat === "warm" ? (
      <Badge variant="warm" className="border-amber-400/50 bg-amber-400/20 text-amber-100">
        <Flame className="h-3 w-3" /> Warm
      </Badge>
    ) : cat === "draughty" ? (
      <Badge variant="draughty" className="border-sky-300/50 bg-sky-400/20 text-sky-100">
        <Snowflake className="h-3 w-3" /> Draughty
      </Badge>
    ) : cat === "accessible" ? (
      <Badge variant="accessible" className="border-emerald-300/50 bg-emerald-400/20 text-emerald-100">
        <Accessibility className="h-3 w-3" /> Accessible
      </Badge>
    ) : (
      <Badge variant="normal" className="border-white/25 bg-white/10 text-ivory-100">
        <Armchair className="h-3 w-3" /> Normal
      </Badge>
    );

  const comfortHint =
    cat === "warm"
      ? "Cozy heater zone — ideal for elders & elders’ families"
      : cat === "accessible"
      ? "Step-free ramp access with extra wheelchair turning room"
      : cat === "draughty"
      ? "Near entrance airflow — kept free of cold-sensitive guests"
      : "Comfortable general zone";

  return (
    <div className={shellClass}>
      {/* Luxury Midnight Header Strip */}
      <div className="bg-gradient-to-br from-[#0F1B33] to-[#1A2B4C] px-5 py-4 text-ivory-50">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-serif text-2xl font-semibold tracking-tight text-white">
                {formatTableLabel(table.id)}
              </h3>
              {typeBadge}
              {table.closed && (
                <Badge variant="danger" className="border-red-300/60 bg-red-500/30 text-red-50">
                  <Lock className="h-3 w-3" /> Closed
                </Badge>
              )}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-ivory-200/75">
              <span>{seatSummaryText(table)}</span>
              <span>·</span>
              <span>Warmth tier {table.tier}</span>
            </div>
            <div className="mt-1 text-[11px] text-gold-300/90">{comfortHint}</div>
          </div>

          {(onPrevTable || onNextTable) && (
            <div className="inline-flex items-center rounded-full border border-white/15 bg-white/10 p-0.5 shrink-0">
              <button
                type="button"
                aria-label="Previous table"
                onClick={onPrevTable}
                className="rounded-full p-1 text-ivory-100 hover:bg-white/15"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button
                type="button"
                aria-label="Next table"
                onClick={onNextTable}
                className="rounded-full p-1 text-ivory-100 hover:bg-white/15"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="p-5 space-y-4 flex-1 flex flex-col justify-between">
        <div className="space-y-4">
          {showPhoto && (
            <div className="relative overflow-hidden rounded-xl border border-gold-300/70 bg-ivory-100">
              <img src="/3d/table-detail-photo.webp" alt="Illustrative wedding table setting" className="aspect-[16/9] w-full object-cover" />
              <span className="absolute bottom-2 left-2 rounded-full bg-ivory-50/95 px-2.5 py-1 text-[10px] font-medium text-navy-800 shadow-sm">
                Style preview · seating data below
              </span>
            </div>
          )}

          {/* Dual Meters: Occupancy & Warmth */}
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-2xl border border-[#EFE5D5] bg-[#FAF5EC] p-3">
              <div className="text-[10px] font-bold uppercase tracking-[0.1em] text-navy-700/65">
                Seated
              </div>
              <div className="mt-1 font-serif text-xl font-semibold tabular-nums text-navy-900">
                {activePlan ? `${seatedGuests.length} / ${table.capacity}` : `— / ${table.capacity}`}
              </div>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#E6DAC8]">
                <div
                  className="h-full rounded-full bg-sage-600 transition-all duration-300"
                  style={{ width: `${occupancyPct}%` }}
                />
              </div>
            </div>

            <div className="rounded-2xl border border-[#EFE5D5] bg-[#FAF5EC] p-3">
              <div className="text-[10px] font-bold uppercase tracking-[0.1em] text-navy-700/65">
                Cozy Score
              </div>
              <div className="mt-1 font-serif text-xl font-semibold tabular-nums text-navy-900">
                {table.warmth.toFixed(1)}
                <span className="ml-0.5 font-sans text-[11px] font-medium text-navy-700/50">/10</span>
              </div>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#E6DAC8]">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    table.draughtRisk ? "bg-sky-600" : table.warmth >= 6 ? "bg-amberbrand-600" : "bg-navy-700"
                  }`}
                  style={{ width: `${warmthPct}%` }}
                />
              </div>
            </div>
          </div>

          {/* Rule Status */}
          <div>
            {!activePlan ? (
              <div className="rounded-xl border border-[#E6DAC8] bg-ivory-50 px-3 py-2.5 text-xs text-navy-700/75">
                Click <strong>Generate plan</strong> on Overview to see guests seated here.
              </div>
            ) : hardViolations.length > 0 ? (
              <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-800 space-y-1">
                <div className="flex items-center gap-1.5 font-semibold">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  {hardViolations.length} comfort rule(s) need attention
                </div>
                {hardViolations.map((v, i) => (
                  <div key={i}>• {v.message}</div>
                ))}
              </div>
            ) : (
              <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-sage-50 px-3 py-2 text-xs font-semibold text-sage-700">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                Every safety &amp; comfort rule satisfied
              </div>
            )}
          </div>

          {/* Guest List with Why Here + Quick Move */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-[0.1em] text-navy-700/65">
              <span className="inline-flex items-center gap-1.5">
                <Users className="h-3.5 w-3.5" /> Guests Here
              </span>
              <span className="rounded-full bg-ivory-200 px-2 py-0.5 text-[10px] text-navy-800 tabular-nums">
                {seatedGuests.length}
              </span>
            </div>

            {!activePlan ? (
              <p className="text-xs text-navy-700/60 italic py-2">No guests assigned yet.</p>
            ) : seatedGuests.length === 0 ? (
              <p className="text-xs text-navy-700/60 italic py-2">This table is currently empty — open for late RSVPs.</p>
            ) : (
              <div className="max-h-72 overflow-y-auto space-y-1.5 pr-1">
                {seatedGuests.map(({ guest, seatIndex }) => {
                  const partyName = partyMap.get(guest.partyId) || "Family group";
                  const isExpanded = expandedGuestId === guest.id;
                  const isMoving = movingGuestId === guest.id;
                  const storedExp = activePlan.explanations?.[guest.id];
                  const storedText =
                    storedExp?.summary ||
                    (storedExp?.reasons && storedExp.reasons.length > 0
                      ? storedExp.reasons.join(" · ")
                      : undefined);
                  const whyText = buildGuestReason(guest, table, partyName, storedText);

                  return (
                    <div
                      key={guest.id}
                      className={`rounded-xl border transition ${
                        isMoving
                          ? "border-amberbrand-600 bg-amber-50/90 shadow-sm"
                          : "border-[#EFE5D5] bg-[#FFFDF9] hover:border-gold-300"
                      }`}
                    >
                      <div className="flex items-center justify-between px-2.5 py-2 text-xs gap-2">
                        <button
                          type="button"
                          onClick={() => setExpandedGuestId(isExpanded ? null : guest.id)}
                          title="Click to see why this guest sits here"
                          className="flex items-center gap-2.5 min-w-0 text-left flex-1"
                        >
                          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-navy-900 text-[10px] font-bold text-gold-300">
                            {getInitials(guest.name)}
                          </span>
                          <div className="min-w-0">
                            <div className="font-semibold text-navy-900 truncate flex items-center gap-1">
                              <span className="truncate">{guest.name}</span>
                              <HelpCircle className="h-3 w-3 shrink-0 text-navy-700/40" />
                            </div>
                            <div className="text-[10px] text-navy-700/65 truncate">
                              {partyName} · Seat {seatIndex + 1}
                            </div>
                          </div>
                        </button>

                        <div className="flex items-center gap-1 shrink-0">
                          {guest.wheelchair && (
                            <span title="Wheelchair space needed" className="flex h-6 w-6 items-center justify-center rounded-full bg-emerald-50 text-sage-700">
                              <Accessibility className="h-3.5 w-3.5" />
                            </span>
                          )}
                          {guest.coldSensitive && (
                            <span title="Needs warm / draught-free table" className="flex h-6 w-6 items-center justify-center rounded-full bg-amber-50 text-amberbrand-700">
                              <Flame className="h-3.5 w-3.5" />
                            </span>
                          )}
                          {onMoveGuest && (
                            <button
                              type="button"
                              onClick={() => onMoveGuest(guest)}
                              title="Pick another table for this guest on the map"
                              className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[10px] font-semibold transition ${
                                isMoving
                                  ? "bg-amberbrand-600 text-white"
                                  : "border border-[#DFD2BC] bg-white text-navy-800 hover:bg-amber-50 hover:border-amberbrand-600"
                              }`}
                            >
                              <ArrowRightLeft className="h-2.5 w-2.5" />
                              {isMoving ? "Picking..." : "Move"}
                            </button>
                          )}
                        </div>
                      </div>

                      {isExpanded && (
                        <div className="border-t border-[#EFE5D5] bg-[#FAF5EC] px-3 py-2 text-[11px] text-navy-800 leading-relaxed rounded-b-xl">
                          <strong className="text-amberbrand-700">Why here:</strong> {whyText}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Venue Controls when on Venue tab */}
        {editableVenue && rawTable && (
          <div className="pt-3 border-t border-[#EFE5D5] flex flex-wrap gap-2">
            <Button
              size="sm"
              variant={rawTable.closed ? "sage" : "destructive"}
              disabled={busy}
              onClick={() => onToggleClosed?.(rawTable.id)}
            >
              {rawTable.closed ? <Unlock className="h-3.5 w-3.5" /> : <Lock className="h-3.5 w-3.5" />}
              {rawTable.closed ? "Reopen Table" : "Close Table"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => onToggleDraughtOverride?.(rawTable.id)}
            >
              <Wind className="h-3.5 w-3.5" />
              {table.draughtRisk ? "Mark Warm / Safe" : "Mark Draughty"}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
};
