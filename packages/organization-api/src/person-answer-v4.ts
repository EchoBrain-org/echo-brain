import { validatePersonTicketCitationV1 } from './person-ticket-citation-v1.js';
import { validatePersonPageCitationV1 } from './person-page-citation-v1.js';
import {
  PERSON_ANSWER_OUTCOMES_V8, validatePersonWorkspaceRefV1, type PersonAnswerCitationV8, type PersonAnswerEvidenceCitationV8, type PersonAnswerOpenRefV8, type PersonAnswerResponseV8,
  type PersonAnswerCitationV6, type PersonEvidenceKindV5,
} from './person-answer-v8.js';
import { validatePersonFollowUpCitationV1, validatePersonFollowUpRefV1 } from './person-follow-up-evidence-v1.js';
import { validatePersonWorkspaceCitationV1 } from './person-workspace-citation-v1.js';
import { canonicalJsonBytes } from '@echo-brain/federation-protocol';
import { validatePersonQuestionText } from './person-query.js';
import { validateProjectIdV1, type ProjectIdV1 } from './project-context-v1.js';
import { canonicalProjectIdsV1 } from './person-upload-audience-v3.js';
import { validatePersonAnswerScopeV3, validatePersonSourceRevisionCitationV1, type PersonAnswerCitationV3, type PersonAnswerScopeV3 } from './person-answer-v3.js';
import { validatePersonItemRefV1, type PersonItemRefV1 } from './person-list-v1.js';
import { validatePersonAnswerBlocksV2, type PersonAnswerBlockV2 } from './person-answer-layout-v2.js';
import {
  isPersonAnswerLabelV1,
  personAnswerLabelFitsV1,
  type PersonAnswerChoiceV1,
  type PersonAnswerResearchSubjectV1,
  type PersonAnswerEarlierTurnV1,
  type PersonAnswerPreviousStatementV1,
  type PersonAnswerPreviousV1,
  type PersonAnswerSinceV1,
  type PersonAnswerThreadPlacementV1,
  type PersonAnswerThreadV1,
} from './person-answer-previous-v1.js';
import {
  asEnumerableRecord as object,
  assertDigest,
  assertEvidenceText as evidenceText,
  assertExactKeys,
  assertTimestamp,
  boundedLine,
  assertUnique,
  boundedList,
  fail,
  MAX_ORGANIZATION_API_BODY_BYTES,
  oneOf,
  openItemId,
  utf8ByteLength,
} from './validation.js';


/** Optional Ask headers; older Authorities ignore them, preserving client-first upgrades. */
export const PERSON_ASK_CLIENT_NOW_HEADER_V1 = 'x-echo-client-now';
export const PERSON_ASK_TIME_ZONE_HEADER_V1 = 'x-echo-time-zone';

export interface PersonAskTimeContextV1 {
  readonly now: string;
  readonly time_zone: string;
}
/** Query interpretation only. Client time never controls access, expiry, audits or deadlines. */
export function validatePersonAskTimeContextV1(now: unknown, timeZone: unknown): PersonAskTimeContextV1 | undefined {
  if (now === undefined && timeZone === undefined) return undefined;
  if (typeof now !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(now) || !Number.isFinite(Date.parse(now)) || new Date(now).toISOString() !== now ||
      typeof timeZone !== 'string' || timeZone.length > 100 || !/^[A-Za-z0-9_+\-/]+$/.test(timeZone)) fail('Ask time context is invalid');
  try { new Intl.DateTimeFormat('en', { timeZone }).format(new Date(now)); }
  catch { fail('Ask time zone is invalid'); }
  return Object.freeze({ now, time_zone: timeZone });
}

/**
 * Transport: canonical JSON bytes of one whole answer, the one bound on what an answer carries. Sized above the model's
 * own maximum reply (128,000 tokens, at about four bytes a token, about 512 KB) with its citations, so no answer the
 * writer can write is refused for size. Every bound above it in the chain (the Ask progress answer event, line and
 * stream, the desktop's CLI output, timeline put and copy) is sized from this one.
 */
export const PERSON_ANSWER_RESPONSE_MAX_BYTES_V4 = 1024 * 1024;
/** A released answer's fallback record: the evidence's own words, cut to a short quotation (evidence text in transit is `PERSON_EVIDENCE_TEXT_MAX_BYTES_V1`). */
export const PERSON_ANSWER_FALLBACK_RECORD_MAX_BYTES_V4 = 3 * 1024;
export const PERSON_EVIDENCE_RESPONSE_MAX_BYTES_V1 = 64 * 1024;
export const PERSON_EVIDENCE_LABEL_MAX_BYTES_V1 = 1024;

export type PersonEvidenceKindV1 = 'imported_meeting' | 'decision' | 'action' | 'rationale' | 'note' | 'document_passage';
export type PersonEvidenceVisibilityV1 = 'only_me' | 'team' | 'project' | 'projects' | 'approver_only';
type ApprovedRecordPolicyV3 = Extract<PersonAnswerCitationV3, { readonly kind: 'approved_record' }>['policy_id'];

/** An approved record's or a passage's citation, which every later citation version admits. Open requests stay V3-only. */
export type PersonAnswerEvidenceCitationV4 = PersonAnswerCitationV3;

export interface PersonAnswerRequestV3 {
  readonly schema_version: 3;
  readonly question: string;
  readonly project_id?: ProjectIdV1;
  /** The asker's previous turn (ADR-0047): the asker's own context, never evidence, and never stored. */
  readonly previous?: PersonAnswerPreviousV1;
  /** The asker's other threads (ADR-0056), most recently asked first, possibly none: sent on every question to be placed. */
  readonly threads?: readonly PersonAnswerThreadV1[];
  /** The client reads labels (ADR-0057): only then may the answer carry one, so an older client never meets a key it refuses. */
  readonly labels?: true;
  /** The meeting page the question was asked on (ADR-0059): the id of the note of a meeting the asker recorded. */
  readonly meeting?: `ctx_${string}`;
  /**
   * The client reads where cited sources are filed (ADR-0058): only then may a citation carry `projects`, so an older
   * client, whose validator refuses that key, never meets it.
   */
  readonly places?: true;
  /** The client accepts clarification choices discovered during research, including on a first Ask. */
  readonly research_clarification?: true;
  /** Subjects the asker chose in this open clarification, with their source citations. */
  readonly research_subjects?: readonly PersonAnswerResearchSubjectV1[];
}

