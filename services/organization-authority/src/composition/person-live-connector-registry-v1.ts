import { join } from 'node:path';
import type Database from 'better-sqlite3';
import type { OrganizationPersonToolV4, PersonToolContainerCitationV1 } from '@echo-brain/organization-api';
import type { EvidenceSourceCapabilitiesV1 } from '@echo-brain/organization-authority-kernel/shared/evidence-desk-v2';
import type { ProviderHttpApplicationV1 } from '@echo-brain/organization-authority-kernel/application/ports/provider-http-application-v1';
import { verifyAuthorityStateLineage } from '@echo-brain/organization-authority-kernel/composition/verify-authority-state-lineage';
import type { PersonIdentitySessionApplication } from '../application/person-identity-sessions.js';
import type {
  OpenedPersonLiveConnectorV1, PersonContextLiveApplicationV1, PersonContextProjectAuthorizationV1, PersonContextProjectNamesV1, PersonLiveConnectorDefinitionV1,
} from '../application/ports/person-context-live-runtime-v1.js';
import { bindPersonProviderStateV1, openPersonProviderDatabaseV1 } from './person-provider-state-v1.js';
import { personToolAuthenticationV1 } from './person-tool-authentication-v1.js';

/** Each reader must apply exactly the dates declared here. */
export const JIRA_ISSUE_CAPABILITIES_V1: EvidenceSourceCapabilitiesV1 = Object.freeze({
  filters: Object.freeze({}),
  dates: Object.freeze({
    created: 'when the issue was created; every issue has it',
    updated: 'when the issue last changed; every issue has it',
    due: 'when the issue is due; only issues with a due date have it',
  }),
  any_date: true,
  links: Object.freeze([]),
});
export const CONFLUENCE_PAGE_CAPABILITIES_V1: EvidenceSourceCapabilitiesV1 = Object.freeze({
  filters: Object.freeze({}),
  dates: Object.freeze({
    created: 'when the page was created; every page has it',
    updated: 'when the page was last edited; every page has it',
  }),
  any_date: true,
  links: Object.freeze([]),
});
const TOOL_CONTAINER_CAPABILITIES_V1: EvidenceSourceCapabilitiesV1 = Object.freeze({
  filters: Object.freeze({}), dates: Object.freeze({}), any_date: false, links: Object.freeze([]),
});

export const JIRA_LIVE_CONNECTOR_V1 = Object.freeze({
  descriptor: Object.freeze({ source_id: 'jira', kind: 'ticket' as const, selector: 'tickets',
    description: "Jira issues the asker can see with their own Jira account: each issue's key, title, status, assignee and due date, its description, and the issues linked to it.",
    metadata_only_list: true, tool_id: 'jira', capabilities: JIRA_ISSUE_CAPABILITIES_V1 }),
  scopes: Object.freeze(['global', 'project'] as const),
});
export const CONFLUENCE_LIVE_CONNECTOR_V1 = Object.freeze({
  descriptor: Object.freeze({ source_id: 'confluence', kind: 'page' as const, selector: 'pages',
    description: "Confluence pages the asker can see with their own Confluence account: each page's title and status, and its text section by section.",
    metadata_only_list: true, tool_id: 'confluence', capabilities: CONFLUENCE_PAGE_CAPABILITIES_V1 }),
  scopes: Object.freeze(['global', 'project'] as const),
});

function toolContainerConnectorV1(source_id: string, tool_id: string, description: string) {
  return Object.freeze({
    descriptor: Object.freeze({ source_id, kind: 'tool_container' as const, selector: source_id, tool_id, metadata_only_list: false, description, capabilities: TOOL_CONTAINER_CAPABILITIES_V1 }),
    scopes: Object.freeze(['global', 'project'] as const),
  });
}
export const JIRA_PROJECTS_LIVE_CONNECTOR_V1 = toolContainerConnectorV1('jira_projects', 'jira',
  "Jira projects the asker can see with their own Jira account: each project's key, name and link, and the ECHO projects mapped to it.");
export const CONFLUENCE_SPACES_LIVE_CONNECTOR_V1 = toolContainerConnectorV1('confluence_spaces', 'confluence',
  "Confluence spaces the asker can see with their own Confluence account: each space's key, name and link, and the ECHO projects mapped to it.");

type OpenParametersV1 = Parameters<PersonLiveConnectorDefinitionV1['open']>;
type PersonToolLiveRuntimeV1 = Pick<OpenedPersonLiveConnectorV1, 'owners' | 'checks' | 'close'> & Required<Pick<OpenedPersonLiveConnectorV1, 'connection_http' | 'tools'>> & {
  readonly application: OpenedPersonLiveConnectorV1['application'] & { containerSource: PersonContextLiveApplicationV1<PersonToolContainerCitationV1>['source'] };
};

