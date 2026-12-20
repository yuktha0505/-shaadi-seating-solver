# Shaadi Seating Solver

**Winter-aware constrained wedding seating optimization, Cold Wave incident recovery, and minimal-perturbation RSVP reoptimization — deployed with React/Vite on Vercel, FastAPI + Google OR-Tools CP-SAT on AWS ECS Express Mode, Amazon Cognito, Amazon DynamoDB, and Amazon S3.**

- **Live Frontend (Vercel):** https://shaadi-seating-solver.vercel.app
- **Live Backend API (AWS ECS Express Mode, `ap-south-1`):** https://sh-4ed41e8593cf4db381dc031427343335.ecs.ap-south-1.on.aws

---

## Problem Statement & Why Winter-Aware Seating Matters

Indian winter weddings (*shaadis*, *sangeet* nights, and outdoor shamiana receptions) frequently mix heated mandap/stage pavilions, sheltered neutral halls, and cold draught-exposed perimeter tables. Manual spreadsheet seating charts break down in practice for four connected reasons:

1. **Thermal Vulnerability:** Seating `REQUIRES_WARM` or `COLD_SENSITIVE` guests in draught-exposed zones causes genuine winter discomfort, while heated seats are strictly limited and physical zones can suffer heating degradation during an event.
2. **Hard Accessibility Caps:** Wheelchair-accessible tables can safely accommodate only a bounded number of wheelchair users (`max_wheelchairs`), never to be silently exceeded.
3. **Social, Companion & Family Structure:** Companion groups (`companion_group_id`) must stay together at the same table, families want to sit together (`family_group_id`), VIPs belong near the stage, and incompatible pairs (`incompatible_guest_ids`) must never share a table.
4. **Late RSVP Churn & Weather Incidents:** Adding late guests, processing last-minute cancellations, or handling a sudden Cold Wave heater failure often forces naive algorithms (or human planners) to reshuffle dozens or hundreds of already-settled guests and printed table cards.

**Shaadi Seating Solver** models physical venue zones, operational states (`NORMAL`, `REDUCED_HEATING`, `HEATER_FAILURE`, `UNAVAILABLE`), guest comfort tiers, accessibility caps, incompatibilities, and minimal-movement reoptimization inside an exact **Google OR-Tools CP-SAT** pipeline paired with an independent constraint validator.

## Live Demo & Evaluator Credentials

**Live Application:** https://shaadi-seating-solver.vercel.app

**Demo Login**

- **Email:** smartminds0024@gmail.com
- **Password:** Aws@2012

### Getting Started
1. Open the live application.
2. Sign in using the demo credentials above.
3. Navigate to the Organizer Dashboard.
4. Click **Load & Optimize Sample Wedding**.
5. Explore guest management, seating optimization, RSVP workflows, venue configuration, and winter incident planning.

A dedicated demo account with an isolated workspace is provided for evaluation. You do not need to create an account or configure anything.

---

## Deployed Architecture (Verified December 20, 2026)

```text
Organizer Browser
   ├──► https://shaadi-seating-solver.vercel.app (React + TypeScript + Vite on Vercel)
   │       ├── Sign-in / Sign-out: Amazon Cognito Hosted UI (Authorization Code + PKCE S256)
   │       └── User-isolated workspace storage + Bearer access token attachment (backend origin only)
   │
   └──► https://sh-4ed41e8593cf4db381dc031427343335.ecs.ap-south-1.on.aws
           AWS ECS Express Mode (service: shaadi-seating-backend-448c, region: ap-south-1)
           Image pulled from Amazon ECR (repository: shaadi-seating-backend)
           FastAPI + Pydantic v2 + OR-Tools CP-SAT Backend
             ├── Public Health Check: GET /health (returns status & active storage backend)
             ├── Auth Verification (core/auth.py): RS256 JWT validation against Cognito JWKS,
             │     enforcing issuer, expiry, token_use=access, client_id, and subject (sub)
             ├── OR-Tools CP-SAT Optimizer (optimizer/cpsat_solver.py)
             │     ├── Initial solve & 2-stage minimal-perturbation RSVP reoptimization
             │     └── 4-stage lexicographic Cold Wave incident proposal solver
             ├── Independent Validator (services/validator.py)
             │     └── Decoupled hard/soft, RSVP, and Cold Wave verification
             ├── Persistence Adapter (storage/dynamodb_store.py)
             │     └── Amazon DynamoDB table: shaadi-seating-plans-test
             │         (owner_id scoping, version + revision tracking, HTTP 409 conditional writes)
             └── Object Storage Adapter (storage/s3_service.py)
                   └── Amazon S3 bucket: shaadi-seating-data-[account-id]-ap-south-1-test
                       (owner-prefixed CSV uploads, CSV/JSON exports, SSE-S3 AES-256, CORS for Vercel + local dev)
```

