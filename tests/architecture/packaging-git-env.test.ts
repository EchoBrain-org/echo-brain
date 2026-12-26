import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { afterEach, describe, expect, it } from 'vitest';
import { linuxDeb } from '../support/client-update-desktop.js';

const REPO = resolve(import.meta.dirname, '../..');
const GIT_ENV_HELPER = join(REPO, 'tools', 'lib', 'git-env.mjs');
const RUNTIME_PROFILE_TOOL = join(REPO, 'tools', 'clean-v1-runtime-profile.mjs');
const SOURCE_CHECKOUT_HELPER = join(REPO, 'tools', 'lib', 'source-checkout.mjs');
const BUILD_TOOL = join(REPO, 'tools', 'build.mjs');
const AUTHORITY_IMAGE_TOOL = join(REPO, 'tools', 'build-authority-image.mjs');

const RUNTIME_PROFILE_FILES = [
  'Caddyfile.clean-v1',
  'Caddyfile.clean-v1.ec2',
  'compose.clean-v1.ec2.yaml',
  'compose.clean-v1.yaml',
];

const PACKAGING_GIT_SCRIPTS = [
  'deploy/release/create-person-onboarding-kit.mjs',
  'tools/build.mjs',
  'tools/pack-person-client.mjs',
  'tools/build-authority-image.mjs',
  'tools/authority-staging-release.mjs',
  'tools/clean-v1-runtime-profile.mjs',
  'tools/lib/source-checkout.mjs',
  'tools/release-preflight.mjs',
  'tools/client-update-publish.mjs',
  'tools/client-update-feed.mjs',
  'tools/client-update-staging.mjs',
  'product/echo-desktop/scripts/package.mjs',
  'product/echo-desktop/scripts/build.mjs',
  'product/echo-desktop/scripts/check-deb.mjs',
  'product/echo-desktop/scripts/smoke.mjs',
];

const roots: string[] = [];

afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

function gitBytes(cwd: string, args: string[]): Buffer {
  return execFileSync('git', ['-C', cwd, ...args], {
    cwd,
    env: Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
    ),
  });
}

function git(cwd: string, args: string[]): string {
  return gitBytes(cwd, args).toString('utf8').trim();
}

function initRepo(prefix: string, files: Record<string, string>): { root: string; sha: string } {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  for (const [relativePath, contents] of Object.entries(files)) {
    const absolute = join(root, relativePath);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, contents);
  }
  git(root, ['init', '-q']);
  git(root, ['add', '.']);
  git(root, [
    '-c',
    'user.name=Echo Test',
    '-c',
    'user.email=echo@example.test',
    'commit',
    '-qm',
    'initial',
  ]);
  return { root, sha: git(root, ['rev-parse', 'HEAD']) };
}

function poisonedEnv(otherRepo: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_DIR: join(otherRepo, '.git'),
    GIT_WORK_TREE: otherRepo,
    GIT_INDEX_FILE: join(otherRepo, '.git', 'index'),
    ...extra,
  };
}

function runtimeProfileFiles(marker: string): Record<string, string> {
  return Object.fromEntries(
    RUNTIME_PROFILE_FILES.map((name) => [
      `deploy/organization-authority/${name}`,
      `# ${marker} ${name}\n`,
    ]),
  );
}

