import { asEnumerableRecord, assertDigest, assertExactKeys, fail } from './validation.js';

/** One fingerprint per area, each a digest of rows that person may read, so it moves only with activity they can see. */
export const PERSON_CHANGES_ROUTE_V1 = '/v1/person/changes';
export const PERSON_CHANGES_KIND_V1 = 'echo-person-changes-v1';

/** `reviews` also covers the state of each of the caller's own impact checks. */
export const PERSON_CHANGES_AREAS_V1 = ['projects', 'follow_ups', 'reviews'] as const;
export type PersonChangesAreaV1 = (typeof PERSON_CHANGES_AREAS_V1)[number];

export const PERSON_CHANGES_CHECK_SECONDS_V1 = Object.freeze({ min: 15, default: 60, max: 3600 });

export interface PersonChangesV1 {
  readonly kind: typeof PERSON_CHANGES_KIND_V1;
  readonly areas: Readonly<Record<PersonChangesAreaV1, string>>;
  readonly check_again_after_seconds: number;
}

export function validatePersonChangesV1(value: unknown): PersonChangesV1 {
  const record = asEnumerableRecord(value, 'Person changes');
  assertExactKeys(record, ['kind', 'areas', 'check_again_after_seconds'], 'Person changes');
  if (record.kind !== PERSON_CHANGES_KIND_V1) fail('Person changes kind is invalid');
  const areas = asEnumerableRecord(record.areas, 'Person changes areas');
  assertExactKeys(areas, PERSON_CHANGES_AREAS_V1, 'Person changes areas');
  for (const area of PERSON_CHANGES_AREAS_V1) assertDigest(areas[area], `Person changes ${area}`);
  const seconds = record.check_again_after_seconds;
  if (typeof seconds !== 'number' || !Number.isSafeInteger(seconds) ||
      seconds < PERSON_CHANGES_CHECK_SECONDS_V1.min || seconds > PERSON_CHANGES_CHECK_SECONDS_V1.max) {
    fail('Person changes check_again_after_seconds is invalid');
  }
  return Object.freeze({
    kind: PERSON_CHANGES_KIND_V1,
    areas: Object.freeze({ projects: areas.projects as string, follow_ups: areas.follow_ups as string, reviews: areas.reviews as string }),
    check_again_after_seconds: seconds,
  });
}
