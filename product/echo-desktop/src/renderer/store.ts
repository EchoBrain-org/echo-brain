import type {
  PersonImpactStageV1, PersonMeetingOperationV2, PersonMeetingResultsV2, PersonMeetingReviewV2, PersonReviewOperationV1, PersonReviewResultsV1, PersonOpenItemStateV1, PersonRunV1, PersonRunsRequestV1,
} from '@echo-brain/organization-api';
// All renderer state and the actions that change it. Every request carries the
// account being shown; late replies for a page that has moved on are dropped.
import { useEffect, useState } from 'preact/hooks';
import type {
  AccountCommand, AnswerSource, AppStatus, ApprovedRecord, AskCheckResult, AskChoice, AskResearchSubject, AskProgressNotice, AskReceipt, AskScope, Audience, ConnectedTool,
  ContextContent, DocumentText, Employee, Expect, Extraction, Failure, FileHandle, HomeView, ItemRef, ListItem, ListScope, Member, OpenItemsView, OpenItemView,
  ProjectChange, ProjectGranolaMapping, ProjectConfluenceMapping, ConfluenceSpace, GranolaFolder, NoticeTarget, ProjectJiraMapping, ProjectPage, ProjectScope, ProjectSummary, Receipt, RecordRef, Result,
  RunsResults, SourceEvidence, PendingTurn, TimelineEntry, TimelineTurn, ToolAttempt, ExternalAnswerSource, UpdateState,
} from '../shared/protocol.js';
import { ACCOUNT_GONE, isWriteCall, MAX_COPY_CHARACTERS, MAX_REQUEST_BYTES, sameExpect, SESSION_ENDED, subjectCitation } from '../shared/protocol.js';
import { askText } from '../shared/query.js';
import { answerMarkdown, answerSentences, answerText, documentName, missingEarlierMessage, nothingMatched, type SourceGroup } from './answer.js';
import { suggestedQuestions, weekQuestion } from './bar.js';
import {
  allOmitted, askCarries, askedSuggestions, chainsOf, CHECK_FRESH_MS, checkedOf, checkPlan, checksHiding, doorChains, earlierOf, earlierTurns, followedTurn, foundUnreadable,
  freshChecks, freshStates, homeTurns, knownStates, labelOf, messagesThrough, otherChains, turnReadable, previousOf, recalledMessages, recallOnly, sameScope, shownInFull, showsOf, subjectAccess, threadActive, threadIds, threadsOf,
  unreadableAfter, turnGroups, UNREADABLE_ANSWER,
  type Chain, type CheckPlan, type Suggestion, type Thread, type TurnCheck, type TurnChecks,
} from './timeline.js';
import { openerOf } from './openers.js';
import { PROGRESS_AFTER_MS, startProgress, withStep, type AskProgress } from './progress.js';
import { PROJECT_READS_AT_ONCE, unowned } from './altitude.js';
import { dropFile, rpc } from './api.js';
import { renamedProject, reread } from './feed.js';
import { askedWhen } from './format.js';
import * as freshness from './freshness.js';
import { message } from './messages.js';
import { ACTIVE_STATES, CLOSED_STATES, fromChat, ownerRows, ownerShown, ownerUnmatched, reopenSends, sentWords, whoWords } from './needs.js';

/** Only me: everything only you can read, filed in a project or not (ADR-0049). Follow-ups: everything you sent, own or last handed on. */
type Route = { page: 'home' } | { page: 'project'; project: ProjectSummary } | { page: 'organization' } | { page: 'only-me' } | { page: 'tools' } | { page: 'decision' }
  | { page: 'follow-ups' };

/** A question in the scope and thread it is asked in (ADR-0056); null while it belongs to no kept thread yet, so it shows alone. */
export interface AskQuestion {
  id: string;
  question: string;
  scope: AskScope;
  thread: string | null;
}

/**
 * The open thread (ADR-0056), and whether the person is in it: they asked in it or picked it since Ask opened. Ask merely
 * showing the thread they last used, as the sidebar's does, is not that; no clock decides it.
 */
export interface OpenThread {
  readonly id: string;
  readonly entered: boolean;
}

/**
 * How a question is asked (ADR-0047), kept on a failed one so Try again asks it the same way: what a question built from
 * an earlier turn sends is derived from that turn each time it is sent (askAs), never replayed.
 */
type AskHow = { readonly researchSubjects?: readonly AskResearchSubject[] } & (
  /**
   * The person's own words. `follows`: the turn they continue (null: none, so a new thread). `placed`: it carries the
   * conversations it may belong to, even none; false once a jump or the person has said where it goes, so nothing moves
   * it again. `links`: conversations, each by a thread of it, that its answer's thread is linked to when it lands (R16).
   */
  | { readonly kind: 'typed'; readonly suggested?: true; readonly question: string; readonly follows: string | null; readonly placed: boolean; readonly candidate?: true; readonly links?: readonly string[];
      /** A live source-derived question these typed words clarify, rechecked after the user's words are saved. */
      readonly selection?: { readonly question: string; readonly carried: readonly string[] } }
  /** A turn's question again: in its scope, carrying the turn (Ask again), or everywhere, carrying nothing (Ask everywhere). */
  | { readonly kind: 'again' | 'everywhere'; readonly turn: string }
  /** A choice of "Which one?", model-written, for the follow-up `typed` that continued `follows`, with what its offer carried and the `links` its follow-up had. */
  | { readonly kind: 'choice'; readonly question: string; readonly typed: string | null; readonly follows: string | null; readonly carried: readonly string[];
      readonly placed: boolean; readonly candidate?: true; readonly links?: readonly string[] });

type TopicQuestion = Extract<AskHow, { kind: 'typed' | 'choice' }>;

/** The question on its way, and what it has done so far (ADR-0039). */
export interface AskAsking extends AskQuestion {
  progress: AskProgress;

}

/** Live choices retain the context that produced them. A restored prompt keeps only its pending turn ID. */
export type AskClarify = { readonly kind: 'saved'; readonly id: string } | (AskQuestion & { readonly how: TopicQuestion } & (
  | { readonly kind: 'choices'; readonly choices: readonly AskChoice[]; readonly carried: readonly string[]; readonly alternatives: boolean }
  | { readonly kind: 'threads'; readonly threads: readonly string[] }
));

/**
 * What an answer looked through, on the line under it (ADR-0049): only when the Ask took long enough to show it.
 */
export interface AskTook {
  receipt: AskReceipt;
  /** How long the person waited for it, by the page's clock, as its timer counted. */
  took: number;
}

/** One scope's transcript, its current topic, and the question the composer is answering. */
export interface AskState {
  /**
   * The question on its way; a reply for any other is dropped. Every thread opened and question asked takes a new one, and
   * so does the timeline being forgotten, so a question still being prepared is not asked in a changed thread.
   */
  seq: number;
  /** The open thread, or null: a question asked from a page, until its answer says where it belongs (threadShown). */
  thread: OpenThread | null;
  /** The thread's latest turn when it was opened: it stays in full while Ask is open, as the turn a follow-up continues. */
  latest: string | null;
  /** The turns asked since Ask was opened, oldest first. */
  asked: readonly string[];
  /**
   * The earlier turn opened from its line or chosen from the bar's suggestions (the latest, in full, included), if any: a
   * follow-up continues it, until one asked since it was opened is answered (`openedAt`, how many were asked then), which the
   * next follow-up continues instead.
   */
  opened: string | null;
  openedAt: number;
  /** The turn a suggestion opened Ask at, brought into view once. */
  focus: string | null;
  /** Ask opened from a page for the question on its way: cancelling it, with nothing asked or opened since, closes Ask. */
  forQuestion: boolean;
  asking: AskAsking | null;
  clarify: AskClarify | null;
  /** Try again reuses the failed request and its pending row. */
  failed: (AskQuestion & { failure: Failure; how: AskHow }) | null;
  /** What this Ask's answers looked through, by turn. */
  took: Readonly<Record<string, AskTook>>;
  /** "New question" asks the next submission without prior context. */
  fresh: boolean;
  /** The door (ADR-0057): the list of conversations the title opens. Nothing shows that it is there until then. */
  door: boolean;
  /**
   * The recorded meeting whose page this Ask runs over (ADR-0059), by its note's id: the page stays on screen, with what Ask
   * is doing and any question it asks just above the bar. Only what is to be read (an answer, an error, a task filed
   * anywhere else) opens Ask.
   */
  onPage?: string;
}

/**
 * The Ask timeline (ADR-0047): this account's questions and answers on this
 * computer, oldest first, as the host keeps them; and what checks of their
 * sources said. It outlives Ask, and is read again at sign-in and when the
 * account changes.
 */
interface TimelineState {
  loading: boolean;
  entries: readonly TimelineEntry[];
  /** Completed rows only, for sources and conversation context. */
  turns: readonly TimelineTurn[];
  /**
   * What checks said of turns' sources, by turn, each with when it went: good for five minutes. One older is read as none
   * (`checksOf`), and goes once it is (`keepChecks`).
   */
  checks: Readonly<Record<string, TurnCheck>>;

}

/** A read the source pane waits on, has, or could not make. */
export type Read<T> =
  | { readonly loading: true }
  | { readonly loading: false; readonly value: T }
  | { readonly loading: false; readonly failure: Failure };

/**
 * The sources of what Ask shows: the pane beside it, which turn's source
 * lists are open, and the approved records and follow-ups read for them. The
 * pane shows a source of one turn at a time (`turn`). Nothing here outlives
 * Ask, or another app coming in front: those start it over.
 */
export interface SourcesState {
  /** Which start this is: a read for an earlier one is dropped. */
  gen: number;
  /** The turn whose sources the pane's numbers are: the answer that came last, or the turn a number or row was chosen in. */
  turn: string | null;
  /** The source the pane shows, by its number in the answer less one; null while the pane is closed. */
  open: number | null;
  /**
   * The sentence whose number opened the pane: "direct", its part and place ("0.2", "0.r1" for a passage found), or a table
   * row ("0.t4.1"); null when a source row did.
   */
  focus: string | null;
  /** The turns whose source rows show: they start closed, as one line, which opens them (ADR-0045). */
  listed: readonly string[];
  /** Approved records read for what Ask shows, by digest. */
  records: Readonly<Record<string, Read<ApprovedRecord>>>;
  /**
   * Follow-ups an answer cites (ADR-0040), by item id: each its row as Home
   * reads it now (rows only), for the pane's owner and status and a source
   * row's "owner · status".
   */
  followUps: Readonly<Record<string, Read<OpenItemView>>>;
  /** The cited passages of the original the pane shows (`group`, its number less one), by citation; read each time it is chosen. */
  evidence: { seq: number; group: number; reads: Readonly<Record<number, Read<SourceEvidence>>> } | null;
}

/** Where a capture goes (ADR-0049): the projects ticked, no project (only you can read it), or the whole organization. */
export type Place = 'projects' | 'none' | 'team';

/** Capture: one page, a note or one file, where it goes, and whether only you can read it. */
export interface ComposeState {
  seq: number;
  text: string;
  file: FileHandle | null;
  /** The project Capture was opened for: the page's, or the row a file was dropped on. It leads the place list. */
  context: ProjectSummary | null;
  /** The projects ticked in the place list, in the order they were ticked: a project choice is filed in them. */
  projects: ProjectSummary[];
  /** 'projects' with none ticked has nothing to save until one is. */
  place: Place;
  /**
   * The Only me lock on a project choice: only you can read it, filed in the
   * projects ticked. No project is always only you, and Organization takes no
   * lock, whatever this says.
   */
  onlyMe: boolean;
  /** The place list is open: the place it goes back to if it closes with no project ticked. */
  picking: { place: Place; projects: ProjectSummary[] } | null;
  /** unknown: the save may or may not have arrived; the text is locked. */
  status: 'editing' | 'sending' | 'error' | 'unknown' | 'checking';
  /** The exact request a retry resends. */
  requestId: string;
  /** A file whose outcome was unknown: the client keeps a private copy to resend it. */
  kept: boolean;
  failure?: Failure;
  /** Closed but kept: ⌘⇧E or + brings it back. */
  hidden: boolean;
  /** Asking once before starting over on an unconfirmed save. */
  confirmNew: boolean;
  /** A fixed line about the last gesture, such as a file that was not attached. */
  notice?: string;
}

/** Sign out or Switch account: asked first, since it cannot be undone. */
export interface SignOutSheet {
  kind: 'signout' | 'switch';
  busy: boolean;
  failure?: Failure;
}

/** Tools, while it is the page: the organization's tools and your connection to each. */
export interface ToolsPage {
  seq: number;
  loading: boolean;
  items: readonly ConnectedTool[] | null;
  failure?: Failure;
}

/**
 * Connect or Reconnect: starting (the page is being opened), waiting (for the
 * person in the browser; read every few seconds), or failed. `reason` is the
 * tool's own failure code, or expired.
 */
export interface ToolConnectSheet {
  kind: 'tool-connect';
  seq: number;
  tool: ConnectedTool;
  phase: 'starting' | 'waiting' | 'failed';
  attempt?: ToolAttempt;
  reason?: string;
  failure?: Failure;
}

/** Manage: a connected tool, and Disconnect. */
export interface ToolManageSheet {
  kind: 'tool-manage';
  tool: ConnectedTool;
  busy: boolean;
  failure?: Failure;
}

/**
 * Finding people by name, in the organization's directory. People adds one
 * at once, with an Undo; making a lead or removing someone is asked first.
 * New project lists the ones picked.
 */
export interface Finding {
  /** The name typed to find someone. */
  query: string;
  /** People the directory found for the name (`query`, as sent), or its first people. */
  directory: { seq: number; query: string; items: readonly Member[]; next: string | null; loading: boolean; failure?: Failure } | null;
  /** The member whose ⋯ is open. */
  menu: string | null;
  /** What is being asked before it is done. */
  confirm: { action: 'lead' | 'member' | 'remove'; person: Member } | null;
  /**
   * The person the last add added, offered back as Undo. `created` says the
   * whole list was read and did not have them, so the add made them a member.
   */
  added: { requestId: string; person: Member; created: boolean } | null;
}

/** People: a project's members and, for a lead, the organization's people to add. */
export interface PeopleSheet extends Finding {
  kind: 'people';
  seq: number;
  /** The project, with your role in it as last read. */
  project: ProjectSummary;
  /** The project could not be read again. */
  failure?: Failure;
}

/** One file in New project. Once the project exists they save one at a time, each under its own request. */
export interface ProjectFile {
  id: number;
  name: string;
  /** Absent for a file main refused. */
  handle?: FileHandle;
  requestId: string;
  /** unknown: it may or may not have arrived; nothing after it starts until that is settled. */
  status: 'waiting' | 'saving' | 'saved' | 'unknown' | 'checking' | 'failed' | 'skipped';
  extraction?: Extraction;
  failure?: Failure;
  /** The client kept a private copy to resend it. */
  kept: boolean;
}

/** One person picked in New project. Once the project exists they are added one at a time, each under its own request. */
export interface ProjectPick {
  /** From the same sequence as the files', so a Skip… names either. */
  id: number;
  person: Member;
  requestId: string;
  /** unknown: the add may or may not have arrived; nothing after it starts until that is settled. */
  status: 'waiting' | 'adding' | 'added' | 'unknown' | 'failed' | 'skipped';
  failure?: Failure;
}

/**
 * New project, one page: a name, the people to add and the files to save,
 * both optional. Nothing is sent before Create. Create makes the project,
 * which opens at once while the sheet steps aside; each person is added and
 * each file saved, in turn, with the toast saying how far it got. The sheet
 * comes back only for one whose outcome needs you, and closes by itself once
 * nothing does.
 */
export interface NewProjectSheet extends Pick<Finding, 'query' | 'directory'> {
  kind: 'new-project';
  seq: number;
  /** Stepped aside after Create: the work goes on, and the toast says where it is. */
  hidden: boolean;
  name: string;
  /** The create: its request, the name it sends, and where it stands. An unknown one is resent as it was. */
  create: { requestId: string; name: string; status: 'editing' | 'sending' | 'unknown' | 'failed' | 'created'; failure?: Failure };
  /** Close was chosen while the create, an add or a file may have arrived: closing gives up finding out, so it is asked first. */
  confirmClose: boolean;
  /** The project Create made, once read. */
  project: ProjectSummary | null;
  /** Made, but not read yet: Open reads it again, and Create is never offered twice. */
  createdId: string | null;
  opening: boolean;
  openFailure?: Failure;
  /** The people to add, in the order picked. You lead the project, so you are never one of them. */
  picks: ProjectPick[];
  files: ProjectFile[];
  /** The person or file whose Skip… is being asked. */
  skip: number | null;
  /** A fixed line about the last gesture, such as too many files. */
  notice?: string;
}

export type Sheet = SignOutSheet | ToolConnectSheet | ToolManageSheet | PeopleSheet | NewProjectSheet;

/**
 * People & invites, for owners: the organization's employees, and inviting,
 * reissuing and revoking. There are no request ids here: only reading the
 * list again settles a change whose outcome is unknown.
 */
export interface OrganizationState {
  seq: number;
  loading: boolean;
  /** Null until read, and again once a change's outcome is unknown. */
  items: readonly Employee[] | null;
  failure?: Failure;
  /** Typed to invite someone; they also narrow the list. */
  name: string;
  email: string;
  /** The email whose ⋯ is open. */
  menu: string | null;
  /** Revoke access…, asked first. */
  confirm: Employee | null;
  /** A change on its way, or one whose outcome only a new read of the list can settle. */
  write: { action: 'invite' | 'reissue' | 'revoke'; status: 'sending' | 'unknown' } | null;
  /** What the last change did, or why it did not. */
  notice: string | null;
  /** The invitation just saved: Show invitation in Finder, and an invite's Undo. */
  saved: { handle: string; action: 'invite' | 'reissue'; name: string; email: string; expires_at: string } | null;
}

/** Where an item was opened: a project's page (a row in it, or Ask's Open there), Only me, or Ask's Open in all context. */
export type ReaderFrom = { kind: 'project'; project_id: string } | { kind: 'only-me' } | { kind: 'all' };

/**
 * An item open in the reader, by its ref: a note's text, a document's text a
 * page at a time, or a meeting's approved record, whole.
 */
export interface ReaderState {
  readonly draftCapture?: boolean;
  ref: ItemRef;
  from: ReaderFrom;
  loading: boolean;
  content?: ContextContent;
  importedNext?: string | null;
  document?: DocumentText;
  record?: ApprovedRecord;
  /** The atom ids of the meeting's items Ask cited, when Open came from its pane: lit, as the pane lit them. */
  cited?: readonly string[];
  failure?: Failure;
  /** The ⋯ menu, and its list of projects to add to. */
  menu: 'closed' | 'open' | 'projects';
  /** Save original…: on its way, done, or not done. */
  save?: { status: 'saving' | 'saved' | 'failed'; failure?: Failure };
}

/** A page's list: what only you can read, or a project's notes, documents and meetings, newest first, a page at a time. */
export interface ListState {
  scope: ListScope;
  /** This visit to the page: where its list was scrolled is kept while it lasts. */
  opened: number;
  items: ListItem[];
  next: string | null;
  loading: boolean;
  failure?: Failure;
}

/** A project's members: the stack in the title bar, and People. */
export interface RosterState {
  projectId: string;
  /** This read: an earlier read's reply cannot replace it. */
  seq: number;
  items: Member[];
  next: string | null;
  loading: boolean;
  failure?: Failure;
}

/**
 * The project change on its way, or whose outcome is unknown. While it is
 * either, no other change starts. Try again resends exactly it; only the
 * Authority's receipt settles it.
 */
export interface ChangeState {
  seq: number;
  requestId: string;
  change: ProjectChange;
  /** The project it changes. */
  project: ProjectSummary;
  /** People or the reader: where it was asked for. */
  origin: 'people' | 'reader';
  /** The person a member change is about. */
  person?: Member;
  /** An add of someone the whole member list did not have: its Undo is not asked first. */
  created?: boolean;
  status: 'sending' | 'unknown' | 'failed';
  failure?: Failure;
  /** Dismiss was chosen once: forgetting it is asked first. */
  confirmDismiss: boolean;
}

/** Shared load/save state; an unconfirmed write must be reloaded before editing. */
export interface ProjectToolSetting<Value> {
  seq: number;
  status: 'loading' | 'ready' | 'saving' | 'failed';
  value?: Value;
  failure?: Failure;
  writeFailed?: boolean;
}
export interface ProjectJiraSetting extends ProjectToolSetting<ProjectJiraMapping> { key: string }
export interface ProjectContainerSetting<Value> extends ProjectToolSetting<Value> {
  spaces: readonly (ConfluenceSpace | GranolaFolder)[];
  next: string | null;
  selected: readonly string[];
  /** A lead's own spaces or folders to pick from: read once the mapping is, and the tool is connected. */
  catalog: 'idle' | 'loading' | 'read';
  loadingMore?: boolean;
  /** The lead-only space catalog failed; the shared project mapping is still readable. */
  pickerFailure?: Failure;
}

export type ProjectConfluenceSetting = ProjectContainerSetting<ProjectConfluenceMapping>;
export type ProjectGranolaSetting = ProjectContainerSetting<ProjectGranolaMapping>;

/**
 * A project's Tools: your connection to each tool a project can read, and
 * what this project reads from it, on one sheet. Connect waits in its row;
 * Save writes every changed setting, then the sheet closes.
 */
export interface ProjectToolsState {
  seq: number;
  /** Your tools as the Authority lists them; null until read, or when the read failed. */
  items: readonly ConnectedTool[] | null;
  failure?: Failure;
  /** A connection started from a row: opening, waiting on the browser, or why it did not connect. */
  connect?: { seq: number; tool: ConnectedTool; phase: 'starting' | 'waiting' | 'failed'; attempt?: ToolAttempt; reason?: string; failure?: Failure };
  /** The tool connected from this sheet, said in its row. */
  connected?: string;
  saving: boolean;
}

/** What the project on screen reads from its tools: undefined until read, or when the read failed. */
export interface ProjectReads {
  /** This opening: replies from earlier visits cannot replace it. */
  seq: number;
  project_id: string;
  /** The organization has a tool a project can read. */
  available?: boolean;
  /** The Jira project key, or null when none. */
  jira?: string | null;
  /** How many Confluence spaces, or null when none. */
  confluence?: number | null;
  granola?: number | null;
}

export interface ProjectSettingsState {
  jira?: ProjectJiraSetting;
  confluence?: ProjectConfluenceSetting;
  granola?: ProjectGranolaSetting;
  tools?: ProjectToolsState;
  project: ProjectSummary;
  menu: boolean;
  menuOrigin: 'header' | 'sidebar';
  rename: string | null;
  confirm: 'archive' | 'unarchive' | 'leave' | null;
  write: {
    requestId: string;
    operation: 'rename' | 'archive' | 'leave';
    name?: string;
    archived?: boolean;
    status: 'sending' | 'unknown' | 'failed';
    failure?: Failure;
    /** Forgetting an unknown request is itself asked once. */
    dismissConfirm?: boolean;
  } | null;
}

export interface State {
  status: AppStatus | null;
  booting: boolean;
  route: Route;
  projects: { items: ProjectSummary[]; next: string | null; loading: boolean; failure?: Failure };
  archivedProjects: { items: ProjectSummary[]; next: string | null; loading: boolean; failure?: Failure };
  list: ListState | null;
  roster: RosterState | null;
  reader: ReaderState | null;
  /** Notes seen to be meetings the person recorded (a meeting page found its capture): an Ask from one's page names it (ADR-0059). */
  recordedMeetings: ReadonlySet<string>;
  change: ChangeState | null;
  projectSettings: ProjectSettingsState | null;
  /**
   * What the bar asks about: a project (the chip), or all context; never
   * Mine (ADR-0049). The page never moves with it.
   */
  barScope: AskScope;
  /** The bar's text. Only asking, Escape, or a real change of access empties it. */
  barText: string;
  /** Ask, while it is open over the page. */
  ask: AskState | null;
  /** The account's Ask timeline: it stays when Ask closes (ADR-0047). */
  timeline: TimelineState;
  sources: SourcesState | null;
  compose: ComposeState | null;
  /** Where the last confirmed save went, until the next capture or page. */
  toast: string | null;
  /** Counts each toast shown, so one that says the same again stays its own time. */
  toastShown: number;
  concealed: boolean;
  /** form: the organization address is being asked for (Sign in with Google…). */
  signin: { phase: 'idle' | 'waiting' | 'failed'; form: boolean; failure?: Failure; browserOpened?: boolean };
  /** A sheet over the window for the account: only one at a time. */
  sheet: Sheet | null;
  /** No status could be read (the host is down): not the same as signed out. */
  startFailed: boolean;
  /** On by default; the toggle only hides it, and this computer remembers. */
  sidebarOpen: boolean;
  /** People & invites, while it is the page. */
  organization: OrganizationState | null;
  /** Tools, while it is the page. */
  tools: ToolsPage | null;
  /**
   * The employee change on its way. It outlives a visit to People & invites:
   * no other change starts while it is, and a visit made meanwhile shows what
   * it did.
   */
  employeeWrite: { id: number; action: 'invite' | 'reissue' | 'revoke' } | null;
  /** Home: what needs you. */
  home: HomeState | null;
  /** The decision open from Home, while it is the page. */
  decision: DecisionState | null;
  /** Follow-up lists and item pages, over the page they were opened from. */
  followUps: FollowUpsState | null;
  /** The follow-ups Ask answers drafted (ADR-0053), by item id, as last read, and the owner picker open under one of them. */
  askCards: AskCardsState;
  /** The follow-ups line of the approved meeting the reader or the decision page shows. */
  impactLine: ItemsLine | null;
  /** The follow-ups line above the feed of the project on screen. */
  projectLine: ItemsLine | null;
  /** The tools line above the feed of the project on screen. */
  projectReads: ProjectReads | null;
  /**
   * Your projects with something new since you last opened them (ADR-0047): the
   * sidebar's dots, by project id. Empty while the Authority cannot say.
   */
  news: ReadonlySet<string>;
  /** The project on screen's visit: its rows added after your previous visit are New for it. Null on a first visit. */
  visit: { project_id: string; since: string | null } | null;
  /** The sidebar's one row for a new version (ADR-0035). It is not the account's: no sign-in or sign-out changes it. */
  update: UpdateState;
  /** Why the last click on that row did not install, shown under it until the next click or a new row. */
  updateFailure: Failure | null;
  /** How far out Home is zoomed, what it is zoomed on, and what it read of your projects (Home altitude v1). */
  altitude: AltitudeState;
}

/** Home's altitudes: My projects (its top, with Needs you above your projects), one project, one person. */
export type AltLevel = 'projects' | 'project' | 'person';
/**
 * One project as Home's altitudes read it: its counts, its follow-ups still waiting (`active`: not sent or open), and, once
 * Home zoomed into it, every follow-up but the dismissed ones (`all`). `reading`: its live read is on its way.
 */
export interface ProjectRead {
  loading: boolean;
  failure?: Failure;
  counts: OpenItemsView['summary'] | null;
  active: readonly OpenItemView[];
  all: readonly OpenItemView[] | null;
  reading: boolean;
}
export interface AltitudeState {
  level: AltLevel;
  /** At the top, the one kind of what needs you Home is zoomed into (its list, One place to look v1); null at the top itself. */
  category: NeedCategory | null;
  /** The project Home last zoomed into, and the person (with their name, for the stop before their rows are read). */
  project_id: string | null;
  membership_id: string | null;
  name: string | null;
  reads: Readonly<Record<string, ProjectRead>>;
  /** What live reads brought of the follow-ups shown, by item (B1). */
  live: LiveParts;
  /** Every page of your projects, read for Home when the sidebar shows only its first pages; null until then. */
  list: ProjectSummary[] | null;
  /** My projects groups its rows by health: false on first open until its reads came in, or SETTLE_MS passed. */
  settled: boolean;
  /** A person's follow-ups are being read live. */
  reading: boolean;
  /** Why the last read of every page of your projects failed; null once one succeeds. */
  listFailure: Failure | null;
  /** Your projects moved out of Home's sight: `list` is still what Home shows, and the next load reads every page again. */
  listStale: boolean;
}

const SIDEBAR_OPEN = 'echo.sidebarOpen';

/** Home at its top: My projects, no kind of what needs you open, nothing zoomed on and nothing read yet. */
function emptyAltitude(): AltitudeState {
  return { level: 'projects', category: null, project_id: null, membership_id: null, name: null, reads: {}, live: {}, list: null, settled: false, reading: false,
    listFailure: null, listStale: false };
}

function rememberedSidebar(): boolean {
  try { return localStorage.getItem(SIDEBAR_OPEN) !== 'false'; } catch { return true; }
}

let state: State = {
  status: null, booting: true, route: { page: 'home' }, projects: { items: [], next: null, loading: false },
  archivedProjects: { items: [], next: null, loading: false }, list: null, roster: null, reader: null, recordedMeetings: new Set(), change: null, projectSettings: null,
  barScope: { kind: 'global' }, barText: '', ask: null, timeline: { loading: false, entries: [], turns: [], checks: {} }, sources: null, compose: null, toast: null, toastShown: 0,
  concealed: false, signin: { phase: 'idle', form: false }, sheet: null, startFailed: false, sidebarOpen: rememberedSidebar(), organization: null, tools: null,
  employeeWrite: null, home: null, decision: null, followUps: null, impactLine: null, projectLine: null, projectReads: null, news: new Set(), visit: null,
  update: { state: 'none' }, updateFailure: null, altitude: emptyAltitude(), askCards: { cards: {}, picker: null },
};
const listeners = new Set<() => void>();
let seq = 0;
/** The person's latest move (navigated): a wait begun before one goes on only if none came meanwhile. */
let navSeq = 0;
/** The active request's host cancellation id. It never leaves the desktop IPC. */
let activeAskCancelId: string | null = null;

export function getState(): State { return state; }

/** A project settings dialog is up: Tools, Rename, a confirmation, or a write's outcome. It owns the window as a sheet does. */
export function projectSettingsModal(current: State = state): boolean {
  const settings = current.projectSettings;
  return settings !== null && Boolean(settings.tools || settings.rename !== null || settings.confirm || settings.write);
}

/** The sheet over the window, unless it is New project stepped aside while its work goes on. */
export function sheetShown(current: State = state): Sheet | null {
  const sheet = current.sheet;
  return sheet?.kind === 'new-project' && sheet.hidden ? null : sheet;
}

/** Something is up over the page that owns the keyboard, its Escape and its focus: Capture, a sheet, a project settings dialog. */
export function sheetUp(current: State = state): boolean {
  return Boolean((current.compose && !current.compose.hidden) || sheetShown(current) || projectSettingsModal(current));
}

/** A toast that says something went well goes by itself; one that warns stays until the next page. */
export function clearToast(shown: number): void {
  if (state.toastShown === shown) set({ toast: null });
}

/**
 * Whether `patch` is a move of the person's (navSeq): a page, item or view changed, Ask closed or a question started, or
 * Home zoomed.
 */
function navigated(before: State, patch: Partial<State>): boolean {
  if ('ask' in patch && (patch.ask === null || (patch.ask?.asking && !before.ask?.asking))) return true;
  const page = (current: State) => (current.route.page === 'project' ? current.route.project.project_id : current.route.page);
  const item = (current: State) => (current.reader ? `${current.reader.ref.kind} ${current.reader.ref.id}` : null);
  // Home's zoom as shown, not a project or person it only remembers, which a refresh of projects may let go.
  const zoom = (current: State) => {
    const { level, category, project_id, membership_id } = current.altitude;
    const shown = current.route.page === 'home' && current.ask === null && current.reader === null && followUpShown(current) === null;
    return shown ? `${level} ${category} ${level === 'project' ? project_id : level === 'person' ? membership_id : null}` : null;
  };
  return page(before) !== page(state) || item(before) !== item(state) || before.followUps?.views.at(-1)?.seq !== state.followUps?.views.at(-1)?.seq
    || (zoom(before) !== null && zoom(state) !== null && zoom(before) !== zoom(state));
}

function set(patch: Partial<State>): void {
  // Leaving Ask by any route drops a late answer: the host stops working on it.
  if ('ask' in patch && patch.ask === null && activeAskCancelId) {
    const cancelId = activeAskCancelId;
    activeAskCancelId = null;
    void rpc('ask.cancel', { cancel_id: cancelId });
  }
  const before = state;
  state = { ...state, ...patch, ...(patch.toast ? { toastShown: state.toastShown + 1 } : {}) };
  if (navigated(before, patch)) navSeq += 1;
  // A modal owns keyboard focus. Dismiss only the transient project menu,
  // retaining settings drafts and writes while unmounting its global handlers.
  if (state.projectSettings?.menu && (sheetShown() || (state.compose && !state.compose.hidden))) {
    state = { ...state, projectSettings: { ...state.projectSettings, menu: false } };
  }
  // So does Ask's door (ADR-0057): its Return never picks a conversation behind what came up over it.
  if (state.ask?.door && sheetUp()) state = { ...state, ask: { ...state.ask, door: false } };
  // An Ask over a meeting's page (ADR-0059) lives with that page: leaving it drops the Ask, and the host stops it. Once
  // it has nothing to show above the bar (not working, no choices to pick: an answer, an error, words back in the bar), it
  // is read in Ask.
  const page = state.ask?.onPage;
  if (page !== undefined && meetingPage(state) !== page) {
    if (activeAskCancelId) { void rpc('ask.cancel', { cancel_id: activeAskCancelId }); activeAskCancelId = null; }
    state = { ...state, ask: null, sources: null };
  } else if (page !== undefined && !state.ask!.asking && !(state.ask!.clarify?.kind === 'choices' && state.ask!.clarify.choices.length > 0)) {
    state = { ...state, ask: offPage(state.ask!) };
  }
  // A kind's list shows while that kind has rows: once its last is dealt with, Home goes back to its top by itself.
  const category = state.altitude.category;
  if ('home' in patch && category !== null && !homeRows(state).some(row => categoryOf(row) === category)) {
    state = { ...state, altitude: { ...state.altitude, category: null } };
  }
  // A held update click says what to settle only while it is unsettled, here or in main.
  if (state.updateFailure?.code === 'update_held' && !signOutHeld() && !unresolvedWork().unresolved) state = { ...state, updateFailure: null };
  const enteredAsk = (before.ask === null) !== (state.ask === null) || !sameScope(before.barScope, state.barScope);
  if (enteredAsk || before.timeline !== state.timeline) scheduleSubjectRenewal(enteredAsk);
  listeners.forEach(listener => listener());
  // A read owed to what shows may have been waiting on this change: a read of its own that landed, the window seen.
  settleOwed();
}

/** Calls `listener` after every change of state, until the returned function stops it. */
export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useStore(): State {
  const [, force] = useState(0);
  useEffect(() => subscribe(() => force(value => value + 1)), []);
  return state;
}

function expect(): Expect | null {
  const account = state.status?.account;
  return account ? { authority: account.authority, membership_id: account.membership_id } : null;
}

/**
 * Access that was lost or refused. A timeout, an outage or a bad reply says nothing about it, and neither does
 * stale_access_state, which also means only that what was acted on changed meanwhile: the status read settles it.
 */
const ACCESS_LOST = ['signed_out', 'unauthorized', ...SESSION_ENDED, 'not_found', 'forbidden', 'owner_access_required'];

/**
 * Signed out or switched under us: re-read the account. The page that failed
 * still shows its failure, so nothing is left loading when the account is the
 * same one after all. Lost or refused access also empties the bar.
 */
function accountLost(failure: Failure): void {
  if (ACCESS_LOST.includes(failure.code)) emptyBar();
  if (ACCOUNT_GONE.includes(failure.code) || failure.code === 'owner_access_required') void refreshStatus();
}

// ---- status and sign-in ------------------------------------------------------

/** The last account signed in here. Signing out and back in as it keeps the drafts. */
let lastAccount: Expect | null = null;
/** A sign-out whose reply the host lost: the next status read settles whether it happened. */
let signOutPending: 'signout' | 'switch' | null = null;

let statusSeq = 0;

export async function refreshStatus(): Promise<void> {
  const mine = ++statusSeq;
  const result = await rpc('app.status', {});
  if (mine !== statusSeq) return; // a newer read is on its way
  // Keep what is on screen; with nothing on screen yet, say ECHO could not start.
  if (!result.ok) { set({ booting: false, startFailed: state.status === null || result.failure.code === 'host_failed' }); return; }
  applyStatus(result.value);
}

function applyStatus(status: AppStatus): void {
  statusSeq += 1; // an older read still on its way is stale now
  const wasSignedIn = state.status?.signed_in === true;
  const before = state.status?.account ?? null;
  const next = status.account;
  const same = sameExpect(lastAccount, next);
  const readTimeline = !!next && (!same || !wasSignedIn);
  const loading = !!next && (readTimeline || state.timeline.loading);
  set({ status, booting: false, startFailed: false, ...(loading === state.timeline.loading ? {} : { timeline: { ...state.timeline, loading } }) });
  // Signed out: the sign-in page covers everything until someone signs in. Only me, and what was read in it, goes.
  if (!next) {
    // A sign-out the host lost mid-way did happen: the account goes as it would have.
    if (signOutPending) { signOutPending = null; forgetAccount(); }
    // No one to check for: signing in again starts over, learning what is there, and reads the timeline again. With no
    // change check, nothing checks in for no one either.
    freshness.stop();
    forgetTimeline();
    set({ news: new Set(), visit: null });
    emptyBar();
    // New project with work on its way stays, out of sight behind the sign-in page: its outcome is still owed, and the
    // same person signing back in finds it as it is. Another account's sign-in forgets it.
    set({ sheet: state.sheet?.kind === 'new-project' ? state.sheet : null });
    if (state.route.page === 'only-me') {
      readSeq += 1;
      set({ route: { page: 'home' }, list: null, reader: null, ask: null, sources: null, barScope: { kind: 'global' } });
    }
    unresolvedChanged();
    return;
  }
  // Someone else: nothing of the last account's survives, not even a draft. Home opens at its top.
  if (!same) forgetAccount();
  // A new role is a change of access: the bar's text goes, and People & invites is for owners.
  else if (before && before.role !== next.role) {
    emptyBar();
    if (state.route.page === 'organization' && next.role !== 'owner') goHome();
  }
  lastAccount = { authority: next.authority, membership_id: next.membership_id };
  signOutPending = null;
  if (readTimeline) {
    void loadHome();
    // This account's Ask timeline on this computer (ADR-0047), and when it last opened each project.
    void loadTimeline();
    rememberSeen(lastAccount);
    // The change check starts over for this account: it reads every project you belong to (filling the sidebar), and its
    // first check learns, then checks in, so the Authority starts a check of yours that waits, on any page (DSK-1).
    freshness.start(lastAccount);
    // New project kept through a sign-out goes on with what waited while no one was signed in.
    pumpNewProject();
  }
}

/** Nothing of an account's stays on screen or in memory, not even a draft. */
function forgetAccount(): void {
  set({ recordedMeetings: new Set() });
  forgetTimeline();
  // Cleanup belongs to the previous account, even after status has changed. The host may refuse it once that session
  // is gone; never try an old request or connection with the newly signed-in account's authority.
  const account = lastAccount;
  if (state.compose) release(state.compose, account);
  if (state.sheet?.kind === 'new-project') for (const file of state.sheet.files) if (file.kept) releaseCopy(file.requestId, account);
  if (state.sheet?.kind === 'tool-connect') cancelWaitingConnection(state.sheet, account);
  if (state.projectSettings?.tools) clearProjectMappings(state.projectSettings, account);
  freshness.stop();
  lastAccount = null;
  // A Home load on its way is the last account's: the next one starts afresh.
  homeLoading = null;
  homeToken += 1;
  // So is where Home was zoomed, and what it read there.
  altitudeToken += 1;
  altitudeLoading = null;
  altitudeOwed = false;
  listToken += 1;
  if (settleTimer !== null) { clearTimeout(settleTimer); settleTimer = null; }
  projectsKnown = false;
  emptyBar();
  set({ route: { page: 'home' }, list: null, roster: null, reader: null, ask: null, sources: null, sheet: null, toast: null,
    barScope: { kind: 'global' }, projects: { items: [], next: null, loading: false }, archivedProjects: { items: [], next: null, loading: false },
    projectSettings: null, organization: null, tools: null, employeeWrite: null, home: null, decision: null, followUps: null, impactLine: null, projectLine: null,
    projectReads: null, news: new Set(), visit: null, altitude: emptyAltitude() });
  forgetSeen();
  listChanged();
  setCompose(null);
  setChange(null);
}

export async function signIn(authorityUrl: string): Promise<void> {
  set({ signin: { phase: 'waiting', form: state.signin.form } });
  await afterSignIn(await rpc('signin.begin', { authority_url: authorityUrl }));
}

/** Open invitation…: the folder the owner sent, chosen in main's dialog. The page gets a handle, never the path. */
async function openInvitation(): Promise<void> {
  const chosen = await rpc('dialog.openInvitation', {});
  if (state.status?.signed_in || state.signin.phase === 'waiting') return;
  if (!chosen.ok) { set({ signin: { phase: 'failed', form: false, failure: chosen.failure } }); return; }
  if (!chosen.value) return;
  set({ signin: { phase: 'waiting', form: false } });
  await afterSignIn(await rpc('signin.invitation', { invitation_handle: chosen.value.handle }));
}

async function afterSignIn(result: Result<AppStatus>): Promise<void> {
  if (!result.ok) { set({ signin: { phase: 'failed', form: state.signin.form, failure: result.failure } }); return; }
  set({ signin: { phase: 'idle', form: false } });
  await refreshStatus();
}

/** Escape or Cancel on the organization address: back to "Sign in to use ECHO". */
export function closeSigninForm(): void {
  if (state.signin.phase !== 'waiting') set({ signin: { phase: 'idle', form: false } });
}

// ---- the Account menu --------------------------------------------------------

/** The menu is native, in main: the page says where to pop it up. */
export function showAccountMenu(anchor: HTMLElement, placement: 'row' | 'below'): void {
  const box = anchor.getBoundingClientRect();
  const x = placement === 'row' ? box.left + 16 : box.left;
  const y = placement === 'row' ? box.top + 8 : box.bottom + 4;
  void rpc('menu.account', { x: Math.max(0, Math.round(x)), y: Math.max(0, Math.round(y)) });
}

/** An Account menu item, chosen in the window or the tray. */
export function accountCommand(command: AccountCommand): void {
  const signedIn = state.status?.signed_in === true;
  if (command === 'signin' || command === 'invitation') {
    if (signedIn || state.signin.phase === 'waiting') return;
    if (command === 'signin') set({ signin: { phase: 'idle', form: true } });
    else void openInvitation();
    return;
  }
  // A sign-out already under way is not interrupted, nor a sheet with work on its way: New project, out of sight, comes back to say so.
  if (!signedIn || signingOut()) return;
  if (command !== 'tools' && newProjectInTheWay()) return;
  if (command === 'tools' && newProjectSheet()?.hidden) { openTools(true); return; }
  if (sheetHeld()) return;
  if (state.sheet?.kind === 'new-project') finishNewProject(state.sheet);
  if (command === 'tools') openTools(true);
  else set({ sheet: { kind: command, busy: false } });
}

function signingOut(): boolean {
  const sheet = state.sheet;
  return (sheet?.kind === 'signout' || sheet?.kind === 'switch') && sheet.busy;
}

/** A sheet that must stay up: a change in it is on its way, or New project has work it would lose. */
function sheetHeld(): boolean {
  const sheet = state.sheet;
  if (sheet?.kind === 'people') return memberChangeSending();
  if (sheet?.kind === 'new-project') return newProjectBusy(sheet) || newProjectUnsettled(sheet);
  if (sheet?.kind === 'tool-manage') return sheet.busy;
  return false;
}

export function closeSheet(): void {
  const sheet = state.sheet;
  if (!sheet || signingOut()) return;
  if (sheet.kind === 'new-project') { closeNewProject(); return; }
  if (sheet.kind === 'people' && memberChangeSending()) return;
  if (sheet.kind === 'tool-connect') { cancelConnect(); return; }
  if (sheet.kind === 'tool-manage' && sheet.busy) return;
  set({ sheet: null });
}

// ---- tools ----------------------------------------------------------------------

/** How often a waiting connection is read: the terminal client's own pace. */
const TOOL_POLL_MS = 2_000;

/** The sidebar's Tools, and the Account menu's Connected tools… (from the tray, with another app in front). The bar asks all context. */
export function openTools(fromTray = false): void {
  if (!state.status?.account || (state.concealed && !fromTray)) return;
  readSeq += 1;
  set({ route: { page: 'tools' }, list: null, roster: null, reader: null, ask: null, sources: null, toast: null, barScope: { kind: 'global' },
    organization: null, tools: { seq: ++seq, loading: false, items: null } });
  freshness.navigated();
  void loadToolList();
}

function toolsPage(mine?: number): ToolsPage | null {
  const page = state.tools;
  return page && state.route.page === 'tools' && (mine === undefined || page.seq === mine) ? page : null;
}

/**
 * The list, read (again): on opening, Try again, and after a connection changes; and `quiet`ly when ECHO comes back, keeping
 * what shows when that read fails.
 */
export async function loadToolList(quiet = false): Promise<void> {
  const account = expect();
  const page = toolsPage();
  if (!account || !page) return;
  const mine = page.seq;
  if (!quiet) set({ tools: { ...page, loading: true, failure: undefined } });
  const result = await rpc('account.tools', { expect: account });
  const current = toolsPage(mine);
  if (!current) return;
  if (!result.ok) {
    if (quiet && current.items !== null) { if (ACCOUNT_GONE.includes(result.failure.code)) accountLost(result.failure); return; }
    set({ tools: { ...current, loading: false, failure: result.failure } });
    accountLost(result.failure);
    return;
  }
  set({ tools: { ...current, loading: false, items: result.value.tools, failure: undefined } });
}

function connectSheet(mine: number): ToolConnectSheet | null {
  const sheet = state.sheet;
  return sheet?.kind === 'tool-connect' && sheet.seq === mine ? sheet : null;
}

/** Where a connection started from a sheet or a row stands, once it is not opening any more. */
type ConnectStep = { phase: 'waiting'; attempt: ToolAttempt } | { phase: 'failed'; failure?: Failure; reason?: string };

/**
 * One connection: the tool's page opens in the browser, and the attempt is
 * read every few seconds. A read is what completes it, so the reads go on
 * until it settles, or until what waits on it (`waiting`) has gone.
 */
async function runConnect(account: Expect, tool: ConnectedTool, waiting: () => boolean, step: (to: ConnectStep) => void): Promise<'complete' | 'cancelled' | null> {
  const result = await rpc('tools.connect', { expect: account, tool_id: tool.tool_id });
  if (!waiting()) {
    // Cancelled while the page was opening: the attempt it started is cancelled too.
    if (result.ok) void rpc('tools.cancel', { expect: account, tool_id: tool.tool_id, attempt_id: result.value.attempt_id });
    return null;
  }
  if (!result.ok) {
    step({ phase: 'failed', failure: result.failure });
    accountLost(result.failure);
    return null;
  }
  const attempt = result.value;
  step({ phase: 'waiting', attempt });
  for (;;) {
    await new Promise(resolve => setTimeout(resolve, TOOL_POLL_MS));
    if (!waiting()) return null;
    const read = await rpc('tools.status', { expect: account, tool_id: tool.tool_id, attempt_id: attempt.attempt_id });
    if (!waiting()) return null;
    if (!read.ok) {
      if (ACCESS_LOST.includes(read.failure.code) || read.failure.code === 'account_changed') {
        step({ phase: 'failed', failure: read.failure });
        accountLost(read.failure);
        return null;
      }
      // A slow or failed read says nothing about the attempt: read again until it would have expired.
      if (Date.now() <= Date.parse(attempt.expires_at)) continue;
      step({ phase: 'failed', reason: 'expired' });
      return null;
    }
    const { status, failure_reason: reason } = read.value;
    if (status === 'pending') continue;
    if (status === 'complete' || status === 'cancelled') return status;
    step({ phase: 'failed', reason: status === 'expired' ? 'expired' : reason ?? 'failed' });
    return null;
  }
}

/**
 * Connect, Reconnect or Try again, from Tools: the sheet waits on the
 * browser, and closes by itself once the tool is connected.
 */
export async function connectTool(tool: ConnectedTool): Promise<void> {
  const account = expect();
  if (!account || state.concealed || newProjectInTheWay() || (state.sheet && state.sheet.kind !== 'tool-connect')) return;
  const mine = ++seq;
  set({ sheet: { kind: 'tool-connect', seq: mine, tool, phase: 'starting' } });
  const done = await runConnect(account, tool, () => connectSheet(mine) !== null,
    to => set({ sheet: { kind: 'tool-connect', seq: mine, tool, ...to } }));
  if (done === 'complete') set({ sheet: null, toast: `${tool.name} connected` });
  else if (done === 'cancelled') set({ sheet: null });
  if (done) void loadToolList();
}

/** Cancel, Close or Escape: a waiting attempt is cancelled, so a late approval in the browser binds nothing. */
export function cancelConnect(): void {
  const sheet = state.sheet;
  if (sheet?.kind !== 'tool-connect') return;
  const account = expect();
  set({ sheet: null });
  cancelWaitingConnection(sheet, account);
}

function cancelWaitingConnection(connect: Pick<ToolConnectSheet, 'tool' | 'phase' | 'attempt'> | undefined, account: Expect | null): void {
  if (account && connect?.phase === 'waiting' && connect.attempt) {
    void rpc('tools.cancel', { expect: account, tool_id: connect.tool.tool_id, attempt_id: connect.attempt.attempt_id });
  }
}

/** A host call that failed: the page's words for it as its message, and the failure itself. */
class CommandFailed extends Error {
  constructor(readonly failure: Failure) { super(message(failure)); }
}

/** The failure a command threw; a plain one when the account or the screen changed under it. */
function failureOf(error: unknown): Failure {
  return error instanceof CommandFailed ? error.failure : { code: 'failed', retryable: true };
}

/** Only the Authority's answer settles a write whose outcome is unknown: a failed resend leaves it unknown. */
function outcomeUnknown(failure: Failure, resend: boolean): boolean {
  return resend || failure.mutation_outcome === 'unknown';
}

/** Account-fenced command for a personal meeting tool. No provider token enters the renderer. */
export function meetingCommand<K extends PersonMeetingOperationV2['operation']>(operation: PersonMeetingOperationV2 & { readonly operation: K }, tool_id: string): Promise<PersonMeetingResultsV2[K]> {
  return fencedCommand<PersonMeetingResultsV2[K]>(account => rpc('tools.meetings', { expect: account, request: { ...operation, schema_version: 2, tool_id } }),
    isWriteCall('tools.meetings', { request: operation }), operation.operation === 'capture_status');
}

/** Reviews belong to the person, independent of any connected import tool. */
export function reviewsCommand<K extends PersonReviewOperationV1['operation']>(operation: PersonReviewOperationV1 & { readonly operation: K }): Promise<PersonReviewResultsV1[K]> {
  return fencedCommand<PersonReviewResultsV1[K]>(account => rpc('reviews', { expect: account, request: { ...operation, schema_version: 1 } }),
    isWriteCall('reviews', { request: operation }));
}

/** Account-fenced runs request: your own approvals' checks, and the open items you can see. */
export function runsCommand<K extends keyof RunsResults>(request: PersonRunsRequestV1 & { readonly operation: K }): Promise<RunsResults[K]> {
  return fencedCommand<RunsResults[K]>(account => rpc('runs', { expect: account, request }), isWriteCall('runs', { request }));
}

/**
 * Sends for the account shown; a reply once the account changed is refused,
 * and a failure is thrown. A write's, as the host says of one it sent before a
 * switch, may have landed, unless the host says it never went: only a read of
 * it settles that. Another app in front changes nothing: the reply is the
 * Authority's answer, and the page it is for fences it by itself.
 */
async function fencedCommand<T>(send: (account: Expect) => Promise<Result<unknown>>, write: boolean, optionalLookup = false): Promise<T> {
  const account = expect();
  if (!account) throw new Error('Sign in to use meetings.');
  const result = await send(account);
  if (!sameExpect(expect(), account)) {
    if (!write) throw new Error('Account changed.');
    const unsent = !result.ok && result.failure.mutation_outcome === 'not_submitted';
    throw new CommandFailed({ code: 'account_changed', retryable: false, mutation_outcome: unsent ? 'not_submitted' : 'unknown' });
  }
  if (!result.ok) {
    // A background lookup may find no meeting provider while the open note is still readable.
    if (!(optionalLookup && result.failure.code === 'not_found')) accountLost(result.failure);
    throw new CommandFailed(result.failure);
  }
  return result.value as T;
}

export function manageTool(tool: ConnectedTool): void {
  if (!state.status?.account || state.concealed || newProjectInTheWay() || state.sheet) return;
  set({ sheet: { kind: 'tool-manage', tool, busy: false } });
}

/** Disconnect, from Manage: your own connection goes; the organization's stays. */
export async function disconnectTool(): Promise<void> {
  const sheet = state.sheet;
  const account = expect();
  if (sheet?.kind !== 'tool-manage' || sheet.busy || !account) return;
  set({ sheet: { ...sheet, busy: true, failure: undefined } });
  const result = await rpc('tools.disconnect', { expect: account, tool_id: sheet.tool.tool_id });
  if (state.sheet?.kind !== 'tool-manage' || state.sheet.tool.tool_id !== sheet.tool.tool_id) return;
  if (!result.ok) {
    set({ sheet: { ...sheet, busy: false, failure: result.failure } });
    accountLost(result.failure);
    void loadToolList();
    return;
  }
  set({ sheet: null, toast: `${sheet.tool.name} disconnected` });
  void loadToolList();
}

/**
 * A save or a project change on its way, or one whose outcome is unknown:
 * signing out now would lose whether it arrived, and the request a retry must
 * resend. Check or Try again settles it; Start over or Dismiss gives it up.
 */
export function signOutHeld(): boolean {
  const status = state.compose?.status;
  const sheet = state.sheet;
  return status === 'sending' || status === 'checking' || status === 'unknown' || state.change?.status === 'sending' ||
    state.change?.status === 'unknown' || projectSettingsBlocked() || (sheet?.kind === 'new-project' && newProjectBusy(sheet)) || state.employeeWrite !== null;
}

/** What to settle first, where an unknown outcome shows: sign out and the update row say the same. */
export function settleWords(current: State = state): string {
  return current.compose?.status === 'unknown' ? 'A save may not have arrived. Check it in Capture first.'
    : current.change?.status === 'unknown' ? 'A project change may not have finished. Try it again or dismiss it first.'
    : 'Finish the current save first.';
}

/** Sign out, or Switch account, after the person confirmed it. */
export async function signOut(): Promise<void> {
  const account = expect();
  const sheet = state.sheet;
  if (!account || !sheet || (sheet.kind !== 'signout' && sheet.kind !== 'switch') || sheet.busy || signOutHeld()) return;
  const busy: SignOutSheet = { ...sheet, busy: true, failure: undefined };
  set({ sheet: busy });
  signOutPending = sheet.kind;
  const result = await rpc('account.signOut', { expect: account });
  if (!result.ok) {
    if (state.sheet?.kind === sheet.kind) set({ sheet: { ...sheet, busy: false, failure: result.failure } });
    // The host went while signing out: whether the session went with it, the next status read says.
    if (result.failure.code !== 'host_restarted') signOutPending = null;
    accountLost(result.failure);
    return;
  }
  signOutPending = null;
  // The account is forgotten even if a status read already showed sign-in
  // and closed the sheet (the window came forward while the Authority ended
  // the session). A sign-in may have begun since: then this reply is stale,
  // so that sign-in is left alone and who is signed in is read again.
  const stale = state.sheet !== busy;
  forgetAccount();
  if (stale) { await refreshStatus(); return; }
  applyStatus(result.value);
  // Switch account goes straight on to the next organization's address.
  set({ signin: { phase: 'idle', form: sheet.kind === 'switch' } });
}

/** The host gave up after repeated exits. */
export function hostFailed(): void { set({ startFailed: true, booting: false }); }

export async function retryStart(): Promise<void> {
  set({ booting: true });
  await rpc('app.retryHost', {});
  await refreshStatus();
}

export function signinPhase(browserOpened: boolean | undefined): void {
  if (state.signin.phase === 'waiting') set({ signin: { ...state.signin, browserOpened } });
}

// ---- updates from the signed client feed (ADR-0035) --------------------------

/** Counts the rows main has sent, so a status read that crossed a newer one is dropped. */
let updatesSeen = 0;

/** The row main's updater shows now. A new row clears what the last click said. */
export function updateChanged(next: UpdateState): void {
  updatesSeen += 1;
  set({ update: next, updateFailure: null });
}

/** Reads the row from main: at launch, and when a click found it changed. */
export async function readUpdate(): Promise<void> {
  const seen = updatesSeen;
  const result = await rpc('update.status', {});
  if (result.ok && seen === updatesSeen) updateChanged(result.value);
}

/** New version · Restart, and Try again: main installs the release on the row, then ECHO restarts. */
export async function installUpdate(): Promise<void> {
  const update = state.update;
  if (update.state === 'none' || update.state === 'off' || update.state === 'installing' || (update.state === 'failed' && update.reason === 'location')) return;
  // Held as sign out is: the same work, and the same words under the row.
  if (signOutHeld()) { set({ updateFailure: { code: 'update_held', retryable: true } }); return; }
  set({ updateFailure: null });
  // Progress arrives as update.changed.
  const result = await rpc('update.install', { release: update.release });
  if (result.ok) return;
  if (result.failure.code === 'update_changed') { await readUpdate(); return; }
  // A refusal of a row main has replaced since says nothing about the new one.
  if (state.update === update) set({ updateFailure: result.failure });
}

// ---- home and projects -------------------------------------------------------

/** The rows shown, then the rows of a page they do not have yet. */
function appendPage<T>(shown: readonly T[], page: readonly T[], key: (row: T) => string): T[] {
  const seen = new Set(shown.map(key));
  return [...shown, ...page.filter(row => !seen.has(key(row)))];
}

/** The first page again, or the next page appended (More projects). */
export function loadProjects(more = false): Promise<void> { return loadProjectList('active', more); }

/** Archived projects live in their own list: they can be opened, but never picked for new material. */
export function loadArchivedProjects(more = false): Promise<void> { return loadProjectList('archived', more); }

type ListStatus = 'active' | 'archived';
const LIST_KEY = { active: 'projects', archived: 'archivedProjects' } as const;

/**
 * Counts every change to a project list, read or made here. A foreground
 * refresh that began before a change reads again, so what it shows is never
 * older than the change.
 */
let projectsEdition = 0;
/** A foreground refresh that found a page on its way: it runs once that page is in. */
const refreshOwed = new Set<ListStatus>();
/** Foreground refreshes on their way: a second foreground does not start another. */
const refreshing = new Set<ListStatus>();

function listChanged(): void { projectsEdition += 1; }

/** Rows laid over `list` by project: each row read takes the place of its project's. */
function laidOver(list: ProjectSummary[], rows: readonly ProjectSummary[]): ProjectSummary[] {
  const read = new Map(rows.map(row => [row.project_id, row]));
  return list.map(item => read.get(item.project_id) ?? item);
}

/** One of the sidebar's lists, shown; `read`, the rows of it just read, none older than a change made here. */
function showList(status: ListStatus, list: State['projects'], read: readonly ProjectSummary[] = []): void {
  set(status === 'active' ? { projects: list } : { archivedProjects: list });
  // Your projects, read: Home reads what it has not read of them yet.
  if (status === 'active' && !list.loading && !list.failure) {
    projectsKnown = true;
    if (list.next === null) {
      // The sidebar holds every project now: Home's own copy of the pages, and any failure reading them, no longer count.
      if (state.altitude.list !== null || state.altitude.listFailure !== null) {
        listToken += 1;
        set({ altitude: { ...state.altitude, list: null, listFailure: null, listStale: false } });
      }
    } else if (state.route.page !== 'home') {
      // Out of sight, Home keeps showing its copy of the pages, and reads them all again on its next load. A read already on
      // its way may predate the change, so it no longer counts, whether or not Home has a copy yet. The rows just read take
      // their projects' places in it, so Only me's tiles find a project renamed elsewhere by its new name.
      listToken += 1;
      if (state.altitude.list !== null) set({ altitude: { ...state.altitude, list: laidOver(state.altitude.list, read), listStale: true } });
    }
    if (state.route.page === 'home') {
      // More pages than the sidebar shows: Home reads them all again, so a project gone from (or new to) a later page counts.
      if (list.next !== null) void readAltitudeList();
      else if (followFocus() || list.items.some(project => !state.altitude.reads[project.project_id])) void loadAltitude(false);
    }
  }
}

/** Your active or archived projects: the first page again, or the next page appended. */
async function loadProjectList(status: ListStatus, more: boolean): Promise<void> {
  const key = LIST_KEY[status];
  const account = expect();
  if (!account || (more && !state[key].next)) return;
  const cursor = more ? state[key].next ?? undefined : undefined;
  showList(status, { ...state[key], loading: true, failure: undefined });
  const edition = projectsEdition;
  const result = await rpc('projects.list', { expect: account, status, ...(cursor ? { cursor } : {}) });
  if (!sameAccount(account)) return;
  if (!result.ok) {
    accountLost(result.failure);
    showList(status, { ...state[key], loading: false, failure: result.failure });
    refreshIfOwed(status);
    return;
  }
  if (status === 'active' && rolesChanged(result.value.items)) emptyBar();
  const items = appendPage(more ? state[key].items : [], result.value.items, project => project.project_id);
  // A page read before a change made here is older than it: Home's copy keeps what the change made of it.
  showList(status, { items, next: result.value.next_cursor, loading: false }, edition === projectsEdition ? result.value.items : []);
  listChanged();
  refreshIfOwed(status);
}

function sameAccount(account: Expect): boolean { return sameExpect(expect(), account); }

function refreshIfOwed(status: ListStatus): void {
  if (refreshOwed.delete(status)) void (status === 'active' ? refreshSidebar() : refreshProjectList('archived'));
}

/** Pages of your projects of one status, from the first, each with the cursor after it: until they hold `enough` rows, or all. */
async function readProjectPages(account: Expect, status: ListStatus, enough: number, current: () => boolean = () => true)
  : Promise<{ ok: true; pages: ProjectPage[] } | { ok: false; failure: Failure } | null> {
  const pages: ProjectPage[] = [];
  for (let cursor: string | null = null, rows = 0; ;) {
    const result: Result<ProjectPage> = await rpc('projects.list', { expect: account, status, ...(cursor === null ? {} : { cursor }) });
    if (!sameAccount(account)) return null;
    if (!result.ok) { accountLost(result.failure); return { ok: false, failure: result.failure }; }
    pages.push(result.value);
    rows += result.value.items.length;
    cursor = result.value.next_cursor;
    if (cursor === null || rows >= enough || !current()) return { ok: true, pages };
  }
}

/**
 * A list read again from its first page, shown as far as it showed (`shown` rows, a page at least), More going on from the
 * last page shown: not over a page on its way (More, Try again), after which it is read again; at sign-in (`first`), over its
 * loading.
 */
function showProjectList(status: ListStatus, pages: readonly ProjectPage[], shown: number, first = false): boolean {
  if (!first && state[LIST_KEY[status]].loading) { refreshOwed.add(status); return false; }
  let items: ProjectSummary[] = [];
  let next: string | null = null;
  for (const page of pages) {
    items = appendPage(items, page.items, project => project.project_id);
    next = page.next_cursor;
    if (items.length >= shown) break;
  }
  if (status === 'active' && rolesChanged(items)) emptyBar();
  // Every page read, past the ones shown: the change check reads them all.
  showList(status, { items, next, loading: false }, pages.flatMap(page => page.items));
  return true;
}

/**
 * Every page of your active and archived projects, side by side: what the
 * change check tells adds from, which also feeds the sidebar as many pages as
 * it shows, so the same audited pages are not read twice (at sign-in, `first`,
 * the sidebar says it is loading, and a list that could not be read says so,
 * with Try again). A change made here meanwhile has the sidebar read what it
 * shows again. Read again (not at sign-in), the open project then follows its
 * row. Null when a page could not be read.
 */
async function readProjects(first: boolean): Promise<ReadonlyMap<string, ProjectSummary> | null> {
  const account = expect();
  if (!account) return null;
  const statuses = ['active', 'archived'] as const;
  if (first) set({ projects: { items: [], next: null, loading: true }, archivedProjects: { items: [], next: null, loading: true } });
  const edition = projectsEdition;
  const reads = await Promise.all(statuses.map(status => readProjectPages(account, status, Number.POSITIVE_INFINITY)));
  if (!sameAccount(account)) return null;
  statuses.forEach((status, index) => {
    const read = reads[index];
    const key = LIST_KEY[status];
    if (!read?.ok) { if (first && read) showList(status, { ...state[key], loading: false, failure: read.failure }); }
    else if (edition !== projectsEdition && !first) void refreshProjectList(status);
    else showProjectList(status, read.pages, first ? 0 : state[key].items.length, first);
  });
  if (first) listChanged();
  if (!reads.every(read => read?.ok)) return null;
  if (!first) await followOpenProject();
  return new Map(reads.flatMap(read => (read?.ok ? read.pages.flatMap(page => page.items.map(project => [project.project_id, project] as const)) : [])));
}

/** A project you were lead of is now one you are a member of, or the other way: a change of access. */
function rolesChanged(fresh: readonly ProjectSummary[]): boolean {
  const known = new Map(state.projects.items.map(project => [project.project_id, project.role]));
  return fresh.some(project => known.has(project.project_id) && known.get(project.project_id) !== project.role);
}

/**
 * Back to Home as it was left: the same pages, the same scroll, a kind's list
 * still open (Back from a decision or a follow-up opened from it, Approve).
 * The bar asks all context.
 */
export function goHome(): void {
  readSeq += 1;
  set({ route: { page: 'home' }, list: null, roster: null, reader: null, ask: null, sources: null, barScope: { kind: 'global' }, toast: null,
    organization: null, decision: null });
  freshness.navigated();
  void loadHome();
  void loadAltitude();
}

/**
 * The sidebar's Home: Home at its top, whatever it was zoomed on or into (One
 * place to look v1). What it read stays, and so do the project and person
 * stops it last zoomed on.
 */
export function openHome(): void {
  set({ altitude: { ...state.altitude, level: 'projects', category: null } });
  goHome();
}

/**
 * The sidebar's lists read again, quietly, side by side, over as many pages
 * as each shows; then the open project's header follows its row: on a return
 * with no change check to say whether projects moved, and after a page that
 * waited a refresh.
 */
async function refreshSidebar(): Promise<void> {
  const read = await Promise.all([refreshProjectList('active'), refreshProjectList('archived')]);
  if (read.every(Boolean)) await followOpenProject();
}

/** A project read on its own that you cannot open: it is gone, or you are no longer in it. */
const PROJECT_GONE = ['not_found', 'unauthorized', 'forbidden'];

/**
 * The project on screen, after the sidebar was read again: its header (name,
 * role, status) from its row; a new role for you in it is a change of access,
 * so the bar's text goes. Not in the lists read, it is read on its own, unless
 * they were read to their end; a project you can no longer open sends you
 * Home, saying so (R3).
 */
async function followOpenProject(): Promise<void> {
  const account = expect();
  const opened = state.route.page === 'project' ? state.route.project.project_id : null;
  if (!account || opened === null) return;
  let row = [...state.projects.items, ...state.archivedProjects.items].find(project => project.project_id === opened);
  if (!row && (state.projects.next !== null || state.archivedProjects.next !== null)) {
    const result = await rpc('projects.read', { expect: account, project_id: opened });
    if (!sameAccount(account) || (!result.ok && !PROJECT_GONE.includes(result.failure.code))) return;
    row = result.ok ? result.value : undefined;
  }
  const now = state.route.page === 'project' && state.route.project.project_id === opened ? state.route.project : null;
  if (!now) return;
  if (!row) {
    // Its settings go with it, unless a change to it waits on the Authority's answer.
    if (state.projectSettings?.project.project_id === opened && !projectSettingsBlocked()) set({ projectSettings: null });
    forgetLeftProject(opened);
    set({ toast: `You no longer have access to ${now.name}` });
    return;
  }
  if (now.name === row.name && now.role === row.role && now.status === row.status) return;
  if (now.role !== row.role) emptyBar();
  set(sameProjectRoute({ ...now, name: row.name, role: row.role, status: row.status }));
}

/**
 * A list read again, quietly, over as many pages as it shows: what shows is
 * then what the Authority has now, in its order (creation time, newest first,
 * then project ID), with More going on from the last row read. A page on its
 * way (More, Try again) is waited for; a change made meanwhile, here or by a
 * page landing, makes it read again over the changed list. A read that fails
 * leaves what is shown: the next page read says when access is gone.
 */
async function refreshProjectList(status: ListStatus): Promise<boolean> {
  const key = LIST_KEY[status];
  if (refreshing.has(status)) return false;
  refreshing.add(status);
  try {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const account = expect();
      if (!account) return false;
      // Nothing shown yet: the page on its way is as fresh as a refresh.
      if (state[key].loading) { if (state[key].items.length > 0) refreshOwed.add(status); return false; }
      const edition = projectsEdition;
      const shown = state[key].items.length;
      const read = await readProjectPages(account, status, shown);
      if (!read?.ok) return false;
      if (edition !== projectsEdition) continue;
      return showProjectList(status, read.pages, shown);
    }
    return false;
  } finally {
    refreshing.delete(status);
  }
}

/**
 * Opens a project, from Home or the sidebar: the bar's scope narrows to it, and its text stays. Its dot goes, and its rows
 * added since your previous visit are New for this visit (ADR-0047).
 */
export async function openProject(project: ProjectSummary): Promise<void> {
  if (!expect()) return;
  readSeq += 1;
  set({
    route: { page: 'project', project }, reader: null, ask: null, sources: null, toast: null, organization: null, ...visitProject(project.project_id),
    barScope: { kind: 'project', project_id: project.project_id },
    list: { scope: { kind: 'project', project_id: project.project_id }, opened: ++seq, items: [], next: null, loading: true },
  });
  freshness.navigated();
  void loadRoster(project.project_id);
  void loadLine('projectLine', 'project', project.project_id);
  void loadProjectReads(project.project_id);
  await loadList('first');
}

/**
 * What the project on screen reads from its tools, for the line above its
 * feed, and whether the organization has a tool a project can read at all.
 * Quiet: a read that fails leaves the line out; the list's own read says
 * when access is gone.
 */
async function loadProjectReads(project_id: string): Promise<void> {
  const account = expect();
  if (!account) return;
  const mine = ++seq;
  set({ projectReads: { project_id, seq: mine } });
  const settle = <Key extends 'available' | 'jira' | 'confluence' | 'granola'>(key: Key, value: ProjectReads[Key]) => {
    const current = state.projectReads;
    // Save may already have confirmed this field while the initial read waited.
    if (current?.seq === mine && current[key] === undefined &&
        sameAccount(account)) {
      set({ projectReads: { ...current, [key]: value } });
    }
  };
  await Promise.all([
    rpc('account.tools', { expect: account })
      .then(result => { if (result.ok) settle('available', projectToolsAvailable(result.value.tools)); }),
    rpc('projects.jiraRead', { expect: account, project_id })
      .then(result => { if (result.ok) settle('jira', jiraMapping.reads(result.value)); }),
    rpc('projects.confluenceRead', { expect: account, project_id })
      .then(result => { if (result.ok) settle('confluence', confluenceMapping.reads(result.value)); }),
    rpc('projects.granolaRead', { expect: account, project_id })
      .then(result => { if (result.ok) settle('granola', granolaMapping.reads(result.value)); }),
  ]);
}

function projectToolsAvailable(tools: readonly ConnectedTool[]): boolean {
  const readable: readonly string[] = PROJECT_MAPPING_TOOLS;
  return tools.some(tool => readable.includes(tool.tool_id) && tool.status !== 'unavailable');
}

// ---- what is new in your projects (ADR-0047) ----------------------------------------

/** When this account last opened each project on this computer, by project id; null while no one is signed in. */
let seen: Record<string, string> | null = null;
/** What their keys start with: `echo.projectSeen.<a hash of the account>`, never the account itself. */
const SEEN_PREFIX = 'echo.projectSeen.';
/** Where this account's are kept; null while no one is signed in. */
let seenKey: string | null = null;
/** The newest arrival in each project from someone else, as the last activity read said. */
let arrivals: ReadonlyMap<string, string | null> = new Map();
/** When the activity read last went out: a timer's or a page's check reads it again only after `ACTIVITY_EVERY_MS`. */
let activityReadAt = 0;
/** Which activity read is the latest: no check waits on one, so a reply that lands after a later one went is dropped. */
let activitySeq = 0;
/** The activity read costs the Authority a few queries per project, so checks that are not due share one every two minutes. */
const ACTIVITY_EVERY_MS = 120_000;

/** An account as a short hash (FNV-1a twice over, 16 hex digits): the key its last-opened times are kept under. */
export function accountHash(account: Expect): string {
  const text = `${account.authority} ${account.membership_id}`;
  return [0x811c9dc5, 0x01000193].map(basis => {
    let hash = basis;
    for (const character of text) hash = Math.imul(hash ^ character.codePointAt(0)!, 0x01000193) >>> 0;
    return hash.toString(16).padStart(8, '0');
  }).join('');
}

/**
 * Signed in: this account's last-opened times, as this computer remembers
 * them. Any other account's go, as the host deletes any other account's
 * timeline when this one's is read (ADR-0047); nothing else in storage is
 * touched.
 */
function rememberSeen(account: Expect): void {
  seenKey = `${SEEN_PREFIX}${accountHash(account)}`;
  activityReadAt = 0;
  arrivals = new Map();
  let kept: unknown = null;
  try { kept = JSON.parse(localStorage.getItem(seenKey) ?? 'null'); } catch { kept = null; }
  seen = kept !== null && typeof kept === 'object' && !Array.isArray(kept)
    ? Object.fromEntries(Object.entries(kept).filter(([id, at]) => typeof at === 'string' && !Number.isNaN(Date.parse(at)) && id.startsWith('prj_'))) as Record<string, string>
    : {};
  const own = seenKey;
  try {
    const others = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)).filter((key): key is string => key !== null && key !== own
      && key.startsWith(SEEN_PREFIX));
    for (const key of others) localStorage.removeItem(key);
  } catch { /* no storage: nothing of another account's is kept here */ }
}

/** Our own sign-out, or another account: when this one last opened its projects goes with its timeline (ADR-0047). */
function forgetSeen(): void {
  if (seenKey !== null) {
    try { localStorage.removeItem(seenKey); } catch { /* no storage: nothing was kept */ }
  }
  seen = null;
  seenKey = null;
}

function storeSeen(): void {
  if (seenKey === null || seen === null) return;
  try { localStorage.setItem(seenKey, JSON.stringify(seen)); } catch { /* no storage: what was opened is remembered for this window only */ }
}

/** The latest of now and some times on the Authority's clock: a project opened is seen past what arrived in it, whatever the two clocks say. */
function seenNow(...times: readonly (string | null | undefined)[]): string {
  return new Date(Math.max(Date.now(), ...times.flatMap(at => (at == null || Number.isNaN(Date.parse(at)) ? [] : [Date.parse(at)])))).toISOString();
}

/**
 * Opening a project: it is seen now, past what last arrived in it, so its dot
 * goes; what it says of the visit is when you opened it before (null the
 * first time), the rows added since then being New for this visit.
 */
function visitProject(projectId: string): Pick<State, 'visit' | 'news'> {
  const since = seen?.[projectId] ?? null;
  if (seen !== null) {
    seen = { ...seen, [projectId]: seenNow(arrivals.get(projectId), since) };
    storeSeen();
  }
  const news = new Set(state.news);
  news.delete(projectId);
  return { visit: { project_id: projectId, since }, news };
}

/**
 * A freshness check's activity read (ADR-0047): per project you are in, the newest arrival
 * from someone else you can read. A project with an arrival since you last
 * opened it has a dot. One seen for the first time is seen now, with none;
 * the one on screen is being seen. Times of projects you are no longer in go.
 * Quiet: a read that fails leaves the dots.
 */
async function readActivity(due: boolean): Promise<void> {
  const account = expect();
  if (!account || seen === null) return;
  if (!due && Date.now() - activityReadAt < ACTIVITY_EVERY_MS) return;
  activityReadAt = Date.now();
  const mine = ++activitySeq;
  const result = await rpc('projects.activity', { expect: account });
  if (mine !== activitySeq || !sameAccount(account) || seen === null) return;
  if (!result.ok) {
    if (ACCOUNT_GONE.includes(result.failure.code)) accountLost(result.failure);
    return;
  }
  const open = state.route.page === 'project' && !state.concealed ? state.route.project.project_id : null;
  const kept: Record<string, string> = {};
  const news = new Set<string>();
  for (const { project_id: id, latest_at: at } of result.value.items) {
    const last = seen[id];
    if (last === undefined || id === open) { kept[id] = seenNow(at, last); continue; }
    kept[id] = last;
    if (at !== null && Date.parse(at) > Date.parse(last)) news.add(id);
  }
  seen = kept;
  arrivals = new Map(result.value.items.map(item => [item.project_id, item.latest_at]));
  storeSeen();
  set({ news });
}

/** Whether a project's row is New for this visit: added after you last opened the project before. */
export function newOnVisit(current: State, projectId: string, addedAt: string): boolean {
  const visit = current.visit;
  return visit?.project_id === projectId && visit.since !== null && Date.parse(addedAt) > Date.parse(visit.since);
}

/**
 * Only me, from the sidebar or a toast (ADR-0049, One place to look v1):
 * everything only you can read, filed in a project or not, newest first. Its
 * bar is Home's, all context, and a capture from it starts in no project.
 */
export async function openOnlyMe(): Promise<void> {
  if (!expect()) return;
  readSeq += 1;
  set({
    route: { page: 'only-me' }, reader: null, ask: null, sources: null, toast: null, organization: null, roster: null, barScope: { kind: 'global' },
    list: { scope: { kind: 'only-me' }, opened: ++seq, items: [], next: null, loading: true },
  });
  freshness.navigated();
  await loadList('first');
}

/** The visit whose refused project list has already had your access read again. */
let accessCheckedVisit = 0;

/**
 * The list's first page (opening the page, or Try again with nothing shown),
 * its next page (More), or its first page again, quietly, after something
 * landed in it or left it. A quiet read leads with the first page and keeps
 * the older rows More loaded; it fails quietly, unless the account is gone.
 * While meetings wait to be indexed, a quiet read that would drop the
 * meetings shown is not applied. A project that refuses its list is one you
 * are no longer in: it says so, and your account and projects are read again
 * once per visit, but you are not signed out.
 */
async function loadList(how: 'first' | 'more' | 'quiet'): Promise<void> {
  const account = expect();
  const list = state.list;
  if (!account || !list || (how === 'more' && (!list.next || list.loading))) return;
  const { scope, opened } = list;
  const cursor = how === 'more' ? list.next! : undefined;
  if (how !== 'quiet') set({ list: { ...list, loading: true, failure: undefined } });
  const result = await rpc('list.page', { expect: account, scope, ...(cursor ? { cursor } : {}) });
  const current = state.list;
  if (current?.opened !== opened) return; // moved on
  const refused = !result.ok && result.failure.code === 'unauthorized' && scope.kind === 'project';
  if (how === 'quiet') {
    if (!result.ok) {
      if (!refused && ACCOUNT_GONE.includes(result.failure.code)) accountLost(result.failure);
      return;
    }
    if (result.value.meetings_held && current.items.some(item => item.ref.kind === 'meeting')) return;
    const rows = reread({ items: current.items, next: current.next }, { items: result.value.items, next: result.value.next_cursor }, refKey);
    set({ list: { ...current, items: rows.items, next: rows.next } });
    return;
  }
  if (!result.ok) {
    set({ list: { ...current, loading: false, failure: refused ? { ...result.failure, code: 'not_found' } : result.failure } });
    if (!refused) accountLost(result.failure);
    else if (accessCheckedVisit !== opened) {
      accessCheckedVisit = opened;
      void refreshStatus();
      void loadProjects();
    }
    return;
  }
  const page = result.value;
  set({ list: { ...current, loading: false, items: appendPage(how === 'first' ? [] : current.items, page.items, refKey), next: page.next_cursor } });
}

function refKey(item: ListItem): string { return `${item.ref.kind}:${item.ref.id}`; }

/** More: the list's next page. */
export function moreList(): Promise<void> { return loadList('more'); }

/** Try again: the first page when nothing shows, or else the page More could not read. */
export function retryList(): Promise<void> {
  const list = state.list;
  return list ? loadList(list.items.length === 0 && !list.next ? 'first' : 'more') : Promise.resolve();
}

/** Something landed in or left the list on screen: its first page again, and what shows stays. */
function refreshList(scope: ListScope): void {
  const list = state.list;
  if (list && sameList(list.scope, scope)) void loadList('quiet');
}

function sameList(a: ListScope, b: ListScope): boolean {
  return a.kind === b.kind && (a.kind === 'only-me' || (b.kind === 'project' && a.project_id === b.project_id));
}

/** A project's members, the first page or the next one (More, in People). */
async function loadRoster(projectId: string, more = false): Promise<void> {
  const account = expect();
  const roster = state.roster?.projectId === projectId ? state.roster : null;
  if (!account || (more && !roster?.next)) return;
  const cursor = more ? roster?.next ?? undefined : undefined;
  const mine = ++seq;
  set({ roster: { projectId, seq: mine, items: more ? roster!.items : roster?.items ?? [], next: roster?.next ?? null, loading: true } });
  const result = await rpc('projects.members', { expect: account, project_id: projectId, ...(cursor ? { cursor } : {}) });
  const current = state.roster;
  if (current?.projectId !== projectId || current.seq !== mine) return;
  if (!result.ok) {
    set({ roster: { ...current, loading: false, failure: result.failure } });
    accountLost(result.failure);
    return;
  }
  const items = appendPage(more ? current.items : [], result.value.items, person => person.membership_id);
  set({ roster: { projectId, seq: mine, items, next: result.value.next_cursor, loading: false } });
}

export function moreMembers(): void {
  if (state.roster) void loadRoster(state.roster.projectId, true);
}

/** A meeting page found its capture: the note is a meeting the person recorded (ADR-0059). */
export function meetingRecorded(contextId: string): void {
  if (!state.recordedMeetings.has(contextId)) set({ recordedMeetings: new Set([...state.recordedMeetings, contextId]) });
}
/** The meeting page an Ask is asked from: the open note's, when it is a meeting the person recorded. */
function meetingPage(current: State = state): string | undefined {
  const ref = current.reader?.ref;
  return ref?.kind === 'note' && current.recordedMeetings.has(ref.id) ? ref.id : undefined;
}
/**
 * The title of the recorded meeting whose page is open, for the bar's hint ("Ask about …"); null on any other page, and
 * while another app is in front, when nothing says what is open.
 */
export function meetingTitle(current: State = state): string | null {
  return current.concealed || meetingPage(current) === undefined ? null : current.reader?.content?.title ?? null;
}

/** Open the source meeting for the same account that recorded it. */
export async function openCapturedSummary(contextId: string, draft: boolean, owner = expect()): Promise<void> {
  if (!owner || !sameExpect(owner, expect())) return;
  if (state.route.page !== 'only-me' || followUpShown() || state.ask) await openOnlyMe();
  if (!sameExpect(owner, expect()) || state.route.page !== 'only-me') return;
  await openReader({ kind: 'note', id: contextId }, { kind: 'only-me' }, undefined, undefined, draft);
}
/** Read a row in place and return to its list with Back. */
export function openListItem(item: ListItem): Promise<void> {
  const route = state.route;
  if (route.page === 'only-me') return openReader(item.ref, { kind: 'only-me' });
  if (route.page !== 'project') return Promise.resolve();
  return openReader(item.ref, { kind: 'project', project_id: route.project.project_id });
}

/** The read on screen; a reply for one since closed or replaced is dropped. */
let readSeq = 0;

function sameRef(a: ItemRef | undefined, b: ItemRef): boolean {
  return a?.kind === b.kind && a.id === b.id;
}

/**
 * An item opened by its ref, under your current access: a note, a page of an
 * imported meeting's or a document's text (the first, or the one a cursor
 * names), or a meeting's approved record, whole, read as the source pane
 * reads it. While a page loads, what the reader shows of that item stays. A
 * meeting opened on items Ask cited (`cited`, their atom ids) lights them.
 */
async function openReader(ref: ItemRef, from: ReaderFrom, cursor?: string, cited?: readonly string[], draftCapture = false): Promise<void> {
  const account = expect();
  if (!account) return;
  const mine = ++readSeq;
  const shown = sameRef(state.reader?.ref, ref) ? state.reader : null;
  // An approved meeting counts its follow-ups: its line.
  if (ref.kind === 'meeting') void loadLine('impactLine', 'record', ref.id);
  const base = { ref, from, ...(draftCapture ? { draftCapture } : {}), menu: 'closed' as const, ...(cited !== undefined && cited.length > 0 ? { cited } : {}) };
  const kept = {
    ...(shown?.content ? { content: shown.content, importedNext: shown.importedNext } : {}),
    ...(shown?.document ? { document: shown.document } : {}),
    ...(shown?.record ? { record: shown.record } : {}),
  };
  set({ reader: { ...base, loading: true, ...kept }, toast: null });
  // A meeting is read by its digest alone: the reader names no policy, and gets no quote (ADR-0024).
  const result = ref.kind === 'meeting'
    ? await rpc('ask.record', { expect: account, record: { record_sha256: ref.id } })
      .then(read => (read.ok ? { ok: true as const, value: { kind: 'meeting' as const, record: read.value } } : read))
    : await rpc('open.ref', { expect: account, ref, ...(cursor ? { cursor } : {}) });
  if (!sameRef(state.reader?.ref, ref) || readSeq !== mine) return;
  if (!result.ok) {
    set({ reader: { ...base, loading: false, failure: result.failure, ...kept } });
    accountLost(result.failure);
    return;
  }
  const opened = result.value;
  if (opened.kind === 'meeting') { set({ reader: { ...base, loading: false, record: opened.record } }); return; }
  // A note or an imported meeting's notes come a page at a time; each further page is appended.
  if (opened.kind === 'imported_meeting' || opened.kind === 'note') {
    const content = cursor === undefined ? opened.content : kept.content ? { ...opened.content, text: kept.content.text + opened.content.text } : null;
    if (!content) return;
    set({ reader: { ...base, loading: false, content, importedNext: opened.next_cursor } }); return;
  }
  set({ reader: { ...base, loading: false, document: opened.document } });
}

export function moreImportedMeeting(): void {
  const reader = state.reader;
  if ((reader?.ref.kind !== 'imported_meeting' && reader?.ref.kind !== 'note') || !reader.importedNext || reader.loading) return;
  void openReader(reader.ref, reader.from, reader.importedNext);
}

/** Next text page, from the ⋯ menu. */
export function nextTextPage(): void {
  const reader = state.reader;
  const next = reader?.document?.next_cursor;
  if (reader?.ref.kind !== 'document' || !next || reader.loading) return;
  void openReader(reader.ref, reader.from, next);
}

/** Refresh document: its metadata and first text page again, as text extraction may have moved on. */
export function refreshDocument(): void {
  const reader = state.reader;
  if (reader?.ref.kind !== 'document' || reader.loading) return;
  void openReader(reader.ref, reader.from);
}

/**
 * Save original…: main asks where, and hands the page a handle for it, never
 * the path. The client writes the file only once it matches the original.
 */
export async function saveOriginal(): Promise<void> {
  const account = expect();
  const reader = state.reader;
  const document = reader?.document?.document;
  if (!account || reader?.ref.kind !== 'document' || !document || reader.save?.status === 'saving') return;
  set({ reader: { ...reader, menu: 'closed', save: undefined } });
  const chosen = await rpc('dialog.saveDocument', { name: document.filename });
  const stillHere = () => state.reader?.ref.id === document.document_id ? state.reader : null;
  if (!stillHere()) return;
  if (!chosen.ok) { set({ reader: { ...stillHere()!, save: { status: 'failed', failure: chosen.failure } } }); return; }
  if (!chosen.value) return; // cancelled
  set({ reader: { ...stillHere()!, save: { status: 'saving' } } });
  const result = await rpc('documents.save', { expect: account, document_id: document.document_id, save_handle: chosen.value.handle });
  const current = stillHere();
  if (!current) return;
  set({ reader: { ...current, save: result.ok ? { status: 'saved' } : { status: 'failed', failure: result.failure } } });
  if (!result.ok) accountLost(result.failure);
}

export function closeReader(): void { readSeq += 1; set({ reader: null }); }

/** The reader's ⋯: open or closed. */
export function toggleReaderMenu(): void {
  const reader = state.reader;
  if (reader) set({ reader: { ...reader, menu: reader.menu === 'closed' ? 'open' : 'closed' } });
}

/** Add to project: the projects to choose from. */
export function showProjectChoices(): void {
  const reader = state.reader;
  if (reader) set({ reader: { ...reader, menu: 'projects' } });
}

/**
 * A note or a document, once read, can be filed in projects. An approved
 * meeting cannot: its projects were set when it was approved.
 */
export function canFile(reader: ReaderState): boolean {
  return reader.ref.kind === 'document' ? reader.document !== undefined : reader.ref.kind === 'note' && reader.content !== undefined;
}

/** The reader's ⋯: a document's original and text pages, and where a note or document is filed. A meeting has none. */
export function hasReaderMenu(reader: ReaderState): boolean {
  return reader.ref.kind !== 'meeting';
}

/** The projects an original can be added to: yours, less the ones it is already filed in that the page knows of. */
export function projectChoices(current: State = state): ProjectSummary[] {
  const reader = current.reader;
  if (!reader || !canFile(reader)) return [];
  const filed = new Set(reader.content?.project_ids ?? reader.document?.document.project_ids ?? []);
  if (reader.from.kind === 'project') filed.add(reader.from.project_id);
  return current.projects.items.filter(project => project.status === 'active' && !filed.has(project.project_id));
}

/** What the reader shows can leave the project it was opened in. */
export function removableFrom(current: State = state): ProjectSummary | null {
  const { reader, route } = current;
  if (!reader || !canFile(reader) || route.page !== 'project') return null;
  return reader.from.kind === 'project' && reader.from.project_id === route.project.project_id ? route.project : null;
}

/** Remove from this project: the original stays, and so does who can read it. */
export function removeFromProject(): void {
  const reader = state.reader;
  const project = removableFrom();
  if (!reader || !project) return;
  set({ reader: { ...reader, menu: 'closed' } });
  void sendChange(reader.ref.kind === 'document'
    ? { kind: 'document-dissociate', project_id: project.project_id, document_id: reader.ref.id }
    : { kind: 'dissociate', project_id: project.project_id, context_id: reader.ref.id }, { project, origin: 'reader' });
}

/** Add to project: filed there too; who can read it does not change. */
export function addToProject(project: ProjectSummary): void {
  const reader = state.reader;
  if (!reader || project.status !== 'active' || !canFile(reader)) return;
  set({ reader: { ...reader, menu: 'closed' } });
  void sendChange(reader.ref.kind === 'document'
    ? { kind: 'document-associate', project_id: project.project_id, document_id: reader.ref.id }
    : { kind: 'associate', project_id: project.project_id, context_id: reader.ref.id }, { project, origin: 'reader' });
}

// ---- project changes -----------------------------------------------------------

function setChange(change: ChangeState | null): void {
  set({ change });
  unresolvedChanged();
}

/** A change on its way, or one whose outcome is unknown: no other starts until it is settled. */
export function changeBlocked(current: State = state): boolean {
  const status = current.change?.status;
  return status === 'sending' || status === 'unknown';
}

/** A change to who is in a project, on its way: People stays up until it is answered. */
function memberChangeSending(): boolean {
  return state.change?.status === 'sending' && state.change.origin === 'people';
}

/** Sends one project change. Only the Authority's receipt says it was made. */
async function sendChange(
  change: ProjectChange, context: Pick<ChangeState, 'project' | 'origin' | 'person' | 'created'>, requestId: string = crypto.randomUUID(),
): Promise<void> {
  const account = expect();
  const retrying = state.change?.requestId === requestId;
  if (!account || (!retrying && changeBlocked())) return;
  const mine = ++seq;
  const { project, origin, person, created } = context;
  setChange({
    seq: mine, requestId, change, project, origin, ...(person ? { person } : {}), ...(created === undefined ? {} : { created }),
    status: 'sending', confirmDismiss: false,
  });
  const result = await rpc('projects.change', { expect: account, request_id: requestId, change });
  const current = state.change;
  if (current?.seq !== mine) return;
  if (!result.ok) {
    const unknown = outcomeUnknown(result.failure, retrying);
    setChange({ ...current, status: unknown ? 'unknown' : 'failed', failure: result.failure });
    accountLost(result.failure);
    return;
  }
  setChange(null);
  changed(current);
}

/** Try again: exactly the same change, under the same request id. */
export function retryChange(): void {
  const change = state.change;
  if (change?.status !== 'unknown') return;
  void sendChange(change.change, change, change.requestId);
}

/** Dismiss: asked once, since it may have been made; then forgotten. A refused change just goes. */
export function dismissChange(): void {
  const change = state.change;
  if (!change || change.status === 'sending') return;
  if (change.status === 'unknown' && !change.confirmDismiss) { setChange({ ...change, confirmDismiss: true }); return; }
  setChange(null);
}

export function keepChange(): void {
  if (state.change) setChange({ ...state.change, confirmDismiss: false });
}

/** A change was made: what it changed is read again, where it shows. */
function changed(done: ChangeState): void {
  const { change, project } = done;
  const reader = state.reader;
  switch (change.kind) {
    case 'member-add':
    case 'member-set':
    case 'member-remove': {
      const sheet = peopleSheet();
      // Only this add is offered back; any other change ends the last one's Undo.
      if (sheet && sheet.project.project_id === project.project_id) {
        const added = change.kind === 'member-add' && done.person
          ? { requestId: done.requestId, person: done.person, created: done.created === true } : null;
        set({ sheet: { ...sheet, added } });
      }
      if (state.roster?.projectId === project.project_id) void loadRoster(project.project_id);
      return;
    }
    case 'dissociate':
    case 'document-dissociate': {
      const id = 'context_id' in change ? change.context_id : change.document_id;
      if (reader?.ref.id === id) closeReader();
      // It left the project: it goes from the rows shown, older ones More loaded included.
      const list = state.list;
      if (list?.scope.kind === 'project' && list.scope.project_id === project.project_id) {
        set({ list: { ...list, items: list.items.filter(item => item.ref.id !== id) } });
      }
      set({ toast: `Removed from ${project.name}` });
      refreshList({ kind: 'project', project_id: project.project_id });
      return;
    }
    case 'associate':
    case 'document-associate': {
      const id = 'context_id' in change ? change.context_id : change.document_id;
      // Still reading it: the project it went to opens, and shows it.
      if (reader?.ref.id === id) void openProject(project);
      else refreshList({ kind: 'project', project_id: project.project_id });
      set({ toast: `Added to ${project.name}` });
      return;
    }
  }
}

// ---- project settings ----------------------------------------------------------

/** A project settings operation is unsettled until its exact receipt arrives. */
export function projectSettingsBlocked(current: State = state): boolean {
  const settings = current.projectSettings;
  const status = settings?.write?.status;
  return status === 'sending' || status === 'unknown' || settings?.tools?.saving === true ||
    PROJECT_MAPPING_TOOLS.some(tool => settings?.[tool]?.status === 'saving');
}

export function toggleProjectSettings(target?: ProjectSummary, menuOrigin: 'header' | 'sidebar' = 'header'): void {
  const project = target ?? (state.route.page === 'project' ? state.route.project : null);
  if (!project || state.concealed || sheetShown() || (state.compose && !state.compose.hidden) ||
      (menuOrigin === 'header' && (state.ask || state.reader)) || projectSettingsBlocked()) return;
  const shown = state.projectSettings;
  set({ projectSettings: shown?.project.project_id === project.project_id ? {
    ...clearProjectMappings(shown), menu: shown.menuOrigin !== menuOrigin || !shown.menu, menuOrigin, rename: null, confirm: null,
  } : {
    project, menu: true, menuOrigin, rename: null, confirm: null, write: null,
  } });
}

export function closeProjectSettings(): void {
  const settings = state.projectSettings;
  if (settings && !projectSettingsBlocked()) set({ projectSettings: null });
}

/** The tools a project can read from, in the order its Tools sheet shows them. */
export const PROJECT_MAPPING_TOOLS = ['jira', 'confluence', 'granola'] as const;
export type MappingTool = typeof PROJECT_MAPPING_TOOLS[number];
type MappingSetting<Tool extends MappingTool> = NonNullable<ProjectSettingsState[Tool]>;
type MappingValue<Tool extends MappingTool> = NonNullable<MappingSetting<Tool>['value']>;
/** Tools closes: a connection still waiting on the browser is cancelled, so a late approval binds nothing. */
function clearProjectMappings(settings: ProjectSettingsState, account: Expect | null = expect()): ProjectSettingsState {
  cancelWaitingConnection(settings.tools?.connect, account);
  const cleared = { ...settings };
  for (const tool of PROJECT_MAPPING_TOOLS) delete cleared[tool];
  delete cleared.tools;
  return cleared;
}
interface MappingAdapter<Tool extends MappingTool> {
  /** What the project reads from the tool, as the line above its feed says it. */
  reads(value: MappingValue<Tool>): ProjectReads[Tool];
  readonly tool: Tool;
  initial(seq: number): MappingSetting<Tool>;
  read(account: Expect, project_id: string): Promise<Result<MappingValue<Tool>>>;
  write(account: Expect, project_id: string, setting: MappingSetting<Tool>, remove: boolean, request_id: string): Promise<Result<MappingValue<Tool>>>;
  accepted(setting: MappingSetting<Tool>, value: MappingValue<Tool>): MappingSetting<Tool>;
  /** What Save would do to a setting that was read: see ToolChange. */
  change(setting: MappingSetting<Tool>, value: MappingValue<Tool>): ToolChange;
}

const jiraMapping: MappingAdapter<'jira'> = {
  reads: value => value.mapping?.project_key ?? null,
  tool: 'jira', initial: seq => ({ seq, status: 'loading', key: '' }),
  read: (expect, project_id) => rpc('projects.jiraRead', { expect, project_id }),
  write: (expect, project_id, setting, remove, request_id) => rpc('projects.jiraSet', { expect, project_id, request_id,
    expected_revision: setting.value!.revision, jira_project: remove ? null : setting.key.trim() }),
  accepted: (setting, value) => ({ seq: setting.seq, status: 'ready', key: value.mapping?.project_key ?? '', value }),
  change: (setting, value) => {
    const key = setting.key.trim();
    const current = value.mapping?.project_key ?? null;
    if (key === '') return current ? 'remove' : null;
    if (key === current) return null;
    return /^[A-Z][A-Z0-9_]{0,63}$/.test(key) ? 'set' : 'invalid';
  },
};
/** The tools a lead picks a project's containers from: Confluence spaces, Granola folders. */
type PickTool = Exclude<MappingTool, 'jira'>;
/** A picked-containers setting: the ids it reads, and how it is read and written. */
function pickMapping<Tool extends PickTool>(tool: Tool, picked: (value: MappingValue<Tool>) => readonly string[] | undefined,
  read: MappingAdapter<Tool>['read'],
  write: (expect: Expect, project_id: string, request_id: string, expected_revision: string | null, ids: readonly string[] | null) => Promise<Result<MappingValue<Tool>>>): MappingAdapter<Tool> {
  return {
    reads: value => picked(value)?.length ?? null,
    tool, initial: seq => ({ seq, status: 'loading', spaces: [], next: null, selected: [], catalog: 'idle' }),
    read,
    write: (expect, project_id, setting, remove, request_id) => write(expect, project_id, request_id, setting.value!.revision, remove ? null : setting.selected),
    accepted: (setting, value) => ({ ...setting, status: 'ready', value, selected: picked(value) ?? [] }),
    change: (setting, value) => {
      const current = picked(value) ?? [];
      if (current.length === setting.selected.length && current.every(id => setting.selected.includes(id))) return null;
      if (setting.selected.length === 0) return current.length > 0 ? 'remove' : null;
      return setting.pickerFailure === undefined ? 'set' : 'invalid';
    },
  };
}
const confluenceMapping = pickMapping('confluence', value => value.mapping?.space_ids,
  (expect, project_id) => rpc('projects.confluenceRead', { expect, project_id }),
  (expect, project_id, request_id, expected_revision, space_ids) => rpc('projects.confluenceSet', { expect, project_id, request_id, expected_revision, space_ids }));
const granolaMapping = pickMapping('granola', value => value.mapping?.folder_ids,
  (expect, project_id) => rpc('projects.granolaRead', { expect, project_id }),
  (expect, project_id, request_id, expected_revision, folder_ids) => rpc('projects.granolaSet', { expect, project_id, request_id, expected_revision, folder_ids }));
const MAPPINGS: { readonly [Tool in MappingTool]: MappingAdapter<Tool> } = { jira: jiraMapping, confluence: confluenceMapping, granola: granolaMapping };

/** Every reply belongs to this account and this opening of the project sheet. */
function mappingAt<Tool extends MappingTool>(tool: Tool, account: Expect, opening: number) {
  const settings = state.projectSettings;
  const setting = settings?.[tool];
  return settings && setting?.seq === opening && sameAccount(account)
    ? { settings, setting: setting as MappingSetting<Tool> } : undefined;
}
function setMapping<Tool extends MappingTool>(settings: ProjectSettingsState, tool: Tool, setting: MappingSetting<Tool>): void {
  set({ projectSettings: { ...settings, [tool]: setting } });
}
function setProjectTools(settings: ProjectSettingsState, patch: Partial<ProjectToolsState>): void {
  if (settings.tools) set({ projectSettings: { ...settings, tools: { ...settings.tools, ...patch } } });
}

/** Every reply belongs to this account and this opening of Tools. */
function toolsAt(account: Expect, opening: number): ProjectSettingsState | undefined {
  const settings = state.projectSettings;
  return settings?.tools?.seq === opening && sameAccount(account)
    ? settings : undefined;
}

/** Your connection to a tool, as Tools last read it; undefined while unknown. */
export function projectToolEntry(settings: ProjectSettingsState, tool: MappingTool): ConnectedTool | undefined {
  return settings.tools?.items?.find(item => item.tool_id === tool);
}

/** You can pick for a tool once it is connected, or when your connection could not be read (the Authority checks on save). */
export function projectToolUsable(settings: ProjectSettingsState, tool: MappingTool): boolean {
  return !settings.tools?.items || projectToolEntry(settings, tool)?.status === 'linked';
}

/**
 * Tools, from the title bar, the project's tools line or its ⋯ menu: your
 * connection to each tool a project can read, and what this project reads
 * from it, all read at once.
 */
export function openProjectTools(project: ProjectSummary): void {
  const account = expect();
  if (!account || state.concealed || sheetShown() || (state.compose && !state.compose.hidden) || projectSettingsBlocked()) return;
  const tools: ProjectToolsState = { seq: ++seq, items: null, saving: false };
  const jira = jiraMapping.initial(++seq);
  const confluence = confluenceMapping.initial(++seq);
  const granola = granolaMapping.initial(++seq);
  set({ projectSettings: {
    project, menu: false, menuOrigin: state.projectSettings?.menuOrigin ?? 'header', rename: null, confirm: null, write: null, tools, jira, confluence, granola,
  } });
  void loadProjectToolList(account, tools.seq);
  void readProjectMapping(jiraMapping, account, project.project_id, jira.seq);
  void readProjectMapping(confluenceMapping, account, project.project_id, confluence.seq);
  void readProjectMapping(granolaMapping, account, project.project_id, granola.seq);
}

async function loadProjectToolList(account: Expect, opening: number): Promise<void> {
  const result = await rpc('account.tools', { expect: account });
  const settings = toolsAt(account, opening);
  if (!settings) return;
  setProjectTools(settings, result.ok ? { items: result.value.tools, failure: undefined } : { failure: result.failure });
  if (!result.ok) accountLost(result.failure);
  // Read or not, the spaces and folders can be read now: without your connections the Authority checks on save.
  void readPicks(account, 'confluence');
  void readPicks(account, 'granola');
}

async function readProjectMapping<Tool extends MappingTool>(adapter: MappingAdapter<Tool>, account: Expect, project_id: string, opening: number): Promise<void> {
  const result = await adapter.read(account, project_id);
  const current = mappingAt(adapter.tool, account, opening);
  if (!current) return;
  setMapping(current.settings, adapter.tool, result.ok ? adapter.accepted(current.setting, result.value)
    : { ...current.setting, status: 'failed' as const, failure: result.failure });
  if (!result.ok) { accountLost(result.failure); return; }
  // The line above the feed says what was read, even after a save it could not confirm.
  if (state.projectReads?.project_id === project_id) set({ projectReads: { ...state.projectReads, [adapter.tool]: adapter.reads(result.value) } });
  if (adapter.tool !== 'jira') void readPicks(account, adapter.tool);
}

/** A lead picks from their own spaces or folders: read once the mapping is, and once the tool is connected. */
async function readPicks(account: Expect, tool: PickTool): Promise<void> {
  const settings = state.projectSettings;
  const setting = settings?.[tool];
  if (!settings?.tools || !setting || settings.project.role !== 'lead' || setting.status !== 'ready' || setting.catalog !== 'idle') return;
  // Your connection is still being read: its reply reads the spaces.
  if (settings.tools.items === null && settings.tools.failure === undefined) return;
  if (!projectToolUsable(settings, tool)) return;
  setMapping(settings, tool, { ...setting, catalog: 'loading', pickerFailure: undefined });
  const spaces = await rpc(tool === 'granola' ? 'projects.granolaFolders' : 'projects.confluenceSpaces', { expect: account });
  const current = mappingAt(tool, account, setting.seq);
  if (!current) return;
  setMapping(current.settings, tool, spaces.ok
    ? { ...current.setting, catalog: 'read', spaces: spaces.value.items, next: spaces.value.next_cursor }
    : { ...current.setting, catalog: 'read', pickerFailure: spaces.failure });
  if (!spaces.ok) accountLost(spaces.failure);
}

/** One setting written; true once the Authority has it. A failure stays on its row until it is read again. */
async function writeProjectMapping<Tool extends MappingTool>(adapter: MappingAdapter<Tool>, account: Expect, remove: boolean): Promise<boolean> {
  const settings = state.projectSettings;
  const setting = settings?.[adapter.tool] as MappingSetting<Tool> | undefined;
  if (!settings || !setting?.value || setting.status !== 'ready') return false;
  setMapping(settings, adapter.tool, { ...setting, status: 'saving' });
  unresolvedChanged();
  const result = await adapter.write(account, settings.project.project_id, setting, remove, crypto.randomUUID());
  const current = mappingAt(adapter.tool, account, setting.seq);
  if (!current) return false;
  // Refused outright (a key the tool has no project for, a connection it did not accept), nothing changed on the
  // Authority: the pick stays, with why, to correct. Unconfirmed or changed meanwhile: it is read again first.
  const refused = !result.ok && result.failure.mutation_outcome !== 'unknown' && result.failure.code !== 'conflict';
  setMapping(current.settings, adapter.tool, result.ok ? adapter.accepted(current.setting, result.value)
    : refused ? { ...current.setting, status: 'ready' as const, failure: result.failure, writeFailed: false }
      : { ...current.setting, status: 'failed' as const, failure: result.failure, writeFailed: true });
  unresolvedChanged();
  if (!result.ok && SIGN_IN_LOST.includes(result.failure.code)) accountLost(result.failure);
  return result.ok;
}

/** The sign-in itself is gone or someone else's: a tool's own refusal (not found, not authorized there) is not that. */
const SIGN_IN_LOST = ['signed_out', 'account_changed', 'stale_access_state', ...SESSION_ENDED];

/** Why a tool's setting on Tools could not be written or read, in the renderer's words; null while nothing failed. */
export function projectToolFailureWords(settings: ProjectSettingsState, tool: MappingTool, name: string): string | null {
  const setting = settings[tool];
  const failure = setting?.failure;
  if (!setting || !failure || (setting.status !== 'failed' && setting.status !== 'ready')) return null;
  if (failure.code === 'conflict') return 'This setting changed. Reload it before editing.';
  if (setting.writeFailed) return 'The change could not be confirmed. Reload the setting before editing again.';
  if (setting.status === 'failed') return message(failure);
  if (failure.code === 'not_found') return tool === 'jira' ? `No ${name} project with that key that you can see.` : `A ${tool === 'granola' ? 'folder' : 'space'} could not be read with your ${name} connection.`;
  if (failure.code === 'unauthorized' || failure.code === 'forbidden') return `${name} refused the change. Check your ${name} connection in Tools and try again.`;
  return message(failure);
}

/** What Save would do to a tool's setting: nothing, set it, remove it, or nothing yet, as what is typed is not valid. */
export type ToolChange = 'set' | 'remove' | 'invalid' | null;
export function projectToolChange<Tool extends MappingTool>(settings: ProjectSettingsState, tool: Tool): ToolChange {
  const setting = settings[tool] as MappingSetting<Tool> | undefined;
  return setting?.status === 'ready' && setting.value ? MAPPINGS[tool].change(setting, setting.value as MappingValue<Tool>) : null;
}

/** What a project reads from a tool, as the Authority last said; undefined until it was read. */
export function projectToolReads<Tool extends MappingTool>(settings: ProjectSettingsState, tool: Tool): ProjectReads[Tool] | undefined {
  const value = settings[tool]?.value as MappingValue<Tool> | undefined;
  return value ? MAPPINGS[tool].reads(value) : undefined;
}

/** Save is offered to a lead with something changed, nothing invalid, and no connection still waiting on the browser. */
export function projectToolsSavable(settings: ProjectSettingsState): boolean {
  const tools = settings.tools;
  if (!tools || tools.saving || settings.project.role !== 'lead' || (tools.connect && tools.connect.phase !== 'failed')) return false;
  const changes = PROJECT_MAPPING_TOOLS.map(tool => projectToolChange(settings, tool));
  return !changes.includes('invalid') && changes.some(change => change === 'set' || change === 'remove');
}

/** What a project reads, as its tools line and Save's toast say it. */
function readsOf(settings: ProjectSettingsState): Pick<ProjectReads, 'jira' | 'confluence' | 'granola'> {
  const jira = projectToolReads(settings, 'jira');
  const confluence = projectToolReads(settings, 'confluence');
  const granola = projectToolReads(settings, 'granola');
  return { ...(jira !== undefined ? { jira } : {}), ...(confluence !== undefined ? { confluence } : {}), ...(granola !== undefined ? { granola } : {}) };
}

export function readsWords(reads: Pick<ProjectReads, 'jira' | 'confluence' | 'granola'>): string[] {
  return [
    reads.jira ? `Jira ${reads.jira}` : null,
    reads.granola ? `${reads.granola} Granola folder${reads.granola === 1 ? '' : 's'}` : null,
    reads.confluence ? `${reads.confluence} Confluence space${reads.confluence === 1 ? '' : 's'}` : null,
  ].filter((part): part is string => part !== null);
}

/**
 * Save: every changed setting is written, in turn. Once all are, the sheet
 * closes and says what the project reads now; a row that failed keeps the
 * sheet up with its reason.
 */
export async function saveProjectTools(): Promise<void> {
  const settings = state.projectSettings;
  const account = expect();
  if (!settings?.tools || !account || !projectToolsSavable(settings)) return;
  const opening = settings.tools.seq;
  const changes = PROJECT_MAPPING_TOOLS.map(tool => [tool, projectToolChange(settings, tool)] as const)
    .filter(([, change]) => change === 'set' || change === 'remove');
  setProjectTools(settings, { saving: true });
  let saved = true;
  const done: typeof changes = [];
  for (const [tool, change] of changes) {
    const ok = await writeProjectMapping(MAPPINGS[tool], account, change === 'remove');
    saved &&= ok;
    if (ok) done.push([tool, change]);
    if (!toolsAt(account, opening)) return;
  }
  const current = toolsAt(account, opening);
  if (!current) return;
  const reads = readsOf(current);
  // What did save shows above the feed, even when another row failed. Initial
  // replies may still fill unknown fields, but cannot replace these known values.
  if (state.projectReads?.project_id === current.project.project_id) set({ projectReads: {
    ...state.projectReads, ...reads,
    available: current.tools?.items ? projectToolsAvailable(current.tools.items) : state.projectReads.available,
  } });
  if (!saved) {
    setProjectTools(toolsAt(account, opening) ?? current, { saving: false });
    unresolvedChanged();
    return;
  }
  set({ projectSettings: null, toast: savedWords(current.project.name, done, reads) });
  unresolvedChanged();
}

/** What Save did, and only that: "now reads Jira KAN", "no longer reads Confluence", or both. */
function savedWords(name: string, done: readonly (readonly [MappingTool, ToolChange])[], reads: Pick<ProjectReads, 'jira' | 'confluence' | 'granola'>): string {
  const names: Record<MappingTool, string> = { jira: 'Jira', confluence: 'Confluence', granola: 'Granola' };
  const set = done.filter(([, change]) => change === 'set').map(([tool]) => readsWords({ [tool]: reads[tool] })[0]!);
  const removed = done.filter(([, change]) => change === 'remove').map(([tool]) => names[tool]);
  const parts = [set.length > 0 ? `now reads ${set.join(' and ')}` : null, removed.length > 0 ? `no longer reads ${removed.join(' and ')}` : null];
  return `${name} ${parts.filter(Boolean).join(' and ')}`;
}

/** Try again, when your connections could not be read: Tools reads them again. */
export function reloadProjectToolList(): void {
  const settings = state.projectSettings;
  const account = expect();
  if (!settings?.tools || !account || settings.tools.saving) return;
  setProjectTools(settings, { failure: undefined });
  void loadProjectToolList(account, settings.tools.seq);
}

/** Read again: a row whose read or save failed shows what the Authority has now. */
export function reloadProjectTool(tool: MappingTool): void {
  const settings = state.projectSettings;
  const account = expect();
  if (!settings?.tools || !account || settings.tools.saving) return;
  const initial = MAPPINGS[tool].initial(++seq);
  setMapping(settings, tool, initial);
  void readProjectMapping(MAPPINGS[tool], account, settings.project.project_id, initial.seq);
}

/** Connect, in a row of Tools: the row waits on the browser, then lets you pick. Nothing else on the sheet is lost. */
export async function connectProjectTool(tool: ConnectedTool): Promise<void> {
  const settings = state.projectSettings;
  const account = expect();
  const sheet = settings?.tools;
  if (!settings || !sheet || !account || state.concealed || sheet.saving || (sheet.connect && sheet.connect.phase !== 'failed')) return;
  const opening = sheet.seq;
  const mine = ++seq;
  setProjectTools(settings, { connect: { seq: mine, tool, phase: 'starting' }, connected: undefined });
  const waiting = () => toolsAt(account, opening)?.tools?.connect?.seq === mine;
  const done = await runConnect(account, tool, waiting, to => {
    const current = toolsAt(account, opening);
    if (current) setProjectTools(current, { connect: { seq: mine, tool, ...to } });
  });
  const current = toolsAt(account, opening);
  if (!done || !current?.tools || current.tools.connect?.seq !== mine) return;
  if (done === 'cancelled') { setProjectTools(current, { connect: undefined }); return; }
  const items = current.tools.items?.map(item => item.tool_id === tool.tool_id ? { ...item, status: 'linked' as const } : item) ?? null;
  setProjectTools(current, { connect: undefined, connected: tool.tool_id, items });
  void readPicks(account, 'confluence');
  void readPicks(account, 'granola');
}

/** Cancel, in the row: the attempt is cancelled, so a late approval in the browser binds nothing. */
export function cancelProjectConnect(): void {
  const settings = state.projectSettings;
  const connect = settings?.tools?.connect;
  const account = expect();
  if (!settings || !connect) return;
  setProjectTools(settings, { connect: undefined });
  if (account && connect.phase === 'waiting' && connect.attempt) {
    void rpc('tools.cancel', { expect: account, tool_id: connect.tool.tool_id, attempt_id: connect.attempt.attempt_id });
  }
}

export function setProjectJira(key: string): void {
  const settings = state.projectSettings;
  if (settings?.jira?.status === 'ready' && settings.project.role === 'lead') setMapping(settings, 'jira', { ...settings.jira, key: key.toUpperCase() });
}

/** Stop reading: the row's choice is emptied, and Save removes the setting. */
export function clearProjectTool(tool: MappingTool): void {
  const settings = state.projectSettings;
  if (!settings?.tools || settings.tools.saving || settings.project.role !== 'lead') return;
  if (tool === 'jira' && settings.jira?.status === 'ready') setMapping(settings, 'jira', { ...settings.jira, key: '' });
  if (tool !== 'jira') { const setting = settings[tool]; if (setting?.status === 'ready') setMapping(settings, tool, { ...setting, selected: [] }); }
}

/** Spaces or folders the project reads that your own catalog does not show: another lead's, or on a page not read yet. */
export function hiddenPicks(setting: Pick<ProjectContainerSetting<unknown>, 'selected' | 'spaces'>): string[] {
  return setting.selected.filter(id => !setting.spaces.some(space => space.id === id));
}

export function toggleProjectPick(id: string, tool: PickTool): void {
  const settings = state.projectSettings; const setting = settings?.[tool];
  if (!settings || !setting || setting.status !== 'ready' || settings.project.role !== 'lead' ||
      (!setting.spaces.some(space => space.id === id) && !setting.selected.includes(id))) return;
  const selected = setting.selected.includes(id) ? setting.selected.filter(value => value !== id) : [...setting.selected, id];
  setMapping(settings, tool, { ...setting, selected });
}
export async function moreProjectPicks(tool: PickTool): Promise<void> {
  const settings = state.projectSettings; const setting = settings?.[tool]; const account = expect();
  if (!settings || !setting || !account || setting.status !== 'ready' || setting.next === null || setting.loadingMore) return;
  setMapping(settings, tool, { ...setting, loadingMore: true, failure: undefined });
  const result = await rpc(tool === 'granola' ? 'projects.granolaFolders' : 'projects.confluenceSpaces', { expect: account, cursor: setting.next });
  const current = mappingAt(tool, account, setting.seq);
  if (!current) return;
  setMapping(current.settings, tool, result.ok
    ? { ...current.setting, spaces: appendPage(current.setting.spaces, result.value.items, space => space.id), next: result.value.next_cursor, loadingMore: false }
    : { ...current.setting, loadingMore: false, failure: result.failure });
  if (!result.ok) accountLost(result.failure);
}

export function beginProjectRename(): void {
  const settings = state.projectSettings;
  if (!settings || settings.project.role !== 'lead' || projectSettingsBlocked()) return;
  set({ projectSettings: { ...settings, menu: false, confirm: null, rename: settings.project.name } });
}

export function setProjectRename(name: string): void {
  const settings = state.projectSettings;
  if (settings && settings.rename !== null && !projectSettingsBlocked()) set({ projectSettings: { ...settings, rename: name } });
}

export function cancelProjectSettingsAction(): void {
  const settings = state.projectSettings;
  if (settings && !projectSettingsBlocked()) set({ projectSettings: { ...clearProjectMappings(settings), rename: null, confirm: null, menu: false } });
}

export function askProjectSetting(action: 'archive' | 'unarchive' | 'leave'): void {
  const settings = state.projectSettings;
  if (!settings || projectSettingsBlocked() || (action !== 'leave' && settings.project.role !== 'lead')) return;
  set({ projectSettings: { ...settings, menu: false, rename: null, confirm: action } });
}

export function projectRenameValid(name: string, previous: string): boolean {
  const valid = projectName(name);
  return valid !== null && valid !== previous;
}

/** Rename sends the exact visible name; archive and leave begin only after their confirmation. */
export function confirmProjectSetting(): void {
  const settings = state.projectSettings;
  if (!settings || projectSettingsBlocked()) return;
  if (settings.rename !== null) {
    const name = projectName(settings.rename);
    if (name === null || name === settings.project.name) return;
    void sendProjectSetting(settings.project, 'rename', { name });
    return;
  }
  if (!settings.confirm) return;
  const operation = settings.confirm === 'leave' ? 'leave' : 'archive';
  void sendProjectSetting(settings.project, operation, settings.confirm === 'leave' ? {} : { archived: settings.confirm === 'archive' });
}

async function sendProjectSetting(project: ProjectSummary, operation: 'rename' | 'archive' | 'leave', detail: { name?: string; archived?: boolean }, requestId: string = crypto.randomUUID()): Promise<void> {
  const account = expect();
  const settings = state.projectSettings;
  const retrying = settings?.write?.requestId === requestId;
  if (!account || !settings || settings.project.project_id !== project.project_id || (!retrying && projectSettingsBlocked())) return;
  const write = { requestId, operation, ...detail, status: 'sending' as const };
  set({ projectSettings: { ...settings, menu: false, rename: null, confirm: null, write } });
  unresolvedChanged();
  const { project_id } = project;
  const change: ProjectChange = operation === 'rename' ? { kind: 'rename', project_id, name: detail.name! }
    : operation === 'leave' ? { kind: 'leave', project_id } : { kind: detail.archived ? 'archive' : 'unarchive', project_id };
  const result = await rpc('projects.change', { expect: account, request_id: requestId, change });
  const current = state.projectSettings;
  if (current?.write?.requestId !== requestId) return;
  if (!result.ok) {
    const unknown = outcomeUnknown(result.failure, retrying);
    set({ projectSettings: { ...current, write: { ...current.write, status: unknown ? 'unknown' : 'failed', failure: result.failure } } });
    unresolvedChanged();
    accountLost(result.failure);
    return;
  }
  set({ projectSettings: null });
  unresolvedChanged();
  appliedProjectSetting(project, operation, detail);
}

export function retryProjectSetting(): void {
  const settings = state.projectSettings;
  const write = settings?.write;
  if (!settings || !write || write.status !== 'unknown') return;
  void sendProjectSetting(settings.project, write.operation, { name: write.name, archived: write.archived }, write.requestId);
}

export function dismissProjectSetting(): void {
  const settings = state.projectSettings;
  if (settings?.write?.status === 'sending') return;
  if (settings?.write?.status === 'unknown' && !settings.write.dismissConfirm) {
    set({ projectSettings: { ...settings, write: { ...settings.write, dismissConfirm: true } } });
    return;
  }
  set({ projectSettings: null });
  unresolvedChanged();
}

export function keepProjectSetting(): void {
  const settings = state.projectSettings;
  if (settings?.write?.dismissConfirm) set({ projectSettings: { ...settings, write: { ...settings.write, dismissConfirm: false } } });
}

/**
 * The project on screen, as it is now (renamed, archived, your role in it
 * read again): the same page, with its follow-ups still open over it.
 */
function sameProjectRoute(project: ProjectSummary): Partial<State> {
  if (state.route.page !== 'project' || state.route.project.project_id !== project.project_id) return {};
  const was = state.route;
  const route: Route = { page: 'project', project };
  return { route, ...(state.followUps?.route === was ? { followUps: { ...state.followUps, route } } : {}) };
}

function replaceProject(project: ProjectSummary): void {
  const update = (items: ProjectSummary[]) => items.map(item => item.project_id === project.project_id ? project : item);
  set({ projects: { ...state.projects, items: update(state.projects.items) }, archivedProjects: { ...state.archivedProjects, items: update(state.archivedProjects.items) },
    ...sameProjectRoute(project) });
  // Home's copy of every page takes it too, out of sight or not (Only me's tiles find projects there by name).
  if (state.altitude.list !== null) changeAltitudeList(update(state.altitude.list));
  listChanged();
}

function appliedProjectSetting(project: ProjectSummary, operation: 'rename' | 'archive' | 'leave', detail: { name?: string; archived?: boolean }): void {
  if (operation === 'rename') {
    const fresh = { ...project, name: detail.name! };
    replaceProject(fresh);
    set({ toast: `Renamed to ${fresh.name}` });
    // Only me's rows name the projects they are filed in: every row shown takes the new name, then the first page is read again.
    // Rows hold names only, so when another of your projects had the old name, Only me is read again from its first page.
    const list = state.list;
    if (state.route.page === 'only-me' && list?.scope.kind === 'only-me') {
      const shared = [...state.projects.items, ...state.archivedProjects.items].some(item => item.project_id !== project.project_id && item.name === project.name);
      if (shared) { void loadList('first'); return; }
      set({ list: { ...list, items: renamedProject(list.items, project.name, fresh.name) } });
      refreshList({ kind: 'only-me' });
    }
    return;
  }
  if (operation === 'archive') {
    const fresh = { ...project, status: detail.archived ? 'archived' as const : 'active' as const };
    const from = detail.archived ? state.projects : state.archivedProjects;
    const to = detail.archived ? state.archivedProjects : state.projects;
    const without = from.items.filter(item => item.project_id !== project.project_id);
    const moved = [...to.items.filter(item => item.project_id !== project.project_id), fresh];
    set({ ...(detail.archived ? { projects: { ...from, items: without }, archivedProjects: { ...to, items: moved } }
      : { archivedProjects: { ...from, items: without }, projects: { ...to, items: moved } }),
      ...sameProjectRoute(fresh),
      toast: detail.archived ? `Archived ${fresh.name}` : `Restored ${fresh.name}` });
    if (detail.archived) projectLeftHere(project.project_id);
    else if (state.altitude.list !== null) changeAltitudeList([...state.altitude.list, fresh]);
    // Home reads a project restored to your list (and lets go of one archived).
    if (state.route.page === 'home') void loadAltitude(false);
    listChanged();
    return;
  }
  set({ toast: `Left ${project.name}` });
  forgetLeftProject(project.project_id);
}

/** Leaving removes every local target for the project before returning Home, which reads again. */
function forgetLeftProject(projectId: string): void {
  const projects = state.projects.items.filter(project => project.project_id !== projectId);
  const archivedProjects = state.archivedProjects.items.filter(project => project.project_id !== projectId);
  const compose = state.compose;
  let nextCompose = compose;
  // A capture on its way, or kept to resend, was sent as it was: only the Authority's answer changes it.
  // A project choice left with none ticked goes to no project: only you can read it.
  if (compose && !locked(compose) && !compose.kept) {
    const left = (place: Place, projects: ProjectSummary[]) => {
      const picked = projects.filter(project => project.project_id !== projectId);
      return { place: place === 'projects' && picked.length === 0 ? 'none' as const : place, projects: picked };
    };
    nextCompose = { ...compose, context: compose.context?.project_id === projectId ? null : compose.context, ...left(compose.place, compose.projects),
      picking: compose.picking ? left(compose.picking.place, compose.picking.projects) : null };
  }
  readSeq += 1;
  emptyBar();
  // New project working out of sight on another project stays at it; on this one, it ends, saying what may not have gone in.
  const making = state.sheet?.kind === 'new-project' ? state.sheet : null;
  const ownProject = making !== null && (making.project?.project_id === projectId || making.createdId === projectId);
  set({ projects: { ...state.projects, items: projects }, archivedProjects: { ...state.archivedProjects, items: archivedProjects }, compose: nextCompose,
    route: { page: 'home' }, list: null, roster: null, reader: null, ask: null, sources: null, sheet: making && !ownProject ? making : null,
    barScope: { kind: 'global' }, organization: null });
  projectLeftHere(projectId);
  listChanged();
  if (making && ownProject) finishNewProject(making);
  unresolvedChanged();
  void loadHome();
  // Home, where leaving lands, reads again as it does whenever it is shown.
  void loadAltitude();
}

// ---- people ----------------------------------------------------------------------

/** People, when it is up. */
export function findingSheet(current: State = state): PeopleSheet | null {
  return current.sheet?.kind === 'people' ? current.sheet : null;
}

function peopleSheet(mine?: number): PeopleSheet | null {
  const sheet = findingSheet();
  return sheet && (mine === undefined || sheet.seq === mine) ? sheet : null;
}

function setPeople(patch: Partial<Finding> & Partial<Pick<PeopleSheet, 'project' | 'failure'>>, mine?: number): void {
  const sheet = peopleSheet(mine);
  if (sheet) set({ sheet: { ...sheet, ...patch } });
}

/** A lead can change who is in the project, while no other change is unsettled. */
export function canManage(current: State = state): boolean {
  const sheet = findingSheet(current);
  return sheet !== null && sheet.project.role === 'lead' && !changeBlocked(current);
}

/**
 * The stack of members opens People: the project and its members are read
 * again, and for a lead the directory's first people.
 */
export async function openPeople(): Promise<void> {
  const account = expect();
  const route = state.route;
  if (!account || route.page !== 'project' || state.concealed || newProjectInTheWay() || state.sheet) return;
  const mine = ++seq;
  set({ sheet: { kind: 'people', seq: mine, project: route.project, query: '', directory: null, menu: null, confirm: null, added: null } });
  void loadRoster(route.project.project_id);
  const result = await rpc('projects.read', { expect: account, project_id: route.project.project_id });
  if (!peopleSheet(mine)) return;
  if (!result.ok) {
    setPeople({ failure: result.failure }, mine);
    accountLost(result.failure);
    return;
  }
  roleRead(result.value);
  setPeople({ project: result.value, failure: undefined }, mine);
  if (result.value.role === 'lead') void findPeople();
}

/** A project read again. A new role for you in it is a change of access: the bar's text goes. */
function roleRead(project: ProjectSummary): void {
  const known = state.projects.items.find(item => item.project_id === project.project_id);
  const shown = state.route.page === 'project' && state.route.project.project_id === project.project_id ? state.route.project : null;
  if ((known && known.role !== project.role) || (shown && shown.role !== project.role)) emptyBar();
  set({
    projects: { ...state.projects, items: state.projects.items.map(item => item.project_id === project.project_id ? { ...item, role: project.role } : item) },
    ...(shown && shown.role !== project.role ? sameProjectRoute({ ...shown, role: project.role }) : {}),
  });
  listChanged();
}

/** Typing a name finds people once it pauses: in People, in New project, and in an owner picker. */
const SEARCH_PAUSE_MS = 250;
let peopleTimer: ReturnType<typeof setTimeout> | undefined;

export function setPeopleQuery(query: string): void {
  if (!peopleSheet()) return;
  setPeople({ query });
  clearTimeout(peopleTimer);
  peopleTimer = setTimeout(() => void findPeople(), SEARCH_PAUSE_MS);
}

/**
 * The organization's directory, searched by name or paged with More, for New
 * project, or for People when you lead its project. Replies for a search or
 * sheet that has moved on are discarded.
 */
export async function findPeople(more = false): Promise<void> {
  clearTimeout(peopleTimer);
  const account = expect();
  const sheet = newProjectSheet() ?? peopleSheet();
  if (!account || !sheet) return;
  const newProject = sheet.kind === 'new-project';
  if (!newProject && sheet.project.role !== 'lead') return;
  const patch = (value: Partial<Finding>) => {
    if (newProject) setNewProject(value, sheet.seq);
    else setPeople(value, sheet.seq);
  };
  const query = askText(sheet.query);
  // More for a name just changed: its page belongs to the old name, so the new one is found afresh.
  if (more && sheet.directory && sheet.directory.query !== query) return findPeople(false);
  const cursor = more ? sheet.directory?.next : undefined;
  if (more && !cursor) return;
  const mine = ++seq;
  const shown = more ? sheet.directory?.items ?? [] : [];
  // A new search in People ends the last add's Undo.
  patch({ directory: { seq: mine, query, items: shown, next: sheet.directory?.next ?? null, loading: true },
    ...(!newProject && !more ? { added: null } : {}) });
  const result = await rpc('people.directory', { expect: account, ...(query ? { query } : {}), ...(cursor ? { cursor } : {}) });
  const current = newProject ? newProjectSheet(sheet.seq) : peopleSheet(sheet.seq);
  if (!current || current.directory?.seq !== mine) return;
  if (!result.ok) {
    patch({ directory: { seq: mine, query, items: shown, next: null, loading: false, failure: result.failure } });
    accountLost(result.failure);
    return;
  }
  patch({ directory: {
    seq: mine, query, items: appendPage(shown, result.value.items, person => person.membership_id), next: result.value.next_cursor, loading: false,
  } });
}

/** The people found who are not members already: adding one can never change a member's role. */
export function candidates(current: State = state): readonly Member[] {
  const sheet = findingSheet(current);
  if (!sheet?.directory) return [];
  const members = new Set(current.roster?.projectId === sheet.project.project_id ? current.roster.items.map(person => person.membership_id) : []);
  return sheet.directory.items.filter(person => !members.has(person.membership_id));
}

/** Add: at once, and offered back as Undo once the Authority has it. */
export function addPerson(person: Member): void {
  const sheet = peopleSheet();
  if (!sheet || !canManage()) return;
  const roster = state.roster;
  // The whole list was read, and did not have them: this add makes them a member.
  const created = roster?.projectId === sheet.project.project_id && roster.next === null && roster.items.length > 0 && !roster.loading;
  setPeople({ added: null, menu: null });
  void sendChange({ kind: 'member-add', project_id: sheet.project.project_id, membership_id: person.membership_id },
    { project: sheet.project, origin: 'people', person, created });
}

/**
 * Undo removes only the person that add added. With the member list not read
 * to the end they may have been a member before, so it is asked first.
 */
export function undoAdd(): void {
  const sheet = peopleSheet();
  const added = sheet?.added;
  if (!sheet || !added || !canManage()) return;
  if (!added.created) { setPeople({ confirm: { action: 'remove', person: added.person }, menu: null }); return; }
  setPeople({ added: null });
  void sendChange({ kind: 'member-remove', project_id: sheet.project.project_id, membership_id: added.person.membership_id },
    { project: sheet.project, origin: 'people', person: added.person });
}

/** A member's ⋯. */
export function toggleMemberMenu(membershipId: string): void {
  const sheet = peopleSheet();
  if (sheet) setPeople({ menu: sheet.menu === membershipId ? null : membershipId });
}

/** Make lead, Make member or Remove from project: asked first. */
export function askMemberChange(action: 'lead' | 'member' | 'remove', person: Member): void {
  if (peopleSheet() && canManage()) setPeople({ confirm: { action, person }, menu: null });
}

export function cancelMemberChange(): void { setPeople({ confirm: null }); }

/** The person confirmed it: the change goes, for the project People shows. */
export function confirmMemberChange(): void {
  const sheet = peopleSheet();
  const confirm = sheet?.confirm;
  if (!sheet || !confirm || !canManage()) return;
  const { person } = confirm;
  const project_id = sheet.project.project_id;
  setPeople({ confirm: null, added: null });
  void sendChange(confirm.action === 'remove'
    ? { kind: 'member-remove', project_id, membership_id: person.membership_id }
    : { kind: 'member-set', project_id, membership_id: person.membership_id, role: confirm.action },
  { project: sheet.project, origin: 'people', person });
}

// ---- new project -----------------------------------------------------------------

/** Said when New project closes after Create with files that may not have been saved, people who may not have been added, or both. */
const UNSAVED_FILES = 'Some files may not have been saved.';
const UNADDED_PEOPLE = 'Some people may not have been added.';
const UNFINISHED = 'Some people and files may not have been added.';
/** The toasts that warn, shown with the warning mark. */
export const WARNINGS: ReadonlySet<string> = new Set([UNSAVED_FILES, UNADDED_PEOPLE, UNFINISHED]);

/** New project's people and files, numbered in one sequence. */
let rowIds = 0;

function newProjectSheet(mine?: number): NewProjectSheet | null {
  const sheet = state.sheet;
  return sheet?.kind === 'new-project' && (mine === undefined || sheet.seq === mine) ? sheet : null;
}

function setNewProject(patch: Partial<NewProjectSheet>, mine?: number): void {
  const sheet = newProjectSheet(mine);
  if (!sheet) return;
  set({ sheet: { ...sheet, ...patch } });
  unresolvedChanged();
}

/** Something in New project is on its way: the create, the read of what it made, an add, or a file. */
export function newProjectBusy(sheet: NewProjectSheet): boolean {
  return sheet.create.status === 'sending' || sheet.opening || memberChangeSending() || sheet.picks.some(pick => pick.status === 'adding') ||
    sheet.files.some(file => file.status === 'saving' || file.status === 'checking');
}

/** A project's name as the API takes it: one line, trimmed, NFC, of any length (the request bound carries it). */
export function projectName(text: string): string | null {
  const name = text.normalize('NFC').trim();
  return name === '' || /[\u0000-\u001f\u007f-\u009f\uD800-\uDFFF]/u.test(name) ? null : name;
}

/**
 * The sidebar's New project, and Home's when there are no projects. The
 * organization's first people show at once. One still at work after Create
 * comes back as it is.
 */
export function openNewProject(): void {
  if (!expect() || state.concealed || (state.compose && !state.compose.hidden)) return;
  const working = newProjectSheet();
  if (working?.hidden) { setNewProject({ hidden: false }, working.seq); return; }
  if (state.sheet) return;
  set({
    toast: null,
    sheet: {
      kind: 'new-project', seq: ++seq, hidden: false, name: '', create: { requestId: crypto.randomUUID(), name: '', status: 'editing' }, confirmClose: false,
      project: null, createdId: null, opening: false, picks: [], files: [], skip: null, query: '', directory: null,
    },
  });
  void findPeople();
}

/** Typing the name. A different name is a different request; while a create is on its way or unknown it cannot change. */
export function setNewProjectName(name: string): void {
  const sheet = newProjectSheet();
  if (!sheet || sheet.project || sheet.createdId || sheet.create.status === 'sending' || sheet.create.status === 'unknown') return;
  setNewProject({ name, notice: undefined, create: { requestId: crypto.randomUUID(), name: '', status: 'editing' } });
}

/**
 * Create, or Try again on one whose outcome is unknown: the same request,
 * with the same name. Only the Authority's receipt says it was made; then
 * the project is read, and the people and files picked go into it. Made but
 * not read, the button reads it again (Open): it never creates twice.
 */
export async function createProject(): Promise<void> {
  const account = expect();
  const sheet = newProjectSheet();
  if (!account || !sheet || sheet.project) return;
  if (sheet.createdId) { await openCreated(); return; }
  const { create } = sheet;
  if (create.status === 'sending' || create.status === 'created') return;
  const retrying = create.status === 'unknown';
  const name = retrying ? create.name : projectName(sheet.name);
  if (!name) return;
  const mine = sheet.seq;
  setNewProject({ create: { ...create, name, status: 'sending', failure: undefined }, confirmClose: false, notice: undefined }, mine);
  const result = await rpc('projects.create', { expect: account, request_id: create.requestId, name });
  const current = newProjectSheet(mine);
  if (!current) return;
  if (!result.ok) {
    const unknown = outcomeUnknown(result.failure, retrying);
    setNewProject({ create: { ...current.create, status: unknown ? 'unknown' : 'failed', failure: result.failure } }, mine);
    accountLost(result.failure);
    return;
  }
  // Made here: being in it is never news.
  freshness.createdHere(result.value.project_id);
  setNewProject({ create: { ...current.create, status: 'created' }, createdId: result.value.project_id }, mine);
  await openCreated();
}

/**
 * The project Create made, read: it joins your projects and opens, the sheet
 * steps aside, and the people and files picked go into it.
 */
async function openCreated(): Promise<void> {
  const account = expect();
  const sheet = newProjectSheet();
  if (!account || !sheet?.createdId || sheet.project || sheet.opening) return;
  const mine = sheet.seq;
  setNewProject({ opening: true, openFailure: undefined }, mine);
  const result = await rpc('projects.read', { expect: account, project_id: sheet.createdId });
  if (!newProjectSheet(mine)) return;
  if (!result.ok) {
    setNewProject({ opening: false, openFailure: result.failure }, mine);
    accountLost(result.failure);
    return;
  }
  const project = result.value;
  if (!state.projects.items.some(item => item.project_id === project.project_id)) {
    set({ projects: { ...state.projects, items: [project, ...state.projects.items] } });
    listChanged();
  }
  const list = state.altitude.list;
  // Home's copy of every page has it too, as a restore does.
  if (list !== null && !list.some(item => item.project_id === project.project_id)) changeAltitudeList([project, ...list]);
  setNewProject({ opening: false, project, notice: undefined, hidden: true }, mine);
  void openProject(project);
  pumpNewProject();
}

/**
 * Once the project exists, New project works down its list one request at a
 * time: each person, then each file. One whose outcome is unknown holds back
 * the rest until it is settled. When nothing more can start, the sheet comes
 * back for what needs you, or closes.
 */
function pumpNewProject(): void {
  const sheet = newProjectSheet();
  if (!sheet?.project) return;
  if (sheet.picks.some(pick => pick.status === 'adding') || sheet.files.some(file => file.status === 'saving' || file.status === 'checking')) return;
  const held = sheet.picks.some(pick => pick.status === 'unknown');
  const person = held ? undefined : sheet.picks.find(pick => pick.status === 'waiting');
  if (person) { void addPick(sheet.seq, person.id, false); return; }
  const file = held || sheet.files.some(entry => entry.status === 'unknown') ? undefined : sheet.files.find(entry => entry.status === 'waiting');
  if (file) { void saveFile(sheet.seq, file.id, false); return; }
  settleNewProject(sheet);
}

/** Once its project is open, New project can step aside while it works, and come back. */
export function newProjectSteppable(sheet: NewProjectSheet): boolean {
  return sheet.project !== null;
}

/**
 * New project works out of sight: a sheet that would open over it would take
 * its place, so New project comes back instead, showing what it is doing.
 */
function newProjectInTheWay(): boolean {
  const sheet = newProjectSheet();
  if (!sheet?.hidden) return false;
  setNewProject({ hidden: false }, sheet.seq);
  return true;
}

/**
 * Nothing more can start. A person or file that may have arrived, or a file
 * Try again can resend, brings the sheet back; otherwise it closes and the
 * toast says how it went. A question already up is left to be answered.
 */
function settleNewProject(sheet: NewProjectSheet): void {
  const refused = sheet.picks.some(pick => pick.status === 'failed') || sheet.files.some(file => file.status === 'failed' && file.handle !== undefined);
  if (newProjectUnsettled(sheet) || refused) {
    if (sheet.hidden) setNewProject({ hidden: false }, sheet.seq);
    return;
  }
  if (sheet.skip !== null || sheet.confirmClose) return;
  finishNewProject(sheet, true);
}

/** Said when New project closes by itself with everyone added and every file saved; nothing when there was nothing to add. */
function readyWords(name: string, people: number, files: number): string | null {
  const parts = [
    people > 0 ? `${people} ${people === 1 ? 'person' : 'people'}` : null,
    files > 0 ? `${files} ${files === 1 ? 'file' : 'files'}` : null,
  ].filter(Boolean);
  return parts.length > 0 ? `${name} is ready · ${parts.join(', ')}` : null;
}

/** While New project works out of sight: what it is doing, and how far it got. */
export function newProjectProgress(sheet: NewProjectSheet): { words: string; done: number; total: number } | null {
  if (!sheet.hidden || !sheet.project) return null;
  const files = sheet.files.filter(file => file.handle);
  const total = sheet.picks.length + files.length;
  const done = sheet.picks.filter(pick => pick.status === 'added').length + files.filter(file => file.status === 'saved').length;
  const doing = [
    sheet.picks.length > 0 ? `adding ${sheet.picks.length} ${sheet.picks.length === 1 ? 'person' : 'people'}` : null,
    files.length > 0 ? `saving ${files.length} ${files.length === 1 ? 'file' : 'files'}` : null,
  ].filter(Boolean).join(', ');
  return { words: doing ? `${sheet.project.name} created · ${doing}` : `${sheet.project.name} created`, done, total };
}

/** The create, an add, or a file may have arrived and nothing says yet whether it did. */
export function newProjectUnsettled(sheet: NewProjectSheet): boolean {
  return (!sheet.project && !sheet.createdId && sheet.create.status === 'unknown') || sheet.picks.some(pick => pick.status === 'unknown') ||
    sheet.files.some(file => file.status === 'unknown');
}

/**
 * Close, Cancel or Done. A create, an add or a file whose outcome is unknown
 * is asked about once, as closing gives up its Try again; nothing on its way
 * is cut off.
 */
function closeNewProject(): void {
  const sheet = newProjectSheet();
  if (!sheet) return;
  // Still working: it steps aside again, and the toast keeps saying how far it got.
  if (newProjectBusy(sheet)) { if (newProjectSteppable(sheet)) setNewProject({ hidden: true }, sheet.seq); return; }
  if (newProjectUnsettled(sheet) && !sheet.confirmClose) {
    setNewProject({ confirmClose: true });
    return;
  }
  finishNewProject(sheet);
}

/** Keep it: back to what may have arrived. */
export function keepNewProject(): void {
  if (newProjectSheet()) setNewProject({ confirmClose: false });
}

/**
 * New project goes. Copies kept to resend a file go too, as nothing can
 * resend them now. Once the project was made, the toast says if some people
 * were not added to it or some files not saved into it, or may not have been;
 * when it closed by itself, it says what went in. Before Create nothing was
 * sent, so nothing is said.
 */
function finishNewProject(sheet: NewProjectSheet, settled = false): void {
  for (const file of sheet.files) if (file.kept) releaseCopy(file.requestId);
  const made = sheet.createdId !== null;
  const people = made && sheet.picks.some(pick => pick.status !== 'added');
  const files = made && sheet.files.some(file => file.status !== 'saved');
  const toast = people && files ? UNFINISHED : people ? UNADDED_PEOPLE : files ? UNSAVED_FILES
    : settled && sheet.project ? readyWords(sheet.project.name, sheet.picks.length, sheet.files.length) : null;
  set({ sheet: null, ...(toast ? { toast } : {}) });
  unresolvedChanged();
  if (!sheet.project) return;
  refreshList({ kind: 'project', project_id: sheet.project.project_id });
  // Someone added after the project opened shows in its title bar too.
  if (state.roster?.projectId === sheet.project.project_id) void loadRoster(sheet.project.project_id);
}

function releaseCopy(requestId: string, account: Expect | null = expect()): void {
  if (account) void rpc('documents.abandon', { expect: account, request_id: requestId });
}

// People, picked on the page from the organization's directory.

/** Typing a name finds the organization's people once it pauses. */
export function setPickQuery(query: string): void {
  if (!newProjectSheet()) return;
  setNewProject({ query });
  clearTimeout(peopleTimer);
  peopleTimer = setTimeout(() => void findPeople(), SEARCH_PAUSE_MS);
}

/** The people found who can be picked: not you, who lead it, and not picked already. */
export function pickable(current: State = state): readonly Member[] {
  const sheet = current.sheet;
  if (sheet?.kind !== 'new-project' || !sheet.directory) return [];
  const me = current.status?.account?.membership_id;
  const picked = new Set(sheet.picks.map(pick => pick.person.membership_id));
  return sheet.directory.items.filter(person => person.membership_id !== me && !picked.has(person.membership_id));
}

/** Add: listed at once. Before the project exists nothing is sent; after, they are added in turn. */
export function pickPerson(person: Member): void {
  const sheet = newProjectSheet();
  if (!sheet || !pickable().some(entry => entry.membership_id === person.membership_id)) return;
  const pick: ProjectPick = {
    id: ++rowIds, person: { membership_id: person.membership_id, display_name: person.display_name }, requestId: crypto.randomUUID(), status: 'waiting',
  };
  setNewProject({ picks: [...sheet.picks, pick] });
  pumpNewProject();
}

/** ×: a person or a file never sent leaves the list. */
export function removeRow(id: number): void {
  const sheet = newProjectSheet();
  if (!sheet) return;
  setNewProject({
    picks: sheet.picks.filter(pick => pick.id !== id || pick.status !== 'waiting'),
    files: sheet.files.filter(file => file.id !== id || !unsent(file)),
  });
}

/** A file nothing was sent for: waiting its turn, or one main refused. */
export function unsent(file: ProjectFile): boolean {
  return file.status === 'waiting' || (file.status === 'failed' && !file.handle);
}

/** A person moves on (Try again, Skip, or the add): a close question asked before it no longer stands. */
function patchPick(mine: number, id: number, patch: Partial<ProjectPick>): void {
  const sheet = newProjectSheet(mine);
  if (sheet) setNewProject({ picks: sheet.picks.map(pick => pick.id === id ? { ...pick, ...patch } : pick), confirmClose: false }, mine);
}

/** Adds a person picked to the new project, or resends the same request (Try again). Only the receipt says they were added. */
async function addPick(mine: number, id: number, retrying: boolean): Promise<void> {
  const account = expect();
  const sheet = newProjectSheet(mine);
  const pick = sheet?.picks.find(entry => entry.id === id);
  if (!account || !sheet?.project || !pick) return;
  patchPick(mine, id, { status: 'adding', failure: undefined });
  const result = await rpc('projects.change', {
    expect: account, request_id: pick.requestId,
    change: { kind: 'member-add', project_id: sheet.project.project_id, membership_id: pick.person.membership_id },
  });
  if (!newProjectSheet(mine)?.picks.some(entry => entry.id === id)) return;
  if (!result.ok) {
    const unknown = outcomeUnknown(result.failure, retrying);
    patchPick(mine, id, { status: unknown ? 'unknown' : 'failed', failure: result.failure });
    accountLost(result.failure);
    // Refused, the rest carry on; unknown, they wait, and the project opens meanwhile.
    pumpNewProject();
    return;
  }
  patchPick(mine, id, { status: 'added' });
  pumpNewProject();
}

/** Try again: the same add, under the same request id. */
export function retryPick(id: number): void {
  const sheet = newProjectSheet();
  const pick = sheet?.picks.find(entry => entry.id === id);
  if (!sheet || pick?.status !== 'unknown' || newProjectBusy(sheet)) return;
  void addPick(sheet.seq, id, true);
}

// Files, added on the page and saved into the project once it exists.

/** Add files…: main's dialog, several at once. */
export async function chooseFiles(): Promise<void> {
  const sheet = newProjectSheet();
  if (!sheet) return;
  const result = await rpc('dialog.openDocuments', {});
  if (!newProjectSheet(sheet.seq)) return;
  if (!result.ok) { setNewProject({ notice: message(result.failure) }, sheet.seq); return; }
  const refused: Failure = { code: 'unsupported_file', retryable: false };
  addFiles(sheet.seq, [...result.value.files.map(handle => ({ name: handle.name, handle })), ...result.value.refused.map(name => ({ name, failure: refused }))]);
}

/** Files dropped on New project: each is handed to main on its own, which answers with a handle. */
export async function dropFiles(files: readonly File[]): Promise<void> {
  const sheet = newProjectSheet();
  if (!sheet || files.length === 0) return;
  const chosen: { name: string; handle?: FileHandle; failure?: Failure }[] = [];
  for (const file of files) {
    const result = await dropFile(file);
    chosen.push(result.ok ? { name: result.value.name, handle: result.value } : { name: file.name, failure: result.failure });
  }
  addFiles(sheet.seq, chosen);
}

/** Files join the list, and save in turn once the project exists; one main refused says why. */
function addFiles(mine: number, chosen: readonly { name: string; handle?: FileHandle; failure?: Failure }[]): void {
  const sheet = newProjectSheet(mine);
  if (!sheet || chosen.length === 0) return;
  const added: ProjectFile[] = chosen.map(file => ({
    id: ++rowIds, name: file.name, requestId: crypto.randomUUID(), kept: false,
    ...(file.handle ? { handle: file.handle, status: 'waiting' as const } : { status: 'failed' as const, failure: file.failure }),
  }));
  setNewProject({ files: [...sheet.files, ...added], notice: undefined }, mine);
  pumpNewProject();
}

/** A file moves on (Check status, Try again, or its save): a close question asked before it no longer stands. */
function patchFile(mine: number, id: number, patch: Partial<ProjectFile>): void {
  const sheet = newProjectSheet(mine);
  if (sheet) setNewProject({ files: sheet.files.map(file => file.id === id ? { ...file, ...patch } : file), confirmClose: false }, mine);
}

/**
 * Uploads a document, or with no upload resends the original the client kept
 * of it under the same request (Try again), not whatever its path holds now.
 */
function sendDocument(account: Expect, request_id: string, audience: Audience,
  upload: { file: FileHandle; title: string; project_ids: readonly string[] } | null): Promise<Result<Receipt>> {
  return upload
    ? rpc('documents.upload', { expect: account, request_id, file_handle: upload.file.handle, title: upload.title, audience, project_ids: upload.project_ids })
    : rpc('documents.retry', { expect: account, request_id, audience });
}

/** Saves a file for the project's members, or resends the copy the client kept of one (Try again). */
async function saveFile(mine: number, id: number, retrying: boolean): Promise<void> {
  const account = expect();
  const sheet = newProjectSheet(mine);
  const file = sheet?.files.find(entry => entry.id === id);
  if (!account || !sheet?.project || !file || (!retrying && !file.handle)) return;
  const project_id = sheet.project.project_id;
  const audience: Audience = { kind: 'project', project_id };
  patchFile(mine, id, { status: 'saving', failure: undefined });
  const result = await sendDocument(account, file.requestId, audience, retrying ? null : { file: file.handle!, title: file.name, project_ids: [project_id] });
  const current = newProjectSheet(mine)?.files.find(entry => entry.id === id);
  if (!current) return;
  if (!result.ok) {
    const unknown = outcomeUnknown(result.failure, retrying);
    patchFile(mine, id, { status: unknown ? 'unknown' : 'failed', failure: result.failure, kept: current.kept || unknown });
    accountLost(result.failure);
    // Refused, the rest carry on; unknown, they wait, and the project opens meanwhile.
    pumpNewProject();
    return;
  }
  patchFile(mine, id, { status: 'saved', kept: false, ...(result.value.extraction ? { extraction: result.value.extraction } : {}) });
  // The project on screen shows each file as it lands.
  refreshList({ kind: 'project', project_id });
  pumpNewProject();
}

/** Try again: the same request, from the copy the client kept. */
export function retryFile(id: number): void {
  const sheet = newProjectSheet();
  const file = sheet?.files.find(entry => entry.id === id);
  if (!sheet || !file?.kept || (file.status !== 'unknown' && file.status !== 'failed') || newProjectBusy(sheet)) return;
  void saveFile(sheet.seq, id, true);
}

/** Check status: saved carries on with the rest; never arrived can be sent again. */
export async function checkFile(id: number): Promise<void> {
  const account = expect();
  const sheet = newProjectSheet();
  const file = sheet?.files.find(entry => entry.id === id);
  if (!account || !sheet || file?.status !== 'unknown') return;
  const mine = sheet.seq;
  patchFile(mine, id, { status: 'checking' });
  const result = await rpc('writes.status', { expect: account, request_id: file.requestId, kind: 'document' });
  if (!newProjectSheet(mine)?.files.some(entry => entry.id === id)) return;
  if (result.ok && result.value.state === 'saved') {
    patchFile(mine, id, { status: 'saved', kept: false, failure: undefined, ...(result.value.extraction ? { extraction: result.value.extraction } : {}) });
    pumpNewProject();
    return;
  }
  if (result.ok && result.value.state === 'not_saved') {
    // It never arrived: Try again resends it, and the rest carry on meanwhile.
    patchFile(mine, id, { status: 'failed', failure: { code: 'not_saved', retryable: true } });
    pumpNewProject();
    return;
  }
  patchFile(mine, id, { status: 'unknown' });
  if (!result.ok) accountLost(result.failure);
}

/** Skip…: asked first, since the person may have been added or the file saved. */
export function askSkip(id: number): void {
  const sheet = newProjectSheet();
  if (sheet?.picks.some(pick => pick.id === id && pick.status === 'unknown') || sheet?.files.some(file => file.id === id && file.status === 'unknown')) {
    setNewProject({ skip: id });
  }
}

export function cancelSkip(): void { setNewProject({ skip: null }); }

/** Skip: the person or file is left as it is (a file's kept copy goes), and the rest carry on. */
export function confirmSkip(): void {
  const sheet = newProjectSheet();
  const pick = sheet?.picks.find(entry => entry.id === sheet.skip && entry.status === 'unknown');
  const file = sheet?.files.find(entry => entry.id === sheet.skip && entry.status === 'unknown');
  if (!sheet || (!pick && !file)) { cancelSkip(); return; }
  if (file?.kept) releaseCopy(file.requestId);
  setNewProject({
    skip: null, confirmClose: false,
    picks: sheet.picks.map(entry => entry === pick ? { ...entry, status: 'skipped' as const } : entry),
    files: sheet.files.map(entry => entry === file ? { ...entry, status: 'skipped' as const, kept: false } : entry),
  });
  pumpNewProject();
}

/** Files can be dropped on New project, one or more, while it is up. */
export function canDropFiles(event: DragEvent): boolean {
  const items = event.dataTransfer?.items;
  return state.status?.signed_in === true && sheetShown()?.kind === 'new-project' && items !== undefined && items.length > 0 &&
    [...items].every(item => item.kind === 'file');
}

// ---- people & invites (owners) ---------------------------------------------------

/**
 * What an unknown change may have done, and that only reading the list again
 * settles it. There is no request id to resend it under.
 */
const MAY_HAVE: Record<'invite' | 'reissue' | 'revoke', string> = {
  invite: 'The invitation may already have been issued. Refresh before trying again.',
  reissue: 'A new invitation may already have been issued, and the previous one stopped working. Refresh before trying again.',
  revoke: 'Access may already have been revoked. Refresh before trying again.',
};
const ENTER_BOTH = 'Enter the employee’s name and email address.';

function organization(mine?: number): OrganizationState | null {
  const page = state.organization;
  return page && state.route.page === 'organization' && (mine === undefined || page.seq === mine) ? page : null;
}

function setOrganization(patch: Partial<OrganizationState>, mine?: number): void {
  const page = organization(mine);
  if (page) set({ organization: { ...page, ...patch } });
}

/**
 * The sidebar's People & invites: owners only. The page moves, the bar
 * asks all context. The tray's comes while another app may be in front.
 */
export function openOrganization(fromTray = false): void {
  if (state.status?.account?.role !== 'owner' || (state.concealed && !fromTray)) return;
  readSeq += 1;
  // A change sent on an earlier visit may still be on its way: this visit waits for it too.
  const sending = state.employeeWrite;
  set({
    route: { page: 'organization' }, list: null, roster: null, reader: null, ask: null, sources: null, toast: null, barScope: { kind: 'global' },
    organization: {
      seq: ++seq, loading: false, items: null, name: '', email: '', menu: null, confirm: null,
      write: sending ? { action: sending.action, status: 'sending' } : null, notice: null, saved: null,
    },
  });
  freshness.navigated();
  void loadEmployees();
}

/**
 * Organization ▸ People & invites… in the tray. A sheet or Capture that is up
 * stays, as does People & invites already open: the window only comes forward.
 */
export function trayOrganization(): void {
  if ((state.compose && !state.compose.hidden) || state.route.page === 'organization' || newProjectInTheWay() || state.sheet) return;
  openOrganization(true);
}

/** Employee list reads, and employee changes, each counted as they start. */
let employeeReads = 0;
let employeeChanges = 0;

/**
 * The list, read (again): Refresh, coming back to ECHO, and after each change.
 * It settles an unknown change, unless a change began after it was sent: then
 * what it read may predate that change, so it is dropped.
 */
export async function loadEmployees(): Promise<void> {
  const account = expect();
  const page = organization();
  if (!account || !page || state.employeeWrite) return;
  const mine = page.seq;
  const read = ++employeeReads;
  const changes = employeeChanges;
  setOrganization({ loading: true, failure: undefined }, mine);
  const result = await rpc('employees.list', { expect: account });
  // A newer read is on its way, and says what the list is.
  if (read !== employeeReads) return;
  const current = organization(mine);
  if (!current) return;
  if (changes !== employeeChanges) { setOrganization({ loading: false }, mine); return; }
  if (!result.ok) {
    // A list that could not be read is never left showing.
    setOrganization({ loading: false, items: null, failure: result.failure }, mine);
    accountLost(result.failure);
    return;
  }
  const { items } = result.value;
  const settled = current.write?.status === 'unknown';
  // An invitation just saved is offered back only while it still waits to be used.
  const saved = current.saved;
  const waiting = saved !== null && items.some(employee => employee.email === saved.email && employee.membership === 'active' &&
    employee.invitation === 'pending');
  setOrganization({ loading: false, items, write: null, ...(settled ? { notice: null } : {}), ...(waiting ? {} : { saved: null }) }, mine);
}

export function setOrganizationField(field: 'name' | 'email', value: string): void {
  const page = organization();
  if (!page) return;
  // Why the list is not shown stays until the list is read again.
  setOrganization({ ...(field === 'name' ? { name: value } : { email: value }), notice: page.items === null ? page.notice : null });
}

/** The employees the typed name or email narrow the list to: search, then Invite. */
export function shownEmployees(page: OrganizationState): readonly Employee[] {
  const name = page.name.trim().toLowerCase();
  const email = page.email.trim().toLowerCase();
  return (page.items ?? []).filter(employee => (name === '' || employee.display_name.toLowerCase().includes(name)) &&
    (email === '' || employee.email.includes(email)));
}

/** A new employee's email as the Authority takes it. */
function invitationEmail(value: string): string | null {
  const email = value.trim().toLowerCase();
  const [local, domain, ...rest] = email.split('@');
  return email.length >= 3 && email.length <= 254 && rest.length === 0 && local !== undefined && domain !== undefined &&
    local.length <= 64 && domain.length <= 253 && domain.split('.').every(label => label.length <= 63) &&
    /^[a-z0-9](?:[a-z0-9_+%-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9_+%-]*[a-z0-9])?)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/.test(email)
    ? email : null;
}

/** Someone already here under that email: what to do instead. */
function alreadyHere(email: string, page: OrganizationState): string | null {
  const existing = page.items?.find(employee => employee.membership === 'active' && employee.email === email);
  if (!existing) return null;
  if (existing.invitation === 'pending' || existing.invitation === 'expired') return 'This employee already has an invitation. Reissue it from their ⋯ menu.';
  return 'This employee is already a member. Ask them to sign in.';
}

/**
 * Invite employee…: main asks where, makes a private folder there, and the
 * client saves the invitation in it. The page never holds the path.
 */
export async function inviteEmployee(): Promise<void> {
  const page = organization();
  if (!page || !page.items || page.write) return;
  const name = page.name.normalize('NFC').trim();
  const email = invitationEmail(page.email);
  if (name === '' || /[\u0000-\u001f\u007f]/.test(name) || !email) { setOrganization({ notice: ENTER_BOTH }); return; }
  const conflict = alreadyHere(email, page);
  if (conflict) { setOrganization({ notice: conflict }); return; }
  const chosen = await rpc('dialog.saveInvitation', { name });
  if (!organization(page.seq)) return;
  if (!chosen.ok) { setOrganization({ notice: message(chosen.failure) }, page.seq); return; }
  if (!chosen.value) return;
  await employeeChange('invite', email, chosen.value.handle, name);
}

/** Reissue invitation…: a new one, saved the same way; the previous one stops working. */
export async function reissueInvitation(employee: Employee): Promise<void> {
  const page = organization();
  if (!page || page.write) return;
  setOrganization({ menu: null });
  const chosen = await rpc('dialog.saveInvitation', { name: employee.display_name, reissue: true });
  if (!organization(page.seq)) return;
  if (!chosen.ok) { setOrganization({ notice: message(chosen.failure) }, page.seq); return; }
  if (!chosen.value) return;
  await employeeChange('reissue', employee.email, chosen.value.handle, employee.display_name);
}

/** Revoke access…: asked first, since it cannot be undone. */
export function askRevoke(employee: Employee): void {
  if (organization()?.write) return;
  setOrganization({ confirm: employee, menu: null });
}

export function cancelRevoke(): void { setOrganization({ confirm: null }); }

export function confirmRevoke(): void {
  const employee = organization()?.confirm;
  if (!employee) return;
  setOrganization({ confirm: null });
  void employeeChange('revoke', employee.email);
}

/** Undo, after an invite: revokes only the employee that invite added, at once. */
export function undoInvite(): void {
  const saved = organization()?.saved;
  if (saved?.action === 'invite') void employeeChange('revoke', saved.email);
}

/**
 * An invite, a reissue or a revoke. Only the list, read again, says what an
 * unknown one did. Its outcome shows on People & invites as it is then, even
 * if the page was left and opened again meanwhile.
 */
async function employeeChange(action: 'invite' | 'reissue' | 'revoke', email: string, handle?: string, name?: string): Promise<void> {
  const account = expect();
  const page = organization();
  if (!account || !page || page.write || state.employeeWrite) return;
  const id = ++employeeChanges;
  // Only the last change is offered back: any other ends its Undo.
  const undoing = action === 'revoke' && page.saved?.action === 'invite' && page.saved.email === email;
  set({
    employeeWrite: { id, action },
    organization: { ...page, write: { action, status: 'sending' }, notice: null, confirm: null, menu: null, saved: null },
  });
  const result = action === 'invite'
    ? await rpc('employees.invite', { expect: account, name: name!, email, invitation_handle: handle! })
    : action === 'reissue'
      ? await rpc('employees.reissue', { expect: account, email, invitation_handle: handle! })
      : await rpc('employees.revoke', { expect: account, email });
  // Another account since: what the change did was the last account's.
  if (getState().employeeWrite?.id !== id) return;
  const current = organization();
  const done = (patch: Partial<OrganizationState>) => set({ employeeWrite: null, ...(current ? { organization: { ...current, ...patch } } : {}) });
  if (!result.ok) {
    const unknown = result.failure.mutation_outcome === 'unknown';
    // An unknown change, or an invitation made whose file could not be saved: the list shown may be wrong now.
    const stale = unknown || result.failure.code === 'invitation_save_failed';
    done({
      write: unknown ? { action, status: 'unknown' } : null, notice: unknown ? MAY_HAVE[action] : message(result.failure),
      ...(stale ? { items: null } : {}),
    });
    accountLost(result.failure);
    return;
  }
  if (action === 'revoke') {
    // Undo says nothing more: the list shows it.
    done({ write: null, notice: undoing ? null : 'Access revoked.' });
  } else {
    const expires = (result.value as { expires_at: string }).expires_at;
    done({
      write: null, notice: null, saved: { handle: handle!, action, name: name ?? email, email, expires_at: expires },
      ...(action === 'invite' ? { name: '', email: '' } : {}),
    });
  }
  await loadEmployees();
}

/** Show invitation in Finder: main shows the file it saved; the page never learns where. */
export function showInvitation(): void {
  const saved = organization()?.saved;
  if (saved) void rpc('invitation.show', { invitation_handle: saved.handle });
}

export function toggleEmployeeMenu(email: string): void {
  const page = organization();
  if (page) setOrganization({ menu: page.menu === email ? null : email });
}

// ---- ask ---------------------------------------------------------------------

/** Switch the composer, transcript and sources to Home while keeping the underlying page. */
export function widenScope(): void {
  if (state.timeline.loading) return;
  // The person's own move: a jump or a pick still waiting gives way to it (navSeq), rather than narrow the bar back.
  navSeq += 1;
  if (state.barScope.kind === 'global') return;
  const scope = { kind: 'global' } as const;
  if (!state.ask) { set({ barScope: scope }); return; }
  stopAsk();
  set({ barScope: scope, ask: scopeAsk(entriesInScope(scope)) });
  startSources();
  void checkTimeline();
}

/** Typed words a question will not be asked with after all, back in the bar, unless the person has typed there since. */
function wordsBack(question: string): void {
  if (state.barText.trim() === '') set({ barText: question });
}

/** What a project's turns are called: the project by its name, as the sidebar has it. */
export function scopeName(scope: ProjectScope, current: State = state): string {
  const route = current.route;
  if (route.page === 'project' && route.project.project_id === scope.project_id) return route.project.name;
  return [...current.projects.items, ...current.archivedProjects.items].find(project => project.project_id === scope.project_id)?.name ?? 'Project';
}

// ---- the timeline (ADR-0047) -------------------------------------------------------

/** Which read of the timeline is the latest: a reply for an earlier one, or another account's, is dropped. */
let timelineSeq = 0;
/** A later read or sign-out invalidates outstanding citation checks. */
let checkSeq = 0;
const checking = new Map<string, Promise<unknown>>();
const scopeCheckedAt = new Map<string, number>();
let checksExpire: ReturnType<typeof setTimeout> | null = null;


/** A turn of the timeline, by its id. */
export function turnOf(id: string | null | undefined, current: State = state): TimelineTurn | undefined {
  return id == null ? undefined : current.timeline.turns.find(turn => turn.id === id);
}

/** What a check said of a turn's sources in the last five minutes, if one did: an older one is as none (C5). */
function freshChecksOf(turn: TimelineTurn, current: State = state): TurnChecks | undefined {
  return freshStates(current.timeline.checks[turn.id], Date.now());
}

/**
 * Keep a timeline change and its pane selection together. Source groups can
 * move when a check hides or restores a source; the selected group's original
 * citation stays its identity, while its displayed number and evidence move
 * with it. If that group goes, close the pane and discard its pending reads.
 */
function setTimeline(timeline: State['timeline']): void {
  const sources = state.sources;
  const selected = paneTarget()?.group.indexes[0];
  if (!sources || sources.open === null) { set({ timeline }); return; }
  const next = { ...state, timeline };
  const open = selected === undefined ? -1 : answerGroups(next).findIndex(group => group.indexes.includes(selected));
  set({ timeline, sources: {
    ...sources, open: open < 0 ? null : open, focus: open < 0 ? null : sources.focus,
    evidence: open < 0 || sources.evidence === null ? null : { ...sources.evidence, group: open },
  } });
}

/**
 * What is known of a turn's sources (C5): what a check said in the last five
 * minutes, and the sources a check found unreadable, which stay so until one
 * finds them readable again however long ago it was.
 */
export function checksOf(turn: TimelineTurn, current: State = state): TurnChecks | undefined {
  // The turn as the timeline keeps it now: one held across a check may predate what that check found unreadable.
  return knownStates(freshChecksOf(turn, current), (turnOf(turn.id, current) ?? turn).unreadable);
}

/**
 * The account's timeline, read at sign-in and when the account changes, with
 * nothing of the last check. A read that fails is made once more, unless the
 * account is gone. The composer becomes available after the read settles.
 */
async function loadTimeline(): Promise<void> {
  const account = expect();
  if (!account) return;
  const mine = ++timelineSeq;
  const read = () => rpc('timeline.read', { expect: account }).catch(error => ({ ok: false, failure: failureOf(error) }) as const);
  let result = await read();
  if (mine !== timelineSeq || !sameAccount(account)) return;
  if (!result.ok && !ACCOUNT_GONE.includes(result.failure.code)) {
    result = await read();
    if (mine !== timelineSeq || !sameAccount(account)) return;
  }
  if (!result.ok) {
    setTimeline({ ...state.timeline, loading: false });
    if (ACCOUNT_GONE.includes(result.failure.code)) accountLost(result.failure);
    return;
  }
  const entries = result.value.turns;
  forgetChecks();
  timelineReplaced({ loading: false, entries, turns: entries.filter(isAnswered), checks: {} });
  if (state.ask) void checkTimeline();
}

/**
 * Clears the previous account's timeline from memory and invalidates its in-flight questions and project jumps.
 */
function forgetTimeline(): void {
  timelineSeq += 1;
  jumpSeq += 1;
  stopAsk();
  if (state.ask?.clarify) set({ ask: { ...state.ask, clarify: { kind: 'saved', id: state.ask.clarify.id } } });
  forgetChecks();
  forgetAskCards();
  const { entries, checks } = state.timeline;
  if (entries.length > 0 || Object.keys(checks).length > 0) timelineReplaced({ ...state.timeline, entries: [], turns: [], checks: {} });
}

/** An account read replaces its transcript and invalidates retries whose source history disappeared. */
function timelineReplaced(timeline: State['timeline']): void {
  setTimeline(timeline);
  const view = state.ask;
  const failed = view?.failed && stillAsks(view.failed) ? view.failed : null;
  if (view && failed !== view.failed) set({ ask: { ...view, failed } });
}

function stillAsks(failed: NonNullable<AskState['failed']>): boolean {
  const built = 'turn' in failed.how ? failed.how.turn : failed.how.follows;
  const turn = built === null ? undefined : turnOf(built);
  // The thread it was to land in is still part of the conversation of the turn it builds on.
  const landsThere = (thread: string) => turn !== undefined && chainOf(threadIdOf(turn))?.threads.some(each => each.id === thread) === true;
  return built === null || (turn !== undefined && (failed.thread === null || landsThere(failed.thread)));
}

/** No check is good any more, none on its way counts, and none is waited on to go stale: the next Ask checks afresh. */
function forgetChecks(): void {
  checkSeq += 1;
  checking.clear();
  scopeCheckedAt.clear();
  if (checksExpire) { clearTimeout(checksExpire); checksExpire = null; }
}

/**
 * What checks said, as the page may show it: only what is still good. The
 * first to go stale is cleared then, so the page stops showing what it said;
 * what it found unreadable stays hidden through the turn's `unreadable` (C5).
 */
function keepChecks(checks: Readonly<Record<string, TurnCheck>>): void {
  if (checksExpire) { clearTimeout(checksExpire); checksExpire = null; }
  const now = Date.now();
  const kept = freshChecks(checks, now);
  setTimeline({ ...state.timeline, checks: kept });
  const next = Math.min(...Object.values(kept).map(check => check.at + CHECK_FRESH_MS));
  if (Number.isFinite(next)) checksExpire = setTimeout(() => {
    checksExpire = null;
    keepChecks(state.timeline.checks);
  }, next - now);
}

/** Start one renewal 30 seconds before a subject grant expires. Expiry still runs independently if the check stalls. */
const SUBJECT_RENEW_MS = CHECK_FRESH_MS - 30_000;
let subjectRenewal: ReturnType<typeof setTimeout> | undefined;

function scheduleSubjectRenewal(entered = false): void {
  clearTimeout(subjectRenewal);
  if (!state.ask) return;
  const now = Date.now();
  const grants = askThread().flatMap(turn => {
    const check = state.timeline.checks[turn.id];
    if (!turn.subject_citations?.length || !check || subjectAccess(turn, freshStates(check, now)) !== 'same') return [];
    const due = check.at + SUBJECT_RENEW_MS;
    return due > now || entered ? [{ turn, due }] : [];
  });
  if (!grants.length) return;
  const next = Math.min(...grants.map(grant => grant.due));
  subjectRenewal = setTimeout(() => {
    const due = grants.filter(grant => grant.due <= Date.now() && !checking.has(grant.turn.id));
    scheduleSubjectRenewal();
    if (due.length) void checkTurns(due.map(grant => grant.turn), undefined, true);
  }, Math.max(0, next - now));
}

export function checkingAnswerSources(id: string): boolean { return checking.has(id); }

export function retryAnswerSources(turn: TimelineTurn): void {
  if (state.ask && sameScope(turn.scope, state.barScope) && !checking.has(turn.id)) void checkTurns([turn]);
}

/** What the person is told when a turn could not be kept on this computer. */
export const TURN_NOT_SAVED = 'This answer could not be saved on this computer, so it will be gone after ECHO restarts.';

function isAnswered(turn: TimelineEntry): turn is TimelineTurn {
  return 'answer' in turn;
}

function updateEntries(given: readonly TimelineEntry[], known = false): void {
  const entries = new Map(state.timeline.entries.map(turn => [turn.id, turn]));
  for (const turn of given) if (!known || entries.has(turn.id)) entries.set(turn.id, turn);
  const ordered = [...entries.values()];
  setTimeline({ ...state.timeline, entries: ordered, turns: ordered.filter(isAnswered) });
}

function pendingTurn(id?: string): PendingTurn | undefined {
  const entry = state.timeline.entries.find(turn => turn.id === id);
  return entry && !isAnswered(entry) ? entry : undefined;
}

async function savePending(turn: PendingTurn, account: Expect): Promise<Result<Record<string, never>>> {
  updateEntries([turn]);
  return rpc('timeline.put', { expect: account, turn });
}

function keepTurns(given: readonly TimelineTurn[], known = false): void {
  const account = expect();
  if (!account || given.length === 0) return;
  // A turn saved before threads is named when next saved; with no record of what it carried, it carried only its chain.
  const named = given.map((turn): TimelineTurn => (turn.thread !== undefined ? turn
    : { ...turn, thread: threadIdOf(turn), ...(turn.carried === undefined ? { carried: [] } : {}) }));
  updateEntries(named, known);
  // Said only while the same account is signed in: another's page never hears of it.
  const lost = () => { if (sameAccount(account)) set({ toast: TURN_NOT_SAVED }); };
  for (const turn of named) {
    void rpc('timeline.put', { expect: account, turn, ...(known ? { known: true as const } : {}) }).then(result => { if (!result.ok) lost(); }, lost);
  }
}

// ---- threads (ADR-0056) --------------------------------------------------------------

/** The threads and conversations as last worked out, and the turns they came from: a change of a turn makes new lists. Never stored (ADR-0057). */
let threadsFor: {
  readonly turns: readonly TimelineTurn[]; readonly ids: ReadonlyMap<string, string>; readonly threads: readonly Thread[]; readonly chains: readonly Chain[];
} | null = null;

function threadsAt(current: State): NonNullable<typeof threadsFor> {
  const { turns } = current.timeline;
  if (threadsFor?.turns !== turns) {
    const threads = threadsOf(turns);
    threadsFor = { turns, ids: threadIds(turns), threads, chains: chainsOf(turns, threads) };
  }
  return threadsFor;
}

/** The account's threads on this computer, in the order they were started. */
export function threads(current: State = state): readonly Thread[] {
  return threadsAt(current).threads;
}

/** The account's conversations on this computer (R14): threads joined by what they continue or are linked to. */
export function chains(current: State = state): readonly Chain[] {
  return threadsAt(current).chains;
}

/** The conversation a thread is part of; undefined once the thread is gone. */
function chainOf(thread: string | null | undefined, current: State = state): Chain | undefined {
  return thread == null ? undefined : chains(current).find(chain => chain.threads.some(each => each.id === thread));
}

/** The thread a turn belongs to (threadIds); one not kept yet starts its own. */
function threadIdOf(turn: TimelineTurn, current: State = state): string {
  return threadsAt(current).ids.get(turn.id) ?? turn.thread ?? turn.id;
}

/** A thread, by its id; undefined once no turn is in it. */
function threadOf(id: string | null | undefined, current: State = state): Thread | undefined {
  return id == null ? undefined : threads(current).find(thread => thread.id === id);
}

/**
 * The thread Ask shows: the open one, unless it is gone, or a question that belongs to no kept thread yet is on its way,
 * waits in "Which one?" or failed, which then shows alone.
 */
export function threadShown(current: State = state): Thread | undefined {
  const view = current.ask;
  const waiting = view?.asking ?? (view?.clarify?.kind === 'saved' ? null : view?.clarify) ?? view?.failed;
  return waiting && waiting.thread === null ? undefined : threadOf(view?.thread?.id, current);
}

/**
 * The conversation a question asked in `scope` continues when it builds on `turn` (R9, R14): that turn's, only where it
 * lives and for a turn asked there (homeTurns); otherwise none, and its answer starts a conversation of its own.
 */
function chainAt(turn: TimelineTurn | null, scope: AskScope): Chain | undefined {
  const chain = turn ? chainOf(threadIdOf(turn)) : undefined;
  return turn && homeTurns(chain, scope).some(each => each.id === turn.id) ? chain : undefined;
}

/** Check each visible turn on entry, prioritizing the one explicitly opened. A recently checked scope can contain new answers. */
function checkTimeline(opened?: TimelineTurn): Promise<unknown> {
  const scope = state.barScope;
  const key = scope.kind === 'global' ? 'global' : 'project:' + scope.project_id;
  const expired = Date.now() - (scopeCheckedAt.get(key) ?? Number.NEGATIVE_INFINITY) >= CHECK_FRESH_MS;
  const newest = askThread().reverse();
  const ordered = opened ? [opened, ...newest.filter(turn => turn.id !== opened.id)] : newest;
  const needed: TimelineTurn[] = [];
  const pending = new Set<Promise<unknown>>();
  for (const turn of ordered) {
    if (!expired && freshChecksOf(turn) !== undefined) continue;
    const running = checking.get(turn.id);
    if (running) pending.add(running);
    else needed.push(turn);
  }
  if (needed.length > 0) pending.add(checkTurns(needed, expired ? key : undefined));
  return Promise.all(pending);
}

/**
 * A turn opened, or the one a follow-up or Ask again carries: a check of its
 * own sources (C5), when nothing in the last five minutes said what they are
 * now; one on its way is waited for instead.
 */
function checkTurn(turn: TimelineTurn): Promise<unknown> {
  return checking.get(turn.id) ?? (freshChecksOf(turn) === undefined ? checkTurns([turn]) : Promise.resolve());
}

/**
 * One check of `turns`' sources (C5), the one most wanted first. What it says
 * of each turn it speaks for is good for five minutes from when it went, and
 * stands over what an earlier check said of that turn, never over what a
 * later one did; a turn citing nothing a check asks about is spoken for
 * without asking. It fails quietly when any of its requests does: it speaks
 * for no turn, and what an earlier check said that is no longer good goes
 * with it; only what a request that came back found you can no longer read
 * stays, hidden as the turn's unreadable sources and over what a check still
 * good said of them. It answers
 * what this check itself found of each turn it spoke for, or null when it
 * failed or spoke for none.
 */
function checkTurns(turns: readonly TimelineTurn[], openingScope?: string, renewal = false): Promise<Readonly<Record<string, TurnChecks>> | null> {
  const account = expect();
  if (!account || turns.length === 0) return Promise.resolve(null);
  const plan = checkPlan(turns);
  const mine = checkSeq;
  const at = Date.now();
  const check = async () => {
    const asked = await askChecks(account, plan, () => mine === checkSeq && sameAccount(account));
    if (asked === null) return null;
    const found = checkedOf(plan, asked.results);
    const before = state.timeline.checks;
    // A newer check owns its turn even if it has already settled or both started in the same millisecond.
    const latest = Object.entries(found).filter(([id]) => checking.get(id) === run);
    if (asked.failure !== undefined || Date.now() - at >= CHECK_FRESH_MS) {
      if (asked.failure && ACCOUNT_GONE.includes(asked.failure.code)) {
        accountLost(asked.failure);
        return null;
      }
      const hidden = Object.fromEntries(latest.map(([id, states]) => [id, foundUnreadable(states)]));
      keepChecks(checksHiding(state.timeline.checks, hidden));
      keepUnreadable(Object.entries(hidden));
      return null;
    }
    if (openingScope !== undefined) scopeCheckedAt.set(openingScope, at);
    const updated = latest.map(([id, states]) => {
      const prior = before[id];
      const turn = renewal && turnOf(id);
      // A renewal that cannot establish the subject may only use the remainder of its existing grant.
      const keep = turn && prior && subjectAccess(turn, freshStates(prior, Date.now())) === 'same' && subjectAccess(turn, states) === 'unknown';
      return [id, keep ? { at: prior.at, states: { ...prior.states, ...foundUnreadable(states) } } : { at, states }];
    });
    keepChecks({ ...before, ...Object.fromEntries(updated) });
    keepUnreadable(latest);
    return Object.fromEntries(latest);
  };
  const run: Promise<Readonly<Record<string, TurnChecks>> | null> = check();
  for (const id of plan.turns) checking.set(id, run);
  const hasSubjects = turns.some(turn => turn.subject_citations?.length);
  if (hasSubjects) set({});
  void run.finally(() => {
    for (const id of plan.turns) if (checking.get(id) === run) checking.delete(id);
    if (hasSubjects) set({});
  }).catch(() => undefined);
  return run;
}

/** What `questionOf` derives from a turn for a request built from it. */
interface Derived {
  /** The earlier question that may go: the turn's own, or the person's typed words; undefined when neither may. */
  readonly question: string | undefined;
  /** Whether every turn that supplied the offered choice is still readable. */
  readonly choiceReadable: boolean;
  /** What this check found of the turn's own sources, for the sentences `previous` carries; null if it found nothing. */
  readonly checks: TurnChecks | null;
  /** All this check found, by turn, for the sentences the thread's older turns carry (`earlier`); null if it failed. */
  readonly found: Readonly<Record<string, TurnChecks>> | null;
}

/** All turns that could have supplied these words. An incomplete or cyclic history cannot vouch for them. */
function sourceTurns(roots: readonly string[], byId: ReadonlyMap<string, TimelineTurn>): TimelineTurn[] | null {
  /** Whether a turn says what its question was written from: one that does not predates the record, so nothing a model wrote from it goes. */
  const recorded = (each: TimelineTurn) => each.follows !== undefined && (each.thread === undefined || each.carried !== undefined);
  const informed = new Map<string, TimelineTurn>();
  let whole = true;
  // Walked depth first: each turn on the way down, with how many of the turns it names are walked. One named again while
  // still on the way down is a history that comes back on itself, which never ends at a first question; one walked
  // already is only reached twice, and counts once.
  const down: { readonly id: string; readonly names: readonly (string | null | undefined)[]; walked: number }[] = [];
  const reach = (id: string | null | undefined) => {
    if (id == null) return;
    const each = byId.get(id);
    if (each === undefined || !recorded(each) || down.some(above => above.id === id)) whole = false;
    else if (!informed.has(id)) {
      informed.set(id, each);
      down.push({ id, names: [each.follows, ...(each.carried ?? [])], walked: 0 });
    }
  };
  for (const start of roots) {
    reach(start);
    for (let top = down.at(-1); top !== undefined; top = down.at(-1)) {
      if (top.walked < top.names.length) reach(top.names[top.walked++]);
      else down.pop();
    }
  }
  return whole ? [...informed.values()] : null;
}

/** A preceding quote of the person's own words has no organization source to recheck. */
function replayReadable(turn: TimelineTurn, known: TurnChecks | undefined): boolean {
  const ownQuote = recallOnly(turn) && turn.answer.sources.length === 0 && !turn.subject_citations?.length && turn.typed !== undefined
    && askText(turn.typed) === askText(turn.question);
  return ownQuote || turnReadable(turn, known);
}

/** The live question of a mixed reply. Earlier clients kept the full submission in question and the live goal in its sole part. */
function liveReplayQuestion(turn: TimelineTurn, readable = false): string | undefined {
  const live = turn.answer.parts.length === 1 ? turn.answer.parts[0]!.question : undefined;
  if (!live || !turn.typed || turn.subject_citations?.length || live === askText(turn.typed).replace(/\s+/gu, ' ')) return undefined;
  if (turn.question !== live && turn.question !== turn.typed) return undefined;
  return readable || (turn.authored !== false && turn.typed.includes(live)) ? live : undefined;
}

/** Check the prior question and, separately, the turns that supplied a quick reply. Both use the same access check. */
async function questionOf(turn: TimelineTurn | null, riding: readonly TimelineTurn[] = [], offered: readonly string[] = [], replay?: 'again' | 'everywhere'): Promise<Derived> {
  const byId = new Map(state.timeline.turns.map(each => [each.id, each]));
  const context = turn ? sourceTurns([turn.id], byId) : null;
  const offer = offered.length === 1 && offered[0] === turn?.id ? context : offered.length ? sourceTurns(offered, byId) : null;
  const went = Date.now();
  const prior = context ?? (turn ? [turn] : []);
  const checked = await checkTurns([...new Set([...prior, ...(offer ?? []), ...riding])]);
  const found = Date.now() - went < CHECK_FRESH_MS ? checked : null;
  const readable = (sources: TimelineTurn[] | null, check = turnReadable) => found !== null && sources !== null && sources.every(each => check(each, found[each.id]));
  const own = turn?.follows === null && turn.typed !== undefined && askText(turn.typed) === askText(turn.question);
  const words = turn?.recalled !== undefined && replay ? liveReplayQuestion(turn, replay === 'again' && readable(context, replayReadable))
    : turn && (own || readable(context)) ? turn.question : turn?.typed;
  return { question: words === undefined ? undefined : askText(words), choiceReadable: readable(offer), checks: turn ? found?.[turn.id] ?? null : null, found };
}

/** Ordinary asks have a typed fallback. A mixed reply can refresh only its verified live question. */
export function askAgainOffered(turn: TimelineTurn, current: State = state): boolean {
  if (turn.recalled === undefined) return turn.typed !== undefined;
  if (liveReplayQuestion(turn)) return true;
  if (!liveReplayQuestion(turn, true)) return false;
  const context = sourceTurns([turn.id], new Map(current.timeline.turns.map(each => [each.id, each])));
  return !!context?.every(each => replayReadable(each, checksOf(each, current)));
}

/**
 * Each turn keeps, in the account's file, the sources this check found
 * unreadable, and lets go of those it found readable again: what cites them
 * stays hidden past the five minutes a check is good for, and after a restart.
 */
function keepUnreadable(checked: readonly (readonly [string, TurnChecks])[]): void {
  const byId = new Map(state.timeline.turns.map(turn => [turn.id, turn]));
  keepTurns(checked.flatMap(([id, states]) => {
    const turn = byId.get(id);
    const next = turn && unreadableAfter(turn.unreadable, states);
    if (!turn || !next || next.join() === (turn.unreadable ?? []).join()) return [];
    const { unreadable: _kept, ...rest } = turn;
    return [next.length > 0 ? { ...rest, unreadable: next } : rest];
  }), true);
}

/**
 * A check's requests, one after another: the results of each that came
 * back, and the failure that ended it, if one did; null once a reply no
 * longer counts (`wanted`).
 */
async function askChecks(account: Expect, plan: CheckPlan, wanted: () => boolean): Promise<{ readonly results: readonly (readonly AskCheckResult[])[]; readonly failure?: Failure } | null> {
  const results: (readonly AskCheckResult[])[] = [];
  for (const request of plan.requests) {
    const result = await rpc('ask.check', { expect: account, items: [...request.items] });
    if (!wanted()) return null;
    if (!result.ok) return { results, failure: result.failure };
    results.push(result.value.items);
  }
  return { results };
}

/** Start a transcript view with the selected topic's latest answer expanded. */
function newAsk(thread: OpenThread | null): AskState {
  return {
    seq: ++seq, thread, latest: threadOf(thread?.id)?.turns.at(-1)?.id ?? null, asked: [], opened: null, openedAt: 0, focus: null,
    forQuestion: false, asking: null, clarify: null, failed: null, took: {}, fresh: false, door: false,
  };
}

/** Opening the transcript restores its last unanswered prompt. A new submission from Home or a topic pick starts separately. */
function scopeAsk(entries: readonly TimelineEntry[]): AskState {
  const latest = entries.findLast(isAnswered);
  const view = newAsk(latest ? { id: threadIdOf(latest), entered: false } : null);
  const last = entries.at(-1);
  if (last && !isAnswered(last) && last.needs_clarification) {
    view.clarify = { kind: 'saved', id: last.id };
  }
  return view;
}

/** The turns Ask shows in full besides the latest: the latest when it opened, and those asked since. */
export function fullTurns(view: AskState): readonly string[] {
  return view.latest === null ? view.asked : [view.latest, ...view.asked];
}

/** The person's own words as a new question: they follow nothing and nothing places them, so the answer starts a conversation of its own. */
function asNew(question: string): Extract<AskHow, { kind: 'typed' }> {
  return { kind: 'typed', question, follows: null, placed: false };
}

/** Place a submission using a selected turn or the latest completed context in this scope. Restore a pending clarification in place. */
export function ask(question: string, scope: AskScope = state.barScope, suggested?: true): Promise<void> {
  const open = state.ask;
  const words = question.trim();
  if (!words || askBusy()) return Promise.resolve();
  if (open?.fresh) return askAs({ ...asNew(words), suggested }, scope);
  const waiting = open?.clarify && pendingTurn(open.clarify.id);
  if (waiting && sameScope(waiting.scope, scope)) {
    const previous = waiting.clarification;
    const known = waiting.clarification_breaks ?? (previous?.includes('\n') ? undefined : []);
    const cuts = previous && known ? [...known, previous.length] : words.includes('\n') ? known : undefined;
    const reply = { ...waiting, clarification: [previous, words].filter(Boolean).join('\n'), ...(cuts ? { clarification_breaks: cuts } : {}) };
    const prompt = open.clarify;
    const live = prompt && prompt.kind !== 'saved' ? prompt.how : typedPending(reply);
    // A typed detail can correct an automatic match. An explicit topic stays fixed.
    const selection = live.kind === 'choice' ? { question: [live.question, words].join('\n'), carried: live.carried } : undefined;
    return askAs({ kind: 'typed', question: clarifiedWords(reply), follows: live.follows, placed: live.placed || !!live.candidate,
      candidate: live.candidate, links: live.links, researchSubjects: live.researchSubjects, selection }, scope, reply);
  }
  const selected = open && open.asked.length === open.openedAt ? turnOf(open.opened) : undefined;
  const anchor = selected && sameScope(selected.scope, scope) ? selected : undefined;
  const chosen = open?.thread?.entered ? followedTurn(homeTurns(chainOf(open.thread.id), scope), null) : null;
  const from = anchor ?? chosen ?? state.timeline.turns.findLast(turn => sameScope(turn.scope, scope));
  return askAs({ kind: 'typed', question: words, suggested, follows: from?.id ?? null, placed: !anchor,
    ...(from && !anchor && !threadActive(from, Date.now()) ? { candidate: true } : {}) }, scope);
}

/** Persist the submission, check its prior sources, then run research. Retries and resolver continuations reuse the original row. */
async function askAs(how: AskHow, scope: AskScope, pending?: PendingTurn): Promise<void> {
  const authored = pending ? pending.authored : how.kind === 'typed' && !how.suggested;
  const detail = pending?.clarification === undefined ? {} : { clarification: pending.clarification,
    ...(pending.clarification_breaks ? { clarification_breaks: pending.clarification_breaks } : {}) };
  const started = pending ? Date.parse(pending.asked_at) : Date.now();
  const account = expect();
  if (!account || askBusy()) return;
  const subjects = how.researchSubjects;
  const fromId = 'turn' in how ? how.turn : how.follows;
  const built = fromId === null ? null : turnOf(fromId) ?? null;
  // Own words and choices continue a turn only in its conversation's home; Ask again and everywhere use the turn itself.
  const chain = how.kind === 'everywhere' ? undefined : chainAt(built, scope);
  const from = 'follows' in how && !chain ? null : built;
  const home = from && (how.kind === 'typed' || (how.kind === 'choice' && how.placed)) ? homeTurns(chain, scope) : [];
  const older = from ? earlierTurns(home, from) : [];
  let derived: Derived | null = null;
  let text: string | null = how.kind === 'typed' ? how.question : null;
  let typed: string | null = text;
  if (how.kind !== 'typed') {
    if (!from && how.kind !== 'choice') return;
    const [before, read] = [state.ask?.seq, timelineSeq];
    derived = await questionOf(from, older, how.kind === 'choice' ? how.carried : [], how.kind === 'choice' ? undefined : how.kind);
    // Asked meanwhile, Ask closed or moved to another thread, the timeline forgotten, or another account: this one is not asked.
    if (state.ask?.seq !== before || read !== timelineSeq || askBusy() || !sameAccount(account)) return;
    typed = how.kind === 'choice' ? how.typed : from?.typed ?? null;
    if (how.kind === 'choice' && !derived.choiceReadable) {
      text = typed;
      // Only the wording lost its source. Keep the live topic, placement, and links for this request and its retry.
      if (typed !== null) how = { kind: 'typed', question: typed, follows: how.follows, placed: how.placed, candidate: how.candidate, links: how.links, researchSubjects: subjects };
    } else text = how.kind === 'choice' ? how.question : derived.question ?? null;
    if (how.kind === 'everywhere' && from?.recalled !== undefined) typed = text;
  }
  if (!text) {
    if (how.kind === 'choice' && state.ask) set({ ask: { ...state.ask, clarify: null } });
    if (from?.recalled !== undefined && (how.kind === 'again' || how.kind === 'everywhere')) set({ toast: 'The live question could not be verified.' });
    return;
  }
  const again = how.kind === 'again';
  if (!state.ask) void checkTimeline();
  // Asked from a recorded meeting's page, it runs over that page (ADR-0059).
  const page = state.ask ? undefined : meetingPage();
  const view = state.ask ?? { ...newAsk(null), forQuestion: true, ...(page === undefined ? {} : { onPage: page }) };
  const mine = ++seq;
  const attempt = Date.now();
  // Where its answer is to land (R12 to R14): in the conversation's newest thread while that is active. A joined thread
  // never changes, so then in a thread of its own that continues it, and the question shows alone on its way.
  const target = chain?.newest;
  const within = target !== undefined && threadActive(target, started) ? target.id : null;
  const continues = target !== undefined && within === null ? target.id : null;
  const id = pending?.id ?? crypto.randomUUID();
  const named: AskQuestion = { id, question: pending?.text ?? text, scope, thread: within };
  // Ask again in the open thread is the person picking it: they are in it from here.
  const open = again && view.thread?.id === within ? { ...view.thread, entered: true } : view.thread;
  set({
    ask: { ...view, seq: mine, thread: open, asking: { ...named, progress: startProgress(attempt) }, clarify: null, failed: null,
      fresh: false, door: false, ...(again ? { opened: null } : {}) },
    sources: freshSources(null), toast: null,
  });
  // Commit the person's submission before starting research. A retry replaces the same row.
  // A clicked choice may name a private source. Its original pending row can regenerate the choices under current access on restart.
  if (typed !== null && how.kind !== 'choice' && (!subjects || pending?.clarification !== pendingTurn(id)?.clarification)) {
    pending = { id, asked_at: new Date(started).toISOString(), text: pending?.text ?? typed, scope, follows: from?.id ?? null,
      ...(authored === undefined ? {} : { authored }),
      ...(how.kind === 'again' || how.kind === 'everywhere' ? { action: how.kind } : {}),
      ...(how.kind === 'typed' && !how.placed ? { fixed: true } : {}),
      ...(how.kind === 'typed' && how.candidate ? { candidate: true } : {}),
      ...detail };
    const written = await savePending(pending, account);
    if (state.ask?.seq !== mine || !sameAccount(account)) return;
    if (!written.ok) {
      if (ACCOUNT_GONE.includes(written.failure.code)) { accountLost(written.failure); notAsking(mine); return; }
      set({ ask: { ...state.ask, asking: null, failed: { ...named, failure: { code: 'not_saved', retryable: true }, how } } });
      return;
    }
  }
  if (how.kind === 'typed' && (from || how.selection)) {
    const { selection, ...own } = how;
    derived = await questionOf(from, older, selection?.carried);
    if (state.ask?.seq !== mine || !sameAccount(account)) {
      notAsking(mine);
      return; // cancelled, or Ask was left, while what it carries was checked
    }
    if (selection && derived.choiceReadable) {
      text = selection.question;
      how = { ...own, kind: 'choice', question: text, typed, carried: selection.carried };
    } else how = own;
  }
  // Ask everywhere carries nothing: its turn is in another scope. A typed follow-up names its conversation's label (R2).
  const previous = !from || how.kind === 'everywhere' || derived?.question === undefined ? null
    : previousOf(from, again ? 'ask_again' : 'follow_up', derived.checks, askText(text), scope, derived.question, how.kind === 'typed' ? chain?.sent : undefined,
      'candidate' in how ? how.candidate : undefined, subjects);
  // Placed among all conversations but the one it continues; a follow-up none of whose turn may go stays where it was typed.
  const toPlace = (how.kind === 'typed' || how.kind === 'choice') && how.placed && (from === null || previous !== null);
  const carries = askCarries(askText(text), scope, previous, from ? earlierOf(home, from, derived?.found ?? null) : [],
    toPlace ? otherChains(chains(), scope, target?.id ?? null) : null, subjects,
    from && previous?.purpose === 'follow_up' ? messagesThrough(homeTurns(chain, scope), from, state.timeline.entries, pending?.id) : undefined,
    from && subjectAccess(from, derived?.checks) === 'same' ? from.recalled : undefined);
  // What its answer's question may be written from (R10): the turns this request carried (askCarries may drop the
  // oldest), and a choice's offer; other conversations go by own words only (R2).
  const went = carries.previous === undefined || !from ? [] : [from.id, ...older.slice(older.length - (carries.previous.earlier?.length ?? 0)).map(each => each.id)];
  const carried = [...new Set([...(how.kind === 'choice' ? how.carried : []), ...went])];
  // From here the host has a question to stop: Cancel, or leaving Ask, tells it.
  const cancelId = crypto.randomUUID();
  activeAskCancelId = cancelId;
  const sentAt = Date.now();
  const meeting = meetingPage();
  const result = await rpc('ask.run', { expect: account, question: text, scope, cancel_id: cancelId,
    ...(carries.previous === undefined ? {} : { previous: carries.previous }), ...(carries.threads === undefined ? {} : { threads: carries.threads }),
    ...(subjects === undefined ? {} : { research_subjects: subjects }), ...(meeting === undefined ? {} : { meeting }) });
  if (activeAskCancelId === cancelId) activeAskCancelId = null;
  const current = state.ask;
  if (current?.seq !== mine) return; // cancelled, or Ask was left
  if (!result.ok) {
    set({ ask: { ...current, asking: null, failed: { ...named, failure: result.failure, how } } });
    startSources();
    accountLost(result.failure);
    return;
  }
  // An answer for an account no longer signed in is kept nowhere.
  if (!sameAccount(account)) { notAsking(mine); return; }
  const answer = result.value;
  // The conversations an answer names, by their place among those sent, that are still conversations, each once.
  const sent = (places: readonly number[] = []) => [...new Set(places.flatMap(place => chainOf(carries.sent[place]) ?? []))];
  // Conversations already named as the same thing as this one, each by a thread of it, when the question was placed (R16).
  const decided = how.kind === 'typed' || how.kind === 'choice' ? how.links ?? [] : [];
  if (answer.outcome === 'clarify') {
    const previousLinks = answer.thread?.kind === 'other' ? [] : decided;
    const links = [...new Set([...previousLinks, ...sent(answer.merge).map(other => other.id)])];
    const live: TopicQuestion = 'follows' in how ? { ...how, question: text, follows: from?.id ?? null, links }
      : { kind: 'choice', question: text, typed, carried, follows: null, placed: false, links };
    let clarify: AskClarify;
    if (answer.thread?.kind === 'other') {
      const belongs = sent(answer.thread.threads);
      const [only] = belongs;
      if (only !== undefined && answer.thread.threads.length === 1 && sameScope(only.home, scope)) {
        set({ ask: { ...current, asking: null } });
        return askThere(only, live, scope, pending, true);
      }
      clarify = { ...named, kind: 'threads', threads: belongs.map(other => other.id), how: live };
    } else {
      clarify = { ...named, kind: 'choices', choices: answer.choices ?? [], carried, alternatives: carries.sent.length > 0, how: live };
    }
    if (pending) await markClarification(pending, account);
    if (state.ask?.seq !== mine || !sameAccount(account)) return;
    set({ ask: { ...state.ask, asking: null, clarify } });
    startSources();
    return;
  }
  // Kept as the page reads it back (TimelineAnswer): the full question, Ask again's "since" and the label once, on the turn; what
  // it looked through only while this Ask shows it; never choices or placement, acted on now.
  const { receipt, question: full, since, choices: _choices, recalled, thread: placement, merge, label, ...kept } = answer;
  /** Whether `thread` is still a thread living where the question was asked. */
  const lives = (thread: string | null): thread is string => thread !== null && homeTurns(threadOf(thread), scope).length > 0;
  // A new subject starts a conversation of its own, whatever it was asked in.
  const subject = placement?.kind === 'new';
  // Its thread (R12, R13): the active one it was asked in, while that still lives there; else one of its own.
  const landed = !subject && lives(within) ? within : id;
  // The conversation it goes on, by a thread of it: the one it lands in, or the joined one its own thread continues.
  const goesOn = subject ? null : landed !== id ? landed : lives(continues) ? continues : null;
  // Other conversations named as plainly the same thing as the one it goes on, by its answer or when it was placed,
  // where it lives (R9, R16); one that goes on none has nothing for them to be the same as.
  const linked = goesOn === null ? [] : [...new Set([...decided.flatMap(each => chainOf(each) ?? []), ...sent(merge)])]
    .filter(other => sameScope(other.home, scope) && other !== chainOf(goesOn));
  // What its turn names: the joined thread its own thread continues (R13) first, then the newest thread of each linked conversation.
  const joins = [...(goesOn !== null && landed === id ? [goesOn] : []), ...linked.map(other => other.newest.id)];
  // Its conversation's label is kept only when every word of it was typed there (R2): in the conversation it goes on,
  // in those it joins, or as this question.
  const words = [...(chainOf(goesOn)?.questions ?? []), ...linked.flatMap(other => other.questions), ...(typed === null ? [] : [askText(typed)])];
  // Keep only the evidence coordinates of selected subjects. The full answer depends on them in addition to its fact citations.
  const question = subjects && pending ? clarifiedWords(pending) : full ?? text;
  const dependencies = subjects?.map(subject => subjectCitation(subject.citation));
  const quoted = again ? from?.recalled : recalled?.map(index => carries.messages![index]!);
  const turn: TimelineTurn = {
    id, asked_at: new Date(started).toISOString(), text: pending?.text ?? text, question, scope, answer: kept,
    ...(authored === undefined ? {} : { authored }),
    ...(dependencies ? { subject_citations: dependencies } : {}), ...(quoted === undefined ? {} : { recalled: quoted }),
    ...detail, citations_complete: true,
    ...(typed === null ? {} : { typed: pending ? clarifiedWords(pending) : typed }), follows: from?.id ?? null,
    ...(since === undefined ? {} : { since }), ...(how.kind === 'again' ? { again_of: how.turn } : {}), thread: landed, carried,
    ...(joins.length === 0 ? {} : { continues: joins }), ...(labelOf([{ label }], words) === undefined ? {} : { label }),
  };
  keepTurns([turn]);
  if (dependencies) {
    // The Authority rechecked these subjects during research. Bound that grant by when the request went.
    keepChecks({ ...state.timeline.checks, [id]: { at: sentAt,
      states: Object.fromEntries(dependencies.map((_, i) => [kept.sources.length + i, 'same' as const])) } });
    if (Date.now() - sentAt >= SUBJECT_RENEW_MS) void checkTurns([turn], undefined, true);
  }
  // Only an Ask that took long enough to show its work keeps its receipt, timed as its live line was.
  const took = Date.now() - attempt;
  const shown = took >= PROGRESS_AFTER_MS ? { ...current.took, [turn.id]: { receipt, took } } : current.took;
  // Over a meeting's page (ADR-0059): when every task it drafted is filed on the meeting, the page shows them and Ask
  // closes; its answer is kept, to open from a card's "See answer". Anything else opens Ask.
  if (current.onPage !== undefined && kept.follow_ups !== undefined && await filedOn(current.onPage, kept.follow_ups) && state.ask?.onPage !== undefined) {
    if (state.ask.seq === mine) set({ ask: null, sources: null });
    void loadHome(false);
    return;
  }
  if (state.ask?.seq !== mine) return;
  // Remember the answer's topic for the next follow-up while keeping the same transcript.
  set({ ask: { ...state.ask, thread: { id: landed, entered: true }, asking: null, asked: [...state.ask.asked, turn.id], took: shown } });
  startSources(turn.id);
  // Follow-ups it drafted wait, not sent, in your own list (ADR-0053): Home's Send rows list them.
  if (kept.follow_ups) void loadHome(false);
}

/** The question `mine` is dropped with nothing to show: its account is not signed in. */
function notAsking(mine: number): void {
  if (state.ask?.seq === mine) set({ ask: { ...state.ask, seq: ++seq, asking: null } });
}

/**
 * A step of the Ask on its way, as the host reports it. Only the Ask this
 * page asked last, still on its way, for the account it shows, takes it: a
 * step of an earlier Ask, a cancelled one or another account is dropped.
 */
export function askProgress(notice: AskProgressNotice): void {
  const thread = state.ask;
  if (!thread?.asking || activeAskCancelId === null || notice.cancel_id !== activeAskCancelId || !sameExpect(notice.expect, expect())) return;
  set({ ask: { ...thread, asking: { ...thread.asking, progress: withStep(thread.asking.progress, notice.step) } } });
}

/**
 * A completed not-found project answer with no sources: nothing in the project
 * matched. An incomplete search or unsupported action is not absence. Ask never
 * widens on its own (ADR-0015); the reader may ask the same question across
 * everything they can read, with one tap.
 */
export function foundNothingInProject(turn: TimelineTurn): turn is TimelineTurn & { readonly scope: ProjectScope } {
  return turn.scope.kind === 'project' && !recallOnly(turn) && turn.answer.outcome === 'not_found' && turn.answer.sources.length === 0;
}

/**
 * What a turn says when its answer says nothing and shows no explanation, on
 * the page and in Copy answer alike: nothing in its project matched, for a
 * project question that found nothing; otherwise as the answer's outcome
 * words it (nothingMatched).
 */
export function nothingLine(turn: TimelineTurn, current: State = state): string {
  return foundNothingInProject(turn) ? `Nothing in ${scopeName(turn.scope, current)} matched.` : nothingMatched(turn.answer);
}

/** A completed factual gap can be searched more widely even when other parts were answered. */
export function canAskEverywhere(turn: TimelineTurn, current: State = state): boolean {
  if (turn.scope.kind !== 'project' || (turn.recalled !== undefined && !liveReplayQuestion(turn)) || subjectAccess(turn, checksOf(turn, current)) !== 'same' || !showsOf(checksOf(turn, current))(turn.answer.sources.map((_, index) => index))) return false;
  return foundNothingInProject(turn) || (turn.answer.parts.some(part => part.gap_details?.not_found !== undefined)
    && !turn.answer.parts.some(part => part.gap_details?.interrupted));
}

/**
 * Ask across everything you can see: a turn's question again, in all
 * accessible context, as a question of its own. The bar widens with it, as
 * its × would, so the chip goes and follow-ups ask there too. The project
 * answer stays on the timeline.
 */
export function askEverywhere(id: string): void {
  const turn = turnOf(id);
  if (!turn || askBusy() || !canAskEverywhere(turn)) return;
  widenScope();
  void askAs({ kind: 'everywhere', turn: turn.id }, { kind: 'global' });
}

/**
 * Ask again (ADR-0047): the same full question, in the same scope, carrying
 * the turn so the answer can say what is different since it was asked: its
 * sentences you can still read, once a check says which (ask). The new answer
 * lands at the end; the old turn stays where it was, without its tag.
 */
export function askAgain(id: string): void {
  const turn = turnOf(id);
  if (!turn || askBusy() || (turn.recalled !== undefined && !askAgainOffered(turn))) return;
  void askAs({ kind: 'again', turn: id }, turn.scope);
}

/** A choice of "Which one?": its full question, built from the turn the follow-up continued (askAs). */
export function chooseClarified(choice: AskChoice): void {
  const clarify = state.ask?.clarify;
  if (clarify?.kind !== 'choices' || askBusy()) return;
  const { how, carried, alternatives } = clarify;
  if (choice.citation) {
    const row = pendingTurn(clarify.id);
    if (!row) return;
    const researchSubjects = [...(how.researchSubjects ?? []), { label: choice.label, citation: choice.citation }];
    void askAs({ ...how, researchSubjects }, clarify.scope, row);
    return;
  }
  const typed = how.kind === 'choice' ? how.typed : how.question;
  void askAs({ ...how, kind: 'choice', question: choice.question, typed, carried, placed: alternatives }, clarify.scope, pendingTurn(clarify.id));
}

/**
 * What a line or a quick reply calls a conversation none of whose turns kept the person's words: never its first
 * heading, which a model may have written (R2). Only the door lists one by that heading.
 */
const UNNAMED_CONVERSATION = 'an earlier conversation';

/** A conversation "Which one?" offers (ADR-0056, ADR-0057): its label, and its project's name when it lives outside the place the question was asked in. */
export interface ThreadChoice {
  /** Its newest thread's, now. */
  readonly id: string;
  readonly name: string;
}

/** The conversations "Which one?" offers now, each once (R14): those the answer named that are still kept. One gone since has no button. */
export function clarifyThreads(current: State = state): ThreadChoice[] {
  const clarify = current.ask?.clarify;
  if (clarify?.kind !== 'threads') return [];
  return [...new Set(clarify.threads.flatMap(id => chainOf(id, current) ?? []))]
    .filter(chain => sameScope(chain.home, clarify.scope)).map(chain => ({ id: chain.id, name: chain.own ?? UNNAMED_CONVERSATION }));
}

/** Continue the pending question with the selected same-scope conversation. */
export async function chooseThread(id: string): Promise<void> {
  const clarify = state.ask?.clarify;
  if (clarify?.kind !== 'threads' || askBusy() || !clarifyThreads().some(choice => choice.id === id)) return;
  const chain = chainOf(id);
  if (!chain || !sameScope(chain.home, clarify.scope) || !sameScope(state.barScope, clarify.scope)) return;
  await askThere(chain, clarify.how, clarify.scope, pendingTurn(clarify.id));
}

/** Ask in the selected topic, or independently when the person picks New question. */
function askThere(chain: Chain | null, how: TopicQuestion, scope: AskScope, pending?: PendingTurn, automatic = false): Promise<void> {
  if (!sameScope(state.barScope, scope)) {
    const words = pending?.text ?? (how.kind === 'choice' ? how.typed : how.question);
    if (words) wordsBack(words);
    return Promise.resolve();
  }
  const follows = chain ? followedTurn(homeTurns(chain, scope), null)?.id ?? null : null;
  return askAs({ ...how, follows, placed: false, candidate: automatic ? true : undefined }, scope, pending);
}

/** Start a separate topic with the question the person typed or the choice they selected. */
export function askNewQuestion(): void {
  const clarify = state.ask?.clarify;
  if (clarify?.kind !== 'threads' || askBusy()) return;
  void askThere(null, clarify.how, clarify.scope, pendingTurn(clarify.id));
}

/** Persist only the clarification state and the person's own words. A retry regenerates choices under current access. */
async function markClarification(row: PendingTurn, account: Expect): Promise<void> {
  const result = await savePending({ ...row, needs_clarification: true }, account);
  if (!result.ok && sameAccount(account)) set({ toast: TURN_NOT_SAVED });
}

function clarifiedWords(turn: PendingTurn): string {
  return turn.clarification ? [turn.text, turn.clarification].join('\n') : turn.text;
}

function typedPending(row: PendingTurn): Extract<AskHow, { kind: 'typed' }> {
  return { kind: 'typed', question: clarifiedWords(row), follows: row.follows, placed: !row.fixed, ...(row.candidate ? { candidate: true } : {}) };
}

export function retryPending(id: string): void {
  const row = pendingTurn(id);
  if (!row || !sameScope(row.scope, state.barScope)) return;
  const how: AskHow = row.action && row.follows ? { kind: row.action, turn: row.follows }
    : typedPending(row);
  void askAs(how, row.scope, row);
}

export function retryAsk(): void {
  const failed = state.ask?.failed;
  if (!failed || askBusy()) return;
  const row = pendingTurn(failed.id);
  // A selection that failed access must be offered again under current access on the person's explicit retry.
  void askAs(failed.how.researchSubjects && row ? typedPending(row) : failed.how, failed.scope, row);
}

/**
 * An earlier turn's line: it opens the answer as it was, dimmed, with what a
 * check found, checked now when nothing in the last five minutes said; a
 * follow-up then continues it. Its line again folds it, and the pane on one of
 * its sources closes. Opening one of a thread's earlier questions is picking
 * the thread: the person is in it.
 */
export function toggleTurn(id: string, anchor = false): void {
  const view = state.ask;
  const turn = turnOf(id);
  if (!view || !turn) return;
  const opened = view.opened === id && (!anchor || (!view.clarify && view.openedAt === view.asked.length)) ? null : id;
  const thread = opened !== null && view.thread?.id === threadIdOf(turn) ? { ...view.thread, entered: true } : view.thread;
  set({ ask: { ...view, thread, opened, openedAt: view.asked.length, focus: null, ...(opened ? { fresh: false } : {}), ...(anchor && opened ? { clarify: null } : {}) } });
  const sources = state.sources;
  if (sources && opened === null && sources.turn === id) {
    set({ sources: { ...sources, turn: askThread().at(-1)?.id ?? null, open: null, focus: null, evidence: null } });
  }
  if (opened === null) return;
  void checkTurn(turn);
  if (state.sources) void readRecords(state.sources.gen);
}

/**
 * A suggestion that is a question you asked: Ask opens its thread at its turn
 * instead of asking it again (ADR-0047, ADR-0056); the next question continues
 * that turn, however old. Suggestions show only while Ask is closed.
 */
function openTurn(id: string): void {
  const turn = turnOf(id);
  if (!turn || !expect()) return;
  emptyBar();
  void openThread(threadIdOf(turn), id);
}

/** Open this scope’s transcript, including any interrupted turn. */
export async function returnToAsk(): Promise<boolean> {
  if (!expect() || state.timeline.loading) return false;
  // One running over a meeting's page (ADR-0059) comes on screen.
  if (state.ask) { showAsk(); return true; }
  const entries = entriesInScope(state.barScope);
  if (!entries.length) return false;
  set({ ask: scopeAsk(entries) });
  startSources();
  await checkTimeline();
  return true;
}

/** Which jump is the latest: every jump takes a new one, so one still reading its project when a later one comes is dropped. */
let jumpSeq = 0;

/** Open a conversation explicitly. If its project needs a read, a later navigation supersedes this one. */
export async function openThread(id: string, at: string | null = null, picked = true): Promise<boolean> {
  const mine = ++jumpSeq;
  const account = expect();
  const thread = threadOf(id);
  if (!account || !thread || askBusy()) return false;
  const { home } = thread;
  let project = home.kind === 'project' ? state.projects.items.find(item => item.project_id === home.project_id && item.status === 'active') : undefined;
  if (home.kind === 'project' && !project) {
    const nav = navSeq;
    const result = await rpc('projects.read', { expect: account, project_id: home.project_id });
    const now = threadOf(id);
    if (!sameAccount(account) || state.concealed || mine !== jumpSeq || nav !== navSeq || askBusy() || !now || !sameScope(now.home, home)) return false;
    if (!result.ok && !PROJECT_GONE.includes(result.failure.code)) {
      accountLost(result.failure);
      set({ toast: message(result.failure) });
      return false;
    }
    project = result.ok && result.value.status === 'active' ? result.value : undefined;
  }
  goToHome(home, project);
  showThread(id, at, picked);
  return true;
}

/**
 * The page under Ask goes to a thread's home (`project` its project, when it is one the person can ask in): that
 * project's page, its bar narrowed back when it was widened there; Home otherwise, from any other page.
 */
function goToHome(home: AskScope, project: ProjectSummary | undefined): void {
  if (project) {
    if (state.route.page !== 'project' || state.route.project.project_id !== project.project_id) void openProject(project);
    else if (!sameScope(state.barScope, home)) set({ barScope: home });
  } else if (state.route.page !== 'home' || state.barScope.kind !== 'global') goHome();
}

/** A deliberate jump also focuses the selected message and checks its sources. */
function showThread(id: string, at: string | null, entered: boolean): void {
  const view = newAsk({ id, entered });
  const turn = turnOf(at);
  const opened = turn !== undefined && threadIdOf(turn) === id && sameScope(turn.scope, state.barScope) ? turn.id : null;
  set({ ask: { ...view, opened, focus: opened } });
  startSources(opened ?? undefined);
  void checkTimeline(turnOf(opened));
}

/** Ask waits for this account’s local history and accepts one submission at a time. */
export function askBusy(current: State = state): boolean {
  return current.timeline.loading || Boolean(current.ask?.asking);
}

// ---- the door (ADR-0057) -------------------------------------------------------------

/** A row of the door: one conversation. */
export interface DoorRow {
  /** Its newest thread's: picking the row jumps there. */
  readonly id: string;
  readonly label: string;
  readonly asked_at: string;
  /** Its project's name, when it lives in a project other than where Ask is. */
  readonly project: string | null;
  /** The conversation Ask shows. */
  readonly current: boolean;
}

/** The door's rows for what "Find" holds (doorChains): every conversation, the one asked in most recently first. */
export function doorRows(current: State, find: string): DoorRow[] {
  const shown = threadShown(current);
  const here = shown?.home ?? current.barScope;
  const mine = chainOf(shown?.id, current);
  return doorChains(chains(current), find).map(chain => ({
    id: chain.id, label: chain.label, asked_at: chain.asked_at, current: chain === mine,
    project: chain.home.kind === 'project' && !sameScope(chain.home, here) ? scopeName(chain.home, current) : null,
  }));
}

/** The door opens from the title, or from the up arrow in the empty bar: only while Ask is open and not busy. */
export function openDoor(): void {
  const view = state.ask;
  if (view && !view.door && !askBusy()) set({ ask: { ...view, door: true } });
}

export function closeDoor(): void {
  const view = state.ask;
  if (view?.door) set({ ask: { ...view, door: false } });
}

/** Start a new topic in the same transcript. */
export function newQuestion(): void {
  if (!state.ask || askBusy()) return;
  // The person's own move: a jump still waiting gives way to it (navSeq).
  navSeq += 1;
  set({ ask: { ...newAsk(null), fresh: true } });
  startSources();
}

/**
 * Cancel, while asking: the question stops with no answer, and Ask shows what
 * it shows without it (the thread ECHO moved the question to, once it has).
 * Ask opened for this question, with nothing asked or opened in it since,
 * closes. A late answer, and any step after, is dropped.
 */
export function cancelAsk(): void {
  const view = state.ask;
  if (!view?.asking) return;
  stopAsk();
  if (view.forQuestion && view.asked.length === 0 && view.opened === null) closeAsk();
  else startSources();
}

/** The question on its way stops where it is: the host is told, and a late answer or step is dropped. Ask stays open. */
function stopAsk(): void {
  const cancelId = activeAskCancelId;
  activeAskCancelId = null;
  if (cancelId) void rpc('ask.cancel', { cancel_id: cancelId });
  if (state.ask) set({ ask: { ...state.ask, seq: ++seq, asking: null } });
}

/**
 * Copy answer: a turn's answer as Markdown (ADR-0045), as the page shows it:
 * without what the check it shows left out, its sources numbered and named
 * as the page shows them (ADR-0047), and the turn's line (nothingLine) when
 * it says and explains nothing. Onto the clipboard; its plain text when the
 * Markdown is longer than Copy answer takes. Says whether it got there.
 */
export async function copyAnswer(id: string | null): Promise<boolean> {
  const turn = turnOf(id);
  if (turn === undefined) return false;
  const { answer } = turn;
  const checks = checksOf(turn);
  if (subjectAccess(turn, checks) !== 'same') return false;
  const omitted = allOmitted(turn, checks);
  const groups = omitted ? [] : turnGroups(answer, checks);
  const shows = showsOf(checks);
  // Ask again's "Since" (ADR-0047), named by the day the earlier answer was asked, as the page names it.
  const earlier = turn.again_of === undefined ? undefined : turnOf(turn.again_of)?.asked_at;
  const since = omitted || turn.since === undefined ? undefined : { statements: turn.since, when: earlier === undefined ? 'then' : askedWhen(earlier) };
  const messages = recalledMessages(turn, state.timeline.entries);
  const missing = missingEarlierMessage(turn.recalled?.length, messages.length);
  const quoted = [...messages.map(message => message.text), ...(missing ? [missing] : [])];
  const nothing = omitted ? UNREADABLE_ANSWER : recallOnly(turn) ? '' : nothingLine(turn);
  const drafts = askCardLines(answer.follow_ups);
  const body = answerMarkdown(answer, groups.map(group => sourceName(answer.sources[group.indexes[0]!]!, state.sources)), groups, shows, since, nothing, drafts);
  const markdown = [...quoted.map(words => words.replace(/^/gmu, '> ')), body].filter(Boolean).join('\n\n');
  const text = [...markdown].length <= MAX_COPY_CHARACTERS ? markdown
    : [...quoted, answerText(answer, shows, since, nothing, drafts)].filter(Boolean).join('\n\n');
  return text !== '' && (await rpc('clipboard.writeText', { text })).ok;
}

/** Back or Escape: Ask closes over the page. The timeline stays, and opens again with the next question or a suggestion. */
export function closeAsk(): void {
  set({ ask: null, sources: null });
}

/** Whether Ask is on screen: open, and not running over a meeting's page (ADR-0059). */
export function askOnScreen(current: State = state): boolean {
  return current.ask !== null && current.ask.onPage === undefined;
}

/** An Ask that ran over a meeting's page, now shown: its question, error or answer is to be read in Ask. */
function offPage(view: AskState): AskState {
  const { onPage: _page, ...shown } = view;
  return shown;
}

/** "Open in Ask": the question Ask asked over the meeting's page, shown in Ask. */
export function showAsk(): void {
  if (state.ask?.onPage === undefined) return;
  set({ ask: offPage(state.ask) });
  startSources();
}

/** Whether every task in `ids` is filed on the meeting (ADR-0059), as its capture status says now; not when that cannot be read. */
async function filedOn(meeting: string, ids: readonly string[]): Promise<boolean> {
  try {
    const status = await meetingCommand({ operation: 'capture_status', context_ids: [meeting] }, 'desktop');
    const on = new Set(status.meetings[0]?.items.map(item => item.id) ?? []);
    return ids.every(id => on.has(id));
  } catch { return false; }
}

/** The answer that drafted a task, on this computer; undefined for one ECHO drafted from its meeting. */
export function answerOfTask(itemId: string, current: State = state): TimelineTurn | undefined {
  return current.timeline.turns.findLast(turn => turn.answer.follow_ups?.includes(itemId));
}

/** "See answer" on a card Ask added to a meeting: the answer that drafted it, in Ask. */
export function openAnswerOfTask(itemId: string): void {
  const turn = answerOfTask(itemId);
  if (!turn || askBusy()) return;
  if (sameScope(turn.scope, state.barScope)) showThread(threadIdOf(turn), turn.id, true);
  else void openThread(threadIdOf(turn), turn.id);
}

// ---- an answer's sources -----------------------------------------------------

/** The turn whose sources the pane's numbers are: the answer that came last, or the turn a number or source row was chosen in. */
export function activeTurn(current: State = state): TimelineTurn | undefined {
  const turn = turnOf(current.sources?.turn, current);
  return turn && subjectAccess(turn, checksOf(turn, current)) === 'same' ? turn : undefined;
}

/** The citations of that turn's answer. */
function answerSources(current: State = state): readonly AnswerSource[] {
  return activeTurn(current)?.answer.sources ?? [];
}

/**
 * That answer's sources, numbered from one as its page numbers them: each
 * document, meeting record or live item it cites, but one you can no longer read.
 */
export function answerGroups(current: State = state): SourceGroup[] {
  const turn = activeTurn(current);
  return turn ? turnGroups(turn.answer, checksOf(turn, current)) : [];
}

export function entriesInScope(scope: AskScope, current: State = state): readonly TimelineEntry[] {
  return current.timeline.entries.filter(turn => sameScope(turn.scope, scope));
}

/** Completed answers in the selected scope, in submission order. */
export function askThread(current: State = state): TimelineTurn[] {
  return current.timeline.turns.filter(turn => sameScope(turn.scope, current.barScope));
}

/** The turns Ask shows an answer of: the earlier one opened, then those in full; the one the pane's numbers are of first. */
function shownTurns(current: State = state): TimelineTurn[] {
  const view = current.ask;
  if (!view) return [];
  const turns = askThread(current);
  const shown = turns.filter(turn => (turn.id === view.opened || shownInFull(turn, turns, fullTurns(view))) && subjectAccess(turn, checksOf(turn, current)) === 'same');
  const active = activeTurn(current);
  return active && shown.includes(active) ? [active, ...shown.filter(turn => turn !== active)] : shown;
}

export const UNTITLED = 'Untitled meeting';

/** What a source is called: a meeting's title once its record is read, a file's name as a person says it. */
export function sourceName(source: AnswerSource, sources: SourcesState | null): string {
  if (source.kind === 'original') return documentName(source.label).name;
  if (source.kind !== 'record') return source.label;
  const read = sources?.records[source.record.record_sha256];
  return read && !read.loading && 'value' in read ? read.value.title ?? UNTITLED : source.label;
}

/** What the pane shows: one of the answer's numbered sources. */
export interface PaneTarget {
  /** Its citations, in the answer's order. */
  readonly sources: readonly AnswerSource[];
  /** Its group, and its number less one. */
  readonly group: SourceGroup;
  readonly number: number;
}

/** The pane's item, or null while it is closed. */
export function paneTarget(current: State = state): PaneTarget | null {
  const sources = current.sources;
  if (!sources || current.ask === null || sources.open === null) return null;
  const group = answerGroups(current)[sources.open];
  if (!group) return null;
  const all = answerSources(current);
  return { sources: group.indexes.map(index => all[index]!), group, number: sources.open };
}

/**
 * Open, in the pane: shown only once the answer came, and only for an item
 * with a page of its own in the app. While Ask works it is hidden, since
 * leaving Ask cancels it.
 */
export function fullPageOffered(current: State = state): boolean {
  const source = paneTarget(current)?.sources[0];
  return source !== undefined && current.ask !== null && !current.ask.asking && openerOf(source).page !== null;
}

/**
 * The atoms a record source cites, to light: those the chosen sentence cites,
 * or all of them when a row opened it.
 */
export function litAtoms(current: State, target: PaneTarget): ReadonlySet<string> {
  const atoms = (sources: readonly AnswerSource[]) => new Set(sources.flatMap(source => source.kind === 'record' ? [source.atom_id] : []));
  const answer = activeTurn(current)?.answer;
  if (!answer) return atoms(target.sources);
  const focused = answerSentences(answer).find(([id]) => id === current.sources?.focus)?.[1].citation_indexes ?? [];
  const cited = target.group.indexes.filter(index => focused.includes(index));
  const all = answerSources(current);
  return atoms(cited.length > 0 ? cited.map(index => all[index]!) : target.sources);
}

/**
 * Open: the pane's item on its own page, in place of Ask. A meeting opens on
 * the items the pane lit, by their atom ids. A follow-up opens its item page,
 * with the row the pane read while it reads it again. A project opens as the
 * sidebar opens it, and a tool opens Tools.
 */
export function openFullPage(): void {
  const target = paneTarget();
  const source = target?.sources[0];
  const page = source === undefined ? null : openerOf(source).page;
  if (!target || !source || page === null || state.concealed || !fullPageOffered()) return;
  if (page.kind === 'follow_up') {
    const read = state.sources?.followUps[page.item_id];
    const shown = read !== undefined && !read.loading && 'value' in read ? read.value : null;
    closeAsk();
    void openFollowUp(page.item_id, shown);
    return;
  }
  if (page.kind === 'tools') {
    closeAsk();
    openTools();
    return;
  }
  if (page.kind === 'project') {
    void openCitedProject(page.project_id, source.label);
    return;
  }
  const scope = activeTurn()?.answer.scope;
  const cited = [...litAtoms(state, target)];
  closeAsk();
  void openReader(page.ref, scope?.kind === 'project' ? { kind: 'project', project_id: scope.project_id } : { kind: 'all' }, undefined, cited);
}

/**
 * Open, on a project Ask cited (research tool contract v1): the project, in
 * place of Ask, as the sidebar opens it, from its row there. One past the
 * sidebar's pages is read on its own first, as the project on screen is, and
 * Ask stays until it is: one you can no longer open says so, by the name Ask
 * cited it by, as the sidebar says it of the project on screen, and any other
 * failure says why, over the answer, which stays. A reply that lands once you
 * left that answer, or asked again, is dropped.
 */
async function openCitedProject(project_id: string, label: string): Promise<void> {
  const account = expect();
  if (!account) return;
  const row = [...state.projects.items, ...state.archivedProjects.items].find(project => project.project_id === project_id);
  if (row) { closeAsk(); void openProject(row); return; }
  const seq = state.ask?.seq;
  const turn = state.sources?.turn;
  const result = await rpc('projects.read', { expect: account, project_id });
  const thread = state.ask;
  if (!sameAccount(account) || state.concealed || !thread || thread.seq !== seq || state.sources?.turn !== turn || thread.asking) return;
  if (result.ok) { closeAsk(); void openProject(result.value); return; }
  accountLost(result.failure);
  set({ toast: PROJECT_GONE.includes(result.failure.code) ? `You no longer have access to ${label}` : message(result.failure) });
}

/**
 * The pane's start for `turn`: closed, nothing of its passages read. Which
 * source lists are open stays, and so do the records and follow-ups already
 * read, for the turns that show them.
 */
function freshSources(turn: string | null): SourcesState {
  const before = state.sources;
  const settled = <T>(reads: Readonly<Record<string, Read<T>>> | undefined) => Object.fromEntries(Object.entries(reads ?? {}).filter(([, read]) => !read.loading));
  return { gen: ++seq, turn, open: null, focus: null, listed: before?.listed ?? [], records: settled(before?.records),
    followUps: settled(before?.followUps), evidence: null };
}

/**
 * What Ask shows came on screen (an answer, by default the latest turn): the
 * pane starts closed on its sources, and the approved records of what shows
 * are read one after another, so each chip can name its meeting. With no turn
 * to show, there is no pane.
 */
function startSources(turn: string | null = askThread().at(-1)?.id ?? null): void {
  if (turn === null) { set({ sources: null }); return; }
  const next = freshSources(turn);
  set({ sources: next });
  void readRecords(next.gen);
}

function sourcesAt(gen: number): SourcesState | null {
  return state.sources?.gen === gen && !state.concealed ? state.sources : null;
}

/** The approved records and follow-ups' rows (each source row's "owner · status") of what Ask shows, read one after another. */
async function readRecords(gen: number): Promise<void> {
  for (const source of shownTurns().flatMap(turn => turn.answer.sources)) {
    const sources = sourcesAt(gen);
    if (!sources) return;
    if (source.kind === 'record' && !sources.records[source.record.record_sha256]) await readRecord(gen, source.record, true);
    if (source.kind === 'follow_up' && !sources.followUps[source.item_id]) await readFollowUpRow(gen, source.item_id);
  }
}

/**
 * A follow-up's row, as Home reads it now (rows only, ADR-0033): who owns it
 * and its status. One the account can no longer see says
 * so; an account that is gone ends everything, as every read's does.
 */
async function readFollowUpRow(gen: number, item_id: string): Promise<void> {
  const account = expect();
  if (!account || !sourcesAt(gen)) return;
  const patch = (read: Read<OpenItemView>) => {
    const sources = sourcesAt(gen);
    if (sources) set({ sources: { ...sources, followUps: { ...sources.followUps, [item_id]: read } } });
  };
  patch({ loading: true });
  const read = await readOne(account, item_id);
  // Replies for another answer, another account, or that land while another app is in front, are dropped.
  if (!sameAccount(account)) return;
  patch('item' in read ? { loading: false, value: read.item } : { loading: false, failure: read.failure });
}

/** One approved record. A read the person did not ask for fails quietly, unless the account is gone. */
async function readRecord(gen: number, record: RecordRef, background: boolean): Promise<void> {
  const account = expect();
  if (!account || !sourcesAt(gen)) return;
  const patch = (read: Read<ApprovedRecord>) => {
    const sources = sourcesAt(gen);
    if (sources) set({ sources: { ...sources, records: { ...sources.records, [record.record_sha256]: read } } });
  };
  patch({ loading: true });
  const result = await rpc('ask.record', { expect: account, record });
  // Replies for another answer, or that land while another app is in front, are dropped.
  patch(result.ok ? { loading: false, value: result.value } : { loading: false, failure: result.failure });
  if (!result.ok && sourcesAt(gen) && (!background || ACCOUNT_GONE.includes(result.failure.code))) accountLost(result.failure);
}

/**
 * What the pane needs read for `source`, unless it already was: its record,
 * its passages, or its follow-up's row. A project, a person, a tool or a link
 * needs nothing read: the pane shows what Ask cited.
 */
function readPane(gen: number, source: AnswerSource): void {
  const sources = sourcesAt(gen);
  if (!sources) return;
  const stale = (read: Read<unknown> | undefined) => !read || (!read.loading && 'failure' in read);
  if (openerOf(source).pane === 'passages') void readEvidence(gen);
  else if (source.kind === 'record' && stale(sources.records[source.record.record_sha256])) void readRecord(gen, source.record, false);
  else if (source.kind === 'follow_up' && stale(sources.followUps[source.item_id])) void readFollowUpRow(gen, source.item_id);
}

/**
 * A source's number or row, in a turn: the pane opens beside the answer on
 * that source, read unless it already was. The source list keeps its explicit
 * open/closed choice. A sentence's or a row's number also names it.
 */
export function chooseSource(group: number, focus: string | null, turn: string | null): void {
  const sources = state.sources;
  const shown = turnOf(turn);
  const chosen = shown && subjectAccess(shown, checksOf(shown)) === 'same' ? turnGroups(shown.answer, checksOf(shown))[group] : undefined;
  const source = chosen ? shown!.answer.sources[chosen.indexes[0]!] : undefined;
  if (!sources || !shown || !source) return;
  set({ sources: { ...sources, turn: shown.id, open: group, focus, evidence: null } });
  readPane(sources.gen, source);
}

/** A turn's sources' line: opens or closes its rows. The pane stays as it is. */
export function toggleSourceList(turn: string | null): void {
  const sources = state.sources;
  if (!sources || turn === null) return;
  set({ sources: { ...sources, listed: sources.listed.includes(turn) ? sources.listed.filter(id => id !== turn) : [...sources.listed, turn] } });
}

/** External providers check current access when the person opens a cited link, or a follow-up's; main checks the link again. */
export async function openExternalSource(source: ExternalAnswerSource): Promise<boolean> {
  return !state.concealed && (await rpc('source.openExternal', { kind: source.kind, permalink: source.permalink })).ok;
}

/** × on the pane: it closes, and forgets the passages it read. */
export function closeSources(): void {
  const sources = state.sources;
  if (sources) set({ sources: { ...sources, open: null, focus: null, evidence: null } });
}

/** Passages read at once: each is its own client call. */
const EVIDENCE_READS_AT_ONCE = 3;

/** Where the pane's passages are read: in the scope of the answer its numbers are of, whatever question is on its way. */
function paneScope(): AskScope | null {
  return activeTurn()?.answer.scope ?? null;
}

/**
 * The cited passages of the original the pane shows, each a verified evidence
 * packet, read in order each time it is chosen, by their place in the answer.
 */
async function readEvidence(gen: number): Promise<void> {
  const account = expect();
  const target = paneTarget();
  const scope = paneScope();
  const sources = sourcesAt(gen);
  if (!account || !target || !scope || !sources) return;
  const passages = target.group.indexes.flatMap((place, at) => {
    const source = target.sources[at];
    return source?.kind === 'original' ? [[place, source.ref] as const] : [];
  });
  if (passages.length === 0) return;
  const mine = ++seq;
  set({ sources: { ...sources, evidence: { seq: mine, group: target.number, reads: Object.fromEntries(passages.map(([place]) => [place, { loading: true }])) } } });
  await inTurns(passages, EVIDENCE_READS_AT_ONCE, async ([place, ref]) => {
    // A pane that moved on, or another app in front, stops the rest.
    if (sourcesAt(gen)?.evidence?.seq !== mine) return;
    const result = await rpc('ask.source', { expect: account, scope, ref });
    // Replies for another source or answer, or that land while another app is in front, are dropped.
    const now = sourcesAt(gen);
    if (now?.evidence?.seq !== mine) return;
    set({ sources: { ...now, evidence: { ...now.evidence, reads: { ...now.evidence.reads,
      [place]: result.ok ? { loading: false, value: result.value } : { loading: false, failure: result.failure } } } } });
    if (!result.ok) accountLost(result.failure);
  });
}

/** Try again, on the original the pane shows: all its passages, read again. */
export function retryEvidence(): void {
  const sources = state.sources;
  if (sources && paneTarget()) void readEvidence(sources.gen);
}

/** Try again, on an approved record or a follow-up that could not be read. */
export function retryRecord(): void {
  const sources = state.sources;
  const source = paneTarget()?.sources[0];
  if (!sources || !source) return;
  if (source.kind === 'record') void readRecord(sources.gen, source.record, false);
  else if (source.kind === 'follow_up') void readFollowUpRow(sources.gen, source.item_id);
}

// ---- the bar: its text -----------------------------------------------------------

/** Typing in the bar: it only asks, so nothing is read while you type. */
export function setBarText(text: string): void {
  if (!state.timeline.loading) set({ barText: text });
}

/** Escape in the bar: the text goes; the page stays. */
export function clearBar(): void { if (!state.timeline.loading) emptyBar(); }

function emptyBar(): void {
  if (state.barText !== '') set({ barText: '' });
}

/** Return: asks the bar's scope, and the bar empties. */
export function submitBar(): void {
  const text = state.barText;
  if (text.trim() === '' || askBusy()) return;
  emptyBar();
  void ask(text, state.barScope);
}

/**
 * Another app is in front and the page is covered: a project, Only me, People
 * & invites, Tools, Home, a decision, follow-ups and an item's page, an answer
 * or an original. The bar's text is covered with it.
 */
export function pageCovered(current: State = state): boolean {
  const { route } = current;
  return current.concealed && (current.ask !== null || route.page === 'home' || route.page === 'decision' || route.page === 'follow-ups' || route.page === 'project' ||
    route.page === 'only-me' || current.reader !== null || followUpsShown(current) !== null ||
    (route.page === 'organization' && current.organization !== null) || (route.page === 'tools' && current.tools !== null));
}

/** What the chip names while its page is on screen: the project. */
export function chipName(current: State = state): string | null {
  const { route, barScope } = current;
  if (current.concealed) return null;
  return route.page === 'project' && barScope.kind === 'project' && barScope.project_id === route.project.project_id ? route.project.name : null;
}

// ---- the bar: what to ask -------------------------------------------------------

/**
 * The approved meetings ECHO shows for the bar's scope, newest first: Home's
 * decisions for all context; the page's own list, for a project.
 */
function shownMeetings(current: State): string[] {
  const scope = current.barScope;
  if (scope.kind === 'global') {
    const home = current.home;
    if (!home) return [];
    const dated = [
      ...(home.open?.send ?? []).map(send => ({ title: send.decision.title, at: send.decision.approved_at })),
      ...(home.open?.items ?? []).flatMap(item => (item.decision ? [{ title: item.decision.title, at: item.decision.approved_at }] : [])),
      ...home.reviews.filter(review => review.status === 'approved').map(review => ({ title: review.title, at: review.meeting_at ?? '' })),
    ];
    return dated.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).map(entry => entry.title);
  }
  const list = current.list;
  if (!list || list.scope.kind !== scope.kind || (list.scope.kind === 'project' && scope.kind === 'project' && list.scope.project_id !== scope.project_id)) return [];
  return list.items.filter(item => item.ref.kind === 'meeting').map(item => item.title);
}

/**
 * "Try asking": what the empty bar suggests in its scope. The questions you
 * asked there come first, from the timeline, newest first, each reopening its
 * turn (ADR-0047); then the meetings ECHO shows; then the question for any
 * week.
 */
export function barSuggestions(current: State = state): Suggestion[] {
  return suggestedQuestions(askedSuggestions(current.timeline.turns, current.barScope), shownMeetings(current), weekQuestion(current.barScope, chipName(current)));
}

/** The suggestions may show over the page: signed in, the bar empty, and no answer, reader, sheet or covered window over it. */
export function suggestionsShown(current: State = state): boolean {
  return !current.timeline.loading && Boolean(current.status?.signed_in) && current.barText === '' && !current.concealed && !current.ask && !current.reader && !sheetShown(current) &&
    !(current.compose && !current.compose.hidden);
}

/** A suggestion chosen: asked in the bar's scope, as if typed and sent. */
export function askSuggestion(question: string): void {
  if (askBusy()) return;
  emptyBar();
  void ask(question, state.barScope, true);
}

/** A suggestion chosen: one you asked opens Ask at its turn, opened, instead of asking again; any other is asked. */
export function pickSuggestion(suggestion: Suggestion): void {
  if (state.timeline.loading) return;
  if (suggestion.turn !== undefined && turnOf(suggestion.turn)) openTurn(suggestion.turn);
  else askSuggestion(suggestion.question);
}

// ---- capture -----------------------------------------------------------------

const NOTE_OR_FILE = 'Save this note before attaching a file.';
/**
 * A note has no size of its own; its text must fit the Authority's 1 MiB note
 * request, with room for the request's other fields and JSON escaping.
 */
const MAX_NOTE_BYTES = MAX_REQUEST_BYTES - 64 * 1024;
const TOO_LONG = 'This note is too long to send in one piece. Split it into notes under about 1 MB each, or attach it as a file.';

/** What main's quit guard was last told. */
let unresolvedTold = '';

/**
 * What main's quit guard, and its update_held, go by: a note, a file or a
 * project change (a create, and New project's adds, included) on its way, or
 * not yet confirmed either way.
 */
function unresolvedWork(): { unresolved: boolean; file?: true; change?: true } {
  const compose = state.compose;
  const saving = compose?.status === 'sending' || compose?.status === 'unknown' || compose?.status === 'checking';
  const sheet = state.sheet?.kind === 'new-project' ? state.sheet : null;
  const uploading = sheet?.files.some(file => file.status === 'saving' || file.status === 'checking' || file.status === 'unknown') === true;
  const changing = changeBlocked() || projectSettingsBlocked() || sheet?.create.status === 'sending' || sheet?.create.status === 'unknown' ||
    sheet?.picks.some(pick => pick.status === 'adding' || pick.status === 'unknown') === true;
  return {
    unresolved: saving || uploading || changing,
    ...(saving ? (compose.file ? { file: true } : {}) : uploading ? { file: true } : changing ? { change: true } : {}),
  };
}

/** Tells main's quit guard when what is unresolved changes. */
function unresolvedChanged(): void {
  const told = unresolvedWork();
  const key = JSON.stringify(told);
  if (key === unresolvedTold) return;
  unresolvedTold = key;
  void rpc('app.setUnresolved', told);
}

function setCompose(compose: ComposeState | null): void {
  set({ compose });
  unresolvedChanged();
}

/** A new capture: filed in this project and readable by its members, or in no project, only yours. */
function fresh(project: ProjectSummary | null): ComposeState {
  return {
    seq: ++seq, text: '', file: null, context: project, projects: project ? [project] : [], place: project ? 'projects' : 'none', onlyMe: false,
    picking: null, status: 'editing', requestId: crypto.randomUUID(), kept: false, hidden: false, confirmNew: false,
  };
}

/**
 * A request that will never be resent: the copy the client kept of its file
 * goes, so kept copies do not pile up (the client holds ten at most). Only
 * this computer's copy: a file that did arrive stays saved.
 */
function release(compose: ComposeState, account: Expect | null = expect()): void {
  if (compose.kept && account) void rpc('documents.abandon', { expect: account, request_id: compose.requestId });
}

/** The project on screen, if any. While another app is in front there is none: its page is covered. */
function onScreen(): ProjectSummary | null {
  return state.route.page === 'project' && !state.concealed && state.route.project.status === 'active' ? state.route.project : null;
}

/**
 * ⊕ and the sidebar's Capture: the draft comes back as it was, or a new
 * capture for the project on screen, even with the chip widened (asking
 * everything never picks who can read a capture).
 */
export function openCompose(): void {
  const current = state.compose;
  set({ toast: null });
  setCompose(current ? { ...current, hidden: false } : fresh(onScreen()));
}

/**
 * ⌘⇧E, from any app: the draft comes back as it was, or a new capture starts
 * in no project. Whatever page was left open never picks who can read it.
 */
export function openCapture(): void {
  const current = state.compose;
  // New project stays in front, as Capture would open under it. Files dropped on it go into its project.
  if (sheetShown()?.kind === 'new-project' || projectSettingsModal()) return;
  set({ toast: null });
  setCompose(current ? { ...current, hidden: false } : fresh(null));
}

/** Escape or Close hides the sheet and keeps the draft. */
export function closeCompose(): void {
  if (!state.compose || state.compose.status === 'sending' || state.compose.status === 'checking') return;
  closeProjects();
  setCompose({ ...state.compose, hidden: true, confirmNew: false, notice: undefined });
}

function locked(compose: ComposeState): boolean {
  return compose.status === 'sending' || compose.status === 'checking' || compose.status === 'unknown';
}

function editCompose(patch: Partial<ComposeState>): void {
  const compose = state.compose;
  if (!compose || locked(compose)) return;
  // Any change to what would be saved, for whom, or where it is filed, makes it a new request.
  const changesContent = 'text' in patch || 'file' in patch || 'projects' in patch || 'place' in patch || 'onlyMe' in patch;
  if (changesContent) release(compose);
  setCompose({ ...compose, notice: undefined, ...patch,
    ...(changesContent ? { requestId: crypto.randomUUID(), kept: false, status: 'editing' as const, failure: undefined } : {}) });
}

export function setComposeText(text: string): void { editCompose({ text }); }

/**
 * The place button: it opens the place list (your projects to tick, then No
 * project and Organization), and closes it again. Opening it changes nothing.
 */
export function openProjects(): void {
  const compose = state.compose;
  if (!compose || locked(compose)) return;
  if (compose.picking) { closeProjects(); return; }
  setCompose({ ...compose, picking: { place: compose.place, projects: compose.projects } });
}

/** Ticks a project in the place list, or unticks it: either way the place is a project choice. */
export function tickProject(project: ProjectSummary): void {
  const compose = state.compose;
  if (!compose?.picking || project.status !== 'active') return;
  const ticked = compose.projects.some(entry => entry.project_id === project.project_id);
  editCompose({ place: 'projects', projects: ticked ? compose.projects.filter(entry => entry.project_id !== project.project_id) : [...compose.projects, project] });
}

/**
 * No project or Organization, from the place list: chosen, they close it,
 * and no project stays ticked. Neither is filed in a project.
 */
export function choosePlace(place: 'none' | 'team'): void {
  const compose = state.compose;
  if (!compose || locked(compose)) return;
  if (compose.place === place && compose.projects.length === 0) setCompose({ ...compose, picking: null });
  else editCompose({ place, projects: [], picking: null });
}

/** Done, a click outside or Escape: closed with no project ticked, the place goes back to what it was before. */
export function closeProjects(): void {
  const compose = state.compose;
  if (!compose?.picking) return;
  if (!choosingProjects(compose)) setCompose({ ...compose, picking: null });
  else editCompose({ picking: null, place: compose.picking.place, projects: compose.picking.projects });
}

/** The Only me lock, on a project choice: on, only you can read it, and it stays filed in the projects ticked. */
export function toggleOnlyMe(): void {
  const compose = state.compose;
  if (compose?.place === 'projects') editCompose({ onlyMe: !compose.onlyMe });
}

/** A few project names, the short way: "tdk", "tdk and lin", "tdk, lin and 1 more". */
export function projectNames(projects: readonly ProjectSummary[]): string {
  const names = projects.map(project => project.name);
  return names.length <= 2 ? names.join(' and ') : `${names[0]}, ${names[1]} and ${names.length - 2} more`;
}

export function removeFile(): void { editCompose({ file: null }); }

/** The paperclip. A note and a file are never saved together. */
export async function attachFile(): Promise<void> {
  const compose = state.compose;
  if (!compose || locked(compose)) return;
  if (compose.text.trim() !== '') { setCompose({ ...compose, notice: NOTE_OR_FILE }); return; }
  const result = await rpc('dialog.openDocument', {});
  if (result.ok && result.value) editCompose({ file: result.value });
  else if (!result.ok && state.compose && !locked(state.compose)) setCompose({ ...state.compose, notice: message(result.failure) });
}

/** A project choice with none ticked: nothing to save yet. */
export function choosingProjects(compose: ComposeState): boolean {
  return compose.place === 'projects' && compose.projects.length === 0;
}

/** Only you can read it: no project, or a project choice under the Only me lock. */
export function onlyYou(compose: ComposeState): boolean {
  return compose.place === 'none' || (compose.place === 'projects' && compose.onlyMe);
}

/** A project moved to Archived after a draft started cannot be silently replaced with a different audience. */
function archivedComposeTarget(compose: ComposeState): ProjectSummary | null {
  // Home can hold only its first active page. Absence from that page says
  // nothing about a target chosen from a later page, so only a known archived
  // record (or the target's own current status) closes the admission path.
  // No project and Organization are filed in none, so only a project choice has one.
  const archived = new Set(state.archivedProjects.items.map(project => project.project_id));
  const unavailable = (project: ProjectSummary) => project.status === 'archived' || archived.has(project.project_id);
  return compose.place === 'projects' ? compose.projects.find(unavailable) ?? null : null;
}

/**
 * Who can read it (ADR-0049): one project's members, or several projects'
 * (sorted, so a resend is the identical request); only you, for no project
 * or a locked project choice; or everyone, for Organization.
 */
function audienceOf(compose: ComposeState): Audience {
  if (compose.place === 'team') return { kind: 'team' };
  if (onlyYou(compose) || compose.projects.length === 0) return { kind: 'only-me' };
  const ids = compose.projects.map(project => project.project_id).sort();
  return ids.length === 1 ? { kind: 'project', project_id: ids[0]! } : { kind: 'projects', project_ids: ids };
}

/** Where it is filed: the projects ticked, locked or not. No project and Organization are filed in none. */
function filedIn(compose: ComposeState): string[] {
  return compose.place === 'projects' ? compose.projects.map(project => project.project_id).sort() : [];
}

/** A document's extraction state, in the app's own words. */
export const EXTRACTION: Record<Extraction, string> = {
  extracting: 'Extracting text', ready: 'Text ready', partial: 'Partial text', no_text: 'No searchable text',
  encrypted: 'Encrypted · text unavailable', malformed: 'Unreadable document · text unavailable',
  limit_exceeded: 'Extraction limit reached', timed_out: 'Text extraction timed out', unsupported: 'Text unavailable',
  unavailable: 'Text unavailable',
};

/** Where a save in no project went: Only me, which its toast opens. */
const SAVED_FOR_YOU = 'Saved for you';

/**
 * Where a confirmed save went: "Saved to THERM", "Saved to THERM · only you",
 * "Saved for you" or "Shared with your organization"; and for a file how its
 * text is coming along.
 */
function savedLabel(compose: ComposeState, extraction: Extraction | undefined): string {
  const where = compose.place === 'team' ? 'Shared with your organization'
    : compose.place === 'projects' && compose.projects.length > 0 ? `Saved to ${projectNames(compose.projects)}${compose.onlyMe ? ' · only you' : ''}` : SAVED_FOR_YOU;
  return compose.file && extraction ? `${where} · ${EXTRACTION[extraction]}` : where;
}

/** A save in no project, which no project page shows, says it was saved for you, and a click opens Only me on it. */
export function toastOpensOnlyMe(toast: string): boolean {
  return toast === SAVED_FOR_YOU || toast.startsWith(`${SAVED_FOR_YOU} · `);
}

/**
 * The Authority confirmed it: the sheet closes itself, and the toast says
 * where it went. The list on screen that holds it is read again: Only me
 * holds every save only you can read, a project page what is filed in it.
 */
function saved(compose: ComposeState, extraction: Extraction | undefined): void {
  setCompose(null);
  set({ toast: savedLabel(compose, extraction) });
  const route = state.route;
  if (route.page === 'only-me' && audienceOf(compose).kind === 'only-me') refreshList({ kind: 'only-me' });
  if (route.page === 'project' && filedIn(compose).includes(route.project.project_id)) refreshList({ kind: 'project', project_id: route.project.project_id });
}

/** Save, or resend the exact same request after an unconfirmed outcome. */
export async function sendCompose(): Promise<void> {
  const account = expect();
  const compose = state.compose;
  if (!account || !compose || compose.status === 'sending' || compose.status === 'checking') return;
  if ((!compose.file && compose.text.trim() === '') || choosingProjects(compose)) return;
  const retrying = compose.status === 'unknown';
  // Retrying an accepted upload is not a new admission. Its immutable request
  // must reach the Authority even if the project was archived meanwhile.
  const archived = retrying ? null : archivedComposeTarget(compose);
  if (archived) {
    setCompose({ ...compose, notice: `${archived.name} is archived. Restore it or choose another project.` });
    return;
  }
  // Too long is said here, before anything is sent, not as a refusal.
  if (!compose.file && !retrying && new TextEncoder().encode(compose.text).length > MAX_NOTE_BYTES) {
    setCompose({ ...compose, notice: TOO_LONG });
    return;
  }
  // ⌘↩ from the place list saves: the list closes with what is ticked.
  setCompose({ ...compose, status: 'sending', picking: null, failure: undefined, confirmNew: false, notice: undefined });
  const audience = audienceOf(compose);
  const project_ids = filedIn(compose);
  const result = compose.file
    ? await sendDocument(account, compose.requestId, audience, retrying ? null : { file: compose.file, title: compose.file.name, project_ids })
    : await rpc('notes.submit', { expect: account, request_id: compose.requestId, text: compose.text, audience, project_ids });
  const current = state.compose;
  if (current?.seq !== compose.seq) return;
  if (!result.ok) {
    const unknown = outcomeUnknown(result.failure, retrying);
    setCompose({ ...current, status: unknown ? 'unknown' : 'error', failure: result.failure, hidden: false,
      kept: current.kept || (unknown && current.file !== null) });
    accountLost(result.failure);
    return;
  }
  saved(current, result.value.extraction);
}

/** After an unconfirmed outcome: ask the Authority whether it arrived. */
export async function checkCompose(): Promise<void> {
  const account = expect();
  const compose = state.compose;
  if (!account || !compose || compose.status !== 'unknown') return;
  setCompose({ ...compose, status: 'checking', confirmNew: false });
  const result = await rpc('writes.status', { expect: account, request_id: compose.requestId, kind: compose.file ? 'document' : 'note' });
  const current = state.compose;
  if (current?.seq !== compose.seq) return;
  if (result.ok && result.value.state === 'saved') { saved(current, result.value.extraction); return; }
  if (result.ok && result.value.state === 'not_saved') {
    // It never arrived: sending the same request again is safe.
    setCompose({ ...current, status: 'error', failure: { code: 'not_saved', retryable: true } });
    return;
  }
  setCompose({ ...current, status: 'unknown' });
}

/**
 * Start over while a save is unconfirmed asks once, then clears the note or
 * file. Where it goes, and its lock, stay as they were chosen.
 */
export function newCompose(): void {
  const compose = state.compose;
  if (!compose || compose.status === 'sending' || compose.status === 'checking') return;
  if (compose.status === 'unknown' && !compose.confirmNew) { setCompose({ ...compose, confirmNew: true }); return; }
  release(compose);
  setCompose({ ...fresh(compose.context), place: compose.place, projects: compose.projects, onlyMe: compose.onlyMe });
}

export function keepUnresolved(): void {
  if (state.compose) setCompose({ ...state.compose, confirmNew: false });
}

// ---- drops -------------------------------------------------------------------

const NOT_ATTACHED = 'The file was not attached.';

/** A drop can land: someone is signed in, no account sheet is up, and it is one file. */
export function canDrop(event: DragEvent): boolean {
  const items = event.dataTransfer?.items;
  return state.status?.signed_in === true && !sheetShown() && !projectSettingsModal() && items?.length === 1 && items[0]!.kind === 'file';
}

/**
 * A dropped file. On the open sheet it is attached, and where it goes stays;
 * on a project row it is captured into that project; anywhere else into the
 * project on screen, or in no project. A draft with words in it, or a save
 * not yet settled, is never changed: it comes back and says the file was not
 * attached.
 */
export async function acceptDrop(file: File, on: ProjectSummary | 'window' | 'sheet'): Promise<void> {
  if (!expect() || sheetShown() || projectSettingsModal()) return;
  const target = on === 'sheet' ? null : on === 'window' ? (state.route.page === 'project' ? state.route.project : null) : on;
  if (target?.status === 'archived') { set({ toast: 'Restore this project to add files or notes.' }); return; }
  const result = await dropFile(file);
  if (!expect() || sheetShown() || projectSettingsModal()) return;
  const current = state.compose;
  if (current && (locked(current) || current.text.trim() !== '')) {
    setCompose({ ...current, hidden: false, notice: locked(current) ? NOT_ATTACHED : `${NOT_ATTACHED} Save this note first.` });
    return;
  }
  if (on === 'sheet' && current && !current.hidden) {
    if (result.ok) editCompose({ file: result.value });
    else setCompose({ ...current, notice: message(result.failure) });
    return;
  }
  set({ toast: null });
  const project = on === 'window' || on === 'sheet' ? onScreen() : on;
  if (!result.ok) {
    setCompose(current ? { ...current, hidden: false, notice: message(result.failure) } : { ...fresh(project), notice: message(result.failure) });
    return;
  }
  // Nothing written yet: the drop starts over, for whoever the gesture says.
  if (current) release(current);
  setCompose({ ...fresh(project), file: result.value });
}

// ---- window ------------------------------------------------------------------------

export function toggleSidebar(): void {
  const open = !state.sidebarOpen;
  set({ sidebarOpen: open });
  try { localStorage.setItem(SIDEBAR_OPEN, String(open)); } catch { /* optional convenience */ }
}

// ---- the window: covered, seen, and back ------------------------------------------

/** The window is on screen (not hidden, minimized or covered by other windows), as main last said. */
let windowOnScreen = true;

/** The window can be seen: on screen, and not covered by another app in front. */
function canSee(): boolean { return windowOnScreen && !state.concealed; }
/** ECHO is coming back: what waited is read with the page, once the return's check says what moved. */
let comingBack = false;

/**
 * Where the window stands, as main says when it changes. Not in front: the
 * page is covered (the privacy cover), and its live reads stop; the change
 * check goes on, and so checks keep moving (R1; DSK-1). In front:
 * it uncovers. On screen and in front again: ECHO came back, and what shows
 * is read again (R4). Owed reads wait while the window cannot be seen (R6).
 * Answers the return's reads when it came back, else null.
 */
export function windowState(next: { onScreen: boolean; front: boolean }): Promise<void> | null {
  const back = next.onScreen && next.front && !canSee();
  if (back) comingBack = true;
  windowOnScreen = next.onScreen;
  if (!next.front && !state.concealed) conceal();
  else if (next.front && state.concealed) set({ concealed: false });
  settleOwed();
  return back ? freshness.cameBack() : null;
}

/**
 * Another app is in front: cover the window until ECHO is back. The bar keeps
 * its text, out of sight over a covered page.
 */
function conceal(): void {
  // The source pane closes and forgets what it read; the records are read again on return.
  const reading = state.sources !== null;
  // People closes, as the sidebar's rows must take a drop; unless a change in it is on its way.
  const people = state.sheet?.kind === 'people' && !memberChangeSending();
  // New project stays: files are dropped on it from other apps.
  // People & invites closes what is open in it, and an invitation just saved is no longer offered back (its Undo ends).
  set({
    concealed: true, ...(reading ? { sources: { ...state.sources!, gen: ++seq, open: null, focus: null, records: {}, followUps: {}, evidence: null } } : {}),
    ...(people ? { sheet: null } : {}), ...(state.reader ? { reader: { ...state.reader, menu: 'closed' as const } } : {}),
    ...(state.organization ? { organization: { ...state.organization, menu: null, confirm: null, saved: null } } : {}),
  });
}

/**
 * A part of what shows that a moved area, or coming back, reads again: the
 * areas whose move it shows, whether it shows now, whether a read or change of
 * its own is on its way, and its quiet read (`back`: ECHO came back, so Home
 * reads every row live again).
 */
interface Surface {
  readonly areas: readonly freshness.ScreenArea[];
  shows(): boolean;
  busy?(): boolean;
  read(back: boolean): Promise<unknown>;
}

const topView = () => { const view = followUpShown(); return view?.kind === 'list' || view?.kind === 'item' ? view : null; };
/** The decision opened from a meeting's follow-ups, while it shows over them. */
const decisionView = () => { const view = followUpShown(); return view?.kind === 'decision' && state.decision?.seq === view.seq ? state.decision : null; };
const projectShown = () => (state.route.page === 'project' ? state.route.project : null);

const SURFACES: readonly Surface[] = [
  // Home, and the decision page over it: their rows, and the decision's check (only new rows read live, but on a return).
  // Sign-in can finish behind the browser, before Home has loaded. Returning must also read that uninitialized Home.
  { areas: ['follow_ups', 'reviews'], shows: () => state.route.page === 'home' || state.route.page === 'decision', read: back => loadHome(back) },
  // Home's altitudes: your projects' follow-ups, and the live titles of the project or person it is zoomed on.
  { areas: ['follow_ups'], shows: () => state.route.page === 'home', read: () => loadAltitude() },
  // The decision page's records: each finished check's follow-ups.
  { areas: ['follow_ups'], shows: () => state.route.page === 'decision' && (state.decision?.runs.length ?? 0) > 0, read: () => loadRecordLines(state.decision!) },
  { areas: ['reviews'], shows: () => state.route.page === 'decision' && state.decision !== null,
    busy: () => Boolean(state.decision?.loading || state.decision?.busy || state.decision?.unknown),
    read: () => readDecision(state.decision!.seq, state.decision!.approval_id, true) },
  // A decision opened from a meeting's follow-ups: its review, then its records' checks (away from Home, by the runs list) and
  // their follow-ups.
  { areas: ['follow_ups', 'reviews'], shows: () => decisionView() !== null,
    busy: () => Boolean(decisionView()?.loading || decisionView()?.busy || decisionView()?.unknown),
    read: () => readDecision(decisionView()!.seq, decisionView()!.approval_id, true) },
  // The follow-ups view on screen: those under it, and the page under them all, read again when they show.
  { areas: ['follow_ups'], shows: () => topView() !== null, busy: () => Boolean(topView()?.loading || topView()?.busy), read: () => rereadViews() },
  { areas: ['follow_ups'], shows: () => projectShown() !== null, read: () => loadLine('projectLine', 'project', projectShown()!.project_id) },
  // The meeting line the reader shows: its follow-ups, and its check's stage, which moves the reviews when it starts, fails or
  // ends (DSK-1).
  { areas: ['follow_ups', 'reviews'], shows: () => impactLineShown() !== null,
    read: () => loadLine('impactLine', impactLineShown()!.scope, impactLineShown()!.id) },
  // The page itself, on a return: a project's feed and members, Only me, Tools, People & invites, a sidebar whose read failed.
  { areas: [], shows: () => projectShown() !== null, read: () => Promise.all([loadList('quiet'),
    state.roster?.projectId === projectShown()?.project_id ? loadRoster(state.roster!.projectId) : null]) },
  { areas: [], shows: () => state.route.page === 'only-me', read: () => loadList('quiet') },
  { areas: [], shows: () => state.route.page === 'tools', read: () => loadToolList(true) },
  { areas: [], shows: () => state.route.page === 'organization', read: () => loadEmployees() },
  { areas: [], shows: () => Boolean(state.projects.failure || state.archivedProjects.failure), read: () => refreshSidebar() },
  { areas: [], shows: () => true, read: async () => {
    // The answer's records are read again: another app in front forgot them.
    if (state.sources) await readRecords(state.sources.gen);
  } },
];

/** The meeting line the reader shows. The decision page keeps a line per record of its own. */
function impactLineShown(): ItemsLine | null {
  const line = state.impactLine;
  return line && state.reader?.ref.kind === 'meeting' && state.reader.ref.id === line.id ? line : null;
}

/** Surfaces owed a read, and whether for a return; and those whose read is on its way. */
const owed = new Map<Surface, boolean>();
const reading = new Set<Surface>();

/** What shows of the moved areas (and, coming back, all that shows) is owed one quiet read each. */
function owe({ back, areas }: { readonly back: boolean; readonly areas: readonly freshness.ScreenArea[] }): void {
  if (back) comingBack = false;
  if (!expect()) return;
  for (const surface of SURFACES) {
    if ((back || surface.areas.some(area => areas.includes(area))) && surface.shows()) owed.set(surface, back || owed.get(surface) === true);
  }
  settleOwed();
}

/**
 * Owed reads run once the window can be seen (R6) and nothing of their own is
 * on its way (its reply may predate what moved), one at a time each; owed
 * again meanwhile, it runs once more after. Coming back, they wait for the
 * return's own, so each is read once (R4). One that no longer shows is let
 * go: opening it reads it. Every state change looks again.
 */
function settleOwed(): void {
  if (owed.size === 0 || !canSee() || comingBack) return;
  for (const [surface, back] of owed) {
    if (reading.has(surface) || surface.busy?.()) continue;
    owed.delete(surface);
    if (!surface.shows()) continue;
    reading.add(surface);
    void surface.read(back).finally(() => { reading.delete(surface); settleOwed(); });
  }
}

/** The follow-ups view on screen read again, rows only (then live what it newly lacks); those under it once they show. */
async function rereadViews(): Promise<void> {
  const stack = followUpsShown();
  const top = topView();
  if (!stack || !top) return;
  const last = stack.views.length - 1;
  set({ followUps: { ...stack, changed: true, views: stack.views.map((view, index) => (index < last ? { ...view, stale: true } : view)) } });
  if (top.kind === 'list') await readList(top.seq, top.reads.length === 0 ? 'first' : 'again');
  else if (!top.gone) await readItem(top.seq);
}

/**
 * Checks in as an account (DSK-1): the Authority starts its oldest queued impact check, unless another of its checks runs.
 * Sent after each change check that reached the Authority, as that check's account, and on Try again; the host pins it to
 * that account. Quiet: what it started shows as the reviews move, and it never throws.
 */
async function checkIn(account: Expect | null = expect()): Promise<void> {
  if (!account) return;
  try {
    await rpc('runs', { expect: account, request: { schema_version: 1, operation: 'next' } });
  } catch { /* quiet: the next check-in asks again */ }
}

freshness.configure({
  account: expect, seen: canSee, status: refreshStatus, readProjects, refreshSidebar, readItem: readOne, owe, accountLost, readActivity, checkIn,
  readRows: async (account, query) => {
    const read = await readItems(account, { scope: 'involved', read: 'rows', ...query }, null, Number.POSITIVE_INFINITY);
    return read.ok ? read.pages.flatMap(page => page.items) : null;
  },
  itemShown: () => { const view = followUpShown(); return view?.kind === 'item' ? view.item_id : null; },
});

// ---- Home: what needs you ---------------------------------------------------------

/** What a live read brought of an item, for you: what it says now, and how that read went. */
type LivePart = Pick<OpenItemView, 'reach' | 'current'>;
/**
 * Live parts by item: a view's, kept apart from its rows and written only by live reads, so a rows read never loses one and a
 * slower live read never undoes a row (B1).
 */
type LiveParts = Readonly<Record<string, LivePart>>;
/** A live read that failed for want of an answer: ECHO couldn't read the item just now (an outage, never lost access). */
const UNREAD: LivePart = { reach: 'unavailable' };

function livePart(item: OpenItemView): LivePart {
  return item.current === undefined ? { reach: item.reach } : { reach: item.reach, current: item.current };
}
function liveParts(items: readonly OpenItemView[]): Record<string, LivePart> {
  return Object.fromEntries(items.map(item => [item.item_id, livePart(item)]));
}

/** A row as it shows: ECHO's fields as last read, with what a live read last brought of it. */
export function shownItem(item: OpenItemView, live: LiveParts): OpenItemView {
  const part = live[item.item_id];
  if (!part) return item;
  const { current: _current, ...rest } = item;
  return { ...rest, ...part };
}

/** A row ECHO reads live in its tool and has not yet: a document's, never a meeting action's (ECHO's own words). */
export function awaitingLive(item: OpenItemView): boolean {
  return item.kind !== 'action' && item.reach === 'not_read';
}

/**
 * One row on Home (open items and Home v1, section 8; R63). `approve`: a
 * meeting's decisions wait for you. `send`: a meeting you approved has
 * follow-ups not sent yet. `update`: a follow-up waits on you. `failed`: the
 * impact check did not finish. `checking`: it is on its way. Every item row
 * opens the item's page (F5).
 */
export type NeedRow =
  | { kind: 'approve'; review: PersonMeetingReviewV2 }
  | { kind: 'checking'; review: PersonMeetingReviewV2; run?: PersonRunV1 }
  | { kind: 'failed'; review: PersonMeetingReviewV2; run: PersonRunV1 }
  | { kind: 'send'; send: HomeView['send'][number] }
  /** A follow-up of yours from a chat, not sent yet (ADR-0053): a Send row of its own, which opens its page. */
  | { kind: 'send'; item: OpenItemView }
  | { kind: 'update'; item: OpenItemView };
interface HomeState {
  seq: number;
  loading: boolean;
  /** At least one whole rows load has settled for this account, including reviews and runs. */
  settled: boolean;
  failure?: Failure;
  /** Each part keeps its last good value when a later read of it fails. */
  reviews: readonly PersonMeetingReviewV2[];
  runs: readonly PersonRunV1[];
  /** What waits on you, as its last rows read answered it. */
  open: HomeView | null;
  /** What live reads brought of those rows. */
  live: LiveParts;
  /** A live read of what waits on you is on its way: rows it has not filled yet say so faintly. */
  reading: boolean;
}

type ReviewOpen = PersonReviewResultsV1['review_open'];
/**
 * Where one decision or action goes: null = not kept, otherwise its projects (sorted) and the Only me lock. No project is
 * Only me, always locked; projects with the lock are where it is filed for you alone (ADR-0049).
 */
export type Destination = { readonly projects: readonly string[]; readonly private: boolean } | null;
/** Only me: in no project, and only you read it. */
export const ONLY_ME: NonNullable<Destination> = Object.freeze({ projects: Object.freeze([]) as readonly string[], private: true });
/** A destination as the card keeps it: its projects sorted, and Only me whenever it names none. */
function destinationOf(projects: readonly string[], isPrivate: boolean): NonNullable<Destination> {
  return projects.length === 0 ? ONLY_ME : { projects: [...projects].sort(), private: isPrivate };
}
/** Where a review says an item or a record went: not kept (null), or its projects and `private` as the route said them. */
export function destinationFrom(value: { readonly project_ids: readonly string[] | null; readonly private?: true }): Destination {
  return value.project_ids === null ? null : destinationOf(value.project_ids, value.private === true);
}
/** Whether a destination is filed in projects for you alone: the lock, pressed while projects are ticked. */
function keptPrivate(destination: Destination): boolean {
  return destination !== null && destination.projects.length > 0 && destination.private;
}
/** One record's follow-ups counted on the decision page, by its check. */
interface RecordLine { summary: OpenItemsView['summary'] | null; stage: PersonImpactStageV1 | null }

/**
 * The decision open from Home, or from a meeting's follow-ups: what was proposed, where each decision and action goes,
 * and, once approved, what each of its records changed.
 */
export interface DecisionState {
  /** The proposal's own id; each published record has its own. Opened from a record's follow-ups, that record's id until read. */
  approval_id: string;
  seq: number;
  loading: boolean;
  failure?: string;
  open: ReviewOpen | null;
  /** The card's idempotency key: one per opening. */
  command: string;
  /** Each decision's and action's destination, by signal id. */
  routes: Readonly<Record<string, Destination>>;
  /** Each proposed owner as typed, by action signal id. */
  owners: Readonly<Record<string, string>>;
  busy: boolean;
  /** The approve or reject may have arrived: the choices are locked, and a resend repeats them. */
  unknown?: boolean;
  /** The impact checks of an approved decision, one per published record. */
  runs: readonly PersonRunV1[];
  /** Each finished check's follow-ups line, by its run. */
  lines: Readonly<Record<string, RecordLine>>;
}

/**
 * Rows that wait on you first; what is on its way last. A check that did not
 * finish (Retry) comes right after the decisions to approve: it needs you, and
 * further down a long Home would hide it. Every item that waits on you is an
 * Update row, in the order Home read them.
 * An approval's checks are its records' runs, one per destination: a meeting
 * makes one row, failed when any check did not finish, else checking while
 * any is on its way.
 */
export function needRows(reviews: readonly PersonMeetingReviewV2[], runs: readonly PersonRunV1[], open: HomeView | null): NeedRow[] {
  const byRecord = new Map(runs.map(run => [run.event_ref, run]));
  const approve: NeedRow[] = [];
  const failed: NeedRow[] = [];
  const checking: NeedRow[] = [];
  for (const review of reviews) {
    if (review.status === 'pending') { approve.push({ kind: 'approve', review }); continue; }
    if (review.status !== 'approved' && review.status !== 'publishing') continue;
    const checks = review.records.flatMap(record => { const run = byRecord.get(record.approval_id); return run ? [run] : []; });
    if (checks.length === 0) {
      // The publisher queues the runs only after the approved records are written.
      if (review.status === 'publishing') checking.push({ kind: 'checking', review });
      continue;
    }
    // A finished check makes no row of its own: what it found comes from `home`.
    const stopped = checks.find(run => run.state === 'failed');
    const going = checks.find(run => run.state === 'pending' || run.state === 'running');
    if (stopped) failed.push({ kind: 'failed', review, run: stopped });
    else if (going) checking.push({ kind: 'checking', review, run: going });
  }
  return [
    ...approve, ...failed,
    ...(open?.send ?? []).map(send => ({ kind: 'send' as const, send })),
    ...(open?.drafts ?? []).map((item): NeedRow => ({ kind: 'send', item })),
    ...(open?.items ?? []).map((item): NeedRow => ({ kind: 'update', item })),
    ...checking,
  ];
}

/**
 * What a row asks of you, as Home's top groups it (One place to look v1):
 * Approve, Retry (a check that did not finish), Send, and Update (a follow-up
 * that waits on you). Checking is on its way and asks nothing yet, so it never
 * opens a list.
 */
export type NeedCategory = 'approve' | 'retry' | 'send' | 'update';
const CATEGORIES = ['approve', 'retry', 'send', 'update', 'checking'] as const;

export function categoryOf(row: NeedRow): NeedCategory | 'checking' {
  return row.kind === 'failed' ? 'retry' : row.kind;
}

/**
 * When a row's age counts from: a meeting to approve, when it met (the
 * reviews say no more); a check, its run's last move; a Send, when its check
 * finished; a follow-up, when it last moved (sent, handed on, set or made).
 */
export function needAt(row: NeedRow): string | null {
  switch (row.kind) {
    case 'approve': return row.review.meeting_at;
    case 'checking': return row.run?.updated_at ?? null;
    case 'failed': return row.run.updated_at;
    case 'send': return 'send' in row ? row.send.finished_at : freshness.changedAt(row.item);
    default: return freshness.changedAt(row.item);
  }
}

/** One kind of what needs you on Home's top: its rows, the newest first. */
export interface HomeCategory { category: NeedCategory | 'checking'; rows: NeedRow[] }

/**
 * Home's rows by what they ask of you, in Home's order: Approve, Retry, Send,
 * Update, then Checking; a kind with no rows is left out. Meetings keep the
 * reviews' own order, the newest first; the others go newest first by when
 * they last moved.
 */
export function homeCategories(rows: readonly NeedRow[]): HomeCategory[] {
  const moved = (row: NeedRow) => Date.parse(needAt(row) ?? '') || 0;
  return CATEGORIES.flatMap(category => {
    const these = rows.filter(row => categoryOf(row) === category);
    const newest = category === 'approve' || category === 'checking' ? these : [...these].sort((a, b) => moved(b) - moved(a));
    return newest.length === 0 ? [] : [{ category, rows: newest }];
  });
}

/** A load of Home's altitudes is the last account's, or an earlier one's, once this moves on. */
let altitudeToken = 0;
let altitudeLoading: { key: string; done: Promise<void> } | null = null;
/** A fresh read was asked for and has not finished: the next load reads everything again, whatever asked for it. */
let altitudeOwed = false;
let settleTimer: ReturnType<typeof setTimeout> | null = null;
/** How long My projects keeps your list's order on its first open while its reads come in. */
const SETTLE_MS = 1_500;
/** Your projects have been read since this account signed in: until then a remembered project is not "gone". */
let projectsKnown = false;

/** Your projects as Home's altitudes see them: the sidebar's list when it holds them all, else every page, read for Home. */
export function altitudeProjects(current: State = state): readonly ProjectSummary[] {
  return current.projects.next === null ? current.projects.items : current.altitude.list ?? current.projects.items;
}

let listToken = 0;
/** The token of the read of every page on its way; it still counts while it is `listToken`. */
let listReading: number | null = null;

/** Every page of your projects, read for Home; a failure is kept to say so. False when a newer read or another account took over. */
async function readWholeList(account: Expect, current: () => boolean): Promise<boolean> {
  const token = ++listToken;
  listReading = token;
  const still = () => token === listToken && current();
  const read = await readProjectPages(account, 'active', Number.POSITIVE_INFINITY, still);
  if (listReading === token) listReading = null;
  if (!still() || read === null) return false;
  // A failed read keeps the copy Home had (it still shows those projects) and says it could not read them all.
  set({ altitude: read.ok
    ? { ...state.altitude, list: read.pages.flatMap(page => page.items), listFailure: null, listStale: false }
    : { ...state.altitude, listFailure: read.failure } });
  return true;
}

/** Your projects moved while the sidebar shows only its first pages: Home's whole list again, then what it changed. */
async function readAltitudeList(): Promise<void> {
  const account = expect();
  if (!account || !(await readWholeList(account, () => sameAccount(account)))) return;
  if (followFocus() || altitudeProjects().some(project => !state.altitude.reads[project.project_id])) void loadAltitude(false);
}

/**
 * Home's copy of every page, with a change made here (a project renamed, made,
 * restored, archived or left). A read of every page on its way may predate the
 * change, so it no longer counts; what else it carried (a project you joined
 * meanwhile) is read again, as a change to your projects is: now on Home, else
 * on Home's next load.
 */
function changeAltitudeList(list: ProjectSummary[] | null): void {
  const overtaken = listReading === listToken;
  listToken += 1;
  set({ altitude: { ...state.altitude, list, ...(overtaken && list !== null && state.route.page !== 'home' ? { listStale: true } : {}) } });
  if (overtaken && state.route.page === 'home') void readAltitudeList();
}

/**
 * A project left your list here (you left or archived it): it goes from what
 * Home read and from its copy of your projects, and Home zoomed on it goes to
 * My projects.
 */
function projectLeftHere(projectId: string): void {
  const { [projectId]: _left, ...reads } = state.altitude.reads;
  const focus = state.altitude.project_id === projectId;
  set({ altitude: {
    ...state.altitude, reads,
    ...(focus ? { project_id: null, level: state.altitude.level === 'project' ? 'projects' as const : state.altitude.level } : {}),
  } });
  // A read of every page already on its way may still hold this project.
  changeAltitudeList(state.altitude.list?.filter(project => project.project_id !== projectId) ?? null);
}

/** Your whole list, once Home knows it: only a project missing from the whole list is gone. */
function wholeList(): readonly ProjectSummary[] | null {
  if (!projectsKnown) return null;
  return state.projects.next === null ? state.projects.items : state.altitude.list;
}

/** Zoomed on a project no longer on your list, Home goes to My projects (zoomed on a person, it forgets it). True when it moved. */
function followFocus(): boolean {
  const list = wholeList();
  const { project_id } = state.altitude;
  if (list === null || project_id === null || list.some(project => project.project_id === project_id)) return false;
  set({ altitude: { ...state.altitude, project_id: null, level: state.altitude.level === 'project' ? 'projects' as const : state.altitude.level } });
  return true;
}

/**
 * Home zooms to `level`: on a project or a person when given one, else the
 * last it zoomed on, and out of any kind's list. Each altitude reads what it
 * has not read yet (Home altitude v1).
 */
export function zoomTo(level: AltLevel, target: { project_id?: string; membership_id?: string; name?: string } = {}): void {
  set({ altitude: {
    ...state.altitude, level, category: null, project_id: target.project_id ?? state.altitude.project_id,
    membership_id: target.membership_id ?? state.altitude.membership_id, name: target.name ?? state.altitude.name,
  } });
  void loadAltitude(false);
}

/** Home zooms into one kind of what needs you: its list, at the top's altitude (One place to look v1). It reads nothing new. */
export function openCategory(category: NeedCategory): void {
  set({ altitude: { ...state.altitude, level: 'projects', category } });
}

/**
 * One level out: a person to their project, a project to My projects, a
 * kind's list to the top. False at the top, which goes nowhere.
 */
export function zoomOut(): boolean {
  const { level, project_id, category } = state.altitude;
  if (level === 'person') { zoomTo(project_id === null ? 'projects' : 'project'); return true; }
  if (level === 'project') { zoomTo('projects'); return true; }
  if (category !== null) { set({ altitude: { ...state.altitude, category: null } }); return true; }
  return false;
}

/** Runs `work` over `items`, at most `at` at a time. */
async function inTurns<T>(items: readonly T[], at: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(at, items.length) }, async () => { while (next < items.length) await work(items[next++]!); }));
}

function setRead(project_id: string, read: Partial<ProjectRead>): void {
  const before = state.altitude.reads[project_id] ?? { loading: false, counts: null, active: [], all: null, reading: false };
  set({ altitude: { ...state.altitude, reads: { ...state.altitude.reads, [project_id]: { ...before, ...read } } } });
}

function addLive(items: readonly OpenItemView[]): void {
  set({ altitude: { ...state.altitude, live: { ...state.altitude.live, ...liveParts(items) } } });
}

/** My projects groups and sorts its rows from now on: its first reads came in, or took long enough. */
function settle(): void {
  if (settleTimer !== null) { clearTimeout(settleTimer); settleTimer = null; }
  if (!state.altitude.settled) set({ altitude: { ...state.altitude, settled: true } });
}

/**
 * What Home's altitude shows, read. Fresh (Home shown again, a return, a
 * change): every project's counts and waiting follow-ups again, and a
 * person's live; never joined to a load on its way, whose reads may predate
 * the change. Otherwise (a zoom), only what is new: projects not read yet,
 * and the project zoomed into. A project zoomed into reads all its follow-ups,
 * then its waiting ones live; a person's are read live one by one, every
 * one, a few at a time, from projects still on your list. When the sidebar shows
 * only its first pages, Home reads every page. A newer load, or another
 * account, stops an older one at its next project.
 */
export function loadAltitude(fresh = true): Promise<void> {
  const account = expect();
  if (!account) return Promise.resolve();
  followFocus();
  const { level, project_id, membership_id } = state.altitude;
  altitudeOwed ||= fresh;
  const again = altitudeOwed;
  // A load on its way is joined only for the same zoom over the same projects: one that just joined your list is read.
  const key = [level, project_id, membership_id, ...altitudeProjects().map(project => project.project_id)].join(' ');
  if (!again && altitudeLoading?.key === key) return altitudeLoading.done;
  const token = ++altitudeToken;
  const mine = () => token === altitudeToken && sameAccount(account);
  const run = async () => {
    if (state.projects.next !== null && (again || state.altitude.list === null || state.altitude.listStale)) {
      await readWholeList(account, mine);
      if (!mine()) return;
      followFocus();
    }
    const listed = altitudeProjects().map(project => project.project_id);
    // Nothing to read yet (your projects are still on their way): My projects keeps its order until they come.
    if (listed.length > 0 && !state.altitude.settled && settleTimer === null) settleTimer = setTimeout(settle, SETTLE_MS);
    const zoomed = state.altitude.level === 'project' ? state.altitude.project_id : null;
    // Due: everything on a fresh read; else the project zoomed into, and any not read, failed, or cut short by a newer load.
    const due = listed.filter(id => {
      const read = state.altitude.reads[id];
      return again || id === zoomed || !read || read.failure !== undefined || read.loading;
    });
    await inTurns(due, PROJECT_READS_AT_ONCE, async id => {
      if (!mine()) return;
      const focus = id === zoomed;
      setRead(id, { loading: true, ...(focus ? { reading: true } : {}) });
      const [counts, active, all] = await Promise.all([
        readItems(account, { scope: 'project', id, read: 'counts' }, null, 1),
        readItems(account, { scope: 'project', id, read: 'rows', states: ['unsent', 'open'] }, null, Number.POSITIVE_INFINITY, mine),
        focus ? readItems(account, { scope: 'project', id, read: 'rows', states: ['unsent', 'open', 'done'] }, null, Number.POSITIVE_INFINITY, mine) : null,
      ]);
      if (!mine()) return;
      const failed = [counts, active, all].find(read => read !== null && !read.ok);
      if (failed && !failed.ok) { setRead(id, { loading: false, reading: false, failure: failed.failure }); return; }
      const rows = (read: typeof active) => (read.ok ? read.pages.flatMap(page => page.items) : []);
      // Only the project zoomed into keeps its done follow-ups: another's would go stale here, unread again.
      setRead(id, {
        loading: false, failure: undefined, counts: counts.ok ? counts.last.summary : null, active: rows(active), all: all ? rows(all) : null,
        ...(focus ? {} : { reading: false }),
      });
      if (!focus) return;
      // Then what its waiting follow-ups say now in their tools: the first page, as the project's follow-ups list reads it.
      const now = await readItems(account, { scope: 'project', id, states: ['unsent', 'open'] }, null, 1);
      if (!mine()) return;
      if (now.ok) addLive(now.pages.flatMap(page => page.items));
      setRead(id, { reading: false });
    });
    if (!mine()) return;
    if (state.altitude.level === 'person' && membership_id !== null) {
      const theirs = listed.flatMap(id => state.altitude.reads[id]?.active ?? [])
        .filter(item => item.owner.membership_id === membership_id && !unowned(item) && item.kind !== 'action');
      // Every one of theirs, once, however often Home zooms on them.
      const unread = [...new Map(theirs.map(item => [item.item_id, item])).values()]
        .filter(item => again || !state.altitude.live[item.item_id]);
      set({ altitude: { ...state.altitude, reading: unread.length > 0 } });
      await inTurns(unread, PROJECT_READS_AT_ONCE, async item => {
        if (!mine()) return;
        const read = await readOne(account, item.item_id, true);
        if (mine()) addLive([liveRead(item, read)]);
      });
      if (!mine()) return;
      set({ altitude: { ...state.altitude, reading: false } });
    }
    altitudeOwed = false;
    if (listed.length > 0) settle();
  };
  // Started after it is known as the load on its way, so a load asked for meanwhile can join it.
  const done = Promise.resolve().then(run);
  altitudeLoading = { key, done };
  void done.finally(() => { if (altitudeLoading?.done === done) altitudeLoading = null; });
  return done;
}

/** What one live read brought of an item; ECHO couldn't read it just now when the read failed. */
function liveRead(item: OpenItemView, read: OneRead): OpenItemView {
  return 'item' in read ? read.item : { ...item, ...UNREAD };
}

/** Home's rows, each item as it shows: its last row, with what a live read brought of it. */
export function homeRows(current: State = state): NeedRow[] {
  const home = current.home;
  if (!home) return [];
  const open = home.open && { ...home.open, items: home.open.items.map(item => shownItem(item, home.live)) };
  return needRows(home.reviews, home.runs, open);
}

/** Rows that wait on you: Home's head and the sidebar's badge. What is on its way is not counted. */
export function needsCount(current: State = state): number {
  return homeRows(current).filter(row => row.kind !== 'checking').length;
}

/** Home while its reads are still for it: signed in, Home or the decision page the page, follow-ups over them or not. */
function homeShown(mine?: number): HomeState | null {
  const home = state.home;
  return home && !state.concealed && state.status?.signed_in && (state.route.page === 'home' || state.route.page === 'decision') && (mine === undefined || home.seq === mine) ? home : null;
}

/** Home itself shows, with nothing over it: only then is what waits on you read live, each row opened in its tool. */
function homeInSight(): boolean {
  return homeShown() !== null && state.route.page === 'home' && followUpsShown() === null;
}

/** The Home load on its way, if any; one more is owed after it when `homeAgain`. */
let homeLoading: Promise<void> | null = null;
let homeAgain = false;
/** A load asked to read every row live, and no load has yet. */
let homeFresh = false;
/** Bumped on an account change, so an older load neither clears nor repeats a newer one. */
let homeToken = 0;

/**
 * Home: what waits on you. Read when Home opens, when the window comes
 * forward, and after a decision or a Send; read again when the change check
 * says the reviews moved, as they do when one of your checks starts, fails or
 * ends (DSK-1). A load asked for while one is on its way joins it, and one
 * more load runs after it, never more.
 * Back on Home after a change (`fresh` false), only the rows that newly lack
 * a live part are read live.
 */
export function loadHome(fresh = true): Promise<void> {
  homeFresh ||= fresh;
  if (homeLoading) { homeAgain = true; return homeLoading; }
  const token = ++homeToken;
  homeLoading = (async () => {
    try {
      do {
        homeAgain = false;
        const live = homeFresh;
        homeFresh = false;
        await loadHomeOnce(live);
      } while (homeAgain && token === homeToken);
    } finally {
      if (token === homeToken) homeLoading = null;
    }
  })();
  return homeLoading;
}

async function loadHomeOnce(fresh: boolean): Promise<void> {
  const account = expect();
  if (!account || state.concealed || (state.route.page !== 'home' && state.route.page !== 'decision')) return;
  const mine = ++seq;
  const previous: Omit<HomeState, 'seq' | 'loading'> = state.home ?? { settled: false, reviews: [], runs: [], open: null, live: {}, reading: false };
  // An earlier load's live read, still on its way, is no longer Home's: it says nothing of this one's.
  set({ home: { ...previous, seq: mine, loading: true, failure: undefined, reading: false } });
  await readHome(mine, fresh);
}

/**
 * The reviews, your runs and what waits on you, read side by side, each
 * shown as soon as it is read, so quick rows never wait for slow ones. Each
 * part keeps its last good value when its read fails; the runs and home
 * parts fail silently, and only a failed reviews read says so. Home stops
 * loading once its rows are read; their live read goes on. The open
 * decision follows its checks. Home starts no check: the Authority starts
 * them when this desktop checks in (DSK-1).
 */
async function readHome(mine: number, fresh: boolean): Promise<void> {
  /** One part, shown once read while Home is still this read's; answered as settled. */
  const shown = <T>(read: Promise<T>, apply: (value: T) => Partial<HomeState>): Promise<PromiseSettledResult<T>> => read.then(
    value => {
      const home = homeShown(mine);
      if (home) set({ home: { ...home, ...apply(value) } });
      return { status: 'fulfilled' as const, value };
    },
    (reason: unknown) => ({ status: 'rejected' as const, reason }));
  const reviewsRead = shown(reviewsCommand({ operation: 'reviews' }).then(value => value.reviews), reviews => ({ reviews }));
  const runsRead = shown(runsCommand({ schema_version: 1, operation: 'list' }), value => ({ runs: value.runs }));
  const waiting = readWaiting(mine, fresh);
  const [reviews] = await Promise.all([reviewsRead, runsRead, waiting]);
  // A read that is no longer Home's shows nothing.
  const home = homeShown(mine);
  if (!home) return;
  set({ home: { ...home, loading: false, settled: true,
    failure: reviews.status === 'fulfilled' ? undefined : failureOf(reviews.reason) } });
  updateDecisionRuns(home.runs);
}

/**
 * What waits on you: its rows at once, rows only from ECHO's own fields;
 * then, only while Home itself shows, read live (`readHomeLive`), which goes
 * on by itself once the rows are read. Settles once the rows are read; a
 * failed read keeps the rows Home had, and says nothing.
 */
function readWaiting(mine: number, fresh: boolean): Promise<void> {
  return runsCommand({ schema_version: 1, operation: 'home', read: 'rows' }).then(value => {
    const home = homeShown(mine);
    if (home) set({ home: { ...home, open: value } });
    // Started as soon as the rows are in, before whoever waits on them goes on.
    if (homeInSight()) void readHomeLive(mine, fresh);
  }, () => undefined);
}

/**
 * What waits on you, read live while Home shows: every row in one read
 * (`fresh`); else only the rows that newly lack a live part, one at a time.
 * A read that fails leaves the rows it was to read saying ECHO couldn't read
 * them just now, and Home says nothing else of it.
 */
async function readHomeLive(mine: number, fresh: boolean): Promise<void> {
  const account = expect();
  const home = homeShown(mine);
  if (!account || !home) return;
  const lacking = (home.open?.items ?? []).filter(item => awaitingLive(shownItem(item, home.live)));
  if (!fresh && lacking.length === 0) return;
  set({ home: { ...home, reading: true } });
  let live: Record<string, LivePart> = {};
  if (fresh) {
    try {
      const value = await runsCommand({ schema_version: 1, operation: 'home' });
      live = liveParts(value.items);
    } catch {
      live = Object.fromEntries(lacking.map(item => [item.item_id, UNREAD]));
    }
  } else {
    for (const item of lacking) {
      if (!homeShown(mine) || !homeInSight()) break;
      const read = await readOne(account, item.item_id, true);
      live[item.item_id] = 'item' in read ? livePart(read.item) : UNREAD;
    }
  }
  const after = state.home;
  if (after?.seq === mine) set({ home: { ...after, reading: false, live: { ...after.live, ...live } } });
}

/**
 * The checks of a decision's records, in record order: each the newest list's, else the one the decision was given (a list
 * holds only the newest runs). Before the decision is read, the checks it was given.
 */
function recordRuns(decision: DecisionState, runs: readonly PersonRunV1[]): readonly PersonRunV1[] {
  const records = decision.open?.records;
  if (!records) return decision.runs;
  return records.flatMap(record => {
    const run = runs.find(item => item.event_ref === record.approval_id)
      ?? decision.runs.find(item => item.event_ref === record.approval_id);
    return run ? [run] : [];
  });
}

/** A fresh list updates the open decision's checks too, even one that finished while hidden; a check now done reads its line. */
function updateDecisionRuns(runs: readonly PersonRunV1[]): void {
  const decision = state.decision;
  if (!decision || !decisionShown(decision.seq)) return;
  const next = recordRuns(decision, runs);
  const before = new Map(decision.runs.map(run => [run.run_id, run.state]));
  if (next.length === decision.runs.length && next.every((run, index) => run.run_id === decision.runs[index]!.run_id && run.state === before.get(run.run_id))) return;
  set({ decision: { ...decision, runs: next } });
  for (const run of next) if (run.state === 'done' && before.get(run.run_id) !== 'done') void loadRecordLine(decision.seq, run.run_id);
}

/** A record's follow-ups line on the decision page, read by its check: counts and the check's stage only. A read that fails keeps what shows. */
async function loadRecordLine(mine: number, run_id: string): Promise<void> {
  const account = expect();
  if (!account || state.concealed) return;
  const counted = await readItems(account, { scope: 'run', id: run_id, read: 'counts' }, null, 1);
  const decision = decisionShown(mine);
  if (!decision || !counted.ok) return;
  set({ decision: { ...decision, lines: { ...decision.lines, [run_id]: { summary: counted.last.summary, stage: stageFor(counted.last, 'run', run_id) } } } });
}

/** Every finished check's line of the decision, read again. */
async function loadRecordLines(decision: DecisionState): Promise<void> {
  await Promise.all(decision.runs.filter(run => run.state === 'done').map(run => loadRecordLine(decision.seq, run.run_id)));
}

/** The decision, while it is the page, or opened over a meeting's follow-ups and showing. */
function decisionShown(mine: number): DecisionState | null {
  const decision = state.decision;
  return decision?.seq === mine && (state.route.page === 'decision' || viewOf('decision', mine)) ? decision : null;
}

/** Home's reads go on under the decision (Home, or the decision page opened from it): they keep its runs list fresh. */
function homeUnder(): boolean {
  return homeShown() !== null;
}

/** Away from Home no Home read keeps the runs list: the decision reads it for its records' checks. A read that fails keeps what shows. */
async function readRecordRuns(mine: number): Promise<void> {
  if (state.concealed || !expect()) return;
  let runs: readonly PersonRunV1[];
  try {
    runs = (await runsCommand({ schema_version: 1, operation: 'list' })).runs;
  } catch {
    return;
  }
  if (state.decision?.seq === mine) updateDecisionRuns(runs);
}

/** A decision, from its Home row: what was proposed, and, once approved, each record's check and its follow-ups. */
export async function openDecision(approval_id: string, run: PersonRunV1 | null = null): Promise<void> {
  if (!expect() || state.concealed) return;
  readSeq += 1;
  const mine = ++seq;
  set({
    route: { page: 'decision' }, reader: null, ask: null, sources: null, toast: null, organization: null, list: null, roster: null,
    barScope: { kind: 'global' },
    decision: newDecision(approval_id, mine, run),
  });
  freshness.navigated();
  await readDecision(mine, approval_id);
}

function newDecision(approval_id: string, mine: number, run: PersonRunV1 | null): DecisionState {
  return { approval_id, seq: mine, loading: true, open: null, command: crypto.randomUUID(), routes: {}, owners: {}, busy: false, runs: run ? [run] : [], lines: {} };
}

/** A proposal's own choices: each item where the review says it goes (pending: the suggestion), and each proposed owner. */
function choicesOf(open: ReviewOpen): Pick<DecisionState, 'routes' | 'owners'> {
  return { routes: Object.fromEntries(open.items.map(item => [item.signal_id, destinationFrom(item)])),
    owners: Object.fromEntries(open.items.flatMap(item => (item.owner_editable && item.owner !== null ? [[item.signal_id, item.owner]] : []))) };
}

/**
 * What was proposed, and your choices on it. Opened by a record's own id (from
 * its follow-ups), the Authority answers that record's proposal, whose id the
 * page holds from then on. Read again (`again`, quietly, while nothing on it
 * is on its way), the same proposal keeps the choices made on it, a new one
 * comes with its own under a new command, and a read that fails keeps what
 * shows.
 */
async function readDecision(mine: number, approval_id: string, again = false): Promise<void> {
  let open: ReviewOpen;
  try {
    open = await reviewsCommand({ operation: 'review_open', approval_id });
  } catch (error) {
    const decision = decisionShown(mine);
    if (decision && !again) set({ decision: { ...decision, loading: false, failure: error instanceof Error ? error.message : 'The decision could not be read.' } });
    return;
  }
  const decision = decisionShown(mine);
  if (!decision || (again && (decision.busy || decision.unknown))) return;
  const same = again && decision.open?.snapshot_sha256 === open.snapshot_sha256;
  // A read that failed showed only why; this one shows the decision.
  const read: DecisionState = { ...decision, approval_id: open.review.approval_id, loading: false, open, ...(decision.open ? {} : { failure: undefined }),
    ...(same ? {} : { ...choicesOf(open), ...(again ? { command: crypto.randomUUID() } : {}) }) };
  // Its records' checks, each record its own: as Home's runs know them while Home is read under it. Away from Home that read may
  // be long gone: the checks it was given show at once, and the runs list is read for the others.
  const home = homeUnder();
  const runs = recordRuns(read, home ? state.home?.runs ?? [] : []);
  set({ decision: { ...read, runs } });
  void loadRecordLines({ ...read, runs });
  if (!home) void readRecordRuns(mine);
}

function editDecision(patch: Partial<DecisionState>): void {
  if (state.decision && decisionShown(state.decision.seq)) set({ decision: { ...state.decision, ...patch } });
}
/** The choices change only while nothing is on its way or may have arrived: a resend must repeat what was sent. */
function editChoices(patch: Partial<DecisionState>): void {
  if (!state.decision?.busy && !state.decision?.unknown) editDecision(patch);
}
export function setDecisionOwner(signalId: string, owner: string): void {
  const decision = state.decision;
  if (decision) editChoices({ owners: { ...decision.owners, [signalId]: owner } });
}

/** The items the card routes, in its order: decisions, then actions. */
function routedItems(decision: DecisionState): readonly ReviewOpen['items'][number][] {
  return decision.open?.items ?? [];
}
/** The items kept somewhere: Only me or projects. */
export function keptItems(decision: DecisionState): readonly ReviewOpen['items'][number][] {
  return routedItems(decision).filter(item => (decision.routes[item.signal_id] ?? null) !== null);
}

/** One item's destination: not kept (null), Only me, or exactly these projects, locked or not. */
export function setDecisionRoute(signalId: string, destination: Destination): void {
  const decision = state.decision;
  if (!decision) return;
  const routes = { ...decision.routes, [signalId]: destination === null ? null : destinationOf(destination.projects, destination.private) };
  editChoices({ routes });
}
/**
 * A project ticked or unticked on one item. The lock stays as it was while projects stay ticked; the first project ticked
 * starts unlocked, as Capture's does, and unticking the last leaves it Only me.
 */
export function tickDecisionRoute(signalId: string, projectId: string): void {
  const decision = state.decision;
  if (!decision) return;
  const now = decision.routes[signalId] ?? null, projects = now?.projects ?? [];
  setDecisionRoute(signalId, destinationOf(projects.includes(projectId) ? projects.filter(id => id !== projectId) : [...projects, projectId], keptPrivate(now)));
}
/**
 * The Only me lock on one item filed in projects: it turns whether only you read the item there. An item in no project is
 * yours alone already, and one not kept has no lock: neither changes.
 */
export function lockDecisionRoute(signalId: string): void {
  const decision = state.decision;
  if (!decision) return;
  const now = decision.routes[signalId] ?? null;
  if (now === null || now.projects.length === 0) return;
  setDecisionRoute(signalId, destinationOf(now.projects, !now.private));
}
/** Every kept item to one destination, or every item when none is kept. "Don't keep" (null) keeps none. */
export function setDecisionRoutes(destination: Destination): void {
  const decision = state.decision;
  if (!decision) return;
  const items = routedItems(decision);
  const targets = destination === null || keptItems(decision).length === 0 ? items : keptItems(decision);
  const value = destination === null ? null : destinationOf(destination.projects, destination.private);
  const routes = { ...decision.routes, ...Object.fromEntries(targets.map(item => [item.signal_id, value])) };
  editChoices({ routes });
}
/**
 * A project ticked or unticked on every kept item at once (on every item when none is kept), each keeping its other projects
 * and its own lock: one every kept item has comes off each, leaving an item with no other Only me; any other goes on each. So
 * a project ticked from Only me is shared, as from one item's chip, and items kept for you alone stay so.
 */
export function tickDecisionRoutes(projectId: string): void {
  const decision = state.decision;
  if (!decision) return;
  const kept = keptItems(decision);
  const off = kept.length > 0 && kept.every(item => decision.routes[item.signal_id]!.projects.includes(projectId));
  const routes = { ...decision.routes, ...Object.fromEntries((kept.length > 0 ? kept : routedItems(decision)).map(item => {
    const now = decision.routes[item.signal_id] ?? null;
    const others = (now?.projects ?? []).filter(id => id !== projectId);
    return [item.signal_id, destinationOf(off ? others : [...others, projectId], keptPrivate(now))];
  })) };
  editChoices({ routes });
}
/**
 * The Only me lock on every kept item filed in projects at once: each locked, or unlocked when each already is. An item in
 * no project is yours alone already and stays so; with none filed there is nothing to turn.
 */
export function lockDecisionRoutes(): void {
  const decision = state.decision;
  if (!decision) return;
  const filed = keptItems(decision).filter(item => decision.routes[item.signal_id]!.projects.length > 0);
  if (filed.length === 0) return;
  const lock = !filed.every(item => decision.routes[item.signal_id]!.private);
  editChoices({ routes: { ...decision.routes, ...Object.fromEntries(filed.map(item => [item.signal_id, destinationOf(decision.routes[item.signal_id]!.projects, lock)])) } });
}
/**
 * Approve or Reject: one send per opening. Home shows where it went. An approval asks for a change check at once, past the
 * page gate: it checks in and learns the 15 s pace the Authority keeps while the meeting publishes, so its check starts
 * within about 15 s of being queued (DSK-1).
 */
export async function decide(action: 'approve' | 'reject'): Promise<void> {
  const decision = state.decision;
  if (!decision?.open || decision.busy || !decisionShown(decision.seq)) return;
  const mine = decision.seq;
  editDecision({ busy: true, failure: undefined });
  // Every item in the card's order with its destination; owners only of kept actions the meeting proposed one for.
  const items = decision.open.items;
  const owner = (item: ReviewOpen['items'][number]) => (decision.owners[item.signal_id] ?? '').trim();
  try {
    const result = await reviewsCommand({
      operation: 'review', approval_id: decision.approval_id, command_id: decision.command, snapshot_sha256: decision.open.snapshot_sha256, action,
      // Projects with the lock go as `private: true`; no other route says it.
      routes: action === 'approve' ? items.map(item => {
        const destination = decision.routes[item.signal_id] ?? null;
        return { signal_id: item.signal_id, project_ids: destination === null ? null : [...destination.projects], ...(keptPrivate(destination) ? { private: true as const } : {}) };
      }) : [],
      owners: action === 'approve' ? items.flatMap(item => (item.owner_editable && (decision.routes[item.signal_id] ?? null) !== null && owner(item)
        ? [{ signal_id: item.signal_id, owner: owner(item) }] : [])) : [],
    });
    // Before Home opens, so its page check joins this one.
    if (action === 'approve') freshness.approved();
    if (!decisionShown(mine)) return;
    const toast = result.decided_on === 'slack' ? `Already ${result.status === 'rejected' ? 'rejected' : 'approved'} in Slack`
      : result.status === 'rejected' ? 'Rejected' : 'Approved · checking what it changes';
    goHome();
    set({ toast });
  } catch (error) {
    const unknown = outcomeUnknown(failureOf(error), decision.unknown === true);
    if (decisionShown(mine)) editDecision({ busy: false, unknown, failure: error instanceof Error ? error.message : 'That was not sent. Try again.' });
  }
}

/**
 * Try again on one record's failed impact check: queued again, then a check-in, so the Authority starts it (DSK-1); the
 * decision then reads its checks once more, as a meeting's line does, and Home under it reads them too, so its count and
 * the sidebar's stop saying Retry at once.
 */
export async function retryImpact(run_id: string): Promise<void> {
  const decision = state.decision;
  const run = decision?.runs.find(item => item.run_id === run_id);
  if (!decision || run?.state !== 'failed') return;
  const mine = decision.seq;
  try {
    await runsCommand({ schema_version: 1, operation: 'retry', run_id });
    const shown = decisionShown(mine);
    if (!shown) return;
    editDecision({ runs: shown.runs.map(item => (item.run_id === run_id ? { ...item, state: 'pending', error_code: null } : item)) });
    await checkIn();
    if (homeUnder()) void loadHome(false);
    await readRecordRuns(mine);
  } catch { /* the card still offers Try again */ }
}

// ---- a meeting's and a project's follow-ups line ------------------------------------------

/**
 * A meeting's or a project's follow-ups, counted: the line of the meeting the
 * reader shows (by its record) or the decision page shows (by its check), and
 * the line above a project's feed.
 */
export interface ItemsLine {
  scope: 'record' | 'run' | 'project';
  id: string;
  seq: number;
  loading: boolean;
  summary: OpenItemsView['summary'] | null;
  /** The meeting's own check; `mine` when you approved the meeting, so Try again is yours. */
  stage: PersonImpactStageV1 | null;
  busy: boolean;
}

type LineKey = 'impactLine' | 'projectLine';

function setLine(key: LineKey, line: ItemsLine): void {
  set(key === 'impactLine' ? { impactLine: line } : { projectLine: line });
}

/**
 * A scope's counts read for its line: counts and stages only, so no item is
 * opened in its tool (opening the line lists them). The line keeps what it
 * last said of the same scope while it is read again, and when that read
 * fails. A read the person did not ask for fails quietly, unless the account
 * is gone.
 */
async function loadLine(key: LineKey, scope: ItemsLine['scope'], id: string): Promise<void> {
  const account = expect();
  if (!account || state.concealed) return;
  const mine = ++seq;
  const before = state[key];
  const kept = before?.scope === scope && before.id === id ? { summary: before.summary, stage: before.stage } : { summary: null, stage: null };
  setLine(key, { scope, id, seq: mine, loading: true, ...kept, busy: false });
  const counted = await readItems(account, { scope, id, read: 'counts' }, null, 1);
  if (state[key]?.seq !== mine) return;
  setLine(key, { ...state[key]!, loading: false, ...(counted.ok ? { summary: counted.last.summary, stage: stageFor(counted.last, scope, id) } : {}) });
}

/** The meeting a meeting's line counts: the record it names, or the one its check found. */
export function lineRecord(line: ItemsLine): string | null {
  return line.scope === 'record' ? line.id : line.stage?.record_sha256 ?? line.summary?.by_decision[0]?.record_sha256 ?? null;
}

/** Try again, on a meeting's line: its check is queued again, and this desktop checks in, so the Authority starts it (DSK-1). */
export async function retryLineCheck(): Promise<void> {
  const line = state.impactLine;
  if (!line?.stage || line.stage.state !== 'failed' || !line.stage.mine || line.busy) return;
  const { scope, id, stage } = line;
  set({ impactLine: { ...line, busy: true } });
  try {
    await runsCommand({ schema_version: 1, operation: 'retry', run_id: stage.run_id });
    await checkIn();
  } catch { /* the line offers Try again again */ }
  if (state.impactLine?.seq === line.seq) await loadLine('impactLine', scope, id);
}

// ---- follow-ups: lists and item pages (follow-ups thread v1) ---------------------------------

/** People by name under an owner chip, to give its item to. */
export interface OwnerPicker {
  item_id: string;
  query: string;
  results: readonly Member[];
  loading: boolean;
  failure?: string;
}

/** What the last change did, said in place (F6): "Sent to Mina", "Done · Undo", or why it did not go. */
export interface Said {
  words: string;
  /** Undo opens the item again: after Mark done, or a Dismiss of an open item. */
  undo?: true;
  error?: true;
}

/** A send, kept while its outcome is unknown: sending exactly the same again replays it, so nothing goes twice. */
interface SendCommand { command: string; key: string }

/** What a list and an item page share. Under another view, `stale` once a change was made over it: it is read again when it shows. */
interface ChangeView {
  seq: number;
  /** A change on its way. */
  busy: boolean;
  said: Said | null;
  picker: OwnerPicker | null;
  stale: boolean;
}

type ClosedState = (typeof CLOSED_STATES)[number];
/** A list's parts: its current work (Not sent and Open), and each closed status. Each is read only while it shows. */
type ListPart = 'active' | ClosedState;
/** One page a list read: the cursor it was read from, and the rows it brought. */
interface ListPage { cursor: string | null; ids: readonly string[] }
/** Parts of a list read together, and paged together: each page read, and where the next one starts. */
interface PartsRead { parts: readonly ListPart[]; pages: readonly ListPage[]; next: string | null }
/** A list's reads: its first, every part again as far as it showed, or one part's next page (its first, once its group opens). */
type ListRead = 'first' | 'again' | ListPart;

/**
 * Where a list's rows come from: a scope, a meeting's (`id` its record), a project's (`id`), or yours (`involved`: everything you
 * sent, own or last handed on); or exactly the follow-ups a notification counted (`ids`), each read by its id.
 */
type ListSource = { scope: 'involved' | 'record' | 'project'; id?: string; ids?: never } | { scope?: never; id?: never; ids: readonly string[] };

/**
 * A follow-ups list, a page at a time. Current work (Not sent and Open) shows
 * first, as one list, so it is never behind More; each closed group (Done,
 * Dismissed) shows its rows once opened: a meeting's and a notification's
 * start open, yours and a project's closed ("Done · 12"). Not sent rows you
 * may send are ticked to Send or Dismiss them. Its owner line shows one
 * owner's rows at a time, or everyone's.
 */
export type FollowUpList = ListSource & ListFields;

interface ListFields extends ChangeView {
  kind: 'list';
  /** The meeting's title, the project's name, or what a notification's list is; null for yours. */
  title: string | null;
  loading: boolean;
  /** The last read that failed, and why: Try again repeats it. */
  failed?: { read: ListRead; failure: Failure };
  /** Every row read, each once, as last read: ECHO's own fields. */
  items: readonly OpenItemView[];
  /** What live reads brought of its rows. */
  live: LiveParts;
  /** A live read of its rows is on its way: rows it has not filled yet say so faintly. */
  reading: boolean;
  /** Its parts read so far. */
  reads: readonly PartsRead[];
  /** Its counts over the whole list; none for a notification's, whose groups count the rows it holds. */
  summary: OpenItemsView['summary'] | null;
  /** A meeting's own check, from its list's reads: `mine` when you approved it, so its decision page is yours to open. */
  stage: PersonImpactStageV1 | null;
  /** Not sent rows ticked. A meeting's list ticks every one on its first read; nothing keeps them past the list. */
  ticks: Readonly<Record<string, boolean>>;
  /** Sends whose outcome is unknown, by check (run). */
  sends: Readonly<Record<string, SendCommand>>;
  /** Closed groups that show their rows. */
  expanded: Readonly<Partial<Record<ClosedState, true>>>;
  /** The row whose page was opened from this list last: coming back, it takes the focus. */
  opened?: string;
  /**
   * The owner line's filter (One place to look v1, F3): only this owner's rows (their membership id, or `none` for the rows
   * waiting for one); none, everyone's. Kept with the list, so it holds through its item pages and reads while one of its rows is
   * that owner's; once none is, it is dropped (All), so a later read bringing one back filters nothing. A new list has none.
   */
  owner?: string;
}

/** One follow-up's page (F5): from a row with the row's copy, or by its id alone, then read again. */
export interface ItemPage extends ChangeView {
  kind: 'item';
  item_id: string;
  /** Its row, as last read; null until the first read, when opened by its id alone. */
  item: OpenItemView | null;
  /** What a live read brought of it: the view's it was opened from, or its own. */
  live: LiveParts;
  loading: boolean;
  failure?: Failure;
  send: SendCommand | null;
  /** A change made here took the item out of what you see (you gave it away): the page says so, and offers Back. */
  gone?: true;
  /** Its own read of ECHO's fields succeeded and none failed since; until then it shows a copy (the row it was opened from). */
  read?: boolean;
}

/**
 * Whether a page may act on its item: one from a chat (ADR-0053) only once the page's own read succeeded and none failed since,
 * so no Send, Edit, Dismiss or owner pick goes from a copy not read since. A meeting's acts as it always did.
 */
export function pageActs(page: ItemPage): boolean {
  return page.item === null || !fromChat(page.item) || page.read === true;
}

/** A meeting's decision page, opened from its follow-ups list ("Approved Oct 6"): its state is the one decision (`decision`). */
interface DecisionView { kind: 'decision'; seq: number; stale: boolean }

type FollowUpView = FollowUpList | ItemPage | DecisionView;

/**
 * Follow-up lists, item pages and decisions opened from a list, over the page
 * on screen (`route`): the last one shows, and Back goes to the one before.
 * The Follow-ups page (yours) is a page of its own (`follow-ups`), its list the first
 * view.
 */
interface FollowUpsState {
  /** The page they show over: another page closes them. */
  route: Route;
  /** Oldest first. */
  views: readonly FollowUpView[];
  /** A change was made from them: the page under them is read again once they close. */
  changed: boolean;
}

/** The follow-ups over the page on screen, if any. */
export function followUpsShown(current: State = state): FollowUpsState | null {
  const stack = current.followUps;
  return stack?.route === current.route ? stack : null;
}

/** The view that shows. */
export function followUpShown(current: State = state): FollowUpView | null {
  return followUpsShown(current)?.views.at(-1) ?? null;
}

/** A view still open, shown or under another; a reply for one since closed is dropped. */
function viewOf<Kind extends FollowUpView['kind']>(kind: Kind, mine: number): Extract<FollowUpView, { kind: Kind }> | null {
  const view = followUpsShown()?.views.find(entry => entry.seq === mine);
  return view?.kind === kind ? view as Extract<FollowUpView, { kind: Kind }> : null;
}

/** The view that shows, when it is of this kind. */
function shownView<Kind extends FollowUpView['kind']>(kind: Kind): Extract<FollowUpView, { kind: Kind }> | null {
  const view = followUpShown();
  return view ? viewOf(kind, view.seq) : null;
}

/** The list or item page that shows: where an owner picker opens and a change is made. */
function changeView(): FollowUpList | ItemPage | null {
  const view = followUpShown();
  return view?.kind === 'decision' ? null : view;
}

function setView(view: FollowUpView): void {
  const stack = followUpsShown();
  // A list's owner filter with none of its rows left shows everyone's (All), and stays so: a later read bringing one back filters nothing.
  const next = view.kind === 'list' && view.owner !== undefined && ownerShown(view.items, view.owner) === null ? { ...view, owner: undefined } : view;
  if (stack?.views.some(entry => entry.seq === view.seq)) set({ followUps: { ...stack, views: stack.views.map(entry => (entry.seq === view.seq ? next : entry)) } });
}

/** A view opened over what shows: the page, or the view before it. */
function pushView(view: FollowUpView): void {
  const stack = followUpsShown();
  set({ followUps: { route: state.route, views: [...(stack?.views ?? []), view], changed: stack?.changed ?? false }, ask: null, sources: null, toast: null });
}

const UNCHANGED = { busy: false, said: null, picker: null, stale: false } as const;

function newList(source: ListSource, title: string | null): FollowUpList {
  return { kind: 'list', seq: ++seq, ...source, title, loading: true, items: [], live: {}, reading: false, reads: [], summary: null, stage: null, ticks: {},
    sends: {}, expanded: source.scope === 'involved' || source.scope === 'project' ? {} : { done: true, not_relevant: true }, ...UNCHANGED };
}

/**
 * A meeting's follow-ups (by its record) or a project's, over the page on
 * screen: from a Send row, a meeting's or a project's line, an item's
 * meeting, or a decision. When that list is already open under what shows,
 * Back goes to it, as it was, instead of opening it again.
 */
export function openFollowUps(scope: 'record' | 'project', id: string, title: string): Promise<void> {
  if (!expect() || state.concealed) return Promise.resolve();
  const at = followUpsShown()?.views.findIndex(view => view.kind === 'list' && view.scope === scope && view.id === id) ?? -1;
  if (at >= 0) { backTo(at); return Promise.resolve(); }
  const list = newList({ scope, id }, title);
  pushView(list);
  freshness.navigated();
  return readList(list.seq, 'first');
}

/**
 * Follow-ups (yours), from the sidebar: everything you sent, own or last handed on (`involved`), as a page
 * of its own. The bar asks all context.
 */
export function openYourFollowUps(): Promise<void> {
  if (!expect() || state.concealed) return Promise.resolve();
  readSeq += 1;
  const route: Route = { page: 'follow-ups' };
  const list = newList({ scope: 'involved' }, null);
  set({ route, followUps: { route, views: [list], changed: false }, list: null, roster: null, reader: null, ask: null, sources: null, toast: null,
    barScope: { kind: 'global' }, organization: null, decision: null });
  freshness.navigated();
  return readList(list.seq, 'first');
}

/**
 * The follow-ups a notification counted, over the page on screen: exactly those, as you may see them now, each read by its
 * id (its row from the check at once, then rows only, then live what each lacks); one you can no longer see is left out.
 * Opened from the notification, while another app may still be in front. Already showing, it is read again.
 */
function openToldFollowUps(item_ids: readonly string[]): Promise<void> {
  if (!expect()) return Promise.resolve();
  const top = followUpShown();
  if (top?.kind === 'list' && top.ids?.join() === item_ids.join()) return readList(top.seq, 'again');
  // Read together, to their end: every group shows, with no More.
  const list: FollowUpList = { ...newList({ ids: [...item_ids] }, 'Changed follow-ups'),
    items: item_ids.flatMap(id => { const row = freshness.toldRow(id); return row ? [row] : []; }), reads: [{ parts: ['active', ...CLOSED_STATES], pages: [], next: null }] };
  pushView(list);
  freshness.navigated();
  return readList(list.seq, 'first');
}

/**
 * A Not sent row you may send: before Send only its approver may pick its owner, exactly when they may send it. A follow-up
 * from a chat (ADR-0053) is sent on its own by its creator (`can.send`), and only once someone owns it.
 */
export function sendable(item: OpenItemView): boolean {
  return item.state === 'unsent' && (fromChat(item) ? item.can.send && !ownerUnmatched(item) : item.can.assign);
}

/** A Not sent row you may dismiss: one you may send, or a follow-up from a chat of yours that nobody owns yet. */
export function dismissable(item: OpenItemView): boolean {
  return item.state === 'unsent' && (fromChat(item) ? item.can.send : item.can.assign);
}

/** The decision a meeting's list counts the follow-ups of, from any of its rows whose decision you read. */
export function listDecision(list: FollowUpList): OpenItemView['decision'] {
  return list.items.find(item => item.decision)?.decision;
}

/** The parts a list shows: its current work, and each closed group opened. */
function shownParts(list: FollowUpList): ListPart[] {
  return ['active', ...CLOSED_STATES.filter(group => list.expanded[group])];
}

function statesOf(parts: readonly ListPart[]): PersonOpenItemStateV1[] {
  return parts.flatMap(part => (part === 'active' ? ACTIVE_STATES : [part]));
}

/** What an items read asks for: a scope, the states, how much to read (none: live), and changed since when. */
interface ItemsQuery {
  scope: NonNullable<FollowUpList['scope']> | 'run'; id?: string | undefined; states?: readonly PersonOpenItemStateV1[]; read?: 'rows' | 'counts';
  changed_since?: string;
}

/**
 * An items read's pages from `cursor`, until they hold `atLeast` rows or there is no next page: each with the cursor it was read
 * from, and the last one's answer (its next cursor, summary and stages). Only a lost account reads the account again.
 */
async function readItems(account: Expect, query: ItemsQuery, cursor: string | null, atLeast: number, current: () => boolean = () => true)
  : Promise<{ ok: true; pages: { cursor: string | null; items: readonly OpenItemView[] }[]; last: OpenItemsView } | { ok: false; failure: Failure }> {
  const pages: { cursor: string | null; items: readonly OpenItemView[] }[] = [];
  for (let next = cursor, rows = 0; ;) {
    const result = await rpc('runs', { expect: account, request: { schema_version: 1, operation: 'items', scope: query.scope,
      ...(query.id === undefined ? {} : { id: query.id }), ...(query.states ? { states: query.states } : {}), ...(next === null ? {} : { cursor: next }),
      ...(query.read ? { read: query.read } : {}), ...(query.changed_since === undefined ? {} : { changed_since: query.changed_since }) } });
    if (!result.ok) {
      if (ACCOUNT_GONE.includes(result.failure.code)) accountLost(result.failure);
      return { ok: false, failure: result.failure };
    }
    const last = result.value as OpenItemsView;
    pages.push({ cursor: next, items: last.items });
    rows += last.items.length;
    next = last.next_cursor;
    // A read no longer wanted (a newer load took over) asks for no further page.
    if (next === null || rows >= atLeast || !current()) return { ok: true, pages, last };
  }
}

type OneRead = { item: OpenItemView } | { failure: Failure };

/** One item, rows only, or read live (`live`). Only a lost account reads the account again. */
async function readOne(account: Expect, item_id: string, live = false): Promise<OneRead> {
  const result = await rpc('runs', { expect: account, request: { schema_version: 1, operation: 'item', item_id, ...(live ? {} : { read: 'rows' as const }) } });
  if (result.ok) return { item: result.value as OpenItemView };
  if (ACCOUNT_GONE.includes(result.failure.code)) accountLost(result.failure);
  return { failure: result.failure };
}

/** A read of a list's rows: its pages, each with the cursor it was read from, and the last one's next cursor, counts and stages. */
type RowsRead = { ok: true; pages: { cursor: string | null; items: readonly OpenItemView[] }[]; last: Pick<OpenItemsView, 'next_cursor' | 'stages'> & { summary: OpenItemsView['summary'] | null } }
  | { ok: false; failure: Failure };

/**
 * A list's rows, rows only or live (`live`: one page it read, by its rows). A scope's are its pages from `cursor`, until they
 * hold `atLeast` rows. A notification's are each follow-up it counted, by its id, as a page of its own with nothing to count:
 * one you can no longer see is left out.
 */
async function listRows(account: Expect, list: FollowUpList, states: readonly PersonOpenItemStateV1[], cursor: string | null, atLeast: number,
  live?: readonly string[]): Promise<RowsRead> {
  if (list.scope) return readItems(account, { scope: list.scope, id: list.id, states, ...(live ? {} : { read: 'rows' as const }) }, cursor, atLeast);
  const reads = await Promise.all((live ?? list.ids).map(id => readOne(account, id, live !== undefined)));
  const failed = reads.find((read): read is { failure: Failure } => 'failure' in read && !freshness.NO_LONGER_SEEN.includes(read.failure.code));
  return failed ? { ok: false, failure: failed.failure }
    : { ok: true, pages: reads.flatMap(read => ('item' in read ? [{ cursor: null, items: [read.item] }] : [])), last: { next_cursor: null, summary: null, stages: [] } };
}

/** A meeting's own check, by its record or its check (run), from a read's stages; none for a project or yours. */
function stageFor(read: Pick<OpenItemsView, 'stages'>, scope: FollowUpList['scope'] | 'run', id: string | undefined): PersonImpactStageV1 | null {
  return scope === 'record' || scope === 'run' ? read.stages.find(stage => (scope === 'record' ? stage.record_sha256 : stage.run_id) === id) ?? null : null;
}

/** Rows read, laid over what shows: a row read again replaces itself in place; a new one comes last. */
function mergeRows(shown: readonly OpenItemView[], read: readonly OpenItemView[]): OpenItemView[] {
  const fresh = new Map(read.map(item => [item.item_id, item]));
  const known = new Set(shown.map(item => item.item_id));
  return [...shown.map(item => fresh.get(item.item_id) ?? item), ...[...fresh.values()].filter(item => !known.has(item.item_id))];
}

/**
 * One of a list's reads, rows only, so its rows show at once from ECHO's own
 * fields: its first read, every part that shows together (a meeting's, all
 * of them in one read); one part's next page (More), or its first once its
 * group opens; or again, every part read so far that still shows, as far as
 * it showed (after a change over the list), so rows move between groups in
 * place. Rows read replace what showed of them. A meeting's
 * first read ticks every Not sent row you may send; any other keeps the ticks
 * of rows still not sent. A read that fails keeps what shows, and Try again
 * repeats it. Then a closed group opened while it was on its way is read, and
 * the rows that show and were never read live are (`fillLive`); a read again
 * does not wait for that.
 */
async function readList(mine: number, how: ListRead): Promise<void> {
  const account = expect();
  const list = viewOf('list', mine);
  if (!account || !list) return;
  const shown = shownParts(list);
  const part = how === 'first' || how === 'again' ? null : how;
  const paged = part === null ? undefined : list.reads.find(read => read.parts.includes(part));
  if (part !== null && (list.loading || paged?.next === null)) return;
  setView({ ...list, loading: true, failed: undefined });
  const rowsOf = (read: PartsRead) => read.pages.reduce((count, page) => count + page.ids.length, 0);
  const asked: { read: PartsRead; atLeast: number }[] = how === 'first' ? [{ read: { parts: shown, pages: [], next: null }, atLeast: 1 }]
    : how === 'again' ? list.reads.flatMap(read => {
      const parts = read.parts.filter(entry => shown.includes(entry));
      return parts.length === 0 ? [] : [{ read: { parts, pages: [], next: null }, atLeast: Math.max(rowsOf(read), 1) }];
    })
    : [{ read: paged ?? { parts: [part!], pages: [], next: null }, atLeast: 1 }];
  let reads = part === null ? [] : list.reads.filter(read => read !== paged);
  let rows: OpenItemView[] = [];
  let last: Extract<RowsRead, { ok: true }>['last'] | undefined;
  let failure: Failure | undefined;
  for (const { read, atLeast } of asked) {
    const result = await listRows(account, list, statesOf(read.parts), read.pages.length > 0 ? read.next : null, atLeast);
    if (!result.ok) { failure = result.failure; break; }
    rows = [...rows, ...result.pages.flatMap(page => page.items)];
    reads = [...reads, { parts: read.parts, pages: [...read.pages, ...result.pages.map(page => ({ cursor: page.cursor, ids: page.items.map(item => item.item_id) }))],
      next: result.last.next_cursor }];
    last = result.last;
  }
  const current = viewOf('list', mine);
  if (!current) return;
  // A first read or a read again that failed shows what it showed before.
  if (failure && part === null) { setView({ ...current, loading: false, failed: { read: how, failure } }); return; }
  const items = mergeRows(part === null ? [] : current.items, rows);
  const ticked = how === 'first' && current.scope === 'record' ? items.filter(sendable) : items.filter(item => sendable(item) && current.ticks[item.item_id]);
  setView({
    ...current, loading: false, items, ...(failure ? { failed: { read: how, failure } } : { reads }),
    ...(last ? { summary: last.summary, stage: stageFor(last, current.scope, current.id) } : {}),
    ticks: Object.fromEntries(ticked.map(item => [item.item_id, true])), ...(!failure && part === null ? { stale: false } : {}),
  });
  if (failure) return;
  // A closed group opened while this read was on its way was not read with it: it is read now, and then what shows, live.
  const now = viewOf('list', mine);
  const owed = now && shownParts(now).find(entry => !now.reads.some(read => read.parts.includes(entry)));
  const next = owed ? readList(mine, owed) : fillLive(mine);
  // Read again after a change, its rows say what happened at once: Send waits on no live read.
  if (how !== 'again') await next;
}

/** Each list's live reads on their way, by its seq: asked for again meanwhile, they go once more. */
const filling = new Map<number, { again: boolean }>();

/**
 * The rows a list shows that were never read live, read live (what each says
 * now), and only those: each page that holds one is read live again, with the
 * states and cursor its rows were read with (so a meeting's list reads all its
 * groups live at once), one at a time per list, and not while another app is
 * in front. A read that fails leaves the rows it was to read saying ECHO
 * couldn't read them just now, and the list says nothing else of it: its rows
 * were read.
 */
async function fillLive(mine: number): Promise<void> {
  const running = filling.get(mine);
  if (running) { running.again = true; return; }
  const turn = { again: true };
  filling.set(mine, turn);
  try {
    while (turn.again) {
      turn.again = false;
      const tried = new Set<ListPage>();
      for (;;) {
        const account = expect();
        const list = viewOf('list', mine);
        if (!account || !list || state.concealed) return;
        const wanted = unreadPage(list, tried);
        if (!wanted) break;
        tried.add(wanted.page);
        setView({ ...list, reading: true });
        const result = await listRows(account, list, statesOf(wanted.parts), wanted.page.cursor, 1, wanted.page.ids);
        const current = viewOf('list', mine);
        if (!current || !sameAccount(account)) return;
        // Read, each row's live part is new; failed, the rows it was to read say ECHO couldn't read them just now.
        setView({ ...current, live: { ...current.live, ...(result.ok ? liveParts(result.pages.flatMap(page => page.items)) : Object.fromEntries(wanted.unread.map(id => [id, UNREAD]))) } });
      }
    }
  } finally {
    filling.delete(mine);
    const list = viewOf('list', mine);
    if (list?.reading) setView({ ...list, reading: false });
  }
}

/** The first page a list read, not yet tried this turn, that holds rows it shows and never read live: those rows, with the parts it read. */
function unreadPage(list: FollowUpList, tried: ReadonlySet<ListPage>): { parts: readonly ListPart[]; page: ListPage; unread: string[] } | undefined {
  const states = statesOf(shownParts(list));
  const unread = new Set(list.items.filter(item => states.includes(item.state) && awaitingLive(shownItem(item, list.live))).map(item => item.item_id));
  for (const read of list.reads) {
    for (const page of read.pages) {
      const rows = page.ids.filter(id => unread.has(id));
      if (!tried.has(page) && rows.length > 0) return { parts: read.parts, page, unread: rows };
    }
  }
  return undefined;
}

/**
 * A closed group opened or closed: yours and a project's start closed
 * ("Done · 12"), a meeting's open. Opened, its rows show, read (rows only,
 * then live) when they were not.
 */
export function toggleClosedGroup(group: ClosedState): void {
  const list = shownView('list');
  if (!list) return;
  const { [group]: open, ...others } = list.expanded;
  setView({ ...list, expanded: open ? others : { ...others, [group]: true } });
  if (!open) void (list.reads.some(read => read.parts.includes(group)) ? fillLive(list.seq) : readList(list.seq, group));
}

/** Where a list shows More: after the last part that shows of each read with a next page. */
export function moreAfter(list: FollowUpList): ListPart[] {
  const shown = shownParts(list);
  return list.reads.flatMap(read => (read.next === null ? [] : read.parts.filter(part => shown.includes(part)).slice(-1)));
}

/** More: the next page of the read that holds a part. */
export function moreFollowUps(part: ListPart = 'active'): Promise<void> {
  const list = shownView('list');
  return list ? readList(list.seq, part) : Promise.resolve();
}

/** Try again: the read that failed. */
export function retryFollowUps(): Promise<void> {
  const list = shownView('list');
  return list?.failed ? readList(list.seq, list.failed.read) : Promise.resolve();
}

/**
 * The owner line (One place to look v1, F3 and F4): only one owner's rows
 * (`none`: those waiting for one), or, picked again or on All (`null`),
 * everyone's. Rows it hides are unticked, so Send and Dismiss act only on rows
 * you see. Not while a change is on its way.
 */
export function filterOwner(owner: string | null): void {
  const list = shownView('list');
  if (!list || list.busy) return;
  const next = owner === null || owner === list.owner ? undefined : owner;
  const shown = new Set(ownerRows(list.items, next).map(item => item.item_id));
  setView({ ...list, owner: next, picker: null, ticks: Object.fromEntries(Object.entries(list.ticks).filter(([item_id]) => shown.has(item_id))) });
}

/** The Not sent rows a list would send: ticked, sendable, and shown under its owner filter. */
export function tickedRows(list: FollowUpList): OpenItemView[] {
  return ownerRows(list.items, list.owner).filter(item => list.ticks[item.item_id] && sendable(item));
}

/** A Not sent row's tick. */
export function tickFollowUp(item_id: string): void {
  const list = shownView('list');
  if (list && !list.busy) setView({ ...list, ticks: { ...list.ticks, [item_id]: !list.ticks[item_id] }, said: null });
}

/** What a change that did not go says. A conflict shows what changed at once, as the view is read again, so it asks for no Refresh. */
function changeFailed(failure: Failure): Said {
  return { words: failure.code === 'conflict' ? 'That changed meanwhile.' : message(failure), error: true };
}

/** A change made from a view (sent, or maybe sent): every view under it, and the page under them all, are read again when they show. */
function changedFrom(mine: number): void {
  const stack = followUpsShown();
  const at = stack?.views.findIndex(view => view.seq === mine) ?? -1;
  if (!stack || at < 0) return;
  set({ followUps: { ...stack, changed: true, views: stack.views.map((view, index) => (index < at ? { ...view, stale: true } : view)) } });
}

/** A write and how it went: why it did not go, and whether it may have gone all the same. */
interface Attempt { failure?: Failure; unknown: boolean }

async function attempt(request: Extract<PersonRunsRequestV1, { readonly operation: 'send' | 'set_state' | 'assign' | 'send_item' | 'edit' }>): Promise<Attempt> {
  try {
    await runsCommand(request);
    return { unknown: false };
  } catch (error) {
    const failure = failureOf(error);
    return { failure, unknown: outcomeUnknown(failure, false) };
  }
}

/**
 * One send of a run's items, under a command that a send whose outcome was
 * unknown keeps (`kept`): sending exactly the same choices again replays it,
 * so nothing goes twice; any other choice is a new command.
 */
async function sendRun(run_id: string, items: readonly { item_id: string; include: boolean }[], kept: SendCommand | null | undefined): Promise<Attempt & { command: SendCommand }> {
  const command = commandFor(JSON.stringify(items), kept);
  return { ...(await attempt({ schema_version: 1, operation: 'send', run_id, command_id: command.command, items })), command };
}

/** A send's command: the one kept for exactly this send (`key`) while its outcome is unknown, else a new one. */
function commandFor(key: string, kept: SendCommand | null | undefined): SendCommand {
  return { command: kept?.key === key ? kept.command : crypto.randomUUID(), key };
}

/** One send of rows from one place (`sendBatch`): a check's rows in one send, or a follow-up from a chat on its own. */
function sendRows(rows: readonly OpenItemView[], include: boolean, kept: SendCommand | null | undefined): Promise<Attempt & { command: SendCommand }> {
  const run_id = rows[0]!.run_id;
  return run_id === null ? sendItem(rows[0]!, include, kept) : sendRun(run_id, rows.map(item => ({ item_id: item.item_id, include })), kept);
}

/**
 * One send of a follow-up from a chat on its own (ADR-0053): a fresh command for each click, which a click whose outcome was
 * unknown keeps (`kept`), so Send again replays it and nothing goes twice. A send names the owner its button showed
 * (`item`, as shown), so it goes to whom you saw even when another window changed the owner since; a dismissal names none.
 */
async function sendItem(item: OpenItemView, include: boolean, kept: SendCommand | null | undefined): Promise<Attempt & { command: SendCommand }> {
  const owner = include ? item.owner.membership_id : undefined;
  const command = commandFor(JSON.stringify({ item_id: item.item_id, include, owner: owner ?? null }), kept);
  return { ...(await attempt({ schema_version: 1, operation: 'send_item', item_id: item.item_id, command_id: command.command, include,
    ...(owner === undefined ? {} : { owner_membership_id: owner }) })), command };
}

/**
 * Whether a follow-up read again shows a send (`include`) or a dismissal as done. What Send did with an item is recorded once
 * and never changes (`send_included`: true sent, false dismissed), whatever its state since: that alone decides.
 */
function landedAs(include: boolean): (item: OpenItemView) => boolean {
  return item => item.send_included === include;
}

/** What became of a follow-up since a send (`include`) or a dismissal landed, in plain words; nothing while it is as Send left it. */
function sinceWords(item: OpenItemView, include: boolean): string | null {
  if (include) return item.state === 'not_relevant' ? 'It has since been dismissed' : item.state === 'done' ? 'It has since been marked done' : null;
  return item.state === 'open' ? 'It has since been reopened' : item.state === 'done' ? 'It has since been reopened and marked done' : null;
}

/** What a send or a dismissal that landed says: what it did, then what became of the item since ("Sent to Sam. It has since been dismissed"). */
function landedWords(did: string, item: OpenItemView | null, include: boolean): string {
  const since = item === null ? null : sinceWords(item, include);
  return since === null ? did : `${did}. ${since}`;
}

/**
 * What a send or a dismissal whose reply was lost says when the item, read again, shows the other was done meanwhile:
 * "Not sent: it was dismissed meanwhile", "Not dismissed: it was sent to Pat meanwhile", and what became of it since.
 */
function meanwhileWords(item: OpenItemView, include: boolean, me: string | null): string {
  return landedWords(include ? 'Not sent: it was dismissed meanwhile' : `Not dismissed: it was sent to ${whoWords(item.owner, me)} meanwhile`, item, !include);
}

/** Whom a send that went names: a confirmed chat send, the owner it named; else the owner read again, or no one (null). */
function recipient(item: OpenItemView, confirmed: boolean, fresh: OpenItemView | null): OpenItemView['owner'] | null {
  return confirmed && fromChat(item) ? item.owner : fresh?.owner ?? null;
}

/** What a send says when it did not go: something else happened meanwhile, said as it is, with nothing to replay; else Try again. */
function unsentPatch(went: boolean, unknown: boolean, kept: SendCommand | null, fresh: OpenItemView | null, include: boolean, me: string | null): { send: SendCommand | null; said?: Said } {
  const elsewhere = !went && kept !== null && fresh !== null && fresh.state !== 'unsent' ? fresh : null;
  return { send: went || elsewhere ? null : kept, ...(elsewhere ? { said: { words: meanwhileWords(elsewhere, include, me), error: true } }
    : kept && !went && !unknown ? { said: { words: notSent(include), error: true } } : {}) };
}

/** What a send that went says (`done` of a change): to whom (`recipient`), then, for a chat's, what became of it since. */
function sentDone(item: OpenItemView, include: boolean): (read: OneRead | null, confirmed: boolean) => Said {
  return (read, confirmed) => {
    const fresh = read !== null && 'item' in read ? read.item : null;
    const to = recipient(item, confirmed, fresh);
    const words = to === null ? (include ? 'Sent' : 'Dismissed') : sentWords([to], expect()?.membership_id ?? null, include);
    return { words: fromChat(item) ? landedWords(words, fresh, include) : words };
  };
}

/** A change of an item's owner to `person`: the write, whether a read again shows it, what it says, and how it shows at once. */
function assignChange(item_id: string, person: Member) {
  return {
    write: () => attempt({ schema_version: 1, operation: 'assign', item_id, owner_membership_id: person.membership_id }),
    landed: (fresh: OpenItemView) => fresh.owner.membership_id === person.membership_id,
    done: { words: `Owner changed to ${whoWords({ membership_id: person.membership_id, name: person.display_name }, expect()?.membership_id ?? null)}` } as Said,
    patch: (shown: OpenItemView): OpenItemView => ({ ...shown, owner: { membership_id: person.membership_id, name: person.display_name, active: true, match: shown.state === 'unsent' ? 'picked' : 'reassigned' } }),
  };
}

/** An edit of a follow-up from a chat (`changes`, as `editOf` gives them): the write, its check, "Saved", and how it shows at once. */
function editChange(item_id: string, changes: ItemEdit) {
  return {
    write: () => attempt({ schema_version: 1, operation: 'edit', item_id, ...changes }),
    landed: (item: OpenItemView) => (changes.expected === undefined || item.expected === changes.expected) && (changes.due_on === undefined || item.due_on === changes.due_on),
    done: { words: 'Saved' } as Said,
    patch: (shown: OpenItemView): OpenItemView => ({ ...shown, ...changes }),
  };
}

/** Where a row is sent from: its check (run), all its ticked rows in one send; or, from a chat, on its own. */
function sendBatch(item: OpenItemView): string {
  return item.run_id ?? `item:${item.item_id}`;
}

/** What a send that did not go says. */
function notSent(include: boolean): string {
  return `Not ${include ? 'sent' : 'dismissed'}. Try again.`;
}

/**
 * Send N or Dismiss N: the ticked Not sent rows that show, one send per check (run)
 * listing only those items, to their owners (`include`) or dismissed (F1),
 * for the account shown when it was clicked; it stops once the list closes or
 * the account changes. The list stays: it is read again rows only, which
 * moves the rows in place and settles a send whose outcome was unknown (one
 * that went is said as sent and replays no more; one that did not keeps its
 * command for Send again). One line in the list's foot says what happened:
 * "Sent 2 · 1 not sent, try again" when only some went.
 */
export async function sendTicked(include: boolean): Promise<void> {
  const list = shownView('list');
  const account = expect();
  if (!list || !account || list.busy || list.loading || state.concealed) return;
  const ticked = tickedRows(list);
  if (ticked.length === 0) return;
  setView({ ...list, busy: true, said: null, picker: null });
  const sends: Record<string, SendCommand> = { ...list.sends };
  const tried = new Map<string, Failure | undefined>();
  for (const batch of new Set(ticked.map(sendBatch))) {
    // One Send takes all of a run's ticked items; a follow-up from a chat is a batch of its own.
    const part = ticked.filter(item => sendBatch(item) === batch);
    if (!viewOf('list', list.seq) || !sameAccount(account)) break;
    const sent = await sendRows(part, include, sends[batch]);
    if (sent.unknown) sends[batch] = sent.command; else delete sends[batch];
    for (const item of part) tried.set(item.item_id, sent.failure);
    if (sent.failure) break;
  }
  if (!viewOf('list', list.seq) || !sameAccount(account)) return;
  await readList(list.seq, 'again');
  const current = viewOf('list', list.seq);
  if (!current || !sameAccount(account)) return;
  const fresh = new Map(current.failed ? [] : current.items.map(item => [item.item_id, item]));
  const triedRows = ticked.filter(item => tried.has(item.item_id));
  const failedOf = (item: OpenItemView) => tried.get(item.item_id);
  const unknown = (item: OpenItemView) => {
    const failed = failedOf(item);
    return failed !== undefined && outcomeUnknown(failed, false);
  };
  // A row of a send whose outcome was unknown that the read again did not bring (it went to a closed group that does not show, or
  // that read failed) is read on its own, rows only.
  const unread = triedRows.filter(item => unknown(item) && !fresh.has(item.item_id));
  for (const read of await Promise.all(unread.map(item => readOne(account, item.item_id)))) if ('item' in read) fresh.set(read.item.item_id, read.item);
  if (!viewOf('list', list.seq) || !sameAccount(account)) return;
  // What went: every row of a send that was answered, and of one whose outcome was unknown, each row read again as sent (or
  // dismissed) by it. One read again as something else happened meanwhile did not go, and has nothing to replay.
  const went = triedRows.filter(item => failedOf(item) === undefined || (unknown(item) && fresh.has(item.item_id) && landedAs(include)(fresh.get(item.item_id)!)));
  const elsewhere = triedRows.filter(item => !went.includes(item) && unknown(item) && fresh.has(item.item_id) && fresh.get(item.item_id)!.state !== 'unsent');
  // A kept command belongs to the one part whose outcome was unknown: it is let go once a row of that part is settled, never
  // because an earlier part of the same meeting went.
  for (const batch of Object.keys(sends)) if ([...went, ...elsewhere].some(item => sendBatch(item) === batch && unknown(item))) delete sends[batch];
  if (went.length > 0 || elsewhere.length > 0 || triedRows.some(item => sends[sendBatch(item)] !== undefined)) changedFrom(list.seq);
  const failure = [...tried.values()].find(failed => failed !== undefined);
  const sentTo = went.map(item => recipient(item, failedOf(item) === undefined, fresh.get(item.item_id) ?? null));
  // What became of what went since, said once: the one, or how many.
  const since = went.flatMap(item => { const read = fromChat(item) ? fresh.get(item.item_id) : undefined; const words = read ? sinceWords(read, include) : null; return words === null ? [] : [words]; });
  // One not read again names no one: who has it now is not known ("Sent", "Sent 2"). A dismissal names no one anyway.
  const named = sentTo.filter((owner): owner is OpenItemView['owner'] => owner !== null);
  const sentLine = !include ? sentWords(went.map(item => item.owner), account.membership_id, false)
    : named.length < sentTo.length ? (went.length === 1 ? 'Sent' : `Sent ${went.length}`) : sentWords(named, account.membership_id, true);
  const done = went.length === 0 ? null : since.length === 0 ? sentLine
    : since.length === 1 ? `${sentLine}. ${since[0]}` : `${sentLine} · ${since.length} changed since`;
  const other = elsewhere.length === 0 ? null
    : elsewhere.length === 1 ? meanwhileWords(fresh.get(elsewhere[0]!.item_id)!, include, account.membership_id) : `${elsewhere.length} changed meanwhile`;
  const left = ticked.length - went.length - elsewhere.length;
  // A send whose outcome was unknown, its rows read again still Not sent, did not go.
  const missed = failure !== undefined && outcomeUnknown(failure, false) && triedRows.every(item => went.includes(item) || elsewhere.includes(item) || fresh.get(item.item_id)?.state === 'unsent');
  const rest = left === 0 ? null : `${left} not ${include ? 'sent' : 'dismissed'}, try again`;
  const said: Said = other === null && left === 0 ? { words: done! }
    : done !== null || other !== null ? { words: [done, other, rest].filter((part): part is string => part !== null).join(' · '), error: true }
    : missed ? { words: notSent(include), error: true } : changeFailed(failure ?? { code: 'failed', retryable: true });
  setView({ ...viewOf('list', list.seq)!, busy: false, sends, said });
}

/**
 * A follow-up's page (F5), over the page on screen: from any row, with the
 * row's copy and what its view read live of it at once, then read again; or
 * from a notification (`fromNotice`, while another app may still be in
 * front), with the row its check read when it has it, else by its id alone.
 * Back returns to where it was opened, and to the row it was opened from.
 */
export function openFollowUp(item_id: string, shown: OpenItemView | null = null, fromNotice = false): Promise<void> {
  if (!expect() || (state.concealed && !fromNotice)) return Promise.resolve();
  const under = followUpShown();
  if (under?.kind === 'list') setView({ ...under, opened: item_id });
  // What its view read live of it comes with it, unless that read failed: then it is read live again.
  const live = shown && (shown.reach === 'opened' || shown.reach === 'no_access') ? { [item_id]: livePart(shown) } : {};
  const page: ItemPage = { kind: 'item', seq: ++seq, item_id, item: shown, live, loading: true, send: null, ...UNCHANGED };
  pushView(page);
  freshness.navigated();
  return readItem(page.seq);
}

/**
 * The item as it is now: its row read again, rows only, and then, while
 * nothing says what it says now, read live (what it says now in its tool,
 * opened for you), unless it is a meeting's action. Its copy shows meanwhile
 * (`loading`). A read that fails keeps what shows: with a copy and for a
 * reason that says nothing about the item (an outage, a timeout), it says
 * only that ECHO couldn't read it just now; otherwise it says why (Try again
 * reads it again).
 */
async function readItem(mine: number): Promise<void> {
  const page = viewOf('item', mine);
  const account = expect();
  if (!page || !account) return;
  setView({ ...page, loading: true, failure: undefined });
  for (const live of [false, true]) {
    const read = await readOne(account, page.item_id, live);
    const current = viewOf('item', mine);
    if (!current || !sameAccount(account)) return;
    if ('failure' in read) {
      // One that no longer exists for you is gone, whatever its kind and with a copy or not: the page says so and offers only
      // Back (a retry cannot bring it back). Any other failure keeps Try again.
      if (!live && read.failure.code === 'not_found') {
        setView({ ...current, loading: false, failure: undefined, read: false, picker: null, gone: true });
        return;
      }
      const outage = current.item !== null && !ACCESS_LOST.includes(read.failure.code) && !ACCOUNT_GONE.includes(read.failure.code);
      setView({ ...current, loading: false, failure: read.failure, ...(live ? {} : { read: false, ...(current.item !== null && fromChat(current.item) ? { picker: null } : {}) }),
        ...(outage ? { live: { [current.item_id]: UNREAD, ...current.live } } : {}) });
      return;
    }
    // A read that succeeds says it is there again: given back to you, it is no longer gone.
    const next = live ? { ...current, live: { [current.item_id]: livePart(read.item) } } : { ...current, item: read.item, stale: false, read: true, gone: undefined };
    // A live read that could not read it just now is tried again (Try again reads it live).
    const known = current.live[current.item_id]?.reach === 'unavailable' ? {} : current.live;
    const done = live || !awaitingLive(shownItem(read.item, known));
    setView({ ...next, loading: !done });
    if (done) return;
  }
}

/** The item read again after a change, rows only: its row replaced; what was read live of it stays. */
async function rereadItem(mine: number): Promise<OneRead | null> {
  const account = expect();
  const page = viewOf('item', mine);
  if (!account || !page) return null;
  const read = await readOne(account, page.item_id);
  const current = viewOf('item', mine);
  if (!current || !sameAccount(account)) return null;
  // A read again that fails leaves a copy not read since: nothing acts on a follow-up from a chat until a read succeeds.
  // A follow-up from a chat (ADR-0053) then says why, with Try again (gone, it says so itself), and an owner picker open on it
  // closes; a meeting's keeps what it did before.
  const chat = current.item !== null && fromChat(current.item);
  setView('item' in read ? { ...current, item: read.item, read: true, gone: undefined, ...(chat ? { failure: undefined } : {}) }
    : { ...current, read: false, ...(read.failure.code === 'not_found' ? { picker: null, gone: true as const } : chat ? { failure: read.failure, picker: null } : {}) });
  return read;
}

/**
 * A list's row read again after a change to it, rows only, with the list's
 * counts: the row moves to its group in place, or goes once you no longer
 * see it (the item answers not_found).
 */
async function rereadRow(mine: number, item_id: string): Promise<OneRead | null> {
  const account = expect();
  const list = viewOf('list', mine);
  if (!account || !list) return null;
  const [read, counted] = await Promise.all([readOne(account, item_id), list.scope && readItems(account, { scope: list.scope, id: list.id, read: 'counts' }, null, 1)]);
  const current = viewOf('list', mine);
  if (!current || !sameAccount(account)) return null;
  // Yours lists what you sent, own or last handed on: one you only owned, and someone else then handed on, leaves it.
  const me = account.membership_id;
  const left = 'item' in read ? current.scope === 'involved' && read.item.approver.membership_id !== me && read.item.owner.membership_id !== me
    && read.item.owner_set_by?.membership_id !== me : read.failure.code === 'not_found';
  const items = left ? current.items.filter(item => item.item_id !== item_id)
    : 'item' in read ? current.items.map(item => (item.item_id === item_id ? read.item : item)) : current.items;
  setView({ ...current, items, ...(counted?.ok ? { summary: counted.last.summary, stage: stageFor(counted.last, current.scope, current.id) } : {}) });
  return read;
}

/** Try again, on an item page whose read failed. */
export function retryFollowUp(): void {
  const page = shownView('item');
  if (page && !page.busy && !page.loading) void readItem(page.seq);
}

/** The item a view shows with this id: its page's, or one of its list's rows. */
function itemIn(view: FollowUpList | ItemPage, item_id: string): OpenItemView | undefined {
  return view.kind === 'item' ? (view.item?.item_id === item_id ? view.item : undefined) : view.items.find(item => item.item_id === item_id);
}

/**
 * A change to one item, on its page or a list's row: sent (`write`), what the
 * Authority answered shown at once (`patch`), then the item read again rows
 * only (`reread`), so a change opens nothing in its tool. The view stays and
 * says what happened (F6). A change whose outcome is unknown is settled by
 * that read (`landed`): one that went is said as done; one that did not says
 * it was not saved; one the read cannot settle still may have gone. A change
 * that took the item out of what you see says so. A change refused is read
 * again after it, to show what is so now. Answers whether it went, and
 * whether that is still unknown.
 */
async function changeItem(view: FollowUpList | ItemPage, item_id: string, write: () => Promise<Attempt>, reread: () => Promise<OneRead | null>,
  landed: (item: OpenItemView) => boolean, done: Said | ((read: OneRead | null, confirmed: boolean) => Said), patch: (item: OpenItemView) => OpenItemView)
  : Promise<{ went: boolean; unknown: boolean }> {
  const ours = () => viewOf(view.kind, view.seq);
  setView({ ...view, busy: true, said: null, picker: null });
  const { failure, unknown } = await write();
  const answered = ours();
  if (!answered) return { went: false, unknown };
  if (!failure || unknown) changedFrom(view.seq);
  if (!failure) {
    setView(answered.kind === 'item' ? { ...answered, item: answered.item && patch(answered.item) }
      : { ...answered, items: answered.items.map(item => (item.item_id === item_id ? patch(item) : item)) });
  }
  const read = failure && !unknown ? null : await reread();
  const current = ours();
  if (!current) return { went: false, unknown };
  const settled = read !== null && 'item' in read;
  const went = !failure || (settled && landed(read.item));
  // What it did is said once, from the read again when it depends on it (`done` as a function): never a word first that a read
  // then takes back.
  const finished = typeof done === 'function' ? done(read, !failure) : done;
  // An item read again as no longer there for you is gone, whether the write's reply came or not; on a page, nothing acts on it.
  const page = current.kind === 'item';
  const gone = (!failure || page) && read !== null && 'failure' in read && read.failure.code === 'not_found';
  const said: Said | null = gone && page ? (failure ? null : { words: finished.words })
    : !went ? (!unknown ? changeFailed(failure!) : settled ? { words: message({ code: 'not_saved', retryable: true }), error: true } : { words: message(failure!), error: true })
    : gone && current.kind === 'list' ? { words: `${finished.words} · You no longer see it` } : finished;
  const answer = { ...current, busy: false, said };
  setView(gone && answer.kind === 'item' ? { ...answer, gone: true } : answer);
  if (failure && !unknown) await reread();
  return { went, unknown: unknown && !went && !settled };
}

/**
 * Send to <owner> (Keep it myself) or Dismiss, on a follow-up not sent yet:
 * one send of this item alone, which replays while its outcome is unknown.
 */
export async function sendFollowUp(include: boolean): Promise<void> {
  const page = shownView('item');
  const item = page?.item;
  if (!page || !item || page.busy || !(include ? sendable(item) : dismissable(item)) || !pageActs(page) || state.concealed) return;
  const kept: { send: SendCommand | null } = { send: null };
  const { went, unknown } = await changeItem(page, item.item_id, async () => {
    const sent = await sendRows([item], include, page.send);
    kept.send = sent.unknown ? sent.command : null;
    return sent;
  }, () => rereadItem(page.seq), landedAs(include), sentDone(item, include), shown => ({ ...shown, state: include ? 'open' : 'not_relevant', send_included: include }));
  // Its command is kept while it may have gone, so Send again replays it (`unsentPatch`).
  const current = viewOf('item', page.seq);
  if (current) setView({ ...current, ...unsentPatch(went, unknown, kept.send, current.read === true ? current.item : null, include, expect()?.membership_id ?? null) });
}

/**
 * Mark done or Dismiss, on an open follow-up; Reopen on a closed one, which
 * reads "Send to <owner>" on one Send dismissed and nothing reopened since:
 * reopening it reaches its owner. Mark done and that Dismiss offer Undo.
 */
export async function setFollowUpState(to: 'open' | 'done' | 'not_relevant'): Promise<void> {
  const page = shownView('item');
  const item = page?.item;
  if (!page || !item || page.busy || !item.can.set_state || item.state === 'unsent' || !pageActs(page) || state.concealed) return;
  const said: Said = to === 'done' ? { words: 'Done', undo: true } : to === 'not_relevant' ? { words: 'Dismissed', undo: true }
    : { words: reopenSends(item, expect()?.membership_id ?? null) ? sentWords([item.owner], null) : 'Reopened' };
  await changeItem(page, item.item_id, () => attempt({ schema_version: 1, operation: 'set_state', item_id: item.item_id, state: to }), () => rereadItem(page.seq),
    fresh => fresh.state === to, said, shown => ({ ...shown, state: to }));
}

/** A change to a follow-up's one line, its due date or both (ADR-0053): only `can.edit` offers it. */
export interface ItemEdit { expected?: string; due_on?: string | null }

/** The edit as the runs contract takes it: what changed, the line trimmed; nothing when nothing did. */
function editOf(item: OpenItemView, edit: ItemEdit): ItemEdit | null {
  const expected = edit.expected?.trim();
  const changes: ItemEdit = {
    ...(expected !== undefined && expected !== '' && expected !== item.expected ? { expected } : {}),
    ...(edit.due_on !== undefined && edit.due_on !== item.due_on ? { due_on: edit.due_on } : {}),
  };
  return Object.keys(changes).length === 0 ? null : changes;
}

/** Save, on an item page's edit of a follow-up from a chat: its line and due date change at once; the page says "Saved". */
export async function editFollowUp(edit: ItemEdit): Promise<boolean> {
  const page = shownView('item');
  const item = page?.item;
  if (!page || !item || page.busy || !item.can.edit || !pageActs(page) || state.concealed) return false;
  const changes = editOf(item, edit);
  if (changes === null) return true;
  const edit_ = editChange(item.item_id, changes);
  const { went } = await changeItem(page, item.item_id, edit_.write, () => rereadItem(page.seq), edit_.landed, edit_.done, edit_.patch);
  return went;
}

/** Undo, after Mark done or a Dismiss of an open item: it is open again. */
export function undoFollowUp(): Promise<void> {
  return shownView('item')?.said?.undo ? setFollowUpState('open') : Promise.resolve();
}

/** Typing in an owner picker, counted: a read for an older name is dropped. */
let pickerSeq = 0;

/** An owner chip: its people picker opens with you first, then the organization's first people; or closes. */
export function toggleOwnerPicker(item_id: string): void {
  if (cardsShown() && state.askCards.cards[item_id]) { toggleAskPicker(item_id); return; }
  const view = changeView();
  if (!view || view.busy || (view.kind === 'item' && !pageActs(view))) return;
  pickerSeq += 1;
  if (view.picker?.item_id === item_id) { setView({ ...view, picker: null }); return; }
  setView({ ...view, picker: { item_id, query: '', results: [], loading: true }, said: null });
  void findOwner('');
}

/** Escape or Cancel: the picker closes. */
export function closeOwnerPicker(): void {
  if (cardOwnerPickerShown()) { pickerSeq += 1; setAskCards({ picker: null }); return; }
  const view = changeView();
  if (!view?.picker) return;
  pickerSeq += 1;
  setView({ ...view, picker: null });
}

/** The organization's people by name, from the people directory. Typing reads once it pauses. */
export async function findOwner(query: string): Promise<void> {
  if (cardOwnerPickerShown()) return searchOwners(query, () => state.askCards.picker, picker => setAskCards({ picker }));
  const view = changeView();
  if (!view) return;
  const shown = () => viewOf(view.kind, view.seq);
  return searchOwners(query, () => shown()?.picker ?? null, picker => { const current = shown(); if (current) setView({ ...current, picker }); });
}

/** An owner picker's search, wherever it is kept (`picker`, `put`); an older search's answer, or a closed picker's, is dropped. */
async function searchOwners(query: string, picker: () => OwnerPicker | null, put: (picker: OwnerPicker) => void): Promise<void> {
  const asked = picker();
  const account = expect();
  if (!asked || !account) return;
  const mine = ++pickerSeq;
  put({ ...asked, query, loading: true, failure: undefined });
  if (query !== asked.query) await new Promise(resolve => setTimeout(resolve, SEARCH_PAUSE_MS));
  if (mine !== pickerSeq) return;
  const name = query.trim();
  const result = await rpc('people.directory', { expect: account, ...(name === '' ? {} : { query: name }) });
  const current = picker();
  if (mine !== pickerSeq || current?.item_id !== asked.item_id) return;
  if (!result.ok) {
    put({ ...current, loading: false, results: [], failure: message(result.failure) });
    accountLost(result.failure);
    return;
  }
  put({ ...current, loading: false, results: result.value.items });
}

/**
 * Who an owner picker offers: you first ("You") while no name is typed, then
 * the people found, never the owner now, unless the item only fell back to
 * its approver (Pick owner): picking them claims it.
 */
export function ownerChoices(picker: OwnerPicker, item: OpenItemView, me: Member | null): { person: Member; me: boolean }[] {
  const offered = (person: Member) => person.membership_id !== item.owner.membership_id || item.owner.match === 'approver';
  const found = picker.results.filter(person => person.membership_id !== me?.membership_id && offered(person));
  return [...(me && picker.query.trim() === '' && offered(me) ? [{ person: me, me: true }] : []), ...found.map(person => ({ person, me: false }))];
}

/**
 * A person picked under an owner chip: the item is theirs at once (F2),
 * before Send or after; the view stays and says so ("Owner changed to
 * Mina"), with the item read again (a list's row in place, with its counts).
 * An assign whose outcome is unknown is settled by that read. One you gave
 * away and no longer see says so: the page offers Back, the list's row goes.
 */
export async function pickFollowUpOwner(person: Member): Promise<void> {
  if (cardOwnerPickerShown()) return pickAskOwner(person);
  const view = changeView();
  const item = view?.picker ? itemIn(view, view.picker.item_id) : undefined;
  if (!view || !item || view.busy || !item.can.assign || (view.kind === 'item' && !pageActs(view)) || state.concealed) return;
  pickerSeq += 1;
  const assign = assignChange(item.item_id, person);
  await changeItem(view, item.item_id, assign.write, view.kind === 'item' ? () => rereadItem(view.seq) : () => rereadRow(view.seq, item.item_id),
    assign.landed, assign.done, assign.patch);
}

/**
 * Back from a list, an item page or a decision opened from a list: the view
 * before it shows again, read again when a change was made over it; from the
 * first, the page they were opened over, read again when anything changed
 * (the Follow-ups page goes Home). Not while a change is on its way.
 */
export function closeFollowUp(): void {
  const stack = followUpsShown();
  if (stack) backTo(stack.views.length - 2);
}

/**
 * Back to the view at `at` (or, at -1, the page under them all), closing
 * every view over it, unless a change is on its way in one. What changed
 * over it is read again, and what it said last no longer holds.
 */
function backTo(at: number): void {
  const stack = followUpsShown();
  if (!stack || at >= stack.views.length - 1 || stack.views.slice(at + 1).some(view => view.kind !== 'decision' && view.busy)) return;
  pickerSeq += 1;
  if (stack.views.slice(at + 1).some(view => view.kind === 'decision' && view.seq === state.decision?.seq)) {
    set({ decision: null });
    // A meeting's reader under them reads its line again.
    if (state.reader?.ref.kind === 'meeting') void loadLine('impactLine', 'record', state.reader.ref.id);
  }
  if (at < 0) {
    set({ followUps: null });
    if (state.route.page === 'follow-ups') goHome();
    else if (stack.changed) refreshUnder();
    // Home read rows only while they covered it: the rows that newly lack a live part, read live now that it shows.
    else if (homeInSight()) void readHomeLive(state.home!.seq, false);
    return;
  }
  const views = stack.views.slice(0, at + 1);
  const under = views[at]!;
  set({ followUps: { ...stack, views: under.stale && under.kind !== 'decision' ? [...views.slice(0, -1), { ...under, said: null }] : views } });
  // Its live read, stopped while another app was in front, goes on now that it shows.
  if (!under.stale) { if (under.kind === 'list') void fillLive(under.seq); return; }
  // A change was made over it: read again rows only, keeping what was read live.
  if (under.kind === 'list') void readList(under.seq, 'again');
  else if (under.kind === 'item') void readItem(under.seq);
  else {
    setView({ ...under, stale: false });
    if (state.decision) void loadRecordLines(state.decision);
    if (state.decision && !homeUnder()) void readRecordRuns(state.decision.seq);
  }
}

/** After follow-ups changed, what they were over is read again: Home, a meeting's line in the reader, a project's line. */
function refreshUnder(): void {
  const route = state.route;
  if (route.page === 'home') void loadHome(false);
  if (route.page === 'project' && state.projectLine?.id === route.project.project_id) void loadLine('projectLine', 'project', route.project.project_id);
  const line = impactLineShown();
  if (line) void loadLine('impactLine', line.scope, line.id);
}

/**
 * A meeting's decision page, from its list's "Approved Oct 6": over the list,
 * so Back returns to it. Opened from that decision's own page, or already
 * open under the list, Back goes to it instead. The list is one record's: the
 * Authority opens that record's proposal by the record's own id (however old
 * it is), and this record's check finished (it found the list's follow-ups).
 * A read that fails says so on the page.
 */
export async function openListDecision(): Promise<void> {
  const list = shownView('list');
  const decided = list && listDecision(list);
  if (!list || list.scope !== 'record' || !decided || !list.stage?.mine || state.concealed || !expect()) return;
  const record = decided.approval_id;
  const open = state.decision?.open?.records.some(entry => entry.approval_id === record) || state.decision?.runs.some(run => run.event_ref === record);
  const decision = open ? state.decision : null;
  const at = decision ? followUpsShown()!.views.findIndex(view => view.kind === 'decision' && view.seq === decision.seq) : -1;
  if (at >= 0 || (decision && state.route.page === 'decision')) { backTo(at); return; }
  const { stage } = list;
  const mine = ++seq;
  const run: PersonRunV1 = { run_id: stage.run_id, trigger: 'approved_record', event_ref: record, state: stage.state, error_code: stage.error_code,
    created_at: decided.approved_at, updated_at: decided.approved_at };
  pushView({ kind: 'decision', seq: mine, stale: false });
  set({ decision: newDecision(record, mine, run) });
  await readDecision(mine, record);
}

// ---- notifications (desktop refresh and notifications v1, N6) ---------------------------------

/**
 * A notification was clicked, and the window comes forward: the follow-up's
 * page over the page on screen (its row from the check at once), the
 * Follow-ups page, or the project. Only a target this account was told of
 * opens, so one told before a sign-out or a switch opens nothing. Capture, a
 * sheet or a dialog that is up stays, as for the tray.
 */
export function openNotified(target: NoticeTarget): void {
  if (!expect() || (state.compose && !state.compose.hidden) || newProjectInTheWay() || state.sheet || projectSettingsModal()) return;
  if (!freshness.wasTold(target)) return;
  switch (target.kind) {
    case 'items':
      void openToldFollowUps(target.item_ids);
      return;
    case 'project': {
      // Its row, or, for one past the sidebar's pages, the project as the change check's full read had it.
      const project = [...state.projects.items, ...state.archivedProjects.items].find(entry => entry.project_id === target.project_id)
        ?? freshness.toldProject(target.project_id);
      if (project) void openProject(project);
      return;
    }
    case 'item': {
      const shown = followUpShown();
      if (shown?.kind === 'item' && shown.item_id === target.item_id) void readItem(shown.seq);
      else void openFollowUp(target.item_id, freshness.toldRow(target.item_id), true);
    }
  }
}

// ---- follow-ups an Ask answer drafted (ADR-0053) -------------------------------------------

/**
 * One follow-up an answer drafted, as Ask shows it under the answer. A turn keeps only its id: the card is read again, rows
 * only, each time its turn shows, so what it says (not sent, sent, done, dismissed) is never older than that read.
 */
export interface AskCard {
  /** Its row as last read; null until the first read answers. */
  item: OpenItemView | null;
  loading: boolean;
  /** The last read said it is not there for you (`not_found`): it was given away, or is gone. */
  gone: boolean;
  /** Why the last read failed. */
  failure?: Failure;
  /** A change on its way. */
  busy: boolean;
  said: Said | null;
  /** A send whose outcome is unknown: sending exactly the same again replays it. */
  send: SendCommand | null;
  /** Moved on by every change to it: a refresh started before a change lets its answer go, so it never undoes what the change confirmed. */
  generation: number;
}

export interface AskCardsState {
  cards: Readonly<Record<string, AskCard>>;
  /** The people picker open under one card's owner. */
  picker: OwnerPicker | null;
}

/** Bumped when the account's cards go, so a reply for the last account changes nothing. */
let askCardsSeq = 0;

function setAskCards(patch: Partial<AskCardsState>): void {
  set({ askCards: { ...state.askCards, ...patch } });
}

/** A card before anything is known of it. */
export const EMPTY_CARD: AskCard = Object.freeze({ item: null, loading: false, gone: false, busy: false, said: null, send: null, generation: 0 });

function setAskCard(item_id: string, patch: Partial<AskCard>): void {
  const card = state.askCards.cards[item_id] ?? EMPTY_CARD;
  setAskCards({ cards: { ...state.askCards.cards, [item_id]: { ...card, ...patch } } });
}

/** An account change or a sign-out: no card of the last account's stays. */
function forgetAskCards(): void {
  askCardsSeq += 1;
  if (Object.keys(state.askCards.cards).length > 0 || state.askCards.picker !== null) set({ askCards: { cards: {}, picker: null } });
}

function cardsShown(): boolean {
  return state.ask !== null || (state.reader?.ref.kind === 'note' && followUpShown() === null);
}

/** The shared follow-up cards can appear in Ask or in the meeting reader. */
export function cardOwnerPickerShown(): boolean {
  return state.askCards.picker !== null && cardsShown();
}

/**
 * The cards a turn's answer drafted, read again rows only, side by side: each time the turn shows. What a card last said stays
 * while it is read; one you no longer see says so (`gone`); a read that fails says it could not load, with Try again.
 */
export async function readAskCards(item_ids: readonly string[]): Promise<void> {
  const account = expect();
  if (!account) return;
  const mine = askCardsSeq;
  const ids = item_ids.filter(id => !state.askCards.cards[id]?.loading && !state.askCards.cards[id]?.busy);
  for (const id of ids) setAskCard(id, { loading: true });
  await Promise.all(ids.map(async id => {
    const generation = state.askCards.cards[id]!.generation;
    const read = await readOne(account, id);
    // A change made meanwhile settled the card from its own read again: this one is older, and goes.
    if (mine !== askCardsSeq || !sameAccount(account) || state.askCards.cards[id]?.generation !== generation) return;
    if ('item' in read) setAskCard(id, { item: read.item, loading: false, gone: false, failure: undefined });
    else if (read.failure.code === 'not_found') setAskCard(id, { loading: false, gone: true, failure: undefined });
    else setAskCard(id, { loading: false, failure: read.failure });
  }));
}

/**
 * A change to one card (ADR-0053): sent (`write`), what the Authority answered shown at once (`patch`), then the card read
 * again rows only. The card says what happened; a change whose outcome is unknown is settled by that read (`landed`), as on
 * an item page. Home's rows are read again after a change that may have gone.
 */
async function changeAskCard(item_id: string, write: () => Promise<Attempt>, landed: (item: OpenItemView) => boolean,
  done: Said | ((read: OneRead | null, confirmed: boolean) => Said), patch: (item: OpenItemView) => OpenItemView): Promise<{ went: boolean; unknown: boolean }> {
  const account = expect();
  const card = state.askCards.cards[item_id];
  // A card whose last read failed is a stale copy: nothing acts on it until a read succeeds.
  if (!account || !card?.item || card.busy || card.failure || state.concealed) return { went: false, unknown: false };
  const mine = askCardsSeq;
  const ours = () => mine === askCardsSeq && sameAccount(account);
  pickerSeq += 1;
  setAskCards({ picker: null });
  setAskCard(item_id, { busy: true, said: null, generation: card.generation + 1 });
  const { failure, unknown } = await write();
  if (!ours()) return { went: false, unknown };
  const answered = state.askCards.cards[item_id];
  if (!failure && answered?.item) setAskCard(item_id, { item: patch(answered.item) });
  const read = await readOne(account, item_id);
  if (!ours()) return { went: false, unknown };
  const settled = 'item' in read;
  const went = !failure || (unknown && settled && landed(read.item));
  const gone = !settled && read.failure.code === 'not_found';
  // What it did is said once, from the read again when it depends on it (`done` as a function), as on an item page.
  const said: Said = went ? (typeof done === 'function' ? done(read, !failure) : done) : unknown && settled ? { words: message({ code: 'not_saved', retryable: true }), error: true } : changeFailed(failure!);
  // What it says now is the read's: one that failed leaves the card stale, and it says so until a read succeeds.
  setAskCard(item_id, { busy: false, loading: false, said, ...(settled ? { item: read.item, failure: undefined } : gone ? { gone: true } : { failure: read.failure }) });
  if (!failure || unknown) void loadHome(false);
  return { went, unknown: unknown && !went && !settled };
}

/**
 * Send to <owner> (Keep it myself) or Dismiss, on a card Ask shows: one `send_item` of it alone, under a fresh command each
 * click, kept while the outcome is unknown so the same click again replays it.
 */
export async function sendAskCard(item_id: string, include: boolean): Promise<void> {
  const card = state.askCards.cards[item_id];
  const item = card?.item;
  if (!card || !item || card.busy || !(include ? sendable(item) : dismissable(item))) return;
  const kept: { send: SendCommand | null } = { send: null };
  const { went, unknown } = await changeAskCard(item_id, async () => {
    const sent = await sendItem(item, include, card.send);
    kept.send = sent.unknown ? sent.command : null;
    return sent;
  }, landedAs(include), sentDone(item, include),
  shown => ({ ...shown, state: include ? 'open' : 'not_relevant', send_included: include, can: { ...shown.can, send: false, edit: include && shown.can.edit } }));
  const current = state.askCards.cards[item_id];
  if (current) setAskCard(item_id, unsentPatch(went, unknown, kept.send, current.failure ? null : current.item, include, expect()?.membership_id ?? null));
}

/** Save, on a card's edit: its line, its due date or both change at once (`edit`). Answers whether it went. */
export async function editAskCard(item_id: string, edit: ItemEdit): Promise<boolean> {
  const card = state.askCards.cards[item_id];
  const item = card?.item;
  if (!item || !item.can.edit || card.failure) return false;
  const changes = editOf(item, edit);
  if (changes === null) return true;
  const edit_ = editChange(item_id, changes);
  const { went } = await changeAskCard(item_id, edit_.write, edit_.landed, edit_.done, edit_.patch);
  return went;
}

/** A card's owner chip: its people picker opens with you first, then the organization's first people; or closes. */
function toggleAskPicker(item_id: string): void {
  if (state.askCards.cards[item_id]?.busy || state.askCards.cards[item_id]?.failure) return;
  pickerSeq += 1;
  if (state.askCards.picker?.item_id === item_id) { setAskCards({ picker: null }); return; }
  setAskCards({ picker: { item_id, query: '', results: [], loading: true } });
  setAskCard(item_id, { said: null });
  void findOwner('');
}

/** A person picked under a card's owner chip: the card is theirs at once (`assign`), and says so. */
async function pickAskOwner(person: Member): Promise<void> {
  const item_id = state.askCards.picker?.item_id;
  const item = item_id === undefined ? undefined : state.askCards.cards[item_id]?.item;
  if (item_id === undefined || !item || !item.can.assign) return;
  const assign = assignChange(item_id, person);
  await changeAskCard(item_id, assign.write, assign.landed, assign.done, assign.patch);
}

/** Copy answer's lines for the follow-ups an answer drafted, as their cards last read them; none gone or dismissed. */
function askCardLines(item_ids: readonly string[] | undefined): string[] {
  return (item_ids ?? []).flatMap(id => {
    const card = state.askCards.cards[id];
    const item = card?.item;
    return item && !card.gone && item.state !== 'not_relevant' && item.expected !== null ? [item.expected] : [];
  });
}
