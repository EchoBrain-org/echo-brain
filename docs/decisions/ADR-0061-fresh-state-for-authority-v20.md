---
schema_version: 1
id: ADR-0061
kind: decision
title: Authority V20 accepts only fresh state and drops storage no code reads
component_ids:
  - CMP-ORGANIZATION-AUTHORITY
created_at: 2026-12-25
reviewed_at: 2026-12-25
reviewed_ref: 4e23da4a08ffb149fbeab9ff9e4028a8f9fdbe4e
status: proposed
supersedes: []
superseded_by: []
updates:
  - ADR-0002
  - ADR-0006
  - ADR-0013
  - ADR-0024
  - ADR-0033
  - ADR-0042
  - ADR-0044
  - ADR-0046
  - ADR-0047
  - ADR-0048
  - ADR-0055
  - ADR-0056
  - ADR-0057
---

# ADR-0061: Authority V20 accepts only fresh state and drops storage no code reads

## Context and options

A baseline applies only to an empty database, and no migration reaches one.
Even so, the baselines still carried tables, columns and triggers for code
that was gone. Earlier records promised to remove them at "the V17 reset".
V17, V18 and V19 all passed without it. Unread storage has a cost: triggers
compare it, and tests fill it by hand to prove that nothing reads it.

On 2026-12-25 the founder agreed to one more staging reset, with the
Authority and the apps released together. The options were to keep the unread
storage, to write a migration, or to start fresh and remove it. This record
takes the last one.

## Decision and consequences

1. Authority baseline V20, record log V7 and search facts V4 accept only fresh
   state. Start-up refuses a database with another version or digest. The
   control plane stays at V4, and search content and lexical stay at V2.
2. A change that removes code also removes the tables, columns and triggers
   that only that code used. A baseline no longer keeps them for a later
   reset.
3. The storage of retired sweeps is gone: the `sweep` run kind, its scope
   columns, and the last check on a follow-up
   ([ADR-0033](ADR-0033-shared-open-items.md) kept them, unread).
4. The V1 note table and both note work tables are gone. Their routes and
   worker were retired by
   [ADR-0048](ADR-0048-retire-older-person-routes.md) and before it.
5. The related-atom table is gone from the search facts
   ([ADR-0044](ADR-0044-search-rebuilds-make-no-model-call.md) kept it, empty,
   so that stored generations still opened).
6. The record log no longer has a table for organization-wide readers, and it
   no longer admits the `rejected` kind. Only an approval writes a record.
7. The organization-wide authorization revision that
   [ADR-0013](ADR-0013-project-context-v1-contract.md) names is gone. It was
   compared with itself inside one transaction, where nothing could move it. A
   release still checks the session again and reads the caller's project
   grants again, in the same transaction as its audit row.
8. The record log's `receipt_issued_at` is now `approved_at`. The value and
   its binding to the signed receipt are the same.
   [ADR-0024](ADR-0024-person-list-open-and-mine-scope.md) names the old
   column.
9. A stored note or document no longer carries a request version or a single
   project column, and the quarantine names a note by its organization and
   note id.
10. Jira's connection file is bound to its Authority lineage, cloud ID and
    integration, as Confluence's already was, and the Authority does not start
    with a file that belongs to another.
11. The meeting capture store no longer repairs files left by older releases.
12. The decision table keeps its reviewer, audience, immutable and delete
    triggers. The staged, routes, unpublished and receipt triggers are gone.
    `decide()` checks the routes and the staged proposal in the same
    synchronous call that writes the decision, and the publisher checks each
    receipt in the transaction that writes it.
    [ADR-0046](ADR-0046-private-meetings-and-item-routing.md) names the routes
    trigger as evidence; `approval-core-v1.test.ts` now holds that rule.
13. A record envelope no longer carries `source_provenance_sha256` and
    `processor_provenance_sha256`. The objects they hashed are in the same
    signed body.
