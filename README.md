# Shaadi Seating Solver (Winter Hacks 2026)

A winter-aware seating optimization and minimal-perturbation RSVP reoptimization backend for Indian weddings and large seated banquets, built with **FastAPI**, **Pydantic v2**, and **Google OR-Tools CP-SAT**.

## Capabilities (Phase 1 + Phase 2)

- **Validated Domain Models:** `Guest`, `Table`, `Venue`, `SeatingPreference`, `RsvpChangeRequest`, `GuestPreferenceUpdate`, `StoredSeatingPlan`, `MovementReport`, and `ReoptimizationResult` with strict duplicate-ID, capacity, and cross-reference checks.
- **Winter-Aware CP-SAT Optimizer (`app/optimizer/`):**
  - *Hard constraints:* single table per active guest, physical table capacity, wheelchair accessibility & per-table wheelchair limits, incompatible guest separation, and pinned tables.
  - *Weighted soft preferences:* warm/sheltered seating for elderly guests (heavy cold-draught penalty), nuclear family/companion cohesion, VIP stage/warm placement, and zone preferences.
  - *Minimal-Perturbation RSVP Reoptimization:* Two-stage lexicographic CP-SAT minimizing weighted existing-guest churn first (`Stage 1`), then maximizing winter comfort & family cohesion within that movement bound (`Stage 2`).
- **Independent Plan Validator (`app/services/validator.py`):** Decoupled from OR-Tools; verifies all hard constraints, RSVP invariants (no cancelled guests assigned, all new guests seated, accurate movement counts), and soft preference tradeoffs.
- **Evidence-Based Movement Analysis (`app/services/movement.py`):** Reports exact per-guest deltas and table impact counts without fabricating speculative causes (labels non-attributable moves as `optimization_tradeoff`).
- **REST Endpoints:**
  - `GET /health`
  - `POST /api/v1/venues/validate`
  - `POST /api/v1/seating/optimize`
  - `POST /api/v1/seating/validate`
  - `POST /api/v1/seating/plans` — Create, optimize, and store version `1` of a plan
  - `GET /api/v1/seating/plans/{plan_id}` — Fetch current plan version, active guests, and assignments
  - `POST /api/v1/seating/plans/{plan_id}/rsvp` — Validate and stage RSVP additions/cancellations/updates without mutating active assignments
  - `POST /api/v1/seating/plans/{plan_id}/reoptimize` — Reoptimize staged or inline RSVP changes with minimal perturbation (preserves previous valid plan if infeasible or timed out)

> **Storage Note:** Phase 2 uses `InMemoryPlanStore` (`app/storage/base.py`), which does **not** provide durable persistence across process restarts. AWS DynamoDB & S3 persistence are planned for a later phase.

## Local Setup & Execution

```powershell
cd shaadi-seating-solver\backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
Copy-Item ..\.env.example .env
```

### Run Backend Server

```powershell
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

Interactive OpenAPI docs: `http://127.0.0.1:8000/docs`

### Run Pytest Suite

```powershell
pytest -v
```

### Run Reproducible 400-Guest RSVP Benchmark

```powershell
cd shaadi-seating-solver\backend
$env:PYTHONPATH="."
.\.venv\Scripts\python.exe benchmarks\rsvp_delta_benchmark.py
```

### Build & Run With Docker

```powershell
cd shaadi-seating-solver\backend
docker build -t shaadi-seating-solver:phase2 .
docker run --rm -p 8000:8000 shaadi-seating-solver:phase2
```
