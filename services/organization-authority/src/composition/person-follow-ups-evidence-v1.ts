import { canonicalSha256, type Sha256Digest } from '@echo-brain/federation-protocol';
import {
  validatePersonFollowUpEvidenceV1,
  type PersonFollowUpEvidenceV1,
} from '@echo-brain/organization-api';
import { isCalendarDay } from '@echo-brain/organization-api/validation';
import { impactCardLineV1 } from '@echo-brain/organization-authority-kernel/answer-composition/renderers/impact-card-storage-v1';
import type { PersonAccessAuthorization } from '@echo-brain/organization-authority-kernel/application/ports/person-access-authorization';
import { AuthorityOperationError } from '@echo-brain/organization-authority-kernel/domain/errors';
import type { EvidenceDeskRevalidateInputV1, EvidenceDeskVisibilityV1 } from '@echo-brain/organization-authority-kernel/shared/evidence-desk-v1';
import type { EvidenceDeskItemV2, EvidenceDeskListInputV2, EvidenceDeskPortV2, EvidenceDeskResultV2, EvidenceDeskUncheckedV1 } from '@echo-brain/organization-authority-kernel/shared/evidence-desk-v2';
import {
  FOLLOW_UP_EVIDENCE_KIND_V1,
  FOLLOW_UPS_SOURCE_DESCRIPTOR_V1,
  followUpDeskFieldsV1,
  followUpInStatusV1,
  followUpOwnerMatchesV1,
  type FollowUpsSourceDescriptorV1,
} from '@echo-brain/organization-authority-kernel/shared/follow-up-evidence-v1';
import {
  EVIDENCE_ANY_DATE_V1,
  matchesEvidenceDateV1,
  validateEvidenceDateFilterV1,
  type EvidenceDateFilterV1,
  type EvidenceDatesV1,
} from '@echo-brain/organization-authority-kernel/shared/temporal-query-v1';
import type { ImpactItemRowV1, ImpactItemStateV1, SqliteImpactItemsV1 } from '../adapters/persistence/sqlite/impact-items-v1.js';
import type { PersonFollowUpReleaseAuditV1 } from '../adapters/persistence/sqlite/person-agentic-ask-audit-v1.js';
import { evidenceDateFieldsOfV1 } from '../adapters/persistence/sqlite/person-original-context-retrieval-v1.js';
import { createUncheckedTallyV1 } from '../application/evidence-unchecked-v1.js';
import { samePersonV1 } from '../application/person-release-authorization-v1.js';
import {
  assessOpenItemsV1,
  errorCodeV1,
  observeEventV1,
  openItemCurrentV1,
  openItemDecisionPartsV1,
  openItemIsFromChatV1,
  openItemIsOwnActionV1,
  openItemKindV1,
  openItemLiveReadV1,
  openItemNameV1,
  visibleOpenItemPagesV1,
  type AssessedOpenItemV1,
  type OpenItemDecisionsReaderV1,
  type OpenItemLiveReadV1,
  type OpenItemSourcesV1,
  type OpenItemsContextV1,
  type OpenItemViewerV1,
} from './person-open-items-v1.js';
import { openItemAccessV1 } from './open-items-policy-v1.js';
import {
  createEvidenceCursorsV1, createReleaseLedgerV1, evidenceInvalidV1 as invalid, evidenceNotFoundV1 as notFound, evidencePageSizeV1, evidenceTermsV1, evidenceWordsV1, newestFirstV1,
} from './person-local-source-helpers-v1.js';
import type { PersonReadableDecisionsV1, PersonReadableDecisionV1, PersonRecordAnchorV1 } from './person-record-search-route.js';

/**
 * Who sees which follow-up, and which of its parts, is the open-items policy's answer: nothing here restates a rule.
 * Search matches only words ECHO holds and the policy shows the asker. Every release is audited without content
 * before it leaves, and rechecked before each model call and in full before the answer.
 */

