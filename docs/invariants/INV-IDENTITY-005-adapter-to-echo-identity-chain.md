---
schema_version: 1
id: INV-IDENTITY-005
kind: invariant
title: Adapter and provider identities confer ECHO authority only through explicit links
component_ids:
  - CMP-PROCESSING-ADAPTERS
  - CMP-ORGANIZATION-AUTHORITY
  - CMP-MEETING-PROCESSING-CORE
  - CMP-IDENTITY-ACCESS
  - CMP-PERMISSIONS
created_at: 2026-08-20
reviewed_at: 2026-12-25
reviewed_ref: 4e23da4a08ffb149fbeab9ff9e4028a8f9fdbe4e
decision_ids:
  - ADR-0006
  - ADR-0031
normative: MUST
enforcement_status: partial
enforcement_scope: Meeting decisions on the desktop and in Slack, and every Person read
invariant_ids:
  - INV-PERMISSIONS-014
failure_pattern_ids:
  - FP-IDENTITY-001
---

# INV-IDENTITY-005: Adapter and provider identities confer ECHO authority only through explicit links

## Rule and rationale

Only an active ECHO membership decides or reads. An identity that comes from a
provider or an adapter MUST NOT decide or read by itself. It counts only through
a stored link to one exact membership.

None of these is such a link: a provider connection or credential, an adapter
instance, a bare provider user ID, an email address, a display name, attendance
at the meeting, or model output.

### Deciding

A decision on a meeting counts only when its sender is the proposal's reviewer
now. The reviewer is the membership that brought the meeting in
([ADR-0031](../decisions/ADR-0031-unified-meeting-approval-core.md)). The sender
proves that membership in one of two ways:

- on the desktop, by a current ECHO session;
- in Slack, by a signed click whose active identity link names the membership.

`decide` in `approval-core-v1.ts` reads the proof twice inside the transaction
that writes the decision, and refuses when the two differ.

A Slack user is the issuer, the workspace and the user ID together, never the
user ID alone. A click must also match the posted card: the workspace, the user,
the app, the direct message and the message timestamp. The active connection and
the link's contract digest must equal the ones that the card was posted with.

A written decision stands. Publishing it, rebuilding search and reading the
record use what is stored. They MUST NOT need the session, the Slack link or the
provider connection to be active still.

Before the decision, fetching from a person's meeting source and writing its
pending work need that person's membership to be active. A fetch that finishes
after the membership ended writes nothing.

### Reading

A provider link MUST NOT grant a read. Every Person read resolves the reader
again. A record read goes this way:

```text
bearer credential + session family + OIDC binding
  -> principal + active membership
  -> the reader's own policy scope and project grants
  -> stored policy facts, or the exact search generation
  -> final check of the same reader
  -> audit row with the exact response digest, and no content
  -> released bytes
```

A record kept for its reviewer alone is read only by that exact principal and
membership. A project record is read by an active member of the organization who
holds a current grant to one of the record's audience projects, later members
included.

A person's own connection to a live source is a separate read grant
([shared connector contracts](../architecture/connector-contracts.md)). It never
replaces membership, and an identity link never replaces it.

## Failure behavior

- A missing, revoked, ambiguous or mismatched link, session, connection or
  membership refuses the act.
- A person who leaves and returns gets a new membership. It inherits neither the
  records kept for the old membership nor the old Slack link.
- Revoking a link stops later clicks. It changes no written decision and makes
  no new reader.
- Repairing a provider identity needs fresh proof from the provider. A missing
  or old field is never guessed or backfilled.

## Verification

These tests in `services/organization-authority/test/` cover the parts. No single
test covers the whole chain.

- `approval-core-v1.test.ts`: another person, another organization, a revoked
  reviewer, and access that changes between the two proofs.
- `slack-approval-click-v1.test.ts`: a removed or changed link, and a race
  between the desktop and Slack.
- `person-employee-lifecycle.test.ts`: removal, the end of the Slack link, and a
  new membership.
- `person-record-read-route.test.ts` and `person-record-read-disclosure.test.ts`:
  the reader is resolved from the session and checked again at release.

Update this record when who may decide or read changes, or what proves it.

## Decision and migration status

- [RFC-0001](../rfcs/RFC-0001-server-core-lean-authority-contracts.md)
  (superseded by ADR-0004 and never accepted; history only) proposed the exact
  replacement contracts that would have enforced the full chain.
- [ADR-0006](../decisions/ADR-0006-permission-aware-clean-v1-completion.md)
  accepts the clean V1 enforcement scope; this invariant remains partial outside that scope.
- The 2026-08-20 Phase 0 closure ledger (removed 2026-10-06; see git history)
  owns the stage-by-stage identity-edge inventory and deletion gates.
- The 2026-08-20 Phase 0 test-contract inventory (removed 2026-10-06; see git history)
  names the missing end-to-end and mutation proof. No current qualification
  report is proof of the final lineage.
