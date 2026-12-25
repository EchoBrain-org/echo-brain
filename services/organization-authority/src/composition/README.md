# Composition

This directory assembles the Organization Authority. It selects concrete
adapters and provider bundles and connects them to application ports. It also
hosts the Person use-case services [listed below](#use-case-services-with-direct-sqlite-access),
which reach SQLite directly. Provider-neutral runtime components must not
import a provider implementation.

- `organization-authority-composition-root.ts` is the deployable root. It
  selects the OpenRouter bundle and the Slack pieces from the `providers/`
  workspaces, the staging synthetic personal source (release canary, or the
  selected fixed fixtures), the personal Granola meeting provider
  (`granola-person-live-runtime-v1.ts`), the meetings captured in the desktop
  app (`desktop-meeting-provider.ts`), and the shared personal meeting
  runtime with the approval core, its after-record
  hook and optional Slack presenter. Granola is also a live connector: Ask can
  search the asker's own meetings there. The Jira and Confluence Person runtimes
  (`jira-person-live-runtime-v1.ts`, `confluence-person-live-runtime-v1.ts`)
  join as live connectors only when the service CLI supplies their explicit
  configuration. Meetings come only from
  person-owned sources; there is no organization meeting source.
- `organization-authority-service-cli.ts` opens this one root on every
  Authority. On staging, the fixed connector profile that
  `staging-connector-rehearsal-selection.ts` reads only supplies the Jira and
  Confluence configuration; Jira connections stay in the state directory, as
  with explicit flags.
- `organization-authority-runtime.ts` composes the provider-neutral runtime.
  `organization-authority-service-lifecycle.ts` owns startup, the worker,
  shutdown order and the writer gate. The gate covers only recovery and
  approval publication; meeting lanes, card presentation and `runUngated` work
  (the staging canary) run outside it, and drain and close wait for them.
  `organization-authority-api-runtime.ts` owns request-serving database handles.
  `model-call-limiter-v1.ts` is the one process-wide model-call limiter: Ask
  first, background calls capped, and a pause after a 429.
- `person-meeting-runtime-v1.ts` runs personal meeting sources in up to three
  lanes, one pass per source at a time. A meeting whose extraction failed is
  parked by the shared cycle; the runtime re-runs it from custody on an
  operator grant and tells the owner why it is held.
- `approval-core-v1.ts` owns one proposal per meeting and the decision table
  (first decision wins, from any surface). `approval-publisher-v1.ts` turns each
  approval into one record through `approval-decision-projection-v1.ts`, writes
  the receipt and runs the after-record hook in one Authority transaction.
  `authority-record-protocols-v1.ts` is the one list of record codecs and
  projectors. `person-trigger-runs-v1.ts` serves `POST /v1/person/runs`: the
  approver-owned impact checks that the hook enqueues, started by id (`start`)
  or, at the desktop's check-in, the caller's oldest queued one (`next`); it
  writes each finished check's open items. `person-open-items-v1.ts` serves
  the open-items operations on the same route, asking
  `open-items-policy-v1.ts` every access question. Both services read a
  run's stored impact card through `person-stored-impact-card-v1.ts`.
  A follow-up may also come from a chat answer (ADR-0053): it has no run and
  no decision, `ask-follow-up-sink-v1.ts` saves a released answer's drafts as
  the asker's own unsent follow-ups, and the same open-items service lists
  them as Home's drafts and serves `send_item` and `edit` for them.
  `person-changes-v1.ts` serves `GET /v1/person/changes` (ADR-0036):
  fingerprints of the caller's projects, `involved` open items, and reviews
  with the caller's own impact checks, read in one Authority read transaction
  with no audit row, through the same policy as those reads; it starts
  nothing.
  `person-project-activity-v1.ts` serves `GET /v1/person/project-activity`
  (Ask timeline v1, C2) the same way: per active project, when a note,
  document, meeting or follow-up move from someone else that the caller can
  read last arrived.
- `organization-authority-state-bootstrap.ts`, `organization-authority-setup-cli.ts`
  and `organization-authority-reset-cli.ts` own stopped-state setup and reset.
- The `person-*` modules wire Person routes and upload processing, the
  `readable-search-*` modules own search generations, `staging/` holds the
  staging synthetic meeting source selection and personal provider and the
  release canary with its private socket control and client, and
  `synthetic-demo-*` is the no-write demo extraction evaluator.
- `observability/` holds the journey metrics and telemetry transport and the
  optional staging LangSmith trace exporter (`langsmith-observer-v1.ts`,
  `langsmith-runtime-v1.ts`) of research runs and meeting extractions, which
  `organization-authority-service-cli.ts` opens. When selected, it sends trace
  content off-host, including the text of each meeting it extracts.

Provider-neutral bundle seams live in `packages/organization-processing/src/ports/`.
Concrete bundles live in `providers/synthetic-demo` (the staging synthetic
personal meeting provider), `providers/openrouter`, `providers/slack/server`
(the approval presenter and click, Person identity and the organization Slack
connection state), `providers/granola` (the personal Granola connection and
its watch source: my meetings or one folder), `providers/jira` and
`providers/confluence` (each a gated Person connection and live reader), and
`providers/shared` (the shared Person connection and Nango runtime). Secret
values enter only through private-file adapters.
Public `clean-*` command names and versioned `clean-founder` wire values are
compatibility contracts, not component names.

## Use-case services with direct SQLite access

Presentation routes never open SQLite. These non-root composition modules hold
use-case logic and reach SQLite directly, through raw SQL, a `better-sqlite3`
handle or a concrete `Sqlite*` adapter class, instead of through application
ports. The composition layer rule in
[`source-boundary.v1.json`](../../source-boundary.v1.json) allows this; it is
known layering debt:

- `approval-core-v1.ts` and `approval-publisher-v1.ts`: the decision table and
  record publication (raw SQL);
- `person-meeting-runtime-v1.ts`: the personal meeting lanes, the
  `POST /v1/person/meetings` route and the provider-independent
  `POST /v1/person/reviews` route (raw SQL and SQLite adapters);
- `person-trigger-runs-v1.ts` and `person-open-items-v1.ts`: runs and open
  items (typed against `Sqlite*` adapter classes, with `better-sqlite3` write
  callbacks);
- `person-changes-v1.ts`: the change check (ADR-0036), which opens its one
  read transaction on the `better-sqlite3` handle and reads through
  `SqliteProjectContextRepositoryV1.personChangeView`, the open-items adapters
  and `SqliteTriggerRunsV1`;
- `person-project-activity-v1.ts`: project activity (Ask timeline v1, C2),
  which opens its one read transaction the same way and also reads through
  `SqlitePersonProjectActivityV1`;
- `person-ask-check-v1.ts`: the Ask source check (ADR-0047), which opens its
  one read transaction the same way and is typed against
  `SqliteProjectContextRepositoryV1`, `SqlitePersonOriginalContextRetrievalV1`,
  `SqliteImpactItemsV1` and `SqliteOpenItemPeopleV1`;
- `person-record-search-route.ts`: record list, search and open (raw SQL on
  record-log tables), with `person-record-read-route.ts` and
  `person-answer-v3-route.ts` (concrete SQLite audit adapters);
- `person-follow-ups-evidence-v1.ts` and `person-workspace-evidence-v1.ts`:
  the follow-ups and workspace research sources (typed against
  `SqliteImpactItemsV1` and `SqliteOpenItemPeopleV1`);
- `person-provider-state-v1.ts`: each person provider's own database, which
  it opens and binds to the Authority lineage (raw SQL);
- `desktop-meeting-provider.ts` and `desktop-meeting-notes.ts`: meetings
  captured in the desktop app, their summaries and tasks (raw SQL on the
  capture database and the Authority database);
- `person-document-reviews-v1.ts`: private document reviews (ADR-0060), which
  opens its own transactions on the `better-sqlite3` handle and is typed
  against a concrete SQLite repository;
- `staging/staging-synthetic-personal-canary-v1.ts`: the staging release
  canary (raw SQL on memberships, source progress, proposals and held
  extractions); and
- `readable-search-generation-composition.ts` and
  `readable-search-generation-reconciler.ts`: search generations (raw SQL).

The composition root itself also runs three raw-SQL lookups for the Slack
approval click and presenter: the organization's active memberships, one
reviewer's membership type and the reviewer's active projects. The
stopped-state roots run raw SQL too: `organization-authority-state-bootstrap.ts`,
`organization-authority-setup-cli.ts` (with `person-onboarding-service.ts`) and
the operator's `organization-authority-extraction-attempt-cli.ts`.

A new module must not join this list quietly: add it here in the same change,
or put its logic behind an application port.
