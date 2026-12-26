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
enforcement_scope: Meeting sources, meeting decisions on the desktop and in Slack, record publication, and every Person read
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
provider connection to be active still. Publishing it and rebuilding search also
MUST NOT need the reviewer's membership to be active still. When the reviewer is
removed after the decision is written, the publisher still appends the record and
writes its signed receipt.

Before the decision, fetching from a person's meeting source and writing its
pending work need that person's membership to be active. A fetch that finishes
after the membership ended writes nothing.

A proposal belongs to one source and one revision of one meeting. A source is one
membership with one source adapter ID, instance and version. The source's
admission digest is fixed when the source is first used. It covers the membership,
the source adapter identity, the tool account if there is one, the normalizer
version, and the processor's ID, instance, version, configuration digest and
credential reference digest. A proposal's ID is a digest of that admission digest,
the meeting's external ID and the meeting's canonical revision.

Another membership or another source adapter identity is another source, with its
own cursor and proposals. A changed processor on an existing source is refused,
and the stored admission, queue and proposals stay as they were. A changed source
or processor MUST NOT resume or inherit an earlier proposal, decision or record.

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

## Failure, migration, and deletion behavior

- A missing, revoked, ambiguous or mismatched link, session, connection or
  membership refuses the act.
- A Slack identity link, a record and each of a record's policy facts name their
  Authority, organization and state lineage. A decision names its organization.
  The Authority takes its own three values from its own state, never from a
  request. A link, decision, record or fact that names another is refused. The
  link matches no one, the decision is not written, the record is not appended,
  and the fact grants no read.
- A person who leaves and returns gets a new membership. It inherits neither the
  records kept for the old membership nor the old Slack link.
- Revoking a link stops later clicks. It changes no written decision and makes
  no new reader.
- Repairing a provider identity needs fresh proof from the provider. A missing
  or old field is never guessed or backfilled.
- Compatibility tables, fields, ports, or proofs may be deleted only after the
  replacement chain is complete, every surviving row is on the new lineage or
  intentionally discarded, and no negative test loses its enforcement point.

## Verification

These tests in `services/organization-authority/test/` cover the parts. No single
test covers the whole chain.

- `approval-core-v1.test.ts`: another person, another organization, a revoked
  reviewer, and access that changes between the two proofs. A proposal of a
  removed reviewer is not frozen.
- `approval-publisher-v1.test.ts`: when the reviewer is removed after the
  decision, the publisher still appends the record and writes its receipt.
- `slack-approval-click-v1.test.ts`: a removed or changed link, and a race
  between the desktop and Slack.
- `person-employee-lifecycle.test.ts`: removal, the end of the Slack link, and a
  new membership.
- `person-record-read-route.test.ts` and `person-record-read-disclosure.test.ts`:
  the reader is resolved from the session and checked again at release.
- `person-meeting-intake-v1.test.ts`: a source is keyed by person and tool
  account, and a changed processor is refused.
- `source-admission-v1.test.ts` and `person-meeting-runtime-v1.test.ts`: access
  that ends during a fetch keeps nothing.
- `approval-decision-projection-v1.test.ts`: a record that names another state
  lineage has no approver.

Two more are in other packages:

- `sqlite-authority-meeting-processing-state-v1.test.ts` in
  `packages/organization-processing/test/admitted-meeting-processing/`: a
  candidate that names another source than its admission is refused, and so is an
  admission whose source adapter or processor is not the configured one. One source
  does not read another source's proposals. Custody is checked against the current
  source identity and the owner's membership inside the transaction.
- `sqlite-slack-dm-approval-reviewer-target-v1.test.ts` in
  `providers/slack/server/test/organization-control-plane/persistence/`: a
  connection of another state lineage is refused.

Changing a tuple member, stage boundary, or inheritance rule requires an
explicit invariant/contract update and new
[qualification](../qualification/README.md). Removing a database join or DTO
field is permitted only when the same semantic edge is derived from the trusted
server context and remains covered by these cases.

On this page, a tuple member is one value of a set that must match as a whole,
such as the parts of a Slack user, a click, a source, an admission digest or a
proposal's ID, or a reviewer's principal and membership. A stage boundary says
what fetching, deciding, publishing, rebuilding search, reading and each step of
a read must check, and what they must not need. An inheritance rule says what a
new or changed membership, source, processor or meeting revision does not take
over, such as an earlier proposal, decision, record or Slack link. A semantic
edge is one tie that this page requires between two things, such as an identity
link to one exact membership, or one arrow of the record read. The trusted
server context is what the Authority resolves or takes from its own state, never
a value from a request. "These cases" are the tests named in this section, and
the twelve cases that an end-to-end suite was to cover are in this page's
history at `4e23da4`.

## Decision and migration status

- [ADR-0006](../decisions/ADR-0006-permission-aware-clean-v1-completion.md)
  accepts the clean V1 enforcement scope; this invariant remains partial outside that scope.
