import { canonicalSha256, sha256Digest } from "@echo-brain/federation-protocol";
import {
  OrganizationRecordAppenderV4,
  PersonRecordReaderV1,
} from "@echo-brain/organization-record/organization-record-api-v1";
import { applyAuthorityBaseline } from "@echo-brain/organization-authority-kernel/adapters/persistence/sqlite/baseline";
import { openAuthorityDatabase } from "@echo-brain/organization-authority-kernel/adapters/persistence/sqlite/open-authority-database";
import type { PersonAccessAuthorization } from "@echo-brain/organization-authority-kernel/application/ports/person-access-authorization";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  COORDINATES,
  database,
  protocolAuthority,
} from "../../../packages/organization-record/test/fixtures/record-append-fixture.js";
import { SqlitePersonRecordReadAuditV1 } from "../src/adapters/persistence/sqlite/person-record-read-audit-v1.js";
import { createPersonRecordReadRouteV1 } from "../src/composition/person-record-read-route.js";
import { SIGNED_APPROVAL_APPROVER, SIGNED_APPROVAL_PROJECTORS, appendSignedApprovalV1 } from "./fixtures/signed-approval-decision-v1.js";

/**
 * What the Layer 1 record list says beyond the records its reader may read: nothing (ADR-0020). An owner is held to it as
 * an employee is, even for records they approved themselves.
 */

const OWNER = { principal_id: "principal-owner", membership_id: "membership-owner" };
const MEMBER = { principal_id: "principal-member", membership_id: "membership-member" };
const SOMEONE_ELSE = { principal_id: "principal-other", membership_id: "membership-other" };
const SHARED_PROJECT = "prj_00000000-0000-4000-8000-000000000011";
const UNJOINED_PROJECT = "prj_00000000-0000-4000-8000-000000000012";
const PROVIDER_SUBJECT = "U0PROVIDERSUBJECT";
const PARTICIPANT_EMAIL = "participant@example.test";

/** A signed-in person whose one current project grant is the shared project. */
const person = (who: typeof OWNER, membership_type: "owner" | "employee"): PersonAccessAuthorization => ({
  ...who,
  organization_id: COORDINATES.organization_id,
  membership_type,
  identity_binding_id: "identity",
  session_family_id: "session",
  access_credential_sha256: sha256Digest("access"),
  access_expires_at: "2026-08-22T01:00:00.000Z",
  hard_reauthentication_at: "2026-08-22T02:00:00.000Z",
  person_state_sha256: sha256Digest("person"),
  session_state_sha256: sha256Digest("session"),
  checked_at: "2026-08-22T00:00:00.000Z",
});

interface StoredEnvelope {
  readonly body: {
    readonly predecessor_record_sha256: string | null;
    readonly source_provenance: { readonly external_id: string };
    readonly human_act_resolution_ref: { readonly command_id: string; readonly audit_event_id: string; readonly audit_entry_sha256: string };
    readonly event: { readonly approved_snapshot: { readonly approved_payload: { readonly brief: { readonly decisions: readonly { readonly evidence: readonly { readonly block_id: string }[] }[] } } } };
  };
}

/** Every number a response carries, by field name, but the versions of its own shapes. */
function numbers(value: unknown): readonly string[] {
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, child]) => typeof child === "number" ? key === "schema_version" ? [] : [key] : numbers(child));
}

