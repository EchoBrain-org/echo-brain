import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'vitest';
import { PERSON_SESSION_HARD_REAUTHENTICATION_MS } from '@echo-brain/organization-authority-kernel/domain/person-session-rules';
import type { PersonClientCliDependencies } from '../../src/product/person-client/commands.js';
import { runPersonClientCli } from '../../src/product/person-client/composition.js';
import { PersonSessionStore } from '../../src/product/person-client/session-store.js';

const homes: string[] = [];
afterAll(() => { for (const home of homes) rmSync(home, { recursive: true, force: true }); });

/** A new home with nothing in it, removed when the file's tests end. */
export function emptyHome(prefix = 'echo-person-'): string {
  const home = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  homes.push(home);
  return home;
}

/**
 * A new home signed in to `authority` as one synthetic employee, whose access is fresh at `now` for ten minutes and who
 * may refresh for as long as the Authority allows.
 */
export function signedInHome(options: { readonly prefix: string; readonly now: string; readonly authority?: string; readonly display_name?: string; readonly access_minutes?: number }): string {
  const home = emptyHome(options.prefix);
  const after = (milliseconds: number) => new Date(Date.parse(options.now) + milliseconds).toISOString();
  const end = after(PERSON_SESSION_HARD_REAUTHENTICATION_MS);
  new PersonSessionStore(home).install(options.authority ?? 'https://authority.example.test', 'oau_00000000-0000-4000-8000-000000000001', {
    organization_id: 'org_00000000-0000-4000-8000-000000000001', principal_id: 'prn_00000000-0000-4000-8000-000000000001', membership_id: 'mem_00000000-0000-4000-8000-000000000001',
    display_name: options.display_name ?? 'Maya Chen', membership_type: 'employee', identity_binding_id: 'oib_00000000-0000-4000-8000-000000000001',
    session_family_id: 'psf_00000000-0000-4000-8000-000000000001', access_token: 'A'.repeat(43), refresh_token: 'R'.repeat(43),
    access_expires_at: after((options.access_minutes ?? 10) * 60_000), refresh_expires_at: end, hard_reauthentication_at: end,
  });
  return home;
}

type CliDependencies = Omit<PersonClientCliDependencies, 'stdout' | 'stderr'>;

/** `person <argv>` under `dependencies`; `output` is all its runs have printed so far. */
export function personCli(dependencies: CliDependencies) {
  const output = { stdout: '', stderr: '' };
  const run = (argv: readonly string[]) => runPersonClientCli(argv, { ...dependencies,
    stdout: { write: value => { output.stdout += value; } }, stderr: { write: value => { output.stderr += value; } } });
  return { output, run };
}

/** One `person <argv>`: its exit code and all it printed. */
export async function runCli(argv: readonly string[], dependencies: CliDependencies) {
  const { output, run } = personCli(dependencies);
  return { code: await run(argv), ...output };
}

export const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

export const lines = (text: string) => text.split('\n').filter(line => line !== '').map(line => JSON.parse(line) as Record<string, unknown>);
