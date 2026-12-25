// Each view copies only the fields the renderer needs, so nothing else the client prints can reach it.
import type {
  Account, Answer, AnswerSource, AppStatus, ApprovedRecord, AskCheckResult, AskScope, AskStep, Audience, ConnectedTools,
  CreatedProject, DocumentSummary, Employees, Extraction, Failure, InvitationSaved, ItemRef, ListItem, ListPage, ListScope, MemberPage, Opened,
  ProjectActivity, ProjectChange, ProjectConfluenceMapping, ConfluenceSpacesPage, ProjectGranolaMapping, GranolaFoldersPage, ProjectJiraMapping, ProjectPage, ProjectSummary, Receipt, RecordPolicy, RecordRead,
  RecordSection, SourceEvidence, SourceRef, ToolAttempt, ToolAttemptStatus, Visibility, WriteStatus, HomeView, OpenItemView, OpenItemsView,
} from '../shared/protocol.js';
import {
  validateEmployeeRosterV1, validateOrganizationDirectoryV1, validateOrganizationPersonToolsV4, validatePersonAskCheckV1, validatePersonAskProgressLineV3, validatePersonAskProgressResultLineV3,
  validatePersonDocumentAssociationReceiptV1, validatePersonListResponseV1, validatePersonOpenResponseV1, validatePersonProjectActivityV1, validatePersonSourceEvidenceV1,
  validateProjectCreateReceiptV1, validateProjectListV2, PERSON_ANSWER_BLOCK_KINDS_V2,
  validateProjectMembersV1, validateProjectMutationReceiptV1, validateProjectSettingsReceiptV1, validateProjectSummaryV2, validatePersonCitedRecordV1, validatePersonReviewResultV1,
  personAnswerRecallFitsV1, personAnswerThreadsProblemV1,
  type PersonAnswerCitationV8, type PersonDocumentMediaTypeV1, type PersonListRowV1, type PersonListVisibilityV1, type PersonOpenDocumentV1, type PersonOpenImportedMeetingV1,
  type PersonOpenItemV1, type PersonOpenNoteV1, type PersonReviewResultsV1, type PersonRunsResultsV1, type ProjectSummaryV2,
  type PersonCitedRecordSectionV1,
} from '@echo-brain/organization-api';
import { externalSourcePermalink } from '../shared/protocol.js';

type Json = Record<string, unknown>;

function object(value: unknown): Json {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new ViewError();
  return value as Json;
}
function text(value: unknown): string {
  if (typeof value !== 'string') throw new ViewError();
  return value;
}

export class ViewError extends Error {
  constructor() { super('invalid_output'); }
}

export function unwrap(raw: unknown): unknown {
  const value = object(raw);
  if (value.ok !== true) throw new ViewError();
  return value.result;
}

function validated<T>(validate: (value: unknown) => T, raw: unknown): T {
  try { return validate(raw); } catch { throw new ViewError(); }
}

/** The client joins every page of the list, so a list may be longer than one response. */
export function reviewsView<K extends keyof PersonReviewResultsV1>(operation: K, raw: unknown): PersonReviewResultsV1[K] {
  return validatePersonReviewResultV1(operation, unwrap(raw), true);
}

export function statusView(raw: unknown): AppStatus {
  const value = object(raw);
  if (value.kind !== 'echo-person-client-status-v1') throw new ViewError();
  const version = text(value.installed_version);
  if (value.signed_in !== true) {
    const ended = value.session_ended !== null && typeof value.session_ended === 'object' ? value.session_ended as Json : {};
    const { reason, connected_authority: authority } = ended;
    return {
      signed_in: false, account: null, client_version: version,
      ...((reason === 'reauthentication_required' || reason === 'sign_in_required') && typeof authority === 'string'
        ? { session_ended: { reason, authority } } : {}),
    };
  }
  const role = value.membership_type;
  if (role !== 'owner' && role !== 'employee') throw new ViewError();
  const account: Account = {
    authority: text(value.connected_authority),
    membership_id: text(value.membership_id),
    display_name: text(value.display_name),
    role,
  };
  return { signed_in: true, account, client_version: version };
}

