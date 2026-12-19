import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import type { Schema } from "../../amplify/data/resource";
import { KeepApartRule, RsvpChange, SeatingPlan, SeatingProblem, TableDerived, Venue } from "./generated/types";

const outputsGlob = import.meta.glob("./amplify_outputs.json", { eager: true });
const firstOut = Object.values(outputsGlob)[0] as { default?: Record<string, unknown> } | Record<string, unknown> | undefined;
const amplifyOutputs = firstOut && "default" in firstOut ? firstOut.default : firstOut;

let amplifyConfigured = false;
if (amplifyOutputs && Object.keys(amplifyOutputs).length > 0) {
  Amplify.configure(amplifyOutputs as any);
  amplifyConfigured = true;
}

export function isAmplifyLive(): boolean {
  return amplifyConfigured;
}

export function subscribeAmplifySolveRun(
  eventId: string,
  onRunUpdate: (run: Schema["SolveRun"]["type"]) => void
): () => void {
  if (!amplifyConfigured) return () => undefined;
  const client = generateClient<Schema>();
  const sub = client.models.SolveRun.observeQuery({
    filter: { eventId: { eq: eventId } },
  }).subscribe({
    next: ({ items }) => {
      const latest = [...items].sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""))[0];
      if (latest) onRunUpdate(latest);
    },
  });
  return () => sub.unsubscribe();
}

export interface ActiveDisruption {
  kind: "HEATER_OUT" | "BARAAT_DOOR_OPEN";
  targetId: string;
  label: string;
  affectedTableIds?: string[];
}

export interface WhatsAppDraft {
  source: string;
  requiresHumanConfirmation: boolean;
  changeType: "ADD_PARTY" | "CANCEL_PARTY";
  partyName: string;
  matchedPartyId: string | null;
  partySize: number;
  wheelchair: boolean;
  coldSensitive: boolean;
  prefersWarm: boolean;
  meal: "VEG" | "JAIN" | "VEGAN" | "NON_VEG" | "KIDS";
  suggestedKeepApart: Array<{
    guestAName: string;
    guestBName: string;
    minTableDistance: number;
    reason: string;
  }>;
  scrubbedPreview: string;
  confidenceNotes: string[];
}

export interface FamilyShareCard {
  partyId: string;
  partyName: string;
  eventName: string;
  planVersion: number;
  lang: "en" | "hi";
  tables: string[];
  seats: Array<{
    name: string;
    tableId: string;
    tableName: string;
    seatNumber: number;
    meal: string;
  }>;
  routeNote: string;
  comfortNote: string;
  whatsappText: string;
  privacyScoped: boolean;
  omittedFields: string[];
}

export interface FullAppState {
  problem: SeatingProblem;
  derivedTables: TableDerived[];
  activePlan: SeatingPlan | null;
  versions: SeatingPlan[];
  pendingRepair: SeatingPlan | null;
  pendingDiagnosis: any | null;
  activeDisruptions?: ActiveDisruption[];
  runState: {
    stage: string;
    status: string;
    profileScores: Record<string, any>;
  };
}

async function req<T>(url: string, opts?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(opts?.headers || {}) },
    ...opts,
  });
  if (!res.ok) {
    throw new Error(await res.text());
  }
  return (await res.json()) as T;
}

export const apiClient = {
  getState: () => req<FullAppState>("/api/state"),
  createEvent: (eventName: string, useSeed: boolean, weightProfile: string, preset: string = "winter56") =>
    req<FullAppState>("/api/events", {
      method: "POST",
      body: JSON.stringify({ eventName, useSeed, weightProfile, preset }),
    }),
  updateVenue: (venue: Venue) =>
    req<FullAppState>("/api/venue", { method: "PUT", body: JSON.stringify(venue) }),
  importGuestsCsv: async (file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    const res = await fetch("/api/guests/import-csv", { method: "POST", body: fd });
    if (!res.ok) throw new Error(await res.text());
    return (await res.json()) as FullAppState;
  },
  addKeepApart: (rule: KeepApartRule) =>
    req<FullAppState>("/api/rules/keep-apart", { method: "POST", body: JSON.stringify(rule) }),
  deleteKeepApart: (id: string) =>
    req<FullAppState>(`/api/rules/keep-apart/${id}`, { method: "DELETE" }),
  parseNaturalRules: (promptText: string) =>
    req<any>("/api/rules/parse-natural", { method: "POST", body: JSON.stringify({ promptText }) }),
  setPin: (guestId: string, tableId: string | null) =>
    req<FullAppState>("/api/pin", { method: "POST", body: JSON.stringify({ guestId, tableId }) }),
  solve: (weightProfile?: string, runAllProfiles = true) =>
    req<FullAppState>("/api/solve", {
      method: "POST",
      body: JSON.stringify({ weightProfile, runAllProfiles }),
    }),
  applyRelaxation: (kind: string, params: Record<string, unknown>) =>
    req<FullAppState>("/api/relax", { method: "POST", body: JSON.stringify({ kind, params }) }),
  validateEdit: (guestId: string, targetTableId: string, targetSeatIndex: number | null = null) =>
    req<{ valid: boolean; violations: any[] }>("/api/validate-edit", {
      method: "POST",
      body: JSON.stringify({ guestId, targetTableId, targetSeatIndex }),
    }),
  commitEdit: (guestId: string, targetTableId: string, targetSeatIndex: number | null = null) =>
    req<FullAppState>("/api/commit-edit", {
      method: "POST",
      body: JSON.stringify({ guestId, targetTableId, targetSeatIndex }),
    }),
  submitRsvp: (change: RsvpChange) =>
    req<FullAppState>("/api/rsvp", { method: "POST", body: JSON.stringify(change) }),
  decideRsvp: (approved: boolean) =>
    req<FullAppState>("/api/rsvp/decide", { method: "POST", body: JSON.stringify({ approved }) }),
  triggerDisruption: (kind: "HEATER_OUT" | "BARAAT_DOOR_OPEN" | "RESTORE", targetId?: string, autoRebalance = false) =>
    req<FullAppState>("/api/disruption", {
      method: "POST",
      body: JSON.stringify({ kind, targetId, autoRebalance }),
    }),
  rebalanceDisruption: () =>
    req<FullAppState>("/api/disruption/rebalance", { method: "POST" }),
  parseWhatsappRsvp: (message: string) =>
    req<WhatsAppDraft>("/api/rsvp/parse-whatsapp", {
      method: "POST",
      body: JSON.stringify({ message }),
    }),
  getFamilyShareCard: (partyId: string, lang: "en" | "hi" = "en", usePending = false) =>
    req<FamilyShareCard>(
      `/api/family-card/${encodeURIComponent(partyId)}?lang=${lang}&usePending=${usePending ? "true" : "false"}`
    ),
};