export interface PersonAnswerStatementV4 {
  readonly text: string;
  readonly citation_indexes: readonly number[];
  readonly private: boolean;
}

/** Deterministic evidence fallback when a per-part writer cannot produce prose. */
export type PersonAnswerEvidenceFallbackV4 = PersonAnswerStatementV4;

/** Actionable explanations, independent of the diagnostic gap's coverage/formatting notes. */
export interface PersonAnswerGapDetailsV1 {
  readonly unsupported_action?: true;
  readonly interrupted?: true;
  readonly not_found?: string;
}

export function validatePersonAnswerGapDetailsV1(value: unknown): PersonAnswerGapDetailsV1 {
  const input = object(value, 'Ask gap details');
  const keys = ['unsupported_action', 'interrupted', 'not_found'].filter(key => Object.hasOwn(input, key));
  assertExactKeys(input, keys, 'Ask gap details');
  if (keys.length === 0) fail('Ask gap details is empty');
  for (const flag of ['unsupported_action', 'interrupted']) if (Object.hasOwn(input, flag) && input[flag] !== true) fail('Ask gap flag must be true');
  if (Object.hasOwn(input, 'not_found')) text(input.not_found, 'Ask not-found explanation', Number.MAX_SAFE_INTEGER, true);
  return Object.freeze({ ...(input.unsupported_action === true ? { unsupported_action: true as const } : {}),
    ...(input.interrupted === true ? { interrupted: true as const } : {}), ...(Object.hasOwn(input, 'not_found') ? { not_found: input.not_found as string } : {}) });
}

export interface PersonAnswerPartV4 {
  readonly question: string;
  readonly status: 'answered' | 'partial' | 'not_found' | 'records_only';
  readonly statements: readonly PersonAnswerStatementV4[];
  readonly gap?: string;
  readonly gap_details?: PersonAnswerGapDetailsV1;
  readonly records?: readonly PersonAnswerEvidenceFallbackV4[];
  /** The blocks its statements read as (answer layout v2, ADR-0051): on every part with statements, and on no other. */
  readonly blocks?: readonly PersonAnswerBlockV2[];
}

/** An answer citation's projection: what later citations (V6 to V8) extend. */
export interface PersonAnswerCitationV4 {
  readonly citation: PersonAnswerEvidenceCitationV4;
  readonly kind: PersonEvidenceKindV1;
  readonly label: string;
  readonly visibility: PersonEvidenceVisibilityV1;
  /** Opens the cited item with person open (ADR-0024). */
  readonly ref?: PersonItemRefV1;
}

export interface PersonEvidenceOpenRequestV1 {
  readonly schema_version: 1;
  readonly citation: PersonAnswerCitationV3;
  /** How many neighbouring passages to read around the cited one; the desk reads as many as one open's byte budget holds. */
  readonly neighbours?: number;
  readonly project_id?: ProjectIdV1;
}

function text(value: unknown, label: string, maximumBytes: number, multiline = false): asserts value is string {
  const controls = multiline ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u : /[\p{Cc}\p{Zl}\p{Zp}]/u;
  if (
    typeof value !== 'string' || value.length === 0 || value.trim() !== value ||
    value !== value.normalize('NFC') || controls.test(value) || utf8ByteLength(value) > maximumBytes
  ) fail(`${label} is invalid`);
}

function scope(value: unknown): PersonAnswerScopeV3 {
  return validatePersonAnswerScopeV3(value, 'Ask response scope');
}

/**
 * The citations these validators serve, each admitting every kind of the one before it: 4, an evidence open's (records
 * and passages); 6, the impact card's (with tickets and pages); 8, the Ask answer's (with follow-ups, the workspace and
 * tool containers).
 */
type CitationVersion = 4 | 6 | 8;
type CitedKind = PersonAnswerEvidenceCitationV8['kind'];

/**
 * One row per citation kind, read by every per-kind rule: the first version that admits it, its exact validator, the
 * identity a response cites once, the label of the kind an answer citation names it by when it has its own (the two are
 * that kind together or not at all), and the ref that names its item (none: no ref is consistent), which `ref_required`
 * makes its answer citation carry.
 */
interface CitationKindRow<C> {
  readonly since: CitationVersion;
  validate(input: Record<string, unknown>): PersonAnswerEvidenceCitationV8;
  key(value: C): string;
  readonly named?: 'Ticket' | 'Page' | 'Follow-up' | 'Workspace';
  opens?(value: C, ref: PersonAnswerOpenRefV8): boolean;
  readonly ref_required?: true;
}

