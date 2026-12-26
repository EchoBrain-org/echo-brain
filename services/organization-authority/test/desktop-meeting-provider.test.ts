import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { MeetingIntakeSettingV1 } from '../src/adapters/persistence/sqlite/person-meeting-intake-v1.js';
import { openDesktopMeetingProvider } from '../src/composition/desktop-meeting-provider.js';
import { projectContextDatabase } from './fixtures/project-context-sqlite.js';

it('files each follow-up on one saved meeting, and still knows which after a restart', () => {
  const directory = mkdtempSync(join(tmpdir(), 'echo-desktop-origins-'));
  const authority = projectContextDatabase();
  const open = () => openDesktopMeetingProvider(directory, { authority_id: 'oau_project_fixture', organization_id: 'org_project_test', state_lineage_id: 'lineage-fixture' }, { database: authority });
  try {
    open().close();
    const store = new Database(join(directory, 'desktop-meetings.sqlite'));
    store.exec(`INSERT INTO captures VALUES ('person','a','{}'),('person','b','{}');
      INSERT INTO meeting_notes(person,id,context_id) VALUES ('person','a','ctx_a'),('person','b','ctx_b')`);
    const file = store.prepare('INSERT INTO meeting_task_origins VALUES (?,?)');
    file.run('itm_one', 'ctx_a');
    expect(() => file.run('itm_one', 'ctx_b')).toThrow('UNIQUE');
    expect(() => file.run('itm_two', 'ctx_missing')).toThrow('FOREIGN KEY');
    store.close();
    const again = open();
    expect(again.meetingOrigin('itm_one')).toBe('ctx_a');
    again.close();
  } finally { authority.close(); rmSync(directory, { recursive: true, force: true }); }
});

it('gives a recorder only their own readable capture, and nothing once access is revoked', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'echo-desktop-pull-'));
  const authority = projectContextDatabase();
  const { provider, close } = openDesktopMeetingProvider(directory, { authority_id: 'oau_project_fixture', organization_id: 'org_project_test', state_lineage_id: 'lineage-fixture' }, { database: authority });
  const store = new Database(join(directory, 'desktop-meetings.sqlite'));
  try {
    const source = async (name: string, current = () => {}) => {
      const { identity } = await provider.open({ organization_id: 'org_project_test', principal_id: `prn_${name}`, membership_id: `mem_${name}` }, () => {});
      return provider.source({ source_adapter_instance_id: identity.instance_id } as MeetingIntakeSettingV1, current);
    };
    const own = 'capture-00000000-0000-4000-8000-000000000001', broken = 'capture-00000000-0000-4000-8000-000000000002';
    const meeting = { id: own, title: 'Launch review', started_at: '2026-11-23T09:00:00.000Z', ended_at: '2026-11-23T09:01:00.000Z',
      turns: [{ offset_ms: 0, speaker: 'Microphone', text: 'Ship on Friday.' }] };
    const recorder = await source('recorder');
    const save = store.prepare('INSERT INTO captures VALUES (?,?,?)');
    save.run(recorder.identity.instance_id, own, JSON.stringify(meeting));
    save.run(recorder.identity.instance_id, broken, JSON.stringify({ ...meeting, id: broken, turns: [] }));
    const cursor = JSON.stringify([own]);
    expect((await recorder.pull({ cursor })).meetings).toMatchObject([{ id: own, content: [{ text: 'Microphone: Ship on Friday.' }] }]);
    await expect((await source('colleague')).pull({ cursor })).rejects.toMatchObject({ code: 'not_found' });
    await expect(recorder.pull({ cursor: JSON.stringify([broken]) })).rejects.toThrow('Invalid captured meeting');
    const revoked = await source('recorder', () => { throw new Error('revoked'); });
    await expect(revoked.pull({ cursor })).rejects.toThrow('revoked');
  } finally { store.close(); close(); authority.close(); rmSync(directory, { recursive: true, force: true }); }
});
