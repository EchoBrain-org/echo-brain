import { canonicalSha256 } from '@echo-brain/federation-protocol';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PersonIdentitySessionApplication,
  PersonOidcIdentityNotBoundError,
  PersonOidcRetryableError,
} from "../src/application/person-identity-sessions.js";
import { PersonEmployeeLifecycleApplication } from "../src/application/person-employee-lifecycle.js";
import { SqlitePersonSessionRepository } from "../src/adapters/persistence/sqlite/sqlite-person-session-repository.js";
import { openAuthorityDatabase } from "@echo-brain/organization-authority-kernel/adapters/persistence/sqlite/open-authority-database";
import { NodePersonSessionCrypto } from "../src/adapters/security/node-person-session-crypto.js";
import { SystemAuthorityClock } from "../src/adapters/system/system-authority-clock.js";
import { bootstrapOrganizationAuthorityState } from "../src/composition/organization-authority-state-bootstrap.js";
import {
  initializePersonSessionCredentials,
  issuePersonOnboardingInvitation,
} from "../src/composition/person-onboarding-service.js";
import { startOrganizationAuthorityApiRuntime } from "../src/composition/organization-authority-api-runtime.js";
import { SqliteTriggerRunsV1 } from "../src/adapters/persistence/sqlite/trigger-runs-v1.js";
import type {
  PersonExternalIdentityRuntimeInputV1,
  OpenedPersonExternalIdentityRuntimeV1,
} from "@echo-brain/organization-authority-kernel/composition/person-external-identity-runtime";
import { readPrivateAuthorityPersonSessionPkceKey } from "@echo-brain/organization-authority-kernel/adapters/security/private-file-credentials";
import {
  MAXIMUM_ACTIVE_OIDC_LOGIN_ATTEMPTS,
  OIDC_LOGIN_ATTEMPT_LIFETIME_MS,
  PERSON_ACCESS_CREDENTIAL_LIFETIME_MS,
  PERSON_LOGIN_GRANT_LIFETIME_MS,
  PERSON_SESSION_HARD_REAUTHENTICATION_MS,
} from "@echo-brain/organization-authority-kernel/domain/person-session-rules";
import { UNUSED_ANSWER_MODEL, port as availablePort, syntheticOidcProvider } from "./fixtures/owner-session.js";

const roots: string[] = [];

function root(): string {
  const created = mkdtempSync(join(tmpdir(), "echo-authority-api-runtime-"));
  chmodSync(created, 0o700);
  const value = realpathSync(created);
  roots.push(value);
  return value;
}

const OIDC = {
  issuer: "https://issuer.example",
  client_id: "founder-client",
  redirect_uri: "https://authority.example/v2/session/oidc/callback",
  tenant: { kind: "issuer" as const },
  id_token_algorithms: ["RS256"],
};

/** Fresh genesis with the owner's session credentials and a private invitation directory. */
function founder(
  revision: string,
  names = { organization: "Founder Organization", owner: "Founder" },
) {
  const parent = root();
  const initialized = bootstrapOrganizationAuthorityState({
    state_directory: join(parent, "state"),
    organization_display_name: names.organization,
    owner_display_name: names.owner,
    created_at: new Date(Date.now() - 1_000).toISOString(),
    creating_artifact_revision: revision,
  });
  const credentials = initializePersonSessionCredentials({
    state_directory: initialized.state_directory,
  });
  const pkce = readPrivateAuthorityPersonSessionPkceKey(
    credentials.pkce_sealing_key_reference,
  );
  const invitationDirectory = join(parent, "invitations");
  mkdirSync(invitationDirectory, { mode: 0o700 });
  chmodSync(invitationDirectory, 0o700);
  /** Issues the owner another invitation and reads its artifact back. */
  const invite = (name: string) => {
    const path = join(invitationDirectory, name);
    const issued = issuePersonOnboardingInvitation({
      state_directory: initialized.state_directory,
      oidc: OIDC,
      pkce_sealing_key: pkce,
      membership_id: initialized.owner_membership_id,
      expected_email: "founder@example.com",
      authority_url: "https://authority.example",
      output_path: path,
    });
    return {
      issued,
      path,
      body: JSON.parse(readFileSync(path, "utf8")) as {
        login_grant: string;
        expected_email?: string;
      },
    };
  };
  return { initialized, credentials, pkce, invite };
}

type SessionDependencies = ConstructorParameters<typeof PersonIdentitySessionApplication>[2];

/** Person sessions over the given database, with Node crypto and the system clock unless one is given. */
function sessionsFor(
  database: ReturnType<typeof openAuthorityDatabase>,
  pkce: Uint8Array,
  dependencies: Omit<SessionDependencies, "clock" | "random" | "hash" | "pkce_sealer"> &
    Partial<Pick<SessionDependencies, "clock">>,
): PersonIdentitySessionApplication {
  const crypto = new NodePersonSessionCrypto(pkce);
  return new PersonIdentitySessionApplication(
    new SqlitePersonSessionRepository(database),
    OIDC,
    {
      clock: new SystemAuthorityClock(),
      random: crypto,
      hash: crypto,
      pkce_sealer: crypto,
      ...dependencies,
    },
  );
}

function consumedGrants(database: ReturnType<typeof openAuthorityDatabase>): unknown {
  return database
    .prepare(
      "SELECT count(*) FROM authority_person_login_grants WHERE consumed_at IS NOT NULL",
    )
    .pluck()
    .get();
}

/** The founder's OIDC provider, verifying `claims()`; its subject never changes, as one account's would not. */
function founderOidc(claims: () => Readonly<Record<string, unknown>> = () => ({ email: "founder@example.com", email_verified: true })) {
  return syntheticOidcProvider(OIDC, () => claims().email as string, { subject: () => "founder-subject", claims });
}

async function json(response: Response): Promise<Record<string, unknown>> {
  return JSON.parse(await response.text()) as Record<string, unknown>;
}

afterEach(() => {
  for (const value of roots.splice(0))
    rmSync(value, { recursive: true, force: true });
});

