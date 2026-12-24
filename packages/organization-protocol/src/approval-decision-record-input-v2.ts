import { canonicalSha256, type JsonValue, type Sha256Digest } from '@echo-brain/federation-protocol';
import { asRecord, assertExactKeys, assertDigest, assertPositiveSafeInteger, assertTimestamp, canonicalSnapshot } from './validation-support.js';
import { organizationProtocolValidationFailure as fail } from './validation-error.js';
import { MAX_ORGANIZATION_RECORD_DOCUMENT_BYTES } from './record-payload.js';
import { approvedDecisionSnapshotV2Sha256, validateApprovedDecisionSnapshotV2, type ApprovedDecisionSnapshotV2 } from './approved-decision-snapshot-v2.js';
import {
  PROJECT_MEMBERS_READABLE_PERSON_POLICY_ID, RESTRICTED_REVIEWER_PERSON_POLICY_ID, projectMembersReadablePersonPolicyContractSha256,
  restrictedReviewerPersonPolicyContractSha256,
} from './person-content-policy-v2.js';
import { isApprovalOwnerTextV1, isApprovalSignalIdV1 } from './approval-owner-choice-v1.js';
import type { RecordInputCodecV4, ValidatedRecordInputV4 } from './record-input-codec-v4.js';
import type { OrganizationRecordSignalV1 } from './contracts.js';

/** The publisher writes one record per destination group of a decision, each holding only its own items. */
export const APPROVAL_DECISION_REF_KIND_V2 = 'echo-approval-decision-ref-v2';
export const APPROVAL_DECISION_CONSEQUENCE_KIND_V1 = 'echo-approval-decision-consequence-v1';
export const APPROVAL_DECISION_FIELD_V2 = 'approval_decision_ref_v2';
/** provider_action_kind of every approval decision record; provider_action_sha256 = canonicalSha256(witness.decision). */
export const APPROVAL_DECISION_PROVIDER_ACTION_KIND_V2 = 'echo-approval-decision-v2';
export const APPROVAL_DECISION_SNAPSHOT_SURFACE_V1 = 'echo-approval-core';
const APPROVAL_ROUTE_KIND_V1 = 'echo-approval-route-v1';
export type ApprovalDecisionSurfaceV1 = 'desktop' | 'slack';
export type ApprovalDecisionPolicyIdV1 = typeof RESTRICTED_REVIEWER_PERSON_POLICY_ID | typeof PROJECT_MEMBERS_READABLE_PERSON_POLICY_ID;
export interface ApprovalDecisionActionOwnerV1 { readonly signal_id: string; readonly owner: string }
export interface ApprovalDecisionRefV2 {
  readonly schema_version: 2; readonly kind: typeof APPROVAL_DECISION_REF_KIND_V2;
  readonly authority_id: string; readonly organization_id: string; readonly state_lineage_id: string;
  /** This record's own approval id, from approvalRecordIdV2. */
  readonly approval_id: string;
  readonly proposal_approval_id: string;
  readonly command_id: string; readonly action: 'approve'; readonly surface: ApprovalDecisionSurfaceV1;
  readonly candidate_sha256: Sha256Digest;
  /** The frozen snapshot the reviewer saw (the decision's snapshot_sha256). */
  readonly proposal_snapshot_sha256: Sha256Digest;
  /** This record's subset of that snapshot. */
  readonly approved_snapshot_sha256: Sha256Digest;
  /** The decisions then actions the reviewer routed here, in brief order: exactly this record's. */
  readonly route_signal_ids: readonly string[];
  readonly final_approver: { readonly principal_id: string; readonly membership_id: string };
  readonly selected_policy_id: ApprovalDecisionPolicyIdV1; readonly policy_contract_sha256: Sha256Digest; readonly policy_consequence_sha256: Sha256Digest;
  readonly audience_project_ids: readonly string[]; readonly association_project_ids: readonly string[];
  /** Confirmed owners of this record's actions, in brief order, each once. */
  readonly action_owners: readonly ApprovalDecisionActionOwnerV1[];
  readonly audit_event_id: string; readonly audit_sequence: number; readonly audit_entry_sha256: Sha256Digest;
  readonly provider_action_kind: typeof APPROVAL_DECISION_PROVIDER_ACTION_KIND_V2; readonly provider_action_schema_version: 2;
  readonly provider_action_sha256: Sha256Digest; readonly authorization_proof_sha256: Sha256Digest; readonly approved_at: string;
}
/** A record kept private inside projects has the restricted reviewer, no audience, and the projects as its association. */
export interface ApprovalDecisionConsequenceV2 {
  readonly schema_version: 2; readonly kind: typeof APPROVAL_DECISION_CONSEQUENCE_KIND_V1; readonly policy_id: ApprovalDecisionPolicyIdV1;
  readonly audience_project_ids: readonly string[]; readonly association_project_ids: readonly string[];
}
export interface ApprovalDecisionEventV2 {
  readonly kind: 'approved'; readonly approved_snapshot: ApprovedDecisionSnapshotV2; readonly approved_snapshot_sha256: Sha256Digest;
  readonly policy_id: ApprovalDecisionPolicyIdV1; readonly policy_contract_sha256: Sha256Digest;
  readonly policy_consequence: ApprovalDecisionConsequenceV2; readonly policy_consequence_sha256: Sha256Digest;
}
export interface ApprovalDecisionRecordInputV2 {
  readonly approval_decision_ref_v2: ApprovalDecisionRefV2;
  readonly event: ApprovalDecisionEventV2;
}
export interface ValidatedApprovalDecisionRecordInputV2 extends ApprovalDecisionRecordInputV2 { readonly semantic_idempotency_key: Sha256Digest }

