import { createPersonConnectionLifecycleV1, type PersonConnectionAuthorizationV1 } from '@echo-brain/provider-runtime/person-connection-lifecycle-v1';
import type { PersonConnectionStoreV1 } from '@echo-brain/provider-runtime/person-connection-store-v1';
import type { NangoPersonConnectionV1 } from '@echo-brain/provider-runtime/nango-person-connection-v1';
import { createPersonProjectMappingAccessV1, type PersonProjectMappingStoreV1, type PersonProjectAuthorizationV1, type PersonProjectNamesV1 } from '@echo-brain/provider-runtime/person-project-mapping-v1';
import type { PersonTicketCitationV1, PersonToolProjectMappingV1 } from '@echo-brain/organization-api';
import type { PersonLiveEvidenceAuditV1, PersonLiveEvidenceSourceV1 } from '@echo-brain/organization-authority-kernel/shared/person-live-evidence-v1';
import { createJiraCloudTransportV1, type JiraCloudTransportV1 } from './jira-cloud-transport-v1.js';
import { createJiraPersonLiveContainerReaderV1 } from './jira-person-live-container-reader-v1.js';
import { createJiraPersonLiveEvidenceReaderV1 } from './jira-person-live-evidence-reader-v1.js';
import { verifyAtlassianConnectionV1 } from '@echo-brain/provider-runtime/atlassian-connection-verification-v1';
import { jiraProjectMatches, parseJiraProject, readJiraAssigneeAccountsV1, readJiraReadableTicketsV1 } from './jira-payload-v1.js';
import { JIRA_ID, JIRA_PERSON_PROVIDER_V1, JIRA_PROJECT_KEY, jiraFailure } from './jira-validation-v1.js';

export function createJiraPersonConnectionV1(options: {
  readonly store: PersonConnectionStoreV1;
  readonly nango: NangoPersonConnectionV1;
  readonly cloud_id: string;
  readonly fetch: typeof fetch;
  readonly project_mappings?: PersonProjectMappingStoreV1;
  readonly authorize_project?: PersonProjectAuthorizationV1;
  readonly project_names?: PersonProjectNamesV1;
  /** Must check on every call that the session and membership are still current. */
  readonly authenticate: (access_token: string) => PersonConnectionAuthorizationV1;
}) {
  const cloud = options.cloud_id;
  const shared = createPersonConnectionLifecycleV1({ ...options, scope_id: options.cloud_id, provider: JIRA_PERSON_PROVIDER_V1,
    verify: (authenticated, input) => verifyAtlassianConnectionV1(JIRA_PERSON_PROVIDER_V1, createJiraCloudTransportV1(authenticated), input),
  });
  const access = createPersonProjectMappingAccessV1(JIRA_PERSON_PROVIDER_V1, options);
  async function readTickets<T>(input: { readonly access_token: string; readonly ticket_ids: readonly string[]; readonly signal?: AbortSignal },
    read: (transport: JiraCloudTransportV1, request: { readonly cloud_id: string; readonly ticket_ids: readonly string[]; readonly signal?: AbortSignal }) => Promise<T>, none: T): Promise<T> {
    const ticket_ids = [...new Set(input.ticket_ids)].filter(id => JIRA_ID.test(id));
    if (ticket_ids.length === 0) return none;
    const { person, requirePerson } = shared.actor(input.access_token);
    return read(createJiraCloudTransportV1(shared.open(person, requirePerson, input.signal).transport), { cloud_id: cloud, ticket_ids, signal: input.signal });
  }
  return Object.freeze({
    ...shared.application,
    projectRead: (input: { readonly access_token: string; readonly request: unknown }): PersonToolProjectMappingV1 => access.read(shared, input),
    projectSet: (input: { readonly access_token: string; readonly request: unknown; readonly signal?: AbortSignal }): Promise<PersonToolProjectMappingV1> => access.set({
      lifecycle: shared, accepts: containers => containers.length === 1 && (JIRA_ID.test(containers[0]!) || JIRA_PROJECT_KEY.test(containers[0]!)),
      async resolve(containers, connection, signal) {
        const project = containers[0]!;
        const transport = createJiraCloudTransportV1(connection.transport);
        const { origin } = await verifyAtlassianConnectionV1(JIRA_PERSON_PROVIDER_V1, transport, { expected_origin: connection.stored.site, signal });
        const selected = parseJiraProject(await transport.request({ path: `/ex/jira/${cloud}/rest/api/3/project/${project}`, query: { expand: 'projectKeys' }, signal }), origin, `https://api.atlassian.com/ex/jira/${cloud}`);
        if (!jiraProjectMatches(selected, project)) jiraFailure('invalid_output');
        return { scope_id: cloud, containers: [{ id: selected.id, key: selected.key }] };
      },
    }, input),
    assigneeAccounts(input: { readonly access_token: string; readonly ticket_ids: readonly string[]; readonly signal?: AbortSignal }): Promise<ReadonlyMap<string, string>> {
      return readTickets<ReadonlyMap<string, string>>(input, readJiraAssigneeAccountsV1, new Map());
    },
    readableTickets(input: { readonly access_token: string; readonly ticket_ids: readonly string[]; readonly signal?: AbortSignal }): Promise<ReadonlySet<string>> {
      return readTickets<ReadonlySet<string>>(input, readJiraReadableTicketsV1, new Set());
    },
    source: (input: { readonly project_id?: string; readonly access_token: string; readonly audit: PersonLiveEvidenceAuditV1<PersonTicketCitationV1>; readonly signal?: AbortSignal }): Promise<PersonLiveEvidenceSourceV1<PersonTicketCitationV1> | undefined> => access.source({
      scope_id: cloud, lifecycle: shared, store: options.store,
      reader: ({ binding, fetch: authenticatedFetch, expected_origin, signal }, containers) => createJiraPersonLiveEvidenceReaderV1({ binding, transport: createJiraCloudTransportV1(authenticatedFetch),
        expected_origin, signal, ...(containers === undefined ? {} : { project: containers[0]! }) }),
    }, input),
    containerSource: (input: Parameters<typeof access.containerSource>[1]) => access.containerSource({
      scope_id: cloud, lifecycle: shared, store: options.store,
      reader: ({ fetch: authenticatedFetch, ...read }, containers) => createJiraPersonLiveContainerReaderV1({ ...read, transport: createJiraCloudTransportV1(authenticatedFetch),
        ...(containers === undefined ? {} : { project: containers[0]! }) }),
    }, input),
  });
}
export type JiraPersonConnectionV1 = ReturnType<typeof createJiraPersonConnectionV1>;
