import { validateProjectIdV1 } from './project-context-v1.js';
import { asEnumerableRecord, assertExactKeys, assertToolId, assertUnique, boundedList, fail } from './validation.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const CONTAINER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;
const CURSOR = /^[A-Za-z0-9_-]{1,4096}$/;

interface PersonToolProjectReadV1 { readonly schema_version: 1; readonly project_id: string }
interface PersonToolProjectSetV1 extends PersonToolProjectReadV1 {
  readonly request_id: string;
  readonly expected_revision: string | null;
  /** Container ids, or keys where the provider takes them. null removes the mapping. */
  readonly containers: readonly string[] | null;
}
/** Members read this without seeing the container in the tool, so `key` is null unless leads name containers by it. */
export interface PersonToolMappedContainerV1 { readonly id: string; readonly key: string | null }
export interface PersonToolProjectMappingV1 extends PersonToolProjectReadV1 {
  readonly revision: string | null;
  readonly mapping: Readonly<{ scope_id: string; containers: readonly PersonToolMappedContainerV1[] }> | null;
}
interface PersonToolChoicesRequestV1 { readonly schema_version: 1; readonly cursor?: string }
interface PersonToolChoiceV1 { readonly id: string; readonly key: string; readonly name: string }
export interface PersonToolChoicesPageV1 { readonly schema_version: 1; readonly items: readonly PersonToolChoiceV1[]; readonly next_cursor: string | null }

function matching(value: unknown, pattern: RegExp, label: string): string {
  if (typeof value !== 'string' || !pattern.test(value)) fail(`${label} is invalid`);
  return value;
}
function shownText(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0 || value !== value.normalize('NFC') || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)) fail(`${label} is invalid`);
  return value;
}
function base(record: Record<string, unknown>): PersonToolProjectReadV1 {
  if (record.schema_version !== 1) fail('Tool project version is unsupported');
  return { schema_version: 1, project_id: validateProjectIdV1(record.project_id) };
}
function containers<T extends string | PersonToolMappedContainerV1>(value: unknown, item: (entry: unknown) => T): readonly T[] {
  const items = boundedList(value, 'Tool containers', Number.POSITIVE_INFINITY, 1).map(item);
  assertUnique(items.map(entry => typeof entry === 'string' ? entry : entry.id), 'Tool containers');
  return Object.freeze(items);
}
export function validatePersonToolProjectReadV1(value: unknown): PersonToolProjectReadV1 {
  const record = asEnumerableRecord(value, 'Tool project');
  assertExactKeys(record, ['schema_version', 'project_id'], 'Tool project');
  return Object.freeze(base(record));
}
export function validatePersonToolProjectSetV1(value: unknown): PersonToolProjectSetV1 {
  const record = asEnumerableRecord(value, 'Tool project setting');
  assertExactKeys(record, ['schema_version', 'project_id', 'request_id', 'expected_revision', 'containers'], 'Tool project setting');
  return Object.freeze({ ...base(record), request_id: matching(record.request_id, UUID, 'Tool project request'),
    expected_revision: record.expected_revision === null ? null : matching(record.expected_revision, UUID, 'Tool project revision'),
    containers: record.containers === null ? null : containers(record.containers, entry => matching(entry, CONTAINER, 'Tool container')) });
}
export function validatePersonToolProjectMappingV1(value: unknown): PersonToolProjectMappingV1 {
  const record = asEnumerableRecord(value, 'Tool project mapping');
  assertExactKeys(record, ['schema_version', 'project_id', 'revision', 'mapping'], 'Tool project mapping');
  const revision = record.revision === null ? null : matching(record.revision, UUID, 'Tool project revision');
  let mapping: PersonToolProjectMappingV1['mapping'] = null;
  if (record.mapping !== null) {
    if (revision === null) fail('Tool project mapping has no revision');
    const selected = asEnumerableRecord(record.mapping, 'Tool project containers');
    assertExactKeys(selected, ['scope_id', 'containers'], 'Tool project containers');
    mapping = Object.freeze({ scope_id: matching(selected.scope_id, CONTAINER, 'Tool scope'), containers: containers(selected.containers, entry => {
      const container = asEnumerableRecord(entry, 'Tool container');
      assertExactKeys(container, ['id', 'key'], 'Tool container');
      return Object.freeze({ id: matching(container.id, CONTAINER, 'Tool container'), key: container.key === null ? null : shownText(container.key, 'Tool container key') });
    }) });
  }
  return Object.freeze({ ...base(record), revision, mapping });
}
export function validatePersonToolChoicesRequestV1(value: unknown): PersonToolChoicesRequestV1 {
  const record = asEnumerableRecord(value, 'Tool choices request');
  assertExactKeys(record, ['schema_version', ...(Object.hasOwn(record, 'cursor') ? ['cursor'] : [])], 'Tool choices request');
  if (record.schema_version !== 1) fail('Tool choices request version is unsupported');
  return Object.freeze({ schema_version: 1, ...(record.cursor === undefined ? {} : { cursor: matching(record.cursor, CURSOR, 'Tool choices cursor') }) });
}
export function validatePersonToolChoicesPageV1(value: unknown): PersonToolChoicesPageV1 {
  const record = asEnumerableRecord(value, 'Tool choices page');
  assertExactKeys(record, ['schema_version', 'items', 'next_cursor'], 'Tool choices page');
  if (record.schema_version !== 1) fail('Tool choices page version is unsupported');
  const items = Object.freeze(boundedList(record.items, 'Tool choices', Number.POSITIVE_INFINITY).map(item => {
    const choice = asEnumerableRecord(item, 'Tool choice');
    assertExactKeys(choice, ['id', 'key', 'name'], 'Tool choice');
    return Object.freeze({ id: matching(choice.id, CONTAINER, 'Tool choice'), key: shownText(choice.key, 'Tool choice key'), name: shownText(choice.name, 'Tool choice name') });
  }));
  assertUnique(items.map(item => item.id), 'Tool choices');
  return Object.freeze({ schema_version: 1, items, next_cursor: record.next_cursor === null ? null : matching(record.next_cursor, CURSOR, 'Tool choices cursor') });
}

/** Provider selection supplies the tool id; a model or container cannot supply a route. */
export function personToolProjectPathsV1(tool_id: string) {
  assertToolId(tool_id);
  const prefix = `/v1/person/tools/${tool_id}/project`;
  return Object.freeze({ read: `${prefix}/read`, set: `${prefix}/set`, choices: `${prefix}/choices` });
}