describe("Organization Authority API runtime", () => {
  it("wires an injected external-identity application without selecting a provider", async () => {
    const { initialized, pkce } = founder("person-external-identity-runtime-test");
    const opened: PersonExternalIdentityRuntimeInputV1[] = [];
    let closed = 0;
    const runtime = await startOrganizationAuthorityApiRuntime(
      {
        state_directory: initialized.state_directory,
        host: "127.0.0.1",
        port: await availablePort(),
        authority_url: "https://authority.example",
        oidc: OIDC,
        client_authentication: { method: "none" },
        pkce_sealing_key: pkce,
      },
      {
        oidc_provider: founderOidc(),
        answer_composition_generation: UNUSED_ANSWER_MODEL,
        external_identity_runtime_bundle: {
          open(input): OpenedPersonExternalIdentityRuntimeV1 {
            opened.push(input);
            return {
              application: {
                routes: [
                  {
                    route_id: "fake-external-identity",
                    method: "POST",
                    path: "/v2/external-identity/fake",
                  },
                ],
                async accept(request) {
                  return {
                    status: 201,
                    body: { route_id: request.route_id, provider: "fake" },
                  };
                },
              },
              tools: async () => [],
              endMembershipLinks: () => undefined,
              close: () => {
                closed += 1;
              },
            };
          },
        },
      },
    );
    try {
      expect(opened).toHaveLength(1);
      expect(opened[0]).toMatchObject({
        state_directory: initialized.state_directory,
        authority_id: initialized.authority_id,
        organization_id: initialized.organization_id,
        state_lineage_id: initialized.state_lineage_id,
      });
      const response = await fetch(
        `http://127.0.0.1:${String(runtime.address.port)}/v2/external-identity/fake`,
        { method: "POST", body: "{}" },
      );
      expect(response.status).toBe(201);
      await expect(response.json()).resolves.toEqual({
        route_id: "fake-external-identity",
        provider: "fake",
      });
    } finally {
      await runtime.close();
    }
    expect(closed).toBe(1);
  });

  it("forwards a matching invitation address as login_hint and ignores a wrong one", async () => {
    const { initialized, pkce, invite } = founder("clean-login-hint-test");
    const first = invite("founder.invitation.json").body;
    expect(first.expected_email).toBe("founder@example.com");

    const database = openAuthorityDatabase(
      join(initialized.state_directory, "authority.sqlite"),
      { fileMustExist: true },
    );
    try {
      const sessions = sessionsFor(database, pkce, { oidc_provider: founderOidc() });
      const matched = sessions.beginOidcLogin({
        kind: "identity_bootstrap",
        login_grant: first.login_grant,
        login_hint: "founder@example.com",
      });
      expect(matched.login_hint).toBe("founder@example.com");

      // A hint the grant does not name must never reach the provider: it could
      // otherwise pre-select an account the Authority is bound to reject, which
      // is the exact way a one-time invitation gets spent.
      const second = invite("second.invitation.json").body;
      const mismatched = sessions.beginOidcLogin({
        kind: "identity_bootstrap",
        login_grant: second.login_grant,
        login_hint: "someone-else@example.com",
      });
      expect(mismatched.login_hint).toBeUndefined();

      // A malformed hint is dropped, not a reason to fail beginning a login.
      const third = invite("third.invitation.json").body;
      const malformed = sessions.beginOidcLogin({
        kind: "identity_bootstrap",
        login_grant: third.login_grant,
        login_hint: "NOT AN EMAIL",
      });
      expect(malformed.login_hint).toBeUndefined();
    } finally {
      database.close();
    }
  });
  it("retries a verified wrong bootstrap account without spending its invitation", async () => {
    const { initialized, pkce, invite } = founder("clean-person-email-binding-test");
    const invitation = invite("founder.invitation.json").body;
    const parallelInvitation = invite("parallel-founder.invitation.json").body;
    const databasePath = join(initialized.state_directory, "authority.sqlite");
    let database = openAuthorityDatabase(databasePath, { fileMustExist: true });
    try {
      let claims: Readonly<Record<string, unknown>> = { email: "someone-else@example.com", email_verified: true };
      let provider = founderOidc(() => claims);
      // Reads the current database and provider, so a restart rebuilds over both.
      const createSessions = () =>
        sessionsFor(database, pkce, {
          oidc_provider: provider,
        });
      let sessions = createSessions();
      const begun = sessions.beginOidcLogin({
        kind: "identity_bootstrap",
        login_grant: invitation.login_grant,
      });
      provider.begun(begun);
      const firstWrongAccountFailure = await sessions
        .completeOidcLogin({
          state: begun.state,
          authorization_code: "wrong-email-code",
        })
        .then(
          () => undefined,
          (error: unknown) => error,
        );
      expect(firstWrongAccountFailure).toBeInstanceOf(PersonOidcRetryableError);
      expect(
        database
          .prepare("SELECT consumed_at FROM authority_person_login_grants")
          .pluck()
          .get(),
      ).toBeNull();
      const retriesUsed = () =>
        database
          .prepare(
            "SELECT wrong_account_retry_used FROM authority_oidc_login_attempts WHERE terminal_outcome IS NULL",
          )
          .pluck()
          .all();
      expect(retriesUsed()).toEqual([1]);
      expect(() =>
        database
          .prepare(
            "UPDATE authority_oidc_login_attempts SET wrong_account_retry_used = 0, redemption_claim_id = ?, redemption_claimed_at = created_at",
          )
          .run("olc_00000000-0000-4000-8000-000000000001"),
      ).toThrow("OIDC login attempt mutation is denied");

      // The used retry must survive a real Authority process restart. A
      // fresh repository and application then reattach the exact attempt.
      database.close();
      database = openAuthorityDatabase(databasePath, { fileMustExist: true });
      claims = { email: "someone-else@example.com", email_verified: true };
      provider = founderOidc(() => claims);
      sessions = createSessions();
      const restarted = sessions.beginOidcLogin({
        kind: "identity_bootstrap",
        login_grant: invitation.login_grant,
      });
      expect(restarted).toMatchObject({
        login_attempt_id: begun.login_attempt_id,
        state: begun.state,
        nonce: begun.nonce,
      });

      // Each attempt has its own retry, and both may be pending together.
      const parallelBegun = sessions.beginOidcLogin({
        kind: "identity_bootstrap",
        login_grant: parallelInvitation.login_grant,
      });
      provider.begun(parallelBegun);
      await expect(
        sessions.completeOidcLogin({
          state: parallelBegun.state,
          authorization_code: "parallel-wrong-email-code",
        }),
      ).rejects.toBeInstanceOf(PersonOidcRetryableError);
      expect(retriesUsed()).toEqual([1, 1]);

      const parallelProviderRetry = sessions.beginOidcLogin({
        kind: "identity_bootstrap",
        login_grant: parallelInvitation.login_grant,
      });
      expect(parallelProviderRetry).toMatchObject({
        login_attempt_id: parallelBegun.login_attempt_id,
        state: parallelBegun.state,
        nonce: parallelBegun.nonce,
      });
      provider.begun(parallelProviderRetry);
      // A provider failure known before code redemption must not give the
      // used retry back.
      provider.fail("retryable_before_redemption");
      await expect(
        sessions.completeOidcLogin({
          state: parallelProviderRetry.state,
          authorization_code: "provider-retry-before-redemption",
        }),
      ).rejects.toBeInstanceOf(PersonOidcRetryableError);
      expect(retriesUsed()).toEqual([1, 1]);

      const parallelSecondWrongAccount = sessions.beginOidcLogin({
        kind: "identity_bootstrap",
        login_grant: parallelInvitation.login_grant,
      });
      expect(parallelSecondWrongAccount).toMatchObject({
        login_attempt_id: parallelBegun.login_attempt_id,
        state: parallelBegun.state,
        nonce: parallelBegun.nonce,
      });
      provider.begun(parallelSecondWrongAccount);
      provider.fail(undefined);
      claims = { email: "someone-else@example.com", email_verified: true };
      await expect(
        sessions.completeOidcLogin({
          state: parallelSecondWrongAccount.state,
          authorization_code: "second-wrong-email-after-provider-retry",
        }),
      ).rejects.toBeInstanceOf(PersonOidcIdentityNotBoundError);
      expect(
        database
          .prepare(
            "SELECT terminal_outcome FROM authority_oidc_login_attempts WHERE login_attempt_id = ?",
          )
          .pluck()
          .get(parallelBegun.login_attempt_id),
      ).toBe("denied");
      expect(
        database
          .prepare(
            `SELECT grant_row.consumed_at IS NOT NULL
               FROM authority_oidc_login_attempts attempt
               JOIN authority_person_login_grants grant_row
                 ON grant_row.login_grant_sha256 = attempt.login_grant_sha256
              WHERE attempt.login_attempt_id = ?`,
          )
          .pluck()
          .get(parallelBegun.login_attempt_id),
      ).toBe(1);

      provider.begun(restarted);
      claims = { email: "founder@example.com", email_verified: true };
      await expect(
        sessions.completeOidcLogin({
          state: restarted.state,
          authorization_code: "correct-email-code",
        }),
      ).resolves.toMatchObject({
        membership_id: initialized.owner_membership_id,
      });
      expect(consumedGrants(database)).toBe(2);
      expect(
        database
          .prepare("SELECT count(*) FROM authority_person_session_families")
          .pluck()
          .get(),
      ).toBe(1);

      // A malformed or unverified bootstrap identity is not a wrong-account
      // retry: it remains terminal and spends this distinct invitation.
      const invalidInvitation = invite("invalid-email.invitation.json").body;
      claims = { email: "founder@example.com", email_verified: false };
      const invalid = sessions.beginOidcLogin({
        kind: "identity_bootstrap",
        login_grant: invalidInvitation.login_grant,
      });
      provider.begun(invalid);
      await expect(
        sessions.completeOidcLogin({
          state: invalid.state,
          authorization_code: "unverified-email-code",
        }),
      ).rejects.toBeInstanceOf(PersonOidcIdentityNotBoundError);
      expect(consumedGrants(database)).toBe(3);

      // A second verified wrong account is terminal, and it spends the grant.
      const cappedInvitation = invite("capped-retry.invitation.json").body;
      claims = { email: "someone-else@example.com", email_verified: true };
      const cappedFirst = sessions.beginOidcLogin({
        kind: "identity_bootstrap",
        login_grant: cappedInvitation.login_grant,
      });
      provider.begun(cappedFirst);
      await expect(
        sessions.completeOidcLogin({
          state: cappedFirst.state,
          authorization_code: "first-capped-wrong-email-code",
        }),
      ).rejects.toBeInstanceOf(PersonOidcRetryableError);
      const cappedSecond = sessions.beginOidcLogin({
        kind: "identity_bootstrap",
        login_grant: cappedInvitation.login_grant,
      });
      provider.begun(cappedSecond);
      await expect(
        sessions.completeOidcLogin({
          state: cappedSecond.state,
          authorization_code: "second-capped-wrong-email-code",
        }),
      ).rejects.toMatchObject({ code: "unauthorized" });
      expect(consumedGrants(database)).toBe(4);
      expect(
        database
          .prepare(
            "SELECT terminal_outcome FROM authority_oidc_login_attempts ORDER BY rowid DESC LIMIT 1",
          )
          .pluck()
          .get(),
      ).toBe("denied");

      // A replayed or otherwise terminally redeemed code after the first
      // mismatch spends the invitation; it cannot turn the next browser
      // return into another wrong-account retry.
      const replayedInvitation = invite("replayed-code.invitation.json").body;
      const replayedFirst = sessions.beginOidcLogin({
        kind: "identity_bootstrap",
        login_grant: replayedInvitation.login_grant,
      });
      provider.begun(replayedFirst);
      await expect(
        sessions.completeOidcLogin({
          state: replayedFirst.state,
          authorization_code: "replayed-code-first-wrong-account",
        }),
      ).rejects.toBeInstanceOf(PersonOidcRetryableError);
      const replayedRetry = sessions.beginOidcLogin({
        kind: "identity_bootstrap",
        login_grant: replayedInvitation.login_grant,
      });
      provider.begun(replayedRetry);
      provider.fail("terminal_failure");
      await expect(
        sessions.completeOidcLogin({
          state: replayedRetry.state,
          authorization_code: "replayed-provider-code",
        }),
      ).rejects.toMatchObject({ code: "unauthorized", name: "AuthorityOperationError" });
      provider.fail(undefined);
      expect(consumedGrants(database)).toBe(5);
    } finally {
      database.close();
    }
  });

  it("names an unbound account when the invitation was withdrawn mid-login or its account already signs in", async () => {
    const { initialized, pkce, invite } = founder("clean-person-unbound-invitation-test");
    const database = openAuthorityDatabase(
      join(initialized.state_directory, "authority.sqlite"),
      { fileMustExist: true },
    );
    try {
      const provider = founderOidc();
      const sessions = sessionsFor(database, pkce, { oidc_provider: provider });
      const begin = (name: string): string => {
        const begun = sessions.beginOidcLogin({
          kind: "identity_bootstrap",
          login_grant: invite(name).body.login_grant,
        });
        provider.begun(begun);
        return begun.state;
      };
      const complete = (state: string) =>
        sessions.completeOidcLogin({ state, authorization_code: "founder-code" });

      const withdrawn = begin("withdrawn.invitation.json");
      new SqlitePersonSessionRepository(database).writeAtLinearization(
        () => new Date().toISOString(),
        (transaction) =>
          transaction.invalidatePendingPersonLoginGrants(initialized.owner_membership_id),
      );
      await expect(complete(withdrawn)).rejects.toBeInstanceOf(PersonOidcIdentityNotBoundError);

      await expect(complete(begin("first.invitation.json"))).resolves.toMatchObject({
        membership_id: initialized.owner_membership_id,
      });
      await expect(complete(begin("second.invitation.json"))).rejects.toBeInstanceOf(
        PersonOidcIdentityNotBoundError,
      );
    } finally {
      database.close();
    }
  });

  it("releases retryable bootstrap redemption before consuming the invitation", async () => {
    const { initialized, pkce, invite } = founder("clean-person-bootstrap-retry-test");
    const invitation = invite("founder.invitation.json").body;
    const database = openAuthorityDatabase(
      join(initialized.state_directory, "authority.sqlite"),
      { fileMustExist: true },
    );
    try {
      let now = new Date().toISOString();
      const sessions = sessionsFor(database, pkce, {
        clock: { now: () => now },
        oidc_provider: {
          async redeemAuthorizationCode() {
            return { kind: "retryable_before_redemption" };
          },
        },
      });
      const first = sessions.beginOidcLogin({
        kind: "identity_bootstrap",
        login_grant: invitation.login_grant,
      });
      const reattached = sessions.beginOidcLogin({
        kind: "identity_bootstrap",
        login_grant: invitation.login_grant,
      });
      expect(reattached).toMatchObject({
        login_attempt_id: first.login_attempt_id,
        state: first.state,
        nonce: first.nonce,
      });

      await expect(
        sessions.completeOidcLogin({
          state: first.state,
          authorization_code: "retryable-provider-result",
        }),
      ).rejects.toBeInstanceOf(PersonOidcRetryableError);
      expect(
        database
          .prepare("SELECT consumed_at FROM authority_person_login_grants")
          .pluck()
          .get(),
      ).toBeNull();
      expect(
        database
          .prepare(
            "SELECT redemption_claim_id IS NULL AND terminal_outcome IS NULL AND wrong_account_retry_used = 0 FROM authority_oidc_login_attempts",
          )
          .pluck()
          .get(),
      ).toBe(1);
      expect(
        sessions.beginOidcLogin({
          kind: "identity_bootstrap",
          login_grant: invitation.login_grant,
        }),
      ).toMatchObject({ login_attempt_id: first.login_attempt_id });
      now = new Date(Date.parse(now) + 11 * 60 * 1000).toISOString();
      let expiredError: unknown;
      try {
        sessions.beginOidcLogin({
          kind: "identity_bootstrap",
          login_grant: invitation.login_grant,
        });
      } catch (error) {
        expiredError = error;
      }
      expect(expiredError).toMatchObject({ code: "unauthorized" });
      expect(
        database
          .prepare(
            "SELECT invalidated_at IS NOT NULL FROM authority_person_login_grants",
          )
          .pluck()
          .get(),
      ).toBe(1);
    } finally {
      database.close();
    }
  });

  it("ends an invitation, a sign-in attempt, an access credential and a session each at its own lifetime", async () => {
    const MINUTE = 60_000;
    const HOUR = 60 * MINUTE;
    const start = Math.ceil(Date.now() / 1_000) * 1_000;
    const { initialized, pkce } = founder("person-session-lifetimes-test");
    const database = openAuthorityDatabase(
      join(initialized.state_directory, "authority.sqlite"),
      { fileMustExist: true },
    );
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    try {
      const grantEnd = PERSON_LOGIN_GRANT_LIFETIME_MS;
      const attemptEnd = grantEnd + OIDC_LOGIN_ATTEMPT_LIFETIME_MS;
      // The person signs in at the identity provider five minutes before the browser comes back to ECHO.
      const signedIn = attemptEnd - 5 * MINUTE;
      const provider = syntheticOidcProvider(OIDC, () => "founder@example.com", {
        issued_at: () => (start + signedIn) / 1_000,
      });
      const sessions = sessionsFor(database, pkce, { oidc_provider: provider });
      const at = (elapsed: number) => vi.setSystemTime(start + elapsed);
      const iso = (elapsed: number) => new Date(start + elapsed).toISOString();
      const invite = () =>
        sessions.issueBootstrapLoginGrant({
          target_membership_id: initialized.owner_membership_id,
          expected_issuer: OIDC.issuer,
          expected_email: "founder@example.com",
        });
      const begin = (login_grant: string) =>
        sessions.beginOidcLogin({ kind: "identity_bootstrap", login_grant });
      const complete = (begun: ReturnType<typeof begin>) => {
        provider.begun(begun);
        return sessions.completeOidcLogin({
          state: begun.state,
          authorization_code: "founder-code",
        });
      };
      const refused = expect.objectContaining({
        name: "AuthorityOperationError",
        code: "unauthorized",
      });

      // Two invitations a millisecond apart: at the grant lifetime only the first has ended.
      const ended = invite();
      at(1);
      const live = invite();
      expect([ended.expires_at, live.expires_at]).toEqual([
        iso(grantEnd),
        iso(grantEnd + 1),
      ]);
      at(grantEnd);
      expect(() => begin(ended.login_grant)).toThrow(refused);
      expect(begin(live.login_grant).expires_at).toBe(iso(attemptEnd));

      // Two attempts a millisecond apart: at the attempt lifetime only the first has ended.
      const [first, second] = [invite(), invite()];
      const endedAttempt = begin(first.login_grant);
      at(grantEnd + 1);
      const liveAttempt = begin(second.login_grant);
      at(attemptEnd);
      await expect(complete(endedAttempt)).rejects.toEqual(refused);
      const session = await complete(liveAttempt);

      const accessEnd = attemptEnd + PERSON_ACCESS_CREDENTIAL_LIFETIME_MS;
      const hardEnd = signedIn + PERSON_SESSION_HARD_REAUTHENTICATION_MS;
      expect(session).toMatchObject({
        access_expires_at: iso(accessEnd),
        refresh_expires_at: iso(hardEnd),
        hard_reauthentication_at: iso(hardEnd),
      });
      const access = (access_token: string) =>
        sessions.authenticateAccess({ access_token });
      at(accessEnd - 1);
      expect(access(session.access_token)).toMatchObject({
        membership_id: initialized.owner_membership_id,
      });
      at(accessEnd);
      expect(() => access(session.access_token)).toThrow(refused);

      // A refresh renews access but never moves the end of the session, and the last access ends with it.
      at(hardEnd - HOUR);
      const renewed = sessions.refresh({ refresh_token: session.refresh_token });
      expect(renewed).toMatchObject({
        access_expires_at: iso(hardEnd),
        refresh_expires_at: iso(hardEnd),
        hard_reauthentication_at: iso(hardEnd),
      });
      at(hardEnd - 1);
      expect(access(renewed.access_token)).toMatchObject({
        membership_id: initialized.owner_membership_id,
      });
      at(hardEnd);
      expect(() => access(renewed.access_token)).toThrow(refused);
      expect(() =>
        sessions.refresh({ refresh_token: renewed.refresh_token }),
      ).toThrow(refused);
      // Recorded as a session that ended, never as a refresh credential used twice.
      expect(
        database
          .prepare("SELECT status, revocation_reason FROM authority_person_session_families")
          .all(),
      ).toEqual([{ status: "revoked", revocation_reason: "refresh_dependency_inactive" }]);
    } finally {
      vi.useRealTimers();
      database.close();
    }
  });

  it("refuses the access a refresh replaced, and ends the session when a refresh credential is used twice", async () => {
    const { initialized, pkce, invite } = founder("person-session-rotation-test");
    const { login_grant } = invite("founder.invitation.json").body;
    const database = openAuthorityDatabase(
      join(initialized.state_directory, "authority.sqlite"),
      { fileMustExist: true },
    );
    try {
      const provider = founderOidc();
      const sessions = sessionsFor(database, pkce, { oidc_provider: provider });
      const refused = expect.objectContaining({ code: "unauthorized" });
      const begun = sessions.beginOidcLogin({ kind: "identity_bootstrap", login_grant });
      provider.begun(begun);
      const first = await sessions.completeOidcLogin({ state: begun.state, authorization_code: "founder-code" });

      const second = sessions.refresh({ refresh_token: first.refresh_token });
      expect(() => sessions.authenticateAccess({ access_token: first.access_token })).toThrow(refused);
      expect(sessions.authenticateAccess({ access_token: second.access_token })).toMatchObject({
        membership_id: initialized.owner_membership_id,
      });

      expect(() => sessions.refresh({ refresh_token: first.refresh_token })).toThrow(refused);
      expect(
        database
          .prepare("SELECT status, revocation_reason FROM authority_person_session_families")
          .all(),
      ).toEqual([{ status: "revoked", revocation_reason: "refresh_credential_replay" }]);
      expect(() => sessions.authenticateAccess({ access_token: second.access_token })).toThrow(refused);
      expect(() => sessions.refresh({ refresh_token: second.refresh_token })).toThrow(refused);
    } finally {
      database.close();
    }
  });

  it("refuses both credentials of a removed employee", async () => {
    const { initialized, pkce, invite } = founder("person-session-removal-test");
    const { login_grant } = invite("founder.invitation.json").body;
    const database = openAuthorityDatabase(
      join(initialized.state_directory, "authority.sqlite"),
      { fileMustExist: true },
    );
    try {
      let email = "founder@example.com";
      const provider = syntheticOidcProvider(OIDC, () => email);
      const sessions = sessionsFor(database, pkce, { oidc_provider: provider });
      const employees = new PersonEmployeeLifecycleApplication(
        sessions,
        { next: (prefix) => `${prefix}_${randomUUID()}` },
        { endMembershipLinks() {} },
      );
      const signIn = (grant: string) => {
        const begun = sessions.beginOidcLogin({ kind: "identity_bootstrap", login_grant: grant });
        provider.begun(begun);
        return sessions.completeOidcLogin({ state: begun.state, authorization_code: "code" });
      };
      const owner = await signIn(login_grant);
      email = "jane@example.com";
      const jane = await signIn(
        employees.invite({ access_token: owner.access_token, name: "Jane Doe", email }).login_grant,
      );
      expect(sessions.authenticateAccess({ access_token: jane.access_token })).toMatchObject({
        membership_id: jane.membership_id,
      });

      employees.revoke({ access_token: owner.access_token, email });
      const refused = expect.objectContaining({ code: "unauthorized" });
      expect(() => sessions.authenticateAccess({ access_token: jane.access_token })).toThrow(refused);
      expect(() => sessions.refresh({ refresh_token: jane.refresh_token })).toThrow(refused);
    } finally {
      database.close();
    }
  });

  it("lets one browser return redeem an attempt at a time", async () => {
    const { initialized, pkce, invite } = founder("person-session-in-flight-test");
    const { login_grant } = invite("founder.invitation.json").body;
    const database = openAuthorityDatabase(
      join(initialized.state_directory, "authority.sqlite"),
      { fileMustExist: true },
    );
    try {
      const provider = founderOidc();
      let redeem = () => {};
      const waiting = new Promise<void>((resolve) => {
        redeem = resolve;
      });
      let redemptions = 0;
      const sessions = sessionsFor(database, pkce, {
        oidc_provider: {
          async redeemAuthorizationCode() {
            redemptions += 1;
            if (redemptions === 1) await waiting;
            return provider.redeemAuthorizationCode();
          },
        },
      });
      const begun = sessions.beginOidcLogin({ kind: "identity_bootstrap", login_grant });
      provider.begun(begun);
      const callback = { state: begun.state, authorization_code: "founder-code" };
      const first = sessions.completeOidcLogin(callback);
      expect(() =>
        sessions.beginOidcLogin({ kind: "identity_bootstrap", login_grant }),
      ).toThrow(expect.objectContaining({ code: "unauthorized" }));
      await expect(sessions.completeOidcLogin(callback)).rejects.toMatchObject({
        code: "unauthorized",
      });
      redeem();
      await expect(first).resolves.toMatchObject({
        membership_id: initialized.owner_membership_id,
      });
      expect(redemptions).toBe(1);
    } finally {
      database.close();
    }
  });

  it("caps unauthenticated OIDC begins durably and releases expired capacity", () => {
    const { initialized, pkce } = founder("clean-person-oidc-capacity-test");
    const database = openAuthorityDatabase(
      join(initialized.state_directory, "authority.sqlite"),
      { fileMustExist: true },
    );
    try {
      let now = new Date().toISOString();
      const sessions = sessionsFor(database, pkce, {
        clock: { now: () => now },
        oidc_provider: {
          async redeemAuthorizationCode() {
            return { kind: "retryable_before_redemption" };
          },
        },
      });
      for (
        let index = 0;
        index < MAXIMUM_ACTIVE_OIDC_LOGIN_ATTEMPTS;
        index += 1
      ) {
        sessions.beginOidcLogin({ kind: "existing_identity_login" });
      }
      let capacityError: unknown;
      try {
        sessions.beginOidcLogin({ kind: "existing_identity_login" });
      } catch (error) {
        capacityError = error;
      }
      expect(capacityError).toMatchObject({ code: "rate_limited" });
      expect(
        database
          .prepare("SELECT count(*) FROM authority_oidc_login_attempts")
          .pluck()
          .get(),
      ).toBe(MAXIMUM_ACTIVE_OIDC_LOGIN_ATTEMPTS);

      now = new Date(Date.parse(now) + 11 * 60 * 1000).toISOString();
      expect(
        sessions.beginOidcLogin({ kind: "existing_identity_login" }),
      ).toMatchObject({ issuer: "https://issuer.example" });
      expect(
        database
          .prepare(
            "SELECT count(*) FROM authority_oidc_login_attempts WHERE terminal_outcome IS NULL",
          )
          .pluck()
          .get(),
      ).toBe(1);
      expect(
        database
          .prepare("SELECT count(*) FROM authority_oidc_login_attempts")
          .pluck()
          .get(),
      ).toBe(MAXIMUM_ACTIVE_OIDC_LOGIN_ATTEMPTS + 1);
    } finally {
      database.close();
    }
  });

  it("runs fresh genesis through initial-owner grant, OIDC bootstrap, refresh, and logout without legacy state", async () => {
    const { initialized, credentials, pkce, invite } = founder("organization-authority-api-runtime-test");
    expect(credentials.pkce_sealing_key_reference).toContain(
      "person-session-pkce-sealing-key",
    );
    expect(() =>
      initializePersonSessionCredentials({
        state_directory: initialized.state_directory,
      }),
    ).toThrow();
    const { issued, path: invitationPath, body: invitationBody } = invite("founder.invitation.json");
    expect(issued.output_path).toBe(invitationPath);
    const apiConfig = {
      state_directory: initialized.state_directory, host: "127.0.0.1" as const, port: await availablePort(),
      authority_url: "https://authority.example", oidc: OIDC,
      client_authentication: { method: "none" as const }, pkce_sealing_key: pkce,
    };
    // A personal HTTP runtime that only lists reviews, so the change check's reviews wiring is exercised (ADR-0036).
    const REVIEW = `apr_${"a".repeat(64)}`;
    const INTERRUPTED = "run_00000000-0000-4000-8000-000000000009";
    const apiDependencies = {
      oidc_provider: founderOidc(),
      answer_composition_generation: UNUSED_ANSWER_MODEL,
      person_http_runtime_factory: () => ({ applications: [], close() {},
        reviewStatuses: async () => (person: { readonly membership_id: string }) =>
          person.membership_id === initialized.owner_membership_id ? [{ approval_id: REVIEW, status: "pending" as const }] : [] }),
    };
    let runtime = await startOrganizationAuthorityApiRuntime(apiConfig, apiDependencies);
    try {
      let origin = `http://127.0.0.1:${String(runtime.address.port)}`;
      const descriptor = await fetch(`${origin}/v1/authority-descriptor`);
      expect(descriptor.status).toBe(200);
      expect((await json(descriptor)).authority_descriptor).toMatchObject({
        authority_id: initialized.authority_id,
        organization_id: initialized.organization_id,
      });
      const unavailableBootstrap = await fetch(
        `${origin}/v2/session/oidc/begin`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            kind: "identity_bootstrap",
            login_grant: "G".repeat(43),
          }),
        },
      );
      expect(unavailableBootstrap.status).toBe(401);

      const recoveryWithoutIdentity = await fetch(
        `${origin}/v2/session/oidc/begin`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            kind: "existing_identity_login",
            loopback_handoff: {
              url: `http://127.0.0.1:39999/${"U".repeat(43)}`,
              token: "N".repeat(43),
            },
          }),
        },
      );
      expect(recoveryWithoutIdentity.status).toBe(201);
      const recoveryWithoutIdentityState = new URL(
        (await json(recoveryWithoutIdentity)).authorization_url as string,
      ).searchParams.get("state");
      expect(recoveryWithoutIdentityState).not.toBeNull();
      const identityNotBoundCallback = await fetch(
        `${origin}/v2/session/oidc/callback?state=${encodeURIComponent(recoveryWithoutIdentityState!)}&code=code-unbound&iss=https%3A%2F%2Fissuer.example`,
      );
      expect(identityNotBoundCallback.status).toBe(200);
      expect(identityNotBoundCallback.headers.get("cache-control")).toBe(
        "no-store",
      );
      const identityNotBoundPage = await identityNotBoundCallback.text();
      expect(identityNotBoundPage).toContain(
        `action="http://127.0.0.1:39999/${"U".repeat(43)}"`,
      );
      expect(identityNotBoundPage).toContain(
        'name="token" value="' + "N".repeat(43) + '"',
      );
      expect(identityNotBoundPage).toContain(
        'name="error" value="identity_not_bound"',
      );
      expect(identityNotBoundPage).not.toContain('name="session"');
      expect(identityNotBoundPage).not.toContain("access_token");
      expect(identityNotBoundPage).not.toContain("refresh_token");

      const begun = await fetch(`${origin}/v2/session/oidc/begin`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "identity_bootstrap",
          login_grant: invitationBody.login_grant,
          loopback_handoff: {
            url: `http://127.0.0.1:39999/${"P".repeat(43)}`,
            token: "T".repeat(43),
          },
        }),
      });
      expect(begun.status).toBe(201);
      const authorization = await json(begun);
      const state = new URL(
        authorization.authorization_url as string,
      ).searchParams.get("state");
      expect(state).not.toBeNull();

      const callback = await fetch(
        `${origin}/v2/session/oidc/callback?state=${encodeURIComponent(state!)}&code=code-1&iss=https%3A%2F%2Fissuer.example`,
      );
      expect(callback.status).toBe(200);
      expect(callback.headers.get("content-type")).toContain("text/html");
      expect(callback.headers.get("cache-control")).toBe("no-store");
      const callbackPage = await callback.text();
      expect(callbackPage).toContain(
        `action="http://127.0.0.1:39999/${"P".repeat(43)}"`,
      );
      expect(callbackPage).toContain(
        'name="token" value="' + "T".repeat(43) + '"',
      );
      expect(callbackPage).not.toContain("access_token");
      expect(callbackPage).not.toContain("refresh_token");
      const encoded = /name="session" value="([A-Za-z0-9_-]+)"/.exec(
        callbackPage,
      )?.[1];
      expect(encoded).toBeDefined();
      const session = JSON.parse(
        Buffer.from(encoded!, "base64url").toString("utf8"),
      ) as Record<string, unknown>;
      expect(session.membership_id).toBe(initialized.owner_membership_id);
      expect(session.display_name).toBe("Founder");

      const recoveryBegin = await fetch(`${origin}/v2/session/oidc/begin`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "existing_identity_login" }),
      });
      expect(recoveryBegin.status).toBe(201);
      const recoveryState = new URL(
        (await json(recoveryBegin)).authorization_url as string,
      ).searchParams.get("state");
      const expiredDelivery = await fetch(
        `${origin}/v2/session/oidc/callback?state=${encodeURIComponent(recoveryState!)}&code=code-2&iss=https%3A%2F%2Fissuer.example`,
      );
      expect(expiredDelivery.status).toBe(200);
      expect(expiredDelivery.headers.get("content-type")).toContain(
        "text/html",
      );
      const expiredPage = await expiredDelivery.text();
      expect(expiredPage).toContain("Sign-in expired");
      expect(expiredPage).toContain(
        "rerun the exact command that started sign-in",
      );
      expect(expiredPage).not.toContain("echo-brain person login");
      expect(expiredPage).not.toContain("access_token");
      expect(expiredPage).not.toContain("refresh_token");
      expect(expiredPage).not.toContain('name="session"');

      const tools = `${origin}/v4/person/tools`;
      const noTools = await fetch(tools, {
        headers: { authorization: `Bearer ${session.access_token as string}` },
      });
      expect(noTools.status).toBe(200);
      expect(await json(noTools)).toEqual({
        schema_version: 4,
        kind: "echo-organization-person-tools",
        organization_id: initialized.organization_id,
        membership_id: initialized.owner_membership_id,
        tools: [],
      });
      expect((await fetch(tools)).status).toBe(401);
      // The V3 tools read is retired (ADR-0048).
      expect((await fetch(`${origin}/v3/person/tools`, { headers: { authorization: `Bearer ${session.access_token as string}` } })).status).toBe(404);

      // Exercise the actual composed project application against fresh V7 storage.
      const projectHeaders = { authorization: `Bearer ${session.access_token as string}`, "content-type": "application/json" };
      const post = async (path: string, body: unknown, status = 200) => {
        const response = await fetch(origin + path, { method: "POST", headers: projectHeaders, body: JSON.stringify(body) });
        expect(response.status).toBe(status);
        return json(response);
      };
      const get = async (path: string, status = 200) => {
        const response = await fetch(origin + path, { headers: projectHeaders });
        expect(response.status).toBe(status);
        return json(response);
      };
      const create = { schema_version: 1, kind: "echo-project-create-v1", request_id: "00000000-0000-4000-8000-000000000001", name: "Runtime project" };
      const created = await post("/v1/person/projects", create, 201);
      const project_id = created.project_id as string;
      expect(await get(`/v2/person/projects/${project_id}`)).toMatchObject({ name: create.name, role: "lead", status: "active" });
      expect(await get("/v2/person/projects")).toMatchObject({ items: [{ project_id }] });
      const upload = {
        schema_version: 3, kind: "echo-person-update-submit-v3", request_id: "00000000-0000-4000-8000-000000000002",
        title: "Runtime original", text: "Ship the original immediately.\n", association_project_ids: [project_id], audience: { kind: "project", project_id },
      };
      const receipt = await post("/v3/person/updates", upload, 202);
      const context_id = receipt.context_id as string;
      expect(await get(`/v3/person/updates/${upload.request_id}`)).toMatchObject({ context_id, status: "stored" });
      const open = { schema_version: 1, ref: `note:${context_id}` };
      expect(await post("/v1/person/open", open)).toMatchObject({ text: upload.text, item: { visibility: "project", projects: [{ project_id }] }, next_cursor: null });
      // A note has no size of its own: a 300 KiB note is stored whole and read back page by page.
      const long = { ...upload, request_id: "00000000-0000-4000-8000-0000000000aa", title: "Long original", text: `${"Plan line.\n".repeat(28_000)}`, association_project_ids: [], audience: { kind: "only_me" } };
      expect(Buffer.byteLength(long.text)).toBeGreaterThan(300 * 1024);
      const longReceipt = await post("/v3/person/updates", long, 202);
      let read = ""; let cursor: string | null | undefined; let pages = 0;
      do {
        const page = await post("/v1/person/open", { schema_version: 1, ref: `note:${longReceipt.context_id as string}`, ...(cursor ? { cursor } : {}) });
        read += page.text as string; cursor = page.next_cursor as string | null; pages += 1;
      } while (cursor !== null && pages < 100);
      expect(read).toBe(long.text);
      expect(pages).toBeGreaterThan(30);
      expect(await post("/v1/person/projects/members", { project_id })).toMatchObject({ items: [{ membership_id: initialized.owner_membership_id, role: "lead" }] });
      expect(await post("/v1/person/projects/directory", { project_id, query: "Founder" })).toMatchObject({ items: [{ membership_id: initialized.owner_membership_id }] });
      expect(await post("/v1/person/directory", { query: "Founder" })).toEqual({ schema_version: 1, kind: "echo-organization-directory-v1", items: [{ membership_id: initialized.owner_membership_id, display_name: expect.any(String) }] });
      // The composed Ask source check (ADR-0047) needs no answer model: an unknown follow-up is unreadable, and with no tool
      // connected a ticket is unknown.
      expect(await post("/v1/person/ask/check", { schema_version: 1, kind: "echo-person-ask-check-request-v1", items: [
        { asked_at: "2026-10-20T09:00:00.000Z", citation: { kind: "follow_up", item_id: "itm_00000000-0000-4000-8000-000000000001" } },
        { asked_at: "2026-10-20T09:00:00.000Z", citation: { kind: "ticket", tool_id: "jira", external_scope_id: "00000000-0000-4000-8000-000000000007", ticket_id: "10012",
          permalink: "https://echo-fixture.atlassian.net/browse/ECHO-12", text_sha256: canonicalSha256("ECHO-12") } },
      ] })).toEqual({ schema_version: 1, kind: "echo-person-ask-check-v1", items: [{ state: "unreadable" }, { state: "unknown" }] });
      const inspection = openAuthorityDatabase(join(initialized.state_directory, "authority.sqlite"), { fileMustExist: true });
      try {
        // The composed change check (ADR-0036) reads the owner's project, the personal runtime's review and, from the runs store,
        // the owner's own impact checks (none yet); no follow-up yet.
        const checksRead = vi.spyOn(SqliteTriggerRunsV1.prototype, "list");
        try {
          expect((await get("/v1/person/changes")).areas).toEqual({
            projects: canonicalSha256([[project_id, create.name, "active", "lead"]]), follow_ups: canonicalSha256([]), reviews: canonicalSha256([[REVIEW, "pending"]]),
          });
          expect(checksRead.mock.calls).toEqual([[expect.objectContaining({ organization_id: initialized.organization_id, principal_id: initialized.owner_principal_id,
            membership_id: initialized.owner_membership_id })]]);
        } finally { checksRead.mockRestore(); }
        // Project activity (Ask timeline v1, C2) is composed beside it: the owner's own note is no news to the owner.
        expect(await get("/v1/person/project-activity")).toEqual({ schema_version: 1, kind: "echo-person-project-activity-v1", items: [{ project_id, latest_at: null }] });
        // An impact check runs as the Authority stops. No approval stands behind this one, so its insert guard is lifted and restored.
        const guard = inspection.prepare("SELECT sql FROM sqlite_master WHERE name='authority_trigger_run_approved_record_v1'").pluck().get() as string;
        inspection.transaction(() => {
          inspection.exec("DROP TRIGGER authority_trigger_run_approved_record_v1");
          inspection.prepare(`INSERT INTO authority_trigger_runs_v1 (run_id, trigger, event_ref, organization_id, principal_id, membership_id, record_sha256, state, attempts, created_at, updated_at)
            VALUES (?, 'approved_record', 'apr_interrupted', ?, ?, ?, ?, 'running', 0, ?, ?)`).run(INTERRUPTED, initialized.organization_id, initialized.owner_principal_id,
            initialized.owner_membership_id, canonicalSha256("record"), "2026-10-07T10:00:00.000Z", "2026-10-07T10:00:00.000Z");
          inspection.exec(guard);
        })();
      } finally { inspection.close(); }
      await runtime.close();
      runtime = await startOrganizationAuthorityApiRuntime({ ...apiConfig, port: await availablePort() }, apiDependencies);
      origin = `http://127.0.0.1:${runtime.address.port}`;
      // Nothing is left running for the next process to wait on: the interrupted check is queued again at once.
      expect(await post("/v1/person/runs", { schema_version: 1, operation: "list" })).toMatchObject({ runs: [{ run_id: INTERRUPTED, state: "pending" }] });
      expect(await post("/v1/person/projects", create, 201)).toEqual(created);
      expect(await post("/v1/person/open", open)).toMatchObject({ text: upload.text, item: { visibility: "project", projects: [{ project_id }] } });

      // The person list and open need no answer model or published generation (ADR-0024).
      expect(await post("/v1/person/list", { schema_version: 1, project_id })).toEqual({
        schema_version: 1, kind: "echo-person-list-v1", scope: { kind: "project", project_id },
        project: { project_id, name: create.name, role: "lead", status: "active" },
        items: [{ ref: `note:${context_id}`, kind: "note", title: upload.title, added_at: expect.any(String), visibility: "project", projects: [{ project_id, name: create.name }] }],
        next_cursor: null,
      });
      expect(await post("/v1/person/open", { schema_version: 1, ref: `note:${context_id}` })).toMatchObject({ kind: "echo-person-open-v1", text: upload.text, next_cursor: null });

      const searchBeforeGeneration = await fetch(
        `${origin}/v1/person/records`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${session.access_token as string}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ query: "pricing" }),
        },
      );
      expect(searchBeforeGeneration.status).toBe(503);
      const malformedSearch = await fetch(`${origin}/v1/person/records`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${session.access_token as string}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ query: "pricing", unexpected: true }),
      });
      expect(malformedSearch.status).toBe(400);
      const unauthenticatedSearch = await fetch(`${origin}/v1/person/records`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query: "pricing" }),
      });
      expect(unauthenticatedSearch.status).toBe(401);

      const refreshed = await fetch(`${origin}/v2/session/refresh`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ refresh_token: session.refresh_token }),
      });
      expect(refreshed.status).toBe(200);
      const rotated = await json(refreshed);
      expect(rotated.refresh_token).not.toBe(session.refresh_token);
      expect(rotated.display_name).toBe("Founder");

      const logout = await fetch(`${origin}/v2/session/revocations`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${rotated.access_token as string}`,
          "content-type": "application/json",
        },
        body: "{}",
      });
      expect(logout.status).toBe(204);
      expect(await get("/v2/person/projects", 401)).toEqual({ error: { code: "unauthorized", message: "request failed" } });
      const afterLogout = await fetch(`${origin}/v2/session/refresh`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ refresh_token: rotated.refresh_token }),
      });
      expect(afterLogout.status).toBe(401);
    } finally {
      await runtime.close();
    }
  });
});
