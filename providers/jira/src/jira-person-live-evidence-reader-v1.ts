import { evidenceDateFilterV1, evidenceDayV1, matchesEvidenceDateV1, validateEvidenceDateFilterV1, EVIDENCE_ANY_DATE_V1, type EvidenceDateFieldV1, type EvidenceDateFilterV1 } from "@echo-brain/organization-authority-kernel/shared/temporal-query-v1";
import { randomUUID } from 'node:crypto';
import { canonicalSha256, sha256Digest } from '@echo-brain/federation-protocol';
import { PERSON_EVIDENCE_LABEL_MAX_BYTES_V1, validatePersonTicketCitationV1, type PersonTicketCitationV1 } from '@echo-brain/organization-api';
import { AuthorityOperationError } from '@echo-brain/organization-authority-kernel/domain/errors';
import { observeCoreRuntimeDiagnosticV1 } from '@echo-brain/organization-authority-kernel/shared/core-runtime-observation-v1';
import type { PersonConnectorReadBindingV1, PersonLiveEvidenceListInputV1, PersonLiveEvidencePageV1, PersonLiveEvidenceReaderV1, PersonLiveEvidenceValueV1 } from '@echo-brain/organization-authority-kernel/shared/person-live-evidence-v1';
import { createAtlassianVerificationBatchV1, verifyAtlassianConnectionV1 } from '@echo-brain/provider-runtime/atlassian-connection-verification-v1';
import { boundUtf8V1, createPersonLiveListV1, guardedPersonProviderOperationV1, inBatchesOfFourV1, personLiveEvidencePageFitV1 as fit } from '@echo-brain/provider-runtime/person-provider-v1';
import type { JiraCloudTransportV1 } from './jira-cloud-transport-v1.js';
import { jiraProjectMatches, parseJiraIssueV1, parseJiraProject, type ParsedJiraIssueV1 } from './jira-payload-v1.js';
import { copyJiraBindingV1, JIRA_ID, JIRA_PERSON_PROVIDER_V1, JIRA_PROJECT_KEY, JIRA_TICKET_KEY, jiraArray, jiraDay, jiraFailure, jiraRecord, jiraString } from './jira-validation-v1.js';

const INVENTORY_FIELDS = 'summary,project,created,updated,status,assignee,duedate';
const TEXT_FIELDS = `${INVENTORY_FIELDS},description`;
const OPEN_FIELDS = `${TEXT_FIELDS},issuelinks`;
/** Jira's bulk fetch reads at most 100 issues per call. */
const JIRA_BULK_FETCH_MAX = 100;
const INCOMPLETE_NOTICE = 'Some Jira ticket content could not be fully represented as text.';
const CHANGED_NOTICE = 'The ticket changed since it was read; this is the current ticket from the top.';
const EMPTY_DIGEST = sha256Digest('');

interface Opening { readonly id: string; readonly start: number; readonly digest?: string }
interface Section { readonly id: string; readonly section: number; readonly opens: Opening; readonly value: Omit<PersonLiveEvidenceValueV1<PersonTicketCitationV1>, 'handle'> }

interface ListState {
  readonly token?: string;
  readonly projectId?: string;
  readonly tokens: ReadonlySet<string>;
  readonly ids: ReadonlySet<string>;
}

function limit(value: number): number {
  if (!Number.isInteger(value) || value < 1) jiraFailure('invalid_request');
  return value;
}

/** Past this, dropping one word at a time would grow with the square of the words. */
const RELAXED_DROP_ONE_MAX_WORDS = 6;
const RELAXED_NOTICE = 'No Jira ticket matched every word of this search; these tickets match some of them.';

interface SearchTerms {
  readonly terms: readonly string[];
  readonly keys: readonly string[];
  readonly keyed: readonly boolean[];
}

