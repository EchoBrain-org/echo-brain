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
  - ADR-0013
  - ADR-0024
  - ADR-0033
  - ADR-0044
  - ADR-0048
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
