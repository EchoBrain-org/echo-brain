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

/**
 * The Ask route, with the V8 answer: the only one, since the routes before it (`/v3` to `/v6`, the V4 to V7 answers)
 * were retired. V8 added workspace and tool-container citations (research tool contract v1): the asker's projects, the
 * people in their organization, their tools, and the Jira projects and Confluence spaces of the tools they connected.
 * Its request is the V3 request.
 */
export const PERSON_ANSWER_PATH_V7 = '/v7/person/ask';
/**
 * Ticket citations, which the V5 answer added. That answer and its route, `/v4/person/ask`, were retired; an impact
 * card's V6 citations and the V8 answer's build on these.
 */
export type PersonEvidenceKindV2 = PersonEvidenceKindV1 | 'ticket';
export type PersonAnswerEvidenceCitationV5 = PersonAnswerEvidenceCitationV4 | PersonTicketCitationV1;
/**
 * Live page citations, which the V6 answer added. That answer and its route, `/v5/person/ask`, were retired; a V6
 * citation is what an impact card cites (person-impact-card-v1.ts), and the V8 answer's citations build on it.
 */
export type PersonEvidenceKindV3 = PersonEvidenceKindV2 | 'page';
export type PersonAnswerEvidenceCitationV6 = PersonAnswerEvidenceCitationV5 | PersonPageCitationV1;
export interface PersonAnswerCitationV6 extends Omit<PersonAnswerCitationV4, 'citation' | 'kind'> {
  readonly citation: PersonAnswerEvidenceCitationV6;
  readonly kind: PersonEvidenceKindV3;
}
/**
 * Follow-up citations (ADR-0040), which the V7 answer added. That answer and its route, `/v6/person/ask`, were retired;
 * the V8 answer's citations build on these.
 */
export type PersonEvidenceKindV4 = PersonEvidenceKindV3 | 'follow_up';
export type PersonAnswerEvidenceCitationV7 = PersonAnswerEvidenceCitationV6 | PersonFollowUpCitationV1;
/** A follow-up citation always carries its follow-up ref; every other kind keeps the person-open refs of V4. */
export type PersonAnswerOpenRefV7 = PersonItemRefV1 | PersonFollowUpRefV1;
export interface PersonAnswerCitationV7 extends Omit<PersonAnswerCitationV4, 'citation' | 'kind' | 'ref'> {
  readonly citation: PersonAnswerEvidenceCitationV7;
  readonly kind: PersonEvidenceKindV4;
  readonly ref?: PersonAnswerOpenRefV7;
}
export type PersonEvidenceKindV5 = PersonEvidenceKindV4 | 'project' | 'person' | 'tool' | 'tool_container';
export type PersonAnswerEvidenceCitationV8 = PersonAnswerEvidenceCitationV7 | PersonWorkspaceCitationV1;
/**
 * Opens a cited project in ECHO (`project:prj_…`), or the tools page at a tool (`tool:<tool_id>`). A person and a tool
 * container carry no ref: a person opens nothing, and a container opens its own permalink in its tool.
 */
export type PersonWorkspaceRefV1 = `project:prj_${string}` | `tool:${string}`;
export type PersonAnswerOpenRefV8 = PersonAnswerOpenRefV7 | PersonWorkspaceRefV1;
export interface PersonAnswerCitationV8 extends Omit<PersonAnswerCitationV4, 'citation' | 'kind' | 'ref'> {
  readonly citation: PersonAnswerEvidenceCitationV8;
  readonly kind: PersonEvidenceKindV5;
  /** A project and a tool always carry theirs; a person and a tool container never carry one. */
  readonly ref?: PersonAnswerOpenRefV8;
  /**
   * Only on a tool container that has one: its key in its tool, such as a Jira project key or a Confluence space key.
   * Display text shown beside its label, as the label is; never part of what the citation names.
   */
  readonly key?: string;
  /**
   * Only on a record or a passage filed in any of the asker's projects (ADR-0058): those projects, sorted, each once, and
   * never one the asker does not belong to. Absent on everything else, an Only-me item and an imported meeting among them.
   */
  readonly projects?: readonly ProjectIdV1[];
}
/** Every outcome a V8 answer may carry. */
export const PERSON_ANSWER_OUTCOMES_V8 = Object.freeze(['answered', 'partial', 'not_found', 'clarify'] as const);
export interface PersonAnswerResponseV8 {
  readonly schema_version: 8;
  readonly kind: 'echo-clean-person-answer-v8';
  readonly scope: PersonAnswerScopeV3;
  /**
   * A clarification names the question and offers either choices or other threads.
   * It carries no answer parts or citations.
   */
  readonly outcome: (typeof PERSON_ANSWER_OUTCOMES_V8)[number];
  readonly citations: readonly PersonAnswerCitationV8[];
  readonly direct?: PersonAnswerStatementV4;
  readonly parts: readonly PersonAnswerPartV4[];
  readonly notice?: string;
  /** The full question on a follow-up, a thread placement, or a clarification. */
  readonly question?: string;
  /** Only on an Ask again answer that compared with the earlier one (ADR-0047): what is different since. */
  readonly since?: PersonAnswerSinceV1;
  /** A follow-up choice supplies the next question. A cited research choice continues the original Ask with its selected subject. */
  readonly choices?: readonly PersonAnswerChoiceV1[];
  /** Indexes into this follow-up’s user-authored messages. An explicit lookup with no match returns an empty array. */
  readonly recalled?: readonly number[];
  /**
   * Only on an answer whose writer drafted follow-ups (ADR-0053): their open-item ids, in the writer's order. Each is saved
   * with the answer, unsent, in the asker's own list; a client reads it with the runs `item` operation. Never with `clarify`.
   */
  readonly follow_ups?: readonly string[];
  /** Only for a request that carried `threads` (ADR-0056): where the question belongs when not in the open thread. */
  readonly thread?: PersonAnswerThreadPlacementV1;
  /** Only for a request that carried `threads` (ADR-0056): indexes of threads plainly on the subject of the one it belongs to. */
  readonly merge?: readonly number[];
  /**
   * Only on an ordinary answer to a request that carried `previous` and `labels: true` (ADR-0057): the label of the
   * conversation the question continues. In form here; only the client, which holds the typed words, can check its words.
   */
  readonly label?: string;
}

/** A workspace ref, exactly: `project:` and a project id, or `tool:` and a tool id. */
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

/** The ref that opens a cited project or tool. A person and a tool container have none. */
export function personWorkspaceRefV1(citation: PersonProjectCitationV1 | PersonToolCitationV1): PersonWorkspaceRefV1 {
  return validatePersonWorkspaceRefV1(citation.kind === 'project' ? `project:${citation.project_id}` : `tool:${citation.tool_id}`);
}
