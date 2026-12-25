import type { Sha256Digest } from "@echo-brain/federation-protocol";
import type {
  NewOidcIdentityBinding,
  NewOidcLoginAttempt,
  NewPersonLoginGrant,
  NewPersonSessionCredential,
  NewPersonSessionFamily,
  OidcLoginAttemptCompletion,
  StoredAuthorityMembership,
  StoredAuthorityMetadata,
  StoredOidcIdentityBinding,
  StoredOidcLoginAttempt,
  StoredPersonLoginGrant,
  StoredPersonSessionCredential,
  StoredPersonSessionFamily,
} from "@echo-brain/organization-authority-kernel/application/ports/authority-repository";
import type { PersonMembershipWriteTransaction } from "./person-membership-write.js";

/**
 * Stored shape: the frozen schema has no retry column, so the first UUID nibble of a claim id marks it `0` ordinary,
 * `1` claimed retry or `2` pending reservation. The id must still satisfy the schema's `olc_<uuid-v4>` CHECK.
 */
const OIDC_REDEMPTION_CLAIM_ID_PATTERN =
  /^olc_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type OidcRedemptionClaimNamespace = "ordinary" | "retry" | "reservation";

function claimNamespaceNibble(namespace: OidcRedemptionClaimNamespace): string {
  return namespace === "ordinary" ? "0" : namespace === "retry" ? "1" : "2";
}

export function namespaceOidcRedemptionClaimId(
  redemptionClaimId: string,
  namespace: OidcRedemptionClaimNamespace,
): string {
  if (!OIDC_REDEMPTION_CLAIM_ID_PATTERN.test(redemptionClaimId)) {
    throw new Error("OIDC redemption claim id is invalid");
  }
  return `${redemptionClaimId.slice(0, 4)}${claimNamespaceNibble(namespace)}${redemptionClaimId.slice(5)}`;
}

export function isOidcRedemptionClaimInNamespace(
  redemptionClaimId: string,
  namespace: OidcRedemptionClaimNamespace,
): boolean {
  return (
    OIDC_REDEMPTION_CLAIM_ID_PATTERN.test(redemptionClaimId) &&
    redemptionClaimId[4] === claimNamespaceNibble(namespace)
  );
}

export interface ClaimedOidcLoginAttempt {
  attempt: StoredOidcLoginAttempt;
  bootstrap_email_mismatch_retry_reserved: boolean;
}

export interface PersonSessionReadTransaction {
  metadata(): StoredAuthorityMetadata;
  membership(membershipId: string): StoredAuthorityMembership | undefined;
  activeOidcIdentityBinding(
    issuer: string,
    subject: string,
  ): StoredOidcIdentityBinding | undefined;
  oidcIdentityBindingById(
    identityBindingId: string,
  ): StoredOidcIdentityBinding | undefined;
  oidcLoginAttempt(
    stateSha256: Sha256Digest,
  ): StoredOidcLoginAttempt | undefined;
  oidcLoginAttemptForLoginGrant(
    loginGrantSha256: Sha256Digest,
  ): StoredOidcLoginAttempt | undefined;
  hasOidcLoginAttemptCapacity(limit: number): boolean;
  personLoginGrant(
    loginGrantSha256: Sha256Digest,
  ): StoredPersonLoginGrant | undefined;
  personSessionFamily(
    sessionFamilyId: string,
  ): StoredPersonSessionFamily | undefined;
  personSessionCredential(
    tokenSha256: Sha256Digest,
  ): StoredPersonSessionCredential | undefined;
  personSessionCredentialsForFamily(
    sessionFamilyId: string,
  ): StoredPersonSessionCredential[];
}

export interface PersonSessionWriteTransaction extends PersonSessionReadTransaction {
  insertOidcIdentityBinding(
    binding: NewOidcIdentityBinding,
  ): StoredOidcIdentityBinding;
  insertOidcLoginAttempt(attempt: NewOidcLoginAttempt): StoredOidcLoginAttempt;
  claimOidcLoginAttempt(
    stateSha256: Sha256Digest,
    redemptionClaimId: string,
  ): ClaimedOidcLoginAttempt | undefined;
  releaseOidcLoginAttemptClaim(
    stateSha256: Sha256Digest,
    redemptionClaimId: string,
    preserveBootstrapEmailMismatchRetryReservation: boolean,
  ): boolean;
  /** Allows the one wrong-account retry: the repository tags the next claim as that retry. */
  reserveOidcLoginAttemptBootstrapEmailMismatchRetry(
    stateSha256: Sha256Digest,
    redemptionClaimId: string,
  ): boolean;
  completeOidcLoginAttempt(
    stateSha256: Sha256Digest,
    redemptionClaimId: string,
    completion: OidcLoginAttemptCompletion,
  ): StoredOidcLoginAttempt | undefined;
  expireOidcLoginAttempts(limit: number): number;
  invalidatePersonLoginGrant(
    loginGrantSha256: Sha256Digest,
  ): StoredPersonLoginGrant | undefined;
  insertPersonLoginGrant(grant: NewPersonLoginGrant): StoredPersonLoginGrant;
  consumePersonLoginGrant(
    loginGrantSha256: Sha256Digest,
  ): StoredPersonLoginGrant | undefined;
  insertPersonSessionFamily(
    family: NewPersonSessionFamily,
  ): StoredPersonSessionFamily;
  insertPersonSessionCredential(
    credential: NewPersonSessionCredential,
  ): StoredPersonSessionCredential;
  consumePersonSessionRefreshCredential(
    tokenSha256: Sha256Digest,
  ): StoredPersonSessionCredential | undefined;
  revokePersonSessionCredential(
    tokenSha256: Sha256Digest,
    reason: string,
  ): boolean;
  revokePersonSessionFamily(sessionFamilyId: string, reason: string): boolean;
}

export interface PersonSessionRepository {
  read<T>(operation: (transaction: PersonSessionReadTransaction) => T): T;
  writeAtLinearization<T>(
    observe: () => string,
    operation: (
      transaction: PersonSessionWriteTransaction & PersonMembershipWriteTransaction,
      observedAt: string,
    ) => T,
  ): T;
}
