import type { PersonChangesAreaV1, PersonChangesV1 } from '@echo-brain/organization-api';
import type { Expect, Failure, Notice, NoticeTarget, OpenItemView, ProjectSummary } from '../shared/protocol.js';
import { ACCOUNT_GONE, CHANGE_AREAS, NOTICE_TEXT_MAX, sameExpect } from '../shared/protocol.js';
import { rpc } from './api.js';
import { clip } from './format.js';
import { CLOSED_STATES, firstName, followUpCount, itemTitle } from './needs.js';

export type ScreenArea = Exclude<PersonChangesAreaV1, 'projects'>;

const BACKOFF_MAX_MS = 5 * 60_000;
const NAVIGATION_MS = 10_000;
/** Host capacity. */
const LEFT_READS_AT_ONCE = 20;
/** Main keeps twenty notifications on screen. */
const TOLD_KEPT = 20;
export const NO_LONGER_SEEN: readonly string[] = ['not_found', 'forbidden'];
/** `changed_since` is on the Authority's clock: with nothing seen yet it asks from the start, never from this computer's time. */
const SINCE_EVER = '1970-01-01T00:00:00.000Z';

interface Surfaces {
  account(): Expect | null;
  seen(): boolean;
  status(): Promise<void>;
  /** Null when a page could not be read. `first`: the sidebar shows none yet, and says so while this reads. */
  readProjects(first: boolean): Promise<ReadonlyMap<string, ProjectSummary> | null>;
  refreshSidebar(): Promise<void>;
  /** Every page, as rows page by creation and a change can be on any of them; null when one could not be read. */
  readRows(account: Expect, query: { states: readonly OpenItemView['state'][]; changed_since?: string }): Promise<OpenItemView[] | null>;
  readItem(account: Expect, itemId: string): Promise<{ item: OpenItemView } | { failure: Failure }>;
  owe(what: { readonly back: boolean; readonly areas: readonly ScreenArea[] }): void;
  itemShown(): string | null;
  accountLost(failure: Failure): void;
  readActivity(due: boolean): Promise<void>;
  /** The Authority starts this account's oldest queued impact check when it checks in. */
  checkIn(account: Expect): Promise<void>;
}

type Trigger = 'start' | 'timer' | 'came-back' | 'navigation' | 'wake' | 'approved';
interface Checked { outcome: 'ok' | 'failed'; moved: readonly ScreenArea[] }

interface Loop {
  readonly account: Expect;
  /** An area missing here is not learned yet. */
  areas: Partial<Record<PersonChangesAreaV1, string>>;
  projects: Promise<ReadonlyMap<string, ProjectSummary> | null> | null;
  memberships: ReadonlyMap<string, ProjectSummary> | null;
  followed: Map<string, OpenItemView> | null;
  /** Follow-ups that left your open ones whose read by id failed: read again at the next check. */
  pending: Map<string, OpenItemView>;
  /** On the Authority's clock. */
  seenUpTo: string | null;
  /** `changed_since` is inclusive, so the next read returns these again: none is told twice. */
  boundary: Set<string>;
  told: { keys: string[]; rows: Map<string, OpenItemView>; projects: Map<string, ProjectSummary> };
  created: Set<string>;
  pace: number;
  failures: number;
  timer: ReturnType<typeof setTimeout> | null;
  running: Promise<Checked> | null;
  /** The running check began before the wake or the approval, so a fresh one follows it. */
  again: 'wake' | 'approved' | null;
  began: number;
}

let surfaces!: Surfaces;
let loop: Loop | null = null;

export function configure(given: Surfaces): void { surfaces = given; }

async function ask<T>(call: () => Promise<{ ok: true; value: unknown } | { ok: false; failure: Failure }>)
  : Promise<{ ok: true; value: T } | { ok: false; failure: Failure }> {
  try {
    return await call() as { ok: true; value: T } | { ok: false; failure: Failure };
  } catch {
    return { ok: false, failure: { code: 'failed', retryable: true } };
  }
}

function latest(...times: readonly (string | null | undefined)[]): string | null {
  let newest: string | null = null;
  for (const at of times) if (at != null && (newest === null || Date.parse(at) > Date.parse(newest))) newest = at;
  return newest;
}

export function start(account: Expect): void {
  stop();
  loop = { account, areas: {}, projects: surfaces.readProjects(true), memberships: null, followed: null, pending: new Map(),
    seenUpTo: null, boundary: new Set(), told: { keys: [], rows: new Map(), projects: new Map() }, created: new Set(), pace: 60_000, failures: 0,
    timer: null, running: null, again: null, began: Number.NEGATIVE_INFINITY };
  void check('start');
}

export function stop(): void {
  if (loop?.timer) clearTimeout(loop.timer);
  loop = null;
}

