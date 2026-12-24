import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { canonicalSha256, sha256Digest, type Sha256Digest } from "@echo-brain/federation-protocol";
import {
  PERSON_ANSWER_PATH_V7,
  PERSON_LIST_PATH_V1,
  PERSON_OPEN_PATH_V1,
  createPersonAskProgressDecoderV3,
  type PersonListResponseV1,
  type PersonOpenResponseV1,
} from "@echo-brain/organization-api";
import type { StructuredGenerationInput, StructuredGenerationPort } from "@echo-brain/organization-authority-kernel/answer-composition/structured-generation-v1";
import type { AuthorityPersonMembershipBinding } from "@echo-brain/organization-authority-kernel/application/ports/authority-repository";
import type { OrganizationRecordDecisionBriefV1 } from "@echo-brain/organization-protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { COORDINATES } from "../../../packages/organization-record/test/fixtures/record-append-fixture.js";
import { SqlitePersonDocumentRepositoryV1 } from "../src/adapters/persistence/sqlite/document-v1.js";
import { SqlitePersonAgenticAskAuditV1 } from "../src/adapters/persistence/sqlite/person-agentic-ask-audit-v1.js";
import { SqlitePersonListDirectoryV1 } from "../src/adapters/persistence/sqlite/person-list-directory-v1.js";
import { SqlitePersonOriginalContextRetrievalV1 } from "../src/adapters/persistence/sqlite/person-original-context-retrieval-v1.js";
import { SqlitePersonOriginalItemsV1 } from "../src/adapters/persistence/sqlite/person-original-items-v1.js";
import { SqlitePersonTextSourceInboxV1 } from "../src/adapters/persistence/sqlite/person-text-source-v1.js";
import { SqliteProjectContextRepositoryV1 } from "../src/adapters/persistence/sqlite/project-context-v1.js";
import { createPersonDocumentApplicationV1 } from "../src/application/document-v1.js";
import type { PersonMeetingItemsPortV1, PersonOriginalItemsPortV1 } from "../src/application/ports/person-list-v1.js";
import { createProjectContextApplicationV1 } from "../src/application/project-context-application-v1.js";
import { createPersonLiveAnswerRouteV1 } from "../src/composition/person-live-answer-route-v1.js";
import { PersonDocumentProcessingV1 } from "../src/composition/person-document-processing-v1.js";
import { decodePersonListCursorV1, encodePersonListCursorV1, type PersonListPositionsV1 } from "../src/composition/person-list-cursor-v1.js";
import { createPersonListRouteV1 } from "../src/composition/person-list-v1-route.js";
import { personMeetingReleaseOptionsV1 } from "../src/composition/person-record-search-route.js";
import { createOrganizationAuthorityHttpServer } from "../src/presentation/organization-authority-http-server.js";
import { authorityHttpServerOptions } from "./fixtures/authority-http-server.js";
import { decodeAll } from "./fixtures/ask-over-http.js";
import { APPROVER_X, EMP_A, EMP_B, EMP_C, EVERYONE, OWNER, PROJECT_NAMES, PROJ_X, SHARED, T, UNJOINED, meetingWorld, type MeetingWorldV1 } from "./fixtures/person-meeting-world.js";
import { addMembership, authorization, seedProject } from "./fixtures/project-context-sqlite.js";
import { SIGNED_APPROVAL_APPROVER, SIGNED_APPROVAL_PRIVATE_MARKER } from "./fixtures/signed-approval-decision-v1.js";

/**
 * The person list and open (ADR-0024) on real SQLite stores and signed
 * approvals, composed as the Authority runtime composes them and served by the
 * real HTTP server. Owner and employee readers; every negative disclosure case
 * of the spec, Ask's included (N-16).
 */

type Actor = AuthorityPersonMembershipBinding;
type Token = "owner" | "emp_a" | "emp_b" | "emp_c" | "returned";
type NoteAudience = { readonly kind: "only_me" | "team" } | { readonly kind: "project"; readonly project_id: string } | { readonly kind: "projects"; readonly project_ids: readonly string[] };

/** EMP_A's principal under a second membership: the same person, a new tenure. */
const RETURNED: Actor = { ...EMP_A, membership_id: "mem_emp_a_returned" };
/** A second project the owner leads, so project cursors have two scopes to cross. */
const OWNER_B = "prj_dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const NONEXISTENT = "prj_eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const QUOTE = "QUOTE-SECRET-EVIDENCE";
const FORBIDDEN_KEYS = new Set(["count", "total", "position", "log_position", "record_position", "generation_id", "audit_sequence", "approval_id", "request_id", "envelope", "source_id", "revision_id", "source_sha256"]);
const NOT_FOUND_BODY = '{"error":{"code":"not_found","message":"request failed"}}';
/** An invalid request names the rule it broke, the same for every reader: it is checked before any access. */
const INVALID_BODY = expect.stringMatching(/^\{"error":\{"code":"invalid_request","message":"[^"]+"\}\}$/u);
const INVALID_REF_BODY = '{"error":{"code":"invalid_request","message":"Person open request ref is invalid"}}';
const UNAUTHORIZED_BODY = '{"error":{"code":"unauthorized","message":"request failed"}}';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

/** Every key of a JSON value, at any depth, except an atom part's own count. */
function keys(value: unknown, parent = ""): string[] {
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, child]) => [
    ...(Array.isArray(value) || (parent === "part" && key === "count") ? [] : [key]),
    ...keys(child, Array.isArray(value) ? parent : key),
  ]);
}