const CITATION_KINDS: { readonly [K in CitedKind]: CitationKindRow<Extract<PersonAnswerEvidenceCitationV8, { readonly kind: K }>> } = {
  approved_record: { since: 4, validate: approvedRecordCitation, key: value => `approved_record:${value.atom_id}`, opens: (value, ref) => ref === `meeting:${value.record_sha256}` },
  // A document's passage opens its document; a note's or an imported meeting's opens that note or meeting.
  source_revision: {
    since: 4, validate: input => validatePersonSourceRevisionCitationV1(input, 'optional'),
    key: value => `source_revision:${value.source_id}:${value.revision_id}:${value.representation_sha256}:${value.anchor_sha256}`,
    opens: (value, ref) => value.document_id === undefined ? ref.startsWith('imported_meeting:') || ref.startsWith('note:') : ref === `document:${value.document_id}`,
  },
  // A ticket's released text is not part of its identity, so a listed ticket's row and its opened body are one citation.
  ticket: { since: 6, validate: validatePersonTicketCitationV1, named: 'Ticket', key: value => `ticket:${value.tool_id}:${value.external_scope_id}:${value.ticket_id}` },
  // A page's section and version are part of its identity.
  page: { since: 6, validate: validatePersonPageCitationV1, named: 'Page', key: value => `page:${value.tool_id}:${value.external_scope_id}:${value.page_id}:${value.section_id}:${value.version}` },
  // A follow-up always opens its item page.
  follow_up: { since: 8, validate: validatePersonFollowUpCitationV1, named: 'Follow-up', key: value => `follow_up:${value.item_id}`, opens: (value, ref) => ref === `follow_up:${value.item_id}`, ref_required: true },
  // A project always opens in ECHO, and a tool on the tools page; a person and a tool container open no page of ECHO's.
  project: { since: 8, validate: validatePersonWorkspaceCitationV1, named: 'Workspace', key: value => `project:${value.project_id}`, opens: (value, ref) => ref === `project:${value.project_id}`, ref_required: true },
  person: { since: 8, validate: validatePersonWorkspaceCitationV1, named: 'Workspace', key: value => `person:${value.membership_id}` },
  tool: { since: 8, validate: validatePersonWorkspaceCitationV1, named: 'Workspace', key: value => `tool:${value.tool_id}`, opens: (value, ref) => ref === `tool:${value.tool_id}`, ref_required: true },
  // Its scope and container ids are free text: the JSON array keeps two containers apart even when one holds a colon.
  tool_container: {
    since: 8, validate: validatePersonWorkspaceCitationV1, named: 'Workspace',
    key: value => `tool_container:${JSON.stringify([value.tool_id, value.external_scope_id, value.container, value.container_id])}`,
  },
};

/** The row of a citation kind, if `kind` names one (never a prototype key). */
function citationKind(kind: unknown): CitationKindRow<PersonAnswerEvidenceCitationV8> | undefined {
  return typeof kind === 'string' && Object.hasOwn(CITATION_KINDS, kind) ? CITATION_KINDS[kind as CitedKind] as CitationKindRow<PersonAnswerEvidenceCitationV8> : undefined;
}

function evidenceCitation(value: unknown, version: CitationVersion = 4): PersonAnswerEvidenceCitationV8 {
  const input = object(value, 'Ask citation');
  const kind = citationKind(input.kind);
  if (kind === undefined || kind.since > version) fail('Ask citation kind is invalid');
  return kind.validate(input);
}

/** One V8 evidence citation, exactly as a response citation's `citation` carries it; the Ask source check reads these (ADR-0047). */
export function validatePersonAnswerEvidenceCitationV8(value: unknown): PersonAnswerEvidenceCitationV8 {
  return evidenceCitation(value, 8);
}

function approvedRecordCitation(input: Record<string, unknown>): Extract<PersonAnswerCitationV3, { readonly kind: 'approved_record' }> {
  assertExactKeys(input, ['kind', 'atom_id', 'record_sha256', 'policy_id'], 'Ask citation');
  assertDigest(input.atom_id, 'Ask approved-record citation atom_id');
  assertDigest(input.record_sha256, 'Ask approved-record citation record_sha256');
  if (!['restricted-reviewer-person-v2', 'project-members-readable-person-v1'].includes(input.policy_id as string)) fail('Ask approved-record citation policy_id is invalid');
  return Object.freeze({ kind: 'approved_record', atom_id: input.atom_id as `sha256:${string}`, record_sha256: input.record_sha256 as `sha256:${string}`, policy_id: input.policy_id as ApprovedRecordPolicyV3 });
}

/**
 * The identity an Ask response checks for duplicate citations: a response cites each key once. Each kind's row keys it
 * by what it names (a project, a person and a tool by their ids, a tool container by its tool, scope, kind and container
 * id), never by its label or key. A renderer that numbers citations uses this key so it never builds a response this
 * refuses.
 */
export function personAnswerCitationKeyV8(value: PersonAnswerEvidenceCitationV8): string {
  // A value of no known kind keeps the passage key it always had.
  return (citationKind(value.kind) ?? CITATION_KINDS.source_revision as CitationKindRow<PersonAnswerEvidenceCitationV8>).key(value);
}

const EVIDENCE_KINDS_V1: readonly string[] = ['imported_meeting', 'decision', 'action', 'rationale', 'note', 'document_passage'];

/** A record's or a passage's evidence kind, or, from its version, a citation kind named by itself. */
function evidenceKind(value: unknown, label: string, version: CitationVersion): asserts value is PersonEvidenceKindV5 {
  const kind = citationKind(value);
  if (kind?.named !== undefined && kind.since <= version) return;
  if (!EVIDENCE_KINDS_V1.includes(value as string)) fail(`${label} is invalid`);
}

function visibility(value: unknown, label: string): asserts value is PersonEvidenceVisibilityV1 {
  if (!['only_me', 'team', 'project', 'projects', 'approver_only'].includes(value as string)) fail(`${label} is invalid`);
}

function statement(value: unknown, citations: readonly PersonAnswerCitationV8[], label: string, fallback = false): PersonAnswerStatementV4 {
  const input = object(value, label);
  assertExactKeys(input, ['text', 'citation_indexes', 'private'], label);
  if (fallback) evidenceText(input.text, `${label} text`, PERSON_ANSWER_FALLBACK_RECORD_MAX_BYTES_V4);
  else text(input.text, `${label} text`, Number.MAX_SAFE_INTEGER, true);
  // A statement cites at least one item, and every item it rests on: its visibility follows all of them.
  if (!Array.isArray(input.citation_indexes) || input.citation_indexes.length === 0 || typeof input.private !== 'boolean') fail(`${label} is invalid`);
  const indexes = citationIndexes(input.citation_indexes, `${label} citation_indexes`, citations.length);
  const expectedPrivate = indexes.some((index) => ['only_me', 'approver_only'].includes(citations[index]!.visibility));
  if (input.private !== expectedPrivate) fail(`${label} private is inconsistent with cited visibility`);
  return Object.freeze({ text: input.text as string, citation_indexes: indexes, private: input.private });
}

