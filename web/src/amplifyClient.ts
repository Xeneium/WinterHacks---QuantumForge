import { Amplify } from "aws-amplify";
import { fetchAuthSession } from "aws-amplify/auth";
import { generateClient } from "aws-amplify/data";
import type { Schema } from "../../amplify/data/resource";
import {
  KeepApartRule,
  Party,
  RsvpChange,
  SeatingPlan,
  SeatingProblem,
  TableDerived,
  Venue,
} from "./generated/types";
import { buildFamilyShareCardLocal } from "./lib/familyCard";
import {
  deriveTables,
  previewViolationsForDisruption,
  recomputeDisruptedVenue,
} from "./lib/hallGeometry";
import { parseWhatsappRsvpLocal } from "./lib/whatsappParser";

const outputsGlob = import.meta.glob("./amplify_outputs.json", { eager: true });
const firstOut = Object.values(outputsGlob)[0] as
  | { default?: Record<string, unknown> }
  | Record<string, unknown>
  | undefined;
const amplifyOutputs = firstOut && "default" in firstOut ? firstOut.default : firstOut;

let amplifyConfigured = false;
if (amplifyOutputs && Object.keys(amplifyOutputs).length > 0) {
  Amplify.configure(amplifyOutputs as any);
  amplifyConfigured = true;
}

const requestedBackend = String(import.meta.env.VITE_BACKEND || "auto").toLowerCase();

export function getBackendMode(): "amplify" | "local" {
  if (requestedBackend === "local") return "local";
  if (requestedBackend === "amplify") return amplifyConfigured ? "amplify" : "local";
  return amplifyConfigured ? "amplify" : "local";
}

export function isAmplifyLive(): boolean {
  return getBackendMode() === "amplify";
}

