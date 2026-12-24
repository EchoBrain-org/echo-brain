import { Buffer } from "node:buffer";
import {
  generateKeyPairSync,
  sign as signMessage,
} from "node:crypto";
import { expect } from "vitest";
import {
  canonicalSha256,
  normalizeP256LowS,
  p256KeyId,
  sha256Digest,
} from "@echo-brain/federation-protocol";
import type {
  JsonValue,
  P256SigningKeyDescriptor,
  Sha256Digest,
} from "@echo-brain/federation-protocol";
import {
  organizationAuthorityPinSha256,
  verifyOrganizationAuthorityPin,
} from "../../src/authority-descriptor.js";
import type { PinnedOrganizationAuthority } from "../../src/authority-descriptor.js";
import {
  APPROVAL_DECISION_CONSEQUENCE_KIND_V1,
  APPROVAL_DECISION_PROVIDER_ACTION_KIND_V2,
  APPROVAL_DECISION_RECORD_INPUT_CODEC_V2,
  APPROVAL_DECISION_REF_KIND_V2,
  APPROVAL_DECISION_SNAPSHOT_SURFACE_V1,
  approvalRecordIdV2,
  validateApprovalDecisionRecordInputV2,
} from "../../src/approval-decision-record-input-v2.js";
import type { ApprovalDecisionPolicyIdV1 } from "../../src/approval-decision-record-input-v2.js";
import {
  APPROVED_DECISION_SNAPSHOT_V2_KIND,
  approvedDecisionSnapshotV2Sha256,
  validateApprovedDecisionSnapshotV2,
} from "../../src/approved-decision-snapshot-v2.js";
import type { ApprovedDecisionSnapshotV2 } from "../../src/approved-decision-snapshot-v2.js";
import {
  PROJECT_MEMBERS_READABLE_PERSON_POLICY_ID,
  RESTRICTED_REVIEWER_PERSON_POLICY_ID,
  projectMembersReadablePersonPolicyContractSha256,
  restrictedReviewerPersonPolicyContractSha256,
} from "../../src/person-content-policy-v2.js";
import { createRecordInputCodecRegistryV4 } from "../../src/record-input-codec-v4.js";
import {
  DECISION_PROCESSOR_PROVENANCE_V1_KIND,
  MEETING_SOURCE_PROVENANCE_V1_KIND,
} from "../../src/record-envelope-v4.js";
import type {
  AuthorityDetachedSigner,
  CreateOrganizationRecordEnvelopeV4Input,
  DecisionProcessorProvenanceV1,
  MeetingSourceProvenanceV1,
} from "../../src/record-envelope-v4.js";

export const AUTHORITY_ID = "oau_00000000-0000-4000-8000-000000000001";
export const ORGANIZATION_ID = "org_00000000-0000-4000-8000-000000000002";
export const STATE_LINEAGE_ID = "state-lineage-1";
export const COORDINATES = {
  authority_id: AUTHORITY_ID,
  organization_id: ORGANIZATION_ID,
  state_lineage_id: STATE_LINEAGE_ID,
} as const;
export const P256_ORDER = BigInt(
  "0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551",
);

export const digest = (letter: string): Sha256Digest =>
  `sha256:${letter.repeat(64)}`;

export function mutable(value: unknown): Record<string, unknown> {
  return value as Record<string, unknown>;
}

export interface TestAuthority {
  readonly descriptor: {
    readonly schema_version: 1;
    readonly kind: "echo-organization-authority";
    readonly authority_id: string;
    readonly organization_id: string;
    readonly signing_key: P256SigningKeyDescriptor;
  };
  readonly pinned: PinnedOrganizationAuthority;
  readonly sign: AuthorityDetachedSigner;
}

export function testAuthority(
  authorityId: string = AUTHORITY_ID,
  organizationId: string = ORGANIZATION_ID,
): TestAuthority {
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const publicKeyDer = publicKey.export({ type: "spki", format: "der" });
  if (!Buffer.isBuffer(publicKeyDer)) throw new Error("unexpected key export");
  const signingKey: P256SigningKeyDescriptor = {
    key_id: p256KeyId(publicKeyDer),
    algorithm: "ecdsa-p256-sha256-der-low-s",
    public_key_spki_der_base64: publicKeyDer.toString("base64"),
  };
  const descriptor = {
    schema_version: 1 as const,
    kind: "echo-organization-authority" as const,
    authority_id: authorityId,
    organization_id: organizationId,
    signing_key: signingKey,
  };
  return {
    descriptor,
    pinned: verifyOrganizationAuthorityPin(
      descriptor,
      organizationAuthorityPinSha256(descriptor),
    ),
    sign: async (message, expectedKeyId) => {
      expect(expectedKeyId).toBe(signingKey.key_id);
      return normalizeP256LowS(
        signMessage("sha256", message, {
          key: privateKey,
          dsaEncoding: "der",
        }),
      );
    },
  };
}

