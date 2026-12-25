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
  ): StoredOidcLoginAttempt | undefined;
  /** Opens the attempt to one more redemption. `wrong_account` also spends its one wrong-account retry. */
  releaseOidcLoginAttemptClaim(
    stateSha256: Sha256Digest,
    redemptionClaimId: string,
    reason: "provider_retry" | "wrong_account",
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
