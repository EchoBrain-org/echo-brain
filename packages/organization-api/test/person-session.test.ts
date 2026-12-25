import {
  isCanonicalPersonEmail,
  isExpectedPersonEmail,
  validateOrganizationAuthorityOrigin,
  validateOrganizationPersonOidcBeginRequest,
  validateOrganizationPersonOidcBeginResponse,
  validateOrganizationPersonSession,
  validateOrganizationPersonSessionRefreshRequest,
} from '../src/index.js';
import { describe, expect, it } from 'vitest';

const id = (prefix: string, tail: string) =>
  `${prefix}_00000000-0000-4000-8000-${tail}`;

const SESSION = {
  organization_id: id('org', '000000000001'),
  principal_id: id('prn', '000000000002'),
  membership_id: id('mem', '000000000003'),
  display_name: 'Example Person',
  membership_type: 'employee',
  identity_binding_id: id('oib', '000000000004'),
  session_family_id: id('psf', '000000000005'),
  access_token: 'A'.repeat(43),
  refresh_token: 'R'.repeat(43),
  access_expires_at: '2026-08-18T12:00:00.000Z',
  refresh_expires_at: '2026-08-25T00:00:00.000Z',
  hard_reauthentication_at: '2026-08-25T00:00:00.000Z',
} as const;

const bootstrap = (fields: Record<string, unknown> = {}) =>
  validateOrganizationPersonOidcBeginRequest({
    kind: 'identity_bootstrap',
    login_grant: 'G'.repeat(43),
    ...fields,
  });

