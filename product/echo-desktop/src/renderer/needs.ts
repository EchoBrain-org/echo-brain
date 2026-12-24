import type { PersonImpactStageV1, PersonOpenItemKindV1, PersonOpenItemStateV1, PersonOpenItemsSummaryV1 } from '@echo-brain/organization-api';
import type { ConnectedTool, OpenItemView } from '../shared/protocol.js';
import { needsAttention, overdue, waitedDays, waitingSince } from './altitude.js';
import { externalSourceProvider } from './answer.js';
import { clip } from './format.js';

export function titleLine(line: string): string {
  return line.endsWith('.') && !line.endsWith('..') ? line.slice(0, -1) : line;
}

/** A date without a time is that day wherever you are. */
export function monthDay(value: string): string | null {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const time = day ? Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3])) : Date.parse(value);
  if (Number.isNaN(time)) return null;
  return new Date(time).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(day ? { timeZone: 'UTC' } : {}) });
}

export function actionCount(count: number): string | null {
  return count === 0 ? null : count === 1 ? '1 action' : `${count} actions`;
}

export function toSend(count: number): string {
  return `${followUpCount(count)} to send`;
}

export function shortNames(names: readonly string[]): string[] {
  const first = (name: string) => {
    const word = name.trim().split(/\s+/u)[0] ?? '';
    return word.length < 2 || word.endsWith('.') ? name.trim() : word;
  };
  const people = new Map<string, Set<string>>();
  for (const name of names) people.set(first(name), (people.get(first(name)) ?? new Set()).add(name.trim()));
  return names.map(name => (people.get(first(name))?.size ?? 0) > 1 ? name.trim() : first(name));
}

export function firstName(name: string): string {
  return shortNames([name])[0] ?? name;
}

const WHAT: Readonly<Record<PersonOpenItemKindV1, string>> = {
  action: 'An action', ticket: 'A Jira ticket', page: 'A page', record: 'A record', document: 'A document',
};

/** An outage is not lost access: a read that failed never says you can't open the item. */
export function itemTitle(item: OpenItemView): string {
  if (item.kind === 'action' || (fromChat(item) && item.expected !== null)) return item.expected ?? WHAT.action;
  if (item.current) return item.current.source.label;
  switch (item.reach) {
    case 'unavailable': return `${WHAT[item.kind]} ECHO couldn't read just now`;
    case 'not_read': return item.decision ? `${itemKind(item)} · ${item.decision.title}` : itemKind(item);
    default: return `${WHAT[item.kind]} you can't open`;
  }
}

function alike(items: readonly OpenItemView[], names: ReadonlyMap<string, string>): Map<string, OpenItemView[]> {
  const groups = new Map<string, OpenItemView[]>();
  for (const item of items) {
    const name = names.get(item.item_id)!;
    const group = groups.get(name);
    if (group) group.push(item); else groups.set(name, [item]);
  }
  return groups;
}

/** Names label each item's controls, so no two may be the same. */
export function itemNames(items: readonly OpenItemView[]): ReadonlyMap<string, { name: string; label: string }> {
  const titles = new Map(items.map(item => [item.item_id, itemTitle(item)]));
  const names = new Map(titles);
  const tellApart = [
    // An action's title is already what the decision requires of it.
    (item: OpenItemView) => (item.kind !== 'action' && item.expected ? ` → ${item.expected}` : ''),
    (item: OpenItemView, decisions: number) => (item.decision && decisions > 1 ? ` · from ${item.decision.title}` : ''),
  ];
  for (const words of tellApart) {
    for (const group of alike(items, names).values()) {
      if (group.length < 2) continue;
      const decisions = new Set(group.map(item => item.decision?.title ?? null)).size;
      for (const item of group) names.set(item.item_id, `${names.get(item.item_id)!}${words(item, decisions)}`);
    }
  }
  const sharing = alike(items, names);
  const seen = new Map<string, number>();
  return new Map(items.map(item => {
    const name = names.get(item.item_id)!;
    const title = titles.get(item.item_id)!;
    if (sharing.get(name)!.length < 2) return [item.item_id, { name, label: title }];
    const position = (seen.get(name) ?? 0) + 1;
    seen.set(name, position);
    return [item.item_id, { name: `${name} (${position})`, label: `${title} (${position})` }];
  }));
}

