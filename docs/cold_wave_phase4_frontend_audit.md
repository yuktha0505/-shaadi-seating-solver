# Cold Wave Phase 4 — Frontend Integration Audit

**Repository:** `C:\Users\yukth\OneDrive\Documents\Desktop\idea\shaadi-seating-solver`\
**Audit Scope:** Read-only inspection of `frontend/src` and Cold Wave Phases 1–3 backend contracts (`backend/app`) to plan safe Phase 4 Cold Wave frontend integration.\
**Backend Baseline Verified:** `74 passed, 0 failed, 0 skipped` (Phases 1–3 backend tests + existing regression tests).\
**Application Code Changes During Audit:** None (`0` application, test, dependency, or configuration files created or modified; only this audit document was written).

---

## 1. Existing Frontend Architecture Inspection

### 1.1 Tech Stack & Directory Layout (`frontend/`)
From `frontend/package.json` and `frontend/src/`:
- **Framework & Build:** React `19.3.1`, TypeScript `~7.0.2`, Vite `8.4.3`, `@tailwindcss/vite` `^4.3.5`, `tailwindcss` `^4.3.5`.
- **Icons:** `lucide-react` `^1.94.0` (no extra UI, routing, or charting libraries installed).
- **Testing & Linting:** Vitest `^5.1.2`, `@testing-library/react` `^16.3.3`, `@testing-library/jest-dom` `^8.0.0`, `jsdom` `^29.1.1`, `oxlint` `^1.97.0`.

| File | Current Responsibility | Cold Wave Audit Finding |
|---|---|---|
| `src/App.tsx` | Switches page components by `activePage` from `SeatingContext` | No URL router library; adding `'cold-wave'` to `NavPage` fits cleanly. |
| `src/types/api.ts` | TypeScript interfaces mirroring backend API schemas | **Stale (pre-Cold Wave):** lacks `VenueZone`, `ZoneOperationalState`, `ComfortRequirement`, `Table.zone_id`, `Guest.companion_group_id`, `Guest.comfort_requirement`, `StoredSeatingPlan.revision`, `pending_cold_wave_proposal`, `ColdWaveProposal`, and Cold Wave request/response models. |
| `src/api/client.ts` | Typed `fetch` wrapper (`requestJson`, `ApiError` with `status`, `isNetworkError`, `isConflict`, `extractErrorMessage`) | Reusable pattern for all 4 Cold Wave endpoints; needs Cold Wave client methods + optional `expected_revision` propagation on RSVP staging/reoptimization. |
| `src/context/SeatingContext.tsx` | Global state (`plan`, `venue`, `draftGuests`, `busyAction`, `banner`, `localStorage` restore via `STORAGE_PLAN_KEY`) | Needs Cold Wave state/actions (`proposeColdWave`, `refreshPendingProposal`, `approveColdWave`, `rejectColdWave`) and 409 handling without ever mutating active `assignments` on proposal generation. |
| `src/components/Layout.tsx` | Desktop sidebar + mobile drawer, top bar (`plan_id (v{version})`), health widget, global `AppBanner` | Shows pending RSVP badge (`pendingCount`), needs clear **Pending Cold Wave Proposal** badge + global warning banner with direct navigation when a proposal awaits review. |
| `src/components/ZoneBadge.tsx` | Thermal badges (`ZoneBadge`), `ValidationStatusBadge`, `AccessibilityChip` | Reusable; extend with physical zone operational-state badges (`NORMAL`, `REDUCED_HEATING`, `HEATER_FAILURE`, `UNAVAILABLE`). |
| `src/components/SpatialSeatingGrid.tsx` | Groups tables by `ZoneType`, highlights capacity/wheelchair/RSVP changes, opens guest inspector | Groups only by thermal `ZoneType`; does not display physical `VenueZone` wings (`Z_HEATER_2` vs `Z_HEATER_3`), operational states, `UNAVAILABLE` lockout, or unprotected/overridden guests. |
| `src/pages/DashboardPage.tsx` | Metrics summary, quick actions, restore by ID, pending RSVP summary | Needs pending Cold Wave status card and quick action to launch/review Cold Wave Mode. |
| `src/pages/VenueConfigPage.tsx` | Displays venue metrics and per-table filterable grid + `/venues/validate` trigger | Currently hides `Venue.zones` (`VenueZone`) and `Table.zone_id`; should surface physical wings & live operational states cleanly. |
| `src/pages/GuestManagementPage.tsx` | Add/edit/cancel guests, CSV upload/import, stages RSVP edits on saved plans | Missing `comfort_requirement` and `companion_group_id` inputs; RSVP mutation actions will receive HTTP `409` while a Cold Wave proposal is pending unless guarded/surfaced clearly. |
| `src/pages/SeatingChartPage.tsx` | Wrapper around `SpatialSeatingGrid` | Can pass physical zone metadata + active plan zones cleanly. |
| `src/pages/OptimizationResultsPage.tsx` | Displays solver status, validation report, hard/soft violations, diagnostics | Reusable patterns for solver status & violation badges; Cold Wave proposal review needs its own dedicated review view so unapproved proposals are never confused with active results. |
| `src/pages/RsvpReoptimizationPage.tsx` | Demo `+10/-5` burst, before/after comparison, movement table | Needs explicit pending-proposal lock banner when `plan.pending_cold_wave_proposal !== null` (since backend rejects `/rsvp` and `/reoptimize` with HTTP `409`). |
| `src/pages/ExportPage.tsx` | CSV & JSON export via `/export` + `/exports/download` | Works with backend `r{revision}_` S3 keys; optionally display `r{item.revision}` alongside `v{item.version}` and keep existing labels compatible. |
| `src/__tests__/app.test.tsx` | Unit tests (`mergeRsvpChanges`, `computeBaselineComparison`, `ApiError`) + full mocked E2E `App` workflow | Existing suite relies on `SAMPLE_VENUE`/`SAMPLE_PLAN`; keep optional Cold Wave fields backward-compatible so existing assertions remain valid. |

