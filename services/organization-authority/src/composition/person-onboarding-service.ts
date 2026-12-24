import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { PersonSessionOidcConfiguration } from "@echo-brain/organization-authority-kernel/application/ports/person-session-dependencies";
import { PersonIdentitySessionApplication } from "../application/person-identity-sessions.js";
import { NodePersonSessionCrypto } from "../adapters/security/node-person-session-crypto.js";
import { createPrivateAuthorityCredential } from "@echo-brain/organization-authority-kernel/adapters/security/private-file-credentials";
import { SqlitePersonSessionRepository } from "../adapters/persistence/sqlite/sqlite-person-session-repository.js";
import { openAuthorityDatabase } from "@echo-brain/organization-authority-kernel/adapters/persistence/sqlite/open-authority-database";
import { SystemAuthorityClock } from "../adapters/system/system-authority-clock.js";
import { writePersonOnboardingInvitation } from "../adapters/files/private-person-onboarding-invitation.js";
import { verifyAuthorityStateLineage } from "@echo-brain/organization-authority-kernel/composition/verify-authority-state-lineage";

// This on-disk name is part of the installed-state layout and remains stable.
const PERSON_SESSION_PKCE_KEY_FILENAME = "person-session-pkce-sealing-key";

export interface InitializedPersonSessionCredentials {
  readonly schema_version: 1;
  readonly kind: "echo-clean-person-runtime-credentials-v1";
  readonly pkce_sealing_key_reference: string;
}

/** Create-once private runtime material. The secret itself is never returned. */
export function initializePersonSessionCredentials(input: {
  readonly state_directory: string;
}): InitializedPersonSessionCredentials {
  verifyAuthorityStateLineage(input.state_directory);
  const directory = join(input.state_directory, "credentials");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, PERSON_SESSION_PKCE_KEY_FILENAME);
  createPrivateAuthorityCredential(path);
  return Object.freeze({
    schema_version: 1,
    kind: "echo-clean-person-runtime-credentials-v1",
    pkce_sealing_key_reference: `file:${path}`,
  });
}

interface IssuePersonOnboardingInvitationInput {
  readonly state_directory: string;
  readonly oidc: PersonSessionOidcConfiguration;
  readonly pkce_sealing_key: Uint8Array;
  readonly membership_id: string;
  readonly expected_email: string;
  readonly authority_url: string;
  readonly output_path: string;
}

/** Issues login grants only; this stopped-state application never redeems an OIDC code. */
function stoppedStateSessions(
  database: ReturnType<typeof openAuthorityDatabase>,
  input: Pick<IssuePersonOnboardingInvitationInput, "oidc" | "pkce_sealing_key">,
): PersonIdentitySessionApplication {
  const crypto = new NodePersonSessionCrypto(input.pkce_sealing_key);
  return new PersonIdentitySessionApplication(
    new SqlitePersonSessionRepository(database),
    input.oidc,
    {
      clock: new SystemAuthorityClock(),
      random: crypto,
      hash: crypto,
      pkce_sealer: crypto,
      oidc_provider: {
        async redeemAuthorizationCode() {
          return {
            kind: "terminal_failure",
            diagnostic_stage: "configuration",
          };
        },
      },
    },
  );
}

/**
 * A stopped-state, organization-owner invitation operation. It has no administrator
 * bearer token and keeps the one-time grant out of stdout and command flags.
 */
export function issuePersonOnboardingInvitation(
  input: IssuePersonOnboardingInvitationInput,
): {
  readonly output_path: string;
  readonly expires_at: string;
} {
  verifyAuthorityStateLineage(input.state_directory);
  const database = openAuthorityDatabase(
    join(input.state_directory, "authority.sqlite"),
    { fileMustExist: true },
  );
  try {
    const sessions = stoppedStateSessions(database, input);
    const { expires_at } = writePersonOnboardingInvitation({
      output_path: input.output_path,
      authority_url: input.authority_url,
      expected_email: input.expected_email,
      issue_login_grant: () =>
        sessions.issueBootstrapLoginGrant({
          target_membership_id: input.membership_id,
          expected_issuer: input.oidc.issuer,
          expected_email: input.expected_email,
        }),
    });
    return Object.freeze({ output_path: input.output_path, expires_at });
  } finally {
    database.close();
  }
}
