import ts from 'typescript';

// A loader (`require`, a `createRequire` result) is a value that can be renamed, stored and called far away, so what it
// loads cannot be traced: acquiring one is refused. This guards reviewed source, not hostile or generated code.
const LOADER_NAMES = new Set([
  'require',
  'module',
  'createRequire',
  'getBuiltinModule',
]);
const REFLECTIVE_LOADER_NAMES = new Set([
  'module',
  'createRequire',
  'getBuiltinModule',
]);
const SAFE_NODE_MODULE_EXPORTS = new Set([
  'builtinModules',
  'isBuiltin',
  'syncBuiltinESMExports',
]);
const REFLECTIVE_PROPERTY_READERS = new Set([
  'get',
  'getOwnPropertyDescriptor',
]);

// A member name is never evaluated, so a loader word there is not a loader. Callers must check `parent.name === node`,
// which leaves out a computed name: `{ [require]: 1 }` does evaluate it.
const MEMBER_NAME_PARENT_KINDS = new Set([
  ts.SyntaxKind.PropertyAssignment,
  ts.SyntaxKind.PropertySignature,
  ts.SyntaxKind.PropertyDeclaration,
  ts.SyntaxKind.MethodSignature,
  ts.SyntaxKind.MethodDeclaration,
  ts.SyntaxKind.GetAccessor,
  ts.SyntaxKind.SetAccessor,
  ts.SyntaxKind.EnumMember,
]);

function literalText(node) {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
    ? node.text
    : null;
}

function staticString(node) {
  const literal = literalText(node);
  if (literal !== null) return literal;
  if (ts.isParenthesizedExpression(node)) return staticString(node.expression);
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.PlusToken
  ) {
    const left = staticString(node.left);
    const right = staticString(node.right);
    return left === null || right === null ? null : left + right;
  }
  if (ts.isTemplateExpression(node)) {
    let value = node.head.text;
    for (const span of node.templateSpans) {
      const expression = staticString(span.expression);
      if (expression === null) return null;
      value += expression + span.literal.text;
    }
    return value;
  }
  return null;
}

function staticPropertyName(node) {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isComputedPropertyName(node)) return staticString(node.expression);
  return staticString(node);
}

function importedName(specifier) {
  const name = specifier.propertyName ?? specifier.name;
  return ts.isIdentifier(name) ? name.text : literalText(name);
}

function isNodeModuleSpecifier(node) {
  const specifier = literalText(node);
  return specifier === 'module' || specifier === 'node:module';
}

function namesUnsafeNodeModuleExport(specifiers) {
  return specifiers.some(
    (specifier) =>
      !specifier.isTypeOnly &&
      !SAFE_NODE_MODULE_EXPORTS.has(importedName(specifier)),
  );
}

// `node:module` also loads through `Module`, its default export, `_load` and `runMain`, so only named exports that
// cannot load are allowed.
function exposesNodeModuleLoader(node) {
  if (
    ts.isImportDeclaration(node) &&
    isNodeModuleSpecifier(node.moduleSpecifier)
  ) {
    const clause = node.importClause;
    if (clause === undefined) return false;
    if (clause.isTypeOnly) return false;
    if (clause.name !== undefined) return true;
    const bindings = clause.namedBindings;
    if (bindings === undefined) return false;
    if (ts.isNamespaceImport(bindings)) return true;
    return namesUnsafeNodeModuleExport(bindings.elements);
  }
  if (
    ts.isExportDeclaration(node) &&
    node.moduleSpecifier !== undefined &&
    isNodeModuleSpecifier(node.moduleSpecifier)
  ) {
    if (node.isTypeOnly) return false;
    const clause = node.exportClause;
    if (clause === undefined || ts.isNamespaceExport(clause)) return true;
    return namesUnsafeNodeModuleExport(clause.elements);
  }
  if (
    ts.isImportEqualsDeclaration(node) &&
    !node.isTypeOnly &&
    ts.isExternalModuleReference(node.moduleReference) &&
    node.moduleReference.expression !== undefined &&
    isNodeModuleSpecifier(node.moduleReference.expression)
  ) {
    return true;
  }
  return (
    ts.isCallExpression(node) &&
    node.expression.kind === ts.SyntaxKind.ImportKeyword &&
    node.arguments[0] !== undefined &&
    isNodeModuleSpecifier(node.arguments[0])
  );
}

