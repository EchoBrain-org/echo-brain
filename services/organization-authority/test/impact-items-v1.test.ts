import { canonicalSha256 } from '@echo-brain/federation-protocol';
import { describe, expect, it } from 'vitest';
import { SqliteImpactItemsV1, type ImpactItemDraftV1, type ImpactItemRowV1, type ImpactSendChoiceV1 } from '../src/adapters/persistence/sqlite/impact-items-v1.js';
import { addMembership, revokeMembership } from './fixtures/project-context-sqlite.js';
import { approvedRunFixture } from './fixtures/trigger-runs.js';

/** The approval fixture's person: the approver of every run here. */
const ARI = 'mem_00000000-0000-4000-8000-000000000004';
const MINA = { principal_id: 'prn_00000000-0000-4000-8000-00000000a1a1', membership_id: 'mem_00000000-0000-4000-8000-00000000a1a2' };
const RAFAEL = { principal_id: 'prn_00000000-0000-4000-8000-00000000b2b1', membership_id: 'mem_00000000-0000-4000-8000-00000000b2b2' };
const card = () => ({ json: '{"schema_version":1}', sha256: canonicalSha256({ schema_version: 1 }) });

/** A Jira ticket as an impact card stores its pointer: no title and no text. */
const draft = (key: string, changes: Partial<ImpactItemDraftV1> = {}): ImpactItemDraftV1 => ({
  item_key: canonicalSha256({ kind: 'ticket', primary_id: `ECHO-${key}` }),
  pointer: { kind: 'ticket', tool_id: 'jira', external_scope_id: 'cloud', ticket_id: key, permalink: `https://example.test/browse/ECHO-${key}`, text_sha256: canonicalSha256(`ECHO-${key}`) },
  relation: 'needs_updating', expected: 'launch next week', owner_membership_id: ARI, owner_match: 'approver', ...changes,
});
const ids = (rows: readonly ImpactItemRowV1[]) => rows.map(row => row.item_id);

/** One approved-record run per entry of `keys`, finished in turn a minute apart; `keys[n]` become run n's items in its finishing transaction. */
async function finishedRunsFixture(keys: readonly (readonly string[])[]) {
  const f = await approvedRunFixture({ runs: keys.length });
  if (f.owner.membership_id !== ARI) throw new Error('the approval fixture person changed');
  for (const [person, name] of [[MINA, 'Mina Patel'], [RAFAEL, 'Rafael Moreno']] as const) {
    addMembership(f.db, { organization_id: f.owner.organization_id, ...person, membership_type: 'employee' }, name, `${name.split(' ')[0]!.toLowerCase()}@example.test`);
  }
  const items = new SqliteImpactItemsV1(f.db, f.clock);
  const runs = [...f.runs.list(f.owner, keys.length)].reverse();
  for (const [index, run] of runs.entries()) {
    const lease = f.runs.claim(f.owner, run.run_id, 600_000);
    if (lease.kind !== 'claimed') throw new Error('expected lease');
    f.advance(60_000);
    const drafts = keys[index]!.map(key => draft(key));
    if (!f.runs.finish(run.run_id, lease.lease_token, card(), drafts.length === 0 ? undefined : transaction => items.insertForRun(transaction, run, drafts))) throw new Error('expected finish');
  }
  return {
    ...f, items, mina: MINA.membership_id, rafael: RAFAEL.membership_id,
    finished: runs.map(run => f.runs.read(f.owner, run.run_id)!),
    revoke: (person: typeof MINA) => revokeMembership(f.db, { organization_id: f.owner.organization_id, ...person, membership_type: 'employee' }),
  };
}
/** One approved-record run finished with a stored card and `keys` as its items. */
async function doneRunFixture(keys: readonly string[] = []) {
  const f = await finishedRunsFixture([keys]);
  return { ...f, run: f.finished[0]! };
}
const doneRunWithItems = (keys: readonly string[]) => doneRunFixture(keys);
/** One item sent to Mina. */
async function sentItemFixture() {
  const f = await doneRunWithItems(['46']);
  const [item] = f.items.forRun(f.run.run_id);
  const sent = f.items.send({ run_id: f.run.run_id, by: f.owner.membership_id, command_id: 'cmd-send', choices: [{ item_id: item!.item_id, include: true, owner_membership_id: f.mina }] });
  if (sent.kind !== 'sent') throw new Error('expected a send');
  return { ...f, itemId: item!.item_id };
}

