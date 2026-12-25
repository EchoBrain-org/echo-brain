import {
  personToolProjectPathsV1, validatePersonToolChoicesPageV1, validatePersonToolChoicesRequestV1, validatePersonToolProjectMappingV1,
  validatePersonToolProjectReadV1, validatePersonToolProjectSetV1, type PersonToolChoicesPageV1, type PersonToolProjectMappingV1,
} from '@echo-brain/organization-api';
import type { ProviderHttpApplicationV1, ProviderHttpRequestV1 } from '@echo-brain/organization-authority-kernel/application/ports/provider-http-application-v1';
import { AuthorityOperationError } from '@echo-brain/organization-authority-kernel/domain/errors';
import { createPersonConnectionHttpApplicationV1, personConnectionJsonV1, personConnectionTokenV1, type PersonConnectionHttpPortV1 } from './person-connection-http-application-v1.js';

type Command = { readonly access_token: string; readonly signal?: AbortSignal };
interface PersonToolHttpPortV1 extends PersonConnectionHttpPortV1 {
  projectRead(input: Command & { readonly request: unknown }): PersonToolProjectMappingV1;
  projectSet(input: Command & { readonly request: unknown }): Promise<PersonToolProjectMappingV1>;
  /** Absent where leads name a container by its key. */
  projectChoices?(input: Command & { readonly cursor?: string }): Promise<PersonToolChoicesPageV1>;
}

export function createPersonToolHttpApplicationV1(connection: PersonToolHttpPortV1, provider: Readonly<{ id: string; display_name: string }>): ProviderHttpApplicationV1 {
  const shared = createPersonConnectionHttpApplicationV1(connection, provider);
  const { id, display_name: displayName } = provider, paths = personToolProjectPathsV1(id);
  const route = (verb: keyof typeof paths) => Object.freeze({ route_id: `${id}-project-${verb}`, method: 'POST' as const, path: paths[verb] });
  return Object.freeze({
    routes: Object.freeze([...shared.routes, route('read'), route('set'), ...(connection.projectChoices === undefined ? [] : [route('choices')])]),
    async accept(request: ProviderHttpRequestV1) {
      const input = { access_token: personConnectionTokenV1(request), ...(request.signal === undefined ? {} : { signal: request.signal }) };
      const parsed = <T>(validate: (value: unknown) => T): T => {
        try { return validate(personConnectionJsonV1(request, displayName)); }
        catch { throw new AuthorityOperationError('invalid_request', `${displayName} project request is invalid`); }
      };
      const mapping = (project_id: string, value: PersonToolProjectMappingV1) => {
        const body = validatePersonToolProjectMappingV1(value);
        if (body.project_id !== project_id) throw new AuthorityOperationError('invalid_output', `${displayName} project response is invalid`);
        return Object.freeze({ status: 200 as const, body });
      };
      switch (request.route_id) {
        case route('read').route_id: {
          const read = parsed(validatePersonToolProjectReadV1);
          return mapping(read.project_id, connection.projectRead({ ...input, request: read }));
        }
        case route('set').route_id: {
          const set = parsed(validatePersonToolProjectSetV1);
          return mapping(set.project_id, await connection.projectSet({ ...input, request: set }));
        }
        case route('choices').route_id: {
          if (connection.projectChoices === undefined) return shared.accept(request);
          const { cursor } = parsed(validatePersonToolChoicesRequestV1);
          return Object.freeze({ status: 200 as const, body: validatePersonToolChoicesPageV1(await connection.projectChoices({ ...input, ...(cursor === undefined ? {} : { cursor }) })) });
        }
        default: return shared.accept(request);
      }
    },
  });
}
