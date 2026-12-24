import { createPersonProviderJsonTransportV1, PERSON_PROVIDER_RESPONSE_MAX_BYTES_V1, type PersonProviderAuthenticatedFetchV1 } from '@echo-brain/provider-runtime/person-provider-json-transport-v1';
import type { PersonConnectorReadBindingV1 } from '@echo-brain/organization-authority-kernel/shared/person-live-evidence-v1';
import { CONFLUENCE_PERSON_PROVIDER_V1, confluenceFailure } from './confluence-validation-v1.js';

export interface ConfluenceCloudRequestV1 {
  readonly path: string;
  readonly query?: Readonly<Record<string, string | readonly string[] | undefined>>;
  readonly signal?: AbortSignal;
}

/** Authorization is owned by the connection and revalidated for each request. */
type ConfluenceCloudAuthenticatedFetchV1 = PersonProviderAuthenticatedFetchV1;
export interface ConfluenceCloudTransportV1 {
  readonly binding: PersonConnectorReadBindingV1;
  request(input: ConfluenceCloudRequestV1): Promise<unknown>;
}

export const CONFLUENCE_RESPONSE_MAX_BYTES_V1 = PERSON_PROVIDER_RESPONSE_MAX_BYTES_V1;
const READ_PATH = /^\/(?:oauth\/token\/accessible-resources|rest\/api\/(?:user\/current|search)|api\/v2\/(?:pages|spaces)(?:\/[1-9][0-9]{0,19})?)$/;

/** Endpoint ownership stays inside the adapter, never a provider-supplied URL. */
function requestUrl(cloud: string, input: ConfluenceCloudRequestV1): URL {
  const { path } = input;
  // GET-only: a method or body is refused, never dropped.
  if (Object.keys(input).some(key => !['path', 'query', 'signal'].includes(key)) || !READ_PATH.test(path)) confluenceFailure('invalid_request');
  const url = new URL(path === '/oauth/token/accessible-resources' ? `https://api.atlassian.com${path}` : `https://api.atlassian.com/ex/confluence/${cloud}/wiki${path}`);
  for (const [key, value] of Object.entries(input.query ?? {})) {
    if (value === undefined) continue;
    // Statuses are a repeated parameter; id and space-id are documented as comma-separated lists.
    if (key === 'status' && typeof value !== 'string') for (const status of value) url.searchParams.append(key, status);
    else url.searchParams.set(key, typeof value === 'string' ? value : value.join(','));
  }
  return url;
}

export function createConfluenceCloudTransportV1(authenticated: ConfluenceCloudAuthenticatedFetchV1): ConfluenceCloudTransportV1 {
  return createPersonProviderJsonTransportV1(CONFLUENCE_PERSON_PROVIDER_V1, authenticated,
    (input: ConfluenceCloudRequestV1, binding) => ({ url: requestUrl(binding.external_scope_id!, input) }));
}
