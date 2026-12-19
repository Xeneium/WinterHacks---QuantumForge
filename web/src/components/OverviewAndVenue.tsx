import React, { Suspense, useMemo, useState } from "react";
import {
  Accessibility,
  AlertTriangle,
  Armchair,
  ArrowUpRight,
  Box,
  CheckCircle2,
  Flame,
  HeartHandshake,
  MessageSquareText,
  Play,
  ShieldCheck,
  Snowflake,
  Sparkles,
  Users,
  Wind,
} from "lucide-react";
import { SeatingPlan, SeatingProblem, TableDerived, Venue } from "../generated/types";
import { computeLegendCounts, TableCategory } from "../lib/hallData";
import { Screen, QuickIntent } from "./AppShell";
import { HallMap2D } from "./HallMap2D";
import { TableDetailPanel } from "./TableDetailPanel";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card, CardContent } from "./ui/card";

const PlateHallView = React.lazy(() => import("./PlateHallView"));

interface OverviewAndVenueProps {
  mode: "overview" | "venue";
  problem: SeatingProblem;
  derivedTables: TableDerived[];
  activePlan: SeatingPlan | null;
  pendingDiagnosis: any | null;
  runState: { stage: string; status: string };
  busy: boolean;
  selectedTableId?: string | null;
  onSelectTable?: (tableId: string) => void;
  onSolve: () => Promise<void>;
  onSaveVenue: (venue: Venue) => Promise<void>;
  onApplyRelaxation: (kind: string, params: Record<string, unknown>) => Promise<void>;
  onNavigate?: (s: Screen) => void;
  onQuickIntent?: (intent: QuickIntent) => void;
  hasPendingChange?: boolean;
}