export interface PersonFollowUpsSourcesV1 {
  readonly runs: OpenItemSourcesV1['runs'];
  readonly items: Pick<SqliteImpactItemsV1, 'read' | 'forRecords' | 'inOrganization'>;
  readonly people: OpenItemSourcesV1['people'];
  readonly records: OpenItemDecisionsReaderV1<PersonReadableDecisionV1> & Pick<PersonReadableDecisionsV1, 'projectRecords'> & Pick<PersonRecordAnchorV1, 'recordAnchor'>;
  /** Without content; one line of JSON on standard error by default. */
  readonly on_live_failure?: OpenItemSourcesV1['on_live_failure'];
}

interface CreatePersonFollowUpsEvidenceSourceV1Options {
  readonly sources: PersonFollowUpsSourcesV1;
  readonly viewer: OpenItemViewerV1;
  /** Every call and check reads the session again. */
  readonly authenticate: () => PersonAccessAuthorization;
  readonly scope: { readonly kind: 'global' } | { readonly kind: 'project'; readonly project_id: string };
  /**
   * A follow-up's tool item opens here, as that tool's own audited live release, and that tool rechecks it at every
   * check.
   */
  readonly desk: Pick<EvidenceDeskPortV2, 'openCitation'>;
  readonly audit: PersonFollowUpReleaseAuditV1;
}

export interface PersonFollowUpsEvidenceSourceV1 {
  readonly descriptor: FollowUpsSourceDescriptorV1;
  /**
   * `live: false` reads nothing live: its follow-ups carry ECHO-held text only, and a ticket key alone, which needs a
   * live open, finds none.
   */
  search(input: EvidenceDateFilterV1 & { readonly query: string; readonly limit?: number; readonly live?: boolean; readonly signal?: AbortSignal }): Promise<EvidenceDeskResultV2>;
  list(input: EvidenceDeskListInputV2): Promise<EvidenceDeskResultV2>;
  open(input: { readonly item: string; readonly signal?: AbortSignal }): Promise<EvidenceDeskResultV2>;
  /** Synchronous: it reads only ECHO's own state, so the desk runs it with the final local checks. */
  revalidate(input: Pick<EvidenceDeskRevalidateInputV1, 'mode' | 'signal'>): void;
}

type Assessed = AssessedOpenItemV1;
type Context = OpenItemsContextV1;
type View = { readonly context: Context; readonly decisionPart: ReturnType<typeof openItemDecisionPartsV1> };
type Entry = { readonly entry: Assessed; readonly read?: LiveRead | undefined };
type LiveRead = { readonly read: OpenItemLiveReadV1; readonly receipts: readonly Sha256Digest[] };
type DecisionRead = { readonly items: readonly EvidenceDeskItemV2[]; readonly receipts: readonly Sha256Digest[] };

const STATES: readonly ImpactItemStateV1[] = ['unsent', 'open', 'done', 'not_relevant'];
const STATE_ORDER: Readonly<Record<ImpactItemStateV1, number>> = Object.freeze({ open: 0, unsent: 1, done: 2, not_relevant: 3 });
/** A page size, not a bound. */
const ORGANIZATION_PAGE = 1000;
/** Paces provider reads against rate limiting; every follow-up's tool item is still read. */
const LIVE_READS_AT_ONCE = 4;
const ASKER = new Set(['me', 'myself', 'mine', 'i']);
const TICKET_KEY = /^[A-Z][A-Z0-9_]{0,63}-[1-9][0-9]{0,19}$/u;
const DEFAULT_TITLE = 'Follow-up';
/** It turns on the query alone, never on whether a follow-up holds the key. */
export const FOLLOW_UPS_KEY_ACROSS_SOURCES_V1 = 'Follow-ups are found by a ticket key only when follow_ups is searched on its own.';
/** Private visibilities first: an answer statement citing any of them is private. */
const NARROWEST: readonly EvidenceDeskVisibilityV1[] = ['only_me', 'approver_only', 'project', 'projects', 'team'];