### Authentication, Persistence & Storage Responsibilities

- **Amazon Cognito Authentication & Protected API Access:**
  - The Vercel frontend uses `oidc-client-ts` with Cognito Hosted UI Authorization Code flow and PKCE (`S256`) using a public SPA client (no client secret).
  - The frontend attaches `Authorization: Bearer <access_token>` only to backend API endpoints (never to S3 presigned URLs) and isolates local browser storage keys per authenticated user subject (`sub`).
  - On FastAPI, only `GET /health` is public; all `/api/v1/*` endpoints require a verified `RS256` `token_use=access` JWT via `require_authenticated_actor`. Outside local unauthenticated memory-dev mode (`APP_ENV=development` with `STORAGE_BACKEND=memory`), startup fails closed if Cognito configuration is missing or `AUTH_ENABLED=false`.
  - Plans and S3 keys are scoped by `owner_id` (derived strictly from the verified JWT `sub`). Nonexistent and foreign-owned plans return identical `404 Not Found` responses.
- **Amazon DynamoDB Persistence (`shaadi-seating-plans-test`, `ap-south-1`):**
  - Stores each `StoredSeatingPlan` snapshot atomically under partition key `plan_id` (`ConsistentRead=True` reads).
  - Separates seating `version` (incremented only when guest-to-table assignments or active guest composition changes) from state `revision` (incremented on every persisted mutation, including RSVP staging and Cold Wave proposal creation/approval/rejection).
  - Conditional `PutItem` expressions (`attribute_not_exists(plan_id)` on creation; `#ver`, `#rev`, and `pending_proposal_id` checks on mutations) enforce optimistic concurrency control and map stale writes to HTTP `409 Conflict`.
- **Amazon S3 Object Storage (`shaadi-seating-data-[account-id]-ap-south-1-test`, `ap-south-1`):**
  - Handles private `.csv` guest uploads (`.csv` extension, MIME type, UTF-8, and 5 MB limit checks) under owner-scoped `uploads/guests/<owner>/...` keys and seating-plan CSV/JSON exports under `exports/<owner>/<plan_segment>/v<version>/r<revision>_<uuid>_seating.<ext>`.
  - Objects remain private with server-side `AES256` encryption; S3 bucket CORS (`GET`, `HEAD`, `AllowedHeaders: *`) allows the production origin (`https://shaadi-seating-solver.vercel.app`) alongside local development origins (`http://localhost:5173`, `http://127.0.0.1:5173`), and exports support both authenticated backend streaming and short-lived virtual-hosted SigV4 presigned URLs.
- **Containerized Compute Choice (`AWS ECS Express Mode` + `Amazon ECR`):**
  - Keeping FastAPI and OR-Tools' multi-threaded C++ CP-SAT workers (`num_workers=4`) together inside the non-root container (`shaadi-seating-backend-448c`, image from `shaadi-seating-backend`) avoids serverless package/memory packaging friction while delegating durable state and files to DynamoDB and S3.

---

## CP-SAT Optimization, Minimal-Perturbation RSVP & Cold Wave Recovery