function projectSummary({ project_id, name, role, created_at, status }: ProjectSummaryV2): ProjectSummary {
  return { project_id, name, role, created_at, status };
}

export function projectPageView(raw: unknown): ProjectPage {
  const page = validated(validateProjectListV2, raw);
  return { items: page.items.map(projectSummary), next_cursor: page.next_cursor };
}

export function projectView(raw: unknown, projectId: string): ProjectSummary {
  const project = validated(validateProjectSummaryV2, raw);
  if (project.project_id !== projectId) throw new ViewError();
  return projectSummary(project);
}

const VISIBILITY: Readonly<Record<PersonListVisibilityV1, Visibility>> = { only_me: 'only-me', team: 'team', project: 'project' };

const MEDIA: Readonly<Record<PersonDocumentMediaTypeV1, DocumentSummary['type']>> = {
  'application/pdf': 'pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'word',
  'text/markdown': 'markdown', 'text/plain': 'text',
};

/** `note:ctx_…`, `document:doc_…`, `meeting:sha256:…` */
function itemRef(ref: string): ItemRef {
  const at = ref.indexOf(':');
  return { kind: ref.slice(0, at) as ItemRef['kind'], id: ref.slice(at + 1) };
}

function listItem(row: PersonListRowV1): ListItem {
  const base = { ref: itemRef(row.ref), title: row.title, added_at: row.added_at, visibility: VISIBILITY[row.visibility], projects: row.projects.map(project => project.name) };
  if (row.kind === 'document') return { ...base, document: { type: MEDIA[row.media_type], size: row.size_bytes, extraction: row.extraction_state } };
  return base;
}

const LIST_SCOPE = { 'only-me': 'only_me', project: 'project' } as const;

/** Nothing of the page's header crosses, and a row never carries a project's id. */
export function listView(raw: unknown, scope: ListScope): ListPage {
  const page = validated(validatePersonListResponseV1, unwrap(raw));
  const echoed = page.scope.kind === 'project' ? page.scope.project_id : undefined;
  if (page.scope.kind !== LIST_SCOPE[scope.kind] || echoed !== (scope.kind === 'project' ? scope.project_id : undefined)) throw new ViewError();
  return { items: page.items.map(listItem), next_cursor: page.next_cursor, meetings_held: page.notice === 'meetings_unavailable' };
}

export function openView(raw: unknown, ref: ItemRef & { readonly kind: Exclude<ItemRef['kind'], 'meeting'> }): Opened {
  const opened = validated(validatePersonOpenResponseV1, unwrap(raw));
  if (opened.ref !== `${ref.kind}:${ref.id}` || !('item' in opened)) throw new ViewError();
  const item = listItem(opened.item);
  // Where an original is filed crosses here only, so the reader can add it to another project.
  const project_ids = opened.item.projects.map(project => project.project_id);
  const next = opened.next_cursor;
  switch (ref.kind) {
    case 'imported_meeting': {
      const { text } = opened as PersonOpenImportedMeetingV1;
      return { kind: 'imported_meeting', content: { context_id: ref.id, title: item.title, text, received_at: item.added_at, audience: item.visibility, project_ids }, next_cursor: next };
    }
    case 'note': {
      const { text } = opened as PersonOpenNoteV1;
      return { kind: 'note', content: { context_id: ref.id, title: item.title, text, received_at: item.added_at, audience: item.visibility, project_ids }, next_cursor: next };
    }
    case 'document': {
      const { filename, chunks } = opened as PersonOpenDocumentV1;
      const { type, size, extraction } = item.document!;
      return { kind: 'document', document: {
        document: {
          document_id: ref.id, title: item.title, filename, received_at: item.added_at, type, size, audience: item.visibility,
          extraction, project_ids,
        },
        chunks: chunks.map(chunk => ({ anchor: chunk.anchor.kind, start: chunk.anchor.start, text: chunk.text })), next_cursor: next,
      } };
    }
  }
}

