import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO = resolve(import.meta.dirname, '../..');

function git(...args: string[]): string {
  const r = spawnSync('git', ['-C', REPO, ...args], {
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  });
  if (r.status !== 0)
    throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout;
}

describe('product source independence', () => {
  it('no tracked entry is a symlink or gitlink (submodule)', () => {
    const lines = git('ls-tree', '-r', 'HEAD').trim().split('\n');
    for (const line of lines) {
      const mode = line.split(/\s+/)[0];
      expect(mode, line).not.toBe('120000'); // symlink
      expect(mode, line).not.toBe('160000'); // gitlink / submodule
    }
  });

  it('has no submodule configuration', () => {
    expect(git('ls-files', '.gitmodules').trim()).toBe('');
  });
});
