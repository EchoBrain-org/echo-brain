import {
  chmodSync,
  cpSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { canonicalJson, canonicalSha256 } from '@echo-brain/federation-protocol';
import {
  applyAuthorityBaseline,
  AUTHORITY_BASELINE_SCHEMA_VERSION,
} from '@echo-brain/organization-authority-kernel/adapters/persistence/sqlite/baseline';
import { openAuthorityDatabase } from '@echo-brain/organization-authority-kernel/adapters/persistence/sqlite/open-authority-database';
import { verifyAuthorityStateLineage } from '@echo-brain/organization-authority-kernel/composition/verify-authority-state-lineage';
import {
  STATE_LINEAGE_MANIFEST_TABLE,
  STATE_LINEAGE_ROLE_APPLICATION_IDS_V1,
} from '@echo-brain/organization-authority-kernel/state-lineage/state-lineage-manifest-v1';
import { StateLineagePreopenRefusal } from '@echo-brain/organization-authority-kernel/state-lineage/state-lineage-preopen-guard';
import {
  applyOrganizationControlBaseline,
  ORGANIZATION_CONTROL_BASELINE_SCHEMA_VERSION,
} from '@echo-brain/organization-control-plane/organization-control-database-v1';
import {
  applyOrganizationRecordLogBaseline,
  openOrganizationRecordDatabase,
  ORGANIZATION_RECORD_LOG_BASELINE_SCHEMA_VERSION,
  OrganizationRecordAppenderV4,
} from '@echo-brain/organization-record/organization-record-api-v1';
import {
  READABLE_SEARCH_CONTENT_BASELINE,
  READABLE_SEARCH_FACTS_BASELINE,
  READABLE_SEARCH_FACTS_BASELINE_SCHEMA_VERSION,
  READABLE_SEARCH_LEXICAL_BASELINE,
} from '@echo-brain/organization-retrieval/readable-search-engine-v1';
import { applyReadableSearchPlaneBaseline } from '../../packages/organization-retrieval/src/persistence/baseline.js';
import {
  organizationAuthorityPinSha256,
  verifyOrganizationAuthorityPin,
} from '../../packages/organization-protocol/src/index.js';
import { FileOrganizationAuthoritySigner } from '../../services/organization-authority/src/adapters/security/file-organization-authority-signer.js';
import {
  AUTHORITY_RECORD_INPUT_CODECS_V1,
  authorityRecordPolicyProjectorsV1,
} from '../../services/organization-authority/src/composition/authority-record-protocols-v1.js';
import { bootstrapOrganizationAuthorityState } from '../../services/organization-authority/src/composition/organization-authority-state-bootstrap.js';
import { createReadableSearchGenerationReconcilerV1 } from '../../services/organization-authority/src/composition/readable-search-generation-composition.js';
import { appendSignedApprovalV1 } from '../../services/organization-authority/test/fixtures/signed-approval-decision-v1.js';

const REPO = resolve(import.meta.dirname, '../..');
const { repositoryWorktree, textFile } = (await import(
  pathToFileURL(join(REPO, 'tools/lib/repository-files.mjs')).href
)) as {
  repositoryWorktree: (root: string) => ReadonlyMap<string, string>;
  textFile: (tree: ReadonlyMap<string, string>, path: string) => string | null;
};

const SELF_PATH = 'tests/architecture/authority-v20-fresh-state.test.ts';
const BASELINE_SQL_RE = /^packages\/[^/]+\/baselines\/.+\.sql$/;
const NON_DOC_SCAN_RE =
  /^(?:packages|services|providers|src|tools|tests|product|deploy)\/.+\.(?:[cm]?[jt]sx?|sql|sh|mjs|cjs)$/;

const EXPECTED_BASELINE_FILES: ReadonlySet<string> = new Set([
  'packages/organization-authority-kernel/baselines/authority-baseline-v20.sql',
  'packages/organization-control-plane/baselines/organization-control-plane-baseline-v4.sql',
  'packages/organization-record/baselines/organization-record-log-baseline-v7.sql',
  'packages/organization-retrieval/baselines/readable-search-facts-baseline-v4.sql',
  'packages/organization-retrieval/baselines/readable-search-content-baseline-v2.sql',
  'packages/organization-retrieval/baselines/readable-search-lexical-baseline-v2.sql',
]);

// Tables retired by ADR-0061 (Authority V20 reset release).
const RETIRED_V20_TABLES = [
  'authority_person_updates_v1',
  'authority_person_update_work_v1',
  'authority_person_update_work_v2',
  'authority_project_authorization_state_v1',
  'organization_record_member_readable_person_fact',
  'retrieval_related_atom_pair',
] as const;

const RETIRED_V20_TABLE_RE = new RegExp(`\\b(?:${RETIRED_V20_TABLES.join('|')})\\b`, 'g');

const RETIRED_AUTHORITY_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  authority_trigger_runs_v1: ['scope_kind', 'scope_id', 'lease_token', 'lease_expires_at'],
  authority_impact_items_v1: ['checked_verdict', 'checked_by', 'checked_at', 'checked_run_id'],
  authority_live_approval_outbox_v2: ['stage_command_id'],
  authority_live_source_candidates_v2: [
    'review_policy_id',
    'review_policy_contract_sha256',
    'review_policy_consequence_text',
    'review_policy_consequence_sha256',
  ],
  authority_person_updates_v2: ['request_version', 'project_id'],
  authority_person_documents_v1: ['request_version', 'project_id'],
  authority_person_text_source_failures_v1: ['api_version'],
};

