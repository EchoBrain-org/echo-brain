import { canonicalSha256 } from '@echo-brain/federation-protocol';
import { describe, expect, it } from 'vitest';
import {
  PERSON_RUNS_MAX_RESPONSE_BYTES_V1,
  PERSON_RUNS_PATH_V1,
  validatePersonRunsRequestV1,
  validatePersonRunsResultV1,
  type PersonRunsRequestV1,
  type PersonRunsResultsV1,
} from '../src/person-runs-v1.js';

const refused = (call: () => unknown, label: string) => {
  expect(call, label).toThrow(expect.objectContaining({ name: 'OrganizationApiValidationError' }));
};

const NOW = '2026-10-07T10:00:00.000Z';
const LATER = '2026-10-07T10:05:00.000Z';
const run = (overrides: Record<string, unknown> = {}) => ({
  run_id: 'run_0f6c1a2e-3b4d-4c5e-8f90-123456789abc', trigger: 'approved_record', event_ref: 'apr_9b1d', state: 'pending', error_code: null, created_at: NOW, updated_at: NOW, ...overrides,
});

const record = {
  citation: { kind: 'approved_record', atom_id: canonicalSha256('atom'), record_sha256: canonicalSha256('record'), policy_id: 'project-members-readable-person-v1' },
  kind: 'decision', label: 'Gate review: display precision', visibility: 'team',
};
const ticket = {
  citation: { kind: 'ticket', tool_id: 'jira', external_scope_id: 'cloud-1', ticket_id: '10046', permalink: 'https://therm.example.test/browse/THERM-46', text_sha256: canonicalSha256('ticket') },
  kind: 'ticket', label: 'THERM-46: Display precision', visibility: 'only_me',
};
const card = {
  decided: [{ text: 'Show two decimals on the display.', citation_index: 0 }],
  affected: [{ citation_index: 1, says_now: 'THERM-46 formats one decimal.', relation: 'conflicts', owner: 'Mara Quinn', date_at_risk: { date: '2026-10-15', milestone: 'DVT gate' } }],
  unconfirmed: ['1 item could not be read.'],
  people: [{ name: 'Mara Quinn', items: [1] }],
  status: 'assessed',
  citations: [record, ticket],
};

// Open items: Ari approved Pilot planning; Mina Patel owns ECHO-12, which it affects.
const RUN = 'run_0f6c1a2e-3b4d-4c5e-8f90-123456789abc';
const ITEM = 'itm_5b1f0c3a-8d2e-4f6a-9b7c-0123456789ab';
const RECORD = canonicalSha256('record:Pilot planning');
const PROJECT = 'prj_11111111-1111-4111-8111-111111111111';
const ARI = 'mem_2c1a0b9e-6f5d-4e3c-8b2a-1f0e9d8c7b6a';
const MINA = 'mem_7c9e6679-7425-40de-944b-e07fc1f90ae7';
const echo12 = {
  citation: { kind: 'ticket', tool_id: 'jira', external_scope_id: 'cloud-1', ticket_id: '10012', permalink: 'https://pilot.example.test/browse/ECHO-12', text_sha256: canonicalSha256('ECHO-12') },
  kind: 'ticket', label: 'ECHO-12 · Pilot launch', visibility: 'only_me',
};
const DECISION = { approval_id: `apr_${'a'.repeat(64)}`, record_sha256: RECORD, title: 'Pilot planning', first_line: 'Launch the pilot next week.', approved_at: NOW, project_ids: [PROJECT] };
const CURRENT = { citation: echo12, says_now: 'ECHO-12 · Pilot launch: planned for the end of the month.', assignee: 'Mina Patel', status: 'In Progress', due_at: '2026-10-30' };
const APPROVER = { membership_id: ARI, name: 'Ari', active: true };
const OWNER = { membership_id: MINA, name: 'Mina Patel', active: true, match: 'jira_account' };
const OWNER_PERSON = { membership_id: MINA, name: 'Mina Patel', active: true };
/** An item the viewer opened carries what it says now; any other says why it does not. */
const openItem = (overrides: Record<string, unknown>) => ({
  item_id: ITEM, run_id: RUN, kind: 'ticket', relation: 'conflicts', expected: 'launch next week', due_on: null, approver: APPROVER, owner: OWNER,
  waits_on: 'owner', state: 'open', created_at: NOW, sent_at: LATER, state_set_at: LATER, state_set_by: APPROVER, owner_set_at: null, owner_set_by: null, send_included: true,
  can: { set_state: true, assign: true, edit: false, send: false },
  reach: Object.hasOwn(overrides, 'current') ? 'opened' : 'no_access',
  ...overrides,
});
const without = (value: Record<string, unknown>, key: string) => Object.fromEntries(Object.entries(value).filter(([name]) => name !== key));
const sendRow = (overrides: Record<string, unknown> = {}) => ({ run_id: RUN, decision: DECISION, items: 2, kinds: ['ticket', 'page'], owners: ['Mina Patel'], finished_at: LATER, ...overrides });
const decisionCount = { record_sha256: RECORD, unsent: 1, open: 1 };
const summary = (overrides: Record<string, unknown> = {}) => ({
  unsent: 1, open: 1, done: 0, not_relevant: 0, decisions: 1, by_decision: [decisionCount], ...overrides,
});
const stage = (overrides: Record<string, unknown> = {}) => ({ record_sha256: RECORD, run_id: RUN, state: 'done', error_code: null, mine: true, ...overrides });

describe('runs API path', () => {
  it('is the one runs route', () => {
    expect(PERSON_RUNS_PATH_V1).toBe('/v1/person/runs');
  });
});

