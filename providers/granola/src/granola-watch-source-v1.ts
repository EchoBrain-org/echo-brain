import { canonicalJson } from '@echo-brain/federation-protocol';
import type { AdapterOperationContext, MeetingDocument, MeetingSourceAdapter } from '@echo-brain/organization-processing/core';
import type { AdmittedMeetingSourceCursorPolicyV1 } from '@echo-brain/organization-processing/admitted-meeting-processing/admitted-meeting-source-cursor-policy-v1';
import type { GranolaPersonConnectionV1 } from './granola-person-connection-v1.js';
import { GRANOLA_ID_V1, GRANOLA_PERSON_PROVIDER_V1, GRANOLA_TIMESTAMP_V1, granolaMcpMeetingContentV1, granolaMeetingUnreadableV1, granolaTranscriptPendingV1 } from './granola-mcp-v1.js';
import { granolaLegacyWatchRevisionV1, normalizeGranolaMeetingV1 } from './granola-meeting-normalizer-v1.js';

type GranolaWatchModeV1 = 'off' | 'mine' | 'folder';
/** As the Authority stores it: `folder_id` is set exactly when `watch` is `folder`. */
export interface GranolaWatchV1 { readonly watch: GranolaWatchModeV1; readonly folder_id: string | null }
export interface GranolaCheckpointV1 {
  readonly mode: GranolaWatchModeV1; readonly folder: string | null; readonly baseline: boolean;
  /** UTC instant of the last watch change, null before any. */
  readonly since: string | null;
  /** By meeting id: its `updated_at` as a UTC instant, else its content revision, else UNREADABLE. */
  readonly seen: Readonly<Record<string, string>>;
  readonly manual: readonly string[];
  readonly retry_after?: Readonly<Record<string, string>>;
}
const prefix = 'granola-watch-v1:';
/** Each pass lists the whole window and stores one mark per meeting in it, so the window must be bounded. */
const WINDOW_DAYS = 30;
/** A meeting changed this recently may still be recording. */
const SETTLE_MS = 10 * 60_000;
const DAY_MS = 86_400_000;
const MARK = /^sha256:[a-f0-9]{64}$/;
/** Marks a baseline meeting that could not be read: there is no revision to compare a later edit with. */
const UNREADABLE = `sha256:${'0'.repeat(64)}`;
const RETRY_MS = 10 * 60_000;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const isInstant = (value: unknown): value is string => typeof value === 'string' && INSTANT.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
/** A UTC instant, so a changed time zone offset is no edit. */
function instant(value: string | undefined): string | undefined {
  const time = value !== undefined && GRANOLA_TIMESTAMP_V1.test(value) ? Date.parse(value) : Number.NaN;
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined;
}
export function readGranolaCheckpointV1(cursor: string): GranolaCheckpointV1 {
  const fail: () => never = () => GRANOLA_PERSON_PROVIDER_V1.failure('invalid_request');
  if (!cursor.startsWith(prefix)) fail();
  let value: unknown;
  try { value = JSON.parse(cursor.slice(prefix.length)); } catch { fail(); }
  const row = GRANOLA_PERSON_PROVIDER_V1.record(value);
  if (!['baseline,folder,manual,mode,seen,since', 'baseline,folder,manual,mode,retry_after,seen,since'].includes(Object.keys(row).sort().join(',')) || !['off', 'mine', 'folder'].includes(row.mode as string) || typeof row.baseline !== 'boolean'
    || (row.mode === 'folder' ? typeof row.folder !== 'string' || !GRANOLA_ID_V1.test(row.folder) : row.folder !== null) || (row.mode === 'off' && row.baseline)
    || (row.since !== null && !isInstant(row.since))) fail();
  const manual = GRANOLA_PERSON_PROVIDER_V1.array(row.manual, Number.MAX_SAFE_INTEGER);
  if (manual.some(id => typeof id !== 'string' || !GRANOLA_ID_V1.test(id)) || new Set(manual).size !== manual.length) fail();
  const seen = Object.entries(GRANOLA_PERSON_PROVIDER_V1.record(row.seen));
  if (seen.some(([key, mark]) => !GRANOLA_ID_V1.test(key) || !(isInstant(mark) || (typeof mark === 'string' && MARK.test(mark))))
    || (!row.baseline && seen.length !== 0)) fail();
  if (row.retry_after !== undefined) {
    const retry = Object.entries(GRANOLA_PERSON_PROVIDER_V1.record(row.retry_after));
    if (retry.some(([key, time]) => !GRANOLA_ID_V1.test(key) || !isInstant(time))) fail();
  }
  return row as unknown as GranolaCheckpointV1;
}
export function writeGranolaCheckpointV1(checkpoint: GranolaCheckpointV1): string { const cursor = prefix + canonicalJson(checkpoint); readGranolaCheckpointV1(cursor); return cursor; }
export function granolaWatchInitialCursorV1(watch: GranolaWatchV1 = { watch: 'off', folder_id: null }): string {
  return writeGranolaCheckpointV1({ mode: watch.watch, folder: watch.folder_id, baseline: false, since: null, seen: {}, manual: [] });
}
export const GRANOLA_PERSONAL_CHECKPOINT_CODEC_V1 = Object.freeze({
  read: readGranolaCheckpointV1, write: writeGranolaCheckpointV1, initial: () => granolaWatchInitialCursorV1(),
  watch: (checkpoint: GranolaCheckpointV1, watch: GranolaWatchV1, at: string): GranolaCheckpointV1 => ({ mode: watch.watch, folder: watch.folder_id, baseline: false, since: at, seen: {}, manual: checkpoint.manual }),
  forgetCancelled(checkpoint: GranolaCheckpointV1, cancelled: readonly string[]): GranolaCheckpointV1 {
    const { retry_after, ...rest } = checkpoint;
    const retry = Object.fromEntries(Object.entries(retry_after ?? {}).filter(([id]) => !cancelled.includes(id)));
    return { ...rest, ...(Object.keys(retry).length === 0 ? {} : { retry_after: retry }) };
  },
  acquisitionStatus(checkpoint: GranolaCheckpointV1): string | null {
    const waiting = Object.keys(checkpoint.retry_after ?? {}).length;
    if (waiting === 0) return null;
    return `Granola could not give ${waiting === 1 ? '1 meeting' : `${waiting} meetings`} yet. ECHO tries again within 10 minutes.`;
  },
  ready: (checkpoint: GranolaCheckpointV1): boolean => checkpoint.baseline,
});
const day = (time: number) => new Date(time).toISOString().slice(0, 10);
/** Through tomorrow, so that today's meetings are in it in any time zone. */
export function granolaWatchWindowV1(now: number): { readonly from_date: string; readonly to_date: string } {
  return { from_date: day(now - WINDOW_DAYS * DAY_MS), to_date: day(now + DAY_MS) };
}
export const GRANOLA_WATCH_CURSOR_POLICY_V1: AdmittedMeetingSourceCursorPolicyV1 = Object.freeze({
  source_adapter_id: 'granola-person-mcp', assert_live_cursor(cursor: string) { readGranolaCheckpointV1(cursor); },
});
type FullSession = Awaited<ReturnType<GranolaPersonConnectionV1['open']>>;
export interface GranolaWatchReadSessionV1 {
  readonly identity: MeetingSourceAdapter['identity'];
  readonly api: Pick<FullSession['api'], 'meeting' | 'transcript'>;
  current(): void;
  verify(): Promise<unknown>;
  window: FullSession['window'];
}