const REF_KEYS = ['schema_version', 'kind', 'authority_id', 'organization_id', 'state_lineage_id', 'approval_id', 'proposal_approval_id', 'command_id', 'action',
  'surface', 'candidate_sha256', 'proposal_snapshot_sha256', 'approved_snapshot_sha256', 'route_signal_ids', 'final_approver', 'selected_policy_id',
  'policy_contract_sha256', 'policy_consequence_sha256', 'audience_project_ids', 'association_project_ids', 'action_owners', 'audit_event_id', 'audit_sequence',
  'audit_entry_sha256', 'provider_action_kind', 'provider_action_schema_version', 'provider_action_sha256', 'authorization_proof_sha256', 'approved_at'] as const;
const DIGEST_KEYS = ['candidate_sha256', 'proposal_snapshot_sha256', 'approved_snapshot_sha256', 'policy_contract_sha256', 'policy_consequence_sha256',
  'audit_entry_sha256', 'provider_action_sha256', 'authorization_proof_sha256'] as const;
const EVENT_KEYS = ['kind', 'approved_snapshot', 'approved_snapshot_sha256', 'policy_id', 'policy_contract_sha256', 'policy_consequence', 'policy_consequence_sha256'] as const;
const CONSEQUENCE_KEYS = ['schema_version', 'kind', 'policy_id', 'audience_project_ids', 'association_project_ids'] as const;
const PROJECT_ID = /^prj_[0-9a-f-]{36}$/;
/** The record identifier pattern (the Authority's CHECK pins the proposal's apr_* separately). */
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;
const COMMAND = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SLACK_COMMAND = /^slack:[A-Za-z0-9._:-]+$/;

/**
 * Each destination has its own id, so the record log's one record per approval holds per destination. A private destination
 * hashes `private: true` in, so its id is never that of the same projects shared, nor Only me's.
 */
export function approvalRecordIdV2(proposalApprovalId: string, projectIds: readonly string[], isPrivate = false): string {
  return `apr_${canonicalSha256({ kind: APPROVAL_ROUTE_KIND_V1, approval_id: proposalApprovalId, project_ids: [...projectIds],
    ...(isPrivate ? { private: true } : {}) } as unknown as JsonValue).slice(7)}`;
}

/** Its approver alone reads it, though it is filed in projects. */
export function isPrivateApprovalRecordV2(record: { readonly policy_id: string; readonly association_project_ids: readonly string[] }): boolean {
  return record.policy_id === RESTRICTED_REVIEWER_PERSON_POLICY_ID && record.association_project_ids.length > 0;
}

/**
 * `project_ids`: [] = Only me. `unsupported_reasons`, on a private group only: it takes the reasons that support no item. The
 * grouping sets it on the first private group when the decision keeps nothing for Only me.
 */
