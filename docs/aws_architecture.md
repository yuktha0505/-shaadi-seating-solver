# Shaadi Seating Solver — AWS Architecture & Deployment Reference

**Status:** Deployed & Verified (December 20, 2026) — Region `ap-south-1`

---

## Deployed Production Architecture

```text
Browser (https://shaadi-seating-solver.vercel.app)
   ├── Authentication ──► Amazon Cognito (Hosted UI Authorization Code + PKCE S256)
   └── API Requests (Bearer Access JWT)
          │
          ▼
AWS ECS Express Mode (service: shaadi-seating-backend-448c, region: ap-south-1)
   ├── Endpoint: https://sh-4ed41e8593cf4db381dc031427343335.ecs.ap-south-1.on.aws
   ├── Container Image: Amazon ECR (repository: shaadi-seating-backend, linux/amd64)
   ├── Compute: FastAPI + Pydantic v2 + OR-Tools CP-SAT + Independent Validator
   │
   ├── JWT Key Verification ──► Cognito JWKS HTTPS endpoint (RS256 public keys, cached)
   ├── Plan Persistence ────► Amazon DynamoDB (table: shaadi-seating-plans-test)
   └── Uploads & Exports ───► Amazon S3 (bucket: shaadi-seating-data-[account-id]-ap-south-1-test)
```

### Component Division of Responsibilities

1. **Frontend Hosting (Vercel — `https://shaadi-seating-solver.vercel.app`):**
   - Hosts the static Vite/React/TypeScript SPA (`frontend/dist/`).
   - Executes Cognito Authorization Code + PKCE (`S256`) login/logout via `oidc-client-ts` and persists user-scoped plan references in browser storage keyed by Cognito subject (`sub`).
   - Attaches `Authorization: Bearer <access_token>` only to backend API requests (explicitly blocked from external/presigned S3 URLs and protocol-relative paths in `frontend/src/api/client.ts`).
2. **Authentication (Amazon Cognito — `ap-south-1`):**
   - Authenticates organizer users via Cognito Hosted UI using a public SPA client (no client secret) and scopes `openid email profile`.
   - Backend `app/core/auth.py` validates incoming Bearer tokens locally using Cognito's public JWKS HTTPS endpoint (`RS256` signature, issuer, expiration, `token_use == "access"`, `client_id`, and non-empty `sub`) without requiring Cognito IAM API permissions on the ECS task role.
3. **Backend Compute & Image Registry (AWS ECS Express Mode + Amazon ECR — `ap-south-1`):**
   - Container image is stored in Amazon ECR repository `shaadi-seating-backend` (`backend/Dockerfile`, non-root `appuser`, port `8000`, container `HEALTHCHECK` on `/health`).
   - Runs as ECS Express Mode service `shaadi-seating-backend-448c` serving HTTPS at `https://sh-4ed41e8593cf4db381dc031427343335.ecs.ap-south-1.on.aws`.
   - Hosts both FastAPI HTTP handling and OR-Tools CP-SAT C++ workers (`num_workers=4`) in-process (avoiding AWS Lambda cold-start and native dependency packaging limits).
   - Enforces fail-closed auth startup validation (`app/core/config.py`): outside local `APP_ENV=development` with `STORAGE_BACKEND=memory`, `AUTH_ENABLED=false` is forbidden and missing Cognito configuration aborts startup.
4. **Plan State Persistence (Amazon DynamoDB — `shaadi-seating-plans-test`):**
   - Table `shaadi-seating-plans-test` in `ap-south-1` (`PAY_PER_REQUEST` billing mode, string partition key `plan_id`).
   - `app/storage/dynamodb_store.py` writes atomic single-item snapshots containing `plan_id`, `owner_id`, `version`, `revision`, `venue_id`, `active_guest_count`, `created_at`, `updated_at`, optional `pending_proposal_id`, and canonical `plan_json`.
   - Reads use `ConsistentRead=True` so refreshes immediately after mutations reflect committed state.
5. **Private Object Storage (Amazon S3 — `shaadi-seating-data-[account-id]-ap-south-1-test`):**
   - Private S3 bucket in `ap-south-1` configured with Block Public Access, server-side `AES256` (`SSE-S3`) encryption, and CORS (`AllowedMethods: GET, HEAD`, `AllowedHeaders: *`) permitting the production Vercel origin (`https://shaadi-seating-solver.vercel.app`) as well as local development origins (`http://localhost:5173`, `http://127.0.0.1:5173`).
   - `app/storage/s3_service.py` uses regional SigV4 virtual-hosted addressing (`signature_version="s3v4"`, `addressing_style="virtual"`).

---

## Deployed AWS Resource Summary

| Tier | Service | Resource Identifier / Endpoint | Configuration Highlights |
|---|---|---|---|
| **Frontend** | Vercel | `https://shaadi-seating-solver.vercel.app` | Static Vite production build; build-time API & Cognito config |
| **Auth** | Amazon Cognito | Region `ap-south-1` | Public SPA client (Authorization Code + PKCE `S256`); RS256 JWKS verification on backend |
| **Compute** | AWS ECS Express Mode | `shaadi-seating-backend-448c` | Managed HTTPS entrypoint; runs FastAPI + OR-Tools CP-SAT on port `8000`; `/health` check |
| **Registry** | Amazon ECR | `shaadi-seating-backend` (`ap-south-1`) | Stores Linux `amd64` backend container image built from `backend/Dockerfile` |
| **Database** | Amazon DynamoDB | `shaadi-seating-plans-test` (`ap-south-1`) | Partition key `plan_id` (`S`), `PAY_PER_REQUEST`, single-item atomic snapshots |
| **Storage** | Amazon S3 | `shaadi-seating-data-[account-id]-ap-south-1-test` (`ap-south-1`) | Private `AES256` objects, owner-scoped CSV uploads & CSV/JSON exports, CORS (`GET`, `HEAD`, `*`) for Vercel + local dev |

