import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
  OIDC_LOGIN_ATTEMPT_LIFETIME_MS,
  PERSON_ACCESS_CREDENTIAL_LIFETIME_MS,
  PERSON_LOGIN_GRANT_LIFETIME_MS,
  PERSON_SESSION_HARD_REAUTHENTICATION_MS,
} from '@echo-brain/organization-authority-kernel/domain/person-session-rules';

const REPO = resolve(import.meta.dirname, '../..');
const { repositoryWorktree, textFile } = (await import(
  pathToFileURL(join(REPO, 'tools/lib/repository-files.mjs')).href
)) as {
  repositoryWorktree: (root: string) => ReadonlyMap<string, string>;
  textFile: (tree: ReadonlyMap<string, string>, path: string) => string | null;
};

const SOURCE_OF_TRUTH =
  'packages/organization-authority-kernel/src/domain/person-session-rules.ts';
const CODE_FILE_RE = /\.(?:[cm]?[jt]sx?)$/;
const SQL_BASELINE_RE = /^packages\/[^/]+\/baselines\/.+\.sql$/;

const LIFETIME_CONSTANTS: ReadonlyMap<string, number> = new Map([
  ['PERSON_SESSION_HARD_REAUTHENTICATION_MS', PERSON_SESSION_HARD_REAUTHENTICATION_MS],
  ['PERSON_ACCESS_CREDENTIAL_LIFETIME_MS', PERSON_ACCESS_CREDENTIAL_LIFETIME_MS],
  ['PERSON_LOGIN_GRANT_LIFETIME_MS', PERSON_LOGIN_GRANT_LIFETIME_MS],
  ['OIDC_LOGIN_ATTEMPT_LIFETIME_MS', OIDC_LOGIN_ATTEMPT_LIFETIME_MS],
]);

const hardReauthSeconds = PERSON_SESSION_HARD_REAUTHENTICATION_MS / 1_000;
const DUPLICATE_CONSTANT_NAME_RE =
  /^(?:PERSON_)?(?:SESSION_)?(?:HARD_REAUTH|REAUTHENTICATION|ACCESS_CREDENTIAL|LOGIN_GRANT|OIDC_LOGIN_ATTEMPT).*_(?:MS|SECONDS|DAYS|HOURS|MINUTES|TTL|LIFETIME)$|^SESSION_(?:LIFETIME|TTL|MAX_AGE|DURATION)_(?:MS|SECONDS|DAYS)$/i;
const SESSION_CONTEXT_RE =
  /person-session-rules|authority_person_session_|hard_reauthentication|reauth|session|sign[_-]?in|login|credential/i;
const AUTHORITY_SESSION_PATH_RE =
  /^(?:packages\/organization-authority-kernel|services\/organization-authority)\//;
const AUTHORITY_SESSION_CONTEXT_RE =
  /person-session-rules|PersonIdentitySessionApplication|signInInProcess|authority_person_session_/;
const SESSION_SQL_TABLES_RE =
  /\bauthority_(?:person_login_grants|oidc_login_attempts|person_session_families|person_session_credentials)\b/i;
const SQL_LIFETIME_OFFSET_RE =
  /'[+-]\s*\d+\s*(?:years?|months?|days?|hours?|minutes?)'|'[+-]\s*(?:600|900|43200|604800|31536000)\s*seconds?'/gi;

function evalNumeric(node: ts.Expression, scope: ReadonlyMap<string, number>): number | undefined {
  if (ts.isNumericLiteral(node)) {
    const value = Number(node.text);
    return Number.isFinite(value) ? value : undefined;
  }
  if (ts.isParenthesizedExpression(node)) {
    return evalNumeric(node.expression, scope);
  }
  if (ts.isPrefixUnaryExpression(node)) {
    const operand = evalNumeric(node.operand, scope);
    if (operand === undefined) return undefined;
    if (node.operator === ts.SyntaxKind.PlusToken) return operand;
    if (node.operator === ts.SyntaxKind.MinusToken) return -operand;
    return undefined;
  }
  if (ts.isIdentifier(node)) {
    return scope.get(node.text);
  }
  if (ts.isBinaryExpression(node)) {
    const left = evalNumeric(node.left, scope);
    const right = evalNumeric(node.right, scope);
    if (left === undefined || right === undefined) return undefined;
    switch (node.operatorToken.kind) {
      case ts.SyntaxKind.AsteriskToken:
        return left * right;
      case ts.SyntaxKind.SlashToken:
        return right === 0 ? undefined : left / right;
      case ts.SyntaxKind.PlusToken:
        return left + right;
      case ts.SyntaxKind.MinusToken:
        return left - right;
      default:
        return undefined;
    }
  }
  return undefined;
}

