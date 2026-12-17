"""
Reproducible 400-guest, 40-table Phase 2 RSVP delta benchmark.

Compares:
  A. Full reoptimization without movement minimization (minimize_movement=False)
  B. Two-stage lexicographic minimal-perturbation reoptimization (minimize_movement=True)

Writes exact observed outputs to docs/phase2_benchmark_results.json.
"""

from __future__ import annotations

import json
import random
from pathlib import Path
from typing import Dict, List, Set, Tuple

from app.models.api_schemas import CreatePlanRequest, ReoptimizePlanRequest
from app.models.domain import Guest, RsvpChangeRequest, SeatingPreference, Table, Venue, ZoneType
from app.services.seating_service import create_stored_plan, reoptimize_stored_plan
from app.storage.base import InMemoryPlanStore


SEED = 2026
TIME_LIMIT_SECONDS = 5.0
NUM_WORKERS = 4


def build_deterministic_wedding(seed: int = SEED) -> Tuple[Venue, List[Guest]]:
    rng = random.Random(seed)
    accessible_ids = {2, 3, 6, 7, 14, 15, 16, 17, 20, 21, 24, 25}
    cap12_ids = {0, 1, 14, 18, 22}

    tables: List[Table] = []
    for i in range(40):
        if i < 6:
            zone = ZoneType.VIP_STAGE
            heated = True
            draught = False
        elif i < 14:
            zone = ZoneType.WARM_HEATED
            heated = True
            draught = False
        elif i < 32:
            zone = ZoneType.SHELTERED_NEUTRAL
            heated = False
            draught = False
        else:
            zone = ZoneType.COLD_DRAUGHT
            heated = False
            draught = True

        cap = 12 if i in cap12_ids else 10
        acc = i in accessible_ids
        tables.append(
            Table(
                table_id=f"T{i + 1:02d}",
                label=f"Table {i + 1} ({zone.value})",
                capacity=cap,
                zone=zone,
                wheelchair_accessible=acc,
                max_wheelchairs=2 if acc else 0,
                has_heating_shelter=heated,
                draught_exposed=draught,
            )
        )

    venue = Venue(
        venue_id="benchmark-winter-wedding-400",
        name="Delhi Winter Banquet (400 Guests / 40 Tables)",
        tables=tables,
        default_max_wheelchairs_per_accessible_table=2,
    )

    guests: List[Guest] = []
    idx = 1
    fam_idx = 1
    while idx <= 400:
        pod_size = min(rng.choice([2, 2, 3, 4, 4, 5, 1]), 401 - idx)
        fam_id = f"FAM_{fam_idx:03d}"
        for _ in range(pod_size):
            guests.append(
                Guest(
                    guest_id=f"G{idx:03d}",
                    name=f"Guest {idx:03d}",
                    family_group_id=fam_id,
                )
            )
            idx += 1
        fam_idx += 1

    all_indices = list(range(len(guests)))
    for k in rng.sample(all_indices, 60):
        guests[k].elderly = True
        guests[k].preferences = SeatingPreference(prefer_warm_seating=True)
    for k in rng.sample(all_indices, 16):
        guests[k].wheelchair_required = True
    for k in rng.sample(all_indices, 24):
        guests[k].vip = True

    incompat_seen: Set[Tuple[str, str]] = set()
    created_pairs = 0
    while created_pairs < 25:
        a, b = rng.sample(all_indices, 2)
        if guests[a].family_group_id == guests[b].family_group_id:
            continue
        ga, gb = guests[a].guest_id, guests[b].guest_id
        pair = (min(ga, gb), max(ga, gb))
        if pair in incompat_seen:
            continue
        incompat_seen.add(pair)
        guests[a].incompatible_guest_ids.append(gb)
        guests[b].incompatible_guest_ids.append(ga)
        created_pairs += 1

    return venue, guests


