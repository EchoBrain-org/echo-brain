import { execFileSync, spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import process from 'node:process';

// Git repository, worktree, index, object-store, and config overrides that can
// redirect `git -C <dir>` / `cwd` away from the intended checkout (INV-RELEASE-001).
export const SANITIZED_GIT_ENV_KEYS = Object.freeze([
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_ATTR_SOURCE',
  'GIT_CEILING_DIRECTORIES',
  'GIT_COMMON_DIR',
  'GIT_CONFIG',
  'GIT_CONFIG_COUNT',
  'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_NOSYSTEM',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_SYSTEM',
  'GIT_DIR',
  'GIT_DISCOVERY_ACROSS_FILESYSTEM',
  'GIT_GRAFT_FILE',
  'GIT_IMPLICIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_INTERNAL_SUPER_PREFIX',
  'GIT_NAMESPACE',
  'GIT_NO_REPLACE_OBJECTS',
  'GIT_OBJECT_DIRECTORY',
  'GIT_PREFIX',
  'GIT_REPLACE_REF_BASE',
  'GIT_SHALLOW_FILE',
  'GIT_WORK_TREE',
]);

const SANITIZED_KEY_SET = new Set(SANITIZED_GIT_ENV_KEYS);

export function isSanitizedGitEnvKey(key) {
  return (
    SANITIZED_KEY_SET.has(key) ||
    key.startsWith('GIT_CONFIG_KEY_') ||
    key.startsWith('GIT_CONFIG_VALUE_')
  );
}

export function sanitizedGitEnv(env = process.env) {
  const clean = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && !isSanitizedGitEnvKey(key)) clean[key] = value;
  }
  return clean;
}

function isSameOrInside(parent, child) {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

export function assertWorktreeBound(
  directory,
  toplevel,
  {
    exactRoot = true,
    fail = (message) => {
      throw new Error(message);
    },
  } = {},
) {
  const expected = realpathSync(resolve(directory));
  const actual = realpathSync(resolve(toplevel.trim()));
  const bound = exactRoot ? actual === expected : isSameOrInside(actual, expected);
  if (!bound) {
    fail(
      `Git worktree mismatch: expected ${exactRoot ? 'root' : 'directory inside'} ${expected}, resolved ${actual}`,
    );
  }
  return actual;
}

export function verifyWorktreeRoot(
  directory,
  {
    exactRoot = true,
    env = process.env,
    fail = (message) => {
      throw new Error(message);
    },
  } = {},
) {
  const result = spawnSync('git', ['-C', directory, 'rev-parse', '--show-toplevel'], {
    cwd: directory,
    encoding: 'utf8',
    env: sanitizedGitEnv(env),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.status !== 0) {
    fail(result.stderr?.trim() || 'git rev-parse --show-toplevel failed');
  }
  return assertWorktreeBound(directory, result.stdout, { exactRoot, fail });
}

/** @returns {Buffer} */
export function worktreeGit(directory, args, { env = process.env, maxBuffer, timeout } = {}) {
  return execFileSync('git', ['-C', directory, ...args], {
    cwd: directory,
    env: sanitizedGitEnv(env),
    ...(maxBuffer === undefined ? {} : { maxBuffer }),
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout,
  });
}
