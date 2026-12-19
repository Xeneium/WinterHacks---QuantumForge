import React, { useEffect, useMemo, useState } from "react";
import {
  Accessibility,
  ArrowRight,
  CheckCircle2,
  Flame,
  Info,
  Lock,
  Plus,
  Search,
  SlidersHorizontal,
  Upload,
  UserPlus,
  Users,
} from "lucide-react";
import { Guest, KeepApartRule, SeatingPlan, SeatingProblem, TableDerived } from "../generated/types";
import { formatTableLabel } from "../lib/hallData";
import { cn } from "../lib/utils";
import { RulesView } from "./RulesView";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";

interface GuestsViewProps {
  problem: SeatingProblem;
  derivedTables?: TableDerived[];
  activePlan: SeatingPlan | null;
  busy: boolean;
  subTab?: "guests" | "rules";
  onChangeSubTab?: (tab: "guests" | "rules") => void;
  quickSignal?: { nonce: number; intent: string } | null;
  onContinueToPlan?: () => void;
  onImportCsv: (file: File) => Promise<void>;
  onAddKeepApart: (rule: KeepApartRule) => Promise<void>;
  onDeleteKeepApart?: (id: string) => Promise<void>;
  onPinGuest: (guestId: string, tableId: string | null) => Promise<void>;
  onParseNatural?: (text: string) => Promise<any>;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] || "") + (parts[1]?.[0] || "")).toUpperCase() || "G";
}

