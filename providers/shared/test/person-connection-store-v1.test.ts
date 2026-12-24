import Database from 'better-sqlite3';
import { canonicalSha256 } from '@echo-brain/federation-protocol';
import { describe, expect, it, vi } from 'vitest';
import { CONFLUENCE_PERSON_PROVIDER_V1 } from '../../confluence/src/confluence-validation-v1.js';
import { JIRA_PERSON_PROVIDER_V1 } from '../../jira/src/jira-validation-v1.js';
import { createPersonConnectionLifecycleV1 } from '@echo-brain/provider-runtime/person-connection-lifecycle-v1';
import { PersonConnectionStoreV1 } from '@echo-brain/provider-runtime/person-connection-store-v1';
import { PersonProjectMappingStoreV1 } from '@echo-brain/provider-runtime/person-project-mapping-v1';
import type { PersonConnectorReadBindingV1 } from '@echo-brain/organization-authority-kernel/shared/person-live-evidence-v1';
import { GRANOLA_PERSON_PROVIDER_V1 } from '../../granola/src/granola-mcp-v1.js';

const person = { organization_id: 'org-fixture', principal_id: 'person-fixture', membership_id: 'membership-fixture' };
const cloud = '00000000-0000-4000-8000-000000000007';
const site = 'https://fixture.atlassian.net';

describe('person-discovered workspace uses the shared consent lifecycle', () => {
  it('pins a verified workspace on first consent and refuses workspace drift on reconnect', async () => {
    const database = new Database(':memory:');
    try {
      let workspace = cloud; let tags: Readonly<Record<string, string>> = {};
      const store = new PersonConnectionStoreV1(database, GRANOLA_PERSON_PROVIDER_V1);
      const shared = createPersonConnectionLifecycleV1({ provider: GRANOLA_PERSON_PROVIDER_V1, store,
        fetch: vi.fn(), authenticate: () => ({ ...person, authorization_sha256: canonicalSha256(person) }),
        nango: { connect: async value => { tags = value; return { link: 'https://connect.nango.dev/fixture' }; },
          find: async value => { expect(value).toEqual(tags); return 'reference'; },
          connection: async () => ({ tags, access_token: 'synthetic' }), disconnect: async () => {} },
        verify: async (_authenticated, input) => { input.require_account('fixture@example.test'); return { account_id: 'fixture@example.test', scope_id: workspace, origin: 'https://mcp.granola.ai' }; },
      });
      const first = await shared.application.connect({ access_token: 'person-session' });
      expect(await shared.application.status({ access_token: 'second-client-same-person', attempt: first.attempt })).toMatchObject({ status: 'complete' });
      const original = store.current(person)!;
      expect(original.binding.external_scope_id).toBe(cloud);
      const reconnect = await shared.application.connect({ access_token: 'person-session' });
      workspace = '00000000-0000-4000-8000-000000000008';
      expect(await shared.application.status({ access_token: 'person-session', attempt: reconnect.attempt })).toMatchObject({ status: 'failed', failure_reason: 'account_mismatch' });
      expect(store.current(person)?.active).toBe(false);
      expect(() => store.requireCurrent(original.binding)).toThrow(expect.objectContaining({ code: 'stale_access_state' }));
    } finally { database.close(); }
  });
  it('checks a reconnect workspace in the atomic store commit too', () => {
    const database = new Database(':memory:');
    try {
      const store = new PersonConnectionStoreV1(database, GRANOLA_PERSON_PROVIDER_V1);
      const first = store.begin(person);
      store.complete(person, first.attempt, 'reference', cloud, 'fixture@example.test', 'https://mcp.granola.ai');
      const next = store.begin(person);
      expect(() => store.complete(person, next.attempt, 'new-reference', '00000000-0000-4000-8000-000000000008', 'fixture@example.test', 'https://mcp.granola.ai')).toThrow(expect.objectContaining({ code: 'unauthorized' }));
      expect(store.current(person)?.active).toBe(false);
    } finally { database.close(); }
  });
  it('forgets a switched-off connection, so the next consent expects no account or workspace', () => {
    const database = new Database(':memory:');
    try {
      const store = new PersonConnectionStoreV1(database, GRANOLA_PERSON_PROVIDER_V1);
      const first = store.begin(person);
      const { version } = store.complete(person, first.attempt, 'reference', cloud, 'fixture@example.test', 'https://mcp.granola.ai');
      store.revoke(person);
      store.forget(person, version);
      expect(store.current(person)).toBeUndefined();
      const next = store.begin(person);
      const other = store.complete(person, next.attempt, 'new-reference', '00000000-0000-4000-8000-000000000008', 'other@example.test', 'https://mcp.granola.ai');
      expect(other).toMatchObject({ active: true, reference: 'new-reference' });
      expect(other.binding).toMatchObject({ external_subject_id: 'other@example.test', external_scope_id: '00000000-0000-4000-8000-000000000008' });
      expect(store.current(person)).toEqual(other);
    } finally { database.close(); }
  });
  it('never forgets an active connection, nor another person\'s', () => {
    const database = new Database(':memory:');
    try {
      const store = new PersonConnectionStoreV1(database, GRANOLA_PERSON_PROVIDER_V1);
      const other = { ...person, principal_id: 'person-other', membership_id: 'membership-other' };
      const kept = store.complete(person, store.begin(person).attempt, 'reference', cloud, 'fixture@example.test', 'https://mcp.granola.ai');
      const theirs = store.complete(other, store.begin(other).attempt, 'other-reference', cloud, 'other@example.test', 'https://mcp.granola.ai');
      store.revoke(other);
      store.forget(person, kept.version); store.forget(person, theirs.version);
      expect(store.current(person)).toEqual(kept);
      expect(store.requireCurrent(kept.binding)).toEqual(kept);
      expect(store.current(other)).toMatchObject({ active: false, reference: 'other-reference' });
    } finally { database.close(); }
  });
  it('forgets only the connection whose version it is given, so a newer one that was switched off keeps its pin and its reference', () => {
    const database = new Database(':memory:');
    try {
      const store = new PersonConnectionStoreV1(database, GRANOLA_PERSON_PROVIDER_V1);
      const former = store.complete(person, store.begin(person).attempt, 'reference', cloud, 'fixture@example.test', 'https://mcp.granola.ai');
      const newer = store.complete(person, store.begin(person).attempt, 'new-reference', cloud, 'fixture@example.test', 'https://mcp.granola.ai');
      store.revoke(person);
      store.forget(person, former.version);
      expect(store.current(person)).toEqual({ ...newer, active: false });
      store.forget(person, newer.version);
      expect(store.current(person)).toBeUndefined();
    } finally { database.close(); }
  });
});