### 1.2 Reusable Building Blocks vs. New Components
- **Reuse:**
  - `requestJson`, `ApiError`, `extractErrorMessage` in `src/api/client.ts` (already parses FastAPI 422 arrays, 409 conflicts, and network failures cleanly).
  - `SeatingContext` (`busyAction`, `banner`, `localStorage` restoration via `STORAGE_PLAN_KEY = 'shaadi_active_plan_id'`).
  - `Layout` top context bar & `AppBanner` notification system.
  - `ZoneBadge`, `ValidationStatusBadge`, `AccessibilityChip` styling tokens (`#FAF7F2`, `#6B1D2F`, `#B68D40`, `#241E1C`, `#E2D7C5`).
  - `SpatialSeatingGrid` table-card/inspector pattern (either parameterized for physical zone state badges & proposal comparison or wrapped beside the proposal review layout).
- **New Components Needed:**
  - `src/components/OperationalStateBadge.tsx` (or exported cleanly from `ZoneBadge.tsx`) for `ZoneOperationalState` (`NORMAL`, `REDUCED_HEATING`, `HEATER_FAILURE`, `UNAVAILABLE`) and `ComfortRequirement` chips.
  - `src/pages/ColdWavePage.tsx` containing focused sub-sections/components:
    - Physical Zone Overview & Incident Control Panel
    - Pending Proposal Review Banner & Guard
    - Before vs. Proposed Comparison Cards (`version`/`revision`, unprotected count, overrides, solver proof status `OPTIMAL` vs `FEASIBLE`)
    - Proposed Guest Movements & Override Reasons Table
    - Unprotected Guests Breakdown (`REQUIRES_WARM` vs `COLD_SENSITIVE`)
    - Explicit Approve / Reject Confirmation Controls

---

## 2. Verified Backend API Contracts (Exact Implementation Inspection)

All contracts below were verified directly against `backend/app/models/domain.py`, `backend/app/models/api_schemas.py`, `backend/app/api/routes.py`, `backend/app/services/seating_service.py`, and `backend/app/storage/`.

### 2.1 Updated Core Domain & Plan Types

#### `ZoneOperationalState` & `ComfortRequirement` & `VenueZone`
```ts
export type ZoneOperationalState =
  | 'NORMAL'
  | 'REDUCED_HEATING'
  | 'HEATER_FAILURE'
  | 'UNAVAILABLE'

export type ComfortRequirement =
  | 'REQUIRES_WARM'
  | 'COLD_SENSITIVE'
  | 'PREFERS_SHELTERED'
  | 'STANDARD'

export interface VenueZone {
  zone_id: string
  name: string
  thermal_classification: ZoneType
  operational_state: ZoneOperationalState // default 'NORMAL'
}
```
Verified from `backend/app/models/domain.py`:
- `Venue.zones: List[VenueZone]` (synthesized deterministically for legacy payloads, explicit on `/api/v1/demo/sample-event`: `Z_VIP_STAGE`, `Z_HEATER_2`, `Z_HEATER_3`, `Z_CENTRAL_HALL`, `Z_NORTH_FLAP`).
- `Table.zone_id: Optional[str] = None`.
- `Guest.companion_group_id: Optional[str] = None`, `Guest.comfort_requirement: ComfortRequirement = ComfortRequirement.STANDARD` (never inferred from `elderly`).
- `GuestPreferenceUpdate.companion_group_id?: string | null`, `GuestPreferenceUpdate.comfort_requirement?: ComfortRequirement`.

