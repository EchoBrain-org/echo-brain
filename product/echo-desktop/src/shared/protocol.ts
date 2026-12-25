import type { DocumentReviewRequestV1, DocumentReviewResultV1 } from '@echo-brain/organization-api';
import type {
  PersonAnswerBlockV2, PersonAnswerCardEntityV2, PersonAnswerChoiceV1, PersonAnswerCitationV8, PersonAnswerEventV2, PersonAnswerEvidenceCitationV8,
  PersonAnswerFactV2, PersonAnswerGapDetailsV1, PersonAnswerPreviousV1, PersonAnswerResearchSubjectV1, PersonAnswerTableRowV1, PersonAnswerThreadPlacementV1, PersonAnswerThreadV1,
  PersonAskCheckCitationKindV1, PersonAskCheckItemV1, PersonAskCheckRequestItemV1, PersonAskCheckStateV1, PersonChangesAreaV1, PersonChangesV1, PersonMeetingRequestV2,
  PersonMeetingResultsV2, PersonReviewRequestV1, PersonReviewResultsV1, PersonOpenItemCurrentV1, PersonOpenItemV1, PersonProjectActivityItemV1, PersonRunsRequestV1, PersonRunsResultsV1,
} from '@echo-brain/organization-api';

export interface Account {
  readonly authority: string;
  readonly membership_id: string;
  readonly display_name: string;
  readonly role: 'owner' | 'employee';
}

export interface SessionEnded {
  /** The weekly sign-in passed, or the Authority refused the refresh. */
  readonly reason: 'reauthentication_required' | 'sign_in_required';
  readonly authority: string;
}

export interface AppStatus {
  readonly signed_in: boolean;
  readonly account: Account | null;
  readonly client_version: string;
  readonly document_reviews?: true;
  readonly session_ended?: SessionEnded;
}

export interface ProjectSummary {
  readonly project_id: string;
  readonly name: string;
  readonly role: 'lead' | 'member';
  readonly created_at: string;
  /** Archived projects remain readable, but do not accept new material. */
  readonly status: 'active' | 'archived';
}

export interface ProjectPage {
  readonly items: readonly ProjectSummary[];
  readonly next_cursor: string | null;
}

export type Visibility = 'only-me' | 'team' | 'project';

/** The desktop never lists everything you can read. */
export type ListScope = { readonly kind: 'only-me' } | { readonly kind: 'project'; readonly project_id: string };

/** `id`: a note's context id, a document's id, or an approved meeting's record digest. */
export interface ItemRef {
  readonly kind: 'imported_meeting' | 'note' | 'document' | 'meeting';
  readonly id: string;
}

/** Never an item's text, nor a project's id: `projects` are names. */
export interface ListItem {
  readonly ref: ItemRef;
  readonly title: string;
  readonly added_at: string;
  readonly visibility: Visibility;
  readonly projects: readonly string[];
  readonly document?: { readonly type: DocumentSummary['type']; readonly size: number; readonly extraction: Extraction };
}

/** `meetings_held`: meetings still being indexed wait for a later read. */
export interface ListPage {
  readonly items: readonly ListItem[];
  readonly next_cursor: string | null;
  readonly meetings_held: boolean;
}

export interface DocumentSummary {
  readonly document_id: string;
  readonly title: string;
  readonly filename: string;
  readonly received_at: string;
  readonly type: 'pdf' | 'word' | 'markdown' | 'text';
  readonly size: number;
  readonly audience: Visibility;
  readonly extraction: Extraction;
  readonly project_ids: readonly string[];
}

interface TextChunk {
  readonly anchor: 'page' | 'paragraph';
  readonly start: number;
  readonly text: string;
}

export interface DocumentText {
  readonly document: DocumentSummary;
  readonly chunks: readonly TextChunk[];
  readonly next_cursor: string | null;
}

export interface Member {
  readonly membership_id: string;
  readonly display_name: string;
  /** Absent for a directory entry. */
  readonly role?: 'lead' | 'member';
}

export interface MemberPage {
  readonly items: readonly Member[];
  readonly next_cursor: string | null;
}

/** Resending a change under the same request id never applies it twice. */
export type ProjectChange =
  | { readonly kind: 'member-add' | 'member-remove'; readonly project_id: string; readonly membership_id: string }
  | { readonly kind: 'member-set'; readonly project_id: string; readonly membership_id: string; readonly role: 'lead' | 'member' }
  | { readonly kind: 'associate' | 'dissociate'; readonly project_id: string; readonly context_id: string }
  | { readonly kind: 'document-associate' | 'document-dissociate'; readonly project_id: string; readonly document_id: string }
  | { readonly kind: 'rename'; readonly project_id: string; readonly name: string }
  | { readonly kind: 'archive' | 'unarchive' | 'leave'; readonly project_id: string };

export interface CreatedProject {
  readonly project_id: string;
}

export interface Employee {
  readonly email: string;
  readonly display_name: string;
  readonly membership: 'active' | 'revoked';
  readonly invitation: 'pending' | 'expired' | 'redeemed' | 'none';
}

export interface Employees {
  readonly items: readonly Employee[];
}

/** The path stays in main. */
export interface InvitationSaved {
  readonly expires_at: string;
}

interface ChosenFiles {
  readonly files: readonly FileHandle[];
  readonly refused: readonly string[];
}

export interface ContextContent {
  readonly context_id: string;
  readonly title: string;
  readonly text: string;
  readonly received_at: string;
  readonly audience: Visibility;
  readonly project_ids: readonly string[];
}

