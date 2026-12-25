import type { PersonLiveConnectorDefinitionV1 } from '../application/ports/person-context-live-runtime-v1.js';
import {
  CONFLUENCE_LIVE_CONNECTOR_V1, CONFLUENCE_SPACES_LIVE_CONNECTOR_V1, openPersonToolLiveRuntimeV1, personToolLiveConnectorsV1,
  type PersonToolLiveConfigurationV1, type PersonToolLiveOpenOptionsV1, type PersonToolLiveRuntimeSeamsV1,
} from './person-live-connector-registry-v1.js';
import { createPersonToolHttpApplicationV1 } from '@echo-brain/provider-runtime/person-tool-http-application-v1';
import { PersonProjectMappingStoreV1 } from '@echo-brain/provider-runtime/person-project-mapping-v1';
import type { ProviderHttpApplicationV1 } from '@echo-brain/organization-authority-kernel/application/ports/provider-http-application-v1';
import { createConfluencePersonConnectionV1, type ConfluencePersonConnectionV1 } from '@echo-brain/provider-confluence/confluence-person-connection-v1';
import { CONFLUENCE_PERSON_PROVIDER_V1 } from '@echo-brain/provider-confluence/confluence-validation-v1';
import { PersonConnectionStoreV1 } from '@echo-brain/provider-runtime/person-connection-store-v1';
import { createNangoPersonConnectionV1, type NangoPersonConnectionV1 } from '@echo-brain/provider-runtime/nango-person-connection-v1';
import type { PersonPageCheckV1 } from '../application/ports/person-source-check-v1.js';
import type { OrganizationPersonToolV4 } from '@echo-brain/organization-api';

export type ConfluencePersonLiveConfigurationV1 = PersonToolLiveConfigurationV1;
export type ConfluencePersonLiveRuntimeSeamsV1 = PersonToolLiveRuntimeSeamsV1<NangoPersonConnectionV1>;
interface OpenedConfluencePersonLiveRuntimeV1 {
  readonly application: ConfluencePersonConnectionV1;
  readonly connection_http: ProviderHttpApplicationV1;
  /** Read with the caller's own connection. */
  readonly checks: PersonPageCheckV1;
  tools(access_token: string): Promise<readonly OrganizationPersonToolV4[]>;
  close(): void;
}

export function openConfluencePersonLiveRuntimeV1(options: PersonToolLiveOpenOptionsV1<NangoPersonConnectionV1>): OpenedConfluencePersonLiveRuntimeV1 {
  return openPersonToolLiveRuntimeV1(options, { name: 'Confluence', file: 'confluence-person-connections.sqlite', build(database, connection) {
    const application = createConfluencePersonConnectionV1({
      store: new PersonConnectionStoreV1(database, CONFLUENCE_PERSON_PROVIDER_V1), project_mappings: new PersonProjectMappingStoreV1(database, CONFLUENCE_PERSON_PROVIDER_V1), ...connection(input => createNangoPersonConnectionV1({ ...input, provider: CONFLUENCE_PERSON_PROVIDER_V1 })),
    });
    // A failed read rejects, so the check answers its pages unknown.
    const checks: PersonPageCheckV1 = Object.freeze({ kind: 'page', tool_id: 'confluence', external_scope_id: options.configuration.cloud_id,
      versions: (input: Parameters<PersonPageCheckV1['versions']>[0]) => application.pageVersions(input) });
    return { application, connection_http: createPersonToolHttpApplicationV1(application, CONFLUENCE_PERSON_PROVIDER_V1), checks };
  } });
}

export function confluencePersonLiveConnectorsV1(open: (...parameters: Parameters<PersonLiveConnectorDefinitionV1['open']>) => OpenedConfluencePersonLiveRuntimeV1): readonly PersonLiveConnectorDefinitionV1[] {
  return personToolLiveConnectorsV1({ items: CONFLUENCE_LIVE_CONNECTOR_V1, containers: CONFLUENCE_SPACES_LIVE_CONNECTOR_V1 }, open);
}