function answerCitation(value: unknown, version: 6 | 8): PersonAnswerCitationV8 {
  const input = object(value, 'Ask response citation');
  const filed = version === 8 && Object.hasOwn(input, 'projects');
  assertExactKeys(input, ['citation', 'kind', 'label', 'visibility', ...(Object.hasOwn(input, 'ref') ? ['ref'] : []), ...(version === 8 && Object.hasOwn(input, 'key') ? ['key'] : []), ...(filed ? ['projects'] : [])], 'Ask response citation');
  evidenceKind(input.kind, 'Ask response citation kind', version);
  text(input.label, 'Ask response citation label', PERSON_EVIDENCE_LABEL_MAX_BYTES_V1);
  visibility(input.visibility, 'Ask response citation visibility');
  const cited = evidenceCitation(input.citation, version);
  for (const [name, row] of Object.entries(CITATION_KINDS)) {
    if (row.named !== undefined && (cited.kind === name) !== (input.kind === name)) fail(`${row.named} citation kind is inconsistent`);
  }
  const ref: PersonAnswerOpenRefV8 | undefined = !Object.hasOwn(input, 'ref') ? undefined
    : version === 8 && typeof input.ref === 'string' && input.ref.startsWith('follow_up:') ? validatePersonFollowUpRefV1(input.ref, 'Ask response citation ref')
      : version === 8 && typeof input.ref === 'string' && (input.ref.startsWith('project:') || input.ref.startsWith('tool:')) ? validatePersonWorkspaceRefV1(input.ref, 'Ask response citation ref')
        : validatePersonItemRefV1(input.ref, 'Ask response citation ref');
  const row = citationKind(cited.kind)!;
  if (row.ref_required && ref === undefined) fail(`${row.named} citation ref is missing`);
  if (ref !== undefined && !(row.opens?.(cited, ref) ?? false)) fail('Ask response citation ref is inconsistent');
  if (Object.hasOwn(input, 'key')) {
    if (cited.kind !== 'tool_container') fail('Ask response citation key applies only to a tool container');
    text(input.key, 'Ask response citation key', 256);
  }
  // Where a record or a passage is filed (ADR-0058): one or more of the asker's projects, sorted, each once. The answer's
  // bytes bound how many.
  if (filed && cited.kind !== 'approved_record' && cited.kind !== 'source_revision') fail('Ask response citation projects applies only to a record or a passage');
  const projects = filed ? canonicalProjectIdsV1(input.projects, 'Ask response citation projects', 1) : undefined;
  return Object.freeze({
    citation: cited, kind: input.kind, label: input.label as string, visibility: input.visibility, ...(ref === undefined ? {} : { ref }),
    ...(Object.hasOwn(input, 'key') ? { key: input.key as string } : {}), ...(projects === undefined ? {} : { projects }),
  });
}

function part(value: unknown, citations: readonly PersonAnswerCitationV8[]): PersonAnswerPartV4 {
  const input = object(value, 'Ask response part');
  assertExactKeys(input, ['question', 'status', 'statements', ...['gap', 'gap_details', 'records', 'blocks'].filter(key => Object.hasOwn(input, key))], 'Ask response part');
  text(input.question, 'Ask response part question', Number.POSITIVE_INFINITY);
  // A part's statements have no count of their own (ADR-0051): its blocks arrange them, and the answer's bytes bound them.
  if (!['answered', 'partial', 'not_found', 'records_only'].includes(input.status as string) || !Array.isArray(input.statements)) fail('Ask response part is invalid');
  if (Object.hasOwn(input, 'gap')) text(input.gap, 'Ask response part gap', Number.MAX_SAFE_INTEGER, true);
  if (Object.hasOwn(input, 'records') && (!Array.isArray(input.records) || input.records.length > 40)) fail('Ask response part records is invalid');
  const statements = Object.freeze(input.statements.map((item) => statement(item, citations, 'Ask response statement')));
  // Blocks arrange written statements (answer layout v2, ADR-0051): a part with statements has them, and one with none has nothing to arrange.
  if (Object.hasOwn(input, 'blocks') !== statements.length > 0) fail('Ask response part blocks are invalid');
  return Object.freeze({
    question: input.question as string,
    status: input.status as PersonAnswerPartV4['status'],
    statements,
    ...(Object.hasOwn(input, 'gap') ? { gap: input.gap as string } : {}),
    ...(Object.hasOwn(input, 'gap_details') ? { gap_details: validatePersonAnswerGapDetailsV1(input.gap_details) } : {}),
    ...(Object.hasOwn(input, 'records') ? { records: Object.freeze((input.records as unknown[]).map((item) => statement(item, citations, 'Ask response fallback record', true))) } : {}),
    ...(Object.hasOwn(input, 'blocks') ? { blocks: validatePersonAnswerBlocksV2(input.blocks, statements, citations.length) } : {}),
  });
}

/**
 * The Ask request's body bound: the Authority's own HTTP body bound (MAX_ORGANIZATION_API_BODY_BYTES), the only limit on
 * a question and the earlier turn it follows up together.
 */
export const PERSON_ANSWER_REQUEST_MAX_BYTES_V3 = MAX_ORGANIZATION_API_BODY_BYTES;

function boundedRequest<T>(result: T, label: string, maximumBytes = MAX_ORGANIZATION_API_BODY_BYTES): T {
  if (canonicalJsonBytes(result).byteLength > maximumBytes) fail(`${label} exceeds JSON byte bound`);
  return Object.freeze(result);
}

