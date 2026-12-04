import type Database from 'better-sqlite3';
import { canonicalJson, canonicalSha256 } from '@echo-brain/federation-protocol';
import { randomUUID } from 'node:crypto';
import { validatePersonUpdateSubmitV3, validateCapturedMeeting, type CaptureTaskStatus, type PersonMeetingRequestV2 } from '@echo-brain/organization-api';
import { askFollowUpItemIdV1, type AskFollowUpDraftV1 } from '@echo-brain/organization-authority-kernel/answer-composition/agentic-ask-v1';
import type { PersonAccessAuthorization } from '@echo-brain/organization-authority-kernel/application/ports/person-access-authorization';
import type { AnswerCompositionGenerationBindingV1 } from '@echo-brain/organization-authority-kernel/composition/answer-composition-generation-bundle-v1';
import { AuthorityOperationError } from '@echo-brain/organization-authority-kernel/domain/errors';
import { SqliteImpactItemsV1 } from '../adapters/persistence/sqlite/impact-items-v1.js';
import { SqliteOpenItemPeopleV1 } from '../adapters/persistence/sqlite/open-item-people-v1.js';
import { personNoteContextIdV1 } from '../adapters/persistence/sqlite/person-upload-custody-v1.js';
import { SqliteProjectContextRepositoryV1 } from '../adapters/persistence/sqlite/project-context-v1.js';
import { createAskFollowUpSinksV1 } from './ask-follow-up-sink-v1.js';
import { meetingTaskLine, readMeetingModel, type MeetingTask } from './desktop-meeting-model.js';

interface Row { context_id: string; title: string | null; summary: string | null; drafts: string | null; meeting: string }