export function subscribeAmplifySolveRun(
  eventId: string,
  onRunUpdate: (run: Schema["SolveRun"]["type"]) => void
): () => void {
  if (!isAmplifyLive()) return () => undefined;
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

export interface ExportDownloadResult {
  url: string;
  filename: string;
  expiresInSeconds?: number;
}

export interface FullAppState {
  problem: SeatingProblem;
  derivedTables: TableDerived[];
  activePlan: (SeatingPlan & { precomputedBaseline?: boolean }) | null;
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

const localApiClient = {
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
  exportPlan: async (exportType: "pdf" | "caterer" | "usher" | "cards"): Promise<ExportDownloadResult> => {
    const map: Record<string, { url: string; filename: string }> = {
      pdf: { url: "/api/exports/seating-chart.pdf", filename: "seating-chart.pdf" },
      caterer: { url: "/api/exports/caterer.csv", filename: "caterer-sheet.csv" },
      usher: { url: "/api/exports/usher.csv", filename: "usher-sheet.csv" },
      cards: { url: "/api/exports/table-cards.txt", filename: "table-cards.txt" },
    };
    return map[exportType] || map.pdf;
  },
};

// ---------------- AWS Amplify Cloud Mode Implementation ----------------

const ACTIVE_EVENT_STORAGE_KEY = "baithak_active_event_id";
let _cloudClient: ReturnType<typeof generateClient<Schema>> | null = null;
let _autoSeedPromise: Promise<void> | null = null;

function cloudClient() {
  if (!_cloudClient) {
    _cloudClient = generateClient<Schema>();
  }
  return _cloudClient;
}

function safeJson<T>(raw: unknown, fallback: T): T {
  if (raw === null || raw === undefined || raw === "") return fallback;
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }
  return raw as T;
}

async function listAllByEvent<T>(
  listFn: (args: { filter: { eventId: { eq: string } }; limit?: number; nextToken?: string | null }) => Promise<{
    data?: T[];
    nextToken?: string | null;
    errors?: Array<{ message: string }>;
  }>,
  eventId: string
): Promise<T[]> {
  const out: T[] = [];
  let nextToken: string | null | undefined;
  do {
    const res = await listFn({ filter: { eventId: { eq: eventId } }, limit: 1000, nextToken });
    if (res.errors?.length) {
      throw new Error(res.errors.map((e) => e.message).join("; "));
    }
    if (res.data) out.push(...res.data);
    nextToken = res.nextToken;
  } while (nextToken);
  return out;
}

async function isCurrentUserViewerOnly(): Promise<boolean> {
  try {
    const sess = await fetchAuthSession();
    const groups = (sess.tokens?.accessToken?.payload?.["cognito:groups"] as string[] | undefined) || [];
    return groups.includes("FamilyViewer") && !groups.includes("Planner");
  } catch {
    return false;
  }
}

interface CloudContext {
  state: FullAppState;
  venueDdbId?: string;
  ruleSetDdbId?: string;
  guestDdbIdByCode: Map<string, string>;
  latestRun?: Schema["SolveRun"]["type"];
}

function loadLocalDisruptions(eventId: string): ActiveDisruption[] {
  try {
    const raw = localStorage.getItem(`baithak_disruptions_${eventId}`);
    return raw ? (JSON.parse(raw) as ActiveDisruption[]) : [];
  } catch {
    return [];
  }
}

function saveLocalDisruptions(eventId: string, items: ActiveDisruption[]): void {
  try {
    localStorage.setItem(`baithak_disruptions_${eventId}`, JSON.stringify(items));
  } catch {
    // ignore storage quota errors
  }
}

function loadBaselineOverrides(
  eventId: string
): Record<string, { warmthOverride?: number | null; draughtRiskOverride?: boolean | null }> {
  try {
    const raw = localStorage.getItem(`baithak_disrupt_baseline_${eventId}`);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveBaselineOverrides(
  eventId: string,
  val: Record<string, { warmthOverride?: number | null; draughtRiskOverride?: boolean | null }> | null
): void {
  try {
    if (!val) {
      localStorage.removeItem(`baithak_disrupt_baseline_${eventId}`);
    } else {
      localStorage.setItem(`baithak_disrupt_baseline_${eventId}`, JSON.stringify(val));
    }
  } catch {
    // ignore
  }
}

async function fetchCloudContext(preferredEventId?: string): Promise<CloudContext> {
  const client = cloudClient();
  const eventsRes = await client.models.Event.list({ limit: 100 });
  if (eventsRes.errors?.length) {
    throw new Error(eventsRes.errors.map((e) => e.message).join("; "));
  }
  let events = eventsRes.data || [];

  // Preserve older demos and any unsaved edits. Seed a separate event for a legacy
  // demo with no plan, once per signed-in owner.
  const previous = preferredEventId || localStorage.getItem(ACTIVE_EVENT_STORAGE_KEY);
  const legacy = events.find(e => e.id === "demo-winter-hall-56" && !e.activeVersion);
  let freshId: string | undefined;
  if (!events.length || (legacy && (!previous || previous === legacy.id))) {
    const viewerOnly = await isCurrentUserViewerOnly();
    if (!viewerOnly) {
      const sub = (await fetchAuthSession()).tokens?.idToken?.payload.sub;
      if (!sub) throw new Error("Sign in to create a cloud demo.");
      freshId = "winter-baseline-" + sub;
      if (!events.some(e => e.id === freshId) && !_autoSeedPromise) {
        _autoSeedPromise = (async () => {
          const seedRes = await client.mutations.seedDemoEvent({
            eventId: freshId,
            eventName: "Winter Hall · 400 guest demo",
          });
          if (seedRes.errors?.length) {
            throw new Error(seedRes.errors.map((e) => e.message).join("; "));
          }
        })().finally(() => {
          _autoSeedPromise = null;
        });
      }
      await _autoSeedPromise;
      const refreshed = await client.models.Event.list({ limit: 100 });
      events = refreshed.data || [];
    }
  }

  if (events.length === 0) {
    const emptyProb: SeatingProblem = {
      eventId: "empty",
      eventName: "Shaadi Workspace (No Events Yet)",
      venue: { widthMeters: 30, heightMeters: 25, tables: [], features: [], stepFreeRoutes: [] },
      parties: [],
      guests: [],
      rules: { keepApart: [], mustSitTogether: [], pins: [], closedTables: [] },
    };
    return {
      state: {
        problem: emptyProb,
        derivedTables: [],
        activePlan: null,
        versions: [],
        pendingRepair: null,
        pendingDiagnosis: null,
        activeDisruptions: [],
        runState: { stage: "IDLE", status: "PENDING", profileScores: {} },
      },
      guestDdbIdByCode: new Map(),
    };
  }

  const savedId = freshId || preferredEventId || localStorage.getItem(ACTIVE_EVENT_STORAGE_KEY);
  const selectedEvent = events.find((e) => e.id === savedId) || events[0];
  localStorage.setItem(ACTIVE_EVENT_STORAGE_KEY, selectedEvent.id);

  const [venues, partiesRaw, guestsRaw, rulesRaw, planVersionsRaw, solveRunsRaw] = await Promise.all([
    listAllByEvent((a) => client.models.Venue.list(a), selectedEvent.id),
    listAllByEvent((a) => client.models.Party.list(a), selectedEvent.id),
    listAllByEvent((a) => client.models.Guest.list(a), selectedEvent.id),
    listAllByEvent((a) => client.models.RuleSet.list(a), selectedEvent.id),
    listAllByEvent((a) => client.models.PlanVersion.list(a), selectedEvent.id),
    listAllByEvent((a) => client.models.SolveRun.list(a), selectedEvent.id),
  ]);

  const v0 = venues[0];
  const r0 = rulesRaw[0];

  const venue: Venue = {
    widthMeters: Number(v0?.widthMeters ?? 30),
    heightMeters: Number(v0?.heightMeters ?? 25),
    tables: safeJson(v0?.tablesJson, []),
    features: safeJson(v0?.featuresJson, []),
    stepFreeRoutes: safeJson(v0?.routesJson, []),
  };

  const parties: Party[] = partiesRaw
    .map((p) => ({
      id: String(p.partyCode || p.id),
      name: String(p.name),
      side: (p.side as Party["side"]) || "both",
      closeness: Number(p.closeness ?? 1),
      keepTogether: p.keepTogether ?? true,
      maxSplit: Number(p.maxSplit ?? 2),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));

  const guestDdbIdByCode = new Map<string, string>();
  const guests = guestsRaw
    .map((g) => {
      const code = String(g.guestCode || g.id);
      guestDdbIdByCode.set(code, g.id);
      return {
        id: code,
        partyId: String(g.partyId),
        name: String(g.name),
        age: Number(g.age ?? 30),
        wheelchair: Boolean(g.wheelchair),
        walker: Boolean(g.walker),
        lowMobility: Boolean(g.lowMobility),
        infant: Boolean(g.infant),
        coldSensitive: Boolean(g.coldSensitive),
        prefersWarm: Boolean(g.prefersWarm),
        needsConfirmedByOrganizer: Boolean(g.needsConfirmedByOrganizer),
        needsRestroomAccess: Boolean(g.needsRestroomAccess),
        isParent: Boolean(g.isParent),
        meal: g.meal || "VEG",
        pinnedTable: g.pinnedTable || null,
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));

  const problem: SeatingProblem = {
    eventId: selectedEvent.id,
    eventName: selectedEvent.name,
    venue,
    parties,
    guests,
    rules: {
      keepApart: safeJson(r0?.keepApartJson, []),
      mustSitTogether: safeJson(r0?.mustSitTogetherJson, []),
      pins: safeJson(r0?.pinsJson, []),
      closedTables: safeJson(r0?.closedTablesJson, []),
    },
    weightProfile: "balanced",
  };

  const derivedTables = deriveTables(problem);

  const versions: SeatingPlan[] = [...planVersionsRaw]
    .sort((a, b) => Number(a.versionNumber) - Number(b.versionNumber))
    .map((pv) => {
      const violations = safeJson<SeatingPlan["violations"]>(pv.violationsJson, []);
      const hardCount = violations.filter((v) => v.severity === "HARD").length;
      const sb = safeJson<SeatingPlan["scoreBreakdown"]>(pv.scoreBreakdownJson, {
        hardNeedMargin: 0,
        minNormalizedWarmth: 0,
        warmthGini: 0,
        needWeightedWarmth: 0,
        slackRatio: 0,
        tierABSlackCoverage: 0,
        splitCount: 0,
        softTotal: 0,
      });
      return {
        planId: pv.id,
        versionNumber: Number(pv.versionNumber),
        parentVersion: pv.parentVersion ?? null,
        source: (pv.source as SeatingPlan["source"]) || "SOLVE",
        engine: "CpSatEngine",
        weightProfile: "balanced",
        precomputedBaseline: Boolean((sb as any).baseline),
        status: hardCount ? "INFEASIBLE" : ((sb as any).status || "FEASIBLE"),
        wallTimeSeconds: Number((sb as any).wallTimeSeconds ?? 0),
        warmRequestLowerBound: Number((sb as any).warmRequestLowerBound ?? 0),
        warmRequestsUnmet: Number((sb as any).warmRequestsUnmet ?? 0),
        assignments: safeJson(pv.assignmentsJson, {}),
        derivedTables: derivedTables.map((d) => ({
          id: d.id,
          warmth: d.warmth,
          draughtRisk: d.draughtRisk,
          tier: d.tier,
          accessible: d.accessible,
        })),
        scoreBreakdown: sb,
        violations,
        explanations: safeJson(pv.explanationsJson, {}),
        diff: safeJson(pv.diffJson, null),
      };
    });

  let activePlan = versions.length > 0 ? versions[versions.length - 1] : null;
  const activeDisruptions = loadLocalDisruptions(selectedEvent.id);
  if (activePlan && activeDisruptions.length > 0) {
    const disruptedViolations = previewViolationsForDisruption(problem, derivedTables, activePlan);
    if (disruptedViolations.length > 0) {
      activePlan = { ...activePlan, violations: disruptedViolations };
    }
  }

  const latestRun = [...solveRunsRaw].sort((a, b) =>
    (b.createdAt || "").localeCompare(a.createdAt || "")
  )[0];

  let pendingRepair: SeatingPlan | null = null;
  if (latestRun?.status === "WAITING_APPROVAL" && latestRun.pendingDiffJson) {
    const pendingObj = safeJson<{ diff?: Record<string, unknown>; planKey?: string }>(
      latestRun.pendingDiffJson,
      {}
    );
    const diff = pendingObj.diff || pendingObj;
    const baseAssignments = { ...(activePlan?.assignments || {}) };
    const moves = Array.isArray((diff as any).moves) ? (diff as any).moves : [];
    for (const m of moves) {
      if (m.toTableId === null || m.toTableId === undefined) {
        delete baseAssignments[m.guestId];
      } else {
        baseAssignments[m.guestId] = {
          tableId: String(m.toTableId),
          seatIndex: Number(m.toSeatIndex ?? 0),
        };
      }
    }
    pendingRepair = {
      ...(activePlan || {
        planId: `pending-${latestRun.id}`,
        versionNumber: 1,
        source: "REPAIR",
        engine: "CpSatEngine",
        status: "FEASIBLE",
        scoreBreakdown: {
          hardNeedMargin: 0,
          minNormalizedWarmth: 0,
          warmthGini: 0,
          needWeightedWarmth: 0,
          slackRatio: 0,
          tierABSlackCoverage: 0,
          splitCount: 0,
          softTotal: 0,
        },
        violations: [],
      }),
      source: "REPAIR",
      assignments: baseAssignments,
      diff,
    };
  }

  const pendingDiagnosis =
    latestRun?.status === "WAITING_RELAXATION" && latestRun.pendingDiagnosisJson
      ? safeJson(latestRun.pendingDiagnosisJson, null)
      : null;

  return {
    state: {
      problem,
      derivedTables,
      activePlan,
      versions,
      pendingRepair,
      pendingDiagnosis,
      activeDisruptions,
      runState: {
        stage: latestRun?.stage || (activePlan ? "COMPLETED" : "IDLE"),
        status: latestRun?.status || (activePlan ? "SUCCEEDED" : "PENDING"),
        profileScores: safeJson(latestRun?.profileScoresJson, {}),
      },
    },
    venueDdbId: v0?.id,
    ruleSetDdbId: r0?.id,
    guestDdbIdByCode,
    latestRun,
  };
}

export type RunProgress = { runId: string; status: string; seconds: number; detail: string };

async function waitForRunSettlement(eventId: string, runId: string, timeoutMs = 120_000): Promise<void> {
  const client = cloudClient();
  const started = Date.now();
  let status = "Checking status", detail = "";
  const publish = () => window.dispatchEvent(new CustomEvent<RunProgress>("baithak-run", {
    detail: { runId, status, seconds: Math.floor((Date.now() - started) / 1000), detail },
  }));
  await new Promise<void>((resolve, reject) => {
    let done = false;
    let next: ReturnType<typeof setTimeout>;
    const clock = setInterval(publish, 1000);
    function finish(error?: string) {
      done = true;
      clearInterval(clock);
      clearTimeout(deadline);
      clearTimeout(next);
      publish();
      if (error) reject(new Error(error));
      else resolve();
    }
    const deadline = setTimeout(() => finish(
      `Run ${runId} • last status ${status} after ${timeoutMs / 1000}s. ${detail || "Refresh to check progress. The workflow may still be running."}`
    ), timeoutMs);
    async function poll() {
      try {
        const r = await client.models.SolveRun.get({ id: runId }, {
          selectionSet: ["id", "eventId", "status", "stage", "errorMessage"],
        });
        if (done) return;
        const run = r.data;
        if (r.errors?.length) detail = r.errors.map(e => e.message).join("; ");
        else if (!run || run.eventId !== eventId) detail = "Run unavailable. Check event access.";
        else {
          status = run.status === "PENDING" ? "QUEUED" : run.status || "Checking status";
          detail = run.errorMessage || run.stage;
          if (status === "FAILED") return finish(run.errorMessage || "Workflow failed");
          if (["SUCCEEDED", "WAITING_APPROVAL", "WAITING_RELAXATION"].includes(status)) return finish();
        }
      } catch (e) {
        detail = e instanceof Error ? e.message : String(e);
      }
      if (!done) {
        publish();
        next = setTimeout(poll, 1800);
      }
    }
    publish();
    void poll();
  });
}

function parseCsvRows(csvText: string): { parties: Party[]; guests: SeatingProblem["guests"] } {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) throw new Error("CSV must contain header row and at least one guest");

  const splitLine = (line: string) =>
    line
      .split(",")
      .map((cell) => cell.trim().replace(/^"|"$/g, ""));

  const headers = splitLine(lines[0]).map((h) => h.toLowerCase());
  const idx = (name: string) => headers.indexOf(name.toLowerCase());
  const partiesMap = new Map<string, Party>();
  const guests: SeatingProblem["guests"] = [];

  for (let r = 1; r < lines.length; r += 1) {
    const cols = splitLine(lines[r]);
    const get = (h: string, fb = "") => {
      const i = idx(h);
      return i >= 0 && cols[i] !== undefined ? cols[i] : fb;
    };
    const pid = get("partyId") || get("party_id") || `P_CSV_${r}`;
    const partyName = get("partyName") || get("party_name") || `Family ${pid}`;
    if (!partiesMap.has(pid)) {
      partiesMap.set(pid, {
        id: pid,
        name: partyName,
        side: (get("side", "both") as Party["side"]) || "both",
        closeness: Number(get("closeness", "1")) || 1,
        keepTogether: get("keepTogether", "true").toLowerCase() !== "false",
        maxSplit: Number(get("maxSplit", "2")) || 2,
      });
    }
    const asBool = (v: string) => ["true", "1", "yes", "y"].includes(v.toLowerCase());
    guests.push({
      id: get("guestId") || get("id") || `G_CSV_${r}`,
      partyId: pid,
      name: get("name") || `Guest ${r}`,
      age: Number(get("age", "32")) || 32,
      wheelchair: asBool(get("wheelchair")),
      walker: asBool(get("walker")),
      lowMobility: asBool(get("lowMobility") || get("low_mobility")),
      infant: asBool(get("infant")),
      coldSensitive: asBool(get("coldSensitive") || get("cold_sensitive")),
      needsRestroomAccess: asBool(get("needsRestroomAccess")),
      isParent: asBool(get("isParent")),
      meal: get("meal", "VEG") || "VEG",
      pinnedTable: get("pinnedTable") || null,
    });
  }

  return { parties: Array.from(partiesMap.values()), guests };
}

const cloudApiClient: typeof localApiClient = {
  getState: async () => (await fetchCloudContext()).state,

  createEvent: async (eventName, useSeed, weightProfile, preset = "winter56") => {
    const client = cloudClient();
    const id = `evt_${Date.now()}`;
    if (useSeed || preset === "winter56") {
      const res = await client.mutations.seedDemoEvent({ eventId: id, eventName });
      if (res.errors?.length) throw new Error(res.errors.map((e) => e.message).join("; "));
      localStorage.setItem(ACTIVE_EVENT_STORAGE_KEY, id);
      saveLocalDisruptions(id, []);
      saveBaselineOverrides(id, null);
      return (await fetchCloudContext(id)).state;
    }

    const evtRes = await client.models.Event.create({
      id,
      name: eventName,
      activeVersion: 0,
      activeRunId: "",
      lastRsvpWindowAt: 0,
    });
    if (evtRes.errors?.length) throw new Error(evtRes.errors.map((e) => e.message).join("; "));
    await client.models.Venue.create({
      id: `${id}__venue`,
      eventId: id,
      widthMeters: 30,
      heightMeters: 25,
      tablesJson: JSON.stringify([]),
      featuresJson: JSON.stringify([]),
      routesJson: JSON.stringify([]),
    });
    await client.models.RuleSet.create({
      id: `${id}__rules`,
      eventId: id,
      keepApartJson: JSON.stringify([]),
      mustSitTogetherJson: JSON.stringify([]),
      pinsJson: JSON.stringify([]),
      closedTablesJson: JSON.stringify([]),
    });
    localStorage.setItem(ACTIVE_EVENT_STORAGE_KEY, id);
    const ctx = await fetchCloudContext(id);
    ctx.state.problem.weightProfile = weightProfile as SeatingProblem["weightProfile"];
    return ctx.state;
  },

  updateVenue: async (venue) => {
    const client = cloudClient();
    const ctx = await fetchCloudContext();
    const eventId = ctx.state.problem.eventId;
    if (ctx.venueDdbId) {
      const res = await client.models.Venue.update({
        id: ctx.venueDdbId,
        widthMeters: venue.widthMeters,
        heightMeters: venue.heightMeters,
        tablesJson: JSON.stringify(venue.tables || []),
        featuresJson: JSON.stringify(venue.features || []),
        routesJson: JSON.stringify(venue.stepFreeRoutes || []),
      });
      if (res.errors?.length) throw new Error(res.errors.map((e) => e.message).join("; "));
    } else {
      await client.models.Venue.create({
        id: `${eventId}__venue`,
        eventId,
        widthMeters: venue.widthMeters,
        heightMeters: venue.heightMeters,
        tablesJson: JSON.stringify(venue.tables || []),
        featuresJson: JSON.stringify(venue.features || []),
        routesJson: JSON.stringify(venue.stepFreeRoutes || []),
      });
    }
    return (await fetchCloudContext(eventId)).state;
  },

  importGuestsCsv: async (file) => {
    const client = cloudClient();
    const ctx = await fetchCloudContext();
    const eventId = ctx.state.problem.eventId;
    const text = await file.text();
    const { parties, guests } = parseCsvRows(text);

    for (let i = 0; i < parties.length; i += 10) {
      await Promise.all(
        parties.slice(i, i + 10).map((p) =>
          client.models.Party.create({
            id: `${eventId}__${p.id}`,
            eventId,
            partyCode: p.id,
            name: p.name,
            side: p.side,
            closeness: p.closeness,
            keepTogether: p.keepTogether ?? true,
            maxSplit: p.maxSplit ?? 2,
          })
        )
      );
    }
    for (let i = 0; i < guests.length; i += 10) {
      await Promise.all(
        guests.slice(i, i + 10).map((g) =>
          client.models.Guest.create({
            id: `${eventId}__${g.id}`,
            eventId,
            guestCode: g.id,
            partyId: g.partyId,
            name: g.name,
            age: g.age,
            wheelchair: Boolean(g.wheelchair),
            walker: Boolean(g.walker),
            lowMobility: Boolean(g.lowMobility),
            infant: Boolean(g.infant),
            coldSensitive: Boolean(g.coldSensitive),
            prefersWarm: Boolean(g.prefersWarm),
            needsConfirmedByOrganizer: Boolean(g.needsConfirmedByOrganizer),
            needsRestroomAccess: Boolean(g.needsRestroomAccess),
            isParent: Boolean(g.isParent),
            meal: g.meal || "VEG",
            pinnedTable: g.pinnedTable || undefined,
          })
        )
      );
    }
    return (await fetchCloudContext(eventId)).state;
  },

  addKeepApart: async (rule) => {
    const client = cloudClient();
    const ctx = await fetchCloudContext();
    const eventId = ctx.state.problem.eventId;
    const nextKeepApart = [...(ctx.state.problem.rules.keepApart || []), rule];
    if (ctx.ruleSetDdbId) {
      await client.models.RuleSet.update({
        id: ctx.ruleSetDdbId,
        keepApartJson: JSON.stringify(nextKeepApart),
      });
    } else {
      await client.models.RuleSet.create({
        id: `${eventId}__rules`,
        eventId,
        keepApartJson: JSON.stringify(nextKeepApart),
      });
    }
    return (await fetchCloudContext(eventId)).state;
  },

  deleteKeepApart: async (id) => {
    const client = cloudClient();
    const ctx = await fetchCloudContext();
    const eventId = ctx.state.problem.eventId;
    const nextKeepApart = (ctx.state.problem.rules.keepApart || []).filter((r) => r.id !== id);
    if (ctx.ruleSetDdbId) {
      await client.models.RuleSet.update({
        id: ctx.ruleSetDdbId,
        keepApartJson: JSON.stringify(nextKeepApart),
      });
    }
    return (await fetchCloudContext(eventId)).state;
  },

  parseNaturalRules: async (promptText) => {
    const client = cloudClient();
    const ctx = await fetchCloudContext();
    const res = await client.mutations.parseRulesWithBedrock({
      eventId: ctx.state.problem.eventId,
      promptText,
    });
    if (res.errors?.length) throw new Error(res.errors.map((e) => e.message).join("; "));
    return safeJson(res.data, {});
  },

  setPin: async (guestId, tableId) => {
    const client = cloudClient();
    const ctx = await fetchCloudContext();
    const eventId = ctx.state.problem.eventId;
    const gDdbId = ctx.guestDdbIdByCode.get(guestId);
    if (gDdbId) {
      await client.models.Guest.update({
        id: gDdbId,
        pinnedTable: tableId || null,
      });
    }
    const nextPins = (ctx.state.problem.rules.pins || []).filter((p) => p.guestId !== guestId);
    if (tableId) {
      nextPins.push({ id: `pin_${guestId}`, guestId, tableId, reason: "Planner pin" });
    }
    if (ctx.ruleSetDdbId) {
      await client.models.RuleSet.update({
        id: ctx.ruleSetDdbId,
        pinsJson: JSON.stringify(nextPins),
      });
    }
    return (await fetchCloudContext(eventId)).state;
  },

  solve: async (weightProfile) => {
    const client = cloudClient();
    const ctx = await fetchCloudContext();
    const eventId = ctx.state.problem.eventId;
    const res = await client.mutations.startSolve({
      eventId,
      weightProfile: weightProfile || "balanced",
    });
    if (res.errors?.length) throw new Error(res.errors.map((e) => e.message).join("; "));
    const runId = res.data?.runId;
    if (runId) {
      await waitForRunSettlement(eventId, runId);
    }
    return (await fetchCloudContext(eventId)).state;
  },

  applyRelaxation: async (kind, params) => {
    const client = cloudClient();
    const ctx = await fetchCloudContext();
    const eventId = ctx.state.problem.eventId;
    const runId = ctx.latestRun?.id;
    if (!runId) throw new Error("No active run waiting for relaxation choice");
    const res = await client.mutations.chooseRelaxation({
      eventId,
      runId,
      relaxationJson: JSON.stringify({ kind, params }),
    });
    if (res.errors?.length) throw new Error(res.errors.map((e) => e.message).join("; "));
    await waitForRunSettlement(eventId, runId);
    return (await fetchCloudContext(eventId)).state;
  },

  validateEdit: async (guestId, targetTableId, targetSeatIndex = null) => {
    const client = cloudClient();
    const ctx = await fetchCloudContext();
    const plan = ctx.state.activePlan;
    if (!plan) throw new Error("No active plan to validate against");
    const seatIndex = targetSeatIndex ?? plan.assignments[guestId]?.seatIndex ?? 0;
    const candPlan: SeatingPlan = {
      ...plan,
      assignments: {
        ...plan.assignments,
        [guestId]: { tableId: targetTableId, seatIndex },
      },
    };
    const res = await client.mutations.validatePlan({
      eventId: ctx.state.problem.eventId,
      planJson: JSON.stringify(candPlan),
      persistIfValid: false,
    });
    if (res.errors?.length) throw new Error(res.errors.map((e) => e.message).join("; "));
    return {
      valid: Boolean(res.data?.valid),
      violations: safeJson(res.data?.violationsJson, []),
    };
  },

  commitEdit: async (guestId, targetTableId, targetSeatIndex = null) => {
    const client = cloudClient();
    const ctx = await fetchCloudContext();
    const plan = ctx.state.activePlan;
    if (!plan) throw new Error("No active plan to edit");
    const seatIndex = targetSeatIndex ?? plan.assignments[guestId]?.seatIndex ?? 0;
    const candPlan: SeatingPlan = {
      ...plan,
      assignments: {
        ...plan.assignments,
        [guestId]: { tableId: targetTableId, seatIndex },
      },
    };
    const res = await client.mutations.validatePlan({
      eventId: ctx.state.problem.eventId,
      planJson: JSON.stringify(candPlan),
      persistIfValid: true,
    });
    if (res.errors?.length) throw new Error(res.errors.map((e) => e.message).join("; "));
    if (!res.data?.valid) {
      const violations = safeJson<any[]>(res.data?.violationsJson, []);
      throw new Error(violations[0]?.message || "Manual move violates a hard constraint");
    }
    return (await fetchCloudContext(ctx.state.problem.eventId)).state;
  },

  submitRsvp: async (change) => {
    const client = cloudClient();
    const ctx = await fetchCloudContext();
    const eventId = ctx.state.problem.eventId;
    const res = await client.mutations.submitRsvpChange({
      eventId,
      changeType: change.changeType,
      payloadJson: JSON.stringify(change),
    });
    if (res.errors?.length) throw new Error(res.errors.map((e) => e.message).join("; "));
    const runId = res.data?.runId;
    if (runId && !res.data?.batched) {
      await waitForRunSettlement(eventId, runId);
    }
    return (await fetchCloudContext(eventId)).state;
  },

  decideRsvp: async (approved) => {
    const client = cloudClient();
    const ctx = await fetchCloudContext();
    const eventId = ctx.state.problem.eventId;
    const runId = ctx.latestRun?.id;
    if (!runId) throw new Error("No repair run awaiting approval");
    const baseVersion = ctx.state.activePlan?.versionNumber ?? 0;
    const res = await client.mutations.approveRepair({
      eventId,
      runId,
      baseVersion,
      approved,
    });
    if (res.errors?.length) throw new Error(res.errors.map((e) => e.message).join("; "));
    await waitForRunSettlement(eventId, runId);
    return (await fetchCloudContext(eventId)).state;
  },

  triggerDisruption: async (kind, targetId, autoRebalance = false) => {
    const ctx = await fetchCloudContext();
    const eventId = ctx.state.problem.eventId;

    if (kind === "RESTORE") {
      const baseline = loadBaselineOverrides(eventId);
      const { nextVenue } = recomputeDisruptedVenue(ctx.state.problem, [], baseline);
      saveLocalDisruptions(eventId, []);
      saveBaselineOverrides(eventId, null);
      const restoredState = await cloudApiClient.updateVenue(nextVenue);
      if (autoRebalance) return cloudApiClient.rebalanceDisruption();
      return restoredState;
    }

    let baseline = loadBaselineOverrides(eventId);
    if (Object.keys(baseline).length === 0) {
      baseline = {};
      for (const t of ctx.state.problem.venue.tables) {
        baseline[t.id] = {
          warmthOverride: t.warmthOverride ?? null,
          draughtRiskOverride: t.draughtRiskOverride ?? null,
        };
      }
      saveBaselineOverrides(eventId, baseline);
    }

    const active = loadLocalDisruptions(eventId).filter((d) => d.kind !== kind || d.targetId !== targetId);
    const feat = ctx.state.problem.venue.features.find((f) => f.id === targetId);
    const baseDisruption: ActiveDisruption = {
      kind,
      targetId: targetId || "",
      label: feat ? `${feat.name} (${kind === "HEATER_OUT" ? "Heater out" : "Open"})` : kind,
    };
    const nextList = [...active, baseDisruption];
    const { nextVenue, impactedTableIds } = recomputeDisruptedVenue(ctx.state.problem, nextList, baseline);
    baseDisruption.affectedTableIds = impactedTableIds;
    saveLocalDisruptions(eventId, nextList);

    const updatedState = await cloudApiClient.updateVenue(nextVenue);
    if (autoRebalance) {
      return cloudApiClient.rebalanceDisruption();
    }
    return updatedState;
  },

  rebalanceDisruption: async () => {
    const client = cloudClient();
    const ctx = await fetchCloudContext();
    const eventId = ctx.state.problem.eventId;
    const res = await client.mutations.rebalanceDisruption({
      eventId,
      venueJson: JSON.stringify(ctx.state.problem.venue),
      closedTablesJson: JSON.stringify(ctx.state.problem.rules.closedTables || []),
    });
    if (res.errors?.length) throw new Error(res.errors.map((e) => e.message).join("; "));
    if (!res.data?.feasible) {
      const violations = safeJson<any[]>(res.data?.violationsJson, []);
      throw new Error(violations[0]?.message || "Could not rebalance disruption within hall capacity.");
    }
    return (await fetchCloudContext(eventId)).state;
  },

  parseWhatsappRsvp: async (message) => {
    const ctx = await fetchCloudContext();
    return parseWhatsappRsvpLocal(message, ctx.state.problem.parties);
  },

  getFamilyShareCard: async (partyId, lang = "en", usePending = false) => {
    const ctx = await fetchCloudContext();
    const plan = (usePending && ctx.state.pendingRepair) || ctx.state.activePlan;
    if (!plan) throw new Error("No seating plan generated yet");
    return buildFamilyShareCardLocal(ctx.state.problem, ctx.state.derivedTables, plan, partyId, lang);
  },

  exportPlan: async (exportType) => {
    const client = cloudClient();
    const ctx = await fetchCloudContext();
    const res = await client.mutations.exportPlan({
      eventId: ctx.state.problem.eventId,
      exportType,
    });
    if (res.errors?.length) throw new Error(res.errors.map((e) => e.message).join("; "));
    if (!res.data?.url) throw new Error("Export service did not return a download link");
    return {
      url: res.data.url,
      filename: res.data.filename,
      expiresInSeconds: res.data.expiresInSeconds,
    };
  },
};

export const apiClient = new Proxy(localApiClient, {
  get(_target, prop: keyof typeof localApiClient) {
    return isAmplifyLive() ? cloudApiClient[prop] : localApiClient[prop];
  },
}) as typeof localApiClient;