/** The path stays behind. */
export function savedOriginalView(raw: unknown, documentId: string): null {
  const value = object(unwrap(raw));
  if (value.document_id !== documentId || typeof value.output_path !== 'string') throw new ViewError();
  return null;
}

export function membersView(raw: unknown, projectId: string): MemberPage {
  const page = validated(validateProjectMembersV1, raw);
  if (page.project_id !== projectId) throw new ViewError();
  return { items: page.items.map(({ membership_id, display_name, role }) => ({ membership_id, display_name, role })), next_cursor: page.next_cursor };
}

export function directoryView(raw: unknown): MemberPage {
  const page = validated(validateOrganizationDirectoryV1, raw);
  return { items: page.items.map(({ membership_id, display_name }) => ({ membership_id, display_name })), next_cursor: page.next_cursor };
}

type ProjectSetting = Extract<ProjectChange, { readonly kind: 'rename' | 'archive' | 'unarchive' | 'leave' }>;
const isSetting = (change: ProjectChange): change is ProjectSetting => ['rename', 'archive', 'unarchive', 'leave'].includes(change.kind);

function receiptOf(change: Exclude<ProjectChange, ProjectSetting>): readonly [string, string] {
  switch (change.kind) {
    case 'member-add':
    case 'member-set': return ['member_set', change.membership_id];
    case 'member-remove': return ['member_remove', change.membership_id];
    case 'associate':
    case 'dissociate': return [change.kind, change.context_id];
    case 'document-associate':
    case 'document-dissociate': return [change.kind.slice('document-'.length), change.document_id];
  }
}

export function changeView(raw: unknown, requestId: string, change: ProjectChange): null {
  if (isSetting(change)) {
    // A setting's receipt names its operation: archive for unarchive too.
    const settled = validated(validateProjectSettingsReceiptV1, raw);
    if (settled.request_id !== requestId || settled.project_id !== change.project_id || settled.operation !== (change.kind === 'unarchive' ? 'archive' : change.kind)) {
      throw new ViewError();
    }
    return null;
  }
  const receipt = change.kind === 'document-associate' || change.kind === 'document-dissociate'
    ? validated(validatePersonDocumentAssociationReceiptV1, unwrap(raw)) : validated(validateProjectMutationReceiptV1, raw);
  const [operation, id] = receiptOf(change);
  const named = 'membership_id' in receipt ? receipt.membership_id : 'context_id' in receipt ? receipt.context_id : receipt.document_id;
  if (receipt.request_id !== requestId || receipt.project_id !== change.project_id || receipt.operation !== operation || named !== id) throw new ViewError();
  return null;
}

export function createdView(raw: unknown, requestId: string): CreatedProject {
  const receipt = validated(validateProjectCreateReceiptV1, raw);
  if (receipt.request_id !== requestId) throw new ViewError();
  return { project_id: receipt.project_id };
}

export function employeesView(raw: unknown): Employees {
  return { items: validated(validateEmployeeRosterV1, unwrap(raw)).employees.map(({ email, display_name, membership_status, invitation_state }) =>
    ({ email, display_name, membership: membership_status, invitation: invitation_state })) };
}

/** The path stays behind. */
export function invitationView(raw: unknown, out: string): InvitationSaved {
  const value = object(raw);
  const expires = text(value.expires_at);
  if (value.ok !== true || value.output_path !== out || Number.isNaN(Date.parse(expires))) throw new ViewError();
  return { expires_at: expires };
}

export function revokedView(raw: unknown): null {
  const value = object(raw);
  if (value.ok !== true || value.revoked !== true) throw new ViewError();
  return null;
}

type SourceRevision = Extract<PersonAnswerCitationV8['citation'], { readonly kind: 'source_revision' }>;

function sourceRef({ source_id, revision_id, source_sha256, representation_sha256, anchor_sha256, document_id }: SourceRevision): SourceRef {
  return { source_id, revision_id, source_sha256, representation_sha256, anchor_sha256, ...(document_id === undefined ? {} : { document_id }) };
}

