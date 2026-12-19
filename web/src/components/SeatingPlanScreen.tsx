import React, { Suspense, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  ArrowRightLeft,
  Box,
  CheckCircle2,
  DoorClosed,
  DoorOpen,
  Flame,
  Hand,
  Map as MapIcon,
  Play,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  UserX,
  Wind,
  X,
  ZapOff,
} from "lucide-react";
import { ActiveDisruption } from "../amplifyClient";
import { Guest, RepairDiff, SeatingPlan, SeatingProblem, TableDerived, Venue } from "../generated/types";
import { classifyTable, formatTableLabel, TableCategory } from "../lib/hallData";
import { aggregateMoveArrows, computeZeroShuffleStats } from "../lib/moveArrows";
import { cn } from "../lib/utils";
import { HallMap2D } from "./HallMap2D";
import { TableDetailPanel } from "./TableDetailPanel";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";

const PlateHallView = React.lazy(() => import("./PlateHallView"));

interface SeatingPlanScreenProps {
  problem: SeatingProblem;
  derivedTables: TableDerived[];
  activePlan: SeatingPlan | null;
  pendingRepair?: SeatingPlan | null;
  activeDisruptions?: ActiveDisruption[];
  busy: boolean;
  initialRoomMode?: "2d" | "3d" | "edit";
  quickSignal?: { nonce: number; intent: string } | null;
  onSaveVenue?: (venue: Venue) => Promise<void>;
  onOpenFull3D?: () => void;
  onNextToChanges?: () => void;
  onSolve: () => Promise<void>;
  onValidateEdit: (guestId: string, targetTableId: string) => Promise<{ valid: boolean; violations: any[] }>;
  onCommitEdit: (guestId: string, targetTableId: string) => Promise<void>;
  onDisruption?: (kind: "HEATER_OUT" | "BARAAT_DOOR_OPEN" | "RESTORE", targetId?: string) => Promise<void>;
  onRebalanceDisruption?: () => Promise<void>;
  onDecideRepair?: (approved: boolean) => Promise<void>;
}

