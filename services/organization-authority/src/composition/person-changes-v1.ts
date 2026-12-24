import type Database from 'better-sqlite3';
import { canonicalJson, sha256Digest, type Sha256Digest } from '@echo-brain/federation-protocol';
import { PERSON_CHANGES_CHECK_SECONDS_V1, PERSON_CHANGES_KIND_V1, validatePersonChangesV1, type PersonChangesV1 } from '@echo-brain/organization-api';
import type { PersonAccessAuthorization } from '@echo-brain/organization-authority-kernel/application/ports/person-access-authorization';
import { AuthorityOperationError } from '@echo-brain/organization-authority-kernel/domain/errors';
import type { SqliteImpactItemsV1 } from '../adapters/persistence/sqlite/impact-items-v1.js';
import type { SqliteOpenItemPeopleV1 } from '../adapters/persistence/sqlite/open-item-people-v1.js';
import type { SqliteProjectContextRepositoryV1 } from '../adapters/persistence/sqlite/project-context-v1.js';
import { triggerRunStateAtV1, type SqliteTriggerRunsV1 } from '../adapters/persistence/sqlite/trigger-runs-v1.js';
import type { PersonChangesHttpApplicationV1 } from '../presentation/person-changes-http-application.js';
import type { PersonReviewStatusesV1 } from './person-meeting-runtime-v1.js';
import { errorCodeV1, observeEventV1, openItemIsFromChatV1, openItemViewerV1, visiblePersonalOpenItemsV1 } from './person-open-items-v1.js';
import { recordProjectAuthorizationOfGrantsV1 } from './person-record-project-scope-v1.js';
import type { PersonReadableDecisionProjectsV1 } from './person-record-search-route.js';

/**
 * Fingerprints only rows the caller may read, through the same policy as the read each area stands for, so it moves
 * only with activity the caller can see: no global position, counter or revision goes into it. One deferred read
 * transaction: no `BEGIN IMMEDIATE`, no live tool read and no audit row, since it releases nothing. Reviews that
 * cannot be read now are none, and are reported; the other areas still answer.
 */
export interface CreatePersonChangesV1Options {
  readonly database: Database.Database;
  readonly sessions: { authenticateAccess(input: { readonly access_token: string }): PersonAccessAuthorization };
  readonly projects: Pick<SqliteProjectContextRepositoryV1, 'personChangeView'>;
  readonly items: Pick<SqliteImpactItemsV1, 'involving'>;
  readonly people: Pick<SqliteOpenItemPeopleV1, 'people' | 'leadsAny'>;
  readonly records: PersonReadableDecisionProjectsV1;
  readonly reviews?: () => Promise<PersonReviewStatusesV1>;
  /** One content-free line of JSON on standard error by default. */
  readonly on_reviews_failure?: (event: PersonChangesReviewsFailureV1) => void;
  readonly runs?: Pick<SqliteTriggerRunsV1, 'list'>;
  readonly now?: () => Date;
}
/** `code` is the error's Authority code, `error` otherwise. */
export interface PersonChangesReviewsFailureV1 { readonly kind: 'person_changes_reviews'; readonly reason: 'ready' | 'read'; readonly code: string }

function fingerprint(tuples: readonly (readonly (string | null)[])[]): Sha256Digest {
  return sha256Digest(`[${tuples.map(tuple => canonicalJson(tuple)).sort().join(',')}]`);
}

export function createPersonChangesV1(options: CreatePersonChangesV1Options): PersonChangesHttpApplicationV1 {
  const now = options.now ?? (() => new Date());
  const report = (reason: PersonChangesReviewsFailureV1['reason'], error: unknown): void =>
    observeEventV1(options.on_reviews_failure, Object.freeze({ kind: 'person_changes_reviews' as const, reason, code: errorCodeV1(error) }));
  const reviewsReader = async (): Promise<PersonReviewStatusesV1 | undefined> => {
    if (options.reviews === undefined) return undefined;
    try { return await options.reviews(); } catch (error) { report('ready', error); return undefined; }
  };
  const reviewTuples = (reader: PersonReviewStatusesV1 | undefined, person: PersonAccessAuthorization): (readonly string[])[] => {
    if (reader === undefined) return [];
    try { return reader(person).map(review => [review.approval_id, review.status]); } catch (error) { report('read', error); return []; }
  };
  return Object.freeze({
    async read(input: Parameters<PersonChangesHttpApplicationV1['read']>[0]): Promise<PersonChangesV1> {
      input.signal?.throwIfAborted();
      // Made ready first: everything after it reads synchronously, inside the one read transaction.
      const reviewsOf = await reviewsReader();
      input.signal?.throwIfAborted();
      if (options.database.inTransaction) throw new Error('The change check opens its own read transaction');
      const { areas, soon } = options.database.transaction(() => {
        const authorization = options.sessions.authenticateAccess({ access_token: input.access_token });
        const view = options.projects.personChangeView(authorization);
        // A capture of its own would need a transaction of its own.
        const projects = recordProjectAuthorizationOfGrantsV1(view.grants);
        const records = { readableDecisions: (lookup: { readonly access_token: string; readonly record_sha256s: readonly Sha256Digest[] }) => options.records.readableDecisionProjects({ ...lookup, projects }) };
        const viewer = openItemViewerV1(input.access_token, authorization);
        const involved = visiblePersonalOpenItemsV1({ items: options.items, records, people: options.people }, viewer, 'involved').assessed;
        const reviews = reviewTuples(reviewsOf, authorization);
        // A lapsed attempt reads pending.
        const at = now().toISOString();
        const checks = (options.runs?.list(authorization) ?? []).map(run => [run.run_id, triggerRunStateAtV1(run, at)] as const);
        return {
          areas: {
            projects: fingerprint(view.projects.map(project => [project.project_id, project.name, project.status, project.role])),
            // Its creator can also change a chat follow-up's line and due date.
            follow_ups: fingerprint(involved.map(({ row }) => [row.item_id, row.state, row.owner_membership_id, row.owner_set_at, row.state_set_at, row.sent_at,
              ...(openItemIsFromChatV1(row) ? [row.expected, row.due_on] : [])])),
            reviews: fingerprint([...reviews, ...checks]),
          },
          soon: checks.some(([, state]) => state === 'pending' || state === 'running') || reviews.some(([, status]) => status === 'publishing'),
        };
      }).deferred();
      try {
        return validatePersonChangesV1({ kind: PERSON_CHANGES_KIND_V1, areas, check_again_after_seconds: soon ? PERSON_CHANGES_CHECK_SECONDS_V1.min : PERSON_CHANGES_CHECK_SECONDS_V1.default });
      } catch {
        throw new AuthorityOperationError('invalid_output', 'change check response is invalid');
      }
    },
  });
}
