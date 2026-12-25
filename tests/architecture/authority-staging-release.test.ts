import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import * as releaseTool from '../../tools/authority-staging-release.mjs';
import { cleanReleaseRecord, cleanRuntimeProfile, deployRuntimeProfileFiles } from '../support/clean-v1-release.js';
import { canonicalJsonForTest as canonical } from '../support/test-canonical-json.js';

// allowJs infers these results as any; type what the tests read so a misspelled field fails tsc.
type ReleaseSummary = Readonly<{
  schema_version: 1; kind: string; action: string; operation_id: string; instance_id: string;
  accepted_release_id: string; candidate_release_id: string;
  state: 'planned' | 'submitting' | 'submitted' | 'succeeded' | 'failed' | 'unconfirmed';
  command_id: string | null;
  outcome: Readonly<{ ok: boolean; code: string; action: string; diagnostic: unknown }> | null;
}>;
type PlanOptions = Readonly<{
  action: string; acceptedRelease: string; release: string; runtimeProfile: string; output: string;
  previousToolingSource?: string; approval?: string; inspection?: string;
}>;
const planStagingRelease = releaseTool.planStagingRelease as (options: PlanOptions, dependencies?: object) => ReleaseSummary;
const executeStagingRelease = releaseTool.executeStagingRelease as (path: string, dependencies?: object, pollOnly?: boolean) => ReleaseSummary;
const verifyAcceptedStagingRelease = releaseTool.verifyAcceptedStagingRelease as (path: string, expected: Readonly<{ release_id: string; release_sha256: string }>, dependencies?: object) => ReleaseSummary;
const stagingReleaseTarget = releaseTool.stagingReleaseTarget as (aws?: (args: string[]) => unknown) => Readonly<{
  account: string; region: string; stack_id: string; instance_id: string; volume_id: string;
}>;
const { releaseSsmParameters, safeReleaseOutcome, validateReleaseRequest } = releaseTool;