const QUOTE_CHARS = 80;

function nowWords(item: OpenItemView): string | null {
  const current = item.current;
  if (!current) return null;
  const facts = [current.status ?? null, current.due_at === undefined ? null : `due ${monthDay(current.due_at) ?? current.due_at}`]
    .filter((fact): fact is string => fact !== null);
  return `Now: ${facts.length > 0 ? facts.join(', ') : `“${clip(current.says_now, QUOTE_CHARS)}”`}`;
}

export function itemKind(item: OpenItemView, tools?: readonly ConnectedTool[] | null): string {
  const source = item.current?.source;
  const tool = source && 'permalink' in source ? externalSourceProvider(source, tools) : null;
  switch (item.kind) {
    case 'action': return fromChat(item) ? 'Follow-up' : 'Meeting action';
    case 'ticket': return `${tool ?? 'Jira'} ticket`;
    case 'page': return tool ? `${tool} page` : 'Page';
    case 'record': return 'Record';
    case 'document': return 'Document';
  }
}

export function meetingSuffix(title: string): string {
  return /meeting$/iu.test(title.trimEnd()) ? '' : ' meeting';
}

export function itemLine(item: OpenItemView, me: string | null, tools?: readonly ConnectedTool[] | null): string {
  const mine = me === null || item.owner.membership_id === me;
  const line = joined([
    fromChat(item) ? taskOrigin(item) : null,
    item.kind === 'action' || fromChat(item) || item.expected === null ? null : `Needs: ${item.expected}`,
    dueOnWords(item.due_on),
    nowWords(item),
    mine ? null : `${firstName(item.owner.name)}'s to update`,
  ]);
  return line === '' ? itemKind(item, tools) : line;
}

export function saysNow(item: OpenItemView): string {
  const current = item.current;
  if (!current) return item.reach === 'unavailable' ? 'ECHO couldn\'t read it just now' : item.reach === 'no_access' ? 'You can\'t open it' : 'Not read';
  return `“${current.says_now}”`;
}

export function dueWords(due: string | null): string | null {
  return due === null ? null : `Due ${monthDay(due) ?? due}`;
}

export function liveFacts(item: OpenItemView): string | null {
  const current = item.current;
  if (!current) return null;
  const facts = joined([current.status ?? null, dueWords(current.due_at ?? null), current.assignee ?? null]);
  return facts === '' ? null : facts;
}

export const STAGES: Readonly<Record<PersonOpenItemStateV1, string>> = { unsent: 'Not sent', open: 'Open', done: 'Done', not_relevant: 'Dismissed' };

export function ownerWords(item: OpenItemView, me: string | null | undefined): string {
  return item.owner.membership_id === me ? 'You' : firstName(item.owner.name);
}

/** With no owner found, the item falls back to its approver, whose name is never shown as its owner. */
export function ownerUnmatched(item: OpenItemView): boolean {
  return item.owner.match === 'approver' && item.state === 'unsent';
}

export function ownerAndStatus(item: OpenItemView, me: string | null | undefined): string {
  return `${ownerUnmatched(item) ? 'Pick owner' : ownerWords(item, me)} · ${STAGES[item.state]}`;
}

export const ACTIVE_STATES = ['unsent', 'open'] as const;
export const CLOSED_STATES = ['done', 'not_relevant'] as const;