export interface ApprovalDecisionGroupV2 {
  readonly approval_id: string; readonly project_ids: readonly string[]; readonly private?: true; readonly unsupported_reasons?: true;
  readonly signal_ids: readonly string[];
}
/**
 * A reason's text may speak of any item it supports, so a project group takes a reason only when every item it supports is
 * the group's. A quote is the text of the evidence unit the item cites, which may speak of any item of the meeting, so a
 * project group's spans keep their meeting, block and times but never a quote. A group only its approver reads (Only me, or
 * kept private inside its projects) keeps its quotes and takes every reason that supports one of its items, its links pruned
 * to them. A reason that supports nothing goes to one record only: the Only-me group's, else the first private group's; with
 * neither it is left out.
 *
 * The publisher builds each record with this and the append projector recomputes it from the proposal snapshot, so the two
 * cannot drift.
 */
export function approvalDecisionSubsetSnapshotV2(proposal: unknown, group: ApprovalDecisionGroupV2): ApprovedDecisionSnapshotV2 {
  const snapshot = validateApprovedDecisionSnapshotV2(proposal);
  const brief = snapshot.approved_payload.brief;
  const ids = new Set(group.signal_ids);
  const items = new Set([...brief.decisions, ...brief.actions].map(signal => signal.id));
  if (ids.size === 0 || ids.size !== group.signal_ids.length || group.signal_ids.some(id => !items.has(id))) fail('Approval decision group names items its proposal does not');
  if (group.private !== undefined && (group.private !== true || group.project_ids.length === 0)) fail('A private approval decision group is kept inside one or more projects');
  if (group.unsupported_reasons !== undefined && (group.unsupported_reasons !== true || group.private !== true)) {
    fail('Only a private approval decision group takes the reasons that support no item');
  }
  const project = group.project_ids.length > 0 && group.private !== true;
  const unquoted = <T extends OrganizationRecordSignalV1>(signal: T): T => project
    ? { ...signal, evidence: signal.evidence.map(({ quote, ...span }) => span) } : signal;
  const rationales = brief.rationales.flatMap(reason => {
    if (project) return reason.supports_signal_ids.length > 0 && reason.supports_signal_ids.every(id => ids.has(id)) ? [unquoted(reason)] : [];
    if (reason.supports_signal_ids.length === 0) return group.project_ids.length === 0 || group.unsupported_reasons === true ? [reason] : [];
    const supports = reason.supports_signal_ids.filter(id => ids.has(id));
    return supports.length === 0 ? [] : [{ ...reason, supports_signal_ids: supports }];
  });
  const payload = { ...snapshot.approved_payload, brief: { ...brief, decisions: brief.decisions.filter(signal => ids.has(signal.id)).map(unquoted),
    actions: brief.actions.filter(signal => ids.has(signal.id)).map(unquoted), rationales } };
  return validateApprovedDecisionSnapshotV2({ ...snapshot, approval_id: group.approval_id,
    final_content_sha256: canonicalSha256(payload as unknown as JsonValue), approved_payload: payload });
}

function exact(value: unknown, keys: readonly string[], label: string): Record<string, unknown> {
  const row = asRecord(value, label); assertExactKeys(row, keys, label); return row;
}
const same = (a: unknown, b: unknown) => canonicalSha256(a as JsonValue) === canonicalSha256(b as JsonValue);

function policy(value: unknown): ApprovalDecisionPolicyIdV1 {
  if (value !== RESTRICTED_REVIEWER_PERSON_POLICY_ID && value !== PROJECT_MEMBERS_READABLE_PERSON_POLICY_ID) fail('Approval decision audience is Only me or projects');
  return value;
}
const policyContract = (policyId: ApprovalDecisionPolicyIdV1): Sha256Digest => policyId === RESTRICTED_REVIEWER_PERSON_POLICY_ID
  ? restrictedReviewerPersonPolicyContractSha256() : projectMembersReadablePersonPolicyContractSha256();
