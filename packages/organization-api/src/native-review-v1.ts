import { validatePersonUpdateRequestId as id, validatePersonUploadContextId } from './person-updates.js';
import { asRecord, assertExactKeys, assertId, fail } from './validation.js';

export const NATIVE_REVIEW_PATH_V1 = '/v1/person/native-reviews';
export const NATIVE_REVIEW_MAX_BYTES = 60_000;

export type NativeCommand = { action: 'open' } | { action: 'choose' | 'approve' | 'discard'; id: string }
  | { action: 'correct'; id: string; values: Record<string, string> };
export interface NativeView {
  kind: 'choose' | 'form' | 'draft' | 'saved' | 'message';
  title: string;
  detail: string;
  id?: string;
  choices?: { id: string; label: string }[];
  lines?: string[];
  fields?: { key: string; label: string; value: string; suggestion?: string; options?: { value: string; label: string }[] }[];
}
export interface NativeJob { request_id: string; context_id: string; command: NativeCommand }
export type NativeExchange = ({ op: 'submit' } & NativeJob) | { op: 'check'; request_id: string }
  | { op: 'poll'; worker: string } | { op: 'complete'; worker: string; request_id: string; view: NativeView };
export interface NativeReply {
  organization_id: string;
  membership_id: string;
  status: 'waiting' | 'idle' | 'work' | 'done' | 'expired';
  job?: NativeJob;
  view?: NativeView;
}

function text(value: unknown): string {
  if (typeof value !== 'string' || value.length > 48_000) fail('Invalid review text');
  return value;
}

function fieldKey(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-z0-9]{1,12}$/.test(value)) fail('Invalid field key');
  return value;
}

export function nativeCommand(value: unknown): NativeCommand {
  const r = asRecord(value, 'Review action');
  switch (r.action) {
    case 'open':
      assertExactKeys(r, ['action'], 'Open');
      return { action: r.action };
    case 'correct': {
      assertExactKeys(r, ['action', 'id', 'values'], 'Correct');
      const fields = asRecord(r.values, 'Corrections');
      const values = Object.fromEntries(Object.keys(fields).sort().map(key => [fieldKey(key), text(fields[key])]));
      return { action: r.action, id: id(r.id), values };
    }
    case 'choose':
    case 'approve':
    case 'discard':
      assertExactKeys(r, ['action', 'id'], 'Review');
      return { action: r.action, id: id(r.id) };
    default: fail('Invalid review action');
  }
}

function reviewField(value: unknown, form: boolean) {
  const field = asRecord(value, 'Field');
  const entry: NonNullable<NativeView['fields']>[number] = { key: fieldKey(field.key), label: text(field.label), value: text(field.value) };
  if (field.suggestion !== undefined) {
    if (!form || entry.value !== '' || !text(field.suggestion).trim()) fail('Unexpected suggestion');
    entry.suggestion = text(field.suggestion);
  }
  if (field.options === undefined) return entry;
  if (!Array.isArray(field.options)) fail('Invalid field options');
  const options = field.options.map((option: unknown) => {
    const item = asRecord(option, 'Field option');
    return { value: text(item.value), label: text(item.label) };
  });
  return { ...entry, options };
}

export function nativeView(value: unknown): NativeView {
  const r = asRecord(value, 'Review');
  const { kind } = r;
  if (kind !== 'choose' && kind !== 'form' && kind !== 'draft' && kind !== 'saved' && kind !== 'message') fail('Invalid review');
  const view: NativeView = { kind, title: text(r.title), detail: text(r.detail) };
  if (!view.title.trim()) fail('Missing review title');
  if (kind === 'saved' || kind === 'message') {
    if (r.id !== undefined) fail('Unexpected review identifier');
  } else view.id = id(r.id);
  if (r.lines !== undefined) {
    if (!Array.isArray(r.lines)) fail('Invalid change list');
    view.lines = r.lines.map(text);
  }
  if ((kind === 'draft' || kind === 'saved') && !view.lines?.some(line => line.trim())) fail('Missing changes');
  if (kind === 'choose') {
    if (!Array.isArray(r.choices) || !r.choices.length) fail('Missing destinations');
    view.choices = r.choices.map((item: unknown) => {
      const choice = asRecord(item, 'Destination');
      return { id: id(choice.id), label: text(choice.label) };
    });
  } else if (r.choices !== undefined) fail('Unexpected destinations');
  if (r.fields !== undefined) {
    if (!Array.isArray(r.fields) || (kind !== 'draft' && kind !== 'form')) fail('Invalid fields');
    view.fields = r.fields.map(field => reviewField(field, kind === 'form'));
    if (new Set(view.fields.map(f => f.key)).size !== view.fields.length) fail('Duplicate field');
  }
  if (kind === 'form' && !view.fields?.length) fail('Missing fields');
  return view;
}

function job(r: Record<string, unknown>): NativeJob {
  return { request_id: id(r.request_id), context_id: validatePersonUploadContextId(r.context_id), command: nativeCommand(r.command) };
}

export function nativeExchange(value: unknown): NativeExchange {
  const r = asRecord(value, 'Review exchange');
  switch (r.op) {
    case 'submit':
      assertExactKeys(r, ['op', 'request_id', 'context_id', 'command'], 'Submit');
      return { op: r.op, ...job(r) };
    case 'check':
      assertExactKeys(r, ['op', 'request_id'], 'Check');
      return { op: r.op, request_id: id(r.request_id) };
    case 'poll':
      assertExactKeys(r, ['op', 'worker'], 'Poll');
      return { op: r.op, worker: id(r.worker) };
    case 'complete':
      assertExactKeys(r, ['op', 'worker', 'request_id', 'view'], 'Complete');
      return { op: r.op, worker: id(r.worker), request_id: id(r.request_id), view: nativeView(r.view) };
    default: fail('Invalid exchange');
  }
}

export function nativeReply(value: unknown): NativeReply {
  const r = asRecord(value, 'Review response');
  assertId(r.organization_id, 'org', 'organization_id');
  assertId(r.membership_id, 'mem', 'membership_id');
  const account = { organization_id: text(r.organization_id), membership_id: text(r.membership_id) };
  const keys = ['organization_id', 'membership_id', 'status'];
  const { status } = r;
  if (status === 'work') {
    assertExactKeys(r, [...keys, 'job'], 'Review job');
    const work = asRecord(r.job, 'Job');
    assertExactKeys(work, ['request_id', 'context_id', 'command'], 'Job');
    return { ...account, status, job: job(work) };
  }
  if (status === 'done') {
    assertExactKeys(r, [...keys, 'view'], 'Review result');
    return { ...account, status, view: nativeView(r.view) };
  }
  if (status !== 'waiting' && status !== 'idle' && status !== 'expired') fail('Invalid review result');
  assertExactKeys(r, keys, 'Review status');
  return { ...account, status };
}
