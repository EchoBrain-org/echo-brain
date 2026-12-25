import type { Buffer } from 'node:buffer';
import type { Sha256Digest } from "@echo-brain/federation-protocol";
import type { OrganizationAuthorityDescriptorV1 } from "@echo-brain/organization-protocol";

export interface OrganizationAuthoritySigner {
  inspect(): OrganizationAuthorityDescriptorV1;
  sign(message: Buffer, expectedKeyId: Sha256Digest): Buffer;
}
