import { canonicalSha256, type Sha256Digest } from "@echo-brain/federation-protocol";
import type {
  PersonListRequestV1,
  PersonListResponseV1,
  PersonOpenRefV1,
} from "@echo-brain/organization-api";
import { AuthorityOperationError } from "@echo-brain/organization-authority-kernel/domain/errors";
import { describe, expect, it } from "vitest";
import type {
  PersonItemPositionV1,
  PersonListDirectoryPortV1,
  PersonListJoinedProjectV1,
  PersonListStoreScopeV1,
  PersonMeetingItemsPortV1,
  PersonOriginalItemsPortV1,
  PersonStoreDocumentRowV1,
  PersonStoreMeetingRowV1,
  PersonStoreNoteRowV1,
} from "../src/application/ports/person-list-v1.js";
import { decodePersonListCursorV1, type PersonListPositionsV1 } from "../src/composition/person-list-cursor-v1.js";
import { createPersonListRouteV1 } from "../src/composition/person-list-v1-route.js";
import { OWNER, PROJECT_ALPHA, authorization } from "./fixtures/project-context-sqlite.js";

type Row = PersonStoreNoteRowV1 | PersonStoreDocumentRowV1 | PersonStoreMeetingRowV1;

const hex = (value: number): string => value.toString(16).padStart(64, "0");
const T = (minute: number): string => new Date(Date.UTC(2026, 8, 1) + minute * 60_000).toISOString();
const note = (n: number, added_at: string, extra: Partial<PersonStoreNoteRowV1> = {}): PersonStoreNoteRowV1 =>
  ({ kind: "note", id: `ctx_${hex(n)}`, title: `Note ${n}`, added_at, visibility: "team", association_project_ids: [], ...extra });
const document = (n: number, added_at: string, extra: Partial<PersonStoreDocumentRowV1> = {}): PersonStoreDocumentRowV1 =>
  ({ kind: "document", id: `doc_${hex(n)}`, title: `Doc ${n}`, added_at, visibility: "team", association_project_ids: [], media_type: "application/pdf", extraction_state: "ready", size_bytes: 1024, ...extra });
const meeting = (n: number, added_at: string, extra: Partial<PersonStoreMeetingRowV1> = {}): PersonStoreMeetingRowV1 =>
  ({ kind: "meeting", id: `sha256:${hex(n)}`, title: `Meeting ${n}`, added_at, visibility: "team", association_project_ids: [], ...extra });
const ref = (row: Row): string => `${row.kind}:${row.id}`;
/** The scope most of these pages list, and a row filed in it. */
const ALPHA = { project_id: PROJECT_ALPHA } as const;
const FILED = { association_project_ids: [PROJECT_ALPHA] } as const;

/** added_at DESC, then ref ASC. */
function order(left: Row, right: Row): number {
  if (left.added_at !== right.added_at) return left.added_at > right.added_at ? -1 : 1;
  return ref(left) < ref(right) ? -1 : ref(left) > ref(right) ? 1 : 0;
}
function inScope(row: Row, scope: PersonListStoreScopeV1): boolean {
  if (scope.kind === "only_me") return row.visibility === "only_me" || row.visibility === "approver_only";
  return row.association_project_ids.includes(scope.project_id as never);
}
function afterPosition(row: Row, after: PersonItemPositionV1 | null): boolean {
  return after === null || row.added_at < after.added_at || (row.added_at === after.added_at && row.id > after.id);
}

function failure(error: unknown): { readonly code: string; readonly message: string } {
  if (!(error instanceof AuthorityOperationError)) throw error;
  return { code: error.code, message: error.message };
}
async function rejected(promise: Promise<unknown>): Promise<{ readonly code: string; readonly message: string }> {
  try { await promise; } catch (error) { return failure(error); }
  throw new Error("expected an Authority failure");
}

interface Options {
  readonly notes?: readonly PersonStoreNoteRowV1[];
  readonly documents?: readonly PersonStoreDocumentRowV1[];
  readonly meetings?: readonly PersonStoreMeetingRowV1[];
}

