import { personReviewCommandV1, validatePersonReviewRequestV1, type PersonReviewRequestV1 } from '@echo-brain/organization-api';
import { MAX_ORGANIZATION_API_BODY_BYTES, NATIVE_REVIEW_MAX_BYTES, nativeExchange, validateDocumentReviewRequestV1, validatePersonDocumentAssociateV1, validatePersonDocumentDissociateV1 } from '@echo-brain/organization-api';
import { DocumentFileError } from './document-file.js';
import { validatePersonDocumentSearchV2, parseCanonicalAssociationProjectIdsJsonV1, validatePersonUploadAudienceV3 } from '@echo-brain/organization-api';
import { readUpdateFile } from './update-file.js';
import { validatePersonUpdateRequestId, validateProjectIdV1 } from '@echo-brain/organization-api';
import { PersonQueryInputError, personQuestionToSend, validatePersonAnswerPreviousV1, validatePersonAnswerRequestV3, validatePersonAnswerThreadsV1, validatePersonQueryText } from "@echo-brain/organization-api";
import { validatePersonSourceEvidenceReadRequestV1 } from '@echo-brain/organization-api';
import { validatePersonListRequestV1, validatePersonOpenRequestV1, type PersonListRequestV1, type PersonOpenRequestV1 } from '@echo-brain/organization-api';
import { validatePersonRunsRequestV1, type PersonRunsRequestV1 } from '@echo-brain/organization-api';
import type { PersonCitedRecordV1 } from '@echo-brain/organization-api';
import { validatePersonAskCheckRequestV1, type PersonAskCheckRequestV1 } from '@echo-brain/organization-api';
import { validatePersonAskProgressLineV3, validatePersonAskProgressResultLineV3 } from '@echo-brain/organization-api';
import type { PersonAnswerPreviousV1, PersonAnswerResearchSubjectV1, PersonAnswerThreadV1 } from '@echo-brain/organization-api';
import { PersonToolOutcomeErrorV1, type PersonToolProviderV1, type PersonToolVerbNameV1, type PersonToolVerbV1 } from '@echo-brain/organization-api';
import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { EmployeeMutationError, PersonClient } from "./client.js";
import { PersonAuthorityClientError, PersonContextMutationError, type ContextRouteName } from "./authority-client.js";
import { PersonClientSessionUnavailableError, type PersonSessionEndedCode } from "./session-store.js";
import { startPersonLoopbackHandoff } from "./browser-login-handoff.js";
import {
  readPersonOnboardingInvitation,
} from "./onboarding-invitation.js";
import { readPackagedPersonClientBuildIdentity } from "./package-identity.js";

const MAXIMUM_INPUT_BYTES = 64 * 1024;

interface Output {
  write(value: string): unknown;
}
export interface PersonClientCliDependencies {
  readonly tool_providers?: readonly PersonToolProviderV1[];
  readonly stdout?: Output;
  readonly stderr?: Output;
  readonly home_directory: string;
  readonly fetch?: typeof fetch;
  readonly allow_insecure_loopback?: boolean;
  readonly now?: () => string;
  readonly random_bytes?: (size: number) => Uint8Array;
  readonly random_uuid?: () => string;
  readonly read_input?: (secret_prompt?: string) => string | Promise<string>;
  readonly open_authorization_url?: (url: string) => boolean | Promise<boolean>;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Desktop cancellation aborts the underlying fetch rather than hiding a late reply. */
  readonly abort_signal?: AbortSignal;
}

const OPTIONS = {
  progress: { type: "boolean" },
  meeting: { type: "string" },
  "document-review": { type: "boolean" },
  "research-clarification": { type: "boolean" },
  "research-subjects": { type: "string" },
  "document-id": { type: "string" },
  audience: { type: "string" },
  "expected-membership-id": { type: "string" },
  "expected-authority": { type: "string" },
  "request-id": { type: "string" },
  "context-id": { type: "string" },
  "project-id": { type: "string" },
  project: { type: "string" },
  "source-id": { type: "string" },
  "revision-id": { type: "string" },
  "source-sha256": { type: "string" },
  "representation-sha256": { type: "string" },
  "anchor-sha256": { type: "string" },
  "audience-project-id": { type: "string" },
  "association-project-ids-json": { type: "string" },
  "audience-project-ids-json": { type: "string" },
  "membership-id": { type: "string" },
  role: { type: "string" },
  status: { type: "string" },
  cursor: { type: "string" },
  title: { type: "string" },
  file: { type: "string" },
  "authority-url": { type: "string" },
  invitation: { type: "string" },
  question: { type: "string" },
  previous: { type: "string" },
  threads: { type: "string" },
  query: { type: "string" },
  name: { type: "string" },
  email: { type: "string" },
  out: { type: "string" },
  limit: { type: "string" },
  "open-browser": { type: "boolean" },
  "record-sha256": { type: "string" },
  brief: { type: "boolean" },
  "only-me": { type: "boolean" },
  "include-own-notes": { type: "boolean" },
  ref: { type: "string" },
} as const;

/** Runs and tool meetings each use a versioned JSON request without sharing parser scope. */
const RUNS_OPTIONS = {
  request: { type: "string" },
} as const;

type Option = string;

const RULES: Readonly<
  Record<string, { accepts?: readonly Option[]; requires?: readonly Option[] }>
> = {
  "document-review": {},
  "documents-upload-v2": { accepts: ["file", "audience", "audience-project-id", "association-project-ids-json", "audience-project-ids-json", "title", "request-id"], requires: ["file", "title", "request-id"] },
  "documents-associate": { accepts: ["request-id", "document-id", "project-id"], requires: ["request-id", "document-id", "project-id"] },
  "documents-dissociate": { accepts: ["request-id", "document-id", "project-id"], requires: ["request-id", "document-id", "project-id"] },
  "documents-pending": { accepts: [], requires: [] },
  "documents-retry": { accepts: ["request-id"], requires: ["request-id"] },
  "documents-abandon": { accepts: ["request-id"], requires: ["request-id"] },
  "documents-status-v2": { accepts: ["request-id"], requires: ["request-id"] },
  "documents-search-v2": { accepts: ["project-id", "query", "limit", "cursor"] },
  "documents-download-v2": { accepts: ["document-id", "out", "project-id"], requires: ["document-id", "out"] },
  "projects-list-v2": { accepts: ["status"] },
  "projects-create": { accepts: ["request-id", "name"], requires: ["request-id", "name"] },
  "projects-read-v2": { accepts: ["project-id"], requires: ["project-id"] },
  "projects-rename": { accepts: ["request-id", "project-id", "name"], requires: ["request-id", "project-id", "name"] },
  "projects-archive": { accepts: ["request-id", "project-id"], requires: ["request-id", "project-id"] },
  "projects-unarchive": { accepts: ["request-id", "project-id"], requires: ["request-id", "project-id"] },
  "projects-leave": { accepts: ["request-id", "project-id"], requires: ["request-id", "project-id"] },
  "projects-members": { accepts: ["project-id"], requires: ["project-id"] },
  "projects-directory": { accepts: ["project-id", "query"], requires: ["project-id"] },
  directory: { accepts: ["query"] },
  "projects-member-add": { accepts: ["request-id", "project-id", "membership-id"], requires: ["request-id", "project-id", "membership-id"] },
  "projects-member-set": { accepts: ["request-id", "project-id", "membership-id", "role"], requires: ["request-id", "project-id", "membership-id", "role"] },
  "projects-member-remove": { accepts: ["request-id", "project-id", "membership-id"], requires: ["request-id", "project-id", "membership-id"] },
  "projects-associate": { accepts: ["request-id", "project-id", "context-id"], requires: ["request-id", "project-id", "context-id"] },
  "projects-dissociate": { accepts: ["request-id", "project-id", "context-id"], requires: ["request-id", "project-id", "context-id"] },
  "updates-submit-v3": { accepts: ["request-id", "title", "file", "audience", "audience-project-id", "association-project-ids-json", "audience-project-ids-json"], requires: ["request-id", "title", "file"] },
  "updates-status-v3": { accepts: ["request-id"], requires: ["request-id"] },
  login: {
    accepts: ["invitation", "authority-url", "open-browser"],
  },
  status: {},
  "session-refresh": {},
  logout: {},
  ask: {
    accepts: ["question", "project", "progress", "previous", "threads", "meeting", "document-review", "research-clarification", "research-subjects"],
    requires: ["question"],
  },
  list: { accepts: ["project", "only-me", "cursor"] },
  open: { accepts: ["ref", "cursor"], requires: ["ref"] },
  runs: { accepts: ["request"], requires: ["request"] },
  reviews: { accepts: ["request"], requires: ["request"] },
  changes: {},
  "project-activity": { accepts: ["include-own-notes"] },
  "ask-source": {
    accepts: ["source-id", "revision-id", "source-sha256", "representation-sha256", "anchor-sha256", "document-id", "project"],
    requires: ["source-id", "revision-id", "source-sha256", "representation-sha256", "anchor-sha256"],
  },
  "ask-check": { accepts: ["request"], requires: ["request"] },
  records: { accepts: ["limit", "query", "record-sha256", "brief"] },
  "tools": {},
  "native-review": {},
  "integrations": {},
  "employee-invite": {
    accepts: ["name", "email", "out"],
    requires: ["name", "email", "out"],
  },
  "employee-reissue": {
    accepts: ["email", "out"],
    requires: ["email", "out"],
  },
  "employee-revoke": {
    accepts: ["email"],
    requires: ["email"],
  },
  "employee-list": {},
};

function usage(): string {
  return "usage: echo-brain person <command> [options]";
}

