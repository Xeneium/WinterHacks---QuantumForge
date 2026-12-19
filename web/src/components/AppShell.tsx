import React from "react";
import {
  LayoutDashboard,
  Map as MapIcon,
  Users,
  SlidersHorizontal,
  Armchair,
  ArrowLeftRight,
  Box,
  Download,
  Sparkles,
  Check,
  Globe,
  LogOut,
  AlertTriangle,
  Database,
  Cloud,
} from "lucide-react";
import { cn } from "../lib/utils";
import { Lang } from "../i18n";

export type Screen = "overview" | "venue" | "3d" | "guests" | "rules" | "plan" | "changes" | "export";

interface AppShellProps {
  screen: Screen;
  onNavigate: (s: Screen) => void;
  eventName: string;
  guestCount: number;
  tableCount: number;
  totalCapacity: number;
  hasActivePlan: boolean;
  planStatus?: string | null;
  planVersion?: number | null;
  hardConflicts?: number;
  activeDisruptionsCount?: number;
  hasPendingChange: boolean;
  hasSavedVersions: boolean;
  hasRules: boolean;
  isAmplify: boolean;
  userEmail: string | null;
  lang: Lang;
  onToggleLang: () => void;
  onSignOut: () => void;
  children: React.ReactNode;
}

const NAV_ITEMS: Array<{ id: Screen; label: string; icon: React.ReactNode }> = [
  { id: "overview", label: "Overview", icon: <LayoutDashboard className="h-3.5 w-3.5" /> },
  { id: "venue", label: "2D Plan", icon: <MapIcon className="h-3.5 w-3.5" /> },
  { id: "3d", label: "3D Preview", icon: <Box className="h-3.5 w-3.5" /> },
  { id: "guests", label: "Guests", icon: <Users className="h-3.5 w-3.5" /> },
  { id: "rules", label: "Rules", icon: <SlidersHorizontal className="h-3.5 w-3.5" /> },
  { id: "plan", label: "Seating Plan", icon: <Armchair className="h-3.5 w-3.5" /> },
  { id: "changes", label: "Changes", icon: <ArrowLeftRight className="h-3.5 w-3.5" /> },
  { id: "export", label: "Exports", icon: <Download className="h-3.5 w-3.5" /> },
];

const STEPPER_ITEMS: Array<{ id: Screen; label: string }> = [
  { id: "venue", label: "Venue" },
  { id: "guests", label: "Guests" },
  { id: "rules", label: "Rules" },
  { id: "plan", label: "Solve" },
  { id: "changes", label: "Review" },
];

