import { canonicalSha256, type Sha256Digest } from "@echo-brain/federation-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { SqlitePersonAgenticAskAuditV1 } from "../../src/adapters/persistence/sqlite/person-agentic-ask-audit-v1.js";
import { applyAuthorityBaseline } from "@echo-brain/organization-authority-kernel/adapters/persistence/sqlite/baseline";
import { openAuthorityDatabase } from "@echo-brain/organization-authority-kernel/adapters/persistence/sqlite/open-authority-database";

const digest = (value: string): Sha256Digest => canonicalSha256({ value });
const requestContext = {
  authority_id: "authority_1", organization_id: "organization_1", state_lineage_id: "lineage_1",
  principal_id: "person_1", membership_id: "member_1", session_family_id: "session_1", request_id: "ask_1",
};
const entry = {
  kind: "echo-agentic-ask-audit-v1" as const, outcome: "partial" as const, receipt_digests: [digest("receipt")],
  rounds: 20, model_calls: 0, repairs: 0, fallbacks: 0, citation_count: 3,
  checked_at: "2026-10-06T00:00:00.000Z", prompt_sha256: digest("prompt"), answer_sha256: digest("plan"), response_sha256: digest("result"),
  generations: [], generation_usage: { input_tokens: null, output_tokens: null, total_tokens: null }, finish_reason_counts: {},
};
const databases: ReturnType<typeof openAuthorityDatabase>[] = [];
afterEach(() => { for (const database of databases.splice(0)) database.close(); });
function openedDatabase() {
  const database = openAuthorityDatabase(":memory:");
  databases.push(database);
  applyAuthorityBaseline(database);
  return database;
}

