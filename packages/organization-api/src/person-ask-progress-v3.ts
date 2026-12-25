import { canonicalJson, canonicalJsonBytes } from '@echo-brain/federation-protocol';
import type { OrganizationApiErrorV1 } from './contracts.js';
import type { PersonAnswerCitationV8, PersonAnswerResponseV8 } from './person-answer-v8.js';
import { PERSON_ANSWER_RESPONSE_MAX_BYTES_V4, validatePersonAnswerCitationV8, validatePersonAnswerResponseV8 } from './person-answer-v4.js';
import { asEnumerableRecord as object, assertExactKeys, assertToolId, fail, utf8ByteLength, validateOrganizationApiError } from './validation.js';

// Privacy: before the answer, an event carries only the stage, source kinds, counts of released items, and citations of
// items that passed the access check. Never queries, plans, notes, bodies, excerpts, scratchpad ids or hidden counts.

export const PERSON_ASK_PROGRESS_CONTENT_TYPE_V1 = 'text/event-stream';
/** Keeps proxies from timing out an idle stream. */
export const PERSON_ASK_PROGRESS_HEARTBEAT_MS_V1 = 10_000;
export const PERSON_ASK_PROGRESS_HEARTBEAT_V1 = ': keep-alive\n\n';
export const PERSON_ASK_RECEIPT_MAX_BYTES_V1 = 64 * 1024;
const PERSON_ASK_PROGRESS_EVENT_MAX_BYTES_V1 = PERSON_ANSWER_RESPONSE_MAX_BYTES_V4 + PERSON_ASK_RECEIPT_MAX_BYTES_V1 + 64 * 1024;
export const PERSON_ASK_PROGRESS_LINE_MAX_CHARS_V1 = PERSON_ASK_PROGRESS_EVENT_MAX_BYTES_V1 + 128 * 1024;
/** Transport: the only bound on a run's stream, since research has no step count. */
export const PERSON_ASK_PROGRESS_STREAM_MAX_BYTES_V1 = 16 * PERSON_ASK_PROGRESS_LINE_MAX_CHARS_V1;

export type PersonAskProgressStageV1 = 'searching' | 'reading' | 'checking_access' | 'writing';

/** From the request's server-selected catalog, never a selector the model wrote. */
export type PersonAskProgressSourceV3 =
  | { readonly kind: 'meetings' | 'documents' | 'follow_ups' | 'projects' | 'people' | 'tools' }
  | { readonly kind: 'tickets' | 'pages' | 'containers'; readonly tool_id: string };

export type PersonAskProgressItemV3 = PersonAnswerCitationV8;

interface PersonAskProgressStageEventV1 {
  readonly type: 'stage';
  readonly stage: PersonAskProgressStageV1;
  /** Items the research model is about to be given in full for the first time. */
  readonly pending?: number;
}

interface PersonAskProgressSearchedEventV3 {
  readonly type: 'searched';
  readonly sources: readonly PersonAskProgressSourceV3[];
  /** Counts only items no earlier read in the run gave research, so rows add up exactly. */
  readonly found: number;
}

/** Each item at most once a run, sent only after the access check of the call that gives its full text. */
interface PersonAskProgressReadEventV3 {
  readonly type: 'read';
  readonly items: readonly PersonAskProgressItemV3[];
}

/** Built only after the final access check passed. */
export interface PersonAskReceiptV3 {
  /** Distinct items research was shown, as a row or in full; never ones an open brought along. */
  readonly looked_through: number;
  /** Authority time from request to release, across restarted attempts. */
  readonly elapsed_ms: number;
  /** Read items may stop short of `looked_through`: the byte bound drops some. */
  readonly rows: readonly PersonAskReceiptRowV3[];
}
export type PersonAskReceiptRowV3 = PersonAskProgressSearchedEventV3 | PersonAskProgressReadEventV3;

interface PersonAskProgressAnswerEventV3 {
  readonly type: 'answer';
  readonly response: PersonAnswerResponseV8;
  readonly receipt: PersonAskReceiptV3;
}

interface PersonAskProgressErrorEventV1 {
  readonly type: 'error';
  readonly status: PersonAskProgressErrorStatusV1;
  readonly error: OrganizationApiErrorV1['error'];
}
export type PersonAskProgressErrorStatusV1 = 400 | 401 | 404 | 409 | 429 | 500 | 502 | 503;

export type PersonAskProgressStepEventV3 = PersonAskProgressStageEventV1 | PersonAskProgressSearchedEventV3 | PersonAskProgressReadEventV3;
export type PersonAskProgressTerminalEventV3 = PersonAskProgressAnswerEventV3 | PersonAskProgressErrorEventV1;
export type PersonAskProgressEventV3 = PersonAskProgressStepEventV3 | PersonAskProgressTerminalEventV3;

interface PersonAskProgressLineV3 {
  readonly ok: true;
  readonly progress: PersonAskProgressStepEventV3;
}
interface PersonAskProgressResultLineV3 {
  readonly ok: true;
  readonly result: PersonAnswerResponseV8;
  readonly receipt: PersonAskReceiptV3;
}