14. An approved snapshot holds its version, kind, approval id and payload, and
    the payload holds the brief and its source. The payload's `reviewed_at`,
    `alternatives`, `links` and `surface` are gone, and so are the snapshot's
    `payload_contract_id` and its two content digests.
15. The signer answers without a wait, and an append reads the head, signs the
    record and writes it in one transaction. The receipt is still signed after
    that transaction commits.
16. The two byte pins from before private routes
    ([ADR-0049](ADR-0049-only-me-is-a-lock.md)) are gone with the records they
    protected.
17. The one retry after a wrong Google account is a column on the sign-in
    attempt, `wrong_account_retry_used`, 0 or 1, and never lowered;
    [ADR-0002](ADR-0002-external-oidc-person-sessions.md) kept it in the
    redemption claim id and said it creates no schema field. The attempt still
    ends after ten minutes.
18. The database no longer repeats the four sign-in lifetimes; in code, only
    `person-session-rules.ts` states them, at the lengths ADR-0002 sets. The
    trigger on new credentials now holds only that a credential belongs to a
    live session and does not outlive it, and that a refresh credential ends
    with it.
19. An impact check has no lease; start-up queues again every check left
    running and counts no attempt for it.
    [ADR-0055](ADR-0055-a-limit-needs-a-reason.md) says the lease renews on
    progress.
20. The Ask audit store copies named fields and no longer checks an entry or a
    release again, which [ADR-0042](ADR-0042-research-tool-contract.md) says
    it does; it still refuses a live release for another organization, person
    or membership. A cancelled or timed-out Ask stores null hashes, where
    [ADR-0006](ADR-0006-permission-aware-clean-v1-completion.md) asks for both
    on every answer row.
21. The desktop's Ask timeline file is version 2 (kind
    `echo-desktop-ask-timeline-v2`); a file of another version shows an empty
    Ask and is kept aside unread at the next question, a turn the page cannot
    show stays in the file, and this updates
    [ADR-0047](ADR-0047-ask-timeline.md), [ADR-0056](ADR-0056-ask-threads.md)
    and [ADR-0057](ADR-0057-ask-memory.md).
22. Every saved Ask turn must carry `authored`, `typed`, `follows`, `thread`
    and `carried`, so the desktop no longer guesses a turn's thread or whether
    its question was typed.
23. A saved clarification is now a list of the replies the person sent, in
    place of one joined text with a second field of offsets.
24. The mark `citations_complete` is gone from saved turns, because every turn
    the desktop writes had it.
25. The saved action `everywhere` and its rules are gone, because nothing has
    started an Ask everywhere since a project page became where Ask starts and
    only a version 1 file could still hold one.
26. Ten extraction failure codes that no code path can produce are gone from
    the held-extraction CHECK and the TypeScript list (`evidence_duplicate`,
    `evidence_quote`, `due_before_meeting`, `decided_question_only`,
    `rationale_supports`, `schema_due_at`, `schema_confidence`,
    `schema_supports`, `schema_evidence_item` and `schema_owner`), so the
    "Failure-stage allowlist" item in the
    [meeting extraction page](../product/2026-10-10-meeting-extraction-units-v1.md)
    no longer holds.
27. On the desktop, an answer's untyped gap now never shows.
    [ADR-0047](ADR-0047-ask-timeline.md) says that older complete not-found
    answers can show their gap.

## Migration, rollback, and evidence

- **Migration:** none. Staging moves by the authorized reset in the
  [operator playbook](../operations/PB-OPERATIONS-001-authority-operator-lane.md).
  The reset removes accounts, records, notes, documents and connections.
- **Rollback:** neither release opens the other's state. Going back needs the
  older release with a backup of its own state, or a fresh start.
- **Evidence:** `state-lineage-preopen-guard.test.ts` and
  `organization-authority-source-free-service.test.ts` prove the refusals at
  start-up. `person-documents-v1.test.ts`, `project-context-sqlite.test.ts` and
  `person-document-associations-v1.test.ts` prove that a changed session or
  grant still refuses a release. Not deployed or qualified.