/** The durable checkpoint must hold no meeting text. */
export class GranolaWatchSourceV1 implements MeetingSourceAdapter {
  private fence: (() => void) | undefined;
  constructor(readonly identity: MeetingSourceAdapter['identity'], private readonly watch: GranolaWatchV1,
    private readonly open: (signal?: AbortSignal) => Promise<GranolaWatchReadSessionV1>, private readonly requireMapping: () => void,
    private readonly now: () => number = Date.now) {
    granolaWatchInitialCursorV1(watch);
  }
  /** Authority calls this again inside its source-custody transaction. */
  requireCurrent(): void {
    this.requireMapping();
    if (this.fence === undefined) throw new Error('Granola observation has not been authorized');
    this.fence();
  }
  async pull(request: Parameters<MeetingSourceAdapter['pull']>[0], operation?: AdapterOperationContext): ReturnType<MeetingSourceAdapter['pull']> {
    this.requireMapping();
    const checkpoint = readGranolaCheckpointV1(request.cursor ?? granolaWatchInitialCursorV1(this.watch));
    if (checkpoint.mode !== this.watch.watch || checkpoint.folder !== this.watch.folder_id) GRANOLA_PERSON_PROVIDER_V1.failure('stale_access_state');
    const session = await this.open(operation?.signal);
    if (session.identity.adapter_id !== this.identity.adapter_id || session.identity.version !== this.identity.version ||
        (session.identity.instance_id !== this.identity.instance_id && !this.identity.instance_id.startsWith(session.identity.instance_id + '-'))) GRANOLA_PERSON_PROVIDER_V1.failure('stale_access_state');
    this.fence = session.current;
    const now = this.now();
    const { retry_after, ...previous } = checkpoint;
    const retry: Record<string, string> = { ...retry_after };
    const readEligible = async (id: string, previousMark?: string) => {
      if (Date.parse(retry[id] ?? '') > now) return undefined;
      const read = await this.attempt(session, id, operation, previousMark);
      if (read === undefined) retry[id] = new Date(now + RETRY_MS).toISOString();
      else delete retry[id];
      return read;
    };
    const finish = async (state: GranolaCheckpointV1, meeting?: MeetingDocument) => {
      await session.verify(); this.requireCurrent();
      return { meetings: meeting === undefined ? [] : [meeting], next_cursor: writeGranolaCheckpointV1({
        ...state, ...(Object.keys(retry).length === 0 ? {} : { retry_after: retry }),
      }) };
    };
    const priority = (id: string) => retry[id] === undefined ? 0 : Date.parse(retry[id]!);
    for (const id of [...checkpoint.manual].sort((a, b) => priority(a) - priority(b))) {
      const meeting = await readEligible(id);
      if (meeting !== undefined) return finish({ ...previous, manual: checkpoint.manual.filter(other => other !== id) }, meeting.document);
    }
    if (checkpoint.mode === 'off') {
      for (const id of Object.keys(retry)) if (!checkpoint.manual.includes(id)) delete retry[id];
      return checkpoint.manual.length || retry_after ? finish(previous) : { meetings: [] };
    }
    const listed = [...await session.window({ mode: checkpoint.mode, folder: checkpoint.folder, ...granolaWatchWindowV1(now) })].reverse();
    this.requireCurrent();
    const eligible = new Set([...checkpoint.manual, ...listed.map(meeting => meeting.id)]);
    for (const id of Object.keys(retry)) if (!eligible.has(id)) delete retry[id];
    const seen: Record<string, string> = {};
    let selected: MeetingDocument | undefined;
    if (!checkpoint.baseline) {
      // Imports nothing: a meeting changed since the watch did stays unrecorded, so a later pass imports it.
      const since = checkpoint.since === null ? Number.POSITIVE_INFINITY : Date.parse(checkpoint.since);
      for (const meeting of listed) {
        const at = instant(meeting.updated_at);
        if (at === undefined) {
          const created = instant(meeting.created_at);
          if (created !== undefined && Date.parse(created) >= since) continue;
          const read = await readEligible(meeting.id);
          seen[meeting.id] = read?.document.provenance.canonical_revision ?? UNREADABLE;
        }
        else if (Date.parse(at) < since) seen[meeting.id] = at;
      }
    } else {
      for (const meeting of listed) { const mark = checkpoint.seen[meeting.id]; if (mark !== undefined) seen[meeting.id] = mark; }

      for (const meeting of listed.sort((a, b) => priority(a.id) - priority(b.id))) {
        if (checkpoint.manual.includes(meeting.id)) continue;
        const at = instant(meeting.updated_at);
        if (at !== undefined && (seen[meeting.id] === at || Date.parse(at) > now - SETTLE_MS)) continue;
        // Without a readable updated_at, only the content tells an edit apart.
        const read = await readEligible(meeting.id, seen[meeting.id]);
        if (read === undefined) continue;
        const mark = at ?? read.document.provenance.canonical_revision;
        const previousMark = seen[meeting.id];
        seen[meeting.id] = mark;
        // A meeting unreadable at the baseline is history, unless its timestamp proves a later edit.
        if (read.unchanged || previousMark === read.document.provenance.canonical_revision || previousMark === mark || (previousMark === UNREADABLE &&
          (at === undefined || checkpoint.since === null || at < checkpoint.since))) continue;
        selected = read.document; break;
      }
    }
    return finish({ ...previous, baseline: true, seen }, selected);
  }
  /** Defers only a failure of this one meeting: revocation and outages must fail the pull. */
  private async attempt(session: GranolaWatchReadSessionV1, id: string, operation?: AdapterOperationContext, previousMark?: string) {
    try {
      this.requireCurrent(); operation?.signal.throwIfAborted();
      const detail = await session.api.meeting(id, operation?.signal);
      const transcript = await session.api.transcript(id, operation?.signal);
      const input = granolaMcpMeetingContentV1(detail, transcript);
      const document = normalizeGranolaMeetingV1(input, this.identity, new Date(this.now()).toISOString());
      // A saved cursor can hold the older projection's revision; a mapper change is not an edit by the person.
      const unchanged = previousMark !== undefined && previousMark !== document.provenance.canonical_revision && previousMark !== UNREADABLE &&
        MARK.test(previousMark) && previousMark === granolaLegacyWatchRevisionV1(input);
      return { document, unchanged };
    } catch (error) {
      if (granolaTranscriptPendingV1(error) || granolaMeetingUnreadableV1(error)) return undefined;
      throw error;
    }
  }
}
