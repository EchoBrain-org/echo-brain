import {
  personFollowUpRefV1,
  type PersonFollowUpCitationV1,
  type PersonFollowUpEvidenceV1,
  type PersonFollowUpRefV1,
  type PersonOpenItemKindV1,
  type PersonOpenItemStateV1,
} from '@echo-brain/organization-api';
import type { EvidenceDeskAttributesV1 } from './evidence-desk-v1.js';
import type { PersonLiveSourceDescriptorV2 } from './evidence-desk-v2.js';
import type { EvidenceDatesV1 } from './temporal-query-v1.js';

export const FOLLOW_UP_EVIDENCE_KIND_V1 = 'follow_up' as const;
export const FOLLOW_UPS_SOURCE_ID_V1 = 'follow_ups' as const;
const FOLLOW_UPS_SELECTOR_V1 = 'follow_ups' as const;
export type FollowUpListStatusV1 = 'open' | 'done';

export interface FollowUpsSourceDescriptorV1 extends Omit<PersonLiveSourceDescriptorV2, 'source_id' | 'kind' | 'selector' | 'tool_id'> {
  readonly source_id: typeof FOLLOW_UPS_SOURCE_ID_V1;
  readonly kind: typeof FOLLOW_UP_EVIDENCE_KIND_V1;
  readonly selector: typeof FOLLOW_UPS_SELECTOR_V1;
}

export const FOLLOW_UPS_SOURCE_DESCRIPTOR_V1: FollowUpsSourceDescriptorV1 = Object.freeze({
  source_id: FOLLOW_UPS_SOURCE_ID_V1,
  kind: FOLLOW_UP_EVIDENCE_KIND_V1,
  selector: FOLLOW_UPS_SELECTOR_V1,
  // No `due`: it belongs to the item followed and is known only once that item is read, so a list cannot filter on it.
  description: "Shared follow-ups of approved decisions: what a decision asked of a ticket, page, record or meeting action, with its owner, status and decision, and the due date its tool shows. Search matches the decision's title and first line, the expected change, a ticket key and the owner's name, never words inside a ticket or page.",
  metadata_only_list: false,
  capabilities: Object.freeze({
    filters: Object.freeze({ status: Object.freeze(['open', 'done']), owner: 'name' as const }),
    dates: Object.freeze({
      created: 'when ECHO created the follow-up; every follow-up has it',
      sent: 'when it was sent to its owner; only sent follow-ups have it',
      reassigned: 'when its owner was last picked or reassigned; only follow-ups whose owner was changed have it',
    }),
    any_date: true,
    links: Object.freeze(['decision', 'follows']),
  }),
});

const STATUS_TEXT: Readonly<Record<PersonOpenItemStateV1, string>> = Object.freeze({ unsent: 'not sent yet', open: 'open', done: 'done', not_relevant: 'not relevant' });
const KIND_TEXT: Readonly<Record<PersonOpenItemKindV1, string>> = Object.freeze({ action: 'meeting action', ticket: 'ticket', page: 'page', record: 'ECHO meeting record', document: 'ECHO document' });

export interface FollowUpDeskFieldsV1 {
  readonly kind: typeof FOLLOW_UP_EVIDENCE_KIND_V1;
  readonly citation: PersonFollowUpCitationV1;
  readonly ref: PersonFollowUpRefV1;
  readonly label: string;
  readonly attributes: EvidenceDeskAttributesV1;
  readonly dates?: EvidenceDatesV1;
  readonly text: string;
}

/** Reads only the shaped evidence, which already leaves out what the asker may not see. */
export function followUpDeskFieldsV1(evidence: PersonFollowUpEvidenceV1): FollowUpDeskFieldsV1 {
  const citation: PersonFollowUpCitationV1 = Object.freeze({ kind: FOLLOW_UP_EVIDENCE_KIND_V1, item_id: evidence.item_id });
  const lines = [
    `On: ${KIND_TEXT[evidence.kind]}`,
    ...(evidence.expected === undefined ? [] : [`Expected: ${evidence.expected}`]),
    ...(evidence.decision === undefined ? [] : [`Decision: ${evidence.decision.title}`, ...(evidence.decision.first_line === undefined ? [] : [`Decided: ${evidence.decision.first_line}`])]),
  ];
  const dates: EvidenceDatesV1 = {
    ...(evidence.created_at === undefined ? {} : { created: evidence.created_at }),
    ...(evidence.sent_at === undefined ? {} : { sent: evidence.sent_at }),
    ...(evidence.reassigned_at === undefined ? {} : { reassigned: evidence.reassigned_at }),
  };
  return Object.freeze({
    kind: FOLLOW_UP_EVIDENCE_KIND_V1, citation, ref: personFollowUpRefV1(citation), label: evidence.title,
    attributes: Object.freeze({ owner: evidence.owner, status: STATUS_TEXT[evidence.status], ...(evidence.due_at === undefined ? {} : { due_at: evidence.due_at }) }),
    ...(Object.keys(dates).length === 0 ? {} : { dates: Object.freeze(dates) }),
    text: lines.join('\n'),
  });
}

export function followUpInStatusV1(state: PersonOpenItemStateV1, status: FollowUpListStatusV1): boolean {
  return state === status;
}

function nameWords(value: string): readonly string[] {
  return value.normalize('NFC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** Every word must be a whole word of the owner's name, so "Ari" never names "Maria Gomez". */
export function followUpOwnerMatchesV1(owner: string, filter: string): boolean {
  const recorded = new Set(nameWords(owner));
  const wanted = nameWords(filter.trim().replace(/^@/u, ''));
  return wanted.length > 0 && wanted.every(word => recorded.has(word));
}
