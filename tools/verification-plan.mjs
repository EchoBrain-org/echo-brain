import { spawnSync } from 'node:child_process';

export const FULL_SHA = /^[0-9a-f]{40}$/;

const SHARED_CLIENT_BUILD_INPUTS = [
  '.github/workflows/ci.yml',
  'tools/ci-select-jobs.mjs',
  'tools/verification-plan.mjs',
  'package.json',
  'npm-shrinkwrap.json',
  '.npmrc',
  ':(glob)packages/*/package.json',
  ':(glob)providers/**/package.json',
  ':(glob)services/*/package.json',
  'tsconfig.build.json',
  ':(glob)**/.gitignore',
  ':(glob)**/.gitattributes',
  'tools/build.mjs',
  'tools/lib/git-env.mjs',
  'tools/pack-person-client.mjs',
  'src/product/person-client/',
  'packages/federation-protocol/',
  'packages/organization-protocol/',
  'packages/organization-api/',
  'providers/slack/client/',
  'providers/jira/client/',
  'providers/confluence/client/',
];

export const JOB_INPUTS = Object.freeze({
  desktop_app: Object.freeze([
    ...SHARED_CLIENT_BUILD_INPUTS,
    'product/echo-desktop/',
    'product/document-intent.json',
    'deploy/release/release-artifact-validation.mjs',
    'tools/clean-v1-release.mjs',
    'tools/ci-runner-info.mjs',
  ]),
  person_client_package: Object.freeze([
    ...SHARED_CLIENT_BUILD_INPUTS,
    'tools/clean-v1-runtime-profile.mjs',
    'tools/clean-v1-release.mjs',
    'deploy/release/',
    ':(glob)deploy/organization-authority/compose.clean-v1*.yaml',
    ':(glob)deploy/organization-authority/Caddyfile.clean-v1*',
    'tests/fixtures/person-onboarding-smoke.mjs',
    'tests/architecture/mac-person-cli-kit.test.ts',
    'tests/architecture/client-update-dispatch.test.ts',
    'tests/person-client/client-update.test.ts',
    'tests/support/clean-v1-release.ts',
    'tests/support/test-canonical-json.ts',
    'tests/support/isolated-home.ts',
    'tests/support/isolated-home-global-setup.ts',
    'vitest.config.ts',
    'tsconfig.json',
  ]),
});

const FULL_CHECK_JOBS = Object.freeze({
  check: true,
  docs: false,
  person_client_package: true,
  desktop_app: true,
  authority_recovery_infrastructure: true,
});

export function everything(reason) {
  return { mode: 'full', reason, jobs: { ...FULL_CHECK_JOBS } };
}

export function selectionFailed(error) {
  return everything(`selection failed: ${error instanceof Error ? error.message : String(error)}`);
}

export function gitIn(cwd) {
  return (args) => {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
    if (result.error) throw result.error;
    return { status: result.status, stdout: result.stdout.trim() };
  };
}

function gitOutput(git, args) {
  const result = git(args);
  if (result.status !== 0) throw new Error(`git ${args[0]} failed`);
  return result.stdout;
}

function inputsChanged(git, base, head, paths) {
  const { status } = git(['diff', '--quiet', '--no-renames', base, head, '--', ...paths]);
  if (status === 0) return false;
  if (status === 1) return true;
  throw new Error('git diff failed');
}

/**
 * Only a trusted verifier's 'passed' for this exact base commit and tree
 * permits skipping an unchanged job.
 * @param {{
 *   git: ReturnType<typeof gitIn>, sha: string, head: string, expectedBase?: string,
 *   verifyBase?: (base: string, tree: string) => Promise<string>,
 *   baseLabel?: string, checkName?: string
 * }} options
 */
export async function planTestedMerge({
  git, sha, head, expectedBase, verifyBase,
  baseLabel = 'base', checkName = 'verification',
}) {
  try {
    if (!FULL_SHA.test(sha ?? '') || gitOutput(git, ['rev-parse', '--verify', 'HEAD']) !== sha) {
      return everything('checkout is not the tested merge commit');
    }
    const [commit, base, second, ...rest] = gitOutput(git, ['rev-list', '--parents', '-n', '1', sha]).split(' ');
    if (commit !== sha || !FULL_SHA.test(base ?? '') || !FULL_SHA.test(second ?? '') ||
        second !== head || rest.length !== 0) {
      return everything('tested merge commit has an unexpected shape');
    }
    if (expectedBase !== undefined && base !== expectedBase) return everything(`${baseLabel} differs from merge parent`);
    const jobs = { ...FULL_CHECK_JOBS };
    for (const [job, paths] of Object.entries(JOB_INPUTS)) {
      jobs[job] = inputsChanged(git, base, sha, paths);
    }
    const source = `${baseLabel} ${base}`;
    if (Object.keys(JOB_INPUTS).some((job) => !jobs[job])) {
      const tree = gitOutput(git, ['rev-parse', '--verify', `${base}^{tree}`]);
      if (!FULL_SHA.test(tree)) return everything('invalid base tree');
      const check = await verifyBase?.(base, tree);
      if (check !== 'passed') return everything(`${source} has no green ${checkName} (${check ?? 'missing'})`);
    }
    return { mode: 'pull-request', reason: `inputs compared with ${source}`, jobs };
  } catch (error) {
    return selectionFailed(error);
  }
}
