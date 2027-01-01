import { asRecord, assertExactKeys, assertId, assertToolId, fail } from './validation.js';

export const PERSON_INTEGRATIONS_PATH_V1 = '/v1/person/integrations';

/** Features the organization runs. Connection and read permissions are still personal. */
export interface PersonIntegrationsV1 {
  readonly schema_version: 1;
  readonly kind: 'echo-person-integrations';
  readonly organization_id: string;
  readonly membership_id: string;
  readonly enabled: readonly string[];
}

export function validatePersonIntegrationsV1(value: unknown): PersonIntegrationsV1 {
  const r = asRecord(value, 'Integrations');
  assertExactKeys(r, ['schema_version', 'kind', 'organization_id', 'membership_id', 'enabled'], 'Integrations');
  if (r.schema_version !== 1 || r.kind !== 'echo-person-integrations') fail('Unknown integration policy version');
  assertId(r.organization_id, 'org', 'organization_id');
  assertId(r.membership_id, 'mem', 'membership_id');
  if (!Array.isArray(r.enabled) || new Set(r.enabled).size !== r.enabled.length) fail('Invalid enabled integrations');
  for (const id of r.enabled) assertToolId(id);
  return r as unknown as PersonIntegrationsV1;
}