function fixture(options: Options = {}) {
  const world = {
    notes: [...(options.notes ?? [])], documents: [...(options.documents ?? [])], meetings: [...(options.meetings ?? [])],
    projects: [{ project_id: PROJECT_ALPHA, name: "Alpha", role: "lead", status: "active" }] as PersonListJoinedProjectV1[],
    grants: 1,
    held: false,
    session: "session",
  };
  const calls: string[] = [];
  const audits: Parameters<PersonListDirectoryPortV1["audit"]>[0][] = [];
  const hooks: {
    collect?: (rows: { notes: readonly PersonStoreNoteRowV1[]; documents: readonly PersonStoreDocumentRowV1[] }) => { notes: readonly PersonStoreNoteRowV1[]; documents: readonly PersonStoreDocumentRowV1[] };
    meetings?: (rows: readonly PersonStoreMeetingRowV1[]) => readonly PersonStoreMeetingRowV1[];
    commit?: () => void;
    revalidate?: () => void;
    open?: () => void;
  } = {};
  const page = <T extends Row>(rows: readonly T[], scope: PersonListStoreScopeV1, after: PersonItemPositionV1 | null, limit: number): T[] =>
    [...rows].filter((row) => inScope(row, scope)).sort(order).filter((row) => afterPosition(row, after)).slice(0, limit);
  const receipt = (value: unknown): Sha256Digest => canonicalSha256({ receipt: value as never });

  const originals: PersonOriginalItemsPortV1 = {
    collect(input) {
      calls.push("collect");
      const rows = {
        notes: input.notes === undefined ? [] : page(world.notes, input.scope, input.notes.after, input.limit),
        documents: input.documents === undefined ? [] : page(world.documents, input.scope, input.documents.after, input.limit),
      };
      const shaped = hooks.collect?.(rows) ?? rows;
      return { ...shaped, handle: {} };
    },
    commit(input) {
      calls.push("commit");
      hooks.commit?.();
      return input.notes + input.documents === 0 ? {} : { receipt: receipt(["originals", calls.length]) };
    },
    open(input) {
      calls.push("open");
      hooks.open?.();
      if (input.ref.kind === "note") {
        const row = world.notes.find((candidate) => candidate.id === input.ref.id)!;
        return { kind: "note", row, text: `Text of ${row.title ?? "note"}`, release: { receipt: receipt(["note", row.id]) } };
      }
      const row = world.documents.find((candidate) => candidate.id === input.ref.id)!;
      return { kind: "document", row, filename: "memo.pdf", chunks: [], next_ordinal: null, release: { receipt: receipt(["document", row.id]) } };
    },
    revalidate() {
      calls.push("revalidate");
      hooks.revalidate?.();
    },
  };
  const meetings: PersonMeetingItemsPortV1 = {
    collectMeetings(input) {
      calls.push("collectMeetings");
      if (world.held) return { status: "held" };
      const rows = page(world.meetings, input.scope, input.after, input.limit);
      return { status: "ok", rows: hooks.meetings?.(rows) ?? rows, handle: {} };
    },
    commitMeetings(input) {
      calls.push("commitMeetings");
      return input.count === 0 ? {} : { receipt: receipt(["meetings", calls.length]) };
    },
    revalidateMeetingRelease() {
      calls.push("revalidateMeetingRelease");
      hooks.revalidate?.();
    },
  };
  const directory: PersonListDirectoryPortV1 = {
    joinedProjects() {
      calls.push("joinedProjects");
      return {
        projects: world.projects,
        grants_sha256: canonicalSha256({ ids: world.projects.map((project) => project.project_id), grants: world.grants }),
        names_sha256: canonicalSha256(world.projects as never),
      };
    },
    audit(entry) {
      audits.push(entry);
      return canonicalSha256({ audit: audits.length });
    },
  };
  const sessions = { authenticateAccess: () => authorization(OWNER, { session_state_sha256: canonicalSha256(world.session) }) };
  const route = createPersonListRouteV1({ organization_id: OWNER.organization_id, sessions, directory, originals, meetings });
  const list = (request: Omit<PersonListRequestV1, "schema_version">, signal?: AbortSignal) =>
    route.list({ access_token: "owner", request: { schema_version: 1, ...request }, ...(signal === undefined ? {} : { signal }) });
  const open = (ref: PersonOpenRefV1) => route.open({ access_token: "owner", request: { schema_version: 1, ref } });
  return { world, calls, audits, hooks, list, open };
}