const NO_OWNER = 'No owner yet';
/** Its creator was kept for want of a match, and it was never sent to anyone. */
function unowned(row: Pick<ImpactItemRowV1, 'run_id' | 'owner_match' | 'send_included'>): boolean {
  return openItemIsFromChatV1(row) && row.owner_match === 'approver' && row.send_included !== true;
}
function ownerName(people: Context['people'], row: Pick<ImpactItemRowV1, 'run_id' | 'owner_match' | 'send_included' | 'owner_membership_id'>): string {
  return unowned(row) ? NO_OWNER : openItemNameV1(people, row.owner_membership_id);
}

const stale = (): never => { throw new AuthorityOperationError('stale_access_state', 'A follow-up is no longer available to this person'); };

/** A due date is its tool item's and shows only once that item is read, so a list cannot filter on it. */
const DATE_FIELDS = evidenceDateFieldsOfV1(FOLLOW_UPS_SOURCE_DESCRIPTOR_V1.capabilities!);
/** A decision the asker cannot open now is left unlinked. */
const REFUSED: readonly string[] = ['unauthorized', 'not_found', 'stale_access_state'];

function rowDates(row: Pick<ImpactItemRowV1, 'created_at' | 'sent_at' | 'owner_set_at'>): EvidenceDatesV1 {
  return { created: row.created_at, ...(row.sent_at === null ? {} : { sent: row.sent_at }), ...(row.owner_set_at === null ? {} : { reassigned: row.owner_set_at }) };
}
/** A date field follow-ups do not record is refused, never ignored. */
function windowOf(input: EvidenceDateFilterV1): EvidenceDateFilterV1 | undefined {
  validateEvidenceDateFilterV1(input, DATE_FIELDS);
  if (input.since === undefined && input.until === undefined) return undefined;
  // One shape however it was asked, so a list cursor's selection names the window, not its spelling.
  return Object.freeze({ ...(input.since === undefined ? {} : { since: input.since }), ...(input.until === undefined ? {} : { until: input.until }),
    date_field: input.date_field ?? EVIDENCE_ANY_DATE_V1, ...(input.time_zone === undefined ? {} : { time_zone: input.time_zone }) });
}
function inWindow(row: Pick<ImpactItemRowV1, 'created_at' | 'sent_at' | 'owner_set_at'>, window: EvidenceDateFilterV1 | undefined): boolean {
  return window === undefined || matchesEvidenceDateV1(rowDates(row), window, 'created');
}
function uncheckedOf(rows: readonly Pick<ImpactItemRowV1, 'created_at' | 'sent_at' | 'owner_set_at'>[], window: EvidenceDateFilterV1 | undefined): EvidenceDeskUncheckedV1 | undefined {
  if (window === undefined) return undefined;
  const tally = createUncheckedTallyV1();
  for (const row of rows) tally.tests(rowDates(row), window.date_field ?? EVIDENCE_ANY_DATE_V1);
  return tally.unchecked();
}
function keyOf(word: string): string | undefined {
  const key = word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').toUpperCase();
  return TICKET_KEY.test(key) ? key : undefined;
}
function dayOf(word: string): string | undefined {
  const day = word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  return isCalendarDay(day) ? day : undefined;
}
/** A ticket key stays one key and a calendar day one day, never split into their parts. */
function queryOf(query: string): { readonly terms: readonly string[]; readonly keys: readonly string[]; readonly days: readonly string[] } {
  const keys = new Set<string>();
  const terms = new Set<string>();
  const days = new Set<string>();
  for (const word of query.normalize('NFC').trim().split(/\s+/u)) {
    const key = keyOf(word);
    if (key !== undefined) { keys.add(key); continue; }
    const day = dayOf(word);
    if (day !== undefined) { days.add(day); continue; }
    for (const term of evidenceTermsV1(word)) terms.add(term);
  }
  return { terms: [...terms], keys: [...keys], days: [...days] };
}
/** A build name can be shaped like a ticket key ("EVT-2"). */
function writtenOf(values: readonly (string | null | undefined)[], as: (word: string) => string | undefined): ReadonlySet<string> {
  return new Set(values.flatMap(value => (value ?? '').normalize('NFC').split(/\s+/u).flatMap(word => as(word) ?? [])));
}
function spelled(name: string): string {
  return name.normalize('NFC').trim().toLowerCase().replace(/\s+/gu, ' ');
}
/** Never a page's or a message's pointer, which can hold a title. */
function ticketKeyOf(row: Pick<ImpactItemRowV1, 'pointer'>): string | undefined {
  const { kind, permalink } = row.pointer;
  if (kind !== 'ticket' || typeof permalink !== 'string') return undefined;
  let path: string;
  try { path = new URL(permalink).pathname; } catch { return undefined; }
  const key = /\/browse\/([^/]+)\/?$/u.exec(path)?.[1];
  return key !== undefined && TICKET_KEY.test(key) ? key : undefined;
}
function narrowest(...values: readonly (EvidenceDeskVisibilityV1 | undefined)[]): EvidenceDeskVisibilityV1 {
  return NARROWEST.find(value => values.includes(value)) ?? 'only_me';
}
const newestFirst = newestFirstV1<Pick<ImpactItemRowV1, 'created_at' | 'item_id'>>(row => row.item_id);

