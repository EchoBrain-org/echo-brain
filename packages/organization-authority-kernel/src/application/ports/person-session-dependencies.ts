import type { Sha256Digest } from "@echo-brain/federation-protocol";
import type { AuthorityClock } from "./authority-clock.js";

export type PersonSessionRandomPurpose =
  | "login_grant"
  | "login_attempt_id"
  | "oidc_redemption_claim_id"
  | "oidc_state"
  | "oidc_nonce"
  | "pkce_verifier"
  | "identity_binding_id"
  | "session_family_id"
  | "access_credential_id"
  | "access_token"
  | "refresh_credential_id"
  | "refresh_token";

export interface PersonSessionHashPort {
  sha256(value: Uint8Array): Uint8Array;
}

export interface PersonSessionRandomSource {
  bytes(purpose: PersonSessionRandomPurpose, length: number): Uint8Array;
}

export interface PersonSessionPkceSeal {
  key_id: string;
  sealed_bytes: Uint8Array;
}

export interface PersonSessionPkceSealer {
  seal(input: {
    plaintext: Uint8Array;
    authenticated_data: Uint8Array;
  }): PersonSessionPkceSeal;
  unseal(input: {
    key_id: string;
    sealed_bytes: Uint8Array;
    authenticated_data: Uint8Array;
  }): Uint8Array;
}

export type OidcTenantConstraint =
  | { kind: "issuer" }
  | { kind: "claim"; claim_name: string; claim_value: string };

export interface PersonSessionOidcConfiguration {
  issuer: string;
  client_id: string;
  redirect_uri: string;
  tenant: OidcTenantConstraint;
  id_token_algorithms: readonly string[];
}

export interface FrozenPersonSessionOidcConfiguration extends PersonSessionOidcConfiguration {
  tenant_constraint_sha256: Sha256Digest;
  oidc_configuration_sha256: Sha256Digest;
}

export interface VerifiedOidcIdentityToken {
  issuer: string;
  subject: string;
  audience: string | readonly string[];
  authorized_party?: unknown;
  nonce: string;
  /** Raw OIDC `iat` NumericDate, in seconds. */
  issued_at: number;
  claims: Readonly<Record<string, unknown>>;
}

export type OidcAuthorizationCodeResult =
  | { kind: "verified"; token: VerifiedOidcIdentityToken }
  | { kind: "retryable_before_redemption" }
  | { kind: "terminal_failure" };

export interface PersonSessionOidcProvider {
  /**
   * Return `retryable_before_redemption` only when the code was certainly not redeemed: it is single use.
   * Upstream tokens and the ID-token bytes must stay inside this call.
   */
  redeemAuthorizationCode(input: {
    configuration: FrozenPersonSessionOidcConfiguration;
    authorization_code: string;
    pkce_verifier: string;
  }): Promise<OidcAuthorizationCodeResult>;
}

export interface PersonSessionDependencies {
  clock: AuthorityClock;
  random: PersonSessionRandomSource;
  hash: PersonSessionHashPort;
  pkce_sealer: PersonSessionPkceSealer;
  oidc_provider: PersonSessionOidcProvider;
}
