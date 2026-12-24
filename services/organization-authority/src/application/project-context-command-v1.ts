import { canonicalSha256, type Sha256Digest } from '@echo-brain/federation-protocol';
import type { AuthorityPersonMembershipBinding } from '@echo-brain/organization-authority-kernel/application/ports/authority-repository';
import type { ProjectMutationV1 } from './ports/project-context-v1.js';

interface ProjectCommandIdentityV1 {
  readonly organization_id: string;
  readonly membership_id: string;
  readonly request_id: string;
  readonly command_sha256: Sha256Digest;
}

/**
 * The key leaves the operation out: a request ID reused on another operation must conflict, not create a second write.
 * The digest is stored with each receipt, so its shape is frozen. It holds no credential or authorization state.
 */
export function projectCommandIdentityV1(
  actor: AuthorityPersonMembershipBinding,
  mutation: ProjectMutationV1,
): ProjectCommandIdentityV1 {
  const binding = {
    organization_id: actor.organization_id,
    principal_id: actor.principal_id,
    membership_id: actor.membership_id,
  };
  return {
    organization_id: actor.organization_id,
    membership_id: actor.membership_id,
    request_id: mutation.request.request_id,
    command_sha256: canonicalSha256({
      schema_version: 1,
      kind: 'echo-project-command-identity-v1',
      actor: binding,
      operation: mutation.operation,
      request: mutation.request,
    }),
  };
}