#### `PinOverrideRecord`, `UnprotectedGuestRecord`, `ColdWaveProposal`
Verified from `backend/app/models/domain.py`:
```ts
export interface PinOverrideRecord {
  guest_id: string
  guest_name: string
  pinned_table_id: string
  assigned_table_id: string
  reason: string
}

export interface UnprotectedGuestRecord {
  guest_id: string
  guest_name: string
  comfort_requirement: ComfortRequirement
  assigned_table_id: string
  assigned_zone_id: string
  thermal_classification: ZoneType
  zone_operational_state: ZoneOperationalState
}

export interface ColdWaveProposal {
  proposal_id: string
  plan_id: string
  base_version: number
  base_revision: number
  target_zone_id: string
  target_operational_state: ZoneOperationalState
  previous_zones: VenueZone[]
  proposed_zones: VenueZone[]
  allow_pin_override: boolean
  proposed_assignments: SeatingAssignment[]
  proposed_table_summaries: TableSummary[]
  proposed_validation_report: PlanValidationReport
  solver_status: string // e.g. 'OPTIMAL' | 'FEASIBLE'
  is_optimal_proven: boolean
  stage_statuses: Record<string, string> // e.g. { stage1: 'OPTIMAL', stage2: 'OPTIMAL', ... }
  unprotected_count: number
  requires_warm_unprotected_count: number
  cold_sensitive_unprotected_count: number
  pin_override_count: number
  weighted_movement_cost?: number | null
  comfort_objective_value?: number | null
  solve_duration_ms: number
  unprotected_guests: UnprotectedGuestRecord[]
  overridden_pins: PinOverrideRecord[]
  diagnostics: string[]
  created_at: string // ISO datetime
}
```

#### Updated Existing Plan/Response Fields
- `StoredSeatingPlan` (`domain.py`): adds `revision: number` (default `1`) and `pending_cold_wave_proposal?: ColdWaveProposal | null`.
- `RsvpStageResponse` (`api_schemas.py`): adds `current_revision: number` (default `1`).
- `ReoptimizePlanRequest` (`api_schemas.py`): adds optional `expected_revision?: number`.
- `ExportPlanResponse` (`api_schemas.py`): adds `revision: number` (default `1`); `s3_key` format is `exports/{safe_plan}/v{version}/r{revision}_{uuid}_seating.{csv|json}`.
- `POST /api/v1/seating/plans/{plan_id}/rsvp` (`routes.py`): accepts optional query parameter `?expected_revision={int}` (`ge=1`).

---

### 2.2 Cold Wave API Endpoints

#### 1) Generate Incident Proposal
- **Endpoint:** `POST /api/v1/seating/plans/{plan_id}/cold-wave/propose`
- **Request (`ColdWaveProposeRequest`, `extra="forbid"`):**
  ```ts
  export interface ColdWaveProposeRequest {
    zone_id: string // required, non-empty trimmed string
    operational_state: ZoneOperationalState // required
    expected_revision?: number // optional, integer >= 1
    allow_pin_override?: boolean // default true
    time_limit_seconds?: number // optional, 0.01 < x <= 60.0
    num_workers?: number // optional, 1 <= x <= 16
  }
  ```
- **Response (`200 OK`, `ColdWaveProposalResponse`):**
  ```ts
  export interface ColdWaveProposalResponse {
    plan_id: string
    proposal_created: boolean
    current_version: number
    current_revision: number
    solver_status: string
    validation_status: ValidationStatus
    is_optimal_proven: boolean
    stage_statuses: Record<string, string>
    proposal?: ColdWaveProposal | null
    diagnostics: string[]
  }
  ```
- **Exact Behavioral Rules:**
  - When optimizer finds a hard-valid witness (`proposal_created === true`): `proposal` is non-null, `current_version` stays `N`, `current_revision` increments `R -> R + 1`, and active `assignments`/`venue.zones` remain **unchanged**.
  - When optimizer returns `INFEASIBLE`, `UNKNOWN`/`MODEL_INVALID`, or fails independent validation (`proposal_created === false`): returns HTTP `200` with `proposal: null`, `diagnostics: [...]`, zero persistence writes (`current_revision` unchanged).
  - Never upgrades `FEASIBLE` (`is_optimal_proven === false`) to `OPTIMAL`.