describe('Person session HTTP DTOs', () => {
  it('exports the expected-email boundary rule', () => {
    expect(isExpectedPersonEmail('founder@example.com')).toBe(true);
    expect(isExpectedPersonEmail('Founder@example.com')).toBe(false);
    for (const email of [
      ' founder@example.com',
      'founder@example.com ',
      'founder"quote@example.com',
      'founder name@example.com',
      '.founder@example.com',
      'founder.@example.com',
      'founder@example..com',
      'founder@example-.com',
      'founder@example.c',
    ]) {
      expect(isExpectedPersonEmail(email)).toBe(false);
    }
  });

  it('bounds the expected-email mailbox parts', () => {
    const labels = (last: number) =>
      ['a'.repeat(63), 'b'.repeat(63), 'c'.repeat(63), 'd'.repeat(last)].join('.');
    expect(isExpectedPersonEmail(`${'a'.repeat(64)}@example.com`)).toBe(true);
    expect(isExpectedPersonEmail(`a@${labels(60)}`)).toBe(true);
    // The full mailbox has a 254-byte cap, so a 253-byte domain cannot coexist
    // with even the shortest local part.
    expect(isExpectedPersonEmail(`a@${labels(61)}`)).toBe(false);
  });

  it('keeps durable canonical identities broader than expected-email boundaries', () => {
    for (const email of [
      'jane.doe+staging@example.co.uk',
      'a_b-c%tag@sub-domain.example.org',
      'user@example',
    ]) {
      expect(isCanonicalPersonEmail(email)).toBe(true);
    }
    expect(isCanonicalPersonEmail('alice@localhost')).toBe(true);
    expect(isExpectedPersonEmail('alice@localhost')).toBe(false);
    expect(isCanonicalPersonEmail('Alice@localhost')).toBe(false);
    expect(isCanonicalPersonEmail('alice@@localhost')).toBe(false);
  });

  it('accepts only the two begin variants and exact issued pair', () => {
    expect(
      validateOrganizationPersonOidcBeginRequest({
        kind: 'existing_identity_login',
      }),
    ).toEqual({ kind: 'existing_identity_login' });
    expect(bootstrap()).toMatchObject({ kind: 'identity_bootstrap' });
    expect(
      validateOrganizationPersonOidcBeginResponse({
        authorization_url: 'https://identity.example/authorize?state=opaque',
        expires_at: '2026-08-18T00:10:00.000Z',
      }),
    ).toMatchObject({ expires_at: '2026-08-18T00:10:00.000Z' });
    expect(validateOrganizationPersonSession(SESSION)).toEqual(SESSION);
    expect(
      validateOrganizationPersonSessionRefreshRequest({
        refresh_token: SESSION.refresh_token,
      }),
    ).toEqual({ refresh_token: SESSION.refresh_token });
  });

  it('accepts an optional canonical login_hint on the bootstrap variant only', () => {
    expect(bootstrap({ login_hint: 'founder@example.com' })).toMatchObject({
      login_hint: 'founder@example.com',
    });
    expect(
      bootstrap({ login_hint: `${'a'.repeat(64)}@example.com` }),
    ).toMatchObject({ login_hint: `${'a'.repeat(64)}@example.com` });
    expect(
      bootstrap({
        login_hint: 'founder@example.com',
        loopback_handoff: {
          url: `http://127.0.0.1:49152/${'P'.repeat(43)}`,
          token: 'T'.repeat(43),
        },
      }),
    ).toMatchObject({ login_hint: 'founder@example.com' });
    for (const login_hint of [
      // Not canonical, so it could never match a stored digest anyway. Reject it
      // at the edge rather than carrying it into the session application.
      'Founder@Example.com',
      "founder;$(id)@example.com",
      "founder`id`@example.com",
      "founder..name@example.com",
      "founder@localhost",
      "founder@example",
      "founder@-example.com",
      `${'a'.repeat(65)}@example.com`,
      `a@${'a'.repeat(64)}.com`,
      'no-at-sign',
    ]) {
      expect(() => bootstrap({ login_hint }), login_hint).toThrow(
        /login_hint is invalid/,
      );
    }
    // A hint has no meaning without a grant to check it against.
    expect(() =>
      validateOrganizationPersonOidcBeginRequest({
        kind: 'existing_identity_login',
        login_hint: 'founder@example.com',
      }),
    ).toThrow(/unexpected shape/);
  });

  it('takes only a clean https sign-in URL, a loopback handoff on 127.0.0.1 and a bare Authority origin', () => {
    const begun = (authorization_url: string) => () => validateOrganizationPersonOidcBeginResponse({ authorization_url, expires_at: '2026-08-18T00:10:00.000Z' });
    for (const url of ['http://identity.example/a', 'https://user:pass@identity.example/a', 'https://identity.example/a#state', 'https://']) {
      expect(begun(url), url).toThrow(/authorization_url is invalid/);
    }
    const path = `/${'P'.repeat(43)}`;
    for (const url of [`https://127.0.0.1:49152${path}`, `http://localhost:49152${path}`, `http://127.0.0.1${path}`, `http://user:pass@127.0.0.1:49152${path}`,
      'http://127.0.0.1:49152/short', `http://127.0.0.1:49152${path}?a=1`, `http://127.0.0.1:49152${path}#a`, 'http://[']) {
      expect(() => bootstrap({ loopback_handoff: { url, token: 'T'.repeat(43) } }), url).toThrow(/url is invalid/);
    }
    for (const origin of ['https://authority.example', 'https://authority.example:8443', 'http://127.0.0.1:8080', 'http://[::1]:8080']) {
      expect(validateOrganizationAuthorityOrigin(origin)).toBe(origin);
    }
    for (const origin of ['http://authority.example', 'http://localhost:8080', 'https://authority.example/', 'https://authority.example/v1', 'https://user:pass@authority.example',
      'https://authority.example?a=1', 'https://authority.example#a', 'https://', 7]) {
      expect(() => validateOrganizationAuthorityOrigin(origin), String(origin)).toThrow(/invitation authority base URL/);
    }
  });

  it('rejects extra keys, malformed secrets, and inconsistent pairs', () => {
    expect(() =>
      validateOrganizationPersonOidcBeginRequest({
        kind: 'existing_identity_login',
        extra: true,
      }),
    ).toThrow(/unexpected shape/);
    expect(() =>
      validateOrganizationPersonSession({
        ...SESSION,
        refresh_token: SESSION.access_token,
      }),
    ).toThrow(/inconsistent/);
    for (const outlives of ['access_expires_at', 'refresh_expires_at']) {
      expect(() => validateOrganizationPersonSession({ ...SESSION, [outlives]: '2026-08-25T00:00:00.001Z' }), outlives).toThrow(/inconsistent/);
    }
    expect(() =>
      validateOrganizationPersonSession({
        ...SESSION,
        display_name: ' Example Person',
      }),
    ).toThrow(/display_name is invalid/);
    expect(() =>
      validateOrganizationPersonSessionRefreshRequest({ refresh_token: 'short' }),
    ).toThrow(/invalid/);
  });
});

describe('a session display name', () => {
  it('is taken whole, however long', () => {
    const named = { ...SESSION, display_name: 'D'.repeat(1_000) };
    expect(validateOrganizationPersonSession(named).display_name).toBe('D'.repeat(1_000));
  });
});
