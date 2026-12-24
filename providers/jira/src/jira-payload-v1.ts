import { normalizeAtlassianDocumentTextV1, splitAtlassianTextV1 } from '@echo-brain/provider-runtime/atlassian-document-text-v1';
import { sha256Digest } from '@echo-brain/federation-protocol';
import { PERSON_EVIDENCE_LABEL_MAX_BYTES_V1, type PersonTicketCitationV1 } from '@echo-brain/organization-api';
import type { PersonLiveEvidenceValueV1 } from '@echo-brain/organization-authority-kernel/shared/person-live-evidence-v1';
import type { JiraCloudTransportV1 } from './jira-cloud-transport-v1.js';
import { JIRA_PERSON_PROVIDER_V1, JIRA_ID, JIRA_PROJECT_KEY, JIRA_TICKET_KEY, jiraArray, jiraBoundText, jiraDay, jiraFailure, jiraRecord, jiraString } from './jira-validation-v1.js';

/** Never use Jira's returned self link as a fetch target. */
function jiraSelf(value: unknown, origin: string, apiPrefix: string, type: 'issue' | 'project', id: string, key: string): void {
  const self = jiraString(value, 1024);
  const candidates = [origin, apiPrefix].flatMap(base => [id, key].map(coordinate => `${base}/rest/api/3/${type}/${coordinate}`));
  if (!candidates.includes(self)) jiraFailure('invalid_output');
}

export function parseJiraProject(value: unknown, origin: string, apiPrefix: string): { readonly id: string; readonly key: string; readonly keys: readonly string[] } {
  const p = jiraRecord(value);
  const id = jiraString(p.id, 20, JIRA_ID); const key = jiraString(p.key, 64, JIRA_PROJECT_KEY);
  jiraSelf(p.self, origin, apiPrefix, 'project', id, key);
  const keys = p.projectKeys === undefined ? [] : jiraArray(p.projectKeys, 256).map(value => jiraString(value, 64, JIRA_PROJECT_KEY));
  return { id, key, keys: Object.freeze(keys) };
}

/** Jira keeps a project's old keys as aliases; the project id still defines the read boundary. */
export function jiraProjectMatches(project: ReturnType<typeof parseJiraProject>, selection: string): boolean {
  return project.id === selection || project.key === selection || project.keys.includes(selection);
}


export interface ParsedJiraIssueV1 {
  readonly id: string;
  readonly key: string;
  readonly project_id: string;
  readonly related_issue_ids: readonly string[];
  readonly value: Omit<PersonLiveEvidenceValueV1<PersonTicketCitationV1>, 'handle'>;
  /** The label was cut to its bound; the text stays whole. */
  readonly truncated: boolean;
  readonly incomplete: boolean;
  readonly sections: readonly string[];
}

/** Never trust or release a link stub's summary or key: only its issue id, which the reader then reads itself. */
function relatedIssueIds(value: unknown, anchorId: string): readonly string[] {
  // The provider transport's response bound already bounds this list.
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || Object.getOwnPropertySymbols(value).length !== 0) jiraFailure('invalid_output');
  const ids = new Set<string>();
  for (let index = 0; index < value.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (descriptor === undefined || !('value' in descriptor) || !descriptor.enumerable) jiraFailure('invalid_output');
    const raw = descriptor.value;
    const link = jiraRecord(raw);
    const inward = link.inwardIssue;
    const outward = link.outwardIssue;
    if ((inward === undefined) === (outward === undefined)) jiraFailure('invalid_output');
    const issue = jiraRecord(inward ?? outward);
    const id = jiraString(issue.id, 20, JIRA_ID);
    if (id !== anchorId) ids.add(id);
  }
  // Jira promises no link order. Ids are canonical decimal strings, so length then byte order is numeric order.
  return Object.freeze([...ids].sort((left, right) => left.length - right.length || (left < right ? -1 : left > right ? 1 : 0)));
}

function issueSummary(fields: Record<string, unknown>): string {
  if (typeof fields.summary !== 'string' || fields.summary.trim() === '' || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(fields.summary)) jiraFailure('invalid_output');
  return fields.summary;
}

function issueDescription(fields: Record<string, unknown>): { readonly text: string; readonly incomplete: boolean } {
  if (fields.description === null) return { text: '', incomplete: false };
  const normalized = normalizeAtlassianDocumentTextV1(fields.description, JIRA_PERSON_PROVIDER_V1);
  return { text: normalized.text.trim(), incomplete: normalized.incomplete };
}

function issueState(fields: Record<string, unknown>): { readonly status: string; readonly owner?: string; readonly due_at?: string } {
  const status = jiraString(jiraRecord(fields.status).name, 128);
  const owner = fields.assignee === null ? undefined : jiraString(jiraRecord(fields.assignee).displayName, 128);
  const due_at = fields.duedate === null ? undefined : jiraDay(fields.duedate);
  return { status, ...(owner === undefined ? {} : { owner }), ...(due_at === undefined ? {} : { due_at }) };
}

