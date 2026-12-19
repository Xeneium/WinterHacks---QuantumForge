from __future__ import annotations

from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from seating_core import api_server


def test_heater_out_and_baraat_door_disruption_rebalance_and_restore(tmp_path: Path, monkeypatch) -> None:
    db_file = tmp_path / "disruption.db"
    isolated = api_server.StateHolder(db_path=db_file)
    monkeypatch.setattr(api_server, "STATE", isolated)

    api_server.create_or_update_event(
        api_server.CreateEventReq(eventName="Disruption Demo", useSeed=True, preset="winter56")
    )
    solved = api_server.run_solve(api_server.SolveReq())
    assert solved["activePlan"] is not None
    orig_t02 = next(t for t in solved["derivedTables"] if t["id"] == "T02")
    assert orig_t02["warmth"] == 8.5

    # 1. Trigger North Heater Out -> T02 drops below warmth floor (6.0)
    outage = api_server.trigger_disruption(
        api_server.DisruptionReq(kind="HEATER_OUT", targetId="heater_n")
    )
    assert len(outage["activeDisruptions"]) == 1
    cold_t02 = next(t for t in outage["derivedTables"] if t["id"] == "T02")
    assert cold_t02["warmth"] < 6.0

    # 2. Trigger Baraat Door Open -> T44/T45 flagged draughtRisk=True
    door = api_server.trigger_disruption(
        api_server.DisruptionReq(kind="BARAAT_DOOR_OPEN", targetId="main_door")
    )
    assert len(door["activeDisruptions"]) == 2
    t44 = next(t for t in door["derivedTables"] if t["id"] == "T44")
    assert t44["draughtRisk"] is True

    # 3. Rebalance minimal moves -> produces validated pendingRepair diff with 0 hard violations
    proposed = api_server.rebalance_disruption()
    rep = proposed["pendingRepair"]
    assert rep is not None
    assert rep["status"] in ("OPTIMAL", "FEASIBLE")
    assert not [v for v in rep["violations"] if v["severity"] == "HARD"]
    assert rep["diff"] is not None

    # 4. Persistence across reload
    reloaded = api_server.StateHolder(db_path=db_file)
    assert len(reloaded.active_disruptions) == 2
    assert reloaded.pending_repair is not None

    # 5. Restore -> exact original warmth/draught restored
    restored = api_server.trigger_disruption(api_server.DisruptionReq(kind="RESTORE"))
    assert restored["activeDisruptions"] == []
    restored_t02 = next(t for t in restored["derivedTables"] if t["id"] == "T02")
    assert restored_t02["warmth"] == 8.5
    restored_t44 = next(t for t in restored["derivedTables"] if t["id"] == "T44")
    assert restored_t44["draughtRisk"] is False