export const RECORD_INPUT_CODECS = createRecordInputCodecRegistryV4([
  APPROVAL_DECISION_RECORD_INPUT_CODEC_V2,
]);
export const FIXTURE_PROJECT_ID = "prj_00000000-0000-4000-8000-000000000001";

interface SignalCounts {
  readonly decisions?: number;
  readonly actions?: number;
  readonly rationales?: number;
}

/** A frozen approval-core snapshot under `approval_id`: decisions, then actions, then rationales. */
export function approvedSnapshot(
  approval_id: string,
  signal_count: number,
  signal_counts: SignalCounts = {},
  decision_text?: string,
): ApprovedDecisionSnapshotV2 {
  const meeting_id = `meeting-${approval_id}`;
  const signals = (kind: "decision" | "action" | "rationale", count: number, block: string, fields: (index: number) => object) =>
    Array.from({ length: count }, (_, index) => ({
      id: `${kind}-${approval_id}-${index}`, kind, subject: null, confidence: null,
      evidence: [{ meeting_id, block_id: `${block}-${index}` }], ...fields(index),
    }));
  return validateApprovedDecisionSnapshotV2({
    schema_version: 2,
    kind: APPROVED_DECISION_SNAPSHOT_V2_KIND,
    approval_id,
    staged_content_sha256: sha256Digest(`staged-${approval_id}`),
    final_content_sha256: sha256Digest(`final-${approval_id}`),
    payload_contract_id: "organization-record-approval-payload-v1",
    approved_payload: {
      brief: {
        schema_version: 1,
        id: `brief-${approval_id}`,
        meeting: { id: meeting_id, participants: [] },
        decisions: signals("decision", signal_counts.decisions ?? signal_count, "block",
          (index) => ({ text: decision_text ?? `Decision ${index}`, status: "decided" })),
        actions: signals("action", signal_counts.actions ?? 0, "action-block",
          (index) => ({ text: `Action ${index}`, owner: null, due_at: null })),
        rationales: signals("rationale", signal_counts.rationales ?? 0, "rationale-block",
          (index) => ({ text: `Rationale ${index}`, supports_signal_ids: [] })),
        provenance: {
          meeting_revision: "revision-1",
          processor: {
            kind: "decision-processor",
            adapter_id: "llm",
            instance_id: "primary",
            version: "1.3.0+processing.0123456789abcdef",
          },
          generated_at: "2026-08-20T12:00:00.000Z",
        },
      },
      source: {
        adapter_id: "granola",
        instance_id: "primary",
        external_id: "external-approval-1",
      },
      alternatives: [],
      links: null,
      reviewed_at: "2026-08-20T12:01:00.000Z",
      surface: APPROVAL_DECISION_SNAPSHOT_SURFACE_V1,
    },
  });
}

export interface ApprovalDecisionOptions {
  readonly proposal_approval_id: string;
  readonly policy_id: ApprovalDecisionPolicyIdV1;
  readonly projects?: readonly string[];
  readonly signal_count: number;
  readonly signal_counts?: SignalCounts;
  readonly decision_text?: string;
  readonly reviewer?: { readonly principal_id: string; readonly membership_id: string };
}

/**
 * One approval decision of proposal `proposal_approval_id` with every item
 * routed to one destination: Only me (the restricted reviewer) or `projects`.
 */
