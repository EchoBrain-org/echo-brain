import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  DOCUMENT_REVIEW_KEEP_ALIVE_V1, formatDocumentReviewKeptAliveReplyV1 as kept, parseDocumentReviewKeptAliveReplyV1 as parseKept,
  validateDocumentReviewRequestV1 as request, validateDocumentReviewResultV1 as response,
} from '../src/person-document-reviews-v1.js';

const document = { document_id: 'doc_' + 'a'.repeat(64), title: 'Schedule', filename: 'schedule.md', version: 1 };
const context_id = 'ctx_' + 'b'.repeat(64);
const token = randomUUID();
const draft = { kind: 'draft', document, token, original: '# Review\r\n  Wednesday\r\n', expected: '  Wednesday', replacement: '  Thursday' };
describe('private document review protocol', () => {
  it('keeps exact whitespace, document identities and scalar text', () => {
    const correction = { op: 'correct', context_id, token, replacement: '\tFriday ✅  ' };
    expect(request(correction)).toEqual(correction);
    expect(response(draft)).toEqual(draft);
    expect(response({ kind: 'choose', documents: [document] })).toHaveProperty('documents', [document]);
  });
  it('keeps every character an uploaded Markdown file may hold, in the file and in a line', () => {
    const converted = { ...draft, original: '# Review\f\r\n  Wednesday\u0085\r\n', expected: '  Wednesday\u0085', replacement: '  Thursday\u001b' };
    expect(response(converted)).toEqual(converted);
    const saved = { kind: 'saved', token, document, text: 'page one\fpage two\u009b', current: true, can_undo: true };
    expect(response(saved)).toEqual(saved);
    expect(request({ op: 'correct', context_id, token, replacement: 'Friday\f' })).toHaveProperty('replacement', 'Friday\f');
    for (const text of ['\0', '\uD800', ' \r\n', 'x'.repeat(16385)]) expect(() => response({ ...saved, text })).toThrow();
    for (const expected of ['   ', 'Wed\u2028nesday']) {
      expect(() => response({ ...draft, original: '# Review\r\n' + expected + '\r\n', expected })).toThrow();
    }
  });
  it('carries one reply after any number of keep-alive comments and nothing else', () => {
    const refusal = { error: { code: 'conflict', message: 'request failed' } };
    expect(parseKept(DOCUMENT_REVIEW_KEEP_ALIVE_V1.repeat(3) + kept(200, draft))).toEqual({ status: 200, body: draft });
    expect(parseKept(kept(409, refusal))).toEqual({ status: 409, body: refusal });
    for (const text of ['', DOCUMENT_REVIEW_KEEP_ALIVE_V1, kept(200, draft) + kept(200, draft), kept(200, draft).trimEnd(), kept(204, null),
      kept(302, draft), 'data: {"status":200}\n\n', 'data: not json\n\n', 'event: reply\n' + kept(200, draft)]) {
      expect(() => parseKept(text)).toThrow();
    }
  });
  it('accepts bounded cursors only when opening and listing eligible files', () => {
    const open = { op: 'open', context_id, cursor: 'YWJj' };
    const page = { kind: 'choose', documents: [document], next_cursor: open.cursor };
    expect(request(open)).toEqual(open);
    expect(response(page)).toEqual(page);
    for (const cursor of ['', 'abc=', 'a'.repeat(1028), null]) {
      expect(() => request({ ...open, cursor })).toThrow();
      expect(() => response({ ...page, next_cursor: cursor })).toThrow();
    }
    expect(() => request({ ...open, op: 'discard', token })).toThrow();
    expect(() => response({ ...draft, next_cursor: open.cursor })).toThrow();
  });
  it('binds approval to the issued draft and a distinct request identifier', () => {
    const approve = { op: 'approve', context_id, token, request_id: randomUUID() };
    expect(request(approve)).toEqual(approve);
    for (const fields of [{ document_id: document.document_id }, { replacement: 'tamper' }, { token: 'abc' }, { request_id: null }]) {
      expect(() => request({ ...approve, ...fields })).toThrow();
    }
  });
  it('rejects invalid corrections, unrelated notes and unexpected client input', () => {
    for (const replacement of ['', ' ', 'one\rtwo', '\uD800', '\u2029', 'x'.repeat(16385)]) {
      expect(() => request({ op: 'correct', token, context_id, replacement })).toThrow();
    }
    expect(() => request({ op: 'open', context_id: document.document_id })).toThrow();
    expect(() => request({ op: 'prepare', context_id, document_id: document.document_id, prompt: 'injected' })).toThrow();
  });
  it('does not trust zero or multiple whole-line matches, duplicate targets or an unverified receipt', () => {
    for (const fields of [{ expected: 'Wednesday' }, { original: '  Wednesday\n  Wednesday' }, { replacement: '  Wednesday' }]) {
      expect(() => response({ ...draft, ...fields })).toThrow();
    }
    expect(() => response({ kind: 'choose', documents: [document, document] })).toThrow();
    expect(() => response({ kind: 'saved', token, document, text: 'Thursday' })).toThrow();
  });
});
