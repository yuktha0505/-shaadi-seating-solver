# Shaadi Seating Solver (Winter Hacks 2026)

A winter-aware seating optimization backend for Indian weddings and large seated banquets, built with **FastAPI**, **Pydantic v2**, and **Google OR-Tools CP-SAT**.

## Phase 1 Capabilities

- **Validated Domain Models:** `Guest`, `Table`, `Venue`, `SeatingPreference`, `SeatingAssignment`, `SeatingPlan`, and `OptimizationResult` with strict duplicate-ID, capacity, and cross-reference checks.
- **Winter-Aware CP-SAT Optimizer (`app/optimizer/`):**
  - *Hard constraints:* single table per guest, physical table capacity, wheelchair accessibility & per-table wheelchair limits, incompatible guest separation, and pinned tables.
  - *Weighted soft preferences:* warm/sheltered seating for elderly guests (with heavy cold-draught penalty), nuclear family/companion cohesion, VIP stage/warm placement, and zone preferences.
  - *Preflight & Warm-Start:* fast $O(N)$ bounds checks and greedy hint initialization.
- **Independent Plan Validator (`app/services/validator.py`):** Decoupled from OR-Tools; verifies every hard constraint and audits soft preference tradeoffs (`VALID`, `VALID_WITH_SOFT_VIOLATIONS`, `INVALID_HARD_CONSTRAINTS`, `INFEASIBLE`, `SOLVER_TIMEOUT_OR_UNKNOWN`).
- **REST Endpoints:**
  - `GET /health`
  - `POST /api/v1/venues/validate`
  - `POST /api/v1/seating/optimize`
  - `POST /api/v1/seating/validate`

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

### Test With Sample Indian Winter Wedding Data

```powershell
Invoke-RestMethod -Uri "http://127.0.0.1:8000/api/v1/seating/optimize" `
  -Method Post -ContentType "application/json" `
  -InFile ..\sample_data\winter_sangeet_venue.json
```

### Run Pytest Suite

```powershell
pytest -v
```

### Build & Run With Docker

```powershell
cd shaadi-seating-solver\backend
docker build -t shaadi-seating-solver:phase1 .
docker run --rm -p 8000:8000 shaadi-seating-solver:phase1
```
