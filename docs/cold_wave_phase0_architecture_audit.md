# Cold Wave Mode — Phase 0: Architecture Inspection & Change-Impact Analysis

**Repository:** `shaadi-seating-solver`\
**Baseline Commit:** `9df1b3b` (Phases 1–5 complete)\
**Scope:** Strictly read-only repository audit and revised architecture plan. Zero application source code, tests, dependencies, Git history, or AWS resources were modified.

---

## Executive Classification Summary

Every recommendation in this audit is tagged against baseline commit `9df1b3b`:
- **[ALREADY SUPPORTED]**: Supported by existing modules without modification.
- **[REQUIRES MODIFICATION]**: Existing file, schema, solver helper, store, or UI component must be carefully extended while preserving Phase 1–5 behavior.
- **[REQUIRES NEW IMPLEMENTATION]**: New domain types, solver pipeline, diagnostic binary searches, API operations, or UI panels must be added.

**Critical Architectural Limitations Identified (Where Existing Design Cannot Safely Support Cold Wave Mode Unchanged):**
1. **Flat `ZoneType` Enum Instead of Physical Zones:** Currently `Table.zone` holds a 4-value thermal classification enum (`warm_heated`, `sheltered_neutral`, `cold_draught`, `vip_stage`) and `Venue` has no physical zone collection. Without introducing `VenueZone` entities (`zone_id`, `name`, `thermal_classification`, `operational_state`) and `Table.zone_id`, two physically separate heated wings sharing `ZoneType.WARM_HEATED` (such as `T2` and `T3` in `winter_sangeet_venue.json`) cannot experience independent incidents. See Section 4.
2. **Strict `extra="forbid"` Across All Pydantic Schemas:** Every model in `backend/app/models/domain.py` and `backend/app/models/api_schemas.py` enforces `ConfigDict(extra="forbid")`. All new fields (`Venue.zones`, `Table.zone_id`, `Guest.comfort_requirement`, `Guest.companion_group_id`, `StoredSeatingPlan.revision`, `StoredSeatingPlan.pending_cold_wave_proposal`) must have backward-compatible defaults (`[]`, `None`, `STANDARD`, `revision=1`) plus legacy venue zone synthesis so Phase 1–5 payloads, tests, and stored plans continue validating cleanly.
3. **Single `version` Counter Cannot Guard Staging vs. Approval Races:** `stage_rsvp_changes()` (`seating_service.py:294`) writes `pending_rsvp_changes` with `expected_version=current.version` without incrementing `version`. Without a separate monotonically increasing storage `revision` incremented on **every** persisted mutation, concurrent staging or concurrent incident proposals on the same active `version` can silently overwrite each other. See Sections 3 and 9.
4. **Hard Pruning vs. Protection Fallback Collision:** Treating "Not eligible" under `HEATER_FAILURE` or `REDUCED_HEATING` as hard domain variable deletion (`x[g, t]` omitted) would force CP-SAT to return `INFEASIBLE` during any warm-seat shortage, contradicting Priority 1 (*allow explicitly identified unprotected fallback seating when physically valid*). Only `UNAVAILABLE` zones, wheelchair incompatibility, and un-overridden pins prune variables; thermal suitability governs Priority 1 protection variables. See Sections 5 and 6.
5. **DynamoDB 400 KB Single-Item Ceiling at 600–800 Guests:** `DynamoDBPlanStore` (`dynamodb_store.py`) serializes the entire `StoredSeatingPlan` into a single `plan_json` (`S`) attribute. Embedding an 800-guest `pending_cold_wave_proposal` (duplicate assignments + movement explanations + diagnostics) inside the same DynamoDB item can exceed DynamoDB's 400 KB limit. Large-scale offloading to S3 or split item keys is identified as a post-core scaling requirement. See Sections 12 and 13.

---

## 1. Actual Current Architecture & Relevant File Paths

| Layer | Repository File Paths | Verified Current Behavior |
|---|---|---|
| **App Entry & Config** | `backend/app/main.py`, `backend/app/core/config.py`, `backend/app/core/weights.py` | FastAPI factory, `CORSMiddleware` (`settings.cors_origins`), global HTTP 500 handler, `Settings` (`BaseSettings`), `ObjectiveWeights` frozen dataclass |
| **Domain Models** | `backend/app/models/domain.py` | `ZoneType`, `ValidationStatus`, `SeatingPreference`, `Guest`, `Table` (`is_warm_sheltered`, `effective_max_wheelchairs`), `Venue`, `SeatingAssignment`, `TableSummary`, `SeatingPlan`, `HardViolation`, `PreferenceViolation`, `PlanValidationReport`, `OptimizationResult`, `GuestPreferenceUpdate`, `RsvpChangeRequest`, `GuestMovementRecord`, `MovementReport`, `StoredSeatingPlan`, `ReoptimizationResult`, `apply_rsvp_changes`, `validate_cross_references` |
| **API Schemas & Routes** | `backend/app/models/api_schemas.py`, `backend/app/api/routes.py` | `extra="forbid"` schemas; `/health`, `/api/v1/demo/sample-event`, `/venues/validate`, `/seating/optimize`, `/seating/validate`, `/seating/plans*`, `/guests/upload-csv`, `/guests/import`, `/seating/plans/{id}/export*` |
| **CP-SAT Optimizer** | `backend/app/optimizer/cpsat_solver.py`, `backend/app/optimizer/warm_start.py` | `run_preflight_checks`, `_build_base_cpsat_model`, `solve_seating`, `reoptimize_seating` (2-stage lexicographic RSVP solver), `build_warm_start_hints` |
| **Independent Validator** | `backend/app/services/validator.py` | Zero `app.optimizer` imports; `validate_seating_plan`, `validate_reoptimization_invariants`, `build_table_summaries`, `build_seating_plan_from_map` |
| **Service & Movement** | `backend/app/services/seating_service.py`, `backend/app/services/movement.py`, `backend/app/services/csv_guests.py` | Service orchestration, `build_movement_report` (`_attribute_movement_reason`), UTF-8 CSV parser & CSV/JSON plan exporters |
| **Storage & Object Store** | `backend/app/storage/base.py`, `backend/app/storage/dynamodb_store.py`, `backend/app/storage/s3_service.py`, `backend/app/storage/aws_client.py` | `SeatingPlanStore` ABC, `InMemoryPlanStore`, `DynamoDBPlanStore` (conditional `version` lock), `S3StorageService` & `LocalObjectStorageService` |
| **Frontend State & UI** | `frontend/src/types/api.ts`, `frontend/src/api/client.ts`, `frontend/src/context/SeatingContext.tsx`, `frontend/src/components/Layout.tsx`, `ZoneBadge.tsx`, `SpatialSeatingGrid.tsx`, `frontend/src/pages/*.tsx` | React 19 + TS + Tailwind v4 SPA (`DashboardPage`, `VenueConfigPage`, `GuestManagementPage`, `SeatingChartPage`, `OptimizationResultsPage`, `RsvpReoptimizationPage`, `ExportPage`) |
| **Tests & Benchmarks** | `backend/tests/conftest.py`, `test_models.py`, `test_optimizer.py`, `test_validator.py`, `test_rsvp_reoptimization.py`, `test_api.py`, `test_aws_dynamodb.py`, `test_aws_s3_and_api.py`, `backend/benchmarks/rsvp_delta_benchmark.py`, `frontend/src/__tests__/app.test.tsx` | 33 backend pytest tests, 6 Vitest tests, reproducible 400-guest (`seed=2026`) RSVP delta benchmark |

---

## 2. Existing Optimizer & Validator Design

