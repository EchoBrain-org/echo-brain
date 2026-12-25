import { asEnumerableRecord as object, assertExactKeys, assertTimestamp, fail } from './validation.js';
import { responseBound } from './person-update-validation.js';
import { type ProjectIdV1, type ProjectRoleV1, validateProjectIdV1, validateProjectNameV1, validateProjectRoleV1 } from './project-context-v1.js';

export const PERSON_PROJECTS_PATH_V2 = '/v2/person/projects';

export type ProjectStatusV2 = 'active' | 'archived';
export interface ProjectSummaryV2 {
  readonly schema_version: 2;
  readonly kind: 'echo-project-summary-v2';
  readonly project_id: ProjectIdV1;
  readonly name: string;
  readonly created_at: string;
  readonly role: ProjectRoleV1;
  readonly status: ProjectStatusV2;
}
export interface ProjectListV2 {
  readonly schema_version: 2;
  readonly kind: 'echo-project-list-v2';
  readonly items: readonly ProjectSummaryV2[];
}
/** V2 lists one lifecycle state at a time; omitted status is the active list. */
export interface ProjectListRequestV2 {
  readonly status?: ProjectStatusV2;
}

function status(value: unknown): asserts value is ProjectStatusV2 { if (value !== 'active' && value !== 'archived') fail('Project status is invalid'); }
export function validateProjectListRequestV2(value: unknown): ProjectListRequestV2 {
  const record = object(value, 'Project list request');
  assertExactKeys(record, Object.hasOwn(record, 'status') ? ['status'] : [], 'Project list request');
  if (Object.hasOwn(record, 'status')) status(record.status);
  return { status: (record.status as ProjectStatusV2 | undefined) ?? 'active' };
}
export function validateProjectSummaryV2(value: unknown): ProjectSummaryV2 {
  const record = object(value, 'Project summary');
  assertExactKeys(record, ['schema_version', 'kind', 'project_id', 'name', 'created_at', 'role', 'status'], 'Project summary');
  if (record.schema_version !== 2 || record.kind !== 'echo-project-summary-v2') fail('Project summary version or kind is unsupported');
  const project_id = validateProjectIdV1(record.project_id, 'Project summary project_id'); const name = validateProjectNameV1(record.name); assertTimestamp(record.created_at, 'Project summary created_at'); const role = validateProjectRoleV1(record.role); status(record.status);
  return { schema_version: 2, kind: 'echo-project-summary-v2', project_id, name, created_at: record.created_at as string, role, status: record.status };
}
export function validateProjectListV2(value: unknown): ProjectListV2 {
  const record = object(value, 'Project list');
  assertExactKeys(record, ['schema_version', 'kind', 'items'], 'Project list');
  if (record.schema_version !== 2 || record.kind !== 'echo-project-list-v2' || !Array.isArray(record.items)) fail('Project list is invalid');
  const items = record.items.map(validateProjectSummaryV2);
  if (new Set(items.map(item => item.project_id)).size !== items.length) fail('Project list contains duplicates');
  const response = { schema_version: 2 as const, kind: 'echo-project-list-v2' as const, items };
  responseBound(response, 'Project list'); return response;
}