const HELP: Readonly<Record<string, string>> = {
  person: `${usage()}

Start here:
  status                                      Who you are on this machine (no network).
  list --project <project-id> | --only-me     The newest items in one of your projects, or of what only you can read, 25 at a time.
  open --ref <ref>                            Read one item from list or from an ask citation.
  ask --question <text> [--project <project-id>]   Answer with citations.
list shows only what you can read now; next_cursor means more.

Commands:
  login       Sign in with an invitation or existing Authority identity.
  status      Show client build identity and sign-in state.
  session-refresh  Renew the local session with the Authority.
  logout      Remove the local session.
  list        List the newest notes, documents, imported meetings and approved meetings in one project, or only yours.
  open        Read one item by its ref from list or an ask citation.
  ask         Ask a question over context you may read.
  ask-check   Check whether you can still read what earlier answers cited, with no content.
  ask-source  Read one source-evidence packet an Ask citation names.
  runs        Read and act on impact runs and their open items.
  reviews     List, open and decide your meeting reviews.
  records     List records or search the current generation.
  directory   Find people in your organization by name.
  projects    Create projects, manage members, and browse permitted context.
  updates     Save and search original notes with your chosen visibility.
  documents   Upload, search, and download exact document originals.
  document-review  Open, draft, correct, approve or undo a private Markdown update.
  native-review  Exchange a private connected review with Field.
  employee    List, invite, reissue, or revoke an employee.
  tools       List tools, or set up, connect and disconnect one.
  integrations  List integrations enabled for the organization.
  changes     Check what moved in your own view, with no content.
  project-activity  When each of your projects last had something new from someone else, with no content.

Run \`echo-brain person <command> --help\` for command options.

Every command but login, status, session-refresh and logout takes paired --expected-membership-id <id> --expected-authority <origin>, the account it is for. Signed out or signed in as anyone else, it sends nothing; if the account changes while it runs, its output is not for that account. Either way it fails with code account_changed, signed_out, reauthentication_required or sign_in_required, and "sent" says whether its request went out.
`,
  login: `usage: echo-brain person login (--invitation <path> | --authority-url <url>) [--open-browser]

Provide exactly one identity option. --open-browser opens the handoff automatically; otherwise the URL is printed for manual opening.
`,
  status: `usage: echo-brain person status

Shows installed_version, client_build source_sha/source_kind, sign-in state, membership type, and Authority origin.
Client provenance does not identify the Authority build serving requests. Status is local and makes no network request.
`,
  "session-refresh": `usage: echo-brain person session-refresh

Renews the local session's access with the Authority and prints the account with its new access_expires_at and hard_reauthentication_at. The desktop runs it; other commands refresh on their own when access expires. A refresh past hard_reauthentication_at, or one that fails after leaving this machine, ends the session: sign in again with person login.
`,
  'native-review': `usage: echo-brain person native-review < request.json

Exchange an account-scoped document review with Echo Field.`,
  integrations: `usage: echo-brain person integrations

List the organization's enabled integrations. Use person tools to check your own connections.`,
  tools: `usage: echo-brain person tools [<setup|connect|disconnect|status|cancel|project|meetings> --tool <tool> [options]]

Without a verb, lists your organization's tools and your link to each; owners also see each tool's organization setup.
setup (owners only) and connect open the tool's page in your browser and wait. A token is read only from standard input.
Run \`echo-brain person tools <verb> --help\` for each tool's options.
`,
  logout: `usage: echo-brain person logout

Removes the local session. A revoked session is also removed locally.
`,
  ask: `usage: echo-brain person ask --question <text> [--project <project-id>] [--progress [--expected-membership-id <id> --expected-authority <origin>]] [--previous <json>] [--threads <json>] [--meeting <note-id>] [--document-review] [--research-clarification [--research-subjects <json>]]

Ask one question in plain language, of any length that fits the Ask's 1 MiB request; line breaks and tabs are fine, other control characters are not. It is sent as NFC text without edge whitespace. ECHO retrieves across context you may read. --project names the project page the question is asked on: research takes it as the likely subject and live tools keep that project's mappings. Answers include typed citations; each opens with person open --ref when it carries a ref, except a meeting's meeting:sha256:<digest>, which reads with person records --record-sha256 sha256:<digest> --brief, a follow-up's follow_up:<item_id>, which opens with person runs --request '{"schema_version":1,"operation":"item","item_id":"<item_id>"}', a project's project:<project-id>, which opens with person projects read-v2 --project-id <project-id>, and a tool's tool:<tool>, which person tools lists. A cited meeting record, note or document filed in projects of yours names them as "projects". A person and a tool container (a Jira project or Confluence space, with its key) carry no ref: a container's permalink opens it in its tool.

Ask asks POST /v7/person/ask, with every configured request-local live source, including Jira tickets and Confluence pages, ECHO's shared follow-ups as Home shows them, and your workspace: your projects, the people in your organization, your tools, and the Jira projects and Confluence spaces of the tools you connected. Global scope reads what your connected accounts can access; each project uses its saved provider mappings.

--progress prints what Ask is doing while it works, one {"ok":true,"progress":...} line per step: the stage, the kinds of source searched with how many items they found, and the items read once you may open them, follow-ups, projects, people, tools and tool containers included. Between steps, each heartbeat from the Authority prints one {"ok":true,"alive":true} line, so a caller can tell a long Ask from a stalled one. The last line is the usual {"ok":true,"result":...} with the answer's receipt: how many items research looked through. Ask has no time limit: it waits as long as the Authority keeps sending, and fails with code "stalled" after 40 seconds with nothing from it. Paired --expected-membership-id and --expected-authority bind it to its captured account: signed in as another, it asks nothing and prints no step.

--previous carries your previous turn as JSON: {"purpose":"follow_up" or "ask_again","question":...,"asked_at":...,"statements":[{"text":...,"citation_indexes":[...]}],"citations":[...]}, with that answer's sentences and citations as it carried them, within the Ask's request body. It is your own context, never evidence, and is not stored. A follow-up answers the full question it worked out, naming it as "question", or, when more than one thing could fit, has the outcome "clarify" and one full question per thing in "choices". Ask again also says what is different "since" the earlier answer. One that is not valid is refused with invalid_request. A follow-up may also carry the older turns of its thread, oldest first, as "earlier": each a turn like the previous one, without a purpose, and the label of its conversation as "label": one line of at most 80 characters. To recall your own wording, include complete user messages in the follow-up’s "messages" array. A reply’s "recalled" indexes refer to those messages, starting at zero. An empty list means the wording search found no match. To refer to an earlier quote, previous.recalled identifies its messages by their indexes in the list you send now.

--threads carries your other threads as JSON, most recently asked first: [{"questions":[the questions you typed in it, oldest first],"asked_at":...}], or [] when you have none. Each may carry its "label", every word of which is a word of its questions. Your own words only, never stored, and never beside an Ask again. The answer then says where the question belongs when not in the previous turn's thread: "thread" is {"kind":"new"}, or {"kind":"other","threads":[indexes into what you sent]} with the outcome "clarify" and no answer; "merge" lists the indexes of threads on the same subject. A list that is not valid is refused with invalid_request.

An ordinary answer to a follow-up sent with --threads or older turns may also name the conversation it continues, as "label": one line in your own words.

--meeting names the meeting page you ask from: the note id of a meeting you recorded. ECHO starts from that meeting, and a task ECHO drafts about the meeting is listed with its tasks.

--document-review allows the answer to identify your own words requesting a document update for review. Ask never changes a file.
--research-clarification lets ECHO ask you to choose between interpretations it finds while researching, even on your first question. To continue, send your original question with --research-subjects containing the selected labels and citations as JSON, for example [{"label":...,"citation":...}].
`,
  list: `usage: echo-brain person list (--project <project-id> | --only-me) [--cursor <next_cursor>]

Lists the newest things you can read now, 25 per page: notes, documents, imported meetings and approved meetings. Each row has a ref (person open reads it; an approved meeting's meeting:sha256:<digest> reads with person records --record-sha256 sha256:<digest> --brief), a title, when it was added (added_at), who can see it (only_me, team or project) and the projects you belong to that it is filed under. Rows never carry text.
Give exactly one scope. --project lists one project you belong to, as ask can read it there; its first page also shows the project. --only-me lists everything only you can read, filed in a project or not: your only-me notes and documents, meetings you imported, and approved meetings kept for you alone; a filed row names its projects.
Pass next_cursor as --cursor with the same scope for the next page; null means the end.
notice "meetings_unavailable" means meetings are still being indexed and come on a later page. A first page with no items and that notice is not the end: follow its next_cursor later. A later page that could only wait for meetings fails with unavailable (503): retry the same --cursor later.
`,
  open: `usage: echo-brain person open --ref <ref> [--cursor <next_cursor>]

Reads one item under your current access: a note's text, an imported meeting's notes, or a document's extracted text. Each is paged. Refs come from person list and from ask citations; an approved meeting (meeting:sha256:<digest>) is not opened here but read with person records --record-sha256 sha256:<digest> --brief. Anything you cannot read returns not_found. Pass next_cursor as --cursor with the same --ref for the next page.
`,
  "document-review": `usage: echo-brain person document-review < request.json

Reads one JSON object from standard input. Supply context_id and op (open, prepare, correct, discard, approve or undo).
When open returns a list with next_cursor, pass that value as cursor with the same context_id to see more files.
Prepare takes document_id. A draft lists changes, each with line, before and after lines. Correct takes token and replacements: for each change, in order, the lines to use in place of its after lines. Discard takes token. Approve and undo take token and a UUIDv4 request_id.
If a save or undo is unconfirmed, resend the identical request, including request_id, or reopen the review.
Prints {ok:true,result:<document review result>}.
`,
  reviews: `usage: echo-brain person reviews --request <json>

Reviews belong to you, independently of connected source tools. Requests use schema_version 1 and no tool_id:
  reviews      list your meeting reviews
  review_open  open one approval_id
  review       decide with approval_id, command_id, snapshot_sha256, action (approve or reject), routes and owners
Prints {ok:true,result:<operation result>}. Existing retained meetings remain reviewable after a source disconnects.
The first decision is final. If review returns already_decided:true, your changes did not apply. Use review_open to see the saved audience for each item. Retry an uncertain decision with the same command_id and unchanged request.
An opened review's action says its deadline twice: due_at is the time the meeting set, and due_on is the day to show for it (YYYY-MM-DD), its calendar day in the meeting's own time zone (UTC when the meeting names none), the same day the action's follow-up carries. due_on is null with no deadline, or when the deadline cannot be written as a day.
`,
  runs: `usage: echo-brain person runs --request <json>

Runs a versioned request against approved-record impact runs and the open items they found. Every request is {"schema_version":1,"operation":<operation>,...}:
  list                 your own impact runs
  start, retry, view   with run_id; view shows a finished run's impact card to anyone who can read its decision
  next                 starts your oldest queued impact check, as start does by run_id: idle when none is queued, busy while another of yours runs and one waits, pending while the search index catches up; the desktop sends it with each change check
  home                 what waits on you: Send rows, open items, and drafts (your follow-ups from a chat not sent yet); read "rows" reads no item live (every reach not_read)
  items                with scope mine, involved, run, record or project, an id for run, record and project, and an optional cursor; involved is mine plus the items you last handed on that you can still see; states (a non-empty list of unsent, open, done and not_relevant) pages over items in those states only, with the same states again beside a cursor; changed_since (a UTC millisecond time, mine and involved only) pages over the items sent, handed on or set since then, sent again beside a cursor; read "rows" answers the same page with no item read live (every reach not_read), and read "counts" the counts alone, with no cursor, states or changed_since
  item                 with item_id; read "rows" reads it with no live read
  send                 with run_id, command_id and items [{item_id, include, owner_membership_id?}] naming any of the run's unsent items: include true sends one to its owner, false dismisses it, and unlisted items stay unsent; the approver only
  set_state            with item_id and state open, done or not_relevant; the approver or the owner
  assign               with item_id and owner_membership_id; before send the approver only, then the approver, the owner or a lead of the decision's projects
  send_item            with item_id, command_id and include, and an optional owner_membership_id with include true: sends (true) or dismisses (false) one unsent follow-up from a chat on its own; its creator only, and a send needs an owner; the same command_id answers its first result again
  edit                 with item_id and expected (one line), due_on (YYYY-MM-DD, or null to clear it) or both: changes a follow-up from a chat; its creator only, until it is done or dismissed
A follow-up from a chat (an Ask answer drafted it) has run_id null, no decision, and its own due_on; can.edit and can.send say what you may do to it.
`,
  "project-activity": `usage: echo-brain person project-activity [--include-own-notes]

Reads when something new last arrived in each of your active projects from someone else, with no content: a meeting approved into it, a note or document filed into it, or a follow-up of its meetings sent, handed on or set to a new state. Each counts only when you can read it, and your own never counts in latest_at. --include-own-notes also reads your newest note in each project and your newest only-me note, as times. Prints echo-person-project-activity-v1 as its last line: one item per project, latest_at a UTC time or null when nothing arrived.
`,
  changes: `usage: echo-brain person changes

Checks what moved in your own view since you last looked, with no content: one fingerprint per area (projects, the follow-ups you sent, own or last handed on, and the meetings waiting for your review together with the state of your own impact checks), and how many seconds to wait before checking again (15 while one of your checks is queued or running or one of your approvals is publishing). It never starts a check: runs next does. Compare each fingerprint with the last one you saw and read that area again only when it differs. Prints echo-person-changes-v1 as its last line.
`,
  "ask-source": `usage: echo-brain person ask-source --source-id <source-id> --revision-id <revision-id> --source-sha256 <sha256:64hex> --representation-sha256 <sha256:64hex> --anchor-sha256 <sha256:64hex> [--document-id <document-id>] [--project <project-id>]

Reads one bounded immutable source-evidence packet cited by Ask. Use the exact citation fields. The server rechecks your current access and project association before returning it; this never downloads an original file.
`,
  "ask-check": `usage: echo-brain person ask-check --request <json>

Checks whether you can still read the sources earlier answers cited, with no content. The request is {"schema_version":1,"kind":"echo-person-ask-check-request-v1","items":[...]}: 1 to 100 items, each {"asked_at":<UTC millisecond time the turn was asked>,"citation":<the citation exactly as the answer carried it>}, for an approved record, a source revision, a follow-up, a ticket or a page. Each item is answered in order: same (you can read it now), unreadable (never why) or unknown (its tool is not connected, failed or ran out of time). Prints echo-person-ask-check-v1 as its last line.
`,
  directory: `usage: echo-brain person directory [--query <text>]

Lists active people in your organization by name, or narrows the list with a name search. Any signed-in member may use it; no project is needed. Shows names and membership IDs only.
`,
  records: `usage: echo-brain person records [--limit <1-100>] [--query <text>] [--record-sha256 <sha256:64hex> [--brief]]

Search --limit is 1–10; list --limit is 1–100. Queries use the same text bounds as Ask. Lists recent records, searches the current index, or retrieves one exact readable cited record. --limit can refine --query; --record-sha256 cannot be combined with either.
Each listed record has its approval id, its digest, which of your projects it is shared with (audience_project_ids) and filed in (association_project_ids), and the record as Ask cites it (cited).
--brief prints only the cited part of the one record asked for (echo-person-cited-record-v1): the meeting, when it was approved, its approver, its participants and its policy, and every decision, action and rationale, each with the atom id Ask citations carry and its quotes. A record you cannot read fails with not_found.
`,
  documents: `usage: echo-brain person documents <upload-v2|status-v2|pending|retry|abandon|search-v2|download-v2|associate|dissociate> [options]

Supports UTF-8 text/Markdown, PDF and Word .docx originals up to 25 MiB. Saving and text extraction are separate states. Project association does not change audience. Read a document's extracted text with person open --ref document:<document-id>. Extracted originals can contribute typed evidence to authorized Ask results.
`,
  "documents-upload-v2": `usage: echo-brain person documents upload-v2 --file <path> --title <title> --request-id <uuid> [--association-project-ids-json <canonical-project-id-array>] [--audience <only-me|team|project|projects>] [--audience-project-id <id>] [--audience-project-ids-json <canonical-project-id-array>]

Saves one exact original record with an immutable initial association set and independently selected audience. Defaults to Only me and no initial associations. Associations do not change who can read it. Project requires --audience-project-id, while projects requires --audience-project-ids-json. Project ID arrays must be canonical JSON: sorted, unique project IDs. If the outcome is unknown, retain and retry the same request through documents retry; later association changes do not alter the saved receipt.
`,
  "documents-associate": `usage: echo-brain person documents associate --document-id <id> --project-id <id> --request-id <uuid>

Links your saved document to a project without changing its audience. An Only me document remains private. Keep the exact request ID and coordinates for retry after an unknown outcome. Optional paired --expected-membership-id and --expected-authority bind the operation to its captured account.
`,
  "documents-dissociate": `usage: echo-brain person documents dissociate --document-id <id> --project-id <id> --request-id <uuid>

Removes the project association without deleting the original or changing its audience. The uploader or a project lead may remove an association they can read. Retry unknown outcomes using the same request ID and coordinates.
`,
  "documents-pending": `usage: echo-brain person documents pending

Lists this account's retained upload requests without reading source files or contacting the Authority.
`,
  "documents-retry": `usage: echo-brain person documents retry --request-id <uuid>

Resends the exact retained original and metadata, even after restart or source-file deletion. Check status-v2 first. Optional paired --expected-membership-id and --expected-authority bind the operation to its captured account.
`,
  "documents-abandon": `usage: echo-brain person documents abandon --request-id <uuid>

Explicitly removes only this account's local retry snapshot. This does not cancel or delete an Authority upload. Keep the request ID and check status-v2 or search-v2 before starting a new upload to avoid a duplicate. Optional paired --expected-membership-id and --expected-authority bind local cleanup to its captured account.
`,
  "documents-status-v2": `usage: echo-brain person documents status-v2 --request-id <uuid>

Reads V2 metadata and its immutable initial association set. Current associations are available from search-v2 results.
`,
  "documents-search-v2": `usage: echo-brain person documents search-v2 [--project-id <id>] [--query <text>] [--limit <1-20>] [--cursor <opaque>]

Lists or searches the documents you may read, whichever upload version saved them. Results preserve multi-project audience and current association coordinates.
`,
  "documents-download-v2": `usage: echo-brain person documents download-v2 --document-id <id> --out <new-file> [--project-id <id>]

Streams a document's exact saved original, whichever upload version saved it, to a new file and verifies its length and SHA-256 before publishing it atomically.
`,
  projects: `usage: echo-brain person projects <list-v2|create|read-v2|rename|archive|unarchive|leave|members|directory|member-add|member-set|member-remove|associate|dissociate> [options]

Projects organize original context. Association does not change its audience. Browse a project with person list --project <project-id> and read each item with person open --ref. Use person ask --project to ask from a project's page.
`,
  "projects-list-v2": `usage: echo-brain person projects list-v2 [--status <active|archived>]

Lists active projects by default, or archived projects when selected. V2 includes each project's lifecycle status.
`,
  "projects-create": `usage: echo-brain person projects create --request-id <uuid> --name <name>

Creates a project with you as its initial lead. Retain the request ID for exact replay after an unknown outcome.
`,
  "projects-read-v2": `usage: echo-brain person projects read-v2 --project-id <project-id>

Reads one accessible project with its active or archived lifecycle status.
`,
  "projects-rename": `usage: echo-brain person projects rename --request-id <uuid> --project-id <project-id> --name <name>

Leads rename an active project. Retain the exact request ID for replay.
`,
  "projects-archive": `usage: echo-brain person projects archive --request-id <uuid> --project-id <project-id>

Leads archive a project. Archived projects remain readable and can be unarchived.
`,
  "projects-unarchive": `usage: echo-brain person projects unarchive --request-id <uuid> --project-id <project-id>

Leads return an archived project to the active list.
`,
  "projects-leave": `usage: echo-brain person projects leave --request-id <uuid> --project-id <project-id>

Leaves a project. The last lead must appoint another lead before leaving.
`,
  "projects-members": `usage: echo-brain person projects members --project-id <project-id>

Lists the project's current members and leads.
`,
  "projects-directory": `usage: echo-brain person projects directory --project-id <project-id> [--query <text>]

Leads can browse active organization members by name, or narrow the directory with a display-name search.
`,
  "projects-member-add": `usage: echo-brain person projects member-add --request-id <uuid> --project-id <project-id> --membership-id <membership-id>

Leads add a member without changing an existing member's role. Retain the exact request for replay.
`,
  "projects-member-set": `usage: echo-brain person projects member-set --request-id <uuid> --project-id <project-id> --membership-id <membership-id> --role <member|lead>

Leads add members or change their project role. Retain the exact request for replay; the last lead cannot voluntarily leave or be demoted.
`,
  "projects-member-remove": `usage: echo-brain person projects member-remove --request-id <uuid> --project-id <project-id> --membership-id <membership-id>

Leads remove a project membership. Retain the exact request for replay.
`,
  "projects-associate": `usage: echo-brain person projects associate --request-id <uuid> --project-id <project-id> --context-id <context-id>

Associate one readable original with a project. Association does not change its audience; a private original stays private. Explicitly dissociate before moving it.
`,
  "projects-dissociate": `usage: echo-brain person projects dissociate --request-id <uuid> --project-id <project-id> --context-id <context-id>

Remove the association without changing the original or its audience. Refresh person list --project; old upload receipts retain their initial association.
`,
  updates: `usage: echo-brain person updates <submit-v3|status-v3> [options]

Uploads preserve the original text. Only me is the default; Team explicitly shares it with current organization members. No Slack approval or decision extraction is required. Read a note with person open --ref note:<context-id>.
`,
  "updates-submit-v3": `usage: echo-brain person updates submit-v3 --request-id <uuid> --title <title> --file <utf8-text-file> [--association-project-ids-json <canonical-project-id-array>] [--audience <only-me|team|project|projects>] [--audience-project-id <project-id>] [--audience-project-ids-json <canonical-project-id-array>]

Saves one UTF-8 text original (of any size that fits one 1 MiB request) with independent initial association and audience sets. Only me and no association are the defaults. Project requires --audience-project-id; projects requires --audience-project-ids-json. Both project ID arrays are canonical JSON: sorted, unique project IDs. An association never widens the audience. Keep the same request ID and immutable fields for exact V3 status/replay after an unknown outcome.
`,
  "updates-status-v3": `usage: echo-brain person updates status-v3 --request-id <uuid>

Shows that your note is stored: its request ID, its context ID and when it was received. It names no project and no audience; person open --ref note:<context-id> shows its visibility and the projects of yours it is filed in.
`,
  employee: `usage: echo-brain person employee <list|invite|reissue|revoke> [options]

Run \`echo-brain person employee <command> --help\` for required options.
`,
  "employee-invite": `usage: echo-brain person employee invite --name <name> --email <email> --out <absolute-path>

All options are required. --out must name a new file in a current-user 0700 directory.
`,
  "employee-reissue": `usage: echo-brain person employee reissue --email <email> --out <absolute-path>

All options are required. --out must name a new file in a current-user 0700 directory.
`,
  "employee-revoke": `usage: echo-brain person employee revoke --email <email>

--email is required. Revocation ends that employee membership immediately.
`,
  "employee-list": `usage: echo-brain person employee list

Shows each employee's name, canonical email, membership state, and invitation state. Owner only.
`,
};

