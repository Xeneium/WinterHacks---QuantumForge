import {
  ActiveDisruption,
} from "../amplifyClient";
import {
  SeatingPlan,
  SeatingProblem,
  TableDerived,
  TableRaw,
  Violation,
} from "../generated/types";

function dist(x1: number, y1: number, x2: number, y2: number): number {
  return Math.hypot(x1 - x2, y1 - y2);
}

export function deriveTables(problem: SeatingProblem): TableDerived[] {
  const features = problem.venue.features || [];
  const heaters = features.filter((f) => f.kind === "heater");
  const draughtSources = features.filter(
    (f) => (f.kind === "door" || f.kind === "window" || f.kind === "tentFlap") && f.isOpen !== false
  );
  const stages = features.filter((f) => f.kind === "stage");
  const restrooms = features.filter((f) => f.kind === "restroom");
  const entrances = features.filter((f) => f.kind === "door" || f.kind === "ramp");

  const closedSet = new Set(problem.rules?.closedTables || []);
  const draughtRadius = problem.draughtRadiusMeters ?? 5.5;
  const adjacentDist = problem.adjacentDistanceMeters ?? 6.5;

  const rawTables: TableRaw[] = problem.venue.tables || [];
  const derived: TableDerived[] = rawTables.map((t) => {
    const isClosed = Boolean(t.closed || closedSet.has(t.id));

    let warmth = 5.5;
    if (heaters.length > 0) {
      let heaterBoost = 0;
      for (const h of heaters) {
        const d = dist(t.x, t.y, h.x, h.y);
        heaterBoost += 14.0 / (d * d + 2.5);
      }
      warmth += Math.min(4.5, heaterBoost);
    }
    let draughtPenalty = 0;
    let nearDraught = false;
    for (const s of draughtSources) {
      const d = dist(t.x, t.y, s.x, s.y);
      if (d <= draughtRadius) {
        nearDraught = true;
      }
      draughtPenalty += 12.0 / (d * d + 2.0);
    }
    warmth = Math.max(0, Math.min(10, Math.round((warmth - Math.min(4.5, draughtPenalty)) * 10) / 10));

    if (t.warmthOverride !== undefined && t.warmthOverride !== null) {
      warmth = Math.max(0, Math.min(10, Math.round(Number(t.warmthOverride) * 10) / 10));
    }

    const draughtRisk =
      t.draughtRiskOverride !== undefined && t.draughtRiskOverride !== null
        ? Boolean(t.draughtRiskOverride)
        : nearDraught;

    const tier: "A" | "B" | "C" = warmth >= 7.5 ? "A" : warmth >= 5.0 ? "B" : "C";

    const computedAccessible =
      (t.clearanceMeters ?? 1.5) >= 1.5 && (t.onStepFreeRoute ?? true) && !draughtRisk;
    const accessible =
      t.accessibleOverride !== undefined && t.accessibleOverride !== null
        ? Boolean(t.accessibleOverride)
        : computedAccessible;

    const distStage =
      stages.length > 0 ? Math.min(...stages.map((s) => dist(t.x, t.y, s.x, s.y))) : 10;
    const distRestroom =
      restrooms.length > 0 ? Math.min(...restrooms.map((r) => dist(t.x, t.y, r.x, r.y))) : 10;
    const distEntrance =
      entrances.length > 0 ? Math.min(...entrances.map((e) => dist(t.x, t.y, e.x, e.y))) : 10;

    return {
      id: t.id,
      name: t.name,
      capacity: t.capacity,
      x: t.x,
      y: t.y,
      shape: t.shape || "round",
      closed: isClosed,
      warmth,
      draughtRisk,
      tier,
      accessible,
      wheelchairSlots: t.wheelchairSlots ?? (accessible ? 2 : 0),
      distStage: Math.round(distStage * 100) / 100,
      distRestroom: Math.round(distRestroom * 100) / 100,
      distEntrance: Math.round(distEntrance * 100) / 100,
      adjacentTableIds: [],
    };
  });

  for (let i = 0; i < derived.length; i += 1) {
    const a = derived[i];
    const adj: string[] = [];
    for (let j = 0; j < derived.length; j += 1) {
      if (i === j) continue;
      const b = derived[j];
      if (dist(a.x, a.y, b.x, b.y) <= adjacentDist) {
        adj.push(b.id);
      }
    }
    a.adjacentTableIds = adj;
  }

  return derived;
}