/** Literal keywords only: a caller's JQL or Lucene operators must never reach the query. */
function searchTerms(query: string): SearchTerms {
  if (typeof query !== 'string' || query.trim() === '' || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(query)) jiraFailure('invalid_request');
  const terms = [...new Map(query.trim().split(/\s+/u).map(term => [term.toLowerCase(), term])).values()];
  const normalized = terms.map(term => term.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').toUpperCase());
  const keyed = normalized.map(term => JIRA_TICKET_KEY.test(term));
  const keys = [...new Set(normalized.filter((_, index) => keyed[index]))];
  return Object.freeze({ terms: Object.freeze(terms), keys: Object.freeze(keys), keyed: Object.freeze(keyed) });
}

/** The relaxed form keeps every named key in every clause, so a key nothing matched never falls out of the search. */
function textJql(terms: readonly string[], keyed: readonly boolean[], relaxed: boolean, projectId?: string): string {
  const clause = (term: string) => `text ~ ${JSON.stringify(`"${term.replace(/[+\-&|!(){}\[\]^"~*?:\\/]/g, '\\$&')}"`)}`;
  const words = terms.filter((_, index) => !keyed[index]);
  const keys = terms.filter((_, index) => keyed[index]);
  const expression = !relaxed ? terms.map(clause).join(' AND ')
    : words.length <= RELAXED_DROP_ONE_MAX_WORDS
      ? terms.flatMap((_, dropped) => (keyed[dropped] ? [] : [`(${terms.filter((_, index) => index !== dropped).map(clause).join(' AND ')})`])).join(' OR ')
      : [...keys.map(clause), `(${words.map(clause).join(' OR ')})`].join(' AND ');
  return `${projectId === undefined ? expression : `project = ${projectId} AND (${expression})`} ORDER BY created DESC, id DESC`;
}