export type AskScope = { readonly kind: 'global' } | ProjectScope;

export type ProjectScope = { readonly kind: 'project'; readonly project_id: string };

/** Opaque to the renderer. */
export interface SourceRef {
  readonly source_id: string;
  readonly revision_id: string;
  readonly source_sha256: string;
  readonly representation_sha256: string;
  readonly anchor_sha256: string;
  readonly document_id?: string;
}

export type RecordPolicy = 'restricted-reviewer-person-v2' | 'project-members-readable-person-v1';

export interface RecordRef {
  readonly record_sha256: string;
  readonly policy_id: RecordPolicy;
}

/** No `policy_id`: a meeting the reader opens by its ref, not a record an answer cites. */
export interface RecordRead {
  readonly record_sha256: string;
  readonly policy_id?: RecordPolicy;
}

export type ToolContainerKind = 'jira_project' | 'confluence_space';

export type ExternalAnswerSource =
  | { readonly kind: 'ticket' | 'page'; readonly tool_id: string; readonly label: string; readonly permalink: string }
  | { readonly kind: 'container'; readonly tool_id: string; readonly label: string; readonly permalink: string; readonly container: ToolContainerKind; readonly key?: string };
export type AnswerSource = (
  | { readonly kind: 'record'; readonly label: string; readonly record: RecordRef; readonly atom_id: string }
  | { readonly kind: 'original'; readonly label: string; readonly ref: SourceRef; readonly item?: ItemRef }
  | { readonly kind: 'follow_up'; readonly label: string; readonly item_id: string }
  | { readonly kind: 'project'; readonly label: string; readonly project_id: string }
  | { readonly kind: 'person'; readonly label: string; readonly membership_id: string }
  | { readonly kind: 'tool'; readonly label: string; readonly tool_id: string }
  | ExternalAnswerSource
) & {
  /** Only you, or only its approver, can read it. Set only on an answer's sources. */
  readonly private?: true;
  /** Set only on an answer's sources, exactly as the response carried it: a follow-up, an Ask again and a source check send it back. */
  readonly cited?: PersonAnswerCitationV8;
};

/** A source of any other kind (a person, a tool, a tool container) is never known readable. */
const CHECK_KINDS: readonly PersonAskCheckCitationKindV1[] = ['approved_record', 'source_revision', 'follow_up', 'ticket', 'page', 'project'];
export type CheckCitation = Extract<PersonAnswerEvidenceCitationV8, { readonly kind: PersonAskCheckCitationKindV1 }>;

export function checkOf(source: AnswerSource): CheckCitation | undefined {
  return checkCitation(source.cited?.citation);
}

export function subjectCitation(citation: PersonAnswerEvidenceCitationV8): PersonAnswerEvidenceCitationV8 {
  if (citation.kind !== 'source_revision') return citation;
  const { label: _label, ...coordinates } = citation;
  return coordinates;
}

export function checkCitation(citation: PersonAnswerEvidenceCitationV8 | undefined): CheckCitation | undefined {
  return citation !== undefined && (CHECK_KINDS as readonly string[]).includes(citation.kind) ? citation as CheckCitation : undefined;
}

export type AskStage = 'searching' | 'reading' | 'checking_access' | 'writing';
/** `pending`, only while reading: items about to be read whose names have not come yet. */
export type AskStep = { readonly type: 'stage'; readonly stage: AskStage; readonly pending?: number } | { readonly type: 'searched' }
  | { readonly type: 'read'; readonly items: readonly AnswerSource[] };
/** Items research was shown or read in full, less any the final access check refused. */
export interface AskReceipt {
  readonly looked_through: number;
}

export interface AnswerStatement {
  readonly text: string;
  readonly citation_indexes: readonly number[];
  readonly private: boolean;
}

export type AnswerTableRow = PersonAnswerTableRowV1;

/** Blocks group a part's statements, and add no claim and no citation of their own. */
export type ArrangedBlock = PersonAnswerBlockV2;
export type AnswerEvent = PersonAnswerEventV2;
export type AnswerFact = PersonAnswerFactV2;
export type CardEntity = PersonAnswerCardEntityV2;

export interface AnswerPart {
  readonly question: string;
  readonly status: 'answered' | 'partial' | 'not_found' | 'records_only';
  readonly statements: readonly AnswerStatement[];
  readonly gap?: string;
  readonly gap_details?: PersonAnswerGapDetailsV1;
  readonly records?: readonly AnswerStatement[];
  /** Absent only when the part has no statements. */
  readonly blocks?: readonly ArrangedBlock[];
}

export type AskChoice = PersonAnswerChoiceV1;
export type AskResearchSubject = PersonAnswerResearchSubjectV1;

export interface Answer {
  readonly scope: AskScope;
  readonly sources: readonly AnswerSource[];
  readonly direct?: AnswerStatement;
  /** Empty when Ask asks which one (`clarify`), or when the reply only recalls earlier messages. */
  readonly parts: readonly AnswerPart[];
  readonly outcome: 'answered' | 'partial' | 'not_found' | 'clarify';
  readonly receipt: AskReceipt;
  /** The full question answered, only for an Ask that carried `previous` or `threads`. */
  readonly question?: string;
  readonly recalled?: readonly number[];
  /** Only for Ask again. Empty when nothing material changed. */
  readonly since?: readonly AnswerStatement[];
  /** Only with outcome `clarify`. */
  readonly choices?: readonly AskChoice[];
  /** Open-item ids alone: the page reads each card live, so a kept turn never holds what one said. */
  readonly follow_ups?: readonly string[];
  /** Where the question belongs, when not in the thread it continued. */
  readonly thread?: PersonAnswerThreadPlacementV1;
  /** By place among the threads sent: those on the subject of the one it belongs to. */
  readonly merge?: readonly number[];
  /** Only for a follow-up. The page keeps it only when every word of it was typed in the conversation. */
  readonly label?: string;
}

