"""Deterministic 56-table winter hall demo fixture packaged inside seating_core for Docker Lambdas."""
from __future__ import annotations

import random
from typing import List

from .generated_models import (
    Guest,
    KeepApartRule,
    MustSitTogetherRule,
    Party,
    RoutePolyline,
    RuleSet,
    SeatingProblem,
    TableRaw,
    Venue,
    VenueFeature,
)

WARM = set(range(1, 9)) | {16, 24, 32, 40}
DRAUGHT = set(range(49, 57))
ACCESSIBLE = {17, 18, 25, 26, 33, 34}


def build_winter_hall_problem(
    event_id: str = "demo-winter-hall-56",
    event_name: str = "Winter Hall · 400 guest demo",
) -> SeatingProblem:
    rng = random.Random(20261218)
    tables: List[TableRaw] = []
    for n in range(1, 57):
        row, col = divmod(n - 1, 8)
        accessible = n in ACCESSIBLE
        warm = n in WARM
        draught = n in DRAUGHT
        tables.append(
            TableRaw(
                id=f"T{n:02d}",
                name=f"Table {n:02d}",
                capacity=6 if accessible else 8,
                x=3.8 + col * 3.2,
                y=5.0 + row * 2.8,
                shape="round",
                closed=False,
                clearanceMeters=1.8 if accessible else 1.2,
                onStepFreeRoute=accessible,
                wheelchairSlots=2 if accessible else 0,
                warmthOverride=8.5 if warm else (7.0 if accessible else (2.5 if draught else 6.2)),
                draughtRiskOverride=draught,
                accessibleOverride=accessible,
            )
        )
    venue = Venue(
        widthMeters=30.0,
        heightMeters=25.0,
        tables=tables,
        features=[
            VenueFeature(id="stage", name="Stage", kind="stage", x=15, y=1.5, width=9, height=2),
            VenueFeature(id="main_door", name="Main entrance", kind="door", x=15, y=24.5, width=2, height=1, isOpen=True),
            VenueFeature(id="side_ramp", name="Side entrance ramp", kind="ramp", x=0.5, y=13, width=1, height=2),
            VenueFeature(id="heater_n", name="North heater", kind="heater", x=8, y=2.5),
            VenueFeature(id="heater_e", name="East heater", kind="heater", x=28.5, y=12),
            VenueFeature(id="restroom", name="Restroom", kind="restroom", x=2, y=8),
            VenueFeature(id="buffet", name="Buffet counter", kind="kitchenPass", x=26, y=1.5, width=5, height=1),
        ],
        stepFreeRoutes=[
            RoutePolyline(
                id="ramp_route",
                name="Wheelchair route",
                points=[{"x": 0.6, "y": 13}, {"x": 3.8, "y": 13}, {"x": 7.0, "y": 13}, {"x": 7.0, "y": 10.6}],
                widthMeters=1.8,
            )
        ],
    )
    parties: List[Party] = []
    guests: List[Guest] = []
    allocation: List[tuple[int, int]] = []
    for table_id in sorted(ACCESSIBLE):
        wc_count = 2 if table_id in {17, 18, 25, 26} else 1
        allocation.append((4 if wc_count == 2 else 5, wc_count))
    for i in range(50):
        size = 8 if i < 24 else 7
        if i < 10:
            allocation.extend([(2, 0), (2, 0), (size - 4, 0)])
        else:
            allocation.extend([(4, 0), (size - 4, 0)])
    assert len(allocation) == 116 and sum(size for size, _ in allocation) == 400
    cold_ids: list[str] = []
    warm_ids: list[str] = []
    for party_num, (size, wc_count) in enumerate(allocation, 1):
        pid = f"P{party_num:03d}"
        parties.append(
            Party(
                id=pid,
                name=f"Family {party_num:03d}",
                side=rng.choice(["bride", "groom", "both"]),
                closeness=rng.randint(0, 2),
                keepTogether=True,
                maxSplit=1,
            )
        )
        for member in range(size):
            gid = f"G{len(guests) + 1:03d}"
            wheelchair = member < wc_count
            guests.append(
                Guest(
                    id=gid,
                    partyId=pid,
                    name=f"Demo Guest {len(guests) + 1:03d}",
                    age=rng.randint(4, 82),
                    wheelchair=wheelchair,
                    coldSensitive=False,
                    prefersWarm=False,
                    needsConfirmedByOrganizer=True,
                    meal=rng.choice(["VEG", "JAIN", "NON_VEG"]),
                )
            )
            if not wheelchair:
                cold_ids.append(gid)
            warm_ids.append(gid)
    rng.shuffle(cold_ids)
    rng.shuffle(warm_ids)
    cold_set = set(cold_ids[:40])
    warm_set = set(warm_ids[:120])
    guests = [
        g.model_copy(update={"coldSensitive": g.id in cold_set, "prefersWarm": g.id in warm_set})
        for g in guests
    ]
    keep_apart = []
    for i in range(6):
        a, b = guests[26 + i * 2], guests[100 + i * 2]
        keep_apart.append(
            KeepApartRule(
                id="uncles" if i == 0 else f"apart_{i}",
                guestA=a.id,
                guestB=b.id,
                minTableDistance=1,
                reason="Two uncles should sit apart" if i == 0 else "Organizer-confirmed separation",
            )
        )
    together = []
    for i in range(3):
        a, b = guests[180 + i * 2], guests[181 + i * 2]
        together.append(
            MustSitTogetherRule(
                id=f"friends_{i + 1}",
                guestIds=[a.id, b.id],
                reason="Friends requested the same table",
            )
        )
    return SeatingProblem(
        eventId=event_id,
        eventName=event_name,
        venue=venue,
        parties=parties,
        guests=guests,
        rules=RuleSet(keepApart=keep_apart, mustSitTogether=together, pins=[], closedTables=[]),
        weightProfile="balanced",
        timeBudgetSeconds=45.0,
        warmthFloor=6.0,
        draughtRadiusMeters=5.0,
        maxWalkMeters=40.0,
        adjacentDistanceMeters=5.2,
    )
