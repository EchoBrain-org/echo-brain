import { validatePersonDocumentIdV1 } from './person-documents-v1.js';
import { validatePersonUpdateRequestId, validatePersonUploadContextId } from './person-updates.js';
import { asEnumerableRecord, assertBoundedText, assertExactKeys, assertUnique, boundedList, fail, pageCursor } from './validation.js';

export const REVIEW_TARGET_PAGE_SIZE_V1 = 20;
export const PERSON_DOCUMENT_REVIEWS_PATH_V1 = '/v1/person/document-reviews';
/**
 * A review reply carries the whole file and its changed lines, so its bound is a transport bound (ADR-0055). It is set
 * above any file a model reads whole, so what limits a review is the model's window, not this number.
 */
export const DOCUMENT_REVIEW_REPLY_MAX_BYTES_V1 = 4 * 1024 * 1024;
/**
 * Preparing a draft waits on a model, and a proxy drops a response that stays silent for 100 s (ADR-0022). So that reply
 * is kept alive: server-sent event comments while the model works, then one `data:` line holding the status and body the
 * request would otherwise have had.
 */
export const DOCUMENT_REVIEW_KEEP_ALIVE_V1 = ': keep-alive\n\n';
export const DOCUMENT_REVIEW_KEEP_ALIVE_MS_V1 = 10_000;
export const DOCUMENT_REVIEW_KEPT_ALIVE_CONTENT_TYPE_V1 = 'text/event-stream';
/** One changed place: the file's lines `before`, from `line` (one-based), give way to the lines `after`. Either may be empty. */
export type ReviewChangeV1 = { line: number; before: string[]; after: string[] };
/** A model's edit: `old`, copied exactly from the file where it occurs once, gives way to `new`. */
export type ReviewEditV1 = { old: string; new: string };
export type DocumentReviewRequestV1 = { context_id: string } & (
  | { op: 'open'; cursor?: string }
  | { op: 'prepare'; document_id: string }
  | { op: 'correct'; token: string; replacements: string[][] }
  | { op: 'discard'; token: string }
  | { op: 'approve' | 'undo'; token: string; request_id: string }
);
export type ReviewTargetV1 = { document_id: string; filename: string; title: string; version: number };
export type DocumentReviewResultV1 =
  | { kind: 'choose'; documents: ReviewTargetV1[]; next_cursor?: string }
  | { kind: 'draft'; token: string; document: ReviewTargetV1; original: string; changes: ReviewChangeV1[] }
  | { kind: 'saved' | 'restored'; token: string; document: ReviewTargetV1; text: string; current: boolean; can_undo: boolean }
  | { kind: 'stopped'; message: string };

export function formatDocumentReviewKeptAliveReplyV1(status: number, body: unknown): string {
  return `data: ${JSON.stringify({ status, body })}\n\n`;
}

export function parseDocumentReviewKeptAliveReplyV1(text: string): { status: number; body: unknown } {
  const lines = text.split('\n').filter(line => line !== '' && !line.startsWith(':'));
  const [data] = lines;
  if (lines.length !== 1 || data === undefined || !data.startsWith('data: ') || !text.endsWith('\n\n')) fail('Kept-alive reply is invalid');
  let value: unknown;
  try { value = JSON.parse(data.slice('data: '.length)); } catch { fail('Kept-alive reply is invalid'); }
  const reply = asEnumerableRecord(value, 'kept-alive reply');
  assertExactKeys(reply, ['status', 'body'], 'kept-alive reply');
  const { status } = reply;
  if (typeof status !== 'number' || !Number.isSafeInteger(status) || (status !== 200 && (status < 400 || status > 599))) fail('Kept-alive reply is invalid');
  return { status, body: reply.body };
}

function reviewCursor(value: unknown): string {
  assertBoundedText(value, 'review cursor', 1024);
  return pageCursor(value, 'review cursor');
}

const UNSAFE = /[\0\p{Surrogate}]/u;

export function isReviewLineV1(value: unknown): value is string {
  return typeof value === 'string' && !/[\0\r\n\p{Surrogate}]/u.test(value);
}

function lineList(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every(isReviewLineV1)) fail('Expected a list of lines');
  return [...value];
}

function fileText(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '' || UNSAFE.test(value)) fail(`${label} is invalid`);
  return value;
}

type Line = { text: string; sep: string };

function records(text: string): Line[] {
  const parts = text.split(/(\r\n|\r|\n)/u);
  const lines: Line[] = [];
  for (let at = 0; at < parts.length; at += 2) lines.push({ text: parts[at]!, sep: parts[at + 1] ?? '' });
  const last = lines.at(-1)!;
  if (lines.length > 1 && last.text === '' && last.sep === '') lines.pop();
  return lines;
}

export function reviewLinesV1(text: string): string[] {
  return records(text).map(line => line.text);
}

/** The file with every change made. New lines take the line ending of the lines they replace, or of the line they follow; the file's last ending is kept. */
export function applyReviewChangesV1(original: string, changes: readonly ReviewChangeV1[]): string {
  const lines = records(original);
  const style = lines.find(line => line.sep !== '')?.sep ?? '\n';
  const open = lines.at(-1)!.sep === '';
  for (const change of [...changes].reverse()) {
    const at = change.line - 1;
    const sep = (change.before.length > 0 && lines[at]!.sep) || lines[at - 1]?.sep || lines[at]?.sep || style;
    lines.splice(at, change.before.length, ...change.after.map(text => ({ text, sep })));
  }
  lines.forEach((line, at) => { if (at < lines.length - 1 && line.sep === '') line.sep = style; });
  if (open && lines.length > 0) lines.at(-1)!.sep = '';
  return lines.map(line => line.text + line.sep).join('');
}

