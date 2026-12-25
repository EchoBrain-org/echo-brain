import type { RecordInputCodecRegistryV4, RecordResolutionRefV4, RecordHumanActEventV4 } from "./record-input-codec-v4.js";
import { Buffer } from "node:buffer";
import {
  assertP256LowS,
  canonicalJsonBytes,
  canonicalSha256,
  verifyP256LowSSignature,
  verifyP256SigningKeyDescriptor,
} from "@echo-brain/federation-protocol";
import type {
  P256SigningKeyDescriptor,
  Sha256Digest,
} from "@echo-brain/federation-protocol";
import {
  resolvePinnedOrganizationAuthority,
} from "./authority-descriptor.js";
import type { PinnedOrganizationAuthority } from "./authority-descriptor.js";
import { MAX_ORGANIZATION_RECORD_DOCUMENT_BYTES } from "./record-payload.js";
import {
  assertDigest,
  assertPositiveSafeInteger,
  assertText,
  assertTimestamp,
  canonicalSnapshot,
  exactObject,
  validateP256SigningKey,
} from "./validation-support.js";
import { organizationProtocolValidationFailure } from "./validation-error.js";

export const MEETING_SOURCE_PROVENANCE_V1_KIND =
  "echo-meeting-source-provenance-v1" as const;
export const DECISION_PROCESSOR_PROVENANCE_V1_KIND =
  "echo-decision-processor-provenance-v1" as const;
export const ORGANIZATION_RECORD_ENVELOPE_V4_KIND =
  "echo-organization-record-envelope-v4" as const;
const ORGANIZATION_RECORD_SIGNATURE_V4_KIND =
  "echo-organization-record-signature-v4" as const;

const SOURCE_PROVENANCE_KEYS = [
  "schema_version",
  "kind",
  "authority_id",
  "organization_id",
  "state_lineage_id",
  "source_adapter_kind",
  "source_adapter_id",
  "source_adapter_instance_id",
  "source_adapter_version",
  "external_id",
  "canonical_revision",
  "normalizer_version",
  "source_revision",
] as const;

const PROCESSOR_PROVENANCE_KEYS = [
  "schema_version",
  "kind",
  "authority_id",
  "organization_id",
  "state_lineage_id",
  "processor_adapter_kind",
  "processor_adapter_id",
  "processor_adapter_instance_id",
  "processor_adapter_version",
  "processor_contract_sha256",
] as const;

const RECORD_BODY_KEYS = [
  "schema_version",
  "kind",
  "envelope_id",
  "authority_id",
  "organization_id",
  "state_lineage_id",
  "semantic_idempotency_key",
  "issued_at",
  "predecessor_position",
  "predecessor_record_sha256",
  "human_act_resolution_ref",
  "source_provenance",
  "processor_provenance",
  "event",
] as const;

const RECORD_WRAPPER_KEYS = [
  "body",
  "record_sha256",
  "signing_key_descriptor",
  "signature",
] as const;

const CREATE_INPUT_KEYS = [
  "envelope_id",
  "issued_at",
  "predecessor_position",
  "predecessor_record_sha256",
  "human_act_record_input",
  "source_provenance",
  "processor_provenance",
] as const;

const CANONICAL_BASE64_PATTERN =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export interface MeetingSourceProvenanceV1 {
  readonly schema_version: 1;
  readonly kind: typeof MEETING_SOURCE_PROVENANCE_V1_KIND;
  readonly authority_id: string;
  readonly organization_id: string;
  readonly state_lineage_id: string;
  readonly source_adapter_kind: "meeting-source";
  readonly source_adapter_id: string;
  readonly source_adapter_instance_id: string;
  readonly source_adapter_version: string;
  readonly external_id: string;
  readonly canonical_revision: string;
  readonly normalizer_version: string;
  readonly source_revision: string | null;
}

export interface DecisionProcessorProvenanceV1 {
  readonly schema_version: 1;
  readonly kind: typeof DECISION_PROCESSOR_PROVENANCE_V1_KIND;
  readonly authority_id: string;
  readonly organization_id: string;
  readonly state_lineage_id: string;
  readonly processor_adapter_kind: "decision-processor";
  readonly processor_adapter_id: string;
  readonly processor_adapter_instance_id: string;
  readonly processor_adapter_version: string;
  /** Opaque frozen commitment: never derived or revalidated here. */
  readonly processor_contract_sha256: Sha256Digest;
}

