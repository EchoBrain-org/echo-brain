import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { sha256Digest } from '@echo-brain/federation-protocol';
import {
  DOCUMENT_REVIEW_REPLY_MAX_BYTES_V1, applyReviewChangesV1, correctedReviewChangesV1, detectPersonDocumentMediaTypeV1,
  validateDocumentReviewResultV1, type DocumentReviewResultV1, type ReviewChangeV1, type ReviewTargetV1,
} from '@echo-brain/organization-api';
import { AuthorityOperationError } from '@echo-brain/organization-authority-kernel/domain/errors';
import type { PersonAccessAuthorization } from '@echo-brain/organization-authority-kernel/application/ports/person-access-authorization';
import type { PersonOriginalItemsPortV1 } from '../application/ports/person-list-v1.js';
import type { SqlitePersonDocumentRepositoryV1 } from '../adapters/persistence/sqlite/document-v1.js';
import { documentReviewStateV1, type ReviewDraft, type ReviewReceipt } from '../adapters/persistence/sqlite/document-review-state-v1.js';
import type { PersonDocumentReviewsHttpApplicationV1 } from '../presentation/person-document-reviews-http-application.js';
import type { CreatePersonAnswerV3RouteOptions } from './person-answer-v3-route.js';
import { proposeDocumentChangeV1 } from './document-proposal-v1.js';

type Revision = ReturnType<SqlitePersonDocumentRepositoryV1['reviewOriginal']>;
type ReviewInput = Parameters<PersonDocumentReviewsHttpApplicationV1['review']>[0];
interface Options {
  database: Database.Database;
  originalItems: Pick<PersonOriginalItemsPortV1, 'open' | 'revalidate'>;
  documents: Pick<SqlitePersonDocumentRepositoryV1, 'reviewTargets' | 'reviewOriginal' | 'appendReviewVersion'>;
  answerOptions: Parameters<typeof proposeDocumentChangeV1>[0] & {
    sessions: Pick<CreatePersonAnswerV3RouteOptions['sessions'], 'authenticateAccess'>;
  };
  onSaved: () => void;
}

function conflict(): never {
  throw new AuthorityOperationError('conflict', 'Reopen the note to review the current document');
}

function target({ metadata, version }: Revision): ReviewTargetV1 {
  const { document_id, filename, title } = metadata;
  return { document_id, filename, title, version };
}

function content(revision: Revision): string {
  const text = Buffer.from(revision.bytes).toString('utf8');
  if (sha256Digest(Buffer.from(text)) !== revision.metadata.sha256) throw new AuthorityOperationError('invalid_output', 'Cannot verify the exact file');
  return text;
}

/** A draft reply holds the file and, at most, each of its lines once more as a changed line: a file past a third of the reply's bound may not fit it. */
const fitsReply = (text: string) => 3 * Buffer.byteLength(JSON.stringify(text)) <= DOCUMENT_REVIEW_REPLY_MAX_BYTES_V1;

function checkIdentity(actor: PersonAccessAuthorization, current: PersonAccessAuthorization) {
  if (current.organization_id !== actor.organization_id || current.membership_id !== actor.membership_id ||
      current.principal_id !== actor.principal_id || current.session_family_id !== actor.session_family_id) {
    throw new AuthorityOperationError('unauthorized', 'Account changed');
  }
}