export function parseJiraIssueV1(value: unknown, input: { readonly cloudid: string; readonly origin: string; readonly inventory: boolean; readonly related?: boolean }): ParsedJiraIssueV1 {
  const issue = jiraRecord(value);
  const id = jiraString(issue.id, 20, JIRA_ID); const key = jiraString(issue.key, 85, JIRA_TICKET_KEY);
  const apiPrefix = `https://api.atlassian.com/ex/jira/${input.cloudid}`;
  jiraSelf(issue.self, input.origin, apiPrefix, 'issue', id, key);
  const fields = jiraRecord(issue.fields);
  const project = parseJiraProject(fields.project, input.origin, apiPrefix);
  if (!key.startsWith(`${project.key}-`)) jiraFailure('invalid_output');
  const summary = issueSummary(fields);
  const label = jiraBoundText(`${key}: ${summary}`, PERSON_EVIDENCE_LABEL_MAX_BYTES_V1);
  const rawCreated = jiraString(fields.created, 64, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:?\d{2})$/);
  jiraDay(rawCreated.slice(0, 10));
  const created = new Date(rawCreated);
  if (!Number.isFinite(created.getTime())) jiraFailure('invalid_output');
  const occurred_at = created.toISOString().slice(0, 10);
  const updated = fields.updated == null ? undefined : jiraString(fields.updated, 64, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:?\d{2})$/);
  if (updated !== undefined && !Number.isFinite(Date.parse(updated))) jiraFailure('invalid_output');
  const { status, owner, due_at } = issueState(fields);
  // Jira omits this field when linking is disabled or unavailable, which does not mean that no link exists.
  const related_issue_ids = input.related && fields.issuelinks !== undefined ? relatedIssueIds(fields.issuelinks, id) : Object.freeze([]);
  const description = input.inventory ? undefined : issueDescription(fields);
  const sections = description === undefined ? Object.freeze([]) : splitAtlassianTextV1(jiraBoundText(`${key}: ${summary}\n\n${description.text}`.trim(), Number.MAX_SAFE_INTEGER).text);
  const content = sections[0];
  const citation: PersonTicketCitationV1 = Object.freeze({ kind: 'ticket', tool_id: 'jira', external_scope_id: input.cloudid,
    ticket_id: id, permalink: `${input.origin}/browse/${key}`, text_sha256: sha256Digest(content ?? '') });
  return Object.freeze({ id, key, project_id: project.id, related_issue_ids,
    truncated: label.truncated, incomplete: description?.incomplete ?? false, sections,
    value: Object.freeze({ citation, label: label.text, visibility: 'only_me', occurred_at, date_kind: 'created', dates: Object.freeze({ created: created.toISOString(), ...(updated === undefined ? {} : { updated: new Date(updated).toISOString() }), ...(due_at === undefined ? {} : { due: due_at }) }),
      attributes: Object.freeze({ status, ...(owner === undefined ? {} : { owner }), ...(due_at === undefined ? {} : { due_at }) }),
      ...(content === undefined ? {} : { text: content }) }) });
}

/** Jira's bulk fetch reads at most 100 issues per call. */
const JIRA_BULK_FETCH_MAX_IDS = 100;

/** Jira leaves out hidden, deleted and unknown issues; `issueErrors` names those it could not return just now. */
async function* jiraBulkIssues(transport: JiraCloudTransportV1, input: { readonly cloud_id: string; readonly ticket_ids: readonly string[]; readonly signal?: AbortSignal },
  options: { readonly fields: readonly string[]; readonly issue_errors: boolean }): AsyncGenerator<{ readonly id: string; readonly fields: unknown }> {
  for (let offset = 0; offset < input.ticket_ids.length; offset += JIRA_BULK_FETCH_MAX_IDS) {
    const batch = new Set(input.ticket_ids.slice(offset, offset + JIRA_BULK_FETCH_MAX_IDS));
    const page = jiraRecord(await transport.request({ path: `/ex/jira/${input.cloud_id}/rest/api/3/issue/bulkfetch`, method: 'POST',
      body: { issueIdsOrKeys: [...batch], fields: [...options.fields] }, signal: input.signal }));
    input.signal?.throwIfAborted();
    if (options.issue_errors && jiraArray(page.issueErrors === undefined ? [] : page.issueErrors, batch.size).length > 0) jiraFailure('unavailable');
    const seen = new Set<string>();
    for (const raw of jiraArray(page.issues, batch.size)) {
      const issue = jiraRecord(raw);
      const id = jiraString(issue.id, 20, JIRA_ID);
      if (!batch.has(id) || seen.has(id)) jiraFailure('invalid_output');
      seen.add(id);
      yield { id, fields: issue.fields };
    }
  }
}

/** Never read: the check needs only the issue ids. */
const TICKET_CHECK_FIELDS = Object.freeze(['status']);

/** An issue Jira could not return just now fails the whole read, so it is never reported as unreadable. */
export async function readJiraReadableTicketsV1(transport: JiraCloudTransportV1, input: { readonly cloud_id: string; readonly ticket_ids: readonly string[]; readonly signal?: AbortSignal }): Promise<ReadonlySet<string>> {
  const found = new Set<string>();
  for await (const issue of jiraBulkIssues(transport, input, { fields: TICKET_CHECK_FIELDS, issue_errors: true })) found.add(issue.id);
  return found;
}

const JIRA_ACCOUNT_ID = /^[A-Za-z0-9:_-]{1,128}$/;

/** Leaves out issues Jira could not return just now, as it does hidden and unassigned ones. */
export async function readJiraAssigneeAccountsV1(transport: JiraCloudTransportV1, input: { readonly cloud_id: string; readonly ticket_ids: readonly string[]; readonly signal?: AbortSignal }): Promise<ReadonlyMap<string, string>> {
  const found = new Map<string, string>();
  for await (const issue of jiraBulkIssues(transport, input, { fields: ['assignee'], issue_errors: false })) {
    const assignee = jiraRecord(issue.fields).assignee;
    if (assignee !== null && assignee !== undefined) found.set(issue.id, jiraString(jiraRecord(assignee).accountId, 128, JIRA_ACCOUNT_ID));
  }
  return found;
}
