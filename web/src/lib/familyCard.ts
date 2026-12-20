import type { FamilyShareCard } from "../amplifyClient";
import type { SeatingPlan, SeatingProblem, TableDerived } from "../generated/types";

export function buildFamilyShareCardLocal(
  problem: SeatingProblem,
  derivedTables: TableDerived[],
  plan: SeatingPlan,
  partyId: string,
  lang: "en" | "hi" = "en"
): FamilyShareCard {
  const tableMap = new Map(derivedTables.map((t) => [t.id, t]));
  const party = problem.parties.find((p) => p.id === partyId);
  if (!party) {
    throw new Error(`Party ${partyId} not found`);
  }

  const members = problem.guests.filter((g) => g.partyId === partyId);
  const seats: FamilyShareCard["seats"] = [];
  const assignedTables: string[] = [];
  let needsStepFree = false;

  for (const g of members) {
    const a = plan.assignments[g.id];
    if (!a) continue;
    const tb = tableMap.get(a.tableId);
    assignedTables.push(a.tableId);
    if (g.wheelchair || tb?.accessible) {
      needsStepFree = true;
    }
    seats.push({
      name: g.name,
      tableId: a.tableId,
      tableName: tb?.name || a.tableId,
      seatNumber: a.seatIndex + 1,
      meal: g.meal || "VEG",
    });
  }

  const uniqueTables = Array.from(new Set(assignedTables)).sort();
  const tableNames = uniqueTables.map((tid) => tableMap.get(tid)?.name || tid);
  const tableStr = tableNames.length > 0 ? tableNames.join(", ") : "TBD";
  const hasWarm = uniqueTables.some((tid) => {
    const tb = tableMap.get(tid);
    return tb ? tb.tier === "A" && !tb.draughtRisk : false;
  });

  let routeNote = "";
  let comfortNote = "";
  let whatsappText = "";

  if (lang === "hi") {
    routeNote = needsStepFree
      ? `साइड रैंप (W) से प्रवेश करें → स्टेप-फ्री हरे रास्ते से ${tableStr} तक पहुँचें।`
      : `मुख्य प्रवेश द्वार से अंदर आकर सीधे ${tableStr} पर जाएँ।`;
    comfortNote = hasWarm ? "यह टेबल गरम और हवा से सुरक्षित ज़ोन में है।" : "";
    whatsappText =
      `नमस्ते ${party.name}! ${problem.eventName} में आपका स्वागत है।\n` +
      `आपकी टेबल: ${tableStr}\n` +
      routeNote +
      (comfortNote ? `\n${comfortNote}` : "") +
      "\nकृपया अपने नाम के अनुसार सीट संख्या देख लें। जल्द मिलते हैं!";
  } else {
    routeNote = needsStepFree
      ? `Enter via Side Ramp (W) → follow the step-free dashed green route directly to ${tableStr}.`
      : `Enter via Main Entrance and proceed straight to ${tableStr}.`;
    comfortNote = hasWarm ? "Assigned in a warm, draught-protected zone." : "";
    whatsappText =
      `Namaste ${party.name}! Welcome to ${problem.eventName}.\n` +
      `Your table: ${tableStr}\n` +
      routeNote +
      (comfortNote ? `\n${comfortNote}` : "") +
      "\nSeats: " +
      seats.map((s) => `${s.name} (Seat #${s.seatNumber})`).join(", ") +
      "\nLooking forward to celebrating with you!";
  }

  return {
    partyId: party.id,
    partyName: party.name,
    eventName: problem.eventName,
    planVersion: plan.versionNumber,
    lang,
    tables: tableNames,
    seats,
    routeNote,
    comfortNote,
    whatsappText,
    privacyScoped: true,
    omittedFields: ["otherGuests", "keepApartRules", "medicalFlags", "plannerNotes"],
  };
}