### Initial Seating Solve (`POST /api/v1/seating/optimize`, `POST /api/v1/seating/plans`)
- **Hard constraints (never relaxed):** Every active guest is assigned to one non-unavailable table; table occupancy ≤ `capacity`; wheelchair users only sit at `wheelchair_accessible` tables with count ≤ `max_wheelchairs`; companion groups stay together; incompatible pairs cannot share a table; honored table pins are enforced.
- **Weighted soft penalties:** Penalizes unmet comfort preferences (`REQUIRES_WARM`, `COLD_SENSITIVE`, `PREFERS_SHELTERED`), split `family_group_id` clusters, missing quiet zones, and VIPs seated outside `vip_stage`.
- **Independent Verification (`services/validator.py`):** Independently inspects every assignment and reports `VALID`, `VALID_WITH_SOFT_VIOLATIONS`, `INVALID_HARD_CONSTRAINTS`, `INFEASIBLE`, or `SOLVER_TIMEOUT_OR_UNKNOWN`.

### Minimal-Perturbation RSVP Reoptimization (`POST /api/v1/seating/plans/{plan_id}/reoptimize`)
- **Stage 1 (Movement Minimization):** Minimizes weighted guest movement (`MOVE_PENALTY_BASE`, weighted higher for VIP/elderly guests) across continuing guests while enforcing all hard constraints on the updated roster.
- **Stage 2 (Comfort Refinement):** Bounds total movement to Stage 1's result and optimizes comfort and family preferences within that disruption budget.
- **Failure Safety:** If constraints become `INFEASIBLE` or the solver times out, **no write is committed** (`previous_plan_preserved: true`).

### Cold Wave Incident Lifecycle (`cold-wave/propose`, `proposal`, `approve`, `reject`)
- **4-Stage Lexicographic Solver:**
  1. **Stage 1:** Minimize unprotected priority guests (`REQUIRES_WARM` and `COLD_SENSITIVE`), with the `REQUIRES_WARM` tie-break.
  2. **Stage 2:** Minimize necessary table-pin overrides.
  3. **Stage 3:** Minimize weighted guest movement.
  4. **Stage 4:** Maximize comfort and family-cohesion bonuses minus thermal penalties.
- **Safety & Pin-Override Guarantees:** Hard constraints are never relaxed, pending-proposal concurrency locks are respected (blocking RSVP/reoptimization mutations until resolved), any authorized Stage 2 table-pin override is explicitly recorded in `PinOverrideRecord`, and proposals are stored in `pending_cold_wave_proposal` without altering active seating until explicit approval.

---

## Reproducible Local 400-Guest Benchmark Results

> [!NOTE]
> The table below reflects **reproducible local benchmark execution** (Python 3.11.9 / OR-Tools 9.15.6755, deterministic `seed=2026`, `InMemoryPlanStore`), **not** a production ECS performance guarantee or SLA.

Run command:

```powershell
cd backend
$env:PYTHONPATH="."
.\.venv\Scripts\python.exe benchmarks\rsvp_delta_benchmark.py
```

**Scenario:** `40` tables (`410` total seats), `400` initial seated guests, `+10` guest additions, `-5` cancellations (`405` final active guests), `time_limit_seconds=5.0`, `num_workers=4`.

| Approach | Solver Status | Duration (ms) | Existing Guests Moved | Tables Affected | Hard Violations | Soft Violations | Independently Valid |
|---|---|---:|---:|---:|---:|---:|---|
| **A. Full Reoptimization (`minimize_movement=False`)** | `FEASIBLE` | `5772.03` | **313** | **39** | `0` | `27` | `True` |
| **B. Minimal-Perturbation (`minimize_movement=True`)** | `OPTIMAL` | `3027.59` | **1** | **8** | `0` | `30` | `True` |

- **Measured Local Disruption Reduction:** Existing-guest moves dropped from **313** to **1** (**99.68% fewer displaced guests**) and affected tables dropped from **39** to **8** (**79.49% fewer disrupted tables**).

---

## AWS & Application Verification Matrix

This matrix strictly separates **verified live production behavior**, **mocked/offline unit tests**, and **functionality not yet fully verified in production**:

