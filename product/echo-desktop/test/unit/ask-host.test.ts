// The host's side of Ask progress (ADR-0039): the command an Ask runs, and
// what of its printed lines reaches the page.
import { describe, expect, it, vi } from 'vitest';
import { askArgv, askProgressLines, askRecordArgv, askSourceArgv, silence } from '../../src/host/ask.js';
import type { AskProgressNotice, Expect } from '../../src/shared/protocol.js';

const sha = (digit: string) => `sha256:${digit.repeat(64)}`;
const EXPECT: Expect = { authority: 'https://authority.example.test', membership_id: 'mem_00000000-0000-4000-8000-000000000001' };
const CANCEL = '00000000-0000-4000-8000-000000000001';
const decision = { citation: { kind: 'approved_record', atom_id: sha('1'), record_sha256: sha('2'), policy_id: 'project-members-readable-person-v1' },
  kind: 'decision', label: 'Tuesday sync', visibility: 'team', ref: `meeting:${sha('2')}` };
const line = (value: unknown) => JSON.stringify(value);

describe('the command an Ask runs', () => {
  it('asks every Ask, global or in a project, on /v7 with its progress (the host pins every call to the page\'s account)', () => {
    const project = 'prj_00000000-1111-4111-8111-111111111111';
    const asked = ['ask', '--question=What did we agree?', '--progress', '--research-clarification'];
    expect(askArgv('What did we agree?', { kind: 'global' })).toEqual([...asked, '--labels', '--places']);
    expect(askArgv('What did we agree?', { kind: 'project', project_id: project })).toEqual([...asked, `--project=${project}`, '--labels', '--places']);
  });

  it('names the meeting page an Ask is asked from, and nothing that is not a note\'s id (ADR-0059)', () => {
    const meeting = 'ctx_' + 'a'.repeat(64);
    expect(askArgv('Also ask Maya to send the slides.', { kind: 'global' }, undefined, undefined, undefined, meeting).slice(-2)).toEqual([`--meeting=${meeting}`, '--places']);
    expect(askArgv('Also ask Maya to send the slides.', { kind: 'global' }, undefined, undefined, undefined, 'ctx_1').join(' ')).not.toContain('--meeting');
    expect(askArgv('Also ask Maya to send the slides.', { kind: 'global' }).join(' ')).not.toContain('--meeting');
  });

  it('reads labels on every Ask but an Ask again, beside which the request refuses them (ADR-0057)', () => {
    const previous = (purpose: 'follow_up' | 'ask_again') => ({ purpose, question: 'When?', asked_at: '2026-10-25T15:00:00.000Z', statements: [], citations: [] });
    expect(askArgv('and then?', { kind: 'global' }, previous('follow_up'))).toContain('--labels');
    expect(askArgv('When?', { kind: 'global' }, previous('ask_again'))).not.toContain('--labels');
    expect(askArgv('When?', { kind: 'global' }, previous('ask_again'))).not.toContain('--research-clarification');
    // Where cited sources are filed (ADR-0058) is read on every Ask, an Ask again's too.
    expect(askArgv('When?', { kind: 'global' }, previous('ask_again'))).toContain('--places');
  });

  it('reads what it cites: a meeting by its record, as Ask cites it, a passage where it was asked', () => {
    const project = 'prj_00000000-1111-4111-8111-111111111111';
    expect(askRecordArgv({ record_sha256: sha('2'), policy_id: 'project-members-readable-person-v1' })).toEqual(['records', `--record-sha256=${sha('2')}`, '--brief']);
    const ref = { source_id: `source:${'3'.repeat(64)}`, revision_id: 'r1', source_sha256: sha('4'), representation_sha256: sha('5'), anchor_sha256: sha('6') };
    const passage = ['ask-source', `--source-id=${ref.source_id}`, '--revision-id=r1', `--source-sha256=${sha('4')}`, `--representation-sha256=${sha('5')}`, `--anchor-sha256=${sha('6')}`];
    expect(askSourceArgv(ref, { kind: 'global' })).toEqual(passage);
    expect(askSourceArgv({ ...ref, document_id: `doc_${'a'.repeat(64)}` }, { kind: 'project', project_id: project }))
      .toEqual([...passage, `--document-id=doc_${'a'.repeat(64)}`, `--project=${project}`]);
  });
});

describe('a host call\'s silence', () => {
  it('has no deadline: each sign of life starts it again, and only a silence of its whole length ends the call', () => {
    vi.useFakeTimers();
    try {
      const silent = vi.fn();
      const quiet = silence(90_000, silent);
      // An hour of lines, each just inside the silence.
      for (let elapsed = 0; elapsed < 3_600_000; elapsed += 89_000) { vi.advanceTimersByTime(89_000); quiet.alive(); }
      expect(silent).not.toHaveBeenCalled();
      vi.advanceTimersByTime(89_999);
      expect(silent).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(silent).toHaveBeenCalledTimes(1);
      const stopped = vi.fn();
      silence(90_000, stopped).stop();
      vi.advanceTimersByTime(90_000);
      expect(stopped).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
});

describe('the progress lines of an Ask', () => {
  it('post each valid step, tagged with its Ask and account, and nothing else the command printed', () => {
    const posted: AskProgressNotice[] = [];
    const refused = vi.fn();
    const read = askProgressLines(CANCEL, { ...EXPECT, display_name: 'Maya' } as Expect, new AbortController().signal, notice => posted.push(notice), refused);
    read(line({ ok: true, progress: { type: 'stage', stage: 'searching' } }));
    read(line({ ok: true, progress: { type: 'searched', sources: [{ kind: 'meetings' }], found: 3 } }));
    read('not json');
    read(line({ ok: true, progress: { type: 'stage', stage: 'reading', note: 'Mara owns THERM-48' } }));
    read(line({ ok: true, progress: { type: 'read', items: [decision] } }));
    // The answer line is the command's result, never a step; an alive line (a heartbeat) is neither, and is not refused.
    read(line({ ok: true, result: { schema_version: 8 } }));
    read(line({ ok: true, alive: true }));
    expect(refused).toHaveBeenCalledTimes(1);
    expect(posted).toEqual([
      { cancel_id: CANCEL, expect: EXPECT, step: { type: 'stage', stage: 'searching' } },
      // A search crosses as one, never what it searched or found.
      { cancel_id: CANCEL, expect: EXPECT, step: { type: 'searched' } },
      { cancel_id: CANCEL, expect: EXPECT, step: { type: 'read', items: [
        { kind: 'record', label: 'Tuesday sync', record: { record_sha256: sha('2'), policy_id: 'project-members-readable-person-v1' }, atom_id: sha('1') },
      ] } },
    ]);
  });

  it('post nothing once the Ask was cancelled or timed out', () => {
    const posted: AskProgressNotice[] = [];
    const abort = new AbortController();
    const read = askProgressLines(CANCEL, EXPECT, abort.signal, notice => posted.push(notice));
    read(line({ ok: true, progress: { type: 'stage', stage: 'searching' } }));
    abort.abort();
    read(line({ ok: true, progress: { type: 'stage', stage: 'writing' } }));
    expect(posted.map(notice => notice.step)).toEqual([{ type: 'stage', stage: 'searching' }]);
  });
});