- **Error Status Codes:**
  - `404`: Plan `{plan_id}` not found (`PlanNotFoundError`).
  - `409`: A Cold Wave proposal is already pending on `{plan_id}`, OR `expected_revision !== current.revision`, OR concurrent store modification (`OptimisticConcurrencyError`).
  - `422`: Blank/missing fields, unknown `zone_id` (`venue.get_zone()` raises `ValueError`), or Pydantic validation errors.
  - `503`: Underlying storage error (`StorageServiceError`).

#### 2) Retrieve Pending Proposal
- **Endpoint:** `GET /api/v1/seating/plans/{plan_id}/cold-wave/proposal`
- **Response (`200 OK`):** `ColdWaveProposal`
- **Error Status Codes:**
  - `404`: Plan `{plan_id}` not found OR no Cold Wave proposal is currently pending (`ProposalNotFoundError`).
  - `503`: Storage error.

#### 3) Approve Pending Proposal
- **Endpoint:** `POST /api/v1/seating/plans/{plan_id}/cold-wave/approve`
- **Request (`ColdWaveDecisionRequest`, `extra="forbid"`):**
  ```ts
  export interface ColdWaveDecisionRequest {
    proposal_id: string // required, non-empty trimmed string
    expected_version?: number // optional, >= 1
    expected_revision?: number // optional, >= 1
  }
  ```
- **Response (`200 OK`):** `StoredSeatingPlan`
  - `pending_cold_wave_proposal` is cleared (`null`).
  - `venue.zones` updated to `proposal.proposed_zones`.
  - `assignments`, `table_summaries`, and `validation_report` updated.
  - `version` increments (`N -> N + 1`) **only** when guest-to-table assignments changed; stays `N` when only zone operational states changed with 0 moved guests.
  - `revision` increments `R -> R + 1` unconditionally.
- **Error Status Codes:**
  - `404`: Plan not found or no pending proposal (`ProposalNotFoundError` — including repeated approval after approval/rejection).
  - `409`: `proposal_id` mismatch, `expected_version` / `expected_revision` mismatch, invalid lifecycle state (`base_version !== current.version` or `current.revision !== base_revision + 1`), or concurrent update conflict.
  - `422`: Pending proposal fails re-executed independent validation (`validate_cold_wave_plan`) or contains duplicate guest assignments.
  - `503`: Storage error.

#### 4) Reject Pending Proposal
- **Endpoint:** `POST /api/v1/seating/plans/{plan_id}/cold-wave/reject`
- **Request (`ColdWaveDecisionRequest`):** `{ proposal_id, expected_version?, expected_revision? }`
- **Response (`200 OK`):** `StoredSeatingPlan`
  - `pending_cold_wave_proposal` is cleared (`null`).
  - `assignments`, `venue.zones`, `active_guests`, `pending_rsvp_changes`, and `version` remain unchanged.
  - `revision` increments `R -> R + 1`.
- **Error Status Codes:** `404` (missing plan / no pending proposal), `409` (`proposal_id` mismatch / stale version or revision / race), `503` (storage error).

#### 5) Pending-Proposal Restrictions on Existing Endpoints
Verified in `seating_service.py`:
- While `pending_cold_wave_proposal !== null`, **both** `POST /api/v1/seating/plans/{plan_id}/rsvp` and `POST /api/v1/seating/plans/{plan_id}/reoptimize` deterministically return **HTTP `409 Conflict`**.

---

## 3. Integration Requirements & Observed Backend Contract Gaps