export function followUpOrder(items: readonly OpenItemView[], now: number): Record<'active' | (typeof CLOSED_STATES)[number], OpenItemView[]> {
  const since = (item: OpenItemView) => Date.parse(waitingSince(item)!);
  const needs = (item: OpenItemView) => Number(needsAttention(item, now));
  const closed = (state: (typeof CLOSED_STATES)[number]) => items.filter(item => item.state === state).sort((left, right) => left.created_at.localeCompare(right.created_at));
  return {
    active: items.filter(item => item.state === 'unsent' || item.state === 'open')
      .sort((left, right) => needs(right) - needs(left) || since(left) - since(right) || left.created_at.localeCompare(right.created_at)),
    done: closed('done'), not_relevant: closed('not_relevant'),
  };
}

export function ownerKey(item: OpenItemView): string {
  return ownerUnmatched(item) ? 'none' : item.owner.membership_id;
}

export interface OwnerFace { readonly key: string; readonly name: string; readonly count: number; readonly needs: boolean }

export function ownerLine(items: readonly OpenItemView[], now: number): OwnerFace[] {
  const faces = new Map<string, { key: string; name: string; count: number; needs: boolean }>();
  for (const item of items) {
    const key = ownerKey(item);
    const face = faces.get(key) ?? { key, name: key === 'none' ? 'No owner' : item.owner.name, count: 0, needs: false };
    if (key === 'none' || item.state === 'open') face.count += 1;
    face.needs ||= needsAttention(item, now);
    faces.set(key, face);
  }
  const last = (face: OwnerFace) => Number(face.key === 'none');
  return [...faces.values()].sort((a, b) => last(a) - last(b) || Number(b.needs) - Number(a.needs) || a.name.localeCompare(b.name));
}

export function ownerShown(items: readonly OpenItemView[], owner: string | undefined): string | null {
  return owner !== undefined && items.some(item => ownerKey(item) === owner) ? owner : null;
}

export function ownerRows<Row extends OpenItemView>(items: readonly Row[], owner: string | undefined): readonly Row[] {
  const shown = ownerShown(items, owner);
  return shown === null ? items : items.filter(item => ownerKey(item) === shown);
}

export function followUpMark(item: OpenItemView, now: number): { state: PersonOpenItemStateV1; tone: 'quiet' | 'signal' | 'late' } {
  const tone = !needsAttention(item, now) ? 'quiet' : overdue(item, now) ? 'late' : 'signal';
  return { state: item.state, tone };
}

const DAY_MS = 86_400_000;
const days = (count: number) => (count === 0 ? 'under a day' : count === 1 ? '1 day' : `${count} days`);
const daysAgo = (count: number) => (count === 0 ? 'today' : `${days(count)} ago`);
const daysSince = (iso: string, now: number) => Math.floor(Math.max(0, now - Date.parse(iso)) / DAY_MS);

export function markWords(item: OpenItemView, now: number): string {
  const { tone } = followUpMark(item, now);
  const status = item.state === 'unsent' ? (ownerUnmatched(item) ? 'Not sent yet · no owner' : 'Not sent yet')
    : item.state === 'open' ? `Open · waiting ${days(waitedDays(item, now)!)}` : STAGES[item.state];
  return joined([status, tone === 'late' ? 'over a week' : tone === 'signal' ? 'needs attention' : null]);
}

export function followUpAge(item: OpenItemView, now: number): { days: number; words: string } {
  const waited = waitedDays(item, now);
  if (waited === null) {
    const made = daysSince(item.created_at, now);
    return { days: made, words: `Made ${daysAgo(made)}` };
  }
  return { days: waited, words: item.state === 'unsent' ? `Not sent for ${days(waited)}` : `Waiting ${days(waited)}` };
}

export function followUpHover(item: OpenItemView, me: string | null, now: number, tools?: readonly ConnectedTool[] | null): string {
  const owner = whoWords(item.owner, me);
  const where = item.state === 'unsent' ? (ownerUnmatched(item) ? 'No owner yet' : `For ${owner}, not sent yet`)
    : item.state === 'open' ? (item.sent_at === null || handedOn(item) ? `With ${owner}` : `Sent to ${owner} ${daysAgo(daysSince(item.sent_at, now))}`)
    : item.state === 'done' ? `Done${item.state_set_by === null ? '' : ` by ${whoWords(item.state_set_by, me)}`}` : STAGES.not_relevant;
  return joined([itemKind(item, tools), item.decision ? `from ${item.decision.title}` : fromChat(item) ? taskOrigin(item) : null, where, dueOnWords(item.due_on, now)]);
}