export interface OrganizationRecordEnvelopeBodyV4 {
  readonly schema_version: 4;
  readonly kind: typeof ORGANIZATION_RECORD_ENVELOPE_V4_KIND;
  readonly envelope_id: string;
  readonly authority_id: string;
  readonly organization_id: string;
  readonly state_lineage_id: string;
  readonly semantic_idempotency_key: Sha256Digest;
  readonly issued_at: string;
  readonly predecessor_position: number | null;
  readonly predecessor_record_sha256: Sha256Digest | null;
  readonly human_act_resolution_ref: RecordResolutionRefV4;
  readonly source_provenance: MeetingSourceProvenanceV1;
  readonly processor_provenance: DecisionProcessorProvenanceV1;
  readonly event: RecordHumanActEventV4;
}

export interface OrganizationRecordEnvelopeV4 {
  readonly body: OrganizationRecordEnvelopeBodyV4;
  readonly record_sha256: Sha256Digest;
  readonly signing_key_descriptor: P256SigningKeyDescriptor;
  readonly signature: string;
}

export interface CreateOrganizationRecordEnvelopeV4Input {
  readonly envelope_id: string;
  readonly issued_at: string;
  readonly predecessor_position: number | null;
  readonly predecessor_record_sha256: Sha256Digest | null;
  readonly human_act_record_input: unknown;
  readonly source_provenance: MeetingSourceProvenanceV1;
  readonly processor_provenance: DecisionProcessorProvenanceV1;
}

export type AuthorityDetachedSigner = (
  canonicalMessage: Buffer,
  expectedKeyId: Sha256Digest,
) => Promise<Buffer>;

function fail(message: string, cause?: unknown): never {
  return organizationProtocolValidationFailure(message, cause);
}

/** Provider identifiers are opaque: surrounding whitespace and control characters stay as supplied. */
function assertOpaqueProviderText(
  value: unknown,
  label: string,
): asserts value is string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 4096 ||
    value.includes("\0")
  ) {
    fail(`${label} must be a bounded non-empty opaque string`);
  }
}

function assertNullableOpaqueProviderText(
  value: unknown,
  label: string,
): asserts value is string | null {
  if (value !== null) assertOpaqueProviderText(value, label);
}

function assertCoordinates(
  value: {
    readonly authority_id: string;
    readonly organization_id: string;
    readonly state_lineage_id: string;
  },
  expected: {
    readonly authority_id: string;
    readonly organization_id: string;
    readonly state_lineage_id: string;
  },
  label: string,
): void {
  if (
    value.authority_id !== expected.authority_id ||
    value.organization_id !== expected.organization_id ||
    value.state_lineage_id !== expected.state_lineage_id
  ) {
    fail(`${label} does not match the record coordinates`);
  }
}

export function validateMeetingSourceProvenanceV1(
  value: unknown,
): MeetingSourceProvenanceV1 {
  const provenance = exactObject(
    value,
    SOURCE_PROVENANCE_KEYS,
    "Meeting source provenance v1",
    MAX_ORGANIZATION_RECORD_DOCUMENT_BYTES,
  );
  if (
    provenance.schema_version !== 1 ||
    provenance.kind !== MEETING_SOURCE_PROVENANCE_V1_KIND
  ) {
    fail("Meeting source provenance v1 has an unsupported envelope");
  }
  for (const key of [
    "authority_id",
    "organization_id",
    "state_lineage_id",
    "source_adapter_id",
    "source_adapter_instance_id",
    "source_adapter_version",
    "normalizer_version",
  ] as const) {
    assertText(provenance[key], `Meeting source provenance v1 ${key}`);
  }
  if (provenance.source_adapter_kind !== "meeting-source") {
    fail("Meeting source provenance v1 adapter kind is unsupported");
  }
  assertOpaqueProviderText(
    provenance.external_id,
    "Meeting source provenance v1 external_id",
  );
  assertOpaqueProviderText(
    provenance.canonical_revision,
    "Meeting source provenance v1 canonical_revision",
  );
  assertNullableOpaqueProviderText(
    provenance.source_revision,
    "Meeting source provenance v1 source_revision",
  );
  return provenance as unknown as MeetingSourceProvenanceV1;
}

