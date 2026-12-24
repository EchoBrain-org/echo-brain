import { canonicalSha256 } from "@echo-brain/federation-protocol";
import type { Sha256Digest } from "@echo-brain/federation-protocol";
import { personRecordAtomIdV1, validatePersonRecordListV2 } from "@echo-brain/organization-api";
import type { OrganizationRecordDecisionBriefV1 } from "@echo-brain/organization-protocol";
import { OrganizationRecordAppenderV4, PersonRecordReaderV1, type PersonReadableRecordV1 } from "@echo-brain/organization-record/organization-record-api-v1";
import { once } from "node:events";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { COORDINATES, database, protocolAuthority } from "../../../packages/organization-record/test/fixtures/record-append-fixture.js";
import { SqlitePersonRecordReadAuditV1 } from "../src/adapters/persistence/sqlite/person-record-read-audit-v1.js";
import { applyAuthorityBaseline } from "@echo-brain/organization-authority-kernel/adapters/persistence/sqlite/baseline";
import { openAuthorityDatabase } from "@echo-brain/organization-authority-kernel/adapters/persistence/sqlite/open-authority-database";
import type { PersonAccessAuthorization } from "@echo-brain/organization-authority-kernel/application/ports/person-access-authorization";
import { createPersonRecordReadRouteV1, type CreatePersonRecordReadRouteV1Options } from "../src/composition/person-record-read-route.js";
import { createOrganizationAuthorityHttpServer } from "../src/presentation/organization-authority-http-server.js";
import type { PersonRecordReadHttpApplicationV1 } from "../src/presentation/person-record-read-http-application.js";
import { authorityHttpServerOptions } from "./fixtures/authority-http-server.js";
import { SIGNED_APPROVAL_APPROVER, SIGNED_APPROVAL_PROJECTORS, appendSignedApprovalV1, type SignedApprovalInputV1 } from "./fixtures/signed-approval-decision-v1.js";

const digest = (value: string): Sha256Digest => canonicalSha256({ value });
const databases: ReturnType<typeof openAuthorityDatabase>[] = [];
afterEach(() => { for (const database of databases.splice(0)) database.close(); });

const PROJECT = "prj_00000000-0000-4000-8000-000000000001";
const UNJOINED_PROJECT = "prj_00000000-0000-4000-8000-000000000002";
const READER = { principal_id: "principal_founder", membership_id: "membership_founder" };
const approver = {
  organization_id: COORDINATES.organization_id, principal_id: "principal_approver",
  membership_id: "membership_approver", display_name: "Maya Chen",
};

/** One signed approval as the record log hands it to a reader whose one project is PROJECT. */
async function readable(input: Partial<SignedApprovalInputV1> = {}): Promise<PersonReadableRecordV1> {
  const log = database();
  try {
    await appendSignedApprovalV1(new OrganizationRecordAppenderV4(log, COORDINATES, SIGNED_APPROVAL_PROJECTORS), protocolAuthority(),
      { approval_id: "approval-7", audit_sequence: 7, projects: [PROJECT], final_approver: approver, ...input });
    return new PersonRecordReaderV1(log).list({ ...COORDINATES, ...READER, project_ids: [PROJECT] })[0]!;
  } finally {
    log.close();
  }
}
let record: PersonReadableRecordV1;
beforeAll(async () => { record = await readable(); });

function authorization(
  values: Partial<PersonAccessAuthorization> = {},
): PersonAccessAuthorization {
  return {
    organization_id: COORDINATES.organization_id,
    ...READER,
    membership_type: "owner",
    identity_binding_id: "identity_founder",
    session_family_id: "session_founder",
    access_credential_sha256: digest("access"),
    access_expires_at: "2026-08-22T01:00:00.000Z",
    hard_reauthentication_at: "2026-08-22T02:00:00.000Z",
    person_state_sha256: digest("person"),
    session_state_sha256: digest("session"),
    checked_at: "2026-08-22T00:00:00.000Z",
    ...values,
  };
}