function check(trigger: Trigger): Promise<Checked | null> {
  const run = loop;
  if (!run) return Promise.resolve(null);
  if (run.running) {
    if (trigger === 'wake' || trigger === 'approved') run.again = run.again === 'wake' ? 'wake' : trigger;
    return run.running;
  }
  const running = once(run, trigger).then(checked => {
    if (trigger !== 'came-back' && loop === run && checked.moved.length > 0) surfaces.owe({ back: false, areas: checked.moved });
    return checked;
  }).finally(() => {
    run.running = null;
    if (loop === run) {
      const again = run.again;
      run.again = null;
      if (again) void check(again);
      else schedule(run);
    }
  });
  run.running = running;
  return running;
}

function schedule(run: Loop): void {
  if (run.timer) clearTimeout(run.timer);
  const delay = run.failures === 0 ? run.pace : Math.max(run.pace, Math.min(BACKOFF_MAX_MS, run.pace * 2 ** run.failures));
  run.timer = setTimeout(() => { run.timer = null; if (loop === run) void check('timer'); }, delay);
}

async function once(run: Loop, trigger: Trigger): Promise<Checked> {
  run.began = Date.now();
  if (run.timer) { clearTimeout(run.timer); run.timer = null; }
  const result = await ask<PersonChangesV1>(() => rpc('changes.read', { expect: run.account }));
  if (loop !== run) return { outcome: 'failed', moved: [] };
  if (!result.ok) {
    if (ACCOUNT_GONE.includes(result.failure.code)) surfaces.accountLost(result.failure);
    run.failures += 1;
    return { outcome: 'failed', moved: [] };
  }
  run.failures = 0;
  // Only after a check that reached the Authority: while it cannot, nothing else goes out or asks to refresh the session.
  void surfaces.readActivity(trigger === 'start' || trigger === 'came-back' || trigger === 'wake').catch(() => undefined);
  void surfaces.checkIn(run.account).catch(() => undefined);
  run.pace = result.value.check_again_after_seconds * 1000;
  const fresh = result.value.areas;
  const known = run.areas;
  const moved = CHANGE_AREAS.filter(area => fresh[area] !== known[area]);
  const news = moved.filter(area => known[area] !== undefined);
  if (news.length > 0) void ask(() => rpc('log.changes', { moved: news }));
  const [adds, events] = await Promise.all([
    moved.includes('projects') ? projectsMoved(run) : Promise.resolve([]),
    moved.includes('follow_ups') || run.pending.size > 0 ? followUpsMoved(run) : Promise.resolve([]),
  ]);
  if (loop !== run) return { outcome: 'failed', moved: [] };
  // Learned only once its reaction finished: until then it stays moved, and the next check reacts to it again.
  if (adds !== null) run.areas.projects = fresh.projects;
  if (events !== null) run.areas.follow_ups = fresh.follow_ups;
  run.areas.reviews = fresh.reviews;
  tell(run, events ?? [], adds ?? []);
  return { outcome: 'ok', moved: news.filter((area): area is ScreenArea => area !== 'projects') };
}

/** A failed check does not say whether projects moved, so then the sidebar is read again too. */
export async function cameBack(): Promise<void> {
  const [, checked] = await Promise.all([surfaces.status(), check('came-back')]);
  const sidebar = loop !== null && checked?.outcome !== 'ok' ? surfaces.refreshSidebar() : null;
  surfaces.owe({ back: true, areas: checked?.moved ?? [] });
  await sidebar;
}

/** The baseline from before the sleep carries on, so what changed meanwhile notifies. */
export function woke(): void { void check('wake'); }

export function navigated(): void {
  const run = loop;
  if (!run || run.running || Date.now() - run.began < NAVIGATION_MS) return;
  void check('navigation');
}

/** Checks in at once, and learns the pace the Authority keeps while the meeting publishes and its checks run. */
export function approved(): void { void check('approved'); }

export function createdHere(projectId: string): void { loop?.created.add(projectId); }

/**
 * Both reads hold archived projects too, so archiving or restoring one never reads as an add. One you lead, made after the
 * newest project of the last read (on the Authority's clock), is yours, made elsewhere.
 */
function projectAdds(known: ReadonlyMap<string, ProjectSummary>, now: ReadonlyMap<string, ProjectSummary>, made: ReadonlySet<string>): ProjectSummary[] {
  const since = latest(...[...known.values()].map(project => project.created_at));
  return [...now.values()].filter(project => !known.has(project.project_id) && !made.has(project.project_id)
    && !(project.role === 'lead' && since !== null && Date.parse(project.created_at) > Date.parse(since)));
}

