import { mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { openOrganizationAuthorityService } from '../src/composition/organization-authority-composition-root.js';
import { readIntegrationPolicy, selectIntegrations } from '../src/composition/integration-selection.js';
import { JIRA_PROJECTS_LIVE_CONNECTOR_V1 } from '../src/composition/person-live-connector-registry-v1.js';
import { ownerGenesis, port, signInHttp, syntheticOidcProvider } from './fixtures/owner-session.js';

const authority = 'https://authority.example.test';
const email = 'owner@example.test';
const oidc = { issuer: 'https://issuer.example.test', client_id: 'fixture-client', redirect_uri: authority + '/v2/session/oidc/callback', tenant: { kind: 'issuer' as const }, id_token_algorithms: ['RS256'] };
const cloud = { enabled: true as const, cloud_id: '11111111-1111-4111-8111-111111111111', nango_authorization: () => { throw new Error('disabled tool'); } };

it('preserves defaults and keeps organization selection separate from site configuration', () => {
  const configured = { jira: false, confluence: true, adms: true };
  expect(selectIntegrations(readIntegrationPolicy(undefined), configured).enabled).toEqual(['confluence', 'granola', 'slack', 'adms']);
  expect(selectIntegrations(readIntegrationPolicy('none'), configured).enabled).toEqual([]);
  expect(selectIntegrations(readIntegrationPolicy('{"jira":true,"adms":false}'), configured).enabled).toEqual(['confluence', 'granola', 'slack']);
  expect(selectIntegrations({ adms: true }, { ...configured, adms: false }).enabled).toContain('adms');
});

it('omits disabled integration runtimes and routes while keeping native ECHO usable', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'echo-integration-selection-')));
  try {
    const genesis = ownerGenesis({ root, oidc, email, authority_url: authority, revision: 'selection' });
    const state_directory = genesis.initialized.state_directory;
    const oidc_provider = syntheticOidcProvider(oidc, () => email);
    const model = join(root, 'model-fixture');
    writeFileSync(model, 'synthetic-openrouter-key-000000000000', { mode: 0o600 });
    const runtime = await openOrganizationAuthorityService({
      state_directory, host: '127.0.0.1', port: await port(), authority_url: authority, oidc, client_authentication: { method: 'none' },
      pkce_key_file: genesis.credentials.pkce_sealing_key_reference.slice(5), openrouter_credential_file: model,
      integrations: { granola: false, slack: false, jira: false, confluence: false, adms: false },
      nango: { secret_key: 'synthetic-nango-key-0000000000000000', integration_key: 'slack' },
      jira_person_live: { ...cloud, integration_id: 'jira' }, confluence_person_live: { ...cloud, integration_id: 'confluence' },
    }, { api: {
      oidc_provider, document_reviews_v1: true,
      live_connectors: [{ ...JIRA_PROJECTS_LIVE_CONNECTOR_V1, open() { throw new Error('Disabled Jira lookup opened'); } }],
    } });
    try {
      const origin = 'http://127.0.0.1:' + runtime.address.port;
      const token = await signInHttp(origin, oidc_provider, genesis.login_grant);
      const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };
      const post = (path: string, body: unknown = {}) => fetch(origin + path, { method: 'POST', headers, body: JSON.stringify(body) });
      expect(await (await fetch(origin + '/v4/person/tools', { headers })).json()).toMatchObject({ tools: [] });
      expect(readdirSync(state_directory).filter(name => name.endsWith('-person-connections.sqlite'))).toEqual([]);
      expect((await fetch(origin + '/v1/person/integrations')).status).toBe(401);
      expect(await (await fetch(origin + '/v1/person/integrations', { headers })).json()).toMatchObject({ enabled: [] });
      for (const path of ['/v2/integrations/slack/interactions', '/v2/organization/tools/slack/setup', '/v2/person/external-identities/slack/browser/begin',
        ...['jira', 'confluence', 'granola'].flatMap(tool => ['connect', 'project/read', 'project/set'].map(op => '/v1/person/tools/' + tool + '/' + op))]) {
        expect((await post(path)).status, path).toBe(404);
      }
      expect((await post('/v1/person/document-reviews')).status).toBe(400);
      expect((await post('/v1/person/projects', { schema_version: 1, kind: 'echo-project-create-v1', request_id: randomUUID(), name: 'Native' })).status).toBe(201);
    } finally { await runtime.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
