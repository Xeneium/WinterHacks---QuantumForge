import React, { useEffect, useMemo, useState } from "react";
import {
  Accessibility,
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Info,
  Lock,
  MessageSquareText,
  Share2,
  ShieldCheck,
  Sparkles,
  UserMinus,
  UserPlus,
  Users,
  XCircle,
} from "lucide-react";
import { FamilyShareCard, WhatsAppDraft } from "../amplifyClient";
import {
  RepairDiff,
  RsvpChange,
  SeatingPlan,
  SeatingProblem,
  TableDerived,
  Venue,
} from "../generated/types";
import { formatTableLabel } from "../lib/hallData";
import { aggregateMoveArrows, computeZeroShuffleStats } from "../lib/moveArrows";
import { cn } from "../lib/utils";
import { MiniDiffHallSvg } from "./MiniDiffHallSvg";
import { BrandMark } from "./BrandLogo";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card, CardContent } from "./ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";

interface ChangesViewProps {
  problem: SeatingProblem;
  derivedTables: TableDerived[];
  activePlan: SeatingPlan | null;
  pendingRepair: SeatingPlan | null;
  pendingDiagnosis: any | null;
  runState: { stage: string; status: string };
  busy: boolean;
  quickSignal?: { nonce: number; intent: string } | null;
  onSubmitRsvp: (change: RsvpChange) => Promise<void>;
  onDecideRsvp: (approved: boolean) => Promise<void>;
  onCloseTableAndRepair: (venue: Venue) => Promise<void>;
  onApplyRelaxation: (kind: string, params: Record<string, unknown>) => Promise<void>;
  onParseWhatsapp?: (message: string) => Promise<WhatsAppDraft>;
  onLoadFamilyCard?: (partyId: string, lang: "en" | "hi", usePending: boolean) => Promise<FamilyShareCard>;
}

const SAMPLE_WHATSAPP_MESSAGES = [
  {
    label: "Hinglish +4 + heater + keep-apart",
    text: "Sharma family se 4 extra log aa rahe hain, contact 9876543210, dadi ke liye heater ke paas seat chahiye (door se door), Jain meal. Ramesh uncle aur Suresh uncle ko alag rakhna.",
  },
  {
    label: "Wheelchair +2",
    text: "Verma ji family: 2 guests including 1 wheelchair user, step-free ramp access needed, Veg meal.",
  },
  {
    label: "Cancellation",
    text: "Family 003 cannot make it tonight, cancel please.",
  },
];

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] || "") + (parts[1]?.[0] || "")).toUpperCase() || "G";
}

function friendlyLevelLabel(level?: string | null): string {
  if (level === "L0") return "Open seats used · 0 existing moved";
  if (level === "L1") return "Gentle nearby adjustment";
  if (level === "L2") return "Warm-zone adjustment";
  if (level === "L3") return "Full gentle rebalance";
  return level || "Updated layout";
}

