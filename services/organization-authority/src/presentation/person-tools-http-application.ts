import {
  ORGANIZATION_API_PERSON_TOOLS_PATH_V4,
  PERSON_INTEGRATIONS_PATH_V1, NATIVE_REVIEW_PATH_V1,
  validatePersonIntegrationsV1,
  validateOrganizationPersonToolsV4,
  type OrganizationPersonToolV4,
} from '@echo-brain/organization-api';
import type { PersonAccessAuthorization } from '@echo-brain/organization-authority-kernel/application/ports/person-access-authorization';
import type { ProviderHttpApplicationV1 } from '@echo-brain/organization-authority-kernel/application/ports/provider-http-application-v1';
import { AuthorityOperationError } from '@echo-brain/organization-authority-kernel/domain/errors';

import { nativeReviews } from './native-reviews.js';

interface PersonToolsHttpInput {
  readonly enabled_integrations?: readonly string[];
  authenticate(token: string): PersonAccessAuthorization;
  tools(token: string): Promise<readonly OrganizationPersonToolV4[]>;
}

/** Authenticated aggregation has no provider identity, wire parser or connection store. */
export function createPersonToolsHttpApplicationV4(input: PersonToolsHttpInput): ProviderHttpApplicationV1 {
  const reviews = nativeReviews();
  return Object.freeze({
    routes: Object.freeze([
      { route_id: 'native-reviews-v1', method: 'POST' as const, path: NATIVE_REVIEW_PATH_V1 },
      { route_id: 'person-tools-v4', method: 'GET' as const, path: ORGANIZATION_API_PERSON_TOOLS_PATH_V4 },
      { route_id: 'person-integrations-v1', method: 'GET' as const, path: PERSON_INTEGRATIONS_PATH_V1 },
    ]),
    async accept(request: Parameters<ProviderHttpApplicationV1["accept"]>[0]) {
      const header = request.headers.authorization;
      if (!header?.startsWith('Bearer ')) throw new AuthorityOperationError('unauthorized', 'person authentication failed');
      const token = header.slice(7);
      const before = input.authenticate(token);
      if (request.route_id === 'native-reviews-v1') {
        if (!input.enabled_integrations?.includes('adms')) throw new AuthorityOperationError('not_found', 'Review unavailable');
        return { status: 200 as const, body: reviews(before, request.raw_body) };
      }
      if (request.route_id === 'person-integrations-v1') {
        return { status: 200 as const, body: validatePersonIntegrationsV1({
          schema_version: 1, kind: 'echo-person-integrations', organization_id: before.organization_id,
          membership_id: before.membership_id, enabled: input.enabled_integrations ?? [],
        }) };
      }
      const tools = await input.tools(token);
      const after = input.authenticate(token);
      if (before.organization_id !== after.organization_id || before.membership_id !== after.membership_id ||
          before.principal_id !== after.principal_id || before.identity_binding_id !== after.identity_binding_id || before.membership_type !== after.membership_type ||
          before.session_family_id !== after.session_family_id || before.person_state_sha256 !== after.person_state_sha256 ||
          before.session_state_sha256 !== after.session_state_sha256) {
        throw new AuthorityOperationError('unauthorized', 'person authentication changed');
      }
      return {
        status: 200 as const,
        body: validateOrganizationPersonToolsV4({
          schema_version: 4, kind: 'echo-organization-person-tools',
          organization_id: after.organization_id, membership_id: after.membership_id, tools,
        }),
      };
    },
  });
}
