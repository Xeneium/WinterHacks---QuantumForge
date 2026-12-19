import React, { useMemo, useState } from "react";
import {
  CheckCircle2,
  Flame,
  Link2,
  Lock,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
  Users,
} from "lucide-react";
import { KeepApartRule, SeatingProblem } from "../generated/types";
import { formatTableLabel } from "../lib/hallData";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

interface RulesViewProps {
  problem: SeatingProblem;
  busy: boolean;
  embedded?: boolean;
  onAddKeepApart: (rule: KeepApartRule) => Promise<void>;
  onDeleteKeepApart: (id: string) => Promise<void>;
  onPinGuest: (guestId: string, tableId: string | null) => Promise<void>;
  onParseNatural: (text: string) => Promise<any>;
}

const EXAMPLE_PROMPTS = [
  "Keep Uncle Ramesh and Uncle Suresh apart by 2 tables",
  "Separate Kapoor uncle and Verma uncle",
];

export const RulesView: React.FC<RulesViewProps> = ({
  problem,
  busy,
  embedded = false,
  onAddKeepApart,
  onDeleteKeepApart,
  onPinGuest,
  onParseNatural,
}) => {
  const [guestA, setGuestA] = useState(problem.guests[0]?.id || "");
  const [guestB, setGuestB] = useState(problem.guests[1]?.id || "");
  const [minDist, setMinDist] = useState(2);
  const [reason, setReason] = useState("");
  const [nlText, setNlText] = useState("");
  const [nlParsed, setNlParsed] = useState<any | null>(null);
  const [nlNotice, setNlNotice] = useState<string | null>(null);
  const [showRawJson, setShowRawJson] = useState(false);

  const guestMap = useMemo(
    () => new Map(problem.guests.map((g) => [g.id, g])),
    [problem.guests]
  );

  const handleAddKeepApart = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!guestA || !guestB || guestA === guestB) return;
    await onAddKeepApart({
      id: `ka_${Date.now().toString(36)}`,
      guestA,
      guestB,
      minTableDistance: minDist,
      reason: reason.trim() || "Organizer keep-apart rule",
    });
    setReason("");
  };

  const handleParse = async () => {
    if (!nlText.trim()) return;
    setNlNotice(null);
    const res = await onParseNatural(nlText);
    setNlParsed(res);
  };

  const extractedKeepAparts: Array<{
    guestA?: string;
    guestB?: string;
    guestAName?: string;
    guestBName?: string;
    minTableDistance?: number;
    reason?: string;
  }> = Array.isArray(nlParsed?.keepApart) ? nlParsed.keepApart : [];

  const handleApplyParsedPair = async (item: (typeof extractedKeepAparts)[number]) => {
    const idA =
      item.guestA ||
      problem.guests.find((g) => g.name.toLowerCase().includes((item.guestAName || "").toLowerCase()))?.id;
    const idB =
      item.guestB ||
      problem.guests.find((g) => g.name.toLowerCase().includes((item.guestBName || "").toLowerCase()))?.id;
    if (!idA || !idB || idA === idB) {
      setNlNotice("Pick the two matching guests in the dropdowns above to add this pair.");
      return;
    }
    await onAddKeepApart({
      id: `ka_nl_${Date.now().toString(36)}`,
      guestA: idA,
      guestB: idB,
      minTableDistance: item.minTableDistance ?? 2,
      reason: item.reason || "Added from plain-English assistant",
    });
    setNlNotice("Added keep-apart rule! Re-generate the seating plan whenever you’re ready.");
  };

  const keepApartRules = problem.rules.keepApart || [];
  const togetherRules = problem.rules.mustSitTogether || [];
  const pinRules = problem.rules.pins || [];

  return (
    <div className="space-y-6">
      {!embedded && (
        <div>
          <h1 className="font-serif text-3xl font-semibold tracking-tight text-navy-900">
            Seating Rules
          </h1>
          <p className="mt-1 text-sm text-navy-700/75">
            Tell us who should sit apart, who stays together, and any VIP table pins in simple words.
          </p>
        </div>
      )}

      {/* Plain-English Sentence Rule Assistant (Friendly first!) */}
      <section className="rounded-3xl border border-[#DFD2BC] bg-white p-5 shadow-[0_14px_38px_-18px_rgba(15,27,51,0.14)] space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-100 text-amberbrand-700">
              <Sparkles className="h-4 w-4" />
            </span>
            <div>
              <h2 className="font-serif text-lg font-semibold text-navy-900">
                Type a rule in plain words
              </h2>
              <p className="text-xs text-navy-700/70">
                Nothing changes until you preview and click Apply.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {EXAMPLE_PROMPTS.map((ex) => (
              <button
                key={ex}
                type="button"
                onClick={() => {
                  setNlText(ex);
                  setNlParsed(null);
                  setNlNotice(null);
                }}
                className="rounded-full border border-[#DFD2BC] bg-[#FAF5EC] px-3 py-1 text-[11px] font-medium text-navy-800 hover:border-amberbrand-600"
              >
                Try: {ex}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-col sm:flex-row gap-2.5">
          <Input
            value={nlText}
            onChange={(e) => setNlText(e.target.value)}
            placeholder='e.g. "Keep Uncle Ramesh and Uncle Suresh apart by 2 tables"'
            className="rounded-xl flex-1"
          />
          <Button onClick={handleParse} disabled={busy || !nlText.trim()} className="rounded-xl px-5">
            Preview Rule
          </Button>
        </div>

        {nlNotice && (
          <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-sage-50 px-3 py-2 text-xs font-medium text-sage-700">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {nlNotice}
          </div>
        )}

        {nlParsed && (
          <div className="rounded-2xl border border-amber-200 bg-[#FAF5EC] p-4 space-y-2.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-navy-900">Suggested rule preview</span>
              <button
                type="button"
                onClick={() => setShowRawJson((v) => !v)}
                className="text-[11px] text-navy-700/70 underline"
              >
                {showRawJson ? "Hide details" : "Show technical details"}
              </button>
            </div>

            {extractedKeepAparts.length > 0 ? (
              <div className="space-y-2">
                {extractedKeepAparts.map((item, idx) => (
                  <div
                    key={idx}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#DFD2BC] bg-white px-3.5 py-2.5"
                  >
                    <span>
                      Keep <strong>{item.guestAName || item.guestA}</strong> apart from{" "}
                      <strong>{item.guestBName || item.guestB}</strong> (at least{" "}
                      <strong>{item.minTableDistance ?? 2}</strong> tables apart)
                    </span>
                    <Button size="sm" onClick={() => handleApplyParsedPair(item)} disabled={busy} className="rounded-xl">
                      <CheckCircle2 className="h-3.5 w-3.5" /> Apply Rule
                    </Button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-navy-700/80">
                {nlParsed.note || nlParsed.summary || "Use the sentence builder right below to pick exact guests."}
              </p>
            )}

            {showRawJson && (
              <pre className="rounded-xl bg-white border border-[#DFD2BC] p-3 text-[11px] overflow-x-auto">
                {JSON.stringify(nlParsed, null, 2)}
              </pre>
            )}
          </div>
        )}
      </section>

      {/* Natural Sentence Keep-Apart Builder */}
      <section className="overflow-hidden rounded-3xl border border-[#DFD2BC] bg-white shadow-[0_14px_38px_-18px_rgba(15,27,51,0.14)]">
        <div className="border-b border-[#EFE5D5] bg-[#FAF5EC] px-5 py-3.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-amberbrand-600" />
            <h2 className="font-serif text-lg font-semibold text-navy-900">
              Keep-apart pairs ({keepApartRules.length})
            </h2>
          </div>
          <span className="text-xs text-navy-700/65">
            Never seated at the same or neighboring tables
          </span>
        </div>

        <div className="p-5 space-y-4">
          <form onSubmit={handleAddKeepApart} className="rounded-2xl border border-[#EFE5D5] bg-[#FFFDF9] p-4 space-y-3 text-xs">
            <div className="font-semibold text-navy-900">Build a separation rule:</div>
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
              <div className="sm:col-span-3">
                <label className="block font-semibold text-navy-700 mb-1">Keep this guest</label>
                <select
                  className="h-10 w-full rounded-xl border border-[#DFD2BC] bg-white px-2.5 text-xs"
                  value={guestA}
                  onChange={(e) => setGuestA(e.target.value)}
                >
                  {problem.guests.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-3">
                <label className="block font-semibold text-navy-700 mb-1">Away from</label>
                <select
                  className="h-10 w-full rounded-xl border border-[#DFD2BC] bg-white px-2.5 text-xs"
                  value={guestB}
                  onChange={(e) => setGuestB(e.target.value)}
                >
                  {problem.guests.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block font-semibold text-navy-700 mb-1">Tables apart</label>
                <Input
                  type="number"
                  min={1}
                  max={6}
                  value={minDist}
                  onChange={(e) => setMinDist(Number(e.target.value) || 1)}
                  className="rounded-xl"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-semibold text-navy-700 mb-1">Reason (private)</label>
                <Input
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Optional note"
                  className="rounded-xl"
                />
              </div>
              <div className="sm:col-span-2">
                <Button type="submit" disabled={busy || guestA === guestB} className="w-full h-10 rounded-xl">
                  <Plus className="h-4 w-4" /> Add pair
                </Button>
              </div>
            </div>
          </form>

          <div className="space-y-2">
            {keepApartRules.map((r) => (
              <div
                key={r.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#EFE5D5] bg-[#FAF5EC] px-4 py-3 text-xs"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-navy-900">
                    {guestMap.get(r.guestA)?.name || r.guestA}
                  </span>
                  <span className="text-navy-700/50">apart from</span>
                  <span className="font-semibold text-navy-900">
                    {guestMap.get(r.guestB)?.name || r.guestB}
                  </span>
                  <Badge variant="warning">At least {r.minTableDistance ?? 2} tables apart</Badge>
                  {r.reason && <span className="text-navy-700/70">· {r.reason}</span>}
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => onDeleteKeepApart(r.id)}
                  className="rounded-lg hover:bg-red-50"
                >
                  <Trash2 className="h-3.5 w-3.5 text-red-600" />
                </Button>
              </div>
            ))}
            {keepApartRules.length === 0 && (
              <p className="text-xs text-navy-700/65">No keep-apart pairs set yet.</p>
            )}
          </div>
        </div>
      </section>

      {/* Seat-Together + Pinned VIP Placements */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="overflow-hidden rounded-3xl border border-[#DFD2BC] bg-white shadow-sm">
          <div className="border-b border-[#EFE5D5] bg-[#FAF5EC] px-5 py-3.5 flex items-center gap-2">
            <Link2 className="h-4 w-4 text-sage-700" />
            <h2 className="font-serif text-lg font-semibold text-navy-900">
              Sit-together pairs ({togetherRules.length})
            </h2>
          </div>
          <div className="p-5 space-y-2 text-xs">
            {togetherRules.map((r) => (
              <div key={r.id} className="rounded-2xl border border-[#EFE5D5] bg-[#FAF5EC] px-3.5 py-2.5">
                <div className="font-semibold text-navy-900">
                  {r.guestIds.map((gid) => guestMap.get(gid)?.name || gid).join(" + ")}
                </div>
                {r.reason && <div className="text-navy-700/70 mt-0.5">{r.reason}</div>}
              </div>
            ))}
            {togetherRules.length === 0 && (
              <p className="text-navy-700/65">
                Families automatically stay together. Add cross-family sit-together requests only when two households must share a table.
              </p>
            )}
          </div>
        </div>

        <div className="overflow-hidden rounded-3xl border border-[#DFD2BC] bg-white shadow-sm">
          <div className="border-b border-[#EFE5D5] bg-[#FAF5EC] px-5 py-3.5 flex items-center gap-2">
            <Lock className="h-4 w-4 text-navy-800" />
            <h2 className="font-serif text-lg font-semibold text-navy-900">
              Pinned VIP seats ({pinRules.length})
            </h2>
          </div>
          <div className="p-5 space-y-2 text-xs">
            {pinRules.map((p) => (
              <div
                key={p.id}
                className="flex items-center justify-between rounded-2xl border border-[#EFE5D5] bg-[#FAF5EC] px-3.5 py-2.5"
              >
                <span>
                  <strong className="text-navy-900">{guestMap.get(p.guestId)?.name || p.guestId}</strong>{" "}
                  <span className="text-navy-700/60">→</span> {formatTableLabel(p.tableId)}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => onPinGuest(p.guestId, null)}
                  className="rounded-lg"
                >
                  Unpin
                </Button>
              </div>
            ))}
            {pinRules.length === 0 && (
              <p className="text-navy-700/65">
                No VIP pins yet. Use <strong>Guests → Manage</strong> to lock someone to a specific head table.
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Automatic Safeguards Reassurance Bar */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="rounded-3xl border border-emerald-200 bg-sage-50/70 p-5 space-y-2">
          <div className="flex items-center gap-2 font-serif text-base font-semibold text-navy-900">
            <ShieldCheck className="h-5 w-5 text-sage-700" />
            Always protected (never broken)
          </div>
          <ul className="text-xs space-y-1.5 text-navy-900/90">
            <li>• Every guest gets an open seat — no table over capacity or closed.</li>
            <li>• Wheelchair guests sit at step-free tables near the ramp.</li>
            <li>• Draught-sensitive elders stay away from doors and above warmth {problem.warmthFloor ?? 6.0}/10.</li>
            <li>• Families, pins, and keep-apart rules stay respected at all times.</li>
          </ul>
        </div>

        <div className="rounded-3xl border border-amber-200 bg-amber-50/60 p-5 space-y-2">
          <div className="flex items-center gap-2 font-serif text-base font-semibold text-navy-900">
            <Flame className="h-5 w-5 text-amberbrand-600" />
            Gentle comfort priorities
          </div>
          <ul className="text-xs space-y-1.5 text-navy-900/90">
            <li>• Highest-need elders get priority access to tables beside heaters.</li>
            <li>• Warm seats are shared fairly across equally deserving families.</li>
            <li>• A small buffer stays open across tables so late RSVPs rarely shuffle anyone.</li>
          </ul>
        </div>
      </div>
    </div>
  );
};
