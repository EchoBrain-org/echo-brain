import type { OrganizationPersonToolV4 } from '@echo-brain/organization-api';
import type { PersonAccessAuthorization } from "../application/ports/person-access-authorization.js";
import type { ProviderHttpApplicationV1 } from "../application/ports/provider-http-application-v1.js";

export interface PersonExternalIdentityRuntimeInputV1 {
  readonly state_directory: string;
  readonly authority_id: string;
  readonly organization_id: string;
  readonly state_lineage_id: string;
  readonly authentication: {
    authenticateAccess(input: {
      readonly access_token: string;
    }): PersonAccessAuthorization;
  };
  readonly membership_type: (input: {
    readonly principal_id: string;
    readonly membership_id: string;
  }) => "employee" | "owner";
  /** A failed read throws: it must never count as an inactive membership. */
  readonly membership_active: (input: {
    readonly principal_id: string;
    readonly membership_id: string;
  }) => boolean;
}

export interface OpenedPersonExternalIdentityRuntimeV1 {
  readonly application: ProviderHttpApplicationV1;
  tools(accessToken: string): Promise<readonly OrganizationPersonToolV4[]>;
  /** The Authority calls this with no Person session. Repeating it must change nothing. */
  endMembershipLinks(input: {
    readonly principal_id: string;
    readonly membership_id: string;
    readonly now: string;
  }): void;
  close(): void;
}

export interface PersonExternalIdentityRuntimeBundleV1 {
  open(
    input: PersonExternalIdentityRuntimeInputV1,
  ): OpenedPersonExternalIdentityRuntimeV1;
}
