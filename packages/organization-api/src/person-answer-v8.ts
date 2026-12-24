import type { PersonAnswerScopeV3 } from './person-answer-v3.js';
import type { PersonAnswerCitationV4, PersonAnswerEvidenceCitationV4, PersonAnswerPartV4, PersonAnswerStatementV4, PersonEvidenceKindV1 } from './person-answer-v4.js';
import type { PersonAnswerChoiceV1, PersonAnswerSinceV1, PersonAnswerThreadPlacementV1 } from './person-answer-previous-v1.js';
import type { PersonFollowUpCitationV1, PersonFollowUpRefV1 } from './person-follow-up-evidence-v1.js';
import type { PersonItemRefV1 } from './person-list-v1.js';
import type { PersonPageCitationV1 } from './person-page-citation-v1.js';
import type { PersonTicketCitationV1 } from './person-ticket-citation-v1.js';
import { validateProjectIdV1, type ProjectIdV1 } from './project-context-v1.js';
import type { PersonProjectCitationV1, PersonToolCitationV1, PersonWorkspaceCitationV1 } from './person-workspace-citation-v1.js';
import { assertToolId, fail } from './validation.js';

export const PERSON_ANSWER_PATH_V7 = '/v7/person/ask';
export type PersonEvidenceKindV2 = PersonEvidenceKindV1 | 'ticket';
export type PersonAnswerEvidenceCitationV5 = PersonAnswerEvidenceCitationV4 | PersonTicketCitationV1;
export type PersonEvidenceKindV3 = PersonEvidenceKindV2 | 'page';
export type PersonAnswerEvidenceCitationV6 = PersonAnswerEvidenceCitationV5 | PersonPageCitationV1;
export interface PersonAnswerCitationV6 extends Omit<PersonAnswerCitationV4, 'citation' | 'kind'> {
  readonly citation: PersonAnswerEvidenceCitationV6;
  readonly kind: PersonEvidenceKindV3;
}
export type PersonEvidenceKindV4 = PersonEvidenceKindV3 | 'follow_up';
export type PersonAnswerEvidenceCitationV7 = PersonAnswerEvidenceCitationV6 | PersonFollowUpCitationV1;
export type PersonAnswerOpenRefV7 = PersonItemRefV1 | PersonFollowUpRefV1;
export interface PersonAnswerCitationV7 extends Omit<PersonAnswerCitationV4, 'citation' | 'kind' | 'ref'> {
  readonly citation: PersonAnswerEvidenceCitationV7;
  readonly kind: PersonEvidenceKindV4;
  readonly ref?: PersonAnswerOpenRefV7;
}
export type PersonEvidenceKindV5 = PersonEvidenceKindV4 | 'project' | 'person' | 'tool' | 'tool_container';
export type PersonAnswerEvidenceCitationV8 = PersonAnswerEvidenceCitationV7 | PersonWorkspaceCitationV1;
/** Opens a cited project in ECHO, or the tools page at a tool. */
export type PersonWorkspaceRefV1 = `project:prj_${string}` | `tool:${string}`;
export type PersonAnswerOpenRefV8 = PersonAnswerOpenRefV7 | PersonWorkspaceRefV1;
export interface PersonAnswerCitationV8 extends Omit<PersonAnswerCitationV4, 'citation' | 'kind' | 'ref'> {
  readonly citation: PersonAnswerEvidenceCitationV8;
  readonly kind: PersonEvidenceKindV5;
  readonly ref?: PersonAnswerOpenRefV8;
  /** Display text of a tool container, such as a Jira project key; never part of what the citation names. */
  readonly key?: string;
  /** The asker's own projects a record or a passage is filed in, sorted; never one the asker does not belong to. */
  readonly projects?: readonly ProjectIdV1[];
}
export const PERSON_ANSWER_OUTCOMES_V8 = Object.freeze(['answered', 'partial', 'not_found', 'clarify'] as const);
export interface PersonAnswerResponseV8 {
  readonly schema_version: 8;
  readonly kind: 'echo-clean-person-answer-v8';
  readonly scope: PersonAnswerScopeV3;
  readonly outcome: (typeof PERSON_ANSWER_OUTCOMES_V8)[number];
  readonly citations: readonly PersonAnswerCitationV8[];
  readonly direct?: PersonAnswerStatementV4;
  readonly parts: readonly PersonAnswerPartV4[];
  readonly notice?: string;
  /** The full question on a follow-up, a thread placement, or a clarification. */
  readonly question?: string;
  readonly since?: PersonAnswerSinceV1;
  /** A follow-up choice supplies the next question. A cited research choice continues the original Ask with its selected subject. */
  readonly choices?: readonly PersonAnswerChoiceV1[];
  /** Indexes into this follow-up’s user-authored messages. An explicit lookup with no match returns an empty array. */
  readonly recalled?: readonly number[];
  /** The open items its writer drafted, each saved with the answer, unsent, in the asker's own list. */
  readonly follow_ups?: readonly string[];
  readonly thread?: PersonAnswerThreadPlacementV1;
  /** Indexes of threads plainly on the subject of the one it belongs to. */
  readonly merge?: readonly number[];
  /** The label of the conversation the question continues; only the client, which holds the typed words, can check its words. */
  readonly label?: string;
}

export function validatePersonWorkspaceRefV1(value: unknown, label = 'Workspace ref'): PersonWorkspaceRefV1 {
  if (typeof value === 'string' && value.startsWith('project:')) {
    validateProjectIdV1(value.slice('project:'.length), label);
    return value as PersonWorkspaceRefV1;
  }
  if (typeof value === 'string' && value.startsWith('tool:')) {
    assertToolId(value.slice('tool:'.length), label);
    return value as PersonWorkspaceRefV1;
  }
  return fail(`${label} is invalid`);
}

export function personWorkspaceRefV1(citation: PersonProjectCitationV1 | PersonToolCitationV1): PersonWorkspaceRefV1 {
  return validatePersonWorkspaceRefV1(citation.kind === 'project' ? `project:${citation.project_id}` : `tool:${citation.tool_id}`);
}