def build_rsvp_delta(guests: List[Guest], seed: int = SEED + 1) -> RsvpChangeRequest:
    rng = random.Random(seed)
    cancel_candidates = [g.guest_id for g in guests if not g.vip and not g.wheelchair_required]
    cancel_ids = sorted(rng.sample(cancel_candidates, 5))

    new_guests: List[Guest] = []
    # Add 10 guests: 6-person family pod (with 1 elderly, 1 wheelchair) + 4-person pod (with 1 VIP)
    for offset in range(1, 7):
        new_guests.append(
            Guest(
                guest_id=f"NEW_{offset:02d}",
                name=f"Late Baraat Guest {offset}",
                family_group_id="FAM_LATE_A",
                elderly=(offset == 1),
                wheelchair_required=(offset == 2),
                preferences=SeatingPreference(prefer_warm_seating=(offset == 1)),
            )
        )
    for offset in range(7, 11):
        new_guests.append(
            Guest(
                guest_id=f"NEW_{offset:02d}",
                name=f"Late Friend {offset}",
                family_group_id="FAM_LATE_B",
                vip=(offset == 7),
            )
        )

    return RsvpChangeRequest(add_guests=new_guests, cancel_guest_ids=cancel_ids)


def run_benchmark() -> Dict[str, object]:
    venue, guests = build_deterministic_wedding(SEED)
    delta = build_rsvp_delta(guests, SEED + 1)

    # Create initial plan in isolated stores for clean A vs B comparison from identical base plan
    store_a = InMemoryPlanStore()
    base_a = create_stored_plan(
        CreatePlanRequest(
            plan_id="bench-plan",
            venue=venue,
            guests=guests,
            time_limit_seconds=TIME_LIMIT_SECONDS,
            num_workers=NUM_WORKERS,
        ),
        store=store_a,
    )

    store_b = InMemoryPlanStore()
    store_b.save_plan(base_a)

    res_full = reoptimize_stored_plan(
        "bench-plan",
        ReoptimizePlanRequest(
            rsvp_changes=delta,
            minimize_movement=False,
            time_limit_seconds=TIME_LIMIT_SECONDS,
            num_workers=NUM_WORKERS,
        ),
        store=store_a,
    )

    res_mpp = reoptimize_stored_plan(
        "bench-plan",
        ReoptimizePlanRequest(
            rsvp_changes=delta,
            minimize_movement=True,
            time_limit_seconds=TIME_LIMIT_SECONDS,
            num_workers=NUM_WORKERS,
        ),
        store=store_b,
    )

    def summarize(res) -> Dict[str, object]:
        mr = res.movement_report
        vr = res.validation_report
        return {
            "solver_status": res.solver_status,
            "validation_status": res.validation_status.value,
            "solve_duration_ms": res.solve_duration_ms,
            "objective_value": res.objective_value,
            "active_guests_before": mr.active_guests_before if mr else None,
            "active_guests_after": mr.active_guests_after if mr else None,
            "existing_guests_moved": mr.existing_guests_moved if mr else None,
            "tables_affected_count": mr.tables_affected_count if mr else None,
            "hard_violations": vr.hard_violation_count if vr else None,
            "soft_preference_violations": vr.soft_violation_count if vr else None,
            "independently_valid": vr.is_hard_valid if vr else False,
            "diagnostics": res.diagnostics,
        }

    report = {
        "benchmark_config": {
            "seed": SEED,
            "tables": len(venue.tables),
            "total_capacity": sum(t.capacity for t in venue.tables),
            "initial_guests": len(guests),
            "added_guests": len(delta.add_guests),
            "cancelled_guests": len(delta.cancel_guest_ids),
            "time_limit_seconds": TIME_LIMIT_SECONDS,
            "num_workers": NUM_WORKERS,
        },
        "initial_plan": {
            "version": base_a.version,
            "validation_status": base_a.validation_report.status.value,
            "hard_violations": base_a.validation_report.hard_violation_count,
            "soft_violations": base_a.validation_report.soft_violation_count,
        },
        "A_full_reoptimization_no_movement_min": summarize(res_full),
        "B_minimal_perturbation_reoptimization": summarize(res_mpp),
    }

    out_path = Path(__file__).resolve().parents[2] / "docs" / "phase2_benchmark_results.json"
    out_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    return report


if __name__ == "__main__":
    result = run_benchmark()
    print(json.dumps(result, indent=2))
