import { posix } from 'node:path';
import { textFile } from './repository-files.mjs';
import { providerModuleGraph } from './provider-module-graph.mjs';

const MODULE = /\.[cm]?[jt]sx?$/;
const TEST = /(?:^|\/)(?:tests?|__tests__)\//;
const within = (path, root) => path === root || path.startsWith(`${root}/`);

function fieldBuildSources(tree) {
  const root = 'product/echo-field';
  const project = (textFile(tree, `${root}/EchoField.xcodeproj/project.pbxproj`) ?? '')
    .replace(/"(?:\\.|[^"\\])*"|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, match => match.startsWith('/') ? '' : match);
  const objects = new Map();
  const definitions = /^([ \t]+)([A-F0-9]{24})\s*=\s*\{([^\n{}]*|[\s\S]*?^\1)\};/gm;
  for (const [, , id, body] of project.matchAll(definitions)) objects.set(id, body);

  const object = id => objects.get(id) ?? '';
  const field = (body, key) => body.match(new RegExp('(?:^|;)\\s*' + key + '\\s*=\\s*([^;]+);'))?.[1]
    .trim().replace(/^"(.*)"$/, '$1');
  const ids = (body, key) => field(body, key)?.match(/\b[A-F0-9]{24}\b/g) ?? [];
  const projectRoot = object(project.match(/^\s*rootObject\s*=\s*([A-F0-9]{24})\s*;/m)?.[1]);
  const targetDirectories = new Map([
    ['EchoField', ['Field', 'application']],
    ['FieldTests', ['FieldTests', 'bundle.unit-test']],
    ['FieldUITests', ['FieldUITests', 'bundle.ui-testing']],
  ]);
  const sources = new Set();
  if (field(projectRoot, 'isa') !== 'PBXProject') return sources;
  for (const targetId of ids(projectRoot, 'targets')) {
    const target = object(targetId);
    const ownership = targetDirectories.get(field(target, 'name'));
    if (!ownership || field(target, 'isa') !== 'PBXNativeTarget' ||
        field(target, 'productType') !== `com.apple.product-type.${ownership[1]}`) continue;
    const [directory] = ownership;
    for (const phaseId of ids(target, 'buildPhases')) {
      const phase = object(phaseId);
      if (field(phase, 'isa') !== 'PBXSourcesBuildPhase') continue;
      for (const fileId of ids(phase, 'files')) {
        const buildFile = object(fileId);
        if (field(buildFile, 'isa') !== 'PBXBuildFile') continue;
        const reference = object(field(buildFile, 'fileRef'));
        if (field(reference, 'isa') !== 'PBXFileReference' || field(reference, 'sourceTree') !== 'SOURCE_ROOT') continue;
        const path = field(reference, 'path');
        if (path && posix.dirname(path) === directory && /^[A-Za-z0-9_-]+\.swift$/.test(posix.basename(path))) sources.add(`${root}/${path}`);
      }
    }
  }
  return sources;
}

export function repositoryWorkspaces(tree) {
  const json = path => JSON.parse(textFile(tree, path));
  return json('package.json').workspaces.map(root => {
    const packageJson = json(`${root}/package.json`);
    const source = posix.join(root, json(`${root}/tsconfig.json`).compilerOptions.rootDir);
    return { root, source, name: packageJson.name, packageJson };
  });
}