export function activeTotal(counts: Pick<PersonOpenItemsSummaryV1, 'unsent' | 'open'>): number {
  return counts.unsent + counts.open;
}

export function summaryTotal(counts: Pick<PersonOpenItemsSummaryV1, 'unsent' | 'open' | 'done' | 'not_relevant'>): number {
  return activeTotal(counts) + counts.done + counts.not_relevant;
}

export function followUpCount(count: number): string {
  return count === 1 ? '1 follow-up' : `${count} follow-ups`;
}

function joined(parts: readonly (string | null)[]): string {
  return parts.filter((part): part is string => part !== null).join(' · ');
}

export function stateCounts(counts: Pick<PersonOpenItemsSummaryV1, 'unsent' | 'open' | 'done' | 'not_relevant'>): string {
  return joined([
    counts.open > 0 ? `${counts.open} open` : null, counts.unsent > 0 ? `${counts.unsent} not sent` : null,
    counts.done > 0 ? `${counts.done} done` : null, counts.not_relevant > 0 ? `${counts.not_relevant} dismissed` : null,
  ]);
}

export interface FollowUpProgress {
  readonly total: number;
  readonly sent: number;
  readonly open: number;
  readonly done: number;
}

export function followUpProgress(counts: Pick<PersonOpenItemsSummaryV1, 'unsent' | 'open' | 'done'>): FollowUpProgress {
  return { total: counts.unsent + counts.open + counts.done, sent: counts.open + counts.done, open: counts.open, done: counts.done };
}

export function progressWords(progress: FollowUpProgress): string {
  return `${progress.sent} of ${progress.total} sent · ${progress.done} done`;
}

export function followUpsWords(summary: PersonOpenItemsSummaryV1, stage: PersonImpactStageV1 | null): string {
  const counts = stateCounts(summary);
  if (counts !== '') return counts;
  if (stage === null || stage.state === 'pending') return 'Not checked yet';
  if (stage.state === 'running') return 'Checking…';
  if (stage.state === 'failed') return 'Check failed';
  return 'None';
}

interface HistoryEvent { readonly at: string; readonly words: string }

/** A row holds only its current owner, so a send names whom it went to only while no one changed the owner since. */
export function itemHistory(item: OpenItemView, me: string | null): HistoryEvent[] {
  const who = (person: { membership_id: string; name: string }) => (person.membership_id === me ? 'you' : person.name);
  const by = (person: { membership_id: string; name: string } | null) => (person === null ? '' : ` by ${who(person)}`);
  const sent = (at: string, sender: { membership_id: string; name: string } | null) => {
    const ownerSince = item.owner_set_at !== null && Date.parse(item.owner_set_at) > Date.parse(at);
    return `Sent${ownerSince ? '' : ` to ${who(item.owner)}`}${by(sender)}`;
  };
  const events: HistoryEvent[] = [{ at: item.created_at, words: fromChat(item) ? `${taskOrigin(item)}${by(item.approver)}` : item.kind === 'action' ? 'From the meeting' : 'Found' }];
  if (item.sent_at !== null) events.push({ at: item.sent_at, words: item.send_included === false ? `Dismissed${by(item.approver)}` : sent(item.sent_at, item.approver) });
  if (item.owner_set_at !== null) events.push({ at: item.owner_set_at, words: `Owner set to ${who(item.owner)}${by(item.owner_set_by)}` });
  if (item.state_set_at !== null && item.state_set_at !== item.sent_at) {
    const words = item.state === 'done' ? `Done${by(item.state_set_by)}` : item.state === 'not_relevant' ? `Dismissed${by(item.state_set_by)}`
      : item.send_included === false ? sent(item.state_set_at, item.state_set_by) : `Reopened${by(item.state_set_by)}`;
    events.push({ at: item.state_set_at, words });
  }
  return events.sort((left, right) => Date.parse(left.at) - Date.parse(right.at));
}