const STAGES: readonly string[] = ['searching', 'reading', 'checking_access', 'writing'];
const PLAIN_SOURCES: readonly string[] = ['meetings', 'documents', 'follow_ups', 'projects', 'people', 'tools'];
const TOOL_SOURCES: readonly string[] = ['tickets', 'pages', 'containers'];
const ERROR_STATUSES: readonly number[] = [400, 401, 404, 409, 429, 500, 502, 503];

function count(value: unknown, label: string, minimum = 0): number {
  if (!Number.isSafeInteger(value) || (value as number) < minimum) fail(`${label} is invalid`);
  return value as number;
}

function source(value: unknown): PersonAskProgressSourceV3 {
  const input = object(value, 'Ask progress source');
  if (PLAIN_SOURCES.includes(input.kind as string)) {
    assertExactKeys(input, ['kind'], 'Ask progress source');
    return Object.freeze({ kind: input.kind as 'meetings' | 'documents' | 'follow_ups' | 'projects' | 'people' | 'tools' });
  }
  if (!TOOL_SOURCES.includes(input.kind as string)) fail('Ask progress source kind is invalid');
  assertExactKeys(input, ['kind', 'tool_id'], 'Ask progress source');
  assertToolId(input.tool_id, 'Ask progress source tool_id');
  return Object.freeze({ kind: input.kind as 'tickets' | 'pages' | 'containers', tool_id: input.tool_id });
}

function searched(input: Record<string, unknown>, label: string): PersonAskProgressSearchedEventV3 {
  assertExactKeys(input, ['type', 'sources', 'found'], label);
  if (!Array.isArray(input.sources) || input.sources.length === 0) fail(`${label} sources is invalid`);
  const sources = input.sources.map(source);
  if (new Set(sources.map(value => canonicalJson(value))).size !== sources.length) fail(`${label} sources contains duplicates`);
  return Object.freeze({ type: 'searched', sources: Object.freeze(sources), found: count(input.found, `${label} found`) });
}

function read(input: Record<string, unknown>, label: string, seen: Set<string> = new Set()): PersonAskProgressReadEventV3 {
  assertExactKeys(input, ['type', 'items'], label);
  if (!Array.isArray(input.items) || input.items.length === 0) fail(`${label} items is invalid`);
  const items = input.items.map(item => validatePersonAnswerCitationV8(item));
  for (const item of items) {
    const key = canonicalJson(item.citation);
    if (seen.has(key)) fail(`${label} names an item twice`);
    seen.add(key);
  }
  return Object.freeze({ type: 'read', items: Object.freeze(items) });
}

function stepEvent(input: Record<string, unknown>): PersonAskProgressStepEventV3 {
  if (input.type === 'stage') {
    assertExactKeys(input, ['type', 'stage', ...(Object.hasOwn(input, 'pending') ? ['pending'] : [])], 'Ask progress stage');
    if (!STAGES.includes(input.stage as string)) fail('Ask progress stage is invalid');
    if (Object.hasOwn(input, 'pending') && input.stage !== 'reading') fail('Ask progress pending applies only to reading');
    return Object.freeze({ type: 'stage', stage: input.stage as PersonAskProgressStageV1, ...(Object.hasOwn(input, 'pending') ? { pending: count(input.pending, 'Ask progress pending', 1) } : {}) });
  }
  if (input.type === 'searched') return searched(input, 'Ask progress searched');
  if (input.type === 'read') return read(input, 'Ask progress read');
  fail('Ask progress event type is invalid');
}

function bounded<T>(value: T, maximum: number, label: string): T {
  if (canonicalJsonBytes(value).byteLength > maximum) fail(`${label} exceeds its JSON byte bound`);
  return value;
}

export function validatePersonAskProgressStepEventV3(value: unknown): PersonAskProgressStepEventV3 {
  return bounded(stepEvent(object(value, 'Ask progress event')), PERSON_ASK_PROGRESS_EVENT_MAX_BYTES_V1, 'Ask progress event');
}

export function validatePersonAskReceiptV3(value: unknown): PersonAskReceiptV3 {
  const input = object(value, 'Ask receipt');
  assertExactKeys(input, ['looked_through', 'elapsed_ms', 'rows'], 'Ask receipt');
  const lookedThrough = count(input.looked_through, 'Ask receipt looked_through');
  if (!Number.isSafeInteger(input.elapsed_ms) || (input.elapsed_ms as number) < 0) fail('Ask receipt elapsed_ms is invalid');
  if (!Array.isArray(input.rows)) fail('Ask receipt rows is invalid');
  const seen = new Set<string>();
  const rows = input.rows.map((value: unknown): PersonAskReceiptRowV3 => {
    const row = object(value, 'Ask receipt row');
    if (row.type === 'searched') return searched(row, 'Ask receipt row');
    if (row.type === 'read') return read(row, 'Ask receipt row', seen);
    fail('Ask receipt row type is invalid');
  });
  for (let index = 1; index < rows.length; index += 1) if (rows[index]!.type === rows[index - 1]!.type) fail('Ask receipt rows are not merged');
  if (lookedThrough < seen.size) fail('Ask receipt looked_through is less than the items it names');
  return bounded(Object.freeze({ looked_through: lookedThrough, elapsed_ms: input.elapsed_ms as number, rows: Object.freeze(rows) }), PERSON_ASK_RECEIPT_MAX_BYTES_V1, 'Ask receipt');
}