const SHA256 = /^sha256:[a-f0-9]{64}$/;
const REVISION = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const POLICIES: ReadonlySet<string> = new Set<RecordPolicy>(['restricted-reviewer-person-v2', 'project-members-readable-person-v1']);

export function recordRead(value: unknown): RecordRead | null {
  const record = value !== null && typeof value === 'object' ? value as Json : {};
  if (typeof record.record_sha256 !== 'string' || !SHA256.test(record.record_sha256)) return null;
  if (record.policy_id === undefined) return { record_sha256: record.record_sha256 };
  return typeof record.policy_id === 'string' && POLICIES.has(record.policy_id)
    ? { record_sha256: record.record_sha256, policy_id: record.policy_id as RecordPolicy } : null;
}

/**
 * Thread fields and the label are held to what the Ask carried. `threads`: how many were sent; `continued`: whether a previous turn
 * was; `labels`: whether it read labels.
 */
export function answerView(raw: unknown, scope: AskScope, threads?: number, continued = false, labels = false, researchClarification = false, messages?: readonly string[]): Answer {
  let line: ReturnType<typeof validatePersonAskProgressResultLineV3>;
  try {
    line = validatePersonAskProgressResultLineV3(raw);
  } catch {
    // An Authority newer than this desktop may arrange a part in a block this contract does not know: that block is shown as text,
    // and the answer is checked again, whole.
    line = validated(validatePersonAskProgressResultLineV3, withKnownBlocks(raw));
  }
  const { result, receipt } = line;
  const { direct, parts, outcome } = result;
  const sources = result.citations.map(citedSource);
  const { thread, merge, label } = result;
  if (personAnswerThreadsProblemV1(result, threads, continued, labels, researchClarification) !== null
      || !personAnswerRecallFitsV1(result.recalled, messages)) throw new ViewError();
  return { scope, sources, ...(direct === undefined ? {} : { direct }), parts, outcome, receipt: { looked_through: receipt.looked_through },
    ...(result.question === undefined ? {} : { question: result.question }),
    ...(result.since === undefined ? {} : { since: result.since.statements }),
    ...(result.choices === undefined ? {} : { choices: result.choices }), ...(result.recalled === undefined ? {} : { recalled: result.recalled }),
    ...(result.follow_ups === undefined ? {} : { follow_ups: result.follow_ups }),
    ...(thread === undefined ? {} : { thread }), ...(merge === undefined ? {} : { merge }), ...(label === undefined ? {} : { label }) };
}

const BLOCK_KINDS: ReadonlySet<unknown> = new Set(PERSON_ANSWER_BLOCK_KINDS_V2);

function withKnownBlocks(raw: unknown): unknown {
  const line = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw as Json : {};
  const result = line.result !== null && typeof line.result === 'object' && !Array.isArray(line.result) ? line.result as Json : undefined;
  if (result === undefined || !Array.isArray(result.parts)) return raw;
  const known = (block: Json) => BLOCK_KINDS.has(block.kind);
  const parts = result.parts.map(part => {
    if (part === null || typeof part !== 'object' || !Array.isArray((part as Json).blocks)) return part;
    const blocks = ((part as Json).blocks as unknown[]).map(block => {
      if (block === null || typeof block !== 'object' || known(block as Json)) return block;
      const { statements, title } = block as Json;
      return { kind: 'text', statements, ...(typeof title === 'string' ? { title } : {}) };
    });
    return { ...(part as Json), blocks };
  });
  return { ...line, result: { ...result, parts } };
}

const PRIVATE_VISIBILITY: ReadonlySet<string> = new Set(['only_me', 'approver_only']);

function citedSource(citation: PersonAnswerCitationV8): AnswerSource {
  const source = { ...answerSource(citation), cited: citation };
  return PRIVATE_VISIBILITY.has(citation.visibility) ? { ...source, private: true } : source;
}

export function askCheckView(raw: unknown, asked: number): { items: AskCheckResult[] } {
  const check = validated(validatePersonAskCheckV1, raw);
  if (check.items.length !== asked) throw new ViewError();
  return { items: check.items.map(({ state }) => ({ state })) };
}

