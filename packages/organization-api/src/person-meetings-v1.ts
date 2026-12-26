import { validateProjectIdV1 } from './project-context-v1.js';
import { asEnumerableRecord, assertExactKeys, assertTimestamp, isCalendarDay, utf8ByteLength, fail } from './validation.js';
import { PERSON_TOOL_COLLECTION_RESPONSE_MAX_BYTES_V1, PERSON_TOOL_REQUEST_MAX_BYTES_V1, type PersonToolHostV1 } from './person-tool-client.js';

export const PERSON_MEETINGS_PATH_V2 = '/v1/person/meetings';
export const PERSON_SYNTHETIC_MEETING_MAX_BYTES_V1 = 48 * 1024;
/** Explicit content kinds; submitting notes never manufactures a transcript. */
export interface PersonSyntheticMeetingV1 {
  readonly id: string; readonly title: string; readonly notes: string; readonly transcript: string;
  readonly started_at?: string; readonly ended_at?: string; readonly time_zone?: string;
}
/**
 * What a source imports by itself: nothing, the meetings the person captured, or one folder's. A watch's project is only a
 * suggestion; it grants no read.
 */
export type PersonMeetingWatchV2 = 'off' | 'mine' | 'folder';
export const CAPTURED_MEETING_ID = /^capture-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const CAPTURE_MODEL_TIMEOUT_MS = 5 * 60_000;
export const CAPTURE_REQUEST_BYTES = 512 * 1024;
export interface CaptureTurn { readonly offset_ms: number; readonly speaker: 'Microphone' | 'Call audio'; readonly text: string }
export interface CapturedMeeting {
  readonly id: string; readonly title: string; readonly turns: readonly CaptureTurn[];
  readonly started_at: string; readonly ended_at: string; readonly time_zone?: string;
}
export type PersonSubmittedMeetingV2 = PersonSyntheticMeetingV1 | CapturedMeeting;

export function validateCapturedMeeting(value: unknown): CapturedMeeting {
  const row = asEnumerableRecord(value, 'Captured meeting');
  assertExactKeys(row, ['id', 'title', 'turns', 'started_at', 'ended_at', ...('time_zone' in row ? ['time_zone'] : [])], 'Captured meeting');
  if (row.time_zone !== undefined) {
    text(row.time_zone, 100);
    try { new Intl.DateTimeFormat('en', { timeZone: row.time_zone }); } catch { fail('Invalid meeting time zone'); }
  }
  text(row.id); text(row.title, 200);
  assertTimestamp(row.started_at, 'Meeting start'); assertTimestamp(row.ended_at, 'Meeting end');
  if (!CAPTURED_MEETING_ID.test(row.id) || Date.parse(row.ended_at as string) < Date.parse(row.started_at as string)
      || !Array.isArray(row.turns) || !row.turns.length || utf8ByteLength(JSON.stringify(row)) > CAPTURE_REQUEST_BYTES) fail('Invalid captured meeting');
  let previous = -1;
  for (const value of row.turns) {
    const turn = asEnumerableRecord(value, 'Transcript turn');
    assertExactKeys(turn, ['offset_ms', 'speaker', 'text'], 'Transcript turn');
    if (typeof turn.offset_ms !== 'number' || !Number.isSafeInteger(turn.offset_ms) || turn.offset_ms < 0 || turn.offset_ms < previous ||
        (turn.speaker !== 'Microphone' && turn.speaker !== 'Call audio') ||
        typeof turn.text !== 'string' || !turn.text.trim() || /[\u0000-\u001f\u007f]/.test(turn.text)) fail('Invalid transcript turn');
    previous = turn.offset_ms;
  }
  return Object.freeze({ ...row }) as unknown as CapturedMeeting;
}
export interface CaptureTaskStatus {
  readonly context_id: string;
  readonly extracted: boolean;
  readonly items: readonly { readonly id: string; readonly state: 'draft' | 'sent' | 'dismissed' }[];
}
export interface SavedMeetingSummary { readonly context_id: string; readonly title: string; readonly summary: string }
/** Older saved suggestions precede the separate context field. */
export interface MeetingTask { readonly task: string; readonly context?: string; readonly owner: string; readonly due: string }
type Recap = Pick<SavedMeetingSummary, 'title' | 'summary'>;
export type PersonMeetingOperationV2 =
  | { readonly operation: 'capture_status'; readonly context_ids: readonly string[] }
  | { readonly operation: 'replay_summary'; readonly context_id: string }
  | { readonly operation: 'replay_tasks'; readonly context_id: string }
  | { readonly operation: 'share_summary'; readonly context_id: string; readonly project_id: string }
  | { readonly operation: 'draft_tasks'; readonly context_id: string }
  | { readonly operation: 'home' }
  /** `folder_id` null browses the person's own recent meetings. */
  | { readonly operation: 'browse'; readonly folder_id: string | null } | { readonly operation: 'open'; readonly meeting_id: string }
  /** `folder_id` is set exactly for `folder`; `off` names no project. */
  | { readonly operation: 'watch'; readonly watch: PersonMeetingWatchV2; readonly folder_id: string | null; readonly project_id: string | null; readonly settings_sha256: string; readonly retain: true }
  | { readonly operation: 'import'; readonly meeting_id: string; readonly project_id: string | null; readonly retain: true }
  | { readonly operation: 'submit'; readonly meeting: PersonSubmittedMeetingV2; readonly project_id: string | null; readonly retain: true }
  | { readonly operation: 'cancel_import'; readonly source_key: string; readonly meeting_id: string };