function streamEvent(value: unknown): PersonAskProgressEventV3 {
  const input = object(value, 'Ask progress event');
  if (input.type === 'answer') {
    assertExactKeys(input, ['type', 'response', 'receipt'], 'Ask progress answer');
    return bounded(Object.freeze({ type: 'answer', response: validatePersonAnswerResponseV8(input.response), receipt: validatePersonAskReceiptV3(input.receipt) }), PERSON_ASK_PROGRESS_EVENT_MAX_BYTES_V1, 'Ask progress answer');
  }
  if (input.type === 'error') {
    assertExactKeys(input, ['type', 'status', 'error'], 'Ask progress error');
    if (!ERROR_STATUSES.includes(input.status as number)) fail('Ask progress error status is invalid');
    const { error } = validateOrganizationApiError({ error: input.error });
    return Object.freeze({ type: 'error', status: input.status as PersonAskProgressErrorStatusV1, error: Object.freeze(error) });
  }
  return bounded(stepEvent(input), PERSON_ASK_PROGRESS_EVENT_MAX_BYTES_V1, 'Ask progress event');
}

/** `JSON.stringify` escapes newlines, so the frame is one data line. */
export function formatPersonAskProgressEventV3(event: PersonAskProgressEventV3): string {
  return `data: ${JSON.stringify(streamEvent(event))}\n\n`;
}

/** A step only shows the work, so one that breaks the contract is left out; the result never is. */
function receivedEvent(value: unknown): PersonAskProgressEventV3 | undefined {
  const { type } = object(value, 'Ask progress event');
  if (type === 'answer' || type === 'error') return streamEvent(value);
  try { return streamEvent(value); } catch { return undefined; }
}

interface PersonAskProgressDecoderV3 {
  push(text: string): readonly PersonAskProgressEventV3[];
  end(): void;
  /** The event lines so far, as the Authority counts them against PERSON_ASK_PROGRESS_STREAM_MAX_BYTES_V1. */
  bytes(): number;
}

export function createPersonAskProgressDecoderV3(onHeartbeat: () => void = () => undefined): PersonAskProgressDecoderV3 {
  let buffered = '';
  let data: string | undefined;
  let terminal = false;
  let bytes = 0;
  const line = (text: string, events: PersonAskProgressEventV3[]) => {
    if (text.includes('\r')) fail('Ask progress stream line is invalid');
    if (text === '') {
      if (data === undefined) return;
      let parsed: unknown;
      try { parsed = JSON.parse(data); } catch (error) { fail('Ask progress event is not JSON', error); }
      data = undefined;
      const event = receivedEvent(parsed);
      if (event === undefined) return;
      events.push(event);
      if (event.type === 'answer' || event.type === 'error') terminal = true;
      return;
    }
    if (terminal) fail('Ask progress stream continued after its result');
    if (text.startsWith(':')) return onHeartbeat();
    if (!text.startsWith('data: ') || data !== undefined) fail('Ask progress stream line is invalid');
    bytes += utf8ByteLength(text) + 1;
    data = text.slice('data: '.length);
  };
  return Object.freeze({
    push(text: string) {
      const events: PersonAskProgressEventV3[] = [];
      buffered += text;
      let newline = buffered.indexOf('\n');
      while (newline >= 0) {
        line(buffered.slice(0, newline), events);
        buffered = buffered.slice(newline + 1);
        newline = buffered.indexOf('\n');
      }
      if (buffered.length > PERSON_ASK_PROGRESS_LINE_MAX_CHARS_V1) fail('Ask progress stream line exceeds its bound');
      return Object.freeze(events);
    },
    end() {
      if (buffered !== '' || data !== undefined || !terminal) fail('Ask progress stream ended without its result');
    },
    bytes: () => bytes,
  });
}

export function validatePersonAskProgressLineV3(value: unknown): PersonAskProgressLineV3 {
  const input = object(value, 'Ask progress line');
  assertExactKeys(input, ['ok', 'progress'], 'Ask progress line');
  if (input.ok !== true) fail('Ask progress line is invalid');
  return Object.freeze({ ok: true, progress: validatePersonAskProgressStepEventV3(input.progress) });
}

export function validatePersonAskProgressResultLineV3(value: unknown): PersonAskProgressResultLineV3 {
  const input = object(value, 'Ask result line');
  assertExactKeys(input, ['ok', 'result', 'receipt'], 'Ask result line');
  if (input.ok !== true) fail('Ask result line is invalid');
  return Object.freeze({ ok: true, result: validatePersonAnswerResponseV8(input.result), receipt: validatePersonAskReceiptV3(input.receipt) });
}