export function validatePersonAnswerRequestV3(value: unknown): PersonAnswerRequestV3 {
  const input = object(value, 'Ask request');
  assertExactKeys(input, ['schema_version', 'question', ...['project_id', 'previous', 'threads', 'labels', 'meeting', 'places', 'research_clarification', 'research_subjects'].filter(key => Object.hasOwn(input, key))], 'Ask request');
  if (input.schema_version !== 3) fail('Ask request schema_version is unsupported');
  if (Object.hasOwn(input, 'labels') && input.labels !== true) fail('Ask request labels must be true');
  if (Object.hasOwn(input, 'meeting') && (typeof input.meeting !== 'string' || !/^ctx_[0-9a-f]{64}$/u.test(input.meeting))) fail('Ask request meeting is invalid');
  if (Object.hasOwn(input, 'places') && input.places !== true) fail('Ask request places must be true');
  if (Object.hasOwn(input, 'research_clarification') && input.research_clarification !== true) fail('Ask request research_clarification must be true');
  const question = validatePersonQuestionText(input.question);
  const request = { schema_version: 3 as const, question, ...(Object.hasOwn(input, 'project_id') ? { project_id: validateProjectIdV1(input.project_id, 'Ask request project_id') } : {}), ...(Object.hasOwn(input, 'previous') ? { previous: validatePersonAnswerPreviousV1(input.previous, question) } : {}), ...(Object.hasOwn(input, 'threads') ? { threads: validatePersonAnswerThreadsV1(input.threads) } : {}),
    ...(input.labels === true ? { labels: true as const } : {}),
    ...(typeof input.meeting === 'string' ? { meeting: input.meeting as `ctx_${string}` } : {}),
    ...(input.places === true ? { places: true as const } : {}),
    ...(input.research_clarification === true ? { research_clarification: true as const } : {}),
    ...(Object.hasOwn(input, 'research_subjects') ? { research_subjects: validatePersonAnswerResearchSubjectsV1(input.research_subjects) } : {}) };
  if (request.research_subjects && (!request.research_clarification || request.previous?.purpose === 'ask_again')) fail('Research subjects require an opted-in Ask other than Ask again');
  // An Ask again asks one earlier question again where it was asked: nothing places it, and nothing labels it (ADR-0057).
  if (request.threads !== undefined && request.previous?.purpose === 'ask_again') fail('Ask again carries no threads');
  if (request.labels !== undefined && request.previous?.purpose === 'ask_again') fail('Ask again reads no labels');
  return boundedRequest(request, 'Ask request', PERSON_ANSWER_REQUEST_MAX_BYTES_V3);
}

/** A label in form (ADR-0057), refused as this contract's own failure; whose words it may use is each caller's to check. */
function answerLabel(value: unknown, label: string): string {
  return isPersonAnswerLabelV1(value) ? value : fail(`${label} is invalid`);
}

/** The asker's other threads (ADR-0056), none counted (R7); empty is allowed, so an answer can still say the subject is new. */
export function validatePersonAnswerThreadsV1(value: unknown): readonly PersonAnswerThreadV1[] {
  return Object.freeze(boundedList(value, 'Ask threads', Number.MAX_SAFE_INTEGER).map((raw): PersonAnswerThreadV1 => {
    const input = object(raw, 'Ask thread');
    const labelled = Object.hasOwn(input, 'label');
    assertExactKeys(input, ['questions', 'asked_at', ...(labelled ? ['label'] : [])], 'Ask thread');
    const questions = Object.freeze(boundedList(input.questions, 'Ask thread questions', Number.MAX_SAFE_INTEGER, 1).map(item => fullQuestion(item, 'Ask thread question')));
    assertTimestamp(input.asked_at, 'Ask thread asked_at');
    // Only the asker's own words describe a thread (R2): a label says nothing its questions do not.
    if (labelled && !personAnswerLabelFitsV1(answerLabel(input.label, 'Ask thread label'), questions)) fail('Ask thread label uses a word its questions do not');
    return Object.freeze({ questions, asked_at: input.asked_at as string, ...(labelled ? { label: input.label as string } : {}) });
  }));
}

/**
 * The previous turn an Ask of `question` carries (ADR-0047), checked on its own, as a client checks it before sending.
 * Ask again asks the earlier question itself, and its answer names that question: one of another is refused.
 */
export function validatePersonAnswerPreviousV1(value: unknown, question: string): PersonAnswerPreviousV1 {
  const previous = previousTurn(value);
  if (previous.purpose === 'ask_again' && previous.question !== question) fail('Ask previous question is not the question asked again');
  return previous;
}

/** A question an Ask request or answer carries beside its own: it passes the question rule, refused here as this contract's own failure. */
function fullQuestion(value: unknown, label: string): string {
  try { return validatePersonQuestionText(value); } catch { return fail(`${label} is invalid`); }
}

/** Distinct whole indexes below `bound`, at most `maximum` of them. */
/** Indexes into `bound` citations, each once; as many as the statement cites. */
function citationIndexes(value: unknown, label: string, bound: number): readonly number[] {
  const indexes = boundedList(value, label, Number.MAX_SAFE_INTEGER).map((index) => {
    if (!Number.isSafeInteger(index) || (index as number) < 0 || (index as number) >= bound) fail(`${label} is invalid`);
    return index as number;
  });
  if (new Set(indexes).size !== indexes.length) fail(`${label} contains duplicates`);
  return Object.freeze(indexes);
}

/**
 * The asker's previous turn (ADR-0047): its purpose, full question and time, its answer's sentences as released (each
 * within a statement's bytes), and its citations, each once, as that answer carried them, which each sentence cites by
 * index. There is no count of sentences or citations: the request's transport bound is what limits it.
 */
