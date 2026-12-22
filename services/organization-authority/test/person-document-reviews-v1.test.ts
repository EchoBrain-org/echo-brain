import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sha256Digest } from '@echo-brain/federation-protocol';
import {
  PERSON_DOCUMENT_REVIEWS_PATH_V1, type DocumentReviewRequestV1, parseDocumentReviewKeptAliveReplyV1, validateDocumentReviewResultV1,
} from '@echo-brain/organization-api';
import { SqlitePersonAgenticAskAuditV1 } from '../src/adapters/persistence/sqlite/person-agentic-ask-audit-v1.js';
import { SqlitePersonDocumentRepositoryV1 } from '../src/adapters/persistence/sqlite/document-v1.js';
import { SqlitePersonOriginalItemsV1 } from '../src/adapters/persistence/sqlite/person-original-items-v1.js';
import { SqliteProjectContextRepositoryV1 } from '../src/adapters/persistence/sqlite/project-context-v1.js';
import { createPersonDocumentApplicationV1 } from '../src/application/document-v1.js';
import { createProjectContextApplicationV1 } from '../src/application/project-context-application-v1.js';
import { createPersonDocumentReviewsV1 } from '../src/composition/person-document-reviews-v1.js';
import { createOrganizationAuthorityHttpServer } from '../src/presentation/organization-authority-http-server.js';
import { authorityHttpServerOptions } from './fixtures/authority-http-server.js';
import { authorization, MEMBER, OWNER, projectContextDatabase, PROJECT_ALPHA, PROJECT_CONTEXT_NOW, seedProject, seedProjectMember } from './fixtures/project-context-sqlite.js';

const close: (() => void)[] = [];
afterEach(() => { for (const fn of close.splice(0).reverse()) fn(); });
const expected = '- Review: Wednesday';
const original = '# Calendar\r\n' + expected + '\r\n- Training: Monday  \n';
const replacement = '- Review: Thursday';
const corrected = '- Review: Friday $&';
const access_token = 'A'.repeat(43);

function uploadDocument(repo: SqlitePersonDocumentRepositoryV1, title: string, text = original) {
  const bytes = Buffer.from(text);
  const { document_id } = repo.uploadV2(authorization(), {
    schema_version: 2, kind: 'echo-person-document-upload-v2', request_id: randomUUID(),
    filename: 'schedule.md', title, content_length: bytes.length, sha256: sha256Digest(bytes),
    audience: { kind: 'only_me' }, association_project_ids: [],
  }, bytes, () => authorization());
  finishReading(repo, text);
  return document_id;
}

function finishReading(repo: SqlitePersonDocumentRepositoryV1, text = original) {
  for (let claim = repo.claimExtraction(); claim; claim = repo.claimExtraction()) {
    repo.completeExtraction(claim, { status: 'ready', sourceSha256: claim.source_sha256, extractorVersion: 'test',
      chunks: [{ anchor_kind: 'paragraph', anchor_start: 1, text: text.slice(0, 1_000) }], message: null });
  }
}

