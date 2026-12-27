import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { verifyVisibility } from '../../demo/staging/verify-visibility.mjs';

const project = 'prj_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const meetings = readdirSync('demo/meetings').filter(file => file.endsWith('.json')).sort().map(file => {
  const { title, time } = JSON.parse(readFileSync(`demo/meetings/${file}`, 'utf8'));
  return { title, meeting_at: time.actual_start_at };
});
const sha = (index: number) => `sha256:${String(index).repeat(64)}`;

function rehearsal() {
  const approvals = meetings.map((meeting, index) => ({
    ...meeting, approval_id: 'apr_' + sha(index).slice(7), status: 'pending',
    items: [{ project_ids: (index === 3 ? [] : [project]) as string[] | null, private: false }],
    records: [{ approval_id: 'apr_' + sha(index + 4).slice(7), project_ids: index === 3 ? [] : [project] }],
  }));
  const records = approvals.map((review, i) => ({
    approval_id: review.records[0]!.approval_id, record_sha256: sha(i),
    audience_project_ids: review.records[0]!.project_ids, association_project_ids: review.records[0]!.project_ids,
    cited: { policy_id: i === 3 ? 'restricted-reviewer-person-v2' : 'project-members-readable-person-v1' },
  }));
  const owner = { signed_in: true, membership_type: 'owner', membership_id: 'mem_owner', connected_authority: 'https://authority-staging.echobrain.org', client_build: { source_sha: 'f'.repeat(40), source_kind: 'materialized-commit' } };
  const employee = { ...owner, membership_type: 'employee', membership_id: 'mem_employee' };
  const access = { denied: 'not_found', leakOnOpen: false, employeeRecords: records.slice(0, 3) };
  const run = (who: typeof owner) => (args: string[]) => {
    if (args[0] === 'status') return { status: 0, stdout: JSON.stringify(who) };
    expect(args).toEqual(expect.arrayContaining(['--expected-membership-id', who.membership_id, '--expected-authority', owner.connected_authority]));
    const ok = (result: unknown) => ({ status: 0, stdout: JSON.stringify({ ok: true, result }) });
    if (args[0] === 'reviews') {
      const request = JSON.parse(args[args.indexOf('--request') + 1]!);
      if (request.operation === 'reviews') return ok({ reviews: approvals, next_cursor: null });
      expect(request.operation).toBe('review_open');
      const review = approvals.find(r => r.approval_id === request.approval_id);
      return ok({ review, records: review?.records, items: review?.items });
    }
    expect(args[0]).toBe('records');
    const visible = who === owner ? records : access.employeeRecords;
    if (!args.includes('--brief')) return ok({ records: visible });
    const record = visible.find(r => args.includes(r.record_sha256));
    if (!record && access.leakOnOpen) return ok({ record_sha256: records[3]!.record_sha256 });
    if (record) return ok({ record_sha256: record.record_sha256 });
    return { status: 1, stdout: '', stderr: JSON.stringify({ ok: false, action: 'records', code: access.denied }) };
  };
  const pin = verifyVisibility('pin', project, run(owner));
  approvals.forEach(a => { a.status = 'approved'; });
  return { approvals, records, owner, employee, access, run, pin, confirm: () => verifyVisibility('owner', pin, run(owner)) };
}

describe('four original staging meetings', () => {
  it('requires a separate employee to open all three shared records and get not_found for the fourth', () => {
    const r = rehearsal();
    const proof = r.confirm();
    expect(proof.employee_access).toBe('untested');
    expect(JSON.stringify(proof)).not.toContain(meetings[3]!.title);
    expect(verifyVisibility('employee', proof, r.run(r.employee)).employee_access).toBe('verified');
  });

  it('cannot pin a decided review or a set with a replay', () => {
    const r = rehearsal();
    const pin = () => verifyVisibility('pin', project, r.run(r.owner));
    expect(pin).toThrow('already decided');
    r.approvals.forEach(a => { a.status = 'pending'; });
    r.approvals.push({ ...r.approvals[0]!, approval_id: 'apr_' + '9'.repeat(64) });
    expect(pin).toThrow('exactly four');
  });

  it('refuses the owner, a different build or a different owner session', () => {
    const r = rehearsal();
    const proof = r.confirm();
    expect(() => verifyVisibility('employee', proof, r.run(r.owner))).toThrow('expected role');
    r.employee.client_build = { ...r.employee.client_build, source_sha: 'a'.repeat(40) };
    expect(() => verifyVisibility('employee', proof, r.run(r.employee))).toThrow('does not match');
    r.owner.membership_id = 'mem_other';
    expect(r.confirm).toThrow('does not match');
  });

  it('rejects an unverified checkout at the expected commit', () => {
    const r = rehearsal();
    const proof = r.confirm();
    r.employee.client_build = { ...r.employee.client_build, source_kind: 'worktree-head-unverified' };
    expect(() => verifyVisibility('employee', proof, r.run(r.employee))).toThrow('release-installed');
  });

  it('rejects a fifth review added after pinning', () => {
    const r = rehearsal();
    r.approvals.push({ ...r.approvals[0]!, approval_id: 'apr_' + '9'.repeat(64) });
    expect(r.confirm).toThrow('original set');
  });

  it('requires both list and direct access checks and rejects an inconclusive denial', () => {
    const r = rehearsal();
    const proof = r.confirm();
    const check = () => verifyVisibility('employee', proof, r.run(r.employee));
    r.access.leakOnOpen = true;
    expect(check).toThrow('not_found');
    r.access.leakOnOpen = false;
    r.access.denied = 'unavailable';
    expect(check).toThrow('not_found');
    r.access.employeeRecords = r.records;
    expect(check).toThrow('can list the private');
    r.access.employeeRecords = r.records.slice(1, 3);
    expect(check).toThrow('cannot list all three');
  });

  it.each(['private', 'copy', 'mixed', 'locked', 'exposed', 'dropped', 'pending', 'wrong project', 'wrong policy'])(
    'rejects a %s result on the original reviews', change => {
      const r = rehearsal();
      const first = r.approvals[0]!;
      if (change === 'private') for (const a of r.approvals) { a.items[0]!.project_ids = []; a.records[0]!.project_ids = []; }
      if (change === 'copy') first.approval_id = 'apr_' + '9'.repeat(64);
      if (change === 'mixed') first.items.push({ project_ids: [], private: false });
      if (change === 'locked') first.items[0]!.private = true;
      if (change === 'exposed') r.records[3]!.audience_project_ids = [project];
      if (change === 'dropped') first.items[0]!.project_ids = null;
      if (change === 'pending') first.status = 'publishing';
      if (change === 'wrong project') r.records[0]!.association_project_ids = [];
      if (change === 'wrong policy') r.records[0]!.cited.policy_id = 'restricted-reviewer-person-v2';
      expect(r.confirm).toThrow('Original meeting');
    });
});
