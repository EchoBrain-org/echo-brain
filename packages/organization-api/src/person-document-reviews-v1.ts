import { validatePersonDocumentIdV1 } from './person-documents-v1.js';
import { validatePersonUpdateRequestId, validatePersonUploadContextId } from './person-updates.js';
import { asEnumerableRecord, assertBoundedText, assertExactKeys, assertUnique, boundedList, fail, pageCursor, utf8ByteLength } from './validation.js';

export const REVIEW_DOCUMENT_BYTES_V1 = 16 * 1024;
export const REVIEW_TARGET_PAGE_SIZE_V1 = 20;
export const PERSON_DOCUMENT_REVIEWS_PATH_V1 = '/v1/person/document-reviews';
export type DocumentReviewRequestV1 = { context_id: string } & (
  | { op: 'open'; cursor?: string }
  | { op: 'prepare'; document_id: string }
  | { op: 'correct'; token: string; replacement: string }
  | { op: 'discard'; token: string }
  | { op: 'approve' | 'undo'; token: string; request_id: string }
);
export type ReviewTargetV1 = { document_id: string; filename: string; title: string; version: number };
export type DocumentReviewResultV1 =
  | { kind: 'choose'; documents: ReviewTargetV1[]; next_cursor?: string }
  | { kind: 'draft'; token: string; document: ReviewTargetV1; original: string; expected: string; replacement: string }
  | { kind: 'saved' | 'restored'; token: string; document: ReviewTargetV1; text: string; current: boolean; can_undo: boolean }
  | { kind: 'stopped'; message: string };

function reviewCursor(value: unknown): string {
  assertBoundedText(value, 'review cursor', 1024);
  return pageCursor(value, 'review cursor');
}

export function isReviewLineV1(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && !/[\0\r\n\u2028\u2029\p{Surrogate}]/u.test(value) &&
    utf8ByteLength(value) <= REVIEW_DOCUMENT_BYTES_V1;
}

function line(value: unknown): string {
  if (!isReviewLineV1(value)) fail('Expected a single line');
  return value;
}

function fileText(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '' || /[\0\p{Surrogate}]/u.test(value) ||
      utf8ByteLength(value) > REVIEW_DOCUMENT_BYTES_V1) fail(`${label} is invalid`);
  return value;
}

export function validateDocumentReviewRequestV1(value: unknown): DocumentReviewRequestV1 {
  const request = asEnumerableRecord(value, 'document review');
  const context_id = validatePersonUploadContextId(request.context_id);
  const { op } = request;
  const keys = (...extra: string[]) => assertExactKeys(request, ['op', 'context_id', ...extra], 'document review');
  switch (op) {
    case 'open':
      if (Object.hasOwn(request, 'cursor')) {
        keys('cursor');
        return { op, context_id, cursor: reviewCursor(request.cursor) };
      }
      keys();
      return { op, context_id };
    case 'prepare':
      keys('document_id');
      return { op, context_id, document_id: validatePersonDocumentIdV1(request.document_id) };
    case 'correct':
      keys('token', 'replacement');
      return { op, context_id, token: validatePersonUpdateRequestId(request.token), replacement: line(request.replacement) };
    case 'discard':
      keys('token');
      return { op, context_id, token: validatePersonUpdateRequestId(request.token) };
    case 'approve':
    case 'undo':
      keys('token', 'request_id');
      return { op, context_id, token: validatePersonUpdateRequestId(request.token), request_id: validatePersonUpdateRequestId(request.request_id) };
    default:
      return fail('Unknown review operation');
  }
}

function target(value: unknown): ReviewTargetV1 {
  const record = asEnumerableRecord(value, 'document');
  assertExactKeys(record, ['document_id', 'title', 'filename', 'version'], 'document');
  const { filename, version } = record;
  assertBoundedText(filename, 'filename', 255);
  const title = typeof record.title === 'string' && /^[\p{Z}\uFEFF]+$/u.test(record.title) ? filename : record.title;
  assertBoundedText(title, 'title', Number.POSITIVE_INFINITY);
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) fail('Invalid document version');
  return { document_id: validatePersonDocumentIdV1(record.document_id), title, filename, version };
}

export function validateDocumentReviewResultV1(value: unknown): DocumentReviewResultV1 {
  const result = asEnumerableRecord(value, 'review result');
  const { kind } = result;
  const keys = (...extra: string[]) => assertExactKeys(result, ['kind', ...extra], 'review result');
  switch (kind) {
    case 'choose': {
      const hasMore = Object.hasOwn(result, 'next_cursor');
      keys('documents', ...(hasMore ? ['next_cursor'] : []));
      const documents = boundedList(result.documents, 'documents', REVIEW_TARGET_PAGE_SIZE_V1, hasMore ? 1 : 0).map(target);
      assertUnique(documents.map(doc => doc.document_id), 'documents');
      return { kind, documents, ...(hasMore ? { next_cursor: reviewCursor(result.next_cursor) } : {}) };
    }
    case 'stopped':
      keys('message');
      assertBoundedText(result.message, 'review message', 2048, true);
      return { kind, message: result.message };
    case 'draft': {
      keys('token', 'document', 'original', 'expected', 'replacement');
      const original = fileText(result.original, 'original');
      const expected = line(result.expected);
      const replacement = line(result.replacement);
      if (expected === replacement || original.split(/\r\n|[\r\n]/u).filter(text => text === expected).length !== 1) fail('Invalid line change');
      return { kind, document: target(result.document), token: validatePersonUpdateRequestId(result.token), original, expected, replacement };
    }
    case 'saved':
    case 'restored':
      keys('token', 'document', 'text', 'current', 'can_undo');
      const text = fileText(result.text, 'saved document');
      if (typeof result.current !== 'boolean' || typeof result.can_undo !== 'boolean' ||
          (result.can_undo && (!result.current || kind !== 'saved'))) fail('Invalid version status');
      return { kind, document: target(result.document), token: validatePersonUpdateRequestId(result.token), text, current: result.current, can_undo: result.can_undo };
    default:
      return fail('Invalid review result');
  }
}