function setup(editLine = expected, title = 'Calendar', text = original, edits = [{ old: editLine, new: replacement }]) {
  const directory = mkdtempSync(join(tmpdir(), 'echo-review-'));
  const file = join(directory, 'fixture.sqlite');
  let db = projectContextDatabase(file);
  close.push(() => { db.close(); rmSync(directory, { recursive: true, force: true }); });
  const authenticate = (token: string) => authorization(token === access_token ? OWNER : MEMBER);
  const sessions = { authenticateAccess: ({ access_token }: { access_token: string }) => authenticate(access_token) };
  const uploadNote = (kind: 'only_me' | 'team' = 'only_me') => createProjectContextApplicationV1({
    authenticate, repository: new SqliteProjectContextRepositoryV1(db),
  }).submitUploadV3(access_token, {
    schema_version: 3, kind: 'echo-person-update-submit-v3', request_id: randomUUID(), title: 'Schedule',
    text: 'Move the review to Thursday. Leave training on Monday.', audience: { kind }, association_project_ids: [],
  }).context_id;
  const context_id = uploadNote();
  const document_id = uploadDocument(new SqlitePersonDocumentRepositoryV1(db, () => PROJECT_CONTEXT_NOW), title, text);
  const evidence = ['E1', 'E2'];
  const generate = vi.fn(async ({ system_prompt }: { system_prompt: string }) => system_prompt.startsWith('Research the task')
    ? { parts: [{ question: 'What changed?', needs: [{ need: 'Review day', status: 'found', evidence }], notes: '' }], actions: [{ tool: 'finish', args: {} }] }
    : { kind: 'edit', edits, evidence });
  const onSaved = vi.fn();
  function service() {
    return createPersonDocumentReviewsV1({
      database: db, documents: new SqlitePersonDocumentRepositoryV1(db),
      originalItems: new SqlitePersonOriginalItemsV1(db, sessions, OWNER.organization_id), onSaved,
      answerOptions: {
        sessions, authority_id: 'authority_1', state_lineage_id: 'lineage_1', organization_id: OWNER.organization_id,
        audit: new SqlitePersonAgenticAskAuditV1(db), model: { generate },
        generation: { generation_adapter_id: 'fixture', planner_model: 'fixture', answer_model: 'fixture', timeout_ms: 30000, context_tokens: 32768, max_output_tokens: 8000 },
      },
    });
  }
  const run = (request: DocumentReviewRequestV1, token = access_token) =>
    service().review({ request, access_token: token, signal: new AbortController().signal });
  async function prepare(note = context_id) {
    const result = await run({ op: 'prepare', document_id, context_id: note });
    if (result.kind !== 'draft') throw new Error(JSON.stringify(result));
    return result;
  }
  const restart = () => { db.close(); db = new Database(file); db.pragma('foreign_keys = ON'); };
  return { run, prepare, service, restart, uploadNote, onSaved, document_id, context_id, generate, db: () => db };
}