const EMPLOYEE_ACTIONS = {
  invite: "employee-invite",
  reissue: "employee-reissue",
  revoke: "employee-revoke",
  list: "employee-list",
} as const;

const TOOL_VERBS: readonly PersonToolVerbNameV1[] = ['setup', 'connect', 'disconnect', 'status', 'cancel', 'project', 'meetings'];

function toolVerb(value: string | undefined): PersonToolVerbNameV1 | undefined {
  return TOOL_VERBS.find((verb) => verb === value);
}

/** Built from each registered tool, so help never names an option the parser refuses. */
function toolVerbHelp(value: string | undefined, providers: readonly PersonToolProviderV1[]): string | undefined {
  const verb = toolVerb(value);
  if (verb === undefined) return undefined;
  const tools = providers.flatMap((provider) => {
    const definition = provider.verbs[verb];
    if (definition === undefined) return [];
    const options = Object.entries(definition.options).map(([name, { type }]) => {
      const text = type === 'boolean' ? `--${name}` : `--${name} <value>`;
      return definition.requires?.includes(name) === true ? ` ${text}` : ` [${text}]`;
    }).join('');
    return [`  --tool ${provider.tool_id}${options}\n      ${definition.description}\n`];
  });
  return `usage: echo-brain person tools ${verb} --tool <tool> [options]\n\n${tools.join('')}`;
}

