import { chmodSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  PERSON_ACCESS_CREDENTIAL_LIFETIME_MS,
  PERSON_SESSION_HARD_REAUTHENTICATION_MS,
} from '@echo-brain/organization-authority-kernel/domain/person-session-rules';
import { ownerGenesis, signInInProcess, syntheticOidcProvider } from './fixtures/owner-session.js';

const OIDC = {
  issuer: 'https://issuer.example', client_id: 'founder-client', redirect_uri: 'https://authority.example/v2/session/oidc/callback',
  tenant: { kind: 'issuer' as const }, id_token_algorithms: ['RS256'],
};

const roots: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it("counts a session's hard limit from the identity provider's assertion, not from the callback", async () => {
  const created = mkdtempSync(join(tmpdir(), 'echo-session-limit-origin-'));
  chmodSync(created, 0o700);
  roots.push(created);
  // The provider dates its assertion in whole seconds, so this callback lands half a second after it.
  const asserted = Math.ceil(Date.now() / 1_000) * 1_000, callback = asserted + 500;
  const iso = (time: number) => new Date(time).toISOString();
  vi.useFakeTimers({ toFake: ['Date'], now: callback });
  const owner = ownerGenesis({ root: realpathSync(created), oidc: OIDC, email: 'founder@example.com', authority_url: 'https://authority.example', revision: 'person-session-limit-origin-test' });
  expect(await signInInProcess(owner, OIDC, syntheticOidcProvider(OIDC, () => 'founder@example.com'))).toMatchObject({
    access_expires_at: iso(callback + PERSON_ACCESS_CREDENTIAL_LIFETIME_MS),
    refresh_expires_at: iso(asserted + PERSON_SESSION_HARD_REAUTHENTICATION_MS),
    hard_reauthentication_at: iso(asserted + PERSON_SESSION_HARD_REAUTHENTICATION_MS),
  });
});
