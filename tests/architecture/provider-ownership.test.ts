import { readFileSync, readdirSync } from 'node:fs';
import { posix, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const { checkProviderOwnership } = await import(pathToFileURL(resolve(import.meta.dirname, '../../tools/lib/provider-ownership.mjs')).href);
type Tree = Map<string, { bytes: Buffer }>;

function fixture(shared = true) {
  const tree: Tree = new Map();
  const source = (path: string, content: string) => tree.set(path, { bytes: Buffer.from(content) });
  const json = (path: string, value: unknown) => source(path, JSON.stringify(value));
  const roots = ['packages/contracts', 'providers/alpha', 'providers/beta', 'services/authority', ...(shared ? ['providers/shared', 'providers/common'] : [])];
  const name = (root: string) => `@fixture/${root.split('/')[1]}`;
  json('package.json', { workspaces: roots });
  for (const root of roots) {
    json(`${root}/package.json`, { name: name(root), exports: { '.': './dist/index.js' }, files: ['dist/**'] });
    json(`${root}/tsconfig.json`, { compilerOptions: { rootDir: 'src', outDir: 'dist' } });
    source(`${root}/src/index.ts`, 'export const value = 1;');
  }
  const architecture = {
    ownership_version: 1,
    provider_roots: ['providers/alpha', 'providers/beta'],
    ...(shared ? { shared_provider_roots: ['providers/shared', 'providers/common'] } : {}),
    bootstrap_entrypoints: ['services/authority/src/index.ts'],
  };
  return {
    source,
    import(from: string, target: string) { source(`${from}/src/index.ts`, `import '${name(target)}';`); },
    check() {
      const errors: string[] = [];
      const report = checkProviderOwnership(tree, architecture, (files: Tree, importer: string, specifier: string) => {
        const target = posix.join(posix.dirname(importer), specifier);
        return [target, target.replace(/\.js$/, '.ts')].find(path => files.has(path)) ?? null;
      }, errors);
      return { errors, report };
    },
  };
}

describe('shared provider library ownership', () => {
  it('allows concrete providers to share adapters while shared libraries depend only inward', () => {
    const repository = fixture();
    repository.import('services/authority', 'providers/alpha');
    repository.import('providers/alpha', 'providers/shared');
    repository.import('providers/shared', 'providers/common');
    repository.import('providers/common', 'packages/contracts');
    const { errors, report } = repository.check();
    expect(errors).toEqual([]);
    expect(report.shared_provider_roots).toEqual(['providers/common', 'providers/shared']);
    expect(report.workspace_edges).toBe(4);
  });

  it.each([
    ['refuses the reverse dependency from a shared library to a concrete provider', 'providers/shared', 'providers/alpha', 'shared provider library imports a concrete provider or application'],
    ['keeps neutral libraries unaware of shared provider implementations', 'packages/contracts', 'providers/shared', 'neutral module reaches shared-provider'],
    ['refuses shared library dependencies on a service bootstrap', 'providers/shared', 'services/authority', 'provider imports the composing service'],
    ['preserves the concrete-to-concrete provider prohibition', 'providers/alpha', 'providers/beta', 'cross-provider dependency'],
  ])('%s', (_name, from, to, errorPrefix) => {
    const repository = fixture();
    repository.import(from, to);
    expect(repository.check().errors).toEqual([`${errorPrefix}: ${from}/src/index.ts -> ${to}/src/index.ts`]);
  });

  it('defaults the optional shared-root declaration to an empty list', () => {
    const { errors, report } = fixture(false).check();
    expect(errors).toEqual([]);
    expect(report.shared_provider_roots).toEqual([]);
  });
});

describe('Swift source ownership', () => {
  const root = 'product/echo-field';
  const projectPath = `${root}/EchoField.xcodeproj/project.pbxproj`;
  const project = () => readFileSync(resolve(import.meta.dirname, '../..', projectPath), 'utf8');
  const swiftError = (path: string) => `Swift source is retired and has no builder: ${path}`;

  it('admits the desktop capture helper and the actual iPhone app and test target sources', () => {
    const repository = fixture();
    repository.source(projectPath, project());
    repository.source('product/echo-desktop/native/MeetingCapture.swift', '');
    for (const folder of ['Field', 'FieldTests', 'FieldUITests']) {
      const files = readdirSync(resolve(import.meta.dirname, '../..', root, folder));
      expect(files.some(file => file.endsWith('.swift'))).toBe(true);
      for (const file of files.filter(file => file.endsWith('.swift'))) {
        repository.source(`${root}/${folder}/${file}`, '');
      }
    }
    expect(repository.check().errors).toEqual([]);
  });

  it('keeps target membership when Xcode annotates IDs and writes short objects inline', () => {
    const repository = fixture();
    const saved = project()
      .replace(/\b[A-F0-9]{24}\b/g, '$& /* Xcode label */')
      .replace(/\{\s*isa = PBX(?:BuildFile|FileReference);[^{}]+\};/g, object => object.replace(/\s+/g, ' '))
      .replace('"Field/FieldApp.swift"', 'Field/FieldApp.swift');
    repository.source(projectPath, saved);
    repository.source(`${root}/Field/FieldApp.swift`, '');
    expect(repository.check().errors).toEqual([]);
  });

  it('refuses Swift files outside their declared target, including a file reference without a sources build phase', () => {
    const repository = fixture();
    const unbuilt = `${root}/Field/FieldApp.swift`;
    const misplaced = `${root}/Field/NotATest.swift`;
    const projectText = project()
      .replace('isa = PBXSourcesBuildPhase;', 'isa = PBXResourcesBuildPhase;')
      .replace('FieldTests/CaptureTests.swift', 'Field/NotATest.swift');
    repository.source(projectPath, projectText);
    const paths = [unbuilt, misplaced, `${root}/Field/Stray.swift`, `${root}/FieldTests/Stray.swift`,
      `${root}/FieldUITests/Stray.swift`, `${root}/Stray.swift`, 'product/unregistered.swift', 'providers/alpha/Stray.swift'];
    for (const path of paths) repository.source(path, '');
    expect(repository.check().errors).toEqual(paths.map(swiftError));
  });
});
