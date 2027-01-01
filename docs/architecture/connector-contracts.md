# Shared connector contracts

These contracts give connectors a common definition of personal read access
and an audited boundary for live evidence. Provider protocols and transport
remain in their provider workspaces. The contracts are additive: existing Person
tools, Ask responses, source admission and Slack onboarding continue through
their current interfaces.

Connectors read tools live. The text of a ticket or a page stays in the memory
of the request that read it and is not admitted to Layer 1. The one exception
is the diagnostic path that [Live evidence](#live-evidence) names. Only Person
uploads and a person's own meetings are admitted as sources.

## Adding a source

Start here to connect a new tool. Add one only when there is clear demand.

Register its organization switch in
[`integration-selection.ts`](../../services/organization-authority/src/composition/integration-selection.ts).
Apply the [startup policy](../../services/organization-authority/README.md#select-integrations-for-the-organization)
before opening the provider, including any background work. Give item and
container descriptors the same `tool_id`. Check that disabling it removes
its routes and live sources and that re-enabling it preserves connections.

**Check the fit first.** A new source is mostly a provider adapter when both
hold:

- Its content is tickets, pages or meetings. Live sources register as
  `ticket`, `page` or `tool_container` (a tool's projects or spaces), and the
  registry refuses any other kind. A meeting tool implements
  `PersonMeetingProviderV1` instead.
- Each person signs in with their own account, so ECHO reads only what that
  person can already see. Service accounts are excluded
  ([ADR-0026](../decisions/ADR-0026-jira-person-live-evidence-nango.md)).

Anything else, such as chat messages, CRM records or an internal database
without per-person sign-in, needs a new citation kind, answer version and
desktop rendering, or ECHO-side permissions for the source. Write an ADR first.

**Build it.** Follow the closest existing provider: Jira for tickets,
Confluence for pages, Granola for meetings.

1. The provider: `providers/<tool>/` for the reader and connection, and
   `providers/<tool>/client` for the Person CLI fragment.
2. The Authority wiring in `services/organization-authority/src/composition/`:
   a `<tool>-person-live-runtime-v1.ts`, an entry in
   `person-live-connector-registry-v1.ts` (what the source holds, and its
   capabilities) for a live source, and its configuration in the composition
   root and service CLI.
3. The lists: the Person client's tools in
   `src/product/person-client/composition.ts`, the root workspaces, and the
   Authority `Dockerfile`. `npm run check:architecture-boundaries` fails until
   the new workspaces are listed.
4. The desktop, only when projects map to the tool's containers (project
   settings) or the tool adds a container kind.

Once registered and connected, a live source reaches Ask, impact checks and
open items with no change to the research loop.

**Before release.**

- An accepted ADR for the new release path
  ([INV-PERMISSIONS-015](../invariants/INV-PERMISSIONS-015-layer-3-person-release-boundary.md)).
- A test for each provider case below. Write down why, if a case does not
  apply. A fake proves only what you told it to answer, so also run the happy
  path, and any value the adapter rewrites, against the real provider.
- A few [research-loop eval](../../tools/evals/research-loop/README.md) cases
  showing research picks the new source when it should.

| Provider case | Required result |
| --- | --- |
| The happy path against the real provider | The exact object that was asked for |
| A wrong HTTP method or parameter encoding | The call fails, and nothing counts as evidence |
| A success reply whose object is missing or malformed | A bounded error, never success |
| A redirect or an oversized reply | Refused. Credentials travel only in headers |
| A timeout, a rate limit or an outage | A classified error. A retry never widens a read or repeats a write |
| An identity field that is missing, malformed or mismatched | The call fails and names the failed check, without content |
| Two identity endpoints that disagree | The connection does not become active |
| A wrong tenant, app, bot or user, a revoked credential, or a missing scope | The call fails before any action that matters |
| A write whose acknowledgement differs from the stored object | Keep the reference, read the stored object, and do not post again |
| A write whose reply is lost before its reference is known | Reconcile with the provider, or report the outcome as unknown. Never retry blindly |
| A crash after the reference is stored and before it is verified | A restart reads the same object and finishes once |
| Two writers with one idempotency key | One stored winner. The other reads it back |

The last four cases apply only to an adapter that writes.

The rules a provider follows are
[INV-ADAPTERS-005](../invariants/INV-ADAPTERS-005-provider-semantics-at-boundary.md)
and
[FP-ADAPTERS-005](../failure-patterns/FP-ADAPTERS-005-first-provider-becomes-architecture.md).

## Shared connection commands

The Person CLI dispatches `person tools <verb> --tool <id>` through
`PersonToolProviderV1`. Each provider owns its options, public wire schemas and
client fragment, with only the authenticated `PersonToolHostV1` transport supplied
by the product. Slack, Jira and Confluence use this seam through client-only
workspaces that keep their server dependencies out of the installed Person
client; the Person client composes the Granola meeting tool and the staging
owner's synthetic meeting tool (`person tools meetings --tool synthetic`)
itself. The synthetic meeting provider remains internal to release
qualification and does not appear in the public tools catalog.

Provider-owned HTTP applications mount through the Authority's generic
`person_tool_connections` collection. Route collision checks and body/response
bounds remain host-owned; provider authentication, attempt state and grant
verification remain adapter-owned. Client disconnect propagates an abort signal.
Jira's POST status reconciles browser consent and may commit the grant. This
connection step does not pull context or authorize retention.
[ADR-0026](../decisions/ADR-0026-jira-person-live-evidence-nango.md) is
accepted; runtime selection stays explicit and live qualification is still
open.

## Personal access

[`PersonConnectorAccessV1`](../../packages/organization-api/src/person-connector-access-v1.ts)
separates identity linking from read authorization. A linked Slack identity used
for approval delivery can have `read_status: not_connected`. A provider may
establish both through one OAuth flow after verifying that its authorized
subject and tenant match the ECHO person's identity link.

| Field | Meaning |
| --- | --- |
| `tool_id` | Stable connector identity, independent of its display name |
| `identity_status` | Whether this external account is linked to the ECHO person |
| `external_scope_id` and `external_subject_id` | Provider-verified coordinates of the linked account; the scope can be null for accounts without a tenant |
| `read_status` | Whether a separate read grant is usable, missing, revoked, unavailable, or needs reauthorization |
| `read_capabilities` | ECHO permissions: `live_evidence`, `source_export`, or both |

Only a connected read grant exposes capabilities. Revoked or unlinked identities
expose no subject or tenant. A read reconnect may preserve the identity link;
revoking the identity invalidates reads through that identity too. OAuth scope
names and Nango connection references belong in provider state, rather than
this status projection. The validator owns immutable copies and rejects
unknown fields, duplicate capabilities and inconsistent state.

Only the schema and validator exist: no endpoint exposes this status, and the
Person tools responses report identity link status, not read status. Slack's
owner-only organization setup state remains independent of this personal read
state. Slack's provider-owned display name is `Slack (approval notifications)`:
its link supports approval delivery, not a searchable knowledge source. Listing
tools reads saved connection state; it does not probe provider availability or
refresh consent.

## Live evidence

[`PersonLiveEvidenceReaderV1`](../../packages/organization-authority-kernel/src/shared/person-live-evidence-v1.ts)
defines `search`, `open`, `list` and `revalidate` for one authenticated person.
Provider composition constructs the reader from trusted ECHO state before
building a desk. Its binding fixes the organization, principal, membership,
tool, external tenant/subject and immutable read-grant digest. Methods cannot
select another actor or connection and never accept or return credentials.

The provider returns normalized items with citations, bounded text, labels and
optional inventory metadata. It validates its own API payload, tenant URL and
item coordinates. The shared boundary checks the citation's tenant/tool,
verifies the digest of released text and owns all handles visible to the desk.
A tool container's citation commits to no text
([ADR-0042](../decisions/ADR-0042-research-tool-contract.md)), so the
boundary checks that digest for every other citation, and the audit commits a
container's released value instead.
Ticket tools use
[`PersonTicketCitationV1`](../../packages/organization-api/src/person-ticket-citation-v1.ts),
whose coordinates include the tool, tenant and ticket identity. Ask cites
tickets through the evidence citations of `PersonAnswerCitationV8`, in
`PersonAnswerResponseV8`.

[`createAuditedPersonLiveEvidenceSourceV1`](../../packages/organization-authority-kernel/src/shared/audited-person-live-evidence-v1.ts)
implements the common release boundary:

1. Require a connected personal `live_evidence` grant and a reader with exactly
   the same binding. An identity link or organization bot installation alone
   cannot satisfy this precondition.
2. Check current ECHO membership, identity and grant before each read, after the
   read, and after the audit commits. Grant replacement or revocation stops the
   operation. An authorization implementation must check authoritative state;
   the status projection is not proof of permission.
3. Validate and copy the page before asynchronous auditing. A page holds no more
   items than the request asked for, and a label is at most 1 KiB. The boundary
   sets no page size and no text limit: each reader cuts a page to its
   provider's own maximum.
4. Commit an audit containing the binding, operation and citations/digests.
   It contains no query, text, label, attributes, provider handle or cursor.
   Empty and metadata-only pages also receive a receipt. Audit failure prevents
   release. Revocation after audit may leave a receipt for an unreleased read.
5. Keep evidence and provider handles only in request memory. Opening requires
   an item id issued in that request. List continuations are request-owned and
   bound to the original container and dates; provider cursors remain internal.
6. Before every later model call and the final response, the composing desk
   calls `revalidate`. Every call checks current ECHO authorization and the
   provider's connection. Before the final response it also checks the
   visibility of every released citation, including inventory metadata and
   earlier ticket revisions; before a model call it checks only the citations
   released since the previous successful check
   ([ADR-0038](../decisions/ADR-0038-incremental-access-check-before-model-calls.md)).
   A valid token alone is insufficient.

Provider errors become bounded messages without raw bodies or exception
causes. Abort signals reach provider reads and prevent release after
cancellation. Provider implementations must also avoid logging evidence or
credentials, and the Ask composition must keep model content capture off when
live evidence can enter a prompt. The boundary's `team` display visibility
does not authorize release to another person.

One selected diagnostic path is the explicit exception to that capture rule:

- **Staging LangSmith tracing.** An operator-selected, staging-only exporter
  sends each selected research run's model prompts and outputs and its tool
  arguments and results, including live Jira and Confluence text and generated
  JQL, to an external LangSmith project. It also sends each meeting
  extraction's prompt and reply: the meeting's title, date, participant names
  or email addresses, transcript turns, notes and the tool's AI summary, from a
  staging member's private meetings
  ([ADR-0046](../decisions/ADR-0046-private-meetings-and-item-routing.md)),
  before anyone reviews them. Nothing revalidates or erases what it has sent.
  The Authority refuses to start with a tracing selection on any other origin,
  and the onboarding wrapper refuses non-staging Authorities (see
  [LangSmith staging tracing](../../deploy/organization-authority/README.md#langsmith-staging-tracing)).

A person's one-use capture of their own Ask or run was the other path until it
was retired on 2026-11-09.

Ask progress is not a capture path. A streamed Ask
([ADR-0039](../decisions/ADR-0039-ask-progress-names-after-the-access-check.md)) may name a live ticket, page or message, or on
`/v7` a Jira project or Confluence space, while it runs, but only after the access check before the model call that reads
it, and only by the citation projection its answer citation would carry:
coordinates, kind, label, visibility and checked link. It never sends the
item's body, a generated Jira query or the model's search terms, and it names
a live tool only by its tool id.

## Source capabilities and containers

[ADR-0042](../decisions/ADR-0042-research-tool-contract.md) makes what a
connector's source can do data. Each registration in
`services/organization-authority/src/composition/person-live-connector-registry-v1.ts`
declares `capabilities` beside its descriptor: the filters it takes, its date
fields with what each means, `any_date`, and the link names its items carry.
Descriptions say only what a source holds. Ask shows research the
capabilities and refuses, before the reader, a filter value or date field a
source does not declare. The registry's test holds the Jira and Confluence
readers to the dates their sources declare.

- **Any date.** The boundary passes every date field and `any` in shape; the
  reader applies the one asked for or refuses it. Jira issues declare
  `created`, `updated` and `due`, and Confluence pages `created` and
  `updated`, each with `any_date`. On `any`, Jira sends one JQL OR of the
  window on its three dates (a site-wide read keeps a created restriction
  beside it) and never stops paging early; Confluence sends one CQL OR on
  `created` and `lastmodified`. Neither declares filters or links yet.
- **Tool containers.** A connector may register a source of kind
  `tool_container` for its containers. `jira_projects` and
  `confluence_spaces` register at minimum response version 8, so only the V8
  answer binds and cites them. They declare no filters, dates or links, and
  refuse a date window. A tool's items and containers share one runtime
  (`personToolLiveConnectorsV1` in the registry). Each person connection's
  `containerSource` binds behind the same fences as its item source and
  through the same audited boundary, pinned in a project scope to the mapped
  containers; an unmapped project reads none. The shared reader
  (`providers/shared/src/person-tool-container-reader-v1.ts`) keeps handles
  and cursors in the request, labels a container by its name with its key and
  tool as attributes, cites it with its permalink, and rechecks every distinct
  release. A row that fails validation is left out and counted, and the result
  carries a notice that some could not be shown; a credential rejection fails
  the read, and only "not found" leaves a container out.
- **Project names.** A container names the mapped ECHO projects the asker
  can see, from the optional `project_names` its connector opens with, read
  locally with no provider call; each connection pins and fences them
  (`containerProjects` in `providers/shared/src/person-project-mapping-v1.ts`).

## Meeting exports

Meeting ingestion continues to use
[`SourceAdapterV1`](../../packages/organization-processing/src/core/ports/source.ts)
and the per-person
[`PersonMeetingProviderV1`](../../services/organization-authority/src/composition/person-meeting-runtime-v1.ts)
admission path. The shared access projection can represent `source_export`
without granting live evidence reads. The provider implements the person's
export-equivalent API access, revision identity and cursor behavior; ECHO
continues to bind custody, audience, immutable revisions and approval policy.
An export grant does not automatically authorize retention or sharing.

The ordinary runtime no longer selects an organization Granola export bridge
or requires its credentials. Generic source admission and the approval core
remain, as does the staging-only synthetic personal meeting source. Meetings
enter only through a person's own sources; no organization meeting source
exists. Personal Granola OAuth is specified by the
[Personal Granola sprint](../product/2026-10-05-personal-granola-sprint-v1.md)
and [ADR-0030](../decisions/ADR-0030-personal-meeting-custody-and-review.md);
private intake and watches by
[ADR-0046](../decisions/ADR-0046-private-meetings-and-item-routing.md).
The shared personal connection lifecycle, bounded JSON/MCP transport, Authority
source processing, native review and original-context readers own the workflow.
Granola supplies verified account/workspace, folder enumeration, a paged
`list_meetings` window and meeting normalization. A watch is off, the person's
own meetings or one folder, over the last 30 days; a project named with it is
only a suggestion. Imported notes are labeled unapproved and readable by their
importer alone; no transcript is exposed through Person reads. Granola and the
internal staging synthetic source are the implemented meeting intake providers.
`POST /v1/person/reviews` takes `schema_version: 1`
and `reviews`, `review_open` or `review` operations without a `tool_id`; the
Person CLI exposes it as `person reviews --request <JSON>`. Reading and deciding
an existing review requires no connected meeting tool. The meeting route
(`POST /v1/person/meetings`) takes no review operation.

Granola network cost is explicit. A watch pass lists its window (one call per
200 meetings, however many the window holds) and reads in detail only a meeting that is new or
whose `updated_at` changed and has settled for 10 minutes: one notes call and
one transcript call per 80,000 characters. Watch setup reads the same window to
check that it lists completely.

## Ownership and Nango

| Work | Owner |
| --- | --- |
| OAuth transport, token storage/refresh and reconnect mechanics selected for a connector | Nango, through the provider's implementation |
| External subject/tenant verification, required OAuth scopes, API parsing, URLs and item permission checks | Provider workspace |
| Person membership, identity linkage, grant commitments and revocation | ECHO authoritative state and provider state through explicit ports |
| Audit before release, common item checks and request-owned handles | Shared live evidence boundary |
| Meeting custody/audience/admission and final approval | Existing ECHO source and approval contracts |
| Organization API versions, desk source registration and Authority composition | Shared integration work |

These contracts require no Nango SDK or Proxy. A provider may fetch a token
from Nango and call its API directly. Nango Functions, syncs and webhook
forwarding are separate implementation choices; they cannot replace ECHO's
authorization, admission or audit checks.

### Reusing the personal connection lifecycle

For Granola, Jira and Confluence, Nango owns browser consent, credential storage
and refresh. ECHO stores only the connection reference and the person,
membership, account and consent attempt that may use it. `providers/shared`
(`@echo-brain/provider-runtime`) implements that lifecycle, the revocation
checks, the connection HTTP routes and the bounded authenticated JSON requests.
What an ECHO project reads from a tool is one setting for all three: a revision
and the tool's containers (a Jira project, Confluence spaces, Granola folders).
`providers/shared` stores it, checks the project grant and serves its routes at
`/v1/person/tools/<tool>/project/`. The client contracts, the consent commands and
the `project` command are in `packages/organization-api`.

A new personal OAuth2 connector supplies:

- its Nango provider ID and scopes, and the destinations its credential may reach;
- account verification. Jira and Confluence share one Atlassian verifier, and any
  other provider passes its own through the same `verify` option;
- its live reader and payload parsing;
- if a project can read it, the form of its container ids, a check that the lead's
  own connection can see each one, and a page of choices unless a lead types a key; and
- a fixed local storage namespace, its id, which names its routes, and its label.

The lifecycle checks the connection's tags in Nango before it uses a credential.
A reader reuses that credential within its own request only, for at most five
minutes and never in the last minute before expiry. A credential that the
provider rejects is dropped (`person-connection-lifecycle-v1.ts`).

A connector does not copy the consent state machine or refresh tokens. Shared code cannot
import a concrete provider, and concrete providers cannot import each other. The
architecture checks enforce both. Each provider keeps its own grants, settings
and evidence.

## Current integration

Connectors implement the reader, authorization and audit ports and run fixture
conformance tests independently. Meeting work uses the existing admission ports.
The provider-neutral tests exercise the common release boundary with both Slack
and ticket fixtures; they do not call either service.

Ticket and page evidence reach Ask through Evidence Desk V2 and
`PersonAnswerResponseV8` at `POST /v7/person/ask`, which also reads ECHO's
follow-ups (ADR-0040) and the asker's workspace and their tools' Jira projects
and Confluence spaces (ADR-0042), with the durable live-read audit. The Ask
routes before it, which carried tickets from `/v4` and pages from `/v5`, are
retired (ADR-0047). The Authority mounts the route whenever an answer model is bound; ticket or page evidence
appears only when the matching Jira or Confluence live runtime is selected.
[ADR-0026](../decisions/ADR-0026-jira-person-live-evidence-nango.md) and
[ADR-0034](../decisions/ADR-0034-confluence-person-live-page-evidence.md) are
accepted; the CLI requires explicit Jira or Confluence configuration. The
[service guide](../../services/organization-authority/README.md#staging-connector-rehearsal)
owns the staging selection: each Person reads under their own grant, without
tool capture. The live readers are Jira (tickets and projects), Confluence (pages
and spaces) and Granola (meetings). Ask reads no Slack, and read status is not
exposed to clients.

The dispatcher must preserve the [Ask scope rules](ask-and-research.md#route-and-contract):
an unmapped project excludes live external reads. Provider selection and
bindings are server-owned. Project/channel mappings and any provider-specific
retention rules require their own implementation decisions rather than being
inferred from this generic interface.