function shiftDay(day: string, days: number): string | undefined {
  const value = new Date(`${day}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  const shifted = value.toISOString().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(shifted) ? shifted : undefined;
}

/** The Jira connector's registered capabilities must declare exactly these fields. */
const DATE_FIELDS: readonly EvidenceDateFieldV1[] = Object.freeze(["created", "updated", "due"]);
const DATE_SELECTIONS = Object.freeze([...DATE_FIELDS, EVIDENCE_ANY_DATE_V1]);

/** JQL dates use the account's time zone, so these bounds are coarse; exact filtering follows in code. */
function listJql(projectId: string | undefined, since: string | undefined, until: string | undefined, selection: EvidenceDateFilterV1 = {}): string {
  const fields: readonly string[] = selection.date_field === "any" ? DATE_FIELDS : [selection.date_field ?? "created"];
  const lower = since === undefined ? undefined : shiftDay(since, selection.time_zone === undefined ? -1 : -2);
  const upper = until === undefined ? undefined : shiftDay(until, selection.time_zone === undefined ? 2 : 3);
  const window = (field: string) => [...(lower === undefined ? [] : [`${field} >= "${lower}"`]), ...(upper === undefined ? [] : [`${field} < "${upper}"`])].join(' AND ');
  const bounded = lower !== undefined || upper !== undefined;
  const clauses = [
    ...(projectId === undefined ? [] : [`project = ${projectId}`]),
    // Jira's search refuses an unbounded query, and does not count an OR of dates as a bound.
    ...(projectId === undefined && (lower === undefined || fields.length > 1) ? ['created >= "1970-01-01"'] : []),
    ...(!bounded ? [] : [fields.length === 1 ? window(fields[0]!) : `(${fields.map(field => `(${window(field)})`).join(' OR ')})`]),
  ];
  return `${clauses.join(' AND ')} ORDER BY ${fields.length === 1 ? fields[0] : "created"} DESC, id DESC`;
}

/** Construct once per request, from trusted ECHO state and never from model arguments. */
export async function createJiraPersonLiveEvidenceReaderV1(options: {
  readonly binding: PersonConnectorReadBindingV1;
  readonly transport: JiraCloudTransportV1;
  readonly signal?: AbortSignal;
  readonly expected_origin?: string;
  readonly project?: string;
}): Promise<PersonLiveEvidenceReaderV1<PersonTicketCitationV1>> {
  const fixedProject = options.project;
  if (fixedProject !== undefined && (typeof fixedProject !== 'string' || !(JIRA_ID.test(fixedProject) || JIRA_PROJECT_KEY.test(fixedProject)))) jiraFailure('invalid_request');
  const binding = copyJiraBindingV1(options.binding);
  const transport = options.transport;
  if (canonicalSha256(transport.binding) !== canonicalSha256(binding)) jiraFailure('unauthorized');
  const cloudid = binding.external_scope_id!;
  const apiPrefix = `https://api.atlassian.com/ex/jira/${cloudid}`;
  const pathPrefix = `/ex/jira/${cloudid}/rest/api/3`;
  const handles = new Map<string, Opening>();
  /** By released citation; `section` is 0 for a row without text, else numbered from 1. */
  const issued = new Map<string, { readonly id: string; readonly section: number }>();
  const lists = createPersonLiveListV1<ParsedJiraIssueV1, ListState>('jira_cursor_', jiraFailure);
  let pinnedOrigin: string | undefined = options.expected_origin;
  let pinnedProject: ReturnType<typeof parseJiraProject> | undefined;

  const safe = <T>(operation: () => Promise<T>, signal?: AbortSignal) => guardedPersonProviderOperationV1(jiraFailure, operation, signal);

  const verificationBatch = createAtlassianVerificationBatchV1(async (signal?: AbortSignal) => {
    const previousOrigin = pinnedOrigin;
    const previousProjectId = pinnedProject?.id;
    const { origin } = await verifyAtlassianConnectionV1(JIRA_PERSON_PROVIDER_V1, transport, { signal, expected_origin: previousOrigin });
    let project: ReturnType<typeof parseJiraProject> | undefined;
    if (fixedProject !== undefined) {
      project = parseJiraProject(await transport.request({ path: `${pathPrefix}/project/${fixedProject}`, query: { expand: 'projectKeys' }, signal }), origin, apiPrefix);
      signal?.throwIfAborted();
      if (!jiraProjectMatches(project, fixedProject)) jiraFailure('invalid_output');
      if (previousProjectId !== undefined && project.id !== previousProjectId) jiraFailure('stale_access_state');
    }
    return Object.freeze({ origin, project });
  });

  async function verifyConnection(signal?: AbortSignal): Promise<string> {
    const current = await verificationBatch(signal);
    signal?.throwIfAborted();
    pinnedOrigin = current.origin;
    if (current.project !== undefined) pinnedProject = current.project;
    return current.origin;
  }

  async function readIssue(id: string, origin: string, inventory: boolean, signal?: AbortSignal, related = false): Promise<ParsedJiraIssueV1> {
    const value = await transport.request({ path: `${pathPrefix}/issue/${id}`, query: { fields: inventory ? INVENTORY_FIELDS : related ? OPEN_FIELDS : TEXT_FIELDS }, signal });
    signal?.throwIfAborted();
    const parsed = parseJiraIssueV1(value, { cloudid, origin, inventory, related });
    if (parsed.id !== id) jiraFailure('invalid_output');
    return parsed;
  }

  async function issue(id: string, origin: string, inventory: boolean, signal?: AbortSignal, related = false): Promise<ParsedJiraIssueV1> {
    const parsed = await readIssue(id, origin, inventory, signal, related);
    // A search page or retained handle can be stale, and a ticket can have moved to another project.
    if (pinnedProject !== undefined && parsed.project_id !== pinnedProject.id) jiraFailure('unauthorized');
    return parsed;
  }

  // Jira answers 404 for a linked issue that is deleted or hidden from the asker, so only that, or a target outside the
  // pinned project, leaves a link out. A 401 or 403 refuses the connection, not one issue, so it fails the open.
  async function relatedIssue(id: string, origin: string, signal?: AbortSignal): Promise<ParsedJiraIssueV1 | undefined> {
    let parsed: ParsedJiraIssueV1;
    try {
      parsed = await readIssue(id, origin, true, signal);
    } catch (error) {
      if (error instanceof AuthorityOperationError && error.code === 'not_found') return undefined;
      throw error;
    }
    return pinnedProject !== undefined && parsed.project_id !== pinnedProject.id ? undefined : parsed;
  }

  function bulkRead(idsOrKeys: readonly string[], inventory: boolean, signal?: AbortSignal): Promise<unknown> {
    return transport.request({ path: `${pathPrefix}/issue/bulkfetch`, method: 'POST',
      body: { issueIdsOrKeys: [...idsOrKeys], fields: (inventory ? INVENTORY_FIELDS : TEXT_FIELDS).split(',') }, signal });
  }

  // Must stay synchronous, so that a caller's post-read fence can still join a concurrent read's.
  // `issueErrors` are retriable failures, never a partial page.
  function bulkIssues(value: unknown, count: number, origin: string, inventory: boolean, signal: AbortSignal | undefined, each: (parsed: ParsedJiraIssueV1) => void): void {
    const page = jiraRecord(value);
    signal?.throwIfAborted();
    if (jiraArray(page.issueErrors === undefined ? [] : page.issueErrors, count).length > 0) jiraFailure('unavailable');
    for (const raw of jiraArray(page.issues, count)) each(parseJiraIssueV1(raw, { cloudid, origin, inventory }));
  }

  function issuesById(value: unknown, ids: readonly string[], origin: string, inventory: boolean, signal?: AbortSignal): Map<string, ParsedJiraIssueV1> {
    const found = new Map<string, ParsedJiraIssueV1>();
    bulkIssues(value, ids.length, origin, inventory, signal, parsed => {
      if (!ids.includes(parsed.id) || found.has(parsed.id)) jiraFailure('invalid_output');
      if (pinnedProject !== undefined && parsed.project_id !== pinnedProject.id) jiraFailure('unauthorized');
      found.set(parsed.id, parsed);
    });
    return found;
  }

  async function revalidateIssues(ids: readonly string[], origin: string, signal?: AbortSignal): Promise<void> {
    for (let offset = 0; offset < ids.length; offset += JIRA_BULK_FETCH_MAX) {
      const batch = ids.slice(offset, offset + JIRA_BULK_FETCH_MAX);
      if (issuesById(await bulkRead(batch, true, signal), batch, origin, true, signal).size !== batch.length) jiraFailure('not_found');
    }
  }

  function remember(items: readonly (ParsedJiraIssueV1 | Section)[]): readonly PersonLiveEvidenceValueV1<PersonTicketCitationV1>[] {
    return Object.freeze(items.map(item => {
      const handle = `jira_item_${randomUUID()}`;
      const section = 'opens' in item ? item.section : 0;
      handles.set(handle, 'opens' in item ? item.opens : { id: item.id, start: 0 });
      issued.set(canonicalSha256(item.value.citation), { id: item.id, section });
      return Object.freeze({ ...item.value, handle });
    }));
  }

  // The first section keeps the ticket's own row identity, so a listed row and its opened body are one item. A section
  // that repeats an earlier text would be the same citation, so the page ends before it.
  function sections(parsed: ParsedJiraIssueV1, start: number, count: number): { readonly items: readonly Section[]; readonly more: boolean } {
    const digest = sha256Digest(parsed.sections.join(''));
    const seen = new Set<string>();
    let end = Math.min(start + count, parsed.sections.length);
    for (let index = start; index < end; index += 1) {
      const sha = sha256Digest(parsed.sections[index]!);
      if (seen.has(sha)) end = index;
      seen.add(sha);
    }
    const more = end < parsed.sections.length;
    const items: Section[] = [];
    for (let index = start; index < end; index += 1) {
      const text = parsed.sections[index]!;
      const last = more && index === end - 1;
      const suffix = ` · section ${index + 1} of ${parsed.sections.length}${last ? '; open it to read on' : ''}`;
      const label = parsed.sections.length === 1 ? parsed.value.label
        : `${boundUtf8V1(parsed.value.label, PERSON_EVIDENCE_LABEL_MAX_BYTES_V1 - Buffer.byteLength(suffix, 'utf8'))}${suffix}`;
      items.push(Object.freeze({ id: parsed.id, section: index + 1, opens: Object.freeze({ id: parsed.id, start: last ? index + 1 : index, digest }),
        value: Object.freeze({ ...parsed.value, label, text, citation: Object.freeze({ ...parsed.value.citation, text_sha256: sha256Digest(text) }) }) }));
    }
    return { items: Object.freeze(items), more };
  }

  async function searchPage(input: { readonly jql: string; readonly maximum: number; readonly origin: string; readonly inventory: boolean; readonly cursor?: ListState; readonly projectId?: string; readonly signal?: AbortSignal }) {
    observeCoreRuntimeDiagnosticV1({ kind: 'provider_query', provider: 'jira', operation: 'search', query: input.jql, max_results: input.maximum });
    const page = jiraRecord(await transport.request({ path: `${pathPrefix}/search/jql`, method: 'POST',
      body: { jql: input.jql, maxResults: input.maximum, fields: ['id'], ...(input.cursor === undefined ? {} : { nextPageToken: input.cursor.token }) }, signal: input.signal }));
    input.signal?.throwIfAborted();
    if (typeof page.isLast !== 'boolean') jiraFailure('invalid_output');
    const token = page.nextPageToken === undefined || page.nextPageToken === null ? undefined : jiraString(page.nextPageToken, 4096);
    if (page.isLast ? token !== undefined : token === undefined) jiraFailure('invalid_output');
    // A page token or issue that comes back again is a cycle, a provider fault.
    const tokens = new Set(input.cursor?.tokens);
    if (token !== undefined) {
      if (tokens.has(token)) jiraFailure('invalid_output');
      tokens.add(token);
    }
    const ids = new Set(input.cursor?.ids);
    const selected: ParsedJiraIssueV1[] = [];
    const discovered = jiraArray(page.issues, input.maximum).map(raw => {
      const reference = jiraRecord(raw);
      const id = jiraString(reference.id, 20, JIRA_ID);
      if (ids.has(id)) jiraFailure('invalid_output');
      ids.add(id);
      return id;
    });
    // Jira's search is eventually consistent, so current reads enforce issue security before even a title is exposed.
    for (const current of await currentIssues(discovered, input.origin, input.inventory, input.signal)) {
      if (input.projectId !== undefined && current.project_id !== input.projectId) jiraFailure('invalid_output');
      selected.push(current);
    }
    return { selected, token, tokens, ids };
  }

  async function currentIssues(ids: readonly string[], origin: string, inventory: boolean, signal?: AbortSignal): Promise<readonly ParsedJiraIssueV1[]> {
    if (ids.length === 0) return Object.freeze([]);
    const found = issuesById(await bulkRead(ids, inventory, signal), ids, origin, inventory, signal);
    const missing = ids.filter(id => !found.has(id));
    for (let offset = 0; offset < missing.length; offset += 4) {
      for (const parsed of await Promise.all(missing.slice(offset, offset + 4).map(id => issue(id, origin, inventory, signal)))) found.set(parsed.id, parsed);
    }
    return Object.freeze(ids.map(id => found.get(id)!));
  }

  // The bulk read, not JQL: Jira refuses a whole JQL query when one named key is missing or hidden, while the bulk read
  // leaves that key out.
  async function keyIssues(keys: readonly string[], origin: string, signal?: AbortSignal): Promise<readonly ParsedJiraIssueV1[]> {
    if (keys.length === 0) return Object.freeze([]);
    observeCoreRuntimeDiagnosticV1({ kind: 'provider_query', provider: 'jira', operation: 'search', query: `key in (${keys.map(key => JSON.stringify(key)).join(', ')})`, max_results: keys.length });
    const ids = new Set<string>();
    const found: ParsedJiraIssueV1[] = [];
    // A moved issue answers to its old key with its current one, so keys cannot be matched one to one.
    bulkIssues(await bulkRead(keys, true, signal), keys.length, origin, true, signal, parsed => {
      if (ids.has(parsed.id)) jiraFailure('invalid_output');
      ids.add(parsed.id);
      if (pinnedProject === undefined || parsed.project_id === pinnedProject.id) found.push(parsed);
    });
    // Jira returns bulk results in id order.
    const rank = (issue: ParsedJiraIssueV1) => { const index = keys.indexOf(issue.key); return index < 0 ? keys.length : index; };
    return Object.freeze(found.sort((left, right) => rank(left) - rank(right)));
  }

  function openIssue(opening: Opening, maximum: number, signal?: AbortSignal, expandRelated = true, cited?: string): Promise<PersonLiveEvidencePageV1<PersonTicketCitationV1>> {
    return safe(async () => {
      const origin = await verifyConnection(signal);
      let selected: ParsedJiraIssueV1;
      let start = opening.start;
      let changed = false;
      let page: ReturnType<typeof sections>;
      let related: readonly ParsedJiraIssueV1[] = [];
      try {
        selected = await issue(opening.id, origin, false, signal, expandRelated);
        if (cited !== undefined && cited !== EMPTY_DIGEST) {
          const found = selected.sections.findIndex(text => sha256Digest(text) === cited);
          start = Math.max(found, 0);
          changed = found < 0;
        } else if (start > 0 && (opening.digest !== sha256Digest(selected.sections.join('')) || start >= selected.sections.length)) {
          start = 0;
          changed = true;
        }
        page = sections(selected, start, maximum);
        while (page.items.length > 1 && fit(page.items.map(item => item.value)) < page.items.length) page = sections(selected, start, fit(page.items.map(item => item.value)));
        if (expandRelated && start === 0 && !page.more) {
          const read = await inBatchesOfFourV1(selected.related_issue_ids.slice(0, maximum - page.items.length), id => relatedIssue(id, origin, signal));
          const visible = read.filter((item): item is ParsedJiraIssueV1 => item !== undefined);
          related = visible.slice(0, fit([...page.items, ...visible].map(item => item.value)) - page.items.length);
        }
      } finally {
        // Every open ends with a fresh account, site and project fence before it can issue handles.
        await verifyConnection(signal);
      }
      const notice = [...(changed ? [CHANGED_NOTICE] : []), ...(selected.incomplete ? [INCOMPLETE_NOTICE] : [])].join(' ');
      // `truncated` also covers a linked ticket left out or a cut label; `anchor_truncated` only the ticket's own text.
      return Object.freeze({ items: remember([...page.items, ...related]),
        truncated: page.more || selected.truncated || related.some(item => item.truncated) || (expandRelated && start === 0 && related.length < selected.related_issue_ids.length),
        anchor_truncated: page.more, ...(notice === '' ? {} : { notice }) });
    }, signal);
  }

  await safe(() => verifyConnection(options.signal), options.signal);

  return Object.freeze({
    binding,
    validateCitation(value: unknown) {
      const citation = validatePersonTicketCitationV1(value);
      const released = issued.get(canonicalSha256(citation));
      if (released?.id !== citation.ticket_id || citation.tool_id !== 'jira' || citation.external_scope_id !== cloudid || !citation.permalink.startsWith(`${pinnedOrigin}/browse/`) || !JIRA_TICKET_KEY.test(new URL(citation.permalink).pathname.slice(8))) jiraFailure('invalid_output');
      return Object.freeze({ citation, tool_id: 'jira', external_scope_id: cloudid, coordinates: Object.freeze({ object_id: released.section <= 1 ? citation.ticket_id : `${citation.ticket_id}:s${released.section}` }) });
    },
    async search(input): Promise<PersonLiveEvidencePageV1<PersonTicketCitationV1>> {
      validateEvidenceDateFilterV1(input, DATE_SELECTIONS);
      const wanted = limit(input.limit);
      const maximum = Math.min(wanted, JIRA_BULK_FETCH_MAX);
      const { terms, keys, keyed } = searchTerms(input.query);
      const projectId = pinnedProject?.id;
      const named = keys.slice(0, maximum);
      const text = keys.length === terms.length ? undefined : terms;
      const words = keyed.filter(key => !key).length;
      return safe(async () => {
        const origin = await verifyConnection(input.signal);
        const textPage = (relaxed: boolean) => {
          const wordsJql = textJql(text!, keyed, relaxed, projectId);
          const datesJql = listJql(undefined, input.since, input.until, input);
          const jql = input.since === undefined && input.until === undefined ? wordsJql : `(${wordsJql.split(' ORDER BY ')[0]}) AND ${datesJql}`;
          return searchPage({ jql, maximum, origin, inventory: true, projectId, signal: input.signal }); };
        const [byKey, firstText] = await Promise.all([keyIssues(named, origin, input.signal), text === undefined ? undefined : textPage(false)]);
        let byText = firstText;
        const relaxed = byKey.length === 0 && byText !== undefined && byText.selected.length === 0 && byText.token === undefined && text!.length >= 2 && words >= 1;
        if (relaxed) byText = await textPage(true);
        await verifyConnection(input.signal);
        const seen = new Set(byKey.map(item => item.id));
        let found = (byText?.selected ?? []).filter(item => !seen.has(item.id));
        if (relaxed) {
          const lowered = text!.filter((_, index) => !keyed[index]).map(word => word.toLowerCase());
          const score = (item: ParsedJiraIssueV1) => lowered.filter(word => item.value.label.toLowerCase().includes(word)).length;
          found = found.map((item, index) => ({ item, index, score: score(item) })).sort((left, right) => right.score - left.score || left.index - right.index).map(entry => entry.item);
        }
        const matches = [...byKey, ...found].filter(item => matchesEvidenceDateV1(item.value.dates ?? {}, input, "created"));
        const selected = matches.slice(0, fit(matches.map(item => item.value), wanted));
        return Object.freeze({ items: remember(selected),
          truncated: byText?.token !== undefined || keys.length > named.length || matches.length > selected.length || selected.some(item => item.truncated),
          ...(relaxed && selected.length > 0 ? { notice: RELAXED_NOTICE } : {}) });
      }, input.signal);
    },
    async open(input): Promise<PersonLiveEvidencePageV1<PersonTicketCitationV1>> {
      const maximum = limit(input.limit);
      const opening = handles.get(input.handle);
      if (opening === undefined) jiraFailure('not_found');
      return openIssue(opening, maximum, input.signal);
    },
    async openCitation(input): Promise<PersonLiveEvidencePageV1<PersonTicketCitationV1>> {
      const maximum = limit(input.limit);
      let citation: PersonTicketCitationV1;
      try { citation = validatePersonTicketCitationV1(input.citation); } catch { jiraFailure('invalid_request'); }
      if (citation.tool_id !== binding.tool_id || citation.external_scope_id !== cloudid || !JIRA_ID.test(citation.ticket_id)) jiraFailure('unauthorized');
      return openIssue({ id: citation.ticket_id, start: 0 }, maximum, input.signal, false, citation.text_sha256);
    },
    async list(input: PersonLiveEvidenceListInputV1): Promise<PersonLiveEvidencePageV1<PersonTicketCitationV1>> {
      validateEvidenceDateFilterV1(input, DATE_SELECTIONS);
      const wanted = limit(input.limit);
      const maximum = Math.min(wanted, JIRA_BULK_FETCH_MAX);
      if (input.container !== undefined && (typeof input.container !== 'string' || !(JIRA_ID.test(input.container) || JIRA_PROJECT_KEY.test(input.container)))) jiraFailure('invalid_request');
      if (pinnedProject !== undefined && input.container !== undefined && input.container !== fixedProject && !jiraProjectMatches(pinnedProject, input.container)) jiraFailure('unauthorized');
      if (input.since !== undefined) jiraDay(input.since, 'invalid_request');
      if (input.until !== undefined) jiraDay(input.until, 'invalid_request');
      if (input.since !== undefined && input.until !== undefined && input.since > input.until) jiraFailure('invalid_request');
      const selection = canonicalSha256({ container: input.container ?? null, since: input.since ?? null, until: input.until ?? null, ...evidenceDateFilterV1(input) });
      const previous = lists.resume(input.cursor, selection);
      return safe(async () => {
        const origin = await verifyConnection(input.signal);
        const page = await lists.page({ previous, selection, wanted, value: item => item.value, async read(state) {
          const project = pinnedProject ?? (input.container === undefined ? undefined : parseJiraProject(await transport.request({ path: `${pathPrefix}/project/${input.container}`, query: { expand: 'projectKeys' }, signal: input.signal }), origin, apiPrefix));
          input.signal?.throwIfAborted();
          if (project !== undefined && input.container !== undefined && !jiraProjectMatches(project, input.container)) jiraFailure('invalid_output');
          if (state !== undefined && state.projectId !== project?.id) jiraFailure('stale_access_state');
          const jql = listJql(project?.id, input.since, input.until, input);
          const found = await searchPage({ jql, maximum, origin, inventory: true, cursor: state, projectId: project?.id, signal: input.signal });
          // Newest first by one field, so a page that passes `since` is the last. An any-date window has no such order.
          const oldestDay = input.date_field === "any" ? undefined : evidenceDayV1(found.selected.at(-1)?.value.dates?.[input.date_field ?? "created"], input.time_zone);
          const passedSince = input.since !== undefined && oldestDay !== undefined && oldestDay < input.since;
          const token = passedSince ? undefined : found.token;
          // Jira's last page can be exactly full, so its end is not confirmed; count it before ECHO's own date filter.
          return { rows: found.selected.filter(item => matchesEvidenceDateV1(item.value.dates ?? {}, input, "created")),
            state: { ...(token === undefined ? {} : { token }), projectId: project?.id, tokens: found.tokens, ids: found.ids },
            more: token !== undefined, full: !passedSince && found.token === undefined && found.selected.length >= maximum };
        } });
        await verifyConnection(input.signal);
        // Only a next page means more items exist; a cut label does not.
        return Object.freeze({ items: remember(page.rows), truncated: page.truncated, ...(page.next_cursor === undefined ? {} : { next_cursor: page.next_cursor }), page_full: page.page_full });
      }, input.signal);
    },
    async revalidate(input): Promise<void> {
      return safe(async () => {
        // An incremental check carries only tickets released since the last one, so it verifies once, after its reads.
        const origin = input.mode === 'incremental' && pinnedOrigin !== undefined ? pinnedOrigin : await verifyConnection(input.signal);
        const ids = new Set<string>();
        for (const raw of jiraArray(input.citations, Number.MAX_SAFE_INTEGER)) {
          let citation: PersonTicketCitationV1;
          try { citation = validatePersonTicketCitationV1(raw); } catch { jiraFailure('invalid_request'); }
          const id = issued.get(canonicalSha256(citation))?.id;
          if (citation.tool_id !== binding.tool_id || citation.external_scope_id !== cloudid || id === undefined) jiraFailure('unauthorized');
          ids.add(id);
        }
        // A citation stays valid only while this exact person can still see the ticket.
        await revalidateIssues([...ids], origin, input.signal);
        await verifyConnection(input.signal);
      }, input.signal);
    },
  } satisfies PersonLiveEvidenceReaderV1<PersonTicketCitationV1>);
}