/** Tool ids are unique; a verb's options never shadow a core option or `--tool`, nor change type between tools. */
function registerToolProviders(list: readonly PersonToolProviderV1[]) {
  const providers = new Map<string, PersonToolProviderV1>();
  const options: Record<string, { readonly type: 'string' | 'boolean' }> = {};
  for (const provider of list) {
    let valid = !providers.has(provider.tool_id) && /^[a-z][a-z0-9-]*$/.test(provider.tool_id);
    for (const [verb, definition] of Object.entries(provider.verbs)) {
      valid &&= toolVerb(verb) !== undefined && definition !== undefined &&
        (definition.requires ?? []).every((name) => Object.hasOwn(definition.options, name));
      for (const [name, option] of Object.entries(definition?.options ?? {})) {
        valid &&= name !== 'tool' && !Object.hasOwn(OPTIONS, name) && (options[name] ?? option).type === option.type;
        options[name] = option;
      }
    }
    if (!valid) throw new Error('Person tool provider registration is invalid or duplicated');
    providers.set(provider.tool_id, provider);
  }
  return { providers, options };
}

function personClientCliHelp(argv: readonly string[], providers: readonly PersonToolProviderV1[]): string | undefined {
  if (argv.length === 3 && (argv[0] === 'updates' || argv[0] === 'projects' || argv[0] === 'documents') && argv[2] === '--help') return HELP[`${argv[0]}-${argv[1]}`];
  if (argv.length === 3 && argv[0] === 'tools' && argv[2] === '--help') return toolVerbHelp(argv[1], providers);
  if (argv.length === 1 && argv[0] === "--help") return HELP.person;
  if (argv.length === 2 && argv[1] === "--help") return HELP[argv[0] ?? ""];
  if (
    argv.length === 3 &&
    argv[0] === "employee" &&
    argv[2] === "--help"
  ) {
    const action = EMPLOYEE_ACTIONS[argv[1] as keyof typeof EMPLOYEE_ACTIONS];
    return action === undefined ? undefined : HELP[action];
  }
  return undefined;
}

function print(output: Output, value: unknown): void {
  output.write(`${JSON.stringify(value)}\n`);
}

function printDocument(output: Output, result: unknown): void {
  const text = `${JSON.stringify({ ok: true, result })}\n`;
  if (Buffer.byteLength(text) > 32 * 1024) throw new PersonAuthorityClientError('invalid_response', null, 'Document response exceeded its CLI output bound.');
  output.write(text);
}

function canonicalProjectIdArray(value: string | boolean | undefined, label: string): ReturnType<typeof parseCanonicalAssociationProjectIdsJsonV1> {
  if (value === undefined) return [];
  try { return parseCanonicalAssociationProjectIdsJsonV1(value); }
  catch { throw new Error(`${label} must be canonical JSON`); }
}

function uploadAudienceV3(values: Record<Option, string | boolean | undefined>) {
  const kind = values.audience === undefined ? 'only_me' : requiredText(values, 'audience').replace('only-me', 'only_me');
  if (kind === 'projects') {
    if (values['audience-project-id'] !== undefined) throw new Error('--audience-project-id is not valid for projects audience');
    return validatePersonUploadAudienceV3({ kind, project_ids: canonicalProjectIdArray(values['audience-project-ids-json'], '--audience-project-ids-json') });
  }
  if (kind === 'project') {
    if (values['audience-project-ids-json'] !== undefined) throw new Error('--audience-project-ids-json is not valid for project audience');
    return validatePersonUploadAudienceV3({ kind, project_id: requiredText(values, 'audience-project-id') });
  }
  if (kind !== 'only_me' && kind !== 'team') throw new Error('Invalid upload audience');
  if (values['audience-project-id'] !== undefined || values['audience-project-ids-json'] !== undefined) throw new Error('Audience project options require project audience');
  return validatePersonUploadAudienceV3({ kind });
}

function isContextAction(action: string): boolean {
  return action === 'directory' || action.startsWith('projects-') || action.startsWith('updates-') || action.startsWith('documents-');
}

function contextCliFailure(action: string, error: unknown, values: Record<Option, string | boolean | undefined>) {
  const mutation = ['projects-create', 'projects-rename', 'projects-archive', 'projects-unarchive', 'projects-leave', 'projects-member-add', 'projects-member-set', 'projects-member-remove', 'projects-associate', 'projects-dissociate', 'updates-submit-v3', 'documents-upload-v2', 'documents-retry', 'documents-associate', 'documents-dissociate'].includes(action);
  let requestId: string | undefined;
  try { requestId = validatePersonUpdateRequestId(values['request-id']); } catch { /* Never echo invalid caller input. */ }
  return {
    ok: false,
    action,
    error: error instanceof DocumentFileError ? error.message : error instanceof PersonAuthorityClientError ? error.message
      : error instanceof PersonClientSessionUnavailableError ? 'Sign in before requesting project context.'
      : 'Project context request is invalid. Check the command help and input bounds.',
    code: error instanceof DocumentFileError ? error.code : error instanceof PersonAuthorityClientError ? error.code
      : error instanceof PersonClientSessionUnavailableError ? error.code ?? 'sign_in_required' : 'invalid_request',
    ...(error instanceof PersonAuthorityClientError ? { status: error.status } : {}),
    ...(mutation ? {
      mutation_outcome: error instanceof PersonContextMutationError ? error.mutation_outcome : 'not_submitted',
      ...(requestId === undefined ? {} : { request_id: requestId }),
    } : {}),
  };
}