describe('runs API request', () => {
  const id = 'run_0f6c1a2e-3b4d-4c5e-8f90-123456789abc';

  it('accepts each operation with exactly its keys', () => {
    for (const request of [
      { schema_version: 1, operation: 'list' },
      { schema_version: 1, operation: 'start', run_id: id },
      { schema_version: 1, operation: 'next' },
      { schema_version: 1, operation: 'retry', run_id: id },
      { schema_version: 1, operation: 'view', run_id: id },
    ]) {
      expect(validatePersonRunsRequestV1(request)).toEqual(request);
      expect(Object.isFrozen(validatePersonRunsRequestV1(request))).toBe(true);
    }
  });

  it.each([
    ['wrong schema version', { schema_version: 2, operation: 'list' }],
    ['no schema version', { operation: 'list' }],
    ['string schema version', { schema_version: '1', operation: 'list' }],
    ['unknown operation', { schema_version: 1, operation: 'cancel', run_id: id }],
    ['no operation', { schema_version: 1 }],
    ['a prototype operation name', { schema_version: 1, operation: 'toString' }],
    ['list with a run id', { schema_version: 1, operation: 'list', run_id: id }],
    ['list with an extra key', { schema_version: 1, operation: 'list', limit: 5 }],
    ['start without a run id', { schema_version: 1, operation: 'start' }],
    ['start with an extra key', { schema_version: 1, operation: 'start', run_id: id, force: true }],
    // Diagnostic captures are retired (SVC-9): the capture id the research-loop trace command sent is an unknown key.
    ['start with a capture id', { schema_version: 1, operation: 'start', run_id: id, capture_id: 'cap_0f6c1a2e-3b4d-4c5e-8f90-123456789abc' }],
    // `next` names no run: the Authority picks the caller's oldest queued one.
    ['next with a run id', { schema_version: 1, operation: 'next', run_id: id }],
    ['next with a capture id', { schema_version: 1, operation: 'next', capture_id: 'cap_0f6c1a2e-3b4d-4c5e-8f90-123456789abc' }],
    ['next with an extra key', { schema_version: 1, operation: 'next', scope: 'mine' }],
    ['retry with an extra key', { schema_version: 1, operation: 'retry', run_id: id, attempts: 0 }],
    ['view with an extra key', { schema_version: 1, operation: 'view', run_id: id, project_id: 'prj_x' }],
    ['a run id without the prefix', { schema_version: 1, operation: 'start', run_id: 'rr_0f6c1a2e-3b4d' }],
    ['a run id that is too short', { schema_version: 1, operation: 'start', run_id: 'run_abc' }],
    ['a run id that is too long', { schema_version: 1, operation: 'start', run_id: `run_${'a'.repeat(61)}` }],
    ['a run id with a forbidden character', { schema_version: 1, operation: 'start', run_id: 'run_abcd_efgh' }],
    ['a run id with whitespace', { schema_version: 1, operation: 'start', run_id: 'run_abcd efgh' }],
    ['a run id with a newline', { schema_version: 1, operation: 'start', run_id: 'run_abcdefgh\n' }],
    ['a numeric run id', { schema_version: 1, operation: 'start', run_id: 12345678 }],
    ['not an object', 'list'],
    ['null', null],
    ['an array', [{ schema_version: 1, operation: 'list' }]],
  ])('refuses %s', (_label, request) => {
    refused(() => validatePersonRunsRequestV1(request), _label);
  });

  it('accepts a run id at both length limits', () => {
    expect(() => validatePersonRunsRequestV1({ schema_version: 1, operation: 'view', run_id: `run_${'a'.repeat(4)}` })).not.toThrow();
    expect(() => validatePersonRunsRequestV1({ schema_version: 1, operation: 'view', run_id: `run_${'Z-9'.repeat(20)}` })).not.toThrow();
  });
});

describe('runs API list result', () => {
  const list = (value: unknown) => validatePersonRunsResultV1('list', value);

  it('accepts runs in every state with the matching error code', () => {
    const runs = [
      run(),
      run({ run_id: 'run_aaaa', state: 'running', updated_at: LATER }),
      run({ run_id: 'run_bbbb', state: 'done', updated_at: LATER }),
      ...(['no_access', 'unavailable', 'timed_out', 'research_failed'] as const).map((error_code, at) => run({ run_id: `run_f${at}f${at}`, state: 'failed', error_code, updated_at: LATER })),
    ];
    expect(list({ runs })).toEqual({ runs });
    expect(list({ runs: [] })).toEqual({ runs: [] });
    expect(Object.isFrozen(list({ runs }))).toBe(true);
  });

  it('accepts any number of runs the response carries', () => {
    const many = (count: number) => ({ runs: Array.from({ length: count }, (_, at) => run({ run_id: `run_${String(at).padStart(6, '0')}` })) });
    expect(list(many(250)).runs).toHaveLength(250);
  });

  it.each([
    ['an extra key on the result', { runs: [], cursor: 'next' }],
    ['no runs key', {}],
    ['runs that are not an array', { runs: run() }],
    ['an extra key on a run', { runs: [run({ result_json: '{}' })] }],
    ['a run missing a key', { runs: [{ ...run(), error_code: undefined }] }],
    ['a trigger that is not a run trigger', { runs: [run({ trigger: 'check' })] }],
    ['a retired sweep trigger', { runs: [run({ trigger: 'sweep' })] }],
    ['a bad run id', { runs: [run({ run_id: 'rr_1234' })] }],
    ['an empty event ref', { runs: [run({ event_ref: '' })] }],
    ['an event ref over 128 characters', { runs: [run({ event_ref: 'a'.repeat(129) })] }],
    ['an event ref with a control character', { runs: [run({ event_ref: 'apr_\u0000' })] }],
    ['an unknown state', { runs: [run({ state: 'completed' })] }],
    ['an unknown error code', { runs: [run({ state: 'failed', error_code: 'boom' })] }],
    ['failed without an error code', { runs: [run({ state: 'failed', error_code: null })] }],
    ['done with an error code', { runs: [run({ state: 'done', error_code: 'unavailable' })] }],
    ['pending with an error code', { runs: [run({ state: 'pending', error_code: 'timed_out' })] }],
    ['running with an error code', { runs: [run({ state: 'running', error_code: 'no_access' })] }],
    ['an error code that is not a string or null', { runs: [run({ state: 'failed', error_code: 0 })] }],
    ['a timestamp without milliseconds', { runs: [run({ created_at: '2026-10-07T10:00:00Z' })] }],
    ['a timestamp that is not a real instant', { runs: [run({ updated_at: '2026-13-07T10:00:00.000Z' })] }],
    ['a non-string timestamp', { runs: [run({ created_at: 1790000000000 })] }],
  ])('refuses %s', (_label, value) => {
    refused(() => list(value), _label);
  });
});

describe('runs API start, next and retry results', () => {
  it('accepts a start state from the closed set', () => {
    for (const state of ['pending', 'running', 'busy', 'done', 'failed'] as const) expect(validatePersonRunsResultV1('start', { state })).toEqual({ state });
    for (const [label, value] of [
      ['an unknown state', { state: 'queued' }], ['an extra key', { state: 'running', run_id: 'run_abcd' }], ['no state', {}], ['a non-string state', { state: 1 }],
    ] as const) refused(() => validatePersonRunsResultV1('start', value), label);
  });

  it('accepts a next state from its own closed set, with exactly its keys', () => {
    for (const state of ['idle', 'pending', 'running', 'busy'] as const) {
      const result = validatePersonRunsResultV1('next', { state });
      expect(result).toEqual({ state });
      expect(Object.isFrozen(result)).toBe(true);
    }
    for (const [label, value] of [
      // A check-in never answers a run's end: a claim that finds the run done or failed has nothing left to start (idle).
      ['done', { state: 'done' }], ['failed', { state: 'failed' }], ['an unknown state', { state: 'queued' }],
      ['an extra key', { state: 'running', run_id: 'run_abcd' }], ['no state', {}], ['a non-string state', { state: 1 }],
    ] as const) refused(() => validatePersonRunsResultV1('next', value), label);
  });

  it('accepts only pending as a retry result', () => {
    expect(validatePersonRunsResultV1('retry', { state: 'pending' })).toEqual({ state: 'pending' });
    for (const [label, value] of [
      ['running', { state: 'running' }], ['busy', { state: 'busy' }], ['failed', { state: 'failed' }], ['an extra key', { state: 'pending', attempts: 0 }], ['no state', {}],
    ] as const) refused(() => validatePersonRunsResultV1('retry', value), label);
  });
});

