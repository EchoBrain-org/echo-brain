# Meeting processing core and adapter architecture

**Status:** Current

ECHO has a provider-neutral processing core surrounded by replaceable server
adapters. Vendors may shape transport and mapping, but never canonical records
or processing rules.

## Dependency direction

```text
provider API -> server adapter -> processing contracts <- processing cycle
                                           ^                 |
                                           |                 v
                                  Authority composition -> durable server state
```

- `packages/organization-processing/src/core/` imports no adapters,
  vendor SDKs, Authority composition, or persistence implementation.
  In the same package, `src/llm/` imports only `core/`, and the cycle in
  `src/admitted-meeting-processing/` reads only the LLM processor's
  failure-stage helpers, never the hosted transport.
- `providers/<provider>/src/` implements typed core ports and owns provider transport.
- `providers/shared/` is the registered `@echo-brain/provider-runtime` adapter
  library. Concrete providers may depend on it; it cannot depend on concrete
  providers or Authority composition, and provider-neutral core packages cannot
  import it. Shared Atlassian helpers remain at this adapter boundary.
- `packages/organization-processing/src/admitted-meeting-processing/sqlite-authority-meeting-processing-state-v1.ts`
  owns production processing state in SQLite.
- `packages/organization-processing/src/admitted-meeting-processing/` owns the serialized bounded server cycle.
- Authority composition selects concrete adapters, credentials, organization
  policy, and stores. An active external-capability provider is selected only
  in the modules that
  [INV-ADAPTERS-005](../invariants/INV-ADAPTERS-005-provider-semantics-at-boundary.md)
  allows.

`npm run check:architecture-boundaries` enforces these rules for every owned
source file, not only today's entry-point closure. Processing tests live in `packages/organization-processing/test/`; provider tests
live in their provider workspaces; cross-workspace source and artifact checks live under
`tests/architecture/`.

## Shared source admission

Context sources share the versioned `SourceAdapterV1` and
`SourceAdmissionStoreV1` ports. Person uploads and meeting sources admit through
`pullAndAdmitSourceBatchV1()` before their domain-specific processing. Tool Ask
uses the separate request-only live-read path described below.

```text
Person HTTP upload -> durable Authority inbox -> PersonSourceAdapterV1 --+
                                                                       |
meeting provider -> MeetingSourceAdapter -> MeetingSourceBridgeV1 ------+
                                                                       |
                         SourceAdapterV1<TContent>.pull() <--------------+
                                      |
                         pullAndAdmitSourceBatchV1()
                                      |
                         SourceAdmissionStoreV1
                           /                    \
            document extraction/index       meeting decision workflow
```

The organization Granola staging capture route is retired. Personal connector
checks verify live reads without retaining their payloads.
The dormant context capture contracts and intake were removed on 2026-10-19;
tool Ask reads live. See
[connector contracts](connector-contracts.md) for that separate contract.

Person submission pushes into an edge inbox; core ingestion pulls from the
server-owned inbox. The source adapter does not need a contributor's computer
after acceptance. PDF, Word and text decoding are format handlers behind one
Person source capability, not separate identities or permission tunnels.

`SourceItemV1` identifies an item by adapter/instance/external identity and a
stable source ID. `SourceRevisionV1` pins captured content and artifact digests;
`SourceEnvelopeV1<TContent>` carries typed content or an artifact descriptor.
`SourceAdmissionScopeV1` binds organization, custody, access-policy reference
and analysis policy from trusted Authority state, outside the adapter payload.
The core validates the whole bounded batch and canonical hashes before durable
admission. Changed bytes cannot overwrite a retained revision. A duplicate
admission remains eligible for downstream job recovery.

Authority stores these records in `authority_sources_v1`,
`authority_source_revisions_v1`, `authority_source_contents_v1` and
`authority_source_representations_v1`. Stable identity excludes adapter version;
captured provenance retains it. New representations name their input revision
and processor version. These internal records provide no direct read grant.
Domain read ports still enforce current membership/audience and final release
fences; a source association cannot widen access.

