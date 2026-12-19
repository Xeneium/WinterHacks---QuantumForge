import React from "react";
import {
  Accessibility,
  AlertTriangle,
  Armchair,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Flame,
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
  showPhoto?: boolean;
  embedded?: boolean;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] || "") + (parts[1]?.[0] || "")).toUpperCase() || "G";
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
  showPhoto = false,
  embedded = false,
}) => {
  const shellClass = embedded
    ? "flex flex-col"
    : "overflow-hidden rounded-3xl border border-[#DFD2BC] bg-white shadow-[0_14px_38px_-18px_rgba(15,27,51,0.16)] flex flex-col";

  if (!table) {
    return (
      <div className={shellClass}>
        <div className="bg-[#0F1B33] px-5 py-4 text-ivory-50">
          <h3 className="font-serif text-xl font-semibold">Select a table</h3>
        </div>
        <div className="p-5 text-sm text-navy-700/75">
          Click any table on the hall map to inspect its warmth score, seat capacity, assigned guests, and rule compliance.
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
              <span>Tier {table.tier}</span>
              <span>·</span>
              <span>{seatSummaryText(table)}</span>
            </div>
          </div>

          {(onPrevTable || onNextTable) && (
            <div className="inline-flex items-center rounded-full border border-white/15 bg-white/10 p-0.5">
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

          {/* Dual Telemetry Meters: Occupancy & Warmth */}
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-2xl border border-[#EFE5D5] bg-[#FAF5EC] p-3">
              <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-navy-700/60">
                Occupancy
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
              <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-navy-700/60">
                Warmth Score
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
                Generate a seating plan to validate guest placements at this table.
              </div>
            ) : hardViolations.length > 0 ? (
              <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-800 space-y-1">
                <div className="flex items-center gap-1.5 font-semibold">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  {hardViolations.length} hard rule conflict(s)
                </div>
                {hardViolations.map((v, i) => (
                  <div key={i}>• {v.message}</div>
                ))}
              </div>
            ) : (
              <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-sage-50 px-3 py-2 text-xs font-semibold text-sage-700">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                All mandatory rules satisfied
              </div>
            )}
          </div>

          {/* Guest List with Initials Avatars */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-[0.12em] text-navy-700/65">
              <span className="inline-flex items-center gap-1.5">
                <Users className="h-3.5 w-3.5" /> Seated Guests
              </span>
              <span className="rounded-full bg-ivory-200 px-2 py-0.5 text-[10px] text-navy-800 tabular-nums">
                {seatedGuests.length}
              </span>
            </div>

            {!activePlan ? (
              <p className="text-xs text-navy-700/60 italic py-2">No plan generated yet.</p>
            ) : seatedGuests.length === 0 ? (
              <p className="text-xs text-navy-700/60 italic py-2">No guests assigned to this table.</p>
            ) : (
              <div className="max-h-64 overflow-y-auto space-y-1.5 pr-1">
                {seatedGuests.map(({ guest, seatIndex }) => (
                  <div
                    key={guest.id}
                    className="flex items-center justify-between rounded-xl border border-[#EFE5D5] bg-[#FFFDF9] px-2.5 py-2 text-xs transition hover:border-gold-300"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-navy-900 text-[10px] font-bold text-gold-300">
                        {getInitials(guest.name)}
                      </span>
                      <div className="min-w-0">
                        <div className="font-semibold text-navy-900 truncate">{guest.name}</div>
                        <div className="text-[10px] text-navy-700/65 truncate">
                          {partyMap.get(guest.partyId) || guest.partyId} · Seat {seatIndex + 1}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0 ml-2">
                      {guest.wheelchair && (
                        <span title="Wheelchair user" className="flex h-6 w-6 items-center justify-center rounded-full bg-emerald-50 text-sage-700">
                          <Accessibility className="h-3.5 w-3.5" />
                        </span>
                      )}
                      {guest.coldSensitive && (
                        <span title="Draught-sensitive" className="flex h-6 w-6 items-center justify-center rounded-full bg-amber-50 text-amberbrand-700">
                          <Flame className="h-3.5 w-3.5" />
                        </span>
                      )}
                    </div>
                  </div>
                ))}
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
              {rawTable.closed ? "Reopen Table" : "Close Table (H6)"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => onToggleDraughtOverride?.(rawTable.id)}
            >
              <Wind className="h-3.5 w-3.5" />
              {table.draughtRisk ? "Clear Draught" : "Mark Draughty"}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
};