export type PersonMeetingRequestV2 = PersonMeetingOperationV2 & { readonly schema_version: 2; readonly tool_id: string };
export interface PersonMeetingRowV2 { readonly id: string; readonly title: string; readonly date: string }
export interface PersonMeetingHomeV2 {
  readonly connected: boolean; readonly email: string | null; readonly workspace: string | null;
  readonly folders: readonly { readonly id: string; readonly title: string; readonly count: number }[]; readonly settings_sha256: string;
  /** `project_id` is the watch's suggested project. */
  readonly sources: readonly { readonly source_key: string; readonly watch: PersonMeetingWatchV2; readonly folder_id: string | null; readonly project_id: string | null; readonly baseline: boolean; readonly pending_imports: readonly string[]; readonly checked_at: string | null; readonly error: string | null }[];
}
export interface PersonMeetingResultsV2 {
  home: PersonMeetingHomeV2; browse: { readonly meetings: readonly PersonMeetingRowV2[] };
  open: { readonly id: string; readonly title: string; readonly notes: string; readonly summary: string; readonly truncated: boolean };
  watch: { readonly status: 'saved' }; import: { readonly status: 'queued' }; cancel_import: { readonly status: 'cancelled' };
  submit: { readonly status: 'queued'; readonly meeting_id: string } | ({ readonly status: 'saved'; readonly meeting_id: string } & SavedMeetingSummary);
  capture_status: { readonly meetings: readonly CaptureTaskStatus[] };
  draft_tasks: CaptureTaskStatus;
  replay_summary: { readonly original: Recap; readonly regenerated: Recap };
  replay_tasks: { readonly original: readonly MeetingTask[] | null; readonly regenerated: readonly MeetingTask[] };
  share_summary: { readonly status: 'shared' };
}
const fields: Record<PersonMeetingOperationV2['operation'], readonly string[]> = {
  replay_summary: ['context_id'], replay_tasks: ['context_id'],
  share_summary: ['context_id','project_id'], capture_status: ['context_ids'], draft_tasks: ['context_id'],
  home: [], browse: ['folder_id'], open: ['meeting_id'],
  watch: ['watch', 'folder_id', 'project_id', 'settings_sha256', 'retain'], import: ['meeting_id', 'project_id', 'retain'],
  submit: ['meeting', 'project_id', 'retain'],
  cancel_import: ['source_key', 'meeting_id'],
};
const label = 'Personal meeting request';
const WATCHES: readonly unknown[] = ['off', 'mine', 'folder'];
/** A watch names its folder exactly when it watches one, and stopping names no project. */
function watchShape(watch: unknown, folder: unknown, project: unknown): boolean { return WATCHES.includes(watch) && (watch === 'folder') === (folder !== null) && (watch !== 'off' || project === null); }
function text(value: unknown, maximum = 256): asserts value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > maximum || /[\u0000-\u001f\u007f]/.test(value)) fail(label);
}
function digest(value: unknown): asserts value is string { text(value); if (!/^sha256:[a-f0-9]{64}$/.test(value)) fail('Invalid meeting digest'); }
export function validatePersonSyntheticMeetingV1(value: unknown): PersonSyntheticMeetingV1 {
  const row = asEnumerableRecord(value, 'Synthetic meeting');
  assertExactKeys(row, ['id', 'title', 'notes', 'transcript', ...['started_at', 'ended_at', 'time_zone'].filter(key => Object.hasOwn(row, key))], 'Synthetic meeting');
  if (row.started_at !== undefined) assertTimestamp(row.started_at, 'Synthetic meeting start');
  if (row.ended_at !== undefined) {
    assertTimestamp(row.ended_at, 'Synthetic meeting end');
    if (row.started_at === undefined || Date.parse(row.ended_at as string) < Date.parse(row.started_at as string)) fail('Invalid synthetic meeting time range');
  }
  if (row.time_zone !== undefined) {
    text(row.time_zone, 100);
    if (row.started_at === undefined) fail('Synthetic meeting time zone requires a start');
    try { new Intl.DateTimeFormat('en', { timeZone: row.time_zone }); } catch { fail('Invalid synthetic meeting time zone'); }
  }
  text(row.id, 128); text(row.title, 200);
  if (!/^synthetic-custom-[a-z0-9][a-z0-9-]*$/.test(row.id) || row.title.trim() !== row.title ||
      typeof row.notes !== 'string' || typeof row.transcript !== 'string' ||
      (!row.notes.trim() && !row.transcript.trim()) ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(row.notes + row.transcript) ||
      utf8ByteLength(JSON.stringify(row)) > PERSON_SYNTHETIC_MEETING_MAX_BYTES_V1) fail('Invalid synthetic meeting');
  return Object.freeze({ ...row }) as unknown as PersonSyntheticMeetingV1;
}
function validateMeetingOperationFields(row: Record<string, unknown>, operation: PersonMeetingOperationV2['operation']): void {
  for (const key of fields[operation]) {
    const item = row[key];
    if (key === 'context_ids') {
      if (!Array.isArray(item) || item.length > 200 || item.some(id => typeof id !== 'string' || !/^ctx_[0-9a-f]{64}$/.test(id))) fail(label);
    } else if (key === 'context_id') { if (typeof item !== 'string' || !/^ctx_[0-9a-f]{64}$/.test(item)) fail(label); }
    else if (key === 'retain') { if (item !== true) fail('Meeting retention consent is required'); }
    else if (key === 'meeting') { if (row.tool_id === 'desktop') validateCapturedMeeting(item); else validatePersonSyntheticMeetingV1(item); }
    else if (key === 'watch') { if (!WATCHES.includes(item)) fail(label); }
    else if ((key === 'project_id' || key === 'folder_id') && item === null) continue;
    else { text(item); if (key.endsWith('_sha256')) digest(item); }
  }
  if ('project_id' in row && row.project_id !== null) validateProjectIdV1(row.project_id);
  const captureOnly = ['capture_status', 'draft_tasks', 'share_summary', 'replay_summary', 'replay_tasks'].includes(operation);
  if (captureOnly && row.tool_id !== 'desktop') fail(label);
  if (operation === 'share_summary' && row.project_id === null) fail(label);
  if (row.tool_id === 'desktop' && !captureOnly && (operation !== 'submit' || row.project_id !== null || utf8ByteLength(JSON.stringify(row)) > CAPTURE_REQUEST_BYTES)) fail('Invalid desktop capture');
  if (operation === 'submit' && row.tool_id !== 'synthetic' && row.tool_id !== 'desktop') fail('Unavailable meeting source');
  if (operation === 'watch' && !watchShape(row.watch, row.folder_id, row.project_id)) fail(label);
}
export function validatePersonMeetingRequestV2(value: unknown): PersonMeetingRequestV2 {
  const row = asEnumerableRecord(value, label), operation = row.operation as PersonMeetingOperationV2['operation'];
  if (!Object.hasOwn(fields, operation) || row.schema_version !== 2) fail(label);
  assertExactKeys(row, ['schema_version', 'tool_id', 'operation', ...fields[operation]], label); text(row.tool_id, 64);
  validateMeetingOperationFields(row, operation);
  return Object.freeze({ ...row }) as PersonMeetingRequestV2;
}
/** Transport and UTF-8 bounds apply before parsing; typed response checks also run at the Authority. */
export function validatePersonMeetingResultV2<K extends keyof PersonMeetingResultsV2>(operation: K, value: unknown): PersonMeetingResultsV2[K] {
  const row = asEnumerableRecord(value, 'Personal meeting response');
  const keys = { home: ['connected','email','workspace','folders','settings_sha256','sources'], browse: ['meetings'], open: ['id','title','notes','summary','truncated'],
    watch: ['status'], import: ['status'], submit: row.status === 'saved' ? ['status','meeting_id','context_id','title','summary'] : ['status','meeting_id'], cancel_import: ['status'],
    share_summary: ['status'], capture_status: ['meetings'], draft_tasks: ['context_id','extracted','items'],
    replay_summary: ['original','regenerated'], replay_tasks: ['original','regenerated'] };
  assertExactKeys(row, keys[operation], 'Personal meeting response');
  const object = (value: unknown, keys: readonly string[], optional: readonly string[] = []) => {
    const item = asEnumerableRecord(value, 'Meeting response item');
    assertExactKeys(item, [...keys, ...optional.filter(key => Object.hasOwn(item, key))], 'Meeting response item');
    return item;
  };
  // No count or length of its own: the transport's response bound is the one bound.
  const ANY = Number.POSITIVE_INFINITY;
  const array = (value: unknown): unknown[] => { if (!Array.isArray(value)) fail('Invalid meeting collection'); return value; };
  const nullableText = (value: unknown) => { if (value !== null) text(value, ANY); };
  const project = (value: unknown) => validateProjectIdV1(value);
  const status = (value: unknown) => {
    const s = object(value, ['context_id','extracted','items']);
    if (typeof s.context_id !== 'string' || !/^ctx_[0-9a-f]{64}$/.test(s.context_id) || typeof s.extracted !== 'boolean') fail(label);
    for (const entry of array(s.items)) {
      const item = object(entry, ['id','state']);
      if (typeof item.id !== 'string' || !/^itm_[0-9a-f]{32}$/.test(item.id) || !['draft','sent','dismissed'].includes(String(item.state))) fail(label);
    }
  };
  if (operation === 'capture_status') array(row.meetings).forEach(status);
  if (operation === 'draft_tasks') status(row);
  if (operation === 'replay_summary') {
    for (const value of [row.original, row.regenerated]) {
      const recap = object(value, ['title', 'summary']);
      text(recap.title, 200);
      if (typeof recap.summary !== 'string' || !recap.summary.trim()) fail(label);
    }
  }
  if (operation === 'replay_tasks') {
    const plans = row.original === null ? [row.regenerated] : [row.original, row.regenerated];
    for (const plan of plans) for (const value of array(plan)) {
      const task = object(value, ['task', 'owner', 'due'], ['context']);
      text(task.task, ANY);
      if (typeof task.owner !== 'string' || ('context' in task && typeof task.context !== 'string') || (task.due !== '' && !isCalendarDay(task.due))) fail(label);
    }
  }
  if (operation === 'home') {
    if (typeof row.connected !== 'boolean') fail('Invalid meeting connection');
    nullableText(row.email); nullableText(row.workspace); digest(row.settings_sha256);
    for (const value of array(row.folders)) { const item = object(value, ['id','title','count']); text(item.id, ANY); text(item.title, ANY); if (!Number.isSafeInteger(item.count) || (item.count as number) < 0) fail('Invalid folder count'); }
    for (const value of array(row.sources)) {
      const item = object(value, ['source_key','watch','folder_id','project_id','baseline','pending_imports','checked_at','error']);
      text(item.source_key); nullableText(item.folder_id); if (item.project_id !== null) project(item.project_id); nullableText(item.error);
      if (!watchShape(item.watch, item.folder_id, item.project_id)) fail('Invalid meeting watch');
      if (typeof item.baseline !== 'boolean') fail('Invalid folder baseline'); if (item.checked_at !== null) assertTimestamp(item.checked_at, 'Meeting check timestamp');
      for (const id of array(item.pending_imports)) text(id, ANY);
    }
  }
  if (operation === 'browse') for (const value of array(row.meetings)) { const item = object(value, ['id','title','date']); text(item.id, ANY); text(item.title, ANY); text(item.date, ANY); }
  if (operation === 'open') {
    text(row.id, ANY); text(row.title, ANY);
    if (typeof row.notes !== 'string' || typeof row.summary !== 'string' || typeof row.truncated !== 'boolean') fail('Invalid meeting preview');
  }
  const statuses = { share_summary: ['shared'], watch: ['saved'], import: ['queued'], submit: ['queued','saved'], cancel_import: ['cancelled'] };
  if (operation === 'submit') {
    if (row.status === 'saved') {
      if (typeof row.context_id !== 'string' || !/^ctx_[0-9a-f]{64}$/.test(row.context_id) || typeof row.summary !== 'string' || !row.summary.trim()) fail(label);
      text(row.title, 200);
    }
    text(row.meeting_id, 128);
    if (!CAPTURED_MEETING_ID.test(row.meeting_id) && !/^synthetic-custom-[a-z0-9][a-z0-9-]*$/.test(row.meeting_id)) fail('Invalid submitted meeting id');
  }
  if (operation in statuses && !(statuses[operation as keyof typeof statuses] as readonly unknown[]).includes(row.status)) fail('Invalid meeting outcome');
  return Object.freeze({ ...row }) as unknown as PersonMeetingResultsV2[K];
}
export function personMeetingCommandV2<K extends PersonMeetingOperationV2['operation']>(host: PersonToolHostV1, request: PersonMeetingRequestV2 & { readonly operation: K }): Promise<PersonMeetingResultsV2[K]> {
  // Desktop capture carries both timestamped audio tracks in one authenticated request.
  return host.withToolSession(session => session.transport.json({ path: PERSON_MEETINGS_PATH_V2, body: validatePersonMeetingRequestV2(request), validate_request: validatePersonMeetingRequestV2,
    validate_response: value => validatePersonMeetingResultV2(request.operation, value), maximum_request_bytes: request.tool_id === 'desktop' ? CAPTURE_REQUEST_BYTES : PERSON_TOOL_REQUEST_MAX_BYTES_V1, maximum_response_bytes: PERSON_TOOL_COLLECTION_RESPONSE_MAX_BYTES_V1, timeout_ms: request.tool_id === 'desktop' && ['submit', 'draft_tasks', 'replay_summary', 'replay_tasks'].includes(request.operation) ? CAPTURE_MODEL_TIMEOUT_MS : 75_000 }));
}
