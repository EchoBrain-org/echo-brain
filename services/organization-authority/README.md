# Organization Authority V1 runbook

`organization-authority` is the Organization Authority service. It owns state
initialization, Person OIDC sessions, initial-owner Slack identity linking,
admitted meeting processing, approval finalization, immutable V4 records, and
permission-aware Person reads and answer composition. It also owns durable
Person document and upload custody, projects with their association and
audience, and audited read/search. Uploads need
no approval. Meetings go through one approval core (one proposal per meeting,
multi-project audiences, confirmed owners). Runtime opening never migrates
state; it requires the [current baselines](#state-and-baselines), and existing
disposable rehearsal state uses the
[authorized reset](../../deploy/organization-authority/README.md#replace-unreleased-rehearsal-state).

Meeting intake comes from personal Granola and, on staging only, an internal
synthetic source for release qualification. The synthetic source is hidden
from Connected tools. Person clients list, open and decide reviews through
`POST /v1/person/reviews` only, independently of connector availability;
`POST /v1/person/meetings` takes no review operation.

For any deployed staging initial-owner setup, do not run the lower-level setup
commands in this service reference. Start with the
[operator playbook](../../docs/operations/PB-OPERATIONS-001-authority-operator-lane.md)
and the [deployment README](../../deploy/organization-authority/README.md)'s
`onboard-clean-v1.sh doctor`, `prepare`, then `resume` flow.

## Runtime component map

The [composition README](src/composition/README.md) maps the runtime
components, provider bundles and Person services. Two host rules sit here:

- Private Slack interactions are separated into protocol, handler, HTTP adapter,
  and presentation-port components.
- Identity and approval callbacks share the application-owned
  `provider-http-application-v1.ts` contract in
  `packages/organization-authority-kernel/src/application/ports/`. The host mounts
  exact routes, preserves raw request bytes, permits queries only by opt-in,
  and owns response headers and limits: 64 KiB request bodies and raw response
  bytes, 1 MiB JSON responses, 8 KiB query strings, and 16 KiB fixed HTML
  pages. Providers select JSON, bounded
  response bytes, or an empty acknowledgment and retain verification and
  durable acceptance. HTML pages never reflect request fields; query-token
  reflection is not a supported callback mode.

Existing `clean-*` entrypoint filenames and `clean-founder` wire values are
versioned compatibility names. They are not component boundaries and do not
limit the service to a particular initial owner.

## Build and commands

Build the workspace before using the local `dist/` entrypoints:

```sh
npm run build --workspace @echo-brain/organization-authority
```

Use these responsibility-named commands for new automation:

- `echo-organization-authority-state-bootstrap`
- `echo-organization-authority-setup`
- `echo-organization-authority-serve`

The older `clean-*` alias binaries are retired; automation outside this
repository must use the names above. `echo-organization-authority-setup` runs
Person credential setup and the initial-owner invitation.

Use absolute canonical paths. Private credential and invitation directories
must be current-user `0700`; private input and invitation files must be
current-user `0600` regular files. Never place token or credential bytes on a
command line.

## Fresh Authority state

The standalone initializer command creates a new lineage from an absent state
directory. It applies the frozen baselines, creates the Authority descriptor
and owner, and prints only its JSON result.

```sh
echo-organization-authority-state-bootstrap \
  --state-dir /absolute/clean-state \
  --organization-name 'Example Organization' \
  --owner-display-name 'Initial Owner' \
  --created-at '2026-08-23T00:00:00.000Z' \
  --artifact-revision clean-v1
```

Normally use the initial-owner setup below instead: it creates this same clean
state with a durable setup plan, generated internal IDs, Person credentials,
and initial-owner invitation; Slack is an optional integration. Do not
run reset into a directory that already contains state.

## Staging connector rehearsal

The fixed staging connector profile is a staging-only input to the ordinary
Authority: there is no separate rehearsal root, runner or route. The
[host guide](../../deploy/organization-authority/README.md#optional-staging-connector-rehearsal)
owns preparing the nonsecret `staging_connector_rehearsal` onboarding field and
its private profile file. First deploy the matching server, host tooling and
Person client through the
[operator playbook](../../docs/operations/PB-OPERATIONS-001-authority-operator-lane.md).
A checkout build alone does not enable a running Authority.

The service CLI reads the profile only at its fixed path, for
`https://authority-staging.echobrain.org` under its own release identity, and
never together with the four synthetic-meeting input. It then opens the same
composition root as every Authority. The profile only selects providers and
switches inside it, and the EC2 Compose overlay sets each switch below whenever
the profile is present:

- `ECHO_STAGING_JIRA_ASK_V1=true` selects live Jira Ask with the profile's
  Atlassian Cloud ID and Jira integration key, exactly as `--jira-cloud-id` and
  `--jira-nango-integration` would. Each Person connects their own Jira account
  through Tools (`person tools connect --tool jira`). Connections live in
  `jira-person-connections.sqlite` in the Authority state directory, as on
  every Authority, and survive ordinary restarts. Global Ask follows that
  person's Jira permissions across the connected site. ECHO project Ask
  requires a lead-configured Jira mapping and the asker's own connection. The
  mapping filters discovery before tickets are read and remains checked on open
  and revalidation. Unmapped projects exclude Jira. With the profile,
  explicit Jira flags must match its site and integration, and Nango must be
  Nango Cloud. The profile's `jira.project` is not read.
- `ECHO_STAGING_CONFLUENCE_ASK_V1=true` selects live Confluence Ask with only
  the profile's Atlassian Cloud ID and a separately configured Nango Cloud
  integration named `confluence`. It uses each Person's own Confluence grant
  and no Jira project restriction. Global Ask follows the person's Confluence
  access; project Ask filters discovery through the project's Confluence space
  mapping. Conflicting explicit Confluence flags refuse startup. Without the
  staging switch or both explicit Confluence flags, the Confluence source
  remains unconfigured. Configure the `confluence` integration and its
  documented OAuth scopes before staging the release, then connect Confluence
  through Tools with browser consent.
- `ECHO_STAGING_CLAUDE_RESEARCH_V1=true` selects the Claude Agent SDK research
  engine. The service rejects enabling it outside
  `https://authority-staging.echobrain.org`; an absent or false switch keeps
  the existing engine. Ordinary Ask and trigger research share the native ECHO
  evidence desk, permissions, progress and writer. SDK requests use the
  existing OpenRouter service binding
  and the process-wide model queue; no developer CLI sign-in is needed by the
  host. See the [service adapter and synthetic package proof](../../tools/evals/headless-research/README.md#staging-openrouter-research-adapter)
  for the implementation boundary and remaining live qualification.
- `ECHO_STAGING_RESEARCH_EVAL_V1=true` serves the staging research evaluation
  (`npm run eval:research-loop`).
- `ECHO_DOCUMENT_REVIEWS=1` serves private document reviews
  ([ADR-0060](../../docs/decisions/ADR-0060-private-document-reviews.md)) on
  any Authority. The staging overlay also enables reviews for the four
  synthetic meetings, which leave Jira and Confluence off. The base Compose
  profile passes the operator's own value.

### Reconnect Jira after the rehearsal root was retired

Until the release that retired the rehearsal root, staging Jira connections
lived in a separate sidecar, `clean-data/staging-connector-rehearsal-v1/`,
which nothing reads any more. After that release, every staging member who used
Jira connects it again through Tools or `person tools connect --tool jira`;
until then their Ask has no Jira source. Reconnecting creates a new Nango
connection and leaves the old one, which still holds a Jira refresh token. A
member can disconnect Jira before the release to remove it. After the release,
a human deletes the old connections in Nango's dashboard, with no host access:
the Jira connections created for the staging organization before that release,
under the profile's Jira integration and tagged with the staging
organization's `organization_id`. A member's new connection is created after
the release, so it is never one of them. Nothing reads or checks the old
sidecar directory. The owner-only `status` and `verify-read` runner
(`npm run authority:staging-connector-rehearsal`) and its
`/v1/staging/connector-rehearsal` route are gone; check Jira with an ordinary
Ask instead.

## Hand-run setup

`echo-organization-authority-setup` is the lower-level command that the
deployment wrapper runs. It is not the staging runbook. Run it with no
arguments to print its commands and flags. `echo-organization-authority-serve`
prints no usage, so read its flags in
[its source](src/composition/organization-authority-service-cli.ts).

- Run `bootstrap`, `credentials-install` and `finalize` only while the service
  is stopped.
- The OIDC file is JSON with exactly these keys: `issuer`, `client_id`,
  `redirect_uri`, `tenant`, `id_token_algorithms` and `client_authentication`.
  Its redirect URI is `<authority-url>/v2/session/oidc/callback`. For
  `client_secret_basic` or `client_secret_post`, give `serve` the secret with
  `--client-secret-file`.
- If the setup plan in the state directory's `onboarding/` folder is missing,
  restore that exact plan or start with a new state directory. Do not recreate
  the plan around existing state.

## Initial-owner setup internals

For deployed staging, use the resumable wrapper in the
[deployment runbook](../../deploy/organization-authority/README.md). The
numbered commands below are lower-level composition reference for local
development and custom deployments; they are not the staging runbook.

Bootstrap and finalization are stopped-state operations. The path is:

1. Bootstrap the clean lineage, initialize Person credentials, and issue the
   initial-owner invitation. Bootstrap takes no Slack input.
2. Start the Organization Authority service, complete the initial owner's
   browser OIDC sign-in.
3. Stop the Organization Authority service, install the LLM credential, then finalize.
4. Restart the Organization Authority service and complete the staging canary.

The OIDC JSON must be readable JSON with exactly `issuer`, `client_id`,
`redirect_uri`, `tenant`, `id_token_algorithms`, and `client_authentication`.
Its redirect URI must equal
`https://<authority-host>/v2/session/oidc/callback`. The owner email must be
canonical lowercase.

### 1. Bootstrap while stopped

Organizations can enable approval DMs separately
(see [Slack setup, in the app](../../deploy/organization-authority/README.md#slack-setup-in-the-app)).

```sh
echo-organization-authority-setup bootstrap \
  --state-dir /absolute/clean-state \
  --organization-name 'Example Organization' \
  --owner-display-name 'Initial Owner' \
  --owner-email owner@example.com \
  --authority-url https://authority.example.com \
  --oidc-config /absolute/private/oidc-config.json
```

`--artifact-revision <revision>` is optional and defaults to `clean-founder-v1`.
The private, non-secret setup plan is
`/absolute/clean-state/onboarding/clean-founder-v1.json`; do not edit or move
it. If the command stops or its response is lost, resume from that plan
without repeating the organization, owner, OIDC, origin, or revision inputs:

```sh
echo-organization-authority-setup resume \
  --state-dir /absolute/clean-state
```

`resume` reads no standard input. A manifest from before this change is
refused: "organization setup manifest predates in-app Slack setup; install
this release's host tooling, then run replace-rehearsal" (the
[deployment runbook](../../deploy/organization-authority/README.md#replace-unreleased-rehearsal-state)
gives the order). If the setup plan is missing, restore that exact plan or
start with a new clean state directory; do not try to recreate it around
existing state. Use this safe status view at any time:

```sh
echo-organization-authority-setup status \
  --state-dir /absolute/clean-state
```

It reports the next step and durable readiness facts, but not credentials,
grants, bearer values, generated internal IDs, or note content.

### 2. Start Person service and sign in

Before finalization, the `echo-organization-authority-serve serve` command exposes the Person surface with an inert
processing worker. The manifest supplies the Authority URL and OIDC
configuration, so they are not repeated here.

```sh
echo-organization-authority-serve serve \
  --state-dir /absolute/clean-state \
  --host 127.0.0.1 \
  --port 39479 \
  --nango-secret-key-file /absolute/private/nango-secret-key \
  --nango-integration slack
```

For `client_secret_basic` or `client_secret_post`, append
`--client-secret-file /absolute/private/oidc-client-secret`. The listener only
accepts `127.0.0.1` or `::1`; put the configured HTTPS Authority origin behind
the deployment proxy or tunnel.

On the initial owner's current-user machine, use the private invitation produced by
bootstrap:

```sh
echo-brain person login \
  --invitation /absolute/clean-state/onboarding/founder-person-invitation.json
```

`person login` opens the OIDC authorization URL and receives the one-use
session at a local loopback handoff. The optional organization Slack installation and
personal Slack link are managed through `person tools`.

The Person session surface also supports refresh and logout. The packaged
client owns those details:

```sh
echo-brain person status
echo-brain person session-refresh
echo-brain person logout
```

### 3. Install the LLM credential and finalize while stopped

Stop the Organization Authority service. The source file must contain exactly its value without trailing whitespace.

```sh
echo-organization-authority-setup credentials-install \
  --state-dir /absolute/clean-state \
  --llm-credential-file /absolute/private/llm-provider-credential

echo-organization-authority-setup finalize --state-dir /absolute/clean-state
```

Finalization requires clean genesis, the initial owner's OIDC binding, and the configured model.
Ordinary deployments admit no meeting source and start with intake idle;
meetings enter only through a person's own sources. On the exact staging origin,
finalization ensures the owner's synthetic personal source with no fixture
notes; only an explicit release-bound canary request supplies content. The
existing four-meeting fixture selector instead queues its fixed synthetic corpus
into that source. Neither staging mode needs a Granola account or credential.

### 4. Restart the Authority service and run the canary

Restart the same `echo-organization-authority-serve serve` command. Optional
`--worker-interval-ms <positive-integer>` changes the worker interval. At
startup, the runtime reconciles the search index once, then each cycle recovers
decided approvals whose record was not appended, polls the personal meeting
sources and freezes one proposal per meeting, publishes the decisions made since
(one V4 record per approval, then the after-record hook), and reconciles the
search index again. Only recovery, approval publication and bounded operator
mutations hold the writer gate. Up to three personal sources run their meeting
pass at once, in lanes that outlive the cycle; a meeting whose extraction fails
is parked and its source moves on, except for one free retry after an unbilled
429 or 5xx (see the [meeting processing architecture](../../docs/architecture/meeting-processing-core-and-adapters.md#held-meetings-lanes-and-the-writer-gate)).

The deployment wrapper's `resume` output is the single source for staging's
actor-scoped host, Slack, and release-matched Person-client actions. A staging
terminal result accepts only the durable synthetic candidate tied to the
running release. Staging still requires an approved record, a search generation
at the current record head, and positive owner list and search reads after that
head and generation. A source-free ordinary deployment completes setup without
meeting qualification; its status reports `not_required` and keeps absent
canary evidence false. Status emits only boolean or enum evidence, never record,
reader, query, or timestamp data.

Setup manifests use V3 and setup status uses V2. Earlier manifests require
fresh setup; pinned Authority baseline SQL remains unchanged. The host release
health reader accepts matched V1 or V2 status envelopes so rollback to an older
accepted image can still be checked; this does not select a legacy connector.

## Person reads and permissions

Both paths require a current bearer-backed Person session. Caller identity is
never accepted from a request body, and the Authority proves the same session,
identity binding, membership tenure, and person state again immediately before
releasing results.

| Path | Client command | Behavior |
| --- | --- | --- |
| Record list | `echo-brain person records --limit 20` | Returns each approved record you can read as Ask cites it, with its approval id and which of your projects it is shared with and filed in, never the signed envelope ([ADR-0020](../../docs/decisions/ADR-0020-minimized-person-layer-1-record-projection.md)). It remains available while the search index catches up. |
| Indexed search | `echo-brain person records --query 'text'` | Searches the current immutable generation and returns its generation/head metadata plus per-item atom, record, and policy identity. It is unavailable until the active generation matches the exact record head. |

The search index is rebuilt at startup and after a coalesced approved-record append; a
query never triggers a build. A wake whose active generation is unchanged and
already validated in this process skips re-reading its files; startup always
validates. If the head advances or a generation build fails,
the existing pointer is not used for the new head. The Person client reports
that search is catching up; wait for the next worker cycle and retry.

The meeting card routes each decision and action to its own destination
([ADR-0046](../../docs/decisions/ADR-0046-private-meetings-and-item-routing.md)):
**Only me** (`restricted-reviewer-person-v2`), which allows only the exact
approving person and that person's current membership tenure to read it; one to
twenty of the reviewer's own active projects
(`project-members-readable-person-v1`), whose current members can read it and
with which it is associated for project Ask; those projects kept for the
reviewer alone ([ADR-0049](../../docs/decisions/ADR-0049-only-me-is-a-lock.md)),
where the route says `private: true`; or **Don't keep**. Destinations
start from the projects suggested at import or watch, which grant nothing.
There is no organization-wide (Team) choice. The publisher groups the kept
items by whether they are private and their exact project set, and writes one
signed record per group, holding only its items and the reasons that support
them. A project record's audience is also its association; an Only me record
carries no project; a private record binds `restricted-reviewer-person-v2`
with no project audience and its projects as association only (record log V6),
so it shows in those projects to its approver alone. Its approval id hashes
`private: true` in, and its receipt entry and record refs say `private`. In
the Slack DM copy that a reviewer who linked Slack also gets,
Approve sends every item to the suggestion (Only me when there is none), and
the first decision wins across surfaces. Each action with an owner proposed by
extraction shows an owner field, pre-filled; only the owners the approver
confirms are recorded. The selected policy and project IDs freeze with each
record; project readers are resolved at read time. No transcript is ever
shared: the card has no transcript choice, and only a meeting's approved
records leave it.

Each approved record also enqueues one impact check (`authority_trigger_runs_v1`),
written in the same transaction as the approval's receipt. The check runs as
the approver. A stored run keeps pointers and ECHO's own judgments only, and
every view re-releases the items through a fresh desk
([ADR-0032](../../docs/decisions/ADR-0032-stored-trigger-runs.md)). A
finished check writes, in the same transaction, one shared open item per
affected item a model found `conflicts` or `needs_updating` (a `confirms` row
and every row of the fallback card no model assessed make none, and neither
this record nor a sibling, the same meeting's record for another destination,
is ever one; the check's research never reads a sibling or the meeting's own
source, its unapproved notes) and one per action the approved
meeting decided (kind `action`, at most 20, the first in the brief that have
text; its line is the action's text and its owner the one the approver
confirmed, matched to the one active member with the same display name,
ignoring case and spacing, else the approver). A meeting action is ECHO's own
data: it is never read live, and is closed by hand. A failed or
timed-out check writes none of these until Try again succeeds. One access
policy answers every see and act question about open items, and each item's
outside words are read live as the viewer
([ADR-0033](../../docs/decisions/ADR-0033-shared-open-items.md)).

`POST /v1/person/runs` (`echo-brain person runs --request <json>`) serves these
operations:

| Operation | What it does |
| --- | --- |
| `list` | The caller's own impact runs, newest first, at most 100. A running run whose lease has lapsed is listed as pending. |
| `start` | Claims a pending run (or one whose lease expired) and runs it as its actor. While the search index has not caught up with the record log (an impact run's decision is not yet searchable), a pending run is held instead: `start` answers `pending` with no claim, attempt or trace, and the next check-in (`next`) or `start` starts it. A person has one live run; a start that must wait answers `busy`, as does any start while four runs are already running in this Authority process. A run that hits `unauthorized` while its actor's membership is still active (for example, after a token rotation) goes back to pending without counting an attempt; once the membership is revoked it fails as `no_access`. |
| `next` | The desktop's check-in, sent after each change check and on Try again: starts the caller's oldest queued impact run (pending, or running with a lapsed lease) as `start` would, with this request's token. It answers `idle` when none is queued, `pending` while the search index lags (no claim), `busy` while another of the caller's runs is running or the process runs four, else `running`. |
| `retry` | Puts the caller's failed impact run back to pending; the desktop then checks in, so the Authority starts it. |
| `view` | A finished impact run's card, for its approver and anyone who can read its decision, rebuilt with the viewer's access. |
| `home` | What waits on the caller: Send rows, the open items to update, and the counts under Home. With `read: "rows"`, the same answer with no live read (every item `not_read`). Its items (at most 20) come newest first by handoff time (the latest of when it was sent, its owner set, or its state set by a reopen). Desktop notifications come from the change check (ADR-0036) and a rows-only read of `items` `involved`, independent of this limit. |
| `items` | The items the caller can see (unsent, open and closed) for `mine`, `involved` (`mine` plus the items the caller last handed on, `owner_set_by`), a run, a record or a project, oldest first, 50 a page (`mine` and `involved` read every row the caller is in, a page at a time, before the policy pass; a run, record or project at most 5000 rows), with a summary of the whole scope (counts by state, and, for each decision the caller can read, up to 100 and most recent first, its unsent and open counts) and each decision's stage. A check whose lease has lapsed is a pending stage, as in `list`. `states` (a non-empty subset of `unsent`, `open`, `done` and `not_relevant`) pages over the items in those states only, its cursor included, while the summary and stages still cover the whole scope. `changed_since` (`mine` and `involved` only, never with `counts`) does the same for the items whose latest send, handoff or state change is at or after that time, so the desktop finds what was sent and closed between two checks without paging through every closed item (the Authority still reads the whole scope to count it). `read` says how much to read: `rows` answers the same page, cursor, summary and stages with no live read and no desk bound, every item `not_read`; `counts` (never beside a cursor or `states`) answers the summary and stages alone. The desktop reads a list's current work (`unsent`, `open`) before its closed items, so current work is never behind a More; it shows each page from a rows read at once and reads live only the rows it shows, and after a change to one item reads that item as rows and the counts again. |
| `item` | One open item, rebuilt for the caller; with `read: "rows"`, with no live read. |
| `send` | The approver sends any of a run's unsent items to their owners, once per command id: a ticked item opens for its owner, an unticked one is dismissed (not relevant), and an unsent item the request does not list stays unsent. A listed item that is no longer unsent makes the whole send a conflict, as does a command id already sent that now lists other items; a retry listing the same items answers what it did. |
| `set_state` | The approver or the owner sets a sent item to open, done or not relevant. |
| `assign` | Changes an item's owner to another active member, stored at once with who set it and when. Before Send only the approver may, while they can send it (`picked`); once sent, the approver, the owner or a lead of one of the decision's active projects (`reassigned`). Its current owner again writes nothing, except the approver taking on an item ECHO gave them for want of a match, which is stored as chosen. A pick at `send` does the same. |

`GET /v1/person/changes` (`echo-brain person changes`) is the change check
([ADR-0036](../../docs/decisions/ADR-0036-person-change-check.md)): one
fingerprint each for the caller's `projects`, `follow_ups` (what `items`
`involved` lists) and `reviews` (the meetings waiting for their review, and
the state of each of their own impact runs as `list` shows it), built under
the same policy as those reads, plus `check_again_after_seconds`: 15 while
one of the caller's runs is pending or running or one of their reviews is
publishing, else 60. It reads in one Authority read transaction with no live
tool read and no audit row, and it never starts a run (`next` does). Reviews
that cannot be read just now count as none, and the other areas still answer.

`GET /v1/person/project-activity` (`echo-brain person project-activity`) is
project activity ([Ask timeline v1](../../docs/product/2026-10-25-ask-timeline-v1.md)
C2): for each active project the caller is a member of, at most 500, the
newest time a note or document was filed into it, a meeting was approved into
it, or one of its follow-ups was sent, handed on or set, each by someone else
and readable by the caller under the project page's own policy, else null. It
reads like the change check: one Authority read transaction, no live tool read
and no audit row.

Sweeps, which re-checked open items, were retired on 2026-11-08
([ADR-0033](../../docs/decisions/ADR-0033-shared-open-items.md), amended):
`sweep` is refused as an invalid request before any method, and a sweep row or
an item's last check left in the database is never listed, started, read or
shown.

A later source-folder move does not reinterpret a frozen proposal or an approved
record.
Revoking a membership denies both list and search for that tenure. A newly
invited employee gets a new membership tenure and may read only content allowed
to that membership. The owner sees the current roster with
`echo-brain person employee list`; invite, list, reissue, and revoke commands
are documented with the
[employee handoff](../../deploy/release/README.md#employee-machine-requirements-and-handoff).

## State and baselines

Clean V1 is a new lineage, not an upgrade mechanism. Reset creates the state
directory atomically and records a lineage root plus role-specific manifests.
Startup verifies the root and every persisted database identity, schema
version, and baseline digest before opening the Authority runtime.

Current state uses six byte-pinned baselines, one per role: Authority V19,
control-plane V4, record-log V6, retrieval facts V3, retrieval lexical V2 and
retrieval content V2. The V2 root binds exactly these six roles. Per-database manifests remain V1; schema versions and digests identify
each role's current baseline. Each baseline applies only to a completely empty
database. Old roots, retired databases, and mismatched schemas refuse before
writable opening. Authority V16 removed the unused manual meeting-intake
table and its triggers. Authority V17 lets an open item come from a chat answer
(ADR-0053): `authority_impact_items_v1` makes `run_id` and `record_sha256`
nullable together, adds an optional `due_on` calendar day, and lets the
creator of such a row change its one line and due date until it is closed. A
row from an impact run keeps its V16 rules, and may carry a meeting action's
day as its `due_on`, fixed from its insert. Authority V18 holds no size of
its own on an open item's line, a note's text or a decision's owners
(ADR-0055): the request that carries them is their bound. V19 adds immutable
document versions and review receipts for the
[private document pilot](../../docs/decisions/ADR-0060-private-document-reviews.md).
V18 and earlier state cannot be upgraded in place. For an approved rehearsal, use the
[authorized fresh-state setup](../../deploy/organization-authority/README.md#replace-unreleased-rehearsal-state)
under the operator playbook.

A proposal is frozen once, when it is staged, and one row in
`authority_approval_decisions_v1` records the first decision. A card that cannot
fit Slack's limits is marked unrepresentable in
`authority_approval_presentations_v1` and not retried; the desktop still shows
the proposal. A temporarily missing reviewer identity leaves the proposal queued
for reconciliation.

The checkout carries only each role's current baseline. Earlier baselines and
their offline converters remain in Git history.

Routine releases use baseline-preserving image replacements through the
[release procedure](../../deploy/release/README.md); that updater refuses
schema changes and never migrates state.

## Verification

Run the focused Authority test suite after a code change:

```sh
npm run test:authority
```

Run the repository documentation check after editing this runbook:

```sh
npm run check:docs
```