describe("agentic Ask audit", () => {
  it('records any number of native research calls with their actual model identity', () => {
    const database = openedDatabase(), store = new SqlitePersonAgenticAskAuditV1(database);
    const native = { ...entry, rounds: 13, model_calls: 13, generations: Array.from({ length: 13 }, () => ({ role: 'step' as const, engine: 'external_research' as const, model: 'claude-sonnet-fixture', finish_reason: 'tool_use', usage: null })) };
    store.forRequest(requestContext).append(native);
    const row = database.prepare('SELECT body_json FROM authority_person_read_decision_audit_v2').get() as { body_json: string };
    expect(JSON.parse(row.body_json)).toMatchObject({ rounds: 13, model_calls: 13, generations: native.generations });
  });

  it("records a follow-up that asked which one as clarify, its resolver an answer generation (ADR-0047)", () => {
    const database = openedDatabase(), store = new SqlitePersonAgenticAskAuditV1(database);
    const clarify = { ...entry, outcome: "clarify" as const, receipt_digests: [], rounds: 0, model_calls: 1, citation_count: 0,
      generations: [{ role: "answer" as const, finish_reason: "stop", usage: null }], finish_reason_counts: { stop: 1 } };
    store.forRequest(requestContext).append(clarify);
    const row = database.prepare("SELECT body_json FROM authority_person_read_decision_audit_v2").get() as { body_json: string };
    expect(JSON.parse(row.body_json)).toMatchObject({ outcome: "clarify", rounds: 0, model_calls: 1, citation_count: 0, generations: clarify.generations });
  });

  it("writes a content-free success terminal witness to the existing immutable table", () => {
    const database = openedDatabase();
    const context = { ...requestContext };
    const audit = new SqlitePersonAgenticAskAuditV1(database).forRequest(context);
    context.principal_id = "person_changed_after_binding";
    audit.append({
      kind: "echo-agentic-ask-audit-v1", outcome: "partial", receipt_digests: [digest("receipt")],
      rounds: 2, model_calls: 0, repairs: 0, fallbacks: 1, citation_count: 3,
      checked_at: "2026-09-27T00:00:00.000Z", prompt_sha256: digest("question"),
      answer_sha256: digest("answer"), response_sha256: digest("response"),
      generations: [], generation_usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 }, finish_reason_counts: {},
    });
    const row = database.prepare("SELECT context_kind, prompt_sha256, answer_sha256, body_json FROM authority_person_read_decision_audit_v2").get() as { context_kind: string; prompt_sha256: string; answer_sha256: string; body_json: string };
    expect(row.context_kind).toBe("answer_composition");
    expect(row.prompt_sha256).toBe(digest("question"));
    expect(row.answer_sha256).toBe(digest("answer"));
    expect(row.body_json).toContain('"kind":"echo-person-agentic-ask-audit-v1"');
    expect(JSON.parse(row.body_json)).toMatchObject(requestContext);
    expect(row.body_json).not.toContain("question");
  });

  it("copies only named fields: a question, name or text beside them never reaches a row", async () => {
    const database = openedDatabase();
    const store = new SqlitePersonAgenticAskAuditV1(database);
    const extra = { question: "never-question", title: "never-title", text: "never-text" };
    const context = { ...requestContext, ...extra };
    const project = "prj_00000000-0000-4000-8000-000000000001";
    store.forRequest(context).append({ ...entry, ...extra } as typeof entry);
    store.forFollowUpRequest(context).record({ ...extra, operation: "list", items: [{ ...extra, item_id: "itm_00000001", released_fields_sha256: digest("item") }] } as never);
    store.forWorkspaceRequest(context).record({ ...extra, source: "projects", operation: "list", items: [{ ...extra, kind: "project", item_id: project, linked: false, released_fields_sha256: digest("project") }] } as never);
    const rows = database.prepare("SELECT body_json FROM authority_person_read_decision_audit_v2").pluck().all() as string[];
    expect(rows).toHaveLength(3);
    expect(rows.join("\n")).not.toContain("never-");
  });

  it("records any number of rounds, citations, receipts and named items: the row carries counts, not limits", () => {
    const database = openedDatabase();
    const store = new SqlitePersonAgenticAskAuditV1(database);
    const receipts = Array.from({ length: 6_000 }, (_value, index) => digest(`receipt ${index}`));
    const named = Array.from({ length: 300 }, (_value, index) => digest(`named ${index}`));
    store.forRequest(requestContext).append({ ...entry, rounds: 400, fallbacks: 40, citation_count: 5_000, receipt_digests: receipts, named_citation_digests: named });
    const row = database.prepare("SELECT body_json FROM authority_person_read_decision_audit_v2").get() as { body_json: string };
    expect(JSON.parse(row.body_json)).toMatchObject({ rounds: 400, fallbacks: 40, citation_count: 5_000 });
    expect(JSON.parse(row.body_json).receipt_digests).toHaveLength(6_000);
    expect(JSON.parse(row.body_json).named_citation_digests).toHaveLength(300);
  });

  it("marks a research-only trigger and a background Ask as background", () => {
    const database = openedDatabase();
    const store = new SqlitePersonAgenticAskAuditV1(database);
    store.forRequest(requestContext).append({ ...entry, trigger: "approved_record" });
    const row = database.prepare("SELECT body_json FROM authority_person_read_decision_audit_v2").get() as { body_json: string };
    expect(JSON.parse(row.body_json)).toMatchObject({ trigger: "approved_record", rounds: 20, outcome: "partial" });
    // A background-budget Ask (the evaluation's diagnostic) carries its budget instead of a trigger.
    store.forRequest({ ...requestContext, request_id: "ask_4" }).append({ ...entry, budget: "background" });
    const rows = database.prepare("SELECT body_json FROM authority_person_read_decision_audit_v2").all() as { body_json: string }[];
    expect(rows).toHaveLength(2);
    expect(rows.map(value => JSON.parse(value.body_json))).toEqual(expect.arrayContaining([expect.objectContaining({ trigger: "approved_record" }), expect.objectContaining({ budget: "background", rounds: 20 })]));
  });

  it.each(["cancelled", "timed_out"] as const)("records %s without output hashes", (outcome) => {
    const database = openedDatabase();
    new SqlitePersonAgenticAskAuditV1(database, () => "2026-09-27T00:00:00.000Z").forRequest(requestContext).append({
      kind: "echo-agentic-ask-audit-v1", outcome, receipt_digests: [],
      rounds: 0, model_calls: 0, repairs: 0, fallbacks: 0, citation_count: 0,
      checked_at: null, prompt_sha256: null, answer_sha256: null, response_sha256: null,
      generations: [], generation_usage: { input_tokens: null, output_tokens: null, total_tokens: null }, finish_reason_counts: {},
    });
    const row = database.prepare("SELECT prompt_sha256, answer_sha256, body_json FROM authority_person_read_decision_audit_v2").get() as { prompt_sha256: string | null; answer_sha256: string | null; body_json: string };
    expect([row.prompt_sha256, row.answer_sha256]).toEqual([null, null]);
    expect(JSON.parse(row.body_json)).toMatchObject({ ...requestContext, outcome, prompt_sha256: null, answer_sha256: null, response_sha256: null });
  });

  it("copies a streamed Ask's named citation commitments, on any outcome, and omits the field when the Ask did not stream", () => {
    const database = openedDatabase();
    const store = new SqlitePersonAgenticAskAuditV1(database);
    const named = [digest("first named citation"), digest("second named citation")];
    const terminal = { ...entry, rounds: 2, prompt_sha256: null, answer_sha256: null, response_sha256: null };
    store.forRequest({ ...requestContext, request_id: "ask_named" }).append({ ...entry, rounds: 2, named_citation_digests: named });
    store.forRequest({ ...requestContext, request_id: "ask_cancelled" }).append({ ...terminal, outcome: "cancelled", named_citation_digests: [] });
    store.forRequest({ ...requestContext, request_id: "ask_timed_out" }).append({ ...terminal, outcome: "timed_out", named_citation_digests: named.slice(0, 1) });
    store.forRequest({ ...requestContext, request_id: "ask_plain" }).append({ ...entry, rounds: 2 });
    const bodies = (database.prepare("SELECT body_json FROM authority_person_read_decision_audit_v2").all() as { body_json: string }[]).map(row => JSON.parse(row.body_json) as Record<string, unknown>);
    const byRequest = new Map(bodies.map(body => [body.request_id, body]));
    expect(byRequest.get("ask_named")).toMatchObject({ outcome: "partial", named_citation_digests: named });
    expect(byRequest.get("ask_cancelled")).toMatchObject({ outcome: "cancelled", named_citation_digests: [] });
    expect(byRequest.get("ask_timed_out")).toMatchObject({ outcome: "timed_out", named_citation_digests: named.slice(0, 1) });
    expect(byRequest.get("ask_plain")).not.toHaveProperty("named_citation_digests");
  });
});