### 3.1 How Frontend Must Satisfy Every Integration Requirement
1. **Physical zones & operational states:** Render `plan.venue.zones` (or `venue.zones` in draft mode) grouped/identified by `zone_id` (e.g. `Z_HEATER_2` vs `Z_HEATER_3` even when both share `warm_heated`) showing active seat counts, accessible slots, and current `operational_state`.
2. **Incident reporting control:** Only enabled when a persisted `plan` exists (incidents operate on stored plan state). Organizer selects a `zone_id` from `plan.venue.zones`, selects target `ZoneOperationalState`, toggles `allow_pin_override` (default `true`), and submits `POST /cold-wave/propose` passing `expected_revision: plan.revision`.
3. **Retrieve & preserve active seating:** On `proposal_created === true`, update only `plan.revision` and `plan.pending_cold_wave_proposal` (or fetch `GET /plans/{plan_id}`); **never overwrite** `plan.assignments`, `plan.table_summaries`, or `plan.venue.zones` with proposal data prior to `/approve`. On page reload/plan load, if `plan.pending_cold_wave_proposal` is present, restore the Cold Wave review banner and panel automatically (with an explicit refresh option calling `GET /cold-wave/proposal`).
4. **Proposed movements & grounded comparisons:** Derive deterministic before/after guest movement rows strictly from `plan.assignments` vs `proposal.proposed_assignments`, cross-referenced with `proposal.overridden_pins` and `proposal.previous_zones` vs `proposal.proposed_zones`.
5. **Protected & unprotected summary:** Display `unprotected_count`, `requires_warm_unprotected_count`, `cold_sensitive_unprotected_count`, plus each row in `proposal.unprotected_guests` (`comfort_requirement`, `assigned_table_id`, `assigned_zone_id`, `zone_operational_state`).
6. **Unavailable zones & pin overrides:** Visually flag tables whose zone state in `proposed_zones` is `UNAVAILABLE` (0 seated guests allowed) and list `proposal.overridden_pins` with `pinned_table_id -> assigned_table_id` and `reason`.
7. **Approval & rejection:** Always require explicit organizer confirmation action (`Approve & Apply Changes` / `Reject Proposal`), sending `{ proposal_id, expected_version: plan.version, expected_revision: plan.revision }`. On `200 OK` from approve, replace `plan` with the returned `StoredSeatingPlan`, update `venue` to `updated.venue`, refresh `venueValidation` and `lastOptimizationResult`, and explicitly note whether `version` incremented or stayed unchanged (for 0-move zone updates).
8. **Error & conflict recovery:**
   - On HTTP `409`, show an actionable conflict alert with a one-click **Reload Latest Plan** button (`loadPlanById(plan.plan_id)`).
   - On `proposal_created === false` (`INFEASIBLE` or `SOLVER_TIMEOUT_OR_UNKNOWN`), render an explicit non-success failure box showing `solver_status`, `stage_statuses`, and `diagnostics`, confirming the active plan remained untouched.
   - Surface a persistent pending-proposal lock bar in `Layout`, `GuestManagementPage`, and `RsvpReoptimizationPage` explaining why RSVP staging/reoptimization is paused until the proposal is approved or rejected.

### 3.2 Backend Contract Gaps Identified (Do Not Work Around by Inventing Semantics)

| # | Observed Gap in Implemented Backend | Impact on Phase 4 Frontend | Safe Phase 4 Handling (Without Modifying Backend) |
|---|---|---|---|
| **G1** | `ColdWaveProposal` has **no structured `movement_report` / causality `reason_code`** (`SEAT_FREED_FOR_PROTECTED_GUEST`, `COMPANION_GROUP_PRESERVATION`, etc. remain deferred per Phase 3 scope). | Frontend cannot display backend-computed causal displacement chains or `displaced_by_guest_ids`. | Compute deterministic before/after assignment diff in TypeScript (`prev_table -> next_table`), attach `overridden_pins[gid].reason` if present, note when origin zone degraded/became `UNAVAILABLE` (`previous_zones` -> `proposed_zones`), and label other moves neutrally as `"Relocated under 4-stage incident optimization"` — **never** invent displacement claims in JS. |
| **G2** | `ColdWaveProposal` has **no shortage binary-search fields** (`min_additional_suitable_seats`, `min_additional_accessible_warm_slots`, deferred from Phase 0 Section 7). | Frontend cannot display solver-proven minimum extra seats needed when `unprotected_count > 0`. | Display exact backend `unprotected_count`, `requires_warm_unprotected_count`, `cold_sensitive_unprotected_count`, and the `unprotected_guests[]` table accurately; do not compute naive seat arithmetic in JS. |
| **G3** | `GuestManagementPage.tsx` currently lacks form inputs for Phase 1 `comfort_requirement` and `companion_group_id`. | Organizers creating/editing guests in UI cannot assign `REQUIRES_WARM` / `COLD_SENSITIVE` or companion pairs without CSV upload or preloaded data. | Add `comfort_requirement` selector and `companion_group_id` text input to `GuestManagementPage` modal & badges (matching backend `Guest` & `GuestPreferenceUpdate` schemas) so Cold Wave protection & companion rules can be tested cleanly E2E in the browser. |
| **G4** | `SpatialSeatingGrid.tsx` groups tables solely by `ZoneType` (`warm_heated`, etc.), hiding dual warm wings (`Z_HEATER_2` vs `Z_HEATER_3`). | Reporting an incident on `Z_HEATER_2` while `Z_HEATER_3` stays `NORMAL` would look ambiguous if tables aren't labeled with `zone_id` / operational state. | Display each table's physical `zone_id` (falling back gracefully when `venue.zones` is absent) and its `VenueZone.operational_state` badge in `SpatialSeatingGrid` & `VenueConfigPage`. |
| **G5** | `ExportPage.tsx` labels exports `v{item.version}` and `download="${plan_id}-v${version}.${ext}"`. | On a 0-move Cold Wave approval (`version` unchanged, `revision` incremented), two exports would show the same label (`v1`) in UI history even though `s3_key` is distinct (`r1_` vs `r3_`). | Optionally show `v{item.version} · r{item.revision}` when `item.revision` is present while preserving backwards compatibility. |
| **G6** | `submit_rsvp_changes` accepts `expected_revision` as query param (`?expected_revision=`), whereas Cold Wave & `/reoptimize` accept it in JSON body. | Client API wrapper must pass `expected_revision` via URL query string for `stageRsvpChanges` and JSON body for `reoptimizePlan`. | Handle cleanly inside `src/api/client.ts` (`stageRsvpChanges` & `reoptimizePlan`). |

