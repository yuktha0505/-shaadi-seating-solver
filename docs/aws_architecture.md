# Shaadi Seating Solver — AWS Architecture & Deployment Guide (Phase 3)

## Overview

FastAPI + Google OR-Tools CP-SAT runs on the backend compute tier (local, container, or ECS/App Runner—**not** AWS Lambda for the primary web server), integrating with two managed AWS persistence services via `boto3`:

1. **Amazon DynamoDB (`app/storage/dynamodb_store.py`)** — Persistent versioned `StoredSeatingPlan` storage with optimistic concurrency control.
2. **Amazon S3 (`app/storage/s3_service.py`)** — Private encrypted storage for uploaded guest CSV files and generated seating-plan CSV/JSON exports.

---

## Proposed AWS Resources (Awaiting Approval Before Creation)

| Resource | Proposed Name | Region | Configuration | Expected Monthly Cost |
|---|---|---|---|---|
| **DynamoDB Table** | `shaadi-seating-plans` | `ap-south-1` | Partition Key: `plan_id` (`S`), Billing: `PAY_PER_REQUEST` (On-Demand), PITR optional | **$0.00** within AWS Free Tier (25 GB storage, 25 WCU/RCU equivalent); ~$0.01–$0.10/mo at hackathon scale |
| **S3 Bucket** | `shaadi-seating-data-<account>-ap-south-1` | `ap-south-1` | Block Public Access = **ON**, Default Encryption = **AES-256 (SSE-S3)**, Lifecycle expire `uploads/` & `exports/` after 7 days | **$0.00** within AWS Free Tier (5 GB, 20k GET, 2k PUT); <$0.05/mo beyond |

---

## Minimum Required IAM Permissions (Least Privilege)

Note: Pre-deployment inspection on `2026-12-17` verified `STS GetCallerIdentity` for `arn:aws:iam::468172542753:user/Yuktha`, while `dynamodb:ListTables` and `s3:ListAllMyBuckets` returned `AccessDenied`. Attach a scoped policy before live AWS integration testing:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "DynamoDBPlanPersistence",
      "Effect": "Allow",
      "Action": [
        "dynamodb:PutItem",
        "dynamodb:GetItem",
        "dynamodb:DescribeTable"
      ],
      "Resource": "arn:aws:dynamodb:ap-south-1:468172542753:table/shaadi-seating-plans"
    },
    {
      "Sid": "S3PrivateGuestAndExportObjects",
      "Effect": "Allow",
      "Action": [
        "s3:PutObject",
        "s3:GetObject",
        "s3:DeleteObject"
      ],
      "Resource": "arn:aws:s3:::shaadi-seating-data-468172542753-ap-south-1/*"
    }
  ]
}
```

---

## Security & Concurrency Guarantees

- **Zero Hardcoded Credentials:** `app/storage/aws_client.py` uses `boto3.Session` with the standard credential provider chain (IAM role, environment variables, or optional `AWS_PROFILE` when explicitly set).
- **Optimistic Concurrency Control:**
  - Plan creation (`version=1`) enforces `ConditionExpression="attribute_not_exists(plan_id)"`.
  - RSVP staging & reoptimization updates enforce `ConditionExpression="attribute_exists(plan_id) AND #ver = :expected_version"`.
  - Conflicts throw `OptimisticConcurrencyError` → HTTP `409 Conflict`, preventing silent overwrites.
  - Failed (`INFEASIBLE` / `UNKNOWN`) reoptimizations never write to DynamoDB, preserving the previous valid plan.
- **S3 Privacy & Input Sanitization:**
  - All objects uploaded without public ACLs and with `ServerSideEncryption="AES256"`.
  - User filenames are stripped (`Path(name).name`), sanitized to `[a-zA-Z0-9_-]`, and prefixed with a UUID (`uploads/guests/{uuid}_{name}.csv`, `exports/{plan_id}/v{version}/{uuid}_seating.{ext}`).
  - Downloads enforce `exports/{safe_plan_id}/` prefix checks and either stream privately or issue 300-second presigned URLs.

---

## Verification Boundary (Mocked vs. Real AWS)

- **Mocked Tests (`32 passed`):** Covered via `FakeDynamoDBClient` and `FakeS3Client` simulating `ConditionalCheckFailedException`, `ProvisionedThroughputExceededException`, `NoSuchKey`, presigned URLs, and streaming downloads.
- **Real AWS Persistence:** **Not yet executed** — awaiting user approval of resource names/cost and IAM permissions on `shaadi-seating-plans` and S3 bucket.