| Capability / Component | Verified Live in Production (Dec 20, 2026) | Mocked / Offline Automated Tests | Not Fully Verified Live in Production |
|---|---|---|---|
| **ECS Backend Health & Storage Mode** | `GET /health` returned HTTP `200` and confirmed `"storage_backend": "dynamodb"` on `shaadi-seating-backend-448c`. | Covered via FastAPI `TestClient` tests. | Multi-task autoscaling behavior under sustained production load. |
| **Cognito Auth & Session Protection** | Hosted UI login, authenticated dashboard access, `401` rejection of unauthenticated protected API requests, and logout/session protection verified. | Offline `RS256` JWKS verification (`test_auth_and_ownership.py`) and mocked OIDC + `<StrictMode>` Vitest tests (`authWorkspace.test.tsx`). | 60-minute access-token expiry / live silent refresh cycle and live two-account cross-tenant `404` probe. |
| **DynamoDB Persistence & Revisions** | Plan creation, retrieval, updates, RSVP mutations, revision increments, and browser refresh reload against `shaadi-seating-plans-test` verified. | Conditional writes, optimistic locking (`409`), and rollback safety covered via `FakeDynamoDBClient` (`test_aws_dynamodb.py`, `test_cold_wave_phase3_lifecycle.py`). | — |
| **CP-SAT Seating Optimization** | Live 48-guest sample optimization solved in `34.26 ms`, returning `VALID_WITH_SOFT_VIOLATIONS` (0 hard violations; soft preference trade-offs preserved and displayed). | Initial solve, 2-stage RSVP reoptimization, 4-stage Cold Wave solver, and validator invariants covered across backend Pytest suites. | Live production `400`-guest stress run on ECS Fargate. |
| **Guest Management, RSVP & Physical Zones** | Guest management, RSVP mutation flows, and physical venue zone loading verified in the deployed app. | Full form state, `comfort_requirement`/`companion_group_id` metadata, and pending-proposal locks tested in Vitest. | — |
| **Cold Wave Incident UI & Lifecycle** | Cold Wave workspace and pending proposal details loaded with physical venue zones. | Full propose/approve/reject lifecycle, revision vs. version invariants, and 409 recovery covered in backend Pytest and frontend `coldWave.test.tsx`. | End-to-end live Cold Wave approval/rejection transition in production. |
| **S3 CSV Upload & Plan Exports** | CSV export, JSON export, CSV upload, and CSV preview/validation verified against `shaadi-seating-data-[account-id]-ap-south-1-test` with Vercel CORS enabled. | Upload validation, path-safe owner keys, presigned SigV4 formatting, and CSV export parity tested via `FakeS3Client` and Vitest. | **Final CSV import/commit** into an active plan was not verified live in production. |

---

## Deployed Walkthrough & Local Development Setup

### A. Live Deployed Walkthrough (`https://shaadi-seating-solver.vercel.app`)

1. Open https://shaadi-seating-solver.vercel.app and click **Sign In** to authenticate via Amazon Cognito Hosted UI (PKCE `S256` flow).
2. Confirm the header/sidebar shows your signed-in identity and **Solver API Online** (backed by the live ECS Express service).
3. On **Organizer Dashboard**, click **Load & Optimize Sample Wedding** to create a DynamoDB-persisted plan from the 48-guest, 6-table *Jaipur Royal Winter Sangeet* dataset (observed production solve completed in `34.26 ms` with status `VALID_WITH_SOFT_VIOLATIONS` — 0 hard violations alongside explicitly surfaced soft trade-offs). Refresh the browser to verify the same plan reloads from DynamoDB (`ConsistentRead=True`).
4. Open **Venue & Tables** and **Seating Chart** to inspect physical venue zones, operational vs. structural capacities, and per-table winter/accessibility rationales.
5. Open **Guest Management** to inspect/edit guest comfort metadata (`comfort_requirement`, `companion_group_id`), or test **Upload Guest CSV** to validate and preview a CSV stored in S3 (preview/validation verified; final CSV import/commit remains unverified in live production).
6. Open **RSVP Reoptimization** to stage RSVP changes and inspect revision tracking (`r1` → `r2`, optimistic locking) or run minimal-perturbation reoptimization (`v1` → `v2`).
7. Open **Cold Wave Mode** to inspect physical zones and Cold Wave proposal details side by side against the active plan.
8. Open **Export Plan** to generate and download CSV and JSON seating exports backed by private S3 storage.
9. Click **Sign Out** to confirm Cognito logout redirects cleanly back to the sign-in gate and clears user-scoped workspace state.

