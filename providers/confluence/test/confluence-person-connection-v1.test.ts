import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { canonicalSha256 } from '@echo-brain/federation-protocol';
import { AuthorityOperationError } from '@echo-brain/organization-authority-kernel/domain/errors';
import type { PersonLiveEvidenceReleaseV1 } from '@echo-brain/organization-authority-kernel/shared/person-live-evidence-v1';
import { expect, it, vi } from 'vitest';
import { PersonConnectionStoreV1 } from '@echo-brain/provider-runtime/person-connection-store-v1';
import { CONFLUENCE_PERSON_PROVIDER_V1 } from '../src/confluence-validation-v1.js';
import { PersonProjectMappingStoreV1 } from '@echo-brain/provider-runtime/person-project-mapping-v1';
import { createConfluencePersonConnectionV1 } from '../src/confluence-person-connection-v1.js';
import type { NangoPersonConnectionV1 } from '@echo-brain/provider-runtime/nango-person-connection-v1';

const cloud = '00000000-0000-4000-8000-000000000007';
const project = 'prj_00000000-0000-4000-8000-000000000010';
const site = 'https://fixture.atlassian.net';
const person = { organization_id: 'org-fixture', principal_id: 'person-fixture', membership_id: 'member-fixture' };

/** One connected person, a project grant that can be revoked, and a fake Confluence Cloud with one page in space 123. */
function fixture(role: 'lead' | 'member' = 'member') {
  const db = new Database(':memory:');
  const store = new PersonConnectionStoreV1(db, CONFLUENCE_PERSON_PROVIDER_V1);
  const mappings = new PersonProjectMappingStoreV1(db, CONFLUENCE_PERSON_PROVIDER_V1);
  const begun = store.begin(person);
  store.complete(person, begun.attempt, 'confluence-reference', cloud, 'account-fixture', site);
  const tags = { organization_id: person.organization_id, end_user_id: person.principal_id, echo_membership: person.membership_id, echo_attempt: begun.attempt };
  const unused = async () => { throw new Error('unused'); };
  const nango: NangoPersonConnectionV1 = { connect: vi.fn(unused), find: vi.fn(unused), disconnect: vi.fn(unused),
    connection: vi.fn(async () => ({ tags, access_token: 'synthetic-confluence-token' })) };
  const fetch = vi.fn(async (url: string | URL | Request) => {
    const path = new URL(String(url)).pathname;
    if (path === '/oauth/token/accessible-resources') return Response.json([{ id: cloud, url: site, scopes: ['read:page:confluence', 'read:space:confluence', 'search:confluence', 'read:confluence-user'] }]);
    if (path.endsWith('/rest/api/user/current')) return Response.json({ accountId: 'account-fixture', type: 'known', accountType: 'atlassian' });
    if (path.endsWith('/api/v2/pages')) return Response.json({ results: [{ id: '100', spaceId: '123', title: 'ECHO MRD', status: 'current', version: { number: 7 } }], _links: {} });
    if (path.endsWith('/api/v2/spaces/123') || path.endsWith('/api/v2/spaces/999')) return Response.json({ id: '123', key: 'ECHO', name: 'Echo Product' });
    throw new Error(`unexpected Confluence endpoint ${path}`);
  });
  let member = true;
  const service = createConfluencePersonConnectionV1({ store, nango, cloud_id: cloud, fetch: fetch as typeof globalThis.fetch, project_mappings: mappings,
    authorize_project: (_token, project_id) => {
      if (project_id !== project || !member) throw new AuthorityOperationError('unauthorized', 'Fixture project access revoked');
      return { role, authorization_sha256: canonicalSha256(role) };
    },
    project_names: (_token, project_ids) => new Map(project_ids.filter(id => id === project && member).map(id => [id, 'Launchscope'])),
    authenticate: token => ({ ...person, authorization_sha256: canonicalSha256({ token }) }) });
  const audit = { record: vi.fn(async (release: PersonLiveEvidenceReleaseV1) => canonicalSha256(release)) };
  return { db, fetch, nango,
    set: (containers: readonly string[]) => service.projectSet({ access_token: 'session', request: { schema_version: 1, project_id: project, request_id: randomUUID(), expected_revision: null, containers } }),
    read: () => service.projectRead({ access_token: 'session', request: { schema_version: 1, project_id: project } }),
    source: () => service.source({ access_token: 'session', project_id: project, audit }),
    containers: (scoped = false) => service.containerSource({ access_token: 'session', ...(scoped ? { project_id: project } : {}), audit }),
    map: (scope_id: string) => mappings.set(person.organization_id, project, mappings.read(person.organization_id, project).revision, canonicalSha256(randomUUID()), { scope_id, containers: [{ id: '123', key: null }] }),
    revoke: () => { member = false; } };
}

it('reads a project only through its saved mapping on this site, fenced to the mapping and the project grant', async () => {
  const f = fixture();
  try {
    expect(await f.source()).toBeUndefined();
    expect(f.fetch).not.toHaveBeenCalled(); expect(f.nango.connection).not.toHaveBeenCalled();
    f.map('00000000-0000-4000-8000-000000000008');
    await expect(f.source()).rejects.toMatchObject({ code: 'unauthorized' });
    f.map(cloud);
    const source = (await f.source())!;
    expect((await source.list({})).items).toHaveLength(1);
    const listed = f.fetch.mock.calls.map(([url]) => new URL(String(url))).filter(url => url.pathname.endsWith('/api/v2/pages'));
    expect(listed.map(url => url.searchParams.get('space-id'))).toEqual(['123']);
    // A mapping saved, or the project grant lost, after a source opened refuses its next read.
    f.map(cloud);
    await expect(source.list({})).rejects.toMatchObject({ code: 'stale_access_state' });
    const reopened = (await f.source())!;
    f.revoke();
    await expect(reopened.list({})).rejects.toMatchObject({ code: 'unauthorized' });
    await expect(f.source()).rejects.toMatchObject({ code: 'unauthorized' });
  } finally { f.db.close(); }
});

it('reads only the mapped spaces in a project scope, and nothing for an unmapped project', async () => {
  const f = fixture();
  try {
    expect(await f.containers(true)).toBeUndefined();
    f.map(cloud);
    const source = (await f.containers(true))!;
    expect((await source.list({})).items.map(item => item.label)).toEqual(['Echo Product']);
    expect(f.fetch.mock.calls.some(([url]) => new URL(String(url)).pathname.endsWith('/api/v2/spaces'))).toBe(false);
    f.revoke();
    await expect(source.list({})).rejects.toMatchObject({ code: 'unauthorized' });
  } finally { f.db.close(); }
});

it('saves only a space id, and only when Confluence answers with that same space for the lead', async () => {
  const f = fixture('lead');
  try {
    // Confluence answers 999 with space 123.
    await expect(f.set(['123', '999'])).rejects.toMatchObject({ code: 'invalid_output' });
    const before = f.fetch.mock.calls.length;
    await expect(f.set(['ENG'])).rejects.toMatchObject({ code: 'invalid_request' });
    expect(f.fetch).toHaveBeenCalledTimes(before);
    expect(f.read().mapping).toBeNull();
    expect((await f.set(['123'])).mapping).toEqual({ scope_id: cloud, containers: [{ id: '123', key: null }] });
  } finally { f.db.close(); }
});