function readsLoaderNameReflectively(node) {
  if (
    (ts.isImportSpecifier(node) || ts.isExportSpecifier(node)) &&
    REFLECTIVE_LOADER_NAMES.has(importedName(node))
  ) {
    return true;
  }
  if (
    ts.isBindingElement(node) &&
    node.propertyName !== undefined &&
    REFLECTIVE_LOADER_NAMES.has(staticPropertyName(node.propertyName))
  ) {
    return true;
  }
  if (
    ts.isPropertyAssignment(node) &&
    isDestructuringAssignmentProperty(node) &&
    REFLECTIVE_LOADER_NAMES.has(staticPropertyName(node.name))
  ) {
    return true;
  }
  if (
    ts.isComputedPropertyName(node) &&
    REFLECTIVE_LOADER_NAMES.has(staticString(node.expression))
  ) {
    return true;
  }
  if (!ts.isCallExpression(node) || node.arguments.length < 2) return false;
  const propertyName = staticString(node.arguments[1]);
  if (!REFLECTIVE_LOADER_NAMES.has(propertyName)) return false;
  const callee = node.expression;
  return (
    ts.isPropertyAccessExpression(callee) &&
    ((callee.expression.getText() === 'Reflect' &&
      REFLECTIVE_PROPERTY_READERS.has(callee.name.text)) ||
      (callee.expression.getText() === 'Object' &&
        callee.name.text === 'getOwnPropertyDescriptor'))
  );
}

function isDestructuringAssignmentProperty(node) {
  let expression = node;
  while (expression.parent !== undefined) {
    const parent = expression.parent;
    if (
      ts.isBinaryExpression(parent) &&
      parent.left === expression &&
      parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ) {
      return true;
    }
    if (
      !ts.isObjectLiteralExpression(parent) &&
      !ts.isArrayLiteralExpression(parent) &&
      !ts.isParenthesizedExpression(parent) &&
      !(ts.isPropertyAssignment(parent) && parent.initializer === expression)
    ) {
      return false;
    }
    expression = parent;
  }
  return false;
}

// `require` only: a package.json exports map is modelled as `{ require: string }` and read back as `entry.require`.
function isRequireNamePosition(node) {
  const parent = node.parent;
  return (
    (MEMBER_NAME_PARENT_KINDS.has(parent.kind) && parent.name === node) ||
    (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
    ts.isImportSpecifier(parent) ||
    ts.isExportSpecifier(parent) ||
    (ts.isImportClause(parent) && parent.name === node) ||
    (ts.isBindingElement(parent) &&
      (parent.name === node || parent.propertyName === node)) ||
    ((ts.isVariableDeclaration(parent) || ts.isParameter(parent)) &&
      parent.name === node)
  );
}

function isLoaderReference(node) {
  if (exposesNodeModuleLoader(node) || readsLoaderNameReflectively(node))
    return true;
  if (
    ts.isElementAccessExpression(node) &&
    REFLECTIVE_LOADER_NAMES.has(staticString(node.argumentExpression))
  ) {
    return true;
  }
  if (!ts.isIdentifier(node) || !LOADER_NAMES.has(node.text)) return false;
  const parent = node.parent;
  if (MEMBER_NAME_PARENT_KINDS.has(parent.kind) && parent.name === node) {
    return false;
  }
  return node.text === 'require' ? !isRequireNamePosition(node) : true;
}

export function collectModuleReferences(sourceFile) {
  const references = [];

  // CommonJS has `require` and `module.require` as ambient names, so there may be no token to find.
  if (/\.(?:cjs|cts)$/.test(sourceFile.fileName)) {
    references.push({
      specifier: null,
      expression: '<CommonJS module scope>',
      kind: 'module-loader',
      line: 1,
    });
  }

  function record(node, expression, kind) {
    references.push({
      specifier: literalText(expression),
      expression: expression.getText(sourceFile),
      kind,
      line:
        sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
          .line + 1,
    });
  }

  function visit(node) {
    if (
      ts.isTypeNode(node) ||
      (ts.isImportSpecifier(node) && node.isTypeOnly) ||
      (ts.isExportSpecifier(node) && node.isTypeOnly)
    ) {
      return;
    }
    if (isLoaderReference(node)) {
      record(node, node, 'module-loader');
    }
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined
    ) {
      record(
        node,
        node.moduleSpecifier,
        ts.isImportDeclaration(node) ? 'import' : 're-export',
      );
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      !node.isTypeOnly &&
      ts.isExternalModuleReference(node.moduleReference) &&
      node.moduleReference.expression !== undefined
    ) {
      record(node, node.moduleReference.expression, 'import-equals');
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword
    ) {
      record(node, node.arguments[0] ?? node.expression, 'dynamic-import');
    }
    if (
      (ts.isImportDeclaration(node) && node.importClause?.isTypeOnly) ||
      (ts.isExportDeclaration(node) && node.isTypeOnly) ||
      (ts.isImportEqualsDeclaration(node) && node.isTypeOnly)
    ) {
      return;
    }
    ts.forEachChild(node, visit);
  }

  const types = node => {
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      record(node, node.argument.literal, 'import-type');
    }
    if (ts.isImportEqualsDeclaration(node) && node.isTypeOnly &&
        ts.isExternalModuleReference(node.moduleReference) && node.moduleReference.expression) {
      record(node, node.moduleReference.expression, 'import-type');
    }
    ts.forEachChild(node, types);
  };
  types(sourceFile);
  visit(sourceFile);
  return references;
}