export function validateDecisionProcessorProvenanceV1(
  value: unknown,
): DecisionProcessorProvenanceV1 {
  const provenance = exactObject(
    value,
    PROCESSOR_PROVENANCE_KEYS,
    "Decision processor provenance v1",
    MAX_ORGANIZATION_RECORD_DOCUMENT_BYTES,
  );
  if (
    provenance.schema_version !== 1 ||
    provenance.kind !== DECISION_PROCESSOR_PROVENANCE_V1_KIND
  ) {
    fail("Decision processor provenance v1 has an unsupported envelope");
  }
  for (const key of [
    "authority_id",
    "organization_id",
    "state_lineage_id",
    "processor_adapter_id",
    "processor_adapter_instance_id",
    "processor_adapter_version",
  ] as const) {
    assertText(provenance[key], `Decision processor provenance v1 ${key}`);
  }
  if (provenance.processor_adapter_kind !== "decision-processor") {
    fail("Decision processor provenance v1 adapter kind is unsupported");
  }
  assertDigest(
    provenance.processor_contract_sha256,
    "Decision processor provenance v1 processor_contract_sha256",
  );
  return provenance as unknown as DecisionProcessorProvenanceV1;
}

function assertPredecessor(
  position: unknown,
  recordSha256: unknown,
): asserts position is number | null {
  if (position === null || recordSha256 === null) {
    if (position !== null || recordSha256 !== null) {
      fail("Record envelope v4 predecessor position and digest must both be null or both be present");
    }
    return;
  }
  assertPositiveSafeInteger(position, "Record envelope v4 predecessor_position");
  assertDigest(recordSha256, "Record envelope v4 predecessor_record_sha256");
}

function assertSourceLocatorJoin(
  source: { readonly adapter_id: string; readonly instance_id: string; readonly external_id: string },
  provenance: MeetingSourceProvenanceV1,
  label: string,
): void {
  if (
    source.adapter_id !== provenance.source_adapter_id ||
    source.instance_id !== provenance.source_adapter_instance_id ||
    source.external_id !== provenance.external_id
  ) {
    fail(`${label} does not match source provenance`);
  }
}

function assertEventProvenanceJoins(
  event: RecordHumanActEventV4,
  source: MeetingSourceProvenanceV1,
  processor: DecisionProcessorProvenanceV1,
): void {
  const payload = event.approved_snapshot.approved_payload;
  assertSourceLocatorJoin(payload.source, source, "Approved record source");
  if (payload.brief.provenance.meeting_revision !== source.canonical_revision) {
    fail("Approved record meeting revision does not match source provenance");
  }
  const actual = payload.brief.provenance.processor;
  if (
    actual.kind !== processor.processor_adapter_kind ||
    actual.adapter_id !== processor.processor_adapter_id ||
    actual.instance_id !== processor.processor_adapter_instance_id ||
    actual.version !== processor.processor_adapter_version
  ) {
    fail("Approved record processor identity does not match processor provenance");
  }
}

export function validateOrganizationRecordEnvelopeBodyV4(
  value: unknown,
  codecs: RecordInputCodecRegistryV4,
): OrganizationRecordEnvelopeBodyV4 {
  const body = exactObject(value, RECORD_BODY_KEYS, "Record envelope body v4", MAX_ORGANIZATION_RECORD_DOCUMENT_BYTES);
  if (
    body.schema_version !== 4 ||
    body.kind !== ORGANIZATION_RECORD_ENVELOPE_V4_KIND
  ) {
    fail("Record envelope body v4 has an unsupported envelope");
  }
  for (const key of [
    "envelope_id",
    "authority_id",
    "organization_id",
    "state_lineage_id",
  ] as const) {
    assertText(body[key], `Record envelope body v4 ${key}`);
  }
  assertDigest(
    body.semantic_idempotency_key,
    "Record envelope body v4 semantic_idempotency_key",
  );
  assertTimestamp(body.issued_at, "Record envelope body v4 issued_at");
  assertPredecessor(body.predecessor_position, body.predecessor_record_sha256);

  const aggregate = codecs.fromReference(body.human_act_resolution_ref, body.event);
  const reference = aggregate.human_act_resolution_ref;
  const event = aggregate.event;
  const source = validateMeetingSourceProvenanceV1(body.source_provenance);
  const processor = validateDecisionProcessorProvenanceV1(
    body.processor_provenance,
  );

  const coordinates = {
    authority_id: body.authority_id as string,
    organization_id: body.organization_id as string,
    state_lineage_id: body.state_lineage_id as string,
  };
  assertCoordinates(reference, coordinates, "Human act reference");
  assertCoordinates(source, coordinates, "Source provenance");
  assertCoordinates(processor, coordinates, "Processor provenance");

  if (body.semantic_idempotency_key !== aggregate.semantic_idempotency_key) {
    fail("Record envelope body v4 semantic idempotency key does not match the human act");
  }
  assertEventProvenanceJoins(event, source, processor);

  return {
    schema_version: 4,
    kind: ORGANIZATION_RECORD_ENVELOPE_V4_KIND,
    envelope_id: body.envelope_id as string,
    ...coordinates,
    semantic_idempotency_key: body.semantic_idempotency_key,
    issued_at: body.issued_at as string,
    predecessor_position: body.predecessor_position,
    predecessor_record_sha256: body.predecessor_record_sha256 as Sha256Digest | null,
    human_act_resolution_ref: aggregate.human_act_resolution_ref,
    source_provenance: source,
    processor_provenance: processor,
    event: aggregate.event,
  };
}