export function createPersonDocumentReviewsV1(options: Options): PersonDocumentReviewsHttpApplicationV1 {
  const { database, documents, originalItems, answerOptions } = options;
  async function review({ access_token, request, signal, on_model_start }: ReviewInput): Promise<DocumentReviewResultV1> {
    signal.throwIfAborted();
    const authenticate = () => answerOptions.sessions.authenticateAccess({ access_token });
    const actor = authenticate();
    const note = originalItems.open({ access_token, ref: { kind: 'note', id: request.context_id as `ctx_${string}` } });
    if (note.kind !== 'note' || note.row.visibility !== 'only_me') throw new AuthorityOperationError('not_found', 'Private note unavailable');
    if (note.next_offset != null) return { kind: 'stopped', message: 'Use a shorter note so the entire request can be reviewed.' };
    const note_sha256 = sha256Digest(Buffer.from(note.text));
    const state = documentReviewStateV1(database, actor, request.context_id);
    const reauthorize = () => {
      signal.throwIfAborted();
      checkIdentity(actor, authenticate());
      originalItems.revalidate({ access_token, release: note.release });
    };
    const release = (value: DocumentReviewResultV1) => {
      const result = validateDocumentReviewResultV1(value);
      reauthorize();
      state.audit(request, result);
      return result;
    };
    const choose = (cursor?: string) => release(documents.reviewTargets(actor, request.context_id, cursor));
    const read = (documentId: string) => documents.reviewOriginal(actor, documentId);
    const verify = (receipt: ReviewReceipt) => {
      const saved = read(receipt.document_id);
      if (saved.metadata.sha256 !== receipt.sha256 || receipt.note_sha256 !== note_sha256) conflict();
      return release({ kind: receipt.kind, token: receipt.token, document: target(saved), text: content(saved), current: saved.current,
        can_undo: receipt.kind === 'saved' && saved.current && !saved.filed });
    };
    const preview = (draft: ReviewDraft, original: string, document: ReviewTargetV1) =>
      release({ kind: 'draft', token: draft.token, document, original, changes: draft.changes });
    const propose = (revision: Revision, changes: ReviewChangeV1[]) => {
      const original = content(revision);
      const text = applyReviewChangesV1(original, changes);
      const bytes = Buffer.from(text);
      try {
        if (changes.length === 0 || text.trim() === '' || detectPersonDocumentMediaTypeV1(bytes, revision.metadata.filename) !== 'text/markdown') throw new Error();
      } catch {
        throw new AuthorityOperationError('invalid_request', 'The change must leave a different, valid Markdown file');
      }
      const draft: ReviewDraft = {
        kind: 'draft', token: randomUUID(), note_sha256, changes, result_sha256: sha256Digest(bytes),
        document_id: revision.metadata.document_id, sha256: revision.metadata.sha256,
      };
      const result = preview(draft, original, target(revision));
      state.put(draft);
      return result;
    };

    if (request.op === 'prepare') {
      const base = read(request.document_id);
      if (base.filed) throw new AuthorityOperationError('not_found', 'Select an unfiled private document');
      if (state.latest() || !base.current || base.metadata.extraction_state !== 'ready') conflict();
      const recheck = () => {
        reauthorize();
        const now = read(request.document_id);
        if (state.latest() || now.filed || !now.current || now.metadata.sha256 !== base.metadata.sha256) conflict();
      };
      const text = content(base);
      if (!fitsReply(text)) return release({ kind: 'stopped', message: 'This file is too large for Echo to show its review.' });
      on_model_start?.();
      const edit = await proposeDocumentChangeV1(answerOptions, {
        actor, context_id: request.context_id, note: note.text, document_id: request.document_id,
        filename: base.metadata.filename, text, recheck, signal,
      });
      return database.transaction(() => {
        recheck();
        return edit.kind === 'stopped' ? release(edit) : propose(base, edit.changes);
      }).immediate();
    }

    if (request.op === 'approve' || request.op === 'undo') {
      const receipt = database.transaction((): ReviewReceipt => {
        reauthorize();
        const prior = state.prior(request);
        if (prior) return prior;
        const latest = state.latest();
        if (!latest || latest.token !== request.token || latest.note_sha256 !== note_sha256) conflict();
        const current = read(latest.document_id);
        if (current.filed || !current.current || current.metadata.sha256 !== latest.sha256) conflict();
        let bytes: Uint8Array;
        if (request.op === 'approve' && latest.kind === 'draft') {
          bytes = Buffer.from(applyReviewChangesV1(content(current), latest.changes));
          if (sha256Digest(bytes) !== latest.result_sha256) conflict();
        } else if (request.op === 'undo' && latest.kind === 'saved') {
          bytes = read(latest.previous_id).bytes;
        } else conflict();
        const document_id = documents.appendReviewVersion(actor, {
          document_id: latest.document_id, sha256: latest.sha256, request_id: request.request_id, bytes,
        }, authenticate);
        const saved: ReviewReceipt = {
          kind: request.op === 'approve' ? 'saved' : 'restored', token: randomUUID(), note_sha256,
          document_id, previous_id: latest.document_id, sha256: sha256Digest(bytes),
        };
        state.record(request, saved);
        state.put(saved);
        return saved;
      }).immediate();
      options.onSaved();
      return verify(receipt);
    }

    return database.transaction(() => {
      reauthorize();
      const latest = state.latest();
      if (request.op === 'open' && !latest) return choose(request.cursor);
      if (!latest || (request.op !== 'open' && latest.token !== request.token)) conflict();
      if (request.op === 'discard') {
        state.discard(latest.token);
        return choose();
      }
      if (latest.kind !== 'draft') return request.op === 'open' ? verify(latest) : conflict();
      const revision = read(latest.document_id);
      if (revision.filed || !revision.current || latest.sha256 !== revision.metadata.sha256 || latest.note_sha256 !== note_sha256) {
        state.discard(latest.token);
        return release({ kind: 'stopped', message: 'The document changed. Reopen the note and review its current version.' });
      }
      if (request.op !== 'correct') return preview(latest, content(revision), target(revision));
      let changes: ReviewChangeV1[];
      try {
        changes = correctedReviewChangesV1(latest.changes, request.replacements);
      } catch {
        throw new AuthorityOperationError('invalid_request', 'Give one replacement for each change');
      }
      return propose(revision, changes);
    }).immediate();
  }
  return { review };
}