export function previewViolationsForDisruption(
  problem: SeatingProblem,
  derivedTables: TableDerived[],
  activePlan: SeatingPlan | null
): Violation[] {
  if (!activePlan) return [];
  const tMap = new Map(derivedTables.map((t) => [t.id, t]));
  const warmthFloor = problem.warmthFloor ?? 6.0;
  const violations: Violation[] = [];

  for (const g of problem.guests) {
    const asgn = activePlan.assignments[g.id];
    if (!asgn) continue;
    const tb = tMap.get(asgn.tableId);
    if (!tb) continue;
    if (tb.closed) {
      violations.push({
        constraintId: "H6",
        severity: "HARD",
        guestIds: [g.id],
        tableIds: [tb.id],
        message: `H6 Closed Table: Table '${tb.id}' is closed but '${g.name}' is assigned there.`,
      });
    }
    if (g.coldSensitive && (tb.draughtRisk || tb.warmth < warmthFloor)) {
      violations.push({
        constraintId: "H4",
        severity: "HARD",
        guestIds: [g.id],
        tableIds: [tb.id],
        message: `H4 Draught: Cold-sensitive guest '${g.name}' at '${tb.id}' (warmth ${tb.warmth}, draught=${tb.draughtRisk}).`,
      });
    }
    if (g.wheelchair && (!tb.accessible || tb.draughtRisk)) {
      violations.push({
        constraintId: "H5",
        severity: "HARD",
        guestIds: [g.id],
        tableIds: [tb.id],
        message: `H5 Mobility: Wheelchair user '${g.name}' at '${tb.id}' lacks accessible/draught-free protection.`,
      });
    }
  }
  return violations;
}

export function recomputeDisruptedVenue(
  problem: SeatingProblem,
  activeDisruptions: ActiveDisruption[],
  baselineOverrides: Record<string, { warmthOverride?: number | null; draughtRiskOverride?: boolean | null }>
): { nextVenue: SeatingProblem["venue"]; impactedTableIds: string[] } {
  const featMap = new Map((problem.venue.features || []).map((f) => [f.id, f]));
  const impacted = new Set<string>();

  const nextTables = (problem.venue.tables || []).map((t) => {
    const base = baselineOverrides[t.id] || {};
    const baseW = base.warmthOverride !== undefined ? base.warmthOverride : t.warmthOverride;
    const baseD = base.draughtRiskOverride !== undefined ? base.draughtRiskOverride : t.draughtRiskOverride;
    let curW = baseW !== undefined && baseW !== null ? Number(baseW) : 6.2;
    let curD = baseD !== undefined && baseD !== null ? Boolean(baseD) : false;
    let wasChanged = false;

    for (const d of activeDisruptions) {
      const feat = featMap.get(d.targetId);
      if (!feat) continue;
      const distance = dist(t.x, t.y, feat.x, feat.y);
      if (d.kind === "HEATER_OUT") {
        if (distance <= 3.6) {
          curW = Math.max(2.0, Math.round((curW - 3.8) * 10) / 10);
          wasChanged = true;
        } else if (distance <= 5.2) {
          curW = Math.max(2.0, Math.round((curW - 3.1) * 10) / 10);
          wasChanged = true;
        } else if (distance <= 7.0) {
          curW = Math.max(2.0, Math.round((curW - 1.8) * 10) / 10);
          wasChanged = true;
        }
      } else if (d.kind === "BARAAT_DOOR_OPEN") {
        if (distance <= 7.8) {
          curD = true;
          curW = Math.min(curW, 3.6);
          wasChanged = true;
        }
      }
    }

    if (wasChanged) {
      impacted.add(t.id);
      return { ...t, warmthOverride: curW, draughtRiskOverride: curD };
    }
    return {
      ...t,
      warmthOverride: baseW !== undefined ? baseW : null,
      draughtRiskOverride: baseD !== undefined ? baseD : null,
    };
  });

  return {
    nextVenue: { ...problem.venue, tables: nextTables },
    impactedTableIds: Array.from(impacted).sort(),
  };
}
