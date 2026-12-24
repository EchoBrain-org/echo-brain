import { PROJECT_PAGE_MAX_ITEMS } from '@echo-brain/organization-api';
import { AuthorityOperationError } from '@echo-brain/organization-authority-kernel/domain/errors';
import type { EvidenceDeskRevalidationModeV1 } from '@echo-brain/organization-authority-kernel/shared/evidence-desk-v1';
import { PERSON_QUERY_FUNCTION_WORDS_V1 } from '../adapters/persistence/sqlite/person-original-context-retrieval-v1.js';

export function evidenceInvalidV1(message: string): never { throw new AuthorityOperationError('invalid_request', message); }
export function evidenceNotFoundV1(): never { throw new AuthorityOperationError('not_found', 'Evidence item is not available in this request'); }

export function evidencePageSizeV1(limit: number | undefined): number {
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) evidenceInvalidV1('Evidence limit must be a positive whole number');
  return limit ?? Number.POSITIVE_INFINITY;
}

/** Function words are left out unless written as an acronym. */
export function evidenceTermsV1(text: string): readonly string[] {
  const terms = new Set<string>();
  for (const run of text.normalize('NFC').match(/[\p{L}\p{N}]+/gu) ?? []) {
    const term = run.toLowerCase();
    if (!PERSON_QUERY_FUNCTION_WORDS_V1.has(term) || /^[A-Z]{2,}$/u.test(run)) terms.add(term);
  }
  return [...terms];
}

export function evidenceWordsV1(values: readonly (string | null | undefined)[]): ReadonlySet<string> {
  return new Set(values.flatMap(value => (value ?? '').normalize('NFC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []));
}

export function everyProjectPageV1<T>(read: (paging: { readonly limit: number; readonly cursor?: string }) => { readonly items: readonly T[]; readonly next_cursor: string | null }, signal?: AbortSignal): T[] {
  const all: T[] = [];
  for (let cursor: string | undefined; ;) {
    signal?.throwIfAborted();
    const page = read({ limit: PROJECT_PAGE_MAX_ITEMS, ...(cursor === undefined ? {} : { cursor }) });
    all.push(...page.items);
    if (page.next_cursor === null) return all;
    cursor = page.next_cursor;
  }
}

export function newestFirstV1<T extends { readonly created_at: string }>(idOf: (value: T) => string): (left: T, right: T) => number {
  return (left, right) => {
    if (left.created_at !== right.created_at) return left.created_at < right.created_at ? 1 : -1;
    const [one, other] = [idOf(left), idOf(right)];
    return one < other ? -1 : one > other ? 1 : 0;
  };
}

export function createReleaseLedgerV1<T>() {
  const released = new Map<string, T>();
  const unchecked = new Set<string>();
  return Object.freeze({
    record(id: string, merge: (previous: T | undefined) => T): void { released.set(id, merge(released.get(id))); unchecked.add(id); },
    get(id: string): T | undefined { return released.get(id); },
    /** `checked` is called once the check passes. */
    due(mode: EvidenceDeskRevalidationModeV1 | undefined): { readonly ids: readonly string[]; readonly checked: () => void } {
      const ids = [...(mode === 'incremental' ? unchecked : released.keys())];
      return Object.freeze({ ids, checked: () => { for (const id of ids) unchecked.delete(id); } });
    },
  });
}

/** Each cursor continues only the selection it was issued for. */
export function createEvidenceCursorsV1<T>() {
  const saved = new Map<string, { readonly selection: string; readonly after: T }>();
  let sequence = 0;
  return Object.freeze({
    after(cursor: string, selection: string): T {
      const value = saved.get(cursor);
      if (value === undefined || value.selection !== selection) evidenceInvalidV1('Evidence list cursor is invalid');
      return value.after;
    },
    next(prefix: string, selection: string, after: T): string {
      const cursor = `${prefix}_${++sequence}`;
      saved.set(cursor, Object.freeze({ selection, after }));
      return cursor;
    },
  });
}