function projectIds(value: unknown, label: string, required: boolean): readonly string[] {
  if (!Array.isArray(value) || (required && value.length === 0)) fail(`${label} has an invalid project count`);
  value.forEach((id: unknown, index) => {
    if (typeof id !== 'string' || !PROJECT_ID.test(id)) fail(`${label}[${index}] must be a canonical project ID`);
    if (index > 0 && value[index - 1] >= id) fail(`${label} must be sorted and unique`);
  });
  return Object.freeze([...value as string[]]);
}
/** The restricted reviewer's association narrows where the record shows, never who reads it. */
function consequenceOf(value: unknown): ApprovalDecisionConsequenceV2 {
  const record = exact(value, CONSEQUENCE_KEYS, 'Approval decision consequence');
  if (record.schema_version !== 2 || record.kind !== APPROVAL_DECISION_CONSEQUENCE_KIND_V1) fail('Approval decision consequence has an unsupported envelope');
  const policyId = policy(record.policy_id);
  const projects = policyId === PROJECT_MEMBERS_READABLE_PERSON_POLICY_ID;
  const audience = projectIds(record.audience_project_ids, 'Approval decision consequence audience projects', projects);
  const association = projectIds(record.association_project_ids, 'Approval decision consequence association projects', projects);
  if (projects && !same(audience, association)) fail('Approval decision consequence audience and association must match');
  if (!projects && audience.length !== 0) fail('Approval decision consequence for Only me must not carry an audience project');
  return Object.freeze({ schema_version: 2, kind: APPROVAL_DECISION_CONSEQUENCE_KIND_V1, policy_id: policyId, audience_project_ids: audience, association_project_ids: association });
}
function eventOf(value: unknown): ApprovalDecisionEventV2 {
  if (asRecord(value, 'Approval decision event').kind === 'rejected') fail('A rejection writes no approval decision record');
  const event = exact(value, EVENT_KEYS, 'Approval decision event');
  if (event.kind !== 'approved') fail('Approval decision event is unsupported');
  const snapshot = validateApprovedDecisionSnapshotV2(event.approved_snapshot);
  assertDigest(event.approved_snapshot_sha256, 'Approval decision event snapshot digest');
  if (event.approved_snapshot_sha256 !== approvedDecisionSnapshotV2Sha256(snapshot)) fail('Approval decision event snapshot digest does not match');
  const policyId = policy(event.policy_id);
  const consequence = consequenceOf(event.policy_consequence);
  assertDigest(event.policy_consequence_sha256, 'Approval decision event consequence digest');
  if (event.policy_contract_sha256 !== policyContract(policyId) || consequence.policy_id !== policyId
    || event.policy_consequence_sha256 !== canonicalSha256(consequence as unknown as JsonValue)) fail('Approval decision event policy consequence is invalid');
  return Object.freeze({ kind: 'approved', approved_snapshot: snapshot, approved_snapshot_sha256: event.approved_snapshot_sha256 as Sha256Digest, policy_id: policyId,
    policy_contract_sha256: event.policy_contract_sha256 as Sha256Digest, policy_consequence: consequence, policy_consequence_sha256: event.policy_consequence_sha256 as Sha256Digest });
}