describe.each([
  { reader: "an employee", authorization: person(MEMBER, "employee"), readable: ["shared", "shared-and-unjoined"] },
  { reader: "the owner", authorization: person(OWNER, "owner"), readable: ["shared", "owner-private", "shared-and-unjoined"] },
])("Person Layer 1 record list disclosure to $reader", ({ authorization, readable }) => {
  const record = database();
  const authorityDatabase = openAuthorityDatabase(":memory:");
  let released: unknown;
  let stored: readonly StoredEnvelope[];

  beforeAll(async () => {
    applyAuthorityBaseline(authorityDatabase);
    const authority = protocolAuthority();
    const app = new OrganizationRecordAppenderV4(record, COORDINATES, SIGNED_APPROVAL_PROJECTORS);
    const approvals = new Map<string, string>();
    // In log order: a project record, one its owner alone reads though it is filed in projects, one neither reader may read, and a project record.
    for (const [index, [name, projects, final_approver, isPrivate]] of ([
      ["shared-and-unjoined", [SHARED_PROJECT, UNJOINED_PROJECT], OWNER, false],
      ["owner-private", [SHARED_PROJECT, UNJOINED_PROJECT], OWNER, true],
      ["hidden", [], SOMEONE_ELSE, false],
      ["shared", [SHARED_PROJECT], OWNER, false],
    ] as const).entries()) {
      approvals.set(await appendSignedApprovalV1(app, authority, {
        approval_id: name, audit_sequence: index + 1, projects, final_approver, surface: "slack", ...(isPrivate ? { private: true as const } : {}),
        brief: (brief) => ({ ...brief, meeting: { ...brief.meeting, participants: [{ id: "participant-1", display_name: "Maya Chen",
          identities: [{ kind: "source", value: PROVIDER_SUBJECT }, { kind: "email", value: PARTICIPANT_EMAIL }] }] } }),
      }), name);
    }
    const response = createPersonRecordReadRouteV1({
      ...COORDINATES,
      sessions: { authenticateAccess: () => authorization },
      records: new PersonRecordReaderV1(record),
      audit: new SqlitePersonRecordReadAuditV1(authorityDatabase),
      capture_projects: () => ({ project_ids: [SHARED_PROJECT], grants_sha256: canonicalSha256([SHARED_PROJECT]) }),
      record_approver: SIGNED_APPROVAL_APPROVER,
      memberships: { membership: () => ({ ...OWNER, organization_id: COORDINATES.organization_id, display_name: "Owen Owner" }) },
    }).list({ access_token: "bearer" });
    expect(response.records.map((item) => approvals.get(item.approval_id))).toEqual(readable);
    released = response;
    stored = response.records.map((item) => JSON.parse(record.prepare("SELECT canonical_envelope FROM organization_record_log WHERE record_sha256 = ?")
      .pluck().get(item.record_sha256) as string) as StoredEnvelope);
  });

  afterAll(() => {
    record.close();
    authorityDatabase.close();
  });

  /** The stored envelopes of the released records say each of these, and the response says none. */
  function expectWithheld(values: readonly string[]): void {
    const said = (text: string) => values.filter((value) => text.includes(value));
    expect(said(JSON.stringify(stored))).toEqual(values);
    expect(said(JSON.stringify(released))).toEqual([]);
  }

  it("does not name a project the reader is not a member of", () => {
    expectWithheld([UNJOINED_PROJECT]);
  });

  it("does not let the reader count records it cannot see", () => {
    // No position, predecessor position or audit sequence, whatever it is called, and not the digest of the record before.
    expect(numbers(released)).toEqual([]);
    expectWithheld([stored[0]!.body.predecessor_record_sha256!]);
  });

  it("does not release the audit entry that authorized a record", () => {
    expectWithheld(stored.flatMap(({ body: { human_act_resolution_ref: act } }) => [act.audit_event_id, act.audit_entry_sha256, act.command_id]));
  });

  it("does not release a provider subject, an email, or the approver's ids", () => {
    expectWithheld([PROVIDER_SUBJECT, PARTICIPANT_EMAIL, OWNER.principal_id, OWNER.membership_id]);
  });

  it("does not release coordinates of the meeting's transcript, which no approval shares", () => {
    expectWithheld(stored.flatMap(({ body }) => [body.source_provenance.external_id,
      ...body.event.approved_snapshot.approved_payload.brief.decisions.flatMap((decision) => decision.evidence.map((span) => span.block_id))]));
  });
});
