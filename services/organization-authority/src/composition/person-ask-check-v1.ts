import type Database from 'better-sqlite3';
import {
  PERSON_ASK_CHECK_KIND_V1,
  validatePersonAskCheckV1,
  type PersonAnswerEvidenceCitationV8,
  type PersonAskCheckItemV1,
  type PersonAskCheckRequestItemV1,
  type PersonAskCheckV1,
  type PersonPageCitationV1,
  type PersonTicketCitationV1,
} from '@echo-brain/organization-api';
import type { PersonAccessAuthorization } from '@echo-brain/organization-authority-kernel/application/ports/person-access-authorization';
import { AuthorityOperationError } from '@echo-brain/organization-authority-kernel/domain/errors';
import type { SqliteImpactItemsV1 } from '../adapters/persistence/sqlite/impact-items-v1.js';
import type { SqliteOpenItemPeopleV1 } from '../adapters/persistence/sqlite/open-item-people-v1.js';
import type { SqlitePersonOriginalContextRetrievalV1 } from '../adapters/persistence/sqlite/person-original-context-retrieval-v1.js';
import type { SqliteProjectContextRepositoryV1 } from '../adapters/persistence/sqlite/project-context-v1.js';
import type { PersonPageCheckV1, PersonSourceCheckV1, PersonTicketCheckV1 } from '../application/ports/person-source-check-v1.js';
import type { PersonAskCheckHttpApplicationV1 } from '../presentation/person-ask-check-http-application.js';
import { assessOpenItemsV1, errorCodeV1, observeEventV1, openItemDecisionsReaderV1, openItemViewerV1 } from './person-open-items-v1.js';
import { recordProjectAuthorizationOfGrantsV1, type RecordProjectAuthorizationV1 } from './person-record-project-scope-v1.js';
import type { PersonReadableDecisionProjectsV1 } from './person-record-search-route.js';

/**
 * `unreadable` never says whether a source is hidden, deleted or never existed. The answer carries no label, text,
 * count or id, and no ticket field or page body is read. One deferred read transaction: no `BEGIN IMMEDIATE` and no
 * audit row, since the check releases nothing. The live reads follow it, all within the deadline. A source whose tool
 * is not connected, fails or runs past the deadline is `unknown`, and the failure is reported without content.
 */
export interface CreatePersonAskCheckV1Options {
  readonly database: Database.Database;
  readonly sessions: { authenticateAccess(input: { readonly access_token: string }): PersonAccessAuthorization };
  readonly projects: Pick<SqliteProjectContextRepositoryV1, 'personChangeView'>;
  readonly records: PersonReadableDecisionProjectsV1;
  readonly originals: Pick<SqlitePersonOriginalContextRetrievalV1, 'checkSourceRevisions'>;
  readonly items: Pick<SqliteImpactItemsV1, 'readMany'>;
  readonly people: Pick<SqliteOpenItemPeopleV1, 'people' | 'leadsAny'>;
  readonly live?: readonly PersonSourceCheckV1[];
  /** One content-free line of JSON on standard error by default. */
  readonly on_live_failure?: (event: PersonAskCheckLiveFailureV1) => void;
  readonly deadline_ms?: number;
}
/** `code` is the error's Authority code, `error` otherwise, or `deadline`. */
export interface PersonAskCheckLiveFailureV1 { readonly kind: 'person_ask_check_live_read'; readonly reason: 'tickets' | 'pages'; readonly code: string }

const PERSON_ASK_CHECK_DEADLINE_MS_V1 = 15_000;

const SAME: PersonAskCheckItemV1 = Object.freeze({ state: 'same' });
const UNREADABLE: PersonAskCheckItemV1 = Object.freeze({ state: 'unreadable' });
const UNKNOWN: PersonAskCheckItemV1 = Object.freeze({ state: 'unknown' });