export function approvalDecision(input: ApprovalDecisionOptions) {
  const projects = input.policy_id === PROJECT_MEMBERS_READABLE_PERSON_POLICY_ID ? [...(input.projects ?? [FIXTURE_PROJECT_ID])] : [];
  const approval_id = approvalRecordIdV2(input.proposal_approval_id, projects);
  const snapshot = approvedSnapshot(approval_id, input.signal_count, input.signal_counts, input.decision_text);
  const approved_snapshot_sha256 = approvedDecisionSnapshotV2Sha256(snapshot);
  const policy_contract_sha256 = input.policy_id === RESTRICTED_REVIEWER_PERSON_POLICY_ID
    ? restrictedReviewerPersonPolicyContractSha256()
    : projectMembersReadablePersonPolicyContractSha256();
  const policy_consequence = {
    schema_version: 2 as const, kind: APPROVAL_DECISION_CONSEQUENCE_KIND_V1, policy_id: input.policy_id,
    audience_project_ids: projects, association_project_ids: projects,
  };
  const policy_consequence_sha256 = canonicalSha256(policy_consequence as unknown as JsonValue);
  const brief = snapshot.approved_payload.brief;
  const command_id = `cmd-${input.proposal_approval_id}`;
  const reviewer = input.reviewer ?? { principal_id: "principal-1", membership_id: "membership-1" };
  return validateApprovalDecisionRecordInputV2({
    approval_decision_ref_v2: {
      schema_version: 2, kind: APPROVAL_DECISION_REF_KIND_V2, ...COORDINATES,
      approval_id, proposal_approval_id: input.proposal_approval_id, command_id, action: "approve", surface: "desktop",
      candidate_sha256: sha256Digest(`candidate-${input.proposal_approval_id}`),
      proposal_snapshot_sha256: sha256Digest(`proposal-${input.proposal_approval_id}`),
      approved_snapshot_sha256,
      route_signal_ids: [...brief.decisions, ...brief.actions].map((signal) => signal.id),
      final_approver: { principal_id: reviewer.principal_id, membership_id: reviewer.membership_id },
      selected_policy_id: input.policy_id, policy_contract_sha256, policy_consequence_sha256,
      audience_project_ids: projects, association_project_ids: projects, action_owners: [],
      audit_event_id: `audit:${command_id}`, audit_sequence: 1,
      audit_entry_sha256: sha256Digest(`audit-entry-${input.proposal_approval_id}`),
      provider_action_kind: APPROVAL_DECISION_PROVIDER_ACTION_KIND_V2, provider_action_schema_version: 2,
      provider_action_sha256: sha256Digest(`provider-${input.proposal_approval_id}`),
      authorization_proof_sha256: sha256Digest(`authorization-${input.proposal_approval_id}`),
      approved_at: "2026-08-21T12:01:00.000Z",
    },
    event: {
      kind: "approved", approved_snapshot: snapshot, approved_snapshot_sha256, policy_id: input.policy_id,
      policy_contract_sha256, policy_consequence, policy_consequence_sha256,
    },
  });
}

export function sourceProvenance(
  overrides: Partial<MeetingSourceProvenanceV1> = {},
): MeetingSourceProvenanceV1 {
  return {
    schema_version: 1,
    kind: MEETING_SOURCE_PROVENANCE_V1_KIND,
    ...COORDINATES,
    source_adapter_kind: "meeting-source",
    source_adapter_id: "granola",
    source_adapter_instance_id: "primary",
    source_adapter_version: "2.2.0",
    external_id: "external-approval-1",
    canonical_revision: "revision-1",
    normalizer_version: "2.2.0",
    source_revision: null,
    ...overrides,
  };
}

export function processorProvenance(
  overrides: Partial<DecisionProcessorProvenanceV1> = {},
): DecisionProcessorProvenanceV1 {
  return {
    schema_version: 1,
    kind: DECISION_PROCESSOR_PROVENANCE_V1_KIND,
    ...COORDINATES,
    processor_adapter_kind: "decision-processor",
    processor_adapter_id: "llm",
    processor_adapter_instance_id: "primary",
    processor_adapter_version: "1.3.0+processing.0123456789abcdef",
    processor_contract_sha256: sha256Digest("processor-contract"),
    ...overrides,
  };
}

export function envelopeInput(
  policyId: ApprovalDecisionPolicyIdV1 = RESTRICTED_REVIEWER_PERSON_POLICY_ID,
  predecessor: { position: number; sha256: Sha256Digest } | null = null,
): CreateOrganizationRecordEnvelopeV4Input {
  const { approval_decision_ref_v2, event } = approvalDecision({ proposal_approval_id: "approval-1", policy_id: policyId, signal_count: 1 });
  return {
    envelope_id: `envelope-${policyId}`,
    issued_at: "2026-08-20T12:03:00.000Z",
    predecessor_position: predecessor?.position ?? null,
    predecessor_record_sha256: predecessor?.sha256 ?? null,
    human_act_record_input: { approval_decision_ref_v2, event },
    source_provenance: sourceProvenance(),
    processor_provenance: processorProvenance(),
  };
}
