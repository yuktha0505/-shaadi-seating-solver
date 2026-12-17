# Shaadi Seating Solver

**Winter-aware constrained wedding seating optimization and minimal-perturbation RSVP reoptimization, built for Winter Hacks 2026 (WeMakeDevs × AWS Builder Center).**

---

## Problem Statement & Why Winter-Aware Seating Matters

Indian winter weddings (*shaadis*, *sangeet* nights, and outdoor shamiana receptions in December–January) frequently combine heated mandap/stage enclosures, sheltered side tents, and cold open-air lawn perimeters. Manual spreadsheet seating charts break down in practice for four connected reasons:

1. **Thermal Vulnerability:** Seating elderly relatives (`dada`/`dadi`/`nana`/`nani`) in cold draught-exposed perimeter zones causes genuine winter discomfort, while heated seats are strictly limited.
2. **Hard Accessibility Caps:** Wheelchair-accessible tables can safely accommodate only a bounded number of wheelchair users (`max_wheelchairs`), never to be silently exceeded.
3. **Social & Family Structure:** Families want to sit together (`family_group_id`), VIPs belong near the stage, and incompatible pairs (`incompatible_guest_ids`) must never share a table.
4. **Late RSVP Churn:** Adding 10 late guests and processing 5 last-minute cancellations typically forces naive seating algorithms (or human planners) to reshuffle dozens or hundreds of already-settled guests and printed table cards.

**Shaadi Seating Solver** models thermal zones, wheelchair limits, incompatibilities, and minimal guest-movement reoptimization explicitly inside an exact **Google OR-Tools CP-SAT** optimization pipeline backed by an independent constraint validator and AWS persistence adapters.

---

## Technical Architecture

```text
React + TypeScript + Vite SPA (frontend/)
   │  VITE_API_BASE_URL + localStorage plan_id persistence
   ▼
FastAPI + Pydantic v2 Backend (backend/app/)
   ├── OR-Tools CP-SAT Optimizer (optimizer/)
   │      ├── Hard constraints: exact assignment, table capacity, wheelchair slots, incompatibilities, pins
   │      ├── Soft objectives: elderly warmth, family cohesion, quiet zone, VIP stage
   │      └── Two-stage lexicographic minimal-perturbation RSVP reoptimization
   ├── Independent Validator (services/validator.py)
   │      └── Decoupled hard/soft/RSVP verification — never trusts solver output blindly
   ├── Persistence Store (storage/dynamodb_store.py & memory_store.py)
   │      └── Versioned StoredSeatingPlan + optimistic concurrency locking (HTTP 409)
   └── Private Object Storage (storage/s3_service.py)
          └── .csv validation, path-safe UUID keys, SSE-S3 AES256, CSV/JSON exports
```

### Why Not Lambda for the Optimizer?

CP-SAT constraint solving runs multi-threaded native C++ workers (`num_workers=4`) inside the FastAPI process alongside Pydantic validation. Keeping the API and solver together on container compute (AWS App Runner / ECS Fargate) avoids cold-start latency, package-size overhead, and state-sync complexity while delegating durable state and artifacts to DynamoDB and S3.

---

## CP-SAT Optimization & Minimal-Perturbation RSVP Reoptimization

### Initial Seating Solve (`POST /api/v1/seating/optimize`, `POST /api/v1/seating/plans`)
- **Hard constraints (never relaxed):** Every active guest is assigned to one table; table occupancy ≤ `capacity`; wheelchair users only sit at `wheelchair_accessible` tables with count ≤ `max_wheelchairs`; incompatible pairs cannot share a table; valid pinned table pins are honored.
- **Weighted soft penalties:** Penalizes placing elderly or warm-seeking guests in `cold_draught` / unheated tables, splitting `family_group_id` clusters, missing quiet zones, or placing VIPs outside `vip_stage`.
- **Independent Verification (`services/validator.py`):** Independently checks every hard constraint and computes preference trade-offs. Returns explicit `VALID`, `VALID_WITH_SOFT_VIOLATIONS`, `INVALID_HARD_CONSTRAINTS`, `INFEASIBLE`, or `SOLVER_TIMEOUT_OR_UNKNOWN` states.