describe('shared Atlassian custody with separate product identities', () => {
  it.each([
    { product: 'jira', provider: JIRA_PERSON_PROVIDER_V1 },
    { product: 'confluence', provider: CONFLUENCE_PERSON_PROVIDER_V1 },
  ])('binds a $product connection to its own grant hash format', ({ product, provider }) => {
    const database = new Database(':memory:');
    try {
      const store = new PersonConnectionStoreV1(database, provider);
      const attempt = store.begin(person);
      const next = store.complete(person, attempt.attempt, 'reference-fixture', cloud, 'account-fixture', site);
      const grant = { kind: `echo-${product}-person-read-grant-v1`, ...person, cloud, account: 'account-fixture', reference: next.reference, version: next.version };
      expect(next.binding.read_grant_sha256).toBe(canonicalSha256(grant));
      expect(store.current(person)).toEqual(next);
    } finally { database.close(); }
  });

  it('reads an attempt row stored without status as pending, so it never blocks a new consent', () => {
    const database = new Database(':memory:');
    try {
      const store = new PersonConnectionStoreV1(database, JIRA_PERSON_PROVIDER_V1);
      const stale = store.begin(person);
      // A Jira attempt row written before attempts carried status (2026-10-01).
      database.prepare('UPDATE jira_person_attempt_v1 SET body_json=? WHERE attempt=?').run(JSON.stringify({ person, expires: stale.expires }), stale.attempt);
      const next = store.begin(person);
      expect(next).toMatchObject({ status: 'pending', failure_reason: null });
      expect(next.attempt).not.toBe(stale.attempt);
      expect(store.complete(person, next.attempt, 'reference-fixture', cloud, 'account-fixture', site).active).toBe(true);
    } finally { database.close(); }
  });

  it('keeps grants and consent attempts independent even for the same person and reference', () => {
    const database = new Database(':memory:');
    try {
      const jira = new PersonConnectionStoreV1(database, JIRA_PERSON_PROVIDER_V1);
      const confluence = new PersonConnectionStoreV1(database, CONFLUENCE_PERSON_PROVIDER_V1);
      const jiraAttempt = jira.begin(person);
      const confluenceAttempt = confluence.begin(person);
      const jiraGrant = jira.complete(person, jiraAttempt.attempt, 'same-reference', cloud, 'account-fixture', site);
      const confluenceGrant = confluence.complete(person, confluenceAttempt.attempt, 'same-reference', cloud, 'account-fixture', site);
      expect(jiraGrant.binding.read_grant_sha256).not.toBe(confluenceGrant.binding.read_grant_sha256);
      confluence.revoke(person);
      expect(() => confluence.requireCurrent(confluenceGrant.binding)).toThrow(expect.objectContaining({ code: 'stale_access_state' }));
      expect(jira.requireCurrent(jiraGrant.binding)).toEqual(jiraGrant);
      expect(jira.status(person, jiraAttempt.attempt).status).toBe('complete');
      expect(() => confluence.status(person, jiraAttempt.attempt)).toThrow(expect.objectContaining({ code: 'unauthorized' }));
      const fetch = vi.fn();
      expect(() => createPersonConnectionLifecycleV1({ provider: JIRA_PERSON_PROVIDER_V1, store: confluence, scope_id: cloud, nango: {} as never, fetch, authenticate: vi.fn(), verify: vi.fn() })).toThrow(expect.objectContaining({ code: 'invalid_request' }));
      expect(fetch).not.toHaveBeenCalled();
    } finally { database.close(); }
  });
});

