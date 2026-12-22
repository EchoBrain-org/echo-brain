import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  DOCUMENT_REVIEW_KEEP_ALIVE_V1, applyReviewChangesV1 as apply, correctedReviewChangesV1 as corrected,
  formatDocumentReviewKeptAliveReplyV1 as kept, parseDocumentReviewKeptAliveReplyV1 as parseKept, reviewChangesFromEditsV1 as fromEdits,
  validateDocumentReviewRequestV1 as request, validateDocumentReviewResultV1 as response,
} from '../src/person-document-reviews-v1.js';

const document = { document_id: 'doc_' + 'a'.repeat(64), title: 'Schedule', filename: 'schedule.md', version: 1 };
const context_id = 'ctx_' + 'b'.repeat(64);
const token = randomUUID();
const original = '# Review\r\n  Wednesday\r\nTraining: Monday\r\n';
const draft = { kind: 'draft', document, token, original, changes: [{ line: 2, before: ['  Wednesday'], after: ['  Thursday'] }] };

describe('private document review protocol', () => {
  it('keeps exact whitespace, document identities and scalar text', () => {
    const correction = { op: 'correct', context_id, token, replacements: [['\tFriday ✅  ', '', '   ']] };
    expect(request(correction)).toEqual(correction);
    expect(response(draft)).toEqual(draft);
    expect(response({ kind: 'choose', documents: [document] })).toHaveProperty('documents', [document]);
  });
  it('keeps every character an uploaded Markdown file may hold, in the file and in a line', () => {
    const text = '# Review\f\r\n  Wednesday\u0085\u2028\r\n';
    const converted = { ...draft, original: text, changes: [{ line: 2, before: ['  Wednesday\u0085\u2028'], after: ['  Thursday\u001b'] }] };
    expect(response(converted)).toEqual(converted);
    const saved = { kind: 'saved', token, document, text: 'page one\fpage two\u009b' + 'x'.repeat(100_000), current: true, can_undo: true };
    expect(response(saved)).toEqual(saved);
    for (const bad of ['\0', '\uD800', ' \r\n']) expect(() => response({ ...saved, text: bad })).toThrow();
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
    for (const fields of [{ document_id: document.document_id }, { replacements: [['tamper']] }, { token: 'abc' }, { request_id: null }]) {
      expect(() => request({ ...approve, ...fields })).toThrow();
    }
  });
  it('rejects invalid corrections, unrelated notes and unexpected client input', () => {
    for (const replacements of [[], 'Friday', [['one\rtwo']], [['\uD800']], [['a\0']], [['two\nlines']], [null], [[1]]]) {
      expect(() => request({ op: 'correct', token, context_id, replacements })).toThrow();
    }
    expect(() => request({ op: 'correct', token, context_id, replacement: 'Friday' })).toThrow();
    expect(() => request({ op: 'open', context_id: document.document_id })).toThrow();
    expect(() => request({ op: 'prepare', context_id, document_id: document.document_id, prompt: 'injected' })).toThrow();
  });
  it('does not trust changes that miss the file, overlap, touch, change nothing, or an unverified receipt', () => {
    const change = draft.changes[0]!;
    for (const changes of [
      [], [{ ...change, before: ['Wednesday'] }], [{ ...change, line: 3 }], [{ ...change, after: change.before }],
      [{ line: 2, before: [], after: [] }], [{ line: 5, before: [], after: ['past the end'] }], [{ ...change, line: 0 }],
      [change, { line: 3, before: ['Training: Monday'], after: ['Training: Tuesday'] }],
      [{ line: 3, before: ['Training: Monday'], after: [] }, { line: 1, before: ['# Review'], after: ['# Plan'] }],
      [{ ...change, note: 'extra' }],
    ]) expect(() => response({ ...draft, changes })).toThrow();
    const apart = [{ line: 1, before: ['# Review'], after: ['# Plan', ''] }, { line: 3, before: ['Training: Monday'], after: [] }, { line: 4, before: [], after: ['Done'] }];
    expect(() => response({ ...draft, changes: apart })).toThrow();
    expect(response({ ...draft, changes: apart.slice(0, 2) })).toHaveProperty('changes', apart.slice(0, 2));
    expect(response({ ...draft, changes: [{ line: 4, before: [], after: ['Done'] }] })).toHaveProperty('changes.0.line', 4);
    expect(() => response({ kind: 'choose', documents: [document, document] })).toThrow();
    expect(() => response({ kind: 'saved', token, document, text: 'Thursday' })).toThrow();
  });
});

