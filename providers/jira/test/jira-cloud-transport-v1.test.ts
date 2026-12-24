import { describe, expect, it, vi } from 'vitest';
import { canonicalSha256 } from '@echo-brain/federation-protocol';
import type { PersonConnectorReadBindingV1 } from '@echo-brain/organization-authority-kernel/shared/person-live-evidence-v1';
import { createJiraCloudTransportV1, type JiraCloudRequestV1 } from '../src/jira-cloud-transport-v1.js';

const cloudid = '00000000-0000-4000-8000-000000000007';
const binding: PersonConnectorReadBindingV1 = { organization_id: 'synthetic-org', principal_id: 'synthetic-person', membership_id: 'synthetic-membership', tool_id: 'jira',
  external_scope_id: cloudid, external_subject_id: 'synthetic-account', read_grant_sha256: canonicalSha256({ synthetic_grant: 1 }) };
const prefix = `/ex/jira/${cloudid}/rest/api/3`;
const response = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });

describe('bounded direct Jira Cloud transport', () => {
  it('pins URL routing to the trusted cloudid and preserves abort, redirect refusal and authenticated fetch', async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => response({ id: '10001' }));
    const transport = createJiraCloudTransportV1({ binding, fetch }); const controller = new AbortController();
    expect(await transport.request({ path: `${prefix}/issue/10001`, query: { fields: 'summary,project' }, signal: controller.signal })).toEqual({ id: '10001' });
    expect(fetch).toHaveBeenCalledWith(`https://api.atlassian.com${prefix}/issue/10001?fields=summary%2Cproject`, expect.objectContaining({ method: 'GET', redirect: 'error', headers: { Accept: 'application/json' }, signal: expect.any(AbortSignal) }));
    const signal = fetch.mock.calls[0]![1].signal!;
    controller.abort(); expect(signal.aborted).toBe(true);
    await transport.request({ path: `${prefix}/search/jql`, method: 'POST', body: { jql: 'project = 10000', maxResults: 1 } });
    expect(fetch.mock.calls.at(-1)![1]).toMatchObject({ method: 'POST', redirect: 'error', body: '{"jql":"project = 10000","maxResults":1}', headers: { 'Content-Type': 'application/json' } });
    await transport.request({ path: `${prefix}/project/KAN`, query: { expand: 'projectKeys' } });
    expect(fetch).toHaveBeenLastCalledWith(`https://api.atlassian.com${prefix}/project/KAN?expand=projectKeys`, expect.objectContaining({ method: 'GET', redirect: 'error' }));
    await transport.request({ path: `${prefix}/issue/bulkfetch`, method: 'POST', body: { issueIdsOrKeys: ['10001'], fields: ['summary', 'project'] } });
    expect(fetch).toHaveBeenLastCalledWith(`https://api.atlassian.com${prefix}/issue/bulkfetch`, expect.objectContaining({ method: 'POST', redirect: 'error', body: '{"issueIdsOrKeys":["10001"],"fields":["summary","project"]}' }));
  });

  it('reads the asker\'s browsable projects through project search', async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => response({ isLast: true, values: [] }));
    const transport = createJiraCloudTransportV1({ binding, fetch });
    await transport.request({ path: `${prefix}/project/search`, query: { startAt: '25', maxResults: '25', query: 'launch readiness', orderBy: 'key', action: 'browse' } });
    expect(fetch).toHaveBeenLastCalledWith(`https://api.atlassian.com${prefix}/project/search?startAt=25&maxResults=25&query=launch+readiness&orderBy=key&action=browse`, expect.objectContaining({ method: 'GET', redirect: 'error' }));
    await expect(transport.request({ path: `${prefix}/project/search`, method: 'POST' })).rejects.toMatchObject({ code: 'invalid_request' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('refuses another tenant, absolute/provider links, unapproved endpoints and writes before fetching', async () => {
    const fetch = vi.fn(async () => response({})); const transport = createJiraCloudTransportV1({ binding, fetch });
    for (const path of ['https://evil.example.test', '//evil.example.test', '/rest/api/3/myself', '/ex/jira/another/rest/api/3/myself', `${prefix}/issue/ECHO-1`, `${prefix}/issue/10001/../../myself`, `${prefix}/user`, `${prefix}/myself?person=another`, `${prefix}/myself#fragment`]) {
      await expect(transport.request({ path })).rejects.toMatchObject({ code: 'invalid_request' });
    }
    const invalidRequests: JiraCloudRequestV1[] = [{ path: `${prefix}/myself`, method: 'POST' }, { path: `${prefix}/search/jql` },
      { path: `${prefix}/issue/bulkfetch` }, { path: `${prefix}/myself`, body: { connectionId: 'another' } }];
    for (const input of invalidRequests) await expect(transport.request(input)).rejects.toMatchObject({ code: 'invalid_request' });
    expect(fetch).not.toHaveBeenCalled();
  });
});