describe('SQLite open items v1', () => {
  it('inserts unsent items only for a done approved-record run of the same record and approver', async () => {
    const f = await doneRunFixture();
    f.db.transaction(() => f.items.insertForRun(f.db, f.run, [draft('46'), draft('47')]))();
    expect(f.items.forRun(f.run.run_id).map(row => row.state)).toEqual(['unsent', 'unsent']);
    const pending = await approvedRunFixture();
    expect(() => pending.db.transaction(() => f.items.insertForRun(pending.db, pending.runs.list(pending.owner, 1)[0]!, [draft('46')]))()).toThrow('starts unsent');
    expect(() => f.db.transaction(() => f.items.insertForRun(f.db, { ...f.run, actor: f.stranger }, [draft('48')]))()).toThrow('starts unsent');
    expect(() => f.db.transaction(() => f.items.insertForRun(f.db, f.run, [draft('48', { owner_match: 'picked' as never })]))()).toThrow('starts unsent');
    expect(() => f.items.insertForRun(f.db, f.run, [draft('48')])).toThrow('transaction');
  });

  it('stores the pointer, relation, phrase and owner, and an expected phrase only with a relation', async () => {
    const f = await doneRunFixture();
    f.db.transaction(() => f.items.insertForRun(f.db, f.run, [draft('46', { owner_membership_id: f.mina, owner_match: 'jira_account' }), draft('47', { relation: 'conflicts', expected: null }), draft('48', { relation: null, expected: null })]))();
    const rows = f.items.forRun(f.run.run_id);
    expect(rows).toHaveLength(3);
    expect(rows.find(row => row.pointer.ticket_id === '46')).toMatchObject({
      run_id: f.run.run_id, item_key: draft('46').item_key, pointer: draft('46').pointer, record_sha256: f.recordSha256, organization_id: f.owner.organization_id,
      approver: { principal_id: f.owner.principal_id, membership_id: ARI }, relation: 'needs_updating', expected: 'launch next week',
      owner_membership_id: f.mina, owner_match: 'jira_account', owner_set_by: null, owner_set_at: null, state: 'unsent', state_set_by: null, state_set_at: null, sent_at: null, send_command_id: null,
      created_at: f.clock().toISOString(), updated_at: f.clock().toISOString(),
    });
    expect(rows.find(row => row.pointer.ticket_id === '47')).toMatchObject({ relation: 'conflicts', expected: null });
    expect(f.items.read(rows[0]!.item_id)).toEqual(rows[0]);
    expect(f.items.read('itm_missing')).toBeUndefined();
    expect(() => f.db.transaction(() => f.items.insertForRun(f.db, f.run, [draft('49', { relation: null, expected: 'launch next week' })]))()).toThrow();
    expect(() => f.db.transaction(() => f.items.insertForRun(f.db, f.run, [draft('46')]))()).toThrow('UNIQUE');
  });

  it('sends once per command, refuses a stale list, and dismisses an excluded item', async () => {
    const f = await doneRunWithItems(['46', '47']);
    const [a, b] = f.items.forRun(f.run.run_id);
    const choices = [{ item_id: a!.item_id, include: true, owner_membership_id: f.mina }, { item_id: b!.item_id, include: false }];
    expect(f.items.send({ run_id: f.run.run_id, by: f.owner.membership_id, command_id: 'cmd-1', choices })).toEqual({ kind: 'sent', sent: 1, not_relevant: 1 });
    expect(f.items.send({ run_id: f.run.run_id, by: f.owner.membership_id, command_id: 'cmd-1', choices })).toEqual({ kind: 'replayed', sent: 1, not_relevant: 1 });
    expect(f.items.send({ run_id: f.run.run_id, by: f.owner.membership_id, command_id: 'cmd-2', choices })).toEqual({ kind: 'stale' });
    // What a command did, without sending: only that command, only on that run.
    const listed = [a!.item_id, b!.item_id];
    expect(f.items.sentBy(f.run.run_id, 'cmd-1', listed)).toEqual({ kind: 'replayed', sent: 1, not_relevant: 1 });
    expect(f.items.sentBy(f.run.run_id, 'cmd-2', listed)).toBeUndefined();
    expect(f.items.sentBy('run_00000000-0000-4000-8000-000000000999', 'cmd-1', listed)).toBeUndefined();
    expect(f.items.read(a!.item_id)).toMatchObject({ state: 'open', owner_membership_id: f.mina, owner_match: 'picked' });
    expect(f.items.read(b!.item_id)).toMatchObject({ state: 'not_relevant', send_included: false, state_set_by: ARI });
  });

  it('sends any subset of the unsent items, leaving the ones it does not list unsent and untouched (F1)', async () => {
    const f = await doneRunWithItems(['46', '47', '48']);
    const [a, b, c] = f.items.forRun(f.run.run_id);
    const untouched = f.db.prepare('SELECT * FROM authority_impact_items_v1 WHERE item_id=?').get(c!.item_id);
    f.advance(1_000);
    expect(f.items.send({ run_id: f.run.run_id, by: ARI, command_id: 'cmd-1', choices: [{ item_id: a!.item_id, include: true }, { item_id: b!.item_id, include: false }] }))
      .toEqual({ kind: 'sent', sent: 1, not_relevant: 1 });
    expect(f.db.prepare('SELECT * FROM authority_impact_items_v1 WHERE item_id=?').get(c!.item_id)).toEqual(untouched);
    expect(f.items.read(c!.item_id)).toMatchObject({ state: 'unsent', sent_at: null, send_command_id: null, send_included: null, state_set_by: null });
    // A later command sends what is left; one that names an item already sent or dismissed is stale and writes nothing.
    f.advance(1_000);
    expect(f.items.send({ run_id: f.run.run_id, by: ARI, command_id: 'cmd-2', choices: [{ item_id: a!.item_id, include: true }, { item_id: c!.item_id, include: true }] })).toEqual({ kind: 'stale' });
    expect(f.items.send({ run_id: f.run.run_id, by: ARI, command_id: 'cmd-2', choices: [{ item_id: b!.item_id, include: true }] })).toEqual({ kind: 'stale' });
    expect(f.items.read(c!.item_id)).toMatchObject({ state: 'unsent' });
    expect(f.items.send({ run_id: f.run.run_id, by: ARI, command_id: 'cmd-2', choices: [{ item_id: c!.item_id, include: true }] })).toEqual({ kind: 'sent', sent: 1, not_relevant: 0 });
    expect(f.items.read(c!.item_id)).toMatchObject({ state: 'open', send_command_id: 'cmd-2', send_included: true, sent_at: f.clock().toISOString() });
    // Each command replays its own counts for its own items; with nothing left unsent a new command is stale.
    expect(f.items.sentBy(f.run.run_id, 'cmd-1', [b!.item_id, a!.item_id])).toEqual({ kind: 'replayed', sent: 1, not_relevant: 1 });
    expect(f.items.sentBy(f.run.run_id, 'cmd-2', [c!.item_id])).toEqual({ kind: 'replayed', sent: 1, not_relevant: 0 });
    expect(f.items.send({ run_id: f.run.run_id, by: ARI, command_id: 'cmd-1', choices: [{ item_id: a!.item_id, include: false }, { item_id: b!.item_id, include: true }] }))
      .toEqual({ kind: 'replayed', sent: 1, not_relevant: 1 });
    expect(f.items.send({ run_id: f.run.run_id, by: ARI, command_id: 'cmd-3', choices: [{ item_id: c!.item_id, include: false }] })).toEqual({ kind: 'stale' });
  });

  it('refuses a sent command id reused for other items as stale, so none is left unsent behind its old answer', async () => {
    const f = await doneRunWithItems(['46', '47', '48']);
    const [a, b, c] = f.items.forRun(f.run.run_id);
    const send = (command_id: string, choices: readonly ImpactSendChoiceV1[]) => f.items.send({ run_id: f.run.run_id, by: ARI, command_id, choices });
    expect(send('cmd-1', [{ item_id: a!.item_id, include: true }])).toEqual({ kind: 'sent', sent: 1, not_relevant: 0 });
    // The same id listing other items, more items, fewer, or one twice: stale, and nothing is written.
    const before = f.db.prepare('SELECT * FROM authority_impact_items_v1 ORDER BY item_id').all();
    for (const choices of [
      [{ item_id: b!.item_id, include: true }],
      [{ item_id: a!.item_id, include: true }, { item_id: b!.item_id, include: true }],
      [{ item_id: a!.item_id, include: true }, { item_id: a!.item_id, include: true }],
      [],
    ]) expect(send('cmd-1', choices)).toEqual({ kind: 'stale' });
    expect(f.items.sentBy(f.run.run_id, 'cmd-1', [b!.item_id, c!.item_id])).toEqual({ kind: 'stale' });
    expect(f.db.prepare('SELECT * FROM authority_impact_items_v1 ORDER BY item_id').all()).toEqual(before);
    expect(send('cmd-1', [{ item_id: a!.item_id, include: false, owner_membership_id: f.mina }])).toEqual({ kind: 'replayed', sent: 1, not_relevant: 0 });
    expect(f.items.read(a!.item_id)).toMatchObject({ state: 'open', owner_membership_id: ARI, send_included: true });
    expect(send('cmd-2', [{ item_id: c!.item_id, include: false }, { item_id: b!.item_id, include: true }])).toEqual({ kind: 'sent', sent: 1, not_relevant: 1 });
    expect(send('cmd-2', [{ item_id: b!.item_id, include: true }, { item_id: c!.item_id, include: false }])).toEqual({ kind: 'replayed', sent: 1, not_relevant: 1 });
  });

  it('refuses a send that names an item twice, one of another run, or none, and writes nothing', async () => {
    const f = await doneRunWithItems(['46', '47']);
    const [a, b] = f.items.forRun(f.run.run_id);
    const send = (choices: readonly ImpactSendChoiceV1[]) => f.items.send({ run_id: f.run.run_id, by: f.owner.membership_id, command_id: 'cmd-1', choices });
    expect(send([{ item_id: a!.item_id, include: true }, { item_id: a!.item_id, include: false }])).toEqual({ kind: 'stale' });
    expect(send([{ item_id: a!.item_id, include: true }, { item_id: b!.item_id, include: true }, { item_id: 'itm_elsewhere', include: true }])).toEqual({ kind: 'stale' });
    expect(send([{ item_id: 'itm_elsewhere', include: true }])).toEqual({ kind: 'stale' });
    expect(send([])).toEqual({ kind: 'stale' });
    expect(f.items.send({ run_id: 'run_missing', by: f.owner.membership_id, command_id: 'cmd-1', choices: [] })).toEqual({ kind: 'stale' });
    expect(f.items.forRun(f.run.run_id).map(row => row.state)).toEqual(['unsent', 'unsent']);
    f.advance(1_000);
    expect(send([{ item_id: a!.item_id, include: true }, { item_id: b!.item_id, include: true }])).toEqual({ kind: 'sent', sent: 2, not_relevant: 0 });
    expect(f.items.read(a!.item_id)).toMatchObject({ state: 'open', owner_membership_id: ARI, owner_match: 'approver', sent_at: f.clock().toISOString(), send_command_id: 'cmd-1', state_set_by: ARI, state_set_at: f.clock().toISOString() });
  });

  it('stores the approver picked at Send over the fallback to them, and writes nothing for a matched owner picked again (F2)', async () => {
    const f = await doneRunFixture();
    f.db.transaction(() => f.items.insertForRun(f.db, f.run, [draft('46'), draft('47', { owner_membership_id: f.mina, owner_match: 'jira_account' })]))();
    const rows = f.items.forRun(f.run.run_id);
    const fallback = rows.find(row => row.pointer.ticket_id === '46')!;
    const matched = rows.find(row => row.pointer.ticket_id === '47')!;
    expect(fallback).toMatchObject({ owner_membership_id: ARI, owner_match: 'approver' });
    f.advance(1_000);
    expect(f.items.send({ run_id: f.run.run_id, by: ARI, command_id: 'cmd-1', choices: [
      { item_id: fallback.item_id, include: true, owner_membership_id: ARI }, { item_id: matched.item_id, include: true, owner_membership_id: f.mina },
    ] })).toEqual({ kind: 'sent', sent: 2, not_relevant: 0 });
    expect(f.items.read(fallback.item_id)).toMatchObject({ state: 'open', owner_membership_id: ARI, owner_match: 'picked', owner_set_by: ARI, owner_set_at: f.clock().toISOString() });
    expect(f.items.read(matched.item_id)).toMatchObject({ state: 'open', owner_membership_id: f.mina, owner_match: 'jira_account', owner_set_by: null, owner_set_at: null });
  });

  it.each([true, false])('replays the original include=%s counts after state and owner changes', async include => {
    const f = await doneRunWithItems(['46']);
    const item = f.items.forRun(f.run.run_id)[0]!;
    const command = { run_id: f.run.run_id, by: ARI, command_id: 'cmd-1', choices: [{ item_id: item.item_id, include }] };
    const counts = { sent: include ? 1 : 0, not_relevant: include ? 0 : 1 };
    expect(f.items.send(command)).toEqual({ kind: 'sent', ...counts });
    // Even changes in the same clock tick cannot change the command's answer.
    f.items.setState(item.item_id, include ? 'not_relevant' : 'open', ARI);
    expect(f.items.sentBy(f.run.run_id, command.command_id, [item.item_id])).toEqual({ kind: 'replayed', ...counts });
    f.advance(1_000);
    f.items.setState(item.item_id, 'done', ARI);
    f.items.assign(item.item_id, f.mina, ARI);
    expect(f.items.send({ ...command, choices: [{ item_id: item.item_id, include: !include }] })).toEqual({ kind: 'replayed', ...counts });
    expect(f.items.read(item.item_id)).toMatchObject({ state: 'done', owner_membership_id: f.mina });
  });

  it('picks the owner of an unsent item at once, and keeps it through Send (F2)', async () => {
    const f = await doneRunWithItems(['46', '47']);
    const [a, b] = f.items.forRun(f.run.run_id);
    f.advance(1_000);
    const picked = f.clock().toISOString();
    expect(f.items.assign(a!.item_id, f.mina, ARI)).toMatchObject({ state: 'unsent', owner_membership_id: f.mina, owner_match: 'picked', owner_set_by: ARI, owner_set_at: picked, sent_at: null, state_set_by: null });
    // Send with no pick keeps the picked owner; a pick at Send still wins.
    f.advance(1_000);
    expect(f.items.send({ run_id: f.run.run_id, by: ARI, command_id: 'cmd-1', choices: [{ item_id: a!.item_id, include: true }, { item_id: b!.item_id, include: true, owner_membership_id: f.rafael }] }))
      .toEqual({ kind: 'sent', sent: 2, not_relevant: 0 });
    expect(f.items.read(a!.item_id)).toMatchObject({ state: 'open', owner_membership_id: f.mina, owner_match: 'picked' });
    expect(f.db.prepare('SELECT owner_set_at FROM authority_impact_items_v1 WHERE item_id=?').pluck().get(a!.item_id)).toBe(picked);
    expect(f.items.read(b!.item_id)).toMatchObject({ owner_membership_id: f.rafael, owner_match: 'picked' });
    expect(f.items.assign(a!.item_id, f.rafael, f.mina)).toMatchObject({ owner_membership_id: f.rafael, owner_match: 'reassigned' });
  });

  it('requires all four selection fields to match in the state update', async () => {
    const f = await sentItemFixture();
    const before = f.items.read(f.itemId)!;
    const expected = { state: 'open', state_set_at: before.state_set_at, owner_membership_id: f.mina, owner_set_at: before.owner_set_at } as const;
    f.advance(1_000);
    for (const stale of [
      { ...expected, state: 'not_relevant' }, { ...expected, state_set_at: null },
      { ...expected, owner_membership_id: f.rafael }, { ...expected, owner_set_at: null },
    ] as const) {
      expect(f.items.setState(f.itemId, 'not_relevant', ARI, stale)).toBeUndefined();
      expect(f.items.read(f.itemId)).toEqual(before);
    }
    expect(f.items.setState(f.itemId, 'not_relevant', ARI, expected)).toMatchObject({ state: 'not_relevant', state_set_by: ARI });
  });

  it('changes the state only of a sent item, and reassigns a sent item', async () => {
    const f = await doneRunWithItems(['46', '47']);
    const [a, b] = f.items.forRun(f.run.run_id);
    expect(f.items.setState(a!.item_id, 'done', ARI)).toBeUndefined();
    expect(f.items.read(a!.item_id)).toMatchObject({ state: 'unsent', state_set_by: null });
    f.items.send({ run_id: f.run.run_id, by: ARI, command_id: 'cmd-1', choices: [{ item_id: a!.item_id, include: true, owner_membership_id: f.mina }, { item_id: b!.item_id, include: true }] });
    f.advance(60_000);
    expect(f.items.setState(a!.item_id, 'done', f.mina)).toMatchObject({ state: 'done', state_set_by: f.mina, state_set_at: f.clock().toISOString(), owner_match: 'picked' });
    expect(f.items.setState(a!.item_id, 'open', ARI)).toMatchObject({ state: 'open', state_set_by: ARI });
    expect(f.items.setState('itm_missing', 'done', ARI)).toBeUndefined();
    expect(f.items.assign(b!.item_id, f.rafael, ARI)).toMatchObject({ owner_membership_id: f.rafael, owner_match: 'reassigned', state: 'open' });
    expect(f.db.prepare('SELECT owner_set_by, owner_set_at FROM authority_impact_items_v1 WHERE item_id=?').get(b!.item_id)).toEqual({ owner_set_by: ARI, owner_set_at: f.clock().toISOString() });
    // Its owner again changes nothing, so nothing is written.
    f.advance(60_000);
    expect(f.items.assign(b!.item_id, f.rafael, f.mina)).toMatchObject({ owner_membership_id: f.rafael, owner_set_by: ARI });
    expect(f.items.assign('itm_missing', f.rafael, ARI)).toBeUndefined();
  });

  it('says whether Send included each item: unknown before Send, then as Send chose, whatever happens later', async () => {
    const f = await doneRunWithItems(['46', '47']);
    const [ticked, unticked] = f.items.forRun(f.run.run_id);
    expect([ticked!.send_included, unticked!.send_included]).toEqual([null, null]);
    f.items.send({ run_id: f.run.run_id, by: ARI, command_id: 'cmd-1', choices: [{ item_id: ticked!.item_id, include: true }, { item_id: unticked!.item_id, include: false }] });
    expect(f.items.read(ticked!.item_id)).toMatchObject({ state: 'open', send_included: true });
    expect(f.items.read(unticked!.item_id)).toMatchObject({ state: 'not_relevant', send_included: false });
    f.advance(1_000);
    f.items.setState(ticked!.item_id, 'not_relevant', ARI);
    f.items.setState(unticked!.item_id, 'open', ARI);
    expect(f.items.forRun(f.run.run_id).map(row => [row.state, row.send_included])).toEqual([['not_relevant', true], ['open', false]]);
  });

  it('requires a matching initial Send choice and freezes that choice after Send', async () => {
    const f = await doneRunWithItems(['46']);
    const item = f.items.forRun(f.run.run_id)[0]!;
    const at = f.clock().toISOString();
    expect(() => f.db.prepare("UPDATE authority_impact_items_v1 SET state='open', sent_at=?, send_command_id='cmd-1', send_included=0 WHERE item_id=?").run(at, item.item_id)).toThrow('state move is not allowed');
    expect(f.items.read(item.item_id)?.state).toBe('unsent');
    f.items.send({ run_id: f.run.run_id, by: ARI, command_id: 'cmd-1', choices: [{ item_id: item.item_id, include: true }] });
    expect(() => f.db.prepare('UPDATE authority_impact_items_v1 SET send_included=0 WHERE item_id=?').run(item.item_id)).toThrow('state move is not allowed');
    expect(() => f.db.prepare('UPDATE authority_impact_items_v1 SET send_included=NULL WHERE item_id=?').run(item.item_id)).toThrow('state move is not allowed');
    expect(f.items.sentBy(f.run.run_id, 'cmd-1', [item.item_id])).toEqual({ kind: 'replayed', sent: 1, not_relevant: 0 });
  });

  it('never moves an item back to unsent and keeps identity frozen', async () => {
    const f = await sentItemFixture();
    expect(() => f.db.prepare("UPDATE authority_impact_items_v1 SET state='unsent', sent_at=NULL, send_command_id=NULL WHERE item_id=?").run(f.itemId)).toThrow();
    expect(() => f.db.prepare("UPDATE authority_impact_items_v1 SET expected='something else' WHERE item_id=?").run(f.itemId)).toThrow('immutable');
    expect(() => f.db.prepare('DELETE FROM authority_impact_items_v1 WHERE item_id=?').run(f.itemId)).toThrow('denied');
    expect(f.items.read(f.itemId)).toMatchObject({ state: 'open' });
  });

  it('reads no check a sweep left before sweeps were retired (SVC-2)', async () => {
    const f = await sentItemFixture();
    const before = f.items.read(f.itemId)!;
    const at = f.clock().toISOString();
    // A finished sweep of the approver's and its verdict on the item, as a V16 Authority left them.
    f.db.prepare(`INSERT INTO authority_trigger_runs_v1 (run_id, trigger, event_ref, organization_id, principal_id, membership_id, scope_kind, state, attempts,
      result_json, result_sha256, created_at, updated_at) VALUES ('run_leftover-sweep', 'sweep', 'sweep_leftover', ?, ?, ?, 'mine', 'done', 1, '{}', ?, ?, ?)`)
      .run(f.owner.organization_id, f.owner.principal_id, f.owner.membership_id, canonicalSha256({}), at, at);
    f.db.prepare("UPDATE authority_impact_items_v1 SET checked_verdict='changed', checked_by=?, checked_at=?, checked_run_id='run_leftover-sweep' WHERE item_id=?").run(f.mina, at, f.itemId);
    expect(f.items.read(f.itemId)).toEqual(before);
    expect(f.items.forRun(f.run.run_id)).toEqual([before]);
    expect(before).not.toHaveProperty('check');
  });

  it('finds items by person and by record', async () => {
    const f = await sentItemFixture();
    const org = f.owner.organization_id;
    expect(ids(f.items.involving(org, f.mina, { states: ['open'], limit: 10 }))).toEqual([f.itemId]);
    expect(ids(f.items.involving(org, ARI, { states: ['open'], limit: 10 }))).toEqual([f.itemId]);
    expect(f.items.involving(org, f.rafael, { states: ['unsent', 'open', 'done', 'not_relevant'], limit: 10 })).toEqual([]);
    expect(f.items.involving(org, f.mina, { states: ['done', 'not_relevant'], limit: 10 })).toEqual([]);
    expect(f.items.involving('org_other', f.mina, { states: ['open'], limit: 10 })).toEqual([]);
    expect(ids(f.items.forRecords([f.recordSha256], { states: ['open'], limit: 10 }))).toEqual([f.itemId]);
    expect(f.items.forRecords([], { states: ['open'], limit: 10 })).toEqual([]);
  });

  it('lists an unsent or open item as orphaned only once its approver and its owner are both inactive', async () => {
    const f = await doneRunWithItems(['46', '47']);
    const org = f.owner.organization_id;
    const [mine, rafaels] = f.items.forRun(f.run.run_id);
    f.items.send({ run_id: f.run.run_id, by: ARI, command_id: 'cmd-1', choices: [{ item_id: mine!.item_id, include: true, owner_membership_id: f.mina }, { item_id: rafaels!.item_id, include: true, owner_membership_id: f.rafael }] });
    expect(f.items.orphaned(org, { limit: 10 })).toEqual([]);
    f.revoke(MINA);
    expect(f.items.orphaned(org, { limit: 10 })).toEqual([]);
    f.revokeReviewer();
    expect(ids(f.items.orphaned(org, { limit: 10 }))).toEqual([mine!.item_id]);
    expect(f.items.orphaned('org_other', { limit: 10 })).toEqual([]);
    expect(f.items.setState(mine!.item_id, 'done', ARI)).toMatchObject({ state: 'done' });
    expect(f.items.orphaned(org, { limit: 10 })).toEqual([]);
  });

  it('pages the items of several decisions oldest first', async () => {
    const f = await finishedRunsFixture([['46', '47'], ['48', '49']]);
    const records = f.finished.map(run => run.record_sha256!);
    const all = f.items.forRecords(records, { states: ['unsent'], limit: 10 });
    expect(all.map(row => row.pointer.ticket_id).slice(0, 2).sort()).toEqual(['46', '47']);
    expect(all.map(row => [row.created_at, row.item_id])).toEqual(all.map(row => [row.created_at, row.item_id]).sort());
    const first = f.items.forRecords(records, { states: ['unsent'], limit: 3 });
    const last = first[first.length - 1]!;
    const second = f.items.forRecords(records, { states: ['unsent'], limit: 3, after: { created_at: last.created_at, item_id: last.item_id } });
    expect(ids([...first, ...second])).toEqual(ids(all));
    expect(second).toHaveLength(1);
    expect(f.items.forRecords([records[1]!], { states: ['unsent'], limit: 10 }).map(row => row.pointer.ticket_id).sort()).toEqual(['48', '49']);
    expect(f.items.forRecords(records, { states: ['open'], limit: 10 })).toEqual([]);
    expect(f.items.forRecords(records, { states: ['unsent'], limit: 0 })).toEqual([]);
  });

  it('finds the items someone else moved, newest move first by the latest such move, a page at a time (Ask timeline v1, C2)', async () => {
    const f = await finishedRunsFixture([['46', '47', '48'], ['49']]);
    const org = f.owner.organization_id;
    const records = f.finished.map(run => run.record_sha256!);
    const [first, second, third] = f.items.forRun(f.finished[0]!.run_id);
    const [other] = f.items.forRun(f.finished[1]!.run_id);
    const update = (set: string, itemId: string, ...args: unknown[]) => f.db.prepare(`UPDATE authority_impact_items_v1 SET ${set} WHERE item_id=?`).run(...args, itemId);
    const sent = (itemId: string, at: string) => update("state='open', sent_at=?, send_command_id='cmd', send_included=1", itemId, at);
    // Ari sent the first decision's three items at 09:00 and the other's at 09:30. Mina closed the first at 10:00; Rafael took
    // the second at 11:00; Mina's close of the third is stored in a form the store never writes; Ari closed the other at 12:00.
    for (const item of [first!, second!, third!]) sent(item.item_id, '2026-10-08T09:00:00.000Z');
    sent(other!.item_id, '2026-10-08T09:30:00.000Z');
    update("state='done', state_set_by=?, state_set_at='2026-10-08T10:00:00.000Z'", first!.item_id, f.mina);
    update("owner_membership_id=?, owner_match='reassigned', owner_set_by=?, owner_set_at='2026-10-08T11:00:00.000Z'", second!.item_id, f.rafael, f.rafael);
    update("state='done', state_set_by=?, state_set_at='2026-10-08 13:00:00'", third!.item_id, f.mina);
    update("state='done', state_set_by=?, state_set_at='2026-10-08T12:00:00.000Z'", other!.item_id, ARI);
    const moved = (membership: string, options: Parameters<typeof f.items.movedByOthers>[3] = { limit: 10 }, of: typeof records = records) =>
      f.items.movedByOthers(org, membership, of, options).map(entry => [entry.row.item_id, entry.moved_at]);
    // To Ari, his own sends and close are no move; Mina's close stored in another form is none either.
    expect(moved(ARI)).toEqual([[second!.item_id, '2026-10-08T11:00:00.000Z'], [first!.item_id, '2026-10-08T10:00:00.000Z']]);
    // To Mina, Ari's sends and close are moves, and her own are not: a tie goes by item id.
    const tied = [first!.item_id, third!.item_id].sort().map(id => [id, '2026-10-08T09:00:00.000Z']);
    const mina = [[other!.item_id, '2026-10-08T12:00:00.000Z'], [second!.item_id, '2026-10-08T11:00:00.000Z'], ...tied];
    expect(moved(f.mina)).toEqual(mina);
    // A page at a time: each after the last entry of the one before.
    const page = moved(f.mina, { limit: 3 });
    expect(page).toEqual(mina.slice(0, 3));
    expect(moved(f.mina, { limit: 3, after: { moved_at: page[2]![1]!, item_id: page[2]![0]! } })).toEqual(mina.slice(3));
    expect(moved(f.mina, { limit: 10 }, [records[0]!])).toEqual(mina.slice(1));
    expect(f.items.movedByOthers(org, f.mina, records, { limit: 1 })[0]!.row).toEqual(f.items.read(other!.item_id));
    expect(f.items.movedByOthers('org_other', f.mina, records, { limit: 10 })).toEqual([]);
    expect(f.items.movedByOthers(org, f.mina, [], { limit: 10 })).toEqual([]);
    expect(f.items.movedByOthers(org, f.mina, records, { limit: 0 })).toEqual([]);
  });

  it('pages every item of the organization oldest first, and none of another (ADR-0040)', async () => {
    const f = await finishedRunsFixture([['46', '47'], ['48', '49']]);
    const org = f.owner.organization_id;
    const all = f.items.inOrganization(org, { states: ['unsent'], limit: 10 });
    expect(ids(all)).toEqual(ids(f.items.forRecords(f.finished.map(run => run.record_sha256!), { states: ['unsent'], limit: 10 })));
    expect(all).toHaveLength(4);
    const first = f.items.inOrganization(org, { states: ['unsent'], limit: 3 });
    const last = first[first.length - 1]!;
    const second = f.items.inOrganization(org, { states: ['unsent'], limit: 3, after: { created_at: last.created_at, item_id: last.item_id } });
    expect(ids([...first, ...second])).toEqual(ids(all));
    expect(f.items.inOrganization(org, { states: ['open'], limit: 10 })).toEqual([]);
    expect(f.items.inOrganization(org, { states: [], limit: 10 })).toEqual([]);
    expect(f.items.inOrganization(org, { states: ['unsent'], limit: 0 })).toEqual([]);
    expect(f.items.inOrganization('org_other', { states: ['unsent'], limit: 10 })).toEqual([]);
  });
});