describe('runs API view result', () => {
  const view = (value: unknown) => validatePersonRunsResultV1('view', value);
  const valid = { card, checked_at: LATER, hidden: 2 };

  it('accepts a valid card with its check time and hidden count', () => {
    const result = view(valid);
    expect(result).toEqual(valid);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.card)).toBe(true);
    expect(view({ ...valid, hidden: 0 }).hidden).toBe(0);
  });

  it.each([
    ['an extra key', { ...valid, run_id: 'run_abcd' }],
    ['no card', { checked_at: LATER, hidden: 0 }],
    ['no check time', { card, hidden: 0 }],
    ['no hidden count', { card, checked_at: LATER }],
    ['a card with an extra key', { ...valid, card: { ...card, suggested_edits: [] } }],
    ['a card that is not valid', { ...valid, card: { ...card, citations: [record] } }],
    ['a card whose people do not match its owners', { ...valid, card: { ...card, people: [] } }],
    ['a card that is not an object', { ...valid, card: 'card' }],
    ['a bad check time', { ...valid, checked_at: '2026-10-07 10:05' }],
    ['a negative hidden count', { ...valid, hidden: -1 }],
    ['a fractional hidden count', { ...valid, hidden: 1.5 }],
    ['an unsafe hidden count', { ...valid, hidden: Number.MAX_SAFE_INTEGER + 1 }],
    ['a string hidden count', { ...valid, hidden: '1' }],
  ])('refuses %s', (_label, value) => {
    refused(() => view(value), _label);
  });
});

describe('runs API results in general', () => {
  it('refuses an operation it does not know, and a value that is not an object', () => {
    refused(() => validatePersonRunsResultV1('cancel' as keyof PersonRunsResultsV1, {}), 'unknown operation');
    refused(() => validatePersonRunsResultV1('toString' as keyof PersonRunsResultsV1, {}), 'prototype operation');
    for (const value of [null, 'done', ['done']]) refused(() => validatePersonRunsResultV1('start', value), String(value));
  });

  it('caps a response at 1 MiB', () => {
    expect(PERSON_RUNS_MAX_RESPONSE_BYTES_V1).toBe(1024 * 1024);
    // A full list of ordinary runs is far below the cap.
    const runs = Array.from({ length: 100 }, (_, at) => run({ run_id: `run_${String(at).padStart(6, '0')}`, event_ref: 'e'.repeat(120) }));
    expect(() => validatePersonRunsResultV1('list', { runs })).not.toThrow();
  });
});

describe('runs API open items', () => {
  it('accepts each new runs request and refuses a scope without its id', () => {
    expect(validatePersonRunsRequestV1({ schema_version: 1, operation: 'home' })).toEqual({ schema_version: 1, operation: 'home' });
    expect(validatePersonRunsRequestV1({ schema_version: 1, operation: 'items', scope: 'record', id: RECORD })).toMatchObject({ scope: 'record', id: RECORD });
    expect(() => validatePersonRunsRequestV1({ schema_version: 1, operation: 'items', scope: 'project' })).toThrow();
    expect(() => validatePersonRunsRequestV1({ schema_version: 1, operation: 'items', scope: 'mine', id: RECORD })).toThrow();
    expect(() => validatePersonRunsRequestV1({ schema_version: 1, operation: 'send', run_id: RUN, command_id: 'c1', items: [{ item_id: ITEM, include: false, owner_membership_id: MINA }] })).toThrow();
    expect(() => validatePersonRunsRequestV1({ schema_version: 1, operation: 'set_state', item_id: ITEM, state: 'unsent' })).toThrow();
  });
  it('takes an open item\'s names, lines and details at any length', () => {
    const long = (letter: string) => letter.repeat(5_000);
    const item = openItem({ approver: { ...APPROVER, name: long('A') }, decision: { ...DECISION, title: long('T'), first_line: long('f') },
      current: { ...CURRENT, says_now: long('s'), assignee: long('M'), status: long('S'), due_at: long('d') } });
    expect(validatePersonRunsResultV1('item', { item }).item).toEqual(item);
  });
  it('validates an open item with and without the parts a viewer may not see', () => {
    const seen = openItem({ decision: DECISION, current: CURRENT });
    expect(validatePersonRunsResultV1('item', { item: seen }).item.current?.says_now).toBe(CURRENT.says_now);
    expect(validatePersonRunsResultV1('item', { item: openItem({}) }).item).not.toHaveProperty('current');
    expect(() => validatePersonRunsResultV1('item', { item: { ...seen, pointer: {} } })).toThrow();      // no extra key ever
    expect(validatePersonRunsResultV1('home', { send: [], items: Array.from({ length: 21 }, () => seen), waiting: 0, drafts: [] }).items).toHaveLength(21);
  });
  it('accepts read counts on items only and never with a cursor, and requires reach', () => {
    // Counts and stages only: a line that shows how many items there are opens none of them.
    const counts = { schema_version: 1, operation: 'items', scope: 'project', id: PROJECT, read: 'counts' };
    expect(validatePersonRunsRequestV1(counts)).toEqual(counts);
    expect(validatePersonRunsRequestV1({ schema_version: 1, operation: 'items', scope: 'mine', read: 'counts' })).toEqual({ schema_version: 1, operation: 'items', scope: 'mine', read: 'counts' });
    expect(validatePersonRunsRequestV1({ schema_version: 1, operation: 'items', scope: 'record', id: RECORD })).not.toHaveProperty('read');
    for (const read of ['live', 'Counts', true, 1, null, {}]) refused(() => validatePersonRunsRequestV1({ ...counts, read }), `read ${JSON.stringify(read)}`);
    refused(() => validatePersonRunsRequestV1({ ...counts, cursor: 'next-page_2' }), 'counts with a cursor');
    refused(() => validatePersonRunsRequestV1({ schema_version: 1, operation: 'home', read: 'counts' }), 'counts on home');
    refused(() => validatePersonRunsRequestV1({ schema_version: 1, operation: 'item', item_id: ITEM, read: 'counts' }), 'counts on one item');
    // Every item says how its live read went, and carries what it says now exactly when it was opened.
    for (const reach of ['no_access', 'unavailable', 'not_read'] as const) {
      expect(validatePersonRunsResultV1('item', { item: openItem({ reach }) }).item.reach).toBe(reach);
    }
    expect(validatePersonRunsResultV1('item', { item: openItem({ current: CURRENT }) }).item.reach).toBe('opened');
    refused(() => validatePersonRunsResultV1('item', { item: without(openItem({}), 'reach') }), 'an item without reach');
    refused(() => validatePersonRunsResultV1('item', { item: openItem({ reach: 'opened' }) }), 'opened without what it says now');
    for (const reach of ['no_access', 'unavailable', 'not_read']) {
      refused(() => validatePersonRunsResultV1('item', { item: openItem({ current: CURRENT, reach }) }), `what it says now with ${reach}`);
    }
    for (const reach of ['denied', '', null, true]) refused(() => validatePersonRunsResultV1('item', { item: openItem({ reach }) }), `reach ${JSON.stringify(reach)}`);
  });
  it('accepts read rows on home, items and one item only (F8)', () => {
    // Home's quiet check, and an item page's refresh: the same rows with no live read.
    for (const quiet of [{ schema_version: 1, operation: 'home', read: 'rows' }, { schema_version: 1, operation: 'item', item_id: ITEM, read: 'rows' }]) {
      expect(validatePersonRunsRequestV1(quiet)).toEqual(quiet);
      expect(Object.isFrozen(validatePersonRunsRequestV1(quiet))).toBe(true);
      for (const read of ['live', 'Rows', true, 1, null, {}]) refused(() => validatePersonRunsRequestV1({ ...quiet, read }), `read ${JSON.stringify(read)}`);
    }
    expect(validatePersonRunsRequestV1({ schema_version: 1, operation: 'home' })).not.toHaveProperty('read');
    refused(() => validatePersonRunsRequestV1({ schema_version: 1, operation: 'list', read: 'rows' }), 'read on list');
    // A list's rows at once, with no live read: the same page, paged over the same states.
    const rows = { schema_version: 1, operation: 'items', scope: 'record', id: RECORD, states: ['unsent', 'open'], read: 'rows' };
    expect(validatePersonRunsRequestV1(rows)).toEqual(rows);
    expect(validatePersonRunsRequestV1({ ...rows, cursor: 'next-page_2' })).toEqual({ ...rows, cursor: 'next-page_2' });
    expect(validatePersonRunsRequestV1({ schema_version: 1, operation: 'items', scope: 'run', id: RUN, read: 'rows' })).toMatchObject({ scope: 'run', id: RUN, read: 'rows' });
  });
  it('accepts states as a non-empty subset of the item states, never with counts, and with a cursor', () => {
    // A list reads its current work first, then its closed items: each a paged read of its own.
    const active = { schema_version: 1, operation: 'items', scope: 'record', id: RECORD, states: ['unsent', 'open'] };
    expect(validatePersonRunsRequestV1(active)).toEqual(active);
    expect(Object.isFrozen(validatePersonRunsRequestV1(active))).toBe(true);
    expect(Object.isFrozen((validatePersonRunsRequestV1(active) as { states: readonly string[] }).states)).toBe(true);
    const closed = { schema_version: 1, operation: 'items', scope: 'mine', states: ['done', 'not_relevant'] };
    expect(validatePersonRunsRequestV1(closed)).toEqual(closed);
    for (const states of [['open'], ['not_relevant', 'unsent', 'done', 'open']]) expect(validatePersonRunsRequestV1({ ...active, states })).toEqual({ ...active, states });
    // A cursor pages the same filtered list: the caller sends the same states with it again.
    expect(validatePersonRunsRequestV1({ ...active, cursor: 'next-page_2' })).toEqual({ ...active, cursor: 'next-page_2' });
    expect(validatePersonRunsRequestV1({ schema_version: 1, operation: 'items', scope: 'project', id: PROJECT })).not.toHaveProperty('states');
    for (const states of [[], ['open', 'open'], ['closed'], ['open', null], 'open', true, null, {}, ['unsent', 'open', 'done', 'not_relevant', 'open']]) {
      refused(() => validatePersonRunsRequestV1({ ...active, states }), `states ${JSON.stringify(states)}`);
    }
    // A counts-only answer lists no items to filter.
    refused(() => validatePersonRunsRequestV1({ ...active, read: 'counts' }), 'states with counts');
    refused(() => validatePersonRunsRequestV1({ schema_version: 1, operation: 'home', states: ['open'] }), 'states on home');
    refused(() => validatePersonRunsRequestV1({ schema_version: 1, operation: 'item', item_id: ITEM, states: ['open'] }), 'states on one item');
  });
});