export type TimelineAnswer = Omit<Answer, 'receipt' | 'question' | 'since' | 'choices' | 'thread' | 'merge' | 'label' | 'recalled'>;

interface TurnClarification {
  /** Only the person's typed replies. The breaks are offsets of the newlines inserted between them. */
  readonly clarification?: string;
  readonly clarification_breaks?: readonly number[];
}

export interface PendingTurn extends TurnClarification {
  /** Whether the original question was typed, rather than selected or replayed. Older entries have no marker. */
  readonly authored?: boolean;
  readonly id: string;
  readonly asked_at: string;
  readonly text: string;
  readonly scope: AskScope;
  readonly follows: string | null;
  readonly needs_clarification?: true;
  /** Repeat the same placement decision when a person resumes an interrupted question. */
  readonly action?: 'again' | 'everywhere';
  readonly fixed?: true;
  readonly candidate?: true;
}

/** Kept in the account's file on this device, never sent to the Authority. */
export type TimelineEntry = PendingTurn | TimelineTurn;

export interface RecalledMessageRef {
  readonly turn: string;
  /** A sole clarification, or its one-based position when the person sent more than one. */
  readonly clarification?: true | number;
}

export interface TimelineTurn extends TurnClarification {
  readonly authored?: boolean;
  /** Empty: an explicit recall with no match. */
  readonly recalled?: readonly RecalledMessageRef[];
  /** Evidence the person selected to identify the subject. Access to each governs the whole answer. */
  readonly subject_citations?: readonly PersonAnswerEvidenceCitationV8[];
  readonly id: string;
  /** By this computer's clock. */
  readonly asked_at: string;
  readonly text: string;
  /** Shown when the turn is folded, and what Ask again asks. The model may have written it. */
  readonly question: string;
  readonly scope: AskScope;
  readonly answer: TimelineAnswer;
  readonly since?: readonly AnswerStatement[];
  readonly again_of?: string;
  /**
   * Sources, by index, a check found unreadable. What cites them stays hidden until a check finds them readable again; a check
   * that cannot tell (`unknown`) changes nothing.
   */
  readonly unreadable?: readonly number[];
  /**
   * Every sentence cites every item it rests on. A turn without this mark may rest on one it does not cite, which no check can ask
   * about, so a follow-up or Ask again carries its question only.
   */
  readonly citations_complete?: true;
  /**
   * The person's own words. `question` may be model-written, from sources readable then, so it is sent only when a check made just
   * then finds every source of the turn readable; otherwise these words are. A turn saved before this field has none, and its
   * `question` counts as model-written.
   */
  readonly typed?: string;
  /**
   * The turn this one's question was derived from, or null. A resolved question may name what that turn's sources said, so it goes
   * only while every turn back along this chain checks readable. A turn saved before this field has none, and fails that.
   */
  readonly follows?: string | null;
  /** Its first turn's id, never sent. A turn saved before threads belongs to the thread of the turn it followed in the same place. */
  readonly thread?: string;
  /**
   * The turns, by id, its request carried, and for a choice the offering request's: what its full question may have been written
   * from. `[]` marks a turn saved before threads once it is named.
   */
  readonly carried?: readonly string[];
  /** Kept only when every word of it was typed in the conversation. The newest that still passes labels the conversation. */
  readonly label?: string;
  /** Threads, by id, that are one conversation with this turn's. Written with the turn and never changed; nothing else records a link. */
  readonly continues?: readonly string[];
}

export const THREAD_ACTIVE_MS = 7 * 24 * 60 * 60_000;

/**
 * One turn: an answer of at most the API's PERSON_ANSWER_RESPONSE_MAX_BYTES_V4, with its sources' citations beside it. A literal,
 * as the page's bundle leaves the API's entry module out; a test holds it above the API's bound.
 */
export const MAX_TIMELINE_PUT_BYTES = 4 * 1024 * 1024;

/** `same`: you can still read it. */
export type AskCheckState = PersonAskCheckStateV1;
export type AskCheckItem = PersonAskCheckRequestItemV1;
export type AskCheckResult = Pick<PersonAskCheckItemV1, 'state'>;
/**
 * The Authority's one Person request body bound, MAX_ORGANIZATION_API_BODY_BYTES. A literal, as the API's entry module would pull
 * node:crypto into the page's bundle; a unit test pins the two equal.
 */
export const MAX_REQUEST_BYTES = 1024 * 1024;

/** The asker's own context: never evidence, never stored. */
export type AskPrevious = PersonAnswerPreviousV1;

/** Only the asker's own typed words, never stored. */
export type AskThread = PersonAnswerThreadV1;

export type ProjectActivity = PersonProjectActivityItemV1;

export interface SourceEvidence {
  readonly label: string;
  readonly text: string;
  /** Imported notes alone have a review state, and it never makes them an approved record. */
  readonly imported_meeting_review?: 'not_reviewed' | 'reviewed' | 'nothing_to_review';
}

export interface RecordItem {
  readonly text: string;
  readonly status?: 'proposed' | 'unresolved';
  /** An action's owner, only as the approver confirmed it at approval. */
  readonly owner?: string;
  readonly excerpts: readonly { readonly quote: string; readonly at?: string }[];
  readonly atom_id: string;
}

