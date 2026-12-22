import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { canonicalSha256 } from '@echo-brain/federation-protocol';
import type { DocumentReviewRequestV1, DocumentReviewResultV1, ReviewChangeV1 } from '@echo-brain/organization-api';
import type { PersonAccessAuthorization } from '@echo-brain/organization-authority-kernel/application/ports/person-access-authorization';
import { AuthorityOperationError } from '@echo-brain/organization-authority-kernel/domain/errors';
import { appendAuditRowV1 } from './audit-row-v1.js';

interface ReviewIdentity {
  token: string;
  note_sha256: string;
  document_id: string;
  sha256: string;
}

export type ReviewDraft = ReviewIdentity & { kind: 'draft'; changes: ReviewChangeV1[]; result_sha256: string };
export type ReviewReceipt = ReviewIdentity & { kind: 'saved' | 'restored'; previous_id: string };
export type ReviewCommand = Extract<DocumentReviewRequestV1, { op: 'approve' | 'undo' }>;

export function documentReviewStateV1(db: Database.Database, actor: PersonAccessAuthorization, contextId: string) {
  const { organization_id, membership_id } = actor;
  const owner = [organization_id, membership_id];
  const where = 'organization_id=? AND membership_id=? AND context_id=?';
  return {
    latest(): ReviewDraft | ReviewReceipt | undefined {
      const row = db.prepare('SELECT body_json FROM authority_document_reviews_v1 WHERE ' + where)
        .get(...owner, contextId) as { body_json: string } | undefined;
      return row && JSON.parse(row.body_json);
    },
    put(review: ReviewDraft | ReviewReceipt) {
      db.prepare('INSERT INTO authority_document_reviews_v1 (organization_id,membership_id,context_id,token,body_json) VALUES (?,?,?,?,?) ' +
        'ON CONFLICT(organization_id,membership_id,context_id) DO UPDATE SET token=excluded.token,body_json=excluded.body_json')
        .run(...owner, contextId, review.token, JSON.stringify(review));
    },
    discard(token: string) {
      db.prepare('DELETE FROM authority_document_reviews_v1 WHERE ' + where + ' AND token=?').run(...owner, contextId, token);
    },
    prior(command: ReviewCommand): ReviewReceipt | undefined {
      const row = db.prepare('SELECT payload_sha256,body_json FROM authority_document_review_receipts_v1 WHERE organization_id=? AND membership_id=? AND request_id=?')
        .get(...owner, command.request_id) as { payload_sha256: string; body_json: string } | undefined;
      if (!row) return undefined;
      if (row.payload_sha256 !== canonicalSha256(command)) throw new AuthorityOperationError('conflict', 'This request was used for another action');
      return JSON.parse(row.body_json);
    },
    record(command: ReviewCommand, receipt: ReviewReceipt) {
      db.prepare('INSERT INTO authority_document_review_receipts_v1 (organization_id,membership_id,request_id,payload_sha256,body_json) VALUES (?,?,?,?,?)')
        .run(...owner, command.request_id, canonicalSha256(command), JSON.stringify(receipt));
    },
    audit(request: DocumentReviewRequestV1, result: DocumentReviewResultV1) {
      appendAuditRowV1(db, 'authority_person_document_read_audit_v1', {
        kind: 'echo-document-review-audit-v1', audit_id: randomUUID(), organization_id, membership_id,
        principal_id: actor.principal_id, session_family_id: actor.session_family_id, operation: request.op,
        request_sha256: canonicalSha256(request), response_sha256: canonicalSha256(result), checked_at: actor.checked_at,
      }, actor.checked_at);
    },
  };
}
