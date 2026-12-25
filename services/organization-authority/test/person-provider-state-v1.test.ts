import Database from 'better-sqlite3';
import { chmodSync, copyFileSync, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openConfluencePersonLiveRuntimeV1 } from '../src/composition/confluence-person-live-runtime-v1.js';
import { openJiraPersonLiveRuntimeV1 } from '../src/composition/jira-person-live-runtime-v1.js';
import { bootstrapOrganizationAuthorityState } from '../src/composition/organization-authority-state-bootstrap.js';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })));

function stateDirectory(): string {
  const root = mkdtempSync(join(tmpdir(), 'echo-provider-state-'));
  roots.push(root);
  return bootstrapOrganizationAuthorityState({
    state_directory: join(root, 'state'),
    organization_display_name: 'Fixture',
    owner_display_name: 'Founder',
    created_at: '2026-10-05T00:00:00.000Z',
    creating_artifact_revision: 'provider-state-fixture',
  }).state_directory;
}

const sessions = { authenticateAccess: () => { throw new Error('not used'); } } as never;
const fetch = async () => { throw new Error('no network'); };
interface Selection { readonly database?: Database.Database; readonly cloud_id?: string; readonly integration_id?: string }
const selected = (integration_id: string, { database, ...selection }: Selection) => ({ sessions,
  configuration: { enabled: true as const, cloud_id: '11111111-1111-4111-8111-111111111111', integration_id, nango_authorization: () => 'not used', ...selection },
  seams: { fetch, ...(database === undefined ? {} : { database }) } });
const RUNTIMES = {
  jira: {
    file: 'jira-person-connections.sqlite',
    open: (state_directory: string, selection: Selection = {}) => openJiraPersonLiveRuntimeV1({ state_directory, ...selected('jira', selection) }),
  },
  confluence: {
    file: 'confluence-person-connections.sqlite',
    open: (state_directory: string, selection: Selection = {}) => openConfluencePersonLiveRuntimeV1({ state_directory, ...selected('confluence', selection) }),
  },
} as const;
const mode = (path: string) => statSync(path).mode & 0o777;

describe.each(Object.keys(RUNTIMES) as (keyof typeof RUNTIMES)[])('the %s connection database', (tool) => {
  const runtime = RUNTIMES[tool];

  it('is created private', () => {
    const state = stateDirectory(), path = join(state, runtime.file);
    runtime.open(state).close();
    expect(mode(path)).toBe(0o600);
  });

  it('refuses a file other users can read, as one an earlier release left, and opens it once it is private', () => {
    const state = stateDirectory(), path = join(state, runtime.file);
    runtime.open(state).close();
    // Releases before this check opened Jira's file with the process umask: 0644 under the default 022.
    chmodSync(path, 0o644);
    expect(() => runtime.open(state)).toThrow(`Connector database is not a private regular file: ${runtime.file}`);
    // Refused before it is opened, never repaired: the operator makes it private.
    expect(mode(path)).toBe(0o644);
    chmodSync(path, 0o600);
    runtime.open(state).close();
    expect(mode(path)).toBe(0o600);
  });

  it('uses a supplied database as given, without file checks', () => {
    const database = new Database(':memory:');
    try {
      runtime.open('/never-used', { database }).close();
      expect(database.open).toBe(true);
      expect(existsSync(join('/never-used', runtime.file))).toBe(false);
    } finally { database.close(); }
  });
});

describe('the confluence connection database, bound to its Authority', () => {
  const runtime = RUNTIMES.confluence;

  it('opens again for the same Authority, site and integration, and for no other', () => {
    const state = stateDirectory();
    runtime.open(state).close();
    runtime.open(state).close();
    const mismatch = 'live state does not match the selected Authority lineage and Cloud target';
    expect(() => runtime.open(state, { cloud_id: '22222222-2222-4222-8222-222222222222' })).toThrow(mismatch);
    expect(() => runtime.open(state, { integration_id: 'another' })).toThrow(mismatch);
    const other = stateDirectory();
    copyFileSync(join(state, runtime.file), join(other, runtime.file));
    expect(() => runtime.open(other)).toThrow(mismatch);
  });

  it('refuses a site or an integration that is not well formed', () => {
    const state = stateDirectory();
    for (const selection of [{ cloud_id: 'site' }, { integration_id: 'two words' }]) expect(() => runtime.open(state, selection)).toThrow('live state selection is invalid');
  });
});