### A. Optimizer (`app/optimizer/cpsat_solver.py` & `warm_start.py`)
- **Decision Variables:** Pruned binary variables `x[(guest_id, table_id)]` created only when `pinned_table_id is None or t.table_id == pinned_table_id` and `not guest.wheelchair_required or t.wheelchair_accessible`.
- **Hard Constraints:** `add_exactly_one` per guest; per-table `sum(g_vars) <= tbl.capacity`; per-accessible-table `sum(wc_vars) <= tbl.effective_max_wheelchairs(default_wc)`; `xu + xv <= 1` per incompatible pair across every table.
- **Soft Objective (`app/core/weights.py`):** Weighted sum (`elderly_warm_sheltered_bonus=+25`, `elderly_draught_penalty=-40`, `vip_preferred_zone_bonus=+18`, `preferred_zone_match_bonus=+10`, `warm_preference_bonus=+8`, `quiet_zone_bonus=+6`, `family_cohesion_bonus=+20`, `family_pair_bonus=+3`).
- **Existing Two-Stage RSVP Reoptimization (`reoptimize_seating`):** Stage 1 (`60%` budget) minimizes `total_move_expr` over `moved_g = 1 - x[g, prev_tid]` using `move_weight_vip=30`, `move_weight_elderly=15`, `move_weight_standard=10`, `move_weight_updated_guest=1`. Stage 2 locks `total_move_expr <= best_move_cost` and maximizes `soft_expr`. Sets `OPTIMAL` only if both stages prove optimal; otherwise returns `FEASIBLE`.
- **Warm Start & Preflight (`warm_start.py`, `run_preflight_checks`):** Greedy pod hints (`preferred_existing_assignments` seeded first) and $O(N)$ preflight checks (capacity, total wheelchair slots, pin collisions).

### B. Independent Validator (`app/services/validator.py`)
- Imports zero symbols from `app.optimizer`.
- `validate_seating_plan()` independently verifies guest coverage, table existence, physical capacities, wheelchair accessibility and per-table wheelchair slot caps, incompatibility separation, and pinned tables before auditing soft preferences.
- `validate_reoptimization_invariants()` adds RSVP delta checks (`CANCELLED_GUEST_STILL_ASSIGNED`, `NEW_GUEST_UNASSIGNED`, `MOVEMENT_COUNT_MISMATCH`, `ACTIVE_GUEST_COUNT_MISMATCH`).

---

## 3. Existing Storage & Concurrency Design

- **`SeatingPlanStore` (`app/storage/base.py`):** Abstract `save_plan(plan, expected_version=None)` and `get_plan(plan_id)`.
- **`InMemoryPlanStore`:** Enforces creation check (`version == 1`, `expected_version is None` fails if `plan_id` exists) and update check (`existing.version == expected_version`), deep-copying snapshots.
- **`DynamoDBPlanStore` (`app/storage/dynamodb_store.py`):** Persists one item per `plan_id` (`plan_id` PK, `version` `N`, `venue_id`, `active_guest_count`, `created_at`, `updated_at`, canonical `plan_json` `S`), using `ConditionExpression="attribute_not_exists(plan_id)"` on creation and `"attribute_exists(plan_id) AND #ver = :expected_version"` on updates. Translates `ConditionalCheckFailedException` -> `OptimisticConcurrencyError` -> HTTP `409 Conflict`.
- **Identified Concurrency Gap:** Because `stage_rsvp_changes()` currently passes `expected_version=current.version` without changing `version`, two concurrent non-version-bumping mutations would both pass `#ver = :expected_version`. Introducing a separate storage `revision` closes this gap completely (see Section 9).

---

## 4. Proposed Domain Model Changes (`backend/app/models/domain.py`)

### A. Proper Physical Zone Model (`VenueZone` + `Table.zone_id`) **[REQUIRES NEW IMPLEMENTATION / MODIFICATION]**
Keep `ZoneType` strictly as the **thermal classification** (`warm_heated`, `sheltered_neutral`, `cold_draught`, `vip_stage`), never as physical incident identity:

| Model / Field | Status | Exact Schema & Validation Rules |
|---|---|---|
| `ZoneOperationalState` (`Enum`) | **[REQUIRES NEW IMPLEMENTATION]** | `"NORMAL"`, `"REDUCED_HEATING"`, `"HEATER_FAILURE"`, `"UNAVAILABLE"` |
| `VenueZone` (`BaseModel`, `extra="forbid"`) | **[REQUIRES NEW IMPLEMENTATION]** | `zone_id: str` (non-empty unique ID across venue), `name: str` (non-empty label), `thermal_classification: ZoneType`, `operational_state: ZoneOperationalState = ZoneOperationalState.NORMAL` |
| `Table.zone_id` | **[REQUIRES MODIFICATION]** | Add `zone_id: Optional[str] = None` (cleaned non-empty when present). Retain `Table.zone: ZoneType` as table thermal classification for backward compatibility and quick inspection. When resolved inside `Venue`, `table.zone_id` binds to a unique `VenueZone.zone_id`, and `table.zone` must match `venue_zone.thermal_classification` (validated by `Venue` `@model_validator`). |
| `Venue.zones` | **[REQUIRES MODIFICATION]** | Add `zones: List[VenueZone] = Field(default_factory=list)`. Enforce unique `zone_id` across `Venue.zones`. Add `Venue.get_zone(zone_id) -> VenueZone` and `Venue.get_table_zone(table) -> VenueZone`. |

**Why Two Physical Zones Sharing the Same `ZoneType` Work Independently:**\
Suppose Zone `"Z_HEATER_EAST"` (`thermal_classification="warm_heated"`) and Zone `"Z_HEATER_WEST"` (`thermal_classification="warm_heated"`) are two separate heated tent wings. Reporting `HEATER_FAILURE` targets **`zone_id = "Z_HEATER_EAST"`**. Tables bound to `"Z_HEATER_EAST"` enter `HEATER_FAILURE`, while tables bound to `"Z_HEATER_WEST"` remain `operational_state = "NORMAL"` and absorb relocated vulnerable guests.

**Sample Venue Migration & Legacy Compatibility Strategy:**
- **Legacy Payloads (`zones=[]`, `table.zone_id=None`):** A `@model_validator(mode="after")` on `Venue` (or deterministic `ensure_physical_zones()` called by validator without breaking callers that omit `zones`) synthesizes one default `VenueZone` per distinct `ZoneType` present among `venue.tables` (`zone_id=f"zone_{zt.value}"`, `name=human_name(zt)`, `thermal_classification=zt`, `operational_state=NORMAL`) and assigns `table.zone_id = f"zone_{table.zone.value}"` whenever `table.zone_id is None`. Existing Phase 1–5 tests (`small_venue` in `conftest.py`, `test_models.py`, serialized plans) validate without error.
- **Mixed Validation Rule:** If `Venue.zones` is explicitly non-empty, every `Table` must have a valid `zone_id` referencing `Venue.zones` whose `thermal_classification == table.zone`. Reject missing/unknown `zone_id` or mismatched `thermal_classification` with HTTP `422`.
- **Sample Venue (`winter_sangeet_venue.json` & `backend/app/data/winter_sangeet_venue.json`) Migration:** Add explicit `zones` splitting the two warm canopy tables (`T2` and `T3`) into **two independent `warm_heated` physical zones** (`Z_HEATER_2` for `T2`, `Z_HEATER_3` for `T3`), alongside `Z_VIP_STAGE` (`T1`, `vip_stage`), `Z_CENTRAL_HALL` (`T4` + `T5`, `sheltered_neutral`), and `Z_NORTH_FLAP` (`T6`, `cold_draught`). Notice this preserves `table_id`s, capacities, and Phase 1–5 guest behavior identically while immediately enabling single-wing `HEATER_FAILURE` demos on `Z_HEATER_2`.

