import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { Sha256Digest } from '@echo-brain/federation-protocol';
import { publishedApprovalOfRecordV1 } from './published-approval-records-v1.js';

/** Structural, because persistence must not import approval composition. */
export interface ApprovalActorV1 { readonly organization_id: string; readonly principal_id: string; readonly membership_id: string }
/** `approval_id` is the record's own; `proposal_approval_id` is the decided proposal its sibling records share. */
interface AfterApprovedRecordEventV1 {
  readonly approval_id: string; readonly proposal_approval_id: string; readonly record_sha256: Sha256Digest; readonly reviewer: ApprovalActorV1; readonly decided_at: string;
}
type AfterApprovedRecordHookV1 = (transaction: Database.Database, event: AfterApprovedRecordEventV1) => void;

type TriggerRunStateV1 = 'pending' | 'running' | 'done' | 'failed';
type TriggerRunErrorV1 = 'no_access' | 'unavailable' | 'timed_out' | 'research_failed';
export interface TriggerRunRowV1 {
  readonly run_id: string; readonly trigger: 'approved_record'; readonly event_ref: string;
  readonly actor: ApprovalActorV1; readonly record_sha256: Sha256Digest;
  readonly state: TriggerRunStateV1; readonly attempts: number;
  readonly result_json: string | null; readonly error_code: TriggerRunErrorV1 | null; readonly created_at: string; readonly updated_at: string;
}
interface StoredRowV1 {
  readonly run_id: string; readonly trigger: 'approved_record'; readonly event_ref: string;
  readonly organization_id: string; readonly principal_id: string; readonly membership_id: string; readonly record_sha256: Sha256Digest;
  readonly state: TriggerRunStateV1; readonly attempts: number;
  readonly result_json: string | null;
  readonly error_code: TriggerRunErrorV1 | null; readonly created_at: string; readonly updated_at: string;
}
const selectRows = `SELECT run_id, trigger, event_ref, organization_id, principal_id, membership_id, record_sha256,
  state, attempts, result_json, error_code, created_at, updated_at FROM authority_trigger_runs_v1`;
function publicRow(value: StoredRowV1): TriggerRunRowV1 {
  return Object.freeze({ run_id: value.run_id, trigger: value.trigger, event_ref: value.event_ref,
    actor: Object.freeze({ organization_id: value.organization_id, principal_id: value.principal_id, membership_id: value.membership_id }),
    record_sha256: value.record_sha256, state: value.state, attempts: value.attempts,
    result_json: value.result_json, error_code: value.error_code,
    created_at: value.created_at, updated_at: value.updated_at });
}

export const TRIGGER_RUN_ATTEMPTS_MAX_V1 = 3;

export class SqliteTriggerRunsV1 {
  constructor(private readonly database: Database.Database, private readonly now: () => Date = () => new Date()) {}

  enqueueApprovedRecord(transaction: Database.Database, event: AfterApprovedRecordEventV1): void {
    if (transaction !== this.database || !transaction.inTransaction) throw new Error('Approved-record enqueue needs the caller transaction');
    const timestamp = this.timestamp();
    transaction.prepare(`INSERT INTO authority_trigger_runs_v1
      (run_id, trigger, event_ref, organization_id, principal_id, membership_id, record_sha256, state, attempts, created_at, updated_at)
      VALUES (?, 'approved_record', ?, ?, ?, ?, ?, 'pending', 0, ?, ?)
      ON CONFLICT(trigger, event_ref) DO NOTHING`).run(`run_${randomUUID()}`, event.approval_id,
      event.reviewer.organization_id, event.reviewer.principal_id, event.reviewer.membership_id, event.record_sha256, timestamp, timestamp);
  }

  /** Only at start-up, before anything can claim: a run still marked running is one the last process never finished. */
  requeueInterrupted(): void {
    this.database.prepare("UPDATE authority_trigger_runs_v1 SET state='pending', updated_at=? WHERE state='running'").run(this.timestamp());
  }