function previousTurn(value: unknown): PersonAnswerPreviousV1 {
  const input = object(value, 'Ask previous');
  const candidate = Object.hasOwn(input, 'candidate');
  const older = Object.hasOwn(input, 'earlier');
  const hasMessages = Object.hasOwn(input, 'messages');
  const hasRecalled = Object.hasOwn(input, 'recalled');
  const labelled = Object.hasOwn(input, 'label');
  assertExactKeys(input, ['purpose', 'question', 'asked_at', 'statements', 'citations', ...(older ? ['earlier'] : []), ...(labelled ? ['label'] : []), ...(candidate ? ['candidate'] : []), ...(hasMessages ? ['messages'] : []), ...(hasRecalled ? ['recalled'] : [])], 'Ask previous');
  const purpose = oneOf(input.purpose, ['follow_up', 'ask_again'], 'Ask previous purpose');
  // Only a follow-up continues a thread (ADR-0056): an Ask again compares with the one earlier answer.
  if (candidate && (purpose !== 'follow_up' || input.candidate !== true)) fail('Invalid Ask previous candidate');
  if (hasMessages && purpose !== 'follow_up') fail('Ask again carries no messages');
  const messages = hasMessages ? Object.freeze(boundedList(input.messages, 'Ask previous messages', Number.MAX_SAFE_INTEGER)
    .map(message => fullQuestion(message, 'Ask previous message'))) : undefined;
  const recalled = hasRecalled ? requestIndexes(input.recalled, 'Ask previous recalled', 0) : undefined;
  if (!personAnswerRecallFitsV1(recalled, messages)) fail('Ask previous recalled must refer to the messages supplied');
  if (older && purpose !== 'follow_up') fail('Ask again carries no earlier turns');
  if (labelled && purpose !== 'follow_up') fail('Ask again carries no label');
  const earlier = older ? Object.freeze(boundedList(input.earlier, 'Ask previous earlier', Number.MAX_SAFE_INTEGER, 1).map((raw) => {
    const turn = object(raw, 'Ask earlier turn');
    assertExactKeys(turn, ['question', 'asked_at', 'statements', 'citations'], 'Ask earlier turn');
    return Object.freeze(earlierTurn(turn, 'Ask earlier turn'));
  })) : undefined;
  // Its label (ADR-0057) is checked in form only: a turn's question here may be a model's rewrite, so only the client,
  // which holds the typed words, can check the label's words.
  return Object.freeze({ purpose, ...earlierTurn(input, 'Ask previous'), ...(candidate ? { candidate: true as const } : {}), ...(earlier === undefined ? {} : { earlier }),
    ...(messages === undefined ? {} : { messages }), ...(recalled === undefined ? {} : { recalled }), ...(labelled ? { label: answerLabel(input.label, 'Ask previous label') } : {}) });
}

/** Shared by the previous turn and its thread's older turns (ADR-0056); `label` names which. */
function earlierTurn(input: Record<string, unknown>, label: string): PersonAnswerEarlierTurnV1 {
  const question = fullQuestion(input.question, `${label} question`);
  assertTimestamp(input.asked_at, `${label} asked_at`);
  const citations = Object.freeze(boundedList(input.citations, `${label} citations`, Number.MAX_SAFE_INTEGER).map(item => answerCitation(item, 8)));
  const keys = new Set(citations.map(item => personAnswerCitationKeyV8(item.citation)));
  if (keys.size !== citations.length) fail(`${label} contains duplicate citations`);
  const statements = Object.freeze(boundedList(input.statements, `${label} statements`, Number.MAX_SAFE_INTEGER).map((raw): PersonAnswerPreviousStatementV1 => {
    const item = object(raw, `${label} statement`);
    assertExactKeys(item, ['text', 'citation_indexes'], `${label} statement`);
    // An answer's sentence as it was released: trimmed NFC text, line breaks allowed.
    text(item.text, `${label} statement text`, Number.MAX_SAFE_INTEGER, true);
    return Object.freeze({
      text: item.text as string,
      citation_indexes: citationIndexes(item.citation_indexes, `${label} statement citation_indexes`, citations.length),
    });
  }));
  return { question, asked_at: input.asked_at as string, statements, citations };
}

/** The explicit selections carried by one request. A source can distinguish more than one subject. */
export function validatePersonAnswerResearchSubjectsV1(value: unknown): readonly PersonAnswerResearchSubjectV1[] {
  const subjects = boundedList(value, 'Ask research subjects', Number.MAX_SAFE_INTEGER, 1).map(raw => {
    const item = object(raw, 'Ask research subject');
    assertExactKeys(item, ['label', 'citation'], 'Ask research subject');
    return Object.freeze({ label: boundedLine(item.label, 'Ask research subject label'), citation: validatePersonAnswerEvidenceCitationV8(item.citation) });
  });
  assertUnique(subjects.map(subject => JSON.stringify([subject.label, personAnswerCitationKeyV8(subject.citation)])), 'Ask research subjects');
  return Object.freeze(subjects);
}

/** A clarify answer's choices (ADR-0047): at least one, each a one-line label and a full question, each different. */
function answerChoices(value: unknown): readonly PersonAnswerChoiceV1[] {
  const choices = Object.freeze(boundedList(value, 'Ask response choices', Number.MAX_SAFE_INTEGER, 1).map((raw) => {
    const input = object(raw, 'Ask response choice');
    const cited = Object.hasOwn(input, 'citation');
    assertExactKeys(input, ['label', 'question', ...(cited ? ['citation'] : [])], 'Ask response choice');
    return Object.freeze({
      label: boundedLine(input.label, 'Ask response choice label', Number.MAX_SAFE_INTEGER),
      question: fullQuestion(input.question, 'Ask response choice question'),
      ...(cited ? { citation: validatePersonAnswerEvidenceCitationV8(input.citation) } : {}),
    });
  }));
  if (new Set(choices.map(choice => choice.question)).size !== choices.length || new Set(choices.map(choice => choice.label)).size !== choices.length) fail('Ask response choices contains duplicates');
  if (choices.some(choice => (choice.citation === undefined) !== (choices[0]!.citation === undefined))) fail('Ask response choices must all cite research or all omit citations');
  return choices;
}

/** References into a request list. The client checks the upper bound against the list it actually sent. */
function requestIndexes(value: unknown, label: string, minimum = 1): readonly number[] {
  const indexes = boundedList(value, label, Number.MAX_SAFE_INTEGER, minimum).map((index) => {
    if (!Number.isSafeInteger(index) || (index as number) < 0) fail(`${label} is invalid`);
    return index as number;
  });
  assertUnique(indexes, label);
  return Object.freeze(indexes);
}

function answerThread(value: unknown): PersonAnswerThreadPlacementV1 {
  const input = object(value, 'Ask response thread');
  const kind = oneOf(input.kind, ['new', 'other'], 'Ask response thread kind');
  assertExactKeys(input, kind === 'new' ? ['kind'] : ['kind', 'threads'], 'Ask response thread');
  return Object.freeze(kind === 'new' ? { kind } : { kind, threads: requestIndexes(input.threads, 'Ask response thread threads') });
}

