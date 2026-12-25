import { randomUUID } from 'node:crypto';
import { canonicalSha256, type Sha256Digest } from '@echo-brain/federation-protocol';
import { approvalRecordIdV2 } from '@echo-brain/organization-protocol';
import { describe, expect, it, vi } from 'vitest';
import { enqueueApprovedRecordRunV1, SqliteTriggerRunsV1 } from '../src/adapters/persistence/sqlite/trigger-runs-v1.js';
import { approvalCoreFixture } from './fixtures/approval-core.js';
import { approvedRunFixture } from './fixtures/trigger-runs.js';

const signal = () => new AbortController().signal;
const NOW = '2026-10-07T10:00:00.000Z';
/** A stored result; the store never reads inside it. */
const card = () => ({ json: '{"schema_version":1}', sha256: canonicalSha256({ schema_version: 1 }) });

describe('SQLite trigger runs v1', () => {
  it('enqueues exactly one pending run per approved record through the publisher hook', async () => {
    const f = await approvedRunFixture();
    await f.core.processing.recoverV4Appends(signal());
    expect(f.db.prepare('SELECT trigger, event_ref, state FROM authority_trigger_runs_v1').all()).toEqual([
      { trigger: 'approved_record', event_ref: f.recordApprovalId, state: 'pending' },
    ]);
  });

  it('enqueues one run per record of a decision, each keyed by its record approval id', async () => {
    const f = await approvalCoreFixture();
    const runs = new SqliteTriggerRunsV1(f.db);
    const events: string[] = [];
    f.core.decide('desktop', f.approve({ routes: f.routes(id => ({ 'decision-1': [f.projectA], 'act-1': [f.projectA, f.projectB], 'act-2': [] })[id] ?? null) }), () => f.session);
    const enqueue = enqueueApprovedRecordRunV1(runs);
    await f.publisher((tx, event) => { enqueue(tx, event); events.push(event.approval_id); }).appendFinalizedApprovalsToV4(signal());
    const records = (JSON.parse(f.receipt()!) as { records: { approval_id: string; record_sha256: string }[] }).records;
    expect(records).toHaveLength(3);
    expect(events).toEqual(records.map(record => record.approval_id));
    expect(f.db.prepare('SELECT event_ref, record_sha256, state FROM authority_trigger_runs_v1 ORDER BY rowid').all())
      .toEqual(records.map(record => ({ event_ref: record.approval_id, record_sha256: record.record_sha256, state: 'pending' })));
    expect(records.map(record => record.approval_id)).toEqual([[f.projectA], [f.projectA, f.projectB], []].map(projects => approvalRecordIdV2(f.approvalId, projects)));
    // Retries change nothing: the receipt is written, and each record's run already exists.
    await f.publisher(enqueueApprovedRecordRunV1(runs)).recoverV4Appends(signal());
    expect(f.db.prepare('SELECT count(*) FROM authority_trigger_runs_v1').pluck().get()).toBe(3);
    // Each record's siblings are the decision's other records.
    const digests = records.map(record => record.record_sha256 as Sha256Digest);
    for (const digest of digests) expect([...runs.siblingRecords(f.person, digest)].sort()).toEqual(digests.filter(other => other !== digest).sort());
    expect(runs.siblingRecords({ ...f.person, membership_id: 'mem_00000000-0000-4000-8000-0000000000e2' }, digests[0]!)).toEqual([]);
    expect(runs.siblingRecords(f.person, canonicalSha256('unknown record') as Sha256Digest)).toEqual([]);
  });

  it('a run of an approval with one record has no siblings', async () => {
    const f = await approvedRunFixture();
    expect(f.runs.siblingRecords(f.owner, f.recordSha256)).toEqual([]);
  });

  it('refuses a run for a record its approval did not publish, or under another record\'s id', async () => {
    const f = await approvalCoreFixture();
    f.core.decide('desktop', f.approve({ routes: f.routes(id => id === 'act-2' ? [f.projectA] : []) }), () => f.session);
    await f.publisher(null).appendFinalizedApprovalsToV4(signal());
    const [first, second] = (JSON.parse(f.receipt()!) as { records: { approval_id: string; record_sha256: string }[] }).records;
    const insert = (event_ref: string, record_sha256: string, trigger = 'approved_record') => () => f.db.prepare(`INSERT INTO authority_trigger_runs_v1
      (run_id, trigger, event_ref, organization_id, principal_id, membership_id, record_sha256, state, attempts, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?)`).run(`run_${randomUUID()}`, trigger, event_ref, f.person.organization_id, f.person.principal_id, f.person.membership_id, record_sha256, NOW, NOW);
    expect(insert(first!.approval_id, second!.record_sha256)).toThrow('approved-record run needs its published approval');
    expect(insert(f.approvalId, first!.record_sha256)).toThrow('approved-record run needs its published approval');
    expect(insert(first!.approval_id, canonicalSha256('another record'))).toThrow('approved-record run needs its published approval');
    // No other kind of run exists, so none is spared that check.
    expect(insert(first!.approval_id, first!.record_sha256, 'sweep')).toThrow('CHECK constraint failed');
    insert(first!.approval_id, first!.record_sha256)();
    insert(second!.approval_id, second!.record_sha256)();
    expect(() => f.db.prepare('UPDATE authority_trigger_runs_v1 SET record_sha256=?').run(canonicalSha256('another record'))).toThrow('identity is immutable');
    expect(() => f.db.prepare('UPDATE authority_trigger_runs_v1 SET record_sha256=NULL').run()).toThrow(/NOT NULL|immutable/u);
    expect(f.db.prepare('SELECT count(*) FROM authority_trigger_runs_v1').pluck().get()).toBe(2);
  });

  it('recovers a crash after record append with exactly one enqueued run, while rejection enqueues none', async () => {
    const f = await approvalCoreFixture();
    const runs = new SqliteTriggerRunsV1(f.db);
    const hook = enqueueApprovedRecordRunV1(runs);
    f.core.decide('desktop', f.approve(), () => f.session);
    const crash = f.publisher(hook, undefined, { append: async input => {
      await f.context.record_append.append(input);
      throw new Error('crash after append');
    } });
    await expect(crash.appendFinalizedApprovalsToV4(signal())).rejects.toThrow('crash after append');
    expect(f.db.prepare('SELECT count(*) FROM authority_trigger_runs_v1').pluck().get()).toBe(0);
    await f.publisher(hook).recoverV4Appends(signal());
    await f.publisher(hook).recoverV4Appends(signal());
    expect(f.db.prepare('SELECT trigger, event_ref, state FROM authority_trigger_runs_v1').all()).toEqual([
      { trigger: 'approved_record', event_ref: approvalRecordIdV2(f.approvalId, []), state: 'pending' },
    ]);

    const rejected = await approvalCoreFixture();
    rejected.core.decide('desktop', rejected.reject(), () => rejected.session);
    await rejected.publisher(enqueueApprovedRecordRunV1(new SqliteTriggerRunsV1(rejected.db))).recoverV4Appends(signal());
    expect(rejected.db.prepare('SELECT count(*) FROM authority_trigger_runs_v1').pluck().get()).toBe(0);
  });

  it('refuses a run for an approval that has no receipt', async () => {
    const f = await approvalCoreFixture();
    const digest = canonicalSha256('unpublished record') as Sha256Digest;
    expect(() => f.db.prepare(`INSERT INTO authority_trigger_runs_v1
      (run_id, trigger, event_ref, organization_id, principal_id, membership_id, record_sha256, state, attempts, created_at, updated_at)
      VALUES ('run_unpublished', 'approved_record', 'apr_unpublished', ?, ?, ?, ?, 'pending', 0, '2026-10-07T10:00:00.000Z', '2026-10-07T10:00:00.000Z')`)
      .run(f.person.organization_id, f.person.principal_id, f.person.membership_id, digest)).toThrow('needs its published approval');
  });

  it('lists every run and every review past a hundred: neither list has a count of its own', async () => {
    const f = await approvedRunFixture({ runs: 105 });
    expect(f.runs.list(f.owner)).toHaveLength(105);
    expect(f.core.proposals(f.person)).toHaveLength(105);
    expect(f.core.proposalStatuses(f.person)).toHaveLength(105);
    expect(f.runs.list(f.owner, 3)).toHaveLength(3);
  }, 60_000);

  it('keeps result and error fields confined to their matching states', async () => {
    const f = await approvedRunFixture();
    const run = f.runs.list(f.owner, 1)[0]!;
    expect(() => f.db.prepare("UPDATE authority_trigger_runs_v1 SET result_json='{}', result_sha256=? WHERE run_id=?")
      .run(canonicalSha256({}), run.run_id)).toThrow();
    expect(() => f.db.prepare("UPDATE authority_trigger_runs_v1 SET error_code='unavailable' WHERE run_id=?").run(run.run_id)).toThrow();
  });

  it('claims once, and fences other people and a second live run', async () => {
    const f = await approvedRunFixture({ runs: 2 });
    const [first, second] = f.runs.list(f.owner, 10);
    expect(first).toBeDefined(); expect(second).toBeDefined();
    expect(f.runs.claim(f.stranger, first!.run_id)).toBe('not_found');
    expect(f.runs.claim(f.owner, first!.run_id)).toBe('claimed');
    expect(f.runs.claim(f.owner, first!.run_id)).toBe('running');
    expect(f.runs.claim(f.owner, second!.run_id)).toBe('busy');
    expect(f.runs.read(f.owner, second!.run_id)).toMatchObject({ state: 'pending' });
  });

  it('queues again at start-up only what the last process left running, and counts no attempt for it', async () => {
    const f = await approvedRunFixture({ runs: 4 });
    const [done, failed, waiting, running] = f.runs.list(f.owner).map(run => run.run_id) as [string, string, string, string];
    f.runs.claim(f.owner, done); f.runs.finish(done, card());
    f.runs.claim(f.owner, failed); f.runs.fail(failed, 'research_failed');
    f.runs.claim(f.owner, running); f.runs.release(running, { counted: true, exhausted: 'timed_out' });
    f.runs.claim(f.owner, running);
    const untouched = () => [done, failed, waiting].map(run => f.runs.read(f.owner, run));
    const before = untouched();
    expect(before.map(run => run!.state)).toEqual(['done', 'failed', 'pending']);
    f.advance(1_000);
    f.runs.requeueInterrupted();
    expect(untouched()).toEqual(before);
    expect(f.runs.read(f.owner, running)).toMatchObject({ state: 'pending', attempts: 1, error_code: null });
    expect(f.runs.claim(f.owner, running)).toBe('claimed');
  });

  it('names the person\'s oldest queued impact check by created_at, then run id: pending, and nothing else', async () => {
    const f = await approvalCoreFixture();
    const runs = new SqliteTriggerRunsV1(f.db);
    f.core.decide('desktop', f.approve({ routes: f.routes(id => ({ 'decision-1': [f.projectA], 'act-1': [f.projectA, f.projectB], 'act-2': [] })[id] ?? null) }), () => f.session);
    await f.publisher(null).appendFinalizedApprovalsToV4(signal());
    const [first, second, third] = (JSON.parse(f.receipt()!) as { records: { approval_id: string; record_sha256: string }[] }).records;
    // Each record's check, queued under an id and at a time the test picks.
    const queue = (run_id: string, record: { approval_id: string; record_sha256: string }, at: string) => f.db.prepare(`INSERT INTO authority_trigger_runs_v1
      (run_id, trigger, event_ref, organization_id, principal_id, membership_id, record_sha256, state, attempts, created_at, updated_at)
      VALUES (?, 'approved_record', ?, ?, ?, ?, ?, 'pending', 0, ?, ?)`).run(run_id, record.approval_id, f.person.organization_id, f.person.principal_id, f.person.membership_id, record.record_sha256, at, at);
    const next = () => runs.nextQueued(f.person)?.run_id;
    expect(next()).toBeUndefined();
    queue('run_zzzz', first!, NOW);
    queue('run_aaaa', second!, '2026-10-07T10:05:00.000Z');
    expect(next()).toBe('run_zzzz');                                        // the oldest, though a newer one has the lower id
    queue('run_mmmm', third!, NOW);
    expect(next()).toBe('run_mmmm');                                        // queued at the same time: the lower id
    expect(runs.nextQueued({ ...f.person, membership_id: 'mem_00000000-0000-4000-8000-0000000000f2' })).toBeUndefined();
    expect(runs.claim(f.person, 'run_mmmm')).toBe('claimed');
    expect(next()).toBe('run_zzzz');                                        // a live attempt is not queued
    runs.finish('run_mmmm', card());
    expect(runs.claim(f.person, 'run_zzzz')).toBe('claimed');
    expect(runs.fail('run_zzzz', 'research_failed')).toBe(true);
    expect(next()).toBe('run_aaaa');
    expect(runs.retry(f.person, 'run_zzzz')).toBe(true);
    expect(next()).toBe('run_zzzz');
  });

  it('fails after three counted attempts and retries with attempts reset', async () => {
    const f = await approvedRunFixture();
    const run = f.runs.list(f.owner, 1)[0]!;
    for (let attempt = 1; attempt <= 3; attempt++) {
      expect(f.runs.claim(f.owner, run.run_id)).toBe('claimed');
      f.runs.release(run.run_id, { counted: true, exhausted: 'timed_out' });
      if (attempt < 3) expect(f.runs.read(f.owner, run.run_id)).toMatchObject({ state: 'pending', attempts: attempt });
    }
    expect(f.runs.read(f.owner, run.run_id)).toMatchObject({ state: 'failed', attempts: 3, error_code: 'timed_out' });
    expect(f.runs.retry(f.stranger, run.run_id)).toBe(false);
    expect(f.runs.retry(f.owner, run.run_id)).toBe(true);
    expect(f.runs.read(f.owner, run.run_id)).toMatchObject({ state: 'pending', attempts: 0, error_code: null });
  });

  it('retries only a failed run: one that waits, runs or is done stays as it is', async () => {
    const f = await approvedRunFixture();
    const { run_id } = f.runs.list(f.owner, 1)[0]!;
    const refused = (state: string) => {
      const before = f.runs.read(f.owner, run_id);
      expect(before).toMatchObject({ state });
      f.advance(1_000);
      expect(f.runs.retry(f.owner, run_id)).toBe(false);
      expect(f.runs.read(f.owner, run_id)).toEqual(before);
    };
    refused('pending');
    f.runs.claim(f.owner, run_id);
    refused('running');
    f.runs.finish(run_id, card());
    refused('done');
  });

  it('lets only a running run be released, failed or finished, and calls the finishing callback for no other', async () => {
    const f = await approvedRunFixture();
    const { run_id } = f.runs.list(f.owner, 1)[0]!;
    const then = vi.fn();
    const refused = () => {
      const before = f.runs.read(f.owner, run_id);
      f.advance(1_000);
      f.runs.release(run_id, { counted: true, exhausted: 'timed_out' });
      expect(f.runs.fail(run_id, 'research_failed')).toBe(false);
      expect(() => f.runs.finish(run_id, card(), then)).toThrow('Only a running trigger run can finish');
      expect(f.runs.read(f.owner, run_id)).toEqual(before);
    };
    refused();                                                              // pending
    f.runs.claim(f.owner, run_id); f.runs.fail(run_id, 'no_access');
    refused();                                                              // failed
    f.runs.retry(f.owner, run_id); f.runs.claim(f.owner, run_id); f.runs.finish(run_id, card());
    refused();                                                              // done
    expect(then).not.toHaveBeenCalled();
  });

  it('refuses an approved-record row without its record, by its insert trigger', async () => {
    const f = await approvedRunFixture();
    expect(() => f.db.prepare(`INSERT INTO authority_trigger_runs_v1 (run_id, trigger, event_ref, organization_id, principal_id, membership_id, state, attempts, created_at, updated_at)
      VALUES ('run_badimpact', 'approved_record', 'apr_without_record', ?, ?, ?, 'pending', 0, ?, ?)`).run(f.person.organization_id, f.person.principal_id, f.person.membership_id, NOW, NOW))
      .toThrow('approved-record run needs its published approval');
  });

  it('commits a finishing callback with the run, and undoes the finish when the callback throws', async () => {
    const f = await approvedRunFixture();
    const run = f.runs.list(f.owner, 1)[0]!;
    f.runs.claim(f.owner, run.run_id);
    expect(() => f.runs.finish(run.run_id, card(), () => { throw new Error('items refused'); })).toThrow('items refused');
    expect(f.runs.read(f.owner, run.run_id)).toMatchObject({ state: 'running', result_json: null });
    const seen: unknown[] = [];
    f.runs.finish(run.run_id, card(), transaction => {
      seen.push([transaction === f.db, transaction.inTransaction, transaction.prepare('SELECT state FROM authority_trigger_runs_v1 WHERE run_id=?').pluck().get(run.run_id)]);
    });
    expect(seen).toEqual([[true, true, 'done']]);
  });

  it('finds the impact runs of records, and any run by id', async () => {
    const f = await approvedRunFixture({ runs: 2 });
    const impact = f.runs.list(f.owner, 10);
    expect(impact.map(row => row.trigger)).toEqual(['approved_record', 'approved_record']);
    expect(f.runs.read(f.stranger, impact[0]!.run_id)).toBeUndefined();
    expect(f.runs.readUnfenced(impact[0]!.run_id)).toMatchObject({ run_id: impact[0]!.run_id, actor: f.owner, record_sha256: impact[0]!.record_sha256 });
    expect(f.runs.readUnfenced('run_missing')).toBeUndefined();
    expect(f.runs.impactRunsFor([f.recordSha256]).map(row => row.event_ref)).toEqual([f.recordApprovalId]);
    expect(f.runs.impactRunsFor(impact.map(row => row.record_sha256)).map(row => row.run_id).sort()).toEqual(impact.map(row => row.run_id).sort());
    expect(f.runs.impactRunsFor([])).toEqual([]);
  });
});