export function checkProviderOwnership(tree, architecture, resolveRelative, errors) {
  if (!architecture || architecture.ownership_version !== 1 ||
      !Array.isArray(architecture.provider_roots) ||
      (architecture.shared_provider_roots !== undefined && !Array.isArray(architecture.shared_provider_roots)) ||
      !Array.isArray(architecture.bootstrap_entrypoints)) {
    errors.push('provider architecture requires versioned ownership and bootstrap declarations');
    return null;
  }
  const accepted = new Set(['ownership_version', 'provider_roots', 'shared_provider_roots', 'bootstrap_entrypoints']);
  for (const key of Object.keys(architecture)) if (!accepted.has(key)) {
    errors.push(`provider architecture field is unsupported or retired: ${key}`);
  }
  const providerRoots = architecture.provider_roots;
  const sharedProviderRoots = architecture.shared_provider_roots ?? [];
  const allProviderRoots = [...providerRoots, ...sharedProviderRoots];
  const bootstrap = new Set(architecture.bootstrap_entrypoints);
  if (allProviderRoots.length !== new Set(allProviderRoots).size || bootstrap.size !== architecture.bootstrap_entrypoints.length) {
    errors.push('provider ownership declarations must be unique');
  }
  for (const root of allProviderRoots) if (typeof root !== 'string' || !/^providers\/[a-z][a-z0-9-]*$/.test(root)) {
    errors.push(`provider must have one repository-root folder: ${root}`);
  }
  const workspaces = repositoryWorkspaces(tree);
  const graph = providerModuleGraph(tree, resolveRelative, errors);
  const fieldSources = fieldBuildSources(tree);
  for (const path of tree.keys()) {
    if (path === 'product/echo-desktop/native/MeetingCapture.swift' || fieldSources.has(path)) continue;
    if ((path.startsWith('product/') || path.startsWith('providers/')) && path.endsWith('.swift')) {
      errors.push(`Swift source is retired and has no builder: ${path}`);
    }
  }
  const workspaceOf = path => workspaces.find(({ root, source, packageJson }) =>
    within(path, source) || path === `${root}/package.json` ||
    // A runtime asset is owned by the package that ships it.
    (!MODULE.test(path) && packageJson.files.some(pattern => posix.matchesGlob(path, `${root}/${pattern}`))));
  const provider = path => allProviderRoots.find(root => within(path, root));
  const production = [...tree.keys()].filter(path => {
    if (!MODULE.test(path)) return false;
    // A test-named folder inside shipped source is still production source.
    if (workspaceOf(path)) return true;
    if (TEST.test(path)) return false;
    return ['packages', 'services', 'src', 'providers'].some(root => within(path, root));
  });
  for (const root of allProviderRoots) if (!production.some(path => within(path, root))) {
    errors.push(`provider root has no implementation: ${root}`);
  }
  for (const path of bootstrap) if (!tree.has(path) || !production.includes(path) || provider(path)) {
    errors.push(`bootstrap entrypoint must name a composing source module: ${path}`);
  }
  const owner = path => {
    const workspace = workspaceOf(path);
    if (!workspace) return null;
    if (bootstrap.has(path)) return { kind: 'bootstrap', workspace };
    const root = provider(path);
    if (root) return { kind: sharedProviderRoots.includes(root) ? 'shared-provider' : 'provider', provider: root, workspace };
    if (within(path, 'providers')) return null;
    return { kind: 'neutral', workspace };
  };
  const edges = [];
  const workspaceEdges = new Map();
  const checkEdge = (from, to, path, target) => {
    if (from.kind === 'neutral' && to.kind !== 'neutral') {
      errors.push(`neutral module reaches ${to.kind}: ${path} -> ${target}`);
    }
    if (within(from.workspace.root, 'packages') && (within(target, 'services') || within(target, 'src/product'))) {
      errors.push(`neutral library imports a composing application: ${path} -> ${target}`);
    }
    if ((from.kind === 'provider' || from.kind === 'shared-provider') && (to.kind === 'bootstrap' || within(target, 'services'))) {
      errors.push(`provider imports the composing service: ${path} -> ${target}`);
    }
    if ((from.kind === 'provider' || from.kind === 'shared-provider') && within(target, 'src/product')) {
      errors.push(`provider imports the composing application: ${path} -> ${target}`);
    }
    if (from.kind === 'shared-provider' && to.kind === 'provider') {
      errors.push(`shared provider library imports a concrete provider or application: ${path} -> ${target}`);
    }
    if (from.kind === 'provider' && to.kind === 'provider' && from.provider !== to.provider) {
      errors.push(`cross-provider dependency: ${path} -> ${target}`);
    }
    if (from.workspace.name !== to.workspace.name) {
      if (!workspaceEdges.has(from.workspace.name)) workspaceEdges.set(from.workspace.name, new Set());
      workspaceEdges.get(from.workspace.name).add(to.workspace.name);
    }
  };
  // An unused dependency still decides the install and build closure, so manifests obey the same direction and cycle rules.
  const workspaceByName = new Map(workspaces.map(workspace => [workspace.name, workspace]));
  for (const { root, packageJson } of workspaces) {
    const path = `${root}/package.json`;
    const from = owner(path);
    if (!from) continue;
    // An application manifest lists the dependencies its bootstrap modules select.
    if (within(root, 'services') || within(root, 'src/product')) {
      from.kind = 'bootstrap';
    }
    for (const name of Object.keys({ ...packageJson.dependencies, ...packageJson.optionalDependencies, ...packageJson.peerDependencies })) {
      const dependency = workspaceByName.get(name);
      if (dependency === undefined) continue;
      const target = `${dependency.root}/package.json`;
      const to = owner(target);
      if (to) checkEdge(from, to, path, target);
    }
  }
  for (const path of production) {
    const from = owner(path);
    if (!from) { errors.push(`production module has no architecture owner: ${path}`); continue; }
    for (const target of graph.targets(path)) {
      const to = owner(target);
      edges.push([path, target]);
      if (!to) { errors.push(`production dependency has no architecture owner: ${path} -> ${target}`); continue; }
      checkEdge(from, to, path, target);
    }
  }
  const visited = new Set(), active = new Set(), cycles = [];
  function visit(name, chain) {
    if (active.has(name)) { cycles.push([...chain, name]); return; }
    if (visited.has(name)) return;
    active.add(name);
    for (const next of workspaceEdges.get(name) ?? []) visit(next, [...chain, name]);
    active.delete(name); visited.add(name);
  }
  for (const name of workspaceEdges.keys()) visit(name, []);
  for (const cycle of cycles) errors.push(`workspace dependency cycle: ${cycle.join(' -> ')}`);
  return {
    provider_roots: [...providerRoots].sort(),
    shared_provider_roots: [...sharedProviderRoots].sort(),
    production_modules: production.length,
    module_edges: edges.length,
    workspace_edges: [...workspaceEdges.values()].reduce((count, targets) => count + targets.size, 0),
    workspace_cycles: cycles,
    bootstrap_entrypoints: [...bootstrap].sort(),
  };
}