export interface RecordSection {
  readonly items: readonly RecordItem[];
}

export interface ApprovedRecord {
  readonly title?: string;
  readonly approved_at?: string;
  readonly started_at?: string;
  readonly timezone?: string;
  readonly all_day: boolean;
  readonly approved_by?: string;
  /** `participants_more`: true only from an older Authority, which left some names out. */
  readonly participants: readonly string[];
  readonly participants_more: boolean;
  readonly visibility: 'project' | 'approver';
  readonly decisions: RecordSection;
  readonly actions: RecordSection;
  readonly rationales: RecordSection;
}

export type Opened =
  | { readonly kind: 'imported_meeting'; readonly content: ContextContent; readonly next_cursor: string | null }
  | { readonly kind: 'note'; readonly content: ContextContent; readonly next_cursor: string | null }
  | { readonly kind: 'document'; readonly document: DocumentText };

export type Audience =
  | { readonly kind: 'only-me' }
  | { readonly kind: 'project'; readonly project_id: string }
  | { readonly kind: 'projects'; readonly project_ids: readonly string[] }
  | { readonly kind: 'team' };

/** One whole answer, as a kept turn holds one. */
export const MAX_COPY_CHARACTERS = MAX_TIMELINE_PUT_BYTES;

export type Extraction = 'extracting' | 'ready' | 'partial' | 'no_text' | 'encrypted' | 'malformed' | 'limit_exceeded' | 'timed_out'
  | 'unsupported' | 'unavailable';

export interface Receipt {
  readonly received_at?: string;
  readonly request_id: string;
  readonly audience: Audience;
  readonly extraction?: Extraction;
}

/** `unavailable`: not turned on for your organization. */
export type ToolStatus = 'linked' | 'unlinked' | 'revoked' | 'unavailable';

export interface ConnectedTool {
  readonly tool_id: string;
  readonly name: string;
  readonly status: ToolStatus;
}

export interface ToolAttempt {
  readonly attempt_id: string;
  readonly expires_at: string;
}

/** `failure_reason`: the tool's own code, when it failed. */
export interface ToolAttemptStatus {
  readonly status: 'pending' | 'complete' | 'cancelled' | 'expired' | 'failed';
  readonly failure_reason: string | null;
}

export interface ConnectedTools {
  readonly tools: readonly ConnectedTool[];
}

export interface WriteStatus {
  readonly received_at?: string;
  readonly state: 'saved' | 'not_saved' | 'unknown';
  readonly extraction?: Extraction;
}

export interface FileHandle {
  readonly handle: string;
  readonly name: string;
  readonly size?: number;
}

export interface Failure {
  readonly code: string;
  readonly retryable: boolean;
  /** Present for writes: whether the change may already have been applied. */
  readonly mutation_outcome?: 'unknown' | 'not_submitted';
  readonly request_id?: string;
}

export type Result<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: Failure };

export type UpdateState =
  | { readonly state: 'none' }
  /** This release should update itself, but its updater could not start. */
  | { readonly state: 'off' }
  | { readonly state: 'available' | 'installing' | 'restart'; readonly release: string }
  | { readonly state: 'failed'; readonly release: string; readonly reason: 'failed' | 'location' };

/** The account the renderer is showing; host calls refuse to run for another. */
export interface Expect {
  readonly authority: string;
  readonly membership_id: string;
}

export function sameExpect(a: Expect | null | undefined, b: Expect | null | undefined): boolean {
  return a != null && b != null && a.authority === b.authority && a.membership_id === b.membership_id;
}

export const SESSION_ENDED: readonly string[] = ['reauthentication_required', 'sign_in_required'];

/** Failures that say the account on screen is gone (signed out or switched under it), not the call. */
export const ACCOUNT_GONE: readonly string[] = ['signed_out', 'account_changed', 'unauthorized', 'stale_access_state', ...SESSION_ENDED];

export const CHANGE_AREAS: readonly PersonChangesAreaV1[] = ['projects', 'follow_ups', 'reviews'];

export interface ProjectJiraMapping {
  project_id: string;
  revision: string | null;
  mapping: { project_id: string; project_key: string } | null;
}

export interface ConfluenceSpace { id: string; key: string; name: string }
export interface ProjectConfluenceMapping {
  project_id: string;
  revision: string | null;
  mapping: { space_ids: readonly string[] } | null;
}
export interface ConfluenceSpacesPage { items: readonly ConfluenceSpace[]; next_cursor: string | null }
export interface GranolaFolder { id: string; key: string; name: string }
export interface ProjectGranolaMapping {
  project_id: string;
  revision: string | null;
  mapping: { folder_ids: readonly string[] } | null;
}
export interface GranolaFoldersPage { items: readonly GranolaFolder[]; next_cursor: string | null }

/** Read live for you in this request, and never stored. */
interface OpenItemCurrent extends Omit<PersonOpenItemCurrentV1, 'citation'> {
  readonly source: AnswerSource;
}
/** `decision` only when you can read it, `current` only when you could open it. `reach`: `unavailable` is an outage, never lost access. */
export interface OpenItemView extends Omit<PersonOpenItemV1, 'current'> {
  readonly current?: OpenItemCurrent;
}
export interface HomeView extends Omit<PersonRunsResultsV1['home'], 'items' | 'drafts'> {
  readonly items: readonly OpenItemView[];
  readonly drafts: readonly OpenItemView[];
}
export interface OpenItemsView extends Omit<PersonRunsResultsV1['items'], 'items'> {
  readonly items: readonly OpenItemView[];
}
export interface RunsResults {
  list: PersonRunsResultsV1['list'];
  next: PersonRunsResultsV1['next'];
  retry: PersonRunsResultsV1['retry'];
  home: HomeView;
  items: OpenItemsView;
  item: OpenItemView;
  send: PersonRunsResultsV1['send'];
  set_state: PersonRunsResultsV1['set_state'];
  assign: PersonRunsResultsV1['assign'];
  send_item: PersonRunsResultsV1['send_item'];
  edit: PersonRunsResultsV1['edit'];
}