### Minimal-Perturbation RSVP Reoptimization (`POST /api/v1/seating/plans/{plan_id}/reoptimize`)
- **Stage 1 (Lexicographic Movement Minimization):** Assigns explicit movement cost (`MOVE_PENALTY_BASE`, higher for VIP/elderly guests) whenever a continuing guest leaves their previous table, strictly enforcing all hard constraints on the updated active guest set.
- **Stage 2 (Comfort Refinement):** Caps total movement at Stage 1's proven minimum bound and optimizes soft comfort preferences (elderly warmth, family cohesion, VIP stage) within that minimal disruption budget.
- **Failure Safety:** If RSVP changes make constraints `INFEASIBLE` or the solver returns `UNKNOWN` on timeout, **no write is committed**, preserving the previous valid plan version (`previous_plan_preserved: true`).

---

## Reproducible 400-Guest Benchmark Results

Run command (executed on Python 3.11.9 / OR-Tools 9.15.6755 with deterministic `seed=2026`):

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

- **Measured Disruption Reduction:** Existing-guest moves dropped from **313** to **1** (**99.68% fewer displaced guests**) and affected tables dropped from **39** to **8** (**79.49% fewer disrupted tables**).

---

## AWS Services & Honest Verification Status

Detailed resource specs, IAM policy, cost estimates, and security controls are documented in [docs/aws_architecture.md](docs/aws_architecture.md).

| Service | Adapter & Capabilities Implemented | Verification Status |
|---|---|---|
| **Amazon DynamoDB** | `DynamoDBPlanStore` in [dynamodb_store.py](backend/app/storage/dynamodb_store.py): deterministic single-item snapshots, `attribute_not_exists(plan_id)` on v1 creation, `#ver = :expected_version` optimistic locking (`409 Conflict`), throttling & error handling | **Verified via mocked `boto3` unit tests** (`FakeDynamoDBClient`). **Not run against live AWS:** active IAM user `arn:aws:iam::468172542753:user/Yuktha` returned `AccessDeniedException` on `dynamodb:ListTables`. |
| **Amazon S3** | `S3StorageService` in [s3_service.py](backend/app/storage/s3_service.py): `.csv`/MIME/5 MB/UTF-8 validation, path-safe UUID keys, private `AES256` objects, short-lived presigned URLs, scoped streaming downloads | **Verified via mocked `boto3` unit tests** (`FakeS3Client`). **Not run against live AWS:** active IAM user returned `AccessDenied` on `s3:ListAllMyBuckets`. |
| **Local Fallback (Non-AWS)** | `InMemoryPlanStore` + `LocalObjectStorageService` when `STORAGE_BACKEND=memory` | **Verified live** end-to-end across REST endpoints & export downloads (explicitly non-durable, memory-only; not AWS persistence). |

---

## Setup, Clean-State Demo & Deployment