---

## 4. Proposed UI Workflow & Component Architecture

### 4.1 Navigation & Global Pending Indicator
- Add **`Cold Wave Mode`** (`NavPage = 'cold-wave'`, icon `ThermometerSnowflake` or `Snowflake` from `lucide-react`) to `NAV_ITEMS` in `Layout.tsx` right next to `RSVP Reoptimization`.
- Show a crisp badge on the `Cold Wave Mode` nav item when `plan?.pending_cold_wave_proposal` is non-null (e.g. `"Pending"` pill in burgundy/amber).
- When `plan?.pending_cold_wave_proposal` exists, render a non-dismissible inline **Pending Proposal Alert Strip** in `Layout` (or top of `DashboardPage`, `GuestManagementPage`, `RsvpReoptimizationPage`) stating:
  - Target zone (`target_zone_id -> target_operational_state`), `proposal_id`, and warning that RSVP staging & ordinary reoptimization are paused until resolved.
  - One-click **"Review Proposal"** button switching to `'cold-wave'`.

### 4.2 `ColdWavePage.tsx` Screen Sections
1. **Empty / Draft Guard (matches `SeatingChartPage` / `RsvpReoptimizationPage`):**
   - If no `plan` is saved yet (`!plan`), explain that Cold Wave Mode requires a persisted active seating plan (`version >= 1`) and link to `DashboardPage`.
2. **Physical Venue Zones Overview & Operational States:**
   - Card grid for every `VenueZone` in `plan.venue.zones`:
     - Zone name & `zone_id`, thermal classification (`ZoneBadge`), current live `OperationalStateBadge` (`NORMAL`, `REDUCED_HEATING`, `HEATER_FAILURE`, `UNAVAILABLE`), mapped table IDs & seat occupancy.
     - Quick **"Report Incident"** / **"Restore Heating (`NORMAL`)"** pre-selection button that selects that `zone_id` in the submission panel.
3. **Incident Submission Panel:**
   - Zone selector (`plan.venue.zones`), target operational state selector (`REDUCED_HEATING`, `HEATER_FAILURE`, `UNAVAILABLE`, `NORMAL` for heating restoration), `allow_pin_override` checkbox (with clear explanation of Stage 2 safety overrides), optional `expected_revision` (auto-populated from `plan.revision`), and submit button **"Generate Incident Proposal"** (shows spinning loading state via `busyAction === 'cold-wave-propose'`; disabled when `plan.pending_cold_wave_proposal !== null`).
   - Inline failure/refusal panel when the last propose call returned `proposal_created === false` (`INFEASIBLE` or `SOLVER_TIMEOUT_OR_UNKNOWN`), displaying `solver_status`, `stage_statuses`, and `diagnostics` while confirming active plan `v{plan.version} · r{plan.revision}` remained intact.
