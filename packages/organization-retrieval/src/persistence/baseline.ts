import { readFileSync } from 'node:fs';
import { sha256Digest, type Sha256Digest } from '@echo-brain/federation-protocol';
import type Database from 'better-sqlite3';
import type { ReadableSearchPlane } from '../application/readable-search-contracts.js';
import {
  READABLE_SEARCH_CONTENT_DATABASE,
  READABLE_SEARCH_FACTS_DATABASE,
  READABLE_SEARCH_LEXICAL_DATABASE,
} from './database-definition.js';

export const READABLE_SEARCH_FACTS_BASELINE_SCHEMA_VERSION_V3 = 3;

export interface ReadableSearchPlaneBaseline {
  readonly plane: ReadableSearchPlane;
  readonly application_id: number;
  readonly schema_version: 2 | 3;
  readonly baseline_sql_url: URL;
}

/** Frozen, unused `retrieval_related_atom_pair` included: the lineage guard checks stored state against this SQL's digest. */
export const READABLE_SEARCH_FACTS_BASELINE_V3: ReadableSearchPlaneBaseline = {
  plane: 'facts', application_id: READABLE_SEARCH_FACTS_DATABASE.application_id,
  schema_version: 3,
  baseline_sql_url: new URL('../../baselines/readable-search-facts-baseline-v3.sql', import.meta.url),
};
export const READABLE_SEARCH_CONTENT_BASELINE_V2: ReadableSearchPlaneBaseline = {
  plane: 'content', application_id: READABLE_SEARCH_CONTENT_DATABASE.application_id,
  schema_version: 2,
  baseline_sql_url: new URL('../../baselines/readable-search-content-baseline-v2.sql', import.meta.url),
};
export const READABLE_SEARCH_LEXICAL_BASELINE_V2: ReadableSearchPlaneBaseline = {
  plane: 'lexical', application_id: READABLE_SEARCH_LEXICAL_DATABASE.application_id,
  schema_version: 2,
  baseline_sql_url: new URL('../../baselines/readable-search-lexical-baseline-v2.sql', import.meta.url),
};

function readableSearchPlaneBaselineSql(
  baseline: ReadableSearchPlaneBaseline,
): string {
  return readFileSync(baseline.baseline_sql_url, 'utf8');
}

export function readableSearchPlaneBaselineSha256(
  baseline: ReadableSearchPlaneBaseline,
): Sha256Digest {
  return sha256Digest(readableSearchPlaneBaselineSql(baseline));
}

export function applyReadableSearchPlaneBaseline(
  database: Database.Database,
  baseline: ReadableSearchPlaneBaseline,
): void {
  const sql = readableSearchPlaneBaselineSql(baseline);
  database.exec('BEGIN IMMEDIATE');
  try {
    const userVersion = database.pragma('user_version', {
      simple: true,
    }) as number;
    const applicationId = database.pragma('application_id', {
      simple: true,
    }) as number;
    const objectCount = database
      .prepare('SELECT count(*) AS objects FROM sqlite_master')
      .pluck()
      .get() as number;
    if (userVersion !== 0 || applicationId !== 0 || objectCount !== 0) {
      throw new Error(
        `readable-search ${baseline.plane} baseline requires a completely empty database`,
      );
    }
    database.exec(sql);
    database.pragma(`application_id = ${baseline.application_id}`);
    database.pragma(`user_version = ${baseline.schema_version}`);
    database.exec('COMMIT');
  } catch (error) {
    try {
      database.exec('ROLLBACK');
    } catch {}
    throw error;
  }
}
