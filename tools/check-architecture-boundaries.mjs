#!/usr/bin/env node
// Enforce complete workspace ownership, inward dependency directions, public
// exports, and layer allowlists against source.
import { isBuiltin } from 'node:module';
import { dirname, posix } from 'node:path';
import process from 'node:process';
import ts from 'typescript';
import { collectModuleReferences } from './lib/module-references.mjs';
import { repositoryWorktree, textFile } from './lib/repository-files.mjs';
import { checkProviderOwnership, repositoryWorkspaces } from './lib/provider-ownership.mjs';

const REPO = process.cwd();

const PRODUCT_BOUNDARY_MANIFEST = 'product/source-boundary.v1.json';
const SOURCE_FILE_RE = /\.(?:[cm]?[jt]sx?)$/;

// Node builtins for the workspaces without layer rules. A workspace with a
// source-boundary.v1.json allows them per layer.
const ALLOWED_BUILTINS = {
  'packages/federation-protocol': ['buffer', 'crypto'],
  'packages/organization-protocol': ['buffer'],
  'providers/confluence': ['crypto'],
  'providers/granola': ['crypto'],
  'providers/jira': ['crypto'],
  'providers/openrouter': [
    'child_process', 'crypto', 'fs', 'fs/promises', 'http', 'https', 'os', 'path', 'string_decoder',
  ],
  'providers/shared': ['crypto'],
  'providers/slack/client': ['buffer'],
  'providers/slack/server': ['crypto', 'path'],
  'providers/synthetic-demo': ['fs/promises', 'path'],
};

function isWithin(path, root) {
  return path === root || path.startsWith(`${root}/`);
}