const RETIRED_RECORD_LOG_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  organization_record_log: ['receipt_issued_at'],
};

function findUnexpectedBaselineFiles(paths: Iterable<string>): string[] {
  const actual = new Set<string>();
  const violations: string[] = [];
  for (const path of paths) {
    if (!BASELINE_SQL_RE.test(path)) continue;
    actual.add(path);
    if (!EXPECTED_BASELINE_FILES.has(path)) {
      violations.push(
        `Unexpected baseline SQL file ${path}; Authority V20 is fresh-state-only and keeps only the 6 active baselines (ADR-0061).`,
      );
    }
  }
  for (const expected of EXPECTED_BASELINE_FILES) {
    if (!actual.has(expected)) {
      violations.push(`Missing active V20 baseline SQL file ${expected}.`);
    }
  }
  return violations.sort();
}

function findRetiredTableReferences(path: string, content: string): string[] {
  if (path === SELF_PATH) return [];
  const matches = new Set(content.match(RETIRED_V20_TABLE_RE) ?? []);
  return [...matches].sort().map(
    (table) =>
      `${path}: references retired V20 storage table ${table}; do not reintroduce retired storage (ADR-0061).`,
  );
}

function findRetiredSchemaObjects(
  label: string,
  database: Database.Database,
  retiredColumnsByTable: Readonly<Record<string, readonly string[]>>,
): string[] {
  const violations: string[] = [];
  const objects = database
    .prepare(
      `SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT GLOB 'sqlite_*'`,
    )
    .all() as Array<{
    readonly type: string;
    readonly name: string;
    readonly tbl_name: string;
    readonly sql: string | null;
  }>;
  const retiredTableSet = new Set<string>(RETIRED_V20_TABLES);
  for (const obj of objects) {
    if (retiredTableSet.has(obj.name) || retiredTableSet.has(obj.tbl_name)) {
      violations.push(
        `${label}: retired V20 schema object ${obj.type} ${obj.name} (table ${obj.tbl_name}) must not exist (ADR-0061).`,
      );
    }
  }
  for (const [table, retiredColumns] of Object.entries(retiredColumnsByTable)) {
    const columns = (
      database.prepare(`PRAGMA table_info(${table})`).all() as Array<{ readonly name: string }>
    ).map((col) => col.name);
    for (const retired of retiredColumns) {
      if (columns.includes(retired)) {
        violations.push(
          `${label}: table ${table} reintroduced retired V20 column ${retired} (ADR-0061).`,
        );
      }
    }
  }
  return violations;
}

const tempRoots: string[] = [];
const openDatabases: Database.Database[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  chmodSync(dir, 0o700);
  const resolved = realpathSync(dir);
  tempRoots.push(resolved);
  return resolved;
}

