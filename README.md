# Shaadi Seating Solver (Winter Hacks 2026)

A winter-aware seating optimization, minimal-perturbation RSVP reoptimization, and AWS-backed persistence/export backend for Indian weddings and large seated banquets, built with **FastAPI**, **Pydantic v2**, **Google OR-Tools CP-SAT**, and **boto3**.

## Capabilities (Phases 1–3)

- **Validated Domain Models:** `Guest`, `Table`, `Venue`, `SeatingPreference`, `RsvpChangeRequest`, `GuestPreferenceUpdate`, `StoredSeatingPlan`, `MovementReport`, and `ReoptimizationResult`.
- **Winter-Aware CP-SAT Optimizer (`app/optimizer/`):** Hard capacity/wheelchair/incompatibility/pin constraints + weighted winter warmth, family cohesion, and VIP preferences + two-stage lexicographic minimal-perturbation RSVP reoptimization.
- **Independent Validator (`app/services/validator.py`):** Decoupled from OR-Tools; verifies hard constraints, RSVP invariants, and soft tradeoffs.
- **Persistence Adapters (`app/storage/`):**
  - `InMemoryPlanStore` (`STORAGE_BACKEND=memory`) — local dev & isolated tests (non-durable).
  - `DynamoDBPlanStore` (`STORAGE_BACKEND=dynamodb`) — persistent versioned plans with DynamoDB conditional-write optimistic concurrency control (`409 Conflict` on stale updates).
- **Private S3 Guest CSV & Plan Exports (`app/storage/s3_service.py`):** Validates `.csv` extension/MIME/size/UTF-8, generates UUID-safe private keys (`AES256`), and returns presigned URLs or streaming downloads.

## REST Endpoints

- `GET /health`
- `GET /api/v1/demo/sample-event` — Load sample Jaipur winter sangeet venue & guest dataset
- `POST /api/v1/venues/validate`
- `POST /api/v1/seating/optimize`
- `POST /api/v1/seating/validate`
- `POST /api/v1/seating/plans` — Create & store plan v1
- `GET /api/v1/seating/plans/{plan_id}` — Fetch current plan version
- `POST /api/v1/seating/plans/{plan_id}/rsvp` — Stage RSVP additions/cancellations/updates
- `POST /api/v1/seating/plans/{plan_id}/reoptimize` — Minimal-perturbation reoptimization
- `POST /api/v1/guests/upload-csv` — Upload validated guest CSV privately to S3
- `POST /api/v1/guests/import` — Import & validate guest records from `s3_key` or `csv_content`
- `POST /api/v1/seating/plans/{plan_id}/export` — Export plan (`csv` or `json`) to S3
- `GET /api/v1/seating/plans/{plan_id}/exports/download` — Presigned URL or streaming download

## Local Development Setup

```powershell
cd shaadi-seating-solver\backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
Copy-Item ..\.env.example .env
```

### Configuration (`.env`)

- `STORAGE_BACKEND=memory` (set to `dynamodb` for AWS DynamoDB persistence)
- `AWS_REGION=ap-south-1`
- `AWS_DYNAMODB_TABLE=shaadi-seating-plans`
- `AWS_S3_BUCKET=<your-private-s3-bucket>`
- `AWS_PROFILE=` (optional local CLI profile; uses standard boto3 credential chain when unset)

See [docs/aws_architecture.md](docs/aws_architecture.md) for deployment prerequisites, required IAM permissions, security controls, and expected Free Tier costs.

### Run Server & Tests

```powershell
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
pytest -v
```

### Run Reproducible 400-Guest RSVP Benchmark

```powershell
$env:PYTHONPATH="."
.\.venv\Scripts\python.exe benchmarks\rsvp_delta_benchmark.py
```

## Frontend Setup & Execution (Phase 4)

The responsive React + TypeScript + Vite organizer dashboard lives in `frontend/` and connects directly to the FastAPI backend via `VITE_API_BASE_URL` (no optimizer logic is duplicated in JavaScript, and no AWS credentials are stored in the frontend).

### Pages Implemented

1. **Organizer Dashboard:** Event/venue overview, active guest & accessibility capacity metrics, pending RSVP alerts, sample demo loader, and plan restoration via `plan_id`.
2. **Venue & Tables:** Winter comfort zone inspection (`warm_heated`, `vip_stage`, `sheltered_neutral`, `cold_draught`), heating/draught/wheelchair slot breakdown, and live `POST /api/v1/venues/validate` checks.
3. **Guest Management:** Searchable roster, add/edit preference modal, incompatibility selection, RSVP cancellation, and S3-backed CSV upload/import.
4. **Interactive Seating Chart:** Illustrative zone-grouped visual layout with legend, table occupancy bars, and clickable Table Inspector with solver rationales.
5. **Optimization Results:** Hard-constraint validity banner, solver status, solve duration, objective value, diagnostics, and soft preference trade-off explanations.
6. **RSVP Reoptimization Demo (Flagship):** Stage `+10 / -5` or custom RSVP bursts, run minimal-perturbation CP-SAT reoptimization (`vN -> vN+1`), measure real movement reduction vs. unconstrained full reoptimization, inspect guest transitions, and view affected tables/moved guests highlighted on the chart.
7. **Export Plan:** Generate & download CSV and JSON seating exports via backend presigned/streaming download endpoints.

### Run Frontend Dev Server, Build & Tests

```powershell
cd shaadi-seating-solver\frontend
npm install
Copy-Item .env.example .env.local
npm run dev
```

Run automated Vitest tests and production build:

```powershell
npm test
npm run lint
npm run build
```
