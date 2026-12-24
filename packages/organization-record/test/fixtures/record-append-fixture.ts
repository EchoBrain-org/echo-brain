import type { Sha256Digest } from "@echo-brain/federation-protocol";
import {
  APPROVAL_DECISION_FIELD_V2,
  APPROVAL_DECISION_REF_KIND_V2,
  approvalRecordIdV2,
  validateApprovalDecisionRecordInputV2,
} from "../../../organization-protocol/src/approval-decision-record-input-v2.js";
import { createRecordEnvelopeFactoryV4, createRecordReceiptFactoryV2 } from "../../../organization-protocol/src/record-append-factories-v4.js";
import type { RecordInputCodecRegistryV4 } from "../../../organization-protocol/src/record-input-codec-v4.js";
import {
  COORDINATES,
  RECORD_INPUT_CODECS,
  approvalDecision,
  processorProvenance,
  sourceProvenance,
  type ApprovalDecisionOptions,
  type TestAuthority,
} from "../../../organization-protocol/test/fixtures/record-v4-fixture.js";
import { projectApprovedMeetingPolicyFactsV1 } from "../../src/application/approved-meeting-policy-projection-v1.js";
import { RESTRICTED_REVIEWER_PERSON_POLICY_ID } from "../../src/application/person-policy-fact-contracts-v2.js";
import {
  createRecordPolicyFactProjectorRegistryV1,
  type RecordPolicyFactEnvelopeV1,
  type RecordPolicyFactProjectorV1,
} from "../../src/application/record-policy-fact-projection-v1.js";
import type { AppendV4RecordInput, V4ReceiptFactory } from "../../src/log/record-log-v4-append.js";
import { openOrganizationRecordDatabase } from "../../src/persistence/open-organization-record-database.js";
import { applyOrganizationRecordLogBaselineV6 } from "../../src/persistence/record-log-baseline.js";

export {
  COORDINATES,
  FIXTURE_PROJECT_ID,
  RECORD_INPUT_CODECS,
  approvalDecision,
  approvedSnapshot,
  processorProvenance,
  sourceProvenance,
  testAuthority as protocolAuthority,
} from "../../../organization-protocol/test/fixtures/record-v4-fixture.js";
export type ProtocolAuthority = Pick<TestAuthority, "pinned" | "sign">;

export function database(): ReturnType<typeof openOrganizationRecordDatabase> {
  const value = openOrganizationRecordDatabase(":memory:");
  applyOrganizationRecordLogBaselineV6(value);
  value
    .prepare(
      `INSERT INTO organization_record_log_metadata (
    singleton, authority_id, organization_id, state_lineage_id, created_at
  ) VALUES (1, ?, ?, ?, ?)`,
    )
    .run(
      COORDINATES.authority_id,
      COORDINATES.organization_id,
      COORDINATES.state_lineage_id,
      "2026-08-21T12:00:00.000Z",
    );
  return value;
}

/**
 * A neutral policy projector for approval-decision records. The Authority's
 * projector (approval-decision-projection-v1.ts) also re-checks the decision
 * witness; this one derives the same facts from the verified reference alone,
 * so the record log is tested without the Authority.
 */
export function approvalDecisionTestProjector(): RecordPolicyFactProjectorV1 {
  const parse = (envelope: RecordPolicyFactEnvelopeV1) => validateApprovalDecisionRecordInputV2({
    [APPROVAL_DECISION_FIELD_V2]: envelope.body.human_act_resolution_ref,
    event: envelope.body.event,
  });
  return Object.freeze({
    matches: (envelope: RecordPolicyFactEnvelopeV1) =>
      (envelope.body.human_act_resolution_ref as { readonly kind?: unknown }).kind === APPROVAL_DECISION_REF_KIND_V2,
    policyBinding(envelope: RecordPolicyFactEnvelopeV1) {
      const { event } = parse(envelope);
      return { policy_id: event.policy_id, policy_contract_sha256: event.policy_contract_sha256 };
    },
    project(input: Parameters<RecordPolicyFactProjectorV1["project"]>[0]) {
      const parsed = parse(input.envelope);
      return projectApprovedMeetingPolicyFactsV1({ ...input, event: parsed.event, reference: parsed.approval_decision_ref_v2 });
    },
  });
}

export const RECORD_POLICY_PROJECTORS = createRecordPolicyFactProjectorRegistryV1([approvalDecisionTestProjector()]);

export function recordApprovalId(proposal_approval_id: string, projects: readonly string[] = []): string {
  return approvalRecordIdV2(proposal_approval_id, projects);
}

/** The publisher's own receipt factory, which can also count its signatures and stop before one. */
export function receiptFactory(
  authority: ProtocolAuthority,
  options: {
    readonly sign_calls: { value: number };
    readonly fail_sign?: boolean;
    readonly state_lineage_id?: string;
  },
  codecs: RecordInputCodecRegistryV4 = RECORD_INPUT_CODECS,
): V4ReceiptFactory {
  const factory = createRecordReceiptFactoryV2({
    pinned_authority: authority.pinned, state_lineage_id: options.state_lineage_id ?? COORDINATES.state_lineage_id, sign: authority.sign, codecs });
  return {
    ...factory,
    async sign(input) {
      options.sign_calls.value += 1;
      if (options.fail_sign) throw new Error("signer stopped after append commit");
      return factory.sign(input);
    },
  };
}

/** `approval_id` is the decided proposal's; the record is appended under its destination's derived approval id. */
export function appendInput({ authority, approval_id, envelope_calls, receipt, semantic_idempotency_key, ...options }: {
  readonly authority: ProtocolAuthority;
  readonly approval_id?: string;
  readonly envelope_calls?: { value: number };
  readonly receipt?: V4ReceiptFactory;
  readonly semantic_idempotency_key?: Sha256Digest;
} & Partial<Omit<ApprovalDecisionOptions, "proposal_approval_id">>): AppendV4RecordInput {
  const { approval_decision_ref_v2, event, semantic_idempotency_key: decided } = approvalDecision({
    policy_id: RESTRICTED_REVIEWER_PERSON_POLICY_ID, signal_count: 1, ...options, proposal_approval_id: approval_id ?? "approval-1" });
  return {
    approval_id: approval_decision_ref_v2.approval_id,
    action: "approve",
    semantic_idempotency_key: semantic_idempotency_key ?? decided,
    receipt_issued_at: "2026-08-21T12:02:00.000Z",
    // The test projector reads the verified reference alone.
    authorization_witness: {},
    envelope_factory: createRecordEnvelopeFactoryV4(
      { pinned_authority: authority.pinned, state_lineage_id: COORDINATES.state_lineage_id, sign: authority.sign, codecs: RECORD_INPUT_CODECS },
      {
        issued_at: "2026-08-21T12:01:00.000Z", human_act_record_input: { approval_decision_ref_v2, event },
        source_provenance: sourceProvenance(), processor_provenance: processorProvenance(),
      },
      () => {
        if (envelope_calls !== undefined) envelope_calls.value += 1;
        return `envelope-${approval_decision_ref_v2.proposal_approval_id}`;
      },
    ),
    receipt_factory: receipt ?? receiptFactory(authority, { sign_calls: { value: 0 } }),
  };
}
