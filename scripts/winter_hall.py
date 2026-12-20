"""Deterministic 56-table winter hall demo fixture (delegates to seating_core.demo_seed)."""
from __future__ import annotations

from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
CORE = ROOT / "services" / "seating_core"
if str(CORE) not in sys.path:
    sys.path.insert(0, str(CORE))

from seating_core.demo_seed import ACCESSIBLE, DRAUGHT, WARM, build_winter_hall_problem

__all__ = ["ACCESSIBLE", "DRAUGHT", "WARM", "build_winter_hall_problem"]