type CheckedCitation<K extends PersonAnswerEvidenceCitationV8['kind']> = Extract<PersonAnswerEvidenceCitationV8, { readonly kind: K }>;
interface Entry<C> { readonly index: number; readonly citation: C }

function entriesOf<K extends PersonAnswerEvidenceCitationV8['kind']>(items: readonly PersonAskCheckRequestItemV1[], kind: K): Entry<CheckedCitation<K>>[] {
  return items.flatMap((item, index) => (item.citation.kind === kind ? [{ index, citation: item.citation as CheckedCitation<K> }] : []));
}

function aborted(signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (signal.aborted) resolve();
    else signal.addEventListener('abort', () => resolve(), { once: true });
  });
}

export function createPersonAskCheckV1(options: CreatePersonAskCheckV1Options): PersonAskCheckHttpApplicationV1 {
  const deadlineMs = options.deadline_ms ?? PERSON_ASK_CHECK_DEADLINE_MS_V1;
  const report = (reason: PersonAskCheckLiveFailureV1['reason'], code: string): void =>
    observeEventV1(options.on_live_failure, Object.freeze({ kind: 'person_ask_check_live_read' as const, reason, code }));
  const checkOf = (kind: 'ticket' | 'page', toolId: string): PersonSourceCheckV1 | undefined =>
    options.live?.find(check => check.kind === kind && check.tool_id === toolId);

  function readDatabase(access_token: string, items: readonly PersonAskCheckRequestItemV1[], answers: (PersonAskCheckItemV1 | undefined)[]): void {
    const authorization = options.sessions.authenticateAccess({ access_token });
    let view: ReturnType<CreatePersonAskCheckV1Options['projects']['personChangeView']> | undefined;
    const projectView = () => (view ??= options.projects.personChangeView(authorization));
    let grants: RecordProjectAuthorizationV1 | undefined;
    // A capture of its own would need a transaction of its own. A cited record and a cited follow-up's record are one
    // lookup.
    const records = openItemDecisionsReaderV1(options.records, access_token, () => (grants ??= recordProjectAuthorizationOfGrantsV1(projectView().grants)));
    // Active or archived, as research cites it.
    const projects = entriesOf(items, 'project');
    if (projects.length > 0) {
      const member = new Set<string>(projectView().projects.map(project => project.project_id));
      for (const { index, citation } of projects) answers[index] = member.has(citation.project_id) ? SAME : UNREADABLE;
    }
    const decisions = entriesOf(items, 'approved_record');
    if (decisions.length > 0) {
      const readable = records.readableDecisions({ access_token, record_sha256s: [...new Set(decisions.map(({ citation }) => citation.record_sha256))] });
      for (const { index, citation } of decisions) answers[index] = readable.has(citation.record_sha256) ? SAME : UNREADABLE;
    }
    const originals = entriesOf(items, 'source_revision');
    if (originals.length > 0) {
      const states = options.originals.checkSourceRevisions({ access_token, citations: originals.map(({ citation }) => citation) });
      originals.forEach(({ index }, at) => { answers[index] = states[at] === 'same' ? SAME : UNREADABLE; });
    }
    const followUps = entriesOf(items, 'follow_up');
    if (followUps.length > 0) {
      const found = options.items.readMany(followUps.map(({ citation }) => citation.item_id));
      const seen = new Set(assessOpenItemsV1({ records, people: options.people }, openItemViewerV1(access_token, authorization), [...found.values()]).assessed
        .filter(entry => entry.access.see_row).map(entry => entry.row.item_id));
      for (const { index, citation } of followUps) answers[index] = seen.has(citation.item_id) ? SAME : UNREADABLE;
    }
  }

  return Object.freeze({
    async check(input: Parameters<PersonAskCheckHttpApplicationV1['check']>[0]): Promise<PersonAskCheckV1> {
      input.signal?.throwIfAborted();
      const started = performance.now();
      if (options.database.inTransaction) throw new Error('The Ask source check opens its own read transaction');
      const { access_token, request: { items } } = input;
      const answers: (PersonAskCheckItemV1 | undefined)[] = items.map(() => undefined);
      options.database.transaction(() => { readDatabase(access_token, items, answers); }).deferred();

      // A tool this Authority does not connect leaves its sources unknown; one on another site than the tool's is
      // never readable through it.
      const tickets = new Map<PersonTicketCheckV1, Entry<PersonTicketCitationV1>[]>();
      const pages = new Map<PersonPageCheckV1, Entry<PersonPageCitationV1>[]>();
      const group = <C, K>(groups: Map<K, Entry<C>[]>, check: K, entry: Entry<C>): void => { groups.set(check, [...(groups.get(check) ?? []), entry]); };
      for (const entry of [...entriesOf(items, 'ticket'), ...entriesOf(items, 'page')]) {
        const check = checkOf(entry.citation.kind, entry.citation.tool_id);
        if (check === undefined) continue;
        if (entry.citation.external_scope_id !== (typeof check.external_scope_id === 'function' ? check.external_scope_id(access_token) : check.external_scope_id)) answers[entry.index] = UNREADABLE;
        else if (check.kind === 'ticket') group(tickets, check, entry as Entry<PersonTicketCitationV1>);
        else group(pages, check, entry as Entry<PersonPageCitationV1>);
      }
      if (tickets.size + pages.size > 0) {
        const deadline = new AbortController();
        const signal = input.signal === undefined ? deadline.signal : AbortSignal.any([input.signal, deadline.signal]);
        let timedOut = false;
        // A cancelled request is not an outage, and reports nothing.
        const failed = (reason: PersonAskCheckLiveFailureV1['reason'], error: unknown): void => {
          if (input.signal?.aborted !== true) report(reason, timedOut ? 'deadline' : errorCodeV1(error));
        };
        // A request's at most 100 items keep a tool to its two metadata calls of 50 ids.
        const readTickets = async (check: PersonTicketCheckV1, entries: readonly Entry<PersonTicketCitationV1>[]): Promise<void> => {
          const readable = await check.readable({ access_token, ticket_ids: [...new Set(entries.map(({ citation }) => citation.ticket_id))], signal });
          for (const { index, citation } of entries) answers[index] = readable.has(citation.ticket_id) ? SAME : UNREADABLE;
        };
        const readPages = async (check: PersonPageCheckV1, entries: readonly Entry<PersonPageCitationV1>[]): Promise<void> => {
          const versions = await check.versions({ access_token, page_ids: [...new Set(entries.map(({ citation }) => citation.page_id))], signal });
          for (const { index, citation } of entries) answers[index] = versions.has(citation.page_id) ? SAME : UNREADABLE;
        };
        const reads = [
          ...[...tickets].map(([check, entries]) => readTickets(check, entries).catch(error => { failed('tickets', error); })),
          ...[...pages].map(([check, entries]) => readPages(check, entries).catch(error => { failed('pages', error); })),
        ];
        // The deadline counts from the start of the request, the database read included.
        const timer = setTimeout(() => { timedOut = true; deadline.abort(new AuthorityOperationError('unavailable', 'The Ask source check ran out of time')); },
          Math.max(0, deadlineMs - (performance.now() - started)));
        // A read that answers after this race answers nothing, and its sources stay unknown.
        try {
          await Promise.race([Promise.all(reads), aborted(signal)]);
        } finally {
          clearTimeout(timer);
          deadline.abort();
        }
      }
      input.signal?.throwIfAborted();
      try {
        return validatePersonAskCheckV1({ schema_version: 1, kind: PERSON_ASK_CHECK_KIND_V1, items: answers.map(answer => answer ?? UNKNOWN) }, input.request);
      } catch {
        throw new AuthorityOperationError('invalid_output', 'Ask check response is invalid');
      }
    },
  });
}