export function validateApprovalDecisionRecordInputV2(value: unknown): ValidatedApprovalDecisionRecordInputV2 {
  const input = exact(canonicalSnapshot(value, 'Approval decision', MAX_ORGANIZATION_RECORD_DOCUMENT_BYTES), [APPROVAL_DECISION_FIELD_V2, 'event'], 'Approval decision');
  const ref = exact(input[APPROVAL_DECISION_FIELD_V2], REF_KEYS, 'Approval decision reference');
  if (ref.schema_version !== 2 || ref.kind !== APPROVAL_DECISION_REF_KIND_V2 || ref.action !== 'approve'
    || ref.provider_action_kind !== APPROVAL_DECISION_PROVIDER_ACTION_KIND_V2 || ref.provider_action_schema_version !== 2) fail('Approval decision reference is unsupported');
  if (ref.surface !== 'desktop' && ref.surface !== 'slack') fail('Approval decision surface is unsupported');
  const approver = exact(ref.final_approver, ['principal_id', 'membership_id'], 'Approval decision approver');
  for (const id of [ref.authority_id, ref.organization_id, ref.state_lineage_id, ref.approval_id, ref.proposal_approval_id, ref.audit_event_id,
    approver.principal_id, approver.membership_id]) {
    if (typeof id !== 'string' || !IDENTIFIER.test(id)) fail('Approval decision identifier is invalid');
  }
  const command = ref.command_id;
  if (typeof command !== 'string' || !COMMAND.test(command) || (ref.surface === 'slack' ? !SLACK_COMMAND.test(command) : command.startsWith('slack:'))) {
    fail('Approval decision command does not match its surface');
  }
  if (ref.audit_event_id !== `audit:${command}`) fail('Approval decision audit event is not its command');
  for (const key of DIGEST_KEYS) assertDigest(ref[key], `Approval decision ${key}`);
  assertPositiveSafeInteger(ref.audit_sequence, 'Approval decision audit sequence');
  assertTimestamp(ref.approved_at, 'Approval decision time');
  const event = eventOf(input.event);
  if (ref.approval_id !== event.approved_snapshot.approval_id || ref.approved_snapshot_sha256 !== event.approved_snapshot_sha256 || ref.selected_policy_id !== event.policy_id
    || ref.policy_contract_sha256 !== event.policy_contract_sha256 || ref.policy_consequence_sha256 !== event.policy_consequence_sha256) fail('Approval decision differs from its approved event');
  for (const key of ['audience_project_ids', 'association_project_ids'] as const) {
    if (!same(ref[key], event.policy_consequence[key])) fail('Approval decision audience differs from its event');
  }
  const destination = event.policy_consequence;
  if (ref.approval_id !== approvalRecordIdV2(ref.proposal_approval_id as string, destination.association_project_ids, isPrivateApprovalRecordV2(destination))) {
    fail('Approval decision record is not its destination\'s');
  }
  const payload = event.approved_snapshot.approved_payload;
  if (payload.surface !== APPROVAL_DECISION_SNAPSHOT_SURFACE_V1) fail('Approval decision snapshot was not frozen by the approval core');
  const brief = payload.brief;
  if (brief.decisions.length + brief.actions.length === 0) fail('Approval decision brief keeps no decision or action');
  const routed = ref.route_signal_ids;
  if (!Array.isArray(routed) || routed.some(id => !isApprovalSignalIdV1(id))
    || !same(routed, [...brief.decisions, ...brief.actions].map(signal => signal.id))) fail('Approval decision routes differ from its brief');
  const actions = brief.actions;
  // Every action, named or not: proposed owners are cleared at the freeze, and only the reference names confirmed ones.
  if (actions.some(action => action.owner !== null)) fail('Approval decision snapshot must not carry an owner');
  const owners = ref.action_owners;
  if (!Array.isArray(owners)) fail('Approval decision owners are invalid');
  let prior = -1;
  owners.forEach((item: unknown, index: number) => {
    const entry = exact(item, ['signal_id', 'owner'], `Approval decision owner ${index}`);
    if (!isApprovalSignalIdV1(entry.signal_id) || !isApprovalOwnerTextV1(entry.owner)) fail(`Approval decision owner ${index} is invalid`);
    // -1 (an unknown id, another record's action, or a decision or rationale id) fails because -1 <= prior.
    const at = actions.findIndex(action => action.id === entry.signal_id);
    if (at <= prior) fail('Approval decision owners must name approved actions once, in brief order');
    prior = at;
  });
  const reference = ref as unknown as ApprovalDecisionRefV2;
  return Object.freeze({ approval_decision_ref_v2: reference, event, semantic_idempotency_key: canonicalSha256(reference as unknown as JsonValue) });
}

function result(input: ValidatedApprovalDecisionRecordInputV2): ValidatedRecordInputV4 {
  return { human_act_resolution_ref: input.approval_decision_ref_v2, event: input.event, semantic_idempotency_key: input.semantic_idempotency_key };
}
export const APPROVAL_DECISION_RECORD_INPUT_CODEC_V2: RecordInputCodecV4 = Object.freeze({
  input_reference_field: APPROVAL_DECISION_FIELD_V2, reference_kind: APPROVAL_DECISION_REF_KIND_V2, reference_schema_version: 2,
  validateInput: (value: unknown) => result(validateApprovalDecisionRecordInputV2(value)),
  fromReference: (reference: unknown, event: unknown) => result(validateApprovalDecisionRecordInputV2({ [APPROVAL_DECISION_FIELD_V2]: reference, event })),
});