export function projectActivityView(raw: unknown): { items: ProjectActivity[]; latest_private_note_at?: string | null } {
  const includeOwnNotes = Object.hasOwn(object(raw), 'latest_private_note_at');
  const { items, latest_private_note_at } = validated(value => validatePersonProjectActivityV1(value, includeOwnNotes), raw);
  return { items: [...items], ...(includeOwnNotes ? { latest_private_note_at } : {}) };
}

/** What a search looked in and how much it found never cross. */
export function askStepView(raw: unknown): AskStep {
  const step = validated(validatePersonAskProgressLineV3, raw).progress;
  if (step.type === 'searched') return { type: 'searched' };
  if (step.type === 'read') return { type: 'read', items: step.items.map(answerSource) };
  return { type: 'stage', stage: step.stage, ...(step.pending === undefined ? {} : { pending: step.pending }) };
}

function originalSource(citation: SourceRevision, label: string, ref: string | undefined): AnswerSource {
  const passage = sourceRef(citation);
  const opens = ref ?? (passage.document_id === undefined ? undefined : `document:${passage.document_id}`);
  return opens === undefined ? { kind: 'original', label, ref: passage } : { kind: 'original', label, ref: passage, item: itemRef(opens) };
}

/** A tool container's scope and own id stay behind. */
function answerSource({ citation, label, ref, key }: PersonAnswerCitationV8): AnswerSource {
  switch (citation.kind) {
    case 'approved_record':
      return { kind: 'record', label, record: { record_sha256: citation.record_sha256, policy_id: citation.policy_id }, atom_id: citation.atom_id };
    case 'source_revision': return originalSource(citation, label, ref);
    case 'follow_up': return { kind: 'follow_up', label, item_id: citation.item_id };
    case 'project': return { kind: 'project', label, project_id: citation.project_id };
    case 'person': return { kind: 'person', label, membership_id: citation.membership_id };
    case 'tool': return { kind: 'tool', label, tool_id: citation.tool_id };
    case 'tool_container':
      return { kind: 'container', tool_id: citation.tool_id, label, permalink: citation.permalink, container: citation.container, ...(key === undefined ? {} : { key }) };
    default: {
      const permalink = externalSourcePermalink(citation.kind, citation.permalink);
      if (permalink === null) throw new ViewError();
      return { kind: citation.kind, tool_id: citation.tool_id, label, permalink };
    }
  }
}

/** The tool's own coordinates stay behind. */
export function openItemView(item: PersonOpenItemV1): OpenItemView {
  const current = item.current;
  return {
    item_id: item.item_id, run_id: item.run_id, kind: item.kind,
    ...(item.meeting_origin === undefined ? {} : { meeting_origin: item.meeting_origin }),
    ...(item.decision === undefined ? {} : { decision: item.decision }),
    ...(current === undefined ? {} : { current: {
      source: answerSource(current.citation), says_now: current.says_now,
      ...(current.assignee === undefined ? {} : { assignee: current.assignee }),
      ...(current.status === undefined ? {} : { status: current.status }),
      ...(current.due_at === undefined ? {} : { due_at: current.due_at }),
    } }),
    relation: item.relation, expected: item.expected, due_on: item.due_on, approver: item.approver, owner: item.owner, waits_on: item.waits_on, state: item.state,
    created_at: item.created_at, sent_at: item.sent_at, state_set_at: item.state_set_at, state_set_by: item.state_set_by, owner_set_at: item.owner_set_at,
    owner_set_by: item.owner_set_by, send_included: item.send_included, can: item.can, reach: item.reach,
  };
}

export function homeView(result: PersonRunsResultsV1['home']): HomeView {
  return { send: result.send, items: result.items.map(openItemView), waiting: result.waiting, drafts: result.drafts.map(openItemView) };
}

export function openItemsView(result: PersonRunsResultsV1['items']): OpenItemsView {
  return { items: result.items.map(openItemView), next_cursor: result.next_cursor, summary: result.summary, stages: result.stages };
}