export interface HostMethods {
  'reviews': { params: { expect: Expect; request: PersonReviewRequestV1 }; result: PersonReviewResultsV1[keyof PersonReviewResultsV1] };
  'runs': { params: { expect: Expect; request: PersonRunsRequestV1 }; result: RunsResults[keyof RunsResults] };
  'capture.submit': { params: { expect: Expect; file: string }; result: PersonMeetingResultsV2['submit'] };
  'tools.meetings': { params: { expect: Expect; request: PersonMeetingRequestV2 }; result: PersonMeetingResultsV2[keyof PersonMeetingResultsV2] };

  'app.status': { params: Record<string, never>; result: AppStatus };
  'signin.begin': { params: { authority_url: string }; result: AppStatus };
  /** The renderer names a file only by a handle main issued; main swaps in the path. */
  'signin.invitation': { params: { invitation_handle: string }; result: AppStatus };
  'projects.list': { params: { expect: Expect; status?: 'active' | 'archived'; cursor?: string }; result: ProjectPage };
  /** One fingerprint per area, no content. */
  'changes.read': { params: { expect: Expect }; result: PersonChangesV1 };
  'list.page': { params: { expect: Expect; scope: ListScope; cursor?: string }; result: ListPage };
  /** Never a meeting: the reader reads one with `ask.record`. */
  'open.ref': { params: { expect: Expect; ref: ItemRef; cursor?: string }; result: Opened };
  'documents.review': { params: { expect: Expect; request: DocumentReviewRequestV1 }; result: DocumentReviewResultV1 };
  'documents.save': { params: { expect: Expect; document_id: string; save_handle: string }; result: null };
  'projects.read': { params: { expect: Expect; project_id: string }; result: ProjectSummary };
  'projects.members': { params: { expect: Expect; project_id: string; cursor?: string }; result: MemberPage };
  'people.directory': { params: { expect: Expect; query?: string; cursor?: string }; result: MemberPage };
  /** Only the Authority's receipt says a change was made. */
  'projects.change': { params: { expect: Expect; request_id: string; change: ProjectChange }; result: null };
  /** Made once per request id. */
  'projects.create': { params: { expect: Expect; request_id: string; name: string }; result: CreatedProject };
  'employees.list': { params: { expect: Expect }; result: Employees };
  'employees.invite': { params: { expect: Expect; name: string; email: string; invitation_handle: string }; result: InvitationSaved };
  'employees.reissue': { params: { expect: Expect; email: string; invitation_handle: string }; result: InvitationSaved };
  'employees.revoke': { params: { expect: Expect; email: string }; result: null };
  'notes.submit': { params: { expect: Expect; request_id: string; text: string; audience: Audience; project_ids: readonly string[] }; result: Receipt };
  'documents.upload': {
    params: { expect: Expect; request_id: string; file_handle: string; title: string; audience: Audience; project_ids: readonly string[] };
    result: Receipt;
  };
  'ask.run': { params: { expect: Expect; question: string; scope: AskScope; cancel_id: string; previous?: AskPrevious; threads?: AskThread[]; research_subjects?: readonly AskResearchSubject[];
    meeting?: string }; result: Answer };
  /** Oldest first; an unreadable file reads as empty. */
  'timeline.read': { params: { expect: Expect }; result: { turns: TimelineEntry[] } };
  /** With `known`, updates only a turn the file still holds. */
  'timeline.put': { params: { expect: Expect; turn: TimelineEntry; known?: true }; result: Record<string, never> };
  /** Content-free, in the items' order. */
  'ask.check': { params: { expect: Expect; items: AskCheckItem[] }; result: { items: AskCheckResult[] } };
  /** Per project you are in, the newest arrival from someone else you can read (C2). */
  'projects.activity': { params: { expect: Expect }; result: { items: ProjectActivity[]; latest_private_note_at?: string | null } };
  'ask.cancel': { params: { cancel_id: string }; result: null };
  'ask.source': { params: { expect: Expect; scope: AskScope; ref: SourceRef }; result: SourceEvidence };
  'ask.record': { params: { expect: Expect; record: RecordRead }; result: ApprovedRecord };
  'writes.status': { params: { expect: Expect; request_id: string; kind: 'note' | 'document' }; result: WriteStatus };
  /** Resends a document's retained original under the same request. */
  'documents.retry': { params: { expect: Expect; request_id: string; audience: Audience }; result: Receipt };
  'documents.abandon': { params: { expect: Expect; request_id: string }; result: null };
  'account.signOut': { params: { expect: Expect }; result: AppStatus };
  'account.tools': { params: { expect: Expect }; result: ConnectedTools };
  /** Project members read the mapping; only leads can change it. */
  'projects.jiraRead': { params: { expect: Expect; project_id: string }; result: ProjectJiraMapping };
  'projects.jiraSet': { params: { expect: Expect; project_id: string; request_id: string; expected_revision: string | null; jira_project: string | null }; result: ProjectJiraMapping };
  'projects.confluenceRead': { params: { expect: Expect; project_id: string }; result: ProjectConfluenceMapping };
  'projects.granolaRead': { params: { expect: Expect; project_id: string }; result: ProjectGranolaMapping };
  'projects.confluenceSet': { params: { expect: Expect; project_id: string; request_id: string; expected_revision: string | null; space_ids: readonly string[] | null }; result: ProjectConfluenceMapping };
  'projects.granolaSet': { params: { expect: Expect; project_id: string; request_id: string; expected_revision: string | null; folder_ids: readonly string[] | null }; result: ProjectGranolaMapping };
  'projects.confluenceSpaces': { params: { expect: Expect; cursor?: string }; result: ConfluenceSpacesPage };
  'projects.granolaFolders': { params: { expect: Expect; cursor?: string }; result: GranolaFoldersPage };
  'tools.connect': { params: { expect: Expect; tool_id: string }; result: ToolAttempt };
  /** A status read is what completes a started connection. */
  'tools.status': { params: { expect: Expect; tool_id: string; attempt_id: string }; result: ToolAttemptStatus };
  'tools.cancel': { params: { expect: Expect; tool_id: string; attempt_id: string }; result: ToolAttemptStatus };
  'tools.disconnect': { params: { expect: Expect; tool_id: string }; result: null };
}