export const SeatingPlanScreen: React.FC<SeatingPlanScreenProps> = ({
  problem,
  derivedTables,
  activePlan,
  pendingRepair = null,
  activeDisruptions = [],
  busy,
  initialRoomMode = "2d",
  quickSignal,
  onSaveVenue,
  onOpenFull3D,
  onNextToChanges,
  onSolve,
  onValidateEdit,
  onCommitEdit,
  onDisruption,
  onRebalanceDisruption,
  onDecideRepair,
}) => {
  const [roomMode, setRoomMode] = useState<"2d" | "3d" | "edit">(initialRoomMode);
  const [selectedTableId, setSelectedTableId] = useState<string | null>(
    derivedTables[0]?.id || null
  );
  const [categoryFilter, setCategoryFilter] = useState<TableCategory | "all">("all");
  const [guestFilter, setGuestFilter] = useState("");
  const [moveGuestId, setMoveGuestId] = useState<string>(problem.guests[0]?.id || "");
  const [targetTableId, setTargetTableId] = useState<string>(derivedTables[0]?.id || "");
  const [mapPickMode, setMapPickMode] = useState(false);
  const [validationResult, setValidationResult] = useState<{
    guestId: string;
    targetTableId: string;
    valid: boolean;
    violations: any[];
  } | null>(null);
  const [showMissedWarm, setShowMissedWarm] = useState(false);

  const selectedIdx = derivedTables.findIndex((t) => t.id === selectedTableId);
  const selectedTable = selectedIdx >= 0 ? derivedTables[selectedIdx] : null;
  const goPrevTable = () => {
    if (derivedTables.length === 0) return;
    const nextIdx = selectedIdx <= 0 ? derivedTables.length - 1 : selectedIdx - 1;
    setSelectedTableId(derivedTables[nextIdx].id);
  };
  const goNextTable = () => {
    if (derivedTables.length === 0) return;
    const nextIdx = selectedIdx >= derivedTables.length - 1 ? 0 : selectedIdx + 1;
    setSelectedTableId(derivedTables[nextIdx].id);
  };

  const tableMap = useMemo(() => new Map(derivedTables.map((t) => [t.id, t])), [derivedTables]);
  const partyMap = useMemo(() => new Map(problem.parties.map((p) => [p.id, p.name])), [problem.parties]);
  const guestMap = useMemo(() => new Map(problem.guests.map((g) => [g.id, g])), [problem.guests]);

  const filteredMoveGuests = useMemo(() => {
    const q = guestFilter.trim().toLowerCase();
    if (!q) return problem.guests;
    return problem.guests.filter((g) => {
      const pname = (partyMap.get(g.partyId) || "").toLowerCase();
      return g.name.toLowerCase().includes(q) || pname.includes(q);
    });
  }, [problem.guests, guestFilter, partyMap]);

  const unseatedGuests = useMemo(() => {
    if (!activePlan) return problem.guests;
    return problem.guests.filter((g) => !activePlan.assignments[g.id]);
  }, [activePlan, problem.guests]);

  const hardViolations = useMemo(
    () => activePlan?.violations.filter((v) => v.severity === "HARD") ?? [],
    [activePlan]
  );

  const conflictTableIds = useMemo(() => {
    const ids = new Set<string>();
    for (const v of hardViolations) {
      if (v.tableIds) {
        for (const tid of v.tableIds) ids.add(tid);
      }
    }
    return ids;
  }, [hardViolations]);

  const disruptedTableIds = useMemo(() => {
    const ids = new Set<string>();
    for (const d of activeDisruptions) {
      for (const tid of d.affectedTableIds || []) ids.add(tid);
    }
    return ids;
  }, [activeDisruptions]);

  const reviewPlan = pendingRepair || (activePlan?.diff ? activePlan : null);
  const reviewDiff = (reviewPlan?.diff as unknown as RepairDiff | null | undefined) ?? null;
  const moveArrows = useMemo(() => aggregateMoveArrows(reviewDiff), [reviewDiff]);
  const zeroShuffle = useMemo(
    () => computeZeroShuffleStats(reviewDiff, problem.guests),
    [reviewDiff, problem.guests]
  );
  const reviewHardCount = reviewPlan?.violations.filter((v) => v.severity === "HARD").length ?? 0;
  const heaterNorthOff = activeDisruptions.some((d) => d.kind === "HEATER_OUT" && d.targetId === "heater_n");
  const heaterEastOff = activeDisruptions.some((d) => d.kind === "HEATER_OUT" && d.targetId === "heater_e");
  const baraatDoorOpen = activeDisruptions.some((d) => d.kind === "BARAAT_DOOR_OPEN");
  const firstHeaterId = problem.venue.features.find((f) => f.kind === "heater")?.id || "heater_n";
  const secondHeaterId = problem.venue.features.filter((f) => f.kind === "heater")[1]?.id;
  const mainDoorId = problem.venue.features.find((f) => f.kind === "door")?.id || "main_door";

  const warmStats = useMemo(() => {
    const warmTables = derivedTables.filter((t) => !t.closed && classifyTable(t) === "warm");
    const warmSeats = warmTables.reduce((s, t) => s + t.capacity, 0);
    const warmRequests = problem.guests.filter((g) => g.prefersWarm);
    const missed: Array<{ guest: Guest; assignedTableId: string | null }> = [];
    if (activePlan) {
      const warmSet = new Set(warmTables.map((t) => t.id));
      for (const g of warmRequests) {
        const tid = activePlan.assignments[g.id]?.tableId || null;
        if (!tid || !warmSet.has(tid)) {
          missed.push({ guest: g, assignedTableId: tid });
        }
      }
    }
    return {
      warmSeats,
      totalRequests: warmRequests.length,
      missed,
    };
  }, [derivedTables, problem.guests, activePlan]);

  const validateAndRecordMove = async (gid: string, tid: string) => {
    if (!gid || !tid) return;
    const res = await onValidateEdit(gid, tid);
    setValidationResult({
      guestId: gid,
      targetTableId: tid,
      valid: res.valid,
      violations: res.violations,
    });
  };

  const handleCheckMove = async () => {
    await validateAndRecordMove(moveGuestId, targetTableId);
  };

  const handleConfirmMove = async () => {
    if (!validationResult || !validationResult.valid) return;
    await onCommitEdit(validationResult.guestId, validationResult.targetTableId);
    setSelectedTableId(validationResult.targetTableId);
    setValidationResult(null);
    setMapPickMode(false);
  };

  const handleStartMapMove = (guest: Guest) => {
    setMoveGuestId(guest.id);
    setValidationResult(null);
    setMapPickMode(true);
  };

  const handleSelectTableFromMap = async (tid: string) => {
    setSelectedTableId(tid);
    setTargetTableId(tid);
    if (mapPickMode && activePlan && moveGuestId) {
      await validateAndRecordMove(moveGuestId, tid);
    }
  };

  const movingGuest = guestMap.get(moveGuestId);
  const movingFromTable = activePlan && movingGuest ? activePlan.assignments[movingGuest.id]?.tableId : null;

  useEffect(() => {
    setRoomMode(initialRoomMode);
  }, [initialRoomMode]);

  useEffect(() => {
    if (!quickSignal) return;
    if (quickSignal.intent === "move-guest") {
      setRoomMode("2d");
      if (activePlan) setMapPickMode(true);
    } else if (quickSignal.intent === "edit-hall") {
      setRoomMode("edit");
      setMapPickMode(false);
    } else if (quickSignal.intent === "test-surprise") {
      setRoomMode("2d");
    } else if (quickSignal.intent === "tour-3d") {
      setRoomMode("3d");
      setMapPickMode(false);
    }
  }, [quickSignal?.nonce]);

  const doors = problem.venue.features.filter(
    (f) => f.kind === "door" || f.kind === "window" || f.kind === "tentFlap"
  );

  const toggleClosed = async (tableId: string) => {
    if (!onSaveVenue) return;
    const nextTables = problem.venue.tables.map((t) =>
      t.id === tableId ? { ...t, closed: !t.closed } : t
    );
    await onSaveVenue({ ...problem.venue, tables: nextTables });
  };

  const toggleDraughtOverride = async (tableId: string) => {
    if (!onSaveVenue) return;
    const derived = derivedTables.find((t) => t.id === tableId);
    const nextTables = problem.venue.tables.map((t) =>
      t.id === tableId
        ? {
            ...t,
            draughtRiskOverride:
              t.draughtRiskOverride == null ? !(derived?.draughtRisk ?? false) : null,
          }
        : t
    );
    await onSaveVenue({ ...problem.venue, tables: nextTables });
  };

  const toggleDoorOpen = async (featureId: string) => {
    if (!onSaveVenue) return;
    const nextFeatures = problem.venue.features.map((f) =>
      f.id === featureId ? { ...f, isOpen: !(f.isOpen ?? true) } : f
    );
    await onSaveVenue({ ...problem.venue, features: nextFeatures });
  };

  return (
    <div className="space-y-5">
      {/* Friendly Studio Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-serif text-3xl font-semibold tracking-tight text-navy-900">
              Seating Plan
            </h1>
            {activePlan && (
              <Badge
                variant={
                  activePlan.status === "OPTIMAL" || activePlan.status === "FEASIBLE"
                    ? "success"
                    : "danger"
                }
                className="px-2.5 py-1 text-xs"
              >
                {hardViolations.length === 0 ? "Verified plan" : `${hardViolations.length} issue(s)`} · v
                {activePlan.versionNumber}
              </Badge>
            )}
            {activePlan && (
              <button
                type="button"
                onClick={() => setShowMissedWarm((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-3 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100 transition"
              >
                <Flame className="h-3.5 w-3.5 text-amberbrand-600" />
                {warmStats.totalRequests - warmStats.missed.length} of {warmStats.totalRequests} near heaters
                {warmStats.missed.length > 0 && (
                  <span className="underline underline-offset-2 ml-0.5">
                    (see {warmStats.missed.length} waiting)
                  </span>
                )}
              </button>
            )}
          </div>
          <p className="text-xs sm:text-sm text-navy-700/75">
            Tap any table to see its guests &amp; reasons, click <strong>Move</strong> on a guest to switch tables safely, or test winter surprises below.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            onClick={onSolve}
            disabled={busy}
            className="h-10 rounded-xl bg-navy-900 px-5 text-ivory-50 hover:bg-navy-800 shadow-sm"
          >
            <Play className="h-3.5 w-3.5 fill-current text-gold-300" />
            {busy ? "Arranging..." : activePlan ? "Re-solve plan" : "Generate plan"}
          </Button>
          {onNextToChanges && (
            <Button
              variant="outline"
              onClick={onNextToChanges}
              className="h-10 rounded-xl px-4"
            >
              Next: Late RSVPs <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>
      </div>

      {/* Unified Room Mode Bar: 2D Map | 3D Tour | Doors & Tables */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex flex-wrap rounded-2xl border border-[#DFD2BC] bg-white p-1 shadow-2xs">
          <button
            type="button"
            onClick={() => setRoomMode("2d")}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition",
              roomMode === "2d"
                ? "bg-navy-900 text-ivory-50 shadow-sm"
                : "text-navy-800 hover:bg-[#FAF5EC]"
            )}
          >
            <MapIcon className="h-3.5 w-3.5" />
            2D Seating Map
          </button>
          <button
            type="button"
            onClick={() => {
              setRoomMode("3d");
              setMapPickMode(false);
            }}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition",
              roomMode === "3d"
                ? "bg-navy-900 text-ivory-50 shadow-sm"
                : "text-navy-800 hover:bg-[#FAF5EC]"
            )}
          >
            <Box className="h-3.5 w-3.5" />
            3D Hall Tour
          </button>
          {onSaveVenue && (
            <button
              type="button"
              onClick={() => {
                setRoomMode("edit");
                setMapPickMode(false);
              }}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition",
                roomMode === "edit"
                  ? "bg-navy-900 text-ivory-50 shadow-sm"
                  : "text-navy-800 hover:bg-[#FAF5EC]"
              )}
            >
              <DoorClosed className="h-3.5 w-3.5" />
              Edit Doors &amp; Closed Tables
            </button>
          )}
        </div>

        {roomMode === "3d" && onOpenFull3D && (
          <Button size="sm" variant="outline" onClick={onOpenFull3D} className="rounded-xl">
            <Box className="h-3.5 w-3.5" /> Open Full-Screen 3D (/3d)
          </Button>
        )}
      </div>

      {/* Expandable Warm-Seat Waiting Guests Drawer */}
      {showMissedWarm && activePlan && (
        <div className="rounded-2xl border border-amber-200 bg-white p-4 shadow-sm space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <div className="font-semibold text-navy-900 flex items-center gap-1.5">
              <Flame className="h-4 w-4 text-amberbrand-600" />
              Warm tables hold {warmStats.warmSeats} seats for {warmStats.totalRequests} wishes — grandparents &amp; high-need guests are seated near heaters first.
            </div>
            <button
              type="button"
              onClick={() => setShowMissedWarm(false)}
              className="text-amberbrand-700 font-semibold hover:underline shrink-0"
            >
              Hide
            </button>
          </div>
          {warmStats.missed.length === 0 ? (
            <p className="text-sage-700 font-medium">Every warmth preference was placed right next to a heater.</p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-36 overflow-y-auto">
              {warmStats.missed.map(({ guest, assignedTableId }) => (
                <div
                  key={guest.id}
                  className="flex items-center justify-between rounded-lg border border-amber-100 bg-amber-50/50 px-2.5 py-1.5"
                >
                  <span className="truncate font-medium text-navy-900">
                    {guest.name} <span className="text-navy-700/60">({partyMap.get(guest.partyId) || guest.partyId})</span>
                  </span>
                  <span className="shrink-0 ml-2 font-semibold text-amberbrand-700">
                    {assignedTableId ? formatTableLabel(assignedTableId) : "Unseated"}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Friendly Dark Playground: What-If Venue Surprises */}
      {onDisruption && (
        <section
          data-testid="disruption-bar"
          className="overflow-hidden rounded-2xl border border-[#243554] bg-gradient-to-r from-[#0F1B33] via-[#13223F] to-[#0F1B33] text-ivory-50 shadow-[0_14px_34px_-16px_rgba(15,27,51,0.55)]"
        >
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 px-4 py-3.5 sm:px-5">
            <div className="flex items-center gap-3 min-w-0">
              <span
                className={cn(
                  "flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border",
                  activeDisruptions.length > 0
                    ? "border-red-400/50 bg-red-500/20 text-red-200"
                    : "border-gold-400/35 bg-gold-400/15 text-gold-300"
                )}
              >
                <Wind className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-bold uppercase tracking-[0.12em] text-ivory-50">
                    What-If Venue Playground
                  </span>
                  <span
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-semibold",
                      activeDisruptions.length > 0
                        ? "bg-red-500/25 text-red-100 ring-1 ring-red-400/40"
                        : "bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/30"
                    )}
                  >
                    <span
                      className={cn(
                        "h-1.5 w-1.5 rounded-full",
                        activeDisruptions.length > 0 ? "bg-red-400 animate-ping" : "bg-emerald-400"
                      )}
                    />
                    {activeDisruptions.length > 0
                      ? `${activeDisruptions.length} surprise active · ${disruptedTableIds.size} table(s) affected`
                      : "All doors & heaters steady"}
                  </span>
                </div>
                <p className="mt-0.5 text-[11px] text-ivory-200/70">
                  Simulate a heater going out or the baraat door opening — watch affected tables pulse, then fix with minimum moves.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant={heaterNorthOff ? "destructive" : "ghost"}
                disabled={busy}
                onClick={() => onDisruption("HEATER_OUT", firstHeaterId)}
                className={cn(
                  "rounded-xl border text-xs",
                  !heaterNorthOff &&
                    "border-white/15 bg-white/[0.07] text-ivory-100 hover:bg-white/15 hover:text-white"
                )}
              >
                <ZapOff className="h-3.5 w-3.5" />
                {heaterNorthOff ? "North Heater Offline (On)" : "North Heater Out"}
              </Button>
              {secondHeaterId && (
                <Button
                  size="sm"
                  variant={heaterEastOff ? "destructive" : "ghost"}
                  disabled={busy}
                  onClick={() => onDisruption("HEATER_OUT", secondHeaterId)}
                  className={cn(
                    "rounded-xl border text-xs",
                    !heaterEastOff &&
                      "border-white/15 bg-white/[0.07] text-ivory-100 hover:bg-white/15 hover:text-white"
                  )}
                >
                  <ZapOff className="h-3.5 w-3.5" />
                  {heaterEastOff ? "East Heater Offline (On)" : "East Heater Out"}
                </Button>
              )}
              <Button
                size="sm"
                variant={baraatDoorOpen ? "destructive" : "ghost"}
                disabled={busy}
                onClick={() => onDisruption("BARAAT_DOOR_OPEN", mainDoorId)}
                className={cn(
                  "rounded-xl border text-xs",
                  !baraatDoorOpen &&
                    "border-white/15 bg-white/[0.07] text-ivory-100 hover:bg-white/15 hover:text-white"
                )}
              >
                <DoorOpen className="h-3.5 w-3.5" />
                {baraatDoorOpen ? "Baraat Door Open (On)" : "Open Baraat Door"}
              </Button>

              {onRebalanceDisruption && activePlan && (hardViolations.length > 0 || activeDisruptions.length > 0) && (
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={onRebalanceDisruption}
                  className="rounded-xl bg-gradient-to-r from-[#E0A13D] to-[#C2781A] text-[#0F1B33] font-semibold hover:from-[#EAA946] hover:to-[#CE8120]"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  {busy ? "Fixing..." : "Rebalance Minimal Moves"}
                </Button>
              )}

              {activeDisruptions.length > 0 && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => onDisruption("RESTORE")}
                  className="rounded-xl border border-white/20 text-ivory-100 hover:bg-white/15 hover:text-white"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Restore Hall
                </Button>
              )}
            </div>
          </div>

          {/* Honest Zero-Shuffle Pledge Telemetry Strip */}
          {zeroShuffle && reviewDiff && (
            <div
              data-testid="zero-shuffle-badge"
              className="flex flex-wrap items-center justify-between gap-3 border-t border-emerald-400/25 bg-emerald-950/60 px-4 py-3 sm:px-5 text-xs"
            >
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-emerald-50">
                <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-300">
                  <ShieldCheck className="h-4 w-4 shrink-0" />
                  Zero-Shuffle Pledge:
                </span>
                <span className="tabular-nums">
                  <strong className="text-white">{zeroShuffle.kept} / {zeroShuffle.totalExisting}</strong> existing guests kept at their promised table
                </span>
                {reviewDiff.addedGuestCount > 0 && (
                  <>
                    <span className="text-emerald-300/40">•</span>
                    <span className="tabular-nums">
                      <strong className="text-emerald-200">+{reviewDiff.addedGuestCount}</strong> new RSVP guest(s) placed
                    </span>
                  </>
                )}
                <span className="text-emerald-300/40">•</span>
                <span className="tabular-nums">
                  <strong className="text-amber-200">{zeroShuffle.movedGuests}</strong> moved ({zeroShuffle.movedParties}{" "}
                  {zeroShuffle.movedParties === 1 ? "party" : "parties"})
                </span>
                <span className="text-emerald-300/40">•</span>
                <span className="tabular-nums">
                  <strong className="text-white">{zeroShuffle.movedColdCount}</strong> cold-sensitive relocated
                </span>
                <span className="text-emerald-300/40">•</span>
                <span className="tabular-nums">
                  <strong className={reviewHardCount === 0 ? "text-emerald-300" : "text-red-300"}>
                    {reviewHardCount}
                  </strong>{" "}
                  hard rules broken
                </span>
              </div>

              {pendingRepair && onDecideRepair && (
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    disabled={busy || reviewHardCount > 0}
                    onClick={() => onDecideRepair(true)}
                    className="rounded-lg bg-emerald-500 text-navy-950 font-semibold hover:bg-emerald-400"
                  >
                    Approve Change
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => onDecideRepair(false)}
                    className="rounded-lg border border-white/20 text-ivory-100 hover:bg-white/10 hover:text-white"
                  >
                    Discard
                  </Button>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* Hard-rule conflicts alert strip */}
      {hardViolations.length > 0 && (
        <div className="rounded-2xl border border-red-300 bg-red-50/90 px-4 py-3 text-xs text-red-900 space-y-1">
          <div className="flex items-center gap-2 font-semibold text-red-800">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            {hardViolations.length} comfort or safety rule(s) need attention (highlighted in red on the map)
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-0.5 pl-6">
            {hardViolations.slice(0, 8).map((v, idx) => (
              <div key={idx} className="truncate">• {v.message}</div>
            ))}
            {hardViolations.length > 8 && (
              <div className="font-semibold text-red-800">…and {hardViolations.length - 8} more</div>
            )}
          </div>
        </div>
      )}

      {/* Active Click-to-Move Banner right above the map */}
      {mapPickMode && movingGuest && (
        <div className="rounded-2xl border-2 border-amberbrand-600 bg-gradient-to-r from-amber-50 to-[#FFFDF9] p-4 shadow-md space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-amberbrand-600 text-white shrink-0">
                <Hand className="h-4 w-4" />
              </span>
              <div>
                <div className="font-semibold text-navy-900 text-sm">
                  Picking a new table for {movingGuest.name}
                  {movingFromTable && (
                    <span className="font-normal text-navy-700/75">
                      {" "}
                      (currently at {formatTableLabel(movingFromTable)})
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-navy-700/75">
                  Click any table on the floor plan below — we will check every rule before moving them.
                </div>
              </div>
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setMapPickMode(false);
                setValidationResult(null);
              }}
              className="rounded-xl"
            >
              <X className="h-3.5 w-3.5" /> Cancel move
            </Button>
          </div>

          {validationResult && (
            <div
              className={cn(
                "flex flex-wrap items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5",
                validationResult.valid
                  ? "border-emerald-300 bg-sage-50 text-sage-700"
                  : "border-red-300 bg-red-50 text-red-800"
              )}
            >
              {validationResult.valid ? (
                <>
                  <div className="flex items-center gap-2 font-semibold">
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    Safe! {movingGuest.name} can move to{" "}
                    {formatTableLabel(
                      tableMap.get(validationResult.targetTableId)?.id || validationResult.targetTableId
                    )}
                    .
                  </div>
                  <Button size="sm" variant="sage" disabled={busy} onClick={handleConfirmMove} className="rounded-xl">
                    Apply Move Here
                  </Button>
                </>
              ) : (
                <div className="space-y-1">
                  <div className="flex items-center gap-1.5 font-semibold">
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    Blocked at{" "}
                    {formatTableLabel(
                      tableMap.get(validationResult.targetTableId)?.id || validationResult.targetTableId
                    )}
                    :
                  </div>
                  {validationResult.violations.map((v, i) => (
                    <div key={i}>• {v.message}</div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* MAIN STUDIO CANVAS: Map (8) + Sticky Explainable Table Inspector (4) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <div className="xl:col-span-8 space-y-4">
          <div
            className={cn(
              "overflow-hidden rounded-3xl border bg-white shadow-[0_14px_38px_-18px_rgba(15,27,51,0.16)] transition",
              mapPickMode ? "border-amberbrand-600 ring-2 ring-amber-300/60" : "border-[#DFD2BC]"
            )}
          >
            {roomMode === "3d" ? (
              <div className="bg-[#FAF5EC]">
                <Suspense
                  fallback={
                    <div className="aspect-video flex items-center justify-center bg-ivory-100 text-navy-800 text-sm">
                      Loading 3D Hall Tour...
                    </div>
                  }
                >
                  <PlateHallView
                    variant="3d"
                    tables={derivedTables}
                    features={problem.venue.features}
                    activePlan={activePlan}
                    selectedTableId={selectedTableId}
                    onSelectTable={handleSelectTableFromMap}
                    categoryFilter={categoryFilter}
                    onChangeFilter={setCategoryFilter}
                    conflictTableIds={conflictTableIds}
                    showLegend
                  />
                </Suspense>
              </div>
            ) : (
              <div className="p-4 studio-blueprint-bg">
                <HallMap2D
                  tables={derivedTables}
                  features={problem.venue.features}
                  guests={problem.guests}
                  activePlan={activePlan}
                  selectedTableId={selectedTableId}
                  onSelectTable={handleSelectTableFromMap}
                  categoryFilter={categoryFilter}
                  onChangeFilter={setCategoryFilter}
                  conflictTableIds={conflictTableIds}
                  disruptedTableIds={disruptedTableIds}
                  moveArrows={moveArrows}
                />
              </div>
            )}

            {roomMode === "edit" && onSaveVenue && doors.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#EFE5D5] bg-[#FFFDF9] px-5 py-3.5">
                <div>
                  <div className="text-xs font-semibold text-navy-900">
                    Doors &amp; Cold Air Sources
                  </div>
                  <div className="text-[11px] text-navy-700/65">
                    Toggle doors open/closed here, or click any table and use Close Table / Mark Draughty in the right panel.
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {doors.map((d) => {
                    const open = d.isOpen ?? true;
                    return (
                      <Button
                        key={d.id}
                        size="sm"
                        variant={open ? "outline" : "sage"}
                        disabled={busy}
                        onClick={() => toggleDoorOpen(d.id)}
                      >
                        <Flame className="h-3.5 w-3.5" />
                        {d.name}: {open ? "Open (click to close)" : "Closed (click to open)"}
                      </Button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Searchable Quick Move & Rule Validator Dock */}
          <div className="rounded-3xl border border-[#DFD2BC] bg-white p-4 sm:p-5 shadow-[0_10px_28px_-16px_rgba(15,27,51,0.14)] space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-100 text-amberbrand-700">
                  <ArrowRightLeft className="h-4 w-4" />
                </span>
                <div>
                  <h3 className="font-serif text-base font-semibold leading-tight text-navy-900">
                    Move a Guest Safely
                  </h3>
                  <p className="text-[11px] text-navy-700/70">
                    Pick a guest here (or click <strong>Move</strong> on any guest card in the right panel) to check rules before moving.
                  </p>
                </div>
              </div>
              <Badge variant={activePlan && unseatedGuests.length === 0 ? "success" : "neutral"}>
                <UserX className="h-3 w-3" />
                {activePlan ? `${unseatedGuests.length} unseated` : "Not run"}
              </Badge>
            </div>

            {!activePlan ? (
              <p className="rounded-xl border border-[#EFE5D5] bg-[#FAF5EC] px-3 py-2.5 text-navy-700/75">
                Generate a seating plan first to move guests and inspect unseated status.
              </p>
            ) : (
              <>
                <div className="grid grid-cols-1 md:grid-cols-[1fr_1fr_auto] gap-3 items-end">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label htmlFor="move-guest-select" className="font-semibold text-navy-900">
                        Guest
                      </label>
                      <div className="relative w-40">
                        <Search className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 h-3 w-3 text-navy-700/45" />
                        <input
                          type="text"
                          aria-label="Filter guests in dropdown"
                          placeholder="Filter name..."
                          value={guestFilter}
                          onChange={(e) => {
                            const nextQ = e.target.value;
                            setGuestFilter(nextQ);
                            const q = nextQ.trim().toLowerCase();
                            const firstMatch = problem.guests.find(
                              (g) =>
                                g.name.toLowerCase().includes(q) ||
                                (partyMap.get(g.partyId) || "").toLowerCase().includes(q)
                            );
                            if (firstMatch) {
                              setMoveGuestId(firstMatch.id);
                              setValidationResult(null);
                            }
                          }}
                          className="h-6 w-full rounded-lg border border-[#E6DAC8] bg-[#FAF5EC] pl-6 pr-2 text-[11px]"
                        />
                      </div>
                    </div>
                    <select
                      id="move-guest-select"
                      className="h-10 w-full rounded-xl border border-[#DFD2BC] bg-[#FFFDF9] px-3 text-xs"
                      value={moveGuestId}
                      onChange={(e) => {
                        setMoveGuestId(e.target.value);
                        setValidationResult(null);
                      }}
                    >
                      {filteredMoveGuests.map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.name} (
                          {activePlan.assignments[g.id]
                            ? formatTableLabel(activePlan.assignments[g.id].tableId)
                            : "Unseated"}
                          )
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label htmlFor="move-table-select" className="block font-semibold text-navy-900 mb-1.5">
                      Target table
                    </label>
                    <select
                      id="move-table-select"
                      className="h-10 w-full rounded-xl border border-[#DFD2BC] bg-[#FFFDF9] px-3 text-xs"
                      value={targetTableId}
                      onChange={(e) => {
                        setTargetTableId(e.target.value);
                        setValidationResult(null);
                      }}
                    >
                      {derivedTables.map((t) => (
                        <option key={t.id} value={t.id}>
                          {formatTableLabel(t.id)} ({classifyTable(t)}
                          {t.closed ? " · CLOSED" : ""})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Button size="sm" variant="outline" disabled={busy} onClick={handleCheckMove} className="h-10 rounded-xl px-4">
                      Check move
                    </Button>
                    <Button
                      size="sm"
                      variant={mapPickMode ? "default" : "outline"}
                      disabled={busy}
                      onClick={() => setMapPickMode((v) => !v)}
                      className="h-10 rounded-xl px-3"
                      title="Click a table right on the hall map"
                    >
                      <Hand className="h-3.5 w-3.5" />
                      {mapPickMode ? "Picking..." : "Pick on map"}
                    </Button>
                    {validationResult?.valid && (
                      <Button size="sm" variant="sage" disabled={busy} onClick={handleConfirmMove} className="h-10 rounded-xl px-4">
                        Confirm move
                      </Button>
                    )}
                  </div>
                </div>

                {!mapPickMode && validationResult && (
                  <div
                    role="status"
                    className={cn(
                      "rounded-xl border p-3",
                      validationResult.valid
                        ? "border-emerald-200 bg-sage-50 text-sage-700"
                        : "border-red-200 bg-red-50 text-red-800"
                    )}
                  >
                    {validationResult.valid ? (
                      <div className="flex items-center gap-2 font-medium">
                        <CheckCircle2 className="h-4 w-4 shrink-0" />
                        <span>
                          Valid move to{" "}
                          {formatTableLabel(
                            tableMap.get(validationResult.targetTableId)?.id ||
                              validationResult.targetTableId
                          )}
                          . Click &ldquo;Confirm move&rdquo; to apply.
                        </span>
                      </div>
                    ) : (
                      <div className="space-y-1">
                        <div className="flex items-center gap-1.5 font-semibold">
                          <AlertTriangle className="h-4 w-4" />
                          Move blocked by mandatory rule:
                        </div>
                        {validationResult.violations.map((v, i) => (
                          <div key={i}>• {v.message}</div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {unseatedGuests.length > 0 && (
                  <div className="max-h-32 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1">
                    {unseatedGuests.map((g) => (
                      <div key={g.id} className="rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-red-900">
                        {g.name} ({partyMap.get(g.partyId) || g.partyId})
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        {/* Sticky Explainable Table Inspector */}
        <div className="xl:col-span-4 xl:sticky xl:top-20">
          <TableDetailPanel
            table={selectedTable}
            problem={problem}
            activePlan={activePlan}
            editableVenue={roomMode === "edit" && Boolean(onSaveVenue)}
            busy={busy}
            showPhoto={roomMode === "3d"}
            onPrevTable={goPrevTable}
            onNextTable={goNextTable}
            onToggleClosed={toggleClosed}
            onToggleDraughtOverride={toggleDraughtOverride}
            onMoveGuest={activePlan && roomMode !== "edit" ? handleStartMapMove : undefined}
            movingGuestId={mapPickMode ? moveGuestId : null}
          />
        </div>
      </div>
    </div>
  );
};
