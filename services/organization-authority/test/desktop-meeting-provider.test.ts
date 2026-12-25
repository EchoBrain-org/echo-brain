import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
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