### B. Guest Comfort Requirements & Hard Companion Groups **[REQUIRES MODIFICATION]**
- `ComfortRequirement` (`Enum`) **[NEW]**: `"REQUIRES_WARM"`, `"COLD_SENSITIVE"`, `"PREFERS_SHELTERED"`, `"STANDARD"`.
- `Guest` (`domain.py`, `GuestPreferenceUpdate`, `csv_guests.py`) **[MODIFIED]**:
  - `comfort_requirement: ComfortRequirement = ComfortRequirement.STANDARD` (**never auto-inferred from `elderly`**; `elderly=True` with `STANDARD` preserves soft-only legacy weighting).
  - `companion_group_id: Optional[str] = None` (dedicated hard co-location group for designated companions/carers, kept strictly separate from soft `family_group_id` so ordinary family members are **never** automatically treated as hard companions).
  - **Companion Group Validation (`validate_cross_references`, `apply_rsvp_changes`, `run_preflight_checks`, `validator.py`):**
    - *Non-empty identifier:* Trimmed non-empty string when provided (`None` otherwise).
    - *Missing members:* Every active `companion_group_id` must contain **at least 2 active members**; singleton groups (e.g., typo or RSVP cancellation removing a carer while leaving one member tagged) raise `ValueError` (HTTP `422`) unless cleared explicitly via `update_guests`.
    - *Incompatible members:* Two members sharing `companion_group_id` cannot reference each other in `incompatible_guest_ids` (`422` validation error).
    - *Conflicting pins:* Two members sharing `companion_group_id` cannot carry conflicting `pinned_table_id` values (`422` validation error).
    - *Capacity, wheelchair limits & zero-eligible-table check:* Preflight (`run_preflight_checks`) verifies that for every companion group $C$, **at least one non-`UNAVAILABLE` table $t$** exists where $\text{capacity}(t) \ge |C|$, all wheelchair needs in $C$ fit within $t.\text{effective\_max\_wheelchairs}$ (and $t.\text{wheelchair\_accessible} = \text{True}$ if any member requires a wheelchair), and any active table pin on $C$ points to such an eligible table; otherwise fails deterministically with explicit group feasibility diagnostics.

### C. Incident Proposal, Diagnostics & Movement Extensions **[REQUIRES NEW IMPLEMENTATION / MODIFICATION]**
- `PinOverrideRecord` **[NEW]**: `guest_id`, `guest_name`, `pinned_table_id`, `assigned_table_id`, `reason_code`, `explanation`.
- `UnprotectedGuestRecord` & `ColdWaveShortageDiagnostics` **[NEW]**: See Section 7 for exact fields (`min_additional_suitable_seats`, `seats_proven_optimal`, `min_additional_accessible_warm_slots`, `wheelchair_slots_proven_optimal`, `blocking_constraints`, `summary_message`).
- `GuestMovementRecord` (`domain.py`) **[MODIFIED]**: Add backward-compatible fields `reason_code: Optional[str] = None`, `displaced_by_guest_ids: List[str] = Field(default_factory=list)`, `protection_status: Optional[Literal["PROTECTED", "DEGRADED_FALLBACK", "UNPROTECTED", "STANDARD"]] = None`.
- `ColdWaveProposal` & `StoredSeatingPlan` **[NEW / MODIFIED]**:
  - `StoredSeatingPlan` gains `revision: int = Field(default=1, ge=1)` and `pending_cold_wave_proposal: Optional[ColdWaveProposal] = None`.
  - `ColdWaveProposal` stores: `proposal_id`, `base_version`, `base_revision`, `incident_zone_id`, `requested_state`, `proposed_zones: List[VenueZone]`, `affected_guest_ids`, `proposed_assignments`, `proposed_table_summaries`, `validation_report`, `movement_report`, `shortage_diagnostics`, `overridden_pins`, `solver_status`, `stage_statuses: Dict[str, str]`, `is_optimal_proven: bool`, `solve_duration_ms`, `diagnostics`, `created_at`.

---

## 5. Precise Zone-State Eligibility Rules

Eligibility is evaluated per `(guest, table, venue_zone)` combining **table static thermal tier** (`WARM_BASE`, `SHELTERED_BASE`, `EXPOSED_BASE` from `table.zone`, `table.has_heating_shelter`, `table.draught_exposed`) and **physical zone operational state** (`venue.get_table_zone(table).operational_state`):
- `WARM_BASE`: `not table.draught_exposed and (table.has_heating_shelter or table.zone in (ZoneType.WARM_HEATED, ZoneType.VIP_STAGE))`
- `SHELTERED_BASE`: `not table.draught_exposed and table.zone != ZoneType.COLD_DRAUGHT and not WARM_BASE`
- `EXPOSED_BASE`: `table.draught_exposed or table.zone == ZoneType.COLD_DRAUGHT`

### Resolved Eligibility & Protection Matrix

| Physical Zone State & Table Static Tier | `REQUIRES_WARM` | `COLD_SENSITIVE` | `PREFERS_SHELTERED` | `STANDARD` |
|---|---|---|---|---|
| **`NORMAL` + `WARM_BASE`** | **Protected** (`unprotected=0`) | **Protected** (`unprotected=0`) | **Allowed** (`unmet_shelter=0`) | **Allowed** |
| **`NORMAL` + `SHELTERED_BASE`** | **Unprotected Fallback** (`unprotected=1`) | **Unprotected Fallback** (`unprotected=1`) | **Allowed** (`unmet_shelter=0`) | **Allowed** |
| **`NORMAL` + `EXPOSED_BASE`** | **Unprotected Fallback** (`unprotected=1`, exposed penalty in Stage 4) | **Unprotected Fallback** (`unprotected=1`, exposed penalty in Stage 4) | **Allowed with Stage 4 penalty** | **Allowed** |
| **`REDUCED_HEATING` + `WARM_BASE`** | **Unprotected Fallback** (`unprotected=1`; mandatory full heat unmet) | **Degraded-Protected** (`unprotected=0`, degraded-heat penalty in Stage 4) | **Allowed with Stage 4 mild penalty** | **Allowed** |
| **`REDUCED_HEATING` + `SHELTERED_BASE`/`EXPOSED_BASE`** | **Unprotected Fallback** (`unprotected=1`) | **Unprotected Fallback** (`unprotected=1`) | Allowed (`Stage 4` penalty per base tier) | **Allowed** |
| **`HEATER_FAILURE` + non-`EXPOSED_BASE`** | **Unprotected Fallback** (`unprotected=1`) | **Unprotected Fallback** (`unprotected=1`) | **Allowed with Stage 4 penalty** | **Allowed** |
| **`HEATER_FAILURE` + `EXPOSED_BASE`** | **Unprotected Fallback** (`unprotected=1`, heavy Stage 4 penalty) | **Unprotected Fallback** (`unprotected=1`, heavy Stage 4 penalty) | **Allowed with Stage 4 heavy penalty** | **Allowed** |
| **`UNAVAILABLE` (any table)** | **Hard Forbidden** (`x[g,t]` omitted) | **Hard Forbidden** (`x[g,t]` omitted) | **Hard Forbidden** (`x[g,t]` omitted) | **Hard Forbidden** (`x[g,t]` omitted) |

Operational states can only **degrade** thermal suitability, never upgrade an `EXPOSED_BASE` or unheated table into heated protection.

---

## 6. Four-Stage Lexicographic Optimization Design `[REQUIRES NEW IMPLEMENTATION]`

Shared hard-constraint builders (`_add_hard_constraints`) should be extracted in `backend/app/optimizer/cpsat_solver.py` **[REQUIRES MODIFICATION]** so ordinary `solve_seating()` and Phase 2 `reoptimize_seating()` remain untouched while incident solving enforces this exact **4-stage lexicographic priority order**:

1. **Priority 1 — Minimize unprotected guests (`REQUIRES_WARM` prioritized on ties).**
2. **Priority 2 — Minimize necessary pin overrides.**
3. **Priority 3 — Minimize weighted guest movement.**
4. **Priority 4 — Optimize remaining comfort preferences.**