function setup(
  authorizations: readonly PersonAccessAuthorization[] = [
    authorization(),
    authorization(),
  ],
  overrides: Partial<CreatePersonRecordReadRouteV1Options> = {},
) {
  const authority = openAuthorityDatabase(":memory:");
  databases.push(authority);
  applyAuthorityBaseline(authority);
  let authenticateCalls = 0;
  const inputs: unknown[] = [];
  const route = createPersonRecordReadRouteV1({
    ...COORDINATES,
    sessions: {
      authenticateAccess: () => {
        const value = authorizations[authenticateCalls];
        authenticateCalls += 1;
        if (value === undefined) throw new Error("unexpected authentication");
        return value;
      },
    },
    records: {
      list: (input) => {
        inputs.push(input);
        return [record];
      },
    },
    audit: new SqlitePersonRecordReadAuditV1(authority),
    ...overrides,
  });
  return {
    authority,
    route,
    inputs,
    authenticateCalls: () => authenticateCalls,
  };
}

interface StoredBody { readonly human_act_resolution_ref: { kind: string }; readonly event: { kind: string; policy_id: string } }
const atom = (signal: string, of = record) => personRecordAtomIdV1(of.record_sha256, signal);

describe("Person V4 record read route", () => {
  it("binds current project grants to selection and denies a grant change before release", () => {
    let captures = 0;
    const value = setup(undefined, {
      capture_projects: () => {
        captures += 1;
        return { project_ids: [PROJECT], grants_sha256: digest(captures === 1 ? "grant-before" : "grant-after-rejoin") };
      },
    });
    expect(() => value.route.list({ access_token: "fixture" })).toThrow("person authentication failed");
    expect(value.inputs).toEqual([expect.objectContaining({ project_ids: [PROJECT] })]);
    expect(value.authority.prepare("SELECT count(*) n FROM authority_person_read_decision_audit_v2").get()).toEqual({ n: 0 });
  });

  const projectedApprover = () => ({
    ...COORDINATES, approval_id: record.approval_id, principal_id: approver.principal_id, membership_id: approver.membership_id,
  });

  it("names the record's approver as the directory names them now", () => {
    const membership = vi.fn(() => approver);
    const value = setup(undefined, { record_approver: SIGNED_APPROVAL_APPROVER, memberships: { membership } });
    expect(value.route.list({ access_token: "bearer-only" }).records[0]?.cited.approved_by).toBe("Maya Chen");
    expect(membership).toHaveBeenCalledExactlyOnceWith("membership_approver");
  });

  it.each([
    ["another kind of resolution", (body: StoredBody) => { body.human_act_resolution_ref.kind = "unknown-resolution-v1"; }],
    ["a rejection", (body: StoredBody) => { body.event.kind = "rejected"; }],
    ["another policy", (body: StoredBody) => { body.event.policy_id = "organization-member-readable-person-v2"; }],
  ])("releases nothing of a record that is %s", (_, change) => {
    const envelope = structuredClone(record.envelope) as unknown as { body: StoredBody };
    change(envelope.body);
    const value = setup(undefined, { records: { list: () => [{ ...record, envelope: envelope as never }] } });
    expect(() => value.route.list({ access_token: "bearer-only" })).toThrow();
    expect(value.authority.prepare("SELECT count(*) n FROM authority_person_read_decision_audit_v2").get()).toEqual({ n: 0 });
  });

  it.each([
    "authority_id", "organization_id", "state_lineage_id", "approval_id",
  ] as const)("rejects a projected approver with mismatched %s before looking up a name", (coordinate) => {
    const membership = vi.fn(() => approver);
    const value = setup(undefined, {
      record_approver: () => ({ ...projectedApprover(), [coordinate]: "another-record" }),
      memberships: { membership },
    });
    expect(value.route.list({ access_token: "bearer-only" }).records[0]?.cited).not.toHaveProperty("approved_by");
    expect(membership).not.toHaveBeenCalled();
  });

  it.each([
    undefined,
    { ...approver, organization_id: "another_org" },
    { ...approver, principal_id: "another_person" },
    { ...approver, membership_id: "another_tenure" },
    { ...approver, display_name: "" },
    { ...approver, display_name: "spoof\u202ename" },
  ])("omits an unavailable or mismatched approver: %j", (resolved) => {
    const value = setup(undefined, { record_approver: projectedApprover, memberships: { membership: () => resolved } });
    expect(value.route.list({ access_token: "bearer-only" }).records[0]?.cited).not.toHaveProperty("approved_by");
  });

  it("does not look up names for inaccessible records and withholds the list when caller membership changes", () => {
    const membership = vi.fn(() => approver);
    const project = vi.fn(projectedApprover);
    const empty = setup(undefined, { records: { list: () => [] }, record_approver: project, memberships: { membership } });
    expect(empty.route.list({ access_token: "bearer-only" }).records).toEqual([]);
    expect(project).not.toHaveBeenCalled();
    expect(membership).not.toHaveBeenCalled();
    const changed = setup([authorization(), authorization({ membership_id: "changed" })], {
      record_approver: projectedApprover, memberships: { membership },
    });
    expect(() => changed.route.list({ access_token: "bearer-only" })).toThrow("person authentication failed");
    expect(changed.authority.prepare("SELECT count(*) AS count FROM authority_person_read_decision_audit_v2").get()).toEqual({ count: 0 });
  });

  it("derives the V4 reader tuple from the bearer, rechecks it at release, and commits one minimized audit", () => {
    const value = setup();
    const response = value.route.list({
      access_token: "bearer-only",
      limit: 3,
    });

    expect(value.authenticateCalls()).toBe(2);
    expect(value.inputs).toEqual([
      {
        ...COORDINATES,
        ...READER,
        limit: 3,
      },
    ]);
    const none = { items: [] };
    expect(response).toEqual({
      schema_version: 2,
      kind: "echo-clean-person-record-list-v2",
      records: [
        {
          approval_id: record.approval_id,
          record_sha256: record.record_sha256,
          audience_project_ids: [PROJECT],
          association_project_ids: [PROJECT],
          // No approver projector is composed here, so no name resolves.
          cited: {
            schema_version: 1, kind: "echo-person-cited-record-v1", record_sha256: record.record_sha256, policy_id: "project-members-readable-person-v1",
            approved_at: "2026-08-21T12:02:00.000Z", all_day: false, participants: [], participants_more: false,
            decisions: { items: [{ atom_id: atom("decision-approval-7-0"), text: "Decision 0", status: "decided", quotes: [] }] }, actions: none, rationales: none,
          },
        },
      ],
    });
    // The Person client accepts exactly what the route releases.
    expect(validatePersonRecordListV2(JSON.parse(JSON.stringify(response)))).toEqual(response);
    expect(Object.isFrozen(response)).toBe(true);
    expect(Object.isFrozen(response.records)).toBe(true);

    const audit = value.authority
      .prepare(
        `SELECT body_json, context_kind, prompt_sha256, answer_sha256, recorded_at
           FROM authority_person_read_decision_audit_v2`,
      )
      .get() as {
      body_json: string;
      context_kind: string;
      prompt_sha256: string | null;
      answer_sha256: string | null;
      recorded_at: string;
    };
    expect(JSON.parse(audit.body_json)).toMatchObject({
      kind: "echo-clean-person-record-read-audit-v1",
      read_mode: "layer1",
      ...COORDINATES,
      ...READER,
      result_count: 1,
    });
    expect(audit).toMatchObject({ recorded_at: "2026-08-22T00:00:00.000Z", context_kind: "record_read", prompt_sha256: null, answer_sha256: null });
  });

  it("does not release an exact record after membership changes and preserves prior audit evidence", () => {
    const value = setup([
      authorization(),
      authorization(),
      authorization(),
      authorization({ membership_id: "membership_revoked" }),
    ]);
    const record_sha256 = digest("old-cited-record");
    expect(value.route.list({ access_token: "bearer-only", record_sha256 })).toMatchObject({
      kind: "echo-clean-person-record-list-v2",
      records: [{ record_sha256: record.record_sha256 }],
    });
    expect(value.inputs).toEqual([expect.objectContaining({ record_sha256 })]);
    expect(value.authenticateCalls()).toBe(2);
    expect(value.authority.prepare("SELECT count(*) AS count FROM authority_person_read_decision_audit_v2").get()).toEqual({ count: 1 });
    expect(() => value.route.list({ access_token: "bearer-only", record_sha256 })).toThrow(
      "person authentication failed",
    );
    expect(
      value.authority
        .prepare(
          `SELECT count(*) AS count FROM authority_person_read_decision_audit_v2`,
        )
        .get(),
    ).toEqual({ count: 1 });
  });
});

