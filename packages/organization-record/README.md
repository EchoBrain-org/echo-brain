# Organization record

This library owns the append-only organization record.
`organization-record-api-v1` exposes the V4 record appender, the
permission-aware Person reader, and the retrieval-source snapshot port.

The V4 canonical envelope bytes and their authorization and provider-action
proof digests are immutable contracts. Reads resolve current permissions for
multi-person organizations and preserve restricted-reviewer and
project-members policy behavior.

Provider-neutral policy-fact and approver-projection contracts live in
`application`. The approval-decision policy and approver projectors live in
`services/organization-authority/src/composition/approval-decision-projection-v1.ts`.
Composition selects the
protocol decoder; the read route checks its coordinates and resolves a current
display name. The approver port derives identity only from an already
permission-filtered envelope. Unknown or unsupported references have no
optional approver metadata. Derived metadata never changes canonical records.

Fresh logs use the byte-pinned V7 baseline,
`baselines/organization-record-log-baseline-v7.sql`, applied only to an empty
database. It keeps immutable project-audience and project-association facts,
which hold project IDs, never resolved reader identities. No record shares a
meeting transcript (ADR-0046), and the appender refuses one that claims to. A
record its approver alone reads may be filed in projects, and its association
rows are bound to its approval (ADR-0049). Only an approval writes a record.
Person reads and search generation use the canonical log and permission facts.
The V2 state-lineage root has six roles: Authority, control plane, record log,
and the facts, lexical, and content retrieval planes. Current runtime rejects
unsupported or mixed state before writable opening; there is no startup
migration.

The log keeps one record for each approval ID. A record's idempotency key is the
digest of its decision reference, and an envelope that carries another key is
refused. Appending the same approval again with the same key adds no record. It
returns the stored record's position, digests and receipt as `duplicate`. The
same approval with another key is refused as a conflict, and so is the same key
under another approval. Neither writes anything. Two appends that start together
are written one after the other.

Each decision, action and rationale of an approved record has one atom ID. It is
the digest of the object
`{kind: "echo-organization-record-atom", record_hash, signal_id}`, where
`record_hash` is the record's digest. The policy facts, the search index and an
Ask citation all use this one ID. A record's policy facts are written in the
order decisions, actions, rationales, and `atom_order` counts from 0 with no
gap. Each of these facts holds the digest of its signal ID and no text.

Every search build first reads the whole record log through the retrieval-source
snapshot port and checks each record in order. The stored bytes must be
canonical, the Authority's signature must verify, and the position and
predecessor digest must continue the chain with no gap. The build takes the
policy from the signed record. Each approved decision, action and rationale must
have exactly one policy fact. That fact must name the record's Authority,
organization, state lineage, approval, policy, policy contract digest, position,
digest, order and item. The build recomputes the envelope digest, the record
digest and each atom ID, and never takes a stored one on trust. A record or a
fact that fails a check stops the build. Nothing is skipped, no generation is
published, and the published pointer stays as it was, so search stays
unavailable for the new head. A policy fact is written only in the transaction
that appends its record. Nothing changes, repairs or backfills one.

The log remains truth and retrieval generations remain disposable. See the
[append/derive design](../../docs/product/2026-08-07-org-decision-record-append-derive-design.md)
for the historical rationale.