function sourceText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim();
  return cleaned === '' ? undefined : cleaned;
}

function isoTime(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= 64 && !Number.isNaN(Date.parse(value)) ? value : undefined;
}

const RECORD_VISIBILITY: Readonly<Record<RecordPolicy, ApprovedRecord['visibility']>> = {
  'project-members-readable-person-v1': 'project', 'restricted-reviewer-person-v2': 'approver',
};

/** Asked with no policy, it is a meeting the reader opened: the quotes the reader never shows stay behind (ADR-0024). */
export function recordView(raw: unknown, asked: RecordRead): ApprovedRecord {
  const record = validated(validatePersonCitedRecordV1, unwrap(raw));
  const pane = asked.policy_id !== undefined;
  if (record.record_sha256 !== asked.record_sha256 || (pane && record.policy_id !== asked.policy_id)) throw new ViewError();
  const shown = (value: string) => sourceText(value)!;
  const section = ({ items }: PersonCitedRecordSectionV1): RecordSection => ({ items: items.map(({ atom_id, text: itemText, status, owner, quotes }) => ({
    text: shown(itemText), ...(status === 'proposed' || status === 'unresolved' ? { status } : {}), ...(owner === undefined ? {} : { owner }),
    excerpts: pane ? quotes.map(({ quote, started_at }) => ({ quote: shown(quote), ...(started_at === undefined ? {} : { at: started_at }) })) : [], atom_id,
  })) });
  return {
    ...(record.title === undefined ? {} : { title: shown(record.title) }),
    ...(record.approved_at === undefined ? {} : { approved_at: record.approved_at }),
    ...(record.started_at === undefined ? {} : { started_at: record.started_at }),
    ...(record.timezone === undefined ? {} : { timezone: record.timezone }),
    all_day: record.all_day,
    ...(record.approved_by === undefined ? {} : { approved_by: shown(record.approved_by) }),
    participants: record.participants.map(shown), participants_more: record.participants_more,
    visibility: RECORD_VISIBILITY[record.policy_id],
    decisions: section(record.decisions), actions: section(record.actions), rationales: section(record.rationales),
  };
}

export function evidenceView(raw: unknown): SourceEvidence {
  const evidence = validated(validatePersonSourceEvidenceV1, unwrap(raw));
  // Imported v1 packets keep their historical first-line heading for citation identity. The pane
  // presents the current server label separately; it never interprets the heading as review state.
  const review = evidence.imported_meeting_review;
  return { label: evidence.citation.label, text: review === undefined ? evidence.text : evidence.text.slice(evidence.text.indexOf('\n') + 1),
    ...(review === undefined ? {} : { imported_meeting_review: review }) };
}

/** External workspace and account ids stay behind. */
export function toolsView(raw: unknown, membershipId: string): ConnectedTools {
  const tools = validated(validateOrganizationPersonToolsV4, unwrap(raw));
  if (tools.membership_id !== membershipId) throw new ViewError();
  return { tools: tools.tools.map(tool => ({ tool_id: tool.tool_id, name: tool.display_name, status: tool.personal_status })) };
}

export const TOOL_ID = /^[a-z][a-z0-9-]{0,63}$/;
/** Slack's sbl_…, Jira's UUID. */
export const TOOL_ATTEMPT_ID = /^[A-Za-z0-9_-]{1,128}$/;
const ATTEMPT_STATUS: ReadonlySet<string> = new Set(['pending', 'complete', 'cancelled', 'expired', 'failed']);

export function toolAttemptView(raw: unknown): ToolAttempt {
  const value = object(raw);
  const attemptId = value.attempt_id ?? value.attempt;
  const expiresAt = isoTime(value.expires_at);
  if (value.phase !== 'waiting' || typeof attemptId !== 'string' || !TOOL_ATTEMPT_ID.test(attemptId) || expiresAt === undefined) throw new ViewError();
  return { attempt_id: attemptId, expires_at: expiresAt };
}

