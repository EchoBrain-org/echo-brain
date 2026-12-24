import type Database from 'better-sqlite3';
import type { Sha256Digest } from '@echo-brain/federation-protocol';
import {
  PERSON_PROJECT_ACTIVITY_KIND_V1,
  validatePersonProjectActivityV1,
  type PersonProjectActivityV1,
  type ProjectIdV1,
} from '@echo-brain/organization-api';
import type { PersonAccessAuthorization } from '@echo-brain/organization-authority-kernel/application/ports/person-access-authorization';
import { AuthorityOperationError } from '@echo-brain/organization-authority-kernel/domain/errors';
import type { SqliteImpactItemsV1 } from '../adapters/persistence/sqlite/impact-items-v1.js';
import type { SqliteOpenItemPeopleV1 } from '../adapters/persistence/sqlite/open-item-people-v1.js';
import type { SqlitePersonProjectActivityV1 } from '../adapters/persistence/sqlite/person-project-activity-v1.js';
import type { SqliteProjectContextRepositoryV1 } from '../adapters/persistence/sqlite/project-context-v1.js';
import type { PersonProjectActivityHttpApplicationV1 } from '../presentation/person-project-activity-http-application.js';
import { assessOpenItemsV1, openItemDecisionsReaderV1, openItemViewerV1, type OpenItemDecisionsReaderV1, type OpenItemViewerV1 } from './person-open-items-v1.js';
import { recordProjectAuthorizationOfGrantsV1 } from './person-record-project-scope-v1.js';
import type { PersonProjectRecordActivityV1, PersonReadableDecisionProjectsV1, PersonReadableDecisionV1 } from './person-record-search-route.js';

/**
 * No content: only when something last arrived from someone else, counted only from rows the caller reads now,
 * through the same policy as the project page that lists them. It moves only with activity the caller can see: no
 * global position, counter or revision goes into it. One deferred read transaction: no `BEGIN IMMEDIATE`, no live
 * tool read and no audit row, since it releases nothing.
 */
export interface CreatePersonProjectActivityV1Options {
  readonly database: Database.Database;
  readonly sessions: { authenticateAccess(input: { readonly access_token: string }): PersonAccessAuthorization };
  readonly projects: Pick<SqliteProjectContextRepositoryV1, 'personChangeView'>;
  readonly originals: Pick<SqlitePersonProjectActivityV1, 'originals' | 'ownNotes'>;
  readonly approvals: Pick<SqlitePersonProjectActivityV1, 'approvedRecords'>;
  readonly items: Pick<SqliteImpactItemsV1, 'movedByOthers'>;
  readonly people: Pick<SqliteOpenItemPeopleV1, 'people' | 'leadsAny'>;
  readonly records: PersonProjectRecordActivityV1 & PersonReadableDecisionProjectsV1;
}

const MOVES_PAGE = 50;

export function createPersonProjectActivityV1(options: CreatePersonProjectActivityV1Options): PersonProjectActivityHttpApplicationV1 {
  /**
   * An owner who cannot read the decision sees the row, never which project it is filed in. The store returns rows
   * newest move first, so the first row the policy shows is the newest.
   */
  const followUpsAt = (viewer: OpenItemViewerV1, projectId: ProjectIdV1, records: readonly Sha256Digest[], decisions: OpenItemDecisionsReaderV1<Pick<PersonReadableDecisionV1, 'project_ids'>>,
    newer_than: string | null): string | null => {
    if (records.length === 0) return null;
    for (let after: { readonly moved_at: string; readonly item_id: string } | undefined; ;) {
      const page = options.items.movedByOthers(viewer.organization, viewer.membership, records, { limit: MOVES_PAGE, ...(after === undefined ? {} : { after }) })
        .filter(entry => newer_than === null || entry.moved_at > newer_than);
      const last = page.at(-1);
      if (last === undefined) return null;
      const context = assessOpenItemsV1({ records: decisions, people: options.people }, viewer, page.map(entry => entry.row));
      const shown = new Set(context.assessed.flatMap(({ row, access }) =>
        access.see_row && access.see_decision && row.record_sha256 !== null && context.decisions.get(row.record_sha256)?.project_ids.includes(projectId) === true ? [row.item_id] : []));
      const newest = page.find(entry => shown.has(entry.row.item_id));
      if (newest !== undefined) return newest.moved_at;
      if (page.length < MOVES_PAGE) return null;
      after = { moved_at: last.moved_at, item_id: last.row.item_id };
    }
  };

  return Object.freeze({
    async read(input: Parameters<PersonProjectActivityHttpApplicationV1['read']>[0]): Promise<PersonProjectActivityV1> {
      input.signal?.throwIfAborted();
      if (options.database.inTransaction) throw new Error('The project activity read opens its own read transaction');
      const activity = options.database.transaction(() => {
        const authorization = options.sessions.authenticateAccess({ access_token: input.access_token });
        const view = options.projects.personChangeView(authorization);
        const active = view.projects.filter(project => project.status === 'active');
        const ids = active.map(project => project.project_id);
        const latest = new Map<string, string | null>(ids.map(id => [id, null]));
        const arrived = (projectId: string, at: string | null): void => {
          const current = latest.get(projectId);
          if (at !== null && current !== undefined && (current === null || at > current)) latest.set(projectId, at);
        };
        for (const [projectId, at] of options.originals.originals(authorization, ids)) arrived(projectId, at);
        // Captures of their own would need a transaction of their own.
        const projects = recordProjectAuthorizationOfGrantsV1(view.grants);
        const filed = options.records.projectRecordActivity({
          access_token: input.access_token, projects, project_ids: ids, own: options.approvals.approvedRecords(authorization),
        });
        const viewer = openItemViewerV1(input.access_token, authorization);
        for (const { project_id } of active) {
          const records = filed.get(project_id);
          if (records === undefined) continue;
          arrived(project_id, records.meeting_at);
          // One page at a time, each with its own decisions reader, so a read never holds the whole history's
          // decisions.
          let moved: string | null = null;
          for (const page of records.filed()) {
            const decisions = openItemDecisionsReaderV1(options.records, input.access_token, () => projects);
            moved = followUpsAt(viewer, project_id, page, decisions, moved) ?? moved;
          }
          arrived(project_id, moved);
        }
        const own = input.include_own_notes ? options.originals.ownNotes(authorization, ids) : undefined;
        const items = active.map(project => ({ project_id: project.project_id, latest_at: latest.get(project.project_id) ?? null,
          ...(own ? { latest_own_note_at: own.projects.get(project.project_id) ?? null } : {}) }));
        return { items, ...(own ? { latest_private_note_at: own.privateAt } : {}) };
      }).deferred();
      try {
        return validatePersonProjectActivityV1({ schema_version: 1, kind: PERSON_PROJECT_ACTIVITY_KIND_V1, ...activity }, input.include_own_notes);
      } catch {
        throw new AuthorityOperationError('invalid_output', 'project activity response is invalid');
      }
    },
  });
}
