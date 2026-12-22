import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { sha256Digest } from '@echo-brain/federation-protocol';
import {
  REVIEW_DOCUMENT_BYTES_V1, detectPersonDocumentMediaTypeV1, isReviewLineV1, validateDocumentReviewResultV1, type DocumentReviewResultV1, type ReviewTargetV1,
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

function changed(text: string, expected: string, replacement: string): Buffer {
  if (expected === replacement || !isReviewLineV1(replacement)) throw new AuthorityOperationError('invalid_request', 'The replacement must be one changed line');
  const parts = text.split(/(\r\n|\r|\n)/u);
  const index = parts.indexOf(expected);
  if (index < 0 || index % 2 !== 0 || parts.lastIndexOf(expected) !== index) conflict();
  parts[index] = replacement;
  const result = Buffer.from(parts.join(''));
  if (result.length > REVIEW_DOCUMENT_BYTES_V1) throw new AuthorityOperationError('invalid_request', 'The reviewed file is too large');
  return result;
}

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
      release({ kind: 'draft', token: draft.token, document, original, expected: draft.expected, replacement: draft.replacement });
    const propose = (revision: Revision, expected: string, replacement: string) => {
      const original = content(revision);
      const bytes = changed(original, expected, replacement);
      try {
        detectPersonDocumentMediaTypeV1(bytes, revision.metadata.filename);
      } catch {
        throw new AuthorityOperationError('invalid_request', 'The proposed file must remain valid Markdown');
      }
      const result_sha256 = sha256Digest(bytes);
      const draft: ReviewDraft = {
        kind: 'draft', token: randomUUID(), note_sha256, expected, replacement, result_sha256,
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
      on_model_start?.();
      const edit = await proposeDocumentChangeV1(answerOptions, {
        actor, context_id: request.context_id, note: note.text, document_id: request.document_id,
        filename: base.metadata.filename, text: content(base), recheck, signal,
      });
      return database.transaction(() => {
        recheck();
        return edit.kind === 'stopped' ? release(edit) : propose(base, edit.expected, edit.replacement);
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
          bytes = changed(content(current), latest.expected, latest.replacement);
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
      return request.op === 'correct'
        ? propose(revision, latest.expected, request.replacement)
        : preview(latest, content(revision), target(revision));
    }).immediate();
  }
  return { review };
}