function memoryDb(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  openDatabases.push(db);
  return db;
}

afterEach(() => {
  while (openDatabases.length > 0) openDatabases.pop()!.close();
  while (tempRoots.length > 0) rmSync(tempRoots.pop()!, { recursive: true, force: true });
});

async function buildFreshV20StateWithRetrievalSegment(): Promise<{
  readonly stateDirectory: string;
  readonly segmentDirectory: string;
}> {
  const root = createTempDir('echo-v20-fresh-guard-');
  const stateDirectory = join(root, 'state');
  const initialized = bootstrapOrganizationAuthorityState({
    state_directory: stateDirectory,
    organization_display_name: 'Fresh V20 Guard Org',
    owner_display_name: 'Founder',
    created_at: '2026-10-01T00:00:00.000Z',
    creating_artifact_revision: 'v20-fresh-state-guard-test',
  });
  const lineage = verifyAuthorityStateLineage(stateDirectory);
  const authority = openAuthorityDatabase(join(stateDirectory, 'authority.sqlite'), {
    fileMustExist: true,
  });
  const record = openOrganizationRecordDatabase(join(stateDirectory, 'record-log.sqlite'), {
    fileMustExist: true,
  });
  try {
    const signer = FileOrganizationAuthoritySigner.openExisting({
      directory: join(stateDirectory, 'keys'),
      authority_id: initialized.authority_id,
      organization_id: initialized.organization_id,
    });
    const descriptor = signer.inspect();
    const pinned = verifyOrganizationAuthorityPin(
      descriptor,
      organizationAuthorityPinSha256(descriptor),
    );
    const coordinates = {
      authority_id: initialized.authority_id,
      organization_id: initialized.organization_id,
      state_lineage_id: initialized.state_lineage_id,
    };
    const appender = new OrganizationRecordAppenderV4(
      record,
      coordinates,
      authorityRecordPolicyProjectorsV1(),
    );
    await appendSignedApprovalV1(
      appender,
      { pinned, sign: signer.sign.bind(signer) },
      {
        approval_id: `apr_${'1'.repeat(64)}`,
        audit_sequence: 1,
        projects: [],
        final_approver: {
          principal_id: initialized.owner_principal_id,
          membership_id: initialized.owner_membership_id,
        },
        issued_at: '2026-10-01T00:01:00.000Z',
        coordinates,
      },
    );
    const reconciler = createReadableSearchGenerationReconcilerV1({
      state_directory: stateDirectory,
      root: lineage.root,
      authority,
      record,
      signer,
      policy_projectors: authorityRecordPolicyProjectorsV1(),
      record_input_codecs: AUTHORITY_RECORD_INPUT_CODECS_V1,
      now: () => '2026-10-01T00:02:00.000Z',
    });
    const published = await reconciler.reconcile(new AbortController().signal);
    if (published.status !== 'published') {
      throw new Error(`expected published generation, got ${published.status}`);
    }
    const segmentsDir = join(
      stateDirectory,
      'record-retrieval',
      'generations',
      published.generation_id,
      'segments',
    );
    const segments = readdirSync(segmentsDir).sort();
    expect(segments.length).toBeGreaterThanOrEqual(1);
    return {
      stateDirectory,
      segmentDirectory: join(segmentsDir, segments[0]!),
    };
  } finally {
    record.close();
    authority.close();
  }
}

