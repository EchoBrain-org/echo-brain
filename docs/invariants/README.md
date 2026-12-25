# Invariant registry

An invariant is a precise rule that must or must not hold across a declared
scope. It is stronger than an implementation note and narrower than a product
vision.

Accepted decisions also cite `INV-01` through `INV-12`, which have no page of
their own. [Permission rules cited by number](#permission-rules-cited-by-number)
states them. For current Person content-release
scope, including the Layer 4 Ask boundary,
see [INV-PERMISSIONS-015](INV-PERMISSIONS-015-layer-3-person-release-boundary.md);
for provider-to-ECHO identity scope, see
[INV-IDENTITY-005](INV-IDENTITY-005-adapter-to-echo-identity-chain.md).

## Index

| ID | Statement | Scope | Implementation | Assurance |
| --- | --- | --- | --- | --- |
| [`INV-01` through `INV-12`](#permission-rules-cited-by-number) | Permission and append/retrieval invariants | Permission system | current scope in `INV-PERMISSIONS-015` | none of their own |
| [`INV-ADAPTERS-001`](INV-ADAPTERS-001-provider-transport.md) | Provider transport is part of the verified contract | External provider methods | partial | linked tests |
| [`INV-IDENTITY-001`](INV-IDENTITY-001-symmetric-provider-proof.md) | Provider identity proof is complete and symmetric | Provider enrollment and action-time proof | partial | linked tests and live evidence |
| [`INV-ADAPTERS-002`](INV-ADAPTERS-002-durable-external-reference.md) | External object identity is durable before verification | Consequential provider writes | partial | linked tests and live evidence |
| [`INV-RUNTIME-001`](INV-RUNTIME-001-lifecycle-owned-side-effects.md) | Durable side-effect follow-up belongs to the runtime lifecycle | Background external effects | partial | linked lifecycle test |
| [`INV-PERMISSIONS-013`](INV-PERMISSIONS-013-frozen-pending-contract.md) | Pending consequential work resolves under its frozen contract | Approval and diagnostics | partial | linked tests; diagnostic clause unenforced |
| [`INV-PERMISSIONS-014`](INV-PERMISSIONS-014-actor-not-source-owner.md) | Approval authority is independent from source custody | Approval core (desktop and Slack) | partial | linked tests |
| [`INV-ADAPTERS-003`](INV-ADAPTERS-003-model-execution-controls.md) | Model execution controls are explicit processing identity | OpenRouter adapters | partial | linked tests |
| [`INV-ADAPTERS-004`](INV-ADAPTERS-004-source-owned-grounding.md) | Models select source-owned evidence references | Shared LLM processor | partial | linked tests and live evidence |
| [`INV-ADAPTERS-005`](INV-ADAPTERS-005-provider-semantics-at-boundary.md) | Provider semantics terminate at the adapter boundary | Active provider boundaries and canonical durable contracts | partial | boundary gate; full qualification pending |
| [`INV-IDENTITY-002`](INV-IDENTITY-002-versioned-lease-duration.md) | Access duration changes are versioned compatibility changes | Access protocol | retired | none; access leases deleted |
| [`INV-IDENTITY-003`](INV-IDENTITY-003-revocation-windows.md) | Central and offline revocation windows are separate claims | Access and permissions | retired | none; offline leases deleted |
| [`INV-IDENTITY-004`](INV-IDENTITY-004-provider-identity-migration.md) | Incomplete provider identity is repaired by fresh atomic proof | Provider migrations | retired | none; Slack promotion deleted |
| [`INV-IDENTITY-005`](INV-IDENTITY-005-adapter-to-echo-identity-chain.md) | Adapter and provider identities confer ECHO authority only through explicit links | Provider approval and Person reads | partial | linked tests; v4 end-to-end qualification open |
| [`INV-PERMISSIONS-015`](INV-PERMISSIONS-015-layer-3-person-release-boundary.md) | Layer 3 is the sole Authority content-release boundary | Clean V1 Person release, Person list and open, and Layer 4 request boundary | partial | focused boundary and integration tests |
| [`INV-RELEASE-001`](INV-RELEASE-001-worktree-bound-artifact.md) | Artifact identity is bound to the exact source worktree | Build and release | not implemented systemically | live detection only |
| [`INV-OPERATIONS-001`](INV-OPERATIONS-001-shared-namespace-lifecycle.md) | Shared namespaces imply shared lifecycle qualification | Authority and proxy | partial | operator-path proxy restart tests; Compose propagation not exercised in CI |

Future component and failure records should link stable invariant IDs rather
than copy their wording.

## Permission rules cited by number

ADR-0017, ADR-0018, ADR-0020 and ADR-0024 cite these rules by number. Do not
change what a rule means, and do not give its number to another rule.

| ID | Rule |
| --- | --- |
| `INV-01` | Authorize the candidate set before scoring or model access. |
| `INV-02` | Never stamp resolved reader identities into immutable content. |
| `INV-03` | Existence and content are separate rights. |
| `INV-04` | Every positive result has a sentence-form witness. |
| `INV-05` | Check and use share one consistency boundary. |
| `INV-06` | Failure cannot widen access. |
| `INV-07` | Structure and statistics inherit visibility before computation. |
| `INV-08` | Models cannot widen access or identity. |
| `INV-09` | Recording creates no recipient list. |
| `INV-10` | Every response-authorization decision is auditable without creating a second disclosure surface. |
| `INV-11A` | Reviewer reads start from append-atomic, text-free facts. Select only immutable facts co-committed with the verified Layer 1 record; release content only through a request-local binding after current-Person resolution; missing fact/reprojection/binding or broad-store bypass denies. |
| `INV-11B` | Permission-aware derived retrieval begins with text-free, rebuildable facts. Layer 2 creates a request-local scope over provenance-bound facts; protected content/search/embeddings/statistics/cross-record projections require that scope and one versioned generation contract. |
| `INV-12` | Content-visibility approval binds consequence. Human-visible consequence, exact actor principal/membership, complete presented release draft, and provider evidence are cryptographically bound over Authority semantic bytes and verified before append. |

The full statements of `INV-01` to `INV-10` are in git at `39db068`, as
normative invariants 1 to 10 of
`docs/product/2026-08-09-organization-permission-architecture.md`.

The `AD-*` ids in ADR-0001, ADR-0017 and ADR-0018 name design rules of August
2026. Their text is in git at `39db068`.

## Required content

Each invariant records:

- one normative `MUST` or `MUST NOT` statement;
- its exact scope and non-scope;
- rationale and trust boundary;
- enforcement points;
- required failure behavior;
- verification tests and qualification evidence;
- related decisions and known failure patterns;
- owner and change procedure; and
- independent implementation and assurance status.

Use the [invariant template](../_templates/invariant.md).

An invariant cannot be marked globally implemented from one bounded pilot or
one serving path. Name the narrow enforcement scope until every relevant path
has proof.

Set `enforcement_status` to `not-implemented`, `partial`, or `retired`. As in
the [failure-pattern registry](../failure-patterns/README.md), `retired` means
the enforced boundary no longer exists; the ID and rule stay for history, and
the record names the removing commit. Reintroducing the boundary reinstates
the rule with new enforcement and proof.
