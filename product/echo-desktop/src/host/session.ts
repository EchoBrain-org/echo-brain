import { SESSION_ENDED, type AppStatus, type SessionEnded } from '../shared/protocol.js';
import { lastJson, type CliRun } from './cli.js';
import { failureView } from './views.js';

export function sessionEnded(run: CliRun): SessionEnded['reason'] | null {
  if (run.exit === 0 || run.overflow) return null;
  const { code } = failureView(lastJson(run.stderr), 'failed', false);
  return SESSION_ENDED.includes(code) ? code as SessionEnded['reason'] : null;
}

/**
 * A refresh that ended the session left the client signed out. One that never left the machine (no network yet) put the session
 * back, still due: the call would start with too little sign-in time left, and the next call tries the refresh again. After any
 * other failure the call runs, and its account check says signed out, or finds that another process refreshed meanwhile.
 */
export function refreshStops(refresh: CliRun, stillDue: boolean): boolean {
  return refresh.exit !== 0 && (sessionEnded(refresh) !== null || stillDue);
}

export type Lost = SessionEnded['reason'] | 'signed_out' | 'account_changed';

export function lost(current: AppStatus | null): Lost {
  if (current?.signed_in !== false) return 'account_changed';
  return current.session_ended?.reason ?? 'signed_out';
}

const LOST: readonly string[] = ['account_changed', 'signed_out', ...SESSION_ENDED];

/** `sent`: the run's request had gone out before the account was refused, so its output is not for the page's account. */
export function pinRefusal(run: CliRun): { code: Lost; sent: boolean } | null {
  if (run.exit === 0) return null;
  const printed: unknown = lastJson(run.stderr);
  if (printed === null || typeof printed !== 'object') return null;
  const { code, sent } = printed as { code?: unknown; sent?: unknown };
  if (typeof sent !== 'boolean' || typeof code !== 'string' || !LOST.includes(code)) return null;
  return { code: code as Lost, sent };
}
