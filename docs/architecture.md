# Shaadi Seating Solver — Phase 1 Architecture

## Module Separation

```
api/routes.py
  └─> services/seating_service.py
        ├─> models/domain.py (Pydantic validation + cross-reference checks)
        ├─> optimizer/cpsat_solver.py (OR-Tools CP-SAT + preflight bounds + warm_start.py)
        └─> services/validator.py (Independent hard & soft plan verification; zero OR-Tools imports)
```

## Hard Constraints vs. Soft Preferences

| Rule | Type | Enforcement |
|---|---|---|
| Single table per guest | Hard | `add_exactly_one` + checked independently |
| Table physical capacity | Hard | `sum <= capacity` + checked independently |
| Wheelchair at accessible table & limit | Hard | `x[g,t] == 0` on non-accessible; `sum_wc <= max_wc` |
| Incompatible guest pairs apart | Hard | `x[u,t] + x[v,t] <= 1` (symmetrized) |
| Pinned table ID | Hard | `x[g,pin] == 1` |
| Elderly warm, sheltered seating | Soft | `+25` warm/sheltered bonus, `-40` draught penalty |
| Family / companion grouping | Soft | `+20` intact family pod bonus, `+3` co-seated pair bonus |
| VIP & zone preferences | Soft | `+18` VIP stage/warm bonus, `+10` preferred zone, `+8` warm, `+6` quiet |

## Independent Validator Outcomes
- `VALID`: 0 hard violations, 0 unmet soft preferences.
- `VALID_WITH_SOFT_VIOLATIONS`: 0 hard violations, ≥1 soft preference tradeoff reported transparently.
- `INVALID_HARD_CONSTRAINTS`: ≥1 hard constraint violation detected on an externally submitted or defective plan.
- `INFEASIBLE`: Preflight bounds or CP-SAT proved no valid assignment exists.
- `SOLVER_TIMEOUT_OR_UNKNOWN`: Solver exited without a solution within `time_limit_seconds`.