/** What is different since the earlier answer (ADR-0047): its statements, each citing the answer's citations; the response's bytes bound them. */
function answerSince(value: unknown, citations: readonly PersonAnswerCitationV8[]): PersonAnswerSinceV1 {
  const input = object(value, 'Ask response since');
  assertExactKeys(input, ['statements'], 'Ask response since');
  return Object.freeze({ statements: Object.freeze(boundedList(input.statements, 'Ask response since', Number.MAX_SAFE_INTEGER).map(item => statement(item, citations, 'Ask response since statement'))) });
}

/** One V6 response citation, as the impact card (person-impact-card-v1.ts) cites items: never a follow-up or a workspace item. */
export function validatePersonAnswerCitationV6(value: unknown): PersonAnswerCitationV6 { return answerCitation(value, 6) as PersonAnswerCitationV6; }
/**
 * One V8 response citation (research tool contract v1): an approved record, a passage, a ticket, a page, a follow-up with
 * its follow-up ref (ADR-0040), a project or a tool with the ref that opens it, a person, or a tool container with its key
 * when it has one.
 */
export function validatePersonAnswerCitationV8(value: unknown): PersonAnswerCitationV8 { return answerCitation(value, 8); }
/** The ids of the follow-ups an answer drafted, in the writer's order: at least one, each once. */
function answerFollowUps(value: unknown): readonly string[] {
  const ids = boundedList(value, 'Ask response follow-up list', Number.MAX_SAFE_INTEGER, 1).map(id => openItemId(id, 'Ask response follow-up id'));
  assertUnique(ids, 'Ask response follow-up list');
  return Object.freeze(ids);
}

/** The Ask answer, `/v7`'s (research tool contract v1): the only one, since the V4 to V7 answers were retired with their routes. */
export function validatePersonAnswerResponseV8(value: unknown): PersonAnswerResponseV8 {
  const input = object(value, 'Ask response');
  // The client checks these fields against its request after decoding the response.
  const previous = ['question', 'since', 'choices', 'recalled'].filter(key => Object.hasOwn(input, key));
  // Only an answer whose writer drafted follow-ups (ADR-0053) lists them, so an answer with none keeps its earlier shape.
  const drafted = Object.hasOwn(input, 'follow_ups');
  // Only an answer to a request that carried the asker's threads (ADR-0056) places the question or names a merge.
  const placed = ['thread', 'merge'].filter(key => Object.hasOwn(input, key));
  // Only an answer to a request that asked for labels (ADR-0057) names the conversation it continues.
  const labelled = Object.hasOwn(input, 'label');
  assertExactKeys(input, ['schema_version', 'kind', 'scope', 'outcome', 'citations', 'parts', ...(Object.hasOwn(input, 'direct') ? ['direct'] : []), ...(Object.hasOwn(input, 'notice') ? ['notice'] : []), ...previous, ...(drafted ? ['follow_ups'] : []), ...placed, ...(labelled ? ['label'] : [])], 'Ask response');
  // A clarify outcome (ADR-0047) asks which one instead of answering: no part and no citation.
  const clarify = input.outcome === 'clarify';
  // An answer has no count of citations of its own (ADR-0051): its bytes bound it.
  if (input.schema_version !== 8 || input.kind !== 'echo-clean-person-answer-v8' || !(PERSON_ANSWER_OUTCOMES_V8 as readonly unknown[]).includes(input.outcome) || !Array.isArray(input.citations) || !Array.isArray(input.parts) || (clarify ? input.parts.length !== 0 : input.parts.length === 0 && !previous.includes('recalled'))) fail('Ask response is invalid');
  if (Object.hasOwn(input, 'notice')) text(input.notice, 'Ask response notice', Number.MAX_SAFE_INTEGER, true);
  const citations = input.citations.map(item => answerCitation(item, 8));
  const citationKeys = new Set<string>();
  for (const item of citations) { const key = personAnswerCitationKeyV8(item.citation); if (citationKeys.has(key)) fail('Ask response contains duplicate citations'); citationKeys.add(key); }
  const result = {
    schema_version: 8 as const, kind: 'echo-clean-person-answer-v8' as const, scope: scope(input.scope), outcome: input.outcome as PersonAnswerResponseV8['outcome'], citations: Object.freeze(citations),
    ...(Object.hasOwn(input, 'direct') ? { direct: statement(input.direct, citations, 'Ask response direct') } : {}),
    parts: Object.freeze(input.parts.map((item) => part(item, citations))),
    ...(Object.hasOwn(input, 'notice') ? { notice: input.notice as string } : {}),
    ...(previous.includes('question') ? { question: fullQuestion(input.question, 'Ask response question') } : {}),
    ...(previous.includes('since') ? { since: answerSince(input.since, citations) } : {}),
    ...(previous.includes('recalled') ? { recalled: requestIndexes(input.recalled, 'Ask response recalled', 0) } : {}),
    ...(previous.includes('choices') ? { choices: answerChoices(input.choices) } : {}),
    ...(drafted ? { follow_ups: answerFollowUps(input.follow_ups) } : {}),
    ...(placed.includes('thread') ? { thread: answerThread(input.thread) } : {}),
    ...(placed.includes('merge') ? { merge: requestIndexes(input.merge, 'Ask response merge') } : {}),
    ...(labelled ? { label: answerLabel(input.label, 'Ask response label') } : {}),
  };
  if (result.recalled !== undefined) {
    if (clarify || result.since !== undefined || result.thread !== undefined) fail('Ask response recall is inconsistent');
    if (result.parts.length === 0 && (result.outcome !== (result.recalled.length > 0 ? 'answered' : 'not_found')
      || result.citations.length !== 0 || result.direct !== undefined || drafted || result.notice !== undefined)) fail('Quote-only Ask response is inconsistent');
  }
  // A clarify outcome only asks which one: it drafts nothing.
  if (clarify && drafted) fail('Clarify outcome is inconsistent');
  // A label names the conversation an ordinary answer continues: never beside a clarify, a placement elsewhere or an Ask again's "since".
  if (labelled && (clarify || result.thread !== undefined || !previous.includes('question') || previous.includes('since'))) fail('Ask response label is inconsistent');
  // Other threads (ADR-0056) are exactly a clarify without choices; a new subject is an ordinary answer.
  const elsewhere = result.thread?.kind === 'other' ? result.thread.threads : undefined;
  if ((elsewhere !== undefined) !== (clarify && !previous.includes('choices')) || (result.thread?.kind === 'new' && clarify)) fail('Ask response thread is inconsistent');
  // An answer about threads names its question, and is never an Ask again's (which carries no threads).
  if (placed.length > 0 && (!previous.includes('question') || previous.includes('since'))) fail('Ask response thread is inconsistent');
  // A merge joins the one thread the question belongs to; beside choices it waits for the answer to the choice.
  if (result.merge !== undefined && (previous.includes('choices') || result.thread?.kind === 'new' || (elsewhere !== undefined && (elsewhere.length !== 1 || result.merge.includes(elsewhere[0]!))))) fail('Ask response merge is inconsistent');
  for (const item of result.parts) {
    if (item.status === 'answered' && (item.statements.length === 0 || item.gap !== undefined || item.gap_details !== undefined || item.records !== undefined)) fail('Answered part is inconsistent');
    if (item.status === 'partial' && (item.statements.length === 0 || item.records !== undefined)) fail('Partial part is inconsistent');
    if (item.status === 'not_found' && (item.statements.length !== 0 || item.records !== undefined)) fail('Not-found part is inconsistent');
    if (item.status === 'records_only' && (item.statements.length !== 0 || item.records === undefined || item.records.length === 0)) fail('Records-only part is inconsistent');
  }
  if (result.outcome === 'answered' && result.parts.some((item) => item.status === 'partial' || item.status === 'not_found')) fail('Answered outcome is inconsistent');
  if (result.outcome === 'partial' && !result.parts.some((item) => item.status === 'partial' || item.status === 'not_found' || item.status === 'records_only')) fail('Partial outcome is inconsistent');
  if (result.outcome === 'not_found' && (result.direct !== undefined || result.citations.length !== 0 || result.parts.some((item) => item.status !== 'not_found' || item.statements.length !== 0 || item.records !== undefined))) fail('No-evidence outcome is inconsistent');
  if (result.outcome === 'not_found' && result.parts.some(item => item.gap_details?.unsupported_action || item.gap_details?.interrupted)) fail('No-match outcome cannot be an unsupported action or interrupted research');
  // Choices come only with clarify, which names the question asked and says nothing else.
  if ((!clarify && previous.includes('choices')) || (clarify && (result.citations.length !== 0 || result.direct !== undefined || result.notice !== undefined || !previous.includes('question') || previous.includes('since')))) fail('Clarify outcome is inconsistent');
  // `since` answers an Ask again, which names its question; an answer that cites nothing cannot say what is different.
  if (previous.includes('since') && (!previous.includes('question') || result.citations.length === 0)) fail('Ask response since is inconsistent');
  if (canonicalJsonBytes(result).byteLength > PERSON_ANSWER_RESPONSE_MAX_BYTES_V4) fail('Ask response exceeds JSON byte bound');
  return Object.freeze(result) as PersonAnswerResponseV8;
}

