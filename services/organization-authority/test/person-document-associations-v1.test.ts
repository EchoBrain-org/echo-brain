import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { canonicalSha256, sha256Digest } from '@echo-brain/federation-protocol';
import type { PersonDocumentAssociateV1, PersonDocumentDissociateV1, PersonDocumentSearchV2, PersonDocumentUploadMetadataV2, ProjectIdV1 } from '@echo-brain/organization-api';
import { SqlitePersonDocumentRepositoryV1 } from '../src/adapters/persistence/sqlite/document-v1.js';
import { createPersonDocumentApplicationV1 } from '../src/application/document-v1.js';
import { SqliteProjectContextRepositoryV1 } from '../src/adapters/persistence/sqlite/project-context-v1.js';
import { createProjectContextApplicationV1 } from '../src/application/project-context-application-v1.js';
import { serveAuthority } from './fixtures/authority-http-server.js';
import { OWNER, MEMBER, RETURNED_MEMBER, PROJECT_ALPHA, PROJECT_BETA, PROJECT_CONTEXT_NOW, addMembership, authorization, insertStoredDocumentV1, projectContextDatabase, revokeMembership, seedProject, seedProjectMember } from './fixtures/project-context-sqlite.js';

const databases: Database.Database[] = [];
const directories: string[] = [];
afterEach(() => {
  databases.splice(0).forEach(db => db.close());
  directories.splice(0).forEach(directory => rmSync(directory, { recursive: true, force: true }));
});
function setup(path?: string, now = () => PROJECT_CONTEXT_NOW) {
  const db = projectContextDatabase(path); databases.push(db);
  for (const project of [PROJECT_ALPHA, PROJECT_BETA]) {
    seedProject(db, project, OWNER);
    seedProjectMember(db, project, OWNER, 'lead');
  }
  seedProjectMember(db, PROJECT_ALPHA, MEMBER, 'member');
  const repository = new SqlitePersonDocumentRepositoryV1(db, now);
  const app = createPersonDocumentApplicationV1({ repository, authenticate: token => authorization(token === 'member' ? MEMBER : token === 'returned' ? RETURNED_MEMBER : OWNER) });
  const bytes = Buffer.from('immutable SCOUT requirements');
  const upload = (token = 'owner', changes: Partial<PersonDocumentUploadMetadataV2> = {}) => app.uploadV2(token, {
    schema_version: 2, kind: 'echo-person-document-upload-v2', request_id: randomUUID(), filename: 'SCOUT.md', title: 'SCOUT',
    content_length: bytes.length, sha256: sha256Digest(bytes), audience: { kind: 'team' }, association_project_ids: [], ...changes,
  }, bytes);
  return { db, repository, app, bytes, upload };
}
function associate(document_id: `doc_${string}`, project_id: typeof PROJECT_ALPHA | typeof PROJECT_BETA = PROJECT_ALPHA): PersonDocumentAssociateV1 {
  return { schema_version: 1, kind: 'echo-person-document-associate-v1', request_id: randomUUID(), document_id, project_id };
}
function dissociate(request: PersonDocumentAssociateV1): PersonDocumentDissociateV1 {
  return { ...request, kind: 'echo-person-document-dissociate-v1', request_id: randomUUID() };
}
function search(project_id: ProjectIdV1): PersonDocumentSearchV2 {
  return { schema_version: 2, kind: 'echo-person-document-search-v2', project_id, query: '', limit: 20, cursor: null };
}

