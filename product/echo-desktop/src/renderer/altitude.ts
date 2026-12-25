import type { OpenItemView } from '../shared/protocol.js';

const UNSENT_DAYS = 1;
const OPEN_DAYS = 3;
const OFF_TRACK_DAYS = 7;
const OFF_TRACK_COUNT = 3;
/** Host capacity. */
export const PROJECT_READS_AT_ONCE = 4;

const DAY_MS = 86_400_000;

export type Health = 'on' | 'risk' | 'off';

const waiting = (item: OpenItemView) => item.state === 'unsent' || item.state === 'open';

export function waitingSince(item: OpenItemView): string | null {
  if (item.state === 'unsent') return item.created_at;
  if (item.state !== 'open') return null;
  const moved = [item.sent_at, item.state_set_at].filter((at): at is string => at !== null).sort();
  return moved.at(-1) ?? item.created_at;
}

function waitedMs(item: OpenItemView, now: number): number | null {
  const since = waitingSince(item);
  return since === null ? null : Math.max(0, now - Date.parse(since));
}

export function waitedDays(item: OpenItemView, now: number): number | null {
  const elapsed = waitedMs(item, now);
  return elapsed === null ? null : Math.floor(elapsed / DAY_MS);
}

/** `match: 'approver'` is ECHO's fallback when it found no owner. */
export function unowned(item: OpenItemView): boolean {
  return item.owner.match === 'approver' || item.waits_on === 'leads';
}

export function needsAttention(item: OpenItemView, now: number): boolean {
  if (!waiting(item)) return false;
  if (unowned(item)) return true;
  const elapsed = waitedMs(item, now)!;
  return elapsed > (item.state === 'unsent' ? UNSENT_DAYS : OPEN_DAYS) * DAY_MS;
}

export function overdue(item: OpenItemView, now: number): boolean {
  return (waitedMs(item, now) ?? 0) > OFF_TRACK_DAYS * DAY_MS;
}

export interface Face { membership_id: string; name: string; needs: boolean }

interface Rollup {
  done: number;
  total: number;
  needs: number;
  health: Health;
  oldest: number | null;
  faces: Face[];
  reason: OpenItemView | null;
}

function faces(rows: readonly OpenItemView[], now: number): Face[] {
  const byId = new Map<string, Face>();
  for (const item of rows) {
    if (unowned(item) || item.state === 'not_relevant') continue;
    const face = byId.get(item.owner.membership_id) ?? { membership_id: item.owner.membership_id, name: item.owner.name, needs: false };
    face.needs ||= needsAttention(item, now);
    byId.set(item.owner.membership_id, face);
  }
  return [...byId.values()].sort((a, b) => Number(b.needs) - Number(a.needs));
}

/** `rows` can leave out done ones, which only `counts` then covers. */
export function rollup(rows: readonly OpenItemView[], counts: { unsent: number; open: number; done: number } | null, now: number): Rollup {
  const kept = rows.filter(item => item.state !== 'not_relevant');
  const flagged = kept.filter(item => needsAttention(item, now));
  const waits = kept.flatMap(item => { const days = waitedDays(item, now); return days === null ? [] : [days]; });
  const late = flagged.some(item => overdue(item, now));
  return {
    done: counts ? counts.done : kept.filter(item => item.state === 'done').length,
    total: counts ? counts.unsent + counts.open + counts.done : kept.length,
    needs: flagged.length,
    health: late || flagged.length >= OFF_TRACK_COUNT ? 'off' : flagged.length > 0 ? 'risk' : 'on',
    oldest: waits.length === 0 ? null : Math.max(...waits),
    faces: faces(kept, now),
    reason: flagged.reduce<OpenItemView | null>((longest, item) => (longest === null || waitedMs(item, now)! > waitedMs(longest, now)! ? item : longest), null),
  };
}

interface OwnerGroup { key: string; name: string; rows: OpenItemView[]; done: number; total: number; needs: number }

export function byOwner(rows: readonly OpenItemView[], now: number): OwnerGroup[] {
  const groups = new Map<string, OwnerGroup>();
  for (const item of rows) {
    if (item.state === 'not_relevant') continue;
    const none = unowned(item);
    const key = none ? 'none' : item.owner.membership_id;
    const group = groups.get(key) ?? { key, name: none ? 'No owner' : item.owner.name, rows: [], done: 0, total: 0, needs: 0 };
    group.rows.push(item);
    group.total += 1;
    if (item.state === 'done') group.done += 1;
    if (needsAttention(item, now)) group.needs += 1;
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => b.needs - a.needs || a.name.localeCompare(b.name));
}

interface DecisionLine { record_sha256: string; title: string; approved_at: string; done: number; total: number; needs: number; faces: Face[] }

/** An item has no `decision` when this person cannot read it now. */
export function byDecision(rows: readonly OpenItemView[], now: number): DecisionLine[] {
  const groups = new Map<string, OpenItemView[]>();
  for (const item of rows) {
    if (!item.decision || item.state === 'not_relevant') continue;
    groups.set(item.decision.record_sha256, [...(groups.get(item.decision.record_sha256) ?? []), item]);
  }
  return [...groups.values()].map(items => {
    const { record_sha256, title, approved_at } = items[0]!.decision!;
    const { done, total, needs, faces: shown } = rollup(items, null, now);
    return { record_sha256, title, approved_at, done, total, needs, faces: shown };
  }).sort((a, b) => b.approved_at.localeCompare(a.approved_at));
}

export function byProject(rows: ReadonlyMap<string, readonly OpenItemView[]>, membership_id: string): { project_id: string; rows: OpenItemView[] }[] {
  return [...rows].flatMap(([project_id, items]) => {
    const theirs = items.filter(item => item.owner.membership_id === membership_id && !unowned(item));
    return theirs.length === 0 ? [] : [{ project_id, rows: theirs }];
  });
}
