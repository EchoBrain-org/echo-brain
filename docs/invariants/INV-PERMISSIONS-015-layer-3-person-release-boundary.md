---
schema_version: 1
id: INV-PERMISSIONS-015
kind: invariant
title: Layer 3 is the sole Authority content-release boundary
component_ids:
  - CMP-PERMISSIONS
  - CMP-IDENTITY-ACCESS
  - CMP-ORGANIZATION-AUTHORITY
created_at: 2026-08-22
reviewed_at: 2026-12-25
reviewed_ref: 4e23da4a08ffb149fbeab9ff9e4028a8f9fdbe4e
decision_ids:
  - ADR-0006
  - ADR-0007
  - ADR-0015
  - ADR-0017
  - ADR-0019
  - ADR-0020
  - ADR-0022
  - ADR-0023
  - ADR-0024
  - ADR-0026
  - ADR-0030
  - ADR-0032
  - ADR-0033
  - ADR-0034
  - ADR-0036
  - ADR-0038
  - ADR-0039
  - ADR-0040
  - ADR-0042
  - ADR-0044
  - ADR-0046
  - ADR-0047
  - ADR-0049
  - ADR-0052
  - ADR-0053
  - ADR-0056
  - ADR-0057
  - ADR-0058
  - ADR-0060
normative: MUST
enforcement_status: partial
enforcement_scope: Every Person read path named in this record, the ADR-0020 minimized record projection and the ADR-0039 Ask progress stream included
---

# INV-PERMISSIONS-015: Layer 3 is the sole Authority content-release boundary

## Rule, scope, and rationale

Layer 3 MUST be the only place that releases organization content to a person.
No consumer above Layer 3 may read Layer 1 records or Layer 2 search generations
directly. Layer 4, which composes answers, is only a client of Layer 3. It has no
privileged or faster path to a lower layer, to storage, or to an Authority
database.

A model, agent, adapter, service or provider identity has no read authority. It
reads only inside one authenticated Person's scope, under that Person's active
membership. An agent has no membership and MUST never be granted one.

A composed answer cites only what Layer 3 released to that caller in that
request. It MUST NOT retrieve under another scope, carry released items from one
request into the next, or cite an item that was not released. A model may propose
query text. Layer 3 MUST derive every identity and policy fact itself, under one
Person and one pinned snapshot. A stored reference to a source says where text came
from. It is never permission to read the source again.

The reason is Layer 2. It holds content of every policy, so a consumer that read
it directly would see every record that is kept for one reviewer alone.

## Checks on every release

1. The Authority resolves the Person from the bearer, and checks the active
   membership and the content policy.
2. A search reads one exact generation and record head. A query MUST NOT start a
   search build.
3. The same Person, session and project grants are checked again before release.
4. An audit row with digests and counts is committed. It never holds the query
   or any text. Then the bytes leave. A committed audit row is never changed or
   deleted. The read audit tables (`authority_person_read_decision_audit_v2`,
   `authority_project_read_audit_v1`, `authority_person_upload_read_audit_v1` and
   `authority_person_document_read_audit_v1`) refuse every update and every
   delete, and the Authority's code writes to them only by appending a row.