function parseSourceFile(path, source) {
  return ts.createSourceFile(
    path,
    source,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith('.tsx') || path.endsWith('.jsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

function moduleReferences(path, source) {
  return collectModuleReferences(parseSourceFile(path, source));
}

function resolveRelative(tree, importer, spec) {
  const base = dirname(importer);
  const target = posix.normalize(posix.join(base, spec));
  const cands = [];
  if (spec.endsWith('.js')) {
    cands.push(target.slice(0, -3) + '.ts', target.slice(0, -3) + '.mts');
  }
  cands.push(target, target + '.ts', target + '.mts', posix.join(target, 'index.ts'));
  for (const c of cands) if (tree.has(c)) return c;
  return null;
}

function packageName(specifier) {
  return specifier.startsWith('@')
    ? specifier.split('/').slice(0, 2).join('/')
    : specifier.split('/')[0];
}

function runtimeDependencies(packageJson) {
  return new Map(
    Object.entries({
      ...(packageJson.dependencies ?? {}),
      ...(packageJson.optionalDependencies ?? {}),
      ...(packageJson.peerDependencies ?? {}),
    }),
  );
}

function exportPatternMatches(subpath, pattern) {
  if (pattern === subpath) return true;
  const star = pattern.indexOf('*');
  if (star === -1) return false;
  return (
    subpath.startsWith(pattern.slice(0, star)) &&
    subpath.endsWith(pattern.slice(star + 1))
  );
}

function isPublicWorkspaceSpecifier(specifier, workspaceName, packageJson) {
  const subpath = specifier === workspaceName ? '.' : `.${specifier.slice(workspaceName.length)}`;
  const exports = packageJson.exports;
  if (typeof exports === 'string') return subpath === '.';
  if (exports === null || typeof exports !== 'object' || Array.isArray(exports)) return false;
  const keys = Object.keys(exports);
  if (keys.every((key) => !key.startsWith('.'))) return subpath === '.';
  return keys.some((key) => exportPatternMatches(subpath, key));
}

function checkWorkspaceBoundaries(tree, errors) {
  const workspaces = repositoryWorkspaces(tree);
  const workspaceByName = new Map(workspaces.map((workspace) => [workspace.name, workspace]));

  for (const path of tree.keys()) {
    if (!path.startsWith('providers/') || !SOURCE_FILE_RE.test(path)) continue;
    // Use the nearest package so a nested, unregistered package cannot borrow
    // its parent's registration.
    let packageRoot = posix.dirname(path);
    while (isWithin(packageRoot, 'providers') && !tree.has(`${packageRoot}/package.json`)) {
      packageRoot = posix.dirname(packageRoot);
    }
    if (!workspaces.some(({ root }) => root === packageRoot)) {
      errors.push(`provider source must belong to a registered workspace package: ${path}`);
    }
  }

  for (const { root, source, name, packageJson } of workspaces) {
    const dependencies = runtimeDependencies(packageJson);
    const layers = textFile(tree, `${root}/source-boundary.v1.json`);
    const layerRules = layers === null ? null : JSON.parse(layers).layer_rules;
    const allowedBuiltins = new Set(
      layerRules?.flatMap((rule) => rule.allowed_node_builtins) ?? ALLOWED_BUILTINS[root],
    );

    for (const [dependency, version] of dependencies) {
      const target = workspaceByName.get(dependency);
      if (target !== undefined && version !== target.packageJson.version) {
        errors.push(
          `${name}: workspace dependency ${dependency} must exactly match version ${target.packageJson.version}`,
        );
      }
    }

    for (const path of tree.keys()) {
      if (!SOURCE_FILE_RE.test(path) || !isWithin(path, source)) continue;
      const matchingLayerRules = layerRules?.filter((rule) => posix.matchesGlob(path, rule.from)) ?? [];
      if (layerRules !== null && matchingLayerRules.length === 0) {
        errors.push(`${name}: owned source file has no layer rule: ${path}`);
      }
      for (const reference of moduleReferences(path, textFile(tree, path))) {
        const specifier = reference.specifier;
        if (reference.kind === 'module-loader') {
          errors.push(
            `${name}: module loaders are forbidden; use a static import or import() in ${path}:${reference.line}`,
          );
          continue;
        }
        if (specifier === null) {
          errors.push(
            `${name}: non-literal module loading is forbidden in ${path}:${reference.line} (${reference.kind})`,
          );
          continue;
        }
        if (specifier.startsWith('.')) {
          const resolved = resolveRelative(tree, path, specifier);
          if (resolved === null) {
            errors.push(`${name}: unresolved repository edge ${specifier} from ${path}`);
            continue;
          }
          if (!isWithin(resolved, source)) {
            errors.push(`${name}: edge leaves allowed source boundary: ${path} -> ${resolved}`);
          }
          for (const rule of matchingLayerRules) {
            if (!rule.allowed_imports.some((pattern) => posix.matchesGlob(resolved, pattern))) {
              errors.push(`${name}: layer rule '${rule.name}' rejects edge: ${path} -> ${resolved}`);
            }
          }
          continue;
        }

        if (isBuiltin(specifier)) {
          const builtin = specifier.replace(/^node:/, '');
          if (!allowedBuiltins.has(builtin)) {
            errors.push(`${name}: Node builtin ${specifier} is not boundary-allowlisted in ${path}`);
          }
          for (const rule of matchingLayerRules) {
            if (!rule.allowed_node_builtins.includes(builtin)) {
              errors.push(`${name}: layer rule '${rule.name}' rejects Node builtin ${specifier} in ${path}`);
            }
          }
          continue;
        }

        const importedPackage = packageName(specifier);
        const workspace = workspaceByName.get(importedPackage);
        const kind = workspace === undefined ? 'external' : 'workspace';
        if (!dependencies.has(importedPackage)) {
          errors.push(`${name}: ${kind} import ${importedPackage} is not allowed in ${path}`);
        }
        if (workspace !== undefined && !isPublicWorkspaceSpecifier(specifier, importedPackage, workspace.packageJson)) {
          errors.push(`${name}: workspace deep import is not exported: ${specifier} in ${path}`);
        }
        for (const rule of matchingLayerRules) {
          if (!rule[`allowed_${kind}_packages`].includes(importedPackage)) {
            errors.push(
              `${name}: layer rule '${rule.name}' rejects ${kind} import ${importedPackage} in ${path}`,
            );
          }
        }
      }
    }
  }
}

function main() {
  const tree = repositoryWorktree(REPO);
  const boundary = JSON.parse(textFile(tree, PRODUCT_BOUNDARY_MANIFEST));
  const errors = [];
  checkWorkspaceBoundaries(tree, errors);

  const accepted = new Set(['boundary_version', 'adapter_architecture']);
  for (const field of Object.keys(boundary)) if (!accepted.has(field)) {
    errors.push(`retired machine boundary field is unsupported: ${field}; declare active products in workspace boundaries`);
  }

  let providerOwnership = null;
  try {
    providerOwnership = checkProviderOwnership(tree, boundary.adapter_architecture, resolveRelative, errors);
  } catch (error) {
    errors.push('provider ownership manifest is invalid: ' + error.message);
  }

  const result = {
    ok: errors.length === 0,
    provider_architecture: providerOwnership,
    errors,
  };
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  // Let the report drain: a piped stdout is asynchronous on macOS.
  if (!result.ok) process.exitCode = 1;
}

main();