const temporary: string[] = [];
const REPO = resolve(import.meta.dirname, '../..');
const COMMIT = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const INSTANCE = 'i-0123456789abcdef0';
const VOLUME = 'vol-0123456789abcdef0';
const STACK = 'arn:aws:cloudformation:us-west-2:904560150024:stack/echo-authority-staging-v1/12345678-1234-1234-1234-123456789012';
const COMMAND = '11111111-1111-4111-8111-111111111111';
const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
function write(path: string, value: any) { writeFileSync(path, canonical(value) + '\n', { mode: 0o600 }); }

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'echo-staging-release-test-'));
  chmodSync(directory, 0o700);
  temporary.push(directory);
  const profile = cleanRuntimeProfile(COMMIT, deployRuntimeProfileFiles());
  const record = (id: string) => cleanReleaseRecord({ release_id: id, source_sha: COMMIT, authority_image: { reference: `904560150024.dkr.ecr.us-west-2.amazonaws.com/echo/organization-authority@sha256:${'d'.repeat(64)}` }, runtime_profile: { artifact_sha256: profile.digest } });
  const options = { action: 'status', acceptedRelease: join(directory, 'accepted.json'), release: join(directory, 'candidate.json'), runtimeProfile: join(directory, 'profile.json'), output: join(directory, 'operation.json'), previousToolingSource: OLD };
  write(options.acceptedRelease, record('clean-v1-accepted-test'));
  write(options.release, record('clean-v1-candidate-test'));
  writeFileSync(options.runtimeProfile, profile.bytes, { mode: 0o600 });
  const calls: string[][] = [];
  const state = { sendLost: false, invocationPending: false, failure: false, targetChanged: false, targetAccount: '904560150024', tagEnvironment: 'staging', outputOverride: null as string | null, submissions: 0 };
  const request = () => JSON.parse(readFileSync(options.output, 'utf8')).request;
  const outcome = (path = options.output) => {
    const receipt = JSON.parse(readFileSync(path, 'utf8'));
    const inspection = receipt.request.action === 'inspect-install';
    return { schema_version: 1, kind: 'echo-staging-release-host-result-v1', operation_id: receipt.request.operation_id, request_sha256: receipt.request_sha256, action: receipt.request.action, ok: true, code: inspection ? 'inspection_verified' : 'verified', diagnostic: inspection ? { schema_version: 2, kind: 'echo-staging-release-install-inspection-v2', category: 'ready', tool: null, inventory: Object.fromEntries(Object.entries(receipt.request.old_tool_hashes).map(([name, sha256]) => [name, { state: sha256 === receipt.request.files[name].sha256 ? 'new' : 'old', sha256 }])) } : null };
  };
  const aws = (args: string[]) => {
    calls.push(args);
    switch (args.slice(0, 2).join(' ')) {
      case 'sts get-caller-identity': return { Account: state.targetAccount, Arn: 'arn:aws:sts::904560150024:assumed-role/AWSReservedSSO_AdministratorAccess_abc/operator' };
      case 'cloudformation describe-stacks': return { Stacks: [{ StackStatus: 'UPDATE_COMPLETE', EnableTerminationProtection: true, StackId: STACK, Outputs: [{ OutputKey: 'StagingHostInstanceId', OutputValue: state.targetChanged ? 'i-1123456789abcdef0' : INSTANCE }, { OutputKey: 'StagingDataVolumeId', OutputValue: VOLUME }, { OutputKey: 'StagingHostReady', OutputValue: 'true' }] }] };
      case 'ec2 describe-instances': return { Reservations: [{ Instances: [{ InstanceId: INSTANCE, State: { Name: 'running' }, Tags: [{ Key: 'aws:cloudformation:stack-id', Value: STACK }, { Key: 'aws:cloudformation:logical-id', Value: 'StagingHost' }, { Key: 'Environment', Value: state.tagEnvironment }], BlockDeviceMappings: [{ Ebs: { VolumeId: VOLUME } }] }] }] };
      case 'ssm describe-instance-information': return { InstanceInformationList: [{ InstanceId: INSTANCE, PingStatus: 'Online' }] };
      case 'ssm send-command': state.submissions++; if (state.sendLost) throw new Error('sensitive AWS stderr'); return { Command: { CommandId: COMMAND } };
      case 'ssm list-commands': return { Commands: state.submissions ? [{ CommandId: COMMAND, Comment: `echo-release:${request().operation_id}`, DocumentName: 'AWS-RunShellScript', InstanceIds: [INSTANCE] }] : [] };
      case 'ssm get-command-invocation': if (state.invocationPending) throw new Error('InvocationDoesNotExist'); return { Status: state.failure ? 'TimedOut' : 'Success', StandardOutputContent: state.outputOverride ?? JSON.stringify(outcome()) };
      default: throw new Error(`Unexpected AWS operation: ${args.slice(0, 2).join(' ')}`);
    }
  };
  const readSource = (commit: string, path: string) => commit === OLD && path === 'deploy/organization-authority/update-clean-v1.sh'
    ? Buffer.from(`old-reviewed-tool:${path}\n`)
    : readFileSync(join(REPO, path));
  const dependencies = { aws, readSource, runtime: () => COMMIT, now: () => 1788640000000 };
  return { directory, options, calls, state, request, outcome, dependencies };
}

afterEach(() => { for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true }); });

// Planning compresses the request through python lzma. The receipt binds no
// paths, so tests that only need a planned receipt reuse the first real plan.
const plannedReceipts = new Map<string, Buffer>();
function planned(f: ReturnType<typeof fixture>, action: 'status' | 'install' | 'inspect-install' = 'status') {
  const cached = plannedReceipts.get(action);
  if (cached === undefined) {
    planStagingRelease({ ...f.options, action }, f.dependencies);
    plannedReceipts.set(action, readFileSync(f.options.output));
  } else {
    writeFileSync(f.options.output, cached, { mode: 0o600 });
  }
}

