"""
Amazon DynamoDB SeatingPlanStore adapter with optimistic concurrency control.

Uses boto3 DynamoDB low-level or Table client with deterministic JSON payload
serialization and atomic single-item conditional writes to prevent partial writes
and silent concurrent overwrites.
"""

from __future__ import annotations

import json
import logging
from typing import Any, Dict, Optional

from botocore.exceptions import BotoCoreError, ClientError

from app.models.domain import StoredSeatingPlan
from app.storage.aws_client import create_boto3_session
from app.storage.base import (
    OptimisticConcurrencyError,
    SeatingPlanStore,
    StorageServiceError,
)

logger = logging.getLogger(__name__)

_THROTTLE_ERROR_CODES = {
    "ProvisionedThroughputExceededException",
    "ThrottlingException",
    "RequestLimitExceeded",
}


class DynamoDBPlanStore(SeatingPlanStore):
    """Persistent DynamoDB-backed store for versioned seating plans."""

    def __init__(
        self,
        table_name: str,
        dynamodb_client: Optional[Any] = None,
    ) -> None:
        self.table_name = table_name
        if dynamodb_client is not None:
            self._client = dynamodb_client
        else:
            session = create_boto3_session()
            self._client = session.client("dynamodb")

    @staticmethod
    def _serialize_plan(plan: StoredSeatingPlan) -> Dict[str, Dict[str, str]]:
        """
        Deterministically serialize StoredSeatingPlan into a DynamoDB AttributeValue map.
        Keeping the validated Pydantic snapshot in a single atomic item guarantees
        all-or-nothing writes with zero partial-write states.
        """
        payload_dict = plan.model_dump(mode="json")
        canonical_json = json.dumps(payload_dict, sort_keys=True, separators=(",", ":"))
        item: Dict[str, Dict[str, str]] = {
            "plan_id": {"S": plan.plan_id},
            "version": {"N": str(plan.version)},
            "revision": {"N": str(plan.revision)},
            "venue_id": {"S": plan.venue.venue_id},
            "active_guest_count": {"N": str(len(plan.active_guests))},
            "created_at": {"S": plan.created_at.isoformat()},
            "updated_at": {"S": plan.updated_at.isoformat()},
            "plan_json": {"S": canonical_json},
        }
        if plan.owner_id is not None:
            item["owner_id"] = {"S": plan.owner_id}
        if plan.pending_cold_wave_proposal is not None:
            item["pending_proposal_id"] = {"S": plan.pending_cold_wave_proposal.proposal_id}
        return item

    @staticmethod
    def _deserialize_item(item: Dict[str, Any]) -> StoredSeatingPlan:
        raw_json = item.get("plan_json", {}).get("S")
        if not raw_json:
            raise StorageServiceError("DynamoDB item missing required 'plan_json' payload.")
        return StoredSeatingPlan.model_validate_json(raw_json)

    def save_plan(
        self,
        plan: StoredSeatingPlan,
        expected_version: Optional[int] = None,
        expected_revision: Optional[int] = None,
        expected_pending_proposal_id: Optional[str] = None,
        require_no_pending_proposal: bool = False,
    ) -> None:
        if require_no_pending_proposal and expected_pending_proposal_id is not None:
            raise ValueError("Cannot require both no pending proposal and a specific expected_pending_proposal_id.")

        item = self._serialize_plan(plan)
        put_kwargs: Dict[str, Any] = {
            "TableName": self.table_name,
            "Item": item,
        }

        if expected_version is None and expected_revision is None:
            if plan.version != 1 or plan.revision != 1:
                raise OptimisticConcurrencyError(
                    f"Creating plan '{plan.plan_id}' requires version=1 and revision=1, "
                    f"got version={plan.version}, revision={plan.revision}."
                )
            put_kwargs["ConditionExpression"] = "attribute_not_exists(plan_id)"
        else:
            cond_parts = ["attribute_exists(plan_id)"]
            attr_names: Dict[str, str] = {}
            attr_values: Dict[str, Dict[str, str]] = {}

            if expected_version is not None:
                cond_parts.append("#ver = :expected_version")
                attr_names["#ver"] = "version"
                attr_values[":expected_version"] = {"N": str(expected_version)}

            if expected_revision is not None:
                attr_names["#rev"] = "revision"
                attr_values[":expected_revision"] = {"N": str(expected_revision)}
                if expected_revision == 1:
                    cond_parts.append("(#rev = :expected_revision OR attribute_not_exists(#rev))")
                else:
                    cond_parts.append("#rev = :expected_revision")

            if require_no_pending_proposal:
                attr_names["#ppid"] = "pending_proposal_id"
                cond_parts.append("attribute_not_exists(#ppid)")
            elif expected_pending_proposal_id is not None:
                attr_names["#ppid"] = "pending_proposal_id"
                attr_values[":expected_proposal_id"] = {"S": expected_pending_proposal_id}
                cond_parts.append("#ppid = :expected_proposal_id")

            put_kwargs["ConditionExpression"] = " AND ".join(cond_parts)
            if attr_names:
                put_kwargs["ExpressionAttributeNames"] = attr_names
            if attr_values:
                put_kwargs["ExpressionAttributeValues"] = attr_values

        try:
            self._client.put_item(**put_kwargs)
        except ClientError as exc:
            err = exc.response.get("Error", {})
            code = err.get("Code", "UnknownClientError")
            msg = err.get("Message", str(exc))
            if code == "ConditionalCheckFailedException":
                raise OptimisticConcurrencyError(
                    f"Optimistic concurrency conflict saving plan '{plan.plan_id}' "
                    f"(expected_version={expected_version}, expected_revision={expected_revision}, "
                    f"expected_pending_proposal_id={expected_pending_proposal_id}, "
                    f"new_version={plan.version}, new_revision={plan.revision})."
                ) from exc
            if code in _THROTTLE_ERROR_CODES:
                logger.warning("DynamoDB throttled write for plan %s: %s", plan.plan_id, code)
                raise StorageServiceError(
                    f"DynamoDB request throttled while saving plan '{plan.plan_id}': {code}"
                ) from exc
            logger.error("DynamoDB ClientError saving plan %s (%s): %s", plan.plan_id, code, msg)
            raise StorageServiceError(
                f"DynamoDB error saving plan '{plan.plan_id}' ({code}): {msg}"
            ) from exc
        except BotoCoreError as exc:
            logger.error("DynamoDB BotoCoreError saving plan %s: %s", plan.plan_id, exc)
            raise StorageServiceError(
                f"AWS connection/SDK error saving plan '{plan.plan_id}': {exc}"
            ) from exc

    def get_plan(self, plan_id: str) -> Optional[StoredSeatingPlan]:
        try:
            resp = self._client.get_item(
                TableName=self.table_name,
                Key={"plan_id": {"S": plan_id}},
                ConsistentRead=True,
            )
        except ClientError as exc:
            err = exc.response.get("Error", {})
            code = err.get("Code", "UnknownClientError")
            msg = err.get("Message", str(exc))
            if code in _THROTTLE_ERROR_CODES:
                raise StorageServiceError(
                    f"DynamoDB request throttled while reading plan '{plan_id}': {code}"
                ) from exc
            raise StorageServiceError(
                f"DynamoDB error retrieving plan '{plan_id}' ({code}): {msg}"
            ) from exc
        except BotoCoreError as exc:
            raise StorageServiceError(
                f"AWS connection/SDK error retrieving plan '{plan_id}': {exc}"
            ) from exc

        item = resp.get("Item")
        if not item:
            return None
        return self._deserialize_item(item)

    def clear(self) -> None:
        raise NotImplementedError(
            "DynamoDBPlanStore does not support bulk clear() to protect persistent data."
        )
