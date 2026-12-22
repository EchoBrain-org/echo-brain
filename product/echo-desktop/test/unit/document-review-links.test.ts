import { afterEach, expect, it, vi } from 'vitest';
import { retainReviewLink, reviewLink, reviewsForHome } from '../../src/renderer/document-reviews.js';

const account = { authority: 'https://fixture.invalid', membership_id: 'member' };
const note = 'ctx_' + 'a'.repeat(64);
const other = 'ctx_' + 'b'.repeat(64);
const request = {
  op: 'approve', context_id: note,
  token: '00000000-0000-4000-8000-000000000001', request_id: '00000000-0000-4000-8000-000000000002',
} as const;

afterEach(() => vi.unstubAllGlobals());

it('keeps a saved link when storage becomes unreadable', () => {
  const member = { ...account, membership_id: 'offline' };
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
  retainReviewLink(member, note, { kind: 'draft' });
  vi.stubGlobal('localStorage', undefined);
  expect(reviewLink(member, note)).toEqual({ kind: 'draft' });
});

it('keeps the pending save and its resolution when storage can read only the old draft', () => {
  const stored = new Map<string, string>();
  const setItem = vi.fn((key: string, value: string) => { stored.set(key, value); });
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem,
  });
  retainReviewLink(account, note, { kind: 'draft' });
  setItem.mockImplementation(() => { throw new DOMException('Full', 'QuotaExceededError'); });
  const pending = { kind: 'pending', request } as const;
  retainReviewLink(account, note, pending);
  expect(reviewsForHome(account)).toEqual([[note, pending]]);
  expect(reviewLink(account, note)).toEqual(pending);
  expect(reviewLink({ ...account, membership_id: 'another' }, note)).toBeUndefined();

  retainReviewLink(account, note, { kind: 'receipt' });
  expect(reviewsForHome(account)).toEqual([]);
  expect(reviewLink(account, note)).toEqual({ kind: 'receipt' });
});

it('resumes only valid links and keeps each pending request on its own note', () => {
  const member = { ...account, membership_id: 'returning' };
  const receipt = 'ctx_' + 'c'.repeat(64);
  const draft = 'ctx_' + 'f'.repeat(64);
  const pending = { kind: 'pending', request: { ...request, op: 'undo' } };
  const stored = JSON.stringify({
    [note]: pending,
    [other]: pending,
    [receipt]: { kind: 'receipt' },
    ['ctx_' + 'd'.repeat(64)]: null,
    ['ctx_' + 'e'.repeat(64)]: { kind: 'pending' },
    [draft]: { kind: 'draft' },
    invalid: { kind: 'draft' },
  });
  vi.stubGlobal('localStorage', { getItem: () => stored });
  expect(reviewsForHome(member)).toEqual([[note, pending], [draft, { kind: 'draft' }]]);
  expect(reviewLink(member, other)).toBeUndefined();
  expect(reviewLink(member, receipt)).toEqual({ kind: 'receipt' });
});

it.each([{ op: 'open' }, { token: null }, { request_id: 'invalid' }, { replacement: 'extra' }])('drops an invalid pending request with %j', invalid => {
  const stored = JSON.stringify({ [note]: { kind: 'pending', request: { ...request, ...invalid } } });
  vi.stubGlobal('localStorage', { getItem: () => stored });
  expect(reviewLink({ ...account, membership_id: 'returning' }, note)).toBeUndefined();
});