/** Whether a decoded answer refers only to messages supplied on this follow-up. */
export function personAnswerRecallFitsV1(recalled: readonly number[] | undefined, messages: readonly string[] | undefined): boolean {
  return recalled === undefined || (messages !== undefined && recalled.every(index => index < messages.length));
}

/**
 * T2 (ADR-0056, ADR-0057): what an answer may say of the threads its Ask sent (`threads`: how many; undefined, not empty,
 * for no list). `unsent`: it names a thread not sent. `unplaced`: it omits its question or, with no `previous` to
 * continue, where the question belongs unless research is waiting for the asker to choose. `unasked`: it carries a label its Ask did not ask for (`labels`), or had no
 * `previous` conversation to label.
 */
export function personAnswerThreadsProblemV1(answer: Pick<PersonAnswerResponseV8, 'question' | 'thread' | 'merge' | 'label' | 'choices'>, threads: number | undefined,
  previous: boolean, labels = false, researchClarification = false): 'unsent' | 'unplaced' | 'unasked' | 'unexpected_choices' | null {
  const named = [...(answer.thread?.kind === 'other' ? answer.thread.threads : []), ...(answer.merge ?? [])];
  if (threads === undefined ? answer.thread !== undefined || answer.merge !== undefined : named.some(index => index >= threads)) return 'unsent';
  if (answer.label !== undefined && !(labels && previous)) return 'unasked';
  const awaitingChoice = answer.choices?.[0]?.citation !== undefined;
  if (answer.choices && (awaitingChoice ? !researchClarification : !previous)) return 'unexpected_choices';
  if (threads !== undefined && (answer.question === undefined || (!previous && answer.thread === undefined && !awaitingChoice))) return 'unplaced';
  return null;
}

export function validatePersonEvidenceOpenRequestV1(value: unknown): PersonEvidenceOpenRequestV1 {
  const input = object(value, 'Evidence open request');
  assertExactKeys(input, ['schema_version', 'citation', ...(Object.hasOwn(input, 'neighbours') ? ['neighbours'] : []), ...(Object.hasOwn(input, 'project_id') ? ['project_id'] : [])], 'Evidence open request');
  if (input.schema_version !== 1 || (Object.hasOwn(input, 'neighbours') && (!Number.isSafeInteger(input.neighbours) || (input.neighbours as number) < 0))) fail('Evidence open request is invalid');
  return boundedRequest({ schema_version: 1 as const, citation: evidenceCitation(input.citation) as PersonAnswerCitationV3, ...(Object.hasOwn(input, 'neighbours') ? { neighbours: input.neighbours as number } : {}), ...(Object.hasOwn(input, 'project_id') ? { project_id: validateProjectIdV1(input.project_id, 'Evidence open request project_id') } : {}) }, 'Evidence open request');
}