export const OverviewAndVenue: React.FC<OverviewAndVenueProps> = ({
  mode,
  problem,
  derivedTables,
  activePlan,
  pendingDiagnosis,
  runState,
  busy,
  selectedTableId: controlledSelectedId,
  onSelectTable: controlledOnSelect,
  onSolve,
  onSaveVenue,
  onApplyRelaxation,
  onNavigate,
  onQuickIntent,
  hasPendingChange = false,
}) => {
  const [localSelectedId, setLocalSelectedId] = useState<string | null>(
    derivedTables[16]?.id || derivedTables[0]?.id || null
  );
  const selectedTableId = controlledSelectedId !== undefined ? controlledSelectedId : localSelectedId;
  const setSelectedTableId = (id: string) => {
    setLocalSelectedId(id);
    controlledOnSelect?.(id);
  };
  const [categoryFilter, setCategoryFilter] = useState<TableCategory | "all">("all");
  const [showTechStats, setShowTechStats] = useState(false);

  const counts = useMemo(() => computeLegendCounts(derivedTables), [derivedTables]);
  const hallCapacity = derivedTables.reduce((total, table) => total + (table.closed ? 0 : table.capacity), 0);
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

  const totalGuests = problem.guests.length;
  const seatedCount = activePlan ? Object.keys(activePlan.assignments).length : 0;
  const unseatedCount = activePlan ? Math.max(0, totalGuests - seatedCount) : null;
  const seatedPct = totalGuests > 0 && activePlan ? Math.round((seatedCount / totalGuests) * 100) : 0;

  const hardConflicts = activePlan
    ? activePlan.violations.filter((v) => v.severity === "HARD").length
    : null;

  const warmRequests = problem.guests.filter((g) => g.prefersWarm).length;
  const warmUnmet = activePlan?.warmRequestsUnmet ?? 0;
  const warmMet = activePlan ? Math.max(0, warmRequests - warmUnmet) : 0;
  const warmPct = warmRequests > 0 && activePlan ? Math.round((warmMet / warmRequests) * 100) : 0;

  const wheelchairGuests = problem.guests.filter((g) => g.wheelchair).length;
  const accessibleSlots = derivedTables
    .filter((t) => !t.closed && t.accessible)
    .reduce((sum, t) => sum + (t.wheelchairSlots ?? 2), 0);
  const usedWheelchairPct =
    accessibleSlots > 0 ? Math.min(100, Math.round((wheelchairGuests / accessibleSlots) * 100)) : 100;

  const conflictTableIds = new Set<string>();
  if (activePlan) {
    for (const v of activePlan.violations) {
      if (v.severity === "HARD" && v.tableIds) {
        for (const tid of v.tableIds) conflictTableIds.add(tid);
      }
    }
  }

  const toggleClosed = async (tableId: string) => {
    const nextTables = problem.venue.tables.map((t) =>
      t.id === tableId ? { ...t, closed: !t.closed } : t
    );
    await onSaveVenue({ ...problem.venue, tables: nextTables });
  };

  const toggleDraughtOverride = async (tableId: string) => {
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
    const nextFeatures = problem.venue.features.map((f) =>
      f.id === featureId ? { ...f, isOpen: !(f.isOpen ?? true) } : f
    );
    await onSaveVenue({ ...problem.venue, features: nextFeatures });
  };

  const doors = problem.venue.features.filter(
    (f) => f.kind === "door" || f.kind === "window" || f.kind === "tentFlap"
  );

  const gaugeR = 30;
  const gaugeCirc = 2 * Math.PI * gaugeR;
  const gaugeOffset = gaugeCirc * (1 - seatedPct / 100);

  return (
    <div className="space-y-6">
      {/* HERO WELCOME & ACTION BAND */}
      <section className="relative overflow-hidden rounded-3xl border border-gold-400/35 bg-gradient-to-br from-[#0F1B33] via-[#152544] to-[#1D3154] p-6 sm:p-7 text-ivory-50 shadow-[0_20px_50px_-24px_rgba(12,22,42,0.7)]">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-16 -top-20 h-64 w-64 rounded-full bg-[#D99B3D]/20 blur-3xl"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-24 left-1/3 h-56 w-56 rounded-full bg-[#4B7F52]/18 blur-3xl"
        />

        <div className="relative z-10 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
          <div className="flex items-start sm:items-center gap-5">
            {/* Circular Readiness Gauge */}
            <div className="relative shrink-0 h-20 w-20 flex items-center justify-center">
              <svg viewBox="0 0 76 76" className="h-20 w-20 -rotate-90">
                <circle cx="38" cy="38" r={gaugeR} fill="none" stroke="rgba(255,255,255,0.12)" strokeWidth="6" />
                <circle
                  cx="38"
                  cy="38"
                  r={gaugeR}
                  fill="none"
                  stroke={hardConflicts && hardConflicts > 0 ? "#F87171" : activePlan ? "#D9A441" : "#64748B"}
                  strokeWidth="6"
                  strokeLinecap="round"
                  strokeDasharray={gaugeCirc}
                  strokeDashoffset={gaugeOffset}
                  className="transition-all duration-700 ease-out"
                />
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
                <span className="font-serif text-lg font-bold tabular-nums leading-none text-white">
                  {activePlan ? `${seatedPct}%` : "—"}
                </span>
                <span className="mt-0.5 text-[9px] uppercase tracking-wider text-gold-300/85">
                  {activePlan ? "seated" : "draft"}
                </span>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-[0.2em] text-gold-300">
                  <Sparkles className="h-3 w-3" />
                  {mode === "overview" ? "Welcome to Baithak" : "Hall Layout Editor"}
                </span>
                {activePlan && (
                  <button
                    type="button"
                    onClick={() => setShowTechStats((v) => !v)}
                    title="Click to toggle technical solver metrics"
                    className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${
                      hardConflicts === 0
                        ? "bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/35 hover:bg-emerald-500/30"
                        : "bg-red-500/25 text-red-100 ring-1 ring-red-400/40"
                    }`}
                  >
                    <CheckCircle2 className="h-3 w-3" />
                    {hardConflicts === 0 ? "Plan verified" : "Needs attention"} · v{activePlan.versionNumber}
                  </button>
                )}
              </div>

              <h2 className="font-serif text-2xl sm:text-3xl font-semibold tracking-tight text-white">
                {activePlan
                  ? hardConflicts === 0
                    ? "Everyone has a seat — every family rule honored"
                    : `${hardConflicts} guest comfort rule(s) need attention`
                  : "Let’s arrange seats for everyone with care"}
              </h2>

              <p className="max-w-2xl text-sm text-ivory-200/85 leading-relaxed">
                {activePlan
                  ? `${warmMet} of ${warmRequests} warmth wishes matched near heaters — grandparents, elders, and wheelchair guests are safely placed first.`
                  : `Baithak automatically seats all ${totalGuests} guests across ${derivedTables.length} winter tables (${hallCapacity} places) while respecting heaters, draughts, wheelchair routes, and family relationships.`}
              </p>

              {showTechStats && activePlan && (
                <div className="pt-1 text-[11px] text-gold-300/80 tabular-nums">
                  Solver engine: {activePlan.status} in {activePlan.wallTimeSeconds?.toFixed(2)}s · Warm wishes unmet:{" "}
                  {warmUnmet}
                  {activePlan.warmRequestsBestBound != null ? ` (solver bound ${activePlan.warmRequestsBestBound}` : ""}
                  {activePlan.warmRequestLowerBound != null ? `, lower bound ${activePlan.warmRequestLowerBound})` : ")"}
                </div>
              )}
            </div>
          </div>

          {/* Primary CTA */}
          <div className="flex flex-col sm:flex-row lg:flex-col items-stretch sm:items-center lg:items-end gap-3 shrink-0">
            <Button
              size="lg"
              disabled={busy}
              onClick={onSolve}
              className="h-12 rounded-2xl bg-gradient-to-r from-[#E0A13D] to-[#C2781A] px-7 text-[15px] font-semibold text-[#0F1B33] shadow-[0_10px_28px_-8px_rgba(224,161,61,0.55)] hover:from-[#EAA946] hover:to-[#CE8120]"
            >
              <Play className="h-4 w-4 fill-current" />
              {busy ? "Arranging seats..." : activePlan ? "Re-generate plan" : "Generate plan"}
            </Button>

            {onNavigate && (
              <div className="flex flex-wrap justify-start lg:justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => onNavigate("plan")}
                  className="inline-flex items-center gap-1 rounded-full border border-white/15 bg-white/[0.08] px-3 py-1 text-[11px] font-medium text-ivory-100 transition hover:bg-white/15"
                >
                  <Wind className="h-3 w-3 text-gold-300" />
                  2D Map &amp; Moves
                </button>
                <button
                  type="button"
                  onClick={() => onQuickIntent ? onQuickIntent("tour-3d") : onNavigate("3d")}
                  className="inline-flex items-center gap-1 rounded-full border border-white/15 bg-white/[0.08] px-3 py-1 text-[11px] font-medium text-ivory-100 transition hover:bg-white/15"
                >
                  <Box className="h-3 w-3 text-gold-300" />
                  3D Hall Tour
                  <ArrowUpRight className="h-3 w-3 opacity-70" />
                </button>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* CLEAR 4-STEP INTERACTIVE PATHWAY (No searching!) */}
      {mode === "overview" && onNavigate && (
        <section aria-label="Wedding seating pathway" className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 px-1">
            <h3 className="font-serif text-lg font-semibold text-navy-900">
              How it works · Your 4-Step Pathway
            </h3>
            <span className="text-xs text-navy-700/65">
              Follow steps 1 → 4 or click any shortcut to jump right in.
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
            {/* Step 1: Guests & Rules */}
            <div className="rounded-2xl border border-[#E6DAC8] bg-white p-4 shadow-sm flex flex-col justify-between gap-3">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="rounded-full bg-sage-50 border border-emerald-200 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-sage-700">
                    Step 1 · Ready
                  </span>
                  <Users className="h-4 w-4 text-navy-700/60" />
                </div>
                <div className="font-serif text-base font-semibold text-navy-900">
                  Guests &amp; Family Rules
                </div>
                <p className="text-xs text-navy-700/75 leading-relaxed">
                  {totalGuests} guests · {problem.rules.keepApart?.length ?? 0} keep-apart · {problem.rules.pins?.length ?? 0} VIP pins.
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5 pt-1">
                <Button size="sm" variant="outline" onClick={() => onNavigate("guests")} className="rounded-xl text-xs">
                  Guest List →
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => (onQuickIntent ? onQuickIntent("rules") : onNavigate("guests"))}
                  className="rounded-xl text-xs"
                >
                  Family Rules
                </Button>
              </div>
            </div>

            {/* Step 2: Generate & Inspect Plan */}
            <div
              className={`rounded-2xl border p-4 shadow-sm flex flex-col justify-between gap-3 ${
                !activePlan
                  ? "border-amberbrand-600 bg-gradient-to-br from-amber-50/80 to-white ring-1 ring-amber-300/60"
                  : "border-[#E6DAC8] bg-white"
              }`}
            >
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
                      activePlan
                        ? "bg-sage-50 border border-emerald-200 text-sage-700"
                        : "bg-amberbrand-600 text-white"
                    }`}
                  >
                    {activePlan ? "Step 2 · Done" : "Step 2 · Start Here"}
                  </span>
                  <Armchair className="h-4 w-4 text-amberbrand-700" />
                </div>
                <div className="font-serif text-base font-semibold text-navy-900">
                  2D, 3D &amp; Venue Surprises
                </div>
                <p className="text-xs text-navy-700/75 leading-relaxed">
                  See 2D/3D hall, click any table to inspect, move guests, or test a heater outage.
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5 pt-1">
                <Button size="sm" variant={activePlan ? "outline" : "default"} onClick={() => onNavigate("plan")} className="rounded-xl text-xs">
                  Open Seating Plan →
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => (onQuickIntent ? onQuickIntent("test-surprise") : onNavigate("plan"))}
                  className="rounded-xl text-xs"
                >
                  Test Heaters
                </Button>
              </div>
            </div>

            {/* Step 3: Late RSVPs & WhatsApp */}
            <div
              className={`rounded-2xl border p-4 shadow-sm flex flex-col justify-between gap-3 ${
                hasPendingChange
                  ? "border-amberbrand-600 bg-gradient-to-br from-amber-50/80 to-white ring-1 ring-amber-300/60"
                  : "border-[#E6DAC8] bg-white"
              }`}
            >
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
                      hasPendingChange
                        ? "bg-amberbrand-600 text-white"
                        : "bg-[#FAF5EC] border border-[#DFD2BC] text-navy-800"
                    }`}
                  >
                    {hasPendingChange ? "Step 3 · Waiting Approval" : "Step 3 · Day-Of"}
                  </span>
                  <MessageSquareText className="h-4 w-4 text-[#128C7E]" />
                </div>
                <div className="font-serif text-base font-semibold text-navy-900">
                  WhatsApp RSVPs &amp; Cards
                </div>
                <p className="text-xs text-navy-700/75 leading-relaxed">
                  Paste Hinglish RSVPs without reshuffling, or send Hindi invite cards to any family.
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5 pt-1">
                <Button
                  size="sm"
                  variant={hasPendingChange ? "default" : "outline"}
                  onClick={() => (onQuickIntent && !hasPendingChange ? onQuickIntent("whatsapp-rsvp") : onNavigate("changes"))}
                  className="rounded-xl text-xs"
                >
                  {hasPendingChange ? "Review Proposal →" : "Paste WhatsApp →"}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => (onQuickIntent ? onQuickIntent("share-card") : onNavigate("changes"))}
                  className="rounded-xl text-xs"
                >
                  Share Card
                </Button>
              </div>
            </div>

            {/* Step 4: Exports */}
            <div className="rounded-2xl border border-[#E6DAC8] bg-white p-4 shadow-sm flex flex-col justify-between gap-3">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
                      activePlan
                        ? "bg-sage-50 border border-emerald-200 text-sage-700"
                        : "bg-ivory-100 border border-[#DFD2BC] text-navy-700/60"
                    }`}
                  >
                    Step 4 · Day-Of Kit
                  </span>
                  <ShieldCheck className="h-4 w-4 text-sage-700" />
                </div>
                <div className="font-serif text-base font-semibold text-navy-900">
                  Print &amp; Vendor Sheets
                </div>
                <p className="text-xs text-navy-700/75 leading-relaxed">
                  Download hall PDF, caterer meal counts, usher guest lookup, and table cards.
                </p>
              </div>
              <div className="pt-1">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!activePlan}
                  onClick={() => onNavigate("export")}
                  className="rounded-xl text-xs"
                >
                  {activePlan ? "Open Downloads →" : "Complete Step 2 first"}
                </Button>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* FRIENDLY 4-CARD SUMMARY STRIP */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-2xl border border-[#E6DAC8] bg-white p-4 sm:p-5 shadow-[0_6px_22px_-12px_rgba(15,27,51,0.12)] flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-[0.1em] text-navy-700/70">
              Guests Seated
            </span>
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-50 text-amberbrand-700 ring-1 ring-amber-200/80">
              <Armchair className="h-4 w-4" />
            </span>
          </div>
          <div>
            <div className="flex items-baseline gap-1.5 font-serif text-3xl font-semibold tabular-nums text-navy-900">
              {activePlan ? seatedCount : "Not run"}
              <span className="font-sans text-xs font-medium text-navy-700/60">of {totalGuests} invited</span>
            </div>
            <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-ivory-200">
              <div
                className="h-full rounded-full bg-navy-900 transition-all duration-500"
                style={{ width: `${seatedPct}%` }}
              />
            </div>
          </div>
        </div>

        <div className="rounded-2xl border border-[#E6DAC8] bg-white p-4 sm:p-5 shadow-[0_6px_22px_-12px_rgba(15,27,51,0.12)] flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-[0.1em] text-navy-700/70">
              Near Heaters
            </span>
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-100/80 text-amberbrand-700 ring-1 ring-amber-200">
              <Flame className="h-4 w-4" />
            </span>
          </div>
          <div>
            <div className="flex items-baseline gap-1.5 font-serif text-3xl font-semibold tabular-nums text-navy-900">
              {activePlan ? `${warmPct}%` : `${counts.warm}`}
              <span className="font-sans text-xs font-medium text-navy-700/60">
                {activePlan ? `${warmMet} of ${warmRequests} wishes` : "cozy warm tables"}
              </span>
            </div>
            <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-amber-100">
              <div
                className="h-full rounded-full bg-amberbrand-600 transition-all duration-500"
                style={{
                  width: `${
                    activePlan ? warmPct : Math.round((counts.warm / Math.max(1, counts.totalTables)) * 100)
                  }%`,
                }}
              />
            </div>
          </div>
        </div>

        <div className="rounded-2xl border border-[#E6DAC8] bg-white p-4 sm:p-5 shadow-[0_6px_22px_-12px_rgba(15,27,51,0.12)] flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-[0.1em] text-navy-700/70">
              Wheelchair-Ready
            </span>
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-50 text-sage-700 ring-1 ring-emerald-200">
              <Accessibility className="h-4 w-4" />
            </span>
          </div>
          <div>
            <div className="flex items-baseline gap-1.5 font-serif text-3xl font-semibold tabular-nums text-navy-900">
              {counts.accessible}
              <span className="font-sans text-xs font-medium text-navy-700/60">
                tables · {wheelchairGuests} of {accessibleSlots} spots used
              </span>
            </div>
            <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-emerald-100">
              <div
                className="h-full rounded-full bg-sage-600 transition-all duration-500"
                style={{ width: `${usedWheelchairPct}%` }}
              />
            </div>
          </div>
        </div>

        <div
          className={`rounded-2xl border p-4 sm:p-5 shadow-[0_6px_22px_-12px_rgba(15,27,51,0.12)] flex flex-col justify-between gap-3 ${
            hardConflicts && hardConflicts > 0
              ? "border-red-300 bg-red-50/75"
              : "border-emerald-200/90 bg-gradient-to-br from-white to-sage-50/70"
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-[0.1em] text-navy-700/70">
              Comfort &amp; Safety
            </span>
            <span
              className={`flex h-8 w-8 items-center justify-center rounded-xl ring-1 ${
                hardConflicts && hardConflicts > 0
                  ? "bg-red-100 text-red-700 ring-red-200"
                  : "bg-sage-100 text-sage-700 ring-emerald-200"
              }`}
            >
              {hardConflicts && hardConflicts > 0 ? (
                <AlertTriangle className="h-4 w-4" />
              ) : (
                <ShieldCheck className="h-4 w-4" />
              )}
            </span>
          </div>
          <div>
            <div className="flex items-baseline gap-2 font-serif text-3xl font-semibold tabular-nums text-navy-900">
              {hardConflicts !== null ? hardConflicts : "—"}
              <span className="font-sans text-xs font-medium text-navy-700/60">
                {unseatedCount !== null
                  ? hardConflicts === 0
                    ? "issues found"
                    : "conflicts to fix"
                  : "awaiting plan"}
              </span>
            </div>
            <div className="mt-2.5 text-[11px] font-medium text-sage-700 flex items-center gap-1">
              <HeartHandshake className="h-3.5 w-3.5 shrink-0" />
              {hardConflicts === 0 && activePlan
                ? "All mandatory rules double-checked"
                : hardConflicts && hardConflicts > 0
                ? "Click Test Surprises or Seating Plan to fix"
                : "Elders, ramp & keep-apart protected"}
            </div>
          </div>
        </div>
      </div>

      {/* Infeasible / Unknown Banner */}
      {pendingDiagnosis && (runState.status === "WAITING_RELAXATION" || runState.status === "UNKNOWN") && (
        <Card className="border-red-300 bg-red-50">
          <CardContent className="p-5 space-y-3">
            <div className="flex items-center gap-2 text-red-800 font-semibold">
              <AlertTriangle className="h-5 w-5" />
              {runState.status === "UNKNOWN"
                ? "Took too long to finish automatically — please choose a small adjustment below"
                : "Every seat couldn’t fit under the current strict rules"}
            </div>
            <p className="text-sm text-red-900/90">{pendingDiagnosis.summary}</p>
            {(pendingDiagnosis.suggestions || []).length > 0 && (
              <div className="flex flex-wrap gap-2">
                {(pendingDiagnosis.suggestions || []).map((sug: any) => (
                  <Button
                    key={sug.id}
                    size="sm"
                    disabled={busy}
                    onClick={() => onApplyRelaxation(sug.kind, sug.params || {})}
                  >
                    {sug.title}
                  </Button>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Gallery Floor Plan Studio Split */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <div className="xl:col-span-8 overflow-hidden rounded-3xl border border-[#DFD2BC] bg-white shadow-[0_14px_38px_-18px_rgba(15,27,51,0.16)]">
          {/* Friendly Filter Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EFE5D5] bg-[#FAF5EC] px-4 py-3 sm:px-5">
            <div className="flex items-center gap-2.5">
              <span className="h-2 w-2 rounded-full bg-amberbrand-600" />
              <span className="text-xs font-bold uppercase tracking-[0.12em] text-navy-900">
                {mode === "overview" ? "Winter Hall Map" : "Edit Tables & Doors"}
              </span>
              <span className="hidden sm:inline text-xs text-navy-700/60 tabular-nums">
                {derivedTables.length} tables · {hallCapacity} seats
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <button
                type="button"
                onClick={() => setCategoryFilter("all")}
                className={`rounded-full px-2.5 py-1 font-semibold transition ${
                  categoryFilter === "all"
                    ? "bg-navy-900 text-ivory-50 shadow-sm"
                    : "bg-white text-navy-800 border border-[#DFD2BC] hover:bg-ivory-100"
                }`}
              >
                All ({counts.totalTables})
              </button>
              <button
                type="button"
                onClick={() => setCategoryFilter(categoryFilter === "warm" ? "all" : "warm")}
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 font-semibold transition ${
                  categoryFilter === "warm"
                    ? "bg-amberbrand-600 text-white shadow-sm"
                    : "border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
                }`}
              >
                <Flame className="h-3 w-3" /> Warm ({counts.warm})
              </button>
              <button
                type="button"
                onClick={() => setCategoryFilter(categoryFilter === "draughty" ? "all" : "draughty")}
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 font-semibold transition ${
                  categoryFilter === "draughty"
                    ? "bg-sky-700 text-white shadow-sm"
                    : "border border-sky-300 bg-sky-50 text-sky-900 hover:bg-sky-100"
                }`}
              >
                <Snowflake className="h-3 w-3" /> Draughty ({counts.draughty})
              </button>
              <button
                type="button"
                onClick={() => setCategoryFilter(categoryFilter === "accessible" ? "all" : "accessible")}
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 font-semibold transition ${
                  categoryFilter === "accessible"
                    ? "bg-sage-600 text-white shadow-sm"
                    : "border border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100"
                }`}
              >
                <Accessibility className="h-3 w-3" /> Accessible ({counts.accessible})
              </button>
              <button
                type="button"
                onClick={() => setCategoryFilter(categoryFilter === "normal" ? "all" : "normal")}
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 font-semibold transition ${
                  categoryFilter === "normal"
                    ? "bg-navy-700 text-white shadow-sm"
                    : "border border-[#DFD2BC] bg-ivory-100 text-navy-800 hover:bg-ivory-200"
                }`}
              >
                <Armchair className="h-3 w-3" /> Normal ({counts.normal})
              </button>
            </div>
          </div>

          <div className={mode === "venue" ? "p-3 sm:p-4 studio-blueprint-bg" : "bg-[#FAF5EC]"}>
            {mode === "venue" ? (
              <HallMap2D
                tables={derivedTables}
                features={problem.venue.features}
                guests={problem.guests}
                activePlan={activePlan}
                selectedTableId={selectedTableId}
                onSelectTable={setSelectedTableId}
                categoryFilter={categoryFilter}
                onChangeFilter={setCategoryFilter}
                conflictTableIds={conflictTableIds}
                showLegend={false}
              />
            ) : (
              <Suspense
                fallback={
                  <div className="aspect-video flex items-center justify-center bg-ivory-100 text-navy-800 text-sm">
                    Loading hall view...
                  </div>
                }
              >
                <PlateHallView
                  variant="overview"
                  tables={derivedTables}
                  features={problem.venue.features}
                  activePlan={activePlan}
                  selectedTableId={selectedTableId}
                  onSelectTable={setSelectedTableId}
                  categoryFilter={categoryFilter}
                  onChangeFilter={setCategoryFilter}
                  conflictTableIds={conflictTableIds}
                  showLegend={false}
                />
              </Suspense>
            )}
          </div>

          {mode === "overview" && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#EFE5D5] bg-gradient-to-r from-[#FFFDF9] to-[#FBF3E4] px-5 py-3.5">
              <div className="flex items-center gap-2 text-xs text-navy-800">
                <Badge variant="neutral" className="font-semibold">Tip</Badge>
                Click any numbered table on the picture to see who sits there and why it fits them.
              </div>
              {onNavigate && (
                <button
                  type="button"
                  onClick={() => onNavigate("plan")}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-amberbrand-700 hover:text-amber-900"
                >
                  Open seating &amp; move guests <ArrowUpRight className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}

          {mode === "venue" && doors.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#EFE5D5] bg-[#FFFDF9] px-5 py-3.5">
              <div>
                <div className="text-xs font-semibold text-navy-900">
                  Doors &amp; Cold Air Sources
                </div>
                <div className="text-[11px] text-navy-700/65">
                  Toggle a door closed to remove nearby draught risk automatically.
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

        {/* Right Sticky Friendly Table Inspector */}
        <div className="xl:col-span-4 xl:sticky xl:top-20">
          <TableDetailPanel
            table={selectedTable}
            problem={problem}
            activePlan={activePlan}
            editableVenue={mode === "venue"}
            busy={busy}
            onPrevTable={goPrevTable}
            onNextTable={goNextTable}
            onToggleClosed={toggleClosed}
            onToggleDraughtOverride={toggleDraughtOverride}
            showPhoto={false}
          />
        </div>
      </div>
    </div>
  );
};
