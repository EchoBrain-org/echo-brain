---
schema_version: 1
id: CMP-ORGANIZATION-AUTHORITY
kind: component
title: Organization Authority
owners:
  - unassigned
component_ids:
  - CMP-ORGANIZATION-AUTHORITY
created_at: 2026-08-13
reviewed_at: 2026-09-27
reviewed_ref: 83c8eb63aed78ba760678294ecf7fef863743e06
decision_ids:
  - ADR-0060
  - ADR-0059
  - ADR-0058
  - ADR-0057
  - ADR-0056
  - ADR-0055
  - ADR-0054
  - ADR-0053
  - ADR-0052
  - ADR-0051
  - ADR-0048
  - ADR-0049
  - ADR-0047
  - ADR-0046
  - ADR-0044
  - ADR-0043
  - ADR-0045
  - ADR-0042
  - ADR-0041
  - ADR-0040
  - ADR-0039
  - ADR-0038
  - ADR-0037
  - ADR-0036
  - ADR-0032
  - ADR-0033
  - ADR-0031
  - ADR-0030
  - ADR-0034
  - ADR-0026
  - ADR-0012
  - ADR-0001
  - ADR-0002
  - ADR-0003
  - ADR-0004
  - ADR-0006
  - ADR-0007
  - ADR-0008
  - ADR-0010
  - ADR-0011
  - ADR-0013
  - ADR-0014
  - ADR-0015
  - ADR-0016
  - ADR-0017
  - ADR-0018
  - ADR-0019
  - ADR-0020
  - ADR-0021
  - ADR-0022
  - ADR-0023
  - ADR-0024
  - ADR-0025
  - ADR-0027
  - ADR-0028
  - ADR-0029
invariant_ids:
  - INV-IDENTITY-001
  - INV-IDENTITY-002
  - INV-IDENTITY-003
  - INV-IDENTITY-004
  - INV-IDENTITY-005
  - INV-RUNTIME-001
  - INV-OPERATIONS-001
  - INV-PERMISSIONS-015
failure_pattern_ids:
  - FP-IDENTITY-001
  - FP-IDENTITY-002
  - FP-IDENTITY-003
  - FP-IDENTITY-004
  - FP-RUNTIME-001
  - FP-OPERATIONS-001
qualification_ids:
  - QMAT-JOB-A-STOPPED-001
  - QUAL-20260813-174902-001
  - QMAT-JOB-B-ACTIVE-MEMBER-001
  - QUAL-20260814-050326-001
  - QMAT-READABLE-SEARCH-MINIMUM-V1-001
  - QUAL-20260814-194049-001
---

# Organization Authority

## Responsibility

The single-organization Authority process runs the workspace dependency closure
that [`deploy/organization-authority/Dockerfile`](../../deploy/organization-authority/Dockerfile)
copies into its runtime stage. Its hosting account and operator are selected
under
[ADR-0008](../decisions/ADR-0008-echo-hosted-authority-by-default.md):

| Workspace                       | Owns                                                                                  |
| ------------------------------- | ------------------------------------------------------------------------------------- |
| `organization-authority`        | Organization identity, access, HTTP boundary, and composition                         |
| `organization-authority-kernel` | Authority SQL baselines, persistence adapters, state lineage, and the research loop   |
| `organization-processing`       | Provider-neutral meeting processing and admitted-meeting workflow                     |
| `organization-control-plane`    | Verified provider connection and Person identity links; no approval state             |
| `organization-record`           | Append-only approved record and deterministic append-side projections                 |
| `organization-retrieval`        | Rebuildable permission-aware retrieval generations                                    |

The kernel's research loop and answer composition serve Ask and impact
checks alike, and its `src/shared/` folder holds the audited live-evidence
boundary.

The rest of the closure is the shared `federation-protocol`,
`organization-protocol` and `organization-api` contracts plus the composed
providers: `providers/granola`, `providers/jira`, `providers/jira/client`,
`providers/confluence`, `providers/confluence/client`,
`providers/openrouter`, `providers/synthetic-demo`, `providers/slack/server`
and `providers/slack/client`, and the provider runtime they share,
`providers/shared`. Only `organization-authority` is a process entry
point; the others are libraries linked into the Authority runtime. The
deployment also includes a separate reverse proxy.

## Data authority

Central state is authoritative for organization membership and access,
provider integration policy, the append-only organization record, and
centrally served retrieval generations. It may also hold governed pre-record
meeting data from an exactly bound member identity and that member's own
meeting source (personal Granola through a Nango grant under
[ADR-0030](../decisions/ADR-0030-personal-meeting-custody-and-review.md), or the
internal staging synthetic source). Until approved, it is readable by its importer only
([ADR-0046](../decisions/ADR-0046-private-meetings-and-item-routing.md)).
That data remains in
the pending approval boundary: it is not an organization record, retrieval
input, or delivery payload until an audited resolution admits it. Central state
must not accept unrestricted provider payloads or bypass that pending-only
boundary.