describe("a listed record as Ask cites it", () => {
  type Brief = OrganizationRecordDecisionBriefV1;
  const base = { subject: null, confidence: null };
  const evidence = (brief: Brief, ...quotes: readonly { readonly quote?: string; readonly started_at?: string }[]) =>
    (quotes.length === 0 ? [{}] : quotes).map((quote) => ({ meeting_id: brief.meeting.id, block_id: "block", ...quote }));
  /** What the route lists of one approval that only the reader, its approver, may read: such a record keeps its quotes. */
  async function listed(input: Partial<SignedApprovalInputV1>) {
    const mine = await readable({ projects: [], final_approver: READER, ...input });
    return { mine, item: setup(undefined, { records: { list: () => [mine] } }).route.list({ access_token: "bearer-only" }).records[0]! };
  }

  it("keeps the meeting, who was there and what was approved, as display text", async () => {
    const { mine, item } = await listed({
      brief: (brief) => ({
        ...brief,
        meeting: {
          ...brief.meeting, title: "Tuesday\u0007sync ",
          time: { scheduled_start_at: "2026-09-15T17:00:00.000Z", timezone: "America/Los_Angeles" },
          participants: [{ id: "p1", display_name: "Maya Chen" }, { id: "p2", display_name: "Ari" }, { id: "p3", display_name: " Maya Chen" }, { id: "p4" }],
        },
        decisions: [{ ...base, id: "d1", kind: "decision", text: "Ship annual plans first.", status: "proposed", evidence: evidence(brief,
          { quote: "Annual first.", started_at: "2026-09-15T17:12:00.000Z" }, { quote: "Annual first. " }, { quote: "Two" }, { quote: "\u200b" }, {}) }],
        actions: [{ ...base, id: "a1", kind: "action", text: "Update\npricing.", owner: null, due_at: null, evidence: evidence(brief) }],
        rationales: [{ ...base, id: "r1", kind: "rationale", text: "It funds the launch.", supports_signal_ids: ["d1"], evidence: evidence(brief) }],
      }),
    });
    expect(item.cited).toEqual({
      schema_version: 1, kind: "echo-person-cited-record-v1", record_sha256: mine.record_sha256, policy_id: "restricted-reviewer-person-v2",
      title: "Tuesday sync", approved_at: "2026-08-21T12:02:00.000Z", started_at: "2026-09-15T17:00:00.000Z", timezone: "America/Los_Angeles", all_day: false,
      participants: ["Maya Chen", "Ari"], participants_more: false,
      decisions: { items: [{ atom_id: atom("d1", mine), text: "Ship annual plans first.", status: "proposed",
        quotes: [{ quote: "Annual first.", started_at: "2026-09-15T17:12:00.000Z" }, { quote: "Two" }] }] },
      actions: { items: [{ atom_id: atom("a1", mine), text: "Update pricing.", quotes: [] }] },
      rationales: { items: [{ atom_id: atom("r1", mine), text: "It funds the launch.", quotes: [] }] },
    });
  });

  it("keeps every item, participant, quote and confirmed owner, each text whole", async () => {
    const whole = "x".repeat(300_000);
    const { item } = await listed({
      signals: { decisions: 40, actions: 41 },
      brief: (brief) => ({
        ...brief,
        meeting: { ...brief.meeting, participants: Array.from({ length: 40 }, (_, index) => ({ id: `p${index}`, display_name: `Person ${index}` })) },
        decisions: brief.decisions.map((decision, index) => index > 0 ? decision
          : { ...decision, text: whole, evidence: evidence(brief, ...Array.from({ length: 50 }, (_, quote) => ({ quote: `Quote ${quote}` }))) }),
      }),
      // The first action's owner is left unconfirmed.
      action_owners: Array.from({ length: 40 }, (_, index) => ({ signal_id: `action-approval-7-${index + 1}`, owner: `Owner ${index + 1}` })),
    });
    expect(item.cited.participants).toHaveLength(40);
    expect(item.cited.decisions.items).toHaveLength(40);
    expect(item.cited.decisions.items[0]!.text).toBe(whole);
    expect(item.cited.decisions.items[0]!.quotes).toHaveLength(50);
    expect(item.cited.actions.items.map(({ owner }) => owner)).toEqual([undefined, ...Array.from({ length: 40 }, (_, index) => `Owner ${index + 1}`)]);
  });

  it("leaves out an item with no visible text, and still lists its record's other items and the other records", async () => {
    const mine = await readable({
      signals: { decisions: 2 },
      brief: (brief) => ({ ...brief, decisions: brief.decisions.map((decision, index) => index > 0 ? decision : { ...decision, text: "\u200b" }) }),
    });
    const { records } = setup(undefined, { records: { list: () => [mine, record] } }).route.list({ access_token: "bearer-only" });
    expect(records.map(({ cited }) => cited.decisions.items.map(({ atom_id, text }) => ({ atom_id, text })))).toEqual([
      [{ atom_id: atom("decision-approval-7-1", mine), text: "Decision 1" }],
      [{ atom_id: atom("decision-approval-7-0"), text: "Decision 0" }],
    ]);
  });

  it("says where a record kept for its approver alone is filed, and that no project may read it", async () => {
    const { item } = await listed({ projects: [PROJECT, UNJOINED_PROJECT], private: true });
    expect(item).toMatchObject({ audience_project_ids: [], association_project_ids: [PROJECT], cited: { policy_id: "restricted-reviewer-person-v2" } });
  });
});