function isDurationLiteralOrProduct(node: ts.Node): node is ts.Expression {
  return (
    ts.isNumericLiteral(node) ||
    (ts.isBinaryExpression(node) &&
      (node.operatorToken.kind === ts.SyntaxKind.AsteriskToken ||
        node.operatorToken.kind === ts.SyntaxKind.SlashToken))
  );
}

function lineNumber(sourceFile: ts.SourceFile, node: ts.Node): number {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

function findCodeSessionLifetimeViolations(path: string, source: string): string[] {
  if (path === SOURCE_OF_TRUTH) return [];
  const parsed = ts.createSourceFile(
    path,
    source,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith('.tsx') || path.endsWith('.jsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const inSessionContext =
    SESSION_CONTEXT_RE.test(path) || SESSION_CONTEXT_RE.test(source);
  const inAuthoritySessionContext =
    AUTHORITY_SESSION_PATH_RE.test(path) && AUTHORITY_SESSION_CONTEXT_RE.test(source);
  const violations: string[] = [];

  const checkExpression = (
    node: ts.Expression,
    scope: ReadonlyMap<string, number>,
  ): boolean => {
    const value = evalNumeric(node, scope);
    if (value === undefined) return false;
    const text = node.getText(parsed);
    const line = lineNumber(parsed, node);
    if (inSessionContext && value === PERSON_SESSION_HARD_REAUTHENTICATION_MS) {
      violations.push(
        `${path}:${line}: restates PERSON_SESSION_HARD_REAUTHENTICATION_MS (${text}); import PERSON_SESSION_HARD_REAUTHENTICATION_MS from @echo-brain/organization-authority-kernel/domain/person-session-rules`,
      );
      return true;
    }
    if (inAuthoritySessionContext) {
      if (value === hardReauthSeconds) {
        violations.push(
          `${path}:${line}: restates PERSON_SESSION_HARD_REAUTHENTICATION_MS in seconds (${text}); derive from PERSON_SESSION_HARD_REAUTHENTICATION_MS in @echo-brain/organization-authority-kernel/domain/person-session-rules`,
        );
        return true;
      }
      for (const [constantName, constantValue] of LIFETIME_CONSTANTS) {
        if (constantName === 'PERSON_SESSION_HARD_REAUTHENTICATION_MS') continue;
        if (value === constantValue) {
          violations.push(
            `${path}:${line}: restates ${constantName} (${text}); import ${constantName} from @echo-brain/organization-authority-kernel/domain/person-session-rules`,
          );
          return true;
        }
      }
    }
    return false;
  };

  const visit = (node: ts.Node, scope: Map<string, number>): void => {
    if (
      ts.isBlock(node) ||
      ts.isModuleBlock(node) ||
      ts.isCaseClause(node) ||
      ts.isDefaultClause(node)
    ) {
      const childScope = new Map(scope);
      ts.forEachChild(node, (child) => visit(child, childScope));
      return;
    }

    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const name = node.name.text;
      if (
        LIFETIME_CONSTANTS.has(name) ||
        DUPLICATE_CONSTANT_NAME_RE.test(name)
      ) {
        violations.push(
          `${path}:${lineNumber(parsed, node)}: duplicates session lifetime constant ${name}; import from @echo-brain/organization-authority-kernel/domain/person-session-rules`,
        );
      }
      const list = node.parent;
      if (
        ts.isVariableDeclarationList(list) &&
        (list.flags & ts.NodeFlags.Const) !== 0 &&
        node.initializer !== undefined
      ) {
        const value = evalNumeric(node.initializer, scope);
        if (value !== undefined) {
          scope.set(name, value);
        }
      }
    }

    if (isDurationLiteralOrProduct(node) && checkExpression(node, scope)) {
      return;
    }

    ts.forEachChild(node, (child) => visit(child, scope));
  };

  visit(parsed, new Map());
  return violations;
}

function stripSqlComments(sql: string): string {
  return sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
}

const CREATE_TRIGGER_RE = /^\s*CREATE\s+(?:TEMP|TEMPORARY\s+)?TRIGGER\b/i;

function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let start = 0;
  let inTriggerBody = false;
  let caseDepth = 0;
  let i = 0;

  while (i < sql.length) {
    const ch = sql[i]!;
    if (ch === "'" || ch === '"') {
      i += 1;
      while (i < sql.length) {
        if (sql[i] === ch) {
          if (sql[i + 1] === ch) {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      const wordStart = i;
      while (i < sql.length && /[A-Za-z0-9_]/.test(sql[i]!)) i += 1;
      const keyword = sql.slice(wordStart, i).toUpperCase();
      if (!inTriggerBody) {
        if (keyword === 'BEGIN' && CREATE_TRIGGER_RE.test(sql.slice(start, wordStart))) {
          inTriggerBody = true;
          caseDepth = 0;
        }
      } else if (keyword === 'CASE') {
        caseDepth += 1;
      } else if (keyword === 'END') {
        if (caseDepth > 0) {
          caseDepth -= 1;
        } else {
          inTriggerBody = false;
        }
      }
      continue;
    }

    if (ch === ';' && !inTriggerBody) {
      const statement = sql.slice(start, i + 1).trim();
      if (statement.length > 0) statements.push(statement);
      start = i + 1;
    }
    i += 1;
  }

  const tail = sql.slice(start).trim();
  if (tail.length > 0) statements.push(tail);
  return statements;
}

function findSqlSessionLifetimeViolations(path: string, sql: string): string[] {
  const cleaned = stripSqlComments(sql);
  const violations: string[] = [];

  for (const statement of splitSqlStatements(cleaned)) {
    if (!SESSION_SQL_TABLES_RE.test(statement)) continue;
    const matches = statement.match(SQL_LIFETIME_OFFSET_RE);
    if (matches === null) continue;
    for (const match of matches) {
      violations.push(
        `${path}: SQL schema repeats a person-session lifetime (${match}); keep session lifetimes solely in ${SOURCE_OF_TRUTH} (ADR-0061 / ADR-0062)`,
      );
    }
  }
  return violations;
}

describe('person session lifetime single source of truth (ADR-0062)', () => {
  it('pins PERSON_SESSION_HARD_REAUTHENTICATION_MS to 365 days in person-session-rules.ts', () => {
    const DAY_MS = 86_400_000;
    expect(PERSON_SESSION_HARD_REAUTHENTICATION_MS / DAY_MS).toBe(365);
    expect(PERSON_ACCESS_CREDENTIAL_LIFETIME_MS).toBeLessThan(
      PERSON_SESSION_HARD_REAUTHENTICATION_MS,
    );
    expect(PERSON_LOGIN_GRANT_LIFETIME_MS).toBeGreaterThan(0);
    expect(OIDC_LOGIN_ATTEMPT_LIFETIME_MS).toBeGreaterThan(0);
  });

  it('catches restated session lifetimes in tests, constants, and SQL baselines while ignoring unrelated values', () => {
    expect(
      findCodeSessionLifetimeViolations(
        'session-probe.test.ts',
        [
          'const MINUTE = 60_000;',
          'const HOUR = 60 * MINUTE;',
          'const hardEnd = signedIn + 365 * 24 * HOUR;',
        ].join('\n'),
      ),
    ).toEqual([
      expect.stringContaining(
        'restates PERSON_SESSION_HARD_REAUTHENTICATION_MS (365 * 24 * HOUR)',
      ),
    ]);

    expect(
      findCodeSessionLifetimeViolations(
        'probe.ts',
        'export const SESSION_HARD_REAUTH_MS = 31_536_000_000;',
      ),
    ).toEqual([
      expect.stringContaining('duplicates session lifetime constant SESSION_HARD_REAUTH_MS'),
      expect.stringContaining(
        'restates PERSON_SESSION_HARD_REAUTHENTICATION_MS (31_536_000_000)',
      ),
    ]);

    expect(
      findCodeSessionLifetimeViolations(
        'services/organization-authority/test/session-probe.test.ts',
        [
          'const HOUR = 60 * 60_000;',
          'const session = await signInInProcess(owner, OIDC, provider);',
          'expect(session).toMatchObject({ access_expires_at: iso(now + 12 * HOUR) });',
        ].join('\n'),
      ),
    ).toEqual([
      expect.stringContaining('restates PERSON_ACCESS_CREDENTIAL_LIFETIME_MS (12 * HOUR)'),
    ]);

    expect(
      findSqlSessionLifetimeViolations(
        'packages/organization-authority-kernel/baselines/probe.sql',
        `CREATE TABLE authority_person_session_families (
          hard_reauthentication_at TEXT NOT NULL CHECK (
            hard_reauthentication_at = strftime('%Y-%m-%dT%H:%M:%fZ', upstream_assertion_issued_at, '+365 days')
          )
        ) STRICT;`,
      ),
    ).toEqual([expect.stringContaining("repeats a person-session lifetime ('+365 days')")]);

    expect(
      findSqlSessionLifetimeViolations(
        'packages/organization-authority-kernel/baselines/probe.sql',
        `CREATE TRIGGER check_session_family_inline BEFORE INSERT ON authority_person_session_families BEGIN
          SELECT CASE WHEN NEW.created_at IS NULL THEN RAISE(ABORT, 'missing') END;
          SELECT CASE WHEN NEW.hard_reauthentication_at > strftime('%Y-%m-%dT%H:%M:%fZ', NEW.created_at, '+365 days')
            THEN RAISE(ABORT, 'too long') END;
        END;`,
      ),
    ).toEqual([expect.stringContaining("repeats a person-session lifetime ('+365 days')")]);

    expect(
      findSqlSessionLifetimeViolations(
        'packages/organization-authority-kernel/baselines/probe.sql',
        `CREATE TABLE authority_person_session_families (
          upstream_assertion_issued_at TEXT NOT NULL CHECK (
            upstream_assertion_issued_at <= strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+60 seconds')
          )
        ) STRICT;`,
      ),
    ).toEqual([]);

    expect(
      findCodeSessionLifetimeViolations(
        'unrelated.ts',
        [
          "// 365 * 24 * 60 * 60 * 1000 in a comment is ignored",
          "export const header = 'public, max-age=31536000, immutable';",
          'export const auditRetentionMs = 365 * 24 * 60 * 60 * 1000;',
          'export const transferDeadlineMs = 10 * 60 * 1000;',
        ].join('\n'),
      ),
    ).toEqual([]);
  });

  it('keeps PERSON_SESSION_HARD_REAUTHENTICATION_MS and sibling session lifetimes defined only in person-session-rules.ts', () => {
    const tree = repositoryWorktree(REPO);
    const violations: string[] = [];
    for (const path of tree.keys()) {
      if (CODE_FILE_RE.test(path)) {
        const source = textFile(tree, path);
        if (source !== null) {
          violations.push(...findCodeSessionLifetimeViolations(path, source));
        }
      } else if (SQL_BASELINE_RE.test(path)) {
        const sql = textFile(tree, path);
        if (sql !== null) {
          violations.push(...findSqlSessionLifetimeViolations(path, sql));
        }
      }
    }
    expect(
      violations,
      `Keep all person-session lifetimes solely in ${SOURCE_OF_TRUTH} and import them instead of restating literals or SQL offsets.`,
    ).toEqual([]);
  });
});