export function createDesktopMeetingNotes(captures: Database.Database, authority: Database.Database, binding: AnswerCompositionGenerationBindingV1 | undefined) {
  // The transcript and draft plan belong to the recorder. Only the summary enters normal ECHO notes and Ask.
  captures.exec(`CREATE TABLE IF NOT EXISTS meeting_notes (
    person TEXT NOT NULL, id TEXT NOT NULL, context_id TEXT NOT NULL UNIQUE, title TEXT, summary TEXT, drafts TEXT,
    PRIMARY KEY(person,id), FOREIGN KEY(person,id) REFERENCES captures(person,id)) STRICT;
    CREATE TABLE IF NOT EXISTS summary_shares(context_id TEXT NOT NULL, project_id TEXT NOT NULL, request_id TEXT NOT NULL,
      PRIMARY KEY(context_id,project_id)) STRICT;
    DROP TABLE IF EXISTS meeting_sections`);
  // The creator can navigate from any of their follow-ups back to its private meeting.
  const indexPlan = (contextId: string, drafts: readonly MeetingTask[]) => {
    const insert = captures.prepare('INSERT OR IGNORE INTO meeting_task_origins VALUES (?,?)');
    drafts.forEach((_, i) => insert.run(askFollowUpItemIdV1(contextId, i), contextId));
  };
  captures.transaction(() => {
    if (captures.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='meeting_task_origins'").get()) return;
    captures.exec('CREATE TABLE meeting_task_origins(item_id TEXT PRIMARY KEY, context_id TEXT NOT NULL REFERENCES meeting_notes(context_id)) STRICT');
    for (const row of captures.prepare('SELECT context_id,drafts FROM meeting_notes WHERE drafts IS NOT NULL').all() as Pick<Row,'context_id' | 'drafts'>[]) {
      indexPlan(row.context_id, JSON.parse(row.drafts!));
    }
  }).immediate();
  const origin = captures.prepare('SELECT context_id FROM meeting_task_origins WHERE item_id=?');
  const projects = new SqliteProjectContextRepositoryV1(authority);
  const items = new SqliteImpactItemsV1(authority);
  const sink = createAskFollowUpSinksV1({ items, people: new SqliteOpenItemPeopleV1(authority) });
  const read = captures.prepare('SELECT n.context_id,n.title,n.summary,n.drafts,c.meeting FROM meeting_notes n JOIN captures c USING(person,id) WHERE n.person=? AND n.context_id=?');
  const metadata = captures.prepare('SELECT context_id,drafts FROM meeting_notes WHERE person=? AND context_id=?');
  // Every card filed on a meeting, in the order it was filed: Draft tasks' first, then those Ask filed (ADR-0059).
  const filed = captures.prepare('SELECT item_id FROM meeting_task_origins WHERE context_id=? ORDER BY rowid');
  /** A saved card as the meeting shows it; null when no card has that id. */
  function card(id: string) {
    const item = items.read(id);
    if (!item) return null;
    return { id, state: item.send_included === true ? 'sent' as const : item.send_included === false ? 'dismissed' as const : 'draft' as const };
  }
  function status(row: Pick<Row, 'context_id' | 'drafts'>): CaptureTaskStatus {
    const tasks: MeetingTask[] = JSON.parse(row.drafts ?? '[]');
    const planned = tasks.map((_, index) => askFollowUpItemIdV1(row.context_id, index));
    const saved = planned.map(card);
    const added = (filed.pluck().all(row.context_id) as string[]).filter(id => !planned.includes(id)).flatMap(id => card(id) ?? []);
    // A crash after saving the plan but before inserting all cards is repairable by Draft tasks.
    if (saved.some(item => item === null)) return { context_id: row.context_id, extracted: false, items: added };
    return { context_id: row.context_id, extracted: row.drafts !== null, items: [...saved.filter(item => item !== null), ...added] };
  }
  /** The recorder a capture belongs to: one per organization membership. */
  const personOf = (actor: PersonAccessAuthorization) =>
    'desktop-' + canonicalSha256({ organization_id: actor.organization_id, principal_id: actor.principal_id, membership_id: actor.membership_id }).slice(7);
  // A person's note by its Authority source: the context it holds.
  const sourceContext = authority.prepare("SELECT external_id FROM authority_sources_v1 WHERE organization_id=? AND source_id=? AND adapter_id='person' AND instance_id='authority-inbox'");
  const owned = captures.prepare('SELECT 1 FROM meeting_notes WHERE person=? AND context_id=?');
  const shares = captures.prepare('SELECT s.context_id,s.request_id FROM summary_shares s JOIN meeting_notes n USING(context_id) WHERE n.person=?');
  /** The actor's meeting a note is, or is the shared summary copy of; undefined for any other note. */
  const meetingOf = (actor: PersonAccessAuthorization, person: string, context: string) => owned.get(person, context) !== undefined ? context
    : (shares.all(person) as { context_id: string; request_id: string }[]).find(share => personNoteContextIdV1(actor, share.request_id) === context)?.context_id;
  const titled = captures.prepare('SELECT title FROM meeting_notes WHERE person=? AND context_id=?');
  /** The title of a meeting the actor recorded, for an Ask asked on its page (ADR-0059); undefined for any other note. */
  const meetingTitle = (actor: PersonAccessAuthorization, contextId: string) =>
    (titled.pluck().get(personOf(actor), contextId) as string | null | undefined) ?? undefined;
  const fileOn = captures.prepare('INSERT OR IGNORE INTO meeting_task_origins VALUES (?,?)');
  /**
   * Files each card Ask drafted about one of the asker's own captured meetings, or a summary copy they shared of one, on
   * that meeting (ADR-0059). The model chose the meeting by naming it as what the task is about; code checks only that the
   * meeting is the asker's. Any other card stays where it is, in Follow-ups.
   */
  function fileTasks(actor: PersonAccessAuthorization, drafts: readonly AskFollowUpDraftV1[]): void {
    const person = personOf(actor);
    for (const { item_id, about } of drafts) {
      if (about?.kind !== 'source_revision' || typeof about.source_id !== 'string') continue;
      const context = sourceContext.pluck().get(actor.organization_id, about.source_id) as string | undefined;
      const meeting = context === undefined ? undefined : meetingOf(actor, person, context);
      if (meeting !== undefined) fileOn.run(item_id, meeting);
    }
  }
  const capture = async (input: PersonMeetingRequestV2, actor: PersonAccessAuthorization, current: () => void, signal?: AbortSignal) => {
    current();
    const person = personOf(actor);
    if (input.operation === 'capture_status') {
      return { meetings: input.context_ids.flatMap(id => {
        const row = metadata.get(person, id) as Pick<Row,'context_id'|'drafts'> | undefined;
        return row ? [status(row)] : [];
      }) };
    }
    if (input.operation === 'submit') {
      const meeting = validateCapturedMeeting(input.meeting);
      const request_id = meeting.id.slice('capture-'.length);
      const context_id = personNoteContextIdV1(actor, request_id);
      const bytes = canonicalJson(meeting);
      captures.transaction(() => {
        const inserted = captures.prepare('INSERT OR IGNORE INTO captures(person,id,meeting) VALUES(?,?,?)').run(person, meeting.id, bytes);
        if (!inserted.changes && captures.prepare('SELECT meeting FROM captures WHERE person=? AND id=?').pluck().get(person, meeting.id) !== bytes)
          throw new AuthorityOperationError('stale_access_state','This capture ID already belongs to another transcript');
        captures.prepare('INSERT OR IGNORE INTO meeting_notes(person,id,context_id) VALUES(?,?,?)').run(person, meeting.id, context_id);
      }).immediate();
      let row = read.get(person, context_id) as Row;
      if (!row.summary) {
        const result = await readMeetingModel(binding, meeting, 'summary', current, signal);
        if (!result.summary || !result.title) throw new AuthorityOperationError('unavailable','Meeting summary unavailable');
        captures.prepare('UPDATE meeting_notes SET title=?,summary=? WHERE context_id=? AND summary IS NULL').run(result.title, result.summary, context_id);
        row = read.get(person, context_id) as Row;
      }
      const request = validatePersonUpdateSubmitV3({ schema_version: 3, kind: 'echo-person-update-submit-v3', request_id, title: row.title,
        text: row.summary, association_project_ids: [], audience: { kind: 'only_me' } });
      current();
      projects.withWriteTransaction(tx => tx.submitUploadV3(tx.captureAuthorization(actor, { operation: 'upload_submit_v3', request }), request));
      return { status: 'saved', meeting_id: meeting.id, context_id, title: row.title, summary: row.summary };
    }
    if (input.operation !== 'draft_tasks' && input.operation !== 'capture_transcript' && input.operation !== 'capture_brief' && input.operation !== 'share_summary') throw new AuthorityOperationError('invalid_request','Unknown capture command');
    const row = read.get(person, input.context_id) as Row | undefined;
    if (!row?.summary) throw new AuthorityOperationError('not_found','Meeting unavailable');
    if (input.operation === 'share_summary') {
      // Filing stays private. The member explicitly publishes a summary copy; no transcript or draft is included.
      if (!authority.prepare('SELECT 1 FROM authority_project_context_associations_v1 WHERE context_id=? AND project_id=?')
        .get(row.context_id, input.project_id)) throw new AuthorityOperationError('not_found','File the meeting in this project first');
      captures.prepare('INSERT OR IGNORE INTO summary_shares VALUES (?,?,?)').run(row.context_id, input.project_id, randomUUID());
      const request_id = captures.prepare('SELECT request_id FROM summary_shares WHERE context_id=? AND project_id=?').pluck().get(row.context_id, input.project_id);
      const request = validatePersonUpdateSubmitV3({ schema_version: 3, kind: 'echo-person-update-submit-v3', request_id,
        title: row.title, text: row.summary, association_project_ids: [input.project_id], audience: { kind: 'project', project_id: input.project_id } });
      projects.withWriteTransaction(tx => tx.submitUploadV3(tx.captureAuthorization(actor, { operation: 'upload_submit_v3', request }), request));
      return { status: 'shared' };
    }
    const meeting = validateCapturedMeeting(JSON.parse(row.meeting));
    if (input.operation === 'capture_brief') {
      const paragraphs = ['Last meeting\n' + row.summary];
      const ids = status(row).items;
      const lines = ids.flatMap(({ id }) => {
        const item = items.read(id);
        if (!item || item.send_included === false) return [];
        const state = { unsent: 'Draft', open: 'Open', done: 'Done', not_relevant: 'Dismissed' }[item.state];
        return ['• ' + state + ' · ' + item.expected + (item.due_on ? ' (due ' + item.due_on + ')' : '')];
      });
      paragraphs.push(lines.length ? 'Follow-ups now\n' + lines.join('\n') :
        row.drafts === null ? 'No tasks have been drafted from this meeting.' : 'There are no active follow-ups from this meeting.');
      // Include only the recorder’s own later recaps filed in a project they still belong to.
      const related = authority.prepare(`SELECT DISTINCT newer.context_id FROM authority_project_context_associations_v1 original
        JOIN authority_project_context_associations_v1 newer USING(project_id)
        JOIN authority_project_memberships_v1 m ON m.project_id=original.project_id
        WHERE original.context_id=? AND m.membership_id=? AND m.organization_id=? AND m.status='active' AND newer.context_id!=original.context_id`)
        .pluck().all(row.context_id, actor.membership_id, actor.organization_id);
      if (related.length) {
        const later = captures.prepare(`SELECT n.title,n.summary FROM meeting_notes n JOIN captures c USING(person,id)
          WHERE n.person=? AND n.context_id IN (SELECT value FROM json_each(?)) AND n.summary IS NOT NULL
          AND julianday(json_extract(c.meeting,'$.ended_at')) > julianday(?) ORDER BY julianday(json_extract(c.meeting,'$.ended_at')) DESC,n.context_id LIMIT 3`)
          .all(person, JSON.stringify(related), meeting.ended_at) as { title: string; summary: string }[];
        if (later.length) paragraphs.push('Later meetings in the same project\n' + later.map(note => note.title + '\n' + note.summary).join('\n\n'));
      }
      return { text: paragraphs.join('\n\n') };
    }
    if (input.operation === 'capture_transcript') {
      const text = meeting.turns.map(turn => turn.speaker + ': ' + turn.text).join('\n');
      const page = text.slice(input.offset, input.offset + 8000);
      const next = input.offset + page.length;
      return { text: page, next: next < text.length ? next : null };
    }
    if (row.drafts === null) {
      const result = await readMeetingModel(binding, meeting, 'tasks', current, signal);
      if (!result.tasks) throw new AuthorityOperationError('unavailable','Meeting drafts unavailable');
      captures.prepare('UPDATE meeting_notes SET drafts=? WHERE context_id=? AND drafts IS NULL').run(canonicalJson(result.tasks), row.context_id);
      row.drafts = (metadata.get(person, row.context_id) as Row).drafts;
    }
    current();
    const plan: MeetingTask[] = JSON.parse(row.drafts!);
    captures.transaction(() => indexPlan(row.context_id, plan)).immediate();
    sink(actor).save(plan.map((task, i) => ({ item_id: askFollowUpItemIdV1(row.context_id, i), task: meetingTaskLine(task),
      ...(task.owner ? { owner_name: task.owner } : {}), ...(task.due ? { due_on: task.due } : {}) })));
    return status(row);
  };
  return { capture, fileTasks, meetingTitle, meetingOrigin: (itemId: string) => origin.pluck().get(itemId) as string | undefined };
}
