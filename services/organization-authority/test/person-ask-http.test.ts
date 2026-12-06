import { once } from "node:events";
import { request as httpRequest } from "node:http";
import { describe, expect, it, vi } from "vitest";
import { canonicalSha256 } from "@echo-brain/federation-protocol";
import { createPersonAskProgressDecoderV3, PERSON_ANSWER_PATH_V7 } from "@echo-brain/organization-api";
import type { StructuredGenerationInput } from "@echo-brain/organization-authority-kernel/answer-composition/structured-generation-v1";
import type { AgenticResearchDriverSessionV1 } from '@echo-brain/organization-authority-kernel/answer-composition/agentic-ask-v1';
import { AuthorityOperationError } from "@echo-brain/organization-authority-kernel/domain/errors";

/** Retired Ask paths: the one-shot Asks (ADR-0022) and every route before `/v7`. No route, so the canonical not-found reply. */
const RETIRED_ASK_PATHS = ["/v1/person/ask", "/v2/person/ask", "/v3/person/ask", "/v4/person/ask", "/v5/person/ask", "/v6/person/ask"] as const;
import type { OriginalContextDeskItemV1, PersonOriginalContextEvidenceDeskPortV1 } from "../src/application/ports/person-original-context-retrieval-v1.js";
import { createPersonLiveAnswerRouteV1 } from "../src/composition/person-live-answer-route-v1.js";
import { PersonRecordSearchIndexLagV1, type PersonEvidenceDeskRecordsV1 } from "../src/composition/person-record-search-route.js";
import { createOrganizationAuthorityHttpServer } from "../src/presentation/organization-authority-http-server.js";
import type { PersonAnswerV7HttpApplication } from "../src/presentation/person-live-answer-http-application.js";
import { authorityHttpServerOptions } from "./fixtures/authority-http-server.js";
import { decodeAll, streamedAnswer } from "./fixtures/ask-over-http.js";

/** Ask on `/v7` (`ask`) behind the real HTTP server. */
async function server(input: { readonly ask?: PersonAnswerV7HttpApplication }) {
  const sessions = { authenticateAccess: vi.fn(() => ({})) };
  const instance = createOrganizationAuthorityHttpServer(authorityHttpServerOptions({
    sessions: sessions as never,
    ...(input.ask === undefined ? {} : { person_answer_v7: input.ask }),
  }));
  instance.listen(0, "127.0.0.1");
  await once(instance, "listening");
  const address = instance.address();
  if (address === null || typeof address === "string") throw new Error("server did not bind");
  return {
    url: `http://127.0.0.1:${String(address.port)}`,
    sessions,
    async close() { const closed = once(instance, "close"); instance.close(); await closed; },
  };
}

