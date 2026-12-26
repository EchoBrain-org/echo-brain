import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { openAuthorityDatabase } from '@echo-brain/organization-authority-kernel/adapters/persistence/sqlite/open-authority-database';
import { SqlitePersonSessionRepository } from '../src/adapters/persistence/sqlite/sqlite-person-session-repository.js';
import { NodePersonSessionCrypto } from '../src/adapters/security/node-person-session-crypto.js';
import { SystemAuthorityClock } from '../src/adapters/system/system-authority-clock.js';
import { PersonIdentitySessionApplication } from '../src/application/person-identity-sessions.js';
import { ownerGenesis, syntheticOidcProvider } from './fixtures/owner-session.js';

// Shorter than the ten minutes a sign-in may take, so a sign-in can finish after the session it would open has ended.
const LIMIT_MS = vi.hoisted(() => 5 * 60_000);
vi.mock('@echo-brain/organization-authority-kernel/domain/person-session-rules', async (importOriginal) => ({
  ...(await importOriginal<object>()), PERSON_SESSION_HARD_REAUTHENTICATION_MS: LIMIT_MS,
}));

const OIDC = {
  issuer: 'https://issuer.example', client_id: 'short-limit', redirect_uri: 'https://authority.example/v2/session/oidc/callback',
  tenant: { kind: 'issuer' as const }, id_token_algorithms: ['RS256'],
};
const EMAIL = 'owner@example.com';

let root: string | undefined;
afterEach(() => {
  vi.useRealTimers();
  if (root !== undefined) rmSync(root, { recursive: true, force: true });
});

it('opens no session for a sign-in that finishes when its session would end, and the next sign-in needs no new invitation', async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'echo-short-limit-')));
  const owner = ownerGenesis({ root, oidc: OIDC, email: EMAIL, authority_url: 'https://authority.example', revision: 'short-limit-test' });
  const database = openAuthorityDatabase(join(owner.initialized.state_directory, 'authority.sqlite'), { fileMustExist: true });
  // Taken after the invitation is written: the Authority refuses a clock behind its last write.
  const start = Math.ceil(Date.now() / 1_000) * 1_000;
  try {
    vi.useFakeTimers({ toFake: ['Date'], now: start });
    let signedInAt = start;
    const provider = syntheticOidcProvider(OIDC, () => EMAIL, { issued_at: () => signedInAt / 1_000 });
    const crypto = new NodePersonSessionCrypto(owner.pkce);
    const sessions = new PersonIdentitySessionApplication(new SqlitePersonSessionRepository(database), OIDC,
      { clock: new SystemAuthorityClock(), random: crypto, hash: crypto, pkce_sealer: crypto, oidc_provider: provider });
    const begin = (request: Parameters<typeof sessions.beginOidcLogin>[0]) => {
      const begun = sessions.beginOidcLogin(request);
      provider.begun(begun);
      return { state: begun.state, authorization_code: 'synthetic' };
    };

    const late = begin({ kind: 'identity_bootstrap', login_grant: owner.login_grant });
    vi.setSystemTime(start + LIMIT_MS);
    await expect(sessions.completeOidcLogin(late)).rejects.toMatchObject({ code: 'unauthorized' });

    signedInAt = start + LIMIT_MS;
    const session = await sessions.completeOidcLogin(begin({ kind: 'existing_identity_login' }));
    expect(session.hard_reauthentication_at).toBe(new Date(signedInAt + LIMIT_MS).toISOString());
  } finally {
    database.close();
  }
});