export function toolAttemptStatusView(raw: unknown): ToolAttemptStatus {
  const value = object(object(raw).result);
  const reason = value.failure_reason;
  if (typeof value.status !== 'string' || !ATTEMPT_STATUS.has(value.status) ||
    !(reason === null || reason === undefined || (typeof reason === 'string' && /^[a-z_]{1,64}$/.test(reason)))) throw new ViewError();
  return { status: value.status as ToolAttemptStatus['status'], failure_reason: typeof reason === 'string' ? reason : null };
}

const EXTRACTION: ReadonlySet<string> = new Set<Extraction>([
  'extracting', 'ready', 'partial', 'no_text', 'encrypted', 'malformed', 'limit_exceeded', 'timed_out', 'unsupported', 'unavailable',
]);
/** A minimal "saved" receipt has none. */
function extraction(value: Json): { extraction: Extraction } | Record<string, never> {
  return typeof value.extraction_state === 'string' && EXTRACTION.has(value.extraction_state)
    ? { extraction: value.extraction_state as Extraction } : {};
}

export function receiptView(raw: unknown, requestId: string, audience: Audience): Receipt {
  const value = object(raw);
  if (value.request_id !== requestId) throw new ViewError();
  return { request_id: requestId, audience, ...extraction(value), ...(value.kind === 'echo-person-update-receipt-v3' ? receivedNoteAt(value) : {}) };
}

export function abandonView(raw: unknown, requestId: string): null {
  const value = object(unwrap(raw));
  if (value.kind !== 'echo-person-document-abandoned-v1' || value.request_id !== requestId) throw new ViewError();
  return null;
}

/** The saved-only status is sent once you leave a project the note names. */
const NOTE_STATUS: ReadonlySet<unknown> = new Set(['echo-person-update-status-v3', 'echo-person-update-saved-v3']);
function receivedNoteAt(value: Json): { received_at?: string } {
  return typeof value.received_at === 'string' && !Number.isNaN(Date.parse(value.received_at)) ? { received_at: value.received_at } : {};
}

export function writeStatusView(raw: unknown, kind: 'note' | 'document'): WriteStatus {
  const value = object(kind === 'document' ? unwrap(raw) : raw);
  if (kind === 'note') return NOTE_STATUS.has(value.kind) && value.status === 'stored' ? { state: 'saved', ...receivedNoteAt(value) } : { state: 'unknown' };
  return value.state === 'saved' ? { state: 'saved', ...extraction(value) } : { state: 'unknown' };
}

const RETRYABLE = new Set(['unavailable', 'transport_failed', 'rate_limited', 'timeout', 'outcome_unknown', 'invalid_output', 'busy',
  'internal', 'failed', 'request_failed', 'invalid_response', 'timed_out', 'stalled', 'research_failed', 'document_completion_failed', 'source_admission_failed']);
/** A write that failed this way may have reached the Authority, unless the client says otherwise. */
const MAYBE_SENT = new Set(['outcome_unknown', 'timeout', 'unavailable', 'transport_failed']);

/** A failure the renderer may see: a code, never the server's or client's text. */
export function failureView(raw: unknown, fallback: string, write: boolean, requestId?: string): Failure {
  const value = raw !== null && typeof raw === 'object' ? raw as Json : {};
  // A tool step that was refused, cancelled or unfinished names its reason instead of a code.
  const code = typeof value.code === 'string' && /^[a-z_]{1,64}$/.test(value.code) ? value.code
    : typeof value.reason === 'string' && /^[a-z_]{1,64}$/.test(value.reason) ? value.reason : fallback;
  // An employee change says more: one the Authority refused was not made, and
  // one it made (whose invitation file could not be written) is not unknown.
  const reported = value.mutation_outcome;
  const outcome = reported === 'unknown' || reported === 'not_submitted' ? reported
    : reported === 'rejected' ? 'not_submitted'
    : reported === 'committed' ? undefined
    : write ? (MAYBE_SENT.has(code) ? 'unknown' : 'not_submitted') : undefined;
  return {
    code,
    retryable: RETRYABLE.has(code),
    ...(outcome === undefined ? {} : { mutation_outcome: outcome }),
    ...(requestId === undefined ? {} : { request_id: requestId }),
  };
}

