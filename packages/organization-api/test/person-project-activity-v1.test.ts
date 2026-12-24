import { describe, expect, it } from 'vitest';
import {
  PERSON_PROJECT_ACTIVITY_KIND_V1,
  PERSON_PROJECT_ACTIVITY_PATH_V1,
  validatePersonProjectActivityV1,
} from '../src/index.js';

const refused = (call: () => unknown, label: string) => {
  expect(call, label).toThrow(expect.objectContaining({ name: 'OrganizationApiValidationError' }));
};
const project = (index: number) => `prj_00000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`;
const items = [
  { project_id: project(1), latest_at: '2026-10-25T09:30:00.000Z' },
  { project_id: project(2), latest_at: null },
];
const activity = (fields: Record<string, unknown> = {}) => ({ schema_version: 1, kind: PERSON_PROJECT_ACTIVITY_KIND_V1, items, ...fields });

describe('Person project activity (Ask timeline v1, C2)', () => {
  it('names its route and kind', () => {
    expect(PERSON_PROJECT_ACTIVITY_PATH_V1).toBe('/v1/person/project-activity');
    expect(PERSON_PROJECT_ACTIVITY_KIND_V1).toBe('echo-person-project-activity-v1');
  });

  it('accepts exactly its keys and returns a frozen copy', () => {
    const validated = validatePersonProjectActivityV1(activity());
    expect(validated).toEqual(activity());
    expect(Object.isFrozen(validated)).toBe(true);
    expect(Object.isFrozen(validated.items)).toBe(true);
    expect(validated.items.every(item => Object.isFrozen(item))).toBe(true);
    // No project at all, and every active project however many.
    expect(validatePersonProjectActivityV1(activity({ items: [] })).items).toEqual([]);
    const many = Array.from({ length: 600 }, (_, index) => ({ project_id: project(index + 1), latest_at: null }));
    expect(validatePersonProjectActivityV1(activity({ items: many })).items).toHaveLength(600);
  });

  it.each([
    ['no body', null],
    ['another schema version', activity({ schema_version: 2 })],
    ['another kind', activity({ kind: 'echo-person-changes-v1' })],
    ['an extra key', activity({ check_again_after_seconds: 60 })],
    ['items that are not a list', activity({ items: { [project(1)]: null } })],
    ['a project twice', activity({ items: [items[0], { ...items[0], latest_at: null }] })],
    ['an item with an extra key', activity({ items: [{ ...items[0], name: 'Pilot' }] })],
    ['an item that is null', activity({ items: [null] })],
    ['a project id that is not a project id', activity({ items: [{ project_id: 'prj_pilot', latest_at: null }] })],
    ['a time without milliseconds', activity({ items: [{ project_id: project(1), latest_at: '2026-10-25T09:30:00Z' }] })],
  ])('refuses project activity with %s', (label, value) => {
    refused(() => validatePersonProjectActivityV1(value), label);
  });
});
