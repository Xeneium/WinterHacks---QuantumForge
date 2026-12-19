"""Deterministic Hinglish / English WhatsApp RSVP draft parser with PII scrub preview."""
from __future__ import annotations

import re
from typing import Any, Dict, List, Optional

from .generated_models import Party

_HINDI_NUMBERS: Dict[str, int] = {
    "ek": 1,
    "one": 1,
    "do": 2,
    "two": 2,
    "teen": 3,
    "three": 3,
    "char": 4,
    "chaar": 4,
    "four": 4,
    "paanch": 5,
    "panch": 5,
    "five": 5,
    "chhe": 6,
    "cheh": 6,
    "six": 6,
    "saat": 7,
    "seven": 7,
    "aath": 8,
    "eight": 8,
    "nau": 9,
    "nine": 9,
    "das": 10,
    "ten": 10,
}

_PHONE_RE = re.compile(r"(?:\+?91[\s-]?)?\b[6-9]\d{9}\b|\b\d{10}\b")


def _parse_headcount(text: str) -> Optional[int]:
    # Numeric count near guest/log/people/family keywords
    patterns = [
        r"(?:family|parivaar|parivar|group)\s+of\s+(\d{1,2})",
        r"(\d{1,2})\s+(?:extra|more|additional|new)?\s*(?:log|guests?|people|members?|adults?|jan|jano|bande|persons?)",
        r"(?:add|plus|\+)\s*(\d{1,2})\b",
    ]
    for pat in patterns:
        m = re.search(pat, text, re.I)
        if m:
            return max(1, min(10, int(m.group(1))))

    # Hindi / English number words
    for word, val in _HINDI_NUMBERS.items():
        if re.search(
            rf"\b{word}\b\s+(?:extra|more|additional|new)?\s*(?:log|guests?|people|members?|jan|bande)",
            text,
            re.I,
        ):
            return val
    return None


def _parse_party_name(text: str, existing_parties: List[Party]) -> tuple[str, Optional[str]]:
    low = text.lower()
    for p in existing_parties:
        if p.name.lower() in low and len(p.name) >= 4:
            return p.name, p.id

    m = re.search(
        r"\b([A-Z][a-zA-Z]{2,}(?:\s+[A-Z][a-zA-Z]{2,})?)\s+(?:family|parivaar|parivar|ji|uncle|auntie|aunty|ke\s+ghar)",
        text,
    )
    if m:
        raw_name = m.group(1).strip()
        if raw_name.lower() not in {"bhaiya", "hello", "please", "namaste", "hi"}:
            return f"{raw_name} Family", None
    return "WhatsApp Late Family", None


def _parse_keep_apart(text: str) -> List[Dict[str, Any]]:
    drafts: List[Dict[str, Any]] = []
    clauses = [c.strip() for c in re.split(r"[,.;\n]+", text) if c.strip()]
    for clause in clauses:
        # English: "keep Ramesh uncle and Suresh uncle apart"
        m_en = re.search(
            r"keep\s+(.+?)\s+and\s+(.+?)\s+(?:apart|separate)(?:.*?(\d+)\s+tables?)?",
            clause,
            re.I,
        )
        if m_en:
            drafts.append(
                {
                    "guestAName": m_en.group(1).strip(),
                    "guestBName": m_en.group(2).strip(),
                    "minTableDistance": max(1, int(m_en.group(3))) if m_en.group(3) else 1,
                    "reason": clause,
                }
            )
            continue
        # Hinglish: "Ramesh uncle aur Suresh uncle ko alag rakhna"
        m_hi = re.search(
            r"([A-Za-z][A-Za-z\s]{2,28}?)\s+aur\s+([A-Za-z][A-Za-z\s]{2,28}?)\s+ko\s+(?:alag|door|separate)",
            clause,
            re.I,
        )
        if m_hi:
            drafts.append(
                {
                    "guestAName": m_hi.group(1).strip(),
                    "guestBName": m_hi.group(2).strip(),
                    "minTableDistance": 1,
                    "reason": clause,
                }
            )
    return drafts


def _build_scrubbed_preview(text: str, party_name: str, keep_apart: List[Dict[str, Any]]) -> str:
    scrubbed = _PHONE_RE.sub("[PHONE_REDACTED]", text)
    tokens: List[str] = []
    base_name = party_name.replace(" Family", "").strip()
    if base_name and base_name.lower() not in {"whatsapp late", "late"}:
        tokens.append(base_name)
    for ka in keep_apart:
        tokens.extend([ka["guestAName"], ka["guestBName"]])
    for idx, tok in enumerate(dict.fromkeys(t for t in tokens if len(t) >= 3), start=1):
        scrubbed = re.sub(re.escape(tok), f"[NAME_{idx}]", scrubbed, flags=re.I)
    return scrubbed


def parse_whatsapp_rsvp(message: str, existing_parties: List[Party]) -> Dict[str, Any]:
    text = (message or "").strip()
    low = text.lower()
    is_cancel = any(
        kw in low
        for kw in ("cancel", "nahi aa", "nhi aa", "cannot make it", "can't make it", "won't attend", "not coming", "won't come")
    )
    party_name, matched_party_id = _parse_party_name(text, existing_parties)
    party_size = _parse_headcount(text) or 4

    wheelchair = any(kw in low for kw in ("wheelchair", "wheel chair", "step-free", "step free", "ramp"))
    prefers_warm = any(kw in low for kw in ("heater", "warm", "garam", "garmi", "heater ke paas"))
    explicit_draught_need = any(
        kw in low
        for kw in (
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
        )
    )
    meal = "VEG"
    if "jain" in low:
        meal = "JAIN"
    elif "vegan" in low:
        meal = "VEGAN"
    elif "non-veg" in low or "non veg" in low or "nonveg" in low:
        meal = "NON_VEG"

    keep_apart_drafts = _parse_keep_apart(text)
    notes: List[str] = []
    if is_cancel:
        notes.append("Detected cancellation wording — confirm the exact party before removing.")
    else:
        notes.append(f"Extracted party size {party_size} (edit before confirming if needed).")
    if explicit_draught_need:
        notes.append("Explicit draught-protection request detected — confirm cold-sensitive flag.")
    elif prefers_warm:
        notes.append("Warmth preference detected — kept as soft preference unless organizer confirms draught sensitivity.")
    if wheelchair:
        notes.append("Wheelchair / step-free access requested — requires verified accessible table.")
    if keep_apart_drafts:
        notes.append(
            f"Found {len(keep_apart_drafts)} separation note(s); review manually on the Rules tab if needed."
        )
    notes.append("No age-based assumptions applied automatically; all needs require organizer confirmation.")

    return {
        "source": "deterministic_local",
        "requiresHumanConfirmation": True,
        "changeType": "CANCEL_PARTY" if is_cancel else "ADD_PARTY",
        "partyName": party_name,
        "matchedPartyId": matched_party_id,
        "partySize": party_size,
        "wheelchair": wheelchair,
        "coldSensitive": explicit_draught_need,
        "prefersWarm": prefers_warm,
        "meal": meal,
        "suggestedKeepApart": keep_apart_drafts,
        "scrubbedPreview": _build_scrubbed_preview(text, party_name, keep_apart_drafts),
        "confidenceNotes": notes,
    }