/** Only the items connector carries the tool, its routes, accounts and checks, so each is listed once. */
export function personToolLiveConnectorsV1<R extends PersonToolLiveRuntimeV1>(connectors: {
  readonly items: Omit<PersonLiveConnectorDefinitionV1, 'open'>; readonly containers: Omit<PersonLiveConnectorDefinitionV1, 'open'>;
}, open: (...parameters: OpenParametersV1) => R): readonly PersonLiveConnectorDefinitionV1[] {
  // Opened in this order and closed in reverse: the containers read the items connector's runtime.
  let runtime: R;
  return Object.freeze([
    Object.freeze({ ...connectors.items, open: (...parameters: OpenParametersV1) => (runtime = open(...parameters)) }),
    Object.freeze({ ...connectors.containers, open: () => ({
      application: { source: (input: Parameters<R['application']['containerSource']>[0]) => runtime.application.containerSource(input) }, close() {},
    }) }),
  ]);
}

export interface PersonToolLiveConfigurationV1 {
  readonly enabled: true;
  readonly cloud_id: string;
  readonly integration_id: string;
  readonly nango_authorization: () => string;
}
export interface PersonToolLiveRuntimeSeamsV1<N> {
  readonly database?: Database.Database;
  readonly nango?: N;
  readonly fetch?: typeof fetch;
}
export interface PersonToolLiveOpenOptionsV1<N> {
  readonly state_directory: string;
  readonly sessions: Pick<PersonIdentitySessionApplication, 'authenticateAccess'>;
  readonly configuration: PersonToolLiveConfigurationV1;
  readonly seams?: PersonToolLiveRuntimeSeamsV1<N>;
  readonly authorize_project?: PersonContextProjectAuthorizationV1;
  readonly project_names?: PersonContextProjectNamesV1;
}

const CLOUD_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const INTEGRATION = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
/** The database carries its exact lineage and provider selection, so a copied or stale sidecar cannot gain scope. */
function bindPersonToolLiveStateV1(database: Database.Database, name: string, stateDirectory: string, { cloud_id, integration_id }: PersonToolLiveConfigurationV1): void {
  if (!CLOUD_ID.test(cloud_id) || !INTEGRATION.test(integration_id)) throw new Error(`${name} live state selection is invalid`);
  const { authority_id, organization_id, state_lineage_id } = verifyAuthorityStateLineage(stateDirectory).root;
  bindPersonProviderStateV1(database, `authority_${name.toLowerCase()}_person_live_binding_v1`,
    { schema_version: 1, authority_id, organization_id, state_lineage_id, cloud_id, integration_id },
    `${name} live state does not match the selected Authority lineage and Cloud target`);
}

export function openPersonToolLiveRuntimeV1<N, B extends { readonly application: { tool(input: { readonly access_token: string }): OrganizationPersonToolV4 }; readonly connection_http: ProviderHttpApplicationV1 }>(
  options: PersonToolLiveOpenOptionsV1<N>, tool: {
    readonly name: string; readonly file: string;
    readonly build: (database: Database.Database, connection: (createNango: (input: { readonly integration_id: string; readonly authorization: () => string; readonly fetch: typeof fetch }) => N) => {
      readonly authorize_project?: PersonContextProjectAuthorizationV1; readonly project_names?: PersonContextProjectNamesV1;
      readonly nango: N; readonly cloud_id: string; readonly fetch: typeof fetch; readonly authenticate: ReturnType<typeof personToolAuthenticationV1>;
    }) => B;
  },
): B & { tools(access_token: string): Promise<readonly OrganizationPersonToolV4[]>; close(): void } {
  if (options.configuration.enabled !== true) throw new Error(`${tool.name} live evidence is not enabled`);
  const opened = openPersonProviderDatabaseV1(join(options.state_directory, tool.file),
    options.seams?.database !== undefined ? { supplied: options.seams.database } : { bind: database => bindPersonToolLiveStateV1(database, tool.name, options.state_directory, options.configuration) });
  try {
    const transport = options.seams?.fetch ?? fetch;
    const built = tool.build(opened.database, createNango => ({
      ...(options.authorize_project === undefined ? {} : { authorize_project: options.authorize_project }),
      ...(options.project_names === undefined ? {} : { project_names: options.project_names }),
      nango: options.seams?.nango ?? createNango({ integration_id: options.configuration.integration_id, authorization: options.configuration.nango_authorization, fetch: transport }),
      cloud_id: options.configuration.cloud_id,
      fetch: transport,
      authenticate: personToolAuthenticationV1(options.sessions),
    }));
    return Object.freeze({
      ...built,
      async tools(access_token: string): Promise<readonly OrganizationPersonToolV4[]> {
        return Object.freeze([built.application.tool({ access_token })]);
      },
      close() { opened.close(); },
    });
  } catch (error) { opened.close(); throw error; }
}