describe("Agentic Ask HTTP capability gate", () => {
  it('passes validated optional client time headers to Ask without changing the request body', async () => {
    const ask = vi.fn(async () => { throw new AuthorityOperationError('not_found', 'fixture'); });
    const value = await server({ ask: { askWithProgress: ask } });
    const body = { schema_version: 3, question: 'What happened yesterday?' };
    try {
      const headers = { authorization: 'Bearer token', 'content-type': 'application/json', 'x-echo-client-now': '2026-10-17T04:30:00.000Z', 'x-echo-time-zone': 'America/Los_Angeles' };
      await fetch(`${value.url}${PERSON_ANSWER_PATH_V7}`, { method: 'POST', headers, body: JSON.stringify(body) });
      expect(ask).toHaveBeenCalledWith(expect.objectContaining({ request: body, time_context: { now: headers['x-echo-client-now'], time_zone: headers['x-echo-time-zone'] } }));
      const bad = await fetch(`${value.url}${PERSON_ANSWER_PATH_V7}`, { method: 'POST', headers: { ...headers, 'x-echo-time-zone': 'Not/AZone' }, body: JSON.stringify(body) });
      expect(bad.status).toBe(400);
      expect(ask).toHaveBeenCalledTimes(1);
    } finally { await value.close(); }
  });

  it('asks a long natural-language question on two lines, and names the question rule a refused one breaks', async () => {
    const ask = vi.fn(async () => { throw new AuthorityOperationError('not_found', 'fixture'); });
    const value = await server({ ask: { askWithProgress: ask } });
    const post = (body: unknown) => fetch(`${value.url}${PERSON_ANSWER_PATH_V7}`, {
      method: 'POST', headers: { authorization: 'Bearer token', 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    try {
      const question = 'Can you summarize what the hardware and firmware teams decided about the thermal fix, who owns each follow-up, '
        + "what's still blocked on supplier samples, and what changed since last Tuesday's review?\nAnd which of those are due before Friday's build review?";
      expect(question.length).toBeGreaterThan(240);
      expect((await post({ schema_version: 3, question })).status).toBe(404);
      expect(ask).toHaveBeenCalledWith(expect.objectContaining({ request: { schema_version: 3, question } }));
      // A question has no length of its own: 100 KiB is asked.
      expect((await post({ schema_version: 3, question: 'x'.repeat(100 * 1024) })).status).toBe(404);
      // Past the server's 1 MiB Person body, the body bound refuses it and says so.
      const over = await post({ schema_version: 3, question: 'x'.repeat(1024 * 1024) });
      expect(over.status).toBe(400);
      await expect(over.json()).resolves.toEqual({ error: { code: 'invalid_request', message: 'request body is too large' } });
      for (const [refused, code, message] of [
        [' What changed?', 'question_whitespace', 'Remove spaces and line breaks from the start and end of the question.'],
        ['What\u0000 changed?', 'question_controls', 'Remove control characters from the question; line breaks and tabs are fine.'],
      ] as const) {
        const response = await post({ schema_version: 3, question: refused });
        expect(response.status).toBe(400);
        await expect(response.json()).resolves.toEqual({ error: { code, message } });
      }
      expect(ask).toHaveBeenCalledTimes(2);
    } finally { await value.close(); }
  });

  it('answers /v7 provider errors and invalid requests with their codes, and retired Ask routes with the plain 404', async () => {
    const ask = vi.fn(async () => { throw new AuthorityOperationError('not_found', 'Provider resource unavailable'); });
    const value = await server({ ask: { askWithProgress: ask } as never });
    try {
      const post = (path: string, body: unknown) => fetch(`${value.url}${path}`, {
        method: 'POST', headers: { authorization: 'Bearer token', 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      const failed = await post(PERSON_ANSWER_PATH_V7, { schema_version: 3, question: 'What changed?' });
      expect(failed.status).toBe(404);
      await expect(failed.json()).resolves.toEqual({ error: { code: 'not_found', message: 'request failed' } });
      const invalid = await post(PERSON_ANSWER_PATH_V7, {});
      expect(invalid.status).toBe(400);
      await expect(invalid.json()).resolves.toEqual({ error: { code: 'invalid_request', message: 'Ask request has an unexpected shape' } });
      // A retired route is a plain 404, like one that never existed.
      for (const path of ['/v0/person/ask', ...RETIRED_ASK_PATHS]) {
        const absent = await post(path, { schema_version: 3, question: 'What changed?' });
        expect(absent.status).toBe(404);
        await expect(absent.json()).resolves.toEqual({ error: { code: 'not_found', message: 'request failed' } });
      }
      expect(ask).toHaveBeenCalledTimes(1);
    } finally { await value.close(); }
  });

  it("returns the existing unavailable response when Ask asks the client to try again", async () => {
    const ask = vi.fn(async () => { throw new AuthorityOperationError("unavailable", "Ask deadline exhausted"); });
    const value = await server({ ask: { askWithProgress: ask } as never });
    try {
      expect(await post(value.url, PERSON_ANSWER_PATH_V7, { schema_version: 3, question: "What changed?" }))
        .toEqual({ status: 503, body: { error: { code: "unavailable", message: "request failed" } } });
      expect(ask).toHaveBeenCalledTimes(1);
    } finally { await value.close(); }
  });

  it("answers the retired capability read as a route that never existed", async () => {
    const value = await server({});
    try {
      const response = await fetch(`${value.url}/v3/person/capabilities`, { headers: { authorization: "Bearer token" } });
      expect(response.status).toBe(404);
      await expect(response.json()).resolves.toEqual({ error: { code: "not_found", message: "request failed" } });
      expect(value.sessions.authenticateAccess).not.toHaveBeenCalled();
    } finally { await value.close(); }
  });

  it("answers the evidence desk's retired search and open as routes that never existed", async () => {
    const citation = { kind: "source_revision", source_id: `source:${"d".repeat(64)}`, revision_id: "revision-1", source_sha256: canonicalSha256({ source: 1 }),
      representation_sha256: canonicalSha256({ representation: 1 }), anchor_sha256: canonicalSha256({ anchor: 1 }) };
    const retired = [["/v3/person/evidence/search", { schema_version: 1, query: "launch" }], ["/v3/person/evidence/open", { schema_version: 1, citation }]] as const;
    const value = await server({});
    try {
      for (const [path, body] of retired) {
        expect(await post(value.url, path, body)).toEqual({ status: 404, body: { error: { code: "not_found", message: "request failed" } } });
      }
      expect(value.sessions.authenticateAccess).not.toHaveBeenCalled();
    } finally { await value.close(); }
  });

  it("answers the retired diagnostic captures as a route that never existed, and refuses a capture id on Ask", async () => {
    const capture_id = "cap_00000000-0000-4000-8000-000000000001";
    const ask = vi.fn();
    const value = await server({ ask: { askWithProgress: ask } as never });
    try {
      for (const body of [{ schema_version: 1, operation: "prepare", target: { kind: "ask" } }, { schema_version: 1, operation: "read", capture_id }]) {
        expect(await post(value.url, "/v1/person/diagnostics", body)).toEqual({ status: 404, body: { error: { code: "not_found", message: "request failed" } } });
      }
      expect(value.sessions.authenticateAccess).not.toHaveBeenCalled();
      // Only the retired research-loop trace command sent one: the Ask request refuses it as an unknown key.
      expect(await post(value.url, PERSON_ANSWER_PATH_V7, { schema_version: 3, question: "What changed?", capture_id }))
        .toEqual({ status: 400, body: { error: { code: "invalid_request", message: "Ask request has an unexpected shape" } } });
      expect(ask).not.toHaveBeenCalled();
    } finally { await value.close(); }
  });

  it("forwards a client disconnect as the Ask's abort signal", async () => {
    let started!: () => void;
    let observedAbort!: () => void;
    const startedPromise = new Promise<void>((resolve) => { started = resolve; });
    const abortedPromise = new Promise<void>((resolve) => { observedAbort = resolve; });
    const application = {
      askWithProgress: vi.fn(({ signal }) => new Promise<never>((_resolve, reject) => {
        started();
        signal?.addEventListener("abort", () => {
          observedAbort();
          reject(new Error("client disconnected"));
        }, { once: true });
      })),
    } as unknown as PersonAnswerV7HttpApplication;
    const value = await server({ ask: application });
    try {
      const request = httpRequest(`${value.url}${PERSON_ANSWER_PATH_V7}`, {
        method: "POST",
        headers: { authorization: "Bearer token", "content-type": "application/json" },
      });
      request.on("error", () => undefined);
      request.end(JSON.stringify({ schema_version: 3, question: "What changed?" }));
      await startedPromise;
      request.destroy();
      await abortedPromise;
      expect(application.askWithProgress).toHaveBeenCalledWith(expect.objectContaining({ access_token: "token", request: { schema_version: 3, question: "What changed?" } }));
    } finally { await value.close(); }
  });
});

/**
 * The real Ask route (`/v7`) behind the real HTTP server, over fake stores:
 * one only-me note of the asker's, and records still indexing.
 */
function askFixture(nativeDriver = false, meetingTitle?: (authorization: { readonly principal_id: string }, context_id: string) => string | undefined) {
  const checked_at = "2026-09-27T00:00:00.000Z";
  const note: OriginalContextDeskItemV1 = Object.freeze({
    kind: "note", text: "I decided to launch on Tuesday.", visibility: "only_me", label: "My launch note",
    received_at: checked_at, version: "1", ref: `note:ctx_${"a".repeat(64)}`, dates: { received: checked_at },
    citation: {
      kind: "source_revision" as const, source_id: `source:${"d".repeat(64)}`, revision_id: "revision-1",
      source_sha256: canonicalSha256({ source: 1 }), representation_sha256: canonicalSha256({ representation: 1 }), anchor_sha256: canonicalSha256({ anchor: 1 }),
    },
  });
  const notes = [note];
  const scopes: unknown[] = [];
  const release = (scope: unknown) => ({
    release: { authorization: { principal_id: "prn_asker", membership_id: "mem_asker", session_family_id: "session_asker", checked_at }, scope, grants_sha256: canonicalSha256([]), released_atoms: [] },
    receipt: canonicalSha256({ release: scopes.length }), items: notes, truncated: false,
  });
  const originals = {
    deskAuthorize: vi.fn((input: { readonly scope: unknown }) => { scopes.push(input.scope); return { checked_at }; }),
    deskSearch: vi.fn((input: { readonly scope: unknown }) => { scopes.push(input.scope); return release(input.scope); }),
    deskOpen: vi.fn((input: { readonly scope: unknown; readonly citation: OriginalContextDeskItemV1['citation'] }) => {
      scopes.push(input.scope);
      const { source_id, revision_id, anchor_sha256 } = input.citation;
      return { ...release(input.scope), items: notes.filter(({ citation }) => citation.source_id === source_id &&
        citation.revision_id === revision_id && citation.anchor_sha256 === anchor_sha256) };
    }),
    revalidateDeskRelease: vi.fn(() => ({ checked_at })),
  };
  const records = { initializeDesk: vi.fn((_input: object) => { throw new PersonRecordSearchIndexLagV1(); }) };
  // Searches once, finishes on what it found, and cites it.
  const generate = vi.fn(async (input: StructuredGenerationInput) => {
    const prompt = JSON.parse(input.user_prompt) as { question: string; last_results?: { results?: string[] }[]; evidence?: { id: string; text: string }[] };
    if ((input.schema.properties as Record<string, unknown>).blocks !== undefined) {
      const evidence = prompt.evidence![0]!;
      return { blocks: [{ block: "answer", sentences: [{ text: evidence.text, evidence: [evidence.id] }] }], not_found: [] };
    }
    const hit = prompt.last_results?.[0]?.results?.[0];
    return hit === undefined
      ? { parts: [{ question: prompt.question, needs: [{ need: "launch day", status: "open", evidence: [] }], notes: "" }], actions: [{ tool: "search", args: { query: "launch" } }] }
      : { parts: [{ question: prompt.question, needs: [{ need: "launch day", status: "found", evidence: [hit] }], notes: "" }], actions: [{ tool: "finish", args: {} }] };
  });
  const options = {
    authority_id: "authority_fixture", organization_id: "organization_fixture", state_lineage_id: "lineage_fixture",
    sessions: { authenticateAccess: () => ({ principal_id: "prn_asker", membership_id: "mem_asker", session_family_id: "session_asker" }) } as never,
    originals: originals as unknown as PersonOriginalContextEvidenceDeskPortV1, records: records as unknown as PersonEvidenceDeskRecordsV1,
    model: { generate }, generation: { generation_adapter_id: "fixture", planner_model: "fixture", answer_model: "fixture", timeout_ms: 25_000, context_tokens: 32_768, max_output_tokens: 8_000 },
    ...(nativeDriver ? { research_driver: { run: nativeRun } } : {}),
    ...(meetingTitle === undefined ? {} : { meeting_title: meetingTitle }),
    audit: { forRequest: () => ({ append: vi.fn() }), forLiveRequest: () => ({}) } as never,
  };
  const route = createPersonLiveAnswerRouteV1(options);
  async function nativeRun(session: AgenticResearchDriverSessionV1) {
    expect(JSON.stringify(session.initial)).toContain('everything the asker can read');
    const hasStartingItem = Array.isArray(session.initial.items) && session.initial.items.length > 0;
    const packets = hasStartingItem ? [session.initial] : [session.initial, await session.call('search', { query: 'launch' })];
    await session.model_request({ model: 'fixture', body_sha256: canonicalSha256(packets), payload_digests: packets.map(packet => canonicalSha256(packet)), operation: 'messages' }, async () => ({ value: true }));
    if (session.research_clarification && !hasStartingItem) {
      expect(await session.call('clarify', { subjects: notes.map((item, index) => ({ id: `E${index + 1}`, label: item.label })) })).toMatchObject({ accepted: true });
      return;
    }
    expect(await session.call('finish', { completed: true, parts: [{ question: 'Launch day', notes: 'Use the launch date from the note.', needs: [{ need: 'launch day', kind: 'content', status: 'found', evidence: ['E1'] }] }] })).toMatchObject({ accepted: true });
  }
  // The desk cites an original with its display label.
  return { note, notes, cited: { ...note.citation, label: note.label }, scopes, originals, records, generate, route };
}

function send(url: string, path: string, body: unknown): Promise<Response> {
  return fetch(`${url}${path}`, { method: "POST", headers: { authorization: "Bearer token", "content-type": "application/json" }, body: JSON.stringify(body) });
}

/** A JSON reply: an error, or an Ask's failure before its stream started. */
async function post(url: string, path: string, body: unknown): Promise<{ readonly status: number; readonly body: Record<string, unknown> }> {
  const response = await send(url, path, body);
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

describe("Ask scope, and citation refs (ADR-0024)", () => {
  it('streams evidence-backed choices for an ambiguous first question before writing an answer', async () => {
    const f = askFixture(true);
    const second = { ...f.note, label: 'Partner launch note', text: 'The partner launch is on Friday.', ref: `note:ctx_${'b'.repeat(64)}`,
      citation: { ...f.note.citation, source_id: `source:${'e'.repeat(64)}`, anchor_sha256: canonicalSha256('partner launch') } } satisfies OriginalContextDeskItemV1;
    f.notes.push(second);
    const value = await server({ ask: f.route });
    const question = 'Which date should I put in the launch note?';
    try {
      const response = await send(value.url, PERSON_ANSWER_PATH_V7, { schema_version: 3, question, threads: [], research_clarification: true });
      expect(response.status).toBe(200);
      const last = decodeAll(createPersonAskProgressDecoderV3(), await response.text()).at(-1);
      expect(last).toMatchObject({ type: 'answer', response: { outcome: 'clarify', question, parts: [], citations: [],
        choices: [{ label: f.note.label, citation: f.note.citation }, { label: second.label, citation: second.citation }] }, receipt: { looked_through: 2 } });
      expect(f.generate).not.toHaveBeenCalled();
      if (last?.type !== 'answer' || !last.response.choices) throw new Error('expected subject choices');
      const { label, citation } = last.response.choices[1]!;
      const continuation = { schema_version: 3, question, threads: [], research_clarification: true, research_subjects: [{ label, citation }] };
      const answer = await streamedAnswer(await send(value.url, PERSON_ANSWER_PATH_V7, continuation));
      expect(answer).toMatchObject({ outcome: 'answered', citations: [{ citation: second.citation }] });
      expect(JSON.stringify(answer.parts)).toContain(second.text);
      expect(f.originals.deskSearch).toHaveBeenCalledTimes(1);

      // A source revoked before the click cannot silently turn a selection into an answer about the other launch.
      f.notes.pop();
      f.generate.mockClear();
      const stale = await send(value.url, PERSON_ANSWER_PATH_V7, continuation);
      const terminal = decodeAll(createPersonAskProgressDecoderV3(), await stale.text()).at(-1);
      expect(terminal).toMatchObject({ type: 'error', error: { code: 'stale_access_state' } });
      expect(f.generate).not.toHaveBeenCalled();
    } finally { await value.close(); }
  });

  it('serves the native research driver through the existing authenticated HTTP route and writer', async () => {
    const f = askFixture(true);
    const value = await server({ ask: f.route });
    try {
      const validated = await streamedAnswer(await send(value.url, PERSON_ANSWER_PATH_V7, { schema_version: 3, question: 'What did I decide?' }));
      expect(validated.outcome).toBe('answered');
      expect(validated.scope).toEqual({ kind: 'global' });
      expect(validated.citations).toEqual([{ citation: f.cited, kind: 'note', label: 'My launch note', visibility: 'only_me', ref: f.note.ref }]);
      expect(f.generate).toHaveBeenCalledTimes(1);
      expect(f.originals.revalidateDeskRelease).toHaveBeenCalled();
    } finally { await value.close(); }
  });

  it('carries where a cited note is filed in the asker\'s projects onto its citation, only for a client that reads it (ADR-0058)', async () => {
    const project_id = 'prj_00000000-0000-4000-8000-000000000001' as const;
    for (const places of [true, false]) {
      const f = askFixture();
      f.notes[0] = Object.freeze({ ...f.note, visibility: 'project', projects: [project_id] });
      const value = await server({ ask: f.route });
      try {
        const validated = await streamedAnswer(await send(value.url, PERSON_ANSWER_PATH_V7, { schema_version: 3, question: 'What did I decide?', project_id, ...(places ? { places: true } : {}) }));
        // An older client, which never asks, is never sent the key its validator refuses.
        expect(validated.citations).toEqual([{ citation: f.cited, kind: 'note', label: 'My launch note', visibility: 'project', ref: f.note.ref, ...(places ? { projects: [project_id] } : {}) }]);
      } finally { await value.close(); }
    }
  });

  it('propagates a selected writer failure after native research', async () => {
    const f = askFixture(true);
    f.generate.mockRejectedValue(new Error('selected writer unavailable'));
    await expect(f.route.ask({ access_token: 'token', request: { schema_version: 3, question: 'What did I decide?' } })).rejects.toThrow('selected writer unavailable');
    expect(f.generate).toHaveBeenCalledTimes(1);
  });

  it("builds one desk scope for every store, echoes it, and cites with a ref", async () => {
    const f = askFixture();
    const value = await server({ ask: f.route });
    try {
      const validated = await streamedAnswer(await send(value.url, PERSON_ANSWER_PATH_V7, { schema_version: 3, question: "What did I decide?" }));
      expect(validated.scope).toEqual({ kind: "global" });
      expect(validated.citations).toEqual([{ citation: f.cited, kind: "note", label: "My launch note", visibility: "only_me", ref: f.note.ref }]);
      expect(f.scopes.length).toBeGreaterThan(1);
      for (const scope of f.scopes) expect(scope).toEqual({ kind: "global" });
      expect(f.records.initializeDesk).toHaveBeenCalledTimes(1);
      expect(f.records.initializeDesk.mock.calls[0]![0]).not.toHaveProperty("project_id");
      expect(f.records.initializeDesk.mock.calls[0]![0]).not.toHaveProperty("mine");
      // The research and answer prompts name the scope and never the ref.
      for (const [input] of f.generate.mock.calls) {
        expect(JSON.parse(input.user_prompt).scope).toContain("everything the asker can read");
        expect(input.user_prompt).not.toContain(f.note.ref!);
      }
      // Asked on a project page (ADR-0058): the answer names that page and the asker must still belong to it, but every
      // store reads everything the asker can, and the prompt says which page the question came from.
      f.scopes.length = 0;
      f.generate.mockClear();
      const project_id = "prj_00000000-0000-4000-8000-000000000001";
      expect((await streamedAnswer(await send(value.url, PERSON_ANSWER_PATH_V7, { schema_version: 3, question: "What did I decide?", project_id }))).scope).toEqual({ kind: "project", project_id });
      expect(f.scopes).toContainEqual({ kind: "project", project_id });
      expect(f.scopes).toContainEqual({ kind: "global" });
      const authorized = f.originals.deskAuthorize.mock.calls.slice(-1)[0]![0] as { readonly scope: unknown };
      expect(authorized.scope).toEqual({ kind: "project", project_id });
      for (const [input] of f.originals.deskSearch.mock.calls.slice(-1)) expect((input as { readonly scope: unknown }).scope).toEqual({ kind: "global" });
      expect(f.records.initializeDesk.mock.calls[1]![0]).not.toHaveProperty("project_id");
      for (const [input] of f.generate.mock.calls) expect(JSON.parse(input.user_prompt).scope).toContain("most likely about that project");
    } finally { await value.close(); }
  });

  it("names the asker's own meeting page to research and the writer, and no page the asker did not record (ADR-0059)", async () => {
    const mine = `ctx_${"b".repeat(64)}`, other = `ctx_${"c".repeat(64)}`;
    const looked: [string, string][] = [];
    const f = askFixture(false, (authorization, context_id) => { looked.push([authorization.principal_id, context_id]); return context_id === mine ? "Launch sync" : undefined; });
    const value = await server({ ask: f.route });
    try {
      await streamedAnswer(await send(value.url, PERSON_ANSWER_PATH_V7, { schema_version: 3, question: "Also ask Maya to send the slides.", meeting: mine }));
      const named = f.generate.mock.calls.length;
      expect(named).toBeGreaterThan(1);
      for (const [input] of f.generate.mock.calls) expect(JSON.parse(input.user_prompt).scope).toContain('their meeting "Launch sync"');
      await streamedAnswer(await send(value.url, PERSON_ANSWER_PATH_V7, { schema_version: 3, question: "Also ask Maya to send the slides.", meeting: other }));
      for (const [input] of f.generate.mock.calls.slice(named)) expect(JSON.parse(input.user_prompt).scope).toBe("everything the asker can read");
      expect(looked).toEqual([["prn_asker", mine], ["prn_asker", other]]);
    } finally { await value.close(); }
  });

  it("refuses mine, a retired scope, alone or with a project, before the route runs", async () => {
    const f = askFixture();
    const value = await server({ ask: f.route });
    try {
      for (const body of [
        { schema_version: 3, question: "What did I decide?", mine: true },
        { schema_version: 3, question: "What did I decide?", mine: true, project_id: "prj_00000000-0000-4000-8000-000000000001" },
        { schema_version: 3, question: "What did I decide?", mine: false },
      ]) {
        expect(await post(value.url, PERSON_ANSWER_PATH_V7, body)).toEqual({ status: 400, body: { error: { code: "invalid_request", message: "Ask request has an unexpected shape" } } });
      }
      expect(f.originals.deskAuthorize).not.toHaveBeenCalled();
      expect(f.generate).not.toHaveBeenCalled();
    } finally { await value.close(); }
  });
});
