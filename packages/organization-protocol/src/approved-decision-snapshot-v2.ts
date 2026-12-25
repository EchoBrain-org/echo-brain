import type { OrganizationRecordApprovalPayloadV1 } from "./contracts.js";
import {
  assertOrganizationRecordApprovalPayload,
  MAX_ORGANIZATION_RECORD_DOCUMENT_BYTES,
} from "./record-payload.js";
import { assertText, exactObject } from "./validation-support.js";
import { organizationProtocolValidationFailure } from "./validation-error.js";

export const APPROVED_DECISION_SNAPSHOT_V2_KIND =
  "echo-approved-decision-snapshot-v2" as const;

const APPROVED_DECISION_SNAPSHOT_KEYS = [
  "schema_version",
  "kind",
  "approval_id",
  "approved_payload",
] as const;

/**
 * The approved decision snapshot v2 has always accepted any number in its
 * plain JSON check and left NaN and Infinity for canonicalSnapshot to reject.
 */
const REQUIRE_FINITE_JSON_NUMBERS = false;

export interface ApprovedDecisionSnapshotV2 {
  readonly schema_version: 2;
  readonly kind: typeof APPROVED_DECISION_SNAPSHOT_V2_KIND;
  readonly approval_id: string;
  readonly approved_payload: OrganizationRecordApprovalPayloadV1;
}

function fail(message: string): never {
  return organizationProtocolValidationFailure(message);
}

export function validateApprovedDecisionSnapshotV2(
  value: unknown,
): ApprovedDecisionSnapshotV2 {
  const snapshot = exactObject(
    value,
    APPROVED_DECISION_SNAPSHOT_KEYS,
    "Approved decision snapshot v2",
    MAX_ORGANIZATION_RECORD_DOCUMENT_BYTES,
    REQUIRE_FINITE_JSON_NUMBERS,
  );
  if (snapshot.schema_version !== 2 || snapshot.kind !== APPROVED_DECISION_SNAPSHOT_V2_KIND) {
    fail("Approved decision snapshot v2 has an unsupported envelope");
  }
  assertText(snapshot.approval_id, "Approved decision snapshot v2 approval_id");
  assertOrganizationRecordApprovalPayload(
    snapshot.approved_payload,
    "Approved decision snapshot v2 approved_payload",
  );
  return snapshot as unknown as ApprovedDecisionSnapshotV2;
}
