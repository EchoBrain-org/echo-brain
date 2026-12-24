import { describe, expect, it } from 'vitest';
import {
  asEnumerableRecord, assertDigest, assertExactKeys, assertId, assertString, assertTimestamp, assertUnique, boundedLine, boundedList, oneOf, openItemId, pageCursor,
} from '../src/validation.js';

const UUID = '0f6c1a2e-3b4d-4c5e-8f90-123456789abc';
const HEX = 'ab'.repeat(32);
const accessor = Object.defineProperty({}, 'a', { get: () => 1, enumerable: true });

describe('the checks every contract shares', () => {
  it.each<[string, (value: unknown) => unknown, readonly unknown[], readonly unknown[]]>([
    ['a plain object of data properties', value => asEnumerableRecord(value, 'Value'),
      [{}, { a: 1 }, Object.create(null)], [null, undefined, 'text', 7, [{}], new Date(0), accessor, { [Symbol('a')]: 1 }]],
    ['an object with exactly its keys', value => assertExactKeys(value as Record<string, unknown>, ['a', 'b'], 'Value'),
      [{ b: 1, a: null }], [{}, { a: 1 }, { a: 1, c: 1 }, { a: 1, b: 1, c: 1 }]],
    ['a real UTC time with milliseconds', value => assertTimestamp(value, 'Value'),
      ['2026-10-07T10:00:00.000Z'], ['2026-10-07T10:00:00Z', '2026-10-07T10:00:00.000+00:00', '2026-10-07', '2026-02-30T10:00:00.000Z', '2026-13-07T10:00:00.000Z', '', 1_790_000_000_000, null]],
    ['an id with its prefix', value => assertId(value, 'mem', 'Value'),
      [`mem_${UUID}`], [UUID, `prj_${UUID}`, `mem_${UUID.toUpperCase()}`, `mem_${UUID}\n`, 'mem_mina', null]],
    ['a canonical digest', value => assertDigest(value, 'Value'),
      [`sha256:${HEX}`], [HEX, `sha256:${HEX.toUpperCase()}`, `sha256:${HEX.slice(1)}`, `sha256:${HEX}0`, `sha256:${'g'.repeat(64)}`, 7]],
    ['an open item id', value => openItemId(value, 'Value'),
      ['itm_abcd', `itm_${'Z-9'.repeat(20)}`], ['item_abcd', 'itm_abc', `itm_${'a'.repeat(61)}`, 'itm_abcd_efgh', 7]],
    ['a trimmed string of at most five characters with no control character', value => assertString(value, 'Value', 5),
      ['a b', 'abcde'], ['', ' a', 'a ', 'a\u0000b', 'a\u001bb', 'a\u007fb', 'abcdef', 7]],
    ['one trimmed NFC line of at most five characters', value => boundedLine(value, 'Value', 5),
      ['a b', '😀😀😀😀😀'], ['', ' a', 'a ', 'a\nb', 'a\u2028b', 'e\u0301', 'abcdef', 7]],
    ['a list of one or two entries', value => boundedList(value, 'Value', 2, 1), [[1], [1, 2]], [[], [1, 2, 3], 'ab', { 0: 1 }, null]],
    ['a list with no entry twice', value => assertUnique(value as readonly unknown[], 'Value'), [[], ['a', 'b']], [['a', 'b', 'a']]],
    ['a value of its closed set', value => oneOf(value, ['open', 'done'], 'Value'), ['open', 'done'], ['Open', 'closed', 'toString', null, 1]],
    ['a page cursor', value => pageCursor(value, 'Value'), ['AnR3', 'Ag', 'AnQ'], ['', 'abc=', 'An+R', 'A', 'AR', 'AnR', 7]],
  ])('accept only %s', (_name, check, accepted, refused) => {
    for (const value of accepted) expect(() => check(value), JSON.stringify(value)).not.toThrow();
    for (const value of refused) expect(() => check(value), JSON.stringify(value)).toThrow(expect.objectContaining({ name: 'OrganizationApiValidationError' }));
  });
});