4. **Pending Proposal Review Workspace (visible whenever `plan.pending_cold_wave_proposal !== null`):**
   - **Header & Status Strip:** `proposal_id`, incident transition (`Z_HEATER_2: NORMAL -> HEATER_FAILURE`), base snapshot (`base_version`, `base_revision`), solver proof badge (`OPTIMAL — Proven Lexicographic Optimum` vs `FEASIBLE — Best-Known Valid Plan, Optimality Unproven` — **never** mislabeled `OPTIMAL`), stage statuses (`stage1`..`stage4`), and `solve_duration_ms`.
   - **Safety Guard Callout:** Explicitly notes: *"Preview Only — Active seating plan v{plan.version} (r{plan.revision - 1} -> current r{plan.revision}) is unchanged until you approve."*
   - **Protection & Impact Summary KPIs (4 clean cards):**
     - Guests Relocated (computed from `plan.assignments` vs `proposal.proposed_assignments`) & Tables Affected
     - Unprotected Protected Guests (`unprotected_count`: `REQUIRES_WARM` vs `COLD_SENSITIVE`)
     - Pin Overrides (`pin_override_count`)
     - Validation Status (`ValidationStatusBadge` for `proposal.proposed_validation_report.status`)
   - **Unprotected Guests & Pin Overrides Panels (shown when counts > 0):**
     - `UnprotectedGuestRecord[]` table: guest, requirement (`REQUIRES_WARM` / `COLD_SENSITIVE`), fallback table & zone state.
     - `PinOverrideRecord[]` list: guest, `pinned_table_id -> assigned_table_id`, and backend-supplied `reason`.
   - **Proposed Guest Movements Table (with filter: Moved Only vs All Guests):**
     - Compares `plan.assignments` vs `proposal.proposed_assignments` (`guest_name`, `comfort_requirement`, `companion_group_id`, `From Table (Zone)` -> `To Table (Zone)`, and deterministic badge/note from backend `overridden_pins` / `previous_zones -> proposed_zones` deltas).
   - **Visual Chart Preview Toggle (`Active Seating` vs `Proposed Seating Preview`):**
     - Reuses `SpatialSeatingGrid`! When switched to `Proposed Seating Preview`, renders `proposed_assignments`, `proposed_table_summaries`, and `proposed_zones` (explicitly badged `UNAPPROVED PROPOSAL PREVIEW`) while leaving active state untouched.
   - **Decision Controls:**
     - **Approve & Apply Proposal** (`POST /cold-wave/approve` with `{ proposal_id, expected_version: plan.version, expected_revision: plan.revision }`)
     - **Reject Proposal** (`POST /cold-wave/reject` with `{ proposal_id, expected_version: plan.version, expected_revision: plan.revision }`)
     - **Refresh Pending Status** (`GET /cold-wave/proposal` / `GET /plans/{plan_id}`)

---

## 5. Exact Files, Types, Client Methods & Testing Strategy

### 5.1 Files to Modify
1. `frontend/src/types/api.ts` — add `ZoneOperationalState`, `ComfortRequirement`, `VenueZone`, `PinOverrideRecord`, `UnprotectedGuestRecord`, `ColdWaveProposal`, `ColdWaveProposeRequest`, `ColdWaveProposalResponse`, `ColdWaveDecisionRequest`, plus optional/new fields on `Table`, `Venue`, `Guest`, `GuestPreferenceUpdate`, `StoredSeatingPlan`, `RsvpStageResponse`, `PlanExportResponse`.
2. `frontend/src/api/client.ts` — add `proposeColdWave()`, `getPendingColdWaveProposal()`, `approveColdWaveProposal()`, `rejectColdWaveProposal()`, plus optional `expected_revision` forwarding on `stageRsvpChanges()` and `reoptimizePlan()`.
3. `frontend/src/context/SeatingContext.tsx` — add `'cold-wave'` to `NavPage`, `lastColdWaveProposalResult` (for non-persisted `proposal_created === false` diagnostics), `proposeColdWave`, `refreshColdWaveProposal`, `approveColdWave`, `rejectColdWave`, and conflict-safe `409` error messages.
4. `frontend/src/App.tsx` & `frontend/src/components/Layout.tsx` — register `'cold-wave'` route/nav item, show `v{version} · r{revision}` when available, and render the persistent pending-proposal notice banner.
5. `frontend/src/components/ZoneBadge.tsx` & `frontend/src/components/SpatialSeatingGrid.tsx` — add operational-state badge rendering and physical `zone_id` / operational state display per table (`UNAVAILABLE`, `HEATER_FAILURE`, `REDUCED_HEATING`).
6. `frontend/src/pages/VenueConfigPage.tsx` — render the `VenueZone` operational-state overview section alongside table config.
7. `frontend/src/pages/GuestManagementPage.tsx` — add optional `comfort_requirement` & `companion_group_id` fields in guest add/edit modal and show `409` lock guard when a Cold Wave proposal is pending.
8. `frontend/src/pages/RsvpReoptimizationPage.tsx` & `frontend/src/pages/DashboardPage.tsx` & `frontend/src/pages/ExportPage.tsx` — surface pending Cold Wave proposal lock/links and export `revision` metadata.
9. `frontend/src/__tests__/app.test.tsx` (or new sibling test file `frontend/src/__tests__/coldWave.test.tsx`) — unit & workflow tests.

### 5.2 Files to Create
1. `frontend/src/pages/ColdWavePage.tsx` — physical zone controls, incident form, non-destructive proposal review, movement diff table, unprotected/pin-override panels, and approve/reject actions.
2. `frontend/src/components/OperationalStateBadge.tsx` (optional clean separation if preferred over extending `ZoneBadge.tsx`) — badges for `ZoneOperationalState` and `ComfortRequirement`.
3. `frontend/src/__tests__/coldWave.test.tsx` — dedicated Vitest suite for Cold Wave workflows, immutability, error handling, and `FEASIBLE` vs `OPTIMAL` presentation.

