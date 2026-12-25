import {
  personToolProjectPathsV1, validatePersonToolChoicesPageV1, validatePersonToolChoicesRequestV1, validatePersonToolProjectMappingV1,
  validatePersonToolProjectReadV1, validatePersonToolProjectSetV1,
} from './person-tool-projects-v1.js';
import { PERSON_TOOL_COLLECTION_RESPONSE_MAX_BYTES_V1, type PersonToolVerbContextV1, type PersonToolVerbV1 } from './person-tool-client.js';

/** `picks`: the tool lists the containers a lead can choose. Where it does not, a lead names one by its key. */
export function createPersonToolProjectVerbV1(tool_id: string, display_name: string, picks: boolean): PersonToolVerbV1 {
  const paths = personToolProjectPathsV1(tool_id);
  const send = <T>(context: PersonToolVerbContextV1, path: string, body: unknown, validate_request: (value: unknown) => unknown, validate_response: (value: unknown) => T): Promise<T> =>
    context.host.withToolSession(session => session.transport.json({ path, body: validate_request(body), validate_request, validate_response,
      maximum_response_bytes: PERSON_TOOL_COLLECTION_RESPONSE_MAX_BYTES_V1, timeout_ms: 75_000 }));
  return {
    description: `Reads or changes what an ECHO project reads from ${display_name}${picks ? '; --choices lists what you can choose' : ''}. Leads set --containers (${picks ? 'comma-separated ids' : 'a project key'}) or --clear with --mapping-revision (none for a new setting) and --mapping-request.`,
    options: { 'echo-project': { type: 'string' }, 'containers': { type: 'string' }, 'clear': { type: 'boolean' }, 'mapping-revision': { type: 'string' }, 'mapping-request': { type: 'string' },
      ...(picks ? { 'choices': { type: 'boolean' }, 'choices-cursor': { type: 'string' } } as const : {}) },
    run: async context => {
      const { 'echo-project': project_id, containers, clear, 'mapping-revision': revision, 'mapping-request': request_id, choices, 'choices-cursor': cursor } = context.values;
      const write = containers !== undefined || clear === true;
      if (choices === true) {
        if (project_id !== undefined || write || revision !== undefined || request_id !== undefined) throw new Error('--choices cannot be combined with a mapping option');
        context.print({ ok: true, result: await send(context, paths.choices, { schema_version: 1, ...(cursor === undefined ? {} : { cursor }) }, validatePersonToolChoicesRequestV1, validatePersonToolChoicesPageV1) });
        return;
      }
      if (typeof project_id !== 'string') throw new Error('--echo-project is required');
      if (containers !== undefined && clear === true) throw new Error('Choose --containers or --clear');
      if (!write && (revision !== undefined || request_id !== undefined)) throw new Error('A mapping change is required');
      if (write && (revision === undefined || request_id === undefined)) throw new Error('--mapping-revision and --mapping-request are required');
      const mapping = (value: unknown) => {
        const result = validatePersonToolProjectMappingV1(value);
        if (result.project_id !== project_id) throw new Error(`${display_name} project response did not match the requested project`);
        return result;
      };
      const target = { schema_version: 1, project_id };
      context.print({ ok: true, result: write
        ? await send(context, paths.set, { ...target, request_id, expected_revision: revision === 'none' ? null : revision,
          containers: clear === true ? null : String(containers).split(',').map(value => value.trim()).filter(Boolean) }, validatePersonToolProjectSetV1, mapping)
        : await send(context, paths.read, target, validatePersonToolProjectReadV1, mapping) });
    },
  };
}
