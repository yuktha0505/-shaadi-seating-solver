# Shaadi Seating Solver — Architecture (Phases 1 & 2)

## Module Separation

```
api/routes.py
  └─> services/seating_service.py
        ├─> models/domain.py (Pydantic validation, RSVP delta application, cross-reference checks)
        ├─> optimizer/cpsat_solver.py (OR-Tools CP-SAT + two-stage lexicographic MPP + warm_start.py)
        ├─> services/movement.py (Evidence-based movement attribution & MovementReport)
        ├─> services/validator.py (Independent hard & soft & RSVP invariant validation; zero OR-Tools imports)
        └─> storage/base.py (SeatingPlanStore interface + InMemoryPlanStore)
```

## Hard Constraints vs. Soft Preferences

| Rule | Type | Enforcement |
|---|---|---|
| Single table per active guest | Hard | `add_exactly_one` + checked independently |
| Table physical capacity | Hard | `sum <= capacity` + checked independently |
| Wheelchair at accessible table & limit | Hard | Pruned domain + `sum_wc <= max_wc` |
| Incompatible guest pairs apart | Hard | `x[u,t] + x[v,t] <= 1` (symmetrized) |
| Pinned table ID | Hard | Pruned to pinned table |
| Elderly warm, sheltered seating | Soft | `+25` warm/sheltered bonus, `-40` draught penalty |
| Family / companion grouping | Soft | `+20` intact family pod bonus (`+3` pair fallback if larger than table) |
| VIP & zone preferences | Soft | `+18` VIP stage/warm bonus, `+10` preferred zone, `+8` warm, `+6` quiet |

## Phase 2 Two-Stage Lexicographic Minimal-Perturbation Strategy

1. **Stage 1 (Up to 60% of `time_limit_seconds`):** Minimize weighted existing-guest churn:
   - Explicit binary variable `moved_g = 1 - x[g, prev_table]` for every active continuing guest.
   - Tiered weights (`app/core/weights.py`): VIP = `30`, Elderly = `15`, Standard = `10`, Updated-Preference Guest = `1`.
   - Warm-started with valid previous seats + greedy placement for newly added guests.
2. **Stage 2 (Remaining time budget):** Enforce hard bound `total_move_cost <= stage1_best_cost` and maximize winter comfort & family cohesion starting from Stage 1's solution.
3. **Trade-offs & Timeout Behavior:**
   - Guarantees minor soft-preference gains never cause arbitrary widespread reshuffles.
   - `solver_status` is marked `OPTIMAL` only when **both** Stage 1 and Stage 2 prove optimality; if either hits a time cap with an incumbent, it accurately reports `FEASIBLE`.
   - If Stage 1 exits `INFEASIBLE` or `UNKNOWN`, **no stored plan is overwritten** (`previous_plan_preserved=True`).
   - If Stage 2 exits `UNKNOWN`, the verified Stage 1 minimum-movement solution is returned safely.
   - For `len(guests) >= 150`, `cp_model_probing_level=0` and `symmetry_level=1` prevent multi-pass presolve from exhausting short 5s budgets.

## Executed 400-Guest RSVP Benchmark (`seed=2026`, `40` tables / `410` seats, `+10` added, `-5` cancelled)

Stored in [phase2_benchmark_results.json](phase2_benchmark_results.json):

| Strategy (`time_limit=5.0s`, `workers=4`) | Status | Duration (ms) | Existing Guests Moved | Tables Affected | Objective | Hard Viol. | Soft Viol. | Valid |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| **A. Full Reoptimization (`minimize_movement=False`)** | `FEASIBLE` | `5986.49` | `305` | `38` | `4023.0` | `0` | `32` | `True` |
| **B. Minimal-Perturbation (`minimize_movement=True`)** | `FEASIBLE` (`Stage1=OPTIMAL`) | `5469.37` | **`1`** | **`7`** | `4001.0` | `0` | `34` | `True` |