function settled(change: ReviewChangeV1): ReviewChangeV1 | undefined {
  let { line } = change;
  const before = [...change.before], after = [...change.after];
  while (before.length > 0 && after.length > 0 && before[0] === after[0]) { before.shift(); after.shift(); line += 1; }
  while (before.length > 0 && after.length > 0 && before.at(-1) === after.at(-1)) { before.pop(); after.pop(); }
  return before.length === 0 && after.length === 0 ? undefined : { line, before, after };
}

/** A draft's changes with the reviewer's own lines in place of each proposed `after`; a change given its old lines back is dropped. */
export function correctedReviewChangesV1(changes: readonly ReviewChangeV1[], replacements: readonly (readonly string[])[]): ReviewChangeV1[] {
  if (replacements.length !== changes.length) fail('Give one replacement for each change');
  return changes.flatMap((change, at) => settled({ ...change, after: [...replacements[at]!] }) ?? []);
}

/**
 * A model's edits as changed places. Each `old` must occur exactly once in the file and the edits must not overlap.
 * Edits on the same or neighbouring lines become one change, and lines an edit leaves as they were are not part of it.
 */
export function reviewChangesFromEditsV1(original: string, edits: readonly ReviewEditV1[]): ReviewChangeV1[] {
  const placed = edits.filter(edit => edit.old !== edit.new).map(edit => {
    const start = edit.old === '' ? -1 : original.indexOf(edit.old);
    if (start < 0 || original.indexOf(edit.old, start + 1) >= 0 || UNSAFE.test(edit.new)) fail('An edit does not name one place in the file');
    return { start, end: start + edit.old.length, text: edit.new };
  }).sort((left, right) => left.start - right.start);
  if (placed.some((edit, at) => at > 0 && edit.start < placed[at - 1]!.end)) fail('Edits overlap');

  let result = '';
  let copied = 0;
  for (const edit of placed) { result += original.slice(copied, edit.start) + edit.text; copied = edit.end; }
  result += original.slice(copied);

  const from = layout(original), to = layout(result);
  const changes: ReviewChangeV1[] = [];
  let shift = 0;
  for (let at = 0; at < placed.length;) {
    const first = from.lineAt(placed[at]!.start);
    const begins = to.lineAt(from.starts[first]! + shift);
    let last = first;
    for (; at < placed.length && from.lineAt(placed[at]!.start) <= last + 1; at += 1) {
      const edit = placed[at]!;
      const reached = from.lineAt(edit.end - 1);
      last = Math.max(last, edit.end > from.starts[reached]! + from.lines[reached]!.length && reached + 1 < from.lines.length ? reached + 1 : reached);
      shift += edit.text.length - (edit.end - edit.start);
    }
    const ends = last + 1 < from.lines.length ? to.lineAt(from.starts[last + 1]! + shift) : to.lines.length;
    const change = settled({ line: first + 1, before: from.lines.slice(first, last + 1), after: to.lines.slice(begins, ends) });
    if (change) changes.push(change);
  }
  const made = reviewLinesV1(applyReviewChangesV1(original, changes));
  if (made.length !== to.lines.length || made.some((text, at) => text !== to.lines[at])) fail('Edits could not be placed on whole lines');
  return changes;
}

/** A text's lines, where each starts, and the line an offset falls in (the count of lines at or past the text's end). */
function layout(text: string) {
  const lines = records(text);
  const starts: number[] = [];
  let offset = 0;
  for (const line of lines) { starts.push(offset); offset += line.text.length + line.sep.length; }
  return {
    lines: lines.map(line => line.text), starts,
    lineAt(position: number): number {
      if (position >= text.length) return lines.length;
      let low = 0, high = lines.length - 1;
      while (low < high) { const middle = (low + high + 1) >> 1; if (starts[middle]! <= position) low = middle; else high = middle - 1; }
      return low;
    },
  };
}

function reviewChanges(value: unknown, original: string): ReviewChangeV1[] {
  const lines = reviewLinesV1(original);
  let next = 1;
  return boundedList(value, 'changes', lines.length + 1, 1).map(item => {
    const record = asEnumerableRecord(item, 'change');
    assertExactKeys(record, ['line', 'before', 'after'], 'change');
    const { line } = record;
    const before = lineList(record.before), after = lineList(record.after);
    if (typeof line !== 'number' || !Number.isSafeInteger(line) || line < next || (before.length === 0 && after.length === 0) ||
        (before.length === 0 ? line > lines.length + 1 : before.some((text, at) => lines[line - 1 + at] !== text)) ||
        (before.length === after.length && before.every((text, at) => after[at] === text))) fail('Invalid change');
    next = line + before.length + 1;
    return { line, before, after };
  });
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
    case 'correct': {
      keys('token', 'replacements');
      const { replacements } = request;
      if (!Array.isArray(replacements) || replacements.length === 0) fail('Give one replacement for each change');
      return { op, context_id, token: validatePersonUpdateRequestId(request.token), replacements: replacements.map(lineList) };
    }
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
      keys('token', 'document', 'original', 'changes');
      const original = fileText(result.original, 'original');
      return { kind, document: target(result.document), token: validatePersonUpdateRequestId(result.token), original, changes: reviewChanges(result.changes, original) };
    }
    case 'saved':
    case 'restored': {
      keys('token', 'document', 'text', 'current', 'can_undo');
      const text = fileText(result.text, 'saved document');
      if (typeof result.current !== 'boolean' || typeof result.can_undo !== 'boolean' ||
          (result.can_undo && (!result.current || kind !== 'saved'))) fail('Invalid version status');
      return { kind, document: target(result.document), token: validatePersonUpdateRequestId(result.token), text, current: result.current, can_undo: result.can_undo };
    }
    default:
      return fail('Invalid review result');
  }
}
