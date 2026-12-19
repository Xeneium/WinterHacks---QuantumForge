import { Guest, RepairDiff } from "../generated/types";

export interface TableMoveArrow {
  fromTableId: string;
  toTableId: string;
  count: number;
}

export function aggregateMoveArrows(diff: RepairDiff | null | undefined): TableMoveArrow[] {
  if (!diff?.moves) return [];
  const pairCounts = new Map<string, TableMoveArrow>();
  for (const m of diff.moves) {
    if (!m.fromTableId || !m.toTableId || m.fromTableId === m.toTableId) continue;
    const key = `${m.fromTableId}->${m.toTableId}`;
    const existing = pairCounts.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      pairCounts.set(key, {
        fromTableId: m.fromTableId,
        toTableId: m.toTableId,
        count: 1,
      });
    }
  }
  return Array.from(pairCounts.values());
}

export function computeZeroShuffleStats(diff: RepairDiff | null | undefined, guests: Guest[]) {
  if (!diff) return null;
  const guestById = new Map(guests.map((g) => [g.id, g]));
  let movedColdCount = 0;
  for (const m of diff.moves || []) {
    if (m.fromTableId && m.toTableId && m.fromTableId !== m.toTableId) {
      if (guestById.get(m.guestId)?.coldSensitive) {
        movedColdCount += 1;
      }
    }
  }
  const kept = diff.unchangedGuestCount ?? 0;
  const totalExisting = kept + (diff.movedGuestCount ?? 0);
  return {
    kept,
    totalExisting,
    movedGuests: diff.movedGuestCount ?? 0,
    movedParties: diff.movedPartyCount ?? 0,
    movedColdCount,
  };
}