/** These act on the session itself; every other command acts for one account, and takes a pin. */
const SESSION_ACTIONS: ReadonlySet<string> = new Set(["login", "status", "session-refresh", "logout"]);
const PIN_OPTIONS: readonly Option[] = ["expected-membership-id", "expected-authority"];

interface AccountPin { readonly membership_id: string; readonly authority: string }

function accountPin(values: Record<Option, string | boolean | undefined>): AccountPin | undefined {
  const membership = values["expected-membership-id"];
  const authority = values["expected-authority"];
  if (membership === undefined && authority === undefined) return undefined;
  if (typeof membership !== "string" || typeof authority !== "string") throw new Error("--expected-membership-id and --expected-authority must be given together");
  return { membership_id: membership, authority };
}

type PinRefusal = "account_changed" | "signed_out" | PersonSessionEndedCode;

function pinRefusal(client: PersonClient, pin: AccountPin): PinRefusal | null {
  let signedIn: { readonly authority_origin: string; readonly membership_id: string };
  try {
    signedIn = client.sessionSummary();
  } catch (error) {
    // A session that cannot be read at all cannot be shown to be the pinned one.
    return error instanceof PersonClientSessionUnavailableError ? client.sessionEnded()?.reason ?? "signed_out" : "account_changed";
  }
  return signedIn.authority_origin === pin.authority && signedIn.membership_id === pin.membership_id ? null : "account_changed";
}

/** A pinned run that ended under another account, or none: what it printed is not for its account. */
class AccountPinError extends Error {
  constructor(readonly code: PinRefusal) {
    super("The signed-in account changed during the request");
    this.name = "AccountPinError";
  }
}

function assertPinned(client: PersonClient, pin: AccountPin | undefined): void {
  const refused = pin === undefined ? null : pinRefusal(client, pin);
  if (refused !== null) throw new AccountPinError(refused);
}

/** A refused pinned run: nothing went out (`sent` false), or the account changed while it ran. */
function pinRefused(action: string, code: PinRefusal, sent: boolean) {
  return {
    ok: false, action, code, sent,
    error: sent ? "The signed-in account changed during the request; its output is not for the expected account."
      : "Not signed in as the expected account; nothing was sent.",
  };
}

function optionalProject(values: Record<Option, string | boolean | undefined>) {
  return values.project === undefined ? undefined : validateProjectIdV1(requiredText(values, 'project'));
}

function projectChange(values: Record<Option, string | boolean | undefined>, kind: string) {
  return { schema_version: 1, kind, request_id: requiredText(values, 'request-id'), project_id: requiredText(values, 'project-id') };
}

const CONTEXT_COMMANDS: Readonly<Record<string, (values: Record<Option, string | boolean | undefined>) => readonly [ContextRouteName, unknown]>> = {
  'projects-list-v2': values => ['projectsV2', values.status === undefined ? {} : { status: requiredText(values, 'status') }],
  'projects-create': values => ['createProject', { schema_version: 1, kind: 'echo-project-create-v1', request_id: requiredText(values, 'request-id'), name: requiredText(values, 'name') }],
  'projects-read-v2': values => ['readProjectV2', requiredText(values, 'project-id')],
  'projects-rename': values => ['renameProject', { ...projectChange(values, 'echo-project-rename-v1'), name: requiredText(values, 'name') }],
  'projects-archive': values => ['archiveProject', { ...projectChange(values, 'echo-project-archive-v1'), archived: true }],
  'projects-unarchive': values => ['archiveProject', { ...projectChange(values, 'echo-project-archive-v1'), archived: false }],
  'projects-leave': values => ['leaveProject', projectChange(values, 'echo-project-leave-v1')],
  'projects-members': values => ['projectMembers', { project_id: validateProjectIdV1(values['project-id']) }],
  'projects-directory': values => ['projectDirectory', { project_id: validateProjectIdV1(values['project-id']),
    ...(values.query === undefined ? {} : { query: requiredText(values, 'query') }) }],
  directory: values => ['organizationDirectory', values.query === undefined ? {} : { query: requiredText(values, 'query') }],
  'projects-member-add': values => ['addProjectMember', { ...projectChange(values, 'echo-project-member-add-v1'), membership_id: requiredText(values, 'membership-id') }],
  'projects-member-set': values => ['setProjectMember', { ...projectChange(values, 'echo-project-member-set-v1'), membership_id: requiredText(values, 'membership-id'),
    role: requiredText(values, 'role') }],
  'projects-member-remove': values => ['removeProjectMember', { ...projectChange(values, 'echo-project-member-remove-v1'), membership_id: requiredText(values, 'membership-id') }],
  'projects-associate': values => ['associateProjectContext', { ...projectChange(values, 'echo-project-context-associate-v1'), context_id: requiredText(values, 'context-id') }],
  'projects-dissociate': values => ['dissociateProjectContext', { ...projectChange(values, 'echo-project-context-dissociate-v1'), context_id: requiredText(values, 'context-id') }],
  'updates-submit-v3': values => ['submitUpdateV3', { schema_version: 3, kind: 'echo-person-update-submit-v3', request_id: validatePersonUpdateRequestId(requiredText(values, 'request-id')),
    title: requiredText(values, 'title'), text: readUpdateFile(requiredText(values, 'file')),
    association_project_ids: canonicalProjectIdArray(values['association-project-ids-json'], '--association-project-ids-json'), audience: uploadAudienceV3(values) }],
  'updates-status-v3': values => ['updateStatusV3', requiredText(values, 'request-id')],
};

/**
 * Reads one secret line that is never echoed. A terminal gets one prompt line
 * on standard error, then raw-mode input read with no output stream at all;
 * closing the reader restores the terminal on Enter, Ctrl-C and every error.
 * Piped input gets no prompt and no echo.
 */
export async function readSecretLine(
  prompt: string,
  input: NodeJS.ReadableStream & { readonly isTTY?: boolean } = process.stdin,
  output: NodeJS.WritableStream = process.stderr,
): Promise<string> {
  const terminal = input.isTTY === true;
  if (terminal) output.write(`${prompt}\n`);
  return await readBoundedLine(input, undefined, terminal);
}

function readBoundedStdinLine(): Promise<string> {
  return readBoundedLine(process.stdin, process.stderr);
}

async function readDocumentReviewInput(input = process.stdin): Promise<string> {
  if (input.isTTY) throw new Error('Pipe one JSON request to standard input');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of input) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > MAX_ORGANIZATION_API_BODY_BYTES) throw new Error('Person client input exceeds the request bound');
    chunks.push(bytes);
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
}

async function readBoundedLine(input: NodeJS.ReadableStream, output: NodeJS.WritableStream | undefined, terminal?: boolean): Promise<string> {
  const prompt = createInterface({ input, output, terminal });
  try {
    const value = await prompt.question("");
    if (Buffer.byteLength(value, "utf8") > MAXIMUM_INPUT_BYTES) {
      throw new Error("Person client input exceeds 64 KiB");
    }
    return value;
  } finally {
    prompt.close();
  }
}

/** A `--previous` (ADR-0047) or `--threads` (ADR-0056) this client refuses before anything is sent. */
class AskPreviousError extends Error {}

/**
 * `--previous` as the Ask request would carry it, checked on its own against the question as it is sent; anything wrong
 * with it is an AskPreviousError. The question itself is the Authority's to judge.
 */
function askPreviousOf(values: Record<Option, string | boolean | undefined>): PersonAnswerPreviousV1 {
  let previous: unknown;
  try { previous = JSON.parse(requiredText(values, "previous")); }
  catch { throw new AskPreviousError("Ask previous JSON is invalid"); }
  const question = personQuestionToSend(requiredText(values, "question"));
  if (values.project !== undefined) validateProjectIdV1(requiredText(values, "project"));
  try {
    return validatePersonAnswerPreviousV1(previous, question);
  } catch (error) {
    throw new AskPreviousError(`Ask previous is invalid: ${(error as Error).message}`);
  }
}

/** `--threads` (ADR-0056) as the request would carry it; beside an Ask again it is refused by the request's own rule. */
function askThreadsOf(values: Record<Option, string | boolean | undefined>, previous: PersonAnswerPreviousV1 | undefined): readonly PersonAnswerThreadV1[] {
  let threads: unknown;
  try { threads = JSON.parse(requiredText(values, "threads")); }
  catch { throw new AskPreviousError("Ask threads JSON is invalid"); }
  try {
    if (previous?.purpose === "ask_again") validatePersonAnswerRequestV3({ schema_version: 3, question: previous.question, previous, threads });
    return validatePersonAnswerThreadsV1(threads);
  } catch (error) {
    throw new AskPreviousError(`Ask threads is invalid: ${(error as Error).message}`);
  }
}

function requiredText(
  values: Record<Option, string | boolean | undefined>,
  option: Option,
): string {
  const value = values[option];
  if (typeof value !== "string") throw new Error(`missing --${option}`);
  return value;
}

function requestOf<T>(values: Record<Option, string | boolean | undefined>, validate: (value: unknown) => T, name: string): T {
  try { return validate(JSON.parse(requiredText(values, 'request'))); }
  catch (error) { if (error instanceof SyntaxError) throw new Error(`${name} request JSON is invalid`); throw error; }
}

/** A positive --limit; `maximum` only where it is a paged list's page size (the rest follows by --cursor). */
function optionalRecordLimit(
  values: Record<Option, string | boolean | undefined>,
  maximum = Number.MAX_SAFE_INTEGER,
): number | undefined {
  const value = values.limit;
  if (value === undefined) return undefined;
  if (
    typeof value !== "string" ||
    !/^[1-9][0-9]*$/.test(value) ||
    Number(value) > maximum
  ) {
    throw new PersonQueryInputError("invalid_limit", maximum === Number.MAX_SAFE_INTEGER ? "--limit must be a positive integer" : `--limit must be an integer from 1 to ${maximum}`);
  }
  return Number(value);
}