function recordSignatureBytes(
  body: OrganizationRecordEnvelopeBodyV4,
  recordSha256: Sha256Digest,
  signingKeyId: Sha256Digest,
): Buffer {
  return canonicalJsonBytes({
    schema_version: 4,
    kind: ORGANIZATION_RECORD_SIGNATURE_V4_KIND,
    authority_id: body.authority_id,
    organization_id: body.organization_id,
    state_lineage_id: body.state_lineage_id,
    signing_key_id: signingKeyId,
    record_sha256: recordSha256,
  });
}

export function decodeRecordSignature(value: unknown, label: string): Buffer {
  if (
    typeof value !== "string" ||
    value.length < 8 ||
    value.length > 96 ||
    !CANONICAL_BASE64_PATTERN.test(value)
  ) {
    fail(`${label} signature must be bounded canonical base64`);
  }
  const signature = Buffer.from(value, "base64");
  if (signature.toString("base64") !== value) {
    fail(`${label} signature must be bounded canonical base64`);
  }
  try {
    assertP256LowS(signature);
  } catch (error) {
    fail(`${label} signature must be strict DER low-S P-256`, error);
  }
  return signature;
}

export function assertPinnedRecordSigner(
  body: {
    readonly authority_id: string;
    readonly organization_id: string;
    readonly state_lineage_id: string;
  },
  signingKey: P256SigningKeyDescriptor,
  pinnedAuthority: PinnedOrganizationAuthority,
  expectedStateLineageId: string,
  label: string,
): Buffer {
  assertText(expectedStateLineageId, "expected state lineage ID");
  const authority = resolvePinnedOrganizationAuthority(pinnedAuthority);
  if (
    body.authority_id !== authority.authority_id ||
    body.organization_id !== authority.organization_id ||
    body.state_lineage_id !== expectedStateLineageId
  ) {
    fail(`${label} does not match the pinned Authority and expected lineage`);
  }
  const expected = authority.signing_key;
  if (
    signingKey.key_id !== expected.key_id ||
    signingKey.algorithm !== expected.algorithm ||
    signingKey.public_key_spki_der_base64 !== expected.public_key_spki_der_base64
  ) {
    fail(`${label} signing key does not match the pinned Authority`);
  }
  return verifyP256SigningKeyDescriptor(expected, "organization Authority");
}

export function signerRecordSignature(
  signerResult: unknown,
  label: string,
): Buffer {
  if (!Buffer.isBuffer(signerResult)) {
    fail(`${label} signer must return signature bytes`);
  }
  const signature = Buffer.from(signerResult);
  try {
    assertP256LowS(signature);
  } catch (error) {
    fail(`${label} signer returned a non-canonical signature`, error);
  }
  return signature;
}