export function createPersonFollowUpsEvidenceSourceV1(options: CreatePersonFollowUpsEvidenceSourceV1Options): PersonFollowUpsEvidenceSourceV1 {
  const { sources, viewer, scope } = options;
  const ledger = createReleaseLedgerV1<{ readonly decision: boolean }>();
  const issued = new Map<string, string>();
  const reads = new Map<Sha256Digest, Promise<LiveRead>>();
  const decisionReads = new Map<Sha256Digest, Promise<DecisionRead>>();
  const cursors = createEvidenceCursorsV1<Assessed['row']>();
  let running = 0;
  const waiting: (() => void)[] = [];

  const asker = { organization_id: viewer.organization, principal_id: viewer.principal, membership_id: viewer.membership };
  const current = (signal?: AbortSignal): void => {
    signal?.throwIfAborted();
    if (!samePersonV1(options.authenticate(), asker)) stale();
  };
  const askerName = (): string => sources.people.people(viewer.organization, [viewer.membership]).get(viewer.membership)?.name ?? '';
  const projectRecords = (project_id: string): ReadonlySet<Sha256Digest> =>
    new Set(sources.records.projectRecords({ access_token: viewer.token, project_id }));

  const scan = (): Context => {
    if (scope.kind === 'project') {
      const context = assessOpenItemsV1(sources, viewer, sources.items.forRecords([...projectRecords(scope.project_id)], { states: STATES, limit: Number.MAX_SAFE_INTEGER }));
      return { ...context, assessed: context.assessed.filter(entry => entry.access.see_row) };
    }
    return visibleOpenItemPagesV1(sources, viewer, ORGANIZATION_PAGE, after =>
      sources.items.inOrganization(viewer.organization, { states: STATES, limit: ORGANIZATION_PAGE, ...(after === undefined ? {} : { after }) }));
  };
  let shown: View | undefined;
  /**
   * Read once a request, with the session read again on every call. A release is rechecked against fresh rows, so a
   * follow-up hidden since this read never reaches a model call or the answer.
   */
  const visible = (signal?: AbortSignal): View => {
    current(signal);
    if (shown === undefined) { const context = scan(); shown = Object.freeze({ context, decisionPart: openItemDecisionPartsV1(sources, context) }); }
    return shown;
  };

  const slot = async (): Promise<() => void> => {
    if (running >= LIVE_READS_AT_ONCE) await new Promise<void>(resolve => { waiting.push(resolve); });
    running += 1;
    return () => { running -= 1; waiting.shift()?.(); };
  };
  /** A read a cancelled call left unfinished is tried again. */
  const liveRead = async (row: ImpactItemRowV1, signal?: AbortSignal): Promise<LiveRead | undefined> => {
    if (openItemIsOwnActionV1(row)) return undefined;
    for (let attempt = 0; ; attempt += 1) {
      let read = reads.get(row.item_key);
      if (read === undefined) {
        read = (async () => {
          const release = await slot();
          try {
            const receipts: Sha256Digest[] = [];
            const desk = { openCitation: async (input: Parameters<NonNullable<EvidenceDeskPortV2['openCitation']>>[0]) => {
              const result = await options.desk.openCitation!(input);
              receipts.push(...result.receipt_digests);
              return result;
            } };
            const value = await openItemLiveReadV1(desk, row, { signal, report: code => observeEventV1(sources.on_live_failure, Object.freeze({ kind: 'open_items_live_read' as const, reason: 'open' as const, code })) });
            return Object.freeze({ read: value, receipts: Object.freeze(receipts) });
          } finally { release(); }
        })();
        reads.set(row.item_key, read);
      }
      try { return await read; }
      catch (error) {
        if (reads.get(row.item_key) === read) reads.delete(row.item_key);
        if (signal?.aborted === true || attempt > 0) throw error;
      }
    }
  };

  /**
   * None when the decision cannot be opened now; a cancelled request throws. A failed or cancelled read is tried
   * again by a later release.
   */
  const decisionRead = async (record: Sha256Digest, signal?: AbortSignal): Promise<DecisionRead | undefined> => {
    for (let attempt = 0; ; attempt += 1) {
      let read = decisionReads.get(record);
      if (read === undefined) {
        read = (async () => {
          const citation = sources.records.recordAnchor({ access_token: viewer.token, record_sha256: record });
          const result = await options.desk.openCitation!({ citation, ...(signal === undefined ? {} : { signal }) });
          const items = result.items.filter(item => item.citation.kind === 'approved_record' && item.citation.record_sha256 === record);
          return Object.freeze({ items: Object.freeze(items), receipts: Object.freeze([...result.receipt_digests]) });
        })();
        decisionReads.set(record, read);
      }
      try { return await read; }
      catch (error) {
        if (decisionReads.get(record) === read) decisionReads.delete(record);
        if (signal?.aborted === true) throw error;
        if (attempt > 0) {
          const code = errorCodeV1(error);
          if (!REFUSED.includes(code)) observeEventV1(sources.on_live_failure, Object.freeze({ kind: 'open_items_live_read' as const, reason: 'open' as const, code }));
          return undefined;
        }
      }
    }
  };

  /** A part the evidence contract refuses is left out: they see less, never more. */
  const shape = ({ context, decisionPart }: View, { entry, read }: Entry) => {
    const { row, facts } = entry;
    const opened = read?.read.reach === 'opened' ? read.read.item : undefined;
    const access = openItemAccessV1(read === undefined ? facts : { ...facts, opens_item: opened !== undefined });
    if (!access.see_row) return undefined;
    const live = opened !== undefined && access.see_outside && openItemCurrentV1(opened) !== undefined ? opened : undefined;
    // A chat follow-up never takes the due date of the item it is about; another run item with none shows its tool's,
    // read live.
    const own = row.due_on !== null || openItemIsFromChatV1(row);
    const due = own ? row.due_on ?? '' : live === undefined ? '' : openItemCurrentV1(live)?.due_at ?? '';
    const liveTitle = live === undefined ? '' : impactCardLineV1(live.label);
    const expected = impactCardLineV1(row.expected);
    const decision = decisionPart(entry);
    const readable = decision === undefined || row.record_sha256 === null ? undefined : context.decisions.get(row.record_sha256);
    const evidence = (withLive: boolean, withDecision: boolean): PersonFollowUpEvidenceV1 => {
      const title = (withLive ? liveTitle : '') || expected || DEFAULT_TITLE;
      const decided = decision?.first_line === null || decision?.first_line === undefined ? '' : impactCardLineV1(decision.first_line);
      return validatePersonFollowUpEvidenceV1({
        item_id: row.item_id, kind: openItemKindV1(row.pointer), title, owner: ownerName(context.people, row), status: row.state,
        created_at: row.created_at, ...(row.sent_at === null ? {} : { sent_at: row.sent_at }), ...(row.owner_set_at === null ? {} : { reassigned_at: row.owner_set_at }),
        ...(due !== '' && (own || (withLive && liveTitle !== '')) ? { due_at: due } : {}),
        ...(withDecision && decision !== undefined ? { decision: {
          title: impactCardLineV1(decision.title) || 'Approved meeting',
          ...(decided === '' ? {} : { first_line: decided }), ref: `meeting:${row.record_sha256}`,
        } } : {}),
        ...(expected !== '' && expected !== title ? { expected } : {}),
      });
    };
    for (const [withLive, withDecision] of [[true, true], [false, true], [true, false], [false, false]] as const) {
      let value: PersonFollowUpEvidenceV1;
      try { value = evidence(withLive, withDecision); } catch { continue; /* the next, smaller form */ }
      const words = withLive && liveTitle !== '' && live !== undefined;
      // A title from the asker's own tool read is no wider than that read.
      const visibility = narrowest(withDecision && value.decision !== undefined ? readable?.visibility : 'only_me', words ? live.visibility : undefined);
      return { evidence: value, visibility, decision: value.decision !== undefined, record: row.record_sha256, receipts: read?.receipts ?? [],
        ...(opened !== undefined && access.see_outside ? { follows: opened } : {}) };
    }
    throw new AuthorityOperationError('invalid_output', 'Follow-up evidence is invalid');
  };

  /** Audits before anything leaves. The linked items were released and audited by the request's desk. */
  const release = async (operation: 'search' | 'list' | 'open', view: View, entries: readonly Entry[], truncated: boolean,
    { next_cursor, notice, page_full, untested, links, signal }: {
      readonly next_cursor?: string | undefined; readonly notice?: string | undefined; readonly page_full?: boolean;
      readonly untested?: EvidenceDeskUncheckedV1 | undefined; readonly links: boolean; readonly signal?: AbortSignal | undefined;
    }): Promise<EvidenceDeskResultV2> => {
    const shaped = entries.flatMap(entry => { const value = shape(view, entry); return value === undefined ? [] : [value]; });
    const decided = links ? [...new Set(shaped.flatMap(value => (value.decision && value.record !== null ? [value.record] : [])))] : [];
    const decisions = new Map(await Promise.all(decided.map(async record => [record, await decisionRead(record, signal)] as const)));
    signal?.throwIfAborted();
    const receipt = options.audit.record({ operation, items: shaped.map(({ evidence, visibility }) => ({ item_id: evidence.item_id, released_fields_sha256: canonicalSha256({ evidence, visibility }) })) });
    const linked = new Map<string, EvidenceDeskItemV2>();
    const items = shaped.map(({ evidence, visibility, decision, record, follows }): EvidenceDeskItemV2 => {
      const id = `follow_up_${evidence.item_id}`;
      issued.set(id, evidence.item_id);
      ledger.record(evidence.item_id, previous => ({ decision: decision || previous?.decision === true }));
      const decisionItems = decision && record !== null ? decisions.get(record)?.items ?? [] : [];
      const followed = links ? follows : undefined;
      for (const item of [...decisionItems, ...(followed === undefined ? [] : [followed])]) linked.set(item.id, item);
      const named = { ...(decisionItems.length === 0 ? {} : { decision: Object.freeze(decisionItems.map(item => item.id)) }), ...(followed === undefined ? {} : { follows: Object.freeze([followed.id]) }) };
      return Object.freeze({ id, ...followUpDeskFieldsV1(evidence), visibility, receipt_sha256: receipt, ...(Object.keys(named).length === 0 ? {} : { links: Object.freeze(named) }) });
    });
    return Object.freeze({
      items: Object.freeze(items), truncated,
      receipt_digests: Object.freeze([...new Set([receipt, ...shaped.flatMap(value => value.receipts), ...[...decisions.values()].flatMap(read => read?.receipts ?? [])])]),
      ...(linked.size === 0 ? {} : { linked: Object.freeze([...linked.values()]) }),
      ...(untested === undefined ? {} : { unchecked: untested }),
      ...(next_cursor === undefined ? {} : { next_cursor }),
      ...(notice === undefined ? {} : { notice, notice_kind: 'informational' as const }),
      ...(page_full === undefined ? {} : { page_full }),
    });
  };
  const withReads = (entries: readonly Assessed[], signal?: AbortSignal): Promise<readonly Entry[]> =>
    Promise.all(entries.map(async entry => ({ entry, read: await liveRead(entry.row, signal) })));

  return Object.freeze<PersonFollowUpsEvidenceSourceV1>({
    descriptor: FOLLOW_UPS_SOURCE_DESCRIPTOR_V1,

    async search(input) {
      const window = windowOf(input);
      const limit = evidencePageSizeV1(input.limit);
      if (typeof input.query !== 'string') invalid('query is required');
      const live = input.live !== false;
      const { terms, keys, days } = queryOf(input.query);
      const view = visible(input.signal);
      const { context, decisionPart } = view;
      // Never a word read from a tool. The window applies before anything is ranked or read live.
      const candidates = context.assessed.flatMap(entry => {
        if (!inWindow(entry.row, window)) return [];
        const decision = decisionPart(entry);
        const held = [decision?.title, decision?.first_line, entry.row.expected, ...(unowned(entry.row) ? [] : [openItemNameV1(context.people, entry.row.owner_membership_id)])];
        const words = evidenceWordsV1(held);
        const written = writtenOf(held, keyOf);
        const dated = writtenOf(held, dayOf);
        // A key-shaped word ECHO holds is matched whole; its parts alone are not words.
        const matched = terms.filter(term => words.has(term)).length + keys.filter(key => written.has(key)).length
          + days.filter(day => entry.row.due_on === day || dated.has(day)).length;
        const key = ticketKeyOf(entry.row);
        const keyed = key !== undefined && keys.includes(key);
        // A key the asker may not be able to open never moves or cuts a hit.
        return matched === 0 && !keyed ? [] : [{ entry, score: matched, keyOnly: matched === 0 }];
      }).sort((left, right) => right.score - left.score || STATE_ORDER[left.entry.row.state] - STATE_ORDER[right.entry.row.state] || newestFirst(left.entry.row, right.entry.row));
      const worded = candidates.filter(value => !value.keyOnly).map(value => value.entry);
      const chosen = worded.slice(0, limit);
      const hits: Entry[] = live ? [...await withReads(chosen, input.signal)] : chosen.map(entry => ({ entry }));
      // Home shows an item's key only with the item opened, so a key-only hit counts once the live read opened it,
      // and otherwise is as if it never matched.
      const keyOnly = live ? candidates.filter(value => value.keyOnly).map(value => value.entry) : [];
      // Only a real hit past the page says it was cut, never a key the asker cannot open.
      const wordsCut = worded.length > chosen.length;
      const wanted = wordsCut ? limit : limit + 1;
      for (let next = 0; hits.length < wanted && next < keyOnly.length;) {
        const round = keyOnly.slice(next, next + wanted - hits.length);
        next += round.length;
        for (const entry of await withReads(round, input.signal)) {
          const read = entry.read?.read;
          if (read?.reach === 'opened' && openItemAccessV1({ ...entry.entry.facts, opens_item: true }).see_outside && openItemCurrentV1(read.item) !== undefined) hits.push(entry);
        }
      }
      input.signal?.throwIfAborted();
      const notice = keys.length === 0 || live ? undefined : FOLLOW_UPS_KEY_ACROSS_SOURCES_V1;
      // Counted over every follow-up the asker sees, whatever its words match. A search across sources links nothing:
      // the desk keeps only some of its hits.
      return release('search', view, hits.slice(0, limit), wordsCut || hits.length > limit,
        { notice, untested: uncheckedOf(context.assessed.map(({ row }) => row), window), links: live, signal: input.signal });
    },

    async list(input) {
      const window = windowOf(input);
      if (input.kinds?.some(kind => kind !== FOLLOW_UP_EVIDENCE_KIND_V1)) invalid('follow-ups take only owner, status and their own dates');
      const size = evidencePageSizeV1(input.limit);
      const owner = input.owner === undefined ? undefined : input.owner.normalize('NFC').trim().replace(/^@/u, '').trim();
      if (owner !== undefined && owner.length === 0) invalid('owner must be a person\'s name such as "Dana", or "me"');
      if (input.status !== undefined && input.status !== 'open' && input.status !== 'done') invalid('status must be "open" or "done"');
      const ownerKey = owner?.toLowerCase();
      const selection = JSON.stringify({ owner: ownerKey ?? null, status: input.status ?? null, window: window ?? null });
      const after = input.cursor === undefined ? undefined : cursors.after(input.cursor, selection);
      const view = visible(input.signal);
      const { context } = view;
      // By membership, never another member whose name holds theirs.
      const asker = owner !== undefined && (ASKER.has(owner.toLowerCase()) || spelled(owner) === spelled(askerName()));
      const status = input.status;
      const unassigned = !asker && ownerKey === NO_OWNER.toLowerCase();
      const selected = context.assessed.filter(({ row }) => {
        if (status !== undefined && !followUpInStatusV1(row.state, status)) return false;
        if (owner === undefined) return true;
        if (unassigned) return unowned(row) && row.state === 'unsent';
        if (unowned(row)) return false;
        return asker ? row.owner_membership_id === viewer.membership : followUpOwnerMatchesV1(openItemNameV1(context.people, row.owner_membership_id), owner);
      });
      const matching = selected.filter(({ row }) => inWindow(row, window)).sort((left, right) => newestFirst(left.row, right.row));
      const following = after === undefined ? matching : matching.filter(({ row }) => newestFirst(after, row) < 0);
      const page = following.slice(0, size);
      const entries = await withReads(page, input.signal);
      input.signal?.throwIfAborted();
      const next_cursor = following.length > page.length ? cursors.next('follow_ups', selection, page.at(-1)!.row) : undefined;
      // What the window could not test is of the whole selection, so every page says the same.
      return release('list', view, entries, false, { next_cursor, page_full: false, untested: uncheckedOf(selected.map(({ row }) => row), window), links: true, signal: input.signal });
    },

    async open(input) {
      const itemId = issued.get(input.item);
      if (itemId === undefined) return notFound();
      current(input.signal);
      const row = sources.items.read(itemId);
      if (row === undefined || (scope.kind === 'project' && (row.record_sha256 === null || !projectRecords(scope.project_id).has(row.record_sha256)))) return notFound();
      const context = assessOpenItemsV1(sources, viewer, [row]);
      const entry = context.assessed[0];
      if (entry === undefined || !entry.access.see_row) return notFound();
      const entries = await withReads([entry], input.signal);
      input.signal?.throwIfAborted();
      return release('open', { context, decisionPart: openItemDecisionPartsV1(sources, context) }, entries, false, { links: true, signal: input.signal });
    },

    revalidate(input) {
      input.signal?.throwIfAborted();
      const due = ledger.due(input.mode);
      if (due.ids.length === 0) return;
      current(input.signal);
      const rows = due.ids.map(id => sources.items.read(id) ?? stale());
      const context = assessOpenItemsV1(sources, viewer, rows);
      if (context.assessed.length !== rows.length) stale();
      const inProject = scope.kind === 'project' ? projectRecords(scope.project_id) : undefined;
      for (const { row, access } of context.assessed) {
        // A state or owner changed meanwhile is not an access change.
        if (!access.see_row || (ledger.get(row.item_id)!.decision && !access.see_decision) || (inProject !== undefined && (row.record_sha256 === null || !inProject.has(row.record_sha256)))) stale();
      }
      input.signal?.throwIfAborted();
      due.checked();
    },
  });
}