async function projectsMoved(run: Loop): Promise<ProjectSummary[] | null> {
  const first = run.projects;
  run.projects = null;
  const read = await (first ?? surfaces.readProjects(false));
  if (loop !== run || read === null) return null;
  const known = run.memberships;
  run.memberships = read;
  return known === null ? [] : projectAdds(known, read, run.created);
}

export function toldProject(projectId: string): ProjectSummary | null {
  return loop?.told.projects.get(projectId) ?? null;
}

type Person = OpenItemView['approver'];

type FollowUpEvent =
  | { readonly kind: 'handed_you' | 'done' | 'not_relevant' | 'reopened'; readonly item: OpenItemView; readonly by: Person }
  | { readonly kind: 'handed_on'; readonly item: OpenItemView; readonly by: Person; readonly to: Person };

/** A Send that picks the owner sets both at the same time: the Send is what happened. */
function newestChange(row: OpenItemView, before: OpenItemView | null): { what: 'owner' | 'state'; at: string; by: Person } | null {
  const owner = row.owner_set_at !== null && row.owner_set_by !== null && row.owner_set_at !== before?.owner_set_at
    ? { what: 'owner' as const, at: row.owner_set_at, by: row.owner_set_by } : null;
  const state = row.state_set_at !== null && row.state_set_by !== null && row.state_set_at !== before?.state_set_at
    ? { what: 'state' as const, at: row.state_set_at, by: row.state_set_by } : null;
  if (!owner || !state) return owner ?? state;
  return Date.parse(owner.at) > Date.parse(state.at) ? owner : state;
}

/**
 * Your own changes, from any device, are never told. With no `before`, a change older than `since` (the Authority's clock) only
 * came into view: it is not news.
 */
function followUpEvent(before: OpenItemView | null, row: OpenItemView, me: string, since: string | null = null): FollowUpEvent | null {
  const change = newestChange(row, before);
  if (!change || change.by.membership_id === me) return null;
  if (before === null && since !== null && Date.parse(change.at) < Date.parse(since)) return null;
  const yours = row.owner.membership_id === me;
  if (change.what === 'owner') {
    if (yours) return { kind: 'handed_you', item: row, by: change.by };
    const sentOrHandedOn = row.approver.membership_id === me || before?.owner_set_by?.membership_id === me;
    return sentOrHandedOn ? { kind: 'handed_on', item: row, by: change.by, to: row.owner } : null;
  }
  if (row.state === 'done' || row.state === 'not_relevant') return { kind: row.state, item: row, by: change.by };
  if (row.state !== 'open') return null;
  // Send stamps `sent_at` and `state_set_at` together: equal, it is a first Send, not a reopening.
  if (row.sent_at !== null && row.sent_at === row.state_set_at) return yours ? { kind: 'handed_you', item: row, by: change.by } : null;
  return { kind: 'reopened', item: row, by: change.by };
}

export function changedAt(row: OpenItemView): string {
  return latest(row.created_at, row.sent_at, row.owner_set_at, row.state_set_at)!;
}

function seenKey(row: OpenItemView): string {
  return `${row.item_id}|${Date.parse(changedAt(row))}`;
}

function learnSeen(run: Loop, rows: readonly OpenItemView[]): void {
  const newest = latest(run.seenUpTo, ...rows.map(changedAt));
  if (newest === null) return;
  const at = Date.parse(newest);
  const boundary = new Set(newest === run.seenUpTo ? run.boundary : []);
  for (const row of rows) if (Date.parse(changedAt(row)) === at) boundary.add(seenKey(row));
  run.seenUpTo = newest;
  run.boundary = boundary;
}