### 5.3 Mandatory Frontend & Integration Test Matrix
1. **API Client Unit Tests:** Verify exact URLs, methods, headers, and query/body serialization for `proposeColdWave`, `getPendingColdWaveProposal`, `approveColdWaveProposal`, `rejectColdWaveProposal`, and `stageRsvpChanges(..., expectedRevision)`.
2. **Active Plan Immutability Test:** Proposing a Cold Wave incident updates `pending_cold_wave_proposal` and `revision` while keeping `plan.assignments`, `plan.version`, and active `plan.venue.zones` byte-for-byte identical in UI state & Seating Chart until approval.
3. **`FEASIBLE` vs `OPTIMAL` Status Fidelity:** When backend returns `solver_status: "FEASIBLE"` and `is_optimal_proven: false`, UI clearly displays unproven optimality rather than `"OPTIMAL"`.
4. **Infeasible / Timeout Proposal (`proposal_created: false`):** Displays solver diagnostics without fabricating or persisting a proposal; Approve/Reject controls do not appear.
5. **Movement Diff, Unprotected & Pin Override Display:** Renders `overridden_pins[].reason`, `unprotected_guests[]` breakdown, and before/after table movements accurately from `plan.assignments` vs `proposal.proposed_assignments`.
6. **Approval Workflow (Changed Assignments & Zero-Move Zone Change):**
   - Assignment-changing approval calls `/approve`, increments `version` & `revision`, updates active `assignments` & `venue.zones`, and clears pending proposal.
   - Zero-move approval updates `venue.zones` & `revision` cleanly while keeping `version` unchanged and showing clear user feedback.
7. **Rejection Workflow:** Calls `/reject`, clears pending proposal, increments `revision`, keeps original `assignments` and `version`.
8. **Conflict (`409`), Not Found (`404`), Validation (`422`) & Network Errors:**
   - RSVP staging / reoptimization displays clear lock warning + `409` handling when a Cold Wave proposal is pending.
   - Stale revision conflict on `/approve` renders `409` recovery banner with reload trigger.
9. **Live Backend + Frontend E2E Verification (during Phase 4 execution):** Start FastAPI backend + Vite frontend, load Sample Wedding (`jaipur-winter-sangeet-2026`), trigger `HEATER_FAILURE` on `Z_HEATER_2`, inspect proposal, verify active chart unchanged, approve, verify `Z_HEATER_2` state & reassigned tables, then export with distinct `r{revision}` S3 key.

---

## 6. Dependency-Ordered Implementation Plan

1. **Step 1 — Types & API Client (`src/types/api.ts`, `src/api/client.ts`):** Add Phase 1–3 domain/Cold Wave TypeScript interfaces and typed Cold Wave client methods + `expected_revision` forwarding.
2. **Step 2 — Context State & Concurrency Guards (`src/context/SeatingContext.tsx`):** Wire `NavPage`, Cold Wave state/actions (`propose`, `refresh`, `approve`, `reject`), active-plan immutability checks, and `409`/`404`/`422` banner formatting.
3. **Step 3 — Shared Badges & Spatial Zone Visibility (`ZoneBadge.tsx`, `OperationalStateBadge.tsx`, `SpatialSeatingGrid.tsx`, `VenueConfigPage.tsx`):** Display physical `zone_id` and `ZoneOperationalState` cleanly without breaking existing charts.
4. **Step 4 — Cold Wave Page & Navigation (`ColdWavePage.tsx`, `App.tsx`, `Layout.tsx`, `DashboardPage.tsx`):** Implement the zone incident panel, proposal review workspace, before/after movement diff, unprotected/override breakdowns, approve/reject controls, and persistent pending-proposal alerts.
5. **Step 5 — Guarded Existing Pages (`GuestManagementPage.tsx`, `RsvpReoptimizationPage.tsx`, `ExportPage.tsx`):** Add `comfort_requirement` & `companion_group_id` guest editing, surface pending-proposal locks on RSVP/reoptimize, and surface `revision` on exports.
6. **Step 6 — Verification (`oxlint`, `tsc -b`, `vite build`, `vitest run`, live E2E):** Run static checks, unit/component tests (`coldWave.test.tsx` + existing `app.test.tsx`), and end-to-end verification against the running FastAPI backend.

---

**Audit Integrity Confirmation:** This was a strictly **READ-ONLY** audit of application source files and backend contracts. Zero source, test, dependency, configuration, or Git files were modified; only `docs/cold_wave_phase4_frontend_audit.md` was created.