export function noteTitle(body: string): string {
  const line = body.split(/\r?\n/).map(part => part.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim()).find(part => part.length > 0) ?? '';
  return line.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '').trim();
}

export function projectJiraMappingView(raw: unknown, projectId: string): ProjectJiraMapping {
  const value = object(unwrap(raw));
  if (value.schema_version !== 1 || value.project_id !== projectId || (value.revision !== null && !REVISION.test(text(value.revision)))) throw new ViewError();
  const selected = value.mapping === null ? null : object(value.mapping);
  if (selected !== null && (value.revision === null || !/^[1-9][0-9]{0,19}$/.test(text(selected.project_id)) || !/^[A-Z][A-Z0-9_]{0,63}$/.test(text(selected.project_key)))) throw new ViewError();
  return { project_id: projectId, revision: value.revision as string | null,
    mapping: selected === null ? null : { project_id: text(selected.project_id), project_key: text(selected.project_key) } };
}

export function projectConfluenceMappingView(raw: unknown, projectId: string): ProjectConfluenceMapping {
  const value = object(unwrap(raw));
  if (value.schema_version !== 1 || value.project_id !== projectId || (value.revision !== null && !REVISION.test(text(value.revision)))) throw new ViewError();
  const mapping = value.mapping === null ? null : object(value.mapping);
  if (mapping !== null && (value.revision === null || !Array.isArray(mapping.space_ids) || mapping.space_ids.length < 1 || !mapping.space_ids.every(id => typeof id === 'string' && /^[1-9][0-9]{0,19}$/.test(id)))) throw new ViewError();
  return { project_id: projectId, revision: value.revision as string | null, mapping: mapping === null ? null : { space_ids: [...(mapping.space_ids as string[])] } };
}
export function confluenceSpacesView(raw: unknown): ConfluenceSpacesPage {
  const value = object(unwrap(raw)); if (value.schema_version !== 1 || !Array.isArray(value.items) || (value.next_cursor !== null && (typeof value.next_cursor !== 'string' || !/^[A-Za-z0-9_-]{1,4096}$/.test(value.next_cursor)))) throw new ViewError();
  const items = value.items.map(raw => { const item = object(raw); if (!/^[1-9][0-9]{0,19}$/.test(text(item.id))) throw new ViewError(); return { id: item.id as string, key: text(item.key), name: text(item.name) }; });
  if (new Set(items.map(item => item.id)).size !== items.length) throw new ViewError(); return { items, next_cursor: value.next_cursor as string | null };
}

export function projectGranolaMappingView(raw: unknown, projectId: string): ProjectGranolaMapping {
  const value = object(unwrap(raw));
  if (value.schema_version !== 1 || value.project_id !== projectId || (value.revision !== null && !REVISION.test(text(value.revision)))) throw new ViewError();
  const mapping = value.mapping === null ? null : object(value.mapping);
  if (mapping !== null && (value.revision === null || !Array.isArray(mapping.folder_ids) || mapping.folder_ids.length < 1 || !mapping.folder_ids.every(id => typeof id === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)))) throw new ViewError();
  return { project_id: projectId, revision: value.revision as string | null, mapping: mapping === null ? null : { folder_ids: [...(mapping.folder_ids as string[])] } };
}
export function granolaFoldersView(raw: unknown): GranolaFoldersPage {
  const value = object(unwrap(raw)); if (value.schema_version !== 1 || !Array.isArray(value.items) || (value.next_cursor !== null && (typeof value.next_cursor !== 'string' || !/^[A-Za-z0-9_-]{1,4096}$/.test(value.next_cursor)))) throw new ViewError();
  const items = value.items.map(raw => { const item = object(raw); if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(text(item.id))) throw new ViewError(); return { id: item.id as string, key: text(item.key), name: text(item.name) }; });
  if (new Set(items.map(item => item.id)).size !== items.length) throw new ViewError(); return { items, next_cursor: value.next_cursor as string | null };
}