describe('bounded staging release operator', () => {
  it('plans stage with installed-tool hash witnesses and no remote mutation', () => {
    const f = fixture();
    const action = 'stage' as const;
    const options = { ...f.options, action };
    expect(planStagingRelease(options, f.dependencies).state).toBe('planned');
    const request = f.request();
    expect(request).toMatchObject({ schema_version: 4, kind: 'echo-staging-release-request-v4', action });
    expect(Object.keys(request.files['update-clean-v1.sh'])).toEqual(['sha256']);
    expect(request.files['candidate.json'].base64).toBeDefined();
    expect(f.state.submissions).toBe(0);
    expect(Buffer.byteLength(JSON.stringify(releaseSsmParameters(request, f.dependencies.readSource)))).toBeLessThan(60 * 1024);
    expect(() => validateReleaseRequest({ ...request, schema_version: 2, kind: 'echo-staging-release-request-v2' }, f.dependencies.readSource)).toThrow();
    expect(() => validateReleaseRequest({ ...request, files: { ...request.files, 'candidate.json': { sha256: request.files['candidate.json'].sha256 } } }, f.dependencies.readSource)).toThrow();
  });

  it('sends only changed install bytes and rejects missing required artifacts', () => {
    const f = fixture();
    planStagingRelease({ ...f.options, action: 'install' }, f.dependencies);
    const request = f.request();
    expect(request.files['update-clean-v1.sh'].base64).toBeDefined();
    expect(request.files['onboard-clean-v1.sh'].base64).toBeUndefined();
    for (const name of ['candidate.json', 'runtime-profile.json']) {
      const changed = structuredClone(request); delete changed.files[name].base64;
      expect(() => validateReleaseRequest(changed, f.dependencies.readSource), name).toThrow();
    }
    const unknown = structuredClone(request); unknown.files['onboard-clean-v1.sh'].sha256 = '0'.repeat(64);
    expect(() => validateReleaseRequest(unknown, f.dependencies.readSource)).toThrow();
  });

  it('splits an install of six changed tools under the command cap and finishes it from an inspection', () => {
    const f = fixture();
    const dependencies = { ...f.dependencies, readSource: (commit: string, path: string) => commit === OLD ? Buffer.from(`old-reviewed-tool:${path}\n`) : readFileSync(join(REPO, path)) };
    const tools = (request: any) => Object.keys(request.old_tool_hashes).filter(name => request.files[name].base64 !== undefined);
    planStagingRelease({ ...f.options, action: 'install' }, dependencies);
    const first = f.request();
    expect(Buffer.byteLength(JSON.stringify(releaseSsmParameters(first, dependencies.readSource)))).toBeLessThan(60 * 1024);
    const sent = tools(first);
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.length).toBeLessThan(6);
    // The validators go first: new wrappers call `fields`, which an old clean-v1-release.py rejects.
    expect(sent).toEqual(expect.arrayContaining(['release/clean-v1-release.py', 'release/clean-v1-runtime-profile.py']));
    const inspection = join(f.directory, 'inspection.json');
    planStagingRelease({ ...f.options, action: 'inspect-install', output: inspection }, dependencies);
    const result: any = f.outcome(inspection);
    for (const name of sent) result.diagnostic.inventory[name] = { state: 'new', sha256: first.files[name].sha256 };
    f.state.outputOverride = JSON.stringify(result);
    expect(executeStagingRelease(inspection, dependencies).state).toBe('succeeded');
    planStagingRelease({ ...f.options, action: 'install', inspection, output: join(f.directory, 'install-rest.json') }, dependencies);
    const rest = tools(JSON.parse(readFileSync(join(f.directory, 'install-rest.json'), 'utf8')).request);
    expect([...sent, ...rest].sort()).toEqual(Object.keys(first.old_tool_hashes).sort());
    expect(() => planStagingRelease({ ...f.options, action: 'stage', inspection, output: join(f.directory, 'stage.json') }, dependencies)).toThrow('unexpected_inspection');
  });

  it('requires a validated request before rendering any remote command', () => {
    expect(() => releaseSsmParameters({ action: 'status' })).toThrow();
  });

  it('plans without sending commands and transports only exact source artifacts under the size limit', () => {
    const f = fixture();
    expect(planStagingRelease(f.options, f.dependencies).state).toBe('planned');
    expect(f.state.submissions).toBe(0);
    const parameters = releaseSsmParameters(f.request(), f.dependencies.readSource);
    expect(Buffer.byteLength(JSON.stringify(parameters))).toBeLessThan(60 * 1024);
    expect(parameters.executionTimeout).toEqual(['1200']);
    expect(parameters.commands).toHaveLength(1);
    expect(parameters.commands[0]).toContain('b64decode');
    expect(f.calls.every(args => !['s3api', 'iam', 'secretsmanager'].includes(args[0]))).toBe(true);
  });

  it('rebuilds the same bounded compression wire across repeated local renders', () => {
    const f = fixture();
    planned(f);
    const request = f.request();
    const rendered = Array.from(
      { length: 20 },
      () => JSON.stringify(releaseSsmParameters(request, f.dependencies.readSource)),
    );
    expect(new Set(rendered)).toEqual(new Set([rendered[0]]));
  });

  it.each(['shell', 'onboard', 'restore', 'down'])('rejects unsupported action %s before AWS', action => {
    const f = fixture();
    expect(() => planStagingRelease({ ...f.options, action }, f.dependencies)).toThrow('action_invalid');
    expect(f.calls).toHaveLength(0);
  });

  it('requires an Identity Center role in the exact account', () => {
    const f = fixture();
    f.state.targetAccount = '123456789012';
    expect(() => stagingReleaseTarget(f.dependencies.aws)).toThrow('echo_prod_sso_required');
    expect(f.calls).toHaveLength(1);
  });

  it('rejects an instance carrying a production tag', () => {
    const f = fixture(); f.state.tagEnvironment = 'production';
    expect(() => planStagingRelease(f.options, f.dependencies)).toThrow('staging_instance_binding_mismatch');
    expect(f.state.submissions).toBe(0);
  });

  it('re-resolves the live target immediately before sending', () => {
    const f = fixture(); planned(f);
    f.state.targetChanged = true;
    expect(() => executeStagingRelease(f.options.output, f.dependencies)).toThrow();
    expect(f.state.submissions).toBe(0);
  });

  it('requires the exact reviewed runtime and unexpired plan', () => {
    const f = fixture(); planned(f);
    expect(() => executeStagingRelease(f.options.output, { ...f.dependencies, runtime: () => OLD })).toThrow('exact_reviewed_runtime_required');
    expect(() => executeStagingRelease(f.options.output, { ...f.dependencies, now: () => 1788642000000 })).toThrow('plan_expired');
    expect(f.state.submissions).toBe(0);
  });

  it('refuses modified tooling even when its supplied hash is recomputed', () => {
    const f = fixture(); planned(f);
    const request = f.request();
    request.files['update-clean-v1.sh'] = { base64: Buffer.from('arbitrary shell').toString('base64'), sha256: digest('arbitrary shell') };
    expect(() => validateReleaseRequest(request, f.dependencies.readSource)).toThrow('tooling_source_mismatch');
  });

  it('refuses a release URL containing credential-like query metadata', () => {
    const f = fixture();
    const release = JSON.parse(readFileSync(f.options.release, 'utf8'));
    release.person_client.artifact_url += '?token=must-not-leak'; write(f.options.release, release);
    expect(() => planStagingRelease(f.options, f.dependencies)).toThrow('release_url_not_public_metadata');
  });

  it('does not permit symlink or permissive receipt files', () => {
    const f = fixture(); planned(f);
    chmodSync(f.options.output, 0o644);
    expect(() => executeStagingRelease(f.options.output, f.dependencies)).toThrow('private_file_required');
    const link = join(f.directory, 'link.json'); symlinkSync(f.options.output, link);
    expect(() => executeStagingRelease(link, f.dependencies)).toThrow('private_file_required');
  });

  it('submits once and returns the same verified outcome on repeated execute', () => {
    const f = fixture(); planned(f);
    expect(executeStagingRelease(f.options.output, f.dependencies).state).toBe('succeeded');
    expect(executeStagingRelease(f.options.output, f.dependencies).outcome?.code).toBe('verified');
    expect(f.state.submissions).toBe(1);
  });

  it('reconciles a lost SendCommand response without ever sending twice', () => {
    const f = fixture(); planned(f); f.state.sendLost = true;
    expect(executeStagingRelease(f.options.output, f.dependencies).state).toBe('submitting');
    expect(executeStagingRelease(f.options.output, f.dependencies).state).toBe('succeeded');
    expect(f.state.submissions).toBe(1);
  });

  it('treats eventual-consistency misses and timeouts as unconfirmed, not permission to retry', () => {
    const f = fixture(); planned(f); f.state.invocationPending = true;
    expect(executeStagingRelease(f.options.output, f.dependencies).state).toBe('submitted');
    f.state.invocationPending = false; f.state.failure = true;
    expect(executeStagingRelease(f.options.output, f.dependencies).state).toBe('unconfirmed');
    expect(executeStagingRelease(f.options.output, f.dependencies).state).toBe('unconfirmed');
    expect(f.state.submissions).toBe(1);
  });

  it.each(['extra-key', 'wrong-hash', 'unexpected-diagnostic', 'free-text-error'])('rejects remote output with %s', kind => {
    const f = fixture(); planned(f);
    const result: any = f.outcome();
    if (kind === 'extra-key') result.secret = 'must-not-leak';
    if (kind === 'wrong-hash') result.request_sha256 = 'f'.repeat(64);
    if (kind === 'unexpected-diagnostic') result.diagnostic = { changed_settings: ['must-not-leak'] };
    if (kind === 'free-text-error') result.code = 'must-not-leak';
    f.state.outputOverride = JSON.stringify(result);
    expect(() => executeStagingRelease(f.options.output, f.dependencies)).toThrow();
    expect(readFileSync(f.options.output, 'utf8')).not.toContain('must-not-leak');
  });

  it.each(['arbitrary-category', 'inconsistent-success', 'unknown-tool', 'non-string-tool'])('rejects arbitrary or inconsistent install diagnostics: %s', kind => {
    const f = fixture(); planned(f, 'inspect-install');
    const result: any = f.outcome();
    if (kind === 'arbitrary-category') result.diagnostic.category = 'must-not-leak';
    if (kind === 'inconsistent-success') { result.ok = false; result.code = 'inspection_refused'; }
    if (kind === 'unknown-tool') { result.ok = false; result.code = 'inspection_refused'; result.diagnostic.category = 'tool_missing'; result.diagnostic.tool = 'private/path'; }
    if (kind === 'non-string-tool') { result.ok = false; result.code = 'inspection_refused'; result.diagnostic.category = 'tool_missing'; result.diagnostic.tool = ['update-clean-v1.sh']; }
    f.state.outputOverride = JSON.stringify(result);
    expect(() => executeStagingRelease(f.options.output, f.dependencies)).toThrow('remote_outcome_unproven');
    expect(readFileSync(f.options.output, 'utf8')).not.toContain('must-not-leak');
    expect(readFileSync(f.options.output, 'utf8')).not.toContain('private/path');
  });

  it('accepts every host inspection category with exact success and tool bindings', () => {
    const f = fixture(); planned(f, 'inspect-install');
    const receipt = JSON.parse(readFileSync(f.options.output, 'utf8'));
    const host = readFileSync(join(REPO, 'tools/authority-staging-release-host.py'), 'utf8');
    const categories = [...host.match(/^INSPECTION_CATEGORIES = \((.*)\)$/m)![1].matchAll(/'([^']+)'/g)].map(match => match[1]);
    expect(categories).toContain('ready');
    const toolProblems: Record<string, unknown> = { tool_missing: { state: 'missing', sha256: null }, tool_file_invalid: { state: 'invalid', sha256: null }, tool_hash_unknown: { state: 'unknown', sha256: '0'.repeat(64) } };
    for (const category of categories) {
      const result: any = f.outcome();
      result.ok = category === 'ready';
      result.code = result.ok ? 'inspection_verified' : 'inspection_refused';
      result.diagnostic.category = category;
      result.diagnostic.tool = toolProblems[category] ? 'update-clean-v1.sh' : null;
      if (toolProblems[category]) result.diagnostic.inventory['update-clean-v1.sh'] = toolProblems[category];
      else if (category !== 'ready') result.diagnostic.inventory = null;
      expect(safeReleaseOutcome(JSON.stringify(result), receipt.request, receipt.request_sha256)).toEqual(result);
    }
    expect(executeStagingRelease(f.options.output, f.dependencies).state).toBe('succeeded');
    expect(executeStagingRelease(f.options.output, f.dependencies).state).toBe('succeeded');
    expect(f.state.submissions).toBe(1);
  });

  it('keeps the host runner tools, actions and safe codes equal to the local CLI', () => {
    const quoted = (text: string) => [...text.matchAll(/'([^']+)'/g)].map(match => match[1]!).sort();
    const host = readFileSync(join(REPO, 'tools/authority-staging-release-host.py'), 'utf8');
    const local = readFileSync(join(REPO, 'tools/authority-staging-release.mjs'), 'utf8');
    const python = (name: string) => quoted(host.match(new RegExp(`^${name} = \\((.*)\\)$`, 'm'))![1]!);
    const toolFiles = local.match(/^const TOOL_FILES = Object\.freeze\(\{\n([\s\S]*?)\n\}\);$/m)![1]!;
    const tools = [...toolFiles.matchAll(/^ {2}'([^']+)': /gm)].map(match => match[1]!).sort();
    expect(python('TOOLS')).toEqual(tools);
    const actions = quoted(local.match(/^const ACTIONS = \[(.*)\];$/m)![1]!);
    expect(python('ACTIONS')).toEqual(actions);
    const codes = quoted(local.match(/^ {2}const codes = \[(.*)\];$/m)![1]!);
    expect(python('SAFE_CODES')).toEqual(codes);
  });

  it('persists installation-phase failures without retrying or accepting them for inspection', () => {
    const f = fixture(); planned(f, 'install');
    const receipt = JSON.parse(readFileSync(f.options.output, 'utf8'));
    const result = { ...f.outcome(), ok: false, code: 'installation_failed' };
    f.state.outputOverride = JSON.stringify(result);
    expect(executeStagingRelease(f.options.output, f.dependencies).state).toBe('failed');
    expect(executeStagingRelease(f.options.output, f.dependencies).state).toBe('failed');
    expect(f.state.submissions).toBe(1);
    expect(() => safeReleaseOutcome(JSON.stringify({ ...result, action: 'inspect-install' }), { ...receipt.request, action: 'inspect-install' }, receipt.request_sha256)).toThrow('remote_outcome_unproven');
  });

  it('still reads a saved receipt from a canary an older Authority left pending', () => {
    const f = fixture(); planned(f);
    f.state.outputOverride = JSON.stringify({ ...f.outcome(), ok: false, code: 'delivery_pending' });
    for (let read = 0; read < 2; read++) expect(executeStagingRelease(f.options.output, f.dependencies)).toMatchObject({ state: 'failed', outcome: { code: 'delivery_pending' } });
  });

  it.each(['ready', 'unknown', 'early-refusal'])('persists complete versioned inventory without resubmission: %s', kind => {
    const f = fixture(); planned(f, 'inspect-install');
    const result: any = f.outcome();
    const names = Object.keys(result.diagnostic.inventory);
    if (kind !== 'early-refusal') result.diagnostic.inventory[names[1]] = { state: 'new', sha256: f.request().files[names[1]].sha256 };
    if (kind !== 'ready') {
      result.ok = false; result.code = 'inspection_refused';
      if (kind === 'unknown') {
        result.diagnostic.category = 'tool_hash_unknown'; result.diagnostic.tool = 'update-clean-v1.sh';
        result.diagnostic.inventory['update-clean-v1.sh'] = { state: 'unknown', sha256: '0'.repeat(64) };
      } else {
        result.diagnostic.category = 'identity_invalid'; result.diagnostic.inventory = null;
      }
    }
    f.state.outputOverride = JSON.stringify(result);
    const state = result.ok ? 'succeeded' : 'failed';
    expect(executeStagingRelease(f.options.output, f.dependencies).state).toBe(state);
    expect(executeStagingRelease(f.options.output, f.dependencies).state).toBe(state);
    expect(f.state.submissions).toBe(1);
    expect(JSON.parse(readFileSync(f.options.output, 'utf8')).outcome).toEqual(result);
  });

  it.each(['missing-entry', 'extra-entry', 'extra-field', 'bad-digest', 'array-digest', 'upper-digest', 'trailing-newline', 'unknown-state', 'wrong-old', 'wrong-new', 'known-as-unknown', 'missing-with-digest', 'null-ready', 'unknown-ready', 'wrong-tool', 'earlier-refusal', 'inventory-before-guards'])('rejects malformed or contradictory inventory: %s', kind => {
    const f = fixture(); planned(f, 'inspect-install');
    const result: any = f.outcome();
    const inventory = result.diagnostic.inventory;
    const tool = 'update-clean-v1.sh';
    if (kind === 'missing-entry') delete inventory[tool];
    if (kind === 'extra-entry') inventory['private/path'] = { state: 'old', sha256: '0'.repeat(64) };
    if (kind === 'extra-field') inventory[tool].content = 'must-not-leak';
    if (kind === 'bad-digest') inventory[tool].sha256 = 'must-not-leak';
    if (kind === 'array-digest') inventory[tool].sha256 = [inventory[tool].sha256];
    if (kind === 'upper-digest') inventory[tool].sha256 = inventory[tool].sha256.toUpperCase();
    if (kind === 'trailing-newline') {
      result.ok = false; result.code = 'inspection_refused'; result.diagnostic.category = 'tool_hash_unknown'; result.diagnostic.tool = tool;
      inventory[tool] = { state: 'unknown', sha256: '0'.repeat(64) + '\n' };
    }
    if (kind === 'unknown-state') inventory[tool].state = 'must-not-leak';
    if (kind === 'wrong-old') inventory[tool].sha256 = '0'.repeat(64);
    if (kind === 'wrong-new') inventory[tool].state = 'new';
    if (kind === 'known-as-unknown') inventory[tool].state = 'unknown';
    if (kind === 'missing-with-digest') inventory[tool].state = 'missing';
    if (kind === 'null-ready') result.diagnostic.inventory = null;
    if (kind === 'unknown-ready') inventory[tool] = { state: 'unknown', sha256: '0'.repeat(64) };
    if (['wrong-tool', 'earlier-refusal'].includes(kind)) {
      result.ok = false; result.code = 'inspection_refused'; result.diagnostic.category = 'tool_hash_unknown'; result.diagnostic.tool = 'onboard-clean-v1.sh';
      inventory[tool] = { state: 'unknown', sha256: '0'.repeat(64) };
      if (kind === 'earlier-refusal') inventory['onboard-clean-v1.sh'] = { state: 'unknown', sha256: '0'.repeat(64) };
    }
    if (kind === 'inventory-before-guards') { result.ok = false; result.code = 'inspection_refused'; result.diagnostic.category = 'identity_invalid'; }
    f.state.outputOverride = JSON.stringify(result);
    expect(() => executeStagingRelease(f.options.output, f.dependencies)).toThrow();
    expect(readFileSync(f.options.output, 'utf8')).not.toContain('must-not-leak');
    expect(readFileSync(f.options.output, 'utf8')).not.toContain('private/path');
  });

  it.each(['status', 'stage'])('refuses an approval file on %s, which is not a promotion', action => {
    const f = fixture();
    const approval = join(f.directory, 'approval.json');
    const candidate = JSON.parse(readFileSync(f.options.release, 'utf8'));
    write(approval, { kind: 'echo-staging-release-founder-authorization-v1', release_sha256: digest(readFileSync(f.options.release)), person_client_sha256: candidate.person_client.artifact_sha256, slack_approved: true, person_records_passed: true, person_ask_passed: true, release_authorized: true });
    expect(() => planStagingRelease({ ...f.options, action, approval }, f.dependencies)).toThrow('unexpected_approval');
    expect(existsSync(f.options.output)).toBe(false);
    expect(f.state.submissions).toBe(0);
  });

  it('requires an explicit exact-release founder authorization for promotion', () => {
    const f = fixture();
    expect(() => planStagingRelease({ ...f.options, action: 'promote' }, f.dependencies)).toThrow();
    const candidate = JSON.parse(readFileSync(f.options.release, 'utf8'));
    const approval = join(f.directory, 'approval.json');
    const value = { kind: 'echo-staging-release-founder-authorization-v1', release_sha256: digest(readFileSync(f.options.release)), person_client_sha256: candidate.person_client.artifact_sha256, slack_approved: true, person_records_passed: true, person_ask_passed: true, release_authorized: false };
    write(approval, value);
    expect(() => planStagingRelease({ ...f.options, action: 'promote', approval }, f.dependencies)).toThrow('exact_founder_authorization_required');
    write(approval, { ...value, release_authorized: true });
    expect(planStagingRelease({ ...f.options, action: 'promote', approval }, f.dependencies).state).toBe('planned');
  });

  it('executes the host runner hermetically against private fixture state', () => {
    // Every inline updater publication must preserve the pinned relative cwd;
    // tempfile.mkstemp internally applies abspath even when given a relative dir.
    expect(readFileSync(join(REPO, 'deploy/organization-authority/update-clean-v1.sh'), 'utf8')).not.toMatch(/tempfile\.mkstemp\(/);
    const f = fixture(); planned(f, 'install');
    const result = spawnSync('python3', ['-B', join(REPO, 'tests/fixtures/staging-release-host-test.py'), join(REPO, 'tools/authority-staging-release-host.py'), f.options.output, f.options.acceptedRelease], { encoding: 'utf8', timeout: 30000 });
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(result.stderr).toContain('OK');
  });

  it('is silent and successful when imported instead of invoked as a CLI', () => {
    const result = spawnSync('node', ['--input-type=module', '-e', 'await import("./tools/authority-staging-release.mjs")'], { cwd: REPO, encoding: 'utf8' });
    expect(result.status).toBe(0); expect(result.stdout).toBe(''); expect(result.stderr).toBe('');
  });

  it('supports fresh post-promotion status without inventing another candidate', () => {
    const f = fixture();
    expect(planStagingRelease({ ...f.options, action: 'status', acceptedRelease: f.options.release }, f.dependencies).state).toBe('planned');
    expect(executeStagingRelease(f.options.output, f.dependencies).state).toBe('succeeded');
    expect(() => planStagingRelease({ ...f.options, action: 'stage', acceptedRelease: f.options.release, output: join(f.directory, 'bad-stage.json') }, f.dependencies)).toThrow('accepted_binding_invalid');
  });

  it('revalidates a saved result before printing it on a later invocation', () => {
    const f = fixture(); planned(f);
    executeStagingRelease(f.options.output, f.dependencies);
    const receipt = JSON.parse(readFileSync(f.options.output, 'utf8'));
    receipt.outcome.secret = 'must-not-print'; write(f.options.output, receipt);
    expect(() => executeStagingRelease(f.options.output, f.dependencies)).toThrow();
    expect(f.state.submissions).toBe(1);
  });

  it('round-trips the compressed reviewed runner and request without calling AWS', () => {
    const f = fixture(); planned(f);
    const request = f.request();
    const source = `def main(payload, expected):\n import base64,gzip,hashlib,json\n body=gzip.decompress(base64.b64decode(payload))\n assert hashlib.sha256(body).hexdigest()==expected\n value=json.loads(body)\n assert value['schema_version']==4\n assert len(value['files'])==8\n print('verified-offline-wire')\n`;
    const readSource = (commit: string, path: string) => path === 'tools/authority-staging-release-host.py' ? Buffer.from(source) : f.dependencies.readSource(commit, path);
    const parameters = releaseSsmParameters(request, readSource);
    const result = spawnSync('sh', ['-c', parameters.commands[0]], { encoding: 'utf8', timeout: 10000 });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe('verified-offline-wire\n');
    const tampered = parameters.commands[0].replace(/hexdigest\(\)!='[a-f0-9]{64}'/, `hexdigest()!='${'0'.repeat(64)}'`);
    const rejected = spawnSync('sh', ['-c', tampered], { encoding: 'utf8', timeout: 10000 });
    expect(rejected.status).not.toBe(0);
    expect(rejected.stdout).toBe('');
    expect(f.state.submissions).toBe(0);
  });
});


describe('accepted-server publication evidence', () => {
  it('requires the exact accepted release, completed status and a recent observation', () => {
    const f = fixture();
    writeFileSync(f.options.acceptedRelease, readFileSync(f.options.release), { mode: 0o600 });
    planStagingRelease(f.options, f.dependencies);
    executeStagingRelease(f.options.output, f.dependencies);
    const expected = { release_id: f.request().candidate.release_id, release_sha256: f.request().candidate.sha256 };
    expect(verifyAcceptedStagingRelease(f.options.output, expected, f.dependencies).state).toBe('succeeded');
    expect(() => verifyAcceptedStagingRelease(f.options.output, { ...expected, release_sha256: 'f'.repeat(64) }, f.dependencies)).toThrow('accepted_server_status_mismatch');
    expect(() => verifyAcceptedStagingRelease(f.options.output, expected, { ...f.dependencies, now: () => f.dependencies.now() + 300001 })).toThrow('accepted_server_status_stale');
    expect(() => verifyAcceptedStagingRelease(f.options.output, expected, { ...f.dependencies, now: () => f.dependencies.now() - 1 })).toThrow('accepted_server_status_stale');
  });
});