export function validateOrganizationRecordEnvelopeV4(
  value: unknown,
  codecs: RecordInputCodecRegistryV4,
): OrganizationRecordEnvelopeV4 {
  const wrapper = exactObject(value, RECORD_WRAPPER_KEYS, "Record envelope v4", MAX_ORGANIZATION_RECORD_DOCUMENT_BYTES);
  const body = validateOrganizationRecordEnvelopeBodyV4(wrapper.body, codecs);
  assertDigest(wrapper.record_sha256, "Record envelope v4 record_sha256");
  if (wrapper.record_sha256 !== canonicalSha256(body)) {
    fail("Record envelope v4 record digest does not match its body");
  }
  const descriptor = validateP256SigningKey(
    wrapper.signing_key_descriptor,
    "Record envelope v4 signing key descriptor",
  );
  decodeRecordSignature(wrapper.signature, "Record envelope v4");
  return {
    body,
    record_sha256: wrapper.record_sha256,
    signing_key_descriptor: descriptor,
    signature: wrapper.signature as string,
  };
}

function assertRecordSignature(
  envelope: OrganizationRecordEnvelopeV4,
  pinnedAuthority: PinnedOrganizationAuthority,
  expectedStateLineageId: string,
): void {
  const publicKey = assertPinnedRecordSigner(
    envelope.body,
    envelope.signing_key_descriptor,
    pinnedAuthority,
    expectedStateLineageId,
    "Record envelope v4",
  );
  let valid = false;
  try {
    valid = verifyP256LowSSignature(
      publicKey,
      recordSignatureBytes(
        envelope.body,
        envelope.record_sha256,
        envelope.signing_key_descriptor.key_id,
      ),
      Buffer.from(envelope.signature, "base64"),
    );
  } catch (error) {
    fail("Record envelope v4 signature is invalid", error);
  }
  if (!valid) fail("Record envelope v4 signature is invalid");
}

export function verifyOrganizationRecordEnvelopeV4(
  value: unknown,
  pinnedAuthority: PinnedOrganizationAuthority,
  expectedStateLineageId: string,
  codecs: RecordInputCodecRegistryV4,
): OrganizationRecordEnvelopeV4 {
  const envelope = validateOrganizationRecordEnvelopeV4(value, codecs);
  assertRecordSignature(envelope, pinnedAuthority, expectedStateLineageId);
  return envelope;
}

export async function createOrganizationRecordEnvelopeV4(
  value: CreateOrganizationRecordEnvelopeV4Input,
  pinnedAuthority: PinnedOrganizationAuthority,
  expectedStateLineageId: string,
  sign: AuthorityDetachedSigner,
  codecs: RecordInputCodecRegistryV4,
): Promise<OrganizationRecordEnvelopeV4> {
  const input = exactObject(value, CREATE_INPUT_KEYS, "Create record envelope v4 input", MAX_ORGANIZATION_RECORD_DOCUMENT_BYTES);
  const aggregate = codecs.validateInput(input.human_act_record_input);
  const authority = resolvePinnedOrganizationAuthority(pinnedAuthority);
  const body = validateOrganizationRecordEnvelopeBodyV4({
    schema_version: 4,
    kind: ORGANIZATION_RECORD_ENVELOPE_V4_KIND,
    envelope_id: input.envelope_id,
    authority_id: authority.authority_id,
    organization_id: authority.organization_id,
    state_lineage_id: expectedStateLineageId,
    semantic_idempotency_key: aggregate.semantic_idempotency_key,
    issued_at: input.issued_at,
    predecessor_position: input.predecessor_position,
    predecessor_record_sha256: input.predecessor_record_sha256,
    human_act_resolution_ref: aggregate.human_act_resolution_ref,
    source_provenance: input.source_provenance,
    processor_provenance: input.processor_provenance,
    event: aggregate.event,
  }, codecs);
  const recordSha256 = canonicalSha256(body);
  const signingKeyDescriptor = canonicalSnapshot(
    authority.signing_key,
    "Record envelope v4 signing key descriptor",
  );
  const signature = signerRecordSignature(
    await sign(
      recordSignatureBytes(body, recordSha256, signingKeyDescriptor.key_id),
      signingKeyDescriptor.key_id,
    ),
    "Record envelope v4",
  );
  const envelope: OrganizationRecordEnvelopeV4 = {
    body,
    record_sha256: recordSha256,
    signing_key_descriptor: signingKeyDescriptor,
    signature: signature.toString("base64"),
  };
  assertRecordSignature(envelope, pinnedAuthority, expectedStateLineageId);
  return envelope;
}