export interface MainMethods {
  'source.reviewFolder': { params: { expect: Expect; context_id: string }; result: null };
  'source.openExternal': { params: { kind: ExternalAnswerSource['kind']; permalink: string }; result: null };
  'dialog.openDocument': { params: Record<string, never>; result: FileHandle | null };
  'dialog.openDocuments': { params: Record<string, never>; result: ChosenFiles };
  /** `name` only suggests the folder's name. */
  'dialog.saveInvitation': { params: { name: string; reissue?: boolean }; result: FileHandle | null };
  'invitation.show': { params: { invitation_handle: string }; result: null };
  'clipboard.writeText': { params: { text: string }; result: null };
  'dialog.openInvitation': { params: Record<string, never>; result: FileHandle | null };
  'dialog.saveDocument': { params: { name: string }; result: FileHandle | null };
  /** Quitting asks first while a save's or a project change's outcome is unknown. */
  'app.setUnresolved': { params: { unresolved: boolean; file?: boolean; change?: boolean }; result: null };
  'app.retryHost': { params: Record<string, never>; result: null };
  /** A point in the window, in CSS pixels. */
  'menu.account': { params: { x: number; y: number }; result: null };
  'update.status': { params: Record<string, never>; result: UpdateState };
  /** Refused while work is unresolved. */
  'update.install': { params: { release: string }; result: null };
  'notice.show': { params: Notice; result: null };
  /** desktop.log gets codes only: never a digest or an id. */
  'log.changes': { params: { moved: readonly PersonChangesAreaV1[] }; result: null };
}

export type Methods = HostMethods & MainMethods;
export type MethodName = keyof Methods;
export type HostMethodName = keyof HostMethods;

/**
 * The client's own 40 s stall, plus up to two 15 s session refreshes before the request goes out and 20 s to start the client. A
 * unit test pins the relation. A literal, as the page's bundle leaves the API's entry module out.
 */
export const ASK_RUN_SILENCE_MS = 90_000;