function mutateDatabaseManifest(
  databasePath: string,
  mutate: (manifest: Record<string, unknown>) => Record<string, unknown>,
): void {
  const db = new Database(databasePath, { fileMustExist: true });
  try {
    const triggers = db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ?`,
      )
      .pluck()
      .all(STATE_LINEAGE_MANIFEST_TABLE) as string[];
    for (const trigger of triggers) {
      db.exec(`DROP TRIGGER "${trigger}"`);
    }
    const row = db
      .prepare(`SELECT manifest_json FROM ${STATE_LINEAGE_MANIFEST_TABLE} WHERE singleton = 1`)
      .get() as { readonly manifest_json: string };
    const updated = mutate(JSON.parse(row.manifest_json) as Record<string, unknown>);
    const manifestJson = canonicalJson(updated);
    const manifestSha256 = canonicalSha256(updated);
    db.prepare(
      `UPDATE ${STATE_LINEAGE_MANIFEST_TABLE} SET manifest_json = ?, manifest_sha256 = ? WHERE singleton = 1`,
    ).run(manifestJson, manifestSha256);
  } finally {
    db.close();
  }
}

function expectPreopenRefusal(
  label: string,
  stateDirectory: string,
  expectedFamily: StateLineagePreopenRefusal['family'],
): void {
  let caught: unknown;
  try {
    verifyAuthorityStateLineage(stateDirectory);
  } catch (error) {
    caught = error;
  }
  expect(
    caught,
    `${label}: expected StateLineagePreopenRefusal(${expectedFamily}) on non-fresh V20 state`,
  ).toBeInstanceOf(StateLineagePreopenRefusal);
  expect((caught as StateLineagePreopenRefusal).family, `${label}: refusal family`).toBe(
    expectedFamily,
  );
}

describe('Authority V20 fresh-state-only and retired storage regression guard (ADR-0061)', () => {
  it('catches simulated retired baselines, retired tables, and retired columns', () => {
    expect(
      findUnexpectedBaselineFiles([
        ...EXPECTED_BASELINE_FILES,
        'packages/organization-authority-kernel/baselines/authority-baseline-v19.sql',
        'packages/organization-record/baselines/organization-record-log-baseline-v6.sql',
        'packages/organization-retrieval/baselines/readable-search-facts-baseline-v3.sql',
      ]),
    ).toEqual([
      expect.stringContaining('authority-baseline-v19.sql'),
      expect.stringContaining('organization-record-log-baseline-v6.sql'),
      expect.stringContaining('readable-search-facts-baseline-v3.sql'),
    ]);

    expect(
      findRetiredTableReferences(
        'services/organization-authority/src/probe.ts',
        'db.prepare("SELECT * FROM authority_person_updates_v1").all();',
      ),
    ).toEqual([expect.stringContaining('authority_person_updates_v1')]);

    const simulated = memoryDb();
    simulated.exec('CREATE TABLE retrieval_related_atom_pair (left_atom_id TEXT) STRICT;');
    simulated.exec('CREATE TABLE authority_trigger_runs_v1 (run_id TEXT, scope_kind TEXT) STRICT;');
    expect(
      findRetiredSchemaObjects('simulated', simulated, RETIRED_AUTHORITY_COLUMNS),
    ).toEqual([
      expect.stringContaining('retrieval_related_atom_pair'),
      expect.stringContaining('authority_trigger_runs_v1 reintroduced retired V20 column scope_kind'),
    ]);
  });

  it('keeps only the 6 active V20-era baseline SQL files', () => {
    const tree = repositoryWorktree(REPO);
    expect(findUnexpectedBaselineFiles(tree.keys())).toEqual([]);
  });

  it('keeps zero retired V20 storage table references in non-doc code, scripts, or SQL', () => {
    const tree = repositoryWorktree(REPO);
    const retiredRefs: string[] = [];
    for (const path of tree.keys()) {
      if (!NON_DOC_SCAN_RE.test(path)) continue;
      const content = textFile(tree, path);
      if (content !== null) {
        retiredRefs.push(...findRetiredTableReferences(path, content));
      }
    }
    expect(retiredRefs).toEqual([]);
  });

  it('omits all retired V20 tables, columns, and enum branches from the applied baselines', () => {
    const authority = memoryDb();
    applyAuthorityBaseline(authority);
    expect(findRetiredSchemaObjects('authority-v20', authority, RETIRED_AUTHORITY_COLUMNS)).toEqual(
      [],
    );
    const triggerRunsSql = authority
      .prepare(
        `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'authority_trigger_runs_v1'`,
      )
      .pluck()
      .get() as string;
    expect(triggerRunsSql).not.toContain("'sweep'");

    const recordLog = memoryDb();
    applyOrganizationRecordLogBaseline(recordLog);
    expect(
      findRetiredSchemaObjects('record-log-v7', recordLog, RETIRED_RECORD_LOG_COLUMNS),
    ).toEqual([]);
    const recordLogSql = recordLog
      .prepare(
        `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'organization_record_log'`,
      )
      .pluck()
      .get() as string;
    expect(recordLogSql).toContain('approved_at');
    expect(recordLogSql).not.toContain("'rejected'");

    const facts = memoryDb();
    applyReadableSearchPlaneBaseline(facts, READABLE_SEARCH_FACTS_BASELINE);
    expect(findRetiredSchemaObjects('search-facts-v4', facts, {})).toEqual([]);
    const factsSql = (
      facts
        .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND sql IS NOT NULL`)
        .pluck()
        .all() as string[]
    ).join('\n');
    expect(factsSql).not.toContain('organization-member');
    expect(factsSql).not.toContain('organization-member-readable-person-v2');
  });

  it.each([
    [
      'authority-v20',
      AUTHORITY_BASELINE_SCHEMA_VERSION,
      STATE_LINEAGE_ROLE_APPLICATION_IDS_V1.authority,
      (db: Database.Database) => applyAuthorityBaseline(db),
    ],
    [
      'control-plane-v4',
      ORGANIZATION_CONTROL_BASELINE_SCHEMA_VERSION,
      STATE_LINEAGE_ROLE_APPLICATION_IDS_V1['control-plane'],
      (db: Database.Database) => applyOrganizationControlBaseline(db),
    ],
    [
      'record-log-v7',
      ORGANIZATION_RECORD_LOG_BASELINE_SCHEMA_VERSION,
      STATE_LINEAGE_ROLE_APPLICATION_IDS_V1['record-log'],
      (db: Database.Database) => applyOrganizationRecordLogBaseline(db),
    ],
    [
      'retrieval-facts-v4',
      READABLE_SEARCH_FACTS_BASELINE_SCHEMA_VERSION,
      STATE_LINEAGE_ROLE_APPLICATION_IDS_V1['retrieval-facts'],
      (db: Database.Database) =>
        applyReadableSearchPlaneBaseline(db, READABLE_SEARCH_FACTS_BASELINE),
    ],
    [
      'retrieval-content-v2',
      READABLE_SEARCH_CONTENT_BASELINE.schema_version,
      STATE_LINEAGE_ROLE_APPLICATION_IDS_V1['retrieval-content'],
      (db: Database.Database) =>
        applyReadableSearchPlaneBaseline(db, READABLE_SEARCH_CONTENT_BASELINE),
    ],
    [
      'retrieval-lexical-v2',
      READABLE_SEARCH_LEXICAL_BASELINE.schema_version,
      STATE_LINEAGE_ROLE_APPLICATION_IDS_V1['retrieval-lexical'],
      (db: Database.Database) =>
        applyReadableSearchPlaneBaseline(db, READABLE_SEARCH_LEXICAL_BASELINE),
    ],
  ] as const)(
    'baseline applier %s refuses non-empty, prior-version, stamped-app-id, and already-applied databases without mutation',
    (_label, version, appId, apply) => {
      const snapshot = (db: Database.Database) => ({
        userVersion: db.pragma('user_version', { simple: true }),
        applicationId: db.pragma('application_id', { simple: true }),
        objects: db
          .prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name`)
          .all(),
        bytes: db.serialize(),
      });
      const expectRefusalWithoutMutation = (db: Database.Database): void => {
        const before = snapshot(db);
        expect(() => apply(db)).toThrow(/completely empty/);
        const after = snapshot(db);
        expect(after.userVersion).toBe(before.userVersion);
        expect(after.applicationId).toBe(before.applicationId);
        expect(after.objects).toEqual(before.objects);
        expect(after.bytes.equals(before.bytes)).toBe(true);
      };

      const occupied = memoryDb();
      occupied.exec('CREATE TABLE prior_state (id INTEGER PRIMARY KEY) STRICT');
      expectRefusalWithoutMutation(occupied);

      const priorVersion = memoryDb();
      priorVersion.pragma(`user_version = ${version - 1}`);
      expectRefusalWithoutMutation(priorVersion);

      const priorAppId = memoryDb();
      priorAppId.pragma(`application_id = ${appId}`);
      expectRefusalWithoutMutation(priorAppId);

      const alreadyApplied = memoryDb();
      apply(alreadyApplied);
      expect(alreadyApplied.pragma('user_version', { simple: true })).toBe(version);
      expect(alreadyApplied.pragma('application_id', { simple: true })).toBe(appId);
      expectRefusalWithoutMutation(alreadyApplied);
    },
  );

  it('refuses every older or mismatched V20 database role and legacy state artifact at startup without mutating bytes', async () => {
    const clean = await buildFreshV20StateWithRetrievalSegment();
    const verified = verifyAuthorityStateLineage(clean.stateDirectory);
    expect(verified.retrieval.present).toBe(true);
    expect(verified.retrieval.segment_count).toBeGreaterThanOrEqual(1);

    const relativeSegment = clean.segmentDirectory.slice(clean.stateDirectory.length + 1);
    const cloneClean = (suffix: string): string => {
      const dest = join(createTempDir(`echo-v20-refusal-${suffix}-`), 'state');
      cpSync(clean.stateDirectory, dest, { recursive: true });
      return dest;
    };

    const olderHeaderCases: readonly (readonly [string, string, number])[] = [
      ['authority-v19', 'authority.sqlite', AUTHORITY_BASELINE_SCHEMA_VERSION - 1],
      ['control-v3', 'integrations.sqlite', ORGANIZATION_CONTROL_BASELINE_SCHEMA_VERSION - 1],
      ['record-log-v6', 'record-log.sqlite', ORGANIZATION_RECORD_LOG_BASELINE_SCHEMA_VERSION - 1],
      [
        'retrieval-facts-v3',
        join(relativeSegment, 'facts.sqlite'),
        READABLE_SEARCH_FACTS_BASELINE_SCHEMA_VERSION - 1,
      ],
      [
        'retrieval-lexical-v1',
        join(relativeSegment, 'lexical.sqlite'),
        READABLE_SEARCH_LEXICAL_BASELINE.schema_version - 1,
      ],
      [
        'retrieval-content-v1',
        join(relativeSegment, 'content.sqlite'),
        READABLE_SEARCH_CONTENT_BASELINE.schema_version - 1,
      ],
    ];

    for (const [label, relativeDb, olderVersion] of olderHeaderCases) {
      const stateDir = cloneClean(label);
      const dbPath = join(stateDir, relativeDb);
      const db = new Database(dbPath, { fileMustExist: true });
      try {
        db.pragma(`user_version = ${olderVersion}`);
      } finally {
        db.close();
      }
      const before = readFileSync(dbPath);
      expectPreopenRefusal(label, stateDir, 'schema_version_mismatch');
      expect(readFileSync(dbPath).equals(before)).toBe(true);
    }

    const mismatchedDigestCases: readonly (readonly [string, string])[] = [
      ['authority-digest', 'authority.sqlite'],
      ['control-digest', 'integrations.sqlite'],
      ['record-log-digest', 'record-log.sqlite'],
      ['retrieval-facts-digest', join(relativeSegment, 'facts.sqlite')],
      ['retrieval-lexical-digest', join(relativeSegment, 'lexical.sqlite')],
      ['retrieval-content-digest', join(relativeSegment, 'content.sqlite')],
    ];
    for (const [label, relativeDb] of mismatchedDigestCases) {
      const stateDir = cloneClean(label);
      const dbPath = join(stateDir, relativeDb);
      mutateDatabaseManifest(dbPath, (manifest) => ({
        ...manifest,
        schema_sha256: `sha256:${'0'.repeat(64)}`,
      }));
      const before = readFileSync(dbPath);
      expectPreopenRefusal(label, stateDir, 'artifact_state_mismatch');
      expect(readFileSync(dbPath).equals(before)).toBe(true);
    }

    for (const legacyFile of ['state-lineage-root.v1.json', 'record-derived.sqlite']) {
      const stateDir = cloneClean(legacyFile.replace(/[^a-z0-9]/gi, '-'));
      writeFileSync(join(stateDir, legacyFile), '{}');
      expectPreopenRefusal(legacyFile, stateDir, 'legacy_state');
    }
  });
});
