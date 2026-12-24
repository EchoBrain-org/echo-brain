import type { PersonMeetingRefV1 } from './person-list-v1.js';
import type { PersonOpenItemKindV1, PersonOpenItemStateV1 } from './person-runs-v1.js';
import { asEnumerableRecord, assertDigest, assertExactKeys, assertTimestamp, boundedLine as line, fail, oneOf, openItemId as itemId } from './validation.js';

/** Names the item and nothing else: what it says is read again, under the viewer's own access, wherever it is shown. */
export interface PersonFollowUpCitationV1 {
  readonly kind: 'follow_up';
  readonly item_id: string;
}

/** Opens the runs API's `item` read, under the viewer's access. */
export type PersonFollowUpRefV1 = `follow_up:itm_${string}`;

/** The follow-up's decision, only for an asker who reads that decision now. */
export interface PersonFollowUpDecisionV1 {
  readonly title: string;
  readonly first_line?: string;
  /** The approved meeting the decision is in. Server-held, like every desk ref: never shown to a model. */
  readonly ref: PersonMeetingRefV1;
}

/**
 * `title` is the item's title in its tool only when the asker opened it there in this request, else ECHO's `expected` phrase;
 * `due_at` comes only with a title read from the tool. The other fields are ECHO's own row facts.
 */
export interface PersonFollowUpEvidenceV1 {
  readonly item_id: string;
  readonly kind: PersonOpenItemKindV1;
  readonly title: string;
  readonly owner: string;
  readonly status: PersonOpenItemStateV1;
  readonly created_at?: string;
  readonly sent_at?: string;
  /** Absent while ECHO's own owner match stands. */
  readonly reassigned_at?: string;
  readonly due_at?: string;
  readonly decision?: PersonFollowUpDecisionV1;
  readonly expected?: string;
}

const FOLLOW_UP_REF = /^follow_up:itm_[A-Za-z0-9-]{4,60}$/;
const KINDS = Object.keys({ action: true, ticket: true, page: true, record: true, document: true } satisfies Record<PersonOpenItemKindV1, true>) as readonly PersonOpenItemKindV1[];
const STATES = Object.keys({ unsent: true, open: true, done: true, not_relevant: true } satisfies Record<PersonOpenItemStateV1, true>) as readonly PersonOpenItemStateV1[];

function optional(entry: Record<string, unknown>, keys: readonly string[]): string[] {
  return keys.filter(key => Object.hasOwn(entry, key));
}

export function validatePersonFollowUpCitationV1(value: unknown): PersonFollowUpCitationV1 {
  const entry = asEnumerableRecord(value, 'Follow-up citation');
  assertExactKeys(entry, ['kind', 'item_id'], 'Follow-up citation');
  if (entry.kind !== 'follow_up') fail('Follow-up citation kind is invalid');
  return Object.freeze({ kind: 'follow_up', item_id: itemId(entry.item_id, 'Follow-up citation item_id') });
}

export function validatePersonFollowUpRefV1(value: unknown, label = 'Follow-up ref'): PersonFollowUpRefV1 {
  if (typeof value !== 'string' || !FOLLOW_UP_REF.test(value)) fail(`${label} is invalid`);
  return value as PersonFollowUpRefV1;
}

export function personFollowUpRefV1(citation: Pick<PersonFollowUpCitationV1, 'item_id'>): PersonFollowUpRefV1 {
  return validatePersonFollowUpRefV1(`follow_up:${citation.item_id}`);
}

export function validatePersonFollowUpEvidenceV1(value: unknown): PersonFollowUpEvidenceV1 {
  const entry = asEnumerableRecord(value, 'Follow-up evidence');
  assertExactKeys(entry, ['item_id', 'kind', 'title', 'owner', 'status', ...optional(entry, ['created_at', 'sent_at', 'reassigned_at', 'due_at', 'decision', 'expected'])], 'Follow-up evidence');
  const title = line(entry.title, 'Follow-up title');
  for (const key of ['created_at', 'sent_at', 'reassigned_at'] as const) if (Object.hasOwn(entry, key)) assertTimestamp(entry[key], `Follow-up ${key}`);
  let decision: PersonFollowUpDecisionV1 | undefined;
  if (Object.hasOwn(entry, 'decision')) {
    const raw = asEnumerableRecord(entry.decision, 'Follow-up decision');
    assertExactKeys(raw, ['title', 'ref', ...optional(raw, ['first_line'])], 'Follow-up decision');
    if (typeof raw.ref !== 'string' || !raw.ref.startsWith('meeting:')) fail('Follow-up decision ref is invalid');
    assertDigest(raw.ref.slice('meeting:'.length), 'Follow-up decision ref');
    decision = Object.freeze({
      title: line(raw.title, 'Follow-up decision title'),
      ...(Object.hasOwn(raw, 'first_line') ? { first_line: line(raw.first_line, 'Follow-up decision first line') } : {}),
      ref: raw.ref as PersonMeetingRefV1,
    });
  }
  const expected = Object.hasOwn(entry, 'expected') ? line(entry.expected, 'Follow-up expected') : undefined;
  if (expected === title) fail('Follow-up expected repeats its title');
  return Object.freeze({
    item_id: itemId(entry.item_id, 'Follow-up item_id'),
    kind: oneOf(entry.kind, KINDS, 'Follow-up kind'),
    title,
    owner: line(entry.owner, 'Follow-up owner'),
    status: oneOf(entry.status, STATES, 'Follow-up status'),
    ...(Object.hasOwn(entry, 'created_at') ? { created_at: entry.created_at as string } : {}),
    ...(Object.hasOwn(entry, 'sent_at') ? { sent_at: entry.sent_at as string } : {}),
    ...(Object.hasOwn(entry, 'reassigned_at') ? { reassigned_at: entry.reassigned_at as string } : {}),
    ...(Object.hasOwn(entry, 'due_at') ? { due_at: line(entry.due_at, 'Follow-up due date') } : {}),
    ...(decision === undefined ? {} : { decision }),
    ...(expected === undefined ? {} : { expected }),
  });
}
