import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, expect, it, vi } from 'vitest';
import { PERSON_ANSWER_PATH_V7, validatePersonAnswerResponseV8 } from '@echo-brain/organization-api';
import type { StructuredGenerationInput } from '@echo-brain/organization-authority-kernel/answer-composition/structured-generation-v1';
import { STAGING_AUTHORITY_ORIGIN_V1 } from '@echo-brain/organization-authority-kernel/composition/staging-authority-environment-v1';
import { openOrganizationAuthorityService } from '../src/composition/organization-authority-composition-root.js';
import { askReply } from './fixtures/ask-over-http.js';
import { FIXTURE_JIRA_CLOUD_V1, fakeJiraCloudFetchV1, fakeJiraNangoV1 } from './fixtures/fake-jira-v1.js';
import { ownerGenesis, port, signInHttp, syntheticOidcProvider } from './fixtures/owner-session.js';

const OIDC = { issuer: 'https://issuer.example.test', client_id: 'connector-rehearsal-client', redirect_uri: `${STAGING_AUTHORITY_ORIGIN_V1}/v2/session/oidc/callback`, tenant: { kind: 'issuer' as const }, id_token_algorithms: ['RS256'] };
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

it('answers each Person from their own Jira grant after a restart, and stores no ticket content', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'echo-staging-connector-'))); chmodSync(root, 0o700); roots.push(root);
  let email = 'founder@example.test';
  const genesis = ownerGenesis({ root, oidc: OIDC, email, authority_url: STAGING_AUTHORITY_ORIGIN_V1, revision: 'staging-connector-fixture' });
  const { state_directory } = genesis.initialized;
  const oidc_provider = syntheticOidcProvider(OIDC, () => email);
  const jira = fakeJiraNangoV1();
  const openrouter_credential_file = join(root, 'openrouter-credential'); writeFileSync(openrouter_credential_file, 'synthetic-openrouter-key-000000000000', { mode: 0o600 });
  const generate = async (input: StructuredGenerationInput) => {
    const prompt = JSON.parse(input.user_prompt) as { question: string; last_results?: { results?: string[] }[]; opened?: { id: string }[]; evidence?: { id: string }[] };
    if ((input.schema.properties as Record<string, unknown>).blocks !== undefined) return { blocks: [{ block: 'answer', sentences: [{ text: 'The ticket says ship on Friday.', evidence: [prompt.evidence![0]!.id] }] }], not_found: [] };
    const opened = prompt.opened?.[0]?.id;
    const hit = prompt.last_results?.[0]?.results?.[0];
    return { parts: [{ question: prompt.question, needs: [{ need: 'ship day', status: opened === undefined ? 'open' : 'found', evidence: opened === undefined ? [] : [opened] }], notes: '' }],
      actions: [opened !== undefined ? { tool: 'finish', args: {} } : hit === undefined ? { tool: 'search', args: { query: 'ship', source: 'tickets' } } : { tool: 'open', args: { id: hit } }] };
  };
  const listening = await port();
  const open = () => openOrganizationAuthorityService({
    state_directory, authority_url: STAGING_AUTHORITY_ORIGIN_V1, host: '127.0.0.1', port: listening, worker_interval_ms: 60_000,
    oidc: OIDC, client_authentication: { method: 'none' }, pkce_key_file: genesis.credentials.pkce_sealing_key_reference.slice('file:'.length),
    nango: { secret_key: 'synthetic-nango-key-0000000000000000', integration_key: 'slack' },
    jira_person_live: { enabled: true, cloud_id: FIXTURE_JIRA_CLOUD_V1, integration_id: 'jira', nango_authorization: () => 'synthetic-nango-key-0000000000000000' },
    openrouter_credential_file,
  }, { api: { oidc_provider,
    answer_composition_generation: { structured_output: { generate }, generation: { generation_adapter_id: 'fixture', planner_model: 'fixture', answer_model: 'fixture', timeout_ms: 25_000, context_tokens: 32_768, max_output_tokens: 8_000 } },
  }, jira_person_live_seams: { nango: jira.nango, fetch: fakeJiraCloudFetchV1() } });
  let runtime = await open();
  const origin = `http://127.0.0.1:${listening}`;
  const post = async (path: string, body: unknown, token: string) =>
    askReply(await fetch(`${origin}${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }));
  try {
    const owner = await signInHttp(origin, oidc_provider, genesis.login_grant);
    email = 'employee@example.test';
    const invited = await post('/v1/person/employees', { name: 'Fixture Employee', email }, owner);
    const people = [owner, await signInHttp(origin, oidc_provider, invited.body.login_grant)];
    for (const token of people) {
      const connect = await post('/v1/person/tools/jira/connect', { schema_version: 1 }, token);
      jira.finish();
      expect(await post('/v1/person/tools/jira/status', { schema_version: 1, attempt: connect.body.attempt }, token)).toMatchObject({ status: 200, body: { status: 'complete' } });
    }
    await runtime.close();
    runtime = await open();

    const custodyCounts = () => {
      const database = new Database(join(state_directory, 'authority.sqlite'), { readonly: true });
      try { return ['authority_sources_v1', 'authority_source_revisions_v1', 'authority_source_contents_v1', 'authority_source_representations_v1']
        .map(table => database.prepare(`SELECT count(*) AS count FROM ${table}`).get()); }
      finally { database.close(); }
    };
    const custodyBeforeAsk = custodyCounts();
    const connections = vi.mocked(jira.nango.connection);
    const grants: string[] = [];
    for (const token of people) {
      connections.mockClear();
      const answer = await post(PERSON_ANSWER_PATH_V7, { schema_version: 3, question: 'When should the ticket ship?' }, token);
      expect(answer.status).toBe(200);
      expect(validatePersonAnswerResponseV8(answer.body).citations).toEqual([expect.objectContaining({ kind: 'ticket', citation: expect.objectContaining({ ticket_id: '10001' }) })]);
      const used = new Set(connections.mock.calls.map(([reference]) => reference));
      expect(used.size).toBe(1);
      grants.push(...used);
    }
    expect(grants[0]).not.toBe(grants[1]);
    expect(custodyCounts()).toEqual(custodyBeforeAsk);
  } finally { await runtime.close(); }
});