export const GuestsView: React.FC<GuestsViewProps> = ({
  problem,
  derivedTables = [],
  activePlan,
  busy,
  subTab: controlledSubTab,
  onChangeSubTab,
  quickSignal,
  onContinueToPlan,
  onImportCsv,
  onAddKeepApart,
  onDeleteKeepApart,
  onPinGuest,
  onParseNatural,
}) => {
  const [localSubTab, setLocalSubTab] = useState<"guests" | "rules">("guests");
  const activeTab = controlledSubTab ?? localSubTab;
  const setActiveTab = (next: "guests" | "rules") => {
    setLocalSubTab(next);
    onChangeSubTab?.(next);
  };
  const [search, setSearch] = useState("");
  const [needFilter, setNeedFilter] = useState<"all" | "wheelchair" | "cold" | "warm" | "pinned">("all");
  const [visibleLimit, setVisibleLimit] = useState(120);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingGuest, setEditingGuest] = useState<Guest | null>(null);
  const [localNotice, setLocalNotice] = useState<string | null>(null);

  // Add / Manage form state
  const [formName, setFormName] = useState("");
  const [formFamily, setFormFamily] = useState("");
  const [formPartySize, setFormPartySize] = useState(1);
  const [formWheelchair, setFormWheelchair] = useState(false);
  const [formColdSensitive, setFormColdSensitive] = useState(false);
  const [formPrefersWarm, setFormPrefersWarm] = useState(false);
  const [formConfirmed, setFormConfirmed] = useState(true);
  const [formPinTableId, setFormPinTableId] = useState<string>("");
  const [formKeepApartId, setFormKeepApartId] = useState("");
  const [formNotes, setFormNotes] = useState("");

  const partyMap = useMemo(
    () => new Map(problem.parties.map((p) => [p.id, p])),
    [problem.parties]
  );

  const tablesList = useMemo(
    () => (derivedTables.length > 0 ? derivedTables : problem.venue.tables),
    [derivedTables, problem.venue.tables]
  );

  const filteredGuests = useMemo(() => {
    const q = search.trim().toLowerCase();
    return problem.guests.filter((g) => {
      if (needFilter === "wheelchair" && !g.wheelchair) return false;
      if (needFilter === "cold" && !g.coldSensitive) return false;
      if (needFilter === "warm" && !g.prefersWarm) return false;
      if (needFilter === "pinned" && !g.pinnedTable) return false;

      if (!q) return true;
      const partyName = partyMap.get(g.partyId)?.name.toLowerCase() || "";
      const assignedTid = activePlan?.assignments[g.id]?.tableId?.toLowerCase() || "";
      const assignedLabel = assignedTid ? formatTableLabel(assignedTid).toLowerCase() : "";
      return (
        g.name.toLowerCase().includes(q) ||
        g.partyId.toLowerCase().includes(q) ||
        partyName.includes(q) ||
        assignedTid.includes(q) ||
        assignedLabel.includes(q)
      );
    });
  }, [problem.guests, search, needFilter, partyMap, activePlan]);

  const openAddDialog = () => {
    setEditingGuest(null);
    setFormName("");
    setFormFamily("");
    setFormPartySize(1);
    setFormWheelchair(false);
    setFormColdSensitive(false);
    setFormPrefersWarm(false);
    setFormConfirmed(true);
    setFormPinTableId("");
    setFormKeepApartId("");
    setFormNotes("");
    setDialogOpen(true);
  };

  const openManageDialog = (g: Guest) => {
    setEditingGuest(g);
    setFormName(g.name);
    setFormFamily(partyMap.get(g.partyId)?.name || g.partyId);
    setFormPartySize(1);
    setFormWheelchair(Boolean(g.wheelchair));
    setFormColdSensitive(Boolean(g.coldSensitive));
    setFormPrefersWarm(Boolean(g.prefersWarm));
    setFormConfirmed(Boolean(g.needsConfirmedByOrganizer));
    setFormPinTableId(g.pinnedTable || "");
    setFormKeepApartId("");
    setFormNotes("");
    setDialogOpen(true);
  };

  const handleSaveForm = async (e: React.FormEvent) => {
    e.preventDefault();

    if (editingGuest) {
      let actions: string[] = [];
      const currentPin = editingGuest.pinnedTable || "";
      if (formPinTableId !== currentPin) {
        await onPinGuest(editingGuest.id, formPinTableId || null);
        actions.push(formPinTableId ? `pinned to ${formatTableLabel(formPinTableId)}` : "unpinned");
      }
      if (formKeepApartId && formKeepApartId !== editingGuest.id) {
        const otherName = problem.guests.find((x) => x.id === formKeepApartId)?.name || formKeepApartId;
        await onAddKeepApart({
          id: `ka_${editingGuest.id}_${formKeepApartId}`,
          guestA: editingGuest.id,
          guestB: formKeepApartId,
          minTableDistance: 2,
          reason: formNotes.trim() || "Added from guest directory",
        });
        actions.push(`kept apart from ${otherName}`);
      }
      setLocalNotice(
        actions.length > 0
          ? `Updated ${editingGuest.name}: ${actions.join(" and ")}. Re-generate the seating plan whenever you're ready.`
          : `No seating rules changed for ${editingGuest.name}.`
      );
      setDialogOpen(false);
      return;
    }

    if (!formName.trim()) return;
    const partyId = `P_ADD_${Date.now().toString(36).slice(-5)}`;
    const partyName = formFamily.trim() || `${formName.trim()} Family`;
    const count = Math.max(1, Math.min(12, formPartySize));
    const header = "name,partyId,partyName,wheelchair,coldSensitive,prefersWarm,needsConfirmedByOrganizer,notes";
    const rows: string[] = [];
    for (let i = 0; i < count; i += 1) {
      const gName = i === 0 ? formName.trim() : `${formName.trim()} (+${i})`;
      const safeNotes = formNotes.replace(/"/g, '""');
      rows.push(
        `"${gName.replace(/"/g, '""')}","${partyId}","${partyName.replace(/"/g, '""')}",${
          i === 0 && formWheelchair
        },${formColdSensitive},${formPrefersWarm},${formConfirmed},"${safeNotes}"`
      );
    }
    const csvBlob = new Blob([[header, ...rows].join("\n")], { type: "text/csv" });
    const file = new File([csvBlob], "new_guest.csv", { type: "text/csv" });
    await onImportCsv(file);
    setLocalNotice(`Added ${count} guest(s) in ${partyName} to your wedding list.`);
    setDialogOpen(false);
  };

  const wcCount = problem.guests.filter((g) => g.wheelchair).length;
  const coldCount = problem.guests.filter((g) => g.coldSensitive).length;
  const warmCount = problem.guests.filter((g) => g.prefersWarm).length;
  const pinnedCount = problem.guests.filter((g) => Boolean(g.pinnedTable)).length;
  const totalRulesCount =
    (problem.rules.keepApart?.length ?? 0) +
    (problem.rules.mustSitTogether?.length ?? 0) +
    (problem.rules.pins?.length ?? 0);

  useEffect(() => {
    if (!quickSignal) return;
    if (quickSignal.intent === "add-guest") {
      setActiveTab("guests");
      openAddDialog();
    } else if (quickSignal.intent === "rules") {
      setActiveTab("rules");
    }
  }, [quickSignal?.nonce]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-serif text-3xl font-semibold tracking-tight text-navy-900">
            Guests &amp; Family Rules
          </h1>
          <p className="mt-1 text-sm text-navy-700/75">
            {problem.guests.length} guests · {wcCount} wheelchair spaces · {coldCount} draught-sensitive · {warmCount} warm wishes · {totalRulesCount} special rule(s).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-xl border border-[#DFD2BC] bg-white px-3.5 text-xs font-semibold text-navy-900 transition hover:bg-ivory-100">
            <Upload className="h-3.5 w-3.5 text-amberbrand-700" />
            Import CSV
            <input
              type="file"
              accept=".csv"
              className="hidden"
              disabled={busy}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void onImportCsv(f);
              }}
            />
          </label>
          <Button size="sm" onClick={openAddDialog} disabled={busy} className="h-10 rounded-xl px-4">
            <UserPlus className="h-4 w-4" /> Add guest / family
          </Button>
          {onContinueToPlan && (
            <Button size="sm" variant="outline" onClick={onContinueToPlan} className="h-10 rounded-xl px-4">
              Next: Seating Plan <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>
      </div>

      {/* Unified Guests <-> Family Rules Switcher (zero hunting!) */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-2xl border border-[#DFD2BC] bg-white p-1 shadow-2xs">
          <button
            type="button"
            onClick={() => setActiveTab("guests")}
            className={cn(
              "inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition",
              activeTab === "guests"
                ? "bg-navy-900 text-ivory-50 shadow-sm"
                : "text-navy-800 hover:bg-[#FAF5EC]"
            )}
          >
            <Users className="h-3.5 w-3.5" />
            Guest Directory ({problem.guests.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("rules")}
            className={cn(
              "inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition",
              activeTab === "rules"
                ? "bg-navy-900 text-ivory-50 shadow-sm"
                : "text-navy-800 hover:bg-[#FAF5EC]"
            )}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            Family Rules &amp; VIP Pins ({totalRulesCount})
          </button>
        </div>
      </div>

      {activeTab === "rules" && onDeleteKeepApart && onParseNatural ? (
        <RulesView
          embedded
          problem={problem}
          busy={busy}
          onAddKeepApart={onAddKeepApart}
          onDeleteKeepApart={onDeleteKeepApart}
          onPinGuest={onPinGuest}
          onParseNatural={onParseNatural}
        />
      ) : (
        <>

      {localNotice && (
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-sage-50 px-4 py-3 text-xs font-medium text-sage-700">
          <span className="flex items-center gap-2">
            <Info className="h-4 w-4 shrink-0" />
            {localNotice}
          </span>
          <button type="button" onClick={() => setLocalNotice(null)} className="underline font-semibold shrink-0">
            Dismiss
          </button>
        </div>
      )}

      {/* Search + Friendly Filter Chips */}
      <div className="rounded-3xl border border-[#DFD2BC] bg-white p-4 shadow-[0_10px_28px_-16px_rgba(15,27,51,0.12)] flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[220px] max-w-md">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-navy-700/50" />
          <Input
            aria-label="Search guests"
            placeholder="Search by guest name, family, or table..."
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setVisibleLimit(120);
            }}
            className="pl-9 rounded-xl"
          />
        </div>
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              ["all", `All (${problem.guests.length})`],
              ["wheelchair", `Wheelchair (${wcCount})`],
              ["cold", `Avoid draughts (${coldCount})`],
              ["warm", `Prefers warm (${warmCount})`],
              ["pinned", `Pinned VIPs (${pinnedCount})`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setNeedFilter(key)}
              className={`rounded-full px-3 py-1.5 text-xs font-semibold transition ${
                needFilter === key
                  ? "bg-navy-900 text-ivory-50 shadow-sm"
                  : "border border-[#DFD2BC] bg-[#FAF5EC] text-navy-800 hover:bg-ivory-200"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Friendly Guest Directory */}
      <div className="overflow-hidden rounded-3xl border border-[#DFD2BC] bg-white shadow-[0_14px_38px_-18px_rgba(15,27,51,0.14)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EFE5D5] bg-[#FAF5EC] px-5 py-3.5">
          <div>
            <h2 className="font-serif text-lg font-semibold text-navy-900">
              Guest directory ({filteredGuests.length})
            </h2>
            <p className="text-xs text-navy-700/65">
              Click <strong>Manage</strong> on any guest to pin their table or keep them apart from someone.
            </p>
          </div>
        </div>

        <div className="overflow-x-auto max-h-[540px] overflow-y-auto">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-[#F4ECE0] border-b border-[#DFD2BC] text-navy-800 z-10">
              <tr>
                <th className="px-5 py-2.5 font-semibold">Guest</th>
                <th className="px-4 py-2.5 font-semibold">Family group</th>
                <th className="px-4 py-2.5 font-semibold">Comfort &amp; Access Needs</th>
                <th className="px-4 py-2.5 font-semibold">Confirmed</th>
                <th className="px-4 py-2.5 font-semibold">Table</th>
                <th className="px-5 py-2.5 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1E8D8]">
              {filteredGuests.slice(0, visibleLimit).map((g) => {
                const party = partyMap.get(g.partyId);
                const assigned = activePlan?.assignments[g.id];
                return (
                  <tr key={g.id}>
                    <td className="px-5 py-2.5 font-semibold text-navy-900">
                      <div className="flex items-center gap-2.5">
                        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-navy-900 text-[10px] font-bold text-gold-300">
                          {getInitials(g.name)}
                        </span>
                        <span>{g.name}</span>
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-navy-700/80">{party?.name || g.partyId}</td>
                    <td className="px-4 py-2.5">
                      <div className="flex flex-wrap gap-1">
                        {g.wheelchair && (
                          <Badge variant="accessible">
                            <Accessibility className="h-3 w-3" /> Wheelchair
                          </Badge>
                        )}
                        {g.coldSensitive && (
                          <Badge variant="warning">
                            <Flame className="h-3 w-3" /> Avoid draughts
                          </Badge>
                        )}
                        {g.prefersWarm && <Badge variant="warm">Prefers warm</Badge>}
                        {!g.wheelchair && !g.coldSensitive && !g.prefersWarm && (
                          <span className="text-navy-700/45">Standard</span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-2.5">
                      {g.needsConfirmedByOrganizer ? (
                        <span className="inline-flex items-center gap-1 text-sage-700 font-medium">
                          <CheckCircle2 className="h-3.5 w-3.5" /> Ready
                        </span>
                      ) : (
                        <span className="text-navy-700/50">Pending</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 font-semibold text-navy-900">
                      {assigned ? (
                        formatTableLabel(assigned.tableId)
                      ) : g.pinnedTable ? (
                        <span className="inline-flex items-center gap-1 text-amberbrand-700">
                          <Lock className="h-3 w-3" /> {formatTableLabel(g.pinnedTable)}
                        </span>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="px-5 py-2.5 text-right space-x-1.5">
                      <Button size="sm" variant="outline" onClick={() => openManageDialog(g)} className="rounded-lg">
                        Manage
                      </Button>
                      {g.pinnedTable && (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy}
                          onClick={() => onPinGuest(g.id, null)}
                          className="rounded-lg"
                        >
                          Unpin
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {filteredGuests.length > visibleLimit && (
            <div className="flex items-center justify-center gap-3 p-3.5 text-xs text-navy-700/75 bg-[#FAF5EC] border-t border-[#EFE5D5]">
              <span>
                Showing {visibleLimit} of {filteredGuests.length} guests
              </span>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setVisibleLimit((n) => n + 150)}
                className="rounded-xl"
              >
                Show more
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setVisibleLimit(filteredGuests.length)}
                className="rounded-xl"
              >
                Show all
              </Button>
            </div>
          )}
        </div>
      </div>
      </>
      )}

      {/* Add / Manage Guest Dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-lg rounded-3xl border-[#DFD2BC] bg-[#FAF5EC]">
          <DialogHeader>
            <DialogTitle className="font-serif text-2xl text-navy-900">
              {editingGuest ? editingGuest.name : "Add guest or family"}
            </DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSaveForm} className="space-y-3.5 text-xs">
            {editingGuest ? (
              <>
                <div className="rounded-2xl border border-[#DFD2BC] bg-white p-3.5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-navy-900">
                      Family: {partyMap.get(editingGuest.partyId)?.name || editingGuest.partyId}
                    </span>
                    {activePlan?.assignments[editingGuest.id] && (
                      <Badge variant="success">
                        Currently {formatTableLabel(activePlan.assignments[editingGuest.id].tableId)}
                      </Badge>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {editingGuest.wheelchair && <Badge variant="accessible">Wheelchair space</Badge>}
                    {editingGuest.coldSensitive && <Badge variant="warning">Draught-sensitive</Badge>}
                    {editingGuest.prefersWarm && <Badge variant="warm">Prefers warm table</Badge>}
                    {!editingGuest.wheelchair && !editingGuest.coldSensitive && !editingGuest.prefersWarm && (
                      <span className="text-navy-700/60">No special comfort flags</span>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-semibold text-navy-900 mb-1">
                      Pin to a specific table
                    </label>
                    <select
                      className="h-10 w-full rounded-xl border border-[#DFD2BC] bg-white px-2.5 text-xs"
                      value={formPinTableId}
                      onChange={(e) => setFormPinTableId(e.target.value)}
                    >
                      <option value="">Let solver pick best table</option>
                      {tablesList.map((t) => (
                        <option key={t.id} value={t.id}>
                          {formatTableLabel(t.id)}
                          {t.closed ? " (closed)" : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block font-semibold text-navy-900 mb-1">
                      Keep apart from another guest
                    </label>
                    <select
                      className="h-10 w-full rounded-xl border border-[#DFD2BC] bg-white px-2.5 text-xs"
                      value={formKeepApartId}
                      onChange={(e) => setFormKeepApartId(e.target.value)}
                    >
                      <option value="">No new keep-apart</option>
                      {problem.guests
                        .filter((x) => x.id !== editingGuest.id)
                        .map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.name} ({partyMap.get(g.partyId)?.name || g.partyId})
                          </option>
                        ))}
                    </select>
                  </div>
                </div>
              </>
            ) : (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-semibold mb-1">Guest name</label>
                    <Input value={formName} onChange={(e) => setFormName(e.target.value)} required />
                  </div>
                  <div>
                    <label className="block font-semibold mb-1">Family group</label>
                    <Input
                      value={formFamily}
                      onChange={(e) => setFormFamily(e.target.value)}
                      placeholder="e.g. Kapoor Family"
                    />
                  </div>
                </div>

                <div>
                  <label className="block font-semibold mb-1">How many people in this party?</label>
                  <Input
                    type="number"
                    min={1}
                    max={12}
                    value={formPartySize}
                    onChange={(e) => setFormPartySize(Number(e.target.value) || 1)}
                  />
                </div>

                <div className="grid grid-cols-2 gap-2 pt-1">
                  <label className="flex items-center gap-2 rounded-xl border border-[#DFD2BC] bg-white p-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formWheelchair}
                      onChange={(e) => setFormWheelchair(e.target.checked)}
                    />
                    <span>Wheelchair space</span>
                  </label>
                  <label className="flex items-center gap-2 rounded-xl border border-[#DFD2BC] bg-white p-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formColdSensitive}
                      onChange={(e) => setFormColdSensitive(e.target.checked)}
                    />
                    <span>Avoid draughts</span>
                  </label>
                  <label className="flex items-center gap-2 rounded-xl border border-[#DFD2BC] bg-white p-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formPrefersWarm}
                      onChange={(e) => setFormPrefersWarm(e.target.checked)}
                    />
                    <span>Prefers warm table</span>
                  </label>
                  <label className="flex items-center gap-2 rounded-xl border border-[#DFD2BC] bg-white p-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formConfirmed}
                      onChange={(e) => setFormConfirmed(e.target.checked)}
                    />
                    <span>Confirmed by host</span>
                  </label>
                </div>

                <div>
                  <label className="block font-semibold mb-1">Notes</label>
                  <Input
                    value={formNotes}
                    onChange={(e) => setFormNotes(e.target.value)}
                    placeholder="Optional meal or seating note"
                  />
                </div>
              </>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setDialogOpen(false)} className="rounded-xl">
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={busy} className="rounded-xl">
                <Plus className="h-3.5 w-3.5" /> {editingGuest ? "Save rule" : "Add to guest list"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
};
