import React, { useEffect, useRef, useState } from "react";
import {
  LayoutDashboard,
  Users,
  Armchair,
  ArrowLeftRight,
  Download,
  Globe,
  LogOut,
  AlertTriangle,
  Database,
  Cloud,
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  Compass,
  Flame,
  MessageSquareText,
  SlidersHorizontal,
  Share2,
  Box,
  DoorClosed,
  UserPlus,
} from "lucide-react";
import { cn } from "../lib/utils";
import { Lang, STRINGS } from "../i18n";
import { BrandLogo } from "./BrandLogo";

export type Screen = "overview" | "venue" | "3d" | "guests" | "rules" | "plan" | "changes" | "export";

export type QuickIntent =
  | "add-guest"
  | "rules"
  | "move-guest"
  | "test-surprise"
  | "edit-hall"
  | "tour-3d"
  | "whatsapp-rsvp"
  | "share-card"
  | "exports";

interface AppShellProps {
  screen: Screen;
  onNavigate: (s: Screen) => void;
  onQuickIntent?: (intent: QuickIntent) => void;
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

const PATHWAY_STEPS: Array<{
  id: Screen;
  stepNum: string;
  key: string;
  subHint: string;
  icon: React.ReactNode;
  matches: Screen[];
}> = [
  {
    id: "overview",
    stepNum: "Start",
    key: "nav_overview",
    subHint: "Guide & Summary",
    icon: <LayoutDashboard className="h-3.5 w-3.5" />,
    matches: ["overview"],
  },
  {
    id: "guests",
    stepNum: "1",
    key: "nav_guests",
    subHint: "People & Rules",
    icon: <Users className="h-3.5 w-3.5" />,
    matches: ["guests", "rules"],
  },
  {
    id: "plan",
    stepNum: "2",
    key: "nav_plan",
    subHint: "2D, 3D & Surprises",
    icon: <Armchair className="h-3.5 w-3.5" />,
    matches: ["plan", "venue", "3d"],
  },
  {
    id: "changes",
    stepNum: "3",
    key: "nav_changes",
    subHint: "RSVPs & Cards",
    icon: <ArrowLeftRight className="h-3.5 w-3.5" />,
    matches: ["changes"],
  },
  {
    id: "export",
    stepNum: "4",
    key: "nav_export",
    subHint: "PDF & Sheets",
    icon: <Download className="h-3.5 w-3.5" />,
    matches: ["export"],
  },
];

const QUICK_TASKS: Array<{
  intent: QuickIntent;
  label: string;
  detail: string;
  icon: React.ReactNode;
}> = [
  {
    intent: "add-guest",
    label: "Add a guest or mark wheelchair / warmth needs",
    detail: "Opens Guests & add form directly",
    icon: <UserPlus className="h-4 w-4 text-amberbrand-700" />,
  },
  {
    intent: "rules",
    label: "Keep relatives apart or pin a VIP table",
    detail: "Type rules in plain English or pick two guests",
    icon: <SlidersHorizontal className="h-4 w-4 text-amberbrand-700" />,
  },
  {
    intent: "move-guest",
    label: "Move someone to another table",
    detail: "Pick any guest and click a destination table",
    icon: <Armchair className="h-4 w-4 text-sage-700" />,
  },
  {
    intent: "test-surprise",
    label: "Simulate a heater outage or open entrance door",
    detail: "See exposed tables & rebalance with minimal moves",
    icon: <Flame className="h-4 w-4 text-red-600" />,
  },
  {
    intent: "edit-hall",
    label: "Close a broken table or toggle hall doors",
    detail: "Opens Doors & Tables Hall Editor",
    icon: <DoorClosed className="h-4 w-4 text-navy-800" />,
  },
  {
    intent: "tour-3d",
    label: "Walk through the 3D wedding hall",
    detail: "Inspect tables in full perspective view",
    icon: <Box className="h-4 w-4 text-amberbrand-700" />,
  },
  {
    intent: "whatsapp-rsvp",
    label: "Paste a late Hinglish WhatsApp message",
    detail: "Auto-reads names, headcount, meals & wheelchair needs",
    icon: <MessageSquareText className="h-4 w-4 text-[#128C7E]" />,
  },
  {
    intent: "share-card",
    label: "Send a family their personal table card (EN / हिन्दी)",
    detail: "Private card showing only their seats & route",
    icon: <Share2 className="h-4 w-4 text-sage-700" />,
  },
];

export const AppShell: React.FC<AppShellProps> = ({
  screen,
  onNavigate,
  onQuickIntent,
  eventName,
  guestCount,
  tableCount,
  totalCapacity,
  hasActivePlan,
  planVersion,
  hardConflicts = 0,
  activeDisruptionsCount = 0,
  hasPendingChange,
  isAmplify,
  userEmail,
  lang,
  onToggleLang,
  onSignOut,
  children,
}) => {
  const t = STRINGS[lang];
  const is3d = screen === "3d";
  const [tasksOpen, setTasksOpen] = useState(false);
  const taskMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (taskMenuRef.current && !taskMenuRef.current.contains(e.target as Node)) {
        setTasksOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);

  const handleTaskPick = (intent: QuickIntent) => {
    setTasksOpen(false);
    if (onQuickIntent) {
      onQuickIntent(intent);
      return;
    }
    if (intent === "add-guest" || intent === "rules") onNavigate("guests");
    else if (intent === "tour-3d") onNavigate("3d");
    else if (intent === "move-guest" || intent === "test-surprise" || intent === "edit-hall") onNavigate("plan");
    else if (intent === "whatsapp-rsvp" || intent === "share-card") onNavigate("changes");
    else onNavigate("export");
  };

  // Single clear guided next-step CTA
  const nextStep: { label: string; target: Screen; tone: "amber" | "sage" | "red" } | null = (() => {
    if (hardConflicts > 0 && screen !== "plan") {
      return {
        label: lang === "hi" ? "संघर्ष सुलझाएँ" : `Fix ${hardConflicts} table conflict(s) now`,
        target: "plan",
        tone: "red",
      };
    }
    if (!hasActivePlan && screen !== "overview" && screen !== "plan") {
      return { label: t.nextSolve, target: "overview", tone: "amber" };
    }
    if (hasPendingChange && screen !== "changes") {
      return { label: t.nextReviewPending, target: "changes", tone: "amber" };
    }
    if (hasActivePlan && !hasPendingChange && hardConflicts === 0 && screen === "overview") {
      return { label: t.nextReady, target: "export", tone: "sage" };
    }
    return null;
  })();

  return (
    <div
      className={cn(
        "min-h-screen flex flex-col text-navy-900",
        is3d ? "bg-[#0D1628]" : "studio-canvas-bg"
      )}
    >
      {/* Top Guided Pathway Command Bar */}
      <header className="sticky top-0 z-40 w-full border-b border-gold-400/20 bg-[#0D172B]/95 backdrop-blur-md text-ivory-50 shadow-[0_10px_30px_-14px_rgba(9,16,32,0.55)]">
        <div className="mx-auto flex max-w-[1520px] items-center justify-between gap-3 px-4 py-2.5 sm:px-6 lg:px-8">
          {/* Brand Identity */}
          <button
            type="button"
            onClick={() => onNavigate("overview")}
            className="flex shrink-0 items-center text-left group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold-400 rounded-xl pr-1 transition-transform hover:scale-[1.01]"
          >
            <BrandLogo name={t.brandName} tagline={t.brandSubtitle} size="md" tone="light" />
          </button>

          {/* Center 5-Step Guided Pathway Navigation (desktop) */}
          <nav
            aria-label="Primary application screens"
            className="hidden xl:flex items-center gap-1 rounded-full border border-white/10 bg-white/[0.06] p-1 backdrop-blur-sm"
          >
            {PATHWAY_STEPS.map((item, idx) => {
              const active = item.matches.includes(screen);
              return (
                <React.Fragment key={item.id}>
                  <button
                    type="button"
                    title={item.subHint}
                    onClick={() => onNavigate(item.id)}
                    className={cn(
                      "relative inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium whitespace-nowrap transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold-400",
                      active
                        ? "bg-[#FAF5EC] text-[#0F1B33] font-semibold shadow-[0_2px_10px_rgba(0,0,0,0.22)]"
                        : "text-ivory-100/85 hover:bg-white/10 hover:text-white"
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        "flex h-4 min-w-[16px] items-center justify-center rounded-full px-1 text-[9px] font-bold",
                        active
                          ? "bg-[#0F1B33] text-gold-300"
                          : "bg-white/10 text-gold-300"
                      )}
                    >
                      {item.stepNum === "Start" ? "★" : item.stepNum}
                    </span>
                    <span>{t[item.key]}</span>
                    {item.id === "changes" && hasPendingChange && (
                      <span className="ml-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-amberbrand-600 px-1 text-[10px] font-bold text-white shadow-sm">
                        1
                      </span>
                    )}
                  </button>
                  {idx < PATHWAY_STEPS.length - 1 && (
                    <ChevronRight aria-hidden="true" className="h-3.5 w-3.5 text-white/25 shrink-0" />
                  )}
                </React.Fragment>
              );
            })}
          </nav>

          {/* Right Utilities + "What do you want to do?" Finder */}
          <div className="flex shrink-0 items-center gap-2">
            {/* Instant Task Finder Dropdown */}
            <div className="relative" ref={taskMenuRef}>
              <button
                type="button"
                onClick={() => setTasksOpen((v) => !v)}
                aria-expanded={tasksOpen}
                className={cn(
                  "inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[11px] font-semibold transition",
                  tasksOpen
                    ? "border-gold-300 bg-gold-400 text-navy-950"
                    : "border-gold-300/45 bg-gold-400/15 text-gold-300 hover:bg-gold-400/25"
                )}
              >
                <Compass className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{t.quickTaskBtn}</span>
                <span className="sm:hidden">Guide</span>
              </button>

              {tasksOpen && (
                <div className="absolute right-0 mt-2 w-[340px] sm:w-[390px] rounded-2xl border border-[#DFD2BC] bg-white p-2.5 text-navy-900 shadow-[0_20px_50px_-12px_rgba(9,16,32,0.45)] z-50">
                  <div className="px-2.5 py-1.5 border-b border-[#EFE5D5] mb-1.5">
                    <div className="font-serif text-sm font-semibold text-navy-900">
                      Jump right to any task
                    </div>
                    <div className="text-[11px] text-navy-700/70">
                      No searching — pick what you need and we’ll take you straight there.
                    </div>
                  </div>
                  <div className="space-y-1 max-h-[65vh] overflow-y-auto">
                    {QUICK_TASKS.map((qt) => (
                      <button
                        key={qt.intent}
                        type="button"
                        onClick={() => handleTaskPick(qt.intent)}
                        className="w-full flex items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition hover:bg-[#FAF5EC]"
                      >
                        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#FAF5EC] border border-[#E6DAC8]">
                          {qt.icon}
                        </span>
                        <span className="min-w-0">
                          <span className="block text-xs font-semibold text-navy-900 leading-snug">
                            {qt.label}
                          </span>
                          <span className="block text-[11px] text-navy-700/65">
                            {qt.detail}
                          </span>
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {activeDisruptionsCount > 0 ? (
              <button
                type="button"
                onClick={() => onNavigate("plan")}
                className="hidden md:inline-flex items-center gap-1.5 rounded-full border border-red-400/50 bg-red-500/20 px-2.5 py-1 text-[11px] font-semibold text-red-100 hover:bg-red-500/30 transition"
              >
                <AlertTriangle className="h-3 w-3 text-red-300 animate-pulse" />
                {t.disruptionActive} ({activeDisruptionsCount})
              </button>
            ) : hasPendingChange ? (
              <button
                type="button"
                onClick={() => onNavigate("changes")}
                className="hidden md:inline-flex items-center gap-1.5 rounded-full border border-amber-400/45 bg-amber-500/20 px-2.5 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/30 transition"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-amber-300 animate-pulse" />
                {t.reviewWaiting}
              </button>
            ) : hasActivePlan ? (
              <span
                className={cn(
                  "hidden md:inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold tabular-nums",
                  hardConflicts > 0
                    ? "border-red-400/50 bg-red-500/20 text-red-100"
                    : "border-emerald-400/40 bg-emerald-500/15 text-emerald-100"
                )}
              >
                <CheckCircle2 className={cn("h-3 w-3", hardConflicts > 0 ? "text-red-300" : "text-emerald-300")} />
                {t.planReady}
                {planVersion ? ` · v${planVersion}` : ""}
              </span>
            ) : (
              <span className="hidden md:inline-flex items-center gap-1.5 rounded-full border border-gold-300/30 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-gold-300/95">
                <span className="h-1.5 w-1.5 rounded-full bg-gold-400" />
                {t.draftStatus}
              </span>
            )}

            <span
              title={isAmplify ? "Connected to AWS Amplify cloud backend" : "Saved automatically on your device"}
              className="hidden 2xl:inline-flex items-center gap-1 rounded-full border border-white/15 bg-white/[0.06] px-2.5 py-1 text-[11px] font-medium text-ivory-200/90"
            >
              {isAmplify ? (
                <Cloud className="h-3 w-3 text-gold-300" />
              ) : (
                <Database className="h-3 w-3 text-emerald-300" />
              )}
              {isAmplify ? t.cloudSynced : t.savedLocal}
            </span>

            <button
              type="button"
              aria-label="Toggle language between English and Hindi"
              onClick={onToggleLang}
              className="inline-flex h-8 items-center gap-1 rounded-full border border-white/15 bg-white/[0.06] px-2.5 text-[11px] font-semibold text-ivory-100 transition hover:bg-white/15"
            >
              <Globe className="h-3 w-3 text-gold-300" />
              {lang === "en" ? "EN" : "हिन्दी"}
            </button>

            <button
              type="button"
              onClick={onSignOut}
              className="inline-flex h-8 items-center gap-1 rounded-full border border-white/15 bg-white/[0.06] px-2.5 text-[11px] font-medium text-ivory-100 transition hover:bg-white/15"
            >
              <LogOut className="h-3 w-3" />
              <span className="hidden sm:inline">{userEmail ? t.signOut : t.login}</span>
            </button>
          </div>
        </div>

        {/* Scrollable tablet/mobile nav bar below xl */}
        <div className="xl:hidden border-t border-white/10 bg-[#0A1324]/90 px-4 py-2 overflow-x-auto">
          <div className="flex items-center gap-1.5 min-w-max">
            {PATHWAY_STEPS.map((item) => {
              const active = item.matches.includes(screen);
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onNavigate(item.id)}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-all",
                    active
                      ? "bg-[#FAF5EC] text-[#0F1B33] font-semibold"
                      : "text-ivory-200/85 hover:bg-white/10 hover:text-white"
                  )}
                >
                  <span aria-hidden="true" className="text-[10px] font-bold opacity-75">
                    {item.stepNum === "Start" ? "★" : `${item.stepNum}.`}
                  </span>
                  <span>{t[item.key]}</span>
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

      {/* Calm Event Context & Friendly Next-Step Bar (hidden on full-bleed 3D) */}
      {!is3d && (
        <div className="border-b border-[#E7DCC9]/90 bg-[#FFFDF9]/85 backdrop-blur-xs">
          <div className="mx-auto flex max-w-[1520px] flex-wrap items-center justify-between gap-3 px-4 py-2.5 sm:px-6 lg:px-8">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
              <h1 className="font-serif text-xl sm:text-2xl font-semibold tracking-tight text-navy-900">
                {t.headerTitle}
              </h1>
              <span className="text-xs text-navy-700/70 tabular-nums">
                {guestCount} guests · {tableCount} tables ({totalCapacity} seats) ·{" "}
                <span className="font-medium text-amberbrand-700">{eventName}</span>
              </span>
            </div>

            {nextStep && (
              <button
                type="button"
                onClick={() => onNavigate(nextStep.target)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-semibold transition shadow-2xs",
                  nextStep.tone === "red"
                    ? "border-red-300 bg-red-50 text-red-800 hover:bg-red-100"
                    : nextStep.tone === "sage"
                    ? "border-emerald-300 bg-sage-50 text-sage-700 hover:bg-emerald-100"
                    : "border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
                )}
              >
                <span>{nextStep.label}</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Main Workspace */}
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
