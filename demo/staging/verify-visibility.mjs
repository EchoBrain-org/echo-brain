import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const origin = 'https://authority-staging.echobrain.org';
const directory = fileURLToPath(new URL('../meetings/', import.meta.url));
const fixtures = readdirSync(directory).filter(name => name.endsWith('.json')).sort()
  .map(name => JSON.parse(readFileSync(join(directory, name), 'utf8')));

class CheckFailed extends Error {}
function check(ok, reason) {
  if (!ok) throw new CheckFailed(reason);
}

function fourDistinct(ids, pattern) {
  return Array.isArray(ids) && ids.length === 4 && new Set(ids).size === 4 &&
    ids.every(id => typeof id === 'string' && pattern.test(id));
}

export function verifyVisibility(step, input, run) {
  const who = run(['status']);
  check(who.status === 0, 'Could not check the installed client.');
  const account = JSON.parse(who.stdout);
  const employee = step === 'employee';
  const source = account.client_build?.source_sha;
  check(account.signed_in === true && account.connected_authority === origin && typeof account.membership_id === 'string' && account.membership_id &&
    account.membership_type === (employee ? 'employee' : 'owner') &&
    account.client_build?.source_kind === 'materialized-commit' && /^[a-f0-9]{40}$/.test(source),
    'Use the release-installed client signed in to staging with the expected role.');
  const project = step === 'pin' ? input : input.project;
  check(typeof project === 'string' && /^prj_[0-9a-f-]{36}$/.test(project), 'Expected the staging project ID.');
  const bound = ['--expected-membership-id', account.membership_id, '--expected-authority', origin];
  const read = (...args) => {
    const response = run([...args, ...bound]);
    check(response.status === 0, 'The Person read failed. Check your session and rerun.');
    const body = JSON.parse(response.stdout);
    check(body.ok === true, 'The Person read did not succeed.');
    return body.result;
  };
  const reviews = request => read('reviews', '--request', JSON.stringify({ schema_version: 1, ...request }));
  const checkIds = ids => check(fourDistinct(ids, /^apr_[a-f0-9]{64}$/), 'Expected four distinct original approvals.');

  if (step === 'pin') {
    const page = reviews({ operation: 'reviews' });
    check(fixtures.length === 4 && page.next_cursor === null && page.reviews.length === 4,
      'Pin exactly four original reviews before approving or replaying any meeting.');
    const approvals = fixtures.map((fixture, index) => {
      const review = page.reviews.find(item => item.title === fixture.title && item.meeting_at === fixture.time.actual_start_at);
      check(review?.status === 'pending', `Original meeting ${index + 1} is missing or already decided.`);
      return review.approval_id;
    });
    checkIds(approvals);
    return { kind: 'staging-review-pin-v1', source, project, owner: account.membership_id, approvals };
  }

  check(input.source === source && typeof input.owner === 'string' && input.owner && (employee ? input.owner !== account.membership_id : input.owner === account.membership_id),
    'The release or account does not match the handoff.');
  const listed = read('records', '--limit', '100').records;
  if (step === 'owner') {
    check(input.kind === 'staging-review-pin-v1', 'Use the original review pin file.');
    checkIds(input.approvals);
    const page = reviews({ operation: 'reviews' });
    check(page.next_cursor === null && page.reviews.length === 4 &&
      input.approvals.every(id => page.reviews.some(row => row.approval_id === id)),
      'Original meeting check failed. The original set of four reviews has changed.');
    const digests = input.approvals.map((approval_id, index) => {
      const view = reviews({ operation: 'review_open', approval_id });
      const target = ids => Array.isArray(ids) && (index === 3 ? ids.length === 0 : ids.length === 1 && ids[0] === project);
      const expected = item => target(item.project_ids) && !item.private;
      const failure = `Original meeting ${index + 1} must be approved entirely for ${index === 3 ? 'Only me' : 'the selected project'}.`;
      check(view.review?.approval_id === approval_id && view.review.status === 'approved' &&
        view.items.length > 0 && view.items.every(expected) && view.records.length === 1 && expected(view.records[0]), failure);
      const record = listed.find(item => item.approval_id === view.records[0].approval_id);
      check(record && target(record.audience_project_ids) && target(record.association_project_ids) &&
        record.cited.policy_id === (index === 3 ? 'restricted-reviewer-person-v2' : 'project-members-readable-person-v1'), failure);
      return record.record_sha256;
    });
    check(fourDistinct(digests, /^sha256:[a-f0-9]{64}$/), 'Expected four distinct approved records.');
    return { kind: 'staging-audiences-v1', source, project, owner: input.owner, digests, employee_access: 'untested' };
  }

  check(employee && input.kind === 'staging-audiences-v1' && fourDistinct(input.digests, /^sha256:[a-f0-9]{64}$/),
    'Use the proof from the owner check.');
  const [first, second, third, restricted] = input.digests;
  for (const digest of [first, second, third]) {
    check(listed.some(item => item.record_sha256 === digest && item.audience_project_ids.includes(project)),
      'The employee cannot list all three shared records.');
    const opened = read('records', '--record-sha256', digest, '--brief');
    check(opened.record_sha256 === digest, 'The employee did not open the expected record.');
  }
  check(!listed.some(item => item.record_sha256 === restricted), 'The employee can list the private record.');
  const denied = run(['records', '--record-sha256', restricted, '--brief', ...bound]);
  const error = denied.status === 1 && !denied.stdout && JSON.parse(denied.stderr);
  check(error?.ok === false && error.action === 'records' && error.code === 'not_found',
    'The employee read did not return not_found for the private record.');
  return { employee_access: 'verified' };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const [step, input, output, extra] = process.argv.slice(2);
    check(['pin', 'owner', 'employee'].includes(step) && input && !extra && Boolean(output) === (step !== 'employee'),
      'Use pin <project-id> <new-pin-file>, owner <pin-file> <new-proof-file>, or employee <proof-file>.');
    const cli = join(homedir(), 'Library/Application Support/ECHO/cli/bin/echo-brain');
    const result = verifyVisibility(step, step === 'pin' ? input : JSON.parse(readFileSync(input, 'utf8')),
      args => spawnSync(cli, ['person', ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 60_000 }));
    if (output) writeFileSync(output, JSON.stringify(result) + '\n', { mode: 0o600, flag: 'wx' });
    console.log(JSON.stringify({ step, ok: true, employee_access: result.employee_access ?? 'untested' }));
  } catch (error) {
    console.error(error instanceof CheckFailed ? error.message : 'Verification failed. Check the private files and installed Person client.');
    process.exitCode = 1;
  }
}