describe('INV-RELEASE-001 packaging Git environment sanitation and worktree binding', () => {
  it('sanitizes every local Git environment variable reported by git rev-parse --local-env-vars', async () => {
    const localVars = git(REPO, ['rev-parse', '--local-env-vars'])
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    expect(localVars.length).toBeGreaterThan(0);

    const mod = (await import(pathToFileURL(GIT_ENV_HELPER).href)) as {
      SANITIZED_GIT_ENV_KEYS: readonly string[];
      sanitizedGitEnv: (env: Record<string, string | undefined>) => Record<string, string>;
    };
    const keySet = new Set(mod.SANITIZED_GIT_ENV_KEYS);
    for (const variable of localVars) {
      expect(keySet.has(variable), `missing ${variable} in SANITIZED_GIT_ENV_KEYS`).toBe(true);
    }

    const cleaned = mod.sanitizedGitEnv({
      PATH: '/usr/bin',
      GIT_DIR: '/other/.git',
      GIT_WORK_TREE: '/other',
      GIT_INTERNAL_SUPER_PREFIX: 'other/',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'core.worktree',
      GIT_CONFIG_VALUE_0: '/other',
    });
    expect(cleaned).toEqual({ PATH: '/usr/bin' });
  });

  it('binds clean-v1-runtime-profile.mjs to the target checkout even with poisoned GIT_DIR/GIT_WORK_TREE (FP-RELEASE-001)', () => {
    const target = initRepo('echo-target-profile-', runtimeProfileFiles('target'));
    const other = initRepo('echo-other-profile-', runtimeProfileFiles('other'));
    expect(target.sha).not.toBe(other.sha);

    const outputDir = mkdtempSync(join(tmpdir(), 'echo-profile-out-'));
    roots.push(outputDir);
    const outFile = join(outputDir, 'profile.json');

    const result = spawnSync(
      process.execPath,
      [RUNTIME_PROFILE_TOOL, 'create', join(target.root, 'deploy/organization-authority'), outFile],
      {
        cwd: other.root,
        encoding: 'utf8',
        env: poisonedEnv(other.root),
      },
    );
    expect(result.status, result.stderr).toBe(0);
    const profile = JSON.parse(readFileSync(outFile, 'utf8')) as { source_sha: string };
    expect(profile.source_sha).toBe(target.sha);

    // Dirty target checkout must still be rejected even when the poisoned other repo is clean.
    writeFileSync(
      join(target.root, 'deploy/organization-authority', RUNTIME_PROFILE_FILES[0]!),
      '# dirty\n',
    );
    const dirtyOut = join(outputDir, 'profile-dirty.json');
    const dirtyResult = spawnSync(
      process.execPath,
      [RUNTIME_PROFILE_TOOL, 'create', join(target.root, 'deploy/organization-authority'), dirtyOut],
      {
        cwd: other.root,
        encoding: 'utf8',
        env: poisonedEnv(other.root),
      },
    );
    expect(dirtyResult.status).not.toBe(0);
    expect(existsSync(dirtyOut)).toBe(false);
  });

  it('binds sourceCheckout().checkedCommit to the exact target worktree root even under poisoned GIT_* env', async () => {
    const target = initRepo('echo-target-checkout-', { 'README.md': 'target\n' });
    const other = initRepo('echo-other-checkout-', { 'README.md': 'other\n' });
    expect(target.sha).not.toBe(other.sha);

    const { sourceCheckout } = (await import(pathToFileURL(SOURCE_CHECKOUT_HELPER).href)) as {
      sourceCheckout: (fail: (message: string) => never) => {
        checkedCommit: (sourceRoot: string) => string;
      };
    };
    const checker = sourceCheckout((message) => {
      throw new Error(message);
    });

    const saved = {
      GIT_DIR: process.env.GIT_DIR,
      GIT_WORK_TREE: process.env.GIT_WORK_TREE,
      GIT_INDEX_FILE: process.env.GIT_INDEX_FILE,
    };
    try {
      process.env.GIT_DIR = join(other.root, '.git');
      process.env.GIT_WORK_TREE = other.root;
      process.env.GIT_INDEX_FILE = join(other.root, '.git', 'index');

      expect(checker.checkedCommit(target.root)).toBe(target.sha);

      // Nested non-root directory inside a Git repo must not masquerade as a checkout root.
      const nested = join(target.root, 'nested');
      mkdirSync(nested);
      expect(() => checker.checkedCommit(nested)).toThrow();
      rmSync(nested, { recursive: true, force: true });

      // Dirty target must fail even though the poisoned other repo is clean.
      writeFileSync(join(target.root, 'untracked.txt'), 'dirty\n');
      expect(() => checker.checkedCommit(target.root)).toThrow();
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it('binds tools/build.mjs build-identity.v1.json to the target worktree even under poisoned GIT_* env', () => {
    const other = initRepo('echo-other-build-', { 'README.md': 'other\n' });
    const target = initRepo('echo-target-build-', {
      '.gitignore': '**/dist/\n',
      'package.json': `${JSON.stringify({ workspaces: ['src/product/person-client'] })}\n`,
      'src/product/person-client/package.json': `${JSON.stringify({ version: '0.0.0-test' })}\n`,
    });
    expect(target.sha).not.toBe(other.sha);

    mkdirSync(join(target.root, 'tools', 'lib'), { recursive: true });
    copyFileSync(BUILD_TOOL, join(target.root, 'tools', 'build.mjs'));
    if (existsSync(GIT_ENV_HELPER)) {
      copyFileSync(GIT_ENV_HELPER, join(target.root, 'tools', 'lib', 'git-env.mjs'));
    }
    const compiler = join(target.root, 'node_modules', 'typescript', 'bin', 'tsc');
    mkdirSync(dirname(compiler), { recursive: true });
    writeFileSync(
      compiler,
      `const { mkdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
mkdirSync(join(process.cwd(), 'src/product/person-client/dist'), { recursive: true });
writeFileSync(join(process.cwd(), 'src/product/person-client/dist/main.js'), 'export {};\\n');
`,
    );
    git(target.root, ['add', '.']);
    git(target.root, [
      '-c',
      'user.name=Echo Test',
      '-c',
      'user.email=echo@example.test',
      'commit',
      '-qm',
      'add fixture build tool',
    ]);
    const cleanTargetSha = git(target.root, ['rev-parse', 'HEAD']);

    const cleanBuild = spawnSync(process.execPath, [join(target.root, 'tools', 'build.mjs')], {
      cwd: other.root,
      encoding: 'utf8',
      env: poisonedEnv(other.root),
    });
    expect(cleanBuild.status, cleanBuild.stderr).toBe(0);
    const cleanIdentity = JSON.parse(
      readFileSync(
        join(target.root, 'src/product/person-client/dist/build-identity.v1.json'),
        'utf8',
      ),
    ) as { source_sha: string; source_kind: string };
    expect(cleanIdentity.source_sha).toBe(cleanTargetSha);
    expect(cleanIdentity.source_kind).toBe('materialized-commit');

    // Dirty target checkout must be recorded as unverified, never masked by a clean poisoned otherRepo.
    writeFileSync(join(target.root, 'dirty.txt'), 'uncommitted\n');
    const dirtyBuild = spawnSync(process.execPath, [join(target.root, 'tools', 'build.mjs')], {
      cwd: other.root,
      encoding: 'utf8',
      env: poisonedEnv(other.root),
    });
    expect(dirtyBuild.status, dirtyBuild.stderr).toBe(0);
    const dirtyIdentity = JSON.parse(
      readFileSync(
        join(target.root, 'src/product/person-client/dist/build-identity.v1.json'),
        'utf8',
      ),
    ) as { source_sha: string; source_kind: string };
    expect(dirtyIdentity.source_sha).toBe(cleanTargetSha);
    expect(dirtyIdentity.source_kind).toBe('worktree-head-unverified');
  });

  it('binds tools/build-authority-image.mjs to the target worktree even under poisoned GIT_* env', () => {
    const other = initRepo('echo-other-image-', { 'README.md': 'other\n' });
    const target = initRepo('echo-target-image-', { 'tracked.txt': 'clean\n' });
    mkdirSync(join(target.root, 'tools', 'lib'), { recursive: true });
    copyFileSync(AUTHORITY_IMAGE_TOOL, join(target.root, 'tools', 'build-authority-image.mjs'));
    if (existsSync(GIT_ENV_HELPER)) {
      copyFileSync(GIT_ENV_HELPER, join(target.root, 'tools', 'lib', 'git-env.mjs'));
    }
    git(target.root, ['add', '.']);
    git(target.root, [
      '-c',
      'user.name=Echo Test',
      '-c',
      'user.email=echo@example.test',
      'commit',
      '-qm',
      'add image builder',
    ]);
    const targetSha = git(target.root, ['rev-parse', 'HEAD']);
    expect(targetSha).not.toBe(other.sha);

    const bin = mkdtempSync(join(tmpdir(), 'echo-image-bin-'));
    roots.push(bin);
    const docker = join(bin, 'docker');
    writeFileSync(
      docker,
      `#!/usr/bin/env bash
if [[ "$1" == image && "$2" == inspect ]]; then
  if [[ "$4" == *'org.opencontainers.image.revision'* ]]; then printf '%s\\n' '${targetSha}'
  elif [[ "$4" == *'org.echobrain.authority.build-number'* ]]; then printf '7\\n'
  elif [[ "$4" == *'org.echobrain.authority.telemetry.staging-journey-v1'* ]]; then printf 'true\\n'
  elif [[ "$4" == '{{json .Config.Env}}' ]]; then
    printf '%s\\n' '["ECHO_STAGING_JOURNEY_TELEMETRY_V1=true","ECHO_SOURCE_SHA=${targetSha}","ECHO_BUILD_NUMBER=7"]'
  fi
fi
`,
    );
    chmodSync(docker, 0o755);

    const cleanResult = spawnSync(
      process.execPath,
      [join(target.root, 'tools', 'build-authority-image.mjs'), 'echo-authority:test', '--build-number', '7'],
      {
        cwd: other.root,
        encoding: 'utf8',
        env: poisonedEnv(other.root, { PATH: `${bin}:${process.env.PATH}` }),
      },
    );
    expect(cleanResult.status, cleanResult.stderr).toBe(0);
    expect(JSON.parse(cleanResult.stdout)).toMatchObject({ source_sha: targetSha });

    // Dirty target must be refused even though poisoned otherRepo is clean.
    writeFileSync(join(target.root, 'untracked.txt'), 'dirty\n');
    const dirtyResult = spawnSync(
      process.execPath,
      [join(target.root, 'tools', 'build-authority-image.mjs'), 'echo-authority:test', '--build-number', '7'],
      {
        cwd: other.root,
        encoding: 'utf8',
        env: poisonedEnv(other.root, { PATH: `${bin}:${process.env.PATH}` }),
      },
    );
    expect(dirtyResult.status).toBe(1);
    expect(dirtyResult.stderr).toContain('clean, committed source');
  });

  it('checks the desktop deb against this checkout when Git points at a different postinst', () => {
    const other = initRepo('echo-other-deb-', { 'product/echo-desktop/linux/postinst': 'other\n' });
    const head = git(REPO, ['rev-parse', 'HEAD']);
    const deb = linuxDeb(other.root, (path) => gitBytes(REPO, ['show', `${head}:${path}`]));
    const result = spawnSync(
      process.execPath,
      [join(REPO, 'product/echo-desktop/scripts/check-deb.mjs'), deb.path],
      { cwd: other.root, encoding: 'utf8', env: poisonedEnv(other.root) },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ status: 'checked', source_sha: head });
  });

  it('requires build, packaging and release scripts to use the shared Git environment', () => {
    const violations: string[] = [];
    for (const relPath of PACKAGING_GIT_SCRIPTS) {
      const text = readFileSync(join(REPO, relPath), 'utf8');
      const sourceFile = ts.createSourceFile(
        relPath,
        text,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.JS,
      );
      let importsGitEnv = false;
      let usesGitEnv = false;
      const rawGitCalls: string[] = [];

      const visit = (node: ts.Node) => {
        if (
          ts.isImportDeclaration(node) &&
          ts.isStringLiteral(node.moduleSpecifier) &&
          node.moduleSpecifier.text.endsWith('/git-env.mjs')
        ) {
          importsGitEnv = true;
        }
        if (ts.isCallExpression(node)) {
          const callee = node.expression.getText(sourceFile);
          const firstArg = node.arguments[0];
          if (callee === 'worktreeGit') usesGitEnv = true;
          if (callee === 'execFileSync' || callee === 'spawnSync') {
            const options = node.arguments[2];
            const sanitized = options && ts.isObjectLiteralExpression(options) &&
              options.properties.some((property) =>
                ts.isPropertyAssignment(property) && property.name.getText(sourceFile) === 'env' &&
                ts.isCallExpression(property.initializer) &&
                property.initializer.expression.getText(sourceFile) === 'sanitizedGitEnv',
              );
            if (sanitized) usesGitEnv = true;
            else if (firstArg && ts.isStringLiteral(firstArg) && firstArg.text === 'git') {
              const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
              rawGitCalls.push(`${relPath}:${line + 1} (${callee}('git', ...) without sanitizedGitEnv)`);
            }
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sourceFile);

      if (!importsGitEnv || !usesGitEnv) {
        violations.push(`${relPath}: must use tools/lib/git-env.mjs`);
      }
      violations.push(...rawGitCalls);
    }
    expect(violations).toEqual([]);
  });
});
