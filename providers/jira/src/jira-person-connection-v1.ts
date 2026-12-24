import { createPersonConnectionLifecycleV1, type PersonConnectionAuthorizationV1 } from '@echo-brain/provider-runtime/person-connection-lifecycle-v1';
import type { PersonConnectionStoreV1 } from '@echo-brain/provider-runtime/person-connection-store-v1';
import type { NangoPersonConnectionV1 } from '@echo-brain/provider-runtime/nango-person-connection-v1';
import { createPersonProjectMappingAccessV1, PersonProjectMappingStoreV1, type PersonProjectAuthorizationV1, type PersonProjectNamesV1 } from '@echo-brain/provider-runtime/person-project-mapping-v1';
import { validateJiraProjectMappingV1, validateJiraProjectReadV1, validateJiraProjectSetV1, type JiraProjectMappingV1 } from '@echo-brain/provider-jira-client/organization-api/jira-project-mapping-v1';
import type { PersonTicketCitationV1 } from '@echo-brain/organization-api';
import type { PersonLiveEvidenceAuditV1, PersonLiveEvidenceSourceV1 } from '@echo-brain/organization-authority-kernel/shared/person-live-evidence-v1';
import { createJiraCloudTransportV1, type JiraCloudTransportV1 } from './jira-cloud-transport-v1.js';
import { createJiraPersonLiveContainerReaderV1 } from './jira-person-live-container-reader-v1.js';
import { createJiraPersonLiveEvidenceReaderV1 } from './jira-person-live-evidence-reader-v1.js';
import { verifyAtlassianConnectionV1 } from '@echo-brain/provider-runtime/atlassian-connection-verification-v1';
import { jiraProjectMatches, parseJiraProject, readJiraAssigneeAccountsV1, readJiraReadableTicketsV1 } from './jira-payload-v1.js';
import { JIRA_ID, JIRA_PERSON_PROVIDER_V1, jiraFailure } from './jira-validation-v1.js';

