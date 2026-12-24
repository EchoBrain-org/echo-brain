import { rmSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { personRecordAtomIdV1 } from '@echo-brain/organization-api';
import { runPersonClientCli } from '../../src/product/person-client/composition.js';
import { signedInHome } from './signed-in-home.js';

// `person records --record-sha256 <digest> --brief`: the one record an Ask citation names, as Ask cites it. Without
// --brief the command prints the list the Authority answered with.

const NOW = '2026-10-31T10:00:00.000Z';
const RECORD = `sha256:${'d'.repeat(64)}`;
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
const CITED = {
  schema_version: 1, kind: 'echo-person-cited-record-v1', record_sha256: RECORD, policy_id: 'project-members-readable-person-v1', title: 'Tuesday sync',
  approved_at: '2026-09-15T18:30:00.000Z', all_day: false, approved_by: 'Maya Chen', participants: ['Maya Chen'], participants_more: false,
  decisions: { items: [{ atom_id: personRecordAtomIdV1(RECORD, 'd1'), text: 'Ship annual plans first.', status: 'decided',
    quotes: [{ quote: 'Annual first.', started_at: '2026-09-15T17:12:00Z' }] }] },
  actions: { items: [{ atom_id: personRecordAtomIdV1(RECORD, 'a1'), text: 'Maya updates the pricing page.', quotes: [] }] },
  rationales: { items: [] },
};
const list = (records: readonly Record<string, unknown>[]) => ({ schema_version: 2, kind: 'echo-clean-person-record-list-v2', records });
const record = (cited: Record<string, unknown> = CITED) => ({ approval_id: 'apr_1', record_sha256: RECORD, audience_project_ids: [], association_project_ids: [], cited });

const homes: string[] = [];
afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }); });
async function run(argv: readonly string[], fetch: typeof globalThis.fetch) {
  const home = signedInHome({ prefix: 'echo-person-cited-record-', now: NOW });
  homes.push(home);
  const output = { stdout: '', stderr: '' };
  const code = await runPersonClientCli(argv, { home_directory: home, now: () => NOW, fetch,
    stdout: { write: value => { output.stdout += value; } }, stderr: { write: value => { output.stderr += value; } } });
  return { code, ...output };
}

describe('one cited record, as Ask cites it', () => {
  it('reads the record as without --brief, and prints only its cited part', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => json(list([record()])));
    const cited = await run(['records', '--record-sha256', RECORD, '--brief'], fetch);
    expect(cited).toMatchObject({ code: 0, stderr: '' });
    const url = new URL(String(fetch.mock.calls[0]![0]));
    expect(url.pathname + url.search).toBe(`/v1/person/records?record_sha256=${RECORD}`);
    expect(JSON.parse(cited.stdout)).toEqual({ ok: true, result: CITED });

    const whole = await run(['records', '--record-sha256', RECORD], vi.fn<typeof globalThis.fetch>(async () => json(list([record()]))));
    expect(JSON.parse(whole.stdout)).toEqual({ ok: true, result: list([record()]) });
  });

  it('fails with not_found for a record the person cannot read, and invalid_response for anything but that cited record', async () => {
    const gone = await run(['records', '--record-sha256', RECORD, '--brief'], vi.fn<typeof globalThis.fetch>(async () => json(list([]))));
    expect(gone).toMatchObject({ code: 1, stdout: '' });
    expect(JSON.parse(gone.stderr)).toMatchObject({ ok: false, action: 'records', code: 'not_found' });
    const other = `sha256:${'e'.repeat(64)}`;
    for (const answered of [record({ ...CITED, envelope: {} }), { ...record({ ...CITED, record_sha256: other }), record_sha256: other }]) {
      const refused = await run(['records', '--record-sha256', RECORD, '--brief'], vi.fn<typeof globalThis.fetch>(async () => json(list([answered]))));
      expect(refused).toMatchObject({ code: 1, stdout: '' });
      expect(JSON.parse(refused.stderr)).toMatchObject({ ok: false, action: 'records', code: 'invalid_response' });
    }
  });

  it('says in its help that --brief keeps every item and when the record was approved', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const help = await run(['records', '--help'], fetch);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain('when it was approved');
    expect(help.stdout).toContain('every decision, action and rationale');
    expect(help.stdout).not.toContain('up to 32 decisions');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('takes --brief only with --record-sha256, before any network use', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    for (const argv of [['records', '--brief'], ['records', '--query', 'pricing', '--brief']]) {
      const refused = await run(argv, fetch);
      expect(refused.code, argv.join(' ')).toBe(2);
      expect(JSON.parse(refused.stderr)).toEqual({ ok: false, error: '--brief requires --record-sha256' });
    }
    expect(fetch).not.toHaveBeenCalled();
  });
});