Central state also holds immutable source custody under
[ADR-0014](../decisions/ADR-0014-unified-source-ingestion-and-document-custody.md):
Person originals and admitted source revisions. Custody grants no read
access. The
[persistence ownership](../architecture/organization-workspace-boundaries.md#persistence-ownership)
map lists the databases and the provider-owned and operational sidecars.

## Provider identity-link composition

The current Slack Person identity-link capability is intentionally split at the
concrete Slack provider edge, `providers/slack/server/src/person-identity/`:
`slack-person-identity-link-workflow-v1` owns the authenticated challenge and
proof workflow, while `sqlite-slack-person-identity-link-repository-v1` owns the SQLite-backed
repository and its factory. The workflow stays in the provider workspace rather
than the Authority `application/` because it coordinates the Slack provider,
organization secret, and persistence port; moving those dependencies inward
would weaken the Authority boundary.

## Current references

The staging connector profile only selects providers inside the ordinary
composition root; the owner's rehearsal runner and its
`/v1/staging/connector-rehearsal` route are retired. The dormant connector
capture composition was removed unused on 2026-10-19
([ADR-0029](../decisions/ADR-0029-capture-and-derive-foundation.md)).

- [One-organization workspace boundaries](../architecture/organization-workspace-boundaries.md)
- [Organization control plane](../architecture/organization-control-plane.md)
- [Permission release-boundary invariant](../invariants/INV-PERMISSIONS-015-layer-3-person-release-boundary.md)
- [Project context V1 contract](../decisions/ADR-0013-project-context-v1-contract.md)
- [`services/organization-authority/`](../../services/organization-authority)
- [`packages/organization-control-plane/`](../../packages/organization-control-plane)
- [`packages/organization-record/`](../../packages/organization-record)
- [`packages/organization-retrieval/`](../../packages/organization-retrieval)

Deployment, backup, migration, and rollback must treat the Authority image and
its complete compatible state generation as one qualification boundary.

## Original Person upload custody

Authority retains authenticated original text notes and document files with
their selected audience and an immutable receipt. Upload-specific reads verify the
current reader, enforce that audience, and audit before release. No model
reads a note when it is saved: the per-note search hints were retired on
2026-11-08. No route searches notes any more; Ask's retrieval matches a note's
title and text. The V1 upload
route is retired; V1 originals already retained keep their Only me/Team
visibility and remain citable by Ask. Every V2 note route and every V1 document
route are retired too
([ADR-0048](../decisions/ADR-0048-retire-older-person-routes.md)), as are the
note searches `POST /v3/person/updates/search` and
`POST /v2/person/projects/context/search` (2026-11-11); documents uploaded as V1
are read through the V2 document routes. Uploads remain in
protected Authority custody/backups; they are not appended as approved decision
records. See the [Person upload scope](../product/2026-09-21-person-update-inbox-v1.md)
for provisional transport limits and indefinite retention.
The [PC-01 persistence handoff](../product/2026-09-21-project-context-pc01-persistence.md)
describes the original V7 project storage. Authority V19 accepts only fresh
state. It stores private document drafts, revisions, and approval receipts.
The [document review pilot](../decisions/ADR-0060-private-document-reviews.md)
exposes `POST /v1/person/document-reviews` only with `ECHO_DOCUMENT_REVIEWS=1`.
Local Compose passes the operator's value. On staging, both the connector
rehearsal and the four synthetic meetings enable reviews. A draft's reply
is kept alive while the model works.

Ask is specified by [ADR-0019](../decisions/ADR-0019-agentic-ask-v1.md) as
updated by [ADR-0022](../decisions/ADR-0022-agentic-ask-only.md), on `/v7`
alone since [ADR-0047](../decisions/ADR-0047-ask-timeline.md) retired the Ask
routes before it: the `/v7` Ask and the shared evidence desk are always
composed, with no capability switch. Live
qualification is separate.

The desk owns Person authorization, the pinned retrieval snapshot and release
audits. Record coordinates are resolved through that authorized snapshot before
raw-record metadata is added. Its required ports expose the complete desk
contract; legacy Ask contracts remain separate.

The answer kernel owns request-local orchestration and budgets. Pure model
protocol and response helpers handle parsing and canonical V8 validation
(`validatePersonAnswerResponseV8`), while
the route binds the Person, desk, model and request audit. It receives no storage
handle or provider-specific implementation. Architecture tests traverse its
entire import closure to enforce that separation.

Person list and open by ref
([ADR-0024](../decisions/ADR-0024-person-list-open-and-mine-scope.md), with
the list-only Only me scope of
[ADR-0049](../decisions/ADR-0049-only-me-is-a-lock.md)) are model-free and
served outside the answer-model gate. Their enforcement and audits are in the
[served-path table](permissions.md#served-paths), and their command contract
under [Agents](../architecture/person-client-architecture.md#agents).

Historical Granola search and project-folder mappings are independent of
opt-in extraction and review; see
[ADR-0052](../decisions/ADR-0052-external-meeting-search.md) for the custody,
permission, pagination and compatibility boundaries.