describe('people by connected account', () => {
  it('finds only the people whose active binding is this account on this site', () => {
    const database = new Database(':memory:');
    try {
      const jira = new PersonConnectionStoreV1(database, JIRA_PERSON_PROVIDER_V1);
      const confluence = new PersonConnectionStoreV1(database, CONFLUENCE_PERSON_PROVIDER_V1);
      const otherCloud = '00000000-0000-4000-8000-000000000008';
      const member = (name: string) => ({ organization_id: 'org-fixture', principal_id: `person-${name}`, membership_id: `membership-${name}` });
      const connect = (store: PersonConnectionStoreV1, who: typeof person, account: string, scope = cloud) =>
        store.complete(who, store.begin(who).attempt, `reference-${who.principal_id}`, scope, account, site);
      const [mina, rafael, okafor, ari, gone, twin] = ['mina', 'rafael', 'okafor', 'ari', 'gone', 'twin'].map(member);
      connect(jira, mina!, 'account-mina');
      connect(jira, rafael!, 'account-mina', otherCloud);
      connect(jira, okafor!, 'account-okafor');
      connect(confluence, ari!, 'account-mina');
      connect(jira, gone!, 'account-mina'); jira.revoke(gone!);
      expect(jira.peopleForSubject(cloud, 'account-mina')).toEqual([mina]);
      expect(jira.peopleForSubject(otherCloud, 'account-mina')).toEqual([rafael]);
      expect(confluence.peopleForSubject(cloud, 'account-mina')).toEqual([ari]);
      expect(jira.peopleForSubject(cloud, 'account-unknown')).toEqual([]);
      // Two people who connected the same account are both returned; the caller decides.
      connect(jira, twin!, 'account-okafor');
      expect([...jira.peopleForSubject(cloud, 'account-okafor')].sort((a, b) => a.membership_id.localeCompare(b.membership_id)))
        .toEqual([okafor, twin]);
      jira.begin(mina!);
      expect(jira.peopleForSubject(cloud, 'account-mina')).toEqual([]);
    } finally { database.close(); }
  });
});

describe('provider registration without shared engine branches', () => {
  type Mapping = { schema_version: 1; project_id: string; revision: string | null; mapping: null };
  const validateMapping = (value: unknown): Mapping => value as Mapping;
  function descriptor() {
    return { ...JIRA_PERSON_PROVIDER_V1, id: 'notebook', display_name: 'Notebook', storage_namespace: 'notebook_store',
      copyBinding(binding: PersonConnectorReadBindingV1) {
        if (binding.tool_id !== 'notebook') JIRA_PERSON_PROVIDER_V1.failure('unauthorized');
        return Object.freeze({ ...binding });
      },
    };
  }

  it('runs a third provider in both stores with a stable namespace and unchanged grant identity formula', () => {
    const database = new Database(':memory:');
    try {
      const provider = descriptor();
      const connections = new PersonConnectionStoreV1(database, provider);
      const mappings = new PersonProjectMappingStoreV1(database, provider, validateMapping);
      // Configuration objects cannot retarget a constructed store or its grant identity.
      provider.id = 'changed'; provider.storage_namespace = 'changed'; provider.display_name = 'Changed';
      const attempt = connections.begin(person);
      const grant = connections.complete(person, attempt.attempt, 'reference-fixture', cloud, 'account-fixture', site);
      expect(grant.binding.tool_id).toBe('notebook');
      expect(grant.binding.read_grant_sha256).toBe(canonicalSha256({ kind: 'echo-notebook-person-read-grant-v1', ...person,
        cloud, account: 'account-fixture', reference: grant.reference, version: grant.version }));
      expect(connections.requireCurrent(grant.binding)).toEqual(grant);
      expect(mappings.provider).toBe('notebook');
      const saved = mappings.set(person.organization_id, 'project-fixture', null, 'command-fixture', null);
      expect(mappings.read(person.organization_id, 'project-fixture')).toEqual(saved);
      expect(() => mappings.set(person.organization_id, 'project-fixture', null, 'different-command', null)).toThrow('Notebook project setting changed');
      expect(database.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all()).toEqual([
        { name: 'notebook_store_person_attempt_v1' }, { name: 'notebook_store_person_binding_v1' }, { name: 'notebook_store_project_mapping_v1' },
      ]);
    } finally { database.close(); }
  });

  it.each(['', 'with-hyphen', 'UPPER', 'x; DROP TABLE authority', 'a'.repeat(65)])('rejects an invalid SQL namespace before creating either store (%s)', storage_namespace => {
    const database = new Database(':memory:');
    try {
      const provider = { ...descriptor(), storage_namespace };
      expect(() => new PersonConnectionStoreV1(database, provider)).toThrow(expect.objectContaining({ code: 'invalid_request' }));
      expect(() => new PersonProjectMappingStoreV1(database, provider, validateMapping)).toThrow(expect.objectContaining({ code: 'invalid_request' }));
      expect(database.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()).toEqual([]);
    } finally { database.close(); }
  });
});