export function createJiraPersonConnectionV1(options: {
  readonly store: PersonConnectionStoreV1;
  readonly nango: NangoPersonConnectionV1;
  readonly cloud_id: string;
  readonly fetch: typeof fetch;
  readonly project_mappings?: PersonProjectMappingStoreV1<JiraProjectMappingV1>;
  /** Current exact ECHO project grant, supplied only by Authority composition. */
  readonly authorize_project?: PersonProjectAuthorizationV1;
  /** Current names of the ECHO projects the asker can see; a Jira project's container item names those mapped to it. */
  readonly project_names?: PersonProjectNamesV1;
  /** Existing ECHO session resolver, including current exact membership and session checks. */
  readonly authenticate: (access_token: string) => PersonConnectionAuthorizationV1;
}) {
  const cloud = options.cloud_id;
  const shared = createPersonConnectionLifecycleV1({ ...options, scope_id: options.cloud_id, provider: JIRA_PERSON_PROVIDER_V1,
    verify: (authenticated, input) => verifyAtlassianConnectionV1(JIRA_PERSON_PROVIDER_V1, createJiraCloudTransportV1(authenticated), input),
  });
  const access = createPersonProjectMappingAccessV1(JIRA_PERSON_PROVIDER_V1, options);
  /** A bulk issue read with this person's own connection, of the distinct valid issue ids among `ticket_ids`; none reads nothing. */
  async function readTickets<T>(input: { readonly access_token: string; readonly ticket_ids: readonly string[]; readonly signal?: AbortSignal },
    read: (transport: JiraCloudTransportV1, request: { readonly cloud_id: string; readonly ticket_ids: readonly string[]; readonly signal?: AbortSignal }) => Promise<T>, none: T): Promise<T> {
    const ticket_ids = [...new Set(input.ticket_ids)].filter(id => JIRA_ID.test(id));
    if (ticket_ids.length === 0) return none;
    // This person's current connection, fenced on the same actor and grant before every request.
    const { person, requirePerson } = shared.actor(input.access_token);
    return read(createJiraCloudTransportV1(shared.open(person, requirePerson, input.signal).transport), { cloud_id: cloud, ticket_ids, signal: input.signal });
  }
  return Object.freeze({
    ...shared.application,
    projectRead: (input: { readonly access_token: string; readonly request: unknown }): JiraProjectMappingV1 =>
      access.read({ lifecycle: shared, validate: validateJiraProjectReadV1 }, input),
    /** A lead maps the ECHO project to one Jira project their own connection can read, saved by its stable id. */
    projectSet: (input: { readonly access_token: string; readonly request: unknown; readonly signal?: AbortSignal }): Promise<JiraProjectMappingV1> => access.set({
      lifecycle: shared, validate: validateJiraProjectSetV1, selection: request => request.jira_project,
      async resolve(project, connection, signal) {
        const transport = createJiraCloudTransportV1(connection.transport);
        const { origin } = await verifyAtlassianConnectionV1(JIRA_PERSON_PROVIDER_V1, transport, { expected_origin: connection.stored.site, signal });
        const selected = parseJiraProject(await transport.request({ path: `/ex/jira/${cloud}/rest/api/3/project/${project}`, query: { expand: 'projectKeys' }, signal }), origin, `https://api.atlassian.com/ex/jira/${cloud}`);
        if (!jiraProjectMatches(selected, project)) jiraFailure('invalid_output');
        return Object.freeze({ cloud_id: cloud, project_id: selected.id, project_key: selected.key });
      },
    }, input),
    /** Assignee account ids by ticket id, read in bulk with this person's own connection. */
    assigneeAccounts(input: { readonly access_token: string; readonly ticket_ids: readonly string[]; readonly signal?: AbortSignal }): Promise<ReadonlyMap<string, string>> {
      return readTickets<ReadonlyMap<string, string>>(input, readJiraAssigneeAccountsV1, new Map());
    },
    /**
     * The Ask source check's tickets (Ask timeline v1, C1; ADR-0047): the ids of those this person can read now, read in bulk
     * with their own connection, 100 ids per call (Jira's bulk-fetch maximum).
     */
    readableTickets(input: { readonly access_token: string; readonly ticket_ids: readonly string[]; readonly signal?: AbortSignal }): Promise<ReadonlySet<string>> {
      return readTickets<ReadonlySet<string>>(input, readJiraReadableTicketsV1, new Set());
    },
    /** This person's Jira tickets as one request's audited live source; a project scope reads only its mapped Jira project. */
    source: (input: { readonly project_id?: string; readonly access_token: string; readonly audit: PersonLiveEvidenceAuditV1<PersonTicketCitationV1>; readonly signal?: AbortSignal }): Promise<PersonLiveEvidenceSourceV1<PersonTicketCitationV1> | undefined> => access.source({
      scope_id: cloud, validate: validateJiraProjectReadV1, lifecycle: shared, store: options.store,
      reader: ({ binding, fetch: authenticatedFetch, expected_origin, signal }, mapping) => createJiraPersonLiveEvidenceReaderV1({ binding, transport: createJiraCloudTransportV1(authenticatedFetch),
        expected_origin, signal, ...(mapping === undefined ? {} : { project: mapping.project_id }) }),
    }, input),
    /** The Jira projects the asker can browse, as tool containers (research tool contract v1); a project scope reads only its mapped one. */
    containerSource: (input: Parameters<typeof access.containerSource>[1]) => access.containerSource({
      scope_id: cloud, validate: validateJiraProjectReadV1, lifecycle: shared, store: options.store, containers: mapping => [mapping.project_id],
      reader: ({ fetch: authenticatedFetch, ...read }, mapping) => createJiraPersonLiveContainerReaderV1({ ...read, transport: createJiraCloudTransportV1(authenticatedFetch),
        ...(mapping === undefined ? {} : { project: mapping.project_id }) }),
    }, input),
  });
}
export type JiraPersonConnectionV1 = ReturnType<typeof createJiraPersonConnectionV1>;

export function createJiraProjectMappingStoreV1(database: ConstructorParameters<typeof PersonProjectMappingStoreV1>[0]) {
  return new PersonProjectMappingStoreV1(database, JIRA_PERSON_PROVIDER_V1, validateJiraProjectMappingV1);
}
