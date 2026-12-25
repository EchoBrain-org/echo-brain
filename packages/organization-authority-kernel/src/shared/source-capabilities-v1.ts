import type { EvidenceSourceCapabilitiesV1 } from './evidence-desk-v2.js';

export const LOCAL_SOURCE_KINDS_V1 = Object.freeze({
  meeting: Object.freeze(['imported_meeting', 'decision', 'action', 'rationale', 'note'] as const),
  document: Object.freeze(['note', 'document_passage'] as const),
});

export const MEETINGS_SOURCE_CAPABILITIES_V1: EvidenceSourceCapabilitiesV1 = Object.freeze({
  filters: Object.freeze({ kind: Object.freeze(['decision', 'action', 'rationale']), status: Object.freeze(['open', 'done']), owner: 'name' as const }),
  dates: Object.freeze({
    occurred: 'when the meeting happened; only meetings with a recorded time have it',
    approved: 'when an approved decision, action or rationale was approved; every approved record has it',
    received: 'when ECHO received imported notes or a transcript; approved records do not have it',
    due: 'when a meeting action is due; only actions with a due date have it',
  }),
  any_date: true,
  links: Object.freeze([]),
});

export const DOCUMENTS_SOURCE_CAPABILITIES_V1: EvidenceSourceCapabilitiesV1 = Object.freeze({
  filters: Object.freeze({}),
  dates: Object.freeze({ received: 'when ECHO received the document; every document has it' }),
  any_date: true,
  links: Object.freeze([]),
});