/** Records every call a store receives, so a test can prove none ran. */
function counted<T extends object>(target: T, calls: string[]): T {
  return new Proxy(target, {
    get(object, property, receiver) {
      const value: unknown = Reflect.get(object, property, receiver);
      return typeof value === "function" ? (...args: unknown[]) => { calls.push(String(property)); return (value as (...input: unknown[]) => unknown).apply(object, args); } : value;
    },
  });
}

async function disclosureWorld() {
  const w: MeetingWorldV1 = await meetingWorld();
  cleanups.push(() => w.close());
  const org = COORDINATES.organization_id;
  // APPROVER_X authors across SHARED and UNJOINED; no reader holds UNJOINED.
  w.grant(SHARED, APPROVER_X);
  seedProject(w.authority, OWNER_B, OWNER, { name: "Owner side project", created_at: T(1) });
  w.grant(OWNER_B, OWNER);
  addMembership(w.authority, RETURNED, "Ari Employee", "ari-returned@example.test");
  await w.approve({
    name: "quoted", approval_id: "apr_quoted", projects: [EVERYONE], final_approver: APPROVER_X, issued_at: T(8),
    brief: (brief: OrganizationRecordDecisionBriefV1) => ({
      ...brief,
      decisions: brief.decisions.map((signal) => ({ ...signal, evidence: signal.evidence.map((span) => ({ ...span, quote: `${QUOTE} ${span.block_id}` })) })),
    }),
  });
  // An employee's Only me approval, which the owner must never see.
  await w.approve({ name: "emp_a_only", approval_id: "apr_emp_a_only", projects: [], final_approver: EMP_A, issued_at: T(9) });
  // EMP_B's own Only me approval: its only approved meeting of its own.
  await w.approve({ name: "b_only", approval_id: "apr_b_only", projects: [], final_approver: EMP_B, issued_at: T(10) });
  w.rebuild();

  // Originals, authored through the real applications on the same Authority database.
  let clock = Date.parse("2026-09-02T12:00:00.000Z");
  // Short ticks: an extraction lease lasts 60 seconds of this clock.
  const now = () => new Date(clock += 1_000).toISOString();
  const authors: Readonly<Record<string, Actor>> = { owner: OWNER, emp_a: EMP_A, emp_b: EMP_B, emp_c: EMP_C, approver_x: APPROVER_X };
  const author = (token: string) => authorization(authors[token]!);
  const projects = createProjectContextApplicationV1({ authenticate: author, repository: new SqliteProjectContextRepositoryV1(w.authority, now) });
  const repository = new SqlitePersonDocumentRepositoryV1(w.authority, now);
  const documents = createPersonDocumentApplicationV1({ repository, authenticate: author });
  const requestIds: string[] = [];
  const note = (token: string, audience: NoteAudience, associations: readonly string[] = []): string => {
    const request_id = randomUUID();
    requestIds.push(request_id);
    const receipt = projects.submitUploadV3(token, { schema_version: 3, kind: "echo-person-update-submit-v3", request_id, title: `Note ${requestIds.length}`, text: `note text ${requestIds.length}`, association_project_ids: associations, audience } as never);
    return `note:${receipt.context_id}`;
  };
  const document = (token: string, audience: NoteAudience, associations: readonly string[] = [], chunks: readonly string[] = ["document text"]): string => {
    const request_id = randomUUID();
    requestIds.push(request_id);
    const bytes = Buffer.from(chunks.join("\n"));
    const saved = documents.uploadV2(token, {
      schema_version: 2, kind: "echo-person-document-upload-v2", request_id, filename: `document-${requestIds.length}.md`, title: `Doc ${requestIds.length}`,
      content_length: bytes.byteLength, sha256: sha256Digest(bytes), audience, association_project_ids: associations,
    } as never, bytes);
    const claim = repository.claimExtraction();
    expect(claim?.document_id).toBe(saved.document_id);
    repository.completeExtraction(claim!, {
      status: "ready", sourceSha256: claim!.source_sha256, extractorVersion: "fixture-1", message: null,
      chunks: chunks.map((text, index) => ({ anchor_kind: "paragraph" as const, anchor_start: index + 1, text })),
    });
    return `document:${saved.document_id}`;
  };
  const refs = {
    ownerOnlyNote: note("owner", { kind: "only_me" }),
    ownerSharedNote: note("owner", { kind: "project", project_id: SHARED }, [SHARED]),
    empAOnlyNote: note("emp_a", { kind: "only_me" }),
    empASharedNote: note("emp_a", { kind: "project", project_id: SHARED }, [SHARED]),
    empATeamNote: note("emp_a", { kind: "team" }, [SHARED]),
    // Only me, filed in SHARED, which the owner holds too (ADR-0049).
    empAFiledOnlyNote: note("emp_a", { kind: "only_me" }, [SHARED]),
    unjoinedNote: note("approver_x", { kind: "projects", project_ids: [SHARED, UNJOINED] }, [SHARED, UNJOINED]),
    empBTeamNote: note("emp_b", { kind: "team" }),
    ownerOnlyDocument: document("owner", { kind: "only_me" }),
    ownerSharedDocument: document("owner", { kind: "project", project_id: SHARED }, [SHARED]),
    empAOnlyDocument: document("emp_a", { kind: "only_me" }),
    empASharedDocument: document("emp_a", { kind: "project", project_id: SHARED }, [SHARED]),
    empAFiledOnlyDocument: document("emp_a", { kind: "only_me" }, [SHARED]),
    unjoinedDocument: document("approver_x", { kind: "projects", project_ids: [SHARED, UNJOINED] }, [SHARED, UNJOINED]),
    longDocument: document("emp_b", { kind: "team" }, [], Array.from({ length: 11 }, (_, index) => `Paragraph ${index + 1}.`)),
  };
  // Enough SHARED notes that its list takes more than one page for each reader who holds it.
  for (let index = 0; index < 20; index += 1) note("approver_x", { kind: "project", project_id: SHARED }, [SHARED]);
  // Lists read custody; Ask reads notes only once the text inbox admitted them.
  const inbox = new PersonDocumentProcessingV1(repository, undefined, new SqlitePersonTextSourceInboxV1(w.authority, now));
  const admitNotes = async () => { while (await inbox.runOnce(new AbortController().signal) === "admitted") { /* next note */ } };

  // The runtime's composition, with the world's sessions plus the returned tenure.
  let returnedChecks = Date.parse("2026-09-25T00:00:00.000Z");
  const sessions = {
    authenticateAccess: ({ access_token }: { readonly access_token: string }) => access_token === "returned"
      ? authorization(RETURNED, { session_state_sha256: canonicalSha256(w.session.state), checked_at: new Date(returnedChecks += 1).toISOString() })
      : w.sessions.authenticateAccess({ access_token }),
  };
  const originals = new SqlitePersonOriginalContextRetrievalV1(w.authority, sessions, org);
  const storeCalls: string[] = [];
  const hooks: { afterCollect?: () => void } = {};
  const items: PersonOriginalItemsPortV1 = counted(new SqlitePersonOriginalItemsV1(w.authority, sessions, org), storeCalls);
  // The runtime's own meeting options: the approver and the directory that names it.
  const records = w.route({ sessions, record_approver: undefined, memberships: undefined, ...personMeetingReleaseOptionsV1({ record_approver: SIGNED_APPROVAL_APPROVER, memberships: w.memberships }) });
  const meetings: PersonMeetingItemsPortV1 = counted({
    collectMeetings: (input) => { const collected = records.collectMeetings(input); hooks.afterCollect?.(); return collected; },
    commitMeetings: (input) => records.commitMeetings(input),
    revalidateMeetingRelease: (input) => records.revalidateMeetingRelease(input),
  } satisfies PersonMeetingItemsPortV1, storeCalls);
  // N-16's Ask model lists both sources, opens everything they list, four reads a step, and cites all of it.
  let unopened: string[] = [];
  const everything: StructuredGenerationPort = {
    async generate(input: StructuredGenerationInput) {
      const prompt = JSON.parse(input.user_prompt) as { readonly question: string; readonly step?: number; readonly last_results?: readonly { readonly tool: string; readonly items?: readonly string[] }[];
        readonly opened?: readonly { readonly id: string }[]; readonly evidence?: readonly { readonly id: string }[] };
      if ((input.schema.properties as Readonly<Record<string, unknown>>).blocks !== undefined) {
        const ids = prompt.evidence!.map((entry) => entry.id);
        const groups = Array.from({ length: Math.ceil(ids.length / 12) }, (_, index) => ({ text: `Group ${index + 1} of what I added.`, evidence: ids.slice(index * 12, index * 12 + 12) }));
        return { blocks: [{ block: "answer", sentences: groups.slice(0, 1) }, { block: "text", sentences: groups.slice(1) }].filter((block) => block.sentences.length > 0), not_found: [] };
      }
      const part = (status: string, evidence: readonly string[] = []) => [{ question: prompt.question, needs: [{ need: "what I added", status, evidence }], notes: "" }];
      if (prompt.step === 1) return { parts: part("open"), actions: [{ tool: "list", args: { source: "meetings" } }, { tool: "list", args: { source: "documents" } }] };
      if (prompt.step === 2) unopened = (prompt.last_results ?? []).flatMap((result) => result.tool === "list" ? result.items ?? [] : []);
      if (unopened.length > 0) return { parts: part("open"), actions: unopened.splice(0, 4).map((id) => ({ tool: "open", args: { id } })) };
      return { parts: part("found", (prompt.opened ?? []).map((entry) => entry.id).slice(0, 12)), actions: [{ tool: "finish", args: {} }] };
    },
  };
  const server = createOrganizationAuthorityHttpServer(authorityHttpServerOptions({
    person_list: createPersonListRouteV1({
      organization_id: org, sessions, directory: new SqlitePersonListDirectoryV1(w.authority),
      originals: items, meetings,
    }),
    person_answer_v7: createPersonLiveAnswerRouteV1({
      authority_id: COORDINATES.authority_id, organization_id: org, state_lineage_id: COORDINATES.state_lineage_id,
      sessions: sessions as never, originals, records, model: everything,
      generation: { generation_adapter_id: "fixture", planner_model: "fixture", answer_model: "fixture", timeout_ms: 25_000, context_tokens: 32_768, max_output_tokens: 8_000 },
      audit: new SqlitePersonAgenticAskAuditV1(w.authority),
    }),
  }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanups.push(async () => { const closed = once(server, "close"); server.close(); server.closeAllConnections(); await closed; });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("missing address");
  const origin = `http://127.0.0.1:${address.port}`;

  const bodies: string[] = [];
  const post = async (path: string, token: Token, body: unknown) => {
    const response = await fetch(`${origin}${path}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    const text = await response.text();
    bodies.push(text);
    return { status: response.status, text };
  };
  const list = async (token: Token, request: Readonly<Record<string, unknown>>) => post(PERSON_LIST_PATH_V1, token, { schema_version: 1, ...request });
  const open = async (token: Token, ref: string, cursor?: string) => post(PERSON_OPEN_PATH_V1, token, { schema_version: 1, ref, ...(cursor === undefined ? {} : { cursor }) });
  const walk = async (token: Token, request: Readonly<Record<string, unknown>>): Promise<PersonListResponseV1[]> => {
    const pages: PersonListResponseV1[] = [];
    let cursor: string | null = null;
    do {
      const response = await list(token, { ...request, ...(cursor === null ? {} : { cursor }) });
      expect(response.status).toBe(200);
      const page = JSON.parse(response.text) as PersonListResponseV1;
      pages.push(page);
      cursor = page.next_cursor;
    } while (cursor !== null && pages.length < 20);
    return pages;
  };
  const listed = async (token: Token, request: Readonly<Record<string, unknown>>) => (await walk(token, request)).flatMap((page) => page.items);
  const refsOf = async (token: Token, request: Readonly<Record<string, unknown>>): Promise<string[]> => (await listed(token, request)).map((item) => item.ref);
  const openAll = async (token: Token, ref: string): Promise<PersonOpenResponseV1[]> => {
    const pages: PersonOpenResponseV1[] = [];
    let cursor: string | undefined;
    do {
      const response = await open(token, ref, cursor);
      expect(response.status).toBe(200);
      const page = JSON.parse(response.text) as PersonOpenResponseV1;
      pages.push(page);
      cursor = page.next_cursor ?? undefined;
    } while (cursor !== undefined && pages.length < 20);
    return pages;
  };
  const pageAudits = () => (w.authority.prepare("SELECT body_json FROM authority_project_read_audit_v1").all() as { readonly body_json: string }[])
    .map((row) => JSON.parse(row.body_json) as Record<string, unknown>).filter((body) => body.kind === "echo-person-list-page-audit-v1");
  const originalAudits = () => (w.authority.prepare("SELECT body_json FROM authority_person_upload_read_audit_v1").all() as { readonly body_json: string }[])
    .map((row) => JSON.parse(row.body_json) as Record<string, unknown>).filter((body) => body.kind === "echo-person-original-item-release-audit-v1");
  const meeting = (name: string) => `meeting:${w.digest(name)}`;
  const ask = async (token: Token, request: Readonly<Record<string, unknown>> = {}) => post(PERSON_ANSWER_PATH_V7, token, { schema_version: 3, question: "What did I add?", ...request });
  return { w, refs, requestIds, list, open, walk, listed, refsOf, openAll, ask, admitNotes, bodies, pageAudits, originalAudits, meeting, records, storeCalls, hooks };
}

type World = Awaited<ReturnType<typeof disclosureWorld>>;
const guessed = {
  note: `note:ctx_${"0".repeat(64)}`,
  document: `document:doc_${"0".repeat(64)}`,
};
/** A listed meeting is read as its record, never opened (2026-11-11): only notes and documents open. */
const opens = (ref: string) => !ref.startsWith("meeting:");

/** Every scope a reader can list: only me and each project the reader joined, as the list reads them. */
function scopes(f: World, token: Token): Readonly<Record<string, unknown>>[] {
  const joined = new SqlitePersonListDirectoryV1(f.w.authority).joinedProjects(f.w.sessions.authenticateAccess({ access_token: token }));
  return [{ only_me: true }, ...joined.projects.map((project) => ({ project_id: project.project_id }))];
}

describe("person list and open negative disclosure (ADR-0024)", () => {
  it("N-2: an item reachable only through a left project is gone in every scope, the reader's own included", async () => {
    const f = await disclosureWorld();
    const before = await f.listed("emp_a", { project_id: SHARED });
    expect(before.find((item) => item.ref === f.refs.empASharedNote)?.projects).toEqual([{ project_id: SHARED, name: PROJECT_NAMES[SHARED] }]);
    expect(before.map((item) => item.ref)).toEqual(expect.arrayContaining([f.refs.empASharedDocument, f.refs.empATeamNote, f.meeting("r4"), f.meeting("r3")]));
    // r6 went with PROJ_X, which EMP_A left after approving it.
    expect(await f.list("emp_a", { project_id: PROJ_X })).toEqual({ status: 401, text: UNAUTHORIZED_BODY });
    f.w.leave(SHARED, EMP_A);
    const gone = [f.refs.empASharedNote, f.refs.empASharedDocument, f.meeting("r4"), f.meeting("r3"), f.meeting("r6")];
    const onlyMe = await f.listed("emp_a", { only_me: true });
    for (const ref of gone) expect(onlyMe.map((item) => item.ref)).not.toContain(ref);
    for (const ref of gone.filter(opens)) expect(await f.open("emp_a", ref)).toEqual({ status: 404, text: NOT_FOUND_BODY });
    expect((JSON.parse((await f.open("emp_a", f.refs.empATeamNote)).text) as PersonOpenResponseV1).item).toMatchObject({ visibility: "team", projects: [] });
    // Only me is who can read it, not where it is filed: it stays the reader's, filed in no project of theirs.
    expect(onlyMe.find((item) => item.ref === f.refs.empAFiledOnlyNote)).toMatchObject({ visibility: "only_me", projects: [] });
    expect((JSON.parse((await f.open("emp_a", f.refs.empAFiledOnlyNote)).text) as PersonOpenResponseV1).item).toMatchObject({ visibility: "only_me", projects: [] });
    for (const project_id of [SHARED, PROJ_X]) expect(await f.list("emp_a", { project_id })).toEqual({ status: 401, text: UNAUTHORIZED_BODY });
    expect((await f.listed("owner", { project_id: SHARED })).find((item) => item.ref === f.refs.empATeamNote)?.projects).toEqual([{ project_id: SHARED, name: PROJECT_NAMES[SHARED] }]);
  });

  it("N-2 (owner): an owner who leaves a project loses its items in every scope, the owner's own and approved included", async () => {
    const f = await disclosureWorld();
    const gone = [f.refs.ownerSharedNote, f.refs.ownerSharedDocument, f.refs.empASharedNote, f.refs.empASharedDocument, f.refs.unjoinedNote, f.meeting("r3"), f.meeting("r4")];
    expect(await f.refsOf("owner", { project_id: SHARED })).toEqual(expect.arrayContaining(gone));
    f.w.leave(SHARED, OWNER);
    for (const scope of [{ only_me: true }, { project_id: OWNER_B }]) {
      const items = await f.listed("owner", scope);
      for (const ref of gone) expect({ scope, ref, listed: items.some((item) => item.ref === ref) }).toEqual({ scope, ref, listed: false });
    }
    expect((JSON.parse((await f.open("owner", f.refs.empATeamNote)).text) as PersonOpenResponseV1).item).toMatchObject({ visibility: "team", projects: [] });
    for (const ref of gone.filter(opens)) expect(await f.open("owner", ref)).toEqual({ status: 404, text: NOT_FOUND_BODY });
    expect(await f.list("owner", { project_id: SHARED })).toEqual({ status: 401, text: UNAUTHORIZED_BODY });
    expect((await f.list("owner", { project_id: OWNER_B })).status).toBe(200);
    expect((await f.listed("emp_a", { project_id: SHARED })).find((item) => item.ref === f.refs.ownerSharedNote)?.projects).toEqual([{ project_id: SHARED, name: PROJECT_NAMES[SHARED] }]);
  });

  describe("on one world that none of these tests changes", () => {
    // They only read, so they share one world and run back to back: the warmed
    // record index belongs to the world built last.
    let f: World;
    const sharedCleanups: (() => Promise<void> | void)[] = [];
    beforeAll(async () => { f = await disclosureWorld(); sharedCleanups.push(...cleanups.splice(0)); });
    afterAll(async () => { for (const cleanup of sharedCleanups.splice(0).reverse()) await cleanup(); });

    it("N-1, N-8, N-9: another member's only-me items and pending meetings stay hidden, and every miss is one 404", async () => {
      const hidden: Readonly<Record<Token, readonly string[]>> = {
        owner: [f.refs.empAOnlyNote, f.refs.empAOnlyDocument, f.refs.empAFiledOnlyNote, f.refs.empAFiledOnlyDocument, f.meeting("emp_a_only")],
        emp_a: [f.refs.ownerOnlyNote, f.refs.ownerOnlyDocument, f.meeting("r2")],
        emp_b: [f.refs.ownerOnlyNote, f.refs.ownerOnlyDocument, f.refs.empAOnlyNote, f.refs.empAOnlyDocument, f.refs.empAFiledOnlyNote, f.refs.empAFiledOnlyDocument, f.meeting("r2"), f.meeting("emp_a_only")],
        emp_c: [], returned: [],
      };
      for (const token of ["owner", "emp_a", "emp_b"] as const) {
        for (const scope of scopes(f, token)) {
          const listed = await f.refsOf(token, scope);
          for (const ref of hidden[token]) expect({ token, scope, listed: listed.includes(ref) }).toEqual({ token, scope, listed: false });
        }
        // Own only-me items are listed to their author.
        if (token !== "emp_b") expect(await f.refsOf(token, { only_me: true })).toContain(token === "owner" ? f.refs.ownerOnlyNote : f.refs.empAOnlyNote);
        for (const ref of [...hidden[token].filter(opens), ...Object.values(guessed)]) {
          const response = await f.open(token, ref);
          expect({ ref, status: response.status, text: response.text }).toEqual({ ref, status: 404, text: NOT_FOUND_BODY });
        }
      }
      // N-8: a guess and an existing unreadable ref of each kind answer byte for byte alike.
      const unreadable = { note: f.refs.ownerOnlyNote, document: f.refs.ownerOnlyDocument };
      for (const kind of ["note", "document"] as const) {
        expect((await f.open("emp_b", unreadable[kind])).text).toBe((await f.open("emp_b", guessed[kind])).text);
      }
      expect(f.pageAudits().filter((audit) => audit.operation === "person_open")).toHaveLength(0);
    });

    it("N-3, N-4, N-10, N-17: no unjoined project, record coordinate, identity, request id or evidence quote leaves", async () => {
      const start = f.bodies.length;
      // The team's notes and documents, which only me never lists and a project lists only to its members (emp_a's is
      // filed in SHARED, which emp_b does not hold): every reader opens them by ref. The meetings shared with EVERYONE,
      // the quoted one included, list in that project, which every reader holds.
      const team = [f.refs.empBTeamNote, f.refs.empATeamNote, f.refs.longDocument];
      for (const token of ["owner", "emp_a", "emp_b"] as const) {
        const opened = new Set<string>(team);
        for (const scope of scopes(f, token)) {
          for (const page of await f.walk(token, scope)) {
            if (page.next_cursor !== null) expect(JSON.stringify(decodePersonListCursorV1(page.next_cursor, { scope: page.scope, organization_id: COORDINATES.organization_id, membership_id: `mem_${token}` }))).not.toContain(UNJOINED);
            for (const item of page.items) opened.add(item.ref);
          }
        }
        for (const ref of [f.meeting("r1"), f.meeting("r7a"), f.meeting("r7b"), f.meeting("quoted")]) expect({ token, ref, listed: opened.has(ref) }).toEqual({ token, ref, listed: true });
        for (const ref of [...opened].filter(opens)) await f.openAll(token, ref);
      }
      for (const token of ["owner", "emp_a"] as const) {
        const multi = (await f.listed(token, { project_id: SHARED })).filter((item) => item.ref === f.refs.unjoinedNote || item.ref === f.refs.unjoinedDocument || item.ref === f.meeting("r3"));
        expect(multi).toHaveLength(3);
        for (const item of multi) expect(item).toMatchObject({ visibility: "project", projects: [{ project_id: SHARED, name: PROJECT_NAMES[SHARED] }] });
      }
      const bodies = f.bodies.slice(start);
      expect(bodies.length).toBeGreaterThan(50);
      const hiddenValues = [
        UNJOINED, PROJECT_NAMES[UNJOINED], PROJ_X, PROJECT_NAMES[PROJ_X], QUOTE, "mem_", "prn_", "apr_", "audit-apr", "source-apr", "revision-1",
        SIGNED_APPROVAL_PRIVATE_MARKER, ...f.requestIds,
      ];
      for (const body of bodies) {
        for (const value of hiddenValues) expect(body).not.toContain(value);
        expect(keys(JSON.parse(body)).filter((key) => FORBIDDEN_KEYS.has(key) || key.startsWith("predecessor"))).toEqual([]);
        expect(body.replace(/"meeting:sha256:[0-9a-f]{64}"/g, "\"\"")).not.toContain("sha256:");
      }
    });

    it("N-5, N-11: a cursor holds only emitted positions and is refused for another person, tenure, scope, ref or operation", async () => {
      const org = COORDINATES.organization_id;
      for (const token of ["owner", "emp_a"] as const) {
        const pages = await f.walk(token, { project_id: SHARED });
        expect(pages.length).toBeGreaterThan(1);
        const emitted = new Set<string>();
        for (const page of pages) {
          for (const item of page.items) emitted.add(item.ref);
          if (page.next_cursor === null) continue;
          const positions: PersonListPositionsV1 = decodePersonListCursorV1(page.next_cursor, { scope: page.scope, organization_id: org, membership_id: `mem_${token}` });
          for (const kind of ["note", "document", "meeting"] as const) {
            const position = positions[kind];
            if (position.state === "after") expect(emitted.has(`${kind}:${position.id}`)).toBe(true);
          }
        }
      }
      const ownerCursor = (await f.walk("owner", { project_id: SHARED }))[0]!.next_cursor!;
      const empACursor = (await f.walk("emp_a", { project_id: SHARED }))[0]!.next_cursor!;
      const refused = { status: 400, text: '{"error":{"code":"invalid_request","message":"request failed"}}' };
      expect(await f.list("emp_b", { project_id: SHARED, cursor: ownerCursor })).toEqual(refused);
      expect(await f.list("returned", { project_id: SHARED, cursor: empACursor })).toEqual(refused);
      expect((await f.list("emp_a", { project_id: SHARED, cursor: empACursor })).status).toBe(200);
      // Minted cursors: a well-formed position under each scope, replayed under every other.
      const minted = [{ kind: "only_me" }, { kind: "project", project_id: SHARED }, { kind: "project", project_id: OWNER_B }] as const;
      const request = (scope: (typeof minted)[number]) => scope.kind === "only_me" ? { only_me: true } : { project_id: scope.project_id };
      for (const scope of minted) {
        const cursor = encodePersonListCursorV1({ scope, organization_id: org, membership_id: OWNER.membership_id }, { note: { state: "start" }, document: { state: "start" }, meeting: { state: "done" } });
        expect((await f.list("owner", { ...request(scope), cursor })).status).toBe(200);
        for (const other of minted.filter((candidate) => candidate !== scope)) expect(await f.list("owner", { ...request(other), cursor })).toEqual(refused);
      }
      const documentPages = await f.openAll("emp_b", f.refs.longDocument);
      const documentPage = documentPages[0];
      expect(documentPage!.next_cursor).not.toBeNull();
      // The pages are the whole document once, in order, and each open is audited.
      expect(documentPages.flatMap((page) => "chunks" in page ? page.chunks.map((chunk) => chunk.text) : [])).toEqual(Array.from({ length: 11 }, (_, index) => `Paragraph ${index + 1}.`));
      expect(f.pageAudits().at(-1)).toMatchObject({ operation: "person_open", scope_kind: "item", released_count: 1, response_sha256: canonicalSha256(documentPages.at(-1) as never) });
      expect(await f.open("emp_b", f.refs.ownerOnlyDocument, documentPage!.next_cursor!)).toEqual(refused);
      expect(await f.open("owner", f.refs.longDocument, documentPage!.next_cursor!)).toEqual(refused);
      expect(await f.open("emp_b", f.refs.longDocument, ownerCursor)).toEqual(refused);
      expect(await f.list("emp_b", { only_me: true, cursor: documentPage!.next_cursor! })).toEqual(refused);
    });

    it("N-6, N-7: every scope lists a note or document as its open names it, so no scope shapes a row of its own", async () => {
      for (const token of ["owner", "emp_a", "emp_b"] as const) {
        for (const scope of scopes(f, token)) {
          for (const item of (await f.listed(token, scope)).filter((row) => opens(row.ref))) {
            const opened = JSON.parse((await f.open(token, item.ref)).text) as PersonOpenResponseV1;
            expect({ scope, item: "item" in opened ? opened.item : undefined }).toEqual({ scope, item });
          }
        }
      }
    });

    it("Only me (ADR-0049): every item whose only reader is the reader, filed in a project or not, and exactly one scope per request", async () => {
      const onlyMe = async (token: Token) => new Set(await f.refsOf(token, { only_me: true }));
      expect(await onlyMe("owner")).toEqual(new Set([f.refs.ownerOnlyNote, f.refs.ownerOnlyDocument, f.meeting("r2")]));
      expect(await onlyMe("emp_a")).toEqual(new Set([f.refs.empAOnlyNote, f.refs.empAFiledOnlyNote, f.refs.empAOnlyDocument, f.refs.empAFiledOnlyDocument, f.meeting("emp_a_only")]));
      expect(await onlyMe("emp_b")).toEqual(new Set([f.meeting("b_only")]));
      expect(await onlyMe("emp_c")).toEqual(new Set());
      expect(await onlyMe("returned")).toEqual(new Set());
      const pages = await f.walk("emp_a", { only_me: true });
      for (const page of pages) expect(Object.keys(page).sort()).toEqual(["items", "kind", "next_cursor", "schema_version", "scope"]);
      expect(pages.map((page) => page.scope)).toEqual(pages.map(() => ({ kind: "only_me" })));
      const items = pages.flatMap((page) => page.items);
      expect(items.every((item) => item.visibility === "only_me")).toBe(true);
      // A filed row names its project; an unfiled one names none.
      for (const ref of [f.refs.empAFiledOnlyNote, f.refs.empAFiledOnlyDocument]) {
        expect(items.find((item) => item.ref === ref)?.projects).toEqual([{ project_id: SHARED, name: PROJECT_NAMES[SHARED] }]);
      }
      expect(items.find((item) => item.ref === f.refs.empAOnlyNote)?.projects).toEqual([]);
      // What the reader added for a project or the team, and approved for a project, lists in that project but never in only me.
      const shared = await f.refsOf("emp_a", { project_id: SHARED });
      for (const ref of [f.refs.empASharedNote, f.refs.empATeamNote, f.refs.empASharedDocument, f.meeting("r4")]) {
        expect({ ref, shared: shared.includes(ref), only_me: items.some((item) => item.ref === ref) }).toEqual({ ref, shared: true, only_me: false });
      }
      // The filed ones list in SHARED for the reader who added them; N-1 shows no other member finds them there.
      expect(shared).toEqual(expect.arrayContaining([f.refs.empAFiledOnlyNote, f.refs.empAFiledOnlyDocument]));
      expect(f.pageAudits().filter((audit) => audit.scope_kind === "only_me").length).toBeGreaterThan(0);
      // No scope was the retired global list, and mine is retired too.
      for (const request of [{}, { mine: true }, { only_me: true, mine: true }, { only_me: true, project_id: SHARED }, { only_me: false }, { only_me: "true" }]) {
        expect(await f.list("emp_a", request)).toEqual({ status: 400, text: INVALID_BODY });
      }
    });

    it("N-19: a project the reader has not joined, or that does not exist, is one 401 before any store runs", async () => {
      for (const token of ["owner", "emp_a"] as const) {
        f.storeCalls.length = 0;
        for (const project_id of [UNJOINED, NONEXISTENT, PROJ_X]) expect(await f.list(token, { project_id })).toEqual({ status: 401, text: UNAUTHORIZED_BODY });
        expect(f.storeCalls).toEqual([]);
      }
      expect((await f.list("owner", { project_id: SHARED })).status).toBe(200);
      expect(f.storeCalls).toEqual(expect.arrayContaining(["collect", "collectMeetings"]));
    });
  });

  it("N-13: a transcript ref (ADR-0046) and a meeting ref, the retired open kinds, are an invalid request for every reader", async () => {
    const f = await disclosureWorld();
    const refused = [
      ["emp_a", `transcript:${f.w.digest("r4")}`], ["emp_b", `transcript:${f.w.digest("r4")}`],
      ["owner", `transcript:${f.w.digest("r2")}`], ["owner", `transcript:${sha256Digest("pending-approval-without-a-record")}`],
      // Readable, unreadable and unknown alike: a listed meeting is read as its record.
      ["emp_a", f.meeting("r4")], ["emp_b", f.meeting("r4")], ["owner", f.meeting("r2")], ["owner", `meeting:${sha256Digest("pending-approval-without-a-record")}`],
    ] as const;
    for (const [token, ref] of refused) expect(await f.open(token, ref)).toEqual({ status: 400, text: INVALID_REF_BODY });
  });

  it("N-14: a session revoked or a grant changed after collect releases nothing and audits nothing", async () => {
    for (const [token, actor] of [["emp_a", EMP_A], ["owner", OWNER]] as const) {
      const f = await disclosureWorld();
      const audits = () => ({ pages: f.pageAudits().length, originals: f.originalAudits().length, meetings: f.w.audits("person_list").length });
      const quiet = audits();
      f.hooks.afterCollect = () => { f.w.session.revoked.add(token); };
      expect(await f.list(token, { project_id: SHARED })).toEqual({ status: 401, text: UNAUTHORIZED_BODY });
      expect(audits()).toEqual(quiet);
      f.w.session.revoked.clear();
      f.hooks.afterCollect = () => { f.w.leave(SHARED, actor); };
      expect(await f.list(token, { project_id: SHARED })).toEqual({ status: 401, text: UNAUTHORIZED_BODY });
      expect(audits()).toEqual(quiet);
      f.hooks.afterCollect = undefined;
      // SHARED is gone with the grant; only me still lists the reader's notes, documents and meetings.
      const page = JSON.parse((await f.list(token, { only_me: true })).text) as PersonListResponseV1;
      expect(audits()).toEqual({ pages: quiet.pages + 1, originals: quiet.originals + 1, meetings: quiet.meetings + 1 });
      expect(f.pageAudits().at(-1)).toMatchObject({ operation: "person_list", scope_kind: "only_me", released_count: page.items.length, response_sha256: canonicalSha256(page as never) });
      expect((f.pageAudits().at(-1)!.store_receipts as Sha256Digest[])).toHaveLength(2);
    }
  });

  it("N-16, N-17: Ask cites only what the reader may read, every citation opens or is a readable record, and mine is no Ask scope", async () => {
    const f = await disclosureWorld();
    await f.admitNotes();
    // EMP_B holds only EVERYONE: it reads its own Only me approval, the meetings shared with EVERYONE (the quoted one
    // included) and the team's notes and documents.
    const readable = new Set([
      f.meeting("b_only"), f.meeting("r1"), f.meeting("r7a"), f.meeting("r7b"), f.meeting("quoted"), f.refs.empATeamNote, f.refs.empBTeamNote, f.refs.longDocument,
    ]);
    const response = await f.ask("emp_b");
    expect(response.status).toBe(200);
    const terminal = decodeAll(createPersonAskProgressDecoderV3(), response.text).at(-1);
    if (terminal?.type !== "answer") throw new Error("expected the answer event");
    const answer = terminal.response;
    expect(answer.scope).toEqual({ kind: "global" });
    const refs = answer.citations.map((citation) => citation.ref ?? "");
    expect(new Set(refs)).toEqual(readable);
    for (const ref of [...readable].filter(opens)) expect({ ref, status: (await f.open("emp_b", ref)).status }).toEqual({ ref, status: 200 });
    const records = [...readable].filter((ref) => !opens(ref)).map((ref) => ref.slice("meeting:".length) as Sha256Digest);
    expect([...f.records.readableDecisions({ access_token: "emp_b", record_sha256s: records }).keys()].sort()).toEqual([...records].sort());
    // Mine, only what the asker added or approved, is retired: alone or with a project it is a bad request.
    for (const token of ["owner", "emp_a"] as const) {
      for (const request of [{ mine: true }, { mine: true, project_id: SHARED }]) expect(await f.ask(token, request)).toEqual({ status: 400, text: INVALID_BODY });
    }
    for (const body of f.bodies) expect(body).not.toContain(QUOTE);
  });
});