/** --brief: the one record asked for, as Ask cites it. None readable is not_found. */
function citedRecord(listed: Awaited<ReturnType<PersonClient["records"]>>, recordSha256: string): PersonCitedRecordV1 {
  const records = listed.kind === "echo-clean-person-record-list-v2" ? listed.records : [];
  if (records.length === 0) throw new PersonAuthorityClientError("not_found", null, "No record you can read has that digest");
  if (records.length !== 1 || records[0]!.record_sha256 !== recordSha256) {
    throw new PersonAuthorityClientError("invalid_response", null, "Person Authority returned another record");
  }
  return records[0]!.cited;
}

interface BrowserOpenerOptions {
  readonly platform?: NodeJS.Platform;
  readonly spawn_sync?: typeof spawnSync;
}

export function openAuthorizationUrl(
  url: string,
  options: BrowserOpenerOptions = {},
): boolean {
  const platform = options.platform ?? process.platform;
  const command = platform === "darwin"
    ? "/usr/bin/open"
    : platform === "linux"
      ? "/usr/bin/xdg-open"
      : undefined;
  if (command === undefined) return false;
  try {
    const opened = (options.spawn_sync ?? spawnSync)(command, [url], {
      stdio: "ignore",
      timeout: 10_000,
      shell: false,
    });
    return opened.error === undefined && opened.status === 0;
  } catch {
    return false;
  }
}

/**
 * The Authority may use an OIDC login_hint to improve the directly opened
 * browser flow. It is private invitation metadata, so never repeat it in the
 * machine-readable receipt used for a manual-browser fallback.
 */
function manualAuthorizationUrl(authorizationUrl: string): string {
  const manual = new URL(authorizationUrl);
  manual.searchParams.delete("login_hint");
  return manual.toString();
}

async function completePersonLogin(input: {
  readonly client: PersonClient;
  readonly authority_url: string;
  readonly login_grant?: string;
  readonly invitation_expires_at?: string;
  /**
   * The address the invitation names. It is sent as an OIDC `login_hint` to
   * the directly opened browser, but is never written to the terminal's
   * machine-readable output.
   */
  readonly expected_email?: string;
  readonly stdout: Output;
  readonly random_bytes?: (size: number) => Uint8Array;
  readonly open_browser?: (url: string) => boolean | Promise<boolean>;
}): Promise<void> {
  const handoff = await startPersonLoopbackHandoff({
    ...(input.random_bytes === undefined
      ? {}
      : { random_bytes: input.random_bytes }),
  });
  try {
    let begun;
    let recoveredExistingInvitation = false;
    try {
      begun = await input.client.beginLogin(
        input.authority_url,
        input.login_grant,
        { url: handoff.url, token: handoff.token },
        input.expected_email,
      );
    } catch (error) {
      // A prior bootstrap may have completed even when its browser never
      // reached this short-lived receiver. Try the now-bound identity once;
      // an invitation is consumed only by a definitive bootstrap outcome.
      if (
        input.login_grant !== undefined &&
        error instanceof PersonAuthorityClientError &&
        error.code === "unauthorized" &&
        error.status === 401
      ) {
        try {
          begun = await input.client.beginLogin(
            input.authority_url,
            undefined,
            { url: handoff.url, token: handoff.token },
          );
        } catch (recoveryError) {
          if (
            recoveryError instanceof PersonAuthorityClientError &&
            recoveryError.code === "unauthorized" &&
            recoveryError.status === 401
          ) {
            throw new Error(
              "This ECHO invitation could not start and no existing ECHO identity was found. It may be in progress, expired, invalid, or already used. Ask the ECHO owner to reissue it if needed.",
            );
          }
          throw recoveryError;
        }
        recoveredExistingInvitation = true;
      } else {
        throw error;
      }
    }
    const browserOpened =
      input.open_browser === undefined
        ? undefined
        : await input.open_browser(begun.authorization_url);
    const expectedAccountNotice =
      input.expected_email === undefined || recoveredExistingInvitation
        ? ""
        : "Sign in with the account named in the private invitation. ";
    const browserWasOpened = browserOpened === true;
    print(input.stdout, {
      ok: true,
      phase: "open-browser",
      ...(browserWasOpened
        ? {}
        : { authorization_url: manualAuthorizationUrl(begun.authorization_url) }),
      expires_at: begun.expires_at,
      timing: `Browser sign-in lasts up to 10 minutes; complete it before ${begun.expires_at}. ` +
        (input.invitation_expires_at === undefined ? "" :
          `The separate invitation expires at ${input.invitation_expires_at} (15 minutes after issue). `) +
        "Keep this command running and use a browser on this machine that can reach its loopback address (127.0.0.1). " +
        "Opening this URL on another computer will not return sign-in here. If time runs out, rerun the command; ask your owner to reissue an expired invitation. Already-bound people can use person login --authority-url <url>.",
      ...(browserOpened === undefined ? {} : { browser_opened: browserOpened }),
      instruction: recoveredExistingInvitation
        ? browserWasOpened
          ? "An existing ECHO identity was found. Continue sign-in in the opened browser."
          : "An existing ECHO identity was found. Open authorization_url to continue sign-in."
        : browserWasOpened
          ? `${expectedAccountNotice}Complete sign-in in the opened browser.`
          : `${expectedAccountNotice}Open authorization_url to complete sign-in in your browser.`,
    });
    const handoffResult = await handoff.wait();
    if (handoffResult.kind === "error") {
      if (handoffResult.code === "identity_not_bound") {
        throw new Error(
          input.login_grant === undefined
            ? "No existing ECHO identity was found. Ask the ECHO owner for an invitation."
            : "Sign-in could not be completed with the account named in the private invitation. Ask the ECHO owner to reissue the invitation, then run this command again and choose that account in the Google account chooser.",
        );
      }
      if (handoffResult.code === "retryable") {
        throw new Error(
          "Person browser sign-in can be retried. The invitation remains usable: rerun the same command before it expires and choose the account named in the private invitation.",
        );
      }
      throw new Error("Person browser sign-in could not be completed");
    }
    print(input.stdout, {
      ok: true,
      phase: "installed",
      ...(await input.client.installSession(
        input.authority_url,
        handoffResult.session,
      )),
    });
  } finally {
    await handoff.close();
  }
}

function requireSignedOut(client: PersonClient): void {
  try {
    client.sessionSummary();
  } catch (error) {
    if (error instanceof PersonClientSessionUnavailableError) return;
    throw error;
  }
  throw new Error(
    "This Mac is already signed in to ECHO. Use the installed client for this person, or run `echo-brain person logout` before onboarding a different person.",
  );
}