describe('document project associations', () => {
  it('lets no other connection write between the access checks and the first write of an upload or a link', () => {
    const directory = mkdtempSync(join(tmpdir(), 'echo-document-lock-')); directories.push(directory);
    const path = join(directory, 'authority.sqlite');
    const peerWrites: string[] = [];
    const tryPeerWrite = () => {
      try { peer.exec('BEGIN IMMEDIATE; ROLLBACK'); peerWrites.push('allowed'); }
      catch (error) { peerWrites.push((error as { code: string }).code); }
    };
    // Each store reads the clock after its access checks and before its first write.
    const { app, upload } = setup(path, () => { tryPeerWrite(); return PROJECT_CONTEXT_NOW; });
    const peer = new Database(path, { timeout: 0 }); databases.push(peer);
    const saved = upload();
    expect(peerWrites.splice(0)[0]).toBe('SQLITE_BUSY');
    app.associate('owner', associate(saved.document_id));
    expect(peerWrites.splice(0)[0]).toBe('SQLITE_BUSY');
    tryPeerWrite();
    expect(peerWrites).toEqual(['allowed']);
  });
  it('refuses an upload or a link inside a transaction its caller already holds', () => {
    const { db, app, upload } = setup(); const saved = upload();
    db.transaction(() => {
      expect(() => upload()).toThrow('not reentrant');
      expect(() => app.associate('owner', associate(saved.document_id))).toThrow('not reentrant');
    })();
  });
  it('keeps independent modern project links, immutable audience and exact replay while removing only the requested link', () => {
    const { app, db, bytes } = setup();
    const input = { schema_version: 2 as const, kind: 'echo-person-document-upload-v2' as const, request_id: randomUUID(),
      filename: 'SCOUT.md', title: 'SCOUT', content_length: bytes.length, sha256: sha256Digest(bytes),
      audience: { kind: 'projects' as const, project_ids: [PROJECT_ALPHA, PROJECT_BETA] }, association_project_ids: [PROJECT_ALPHA, PROJECT_BETA] };
    const saved = app.uploadV2('owner', input, bytes);
    const initial = db.prepare('SELECT receipt_json FROM authority_person_document_receipts_v1 WHERE request_id=?').get(saved.request_id);
    const removal = dissociate(associate(saved.document_id));
    expect(app.dissociate('owner', removal).state).toBe('applied');
    expect(db.prepare('SELECT project_id FROM authority_person_document_associations_v1 WHERE document_id=?').all(saved.document_id)).toEqual([{ project_id: PROJECT_BETA }]);
    expect(app.readV2('member', saved.document_id).audience).toEqual({ kind: 'project', project_id: PROJECT_ALPHA });
    expect(app.readV2('owner', saved.document_id).audience).toEqual(input.audience);
    expect(app.readV2('member', saved.document_id).association_project_ids).toEqual([]);
    expect(() => app.readV2('member', saved.document_id, { project_id: PROJECT_ALPHA })).toThrow(expect.objectContaining({ code: 'not_found' }));
    const addition = associate(saved.document_id);
    app.associate('owner', addition);
    expect(app.dissociate('owner', removal).state).toBe('applied'); // Old receipt must not delete a newer association.
    expect(db.prepare('SELECT project_id FROM authority_person_document_associations_v1 WHERE document_id=? ORDER BY project_id').all(saved.document_id)).toEqual([{ project_id: PROJECT_ALPHA }, { project_id: PROJECT_BETA }]);
    expect(app.readV2('member', saved.document_id, { project_id: PROJECT_ALPHA }).document_id).toBe(saved.document_id);
    expect(db.prepare('SELECT receipt_json FROM authority_person_document_receipts_v1 WHERE request_id=?').get(saved.request_id)).toEqual(initial);
    expect(app.uploadV2('owner', input, bytes)).toEqual(saved);
  });
  it('allows the modern uploader to add a second private project link without widening audience', () => {
    const { app, db, bytes } = setup();
    const saved = app.uploadV2('owner', { schema_version: 2, kind: 'echo-person-document-upload-v2', request_id: randomUUID(),
      filename: 'private.md', title: 'Private', content_length: bytes.length, sha256: sha256Digest(bytes),
      audience: { kind: 'only_me' }, association_project_ids: [PROJECT_ALPHA] }, bytes);
    app.associate('owner', associate(saved.document_id, PROJECT_BETA));
    expect(db.prepare('SELECT count(*) n FROM authority_person_document_associations_v1 WHERE document_id=?').get(saved.document_id)).toEqual({ n: 2 });
    expect(() => app.readV2('member', saved.document_id)).toThrow(expect.objectContaining({ code: 'not_found' }));
    expect(() => app.dissociate('member', dissociate(associate(saved.document_id)))).toThrow(expect.objectContaining({ code: 'not_found' }));
  });

  it('exposes bounded HTTP association commands with response identity checks and no audience mutation', async () => {
    const { app, upload } = setup(); const saved = upload();
    const origin = await serveAuthority({ person_documents: app });
    const request = associate(saved.document_id);
    const send = (body: unknown, action = 'associate', documentId = saved.document_id, token = 'owner') => fetch(`${origin}/v2/person/documents/${documentId}/${action}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });
    const attached = await send(request); expect(attached.status).toBe(200); expect(await attached.json()).toMatchObject({ document_id: saved.document_id, operation: 'associate', request_id: request.request_id, state: 'applied' });
    for (const response of [await send({ ...request, audience: { kind: 'project', project_id: PROJECT_ALPHA } }), await send(request, 'dissociate'), await send(request, 'associate', `doc_${'a'.repeat(64)}`), await send(JSON.stringify(request).replace('"schema_version":1', '"schema_version":1,"schema_version":1')), await send('x'.repeat(4097))]) {
      expect(response.status).toBe(400); expect(await response.json()).toMatchObject({ error: { code: 'invalid_request' } });
    }
    expect((await send(dissociate(request), 'dissociate', saved.document_id, 'member')).status).toBe(404);
    const removed = await send(dissociate(request), 'dissociate'); expect(removed.status).toBe(200); expect(await removed.json()).toMatchObject({ operation: 'dissociate', state: 'applied' });
    expect(app.readV2('member', saved.document_id)).toMatchObject({ association_project_ids: [], audience: { kind: 'team' } });
    const validAssociate = app.associate;
    app.associate = (token, input) => ({ ...validAssociate(token, input), project_id: PROJECT_BETA });
    const next = associate(saved.document_id); const mismatch = await send(next);
    expect(mismatch.status).toBe(502); expect(await mismatch.json()).toMatchObject({ error: { code: 'invalid_output' } });
    app.associate = validAssociate;
    expect((await send(next)).status).toBe(200);
  });
  it('associates and dissociates the single project link of a stored V1 original without changing its audience or initial receipt', () => {
    // The retired V1 upload (ADR-0048) stored at most one project link; V2 reads release it as the association set.
    const { app, db, bytes } = setup(); const saved = insertStoredDocumentV1(db, OWNER, { filename: 'SCOUT.md', title: 'SCOUT', audience: { kind: 'team' }, project_id: null }, bytes); const request = associate(saved.document_id);
    const initialReceipt = db.prepare('SELECT receipt_json FROM authority_person_document_receipts_v1 WHERE request_id=?').get(saved.request_id);
    const receipt = app.associate('owner', request);
    expect(receipt).toEqual({ schema_version: 1, kind: 'echo-person-document-association-receipt-v1', request_id: request.request_id, document_id: saved.document_id, project_id: PROJECT_ALPHA, operation: 'associate', received_at: PROJECT_CONTEXT_NOW, state: 'applied' });
    expect(app.associate('owner', request)).toEqual(receipt);
    expect(app.readV2('member', saved.document_id)).toMatchObject({ association_project_ids: [PROJECT_ALPHA], audience: { kind: 'team' } });
    expect(app.searchV2('member', search(PROJECT_ALPHA)).documents.map(x => x.document_id)).toEqual([saved.document_id]);
    expect(() => app.associate('owner', associate(saved.document_id, PROJECT_BETA))).toThrow(expect.objectContaining({ code: 'conflict' }));
    const removed = app.dissociate('owner', dissociate(request)); expect(removed.operation).toBe('dissociate');
    expect(app.searchV2('member', search(PROJECT_ALPHA)).documents).toEqual([]);
    expect(app.readV2('member', saved.document_id)).toMatchObject({ association_project_ids: [], audience: { kind: 'team' } });
    expect(app.originalV2('member', saved.document_id).bytes).toEqual(bytes);
    app.associate('owner', associate(saved.document_id, PROJECT_BETA));
    expect(app.readV2('owner', saved.document_id).association_project_ids).toEqual([PROJECT_BETA]);
    expect(db.prepare('SELECT receipt_json FROM authority_person_document_receipts_v1 WHERE request_id=?').get(saved.request_id)).toEqual(initialReceipt);
    expect(db.prepare('SELECT project_id,audience_kind FROM authority_person_documents_v1 WHERE document_id=?').get(saved.document_id)).toEqual({ project_id: null, audience_kind: 'team' });
  });
  it('keeps associated private content private and checks uploader, current grants and readable audience', () => {
    const { app, upload } = setup(); const privateDoc = upload('owner', { audience: { kind: 'only_me' } });
    app.associate('owner', associate(privateDoc.document_id));
    expect(app.searchV2('member', search(PROJECT_ALPHA)).documents).toEqual([]);
    expect(() => app.dissociate('member', dissociate(associate(privateDoc.document_id)))).toThrow(expect.objectContaining({ code: 'not_found' }));
    const memberPrivate = upload('member', { audience: { kind: 'only_me' } });
    app.associate('member', associate(memberPrivate.document_id));
    expect(() => app.readV2('owner', memberPrivate.document_id)).toThrow(expect.objectContaining({ code: 'not_found' }));
    expect(() => app.dissociate('owner', dissociate(associate(memberPrivate.document_id)))).toThrow(expect.objectContaining({ code: 'not_found' }));
    const team = upload();
    expect(() => app.associate('member', associate(team.document_id))).toThrow(expect.objectContaining({ code: 'not_found' }));
    const owned = upload('member');
    expect(() => app.associate('member', associate(owned.document_id, PROJECT_BETA))).toThrow(expect.objectContaining({ code: 'not_found' }));
    app.associate('member', associate(owned.document_id));
    expect(app.dissociate('owner', dissociate(associate(owned.document_id))).state).toBe('applied');
  });
  it('lets an uploader unlink a team document after leaving the associated project', () => {
    const { app, db, upload } = setup(); const saved = upload('member'); const attached = associate(saved.document_id);
    app.associate('member', attached);
    db.prepare(`UPDATE authority_project_memberships_v1 SET status='revoked',revoked_at=? WHERE membership_id=? AND project_id=?`).run(PROJECT_CONTEXT_NOW, MEMBER.membership_id, PROJECT_ALPHA);
    expect(app.dissociate('member', dissociate(attached))).toMatchObject({ operation: 'dissociate', state: 'applied' });
    expect(app.searchV2('owner', search(PROJECT_ALPHA)).documents).toEqual([]);
  });
  it('replays only the same actor tenure minimal receipt after project removal, never a changed command', () => {
    const { app, db, upload } = setup(); const saved = upload('member', { audience: { kind: 'project', project_id: PROJECT_ALPHA } }); const request = associate(saved.document_id);
    const receipt = app.associate('member', request);
    db.prepare(`UPDATE authority_project_memberships_v1 SET status='revoked',revoked_at=? WHERE membership_id=? AND project_id=?`).run(PROJECT_CONTEXT_NOW, MEMBER.membership_id, PROJECT_ALPHA);
    expect(app.associate('member', request)).toEqual(receipt);
    expect(() => app.associate('member', { ...request, project_id: PROJECT_BETA })).toThrow(expect.objectContaining({ code: 'conflict' }));
    expect(() => app.dissociate('member', { ...request, kind: 'echo-person-document-dissociate-v1' })).toThrow(expect.objectContaining({ code: 'conflict' }));
    expect(() => app.readV2('member', saved.document_id)).toThrow(expect.objectContaining({ code: 'not_found' }));
    revokeMembership(db, MEMBER); addMembership(db, RETURNED_MEMBER, 'Returned', 'member@example.test'); seedProjectMember(db, PROJECT_ALPHA, RETURNED_MEMBER, 'member');
    expect(() => app.associate('member', request)).toThrow(expect.objectContaining({ code: 'unauthorized' }));
    expect(() => app.associate('returned', request)).toThrow(expect.objectContaining({ code: 'not_found' }));
  });
  it('rolls back association and receipt if authentication changes before commit', () => {
    const { repository, db, upload } = setup(); const saved = upload();
    expect(() => repository.associate(authorization(OWNER), associate(saved.document_id), () => authorization(OWNER, { session_state_sha256: canonicalSha256('changed') }))).toThrow(expect.objectContaining({ code: 'stale_access_state' }));
    expect(db.prepare('SELECT count(*) n FROM authority_person_document_associations_v1').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT count(*) n FROM authority_person_document_association_receipts_v1').get()).toEqual({ n: 0 });
    expect(() => repository.associate(authorization(OWNER), associate(saved.document_id), () => {
      db.prepare(`UPDATE authority_project_memberships_v1 SET role='member' WHERE membership_id=? AND project_id=? AND status='active'`).run(OWNER.membership_id, PROJECT_ALPHA);
      return authorization(OWNER);
    })).toThrow(expect.objectContaining({ code: 'stale_access_state' }));
    expect(db.prepare('SELECT count(*) n FROM authority_person_document_associations_v1').get()).toEqual({ n: 0 });
    expect(db.prepare(`SELECT role FROM authority_project_memberships_v1 WHERE membership_id=? AND project_id=? AND status='active'`).get(OWNER.membership_id, PROJECT_ALPHA)).toEqual({ role: 'lead' });
    expect(() => repository.associate(authorization(OWNER), associate(saved.document_id), () => {
      db.prepare('INSERT INTO authority_person_document_associations_v1 VALUES (?,?,?,?)').run(saved.document_id, PROJECT_BETA, OWNER.organization_id, PROJECT_CONTEXT_NOW);
      return authorization(OWNER);
    })).toThrow(expect.objectContaining({ code: 'stale_access_state' }));
    expect(db.prepare('SELECT count(*) n FROM authority_person_document_associations_v1').get()).toEqual({ n: 0 });
    db.exec(`CREATE TRIGGER fail_document_association_receipt BEFORE INSERT ON authority_person_document_association_receipts_v1 BEGIN SELECT RAISE(ABORT,'receipt write failed'); END;`);
    expect(() => repository.associate(authorization(OWNER), associate(saved.document_id), () => authorization(OWNER))).toThrow('receipt write failed');
    expect(db.prepare('SELECT count(*) n FROM authority_person_document_associations_v1').get()).toEqual({ n: 0 });
  });
  it('shares request identities with document uploads and project commands in both directions', () => {
    const { app, db, upload } = setup(); const saved = upload();
    const projects = createProjectContextApplicationV1({ authenticate: () => authorization(OWNER), repository: new SqliteProjectContextRepositoryV1(db, () => PROJECT_CONTEXT_NOW) });
    const create = (request_id: string) => projects.createProject('owner', { schema_version: 1, kind: 'echo-project-create-v1', request_id, name: 'Shared namespace' });
    expect(() => app.associate('owner', { ...associate(saved.document_id), request_id: saved.request_id })).toThrow(expect.objectContaining({ code: 'conflict' }));
    const projectRequest = randomUUID(); create(projectRequest); expect(() => app.associate('owner', { ...associate(saved.document_id), request_id: projectRequest })).toThrow(expect.objectContaining({ code: 'conflict' }));
    const request = associate(saved.document_id); app.associate('owner', request);
    expect(() => create(request.request_id)).toThrow(expect.objectContaining({ code: 'conflict' }));
    expect(() => upload('owner', { request_id: request.request_id })).toThrow(expect.objectContaining({ code: 'conflict' }));
  });
});
