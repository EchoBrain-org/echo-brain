import type { PersonAnswerCitationV3, PersonAnswerScopeV3 } from './person-answer-v3.js';
import type { PersonAnswerPartV4, PersonEvidenceKindV1, PersonEvidenceVisibilityV1 } from './person-answer-v4.js';
import type { PersonAnswerChoiceV1, PersonAnswerSinceV1, PersonAnswerThreadPlacementV1 } from './person-answer-previous-v1.js';
import type { PersonFollowUpCitationV1, PersonFollowUpRefV1 } from './person-follow-up-evidence-v1.js';
import type { PersonItemRefV1 } from './person-list-v1.js';
import type { PersonPageCitationV1 } from './person-page-citation-v1.js';
import type { PersonTicketCitationV1 } from './person-ticket-citation-v1.js';
import { validateProjectIdV1, type ProjectIdV1 } from './project-context-v1.js';
import type { PersonProjectCitationV1, PersonToolCitationV1, PersonWorkspaceCitationV1 } from './person-workspace-citation-v1.js';
import { assertToolId, fail } from './validation.js';

export const PERSON_ANSWER_PATH_V7 = '/v7/person/ask';
export type PersonAnswerEvidenceCitationV8 = PersonAnswerCitationV3 | PersonTicketCitationV1 | PersonPageCitationV1 | PersonFollowUpCitationV1 | PersonWorkspaceCitationV1;
type PersonWorkspaceRefV1 = `project:prj_${string}` | `tool:${string}`;
export type PersonAnswerOpenRefV8 = PersonItemRefV1 | PersonFollowUpRefV1 | PersonWorkspaceRefV1;
export interface PersonAnswerCitationV8 {
  readonly citation: PersonAnswerEvidenceCitationV8;
  readonly kind: PersonEvidenceKindV1 | Exclude<PersonAnswerEvidenceCitationV8, PersonAnswerCitationV3>['kind'];
  readonly label: string;
  readonly visibility: PersonEvidenceVisibilityV1;
  readonly ref?: PersonAnswerOpenRefV8;
  /** Display text only: never part of what the citation names. */
  readonly key?: string;
  /** Only projects the asker belongs to. */
  readonly projects?: readonly ProjectIdV1[];
}
export interface PersonAnswerCitationV6 extends Pick<PersonAnswerCitationV8, 'label' | 'visibility'> {
  readonly citation: PersonAnswerCitationV3 | PersonTicketCitationV1 | PersonPageCitationV1;
  readonly kind: PersonEvidenceKindV1 | 'ticket' | 'page';
  readonly ref?: PersonItemRefV1;
}
export const PERSON_ANSWER_OUTCOMES_V8 = Object.freeze(['answered', 'partial', 'not_found', 'clarify'] as const);
export interface PersonAnswerResponseV8 {
  readonly schema_version: 8;
  readonly kind: 'echo-clean-person-answer-v8';
  readonly scope: PersonAnswerScopeV3;
  readonly outcome: (typeof PERSON_ANSWER_OUTCOMES_V8)[number];
  readonly citations: readonly PersonAnswerCitationV8[];
  readonly parts: readonly PersonAnswerPartV4[];
  readonly notice?: string;
  readonly question?: string;
  readonly since?: PersonAnswerSinceV1;
  /** A choice with a citation continues the original Ask; one without supplies the next question. */
  readonly choices?: readonly PersonAnswerChoiceV1[];
  /** Indexes into the request's `messages`; empty when an explicit lookup matched none. */
  readonly recalled?: readonly number[];
  readonly follow_ups?: readonly string[];
  /** A verbatim excerpt of this request for the user to take to review. No file has changed. */
  readonly document_update?: string;
  readonly thread?: PersonAnswerThreadPlacementV1;
  /** Indexes into the request's `threads`. */
  readonly merge?: readonly number[];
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
