import type { PersonLiveConnectorDefinitionV1 } from '../application/ports/person-context-live-runtime-v1.js';
import {
  JIRA_LIVE_CONNECTOR_V1, JIRA_PROJECTS_LIVE_CONNECTOR_V1, openPersonToolLiveRuntimeV1, personToolLiveConnectorsV1,
  type PersonToolLiveConfigurationV1, type PersonToolLiveOpenOptionsV1, type PersonToolLiveRuntimeSeamsV1,
} from './person-live-connector-registry-v1.js';
import { createPersonToolHttpApplicationV1 } from '@echo-brain/provider-runtime/person-tool-http-application-v1';
import { PersonProjectMappingStoreV1 } from '@echo-brain/provider-runtime/person-project-mapping-v1';
import type { ProviderHttpApplicationV1 } from '@echo-brain/organization-authority-kernel/application/ports/provider-http-application-v1';
import { createJiraPersonConnectionV1, type JiraPersonConnectionV1 } from '@echo-brain/provider-jira/jira-person-connection-v1';
import { JIRA_PERSON_PROVIDER_V1 } from '@echo-brain/provider-jira/jira-validation-v1';
import { PersonConnectionStoreV1 } from '@echo-brain/provider-runtime/person-connection-store-v1';
import { createNangoPersonConnectionV1, type NangoPersonConnectionV1 } from '@echo-brain/provider-runtime/nango-person-connection-v1';
import type { TicketOwnerAccountsV1 } from '../application/ports/ticket-owner-accounts-v1.js';
import type { PersonTicketCheckV1 } from '../application/ports/person-source-check-v1.js';
import type { OrganizationPersonToolV4 } from '@echo-brain/organization-api';

export type JiraPersonLiveConfigurationV1 = PersonToolLiveConfigurationV1;
export type JiraPersonLiveRuntimeSeamsV1 = PersonToolLiveRuntimeSeamsV1<NangoPersonConnectionV1>;
interface OpenedJiraPersonLiveRuntimeV1 {
  readonly application: JiraPersonConnectionV1;
  readonly connection_http: ProviderHttpApplicationV1;
  /** Read with the caller's own connection. */
  readonly owners: TicketOwnerAccountsV1;
  /** Read with the caller's own connection. */
  readonly checks: PersonTicketCheckV1;
  tools(access_token: string): Promise<readonly OrganizationPersonToolV4[]>;
  close(): void;
}

export function openJiraPersonLiveRuntimeV1(options: PersonToolLiveOpenOptionsV1<NangoPersonConnectionV1>): OpenedJiraPersonLiveRuntimeV1 {
  return openPersonToolLiveRuntimeV1(options, { name: 'Jira', file: 'jira-person-connections.sqlite', build(database, connection) {
    const store = new PersonConnectionStoreV1(database, JIRA_PERSON_PROVIDER_V1);
    const cloud_id = options.configuration.cloud_id;
    const application = createJiraPersonConnectionV1({ store, project_mappings: new PersonProjectMappingStoreV1(database, JIRA_PERSON_PROVIDER_V1), ...connection(input => createNangoPersonConnectionV1({ ...input, provider: JIRA_PERSON_PROVIDER_V1 })) });
    const owners: TicketOwnerAccountsV1 = Object.freeze({
      tool_id: 'jira', external_scope_id: cloud_id,
      async assignees(input: Parameters<TicketOwnerAccountsV1['assignees']>[0]): Promise<ReadonlyMap<string, string>> {
        try { return await application.assigneeAccounts(input); } catch { return new Map(); }
      },
      people: (accountId: string) => store.peopleForSubject(cloud_id, accountId),
    });
    // A failed read rejects, so the check answers its tickets unknown.
    const checks: PersonTicketCheckV1 = Object.freeze({ kind: 'ticket', tool_id: 'jira', external_scope_id: cloud_id,
      readable: (input: Parameters<PersonTicketCheckV1['readable']>[0]) => application.readableTickets(input) });
    return { application, connection_http: createPersonToolHttpApplicationV1(application, JIRA_PERSON_PROVIDER_V1), owners, checks };
  } });
}

export function jiraPersonLiveConnectorsV1(open: (...parameters: Parameters<PersonLiveConnectorDefinitionV1['open']>) => OpenedJiraPersonLiveRuntimeV1): readonly PersonLiveConnectorDefinitionV1[] {
  return personToolLiveConnectorsV1({ items: JIRA_LIVE_CONNECTOR_V1, containers: JIRA_PROJECTS_LIVE_CONNECTOR_V1 }, open);
}