  list(actor: ApprovalActorV1, limit?: number): readonly TriggerRunRowV1[] {
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0)) throw new TypeError('Trigger run limit must be a whole number');
    // SQLite reads LIMIT -1 as no limit.
    return (this.database.prepare(`${selectRows} WHERE organization_id=? AND principal_id=? AND membership_id=?
      ORDER BY created_at DESC, run_id DESC LIMIT ?`)
      .all(actor.organization_id, actor.principal_id, actor.membership_id, limit ?? -1) as StoredRowV1[]).map(publicRow);
  }

  nextQueued(actor: ApprovalActorV1): TriggerRunRowV1 | undefined {
    const found = this.database.prepare(`${selectRows} WHERE organization_id=? AND principal_id=? AND membership_id=?
      AND state='pending' ORDER BY created_at, run_id LIMIT 1`).get(
      actor.organization_id, actor.principal_id, actor.membership_id) as StoredRowV1 | undefined;
    return found === undefined ? undefined : publicRow(found);
  }

  read(actor: ApprovalActorV1, runId: string): TriggerRunRowV1 | undefined {
    const found = this.database.prepare(`${selectRows} WHERE run_id=? AND organization_id=? AND principal_id=? AND membership_id=?`).get(
      runId, actor.organization_id, actor.principal_id, actor.membership_id) as StoredRowV1 | undefined;
    return found === undefined ? undefined : publicRow(found);
  }

  /** Not fenced: callers must apply the open-items access policy before returning anything from it. */
  readUnfenced(runId: string): TriggerRunRowV1 | undefined {
    const found = this.database.prepare(`${selectRows} WHERE run_id=?`).get(runId) as StoredRowV1 | undefined;
    return found === undefined ? undefined : publicRow(found);
  }

  siblingRecords(approver: ApprovalActorV1, recordSha256: Sha256Digest): readonly Sha256Digest[] {
    const published = publishedApprovalOfRecordV1(this.database, approver, { record_sha256: recordSha256 });
    return (published?.records ?? []).map(record => record.record_sha256 as Sha256Digest).filter(record => record !== recordSha256);
  }

  meetingSource(approver: ApprovalActorV1, recordSha256: Sha256Digest): string | undefined {
    return publishedApprovalOfRecordV1(this.database, approver, { record_sha256: recordSha256 })?.meeting_source ?? undefined;
  }

  /** Not fenced: callers must apply the open-items access policy before returning anything from it. */
  impactRunsFor(recordSha256s: readonly Sha256Digest[]): readonly TriggerRunRowV1[] {
    if (recordSha256s.length === 0) return [];
    return (this.database.prepare(`${selectRows} WHERE record_sha256 IN (SELECT value FROM json_each(?))
      ORDER BY created_at, run_id`).all(JSON.stringify([...new Set(recordSha256s)])) as StoredRowV1[]).map(publicRow);
  }

  /** One live run per person; `admit` caps live runs across the process. */
  claim(actor: ApprovalActorV1, runId: string, admit?: () => boolean): 'claimed' | 'running' | 'busy' | 'done' | 'failed' | 'not_found' {
    return this.immediate(() => {
      const current = this.read(actor, runId);
      if (current === undefined) return 'not_found';
      if (current.state !== 'pending') return current.state;
      const anotherLiveRun = this.database.prepare(`SELECT 1 FROM authority_trigger_runs_v1
        WHERE organization_id=? AND principal_id=? AND membership_id=? AND state='running' LIMIT 1`).get(
        actor.organization_id, actor.principal_id, actor.membership_id);
      if (anotherLiveRun !== undefined || admit?.() === false) return 'busy';
      this.database.prepare("UPDATE authority_trigger_runs_v1 SET state='running', updated_at=? WHERE run_id=?").run(this.timestamp(), runId);
      return 'claimed';
    });
  }

  release(runId: string, attempt: { readonly counted: false } | { readonly counted: true; readonly exhausted: 'timed_out' | 'unavailable' }): void {
    this.immediate(() => {
      const before = this.database.prepare("SELECT attempts FROM authority_trigger_runs_v1 WHERE run_id=? AND state='running'").pluck().get(runId) as number | undefined;
      if (before === undefined) return;
      const attempts = before + (attempt.counted ? 1 : 0);
      const exhausted = attempt.counted && attempts >= TRIGGER_RUN_ATTEMPTS_MAX_V1 ? attempt.exhausted : null;
      this.database.prepare('UPDATE authority_trigger_runs_v1 SET state=?, attempts=?, error_code=?, updated_at=? WHERE run_id=?').run(
        exhausted === null ? 'pending' : 'failed', attempts, exhausted, this.timestamp(), runId);
    });
  }

  /** `then` runs inside this transaction, so its writes commit with the finished run. */
  finish(runId: string, result: { readonly json: string; readonly sha256: Sha256Digest }, then?: (transaction: Database.Database) => void): void {
    this.immediate(() => {
      const finished = this.database.prepare(`UPDATE authority_trigger_runs_v1 SET state='done', result_json=?, result_sha256=?, error_code=NULL, updated_at=?
        WHERE run_id=? AND state='running'`).run(result.json, result.sha256, this.timestamp(), runId).changes === 1;
      if (!finished) throw new Error('Only a running trigger run can finish');
      then?.(this.database);
    });
  }

  fail(runId: string, error: TriggerRunErrorV1): boolean {
    return this.immediate(() => this.database.prepare(`UPDATE authority_trigger_runs_v1 SET state='failed', error_code=?, updated_at=?
      WHERE run_id=? AND state='running'`).run(error, this.timestamp(), runId).changes === 1);
  }

  retry(actor: ApprovalActorV1, runId: string): boolean {
    return this.immediate(() => this.database.prepare(`UPDATE authority_trigger_runs_v1 SET state='pending', attempts=0, error_code=NULL, updated_at=?
      WHERE run_id=? AND organization_id=? AND principal_id=? AND membership_id=? AND state='failed'`).run(
      this.timestamp(), runId, actor.organization_id, actor.principal_id, actor.membership_id).changes === 1);
  }

  private timestamp(): string {
    return this.now().toISOString();
  }
  private immediate<T>(operation: () => T): T {
    if (this.database.inTransaction) throw new Error('Trigger run operation needs an idle database');
    return this.database.transaction(operation).immediate();
  }
}

export const enqueueApprovedRecordRunV1 = (runs: SqliteTriggerRunsV1): AfterApprovedRecordHookV1 =>
  (transaction, event) => runs.enqueueApprovedRecord(transaction, event);