async function startRecordServer(application: PersonRecordReadHttpApplicationV1) {
  const server = createOrganizationAuthorityHttpServer(authorityHttpServerOptions({ person_record_read: application }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("server did not bind");
  return {
    url: `http://127.0.0.1:${String(address.port)}`,
    async close() { const closed = once(server, "close"); server.close(); await closed; },
  };
}

describe("Person exact record HTTP query", () => {
  it("accepts one exact digest and rejects duplicate or combined query keys", async () => {
    const record_sha256 = digest("old-cited-record");
    const list = vi.fn(() => Object.freeze({
      schema_version: 2 as const,
      kind: "echo-clean-person-record-list-v2" as const,
      records: Object.freeze([]),
    }));
    const server = await startRecordServer({ list });
    try {
      const headers = { authorization: "Bearer bearer-only" };
      const exact = await fetch(`${server.url}/v1/person/records?record_sha256=${record_sha256}`, { headers });
      expect(exact.status).toBe(200);
      expect(list).toHaveBeenCalledWith({ access_token: "bearer-only", record_sha256 });
      for (const query of [
        `record_sha256=${record_sha256}&limit=1`,
        `record_sha256=${record_sha256}&record_sha256=${record_sha256}`,
      ]) {
        const response = await fetch(`${server.url}/v1/person/records?${query}`, { headers });
        expect(response.status).toBe(400);
      }
      expect(list).toHaveBeenCalledTimes(1);
    } finally {
      await server.close();
    }
  });
});