describe('runs API open-item requests', () => {
  const itemsRequest = (fields: Record<string, unknown>) => ({ schema_version: 1, operation: 'items', ...fields });
  const send = (fields: Record<string, unknown> = {}) => ({ schema_version: 1, operation: 'send', run_id: RUN, command_id: 'c1', items: [{ item_id: ITEM, include: true }], ...fields });
  const numbered = (count: number, include: (at: number) => boolean) => Array.from({ length: count }, (_, at) => ({ item_id: `itm_${String(at).padStart(4, '0')}`, include: include(at) }));

  it('accepts each operation with exactly its keys', () => {
    for (const request of [
      { schema_version: 1, operation: 'home' },
      itemsRequest({ scope: 'mine' }),
      itemsRequest({ scope: 'mine', cursor: 'MjAyNi0xMC0wN3xpdG1fYWJjZA' }),
      itemsRequest({ scope: 'run', id: RUN }),
      itemsRequest({ scope: 'record', id: RECORD, cursor: 'next-page_2' }),
      itemsRequest({ scope: 'project', id: PROJECT }),
      { schema_version: 1, operation: 'item', item_id: ITEM },
      send({ items: [{ item_id: ITEM, include: true, owner_membership_id: MINA }, { item_id: 'itm_abcd', include: false }] }),
      ...['open', 'done', 'not_relevant'].map(state => ({ schema_version: 1, operation: 'set_state', item_id: ITEM, state })),
      { schema_version: 1, operation: 'assign', item_id: ITEM, owner_membership_id: MINA },
    ]) {
      const validated = validatePersonRunsRequestV1(request);
      expect(validated).toEqual(request);
      expect(Object.isFrozen(validated)).toBe(true);
    }
    const sent = validatePersonRunsRequestV1(send()) as Extract<PersonRunsRequestV1, { operation: 'send' }>;
    expect(Object.isFrozen(sent.items) && sent.items.every(entry => Object.isFrozen(entry))).toBe(true);
  });

  it('accepts set_state with or without a complete snapshot of the selected state and owner', () => {
    const request = { schema_version: 1, operation: 'set_state', item_id: ITEM, state: 'not_relevant' };
    const open = { state: 'open', state_set_at: NOW, owner_membership_id: MINA, owner_set_at: null };
    const dismissed = { state: 'not_relevant', state_set_at: null, owner_membership_id: ARI, owner_set_at: LATER };
    expect(validatePersonRunsRequestV1(request)).not.toHaveProperty('expected');
    for (const value of [{ ...request, expected: open }, { ...request, state: 'open', expected: dismissed }]) {
      const validated = validatePersonRunsRequestV1(value);
      expect(validated).toEqual(value);
      expect(validated.operation === 'set_state' && Object.isFrozen(validated.expected)).toBe(true);
    }
    for (const expected of [
      null, undefined, 'open', ...Object.keys(open).map(key => without(open, key)), { ...open, extra: true },
      { ...open, state: 'done' }, { ...open, state: 'unsent' }, { ...open, owner_membership_id: ITEM },
      { ...open, state_set_at: '2026-02-30T00:00:00.000Z' }, { ...open, owner_set_at: 'now' },
    ]) refused(() => validatePersonRunsRequestV1({ ...request, expected }), JSON.stringify(expected) ?? 'undefined');
  });

  it('accepts ids, command ids, cursors and sends at their limits', () => {
    for (const request of [
      { schema_version: 1, operation: 'item', item_id: `itm_${'a'.repeat(4)}` },
      { schema_version: 1, operation: 'item', item_id: `itm_${'Z-9'.repeat(20)}` },
      itemsRequest({ scope: 'mine', cursor: 'c'.repeat(256) }),
      send({ command_id: `${'A_b-9'.repeat(25)}xyz` }),
      // A send takes every item of a run, however many.
      send({ items: numbered(400, at => at % 2 === 0) }),
    ]) expect(() => validatePersonRunsRequestV1(request), JSON.stringify(request).slice(0, 80)).not.toThrow();
  });

  it.each([
    ['home with an extra key', { schema_version: 1, operation: 'home', scope: 'mine' }],
    ['items without a scope', itemsRequest({})],
    ['an unknown scope', itemsRequest({ scope: 'team' })],
    ['a run scope with a record id', itemsRequest({ scope: 'run', id: RECORD })],
    ['a record scope with a short digest', itemsRequest({ scope: 'record', id: 'sha256:abc' })],
    ['a record scope with uppercase hex', itemsRequest({ scope: 'record', id: `sha256:${'A'.repeat(64)}` })],
    ['a project scope with a project id that is not canonical', itemsRequest({ scope: 'project', id: 'prj_pilot' })],
    ['a scope id that is null', itemsRequest({ scope: 'run', id: null })],
    ['an empty cursor', itemsRequest({ scope: 'mine', cursor: '' })],
    ['a cursor over 256 characters', itemsRequest({ scope: 'mine', cursor: 'c'.repeat(257) })],
    ['a cursor with a forbidden character', itemsRequest({ scope: 'mine', cursor: 'abc=' })],
    ['items with an extra key', itemsRequest({ scope: 'mine', limit: 10 })],
    ['item without an item id', { schema_version: 1, operation: 'item' }],
    ['an item id without the prefix', { schema_version: 1, operation: 'item', item_id: 'item_abcd' }],
    ['an item id that is too short', { schema_version: 1, operation: 'item', item_id: 'itm_abc' }],
    ['an item id that is too long', { schema_version: 1, operation: 'item', item_id: `itm_${'a'.repeat(61)}` }],
    ['an item id with a forbidden character', { schema_version: 1, operation: 'item', item_id: 'itm_abcd_efgh' }],
    ['a send without items', send({ items: [] })],
    ['a send that repeats an item', send({ items: [{ item_id: ITEM, include: true }, { item_id: ITEM, include: false }] })],
    ['a send with an include that is not a boolean', send({ items: [{ item_id: ITEM, include: 'yes' }] })],
    ['a send item without include', send({ items: [{ item_id: ITEM }] })],
    ['a send with an owner that is not a membership id', send({ items: [{ item_id: ITEM, include: true, owner_membership_id: 'mem_mina' }] })],
    ['a send item with an extra key', send({ items: [{ item_id: ITEM, include: true, expected: 'launch next week' }] })],
    ['a send without a command id', without(send(), 'command_id')],
    ['an empty command id', send({ command_id: '' })],
    ['a command id over 128 characters', send({ command_id: 'c'.repeat(129) })],
    ['a command id with a space', send({ command_id: 'c 1' })],
    ['a send with a bad run id', send({ run_id: 'run_abc' })],
    ['a state other than open, done or not_relevant', { schema_version: 1, operation: 'set_state', item_id: ITEM, state: 'closed' }],
    ['set_state without a state', { schema_version: 1, operation: 'set_state', item_id: ITEM }],
    ['assign to a membership id that is not canonical', { schema_version: 1, operation: 'assign', item_id: ITEM, owner_membership_id: 'mem_mina' }],
    ['assign without an owner', { schema_version: 1, operation: 'assign', item_id: ITEM }],
  ])('refuses %s', (_label, request) => {
    refused(() => validatePersonRunsRequestV1(request), _label);
  });
});