The meeting bridge removes volatile `provenance.observed_at` from captured
typed content and records it as `revision.captured_at`, restoring it before
existing processors run. Repeated observation therefore keeps the content
digest stable. The production cycle uses shared admission before extraction.
`assertCurrentSourceAdmission()` checks its current owner membership and source
identity inside the custody transaction, closing revocation during provider
pull. Existing candidate, approval and cursor fences remain in place.

## Meeting decision flow

```text
meeting source
  -> canonical meeting revision
  -> decision processor
  -> canonical signals and evidence
  -> exact approval snapshot
  -> exact human approve or reject resolution
  -> canonical organization record and policy facts
```

The server owns source cursors, processing state, pending approvals, and
organization-record submission. The Person client owns none of
that state. Its provider client fragments use only authenticated Authority ports;
server adapters remain outside its dependency closure.

## How extraction reads a meeting

`buildMeetingEvidenceV1`
([`meeting-evidence-units-v1.ts`](../../packages/organization-processing/src/core/processing/meeting-evidence-units-v1.ts))
splits a meeting into numbered units and never branches on the source. A unit
is a transcript turn, or one line of notes or of a tool's AI summary, and
holds at most 600 characters. Its ID starts with `T`, `N` or `S` for those
three kinds. A meeting with no units makes no model call.

The model sees each unit on one line. Line breaks and runs of spaces inside a
unit are shown as single spaces, so text in a meeting cannot pass for another
unit. The stored quote is still the exact text of the block. The model is told
to cite transcript and notes units first, and a unit of a tool's AI summary only
when nothing else supports the item.

The model cites unit IDs and copies no quotes. The processor
([`llm-decision-processor.ts`](../../packages/organization-processing/src/llm/llm-decision-processor.ts))
turns each cited ID into the exact text of its block, so every stored quote is
the meeting's own words. It checks each item on its own:

- It drops a unit ID that is not in the meeting. An item with no known unit,
  or with the wrong fields, is set aside.
- The ID of a unit that was split (`T12`) cites all of its parts (`T12.1`,
  `T12.2`).
- A decision marked decided that cites only questions becomes proposed.
- It clears a due date that it cannot read or that falls before the meeting.
- It keeps the first of two items that repeat each other.
- It drops a rationale's link to a decision that was not kept, and keeps the
  rationale.

The whole reply fails when it is not valid JSON, when its top level has the
wrong shape, or when it had items and every one was set aside. The cycle then
holds the meeting.

## Held meetings, lanes and the writer gate

**Held meetings.** The attempt ledger reserves one paid extraction per review
input before the provider call. When an extraction fails (grounding or schema
rejection, unusable output, a provider error other than the free retry below,
an interrupted attempt, or a paid result that was not saved), the cycle parks
the meeting in `authority_live_source_held_extractions_v1` with an allowlisted
failure stage (IDs and the stage only, never meeting text) and advances the
cursor past it, so the source's later meetings continue. A parked import is
consumed like a staged one: its suggested projects become suggestions, which
only pre-tick its destinations; nobody but the importer reads its notes. Cancelling an import
deletes its held row. A run cut off by shutdown is not parked by that run; the
next poll parks it as `cancelled`. The owner's meetings status reads "Meeting
`<id>` is held after extraction attempt `<n>` failed at `<stage>`…", and the
operator extraction CLI's status marks the held key with its stage.

**Retry.** Only an operator `retry-extraction` grant for the exact attempt key
retries a held meeting, one paid attempt per grant. The source's next poll
re-runs only that meeting from retained custody: no provider pull and no cursor
move. Success stages it and drops the held row; another failure holds it at the
new attempt and stage.

**Free retry.** The processor adapter declares which refusals its provider
does not bill, by marking the `AdapterError` `unbilled`. Only a 429, a 503, a 529
or a request that was never delivered counts (`unbilled-refusal-v1.ts`). Any
other 5xx may have been billed. A first attempt refused that
way, before any model output, is not parked: the cycle records the failed
attempt, grants that exact key one retry through the ledger's existing
`authorizeRetry`, and leaves the meeting at the head of its queue
(`retry_scheduled`). The source waits 60 s, then its next poll
re-runs the meeting and the reservation consumes the grant. A failure on a
later attempt, any failure after model output, a timeout and a shutdown cancel
all park as above, so a meeting gets at most one automatic retry. While it
waits there is no held row, so the owner's status names no operator step.

