import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { sha256Digest } from '@echo-brain/federation-protocol';
import type { PersonDocumentUploadMetadataV2 } from '@echo-brain/organization-api';
import { SqlitePersonDocumentRepositoryV1 } from '../src/adapters/persistence/sqlite/document-v1.js';
import { SqlitePersonOriginalContextRetrievalV1 } from '../src/adapters/persistence/sqlite/person-original-context-retrieval-v1.js';
import { SqlitePersonOriginalItemsV1 } from '../src/adapters/persistence/sqlite/person-original-items-v1.js';
import { createPersonDocumentApplicationV1 } from '../src/application/document-v1.js';
import {
  MEMBER, OWNER, PROJECT_ALPHA, PROJECT_CONTEXT_NOW, authorization, projectContextDatabase,
  revokeMembership, seedProject, seedProjectMember,
} from './fixtures/project-context-sqlite.js';

const databases: Database.Database[] = [];
const contextId = 'ctx_' + 'a'.repeat(64);
const onlyMe = { kind: 'only_me' } as const;
const globalScope = { kind: 'global' } as const;

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

function setup() {
  const database = projectContextDatabase();
  databases.push(database);
  seedProject(database, PROJECT_ALPHA, OWNER);
  seedProjectMember(database, PROJECT_ALPHA, OWNER, 'lead');
  const owner = () => authorization(OWNER);
  const member = () => authorization(MEMBER);
  const sessions = { authenticateAccess: ({ access_token }: { access_token: string }) => access_token === 'other' ? member() : owner() };
  let time = Date.parse(PROJECT_CONTEXT_NOW);
  const repository = new SqlitePersonDocumentRepositoryV1(database, () => new Date(time++).toISOString());
  const app = createPersonDocumentApplicationV1({ repository, authenticate: token => token === 'owner' ? owner() : member() });
  const items = new SqlitePersonOriginalItemsV1(database, sessions, OWNER.organization_id);
  const retrieval = new SqlitePersonOriginalContextRetrievalV1(database, sessions, OWNER.organization_id);

  const upload = (text: string, changes: Partial<PersonDocumentUploadMetadataV2> = {}) => {
    const bytes = Buffer.from(text);
    return app.uploadV2('owner', {
      schema_version: 2, kind: 'echo-person-document-upload-v2', request_id: randomUUID(),
      filename: 'schedule.md', title: 'Schedule', audience: onlyMe, association_project_ids: [],
      content_length: bytes.length, sha256: sha256Digest(bytes), ...changes,
    }, bytes);
  };
  const extract = (documentId: string, status: 'ready' | 'malformed' = 'ready') => {
    const claim = repository.claimExtraction();
    if (!claim || claim.document_id !== documentId) throw new Error('Expected extraction claim for the document');
    expect(repository.completeExtraction(claim, {
      status, sourceSha256: claim.source_sha256, extractorVersion: 'history-test-v1', message: null,
      chunks: status === 'ready' ? [{ anchor_kind: 'paragraph', anchor_start: 1, text: Buffer.from(claim.bytes).toString('utf8').slice(0, 1_000) }] : [],
    })).toBe(true);
  };
  const append = (document_id: string, base: string, text: string, request_id: string = randomUUID(), reauthenticate = owner) =>
    database.transaction(() => repository.appendReviewVersion(owner(), {
      document_id, sha256: sha256Digest(base), request_id, bytes: Buffer.from(text),
    }, reauthenticate)).immediate();
  const search = (query = '') => app.searchV2('owner', {
    schema_version: 2, kind: 'echo-person-document-search-v2', query, limit: 20, cursor: null, project_id: null,
  }).documents;
  const list = () => items.collect({ access_token: 'owner', scope: onlyMe, limit: 20, documents: { after: null } });
  const ask = (query?: string) => retrieval.deskSearch({ access_token: 'owner', scope: globalScope, ...(query === undefined ? {} : { query }) });
  return { database, owner, member, repository, app, items, retrieval, upload, extract, append, search, list, ask };
}