describe('runs API open-item results', () => {
  const seen = openItem({ decision: DECISION, current: CURRENT });
  const withItem = (fields: Record<string, unknown>) => ({ item: { ...seen, ...fields } });
  const home = (fields: Record<string, unknown> = {}) => ({ send: [sendRow()], items: [seen], waiting: 0, drafts: [], ...fields });
  /** A follow-up a chat answer drafted (ADR-0053), as its creator sees it before sending: no run, no decision. */
  const draft = (fields: Record<string, unknown> = {}) => openItem({
    run_id: null, kind: 'action', relation: 'needs_updating', expected: 'Update the pricing page for the new tiers', due_on: '2026-11-20', state: 'unsent',
    sent_at: null, state_set_at: null, state_set_by: null, send_included: null, waits_on: 'approver', owner: { ...OWNER, match: 'name' },
    can: { set_state: false, assign: true, edit: true, send: true }, reach: 'not_read', ...fields,
  });
  const page = (fields: Record<string, unknown> = {}) => ({ items: [seen], next_cursor: null, summary: summary(), stages: [stage()], ...fields });

  it('returns a fresh item, frozen with all its parts', () => {
    const { item } = validatePersonRunsResultV1('item', { item: seen });
    expect(item).toEqual(seen);
    for (const part of [item, item.decision, item.decision?.project_ids, item.current, item.current?.citation, item.approver, item.owner, item.can]) expect(Object.isFrozen(part)).toBe(true);
  });

  it('accepts an unsent item that was never assessed or checked and waits on the leads', () => {
    const orphan = openItem({
      relation: null, expected: null, state: 'unsent', sent_at: null, state_set_at: null, state_set_by: null, send_included: null, waits_on: 'leads', can: { set_state: false, assign: true, edit: false, send: false },
      approver: { ...APPROVER, active: false }, owner: { ...APPROVER, active: false, match: 'approver' },
    });
    expect(validatePersonRunsResultV1('item', { item: orphan }).item).toEqual(orphan);
    const plain = { citation: echo12, says_now: 'ECHO-12 · Pilot launch' };
    expect(validatePersonRunsResultV1('item', { item: openItem({ current: plain }) }).item.current).toEqual(plain);
  });

  it('says who set an item\'s state and owner, and when, and what Send did with it (F3)', () => {
    const reassigned = openItem({ state: 'done', state_set_at: LATER, state_set_by: { ...OWNER_PERSON, active: false }, owner_set_at: LATER, owner_set_by: APPROVER,
      owner: { ...OWNER, match: 'reassigned' }, send_included: true });
    const read = validatePersonRunsResultV1('item', { item: reassigned }).item;
    expect(read).toEqual(reassigned);
    for (const part of [read.state_set_by, read.owner_set_by]) expect(Object.isFrozen(part)).toBe(true);
    // An item Send dismissed says so, and keeps saying so once reopened; a picked owner before Send carries who picked it.
    const dismissed = openItem({ state: 'not_relevant', send_included: false });
    expect(validatePersonRunsResultV1('item', { item: dismissed }).item.send_included).toBe(false);
    expect(validatePersonRunsResultV1('item', { item: { ...dismissed, state: 'open' } }).item.send_included).toBe(false);
    const picked = openItem({ state: 'unsent', sent_at: null, state_set_at: null, state_set_by: null, owner_set_at: LATER, owner_set_by: APPROVER, owner: { ...OWNER, match: 'picked' }, send_included: null });
    expect(validatePersonRunsResultV1('item', { item: picked }).item).toEqual(picked);
  });

  it('carries a meeting action as an item of kind action, and a run\'s items up to its affected rows and actions', () => {
    const action = openItem({ kind: 'action', relation: 'needs_updating', expected: 'Send the pilot plan to the vendor', state: 'unsent', sent_at: null, state_set_at: null,
      state_set_by: null, send_included: null, owner: { ...OWNER, match: 'name' } });
    expect(validatePersonRunsResultV1('item', { item: action }).item.kind).toBe('action');
    const kinds = ['action', 'ticket', 'page', 'record', 'document'];
    expect(validatePersonRunsResultV1('home', { send: [sendRow({ kinds, items: 40, owners: Array.from({ length: 40 }, (_, at) => `Owner ${at}`) })], items: [], waiting: 0, drafts: [] })
      .send[0]!.kinds).toEqual(kinds);
    // A send row names every owner it has.
    expect(validatePersonRunsResultV1('home', { send: [sendRow({ items: 120, owners: Array.from({ length: 120 }, (_, at) => `Owner ${at}`) })], items: [], waiting: 0, drafts: [] })
      .send[0]!.owners).toHaveLength(120);
  });

  it('carries a follow-up from a chat: no run, no decision, a due date, and its creator may edit and send it', () => {
    const item = validatePersonRunsResultV1('item', { item: draft() }).item;
    expect(item).toEqual(draft());
    expect(item.run_id).toBeNull();
    expect(item.due_on).toBe('2026-11-20');
    expect(item.can).toEqual({ set_state: false, assign: true, edit: true, send: true });
    // Its owner sees it once sent, and may not edit or send it.
    const sent = draft({ state: 'open', sent_at: LATER, state_set_at: LATER, state_set_by: APPROVER, send_included: true, waits_on: 'owner', can: { set_state: true, assign: true, edit: false, send: false } });
    expect(validatePersonRunsResultV1('item', { item: sent }).item.state).toBe('open');
    // It may be about one item read live, like any other row.
    expect(validatePersonRunsResultV1('item', { item: draft({ kind: 'ticket', current: CURRENT, reach: 'opened' }) }).item.current?.says_now).toBe(CURRENT.says_now);
    // A day is optional.
    expect(validatePersonRunsResultV1('item', { item: draft({ due_on: null }) }).item.due_on).toBeNull();
    // Home lists the caller's unsent ones.
    expect(validatePersonRunsResultV1('home', home({ drafts: Array.from({ length: 20 }, () => draft()) })).drafts).toHaveLength(20);
    for (const [name, value] of [
      ['a decision on a follow-up from a chat', { item: draft({ decision: DECISION }) }],
      ['a due date that is not a calendar day', { item: draft({ due_on: '2026-02-30' }) }],
      ['a due date with a time', { item: draft({ due_on: '2026-11-20T00:00:00.000Z' }) }],
      ['a run\'s item that may be edited', { item: openItem({ can: { set_state: true, assign: true, edit: true, send: false } }) }],
      ['a run\'s item that may be sent alone', { item: openItem({ can: { set_state: true, assign: true, edit: false, send: true } }) }],
      ['a sent follow-up that may be sent again', { item: draft({ state: 'open', sent_at: LATER, state_set_at: LATER, state_set_by: APPROVER, send_included: true }) }],
      ['a closed follow-up that may be edited', { item: draft({ state: 'done', sent_at: LATER, state_set_at: LATER, state_set_by: APPROVER, send_included: true, can: { set_state: true, assign: true, edit: true, send: false } }) }],
    ] as const) refused(() => validatePersonRunsResultV1('item', value), name);
    refused(() => validatePersonRunsResultV1('home', home({ drafts: [seen] })), 'a run\'s item among the drafts');
    refused(() => validatePersonRunsResultV1('home', home({ drafts: [draft({ state: 'open', sent_at: LATER, state_set_at: LATER, state_set_by: APPROVER, send_included: true, can: { set_state: true, assign: true, edit: true, send: false } })] })), 'a sent follow-up among the drafts');
    expect(validatePersonRunsResultV1('home', home({ drafts: Array.from({ length: 21 }, () => draft()) })).drafts).toHaveLength(21);
    refused(() => validatePersonRunsResultV1('home', { send: [], items: [], waiting: 0 }), 'a home without its drafts');
  });

  it('carries a meeting action\'s own due date as a calendar day, like a follow-up from a chat, though its run still sends it', () => {
    const action = openItem({ kind: 'action', relation: 'needs_updating', expected: 'Send the pilot plan to the vendor', due_on: '2026-11-20' });
    expect(validatePersonRunsResultV1('item', { item: action }).item).toMatchObject({ run_id: RUN, due_on: '2026-11-20', can: { edit: false, send: false } });
    // A day only, never an instant: every reader sees the same day.
    refused(() => validatePersonRunsResultV1('item', { item: { ...action, due_on: '2026-11-20T17:00:00.000Z' } }), 'a run\'s item due at an instant');
  });

  it('sends or dismisses one follow-up from a chat, and edits its text and due date', () => {
    const sendItem = (fields: Record<string, unknown> = {}) => ({ schema_version: 1, operation: 'send_item', item_id: ITEM, command_id: 'c1', include: true, ...fields });
    expect(validatePersonRunsRequestV1(sendItem())).toEqual(sendItem());
    expect(validatePersonRunsRequestV1(sendItem({ owner_membership_id: MINA }))).toEqual(sendItem({ owner_membership_id: MINA }));
    expect(validatePersonRunsRequestV1(sendItem({ include: false }))).toEqual(sendItem({ include: false }));
    for (const [name, value] of [
      ['a dismissal that picks an owner', sendItem({ include: false, owner_membership_id: MINA })],
      ['a send without a command id', { schema_version: 1, operation: 'send_item', item_id: ITEM, include: true }],
      ['a send with a run id', sendItem({ run_id: RUN })],
      ['a send whose include is not a boolean', sendItem({ include: 'yes' })],
      ['a send with a bad item id', sendItem({ item_id: RUN })],
    ] as const) refused(() => validatePersonRunsRequestV1(value), name);
    expect(validatePersonRunsResultV1('send_item', { state: 'open' })).toEqual({ state: 'open' });
    expect(validatePersonRunsResultV1('send_item', { state: 'not_relevant' })).toEqual({ state: 'not_relevant' });
    refused(() => validatePersonRunsResultV1('send_item', { state: 'done' }), 'a send that closes the item');

    const edit = (fields: Record<string, unknown>) => ({ schema_version: 1, operation: 'edit', item_id: ITEM, ...fields });
    expect(validatePersonRunsRequestV1(edit({ expected: 'Call the vendor' }))).toEqual(edit({ expected: 'Call the vendor' }));
    expect(validatePersonRunsRequestV1(edit({ due_on: '2026-11-20' }))).toEqual(edit({ due_on: '2026-11-20' }));
    expect(validatePersonRunsRequestV1(edit({ due_on: null }))).toEqual(edit({ due_on: null }));
    expect(validatePersonRunsRequestV1(edit({ expected: 'Call the vendor', due_on: null }))).toEqual(edit({ expected: 'Call the vendor', due_on: null }));
    // A line has no length of its own: the request body that carries it is its bound.
    const long = 'e'.repeat(5_000);
    expect(validatePersonRunsRequestV1(edit({ expected: long }))).toEqual(edit({ expected: long }));
    expect(validatePersonRunsResultV1('edit', { expected: long, due_on: null })).toEqual({ expected: long, due_on: null });
    for (const [name, value] of [
      ['an edit that changes nothing', edit({})],
      ['an edit with empty text', edit({ expected: '' })],
      ['an edit with two lines', edit({ expected: 'Call\nthe vendor' })],
      ['an edit with a day that does not exist', edit({ due_on: '2026-02-30' })],
      ['an edit that names an owner', edit({ expected: 'Call the vendor', owner_membership_id: MINA })],
    ] as const) refused(() => validatePersonRunsRequestV1(value), name);
    expect(validatePersonRunsResultV1('edit', { expected: 'Call the vendor', due_on: null })).toEqual({ expected: 'Call the vendor', due_on: null });
    refused(() => validatePersonRunsResultV1('edit', { expected: 'Call the vendor' }), 'an edit result without its due date');
  });

  it('accepts a home and an items page of any length the response carries', () => {
    const fullHome = home({ send: Array.from({ length: 20 }, () => sendRow()), items: Array.from({ length: 20 }, () => seen) });
    expect(validatePersonRunsResultV1('home', fullHome)).toEqual(fullHome);
    const empty = { send: [], items: [], waiting: 0, drafts: [] };
    expect(validatePersonRunsResultV1('home', empty)).toEqual(empty);
    expect(validatePersonRunsResultV1('home', home({ send: Array.from({ length: 21 }, () => sendRow()) })).send).toHaveLength(21);
    const fullPage = page({
      items: Array.from({ length: 50 }, () => seen), next_cursor: 'MjAyNi0xMC0wN3xpdG1fYWJjZA',
      summary: summary({ by_decision: Array.from({ length: 100 }, () => decisionCount) }), stages: Array.from({ length: 100 }, () => stage()),
    });
    expect(validatePersonRunsResultV1('items', fullPage)).toEqual(fullPage);
    const longer = page({ items: Array.from({ length: 51 }, () => seen),
      summary: summary({ by_decision: Array.from({ length: 101 }, () => decisionCount) }), stages: Array.from({ length: 101 }, () => stage()) });
    expect(validatePersonRunsResultV1('items', longer)).toEqual(longer);
  });

  it('accepts the send, set_state and assign results', () => {
    expect(validatePersonRunsResultV1('send', { sent: 2, not_relevant: 1 })).toEqual({ sent: 2, not_relevant: 1 });
    for (const state of ['open', 'done', 'not_relevant'] as const) expect(validatePersonRunsResultV1('set_state', { state })).toEqual({ state });
    const assigned = validatePersonRunsResultV1('assign', { owner: APPROVER });
    expect(assigned).toEqual({ owner: APPROVER });
    expect(Object.isFrozen(assigned.owner)).toBe(true);
  });

  it.each([
    ['without its permissions', { item: without(seen, 'can') }],
    ['an item id that is a run id', withItem({ item_id: RUN })],
    ['a run id that is an item id', withItem({ run_id: ITEM })],
    ['an unknown kind', withItem({ kind: 'issue' })],
    ['a confirms relation', withItem({ relation: 'confirms' })],
    ['an expected phrase on two lines', withItem({ expected: 'launch\nnext week' })],
    ['an expected phrase with a trailing space', withItem({ expected: 'launch next week ' })],
    ['an empty expected phrase', withItem({ expected: '' })],
    ['an empty owner name', withItem({ owner: { ...OWNER, name: '' } })],
    ['an owner name with a line separator', withItem({ owner: { ...OWNER, name: 'Mina Patel' } })],
    ['an approver membership id that is not canonical', withItem({ approver: { ...APPROVER, membership_id: 'mem_ari' } })],
    ['an approver with an owner match', withItem({ approver: { ...APPROVER, match: 'approver' } })],
    ['an owner without a match', withItem({ owner: without(OWNER, 'match') })],
    ['an unknown owner match', withItem({ owner: { ...OWNER, match: 'guessed' } })],
    ['an active flag that is not a boolean', withItem({ owner: { ...OWNER, active: 1 } })],
    ['an unknown waits_on', withItem({ waits_on: 'team' })],
    ['an unknown state', withItem({ state: 'closed' })],
    ['a created_at that is not a timestamp', withItem({ created_at: '2026-10-07' })],
    ['a sent_at that is neither a timestamp nor null', withItem({ sent_at: '' })],
    ['a state_set_at that is not a real instant', withItem({ state_set_at: '2026-02-30T10:00:00.000Z' })],
    ['without who set its state', { item: without(seen, 'state_set_by') }],
    ['without when its owner was set', { item: without(seen, 'owner_set_at') }],
    ['without who set its owner', { item: without(seen, 'owner_set_by') }],
    ['without what Send did with it', { item: without(seen, 'send_included') }],
    ['a state setter with an owner match', withItem({ state_set_by: { ...APPROVER, match: 'picked' } })],
    ['a state setter that is a bare membership id', withItem({ state_set_by: ARI })],
    ['a state setter with no state time', withItem({ state_set_at: null })],
    ['a state time with no state setter', withItem({ state_set_by: null })],
    ['an owner setter with no owner time', withItem({ owner_set_by: APPROVER })],
    ['an owner time with no owner setter', withItem({ owner_set_at: LATER })],
    ['an owner time that is not a timestamp', withItem({ owner_set_at: 'yesterday', owner_set_by: APPROVER })],
    ['an owner setter with a membership id that is not canonical', withItem({ owner_set_at: LATER, owner_set_by: { ...APPROVER, membership_id: 'mem_ari' } })],
    ['a send_included that is neither a boolean nor null', withItem({ send_included: 'yes' })],
    ['an unsent item Send included', withItem({ state: 'unsent', sent_at: null, state_set_at: null, state_set_by: null, send_included: true })],
    ['an unsent item Send dismissed', withItem({ state: 'unsent', sent_at: null, state_set_at: null, state_set_by: null, send_included: false })],
    ['a sent item without what Send did with it', withItem({ send_included: null })],
    ['a retired sweep check', withItem({ check: null })],
    ['permissions with an extra key', withItem({ can: { set_state: true, assign: true, edit: false, send: false, approve: true } })],
    ['permissions without the edit and send flags', withItem({ can: { set_state: true, assign: true } })],
    ['a permission that is not a boolean', withItem({ can: { set_state: 'yes', assign: true, edit: false, send: false } })],
    ['a decision with a bad record id', withItem({ decision: { ...DECISION, record_sha256: 'sha256:abc' } })],
    ['a decision with an empty approval id', withItem({ decision: { ...DECISION, approval_id: '' } })],
    ['a decision with a project id that is not canonical', withItem({ decision: { ...DECISION, project_ids: ['prj_pilot'] } })],
    ['a decision that carries its card', withItem({ decision: { ...DECISION, card } })],
    ['a decision that is null', withItem({ decision: null })],
    ['a current part with an inconsistent citation', withItem({ current: { ...CURRENT, citation: { ...echo12, kind: 'page' } } })],
    ['a current part that keeps the item text', withItem({ current: { ...CURRENT, text: 'ECHO-12 full description' } })],
    ['a current part without says_now', withItem({ current: without(CURRENT, 'says_now') })],
    ['a status on two lines', withItem({ current: { ...CURRENT, status: 'In\nProgress' } })],
    ['a current part that is null', withItem({ current: null })],
  ])('refuses an item with %s', (_label, value) => {
    refused(() => validatePersonRunsResultV1('item', value), _label);
  });

  it.each([
    ['a home with an extra count', 'home', home({ total: 3 })],
    ['a home without its waiting count', 'home', without(home(), 'waiting')],
    ['a home with a retired landed count', 'home', home({ landed: 0 })],
    ['a fractional waiting count', 'home', home({ waiting: 0.5 })],
    ['a home with a retired last check time', 'home', home({ last_checked_at: null })],
    ['a send row with an extra key', 'home', home({ send: [sendRow({ card })] })],
    ['a send row without its decision', 'home', home({ send: [without(sendRow(), 'decision')] })],
    ['a send row with an unknown kind', 'home', home({ send: [sendRow({ kinds: ['issue'] })] })],
    ['a send row that repeats a kind', 'home', home({ send: [sendRow({ kinds: ['ticket', 'ticket'] })] })],
    ['a send row that repeats an owner', 'home', home({ send: [sendRow({ owners: ['Mina Patel', 'Mina Patel'] })] })],
    ['a send row with an unsafe item count', 'home', home({ send: [sendRow({ items: Number.MAX_SAFE_INTEGER + 1 })] })],
    ['a send row with a bad finish time', 'home', home({ send: [sendRow({ finished_at: LATER.slice(0, 10) })] })],
    ['a page with a bad next cursor', 'items', page({ next_cursor: 'abc=' })],
    ['a page without its stages', 'items', without(page(), 'stages')],
    ['a summary with an extra count', 'items', page({ summary: summary({ total: 9 }) })],
    ['a negative summary count', 'items', page({ summary: summary({ open: -1 }) })],
    ['a summary count that is a string', 'items', page({ summary: summary({ decisions: '1' }) })],
    ['a summary with a retired check time', 'items', page({ summary: summary({ last_checked_at: null }) })],
    ['a summary with retired verdict counts', 'items', page({ summary: summary({ landed: 0, changed: 0, unreadable: 0 }) })],
    ['a decision count with an extra key', 'items', page({ summary: summary({ by_decision: [{ ...decisionCount, done: 0 }] }) })],
    ['a decision count with a bad record id', 'items', page({ summary: summary({ by_decision: [{ ...decisionCount, record_sha256: RUN }] }) })],
    ['a decision count without its open count', 'items', page({ summary: summary({ by_decision: [without(decisionCount, 'open')] }) })],
    ['a negative decision open count', 'items', page({ summary: summary({ by_decision: [{ ...decisionCount, open: -1 }] }) })],
    ['a decision count with retired landed and unreadable counts', 'items', page({ summary: summary({ by_decision: [{ ...decisionCount, landed: 0, unreadable: 0 }] }) })],
    ['a stage with an extra key', 'items', page({ stages: [stage({ checked_at: LATER })] })],
    ['a stage in an unknown state', 'items', page({ stages: [stage({ state: 'queued' })] })],
    ['a failed stage without its reason', 'items', page({ stages: [stage({ state: 'failed' })] })],
    ['a done stage with a reason', 'items', page({ stages: [stage({ error_code: 'unavailable' })] })],
    ['a stage with a bad run id', 'items', page({ stages: [stage({ run_id: ITEM })] })],
    ['a stage that does not say whose run it is', 'items', page({ stages: [without(stage(), 'mine')] })],
    ['a stage whose own-run flag is not a boolean', 'items', page({ stages: [stage({ mine: 'yes' })] })],
    ['a home that says whether a retired sweep is due', 'home', home({ sweep_due: false })],
    ['a send result with an extra count', 'send', { sent: 1, not_relevant: 0, skipped: 0 }],
    ['a negative sent count', 'send', { sent: -1, not_relevant: 0 }],
    ['a set_state result of unsent', 'set_state', { state: 'unsent' }],
    ['an assigned owner with a match', 'assign', { owner: { ...APPROVER, match: 'reassigned' } }],
    ['an assigned owner with a membership id that is not canonical', 'assign', { owner: { ...APPROVER, membership_id: 'mem_ari' } }],
  ])('refuses %s', (_label, operation, value) => {
    refused(() => validatePersonRunsResultV1(operation as keyof PersonRunsResultsV1, value), _label);
  });
});

describe('runs API: sweeps retired (SVC-2)', () => {
  it('refuses a sweep, of any scope, as an operation it does not know, and has no sweep result', () => {
    for (const fields of [{ scope: 'mine' }, { scope: 'record', id: RECORD }, { scope: 'project', id: PROJECT }]) {
      refused(() => validatePersonRunsRequestV1({ schema_version: 1, operation: 'sweep', ...fields }), JSON.stringify(fields));
    }
    for (const value of [{ run_id: RUN }, { state: 'nothing_to_check' }]) refused(() => validatePersonRunsResultV1('sweep' as keyof PersonRunsResultsV1, value), JSON.stringify(value));
  });

  it('reads whose run each stage is', () => {
    const page = { items: [], next_cursor: null, summary: summary(), stages: [stage(), stage({ mine: false, run_id: 'run_bbbb' })] };
    expect(validatePersonRunsResultV1('items', page).stages.map(entry => entry.mine)).toEqual([true, false]);
  });
});