### Decision & Auxiliary Variables (`solve_cold_wave_incident`)
- Hard variable domain pruning: create `x[(g, t)]` iff `venue.get_table_zone(t).operational_state != UNAVAILABLE` and `(not g.wheelchair_required or t.wheelchair_accessible)` and `(allow_pin_override or g.preferences.pinned_table_id is None or t.table_id == g.preferences.pinned_table_id)`.
- Hard constraints preserved identically across all 4 stages: `exactly_one` per active guest, `<= tbl.capacity`, `<= tbl.effective_max_wheelchairs`, `xu + xv <= 1` for incompatible pairs, `UNAVAILABLE` exclusion (enforced by pruning), and hard companion co-location (`x[(m_i, tid)] == x[(m_0, tid)]` for every member $m_i$ in each `companion_group_id` and every table `tid`, forcing `x[(m_0, tid)] == 0` if `tid` is invalid for any member $m_i$).
- Auxiliary booleans:
  - `unprotected_g == sum(x[(g, tid)] for tid in unprotected_tables(g))` for every guest with `comfort_requirement in (REQUIRES_WARM, COLD_SENSITIVE)`.
  - `pin_overridden_g = 1 - x[(g, T_pin)]` if `(g, T_pin)` in `x`, else `1` (when `T_pin`'s zone is `UNAVAILABLE` or `allow_pin_override=True` with accessible mismatch; pins still stay in `x` unless `UNAVAILABLE` or `wheelchair_required` conflict).
  - `moved_g = 1 - x[(g, prev_tid)]` if `(g, prev_tid)` in `x`, else `1` (`prev_tid` `UNAVAILABLE` or newly incompatible/inaccessible).

### Exact Mathematical Expressions, Locking Constraints & Four-Stage Safeguards

**Critical Progression Safeguard:** Proceed from Stage $k$ to Stage $k+1$ **only when Stage $k$ has proven `cp_model.OPTIMAL`**. Never lock a suboptimal `FEASIBLE` bound into downstream stages, never overwrite the active seating plan on infeasibility/invalidity/timeout, and report `OPTIMAL` (`is_optimal_proven=True`) **only when all four stages return `cp_model.OPTIMAL`**.

Let $N_{\text{bound}} = |\text{active\_guests}| + 1$.

1. **Stage 1 — Priority 1 (Unprotected Guests):**
   $$\text{minimize } \text{obj}_1 = N_{\text{bound}} \cdot \sum_{g \in P} \text{unprotected}_g \;+\; \sum_{g \in P_{\text{req}}} \text{unprotected}_g$$
   where $P = \{g : \text{REQUIRES\_WARM or COLD\_SENSITIVE}\}$ and $P_{\text{req}} = \{g : \text{REQUIRES\_WARM}\}$. Because $\sum_{g \in P_{\text{req}}} \text{unprotected}_g < N_{\text{bound}}$, minimizing $\text{obj}_1$ guarantees strict minimum total unprotected count first and breaks exact ties strictly in favor of protecting `REQUIRES_WARM`.
   - **If `INFEASIBLE`:** Abort immediately, return `INFEASIBLE` (active plan untouched).
   - **If `UNKNOWN` (timeout before feasible solution):** Abort immediately, return `SOLVER_TIMEOUT_OR_UNKNOWN` (active plan untouched).
   - **If `FEASIBLE` (time budget hit after finding valid plan, optimality unproven):** Preserve `stage1_map`, **stop progression immediately (skip Stages 2–4)**, return `solver_status="FEASIBLE"`, `is_optimal_proven=False`, logging that global lexicographic optimality is unproven (`Stage1=FEASIBLE`).
   - **Only if `OPTIMAL` (`best_obj1 = int(round(solver1.objective_value))`):** Export hard lock and advance to Stage 2:
     $$\text{model.add}(\text{obj}_1 \le \text{best\_obj}_1)$$

2. **Stage 2 — Priority 2 (Necessary Pin Overrides):**
   - **Pin Safety Rule:** *A pin is never silently overridden.* If Stage 2 proves `best_obj2 == 0`, zero pins break. A pin is broken (`pin_overridden_g == 1`) ONLY if `T_pin` is `UNAVAILABLE` or Stage 2 proves breaking it is strictly necessary to satisfy physical feasibility or Stage 1's optimal protection bound. Every overridden pin is emitted in `ColdWaveProposal.overridden_pins` and requires explicit organizer approval.
   - Objective (subject to proven Stage 1 lock $\text{obj}_1 \le \text{best\_obj}_1$):
     $$\text{minimize } \text{obj}_2 = \sum_{g \in \text{Pinned}} \text{pin\_overridden}_g$$
   - Warm-start from `stage1_map`.
   - **If `UNKNOWN` (or unexpected `INFEASIBLE`):** Return Stage 1's valid witness (`stage1_map`), `solver_status="FEASIBLE"`, `is_optimal_proven=False`, logging `Stage1=OPTIMAL, Stage2=UNKNOWN` (never overwrite active plan).
   - **If `FEASIBLE`:** Preserve `stage2_map`, **stop progression immediately (skip Stages 3–4)**, return `solver_status="FEASIBLE"`, `is_optimal_proven=False` (global lexicographic optimality unproven).
   - **Only if `OPTIMAL` (`best_obj2`):** Export hard lock and advance to Stage 3:
     $$\text{model.add}(\text{obj}_2 \le \text{best\_obj}_2)$$

3. **Stage 3 — Priority 3 (Weighted Guest Movement):**
   - Objective (subject to proven Stage 1 & Stage 2 locks $\text{obj}_1 \le \text{best\_obj}_1$ and $\text{obj}_2 \le \text{best\_obj}_2$):
     $$\text{minimize } \text{obj}_3 = \sum_{g \in \text{Continuing}} w_{\text{move}}(g) \cdot \text{moved}_g$$
     where $w_{\text{move}}$ uses documented weights (`move_weight_vip=30`, `move_weight_comfort_protected=20`, `move_weight_elderly=15`, `move_weight_standard=10`). Note that `w_move` intentionally expresses tiered movement disruption costs within Stage 3 while strictly subordinate to Stages 1 and 2, and strictly above Stage 4 comfort preferences.
   - Warm-start from `stage2_map`.
   - **If `UNKNOWN`:** Return Stage 2's valid witness (`stage2_map`), `solver_status="FEASIBLE"`, `is_optimal_proven=False`, logging `Stage3=UNKNOWN`.
   - **If `FEASIBLE`:** Preserve `stage3_map`, **stop progression immediately (skip Stage 4)**, return `solver_status="FEASIBLE"`, `is_optimal_proven=False` (global lexicographic optimality unproven).
   - **Only if `OPTIMAL` (`best_obj3`):** Export hard lock and advance to Stage 4:
     $$\text{model.add}(\text{obj}_3 \le \text{best\_obj}_3)$$

4. **Stage 4 — Priority 4 (Optional Comfort Preferences):**
   - Objective (subject to proven locks $\text{obj}_1 \le \text{best\_obj}_1$, $\text{obj}_2 \le \text{best\_obj}_2$, $\text{obj}_3 \le \text{best\_obj}_3$):
     $$\text{maximize } \text{obj}_4 = \sum_{\text{soft comfort terms}} w_{\text{soft}} \cdot x[(g, t)] + \text{family\_cohesion\_terms}$$
   - Warm-start from `stage3_map`.
   - **If `UNKNOWN`:** Return Stage 3's valid witness (`stage3_map`), `solver_status="FEASIBLE"`, `is_optimal_proven=False`, logging `Stage4=UNKNOWN`.
   - **If `FEASIBLE`:** Preserve `stage4_map`, return `solver_status="FEASIBLE"`, `is_optimal_proven=False`.
   - **Only if `OPTIMAL`:** All 4 stages proved optimal -> return `stage4_map`, `solver_status="OPTIMAL"`, `is_optimal_proven=True`.
   - **Weighted-Preference Note:** Within Stage 4, all optional comfort weights (`elderly_warm_sheltered`, `family_cohesion`, `COLD_SENSITIVE` degraded-heat penalty `-60`, `PREFERS_SHELTERED` penalties `-15`/`-30`, unprotected exposed fallback penalty `-50`) are combined in **one weighted linear objective**. Stage 4 biases preference satisfaction via integer weights rather than proving strict intra-Stage-4 priority guarantees, and never increases movement cost (`obj3`) under Priority 3's lock.

### Overall Solver Status & Active-Plan Safeguards
- Budget split: e.g. `30% / 20% / 30% / 20%` (`>= 0.15s` floor per stage).
- **`OPTIMAL` (`is_optimal_proven = True`):** Strictly reserved for runs where Stages 1, 2, 3, **and** 4 all return `cp_model.OPTIMAL`.
- **`FEASIBLE` (`is_optimal_proven = False`):** Returned whenever Stage 1 succeeds and any stage terminates `FEASIBLE` or falls back to the preceding `OPTIMAL` witness on a later stage's `UNKNOWN`.
- **`INFEASIBLE` / `SOLVER_TIMEOUT_OR_UNKNOWN` / Validator Rejection:** Never overwrites the active seating plan (`previous_plan_preserved = True`).

---

## 7. Shortage-Diagnostic Algorithm `[REQUIRES NEW IMPLEMENTATION]`

When Stage 1 reports `unprotected_count = U > 0`, naive counting (`need U seats`) fails in **both** directions:
- **Why Fewer Than `U` Extra Seats (`K* < U`) Can Suffice:** Suppose two `REQUIRES_WARM` companions `{A, B}` sharing a `companion_group_id` sit unprotected outside warm zones (`U = 2`) only because surviving warm table `T_warm_1` (`cap=2`) has `1` unoccupied seat and `1` incompatible or non-companion guest `S`, and `T_warm_2` cannot break apart an existing companion/pin lock without `1` spill seat. Adding **1** extra suitable warm seat (making `1` unused existing warm seat + `1` extra warm seat usable together, or relocating `S` so `{A, B}` fit into `T_warm_1`) can protect **both** `A` and `B` (`U = 2`) using only `K* = 1 < U` additional warm seats!
- **Why More Than `U` Extra Seats (`K* > U`) Can Be Needed:** Suppose `U = 2` unprotected guests include a guest with a `STANDARD` companion (`+1` companion seat) or incompatible guests forcing an extra table split alongside wheelchair limits.

Therefore, **both diagnostic binary searches MUST use lower bound `0`** (never `U`), and **additional warm seats (`K*`) and additional wheelchair-accessible warm slots (`W*`) MUST be solved separately**:

### Diagnostic Algorithm (`diagnose_protection_shortage`)
Let $N_{\max} = |\text{active\_guests}|$ and $P_{\text{wc}} = |\{g \in \text{active\_guests} : g.\text{wheelchair\_required and } g \in P\}|$. Construct a virtual pool of $R = \min(N_{\max}, \max(2, |P|))$ `NORMAL` `WARM_HEATED` tables $V_1, \dots, V_R$ (`capacity = N_max`, `wheelchair_accessible = True`, `max_wheelchairs = N_max`) so incompatible protected guests are never artificially forced onto one virtual table. Both searches enforce **every hard constraint** (physical table capacities, existing table wheelchair limits, companion pairing, incompatibilities, `UNAVAILABLE` exclusions, and Stage 2 pin policy `obj2 <= best_obj2` unless testing total ceiling) while requiring **zero unprotected guests (`obj1 == 0`)**:

1. **Search A — Minimum Additional Suitable Warm Seats (`min_additional_suitable_seats`, `K*` in `[0, N_max]`):**
   - Virtual constraint on each probe `mid`: $\sum_{g, r} x[(g, V_r)] \le \text{mid}$ (with virtual wheelchair occupancy unconstrained up to `mid`).
   - Run feasibility probe (`obj1 == 0`, `virtual_seats <= N_max`) first:
     - If `INFEASIBLE` at `N_max`, record `blocking_constraints` (e.g., strict pin lock or non-warm accessibility conflict), set `min_additional_suitable_seats = None`, `seats_proven_optimal = True`, and skip binary search.
   - Binary search `lo = 0, hi = N_max` for smallest `K*` achieving `obj1 == 0`.
   - **`seats_proven_optimal`:** `True` **iff** `probe(K*)` succeeded with `obj1 == 0` **and** (`K* == 0` or `probe(K* - 1)` returned `cp_model.INFEASIBLE`). If any boundary probe returned `UNKNOWN` (timeout), set `seats_proven_optimal = False` and label `K*` as an upper-bound estimate.

2. **Search B — Minimum Additional Wheelchair-Accessible Warm Slots (`min_additional_accessible_warm_slots`, `W*` in `[0, P_wc]`):**
   - Why separate? Counting wheelchair users seated in a single `K*` witness from Search A does **not** prove the minimum wheelchair slot deficit (a symmetric `K*` solution could have swapped a non-wheelchair guest out of an existing accessible warm table instead of needing a new wheelchair slot, or vice versa).
   - Binary search `lo = 0, hi = P_wc`: allow generous non-wheelchair virtual warm seats (`<= N_max`) while constraining $\sum_{g \in \text{wc}, r} x[(g, V_r)] \le \text{mid\_w}$ and requiring `obj1 == 0`.
   - **`wheelchair_slots_proven_optimal`:** `True` **iff** `probe_w(W*)` succeeded with `obj1 == 0` **and** (`W* == 0` or `probe_w(W* - 1)` returned `cp_model.INFEASIBLE`). Otherwise `False` (reported as estimate).

3. **Structured Output (`ColdWaveShortageDiagnostics`):** Reports `unprotected_count`, `requires_warm_unprotected_count`, `cold_sensitive_unprotected_count`, `unprotected_guests`, `min_additional_suitable_seats`, `seats_proven_optimal`, `min_additional_accessible_warm_slots`, `wheelchair_slots_proven_optimal`, `blocking_constraints`, `diagnostic_solver_status`, and human-readable `summary_message` (explicitly distinguishing proven minimums vs. solver-timeout upper estimates).

---

## 8. Movement Explanation Architecture `[REQUIRES MODIFICATION]`

Extend `GuestMovementRecord` (`domain.py`) with `reason_code`, `displaced_by_guest_ids`, and `protection_status`, generated deterministically (zero LLM) in `app/services/movement.py`:

### Exact Attribution Rules & Causality Guardrails
For each active guest `g`:
- **Stayed (`new_tid == prev_tid`), but newly unprotected:** Emit `UNPROTECTED_CAPACITY_SHORTAGE` (surfaces unresolved shortage directly in the report).
- **Moved (`prev_tid != new_tid`):** Evaluate in strict priority order:
  1. `PIN_OVERRIDE`: `g.preferences.pinned_table_id == prev_tid` and `new_tid != prev_tid` (specify `prev_tid` zone `UNAVAILABLE` vs. priority protection override).
  2. `ZONE_INCIDENT`: `prev_zone.operational_state != NORMAL` and leaving `prev_tid` evacuates `UNAVAILABLE` or resolves thermal degradation/failure for `g`.
  3. `PROTECTION_PRIORITY`: `g.comfort_requirement in (REQUIRES_WARM, COLD_SENSITIVE)` and `new_tbl` satisfies protection while `prev_tbl` did not.
  4. `COMPANION_GROUP_PRESERVATION`: `g.companion_group_id` is set and another member of the same `companion_group_id` moved due to `ZONE_INCIDENT`, `PROTECTION_PRIORITY`, `ACCESSIBILITY_REQUIREMENT`, or `PIN_OVERRIDE`, with `g` moving to `new_tid` to keep the designated companion group together.
  5. **`SEAT_FREED_FOR_PROTECTED_GUEST` (Strict Before/After Occupancy & Constraint Evidence Required):**
     Do **not** infer causal displacement merely because an incoming guest appeared at `prev_tid`. Emit `SEAT_FREED_FOR_PROTECTED_GUEST` **only when all 3 proof checks hold**:
     - *(i) No direct self-trigger on `g`*: `g` was already hard-valid and (if protected) already protected at `prev_tid` under `proposal.proposed_zones`.
     - *(ii) Protected newcomer actually entered `prev_tid`*: There exists a non-empty subset `S_in` of guests assigned to `prev_tid` in the **after** plan whose `previous_table_id != prev_tid` and whose own move reason is `ZONE_INCIDENT`, `PROTECTION_PRIORITY`, `ACCESSIBILITY_REQUIREMENT`, or `COMPANION_GROUP_PRESERVATION` of a protected guest.
     - *(iii) Provable Capacity or Wheelchair-Slot Blocking Counterfactual*: Holding **after** seating fixed at `prev_tid`, keeping `g` at `prev_tid` is **physically impossible** under hard table bounds:
       - Either **seat capacity blocked**: `after_occupancy(prev_tid) == prev_tbl.capacity` AND `before_occupancy(prev_tid) >= after_occupancy(prev_tid) - len(S_in)` (so seating `S_in` plus `g` exceeds `prev_tbl.capacity`),
       - Or **wheelchair slot blocked**: `g.wheelchair_required == True`, `prev_tbl.wheelchair_accessible == True`, `after_wc_count(prev_tid) == prev_tbl.effective_max_wheelchairs(default_wc)`, AND `S_in` contains an incoming wheelchair guest (so adding `g`'s wheelchair exceeds `max_wheelchairs`).
     - Record `displaced_by_guest_ids = sorted(p.guest_id for p in S_in)` (or wheelchair subset of `S_in` for wheelchair blocking). If `prev_tid` still has spare seat/wheelchair capacity after incoming moves (meaning `g` could physically have stayed at `prev_tid` alongside `S_in`), **NEVER** claim `SEAT_FREED_FOR_PROTECTED_GUEST`—proceed to checks 6–8!
  6. `ACCESSIBILITY_REQUIREMENT`: `g.wheelchair_required` and `prev_tbl` lost accessibility / capacity mismatch forced move.
  7. `CAPACITY_CONSTRAINT`: Non-incident capacity saturation (`after_occupancy(prev_tid) == prev_tbl.capacity` with non-protected incoming/pinned arrival).
  8. **Neutral Fallback (`optimization_tradeoff`):** Used whenever causal displacement cannot be proved deterministically (e.g., multi-table cyclic swap chains or Stage 4 comfort reshuffles).

---

## 9. Approval & Revision-Based Concurrency Workflow `[REQUIRES MODIFICATION]`

### Dual Counter Contract (`version` vs. `revision`)
- **`version: int` (`>= 1`):** Semantic active seating version. Increments (`N -> N + 1`) **only** when an active seating arrangement is created or updated (`create_stored_plan`, `reoptimize_stored_plan`, `approve_cold_wave`).
- **`revision: int` (`>= 1`):** Monotonic storage mutation counter. Increments (`R -> R + 1`) on **every** persisted mutation (`create_stored_plan`, `stage_rsvp_changes`, `reoptimize_stored_plan`, `propose_cold_wave`, `approve_cold_wave`, `reject_cold_wave`).

```text
Active Plan State: { version = N, revision = R, assignments, venue.zones, pending_rsvp_changes, pending_cold_wave_proposal }

1. Propose Incident / Heating Restore:
   POST /api/v1/seating/plans/{plan_id}/cold-wave/propose
   { zone_id, operational_state, expected_revision: R, allow_pin_override: true, replace_existing: false }
   - Reject 409 Conflict if pending_cold_wave_proposal exists and replace_existing=false (concurrent proposals cannot silently overwrite each other!).
   - Reject 409 Conflict if current.revision != expected_revision.
   - Run 4-stage CP-SAT + independent validator + shortage diagnostics + movement explanations.
   - If INFEASIBLE or SOLVER_TIMEOUT_OR_UNKNOWN: return failure result, ZERO write (`version=N, revision=R` preserved intact).
   - If hard-valid: save pending_cold_wave_proposal (`proposal_id`, `base_version=N`, `base_revision=R`), keep `version = N`, increment `revision = R + 1` using conditional check `(expected_version=N, expected_revision=R)`. Active assignments & venue.zones remain untouched!

2. Staging RSVP Changes (`stage_rsvp_changes`):
   - MUST return **HTTP `409 Conflict`** (`OptimisticConcurrencyError`) whenever `current.pending_cold_wave_proposal is not None`.
   - Never automatically clear, replace, or silently bypass a pending Cold Wave proposal when RSVP changes are submitted; the organizer must explicitly `/cold-wave/approve` or `/cold-wave/reject` the proposal first.
   - **Reason:** Preserves proposal validity (the pending proposal diff, shortage counts, and movement rationales remain true for the exact guest roster snapshot), prevents silent concurrent races, and guarantees an auditable organizer decision before roster mutations alter `active_guests`.
   - When no Cold Wave proposal is pending, participates in revision locking (`expected_revision` checked on write, increments `revision = current.revision + 1`, keeps `version` unchanged).

3. Reject Proposal:
   POST /api/v1/seating/plans/{plan_id}/cold-wave/reject
   { proposal_id, expected_version: N, expected_revision: R+1 }
   - Verifies proposal_id, version, and revision match; clears pending_cold_wave_proposal; keeps `version = N`; increments `revision = R + 2`.

4. Approve Proposal:
   POST /api/v1/seating/plans/{plan_id}/cold-wave/approve
   { proposal_id, expected_version: N, expected_revision: R+1 }
   - Verifies `current.pending_cold_wave_proposal.proposal_id == proposal_id`, `current.version == expected_version`, `current.revision == expected_revision`.
   - Promotes `proposed_assignments`, `proposed_zones` -> `venue.zones`, clears `pending_cold_wave_proposal`.
   - Increments BOTH `version = N + 1` AND `revision = R + 2`.
   - Simultaneous organizer B sending `{ proposal_id, expected_version: N, expected_revision: R+1 }` fails conditional lock -> HTTP `409 Conflict`!
```

### In-Memory & DynamoDB Implementation Requirements
- **`SeatingPlanStore.save_plan(plan, expected_version=None, expected_revision=None)` (`storage/base.py`):** Extend signature with optional `expected_revision: Optional[int] = None` (keeping `expected_version` for compatibility).
- **`InMemoryPlanStore`:** Check `existing.version == expected_version` and, when `expected_revision is not None` (always passed by Cold Wave + updated RSVP paths), check `existing.revision == expected_revision`, raising `OptimisticConcurrencyError` on mismatch.
- **`DynamoDBPlanStore` (`storage/dynamodb_store.py`):** Add top-level `"revision": {"N": str(plan.revision)}` to `_serialize_plan()`. For updates when `expected_revision is not None`, use:
  `ConditionExpression = "attribute_exists(plan_id) AND #ver = :expected_version AND #rev = :expected_revision"`
  with `ExpressionAttributeNames = {"#ver": "version", "#rev": "revision"}`. Legacy callers omitting `expected_revision` retain `#ver = :expected_version`, while all Cold Wave and updated RSVP endpoints supply both!
- **Heating Restoration Invariant:** Restoring heating calls `/cold-wave/propose` with `{ zone_id, operational_state: "NORMAL", expected_revision }` to generate a new proposal starting from current active seats—never automatically moving guests back without explicit `/approve`.

---

## 10. API & Frontend Change Plan

### A. Minimal Backend API Endpoints (`api_schemas.py` & `routes.py`) **[REQUIRES NEW / MODIFIED]**
Reuse existing `/api/v1/seating/plans/{plan_id}` prefix:
1. `POST /api/v1/seating/plans/{plan_id}/cold-wave/propose` (`ColdWaveProposeRequest` -> `ColdWaveProposalResponse`)
2. `GET /api/v1/seating/plans/{plan_id}/cold-wave/proposal` (`ColdWaveProposal`)
3. `POST /api/v1/seating/plans/{plan_id}/cold-wave/approve` (`ColdWaveDecisionRequest { proposal_id, expected_version, expected_revision }` -> `StoredSeatingPlan` or `409 Conflict`)
4. `POST /api/v1/seating/plans/{plan_id}/cold-wave/reject` (`ColdWaveDecisionRequest { proposal_id, expected_version, expected_revision }` -> `StoredSeatingPlan` or `409 Conflict`)

Update `stage_rsvp_changes` & `RsvpStageResponse` (`api_schemas.py`) to expose `current_revision` and optionally accept `expected_revision` so frontend RSVP staging also honors revision checks cleanly.

### B. Minimal Frontend Extension (`frontend/src/`) **[REQUIRES MODIFICATION]**
Preserve the existing 7-page SaaS structure without redesigning the dashboard:
1. **`src/types/api.ts` & `src/api/client.ts`:** Add `VenueZone`, `ZoneOperationalState`, `ComfortRequirement`, `companion_group_id`, `revision`, `ColdWaveProposal`, and the 4 `coldWave*` client methods.
2. **`GuestManagementPage.tsx`:** Add `Comfort Requirement` select (`STANDARD` default, never auto-checked by `elderly`) and `Companion Group ID` input (explicit hard carer/companion grouping separate from `family_group_id`) to the existing Add/Edit Guest modal.
3. **`ZoneBadge.tsx`, `VenueConfigPage.tsx`, `SpatialSeatingGrid.tsx`:** Group/annotate tables by physical `VenueZone` (`zone.name` + `thermal_classification` + operational state pill `NORMAL`/`REDUCED_HEATING`/`HEATER_FAILURE`/`UNAVAILABLE`).
4. **Cold Wave Incident & Approval Panel (focused `"Cold Wave Mode"` navigation view in `Layout.tsx` + `SeatingContext.tsx`):**
   - Physical `VenueZone` selector + `ZoneOperationalState` selector (including `NORMAL` to propose heating restoration).
   - Proposal preview banner confirming active `version vN` (`revision R`) remains live and unmodified.
   - Shortage & pin-override callouts (`unprotected_count`, proven vs. estimated `min_additional_suitable_seats` & `min_additional_accessible_warm_slots`, `PIN_OVERRIDE` warnings).
   - Per-guest movement explanation table (`reason_code`, `displaced_by_guest_ids`, before -> after table).
   - Explicit **Approve & Apply Proposal** (`expected_version`, `expected_revision`) and **Reject Proposal** controls with `409 Conflict` reload prompt.

---

## 11. Test & Benchmark Matrix

### A. 15 Required New Backend Tests (`backend/tests/test_cold_wave.py`)

| # | Test Case | Exact Assertions |
|---|---|---|
| 1 | Enough suitable warm seats | Two physical `warm_heated` zones (`Z_HEATER_2`, `Z_HEATER_3`); `HEATER_FAILURE` on `Z_HEATER_2` shifts vulnerable guests to spare `Z_HEATER_3` seats -> `unprotected_count == 0`, hard constraints valid. |
| 2 | Insufficient warm seats | Protected demand exceeds surviving `NORMAL` warm capacity -> solver succeeds (not `INFEASIBLE`), exact `unprotected_count` equals minimum shortfall, `REQUIRES_WARM` protected before `COLD_SENSITIVE`. |
| 3 | Minimum additional capacity calculation | Tested both when `K* < U` (companion/swap unlock with `0 <= K* < U`) and `K* > U` (wheelchair + companion + incompatible pair), verifying separate `min_additional_suitable_seats` and `min_additional_accessible_warm_slots` with `proven_optimal == True`. |
| 4 | Wheelchair user needs warmth, warm tables lack slots | Accessible warm table full while non-accessible warm seats exist -> wheelchair guest remains at accessible table (`WHEELCHAIR_AT_INACCESSIBLE_TABLE` never violated; either non-wheelchair guest moves or wheelchair guest stays accessible/unprotected). |
| 5 | Pinned guest in failed zone / blocking warm seat | Strict Stage 2 proves `obj2 == 0` when solvable without unpinning; `PIN_OVERRIDE` fires in Stage 2 *only* when pin is in `UNAVAILABLE` zone or strictly required to reduce Stage 1 `unprotected_count` / preserve feasibility, and is surfaced in `overridden_pins`. |
| 6 | No vulnerable guests affected | Incident on physical zone holding only `STANDARD` guests (`REDUCED_HEATING` or `HEATER_FAILURE`) -> `existing_guests_moved == 0`. |
| 7 | Companion group moves with protected guest | `REQUIRES_WARM` guest A and `STANDARD` members `{B, C}` share `companion_group_id` (plus separate soft `family_group_id` guests who do NOT force moves) -> when A evacuates `HEATER_FAILURE`, `{B, C}` move with A to the exact same new table with `COMPANION_GROUP_PRESERVATION`; also verify singleton/incompat/pin-conflict/oversized companion groups fail validation (`422` / preflight `INFEASIBLE`). |
| 8 | Guest displaced to free suitable warm seat | Standard guest S at saturated warm table `T_warm` evicted so incoming relocated protected guest V fits -> S record carries `SEAT_FREED_FOR_PROTECTED_GUEST`, `displaced_by_guest_ids == [V]`; separate negative sub-case confirms spare-capacity swap uses `optimization_tradeoff` instead of false displacement blame. |
| 9 | Zone becomes `UNAVAILABLE` | Zero assignments in `UNAVAILABLE` `zone_id`; independent validator rejects manually placed guest in `UNAVAILABLE` zone as hard violation. |
| 10 | Heating restored (`NORMAL`) | Re-setting failed `zone_id` to `NORMAL` generates pending proposal only; active `version` and `assignments` stay untouched until `/approve`. |
| 11 | Simultaneous approval / stale revision rejected | Concurrent `/approve` calls with same `(expected_version, expected_revision)`, or `/approve` after RSVP staging bumped `revision` -> first succeeds, stale caller receives `OptimisticConcurrencyError` / HTTP `409 Conflict` in both `InMemoryPlanStore` and mocked `DynamoDBPlanStore`. |
| 12 | Insufficient physical seating capacity | Marking physical zones `UNAVAILABLE` reduces total remaining seats below active guest count -> returns `INFEASIBLE`, active plan & `revision` intact. |
| 13 | Solver timeout during incident reoptimization | Tiny `time_limit_seconds=0.001` forces Stage 1 `UNKNOWN` -> returns `SOLVER_TIMEOUT_OR_UNKNOWN`, active plan preserved; Stage `k` `FEASIBLE` stops cleanly before Stage `k+1` returning `FEASIBLE` (`is_optimal_proven == False`); Stage `k>1` `UNKNOWN` returns Stage `k-1`'s `OPTIMAL` witness (`FEASIBLE`, never `OPTIMAL`). |
| 14 | Failed proposal preserves original valid plan | Infeasible/timeout proposal writes nothing; `version`, `revision`, `assignments`, and `venue.zones` remain untouched. |
| 15 | Full regression suite | Existing 33 backend pytest tests + 6 frontend Vitest tests continue passing unmodified. |

### B. Benchmark Dataset Matrix (`backend/benchmarks/cold_wave_benchmark.py`)
Fixed `seed=2026`, evaluating **48**, **100**, **400**, and **800** guests across 3 incident scenarios per scale (each using multi-wing `VenueZone` configs where multiple physical zones share `WARM_HEATED`):
- **S1:** Single heated wing `HEATER_FAILURE`, alternate heated wing has spare seats (`0` unprotected target).
- **S2:** `HEATER_FAILURE` with wheelchair + `REQUIRES_WARM` + `companion_group_id` shortage (`>0` unprotected, exercises Search A & Search B from lower bound `0`).
- **S3:** Multi-zone cascade (`HEATER_FAILURE` + `UNAVAILABLE` wing with pinned guests).
- **Recorded Metrics:** Stage 1/2/3/4 solve durations, Search A & Search B durations and proof flags, overall `OPTIMAL`/`FEASIBLE`/timeout outcomes, `unprotected_count`, `K*`, `W*`, `overridden_pins` count, `existing_guests_moved`, and serialized `StoredSeatingPlan` JSON byte size vs. DynamoDB 400 KB limit.

---

## 12. Risks, Edge Cases & Regression Risks

| Risk / Edge Case | Impact | Mitigation Strategy |
|---|---|---|
| **DynamoDB 400 KB Single-Item Limit (~600–800 Guests)** | Storing `StoredSeatingPlan` + full `pending_cold_wave_proposal` in one DynamoDB `plan_json` attribute can exceed 400 KB at 800 guests (`ValidationException`). | Benchmark JSON byte sizes across 48–800 guests first; for production scale beyond ~400 guests, store heavy `ColdWaveProposal` payload in private S3 (`proposals/{plan_id}/{proposal_id}.json`) keeping only compact metadata + S3 key in DynamoDB (deferred to post-core scaling phase). |
| **RSVP Pending Changes vs. Pending Cold Wave Proposal** | Staging RSVP edits could invalidate an unreviewed Cold Wave proposal referencing old guests/revisions. | `stage_rsvp_changes()` deterministically rejects with **HTTP `409 Conflict`** whenever `pending_cold_wave_proposal` is present (never auto-clearing/replacing it), preserving proposal validity, concurrency safety, and an auditable organizer decision until `/cold-wave/approve` or `/cold-wave/reject` completes. |
| **4-Stage + Shortage Search Time Budget on 800 Guests** | Running 4 CP-SAT stages plus two binary searches could exceed `5.0s` default API timeout. | Split solve budget cleanly (`30%/20%/30%/20%`), keep `cp_model_probing_level=0`, `symmetry_level=1` for `>=150` guests, proceed between stages only on `OPTIMAL`, and run Search A & B under a dedicated configurable diagnostic timeout (`default 2.0s–3.0s`) reporting `proven_optimal=False` cleanly on timeout. |
| **Finalized Design Decisions** | Core architectural ambiguities resolved prior to Cold Wave Phase 1 implementation. | **1.** `stage_rsvp_changes()` returns HTTP `409 Conflict` while a Cold Wave proposal is pending (no auto-clear/overwrite). **2.** `companion_group_id` supports multi-member hard carer/companion groups distinct from soft `family_group_id`, validated for missing members (`<2`), incompatibilities, conflicting pins, capacities, wheelchair limits, and eligible table existence. |

---

## 13. Revised Delivery Order (Small Phases)

Prioritizing the exact core sequence requested, deferring optional *Heater Drill* mode and 800-guest DynamoDB-to-S3 proposal offload until the core end-to-end incident workflow works cleanly:

1. **Cold Wave Phase 1 — Physical Zones & Domain Models (`Low–Medium`):**
   - Add `ZoneOperationalState`, `VenueZone`, `Table.zone_id`, `Venue.zones` (with legacy fallback synthesis), `ComfortRequirement`, `Guest.companion_group_id`, `StoredSeatingPlan.revision`, and `sample_data/winter_sangeet_venue.json` migration (`Z_HEATER_2` / `Z_HEATER_3`).
   - Add companion group cross-reference & CSV parser validation + unit tests (`test_models.py` compatibility preserved).
2. **Cold Wave Phase 2 — Incident Optimizer & Independent Validator (`High`):**
   - Implement unified zone/table eligibility evaluator, 4-stage lexicographic `solve_cold_wave_incident()` (`Unprotected -> Pin Overrides -> Movement -> Comfort`, strict `OPTIMAL`-only progression & earlier-stage `UNKNOWN` fallback), hard `companion_group_id` co-location constraints, and independent `validate_cold_wave_proposal()`.
3. **Cold Wave Phase 3 — Proposal/Approval Workflow & Revision Concurrency (`Medium`):**
   - Extend `SeatingPlanStore` (`InMemoryPlanStore` + `DynamoDBPlanStore`) with `revision` conditional locking (`#ver = :expected_version AND #rev = :expected_revision`).
   - Implement `propose`, `approve`, `reject` service orchestration, `409 Conflict` lock in `stage_rsvp_changes` whenever a Cold Wave proposal is pending, failed-proposal preservation, and restore-heating proposal flow.
4. **Cold Wave Phase 4 — Shortage Diagnostics & Causal Movement Explanations (`Medium–High`):**
   - Implement Search A (`min_additional_suitable_seats`, `lo=0`) and Search B (`min_additional_accessible_warm_slots`, `lo=0`) with proof/estimate status flags.
   - Implement strict capacity/wheelchair-evidence-backed `SEAT_FREED_FOR_PROTECTED_GUEST` and all 8 movement reason codes; complete all 15 tests in `test_cold_wave.py` + `cold_wave_benchmark.py` (`48`, `100`, `400`, `800`).
5. **Cold Wave Phase 5 — Minimal Frontend & Complete Demonstration (`Medium`):**
   - Extend `types/api.ts`, `api/client.ts`, `SeatingContext.tsx`, `GuestManagementPage.tsx` (comfort + `companion_group_id` controls), `ZoneBadge.tsx` / `SpatialSeatingGrid.tsx`, and add the Cold Wave Incident, Shortage, Movement Diff & Approve/Reject workflow + Vitest coverage.
6. **Deferred Post-Core Enhancements (After Core Workflow Works):**
   - *Heater Drill* dry-run simulation mode (preview incident without persisting `pending_cold_wave_proposal`).
   - Large-scale (`600–800+` guest) DynamoDB-to-S3 proposal payload offload if benchmark JSON sizes approach `400 KB`.

---

## 14. Estimated Complexity & Phase Dependencies

```text
Phase 1 (VenueZone + Domain Models + Revision Field)
   ├──► Phase 2 (4-Stage Lexicographic CP-SAT + Independent Validator)
   │       └──► Phase 4 (Shortage Searches [0..N] + Causal Movement Explanations)
   └──► Phase 3 (Proposal/Approve/Reject + Version/Revision Conditional Concurrency) ◄── uses Phase 1–2
           └──► Phase 5 (Minimal Frontend Workflow + Complete E2E Demo) ◄── uses Phases 3–4
                    └──► Post-Core (Heater Drill & S3 Proposal Offload)
```

| Phase | Complexity | Primary Technical Risk |
|---|---|---|
| Phase 1 | Low–Medium | Preserving `extra="forbid"` backward compatibility & companion group validation |
| Phase 2 | **High** | Stage 1–4 lock tightness, conditional pin overrides, time allocation under tight deadlines |
| Phase 3 | Medium | Simultaneous `/approve` & `/rsvp` revision race safety across In-Memory & DynamoDB |
| Phase 4 | Medium–High | Virtual-table binary search speed (lower bound `0`) and exact displacement counterfactual checks |
| Phase 5 | Medium | Concise UI communicating `revision`/`version` conflicts (`409`), shortages, and approvals |

---

## Summary of the Safest Implementation Approach

1. **Physical Identity via `VenueZone`, Never `ZoneType`:** Model incidents on unique `VenueZone.zone_id` objects while preserving `ZoneType` as thermal classification, with zero-breakage zone synthesis for legacy payloads and two independent heated wings (`Z_HEATER_2`, `Z_HEATER_3`) in the migrated sample venue.
2. **Exact 4-Stage Lexicographic Guarantees (`Unprotected -> Pin Overrides -> Movement -> Comfort`):** Never rely on heuristic penalty multipliers (`500`) to protect pins or mix movement with optional Stage 4 comfort gains. Lock each proven/feasible objective before starting the next stage, keep `OPTIMAL` reserved strictly for 4/4 `OPTIMAL` solves, and measure shortage deficits via two separate binary searches starting from `0` (seats vs. wheelchair warm slots).
3. **Version + Revision Separation & Causal Honesty:** Keep `assignments` and `venue.zones` immutable on a separate active `version` while bumping storage `revision` on every staging/proposal/rejection/approval mutation under conditional locks, and emit `SEAT_FREED_FOR_PROTECTED_GUEST` only when counterfactual table occupancy or wheelchair limits prove capacity displacement.
