import { canonicalSha256 } from '@echo-brain/federation-protocol';
import { describe, expect, it } from 'vitest';
import { personRecordAtomIdV1, validatePersonCitedRecordV1, validatePersonRecordListV2 } from '../src/index.js';

const sha = (digit: string) => `sha256:${digit.repeat(64)}`;
const RECORD = sha('5');
const atom = (signal: string) => personRecordAtomIdV1(RECORD, signal);
const PROJECT = 'prj_00000000-0000-4000-8000-000000000001';
const cited = {
  schema_version: 1, kind: 'echo-person-cited-record-v1', record_sha256: RECORD, policy_id: 'project-members-readable-person-v1',
  title: 'Tuesday sync', approved_at: '2026-09-15T18:30:00.000Z', all_day: false, approved_by: 'Maya Chen', participants: ['Maya Chen'], participants_more: false,
  decisions: { items: [{ atom_id: atom('d1'), text: 'Ship it.', status: 'decided', quotes: [{ quote: 'Ship.' }] }] },
  actions: { items: [{ atom_id: atom('a1'), text: 'Send it.', owner: 'Priya Shah', quotes: [] }] },
  rationales: { items: [] },
};

describe('one approved record as Ask cites it', () => {
  it('names each item by the atom id its citations carry: the digest of the record and the signal', () => {
    expect(atom('d1')).toBe(canonicalSha256({ kind: 'echo-organization-record-atom', record_hash: RECORD, signal_id: 'd1' }));
    expect(atom('d1')).not.toBe(atom('d2'));
  });

  it('validates the projection exactly: its keys, ids, bounds and display text', () => {
    expect(validatePersonCitedRecordV1(cited)).toEqual(cited);
    type Copy = Record<string, unknown> & { decisions: Record<string, unknown> & { items: Record<string, unknown>[] }; actions: { items: Record<string, unknown>[] } };
    const variant = (change: (copy: Copy) => void): Copy => { const copy = structuredClone(cited) as Copy; change(copy); return copy; };
    for (const bad of [
      variant(copy => { copy.envelope = {}; }),
      variant(copy => { copy.kind = 'echo-clean-person-record-list-v2'; }),
      variant(copy => { copy.record_sha256 = 'sha256:nope'; }),
      variant(copy => { copy.policy_id = 'everyone'; }),
      variant(copy => { copy.title = 'Tuesday\nsync'; }),
      variant(copy => { copy.approved_at = 'yesterday'; }),
      variant(copy => { copy.approved_by = 'spoof\u202ename'; }),
      variant(copy => { copy.timezone = 'Not a zone!'; }),
      variant(copy => { copy.participants = ['Ari', 'Ari']; }),
      variant(copy => { copy.decisions.items[0]!.atom_id = 'd1'; }),
      variant(copy => { copy.decisions.items[0]!.text = ' Ship it.'; }),
      variant(copy => { copy.decisions.items[0]!.status = 'maybe'; }),
      variant(copy => { copy.decisions.items[0]!.owner = 'Priya Shah'; }),
      variant(copy => { copy.decisions.items[0]!.signal_id = 'd1'; }),
      variant(copy => { copy.actions.items[0]!.status = 'decided'; }),
      variant(copy => { copy.actions.items[0]!.owner = ' Priya'; }),
      variant(copy => { copy.decisions.items[0]!.quotes = [{ quote: 'One' }, { quote: 'One' }]; }),
      variant(copy => { copy.decisions.items[0]!.quotes = [{ quote: 'One', started_at: 'yesterday' }]; }),
      // A section lists each item once, and says nothing of items left out: it leaves none out.
      variant(copy => { copy.decisions.items = [copy.decisions.items[0]!, copy.decisions.items[0]!]; }),
      variant(copy => { copy.decisions.more = false; }),
    ]) expect(() => validatePersonCitedRecordV1(bad), JSON.stringify(bad)).toThrow();
  });
});

describe('the approved records a person may read', () => {
  const item = { approval_id: 'apr_1', record_sha256: RECORD, audience_project_ids: [PROJECT], association_project_ids: [PROJECT], cited };
  const list = (record: unknown) => ({ schema_version: 2, kind: 'echo-clean-person-record-list-v2', records: [record] });

  it('takes the allowlist and nothing beside it, each item about its own record', () => {
    expect(validatePersonRecordListV2(list(item))).toEqual(list(item));
    for (const bad of [
      { ...item, position: 1 },
      { ...item, envelope: {} },
      { ...item, approval_id: '' },
      { ...item, audience_project_ids: ['another project'] },
      { ...item, association_project_ids: undefined },
      { ...item, record_sha256: sha('6') },
      { ...item, cited: { ...cited, envelope: {} } },
    ]) expect(() => validatePersonRecordListV2(list(bad)), JSON.stringify(bad)).toThrow();
  });
});