export const AppShell: React.FC<AppShellProps> = ({
  screen,
  onNavigate,
  eventName,
  guestCount,
  tableCount,
  totalCapacity,
  hasActivePlan,
  planStatus,
  planVersion,
  hardConflicts = 0,
  activeDisruptionsCount = 0,
  hasPendingChange,
  hasSavedVersions,
  hasRules,
  isAmplify,
  userEmail,
  lang,
  onToggleLang,
  onSignOut,
  children,
}) => {
  const isStepDone = (id: Screen): boolean => {
    if (id === "venue") return tableCount > 0;
    if (id === "guests") return guestCount > 0;
    if (id === "rules") return hasRules;
    if (id === "plan") return hasActivePlan;
    if (id === "changes") return hasSavedVersions && !hasPendingChange && hasActivePlan;
    return false;
  };

  const is3d = screen === "3d";

  return (
    <div
      className={cn(
        "min-h-screen flex flex-col text-navy-900",
        is3d ? "bg-[#0D1628]" : "studio-canvas-bg"
      )}
    >
      {/* Top Floating Midnight Command Bar */}
      <header className="sticky top-0 z-40 w-full border-b border-gold-400/20 bg-[#0D172B]/95 backdrop-blur-md text-ivory-50 shadow-[0_10px_30px_-14px_rgba(9,16,32,0.55)]">
        <div className="mx-auto flex max-w-[1520px] items-center justify-between gap-3 px-4 py-2.5 sm:px-6 lg:px-8">
          {/* Brand Identity */}
          <button
            type="button"
            onClick={() => onNavigate("overview")}
            className="flex shrink-0 items-center gap-2.5 text-left group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold-400 rounded-xl pr-1"
          >
            <span className="relative flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-[#D99B3D] to-[#9E6014] text-[#0D172B] shadow-[0_0_20px_rgba(217,155,61,0.32)] ring-1 ring-gold-300/60 transition-transform group-hover:scale-105">
              <Sparkles className="h-4 w-4" />
            </span>
            <div className="leading-none">
              <div className="font-serif text-[17px] font-semibold tracking-tight text-ivory-50">
                Shaadi <span className="font-normal italic text-gold-300">Studio</span>
              </div>
              <div className="mt-1 hidden sm:block text-[10px] font-medium uppercase tracking-[0.18em] text-ivory-200/65">
                {tableCount} Tables · {guestCount} Guests
              </div>
            </div>
          </button>

          {/* Center Horizontal Pill Navigation Dock (desktop) */}
          <nav
            aria-label="Primary application screens"
            className="hidden xl:flex items-center gap-1 rounded-full border border-white/10 bg-white/[0.06] p-1 backdrop-blur-sm"
          >
            {NAV_ITEMS.map((item) => {
              const active = screen === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onNavigate(item.id)}
                  className={cn(
                    "relative inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium whitespace-nowrap transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold-400",
                    active
                      ? "bg-[#FAF5EC] text-[#0F1B33] font-semibold shadow-[0_2px_10px_rgba(0,0,0,0.22)]"
                      : "text-ivory-100/80 hover:bg-white/10 hover:text-white"
                  )}
                >
                  <span className={cn(active ? "text-amberbrand-700" : "text-gold-300/80")}>
                    {item.icon}
                  </span>
                  <span>{item.label}</span>
                  {item.id === "changes" && hasPendingChange && (
                    <span className="ml-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-amberbrand-600 px-1 text-[10px] font-bold text-white shadow-sm">
                      1
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Right Live Telemetry & Utilities */}
          <div className="flex shrink-0 items-center gap-2">
            {/* Live Plan Status Chip */}
            {activeDisruptionsCount > 0 ? (
              <span className="hidden md:inline-flex items-center gap-1.5 rounded-full border border-red-400/50 bg-red-500/20 px-2.5 py-1 text-[11px] font-semibold text-red-100">
                <AlertTriangle className="h-3 w-3 text-red-300 animate-pulse" />
                {activeDisruptionsCount} disrupted
              </span>
            ) : hasActivePlan ? (
              <span
                className={cn(
                  "hidden md:inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold tabular-nums",
                  hardConflicts > 0
                    ? "border-red-400/50 bg-red-500/20 text-red-100"
                    : "border-emerald-400/40 bg-emerald-500/15 text-emerald-100"
                )}
              >
                <span
                  className={cn(
                    "h-1.5 w-1.5 rounded-full",
                    hardConflicts > 0 ? "bg-red-400 animate-pulse" : "bg-emerald-400"
                  )}
                />
                {planStatus || "READY"}
                {planVersion ? ` · v${planVersion}` : ""}
              </span>
            ) : (
              <span className="hidden md:inline-flex items-center gap-1.5 rounded-full border border-gold-300/30 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-gold-300/95">
                <span className="h-1.5 w-1.5 rounded-full bg-gold-400" />
                Draft
              </span>
            )}

            <span className="hidden sm:inline-flex items-center gap-1 rounded-full border border-white/15 bg-white/[0.06] px-2.5 py-1 text-[11px] font-medium text-ivory-200/85">
              {isAmplify ? (
                <Cloud className="h-3 w-3 text-gold-300" />
              ) : (
                <Database className="h-3 w-3 text-gold-300" />
              )}
              {isAmplify ? "Amplify" : "SQLite"}
            </span>

            <button
              type="button"
              aria-label="Toggle language between English and Hindi"
              onClick={onToggleLang}
              className="inline-flex h-8 items-center gap-1 rounded-full border border-white/15 bg-white/[0.06] px-2.5 text-[11px] font-semibold text-ivory-100 transition hover:bg-white/15"
            >
              <Globe className="h-3 w-3 text-gold-300" />
              {lang === "en" ? "EN" : "HI"}
            </button>

            <button
              type="button"
              onClick={onSignOut}
              className="inline-flex h-8 items-center gap-1 rounded-full border border-white/15 bg-white/[0.06] px-2.5 text-[11px] font-medium text-ivory-100 transition hover:bg-white/15"
            >
              <LogOut className="h-3 w-3" />
              <span className="hidden sm:inline">{userEmail ? "Sign out" : "Login"}</span>
            </button>
          </div>
        </div>

        {/* Scrollable tablet/mobile nav bar below xl */}
        <div className="xl:hidden border-t border-white/10 bg-[#0A1324]/90 px-4 py-2 overflow-x-auto">
          <div className="flex items-center gap-1 min-w-max">
            {NAV_ITEMS.map((item) => {
              const active = screen === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onNavigate(item.id)}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-all",
                    active
                      ? "bg-[#FAF5EC] text-[#0F1B33] font-semibold"
                      : "text-ivory-200/80 hover:bg-white/10 hover:text-white"
                  )}
                >
                  {item.icon}
                  <span>{item.label}</span>
                  {item.id === "changes" && hasPendingChange && (
                    <span className="rounded-full bg-amberbrand-600 px-1.5 text-[10px] font-bold text-white">
                      1
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </header>

      {/* Slim Editorial Sub-Header Ribbon (hidden on full-bleed 3D) */}
      {!is3d && (
        <div className="border-b border-[#E7DCC9]/90 bg-[#FFFDF9]/80 backdrop-blur-xs">
          <div className="mx-auto flex max-w-[1520px] flex-wrap items-center justify-between gap-4 px-4 py-3 sm:px-6 lg:px-8">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
              <h1 className="font-serif text-xl sm:text-2xl font-semibold tracking-tight text-navy-900">
                Winter Wedding Seating
              </h1>
              <span className="text-xs text-navy-700/65 tabular-nums">
                {guestCount} guests · {tableCount} tables · {totalCapacity} seats ·{" "}
                <span className="font-medium text-amberbrand-700">{eventName}</span>
              </span>
            </div>

            {/* Minimal Inline Workflow Progress Ribbon */}
            <nav aria-label="Planning progress" className="hidden md:flex items-center gap-1">
              {STEPPER_ITEMS.map((step, idx) => {
                const active = screen === step.id || (screen === "overview" && step.id === "venue");
                const done = isStepDone(step.id);
                return (
                  <React.Fragment key={step.id}>
                    <button
                      type="button"
                      onClick={() => onNavigate(step.id)}
                      className={cn(
                        "group inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors",
                        active
                          ? "bg-navy-900 text-ivory-50"
                          : done
                          ? "text-sage-700 hover:bg-sage-50"
                          : "text-navy-700/60 hover:bg-ivory-200/60 hover:text-navy-900"
                      )}
                    >
                      <span
                        className={cn(
                          "flex h-4 w-4 items-center justify-center rounded-full text-[9px] font-bold transition-colors",
                          active
                            ? "bg-gold-400 text-navy-950"
                            : done
                            ? "bg-sage-600 text-white"
                            : "border border-[#D8CBB4] bg-white text-navy-700"
                        )}
                      >
                        {done && !active ? <Check className="h-2.5 w-2.5" /> : idx + 1}
                      </span>
                      <span>{step.label}</span>
                    </button>
                    {idx < STEPPER_ITEMS.length - 1 && (
                      <span
                        className={cn(
                          "h-px w-4",
                          done ? "bg-sage-500/60" : "bg-[#DFD2BC]"
                        )}
                      />
                    )}
                  </React.Fragment>
                );
              })}
            </nav>
          </div>
        </div>
      )}

      {/* Main Open Studio Workspace */}
      <main
        className={cn(
          "flex-1 w-full",
          is3d ? "p-0" : "mx-auto max-w-[1520px] px-4 py-6 sm:px-6 lg:px-8 lg:py-7"
        )}
      >
        {children}
      </main>
    </div>
  );
};
