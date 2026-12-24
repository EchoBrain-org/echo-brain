import { describe, expect, it, vi } from 'vitest';
import { canonicalSha256 } from '@echo-brain/federation-protocol';
import type { PersonConnectorReadBindingV1 } from '@echo-brain/organization-authority-kernel/shared/person-live-evidence-v1';
import { createConfluenceCloudTransportV1, type ConfluenceCloudRequestV1 } from '../src/confluence-cloud-transport-v1.js';

const cloud = '00000000-0000-4000-8000-000000000007';
const binding: PersonConnectorReadBindingV1 = Object.freeze({
  organization_id: 'synthetic-org', principal_id: 'synthetic-person', membership_id: 'synthetic-membership',
  tool_id: 'confluence', external_scope_id: cloud, external_subject_id: 'synthetic-account',
  read_grant_sha256: canonicalSha256({ synthetic_grant: 1 }),
});
const prefix = `https://api.atlassian.com/ex/confluence/${cloud}/wiki`;
const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
const message = 'Confluence live evidence operation could not be completed';

describe('bounded read-only Confluence Cloud transport', () => {
  it('pins each supported endpoint to its tenant and encodes its query', async () => {
    const fetch = vi.fn(async (url: string, _init: RequestInit) => {
      const response = json({ ok: true });
      Object.defineProperty(response, 'url', { value: url });
      return response;
    });
    const transport = createConfluenceCloudTransportV1({ binding, fetch });
    const cases: Array<[ConfluenceCloudRequestV1, string]> = [
      [{ path: '/oauth/token/accessible-resources' }, 'https://api.atlassian.com/oauth/token/accessible-resources'],
      [{ path: '/rest/api/user/current' }, `${prefix}/rest/api/user/current`],
      [{ path: '/api/v2/pages', query: { limit: '20', status: ['current', 'archived', 'deleted', 'trashed'], cursor: 'opaque+/=' } }, `${prefix}/api/v2/pages?limit=20&status=current&status=archived&status=deleted&status=trashed&cursor=opaque%2B%2F%3D`],
      [{ path: '/api/v2/pages/123', query: { 'body-format': 'atlas_doc_format', status: ['draft', 'historical'] } }, `${prefix}/api/v2/pages/123?body-format=atlas_doc_format&status=draft&status=historical`],
      [{ path: '/api/v2/pages', query: { 'space-id': ['42', '43'], limit: '250' } }, `${prefix}/api/v2/pages?space-id=42%2C43&limit=250`],
      [{ path: '/api/v2/pages', query: { id: ['123', '124'], limit: '2' } }, `${prefix}/api/v2/pages?id=123%2C124&limit=2`],
      [{ path: '/api/v2/spaces', query: { limit: '100', cursor: 'opaque' } }, `${prefix}/api/v2/spaces?limit=100&cursor=opaque`],
      [{ path: '/api/v2/spaces/42' }, `${prefix}/api/v2/spaces/42`],
      [{ path: '/rest/api/search', query: { cql: 'type = page AND text ~ "EVT"', limit: '20', includeArchivedSpaces: 'true', cursor: 'opaque' } }, `${prefix}/rest/api/search?cql=type+%3D+page+AND+text+%7E+%22EVT%22&limit=20&includeArchivedSpaces=true&cursor=opaque`],
    ];
    for (const [request, expected] of cases) {
      expect(await transport.request(request)).toEqual({ ok: true });
      expect(fetch).toHaveBeenLastCalledWith(expected, expect.objectContaining({
        method: 'GET', redirect: 'error', headers: { Accept: 'application/json' }, signal: expect.any(AbortSignal),
      }));
      expect(fetch.mock.calls.at(-1)![1]).not.toHaveProperty('body');
    }
  });

  it.each([
    'https://evil.example.test/api/v2/pages', '//evil.example.test/api/v2/pages',
    `/ex/confluence/${cloud}/wiki/api/v2/pages`, '/api/v2/pages/123/../../spaces',
    '/api/v2/pages/%2e%2e', '/api/v2/pages/123%2f..', '/api/v2/pages/123\\..\\spaces',
    '/api/v2/pages/0', '/api/v2/pages/001', '/api/v2/pages/123/comments', '/api/v2/pages/123/attachments',
    '/api/v2/pages?limit=1', '/api/v2/pages#fragment', '/api/v2/pages/', '/rest/api/content',
    '/rest/api/user?accountId=other', '/rest/api/user/current/..', '/oauth/token/accessible-resources?scope=other',
  ])('rejects unsafe or unapproved path %s before fetch', async path => {
    const fetch = vi.fn();
    await expect(createConfluenceCloudTransportV1({ binding, fetch }).request({ path })).rejects.toMatchObject({ code: 'invalid_request', message });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses writes', async () => {
    const fetch = vi.fn();
    const transport = createConfluenceCloudTransportV1({ binding, fetch });
    for (const write of [{ method: 'POST', body: { title: 'never written' } }, { method: 'DELETE' }, { body: {} }]) {
      await expect(transport.request({ path: '/api/v2/pages', ...write } as ConfluenceCloudRequestV1)).rejects.toMatchObject({ code: 'invalid_request', message });
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses a malformed tenant binding before any request can be created', () => {
    const fetch = vi.fn();
    for (const external_scope_id of ['../jira/cloud', 'tenant?token=private', 'https://evil.test', '']) {
      expect(() => createConfluenceCloudTransportV1({ binding: { ...binding, external_scope_id }, fetch })).toThrow(message);
    }
    expect(fetch).not.toHaveBeenCalled();
  });
});
