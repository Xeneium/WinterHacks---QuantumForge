import type { WhatsAppDraft } from "../amplifyClient";
import type { Party } from "../generated/types";

const HINDI_NUMBERS: Record<string, number> = {
  ek: 1,
  one: 1,
  do: 2,
  two: 2,
  teen: 3,
  three: 3,
  char: 4,
  chaar: 4,
  four: 4,
  paanch: 5,
  panch: 5,
  five: 5,
  chhe: 6,
  cheh: 6,
  six: 6,
  saat: 7,
  seven: 7,
  aath: 8,
  eight: 8,
  nau: 9,
  nine: 9,
  das: 10,
  ten: 10,
};

const PHONE_RE = /(?:\+?91[\s-]?)?\b[6-9]\d{9}\b|\b\d{10}\b/g;

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parseHeadcount(text: string): number | null {
  const patterns = [
    /(?:family|parivaar|parivar|group)\s+of\s+(\d{1,2})/i,
    /(\d{1,2})\s+(?:extra|more|additional|new)?\s*(?:log|guests?|people|members?|adults?|jan|jano|bande|persons?)/i,
    /(?:add|plus|\+)\s*(\d{1,2})\b/i,
  ];
  for (const pat of patterns) {
    const m = text.match(pat);
    if (m?.[1]) {
      const n = parseInt(m[1], 10);
      if (!Number.isNaN(n)) return Math.max(1, Math.min(10, n));
    }
  }
  for (const [word, val] of Object.entries(HINDI_NUMBERS)) {
    const re = new RegExp(
      `\\b${word}\\b\\s+(?:extra|more|additional|new)?\\s*(?:log|guests?|people|members?|jan|bande)`,
      "i"
    );
    if (re.test(text)) return val;
  }
  return null;
}

function parsePartyName(text: string, existingParties: Party[]): { name: string; matchedId: string | null } {
  const low = text.toLowerCase();
  for (const p of existingParties) {
    if (p.name.length >= 4 && low.includes(p.name.toLowerCase())) {
      return { name: p.name, matchedId: p.id };
    }
  }
  const m = text.match(
    /\b([A-Z][a-zA-Z]{2,}(?:\s+[A-Z][a-zA-Z]{2,})?)\s+(?:family|parivaar|parivar|ji|uncle|auntie|aunty|ke\s+ghar)/
  );
  if (m?.[1]) {
    const raw = m[1].trim();
    if (!["bhaiya", "hello", "please", "namaste", "hi"].includes(raw.toLowerCase())) {
      return { name: `${raw} Family`, matchedId: null };
    }
  }
  return { name: "WhatsApp Late Family", matchedId: null };
}

function parseKeepApart(text: string): WhatsAppDraft["suggestedKeepApart"] {
  const drafts: WhatsAppDraft["suggestedKeepApart"] = [];
  const clauses = text
    .split(/[,.;\n]+/)
    .map((c) => c.trim())
    .filter(Boolean);
  for (const clause of clauses) {
    const mEn = clause.match(/keep\s+(.+?)\s+and\s+(.+?)\s+(?:apart|separate)(?:.*?(\d+)\s+tables?)?/i);
    if (mEn) {
      drafts.push({
        guestAName: mEn[1].trim(),
        guestBName: mEn[2].trim(),
        minTableDistance: mEn[3] ? Math.max(1, parseInt(mEn[3], 10)) : 1,
        reason: clause,
      });
      continue;
    }
    const mHi = clause.match(
      /([A-Za-z][A-Za-z\s]{2,28}?)\s+aur\s+([A-Za-z][A-Za-z\s]{2,28}?)\s+ko\s+(?:alag|door|separate)/i
    );
    if (mHi) {
      drafts.push({
        guestAName: mHi[1].trim(),
        guestBName: mHi[2].trim(),
        minTableDistance: 1,
        reason: clause,
      });
    }
  }
  return drafts;
}

function buildScrubbedPreview(
  text: string,
  partyName: string,
  keepApart: WhatsAppDraft["suggestedKeepApart"]
): string {
  let scrubbed = text.replace(PHONE_RE, "[PHONE_REDACTED]");
  const tokens: string[] = [];
  const baseName = partyName.replace(" Family", "").trim();
  if (baseName && !["whatsapp late", "late"].includes(baseName.toLowerCase())) {
    tokens.push(baseName);
  }
  for (const ka of keepApart) {
    tokens.push(ka.guestAName, ka.guestBName);
  }
  const seen = new Set<string>();
  let idx = 1;
  for (const tok of tokens) {
    if (tok.length < 3) continue;
    const key = tok.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    scrubbed = scrubbed.replace(new RegExp(escapeRegex(tok), "gi"), `[NAME_${idx}]`);
    idx += 1;
  }
  return scrubbed;
}

export function parseWhatsappRsvpLocal(message: string, existingParties: Party[]): WhatsAppDraft {
  const text = (message || "").trim();
  const low = text.toLowerCase();
  const isCancel = [
    "cancel",
    "nahi aa",
    "nhi aa",
    "cannot make it",
    "can't make it",
    "won't attend",
    "not coming",
    "won't come",
  ].some((kw) => low.includes(kw));

  const { name: partyName, matchedId } = parsePartyName(text, existingParties);
  const partySize = parseHeadcount(text) ?? 4;
  const wheelchair = ["wheelchair", "wheel chair", "step-free", "step free", "ramp"].some((kw) =>
    low.includes(kw)
  );
  const prefersWarm = ["heater", "warm", "garam", "garmi", "heater ke paas"].some((kw) => low.includes(kw));
  const explicitDraughtNeed = [
    "door se door",
    "away from door",
    "away from draught",
    "draught-sensitive",
    "draught sensitive",
    "cold-sensitive",
    "cold sensitive",
    "thandi hawa",
    "no draught",
    "avoid draught",
  ].some((kw) => low.includes(kw));

  let meal: WhatsAppDraft["meal"] = "VEG";
  if (low.includes("jain")) meal = "JAIN";
  else if (low.includes("vegan")) meal = "VEGAN";
  else if (low.includes("non-veg") || low.includes("non veg") || low.includes("nonveg")) meal = "NON_VEG";

  const keepApartDrafts = parseKeepApart(text);
  const notes: string[] = [];
  if (isCancel) {
    notes.push("Detected cancellation wording — confirm the exact party before removing.");
  } else {
    notes.push(`Extracted party size ${partySize} (edit before confirming if needed).`);
  }
  if (explicitDraughtNeed) {
    notes.push("Explicit draught-protection request detected — confirm cold-sensitive flag.");
  } else if (prefersWarm) {
    notes.push("Warmth preference detected — kept as soft preference unless organizer confirms draught sensitivity.");
  }
  if (wheelchair) {
    notes.push("Wheelchair / step-free access requested — requires verified accessible table.");
  }
  if (keepApartDrafts.length > 0) {
    notes.push(`Found ${keepApartDrafts.length} separation note(s); review manually on the Rules tab if needed.`);
  }
  notes.push("No age-based assumptions applied automatically; all needs require organizer confirmation.");

  return {
    source: "deterministic_local",
    requiresHumanConfirmation: true,
    changeType: isCancel ? "CANCEL_PARTY" : "ADD_PARTY",
    partyName,
    matchedPartyId: matchedId,
    partySize,
    wheelchair,
    coldSensitive: explicitDraughtNeed,
    prefersWarm,
    meal,
    suggestedKeepApart: keepApartDrafts,
    scrubbedPreview: buildScrubbedPreview(text, partyName, keepApartDrafts),
    confidenceNotes: notes,
  };
}