describe('changed places in a file', () => {
  it('writes new lines with the line ending of their place and leaves every other byte alone', () => {
    const mixed = '# Calendar\r\n- Review: Wednesday\r\n- Training: Monday  \nlast';
    expect(apply(mixed, [{ line: 2, before: ['- Review: Wednesday'], after: ['- Review: Thursday', '- Review room: 4'] }]))
      .toBe('# Calendar\r\n- Review: Thursday\r\n- Review room: 4\r\n- Training: Monday  \nlast');
    expect(apply(mixed, [{ line: 1, before: ['# Calendar'], after: [] }, { line: 4, before: ['last'], after: ['end', 'of file'] }]))
      .toBe('- Review: Wednesday\r\n- Training: Monday  \nend\nof file');
    expect(apply(mixed, [{ line: 5, before: [], after: ['appended'] }])).toBe(mixed + '\r\nappended');
    expect(apply('one\ntwo\n', [{ line: 3, before: [], after: ['three'] }])).toBe('one\ntwo\nthree\n');
    expect(apply(mixed, [{ line: 3, before: [], after: ['- Room: 4'] }])).toBe('# Calendar\r\n- Review: Wednesday\r\n- Room: 4\r\n- Training: Monday  \nlast');
    expect(apply(mixed, [{ line: 1, before: [], after: ['top'] }])).toBe('top\r\n' + mixed);
    expect(apply('one\ntwo\n', [{ line: 2, before: ['two'], after: [] }])).toBe('one\n');
    expect(apply('only', [{ line: 1, before: ['only'], after: ['first', 'second'] }])).toBe('first\nsecond');
  });
  it('turns a model\'s edits into whole-line changes, whatever part of a line or line break they touch', () => {
    const text = 'l1\nl2\nl3\n';
    const cases: [string, { old: string; new: string }[], unknown][] = [
      [text, [{ old: 'l2', new: 'L2' }], [{ line: 2, before: ['l2'], after: ['L2'] }]],
      [text, [{ old: 'l3\n', new: '' }], [{ line: 3, before: ['l3'], after: [] }]],
      [text, [{ old: 'l1\n', new: '' }], [{ line: 1, before: ['l1'], after: [] }]],
      ['l1\nl2\nl3', [{ old: '\nl3', new: '' }], [{ line: 3, before: ['l3'], after: [] }]],
      ['l1\nl2\nl3', [{ old: 'l3', new: 'l3\nl4' }], [{ line: 4, before: [], after: ['l4'] }]],
      [text, [{ old: 'l2', new: 'l2\n' }], [{ line: 3, before: [], after: [''] }]],
      ['a b c\nd', [{ old: 'b', new: 'X\r\nY' }], [{ line: 1, before: ['a b c'], after: ['a X', 'Y c'] }]],
      [text, [{ old: 'l3', new: 'L3' }, { old: 'l1', new: 'L1' }], [{ line: 1, before: ['l1'], after: ['L1'] }, { line: 3, before: ['l3'], after: ['L3'] }]],
      [text, [{ old: 'l1', new: 'L1' }, { old: 'l2', new: 'L2' }], [{ line: 1, before: ['l1', 'l2'], after: ['L1', 'L2'] }]],
      [text, [{ old: 'l1\nl2\nl3', new: 'l1\nnew\nl3' }], [{ line: 2, before: ['l2'], after: ['new'] }]],
      [text, [{ old: 'l2', new: 'l2' }], []],
      ['l1\nl2', [{ old: 'l2', new: 'l2\n' }], []],
    ];
    for (const [file, edits, changes] of cases) expect(fromEdits(file, edits), JSON.stringify(edits)).toEqual(changes);
    const crlf = '# A\r\n- one\r\n- two\r\n';
    const moved = fromEdits(crlf, [{ old: '- one', new: '- one\n- one and a half' }]);
    expect(apply(crlf, moved)).toBe('# A\r\n- one\r\n- one and a half\r\n- two\r\n');
    for (const edits of [[{ old: '', new: 'x' }], [{ old: 'l', new: 'x' }], [{ old: 'missing', new: 'x' }], [{ old: 'l2', new: '\0' }],
      [{ old: 'l1\nl2', new: 'a' }, { old: 'l2\nl3', new: 'b' }]]) expect(() => fromEdits(text, edits)).toThrow();
  });
  it('takes the reviewer\'s lines for each change and drops a change given its old lines back', () => {
    const changes = [{ line: 1, before: ['a'], after: ['A'] }, { line: 3, before: ['c', 'd'], after: ['C'] }];
    expect(corrected(changes, [['a2'], ['c', 'new', 'd']])).toEqual([{ line: 1, before: ['a'], after: ['a2'] }, { line: 4, before: [], after: ['new'] }]);
    expect(corrected(changes, [['a'], ['C']])).toEqual([changes[1]]);
    expect(corrected(changes, [['a'], ['c', 'd']])).toEqual([]);
    expect(() => corrected(changes, [['a']])).toThrow();
  });
});