describe('document review across capture, inference and durable revisions', () => {
  it('pages a large private picker through tied timestamps and older files within the Person client limit', async () => {
    const f = setup();
    const repo = new SqlitePersonDocumentRepositoryV1(f.db(), () => '2026-09-22T00:00:00.000Z');
    const ids = Array.from({ length: 210 }, () => uploadDocument(repo, 'x'.repeat(5 * 1024))).sort();
    ids.push(f.document_id);
    const open = { op: 'open' as const, context_id: f.context_id };
    const first = await f.run(open);
    expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThan(1024 * 1024);
    if (first.kind !== 'choose' || !first.next_cursor) throw new Error('missing first page');
    expect(first.documents.map(doc => doc.document_id)).toEqual(ids.slice(0, 20));
    let page = first;
    for (let offset = 20; offset < ids.length; offset += 20) {
      if (!page.next_cursor) throw new Error('missing next page');
      const next = await f.run({ ...open, cursor: page.next_cursor });
      if (next.kind !== 'choose') throw new Error('missing choices');
      expect(next.documents.map(doc => doc.document_id)).toEqual(ids.slice(offset, offset + 20));
      page = next;
    }
    expect(page.next_cursor).toBeUndefined();
    await expect(f.run({ ...open, context_id: f.uploadNote(), cursor: first.next_cursor })).rejects.toMatchObject({ code: 'invalid_request' });
    const draft = await f.prepare();
    expect(await f.run({ ...open, cursor: first.next_cursor })).toEqual(draft);
    expect(await f.run({ op: 'discard', context_id: f.context_id, token: draft.token })).toEqual(first);
  });

  it('displays the filename for a blank upload title throughout review without renaming the document', async () => {
    const f = setup(expected, '   ');
    const { context_id } = f;
    const document = { title: 'schedule.md' };
    expect(await f.run({ op: 'open', context_id })).toMatchObject({ kind: 'choose', documents: [document] });
    const draft = await f.prepare();
    expect(draft.document).toMatchObject(document);
    expect(await f.run({ op: 'approve', context_id, token: draft.token, request_id: randomUUID() })).toMatchObject({ kind: 'saved', document });
    expect(f.db().prepare('SELECT title FROM authority_person_documents_v1').pluck().all()).toEqual(['   ', '   ']);
  });

  it('binds the corrected draft across restart and verifies an interrupted commit once', async () => {
    const f = setup();
    const { context_id } = f;
    const draft = await f.prepare();
    expect(draft.original).toBe(original);
    const fix = await f.run({ op: 'correct', context_id, token: draft.token, replacements: [[corrected]] });
    if (fix.kind !== 'draft') throw new Error('missing draft');
    expect(fix.token).not.toEqual(draft.token);
    f.restart();
    expect(await f.run({ op: 'open', context_id })).toEqual(fix);
    const save = { op: 'approve' as const, context_id, token: fix.token, request_id: randomUUID() };
    await expect(f.run({ ...save, token: draft.token })).rejects.toMatchObject({ code: 'conflict' });
    f.onSaved.mockImplementationOnce(() => { throw new Error('lost reply'); });
    await expect(f.run(save)).rejects.toThrow('lost reply');
    f.restart();
    const receipt = await f.run(save);
    if (receipt.kind !== 'saved') throw new Error('missing receipt');
    expect(receipt).toMatchObject({ text: original.replace(expected, () => corrected), current: true, document: { version: 2 } });
    for (let i = 0; i < 10; i++) expect(await f.run(save)).toEqual(receipt);
    await expect(f.run({ ...save, token: draft.token })).rejects.toMatchObject({ code: 'conflict' });
    const undo = { op: 'undo' as const, context_id, token: receipt.token, request_id: randomUUID() };
    expect(await f.run(undo)).toMatchObject({ kind: 'restored', text: original, document: { version: 3 } });
    expect(await f.run(save)).toEqual({ ...receipt, current: false, can_undo: false });
    expect(await f.run(undo)).toEqual(await f.run({ op: 'open', context_id }));
    expect(f.db().prepare('SELECT count(*) FROM authority_person_documents_v1').pluck().get()).toBe(3);
    expect(f.db().prepare('SELECT count(*) FROM authority_document_review_receipts_v1').pluck().get()).toBe(2);
    expect(f.generate).toHaveBeenCalledTimes(2);
    const audit = f.db().prepare('SELECT body_json FROM authority_person_document_read_audit_v1').pluck().all().join('');
    expect(audit).not.toContain('Friday');
    expect(audit).not.toContain('Calendar');
  });

  it('reviews a file that holds control characters left by a conversion', async () => {
    const converted = '# Calendar\f\r\n' + expected + '\u0085\r\n- Training: Monday\u001b\n';
    const f = setup(expected + '\u0085', 'Calendar', converted);
    const draft = await f.prepare();
    expect(draft).toMatchObject({ original: converted, changes: [{ line: 2, before: [expected + '\u0085'], after: [replacement] }] });
    expect(await f.run({ op: 'approve', context_id: f.context_id, token: draft.token, request_id: randomUUID() }))
      .toMatchObject({ kind: 'saved', text: converted.replace(expected + '\u0085', replacement) });
  });

  it('refuses a correction that changes nothing or misses a change as a bad request and keeps the draft', async () => {
    const f = setup();
    const draft = await f.prepare();
    const correct = (replacements: string[][]) => f.run({ op: 'correct', context_id: f.context_id, token: draft.token, replacements });
    await expect(correct([[expected]])).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(correct([[corrected], [corrected]])).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(correct([[]])).resolves.toMatchObject({ changes: [{ line: 2, before: [expected], after: [] }] });
    await expect(correct([[corrected]])).rejects.toMatchObject({ code: 'conflict' });
  });

  it('saves added, removed and rewritten lines in several places, takes a correction to one, and Undo restores the exact bytes', async () => {
    const text = '# Plan\r\n\r\n- one\r\n- two\r\n- three\r\n\r\nNotes\r\nold note\r\nlast line';
    const f = setup(expected, 'Calendar', text, [
      { old: '- two\r\n', new: '' }, { old: '# Plan', new: '# Plan B' }, { old: 'old note', new: 'new note\nsecond note' },
    ]);
    const { context_id } = f;
    const draft = await f.prepare();
    expect(draft.changes).toEqual([
      { line: 1, before: ['# Plan'], after: ['# Plan B'] }, { line: 4, before: ['- two'], after: [] },
      { line: 8, before: ['old note'], after: ['new note', 'second note'] },
    ]);
    const fix = await f.run({ op: 'correct', context_id, token: draft.token, replacements: [['# Plan C', ''], [], ['new note', 'second note']] });
    if (fix.kind !== 'draft') throw new Error('missing draft');
    const saved = await f.run({ op: 'approve', context_id, token: fix.token, request_id: randomUUID() });
    if (saved.kind !== 'saved') throw new Error('missing receipt');
    expect(saved.text).toBe('# Plan C\r\n\r\n\r\n- one\r\n- three\r\n\r\nNotes\r\nnew note\r\nsecond note\r\nlast line');
    expect(await f.run({ op: 'undo', context_id, token: saved.token, request_id: randomUUID() })).toMatchObject({ kind: 'restored', text });
  });

  it('reviews a file far past 16 KiB, and stops before any model call for one too large to show', async () => {
    const body = Array.from({ length: 4_000 }, (_, at) => `- item ${at}`).join('\n');
    const f = setup(expected, 'Calendar', body + '\n' + expected + '\n');
    expect(Buffer.byteLength(body)).toBeGreaterThan(40_000);
    const draft = await f.prepare();
    expect(draft.changes).toEqual([{ line: 4_001, before: [expected], after: [replacement] }]);
    const huge = setup(expected, 'Calendar', 'x'.repeat(1_500_000) + '\n' + expected + '\n');
    await expect(huge.run({ op: 'prepare', context_id: huge.context_id, document_id: huge.document_id })).resolves.toMatchObject({ kind: 'stopped' });
    expect(huge.generate).not.toHaveBeenCalled();
  });

  it('rejects a correction that would change the document type and keeps the editable draft', async () => {
    const f = setup('# Calendar');
    const draft = await f.prepare();
    await expect(f.run({ op: 'correct', context_id: f.context_id, token: draft.token, replacements: [['%PDF-notation']] }))
      .rejects.toMatchObject({ code: 'invalid_request' });
    expect(await f.run({ op: 'open', context_id: f.context_id })).toEqual(draft);
  });

  it('keeps a filed private receipt readable but refuses to undo into a different project scope', async () => {
    const f = setup();
    const draft = await f.prepare();
    const save = { op: 'approve' as const, context_id: f.context_id, token: draft.token, request_id: randomUUID() };
    const saved = await f.run(save);
    if (saved.kind !== 'saved') throw new Error('missing receipt');
    expect(saved.can_undo).toBe(true);
    seedProject(f.db(), PROJECT_ALPHA, OWNER);
    seedProjectMember(f.db(), PROJECT_ALPHA, OWNER, 'lead');
    const docs = createPersonDocumentApplicationV1({
      repository: new SqlitePersonDocumentRepositoryV1(f.db()), authenticate: () => authorization(),
    });
    const file = (document_id: string) => docs.associate(access_token, {
      schema_version: 1, kind: 'echo-person-document-associate-v1', request_id: randomUUID(), document_id, project_id: PROJECT_ALPHA,
    });
    expect(() => file(f.document_id)).toThrow(expect.objectContaining({ code: 'not_found' }));
    file(saved.document.document_id);
    expect(await f.run(save)).toEqual({ ...saved, can_undo: false });
    await expect(f.run({ op: 'undo', context_id: f.context_id, token: saved.token, request_id: randomUUID() })).rejects.toMatchObject({ code: 'conflict' });
  });

  it('rejects another draft even when Undo made the original bytes current again', async () => {
    const f = setup();
    const other = f.uploadNote();
    const left = await f.prepare(), right = await f.prepare(other);
    const saved = await f.run({ op: 'approve', context_id: f.context_id, token: left.token, request_id: randomUUID() });
    if (saved.kind !== 'saved') throw new Error('missing receipt');
    await f.run({ op: 'undo', context_id: f.context_id, token: saved.token, request_id: randomUUID() });
    await expect(f.run({ op: 'approve', context_id: other, token: right.token, request_id: randomUUID() })).rejects.toMatchObject({ code: 'conflict' });
    expect(await f.run({ op: 'open', context_id: other })).toMatchObject({ kind: 'stopped' });
    expect(await f.run({ op: 'open', context_id: other })).toEqual({ kind: 'choose', documents: [] });
  });

  it('closes a finished review so the same note can prepare another change', async () => {
    const f = setup();
    const { context_id } = f;
    const draft = await f.prepare();
    const saved = await f.run({ op: 'approve', context_id, token: draft.token, request_id: randomUUID() });
    if (saved.kind !== 'saved') throw new Error('missing receipt');
    const restored = await f.run({ op: 'undo', context_id, token: saved.token, request_id: randomUUID() });
    if (restored.kind !== 'restored') throw new Error('missing receipt');
    finishReading(new SqlitePersonDocumentRepositoryV1(f.db()));
    const again = { op: 'prepare' as const, context_id, document_id: restored.document.document_id };
    await expect(f.run(again)).rejects.toMatchObject({ code: 'conflict' });
    await expect(f.run({ op: 'discard', context_id, token: saved.token })).rejects.toMatchObject({ code: 'conflict' });
    expect(await f.run({ op: 'discard', context_id, token: restored.token }))
      .toMatchObject({ kind: 'choose', documents: [{ document_id: restored.document.document_id, version: 3 }] });
    expect(await f.run(again)).toMatchObject({ kind: 'draft', document: { version: 3 }, changes: [{ line: 2, before: [expected], after: [replacement] }] });
  });

  it('ends Undo for a saved change once its review is closed, and keeps the saved file', async () => {
    const f = setup();
    const { context_id } = f;
    const draft = await f.prepare();
    const saved = await f.run({ op: 'approve', context_id, token: draft.token, request_id: randomUUID() });
    if (saved.kind !== 'saved') throw new Error('missing receipt');
    expect(await f.run({ op: 'discard', context_id, token: saved.token })).toMatchObject({ kind: 'choose' });
    expect(await f.run({ op: 'open', context_id })).toMatchObject({ kind: 'choose' });
    await expect(f.run({ op: 'undo', context_id, token: saved.token, request_id: randomUUID() })).rejects.toMatchObject({ code: 'conflict' });
    await expect(f.run({ op: 'correct', context_id, token: saved.token, replacements: [[corrected]] })).rejects.toMatchObject({ code: 'conflict' });
    expect(f.db().prepare('SELECT count(*) FROM authority_person_documents_v1').pluck().get()).toBe(2);
  });

  it('never sends an unreadable note or an absent document to a model', async () => {
    const f = setup();
    const request = { op: 'prepare' as const, context_id: f.context_id, document_id: f.document_id };
    await expect(f.run(request, 'B'.repeat(43))).rejects.toMatchObject({ code: 'not_found' });
    await expect(f.run({ ...request, context_id: f.uploadNote('team') })).rejects.toMatchObject({ code: 'not_found' });
    await expect(f.run({ ...request, document_id: 'doc_' + 'f'.repeat(64) })).rejects.toMatchObject({ code: 'not_found' });
    expect(f.generate).not.toHaveBeenCalled();
  });

  it('serves the private route only when enabled, and discard never writes the file', async () => {
    const f = setup();
    async function bind(enabled: boolean) {
      const server = createOrganizationAuthorityHttpServer(authorityHttpServerOptions(enabled ? { person_document_reviews: f.service() } : {}));
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      close.push(() => { server.closeAllConnections(); server.close(); });
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('No local port');
      return (request: object) => fetch('http://127.0.0.1:' + address.port + PERSON_DOCUMENT_REVIEWS_PATH_V1, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + access_token },
        body: JSON.stringify({ context_id: f.context_id, ...request }),
      });
    }
    const off = await bind(false);
    expect((await off({ op: 'open' })).status).toBe(404);
    const call = await bind(true);
    expect((await call({ op: 'approve', replacement: 'unreviewed' })).status).toBe(400);
    const prepared = await call({ op: 'prepare', document_id: f.document_id });
    expect(prepared.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    const reply = parseDocumentReviewKeptAliveReplyV1(await prepared.text());
    expect(reply.status).toBe(200);
    const draft = validateDocumentReviewResultV1(reply.body);
    if (draft.kind !== 'draft') throw new Error('missing draft');
    const refused = await call({ op: 'prepare', document_id: f.document_id });
    expect([refused.status, refused.headers.get('content-type')]).toEqual([409, 'application/json; charset=utf-8']);
    expect(await (await call({ op: 'discard', token: draft.token })).json()).toMatchObject({ kind: 'choose', documents: [{ version: 1 }] });
    f.generate.mockImplementationOnce(async () => {
      f.db().prepare('INSERT INTO authority_document_reviews_v1 (organization_id,membership_id,context_id,token,body_json) VALUES (?,?,?,?,?)')
        .run(OWNER.organization_id, OWNER.membership_id, f.context_id, draft.token, JSON.stringify(draft));
      return { parts: [], actions: [{ tool: 'finish', args: {} }] };
    });
    const late = await call({ op: 'prepare', document_id: f.document_id });
    expect(late.status).toBe(200);
    expect(parseDocumentReviewKeptAliveReplyV1(await late.text())).toEqual({ status: 409, body: { error: { code: 'conflict', message: 'request failed' } } });
    f.db().prepare('DELETE FROM authority_document_reviews_v1').run();
    expect((await call({ op: 'approve', token: draft.token, request_id: randomUUID() })).status).toBe(409);
    expect(f.db().prepare('SELECT count(*) FROM authority_person_documents_v1').pluck().get()).toBe(1);
  });
});