type Fixture = ReturnType<typeof fixture>;
async function walk(f: Fixture, request: Omit<PersonListRequestV1, "schema_version" | "cursor">): Promise<PersonListResponseV1[]> {
  const pages: PersonListResponseV1[] = [];
  let cursor: string | null | undefined;
  do {
    const page = await f.list({ ...request, ...(cursor === undefined || cursor === null ? {} : { cursor }) });
    pages.push(page);
    cursor = page.next_cursor;
    if (pages.length > 50) throw new Error("walk did not terminate");
  } while (cursor !== null);
  return pages;
}
const decode = (cursor: string, scope: PersonListResponseV1["scope"]): PersonListPositionsV1 =>
  decodePersonListCursorV1(cursor, { scope, organization_id: OWNER.organization_id, membership_id: OWNER.membership_id });

describe("person list route", () => {
  it("merges three sources with tied times into one order over many pages, with no gap or duplicate", async () => {
    const f = fixture({
      notes: Array.from({ length: 30 }, (_, n) => note(n, T(n % 7), FILED)),
      documents: Array.from({ length: 27 }, (_, n) => document(n, T(n % 5 - 5), FILED)),
      meetings: Array.from({ length: 26 }, (_, n) => meeting(n, T(n % 6), FILED)),
    });
    const pages = await walk(f, ALPHA);
    expect(pages.length).toBe(4);
    expect(pages.slice(0, -1).every((page) => page.items.length === 25 && page.next_cursor !== null)).toBe(true);
    expect(pages.at(-1)!.next_cursor).toBeNull();
    const all = [...f.world.notes, ...f.world.documents, ...f.world.meetings].sort(order).map(ref);
    expect(pages.flatMap((page) => page.items.map((item) => item.ref))).toEqual(all);
    expect(pages.map((page) => page.project?.name)).toEqual(["Alpha", undefined, undefined, undefined]);
    // The first page holds no document, so its cursor leaves documents at their start.
    expect(decode(pages[0]!.next_cursor!, pages[0]!.scope).document).toEqual({ state: "start" });
    // N-11: every cursor holds only positions this walk already emitted.
    const emitted = new Set<string>();
    for (const page of pages) {
      for (const item of page.items) emitted.add(item.ref);
      if (page.next_cursor === null) continue;
      const positions = decode(page.next_cursor, page.scope);
      for (const kind of ["note", "document", "meeting"] as const) {
        const position = positions[kind];
        if (position.state === "after") expect(emitted.has(`${kind}:${position.id}`)).toBe(true);
      }
    }
    expect(pages.map((page) => page.items.length)).toEqual(f.audits.map((audit) => audit.released_count));
  });

  it("bounds a long title and names a row that has none", async () => {
    const f = fixture({
      notes: [note(1, T(3), { ...FILED, title: "x".repeat(250) })],
      documents: [document(1, T(2), { ...FILED, title: " \u0007 " })],
      meetings: [meeting(1, T(1), { ...FILED, title: null })],
    });
    expect((await f.list(ALPHA)).items.map((item) => item.title)).toEqual([`${"x".repeat(197)}…`, "Untitled", "Approved meeting"]);
  });

  it("rejects a misordered store page, a repeated cursor row, and a row outside its scope as invalid output", async () => {
    const reversed = fixture({ notes: [note(1, T(2), FILED), note(2, T(1), FILED)] });
    reversed.hooks.collect = (rows) => ({ ...rows, notes: [...rows.notes].reverse() });
    expect(await rejected(reversed.list(ALPHA))).toMatchObject({ code: "invalid_output" });
    const tie = fixture({ notes: [note(2, T(1), FILED), note(1, T(1), FILED)] });
    tie.hooks.collect = (rows) => ({ ...rows, notes: [...rows.notes].reverse() });
    expect(await rejected(tie.list(ALPHA))).toMatchObject({ code: "invalid_output" });
    const outside = fixture({ meetings: [meeting(1, T(1), { association_project_ids: [PROJECT_ALPHA] })] });
    outside.hooks.meetings = (rows) => rows.map((row) => ({ ...row, association_project_ids: [] }));
    expect(await rejected(outside.list(ALPHA))).toMatchObject({ code: "invalid_output" });
    const replayed = fixture({ notes: Array.from({ length: 26 }, (_, n) => note(n, T(n), FILED)) });
    const first = await replayed.list(ALPHA);
    replayed.hooks.collect = (rows) => ({ ...rows, notes: [[...replayed.world.notes].sort(order)[24]!, ...rows.notes] });
    expect(await rejected(replayed.list({ ...ALPHA, cursor: first.next_cursor! }))).toMatchObject({ code: "invalid_output" });
    const wrongKind = fixture({ notes: [note(1, T(1), FILED)] });
    wrongKind.hooks.collect = (rows) => ({ ...rows, documents: rows.notes as never });
    expect(await rejected(wrongKind.list(ALPHA))).toMatchObject({ code: "invalid_output" });
    // A store row someone else may read is outside only_me.
    const shared = fixture({ notes: [note(1, T(1), { visibility: "only_me" })] });
    shared.hooks.collect = (rows) => ({ ...rows, notes: rows.notes.map((row) => ({ ...row, visibility: "team" as const })) });
    expect(await rejected(shared.list({ only_me: true }))).toMatchObject({ code: "invalid_output" });
    for (const f of [reversed, tie, outside, replayed, wrongKind, shared]) expect(f.audits.length).toBeLessThanOrEqual(1);
    for (const f of [reversed, shared]) expect(f.calls).not.toContain("commit");
  });

  it("holds meetings with a notice, never skips them, and refuses a later page that could only wait", async () => {
    const f = fixture({ notes: Array.from({ length: 26 }, (_, n) => note(n, T(100 + n), FILED)), meetings: [meeting(1, T(50), FILED), meeting(2, T(200), FILED)] });
    f.world.held = true;
    const first = await f.list(ALPHA);
    expect(first.notice).toBe("meetings_unavailable");
    expect(first.project).toBeDefined();
    expect(decode(first.next_cursor!, first.scope).meeting).toEqual({ state: "start" });
    expect(f.calls).not.toContain("commitMeetings");
    const second = await f.list({ ...ALPHA, cursor: first.next_cursor! });
    expect(second.items).toHaveLength(1);
    expect(second.notice).toBe("meetings_unavailable");
    const waiting = second.next_cursor!;
    expect(decode(waiting, second.scope)).toEqual({ note: { state: "done" }, document: { state: "done" }, meeting: { state: "start" } });
    expect(await rejected(f.list({ ...ALPHA, cursor: waiting }))).toMatchObject({ code: "unavailable" });
    expect(f.audits).toHaveLength(2);
    f.world.held = false;
    const resumed = await f.list({ ...ALPHA, cursor: waiting });
    expect(resumed.items.map((item) => item.ref)).toEqual([`meeting:sha256:${hex(2)}`, `meeting:sha256:${hex(1)}`]);
    expect(resumed.notice).toBeUndefined();
    expect(resumed.next_cursor).toBeNull();

    const empty = fixture({ meetings: [meeting(1, T(1), FILED)] });
    empty.world.held = true;
    const page = await empty.list(ALPHA);
    expect(page).toMatchObject({ items: [], notice: "meetings_unavailable", project: { project_id: PROJECT_ALPHA, name: "Alpha" } });
    expect(page.next_cursor).not.toBeNull();
    expect(await rejected(empty.list({ ...ALPHA, cursor: page.next_cursor! }))).toMatchObject({ code: "unavailable" });
  });

  it("releases nothing when the session, the grants or a store's access changed, and retries on a rename only", async () => {
    const cases: readonly [string, (f: Fixture) => void, string][] = [
      ["session", (f) => { f.hooks.commit = () => { f.world.session = "rotated"; }; }, "unauthorized"],
      ["grants", (f) => { f.hooks.commit = () => { f.world.grants += 1; }; }, "unauthorized"],
      ["stale", (f) => { f.hooks.revalidate = () => { throw new AuthorityOperationError("stale_access_state", "request failed"); }; }, "unauthorized"],
      ["store fence", (f) => { f.hooks.commit = () => { throw new AuthorityOperationError("unauthorized", "person authentication failed"); }; }, "unauthorized"],
      ["rename", (f) => { f.hooks.commit = () => { f.world.projects = f.world.projects.map((project) => ({ ...project, name: `${project.name} renamed` })); }; }, "unavailable"],
    ];
    for (const [name, arrange, code] of cases) {
      const f = fixture({ notes: [note(1, T(1), FILED)] });
      arrange(f);
      expect({ name, ...(await rejected(f.list(ALPHA))) }).toMatchObject({ name, code });
      expect(f.audits).toEqual([]);
    }
  });

  it("audits nothing for a caller who left mid-page, and reads nothing for one who left before", async () => {
    const controller = new AbortController();
    const aborted = fixture({ notes: [note(1, T(1), FILED)] });
    aborted.hooks.revalidate = () => controller.abort();
    await expect(aborted.list(ALPHA, controller.signal)).rejects.toThrow();
    expect(aborted.audits).toEqual([]);
    const left = fixture({ notes: [note(1, T(1), FILED)] });
    await expect(left.list(ALPHA, AbortSignal.abort())).rejects.toThrow();
    expect(left.calls).toEqual([]);
    expect(left.audits).toEqual([]);
  });

  it("refuses to open a meeting or a transcript before any store runs", async () => {
    const f = fixture({ meetings: [meeting(1, T(1))] });
    for (const kind of ["meeting", "transcript"]) {
      expect(await rejected(f.open(`${kind}:sha256:${hex(1)}` as PersonOpenRefV1))).toMatchObject({ code: "invalid_request" });
    }
    expect(f.calls).toEqual([]);
  });

  it("answers every store refusal of an open with one not_found, but passes unavailable and a bug through", async () => {
    const refs: readonly PersonOpenRefV1[] = [`note:ctx_${hex(1)}`, `document:doc_${hex(1)}`];
    const answers: unknown[] = [];
    for (const code of ["not_found", "unauthorized", "invalid_request", "conflict", "stale_access_state", "invalid_output"] as const) {
      for (const value of refs) {
        const f = fixture({ notes: [note(1, T(1))], documents: [document(1, T(1))] });
        f.hooks.open = () => { throw new AuthorityOperationError(code, `store said ${code}`); };
        answers.push(await rejected(f.open(value)));
        expect(f.audits).toEqual([]);
      }
    }
    expect(new Set(answers.map((answer) => JSON.stringify(answer)))).toEqual(new Set([JSON.stringify({ code: "not_found", message: "item is not available" })]));

    const unavailable = fixture({ documents: [document(1, T(1))] });
    unavailable.hooks.open = () => { throw new AuthorityOperationError("unavailable", "document text is unavailable"); };
    expect(await rejected(unavailable.open(`document:doc_${hex(1)}`))).toMatchObject({ code: "unavailable" });
    const bug = fixture({ documents: [document(1, T(1))] });
    bug.hooks.open = () => { throw new TypeError("bug"); };
    await expect(bug.open(`document:doc_${hex(1)}`)).rejects.toBeInstanceOf(TypeError);

    // A revalidation failure after the read is the same not_found, with no audit.
    const revoked = fixture({ notes: [note(1, T(1))] });
    revoked.hooks.revalidate = () => { throw new AuthorityOperationError("stale_access_state", "request failed"); };
    expect(await rejected(revoked.open(`note:ctx_${hex(1)}`))).toEqual({ code: "not_found", message: "item is not available" });
    expect(revoked.audits).toEqual([]);
    const regranted = fixture({ documents: [document(1, T(1))] });
    regranted.hooks.open = () => { regranted.world.grants += 1; };
    expect(await rejected(regranted.open(`document:doc_${hex(1)}`))).toEqual({ code: "not_found", message: "item is not available" });
    expect(regranted.audits).toEqual([]);
  });
});