/** Its keys are main's allowlist of host methods. */
export const HOST_TIMEOUT_MS: Readonly<Record<HostMethodName, number>> = {
  'app.status': 5_000, 'signin.begin': 660_000, 'signin.invitation': 660_000, 'projects.list': 45_000, 'changes.read': 15_000,
  'list.page': 45_000, 'open.ref': 45_000, 'notes.submit': 45_000, 'documents.upload': 720_000,
  // An Ask's limit is a silence, started again by every line the client prints. A cited passage prints nothing until it answers: the
  // client's 15 s read and its session's 15 s, and 15 s to start the client.
  'ask.run': ASK_RUN_SILENCE_MS, 'ask.cancel': 5_000, 'ask.source': 45_000, 'ask.record': 45_000, 'writes.status': 45_000, 'documents.retry': 720_000, 'documents.abandon': 15_000,
  'account.signOut': 45_000, 'account.tools': 45_000,
  'documents.review': 330_000, 'documents.save': 720_000, 'projects.read': 45_000, 'projects.members': 45_000,
  'people.directory': 45_000, 'projects.change': 45_000, 'projects.create': 45_000, 'employees.list': 45_000, 'employees.invite': 45_000,
  'employees.reissue': 45_000, 'employees.revoke': 45_000,
  'projects.granolaRead': 45_000, 'projects.granolaSet': 90_000, 'projects.granolaFolders': 45_000, 'projects.jiraRead': 45_000, 'projects.jiraSet': 90_000, 'projects.confluenceRead': 45_000, 'projects.confluenceSet': 90_000, 'projects.confluenceSpaces': 45_000,
  'capture.submit': 315_000, 'tools.meetings': 315_000, 'runs': 45_000, 'tools.connect': 45_000, 'tools.status': 45_000, 'tools.cancel': 45_000, 'tools.disconnect': 45_000,
  'reviews': 90_000,
  'timeline.read': 15_000, 'timeline.put': 15_000, 'ask.check': 30_000, 'projects.activity': 15_000,
};
export const MAIN_METHODS: readonly (keyof MainMethods)[] = [
  'source.reviewFolder', 'source.openExternal', 'dialog.openDocument', 'clipboard.writeText', 'dialog.openInvitation', 'app.setUnresolved', 'app.retryHost', 'menu.account',
  'dialog.saveDocument', 'dialog.openDocuments', 'dialog.saveInvitation', 'invitation.show', 'update.status', 'update.install', 'notice.show', 'log.changes',
];
export const WRITE_METHODS: ReadonlySet<string> = new Set<HostMethodName>([
  'notes.submit', 'documents.upload', 'documents.retry', 'projects.change', 'projects.create', 'employees.invite', 'employees.reissue',
  'employees.revoke', 'capture.submit', 'tools.meetings', 'runs', 'tools.disconnect', 'projects.jiraSet', 'projects.confluenceSet', 'projects.granolaSet',
  'reviews', 'documents.review',
]);
const READ_OPERATIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  'tools.meetings': new Set<PersonMeetingRequestV2['operation']>(['home', 'browse', 'open', 'capture_status']),
  reviews: new Set<PersonReviewRequestV1['operation']>(['reviews', 'review_open']),
  runs: new Set<PersonRunsRequestV1['operation']>(['list', 'home', 'items', 'item']),
};
/** An operation not known to only read counts as a write. */
export function isWriteCall(method: string, params: unknown): boolean {
  if (!WRITE_METHODS.has(method)) return false;
  if (method === 'documents.review') return (params as Partial<HostMethods['documents.review']['params']>)?.request?.op !== 'open';
  const operation = (params as { request?: { operation?: unknown } | null } | null | undefined)?.request?.operation;
  return !(typeof operation === 'string' && READ_OPERATIONS[method]?.has(operation) === true);
}
export function mayChange(method: string, params: unknown): boolean {
  return isWriteCall(method, params) || method === 'timeline.put';
}
/** Only these reach the log by name. */
const RUNS_OPERATIONS: ReadonlySet<string> = new Set<PersonRunsRequestV1['operation']>(
  ['list', 'home', 'next', 'retry', 'items', 'item', 'send', 'set_state', 'assign', 'send_item', 'edit'],
);
/** Content-free: never an id, a scope id or a cursor. */
export function rpcLogName(method: string, params: unknown): string {
  if (method !== 'runs') return method;
  const request = (params as { request?: unknown } | null | undefined)?.request;
  if (request === null || typeof request !== 'object') return method;
  const { operation, read } = request as Record<string, unknown>;
  if (typeof operation !== 'string' || !RUNS_OPERATIONS.has(operation)) return method;
  return `runs.${operation}${read === 'rows' || read === 'counts' ? ` ${read}` : ''}`;
}
/** Releases can share a version; the commit tells them apart. */
export function versionLine(version: string, build: { readonly source_sha: string; readonly dirty: boolean } | null): string {
  return build === null ? `ECHO ${version}` : `ECHO ${version} · ${build.source_sha.slice(0, 7)}${build.dirty ? ' (modified)' : ''}`;
}
/** Each replies with the account status, from which main keeps the Account menu current. */
export const STATUS_METHODS: ReadonlySet<string> = new Set<HostMethodName>(['app.status', 'signin.begin', 'signin.invitation', 'account.signOut']);

export type AccountCommand = 'signin' | 'invitation' | 'switch' | 'signout' | 'tools';

export interface Events {
  'meeting.open': { expect: Expect; contextId: string; draft: boolean };
  'capture.open': Record<string, never>;
  /**
   * `onScreen`: shown, not minimized, not covered by other windows. `front`: ECHO is the active app on macOS; elsewhere its window
   * is focused.
   */
  'window.state': { onScreen: boolean; front: boolean };
  'system.woke': Record<string, never>;
  'signin.phase': { phase: 'open-browser' | 'installed'; browser_opened?: boolean };
  'host.restarted': Record<string, never>;
  'host.failed': Record<string, never>;
  'account.command': { command: AccountCommand };
  'organization.open': Record<string, never>;
  'update.changed': UpdateState;
  'notice.open': { target: NoticeTarget };
  'ask.progress': AskProgressNotice;
}
export interface AskProgressNotice {
  readonly cancel_id: string;
  readonly expect: Expect;
  readonly step: AskStep;
}
export type EventName = keyof Events;

export interface HostRequest {
  readonly id: number;
  readonly method: HostMethodName;
  readonly params: unknown;
}
export interface HostReply {
  readonly id: number;
  readonly result: Result<unknown>;
}
export interface HostNotice {
  readonly notice: 'signin.phase' | 'open-external' | 'ask.progress';
  readonly payload: unknown;
}

export function externalUrl(raw: unknown): string | null {
  try {
    const url = new URL(String(raw));
    return url.protocol === 'https:' && url.username === '' && url.password === '' ? url.href : null;
  } catch {
    return null;
  }
}

/** The provider validated tenant and identity; this display boundary constrains URL safety. */
function webPermalink(raw: unknown, allowQuery: boolean): string | null {
  if (typeof raw !== 'string' || raw.length > 2048 || /[\s\\\p{Cc}]/u.test(raw)) return null;
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && url.hostname !== '' && url.username === '' && url.password === '' &&
      (allowQuery || url.search === '') && url.hash === '' && url.href === raw ? raw : null;
  } catch { return null; }
}

/** Page identifiers can be carried in the provider's query string. */
export const pagePermalink = (raw: unknown): string | null => webPermalink(raw, true);
/** A ticket display link has no embedded authorization or redirect parameters. */
export const ticketPermalink = (raw: unknown): string | null => webPermalink(raw, false);

export function externalSourcePermalink(kind: unknown, raw: unknown): string | null {
  return kind === 'ticket' || kind === 'container' ? ticketPermalink(raw) : kind === 'page' ? pagePermalink(raw) : null;
}

