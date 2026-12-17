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
        return {
            "plan_id": {"S": plan.plan_id},
            "version": {"N": str(plan.version)},
            "venue_id": {"S": plan.venue.venue_id},
            "active_guest_count": {"N": str(len(plan.active_guests))},
            "created_at": {"S": plan.created_at.isoformat()},
            "updated_at": {"S": plan.updated_at.isoformat()},
            "plan_json": {"S": canonical_json},
        }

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
    ) -> None:
        item = self._serialize_plan(plan)
        put_kwargs: Dict[str, Any] = {
            "TableName": self.table_name,
            "Item": item,
        }

        if expected_version is None:
            if plan.version != 1:
                raise OptimisticConcurrencyError(
                    f"Creating plan '{plan.plan_id}' requires version=1, got {plan.version}."
                )
            put_kwargs["ConditionExpression"] = "attribute_not_exists(plan_id)"
        else:
            put_kwargs["ConditionExpression"] = (
                "attribute_exists(plan_id) AND #ver = :expected_version"
            )
            put_kwargs["ExpressionAttributeNames"] = {"#ver": "version"}
            put_kwargs["ExpressionAttributeValues"] = {
                ":expected_version": {"N": str(expected_version)}
            }

        try:
            self._client.put_item(**put_kwargs)
        except ClientError as exc:
            err = exc.response.get("Error", {})
            code = err.get("Code", "UnknownClientError")
            msg = err.get("Message", str(exc))
            if code == "ConditionalCheckFailedException":
                raise OptimisticConcurrencyError(
                    f"Optimistic concurrency conflict saving plan '{plan.plan_id}' "
                    f"(expected_version={expected_version}, new_version={plan.version})."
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