describe('Private Markdown document history', () => {
  it('offers only ready current private Markdown owned by the exact member and without associations', () => {
    const f = setup();
    const eligible = f.upload('Wednesday');
    expect(f.repository.reviewTargets(f.owner(), contextId).documents).toEqual([]);
    expect(() => f.append(eligible.document_id, 'Wednesday', 'Thursday')).toThrow(expect.objectContaining({ code: 'conflict' }));
    f.extract(eligible.document_id);
    const unsuitable = [
      f.upload('shared', { audience: { kind: 'team' } }),
      f.upload('associated', { association_project_ids: [PROJECT_ALPHA] }),
      f.upload('plain', { filename: 'schedule.txt' }),
    ];
    for (const doc of unsuitable) {
      f.extract(doc.document_id);
      expect(() => f.repository.reviewVersion(f.owner(), doc.document_id)).toThrow(expect.objectContaining({ code: 'not_found' }));
    }
    const long = f.upload('x'.repeat(200_000));
    f.extract(long.document_id);
    expect(f.repository.reviewVersion(f.owner(), long.document_id)).toEqual({ version: 1, current: true });
    expect(f.repository.reviewTargets(f.member(), contextId).documents).toEqual([]);
    expect(() => f.repository.reviewOriginal(f.member(), eligible.document_id)).toThrow(expect.objectContaining({ code: 'not_found' }));
    expect(f.repository.reviewTargets(f.owner(), contextId).documents).toEqual([long, eligible].map(({ document_id }) => ({
      document_id, filename: 'schedule.md', title: 'Schedule', version: 1,
    })));
    expect(f.database.prepare('SELECT count(*) FROM authority_person_document_versions_v1').pluck().get()).toBe(0);
  });

  it('keeps exact bytes yet hides the superseded version from search, original items and new research, while an earlier answer still reads what it cited', () => {
    const f = setup();
    const original = f.upload('Wednesday\r\nTraining stays Monday.\r\n');
    f.extract(original.document_id);
    const listed = f.list();
    const listRelease = f.items.commit({ access_token: 'owner', handle: listed.handle, documents: 1, notes: 0 });
    const deskRelease = f.ask('Wednesday');
    const citation = deskRelease.items[0]!.citation;
    const next = f.append(original.document_id, 'Wednesday\r\nTraining stays Monday.\r\n', 'Thursday\r\nTraining stays Monday.\r\n');

    expect(f.app.originalV2('owner', original.document_id).bytes).toEqual(Buffer.from('Wednesday\r\nTraining stays Monday.\r\n'));
    expect(f.repository.reviewOriginal(f.owner(), next)).toMatchObject({
      version: 2, current: true, bytes: Buffer.from('Thursday\r\nTraining stays Monday.\r\n'),
      metadata: { document_id: next, extraction_state: 'extracting' },
    });
    expect(f.repository.reviewVersion(f.owner(), original.document_id)).toEqual({ version: 1, current: false });
    expect(() => f.app.originalV2('other', original.document_id)).toThrow(expect.objectContaining({ code: 'not_found' }));
    expect(f.search().map(row => row.document_id)).toEqual([next]);
    expect(f.search('Wednesday')).toEqual([]);
    expect(f.list().documents.map(row => row.id)).toEqual([next]);
    expect(() => f.items.revalidate({ access_token: 'owner', release: listRelease })).toThrow();
    expect(f.ask('Wednesday').items).toEqual([]);
    expect(f.ask().items).toEqual([]);
    expect(f.retrieval.checkSourceRevisions({ access_token: 'owner', citations: [citation] })).toEqual(['same']);
    expect(f.retrieval.read({ access_token: 'owner', scope: globalScope, citation }).atom.text).toContain('Wednesday');
    expect(f.retrieval.checkSourceRevisions({ access_token: 'other', citations: [citation] })).toEqual(['unreadable']);
    expect(() => f.retrieval.read({ access_token: 'other', scope: globalScope, citation })).toThrow();
    expect(() => f.retrieval.deskOpen({ access_token: 'owner', scope: globalScope, citation })).toThrow();
    expect(() => f.retrieval.revalidate({ access_token: 'owner', release: deskRelease.release })).toThrow();
    expect(() => f.retrieval.revalidateDeskRelease({ access_token: 'owner', release: deskRelease, items_checked: true })).toThrow();
    expect(f.repository.reviewTargets(f.owner(), contextId).documents).toEqual([]);

    f.extract(next, 'malformed');
    expect(f.search().map(row => row.extraction_state)).toEqual(['malformed']);
    expect(f.ask().items).toEqual([]);
    expect(f.repository.reviewTargets(f.owner(), contextId).documents).toEqual([]);
  });

  it('restores identical bytes as a new version without merging uploads that share a filename and contents', () => {
    const f = setup();
    const initialText = 'Wednesday';
    const original = f.upload(initialText);
    f.extract(original.document_id);
    const duplicate = f.upload(initialText);
    f.extract(duplicate.document_id);
    const oldCitation = f.ask(initialText).items.find(item => item.citation.document_id === original.document_id)!.citation;
    const next = f.append(original.document_id, initialText, 'Thursday');
    const restored = f.append(next, 'Thursday', initialText);
    f.extract(next);
    f.extract(restored);

    expect(new Set([original.document_id, duplicate.document_id, next, restored]).size).toBe(4);
    expect(f.repository.reviewVersion(f.owner(), restored)).toEqual({ version: 3, current: true });
    expect(f.repository.reviewVersion(f.owner(), next)).toEqual({ version: 2, current: false });
    expect(f.repository.reviewVersion(f.owner(), duplicate.document_id)).toEqual({ version: 1, current: true });
    expect(f.app.originalV2('owner', restored).bytes).toEqual(f.app.originalV2('owner', original.document_id).bytes);
    expect(f.search(initialText).map(row => row.document_id)).toEqual([restored, duplicate.document_id]);
    expect(f.search('Thursday')).toEqual([]);
    expect(f.ask('Thursday').items).toEqual([]);
    expect(f.retrieval.checkSourceRevisions({ access_token: 'owner', citations: [oldCitation] })).toEqual(['same']);
    expect(() => f.append(original.document_id, initialText, 'Friday')).toThrow(expect.objectContaining({ code: 'conflict' }));
    expect(() => f.append(restored, 'not the base', 'Friday')).toThrow(expect.objectContaining({ code: 'conflict' }));
    expect(() => f.database.prepare('DELETE FROM authority_person_document_versions_v1').run()).toThrow('immutable');
    expect(f.database.pragma('foreign_key_check')).toEqual([]);
  });

  it('rolls back custody, history and work when approval cannot commit', () => {
    const f = setup();
    const original = f.upload('Wednesday');
    f.extract(original.document_id);
    const requestId = randomUUID();
    expect(() => f.repository.appendReviewVersion(f.owner(), {
      document_id: original.document_id, request_id: requestId, sha256: sha256Digest('Wednesday'), bytes: Buffer.from('Thursday'),
    }, f.owner)).toThrow('requires a review transaction');

    expect(() => f.append(original.document_id, 'Wednesday', 'Thursday', original.request_id)).toThrow(expect.objectContaining({ code: 'conflict' }));
    expect(() => f.append(original.document_id, 'Wednesday', '%PDF-1.7')).toThrow(expect.objectContaining({ code: 'invalid_request' }));
    expect(() => f.append(original.document_id, 'Wednesday', 'Thursday', requestId, () => {
      f.database.prepare('INSERT INTO authority_person_document_associations_v1 VALUES (?,?,?,?)')
        .run(original.document_id, PROJECT_ALPHA, OWNER.organization_id, PROJECT_CONTEXT_NOW);
      return f.owner();
    })).toThrow(expect.objectContaining({ code: 'stale_access_state' }));

    expect(f.repository.reviewVersion(f.owner(), original.document_id)).toEqual({ version: 1, current: true });
    expect(f.repository.claimExtraction()).toBeUndefined();
    expect(f.database.prepare('SELECT count(*) FROM authority_person_document_receipts_v1').pluck().get()).toBe(1);
    expect(f.database.prepare('SELECT count(*) FROM authority_person_document_versions_v1').pluck().get()).toBe(0);
    const next = f.append(original.document_id, 'Wednesday', 'Thursday', requestId);
    expect(f.repository.reviewVersion(f.owner(), next)).toEqual({ version: 2, current: true });
    revokeMembership(f.database, OWNER);
    expect(() => f.repository.reviewOriginal(f.owner(), next)).toThrow(expect.objectContaining({ code: 'unauthorized' }));
  });
});