async function followUpsMoved(run: Loop): Promise<FollowUpEvent[] | null> {
  const account = run.account;
  const before = run.followed;
  const closedSince = (since: string | null) =>
    surfaces.readRows(account, { states: CLOSED_STATES, changed_since: new Date(since ?? SINCE_EVER).toISOString() });
  const [open, closedNow] = await Promise.all([surfaces.readRows(account, { states: ['open'] }), before === null ? [] : closedSince(run.seenUpTo)]);
  if (loop !== run || open === null || closedNow === null) return null;
  const now = new Map(open.map(row => [row.item_id, row]));
  if (before === null) {
    // What closed since your open ones last changed is learned too, so none of it is told later as news.
    const closed = await closedSince(latest(...open.map(changedAt)));
    if (loop !== run || closed === null) return null;
    run.followed = now;
    run.pending = new Map();
    learnSeen(run, [...open, ...closed]);
    return [];
  }
  const me = account.membership_id;
  const since = run.seenUpTo;
  const events: FollowUpEvent[] = [];
  const tellOf = (event: FollowUpEvent | null) => { if (event) events.push(event); };
  for (const row of open) {
    // One that left and came back before it was read is judged from how it was last seen.
    const was = before.get(row.item_id) ?? run.pending.get(row.item_id) ?? null;
    if (was !== null || !run.boundary.has(seenKey(row))) tellOf(followUpEvent(was, row, me, since));
  }
  const left = new Map([...run.pending, ...before].filter(([id]) => !now.has(id)));
  const closed = new Map(closedNow.map(row => [row.item_id, row]));
  for (const row of closedNow) {
    const was = left.get(row.item_id);
    if (was) tellOf(followUpEvent(was, row, me));
    else if (!run.boundary.has(seenKey(row))) tellOf(followUpEvent(null, row, me, since));
  }
  const asked = [...left.values()].filter(was => !closed.has(was.item_id));
  const reads: Awaited<ReturnType<typeof surfaces.readItem>>[] = [];
  for (let start = 0; start < asked.length; start += LEFT_READS_AT_ONCE) {
    reads.push(...await Promise.all(asked.slice(start, start + LEFT_READS_AT_ONCE).map(was => surfaces.readItem(account, was.item_id))));
    if (loop !== run) return null;
  }
  const pending = new Map<string, typeof asked[number]>();
  const readRows: OpenItemView[] = [];
  reads.forEach((read, index) => {
    const was = asked[index]!;
    if ('item' in read) { readRows.push(read.item); tellOf(followUpEvent(was, read.item, me)); }
    else if (!NO_LONGER_SEEN.includes(read.failure.code)) pending.set(was.item_id, was);
  });
  run.followed = now;
  run.pending = pending;
  learnSeen(run, [...open, ...closedNow, ...readRows]);
  return events;
}

function line(text: string): string { return clip(text.replace(/\p{Cc}+/gu, ' ').trim(), NOTICE_TEXT_MAX); }
const who = (person: Person) => line(firstName(person.name));

function eventText(event: FollowUpEvent): string {
  const title = line(itemTitle(event.item));
  switch (event.kind) {
    case 'handed_you': return `${who(event.by)} handed you ${title}`;
    case 'done': return `${who(event.by)} marked ${title} done`;
    case 'not_relevant': return `${who(event.by)} marked ${title} not relevant`;
    case 'reopened': return `${who(event.by)} reopened ${title}`;
    case 'handed_on': return `${who(event.by)} handed ${title} to ${who(event.to)}`;
  }
}

function noticeFor(events: readonly FollowUpEvent[], adds: readonly ProjectSummary[]): Notice | null {
  const items = [...new Set(events.map(event => event.item.item_id))];
  const followUps: NoticeTarget | null = items.length === 0 ? null
    : items.length === 1 ? { kind: 'item', item_id: items[0]! } : { kind: 'items', item_ids: items };
  const changed = `${followUpCount(items.length)} changed`;
  if (adds.length === 0) return followUps && { text: items.length === 1 ? eventText(events[0]!) : changed, target: followUps };
  const projects = adds.length === 1 ? '1 project' : `${adds.length} projects`;
  if (followUps) return { text: `${changed} · added to ${projects}`, target: followUps };
  return { text: adds.length === 1 ? `You were added to ${line(adds[0]!.name)}` : `Added to ${projects}`, target: { kind: 'project', project_id: adds[0]!.project_id } };
}

function keyOf(target: NoticeTarget): string {
  return target.kind === 'item' ? `item:${target.item_id}` : target.kind === 'project' ? `project:${target.project_id}` : `items:${target.item_ids.join()}`;
}

function keepNewest<T>(entries: Map<string, T>): void {
  while (entries.size > TOLD_KEPT) entries.delete(entries.keys().next().value!);
}

function tell(run: Loop, events: readonly FollowUpEvent[], adds: readonly ProjectSummary[]): void {
  const open = surfaces.seen() ? surfaces.itemShown() : null;
  const untold = events.filter(event => event.item.item_id !== open);
  const notice = noticeFor(untold, adds);
  if (!notice) return;
  const { told } = run;
  const key = keyOf(notice.target);
  told.keys = [...told.keys.filter(entry => entry !== key), key].slice(-TOLD_KEPT);
  for (const event of untold) told.rows.set(event.item.item_id, event.item);
  for (const project of adds) told.projects.set(project.project_id, project);
  keepNewest(told.rows);
  keepNewest(told.projects);
  void ask(() => rpc('notice.show', notice));
}

/** False for a target told before a sign-out or an account switch, so its click opens nothing. */
export function wasTold(target: NoticeTarget): boolean {
  return loop !== null && sameExpect(loop.account, surfaces.account()) && loop.told.keys.includes(keyOf(target));
}

export function toldRow(itemId: string): OpenItemView | null {
  return loop?.told.rows.get(itemId) ?? null;
}