export const ChangesView: React.FC<ChangesViewProps> = ({
  problem,
  derivedTables,
  activePlan,
  pendingRepair,
  pendingDiagnosis,
  runState,
  busy,
  quickSignal,
  onSubmitRsvp,
  onDecideRsvp,
  onCloseTableAndRepair,
  onApplyRelaxation,
  onParseWhatsapp,
  onLoadFamilyCard,
}) => {
  const [changeTab, setChangeTab] = useState<"whatsapp" | "late_family" | "cancel" | "close_table">("late_family");
  const [familyName, setFamilyName] = useState("Mehta Family (Late RSVP)");
  const [partySize, setPartySize] = useState(4);
  const [needsWheelchair, setNeedsWheelchair] = useState(false);
  const [coldSensitive, setColdSensitive] = useState(false);
  const [prefersWarm, setPrefersWarm] = useState(false);
  const [cancelPartyId, setCancelPartyId] = useState(problem.parties[2]?.id || problem.parties[0]?.id || "");
  const [closeTableId, setCloseTableId] = useState("T03");

  // Hinglish WhatsApp RSVP parser state
  const [waText, setWaText] = useState(SAMPLE_WHATSAPP_MESSAGES[0].text);
  const [waBusy, setWaBusy] = useState(false);
  const [waError, setWaError] = useState<string | null>(null);
  const [waDraft, setWaDraft] = useState<WhatsAppDraft | null>(null);
  const [waMeal, setWaMeal] = useState<WhatsAppDraft["meal"]>("VEG");
  const [showScrubbed, setShowScrubbed] = useState(false);

  // Privacy-scoped Single-Family Share Card state
  const [cardOpen, setCardOpen] = useState(false);
  const [cardLang, setCardLang] = useState<"en" | "hi">("en");
  const [cardPartyId, setCardPartyId] = useState<string | null>(null);
  const [pickerPartyId, setPickerPartyId] = useState<string>(problem.parties[0]?.id || "");
  const [cardData, setCardData] = useState<FamilyShareCard | null>(null);
  const [cardError, setCardError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const reviewPlan = pendingRepair || (activePlan?.diff ? activePlan : null);
  const diff = (reviewPlan?.diff as unknown as RepairDiff | null | undefined) ?? null;

  const [formOpen, setFormOpen] = useState(!diff);
  useEffect(() => {
    if (diff) setFormOpen(false);
  }, [diff]);

  useEffect(() => {
    if (!quickSignal) return;
    if (quickSignal.intent === "whatsapp-rsvp") {
      setFormOpen(true);
      setChangeTab("whatsapp");
    } else if (quickSignal.intent === "share-card" && onLoadFamilyCard) {
      const targetPid = pickerPartyId || problem.parties[0]?.id;
      if (targetPid && (activePlan || pendingRepair)) {
        void openFamilyCard(targetPid, cardLang);
      }
    }
  }, [quickSignal?.nonce]);

  const partyMap = useMemo(
    () => new Map(problem.parties.map((p) => [p.id, p.name])),
    [problem.parties]
  );

  const friendlyPartyName = (partyId?: string | null, guestName?: string): string => {
    if (partyId && partyMap.has(partyId)) {
      return partyMap.get(partyId)!;
    }
    if (guestName) {
      const cleaned = guestName.replace(/\s+#\d+$/, "").replace(/\s+\(\+\d+\)$/, "").trim();
      if (cleaned) return cleaned;
    }
    return partyId || "—";
  };

  const { changedTableIds, changedTableCounts } = useMemo(() => {
    const ids = new Set<string>();
    const counts = new Map<string, number>();
    for (const m of diff?.moves || []) {
      if (m.fromTableId) {
        ids.add(m.fromTableId);
        counts.set(m.fromTableId, (counts.get(m.fromTableId) || 0) + 1);
      }
      if (m.toTableId) {
        ids.add(m.toTableId);
        counts.set(m.toTableId, (counts.get(m.toTableId) || 0) + 1);
      }
    }
    return { changedTableIds: ids, changedTableCounts: counts };
  }, [diff]);

  const hardViolations =
    reviewPlan?.violations.filter((v) => v.severity === "HARD") ?? [];
  const moveArrows = useMemo(() => aggregateMoveArrows(diff), [diff]);
  const zeroShuffle = useMemo(
    () => computeZeroShuffleStats(diff, problem.guests),
    [diff, problem.guests]
  );
  const accessViolations = hardViolations.filter(
    (v) =>
      v.constraintId?.toLowerCase().includes("wheelchair") ||
      v.constraintId?.toLowerCase().includes("access") ||
      v.constraintId?.toLowerCase().includes("walk") ||
      v.message?.toLowerCase().includes("wheelchair")
  );
  const sepViolations = hardViolations.filter(
    (v) =>
      v.constraintId?.toLowerCase().includes("apart") ||
      v.constraintId?.toLowerCase().includes("split") ||
      v.constraintId?.toLowerCase().includes("together") ||
      v.message?.toLowerCase().includes("apart")
  );

  const changeSubline = useMemo(() => {
    if (!diff) {
      return "Paste a Hinglish WhatsApp RSVP, add a late family, cancel a party, or close a table and inspect the exact minimal diff.";
    }
    if (diff.addedGuestCount > 0 && diff.movedGuestCount === 0 && diff.removedGuestCount === 0) {
      return `A family of ${diff.addedGuestCount} has RSVPed late. Review the revised plan before approving.`;
    }
    if (diff.removedGuestCount > 0 && diff.addedGuestCount === 0) {
      return `${diff.removedGuestCount} guest(s) cancelled. Review the updated seating chart before approving.`;
    }
    return `${diff.movedGuestCount} existing guest(s) relocated at repair level ${diff.levelUsed}. Review the changes below.`;
  }, [diff]);

  const decisionSummary = useMemo(() => {
    if (!diff) return "";
    const toTables = Array.from(
      new Set(diff.moves.map((m) => m.toTableId).filter((x): x is string => Boolean(x)))
    ).map(formatTableLabel);
    const fromTables = Array.from(
      new Set(diff.moves.map((m) => m.fromTableId).filter((x): x is string => Boolean(x)))
    ).map(formatTableLabel);

    if (diff.addedGuestCount > 0 && diff.movedGuestCount === 0 && diff.removedGuestCount === 0) {
      const targetStr = toTables.join(", ") || "open seats";
      return `${targetStr} had free seats for ${diff.addedGuestCount} new guest(s). No existing assignments changed. Mandatory accessibility and separation rules remain satisfied.`;
    }
    if (diff.removedGuestCount > 0 && diff.addedGuestCount === 0 && diff.movedGuestCount === 0) {
      return `${diff.removedGuestCount} cancelled guest(s) removed from ${fromTables.join(", ") || "their table"}. No existing guests moved.`;
    }
    const movePairs = Array.from(
      new Set(
        diff.moves
          .filter((m) => m.fromTableId && m.toTableId)
          .map((m) => `${formatTableLabel(m.fromTableId!)} → ${formatTableLabel(m.toTableId!)}`)
      )
    ).slice(0, 4);
    return `${diff.movedGuestCount} existing guest(s) moved (${movePairs.join(", ")}${
      movePairs.length >= 4 ? ", …" : ""
    }) at repair level ${diff.levelUsed}. ${
      hardViolations.length === 0
        ? "Mandatory accessibility and separation rules remain satisfied."
        : `${hardViolations.length} hard-rule conflict(s) detected.`
    }`;
  }, [diff, hardViolations.length]);

  const handleLateFamily = async (e: React.FormEvent) => {
    e.preventDefault();
    const pid = `P_LATE_${Date.now().toString(36).slice(-4)}`;
    const count = Math.max(1, Math.min(10, partySize));
    const guests = Array.from({ length: count }, (_, idx) => ({
      id: `${pid}_G${idx + 1}`,
      partyId: pid,
      name: `${familyName.trim() || "Late Guest"} #${idx + 1}`,
      age: 35,
      wheelchair: idx === 0 && needsWheelchair,
      coldSensitive,
      prefersWarm,
      needsConfirmedByOrganizer: true,
    }));
    await onSubmitRsvp({
      changeId: `rsvp_${Date.now().toString(36)}`,
      changeType: "ADD_PARTY",
      newParty: {
        id: pid,
        name: familyName.trim() || "Late Family",
        side: "both",
        closeness: 1,
        keepTogether: true,
        maxSplit: 1,
      },
      newGuests: guests,
    });
  };

  const handleCancelParty = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelPartyId) return;
    await onSubmitRsvp({
      changeId: `cancel_${Date.now().toString(36)}`,
      changeType: "CANCEL_PARTY",
      partyId: cancelPartyId,
    });
  };

  const handleCloseTable = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!closeTableId) return;
    const nextTables = problem.venue.tables.map((t) =>
      t.id === closeTableId ? { ...t, closed: true } : t
    );
    await onCloseTableAndRepair({ ...problem.venue, tables: nextTables });
  };

  const handleParseWhatsapp = async () => {
    if (!onParseWhatsapp || !waText.trim()) return;
    setWaBusy(true);
    setWaError(null);
    try {
      const draft = await onParseWhatsapp(waText);
      setWaDraft(draft);
      setFamilyName(draft.partyName);
      setPartySize(draft.partySize);
      setNeedsWheelchair(draft.wheelchair);
      setColdSensitive(draft.coldSensitive);
      setPrefersWarm(draft.prefersWarm);
      setWaMeal(draft.meal);
      if (draft.matchedPartyId) setCancelPartyId(draft.matchedPartyId);
    } catch (err: any) {
      setWaError(err?.message || "Failed to parse WhatsApp message.");
    } finally {
      setWaBusy(false);
    }
  };

  const handleConfirmWhatsappDraft = async () => {
    if (!waDraft) return;
    if (waDraft.changeType === "CANCEL_PARTY") {
      if (!cancelPartyId) return;
      await onSubmitRsvp({
        changeId: `wa_cancel_${Date.now().toString(36)}`,
        changeType: "CANCEL_PARTY",
        partyId: cancelPartyId,
      });
      setWaDraft(null);
      return;
    }
    const pid = `P_WA_${Date.now().toString(36).slice(-4)}`;
    const count = Math.max(1, Math.min(10, partySize));
    const guests = Array.from({ length: count }, (_, idx) => ({
      id: `${pid}_G${idx + 1}`,
      partyId: pid,
      name: `${familyName.trim() || "WhatsApp Guest"} #${idx + 1}`,
      age: 35,
      wheelchair: idx === 0 && needsWheelchair,
      coldSensitive,
      prefersWarm,
      meal: waMeal,
      needsConfirmedByOrganizer: true,
    }));
    await onSubmitRsvp({
      changeId: `wa_${Date.now().toString(36)}`,
      changeType: "ADD_PARTY",
      newParty: {
        id: pid,
        name: familyName.trim() || "WhatsApp Family",
        side: "both",
        closeness: 1,
        keepTogether: true,
        maxSplit: 1,
      },
      newGuests: guests,
    });
    setWaDraft(null);
  };

  const openFamilyCard = async (partyId: string, lang: "en" | "hi" = cardLang) => {
    if (!onLoadFamilyCard || !partyId) return;
    setCardPartyId(partyId);
    setCardLang(lang);
    setCardOpen(true);
    setCardError(null);
    setCopied(false);
    try {
      const data = await onLoadFamilyCard(partyId, lang, Boolean(pendingRepair));
      setCardData(data);
    } catch (err: any) {
      setCardError(err?.message || "Could not load family share card.");
    }
  };

  const handleCopyCard = async () => {
    if (!cardData) return;
    try {
      await navigator.clipboard.writeText(cardData.whatsappText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="space-y-5 pb-20">
      {/* Studio Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-serif text-3xl font-semibold tracking-tight text-navy-900">
              Review the change
            </h1>
            {reviewPlan && (
              <Badge
                variant={
                  reviewPlan.status === "OPTIMAL" || reviewPlan.status === "FEASIBLE"
                    ? "success"
                    : "danger"
                }
                className="px-3 py-1 text-xs tabular-nums"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                Solver result: {reviewPlan.status}, {reviewPlan.wallTimeSeconds?.toFixed(2)} s
              </Badge>
            )}
          </div>
          <p className="mt-1 text-sm text-navy-700/75 max-w-2xl">{changeSubline}</p>
        </div>

        <Button
          size="sm"
          variant={formOpen ? "navy" : "outline"}
          onClick={() => setFormOpen((v) => !v)}
          className="h-10 rounded-xl px-4"
        >
          <Sparkles className="h-3.5 w-3.5" />
          Change request
          {formOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </Button>
      </div>

      {/* Instant Any-Family Share Card Picker */}
      {onLoadFamilyCard && (activePlan || pendingRepair) && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#DFD2BC] bg-white px-4 py-3 shadow-2xs text-xs">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-100 text-amberbrand-700 shrink-0">
              <Share2 className="h-4 w-4" />
            </span>
            <div>
              <div className="font-semibold text-navy-900">Send Any Family’s Table Card</div>
              <div className="text-[11px] text-navy-700/65">
                Pick any seated household below to preview &amp; copy their private EN / हिन्दी invite card.
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Choose a family for WhatsApp invite card"
              className="h-9 rounded-xl border border-[#DFD2BC] bg-[#FFFDF9] px-2.5 text-xs min-w-[200px]"
              value={pickerPartyId}
              onChange={(e) => setPickerPartyId(e.target.value)}
            >
              {problem.parties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.id})
                </option>
              ))}
            </select>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!pickerPartyId}
              onClick={() => pickerPartyId && openFamilyCard(pickerPartyId)}
              className="h-9 rounded-xl"
            >
              <Share2 className="h-3.5 w-3.5 text-amberbrand-700" />
              Open Family Card
            </Button>
          </div>
        </div>
      )}

      {/* Collapsible Studio Change Composer */}
      {formOpen && (
        <section className="overflow-hidden rounded-3xl border border-[#DFD2BC] bg-white shadow-[0_14px_38px_-18px_rgba(15,27,51,0.16)]">
          {/* Segmented Pill Switcher Header */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EFE5D5] bg-[#FAF5EC] px-4 py-3 sm:px-5">
            <span className="text-xs font-bold uppercase tracking-[0.14em] text-navy-900">
              New Change Request
            </span>
            <div className="flex flex-wrap items-center gap-1 rounded-2xl border border-[#E6DAC8] bg-white p-1">
              {onParseWhatsapp && (
                <button
                  type="button"
                  onClick={() => setChangeTab("whatsapp")}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition",
                    changeTab === "whatsapp"
                      ? "bg-[#128C7E] text-white shadow-sm"
                      : "text-navy-800 hover:bg-ivory-100"
                  )}
                >
                  <MessageSquareText className="h-3.5 w-3.5" />
                  WhatsApp / Hinglish
                </button>
              )}
              <button
                type="button"
                onClick={() => setChangeTab("late_family")}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition",
                  changeTab === "late_family"
                    ? "bg-navy-900 text-ivory-50 shadow-sm"
                    : "text-navy-800 hover:bg-ivory-100"
                )}
              >
                <UserPlus className="h-3.5 w-3.5" />
                Late family
              </button>
              <button
                type="button"
                onClick={() => setChangeTab("cancel")}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition",
                  changeTab === "cancel"
                    ? "bg-navy-900 text-ivory-50 shadow-sm"
                    : "text-navy-800 hover:bg-ivory-100"
                )}
              >
                <UserMinus className="h-3.5 w-3.5" />
                Cancellation
              </button>
              <button
                type="button"
                onClick={() => setChangeTab("close_table")}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition",
                  changeTab === "close_table"
                    ? "bg-red-700 text-white shadow-sm"
                    : "text-navy-800 hover:bg-ivory-100"
                )}
              >
                <Lock className="h-3.5 w-3.5" />
                Table closure
              </button>
            </div>
          </div>

          <div className="p-5">
            {!activePlan && (
              <p className="mb-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amberbrand-700">
                Generate an initial seating plan on Overview or Seating Plan first.
              </p>
            )}

            {changeTab === "whatsapp" && onParseWhatsapp && (
              <div className="space-y-3.5 text-xs" data-testid="whatsapp-rsvp-panel">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-semibold text-navy-700/65 mr-1">Quick samples:</span>
                  {SAMPLE_WHATSAPP_MESSAGES.map((s) => (
                    <button
                      key={s.label}
                      type="button"
                      onClick={() => {
                        setWaText(s.text);
                        setWaDraft(null);
                      }}
                      className="rounded-full border border-[#DFD2BC] bg-[#FAF5EC] px-3 py-1 text-[11px] font-medium text-navy-800 transition hover:border-amberbrand-600 hover:bg-amber-50"
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
                <textarea
                  aria-label="Paste WhatsApp or Hinglish RSVP message"
                  rows={3}
                  value={waText}
                  onChange={(e) => setWaText(e.target.value)}
                  className="w-full rounded-2xl border border-[#DFD2BC] bg-[#FFFDF9] p-3 text-xs leading-relaxed text-navy-900 focus:outline-none focus:ring-2 focus:ring-amberbrand-600"
                  placeholder="Paste a WhatsApp message (English or Hinglish)..."
                />
                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    type="button"
                    size="sm"
                    disabled={waBusy || !waText.trim()}
                    onClick={handleParseWhatsapp}
                    className="h-9 rounded-xl bg-[#128C7E] text-white hover:bg-[#0F766A]"
                  >
                    <MessageSquareText className="h-3.5 w-3.5" />
                    {waBusy ? "Parsing..." : "Parse Draft (No Changes Yet)"}
                  </Button>
                  <span className="inline-flex items-center gap-1 text-[11px] text-navy-700/70">
                    <ShieldCheck className="h-3.5 w-3.5 text-sage-600" />
                    Parsed locally · Nothing is applied until you confirm.
                  </span>
                </div>
                {waError && <p className="text-red-700">{waError}</p>}

                {waDraft && (
                  <div
                    className="rounded-2xl border border-amber-300 bg-gradient-to-br from-amber-50 to-[#FFFDF9] p-4 space-y-3"
                    data-testid="whatsapp-draft-confirm"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-semibold text-navy-900 flex items-center gap-2">
                        <Badge variant="warning">Human Confirmation Required</Badge>
                        <span>{waDraft.changeType === "CANCEL_PARTY" ? "Cancellation" : "New Family"}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowScrubbed((v) => !v)}
                        className="text-[11px] font-semibold text-amberbrand-700 underline underline-offset-2"
                      >
                        {showScrubbed ? "Hide PII-scrubbed preview" : "Show PII-scrubbed cloud preview"}
                      </button>
                    </div>

                    {showScrubbed && (
                      <div className="rounded-xl border border-[#DFD2BC] bg-white p-2.5 text-[11px] font-mono text-navy-800">
                        {waDraft.scrubbedPreview}
                      </div>
                    )}

                    {waDraft.changeType === "CANCEL_PARTY" ? (
                      <div className="max-w-sm">
                        <label className="block font-semibold mb-1">Confirm party to cancel</label>
                        <select
                          className="h-9 w-full rounded-xl border border-[#DFD2BC] bg-white px-2.5 text-xs"
                          value={cancelPartyId}
                          onChange={(e) => setCancelPartyId(e.target.value)}
                        >
                          {problem.parties.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name} ({p.id})
                            </option>
                          ))}
                        </select>
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                        <div className="sm:col-span-4">
                          <label className="block font-semibold mb-1">Family name</label>
                          <Input value={familyName} onChange={(e) => setFamilyName(e.target.value)} />
                        </div>
                        <div className="sm:col-span-2">
                          <label className="block font-semibold mb-1">Guests</label>
                          <Input
                            type="number"
                            min={1}
                            max={10}
                            value={partySize}
                            onChange={(e) => setPartySize(Number(e.target.value) || 1)}
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <label className="block font-semibold mb-1">Meal</label>
                          <select
                            className="h-10 w-full rounded-xl border border-[#DFD2BC] bg-white px-2.5 text-xs"
                            value={waMeal}
                            onChange={(e) => setWaMeal(e.target.value as WhatsAppDraft["meal"])}
                          >
                            <option value="VEG">VEG</option>
                            <option value="JAIN">JAIN</option>
                            <option value="VEGAN">VEGAN</option>
                            <option value="NON_VEG">NON_VEG</option>
                          </select>
                        </div>
                        <div className="sm:col-span-4 flex flex-wrap gap-3 pb-2.5">
                          <label className="flex items-center gap-1 cursor-pointer">
                            <input type="checkbox" checked={needsWheelchair} onChange={(e) => setNeedsWheelchair(e.target.checked)} />
                            Wheelchair
                          </label>
                          <label className="flex items-center gap-1 cursor-pointer">
                            <input type="checkbox" checked={coldSensitive} onChange={(e) => setColdSensitive(e.target.checked)} />
                            Draught-sensitive
                          </label>
                          <label className="flex items-center gap-1 cursor-pointer">
                            <input type="checkbox" checked={prefersWarm} onChange={(e) => setPrefersWarm(e.target.checked)} />
                            Prefers warm
                          </label>
                        </div>
                      </div>
                    )}

                    {waDraft.suggestedKeepApart.length > 0 && (
                      <div className="rounded-xl border border-amber-200 bg-white px-3 py-2 text-[11px] text-navy-900">
                        <strong>Detected separation note (not auto-added):</strong>{" "}
                        {waDraft.suggestedKeepApart.map((k) => `${k.guestAName} ↔ ${k.guestBName}`).join(", ")} — add on the Rules tab if these guests are in your list.
                      </div>
                    )}

                    <ul className="space-y-0.5 text-[11px] text-navy-700">
                      {waDraft.confidenceNotes.map((n, idx) => (
                        <li key={idx}>• {n}</li>
                      ))}
                    </ul>

                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        size="sm"
                        disabled={busy || !activePlan}
                        onClick={handleConfirmWhatsappDraft}
                        className="rounded-xl"
                      >
                        Confirm &amp; Run Repair Diff
                      </Button>
                      <Button type="button" size="sm" variant="outline" onClick={() => setWaDraft(null)} className="rounded-xl">
                        Discard Draft
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {changeTab === "late_family" && (
              <form onSubmit={handleLateFamily} className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end text-xs">
                <div className="sm:col-span-4">
                  <label className="block font-semibold mb-1">Family name</label>
                  <Input value={familyName} onChange={(e) => setFamilyName(e.target.value)} />
                </div>
                <div className="sm:col-span-2">
                  <label className="block font-semibold mb-1">Party size</label>
                  <Input
                    type="number"
                    min={1}
                    max={10}
                    value={partySize}
                    onChange={(e) => setPartySize(Number(e.target.value) || 1)}
                  />
                </div>
                <div className="sm:col-span-4 flex flex-wrap gap-3 pb-2.5">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" checked={needsWheelchair} onChange={(e) => setNeedsWheelchair(e.target.checked)} />
                    Wheelchair
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" checked={coldSensitive} onChange={(e) => setColdSensitive(e.target.checked)} />
                    Draught-sensitive
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" checked={prefersWarm} onChange={(e) => setPrefersWarm(e.target.checked)} />
                    Prefers warm
                  </label>
                </div>
                <div className="sm:col-span-2">
                  <Button type="submit" size="sm" disabled={busy || !activePlan} className="w-full h-10 rounded-xl">
                    Run RSVP repair
                  </Button>
                </div>
              </form>
            )}

            {changeTab === "cancel" && (
              <form onSubmit={handleCancelParty} className="flex flex-wrap items-end gap-3 text-xs">
                <div className="flex-1 min-w-[220px]">
                  <label className="block font-semibold mb-1">Family / party to cancel</label>
                  <select
                    className="h-10 w-full rounded-xl border border-[#DFD2BC] bg-white px-3 text-xs"
                    value={cancelPartyId}
                    onChange={(e) => setCancelPartyId(e.target.value)}
                  >
                    {problem.parties.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.id})
                      </option>
                    ))}
                  </select>
                </div>
                <Button type="submit" size="sm" disabled={busy || !activePlan} className="h-10 rounded-xl">
                  Remove &amp; compute diff
                </Button>
              </form>
            )}

            {changeTab === "close_table" && (
              <form onSubmit={handleCloseTable} className="flex flex-wrap items-end gap-3 text-xs">
                <div className="flex-1 min-w-[220px]">
                  <label className="block font-semibold mb-1">Table to close (e.g. T03 heater failure)</label>
                  <select
                    className="h-10 w-full rounded-xl border border-[#DFD2BC] bg-white px-3 text-xs"
                    value={closeTableId}
                    onChange={(e) => setCloseTableId(e.target.value)}
                  >
                    {derivedTables
                      .filter((t) => !t.closed)
                      .map((t) => (
                        <option key={t.id} value={t.id}>
                          {formatTableLabel(t.id)} ({t.id})
                        </option>
                      ))}
                  </select>
                </div>
                <Button type="submit" size="sm" variant="destructive" disabled={busy || !activePlan} className="h-10 rounded-xl">
                  Close table &amp; repair
                </Button>
              </form>
            )}
          </div>
        </section>
      )}

      {/* INFEASIBLE or UNKNOWN Diagnosis */}
      {pendingDiagnosis && (runState.status === "WAITING_RELAXATION" || runState.status === "UNKNOWN") && (
        <Card className="border-red-300 bg-red-50">
          <CardContent className="p-4 space-y-2.5">
            <div className="flex items-center gap-2 font-semibold text-red-800 text-sm">
              <AlertTriangle className="h-4 w-4" />
              {runState.status === "UNKNOWN"
                ? "Solver returned UNKNOWN within the time limit (not proved infeasible)"
                : "No valid repair exists under current constraints (INFEASIBLE)"}
            </div>
            <p className="text-xs text-red-900">{pendingDiagnosis.summary}</p>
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

      {/* MAIN DIFF VIEW */}
      {diff && reviewPlan && (
        <>
          {/* Dark-Emerald Zero-Shuffle Pledge Hero Ledger */}
          {zeroShuffle && (
            <div
              data-testid="changes-zero-shuffle-badge"
              className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-700/25 bg-gradient-to-r from-[#0F2A22] to-[#163B30] px-5 py-3.5 text-xs text-emerald-50 shadow-[0_12px_28px_-14px_rgba(15,42,34,0.45)]"
            >
              <div className="flex flex-wrap items-center gap-3">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-400/20 px-2.5 py-1 text-[11px] font-bold uppercase tracking-wider text-emerald-200 ring-1 ring-emerald-400/30">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Zero-Shuffle Pledge
                </span>
                <span className="tabular-nums">
                  <strong className="text-white">{zeroShuffle.kept} / {zeroShuffle.totalExisting}</strong> existing guests kept at their promised table
                </span>
                <span className="text-emerald-300/40">•</span>
                <span className="tabular-nums">
                  <strong className="text-white">{zeroShuffle.movedColdCount}</strong> cold-sensitive relocated
                </span>
                <span className="text-emerald-300/40">•</span>
                <span className="tabular-nums">
                  <strong className={hardViolations.length === 0 ? "text-emerald-300" : "text-red-300"}>
                    {hardViolations.length}
                  </strong>{" "}
                  hard rules broken
                </span>
              </div>
              <Badge variant="success" className="bg-emerald-500/25 border-emerald-400/35 text-emerald-100">
                {friendlyLevelLabel(diff.levelUsed)}
              </Badge>
            </div>
          )}

          {/* 4-Card Bento Diff Summary */}
          <div className="change-stats grid grid-cols-2 lg:grid-cols-4 gap-3.5" aria-label="Change diff summary">
            <div className="rounded-2xl border border-emerald-200 bg-gradient-to-br from-white to-sage-50 p-4 shadow-sm flex items-center gap-3.5">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-sage-100 text-sage-700 shrink-0">
                <Users className="h-5 w-5" />
              </span>
              <div className="min-w-0">
                <div className="font-serif text-lg xl:text-[19px] font-semibold leading-snug tabular-nums text-navy-900">
                  {diff.addedGuestCount} guests added
                </div>
                <div className="text-[11px] font-medium text-sage-700">New RSVPs placed</div>
              </div>
            </div>
            <div className="rounded-2xl border border-[#E6DAC8] bg-white p-4 shadow-sm flex items-center gap-3.5">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-50 text-amberbrand-700 shrink-0">
                <ArrowLeftRight className="h-5 w-5" />
              </span>
              <div className="min-w-0">
                <div className="font-serif text-lg xl:text-[19px] font-semibold leading-snug tabular-nums text-navy-900">
                  {diff.movedGuestCount} existing guests moved
                </div>
                <div className="text-[11px] font-medium text-navy-700/65">Minimal relocation</div>
              </div>
            </div>
            <div className="rounded-2xl border border-[#E6DAC8] bg-white p-4 shadow-sm flex items-center gap-3.5">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-ivory-200 text-navy-800 shrink-0">
                <XCircle className="h-5 w-5" />
              </span>
              <div className="min-w-0">
                <div className="font-serif text-lg xl:text-[19px] font-semibold leading-snug tabular-nums text-navy-900">
                  {diff.removedGuestCount} cancelled
                </div>
                <div className="text-[11px] font-medium text-navy-700/65">Seats freed up</div>
              </div>
            </div>
            <div
              className={cn(
                "rounded-2xl border p-4 shadow-sm flex items-center gap-3.5",
                hardViolations.length === 0
                  ? "border-emerald-200 bg-white"
                  : "border-red-300 bg-red-50"
              )}
            >
              <span
                className={cn(
                  "flex h-10 w-10 items-center justify-center rounded-xl shrink-0",
                  hardViolations.length === 0
                    ? "bg-sage-100 text-sage-700"
                    : "bg-red-100 text-red-700"
                )}
              >
                <ShieldCheck className="h-5 w-5" />
              </span>
              <div className="min-w-0">
                <div className="font-serif text-lg xl:text-[19px] font-semibold leading-snug tabular-nums text-navy-900">
                  {hardViolations.length} hard-rule conflicts
                </div>
                <div className="text-[11px] font-medium text-navy-700/65">Independent audit</div>
              </div>
            </div>
          </div>

          {/* Editorial Before → After Deck + Decision Column */}
          <div className="grid grid-cols-1 lg:grid-cols-[1fr_auto_1fr_0.62fr] gap-4 items-stretch">
            <div className="overflow-hidden rounded-3xl border border-[#DFD2BC] bg-white shadow-sm flex flex-col">
              <div className="flex items-center justify-between border-b border-[#EFE5D5] bg-[#FAF5EC] px-4 py-2.5">
                <span className="inline-flex items-center gap-2 font-serif text-base font-semibold text-navy-900">
                  <span className="rounded-md bg-navy-900 px-1.5 py-0.5 font-sans text-[9px] font-bold uppercase tracking-wider text-ivory-50">
                    Before
                  </span>
                  Current plan
                </span>
                <span className="text-[11px] text-navy-700/60 tabular-nums">{derivedTables.length} tables</span>
              </div>
              <div className="p-3 flex-1 studio-blueprint-bg">
                <MiniDiffHallSvg
                  tables={derivedTables}
                  highlightTableIds={changedTableIds}
                  highlightCounts={changedTableCounts}
                />
              </div>
            </div>

            <div className="hidden lg:flex items-center justify-center">
              <span className="flex h-10 w-10 items-center justify-center rounded-full border border-gold-300 bg-[#0F1B33] text-gold-300 shadow-md">
                <ArrowRight className="h-5 w-5" />
              </span>
            </div>

            <div className="overflow-hidden rounded-3xl border border-[#DFD2BC] bg-white shadow-sm flex flex-col">
              <div className="flex items-center justify-between border-b border-[#EFE5D5] bg-[#FAF5EC] px-4 py-2.5">
                <span className="inline-flex items-center gap-2 font-serif text-base font-semibold text-navy-900">
                  <span className="rounded-md bg-sage-600 px-1.5 py-0.5 font-sans text-[9px] font-bold uppercase tracking-wider text-white">
                    After
                  </span>
                  Revised plan
                </span>
                <span className="text-[11px] text-navy-700/60 tabular-nums">{friendlyLevelLabel(diff.levelUsed)}</span>
              </div>
              <div className="p-3 flex-1 studio-blueprint-bg">
                <MiniDiffHallSvg
                  tables={derivedTables}
                  highlightTableIds={changedTableIds}
                  highlightCounts={changedTableCounts}
                  moveArrows={moveArrows}
                />
              </div>
            </div>

            <div className="overflow-hidden rounded-3xl border border-[#DFD2BC] bg-white shadow-sm flex flex-col">
              <div className="bg-[#0F1B33] px-4 py-3 text-ivory-50">
                <h3 className="font-serif text-lg font-semibold">Decision Audit</h3>
              </div>
              <div className="p-4 flex-1 flex flex-col justify-between gap-4 text-xs">
                <div className="rounded-2xl border border-emerald-200 bg-sage-50 p-3 text-navy-900 flex items-start gap-2">
                  <Info className="h-4 w-4 shrink-0 mt-0.5 text-sage-700" />
                  <p className="leading-relaxed">{decisionSummary}</p>
                </div>

                <div className="space-y-2 border-t border-[#EFE5D5] pt-3">
                  <div className="flex items-center justify-between rounded-xl bg-[#FAF5EC] px-3 py-2">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-navy-900">
                      <Accessibility className="h-4 w-4 text-navy-700" /> Accessibility rules
                    </span>
                    {accessViolations.length === 0 ? (
                      <CheckCircle2 className="h-4 w-4 text-sage-600" />
                    ) : (
                      <XCircle className="h-4 w-4 text-red-600" />
                    )}
                  </div>
                  {accessViolations.length > 0 && (
                    <div className="text-[11px] text-red-700 px-1">{accessViolations[0].message}</div>
                  )}
                  <div className="flex items-center justify-between rounded-xl bg-[#FAF5EC] px-3 py-2">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-navy-900">
                      <Users className="h-4 w-4 text-navy-700" /> Separation rules
                    </span>
                    {sepViolations.length === 0 ? (
                      <CheckCircle2 className="h-4 w-4 text-sage-600" />
                    ) : (
                      <XCircle className="h-4 w-4 text-red-600" />
                    )}
                  </div>
                  {sepViolations.length > 0 && (
                    <div className="text-[11px] text-red-700 px-1">{sepViolations[0].message}</div>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Guest Diff Table */}
          <div className="overflow-hidden rounded-3xl border border-[#DFD2BC] bg-white shadow-sm">
            <div className="flex items-center justify-between border-b border-[#EFE5D5] bg-[#FAF5EC] px-5 py-3">
              <h3 className="font-serif text-lg font-semibold text-navy-900">
                Changes ({diff.moves.length})
              </h3>
              <span className="text-[11px] text-navy-700/65">
                Privacy-scoped bilingual share cards available per seated family
              </span>
            </div>
            <div className="overflow-x-auto max-h-64 overflow-y-auto">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-[#F4ECE0] border-b border-[#DFD2BC] text-navy-800 z-10">
                  <tr>
                    <th className="px-5 py-2.5 font-semibold">Guest name</th>
                    <th className="px-4 py-2.5 font-semibold">Family</th>
                    <th className="px-4 py-2.5 font-semibold">Assignment (revised plan)</th>
                    <th className="px-4 py-2.5 font-semibold">Status</th>
                    {onLoadFamilyCard && <th className="px-4 py-2.5 font-semibold text-right">Share Card</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1E8D8]">
                  {diff.moves.map((m) => {
                    const statusLabel = !m.fromTableId
                      ? "New guest"
                      : !m.toTableId
                      ? "Removed"
                      : "Moved";
                    const variant = !m.fromTableId
                      ? "success"
                      : !m.toTableId
                      ? "danger"
                      : "warning";
                    return (
                      <tr key={m.guestId}>
                        <td className="px-5 py-2.5 font-semibold text-navy-900">
                          <div className="flex items-center gap-2.5">
                            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-navy-900 text-[10px] font-bold text-gold-300">
                              {getInitials(m.guestName)}
                            </span>
                            <span>{m.guestName}</span>
                          </div>
                        </td>
                        <td className="px-4 py-2.5 text-navy-700/80">
                          {friendlyPartyName(m.partyId, m.guestName)}
                        </td>
                        <td className="px-4 py-2.5 tabular-nums font-medium text-navy-900">
                          {m.toTableId
                            ? m.fromTableId
                              ? `${formatTableLabel(m.fromTableId)} → ${formatTableLabel(m.toTableId)}`
                              : formatTableLabel(m.toTableId)
                            : `Removed from ${m.fromTableId ? formatTableLabel(m.fromTableId) : "plan"}`}
                        </td>
                        <td className="px-4 py-2.5">
                          <Badge variant={variant}>{statusLabel}</Badge>
                        </td>
                        {onLoadFamilyCard && (
                          <td className="px-4 py-2.5 text-right">
                            {m.partyId && m.toTableId ? (
                              <button
                                type="button"
                                onClick={() => openFamilyCard(m.partyId!)}
                                className="inline-flex items-center gap-1.5 rounded-full border border-[#DFD2BC] bg-[#FAF5EC] px-3 py-1 text-[11px] font-semibold text-navy-900 transition hover:border-amberbrand-600 hover:bg-amber-50"
                              >
                                <Share2 className="h-3 w-3 text-amberbrand-700" />
                                Share Card
                              </button>
                            ) : (
                              "—"
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Sticky Floating Approval Bar */}
          {pendingRepair && (
            <div className="sticky bottom-4 z-30 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-gold-400/45 bg-[#0F1B33]/95 px-5 py-3.5 text-ivory-50 shadow-[0_18px_40px_-14px_rgba(9,16,32,0.7)] backdrop-blur-md">
              <div className="flex flex-wrap items-center gap-2.5 text-xs">
                <span className="h-2 w-2 rounded-full bg-gold-400 animate-pulse" />
                <span className="font-semibold text-white">Pending proposal</span>
                <span className="text-ivory-200/75 tabular-nums">
                  {diff.addedGuestCount} added · {diff.movedGuestCount} moved · {hardViolations.length} conflicts
                </span>
              </div>
              <div className="flex items-center gap-2.5">
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => onDecideRsvp(false)}
                  className="rounded-xl border border-white/20 text-ivory-100 hover:bg-white/10 hover:text-white"
                >
                  Reject proposal
                </Button>
                <Button
                  disabled={busy || hardViolations.length > 0}
                  onClick={() => onDecideRsvp(true)}
                  className="rounded-xl bg-gradient-to-r from-[#E0A13D] to-[#C2781A] font-semibold text-[#0F1B33] hover:from-[#EAA946] hover:to-[#CE8120]"
                >
                  Approve revised plan
                </Button>
              </div>
            </div>
          )}
        </>
      )}

      {/* Privacy-Scoped Single-Family Share Card Dialog (Mobile Invite Frame!) */}
      <Dialog open={cardOpen} onOpenChange={setCardOpen}>
        <DialogContent className="max-w-lg rounded-3xl border-[#DFD2BC] bg-[#FAF5EC]" data-testid="family-share-card-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 font-serif text-2xl text-navy-900">
              <Share2 className="h-5 w-5 text-amberbrand-600" />
              Single-Family Share Card
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Badge variant="success" className="text-[11px]">
                <ShieldCheck className="h-3 w-3" />
                Privacy-scoped · 0 other guests · 0 feud rules · 0 medical notes
              </Badge>
              <div className="inline-flex rounded-full border border-[#DFD2BC] bg-white p-0.5">
                <button
                  type="button"
                  onClick={() => cardPartyId && openFamilyCard(cardPartyId, "en")}
                  className={cn(
                    "rounded-full px-3 py-1 text-xs font-semibold transition",
                    cardLang === "en" ? "bg-navy-900 text-ivory-50" : "text-navy-800 hover:bg-ivory-100"
                  )}
                >
                  EN
                </button>
                <button
                  type="button"
                  onClick={() => cardPartyId && openFamilyCard(cardPartyId, "hi")}
                  className={cn(
                    "rounded-full px-3 py-1 text-xs font-semibold transition",
                    cardLang === "hi" ? "bg-amberbrand-600 text-white" : "text-navy-800 hover:bg-ivory-100"
                  )}
                >
                  हिन्दी
                </button>
              </div>
            </div>

            {cardError && <p className="text-red-700">{cardError}</p>}
            {cardData && (
              <div className="space-y-3.5">
                {/* Mobile Wedding Invite Card Preview */}
                <div className="mx-auto max-w-sm overflow-hidden rounded-3xl border-2 border-[#D4B475]/80 bg-white shadow-[0_16px_34px_-14px_rgba(15,27,51,0.28)]">
                  <div className="bg-gradient-to-br from-[#0F1B33] to-[#1D3154] px-5 py-4 text-center text-ivory-50">
                    <div className="flex items-center justify-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.2em] text-gold-300">
                      <BrandMark size={18} />
                      <span>Baithak · Seating Invite</span>
                    </div>
                    <div className="mt-1 font-serif text-xl font-semibold text-white">
                      {cardData.partyName}
                    </div>
                    <div className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-gold-400/20 px-3 py-0.5 text-[11px] font-semibold text-gold-300 ring-1 ring-gold-300/40">
                      {cardData.tables.join(", ")} · Plan v{cardData.planVersion}
                    </div>
                  </div>
                  <div className="p-4 space-y-3">
                    <div className="rounded-xl bg-[#FAF5EC] px-3 py-2 text-center text-navy-800 leading-relaxed">
                      {cardData.routeNote}
                    </div>
                    {cardData.comfortNote && (
                      <div className="rounded-xl border border-emerald-200 bg-sage-50 px-3 py-1.5 text-center font-medium text-emerald-800">
                        {cardData.comfortNote}
                      </div>
                    )}
                    <div className="divide-y divide-[#F1E8D8] pt-1">
                      {cardData.seats.map((s) => (
                        <div key={`${s.tableId}-${s.seatNumber}-${s.name}`} className="flex items-center justify-between py-1.5">
                          <span className="font-semibold text-navy-900">{s.name}</span>
                          <span className="rounded-full bg-[#FAF5EC] px-2 py-0.5 text-[10px] font-medium text-navy-800">
                            {s.tableName} · #{s.seatNumber} · {s.meal}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block font-semibold text-navy-900 mb-1">
                    Ready-to-send WhatsApp message
                  </label>
                  <pre className="whitespace-pre-wrap rounded-2xl border border-[#DFD2BC] bg-white p-3 text-[11px] leading-relaxed font-sans text-navy-900">
                    {cardData.whatsappText}
                  </pre>
                </div>

                <div className="flex justify-end">
                  <Button size="sm" onClick={handleCopyCard} className="rounded-xl bg-[#128C7E] text-white hover:bg-[#0F766A]">
                    <Copy className="h-3.5 w-3.5" />
                    {copied ? "Copied!" : "Copy WhatsApp Message"}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
};