export const ITEM_ID = /^itm_[A-Za-z0-9-]{4,60}$/;
const NOTICE_PROJECT_ID = /^prj_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** In characters. Presentation only: a click opens the whole item. */
export const NOTICE_TEXT_MAX = 200;
/** Two titles or names and the words between them. */
const NOTICE_LINE_MAX = 2 * NOTICE_TEXT_MAX + 120;


export type NoticeTarget = { readonly kind: 'item'; readonly item_id: string } | { readonly kind: 'items'; readonly item_ids: readonly string[] }
  | { readonly kind: 'project'; readonly project_id: string };

export interface Notice {
  readonly text: string;
  readonly target: NoticeTarget;
}

export function noticeOf(params: unknown): Notice | null {
  const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
  if (!record(params) || Object.keys(params).sort().join() !== 'target,text') return null;
  const { text, target } = params;
  if (typeof text !== 'string' || text.trim() === '' || [...text].length > NOTICE_LINE_MAX || /\p{Cc}/u.test(text) || !record(target)) return null;
  const keys = Object.keys(target).sort().join();
  const ids = target.item_ids;
  if (target.kind === 'items' && keys === 'item_ids,kind' && Array.isArray(ids) && ids.length >= 2
      && ids.every(id => typeof id === 'string' && ITEM_ID.test(id)) && new Set(ids).size === ids.length) {
    return { text: text.trim(), target: { kind: 'items', item_ids: [...ids as string[]] } };
  }
  if (target.kind === 'item' && keys === 'item_id,kind' && typeof target.item_id === 'string' && ITEM_ID.test(target.item_id)) {
    return { text: text.trim(), target: { kind: 'item', item_id: target.item_id } };
  }
  if (target.kind === 'project' && keys === 'kind,project_id' && typeof target.project_id === 'string' && NOTICE_PROJECT_ID.test(target.project_id)) {
    return { text: text.trim(), target: { kind: 'project', project_id: target.project_id } };
  }
  return null;
}

export function changesLogLine(params: unknown): string | null {
  if (params === null || typeof params !== 'object' || Array.isArray(params)) return null;
  const { moved } = params as Record<string, unknown>;
  if (Object.keys(params).join() !== 'moved' || !Array.isArray(moved) || moved.length === 0) return null;
  const areas: readonly string[] = CHANGE_AREAS;
  if (!moved.every(area => typeof area === 'string' && areas.includes(area)) || new Set(moved).size !== moved.length) return null;
  return `changes moved ${areas.filter(area => moved.includes(area)).join(',')}`;
}

export function paramsLimit(method: string): number {
  return method === 'timeline.put' || method === 'clipboard.writeText' ? MAX_TIMELINE_PUT_BYTES : MAX_REQUEST_BYTES;
}
/** Deeper than any request's parameters: it bounds the walk, and ends a cycle a structured clone can carry. */
const MAX_PARAMS_DEPTH = 32;

/**
 * Null past `limit`, or for anything but plain JSON data: a Map, Set, Date or typed array crosses IPC intact, where JSON would
 * write `{}`.
 */
export function plainJsonBytes(value: unknown, limit: number): number | null {
  const encoder = new TextEncoder();
  let total = 0;
  const add = (bytes: number): boolean => (total += bytes) <= limit;
  // Quotes, and at least a byte a UTF-16 unit before encoding it, so a long string is never encoded.
  const text = (node: string): boolean => add(2 + node.length) && add(encoder.encode(JSON.stringify(node)).length - 2 - node.length);
  const walk = (node: unknown, depth: number): boolean => {
    if (node === null || node === undefined) return add(4);
    if (typeof node === 'string') return text(node);
    if (typeof node === 'number') return Number.isFinite(node) && add(String(node).length);
    if (typeof node === 'boolean') return add(node ? 4 : 5);
    if (typeof node !== 'object' || depth >= MAX_PARAMS_DEPTH) return false;
    if (Array.isArray(node)) {
      // Brackets and commas first: a sparse array's length alone can pass the limit.
      if (!add(2 + Math.max(0, node.length - 1))) return false;
      for (let index = 0; index < node.length; index += 1) if (!walk(node[index], depth + 1)) return false;
      return true;
    }
    const prototype = Object.getPrototypeOf(node) as unknown;
    if (prototype !== Object.prototype && prototype !== null) return false;
    const keys = Object.keys(node);
    if (!add(2 + Math.max(0, keys.length - 1) + keys.length)) return false;
    for (const key of keys) if (!text(key) || !walk((node as Record<string, unknown>)[key], depth + 1)) return false;
    return true;
  };
  return walk(value, 0) ? total : null;
}

/**
 * A call no host answered. A write the host was holding may already have
 * reached the Authority; one no host took never left the machine.
 */
export function hostGoneFailure(code: 'host_restarted' | 'host_failed', write: boolean, requestId: unknown, taken: boolean): Failure {
  return {
    code, retryable: true,
    ...(write ? { mutation_outcome: taken ? 'unknown' as const : 'not_submitted' as const } : {}),
    ...(typeof requestId === 'string' ? { request_id: requestId } : {}),
  };
}

/** Chromium takes a switch after one dash or two. */
export function remoteDebuggingRequested(argv: readonly string[], hasSwitch: (name: string) => boolean): boolean {
  return ['remote-debugging-port', 'remote-debugging-pipe', 'remote-allow-origins'].some(name => hasSwitch(name)) ||
    argv.some(argument => /^--?remote-(debugging|allow-origins)/.test(argument));
}