**Known gap: out of credit.** OpenRouter's out-of-credit refusal (402) is not
marked `unbilled`, so it gets no free retry. While credit is out, the cycle
parks every meeting it reaches, and each one needs an operator
`retry-extraction` grant. The missing piece is a provider-unavailable rule that
spends no attempts.

**Imports during an extraction.** Another import that lands, or an unrelated
import cancelled, while a meeting is being extracted does not discard the paid
result. Staging and parking accept a queue changed only by other imports,
and the cursor advance rebases onto the current queue at the intake boundary
(the person intake's `rebase`), keeping those changes. A cancel of the
meeting's own import, or a watch or baseline change, still refuses.

**Writer gate.** The worker's single-file gate covers only recovery and
approval publication: record-log appends and their after-record hooks. An
approval therefore never waits
behind a source poll, an extraction call or a Slack post. Personal meeting
intake, Slack card presentation and the staging canary run outside it.
Durable fences keep that safe:

- the attempt reservation is also a 660 s in-flight lease: a younger pending
  attempt is left `in_flight` (no park, no cursor move), an older one parks as
  `interrupted`;
- the cursor compare-and-swap, with the rebase above;
- compare-and-swap on each presenter row, with one presenter turn at a time.

One approval row that cannot publish does not block startup, intake or the
other rows; it shows as a failed record append and is retried on later passes.
Failed cycles and publication wakes still request search and card
presentation.

**Meeting lanes.** Up to three personal sources (`MEETING_LANES`) run a meeting
pass at once, each source single-file; the staging canary's targeted pass can
briefly make a fourth. Lanes outlive the cycle that started them, top up as
each one settles and wake card presentation as they settle; drain waits for
them. A source whose queued head is still in flight elsewhere (another
process, or a crashed attempt's unexpired lease) waits 60 s before its next
pull; a watching source with no queued import waits its 5-minute idle poll
instead.

**Breaker.** An extraction that ends held or retried at `rate_limited`,
`temporarily_unavailable` or `timeout` starts no new lane for any source for
60 s. Running lanes finish, and the staging canary's targeted pass still runs.

**Shutdown.** On close no new lane or cycle starts, and running lanes get up to
20 s to finish before the worker's signal cancels them, inside the 30 s that
the `retry-extraction` wrapper's stop allows (compose allows 45 s). A deploy
or a grant, whose wrapper stops the Authority, therefore still cancels an
extraction that runs past the grace, and that meeting then needs its own
grant: check `extraction-attempts` for `pending` attempts before granting.

**Model calls.** One process-wide limiter admits the Authority's OpenRouter
generation calls: at most six at once, at most four of them background
(extraction and impact research). Interactive Ask is
served first and may use every slot. A 429, a 5xx, a temporary failure or a
timeout pauses background admission once per episode, 5 s doubling to 60 s
until a call succeeds; the limiter never retries. Time spent queued does not
count against a call's own timeout.

The 660 s lease (`EXTRACTION_IN_FLIGHT_MS`) is longer than one 600 s silence
period, which each piece of the reply restarts. An extraction that waits long for
the limiter, or streams for long, can outlive the lease. When two processes
overlap, the second can then park a live extraction as `interrupted`.
That never spends twice, but the late result may not stage, and the meeting
then waits for an operator retry.

## Typed capabilities

- A **source** pulls versioned context through `SourceAdapterV1<TContent>`;
  trusted composition separately binds custody and analysis policy. The
  **meeting source** capability remains behind its compatibility bridge and
  supplies canonical meetings plus an opaque cursor. Person sources use durable
  inbox leases instead of inventing provider cursors.
- A **decision processor** turns one canonical revision into decisions,
  actions, rationales, and source-linked evidence.
- An **approval surface** reads the approval core (`createApprovalCoreV1`),
  which freezes one proposal per meeting and records one decision from any surface.
- No **delivery surface** port exists today. A capability that publishes
  approved content elsewhere would need its own typed port.

The shared approval path keeps no presentation reference on a proposal. A
surface keeps its own record of where it showed one (for Slack,
`authority_approval_presentations_v1`). The approved-record path receives a
policy projector that translates a canonical approval decision
(`echo-approval-decision-ref-v2`, one record per destination) into the record facts appropriate for the
selected product policy; it does not inspect an approval-surface payload.

Approval and any future delivery remain separate capabilities. They may share
a provider connection, but a generic Slack delivery surface must differ from
the active private Slack approval surface, preserving main's human-action/
side-effect boundary.

## Cross-capability invariants

- Stable source identity includes adapter, instance and external ID within an
  organization; source revisions are separately immutable.
  Processing identity also includes processor adapter, instance, and version.
- Adapter identity names a capability implementation, not a provider account,
  ECHO human, membership, or permission. Consequential provider actions must
  resolve the verified connection, the tenant-scoped external identity link, and
  the exact principal and membership tenure, as
  [INV-IDENTITY-005](../invariants/INV-IDENTITY-005-adapter-to-echo-identity-chain.md)
  requires.
- Repeating the same source, processing, or approval operation is idempotent.
- A cursor returns only to the exact source instance and version that issued
  it.
- Pending approval pins its source revision and staged brief.
- The approved record uses the stored approved snapshot, never regenerated
  content.
- Provider acknowledgement is required before success is recorded.
- Unknown remote outcomes remain unknown and retry conservatively.
- Authentication, invalid input, rejection, rate limiting, temporary failure,
  and unknown outcome remain distinguishable.
- Calls are bounded and cancellable.
- Only explicit permanent rejection becomes a dead letter.

## Adapter responsibilities

Each adapter must:

- state the strongest provider account or tenant identity it can prove;
- keep credentials out of URLs, records, logs, and Person responses;
- refuse redirects where they could cross an authentication boundary;
- validate success bodies rather than trusting HTTP status alone;
- map available facts without inventing missing portable data;
- preserve source revisions and exact evidence locations; and
- define retry, crash, concurrency, and reconciliation behavior.

The bundled `llm` decision processor owns one canonical prompt/output/evidence
contract. It has two drivers in `providers/openrouter`: OpenRouter, and on staging
a signed-in Claude account (`authority-decision-processor-v1.ts` selects one). A
driver owns only provider authentication, wire translation, capability checks,
response extraction, and error normalization.

The Slack approval adapter owns its narrow Web API transport, click
verification and identity-link check. It never writes records: a verified click
calls the approval core's `decide`, which owns idempotency and the one decision
per proposal. The click is acknowledged as soon as the decision is durable; the
response-URL feedback post is best-effort and never delays it. Slack actors are
tenant-namespaced `(team_id, user_id)` subjects, never bare user IDs.

Decided approvals have two ordered responsibilities. The durable worker
recovers every publishable decision before Authority startup can serve: the one
publisher appends the V4 record, then writes the receipt and runs the
after-record hooks in one Authority transaction, so a crash between the append
and the receipt finishes once on recovery. Card redraw is provider presentation
only: publication requests it immediately after the durable work, independently
of search. Each presenter turn, outside the writer gate, handles one bounded
page of cards that no longer show their proposal's state and records each new
state only after Slack confirms the replacement update.
Confirmed progress schedules another turn so a burst drains without waiting for
source polling. An uncertain result or failure waits for a new approval wake or
periodic pass; the cursor rotates so one unavailable card cannot starve the
rest. This keeps a Nango outage out of the startup gate and retains bounded,
cancellable attempts.

## Current composition

The Organization Authority composition root selects OpenRouter with the pinned
processing model `anthropic/claude-sonnet-4.6` as the decision processor, Slack
for the optional approval DM copy, interactions and identity, and Authority
SQLite state. Meetings enter only through a person's own sources, so ordinary
startup requires no meeting source. A staging-only synthetic personal source
exercises the retained meeting pipeline without Granola. It separately
composes the bounded Person `ask` path above Layer 3 with the pinned OpenRouter
planner/answer model `anthropic/claude-sonnet-5.5`. On the staging Authority
only, the connector rehearsal profile also selects the Claude Agent SDK
research engine, still over OpenRouter, and a host operator may select one
signed-in Claude account that does all model work on that Authority: extraction,
research, impact checks and answers
([Staging connector rehearsal](../../services/organization-authority/README.md#staging-connector-rehearsal),
[Personal Claude staging research](../../deploy/organization-authority/README.md#personal-claude-staging-research)).
This is an allowed selecting composition profile, not evidence that every
active provider has completed qualification.

The Jira live runtime (`jira-person-live-runtime-v1.ts`) is a selected,
request-bound Person read capability. Global Ask reads tickets visible through
the asker's own Jira connection; project Ask additionally requires the saved
ECHO-to-Jira project mapping. Jira data is read live for
the request and does not enter source admission or canonical meeting
processing. Personal connector verification remains request-only.

Confluence follows the same personal live-read boundary through its own
provider and selecting runtime. Global Ask discovers pages visible to the
connected person on the selected Confluence site, without an ECHO space or
page allowlist. Project Ask narrows discovery to the saved ECHO-project to
Confluence-space mapping and still checks the asker's permissions. A mapping
does not grant access, and an unmapped project does not fall back to global
Confluence discovery.

Live pages have their own provider-neutral citation contract. They are not
retained uploads, meeting records, or tickets. Discovery releases page metadata;
opening releases bounded sections with stable page and section coordinates,
the provider version, and a digest of the text actually read. Continuations
remain bound to the request, and current provider permissions are rechecked
before evidence reaches a model or an answer. Page bodies remain in request
memory and never enter source admission, capture, indexing, or change history,
except through the selected diagnostic path that
[connector contracts](connector-contracts.md#live-evidence) names.
The new answer response version keeps historical citation codecs strict.
Confluence query syntax, pagination, body formats, and site validation remain
inside the provider; the planner uses shared source capabilities.

The source-processing model remains separate from the permission-aware
read/model path. It receives one admitted source revision through the processor
port and has no Person session, retrieval-generation handle, broad corpus
access, or authorization-widening fallback. Answer composition receives only
the atoms released by the Layer 3 protocol boundary for one authenticated
Person request and cannot read lower
layers directly.

Current live composition reviews each meeting once, in the approval core. The
desktop card and, for a reviewer who linked Slack, the Slack DM copy decide the
same approval, and the first decision wins. Every decision and action has its
own destination: **Only me**, binding `restricted-reviewer-person-v2`, one to
twenty of the reviewer's active projects, binding
`project-members-readable-person-v1`, the same projects kept for the reviewer
alone ([ADR-0049](../decisions/ADR-0049-only-me-is-a-lock.md): the route says
`private: true`, and the record binds `restricted-reviewer-person-v2` with no
project audience and those projects as its association), or not kept; there is
no Team choice, and the card names at most twenty projects in all. Each item
starts on the meeting's suggested projects that are still among the reviewer's
active projects, and on **Only me** when none is. The desktop card chooses per
item; Slack approves every item as suggested, never privately. The publisher
writes one signed record per destination group (the kept items with exactly
the same projects, kept private or not), holding only that group's items and
the reasons that support them, under an approval id derived from the proposal,
the group's projects and, for a private group only, `private: true`. No
approval shares the transcript. Owners are recorded only when the approver
confirms them, on the record that holds their action. Each record freezes its
policy; rejection creates no record.

## Shared connector capabilities

Sharing follows capabilities, so a provider reuses only the layers it needs:

| Shared layer | Current consumers | Provider-owned behavior |
| --- | --- | --- |
| Bounded JSON/UTF-8 reads, byte limits, abort/deadline handling and response cleanup | Jira, Confluence, Slack setup clients, Nango broker | URLs, HTTP/media-type policy, error meanings, retries and provider payloads |
| Personal Nango connection lifecycle, binding store, connection HTTP/client contracts | Granola, Jira and Confluence | OAuth scopes, resource/account verification and API permissions |
| Project mapping store and current project-grant fence | Jira and Confluence | Mapping shape, project/space discovery and visibility checks |
| Native Atlassian Document Format text normalization | Jira and Confluence | Requested representation and evidence section identity |
| Registered live-source dispatch and Ask catalog | Jira and Confluence | Reader implementation and declared scope/capabilities |

The shared server mechanisms live in
[`providers/shared`](../../providers/shared/src/); common Person connection
contracts and client helpers remain in `packages/organization-api`. The bounded HTTP helper
handles stalled fetches/streams even if they ignore cancellation; wrappers keep
their existing status, size and empty-body policies. The common ADF normalizer
reads provider-native JSON, bounds depth/nodes/text and never fetches embedded
links or media. It leaves unsupported content out, and Jira and Confluence both
report that text as incomplete.

Nango manages the OAuth flow and credential refresh; the person completes
provider consent. The shared personal connection
code creates Connect sessions and obtains credentials from Nango, then binds the
verified external account to the exact ECHO person, membership and local grant.
This path uses Nango for authentication only: it defines no content sync,
action or cache. ECHO persists connection references, grant/configuration state
and audit coordinates/digests; live ticket, page and message bodies remain in
request memory. Project mappings narrow discovery and never confer access.

Authority composition registers `PersonLiveConnectorDefinitionV1` entries with a
stable source ID, selector, content kind, description, list capabilities,
permitted scopes, minimum response version and runtime factory. The request
route binds each available source to the asker and exact project before
`createRegisteredPersonLiveEvidenceDeskV2` dispatches reads. Two providers may
both supply `page` content: their independent IDs/selectors determine which
source receives list/search, and issued handles determine which source receives
open. The planner's catalog and closed selector schema come from these entries;
adding a provider with an existing content kind needs no planner branch.
Revalidation checks every released source, then all local grants synchronously.
Older construction inputs translate into this same dispatch path, while older
answer versions retain their strict citation contracts.

Granola provides the person-bound MCP connection, the watched-meetings source
(the person's own meetings or one folder) and meeting normalization. Its organization acquisition and
owner-admission code is retired;
shared meeting custody and processing contracts remain distinct from personal
live reads. Slack's organization app and approval DM copies likewise retain
their own lifecycle. Ask reads no Slack, and an organization approval
installation grants no read access. This refactor
does not migrate Slack approval onboarding onto the shared personal Nango
lifecycle.

Granola's participant list becomes participants with a name and, when Granola
gives a valid one, an email. They get no role, because the list proves neither
who a person is nor that they attended. The list is never meeting text, so no
item can cite it. When the date label has a time zone that ECHO does not know,
the label gives the meeting no start time.

## Extension rule

A new integration begins as a typed capability, not a generic plugin. It keeps
vendor types behind its adapter boundary, declares identity and failure
semantics, supplies deterministic fakes, and passes capability-level tests.
The processing core must still compile and test when that adapter is absent.

For a new live connector:

1. Choose an existing evidence kind/citation contract, or introduce an explicit
   response version for a genuinely new kind. Implement the provider's bounded
   discovery, open and visibility revalidation behind `PersonLiveEvidenceReaderV1`.
2. Reuse bounded HTTP and, for compatible OAuth2 bearer connections, the shared
   Nango lifecycle. Supply provider validation and account/resource verification.
   Declare a fixed `storage_namespace` in the compiled provider descriptor.
   The shared stores validate that SQL identifier and keep a stable selection;
   request fields and Nango integration IDs never choose tables. Adding a
   connector does not extend a provider union or SQL registry in the shared engine.
3. Register its live definition and expose its Person tools/settings through the
   existing client and desktop composition. Add provider-specific mapping/picker
   semantics only when project scope needs them. Declare package and
   deployment dependencies; keep server adapter code out of the Person client.
4. Test permission loss, scope isolation, stale grants, pagination and same-kind
   coexistence with deterministic fakes. Qualify actual consent/read behavior
   through the operator lane before claiming the live integration is ready.

Provider semantics terminate at the edge. Adding a provider may add an adapter,
selecting composition, provider-owned persistence, onboarding, and tests, but
must not add provider branches to shared processing or canonical state. The
normative rule and the known failure mode are
[INV-ADAPTERS-005](../invariants/INV-ADAPTERS-005-provider-semantics-at-boundary.md)
and
[failure pattern](../failure-patterns/FP-ADAPTERS-005-first-provider-becomes-architecture.md).

## Known provider-neutrality caveats

- Initial-owner onboarding and the compatibility CLI select the concrete
  OpenRouter and Slack profile; there is no universal source-onboarding flow.
- The boundary covers external capabilities, not interchangeable SQLite,
  file-key, Node-runtime, or authentication-protocol implementations. The
  source port is pull-oriented; Person push submissions use the durable edge
  inbox. New push providers need an equivalent explicit buffering boundary.
- The Authority approval outbox stores no presentation state: a proposal's
  frozen snapshot and suggestions, and one decision row in
  `authority_approval_decisions_v1`, are all any surface draws from.
- Bundles are trusted static composition, and ownership/dependency checks cannot
  detect every hidden semantic coupling. Each selected profile still needs
  capability tests and a bounded staging rehearsal.
- Compatibility-bound `clean-founder-*` commands, manifest kinds, and durable
  instance IDs describe the V1 initial-owner bootstrap contract. Runtime
  components must not reuse that cohort name; replacing the persisted/operator
  vocabulary requires an explicit versioned bootstrap migration.

## Explicit Person uploads

The `/v2/person/documents` family (the `/v1` routes are retired,
[ADR-0048](../decisions/ADR-0048-retire-older-person-routes.md)) preserves exact originals up to 25 MiB and
uses the common Person source adapter for text/Markdown, PDF and `.docx`.
The generic source content is an immutable document descriptor; original bytes
stay in the document BLOB table. A serialized, cancellable worker performs
bounded deterministic extraction and indexes the result without a model.
Originals, derived representations, job state and live read policy remain
separate facts.

Accepted `team` and `project` documents continue processing after the
contributor departs. Current project grants admit new members to shared history
and deny removed members. `only_me` stays private and retains its private
processing-tenure requirement, regardless of project association. An
account-scoped minimal receipt can acknowledge an earlier save without
disclosing content after project access is lost.

Person documents carry `on_request` analysis policy. Admission and extraction
do not invoke the meeting decision processor, create approval proposals or publish
approved records. This implementation adds no requested-analysis API;
[Ask](ask-and-research.md#uploaded-originals) answers from
extracted document evidence. Existing meeting sources retain their explicitly
composed `automatic` decision workflow; common admission does not imply every
source executes every downstream stage.

Every `/v2/person/updates` route is retired
([ADR-0048](../decisions/ADR-0048-retire-older-person-routes.md)): the write,
status and content routes on 2026-10-25 and its search on 2026-11-11. No
current Authority holds a V2 note. Every note reader selects V3 rows only, so
a V2 row the V18 table could still hold, admitted or not, is simply absent: the
inbox never pulls it, source admission refuses it, and the person list and
open, Ask retrieval and project activity do not find it. The client-less
`/v1/person/updates` route and its V1 search-hint worker are retired, and no
code reads a V1 note. Server pull admits accepted text notes through the same
Person source capability as documents, without requiring a model. Its typed content
distinguishes `person-text` from `person-document`; neither invents
`MeetingDocument` facts. Saving a note makes no model call: the per-note search
hints and their worker were retired on 2026-11-08, so note searches match a
note's title and text only, and hints stored before are never read. See
[ADR-0014](../decisions/ADR-0014-unified-source-ingestion-and-document-custody.md)
and [project documents](../features/project-documents-v1.md).
