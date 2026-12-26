#!/usr/bin/env node
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { deflateSync } from 'node:zlib';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sanitizedGitEnv, verifyWorktreeRoot } from '../../../tools/lib/git-env.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'build');
const release = process.argv.includes('--release');
const define = { __ECHO_TEST_HOOK__: release ? 'false' : 'true' };

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'renderer'), { recursive: true });

// This helper runs only on macOS 26+; the Electron app still launches on older Macs.
if (process.platform === 'darwin') {
  execFileSync('xcrun', ['swiftc', '-parse-as-library', '-O', '-target', 'arm64-apple-macos26.0',
    join(root, 'native/MeetingCapture.swift'), '-o', join(out, 'echo-meeting-capture')], { stdio: 'inherit' });
}

// minifySyntax drops the branches the define turns dead, so a release bundle holds no test hook code.
const node = { bundle: true, platform: 'node', target: 'node24', external: ['electron'], define, logLevel: 'warning', sourcemap: !release, minifySyntax: release };
await Promise.all([
  build({ ...node, entryPoints: [join(root, 'src/main/main.ts')], outfile: join(out, 'main.cjs'), format: 'cjs' }),
  build({ ...node, entryPoints: [join(root, 'src/preload/meeting-panel.ts')], outfile: join(out, 'meeting-panel.cjs'), format: 'cjs' }),
  build({ ...node, entryPoints: [join(root, 'src/preload/preload.ts')], outfile: join(out, 'preload.cjs'), format: 'cjs' }),
  build({ ...node, entryPoints: [join(root, 'src/host/host.ts')], outfile: join(out, 'host.mjs'), format: 'esm' }),
  build({
    bundle: true, platform: 'browser', target: 'chrome140', format: 'esm', define, logLevel: 'warning', sourcemap: !release, minifySyntax: release,
    entryPoints: [join(root, 'src/renderer/main.tsx')], outfile: join(out, 'renderer/app.js'),
    jsx: 'automatic', jsxImportSource: 'preact',
  }),
]);
for (const file of ['index.html', 'styles.css', 'meeting.html', 'meeting.css']) copyFileSync(join(root, 'src/renderer', file), join(out, 'renderer', file));

// SIL Open Font License 1.1: each family's license ships beside its fonts. styles.css names these subsets.
const fonts = join(out, 'renderer', 'fonts');
mkdirSync(fonts, { recursive: true });
const require = createRequire(import.meta.url);
for (const family of ['geist', 'geist-mono']) {
  const from = dirname(require.resolve(`@fontsource-variable/${family}/package.json`));
  for (const subset of ['latin', 'latin-ext']) {
    const file = `${family}-${subset}-wght-normal.woff2`;
    copyFileSync(join(from, 'files', file), join(fonts, file));
  }
  copyFileSync(join(from, 'LICENSE'), join(fonts, `${family}-LICENSE.txt`));
}

// Dirty anywhere in the repository counts: the host bundles the organization API, and the app ships the person client.
const repository = resolve(root, '..', '..');
verifyWorktreeRoot(repository, { exactRoot: true });
const git = args => execFileSync('git', ['-C', repository, ...args], { cwd: repository, encoding: 'utf8', env: sanitizedGitEnv() }).trim();
writeFileSync(join(out, 'build-info.json'), JSON.stringify({
  source_sha: git(['rev-parse', 'HEAD']), dirty: git(['status', '--porcelain']) !== '',
}));

// macOS uses a black template image; other systems a light one.
writeFileSync(join(out, 'trayTemplate.png'), ring(32, [0, 0, 0]));
writeFileSync(join(out, 'tray.png'), ring(32, [240, 236, 230]));
if (release) {
  const { readFileSync } = await import('node:fs');
  const markers = ['ECHO_DESKTOP_TEST', 'echo-test:', 'installTestAuthority', '[client]', '[host]'];
  for (const file of ['main.cjs', 'preload.cjs', 'meeting-panel.cjs', 'host.mjs', 'renderer/app.js']) {
    const text = readFileSync(join(out, file), 'utf8');
    const found = markers.filter(marker => text.includes(marker));
    if (found.length > 0) throw new Error(`release bundle ${file} still contains test code: ${found.join(', ')}`);
  }
}
console.log(`built ${release ? 'release' : 'dev'} bundles into build/`);

function ring(size, [r, g, b]) {
  const rows = [];
  const center = (size - 1) / 2;
  for (let y = 0; y < size; y += 1) {
    const row = [0];
    for (let x = 0; x < size; x += 1) {
      const distance = Math.hypot(x - center, y - center);
      const alpha = Math.max(0, Math.min(1, 1.5 - Math.abs(distance - size * 0.34) / 1.2));
      row.push(r, g, b, Math.round(alpha * 255));
    }
    rows.push(Buffer.from(row));
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4);
  header[8] = 8; header[9] = 6; // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0)),
  ]);
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}