export function sentWords(owners: readonly { membership_id: string; name: string }[], me: string | null, include = true): string {
  const counted = (words: string, count: number) => (count === 1 ? words : `${words} ${count}`);
  if (!include) return counted('Dismissed', owners.length);
  const kept = owners.filter(owner => owner.membership_id === me).length;
  const others = owners.filter(owner => owner.membership_id !== me);
  const to = new Set(others.map(owner => owner.membership_id)).size === 1 ? ` to ${firstName(others[0]!.name)}` : '';
  const sent = others.length === 0 ? null : `${counted('Sent', others.length)}${to}`;
  return joined([sent, kept === 0 ? null : sent === null ? `${counted('Kept', kept)} for you` : `${kept} kept for you`]);
}

export function sendLabel(item: OpenItemView, me: string | null): string {
  return item.owner.membership_id === me ? 'Keep it myself' : `Send to ${firstName(item.owner.name)}`;
}

/** Send dismissed it and nothing changed its status since, so opening it again sends it for the first time. */
export function reopenSends(item: OpenItemView, me: string | null): boolean {
  return item.state === 'not_relevant' && item.send_included === false && item.state_set_at === item.sent_at && item.owner.membership_id !== me;
}

export function reopenLabel(item: OpenItemView, me: string | null): string {
  return reopenSends(item, me) ? sendLabel(item, me) : 'Reopen';
}

export const FROM_CHAT = 'From a chat';
export function taskOrigin(item: OpenItemView): string {
  return item.meeting_origin === undefined ? FROM_CHAT : 'From a meeting';
}

export function fromChat(item: Pick<OpenItemView, 'run_id'>): boolean {
  return item.run_id === null;
}

export function whoWords(person: { membership_id: string; name: string }, me: string | null): string {
  return person.membership_id === me ? 'you' : firstName(person.name);
}

function forWhom(item: OpenItemView, me: string | null): string {
  return ownerUnmatched(item) ? 'No owner yet' : `For ${whoWords(item.owner, me)}`;
}

function handedOn(item: OpenItemView): boolean {
  return item.owner_set_at !== null && item.sent_at !== null && Date.parse(item.owner_set_at) > Date.parse(item.sent_at);
}

function calendarDay(time: number, plusDays = 0): string {
  const day = new Date(time);
  day.setDate(day.getDate() + plusDays);
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
}

/** `due` is a calendar day, a meeting action's in the meeting's own time zone: compared as a day, never as an instant. */
export function dueOnWords(due: string | null, now = Date.now()): string | null {
  if (due === null) return null;
  const today = calendarDay(now);
  if (due === today) return 'Due today';
  if (due === calendarDay(now, 1)) return 'Due tomorrow';
  return `${due < today ? 'Was due' : 'Due'} ${monthDay(due) ?? due}`;
}

export function draftLine(item: OpenItemView, me: string | null, now = Date.now()): string {
  return joined([taskOrigin(item), forWhom(item, me), dueOnWords(item.due_on, now)]);
}

function standing(item: OpenItemView, me: string | null): string {
  switch (item.state) {
    case 'unsent': return forWhom(item, me);
    case 'open': return item.owner.membership_id === me ? 'Kept for you' : `${handedOn(item) ? 'With' : 'Sent to'} ${firstName(item.owner.name)}`;
    case 'done': return 'Done';
    default: return 'Dismissed';
  }
}

export function chatCardLine(item: OpenItemView, me: string | null, now = Date.now(), source = 'From this chat'): string {
  return joined([source, standing(item, me), item.state === 'unsent' || item.state === 'open' ? dueOnWords(item.due_on, now) : null]);
}