Missing, stale, mismatched or non-Person authority MUST release no content.
[Permissions](../components/permissions.md#served-paths) lists the paths it
covers, how each one refuses, and its audit. Those paths are list and open, the
change check, project activity, the Ask source check, Ask, runs and open items,
and meeting reviews. It also names the paths that write no audit row. For any
other path in the table below, start at the record that its row names.

Every response that the Authority sends to a client carries
`Cache-Control: no-store`: an answer, an error, a stream or a file download. No
proxy or browser may keep a copy.

## Ask

The desk pins the record snapshot, or fixes an explicitly original-only mode when
the index starts behind. Every desk release is audited before its bytes leave
Layer 3.

Before each model call, repairs included, the model gate checks the session, the
membership, the grants, each live connection and the snapshot pin. It also checks
every item released since the last successful check
([ADR-0038](../decisions/ADR-0038-incremental-access-check-before-model-calls.md)).
An item that passed is not read again before later calls, so an item revoked
after its check may still enter model input, or stay in it, until the request
ends. Before the answer leaves, every released item is checked, the audit row is
written, and every item is checked once more. Only these last checks keep such an
item out of the answer.

A malformed reply gets one repair. After that, code builds the answer from
evidence already released. An unknown citation never supports a statement. A
failed authorization, audit or snapshot check, or a cancellation, releases no
answer.

## Release paths

Every path below follows the four checks unless its row or
[Permissions](../components/permissions.md#served-paths) says otherwise. The
record in the last column owns the details.

Open items, saved cards and stored runs pass the session check and their own
access rule, and write no audit row of their own. Each item they open goes
through a desk bound to the viewer, which audits the release and checks access
again.

| Path | What holds on it | Record |
| --- | --- | --- |
| Records | Releases a minimized projection, never the signed envelope, a log position or a project that the reader has not joined | [ADR-0020](../decisions/ADR-0020-minimized-person-layer-1-record-projection.md) |
| Uploads | Names only the reader's current projects as the audience | [ADR-0023](../decisions/ADR-0023-reader-scoped-upload-releases.md) |
| List and open | Calls no model. Takes exactly one of a joined project and Only me. What the reader cannot open is one fixed `not_found`. A cursor is bound to its person, scope and operation. While the search index is behind the record log, the list holds its approved meetings and says `meetings_unavailable` only when a record that the reader may read in that scope is waiting to be indexed. Under Only me, that is a record kept for the reader alone. An approval that the reader cannot read never holds the list or adds the notice | [ADR-0024](../decisions/ADR-0024-person-list-open-and-mine-scope.md) |
| Only me | An item kept for its owner alone may be filed in a project. No other member lists it, finds it or cites it | [ADR-0049](../decisions/ADR-0049-only-me-is-a-lock.md) |
| Imported meetings | Only the importer reads the unapproved notes, and never through a project's list. No path releases the stored transcript | [ADR-0046](../decisions/ADR-0046-private-meetings-and-item-routing.md) |
| Ask progress | Names an item only after the access check before the model call that reads it, and only by its citation | [ADR-0039](../decisions/ADR-0039-ask-progress-names-after-the-access-check.md) |
| Ask from a project page | Reads everything that the asker may read in ECHO. The asker must still belong to the project. Live tools keep the project's saved mappings | [ADR-0058](../decisions/ADR-0058-a-project-page-is-where-ask-starts.md) |
| Earlier Ask turns | A sentence stays only when the asker can still read every source it cites. Other threads arrive as the asker's own questions and labels. None of it is evidence, and the Authority stores none of it | [ADR-0056](../decisions/ADR-0056-ask-threads.md), [ADR-0057](../decisions/ADR-0057-ask-memory.md) |
| Workspace and follow-ups in Ask | Releases what the asker sees of them elsewhere | [ADR-0042](../decisions/ADR-0042-research-tool-contract.md), [ADR-0040](../decisions/ADR-0040-follow-ups-as-ask-evidence.md) |
| Cards that an answer saves | Only the creator sees a card, and its owner once it is sent | [ADR-0053](../decisions/ADR-0053-chat-answers-may-carry-cards.md) |
| Jira, Confluence and Granola | See the next section | [ADR-0026](../decisions/ADR-0026-jira-person-live-evidence-nango.md), [ADR-0034](../decisions/ADR-0034-confluence-person-live-page-evidence.md), [ADR-0052](../decisions/ADR-0052-external-meeting-search.md) |
| Impact checks | Reads as the approver, in the record's project when there is exactly one. Leaves out the meeting's other records and its source, and what only the approver may see when others can read the record | [ADR-0046](../decisions/ADR-0046-private-meetings-and-item-routing.md) |
| Stored runs | Keeps pointers and ECHO's own judgments, never words from outside ECHO. A view opens each item again as the viewer, and hides and counts the rest. Only the approver lists, starts or retries a run | [ADR-0032](../decisions/ADR-0032-stored-trigger-runs.md), [ADR-0033](../decisions/ADR-0033-shared-open-items.md) |
| Meeting reviews | Only the reviewer opens a proposal. A read writes no audit row | [ADR-0030](../decisions/ADR-0030-personal-meeting-custody-and-review.md), [ADR-0046](../decisions/ADR-0046-private-meetings-and-item-routing.md) |
| Open items | `open-items-policy-v1.ts` alone decides who sees an item and who may act on it. Words from an outside tool come only from a fresh read as the viewer | [ADR-0033](../decisions/ADR-0033-shared-open-items.md) |
| Change check, project activity, source check | Return digests, times and states. They release no content and write no audit row | [ADR-0036](../decisions/ADR-0036-person-change-check.md), [ADR-0047](../decisions/ADR-0047-ask-timeline.md) |
| Document reviews | Reads one Only me note and one private document of the caller. The model can read nothing else | [ADR-0060](../decisions/ADR-0060-private-document-reviews.md) |

## Live tools

Jira, Confluence and Granola are read live, under the asker's own current grant.
The grant is checked before and after each read, and again after the audit
commits. The audit holds coordinates and digests. What was read stays in the
request and never enters Layer 1 or Layer 2. In a project, only the containers
that a project lead mapped are read, and an unmapped project reads none. A lost
connection, membership, grant or mapping releases no answer.

Prompts, replies and tool results leave the Authority for observability only
through the staging LangSmith exporter that an operator selects
([connector contracts](../architecture/connector-contracts.md#live-evidence)).

## Verification and change procedure

These tests are in `services/organization-authority/test/`. Each name ends in
`.test.ts`.

- Records, lists and uploads: `person-record-read-disclosure`,
  `person-list-disclosure`, `person-upload-audience-disclosure`,
  `private-meeting-records-v1`, `person-original-context-adversarial`.
- Ask: `person-evidence-desk-records`, `person-live-answer-route-v1`,
  `person-ask-threads-http`, `person-ask-progress-v7-http`,
  `person-workspace-evidence-v1`, `person-follow-ups-ask-integration`,
  `chat-follow-ups-v1`.
- Live tools: `jira-person-ask-integration`, `confluence-person-ask-integration`,
  `granola-person-ask-integration`, `cross-source-ask-e2e`.
- Other paths: `person-trigger-runs-v1`, `person-open-items-v1`,
  `person-changes-v1`, `person-project-activity-v1`, `person-ask-check-v1`,
  `person-document-reviews-v1`.

In `packages/organization-authority-kernel/test/`,
`answer-composition/agentic-model-gate-v1.test.ts`,
`answer-composition/agentic-release-v1.test.ts` and
`shared/audited-person-live-evidence-v1.test.ts` pin the checks and their order.
`tests/architecture/retrieval-answer-composition-boundary.test.ts` rejects an
import of records, search, storage or a provider anywhere under the answer
kernel. It does not check `person-live-answer-route-v1.ts`, which binds the desk.
The same test rejects an import of a provider, of the meeting model code or of the
answer kernel from the code that reads and searches records, from the code that
lists and opens items, and from the evidence desk.

Enforcement stays `partial` until one deployed artifact completes the live
rehearsal with two people. A new release path needs an accepted ADR, a row in the
table above, and negative disclosure tests. A path whose record is still
`proposed` does not meet this rule yet.