---

## Security, Least Privilege & Concurrency Controls

### IAM Role Separation & Credential Handling
- **No Hardcoded Secrets:** `app/storage/aws_client.py` initializes `boto3.Session(region_name=cfg.aws_region)` from the standard AWS credential chain (ECS Task Role in production, or explicit CLI profile only in local test sessions).
- **Least-Privilege Application Runtime Policy Pattern:**
  The ECS application task role only needs table-scoped DynamoDB item read/write actions (`dynamodb:GetItem`, `dynamodb:PutItem`) on `shaadi-seating-plans-test` and bucket-object read/write actions (`s3:GetObject`, `s3:PutObject`) on `shaadi-seating-data-[account-id]-ap-south-1-test/*`—no `Scan`, `Query`, `DeleteTable`, `ListAllMyBuckets`, `DeleteObject`, or Cognito IAM actions are required at runtime:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "DynamoDBRuntimePlanReadWrite",
      "Effect": "Allow",
      "Action": [
        "dynamodb:PutItem",
        "dynamodb:GetItem"
      ],
      "Resource": "arn:aws:dynamodb:ap-south-1:<account-id>:table/shaadi-seating-plans-test"
    },
    {
      "Sid": "S3RuntimeUploadAndExportObjects",
      "Effect": "Allow",
      "Action": [
        "s3:PutObject",
        "s3:GetObject"
      ],
      "Resource": "arn:aws:s3:::shaadi-seating-data-[account-id]-ap-south-1-test/*"
    }
  ]
}
```

### Multi-Tenant Isolation & Concurrency Guarantees
- **Server-Assigned IDs & Ownership Enforcement:** When authentication is active, `create_stored_plan` rejects client-supplied `plan_id` values (`422`) and generates `plan-{uuid4().hex}` bound to `owner_id = actor.sub`. Nonexistent, foreign-owned, and legacy ownerless plans return identical `404 Not Found` responses (`app/services/seating_service.py`).
- **Optimistic Concurrency Control (`409 Conflict`):**
  - Plan creation requires `version == 1`, `revision == 1`, and `ConditionExpression="attribute_not_exists(plan_id)"`.
  - Subsequent mutations (RSVP staging, reoptimization, Cold Wave proposal generation, approval, and rejection) enforce conditional checks over `#ver = :expected_version`, `#rev = :expected_revision`, and pending-proposal state (`pending_proposal_id`), throwing `OptimisticConcurrencyError` → HTTP `409 Conflict` on stale updates.
  - Failed (`INFEASIBLE` / timeout) solves never write to DynamoDB.
- **S3 Path Isolation & Upload Validation:**
  - Uploads enforce `.csv` extension, allowed MIME types, UTF-8 decoding, and `max_csv_upload_bytes` (default 5 MB).
  - Keys are owner-scoped (`uploads/guests/{safe_owner}/{uuid}_{stem}.csv` and `exports/{safe_owner}/{safe_plan}/v{version}/r{revision}_{uuid}_seating.{ext}`) and checked by `verify_guest_upload_key_scope` / `verify_export_key_scope` before any S3 read or presigned URL generation.

---

## Verification Scope (Live Production vs. Mocked Tests vs. Unverified)

### 1. Verified Live in Production (December 20, 2026)
- `GET /health` on `shaadi-seating-backend-448c` returned HTTP `200` confirming `storage_backend: "dynamodb"`.
- End-to-end Cognito Hosted UI sign-in, authenticated dashboard rendering, unauthenticated `401` API rejection, and logout/session clearing worked across the Vercel frontend and ECS backend.
- Authenticated plan creation, retrieval, updates, guest management, RSVP persistence, and browser-refresh reloads succeeded against DynamoDB table `shaadi-seating-plans-test`.
- Live 48-guest sample seating optimization completed in `34.26 ms` returning `VALID_WITH_SOFT_VIOLATIONS` (hard constraints passed with soft preference trade-offs surfaced).
- Cold Wave workspace and pending proposal views plus physical venue zones loaded in the UI.
- CSV upload, CSV preview/validation, CSV export, and JSON export succeeded against S3 bucket `shaadi-seating-data-[account-id]-ap-south-1-test` after configuring bucket CORS for `https://shaadi-seating-solver.vercel.app`.

### 2. Verified via Automated Mocked / Offline Tests
- **Backend Pytest suite (99 tests collected):** Covers `FakeDynamoDBClient` (`ConditionalCheckFailedException`, throttling, consistent reads), `FakeS3Client` (upload validation, owner-scoped key isolation, virtual-hosted `s3v4` presigned URL formatting, streaming downloads), offline `RS256` JWT validation, fail-closed startup checks, 4-stage Cold Wave invariants, and CSV export parity.
- **Frontend Vitest suite (75 tests across 6 files):** Covers mocked OIDC + `<StrictMode>` callback deduplication, user-isolated storage, external URL Bearer-token stripping, Cold Wave proposal review & `409` recovery, RSVP locks, and CSV/JSON export controls.

### 3. Not Verified Live in Production / Not Guaranteed
- Final CSV import/commit into an active seating plan was **not** verified end-to-end in live production (only CSV upload and preview/validation were verified).
- Full live Cold Wave proposal approval/rejection mutation in production, automated 60-minute access-token expiry/silent refresh, and live multi-user cross-tenant rejection probes were **not** claimed verified live.
- No production SLA, autoscaling throughput benchmark, automated backup/PITR guarantee, CloudWatch alarm configuration, or AWS cost estimate is claimed for this hackathon deployment.