### B. Local Development Setup (`STORAGE_BACKEND=memory`, Auth Optional)

Unauthenticated local development remains available strictly when `APP_ENV=development` and `STORAGE_BACKEND=memory`:

```powershell
# 1. Backend (in backend/)
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
uvicorn app.main:app --host 127.0.0.1 --port 8000

# 2. Frontend (in frontend/)
cd ..\frontend
npm install
Copy-Item .env.example .env.local
npm run dev -- --host 127.0.0.1 --port 5173
```

To enable live Cognito locally without altering default workflows, create untracked gitignored env files (e.g., `backend/.env.cognito.local` passed with `uvicorn --env-file .env.cognito.local` and `frontend/.env.development.local`).

### C. Automated Test & Build Commands

```powershell
# Backend suite (99 collected Pytest tests across unit, Cold Wave, auth/ownership, and mocked AWS adapters)
cd backend
.\.venv\Scripts\python.exe -m pytest -v

# Frontend suite (75 Vitest tests across 6 files, Oxlint, TypeScript + Vite production build)
cd ..\frontend
npm test
npm run lint
npm run build
```

---

## Limitations

- **Test-Named Persistence Resources in Current Deployment:** The live ECS service currently points to `shaadi-seating-plans-test` (DynamoDB) and `shaadi-seating-data-[account-id]-ap-south-1-test` (S3) configured in `ap-south-1`.
- **Unverified Production Paths:** Final CSV import/commit into a plan, live end-to-end Cold Wave approval/rejection mutation, 60-minute token refresh expiry behavior, and live two-user cross-tenant rejection have not all been separately exercised end-to-end against production.
- **No In-App Plan Deletion or Listing Endpoint:** Plans are retrieved directly by `plan_id` (`GET /api/v1/seating/plans/{plan_id}`); there is no `GET /api/v1/seating/plans` listing route or `DELETE` endpoint (and `DynamoDBPlanStore.clear()` raises `NotImplementedError`).
- **Operational Scope:** Deployed as a single-region (`ap-south-1`) hackathon/demo deployment without claimed SLAs, automated point-in-time recovery (PITR) guarantees, WAF/rate-limiting tiers, or CloudWatch alerting guarantees.
- **Solver Guarantees:** Optimization does **not** guarantee zero soft preference violations—complex constraints produce `VALID_WITH_SOFT_VIOLATIONS`, and hard-constrained/time-bounded runs surface explicit `INFEASIBLE` or `FEASIBLE` (unproven optimum) diagnostics rather than silent relaxations.
- **Demo Script:** See [docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md).

---

## Documentation

- [AWS Architecture & Deployment Reference](docs/aws_architecture.md) — Cognito JWT verification, DynamoDB optimistic locking, S3 upload/export isolation, ECS Express Mode, and least-privilege IAM design.
- [Deployed Demo Script](docs/DEMO_SCRIPT.md) — Step-by-step walkthrough of the live Vercel + AWS deployment, distinguishing verified live flows from offline-tested paths.
- [Historical Phase 1–2 Architecture Snapshot](docs/architecture.md) — Early module layout and two-stage minimal-perturbation notes from Phases 1–2.
- [400-Guest Benchmark JSON](docs/phase2_benchmark_results.json) — Authoritative local 400-guest RSVP reoptimization benchmark data.

---

## Credits

Built using **FastAPI**, **Pydantic v2**, **Google OR-Tools CP-SAT**, **Uvicorn**, **boto3**, **PyJWT**, **React**, **TypeScript**, **Vite**, **Tailwind CSS**, **oidc-client-ts**, **Lucide Icons**, **Pytest**, and **Vitest**.
