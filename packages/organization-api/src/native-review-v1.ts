import { asRecord, assertExactKeys, assertId, fail } from './validation.js';

export const NATIVE_REVIEW_PATH_V1 = '/v1/person/native-reviews';
export type NativeCommand = { action: 'open' } | { action: 'choose' | 'approve' | 'discard'; id: string }
  | { action: 'correct'; id: string; values: Record<string, string> };
export interface NativeView {
  kind: 'choose' | 'form' | 'draft' | 'saved' | 'message';
  title: string;
  detail: string;
  id?: string;
  choices?: { id: string; label: string }[];
  lines?: string[];
  fields?: { key: string; label: string; value: string; options?: { value: string; label: string }[] }[];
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
function id(v: unknown): void {
  if (typeof v !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v)) fail('Invalid review identifier');
}
function strings(values: unknown[]): void {
  if (values.some(v => typeof v !== 'string' || v.length > 48000)) fail('Invalid review text');
}
export function nativeCommand(value: unknown): NativeCommand {
  const r = asRecord(value, 'Review action');
  if (r.action === 'open') assertExactKeys(r, ['action'], 'Open');
  else {
    id(r.id);
    if (r.action === 'correct') {
      assertExactKeys(r, ['action', 'id', 'values'], 'Correct');
      const fields = asRecord(r.values, 'Corrections');
      strings(Object.values(fields));
      if (Object.keys(fields).some(k => !/^[a-z0-9]{1,12}$/.test(k))) fail('Invalid field');
    } else {
      assertExactKeys(r, ['action', 'id'], 'Review');
      if (r.action !== 'choose' && r.action !== 'approve' && r.action !== 'discard') fail('Invalid review action');
    }
  }
  return value as NativeCommand;
}
export function nativeView(value: unknown): NativeView {
  const r = asRecord(value, 'Review');
  if (typeof r.kind !== 'string' || !['choose', 'form', 'draft', 'saved', 'message'].includes(r.kind)) fail('Invalid review');
  strings([r.title, r.detail]);
  if (r.id !== undefined || ['choose', 'draft', 'form'].includes(r.kind)) id(r.id);
  if (r.kind === 'choose' && (!Array.isArray(r.choices) || !r.choices.length)) fail('Missing destinations');
  const view: NativeView = { kind: r.kind as NativeView['kind'], title: String(r.title), detail: String(r.detail) };
  if (typeof r.id === 'string') view.id = r.id;
  if (r.lines !== undefined) {
    if (!Array.isArray(r.lines)) fail('Invalid change list');
    strings(r.lines);
    view.lines = r.lines as string[];
  }
  if (r.kind === 'draft' && !view.lines?.length) fail('Missing changes');
  if (r.choices !== undefined) {
    if (!Array.isArray(r.choices) || r.kind !== 'choose') fail('Invalid destinations');
    view.choices = r.choices.map((item: unknown) => {
      const choice = asRecord(item, 'Destination');
      id(choice.id);
      strings([choice.label]);
      return { id: String(choice.id), label: String(choice.label) };
    });
  }
  if (r.fields !== undefined) {
    if (!Array.isArray(r.fields)) fail('Invalid fields');
    view.fields = r.fields.map((item: unknown) => {
      const field = asRecord(item, 'Field');
      strings([field.key, field.label, field.value]);
      if (!/^[a-z0-9]{1,12}$/.test(String(field.key))) fail('Invalid field key');
      const entry = { key: String(field.key), label: String(field.label), value: String(field.value) };
      if (field.options === undefined) return entry;
      if (!Array.isArray(field.options)) fail('Invalid field options');
      return { ...entry, options: field.options.map((option: unknown) => {
        const item = asRecord(option, 'Field option');
        strings([item.value, item.label]);
        return { value: String(item.value), label: String(item.label) };
      }) };
    });
    if (new Set(view.fields.map(f => f.key)).size !== view.fields.length) fail('Duplicate field');
  }
  return view;
}
export function nativeExchange(value: unknown): NativeExchange {
  const r = asRecord(value, 'Review exchange');
  if (r.op !== 'poll') id(r.request_id);
  if (r.op === 'poll' || r.op === 'complete') id(r.worker);
  switch (r.op) {
    case 'submit':
      assertExactKeys(r, ['op', 'request_id', 'context_id', 'command'], 'Submit');
      if (typeof r.context_id !== 'string' || !/^ctx_[0-9a-f]{64}$/.test(r.context_id)) fail('Invalid note');
      nativeCommand(r.command);
      break;
    case 'check': assertExactKeys(r, ['op', 'request_id'], 'Check'); break;
    case 'poll': assertExactKeys(r, ['op', 'worker'], 'Poll'); break;
    case 'complete':
      assertExactKeys(r, ['op', 'worker', 'request_id', 'view'], 'Complete');
      return { op: r.op, worker: String(r.worker), request_id: String(r.request_id), view: nativeView(r.view) };
    default: fail('Invalid exchange');
  }
  return value as NativeExchange;
}
export function nativeReply(value: unknown): NativeReply {
  const r = asRecord(value, 'Review response');
  assertId(r.organization_id, 'org', 'organization_id');
  assertId(r.membership_id, 'mem', 'membership_id');
  if (r.status === 'work') nativeExchange({ ...asRecord(r.job, 'Job'), op: 'submit' });
  else if (r.status === 'done') nativeView(r.view);
  else if (r.status !== 'waiting' && r.status !== 'idle' && r.status !== 'expired') fail('Invalid review result');
  return value as NativeReply;
}