### 1. Backend Setup (`backend/`)

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
Copy-Item ..\.env.example .env
uvicorn app.main:app --host 127.0.0.1 --port 8000
```

### 2. Frontend Setup (`frontend/`)

```powershell
cd frontend
npm install
Copy-Item .env.example .env.local
npm run dev -- --host 127.0.0.1 --port 5173
```

### 3. Clean-State Step-by-Step Demo Walkthrough

1. Ensure the backend (`http://127.0.0.1:8000`) and frontend (`http://127.0.0.1:5173`) are running with fresh `STORAGE_BACKEND=memory` state (clear browser `localStorage` key `shaadi_active_plan_id` or click **Switch / Reset** if a prior session exists).
2. Open `http://127.0.0.1:5173` — confirm sidebar reports **Solver API Online**.
3. On **Organizer Dashboard**, click **Load & Optimize Sample Wedding** to load the 48-guest, 6-table *Jaipur Royal Winter Sangeet* dataset and persist Plan `v1`.
4. Open **Venue & Tables**, click **Validate Venue & Capacity**, and inspect warm/heated seats (`28`), VIP stage (`8`), cold/draught (`8`), and wheelchair slots (`6`).
5. Open **Seating Chart**, inspect the zone-grouped layout, and click any table (e.g., `T1`) to verify winter/accessibility solver rationales in the Table Inspector.
6. Open **Optimization Results** to inspect hard-constraint validity (`0` hard violations) and explained soft preference trade-offs.
7. Open **RSVP Reoptimization**, click **Stage Demo RSVP Burst (+10 New Guests, -5 Cancellations)**, keep **Compute real full-reoptimization baseline comparison** checked, and click **Reoptimize Plan (Minimize Guest Movement)**.
8. Inspect the **v1 → v2** comparison cards (`existing_guests_moved`, `tables_affected_count`, calculated movement reduction vs. unconstrained `/seating/optimize`), per-guest movement log, and highlighted seating chart below.
9. Open **Export Plan** and click **Export & Download CSV** and **Export & Download JSON** to verify byte sizes and file downloads.

### 4. Testing & Build Commands

```powershell
# Backend (33 tests)
cd backend
.\.venv\Scripts\python.exe -m pytest -v

# Frontend (6 Vitest tests, oxlint, TypeScript + Vite production build)
cd ..\frontend
npm test
npm run lint
npm run build
```

### 5. Container & Production Deployment Plan

- **Backend Container:** [backend/Dockerfile](backend/Dockerfile) packages FastAPI, OR-Tools, bundled demo dataset (`app/data/winter_sangeet_venue.json`), non-root `appuser`, and `/health` check for **AWS App Runner** or **Amazon ECS (Fargate)**. *(Note: Local Docker CLI 29.7.2 is installed, but the local Docker Desktop engine daemon was stopped during evaluation so container build remains unexecuted locally.)*
- **Frontend Static Hosting:** Deploy `frontend/dist/` (generated by `npm run build`, zero secrets included) to **Amazon S3 + CloudFront** or **AWS Amplify Hosting**, setting build-time `VITE_API_BASE_URL` to your deployed backend HTTPS URL and setting `CORS_ORIGINS` on the backend to your frontend origin.
- **Persistence:** Configure backend environment variables `STORAGE_BACKEND=dynamodb`, `AWS_REGION=ap-south-1`, `AWS_DYNAMODB_TABLE`, and `AWS_S3_BUCKET` with an IAM task role using the least-privilege policy in [docs/aws_architecture.md](docs/aws_architecture.md).

---

## Limitations & Competition vs. Production Boundaries

- **Competition-Demo Ready, Not Full Production Ready:** Authentication/RBAC, multi-tenant organizer accounts, rate limiting, and audit trails are intentionally omitted for hackathon scope.
- **Live AWS Verification:** DynamoDB and S3 adapters were verified against mocked `boto3` errors/conditions, not against live AWS tables/buckets (blocked by IAM permissions).
- **Browser Automation Verification:** Interactive Chrome DevTools visual inspection could not connect because Chrome remote debugging (`DevToolsActivePort`) was unavailable on the test machine; UI flows were verified via Vitest + React Testing Library and live HTTP E2E requests.
- **Three-Minute Judge Demo Script:** See [docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md).

---

## Credits

Built using **FastAPI**, **Pydantic v2**, **Google OR-Tools CP-SAT**, **Uvicorn**, **boto3**, **React**, **TypeScript**, **Vite**, **Tailwind CSS**, **Lucide Icons**, **Pytest**, and **Vitest**. Architecture, code, testing, and documentation were authored with AI coding agent assistance under explicit verification constraints.
