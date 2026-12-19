from __future__ import annotations

from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from seating_core import api_server
from seating_core.whatsapp_parser import parse_whatsapp_rsvp


def test_whatsapp_hinglish_parser_and_pii_scrub() -> None:
    msg = (
        "Sharma family se 4 extra log aa rahe hain, contact 9876543210, "
        "dadi ke liye heater ke paas seat chahiye (door se door), Jain meal. "
        "Ramesh uncle aur Suresh uncle ko alag rakhna."
    )
    parsed = parse_whatsapp_rsvp(msg, [])
    assert parsed["requiresHumanConfirmation"] is True
    assert parsed["changeType"] == "ADD_PARTY"
    assert parsed["partyName"] == "Sharma Family"
    assert parsed["partySize"] == 4
    assert parsed["coldSensitive"] is True
    assert parsed["prefersWarm"] is True
    assert parsed["meal"] == "JAIN"
    assert len(parsed["suggestedKeepApart"]) == 1
    assert parsed["suggestedKeepApart"][0]["guestAName"] == "Ramesh uncle"
    assert parsed["suggestedKeepApart"][0]["guestBName"] == "Suresh uncle"
    assert "9876543210" not in parsed["scrubbedPreview"]
    assert "[PHONE_REDACTED]" in parsed["scrubbedPreview"]
    assert "Sharma" not in parsed["scrubbedPreview"]
    assert "Ramesh" not in parsed["scrubbedPreview"]


def test_family_share_card_is_privacy_scoped(tmp_path: Path, monkeypatch) -> None:
    db_file = tmp_path / "card.db"
    isolated = api_server.StateHolder(db_path=db_file)
    monkeypatch.setattr(api_server, "STATE", isolated)

    api_server.create_or_update_event(
        api_server.CreateEventReq(eventName="Card Test Shaadi", useSeed=True, preset="winter56")
    )
    solved = api_server.run_solve(api_server.SolveReq())
    assert solved["activePlan"] is not None

    # Parse via API -> submit as ADD_PARTY -> preview privacy-scoped card on pendingRepair
    parsed = api_server.parse_whatsapp_message(
        api_server.WhatsAppParseReq(message="Kapoor family: 2 guests, 1 wheelchair user, Jain meal")
    )
    assert parsed["wheelchair"] is True
    assert parsed["meal"] == "JAIN"

    en_card = api_server.get_family_share_card("P001", lang="en", usePending=False)
    hi_card = api_server.get_family_share_card("P001", lang="hi", usePending=False)
    assert en_card["privacyScoped"] is True
    assert "otherGuests" in en_card["omittedFields"]
    assert "keepApartRules" in en_card["omittedFields"]
    assert "medicalFlags" in en_card["omittedFields"]
    assert "wheelchair" not in en_card["whatsappText"].lower()
    assert "apart" not in en_card["whatsappText"].lower()
    assert "नमस्ते" in hi_card["whatsappText"]
    # Confirm zero guest names from another party (P002) appear
    p002_names = {g.name for g in isolated.problem.guests if g.partyId == "P002"}
    for other_name in p002_names:
        assert other_name not in en_card["whatsappText"]
