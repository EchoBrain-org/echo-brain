import { createPersonProviderValidationV1, type PersonProviderFailureCodeV1 } from '@echo-brain/provider-runtime/person-provider-v1';
const CONFLUENCE_CLOUD_ID=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const CONFLUENCE_ID = /^[1-9][0-9]{0,19}$/;
const API_ORIGIN = 'https://api.atlassian.com';
const validation = createPersonProviderValidationV1('confluence', CONFLUENCE_CLOUD_ID, 'Confluence live evidence operation could not be completed');
export const { record: confluenceRecord, array: confluenceArray, copyBinding: copyConfluenceBindingV1 } = validation;
export function confluenceFailure(code: PersonProviderFailureCodeV1): never { return validation.failure(code); }
/** `maximum` counts UTF-16 code units; the shared check counts UTF-8 bytes, at most three per code unit. */
export function confluenceString(value: unknown, maximum = 1024, pattern?: RegExp): string {
  return validation.string(value, maximum * 3, pattern);
}
/** Only the cursor may go on to our own pinned request: a next link also carries limit, status and space selectors. */
export function confluenceNextCursorV1(raw: unknown, cloud: string, path: string, maximum = 4096): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  let url: URL;
  try { url = new URL(confluenceString(raw, maximum), API_ORIGIN); } catch { confluenceFailure('invalid_output'); }
  const paths = [path, `/wiki${path}`, `/ex/confluence/${cloud}/wiki${path}`];
  if (url.origin !== API_ORIGIN || !paths.includes(url.pathname) || url.username !== '' || url.password !== '' || url.hash !== '' ||
      url.searchParams.getAll('cursor').length !== 1) confluenceFailure('invalid_output');
  return confluenceString(url.searchParams.get('cursor'), 4096);
}
export function confluenceVersionNumberV1(version: Record<string, unknown>): string {
  const number = version.number;
  if (!Number.isSafeInteger(number) || (number as number) < 1) confluenceFailure('invalid_output');
  return String(number);
}
export function confluenceAtlasDocumentV1(body: unknown): string {
  const representation = confluenceRecord(confluenceRecord(body).atlas_doc_format);
  if (representation.representation !== undefined && representation.representation !== 'atlas_doc_format') confluenceFailure('invalid_output');
  if (typeof representation.value !== 'string') confluenceFailure('invalid_output');
  return representation.value;
}

export const CONFLUENCE_PERSON_PROVIDER_V1 = Object.freeze({
  nango_provider_id: 'confluence',
  id: 'confluence' as const,
  storage_namespace: 'confluence',
  display_name: 'Confluence',
  scope_id_pattern: CONFLUENCE_CLOUD_ID,
  oauth_scopes: 'offline_access read:page:confluence read:space:confluence read:content-details:confluence',
  credential_origin: 'https://api.atlassian.com',
  credential_paths: (cloudId: string) => ['/oauth/token/accessible-resources', `/ex/confluence/${cloudId}/wiki/api/v2/`, `/ex/confluence/${cloudId}/wiki/rest/api/`],
  failure: confluenceFailure,
  string: confluenceString,
  record: confluenceRecord,
  array: confluenceArray,
  copyBinding: copyConfluenceBindingV1,
});
