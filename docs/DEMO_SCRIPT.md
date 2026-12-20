# Shaadi Seating Solver — Deployed Walkthrough & Demo Script

**Live Frontend (Vercel):** https://shaadi-seating-solver.vercel.app\
**Live Backend API (AWS ECS Express Mode, `ap-south-1`):** https://sh-4ed41e8593cf4db381dc031427343335.ecs.ap-south-1.on.aws\
**Prerequisites Before Recording:** Have a valid organizer account already provisioned in the configured Amazon Cognito User Pool (do not expose credentials on screen), or use local `APP_ENV=development` + `STORAGE_BACKEND=memory` for offline local rehearsals.

> [!NOTE]
> **Verification Status Transparency:** This walkthrough distinguishes between flows **verified live on the deployed Vercel + AWS stack (December 20, 2026)** and steps **verified via mocked/offline automated tests or local runs** that have not yet been executed end-to-end against production.

---

### 1. Open Deployed App & Authenticate via Cognito Hosted UI *(Verified Live)*
- **Action:** Open `https://shaadi-seating-solver.vercel.app` and click **Sign in with Cognito**. Complete sign-in on the Amazon Cognito Hosted UI (`Authorization Code + PKCE S256` flow).
- **Show:** After callback redirect, point out your signed-in organizer identity and **Solver API Online** in the sidebar/header. Explain that `GET /health` is public (`storage_backend: dynamodb`), while every `/api/v1/*` route rejects unauthenticated requests with `HTTP 401` and scopes created plans strictly to the verified JWT subject (`sub`).

### 2. Organizer Dashboard & Initial Winter-Aware Optimization *(Verified Live)*
- **Action:** On **Organizer Dashboard**, click **Load & Optimize Sample Wedding** to optimize the 48-guest, 6-table *Jaipur Royal Winter Sangeet* dataset and persist Plan `v1` (`r1`) to Amazon DynamoDB (`shaadi-seating-plans-test`).
- **Show:** Point out the observed solve time (`34.26 ms` in live production testing) and validation badge (`VALID_WITH_SOFT_VIOLATIONS` — `0` hard constraint violations alongside transparently surfaced soft trade-offs). Refresh the browser to confirm the dashboard reloads the same plan directly from DynamoDB (`ConsistentRead=True`).

### 3. Physical Venue Zones & Seating Chart Inspection *(Verified Live)*
- **Action:** Open **Venue & Tables**, click **Validate Venue & Capacity**, then switch to **Seating Chart**.
- **Show:** Highlight physical venue zones (distinguishing operational vs. structural capacities and thermal classifications across heated pavilions, sheltered tables, and cold draught tables) plus explicit wheelchair accessibility caps (`max_wheelchairs`). Click a table to show per-guest comfort tiers (`REQUIRES_WARM`, `COLD_SENSITIVE`, `PREFERS_SHELTERED`) and conflict rules in the inspector, then briefly view **Optimization Results** for the independent `services/validator.py` report.

### 4. Guest Management & S3 CSV Upload / Preview *(Partial Live Verification)*
- **Action:** Open **Guest Management** to inspect or edit guest metadata (`comfort_requirement`, `companion_group_id`, elderly/wheelchair flags, family group). Click **Upload Guest CSV** to upload a CSV to private S3 storage (`shaadi-seating-data-[account-id]-ap-south-1-test`) and inspect the validation preview.
- **Verification Boundary:** Guest management edits, S3 CSV upload, and CSV preview/validation are **verified live in production**. **Final CSV import/commit** into an active plan is covered by automated offline tests (`FakeS3Client` + Vitest), not yet verified live in production.

### 5. RSVP Changes & Minimal-Perturbation Reoptimization *(Verified Live + Reproducible Local Benchmark)*
- **Action:** Open **RSVP Reoptimization**, click **Stage Demo RSVP Burst (+10 New Guests, -5 Cancellations)** to observe revision-tracked staging with optimistic concurrency control, then run **Reoptimize Plan (Minimize Guest Movement)** (`v1` -> `v2`).
- **Show:** Explain the two-stage lexicographic CP-SAT solver: Stage 1 minimizes weighted existing-guest churn; Stage 2 optimizes winter comfort within that disruption bound, preserving the previous plan on infeasibility/timeout. For large-scale context, cite the reproducible local 400-guest benchmark in [phase2_benchmark_results.json](phase2_benchmark_results.json) (not a live production stress test): existing-guest movement drops from **313** moved guests (`39` affected tables, `5772.03 ms`) under unconstrained reoptimization to **1** moved guest (`8` affected tables, `3027.59 ms`) — a **99.68%** displacement reduction.

### 6. Cold Wave Incident Proposal, Review & Lifecycle *(Proposal View Verified Live; Transition Offline-Tested)*
- **Action:** Open **Cold Wave Mode** to view physical venue zones side by side with the active plan, select a zone and degraded operational state (`REDUCED_HEATING`, `HEATER_FAILURE`, or `UNAVAILABLE`), and click **Generate Incident Proposal** to inspect proposed reassignments (`PinOverrideRecord` overrides, protected/unprotected priority guests, and movement comparison), **Approve Proposal**, or **Reject Proposal**.
- **Explain Guarantees:** Highlight the 4-stage lexicographic Cold Wave solver, the pending-proposal concurrency lock (blocking conflicting RSVP/CSV mutations until resolved), and the separation between non-destructive proposal storage (`revision` increment only) and active chart commit (`version` increment on approval).
- **Verification Boundary:** Loading the Cold Wave workspace, physical zones, and pending proposal details is **verified live in production**. End-to-end live **Approve Proposal** / **Reject Proposal** state transitions in production remain **not yet verified live** (verified in automated Pytest `test_cold_wave_phase3_lifecycle.py` and Vitest `coldWave.test.tsx`).

### 7. S3-Backed CSV & JSON Plan Exports *(Verified Live)*
- **Action:** Open **Export Plan** and click **Export & Download CSV** and **Export & Download JSON**.
- **Show:** Point out that exports are written to owner-scoped private S3 prefixes (`SSE-S3 AES256`) and delivered via authenticated streaming or short-lived virtual-hosted SigV4 presigned URLs with Vercel-origin S3 CORS configured.

### 8. Sign Out & Protected-Session Behavior *(Verified Live)*
- **Action:** Click **Sign out** in the sidebar.
- **Show:** Confirm Cognito Hosted UI logout redirects cleanly back to the **Sign in with Cognito** gate, clears user-scoped browser storage, and leaves protected backend API routes returning `HTTP 401` without a valid Bearer access token.
- **Verification Boundary Note:** Live 60-minute access-token expiry / silent refresh and a live two-account cross-tenant `404` probe have not been executed end-to-end against production; both are covered by offline automated tests (`test_auth_and_ownership.py` and `authWorkspace.test.tsx`).