export async function runPersonClientCli(
  argv: readonly string[],
  dependencies: PersonClientCliDependencies,
): Promise<number> {
  // No fallback to the real home: a caller that forgets one must fail, not read or write it.
  if (typeof dependencies?.home_directory !== "string") {
    throw new TypeError("runPersonClientCli needs an explicit home_directory");
  }
  const stdout = dependencies.stdout ?? process.stdout;
  const stderr = dependencies.stderr ?? process.stderr;
  const toolProviders = dependencies.tool_providers ?? [];
  const { providers, options: toolOptions } = registerToolProviders(toolProviders);
  const help = personClientCliHelp(argv, toolProviders);
  if (help !== undefined) {
    stdout.write(help);
    return 0;
  }
  const employeeAction =
    argv[0] === "employee" ? EMPLOYEE_ACTIONS[argv[1] as keyof typeof EMPLOYEE_ACTIONS] : undefined;
  const documentAction = argv[0] === 'documents' ? `documents-${argv[1] ?? ''}` : undefined;
  const updateAction = argv[0] === 'updates' && ['submit-v3', 'status-v3'].includes(argv[1] ?? '') ? `updates-${argv[1]}` : undefined;
  const projectAction = argv[0] === 'projects' ? `projects-${argv[1] ?? ''}` : undefined;
  const toolAction = argv[0] === 'tools' && argv[1] !== undefined && !argv[1].startsWith('-') ? `tools-${argv[1]}` : undefined;
  const verbName = toolAction === undefined ? undefined : toolVerb(argv[1]);
  const subcommandAction = documentAction ?? projectAction ?? updateAction ?? employeeAction ?? toolAction;
  const action = subcommandAction ?? (argv[0] ?? "");
  const rule = RULES[action] ?? (verbName === undefined ? undefined : { accepts: ['tool', ...Object.keys(toolOptions)], requires: ['tool'] });
  if (rule === undefined) {
    print(stderr, { ok: false, error: usage() });
    return 2;
  }

  let values: Record<Option, string | boolean | undefined> = {};
  let listRequest: PersonListRequestV1 | undefined;
    let openRequest: PersonOpenRequestV1 | undefined;
    let runsRequest: PersonRunsRequestV1 | undefined;
    let reviewRequest: PersonReviewRequestV1 | undefined;
    let askCheckRequest: PersonAskCheckRequestV1 | undefined;
    let askPrevious: PersonAnswerPreviousV1 | undefined;
    let askThreads: readonly PersonAnswerThreadV1[] | undefined;
    let researchSubjects: readonly PersonAnswerResearchSubjectV1[] | undefined;
  let toolVerbDefinition: PersonToolVerbV1 | undefined;
  let pin: AccountPin | undefined;
  try {
    const args = argv.slice(subcommandAction === undefined ? 1 : 2);
    // Accept a negative integer as a limit value so the existing bounds explain
    // it. Other dash-prefixed values retain parseArgs' strict option behavior.
    if (action === "records") {
      for (let i = 0; i < args.length; i += 1) {
        if (args[i] === "--limit" && /^-[0-9]+$/.test(args[i + 1] ?? "")) {
          args.splice(i, 2, `--limit=${args[i + 1]}`);
        } else if (args[i] === "--query" || args[i] === "--record-sha256") { i += 1; }
      }
    }
    const parsed = parseArgs({
      args,
      strict: true,
      tokens: true,
      allowPositionals: false,
      options: { ...OPTIONS, ...(action === 'runs' || action === 'reviews' || action === 'ask-check' ? RUNS_OPTIONS : {}), ...(verbName === undefined ? {} : { tool: { type: 'string' as const }, ...toolOptions }) },
    });
    values = parsed.values as Record<Option, string | boolean | undefined>;
    if (isContextAction(action)) {
      const seen = new Set<string>();
      for (const token of parsed.tokens) {
        if (token.kind !== 'option') continue;
        if (seen.has(token.name)) {
          delete values[token.name];
          throw new Error('Duplicate project context option');
        }
        seen.add(token.name);
      }
    }
    const accepted = new Set([...(rule.accepts ?? []), ...(SESSION_ACTIONS.has(action) ? [] : PIN_OPTIONS)]);
    for (const [name, value] of Object.entries(values)) {
      if (value !== undefined && value !== false && !accepted.has(name as Option)) {
        throw new Error(
          `--${name} is not valid with \`echo-brain person ${action}\``,
        );
      }
    }
    for (const required of rule.requires ?? []) {
      if (values[required] === undefined) {
        throw new Error(
          `\`echo-brain person ${action}\` requires --${required}`,
        );
      }
    }
    if (verbName !== undefined) {
      const tool = String(values.tool);
      toolVerbDefinition = providers.get(tool)?.verbs[verbName];
      if (toolVerbDefinition === undefined) throw new Error(usage());
      const command = `echo-brain person tools ${verbName} --tool ${tool}`;
      for (const [name, value] of Object.entries(values)) {
        if (value !== undefined && value !== false && name !== 'tool' && !PIN_OPTIONS.includes(name) && !Object.hasOwn(toolVerbDefinition.options, name)) {
          throw new Error(`--${name} is not valid with \`${command}\``);
        }
      }
      for (const required of toolVerbDefinition.requires ?? []) {
        if (values[required] === undefined) throw new Error(`\`${command}\` requires --${required}`);
      }
    }
    if (
      action === "login" &&
      (values.invitation === undefined) === (values["authority-url"] === undefined)
    ) {
      throw new Error(
        "`echo-brain person login` requires exactly one of --invitation or --authority-url",
      );
    }
    if (action === "records") {
      if (
        values["record-sha256"] !== undefined &&
        (values.limit !== undefined || values.query !== undefined)
      ) {
        throw new Error("--record-sha256 cannot be combined with --query or --limit");
      }
      if (
        typeof values["record-sha256"] === "string" &&
        !/^sha256:[a-f0-9]{64}$/.test(values["record-sha256"])
      ) {
        throw new Error("--record-sha256 must be sha256 followed by 64 lowercase hex characters");
      }
      if (values.brief === true && values["record-sha256"] === undefined) throw new Error("--brief requires --record-sha256");
    }
    const scopeFlags = ["project", "only-me"].filter((name) => values[name] !== undefined && values[name] !== false).map((name) => `--${name}`);
    if (action === "list" && scopeFlags.length !== 1) {
      throw new Error(scopeFlags.length === 0 ? "`echo-brain person list` needs --project or --only-me" : "--project and --only-me cannot be combined with `echo-brain person list`");
    }
    // Ask's usage keeps the pin under --progress, so a plain Ask with one is a usage error; every other account-scoped
    // command takes a pin on its own (accountPin).
    if (action === "ask" && (values["expected-membership-id"] !== undefined || values["expected-authority"] !== undefined) && values.progress !== true) {
      throw new Error("--expected-membership-id and --expected-authority require --progress with `echo-brain person ask`");
    }
    pin = accountPin(values);
    if (action === "ask" && values.previous !== undefined) askPrevious = askPreviousOf(values);
    if (action === "ask" && values.threads !== undefined) askThreads = askThreadsOf(values, askPrevious);
    if (action === "ask" && values["research-subjects"] !== undefined) {
      let subjects: unknown;
      try { subjects = JSON.parse(requiredText(values, "research-subjects")); }
      catch { throw new AskPreviousError("Ask research subjects JSON is invalid"); }
      try {
        researchSubjects = validatePersonAnswerRequestV3({ schema_version: 3, question: personQuestionToSend(requiredText(values, "question")),
          ...(askPrevious ? { previous: askPrevious } : {}), ...(values["research-clarification"] === true ? { research_clarification: true } : {}),
          research_subjects: subjects }).research_subjects;
      } catch (error) { throw new AskPreviousError(`Ask research subjects are invalid: ${(error as Error).message}`); }
    }
    if (action === "list") {
      listRequest = validatePersonListRequestV1({
        schema_version: 1,
        ...(values.project === undefined ? {} : { project_id: values.project }),
        ...(values["only-me"] === true ? { only_me: true } : {}),
        ...(values.cursor === undefined ? {} : { cursor: values.cursor }),
      });
    }
    if (action === "open") {
      openRequest = validatePersonOpenRequestV1({
        schema_version: 1,
        ref: values.ref,
        ...(values.cursor === undefined ? {} : { cursor: values.cursor }),
      });
    }
    if (action === 'reviews') reviewRequest = requestOf(values, validatePersonReviewRequestV1, 'Reviews');
    if (action === 'runs') runsRequest = requestOf(values, validatePersonRunsRequestV1, 'Runs');
    if (action === 'ask-check') askCheckRequest = requestOf(values, validatePersonAskCheckRequestV1, 'Ask check');
  } catch (error) {
    if (isContextAction(action)) {
      print(stderr, contextCliFailure(action, error, values));
      return 2;
    }
    const employeeMutation =
      action === "employee-invite" ||
      action === "employee-reissue" ||
      action === "employee-revoke";
    print(stderr, {
      ok: false,
      error: (error as Error).message,
      ...(error instanceof AskPreviousError ? { action, code: "invalid_request" } : {}),
      ...(error instanceof PersonQueryInputError ? { action, code: error.code } : {}),
      ...(employeeMutation
        ? {
            action,
            code: "outcome_unknown",
            mutation_outcome: "not_submitted",
          }
        : {}),
    });
    return 2;
  }

  const client = new PersonClient({
    home_directory: dependencies.home_directory,
    // A pinned run's own requests are refused under the session lease while another account is signed in. A refresh the
    // lease needs is not pinned: it renews whatever session is stored, as before.
    ...(pin === undefined ? {} : { account: pin }),
    ...(dependencies.fetch === undefined ? {} : { fetch: dependencies.fetch }),
    allow_insecure_loopback: dependencies.allow_insecure_loopback === true,
    ...(dependencies.now === undefined ? {} : { now: dependencies.now }),
    ...(dependencies.random_bytes === undefined
      ? {}
      : { random_bytes: dependencies.random_bytes }),
    ...(dependencies.random_uuid === undefined
      ? {}
      : { random_uuid: dependencies.random_uuid }),
  });
  const readInteractiveLine = dependencies.read_input ?? readBoundedStdinLine;
  const refusedBefore = pin === undefined ? null : pinRefusal(client, pin);
  if (refusedBefore !== null) {
    print(stderr, pinRefused(action, refusedBefore, false));
    return 1;
  }

  try {
    if (toolVerbDefinition !== undefined) {
      await toolVerbDefinition.run({
        host: { withToolSession: operation => client.withToolSession(operation, dependencies.abort_signal) },
        values, print: (value) => print(stdout, value),
        read_interactive_line: async () => await readInteractiveLine(),
        read_secret_line: async (prompt) => await (dependencies.read_input?.(prompt) ?? readSecretLine(prompt)),
        open_browser: dependencies.open_authorization_url ?? openAuthorizationUrl,
        sleep: async ms => {
          dependencies.abort_signal?.throwIfAborted();
          await (dependencies.sleep ?? ((delay: number) => new Promise<void>(resolve => setTimeout(resolve, delay))))(ms);
          dependencies.abort_signal?.throwIfAborted();
        } });
      assertPinned(client, pin);
      return 0;
    }
    switch (action) {
      case 'native-review': {
        let request: ReturnType<typeof nativeExchange>;
        try {
          const input = await (dependencies.read_input?.() ?? readDocumentReviewInput());
          if (Buffer.byteLength(input, 'utf8') > NATIVE_REVIEW_MAX_BYTES) throw new Error();
          request = nativeExchange(JSON.parse(input));
        } catch {
          print(stderr, { ok: false, action, code: 'invalid_request', error: 'Supply a valid review exchange on standard input.' });
          return 2;
        }
        const result = await client.nativeReview(request);
        assertPinned(client, pin);
        print(stdout, { ok: true, result });
        return 0;
      }
      case 'document-review': {
        let request: ReturnType<typeof validateDocumentReviewRequestV1>;
        try {
          const json = await (dependencies.read_input?.() ?? readDocumentReviewInput());
          if (Buffer.byteLength(json, 'utf8') > MAX_ORGANIZATION_API_BODY_BYTES) throw new Error();
          request = validateDocumentReviewRequestV1(JSON.parse(json));
        } catch {
          print(stderr, { ok: false, action, code: 'invalid_request', error: 'Supply a valid document review request on standard input.' });
          return 2;
        }
        const result = await client.documentReview(request, dependencies.abort_signal);
        assertPinned(client, pin);
        print(stdout, { ok: true, result });
        return 0;
      }
      case 'documents-upload-v2': {
        const requestId = validatePersonUpdateRequestId(requiredText(values, 'request-id'));
        printDocument(stdout, await client.uploadDocumentV2({ file: requiredText(values, 'file'), request_id: requestId,
          title: requiredText(values, 'title'), audience: uploadAudienceV3(values),
          association_project_ids: canonicalProjectIdArray(values['association-project-ids-json'], '--association-project-ids-json') }));
        break;
      }
      case 'documents-associate':
      case 'documents-dissociate': {
        const validate = action === 'documents-associate' ? validatePersonDocumentAssociateV1 : validatePersonDocumentDissociateV1;
        const request = validate({ schema_version: 1, kind: action === 'documents-associate' ? 'echo-person-document-associate-v1' : 'echo-person-document-dissociate-v1',
          request_id: requiredText(values, 'request-id'), document_id: requiredText(values, 'document-id'), project_id: requiredText(values, 'project-id') });
        printDocument(stdout, await client.changeDocumentAssociation(request));
        break;
      }
      case 'documents-pending':
        printDocument(stdout, client.pendingDocuments());
        break;
      case 'documents-retry':
      case 'documents-abandon': {
        const requestId = requiredText(values, 'request-id');
        printDocument(stdout, action === 'documents-retry' ? await client.retryDocument(requestId) : client.abandonDocument(requestId));
        break;
      }
      case 'documents-status-v2':
        printDocument(stdout, await client.documentStatusV2(requiredText(values, 'request-id')));
        break;
      case 'documents-search-v2':
        printDocument(stdout, await client.searchDocumentsV2(validatePersonDocumentSearchV2({ schema_version: 2, kind: 'echo-person-document-search-v2',
          project_id: values['project-id'] === undefined ? null : validateProjectIdV1(values['project-id']), query: values.query === undefined ? '' : requiredText(values, 'query'),
          limit: optionalRecordLimit(values, 20) ?? 10, cursor: values.cursor === undefined ? null : requiredText(values, 'cursor') })));
        break;
      case 'documents-download-v2':
        printDocument(stdout, await client.downloadDocumentV2(requiredText(values, 'document-id'), requiredText(values, 'out'), values['project-id'] === undefined ? undefined : requiredText(values, 'project-id')));
        break;
      case "login": {
        requireSignedOut(client);
        const invitation =
          typeof values.invitation === "string"
            ? readPersonOnboardingInvitation(values.invitation)
            : undefined;
        const authorityUrl = invitation?.authority_url ?? requiredText(values, "authority-url");
        await completePersonLogin({
          client,
          authority_url: authorityUrl,
          login_grant: invitation?.login_grant,
          invitation_expires_at: invitation?.expires_at,
          expected_email: invitation?.expected_email,
          stdout,
          ...(dependencies.random_bytes === undefined
            ? {}
            : { random_bytes: dependencies.random_bytes }),
          ...(values["open-browser"] === true
            ? {
                open_browser: async (url: string) => {
                  const opened = await (
                    dependencies.open_authorization_url ?? openAuthorizationUrl
                  )(url);
                  if (!opened) throw new Error("Person browser could not be opened. Set a default browser, or rerun without --open-browser and open authorization_url on this same machine; its browser must reach 127.0.0.1.");
                  return true;
                },
              }
            : {}),
        });
        break;
      }
      case "status": {
        const identity = readPackagedPersonClientBuildIdentity();
        try {
          const session = client.sessionSummary();
          print(stdout, {
            schema_version: 1,
            kind: "echo-person-client-status-v1",
            installed_version: identity.product_version,
            client_build: { source_sha: identity.source_sha, source_kind: identity.source_kind },
            signed_in: true,
            display_name: session.display_name,
            membership_id: session.membership_id,
            membership_type: session.membership_type,
            connected_authority: session.authority_origin,
            hard_reauthentication_at: session.hard_reauthentication_at,
          });
        } catch (error) {
          if (!(error instanceof PersonClientSessionUnavailableError)) {
            throw error;
          }
          const ended = client.sessionEnded();
          print(stdout, {
            schema_version: 1,
            kind: "echo-person-client-status-v1",
            installed_version: identity.product_version,
            client_build: { source_sha: identity.source_sha, source_kind: identity.source_kind },
            signed_in: false,
            display_name: null,
            membership_type: null,
            connected_authority: null,
            session_ended: ended === null ? null : { reason: ended.reason, connected_authority: ended.authority_origin },
          });
        }
        break;
      }
      case "session-refresh":
        print(stdout, { ok: true, ...(await client.refresh()) });
        break;
      case "logout":
        await client.logout();
        print(stdout, { ok: true });
        break;
      case "ask": {
        const question = personQuestionToSend(requiredText(values, "question"));
        const scope = values.project === undefined ? undefined : validateProjectIdV1(requiredText(values, "project"));
        const documentReview = values["document-review"] === true;
        const researchClarification = values["research-clarification"] === true;
        if (values.progress === true) {
          // One line per step event as it arrives; the last line is the answer's, with its receipt.
          // Progress V3 lines: a step may name a follow-up, a project, a person, a tool or a tool container.
          // Each heartbeat prints an alive line, so a caller waits on liveness, not on a clock.
          const answer = await client.askWithLiveProgress(question, scope, dependencies.abort_signal,
            progress => print(stdout, validatePersonAskProgressLineV3({ ok: true, progress })), askPrevious,
            () => print(stdout, { ok: true, alive: true }), askThreads, researchClarification, researchSubjects, typeof values.meeting === "string" ? values.meeting : undefined, documentReview);
          print(stdout, validatePersonAskProgressResultLineV3({ ok: true, result: answer.result, receipt: answer.receipt }));
          break;
        }
        print(stdout, { ok: true, result: await client.askWithLiveSources(question, scope, dependencies.abort_signal, askPrevious, askThreads, researchClarification, researchSubjects, typeof values.meeting === "string" ? values.meeting : undefined, documentReview) });
        break;
      }
      case "list":
        print(stdout, { ok: true, result: await client.list(listRequest!, dependencies.abort_signal) });
        break;
      case "open":
        print(stdout, { ok: true, result: await client.open(openRequest!, dependencies.abort_signal) });
        break;
      case 'reviews':
        print(stdout, { ok: true, result: await personReviewCommandV1({ withToolSession: operation => client.withToolSession(operation, dependencies.abort_signal) }, reviewRequest!) });
        break;
      case 'runs':
        print(stdout, { ok: true, result: await client.runs(runsRequest!, dependencies.abort_signal) });
        break;
      case 'ask-check':
        // The bare check is the last line, as the desktop reads it.
        print(stdout, await client.askCheck(askCheckRequest!, dependencies.abort_signal));
        break;
      case 'changes':
        // The bare change check is the last line, as the desktop reads it.
        print(stdout, await client.changes(dependencies.abort_signal));
        break;
      case 'project-activity':
        // The bare project activity is the last line, as the desktop reads it.
        print(stdout, await client.projectActivity(dependencies.abort_signal, values["include-own-notes"] === true));
        break;
      case "ask-source": {
        const project_id = optionalProject(values);
        print(stdout, {
          ok: true,
          result: await client.askSourceEvidence(validatePersonSourceEvidenceReadRequestV1({
            schema_version: 1,
            scope: project_id === undefined ? { kind: "global" } : { kind: "project", project_id },
            citation: {
              kind: "source_revision",
              source_id: requiredText(values, "source-id"),
              revision_id: requiredText(values, "revision-id"),
              source_sha256: requiredText(values, "source-sha256"),
              representation_sha256: requiredText(values, "representation-sha256"),
              anchor_sha256: requiredText(values, "anchor-sha256"),
              ...(values["document-id"] === undefined ? {} : { document_id: requiredText(values, "document-id") }),
            },
          })),
        });
        break;
      }
      case "records": {
        const query = values.query;
        const recordSha256 = values["record-sha256"];
        if (query !== undefined) validatePersonQueryText(query);
        const records = await client.records(
          optionalRecordLimit(values),
          typeof query === "string" ? query : undefined,
          typeof recordSha256 === "string" ? recordSha256 as `sha256:${string}` : undefined,
        );
        print(stdout, { ok: true, result: values.brief === true ? citedRecord(records, String(recordSha256)) : records });
        break;
      }
      case "integrations":
        print(stdout, { ok: true, result: await client.integrations() });
        break;
      case "tools":
        print(stdout, { ok: true, result: await client.tools() });
        break;
      case "employee-invite":
        print(stdout, {
          ok: true,
          ...(await client.inviteEmployee({
            name: requiredText(values, "name"),
            email: requiredText(values, "email"),
            output_path: requiredText(values, "out"),
          })),
        });
        break;
      case "employee-list":
        print(stdout, { ok: true, result: await client.employees() });
        break;
      case "employee-reissue":
        print(stdout, {
          ok: true,
          ...(await client.reissueEmployee({
            email: requiredText(values, "email"),
            output_path: requiredText(values, "out"),
          })),
        });
        break;
      case "employee-revoke":
        await client.revokeEmployee(requiredText(values, "email"));
        print(stdout, { ok: true, revoked: true });
        break;
      default: {
        // Own entries only: an Object.prototype name (toString, __proto__ ...) is no project-context command.
        const command = Object.hasOwn(CONTEXT_COMMANDS, action) ? CONTEXT_COMMANDS[action] : undefined;
        if (command === undefined) break;
        const [route, request] = command(values);
        print(stdout, await client.context(route, request));
      }
    }
    assertPinned(client, pin);
    return 0;
  } catch (error) {
    // Under another account by now, or none, that is the failure, whatever else went wrong: the request may have gone out.
    const refused = pin === undefined ? null : error instanceof AccountPinError ? error.code : pinRefusal(client, pin);
    if (refused !== null) {
      print(stderr, pinRefused(action, refused, true));
      return 1;
    }
    if (isContextAction(action)) {
      print(stderr, contextCliFailure(action, error, values));
      return 1;
    }
    print(stderr, {
      ok: false,
      action,
      error: action === "ask" && error instanceof PersonAuthorityClientError &&
        error.code === "invalid_output" && error.status === 502
        ? "Answer generation returned an invalid response."
        : error instanceof PersonAuthorityClientError || error instanceof PersonQueryInputError ||
        error instanceof PersonClientSessionUnavailableError || !["ask", "records", "list", "open"].includes(action)
        ? (error as Error).message : "Person request could not be completed",
      ...(error instanceof PersonAuthorityClientError ? { code: error.code, status: error.status } : {}),
      ...(error instanceof PersonQueryInputError ? { code: error.code } : {}),
      ...(error instanceof PersonClientSessionUnavailableError && error.code !== undefined ? { code: error.code } : {}),
      ...(error instanceof PersonToolOutcomeErrorV1 ? { reason: error.reason } : {}),
      ...(error instanceof EmployeeMutationError
        ? { code: error.code, mutation_outcome: error.mutation_outcome }
        : {}),
    });
    return 1;
  }
}
