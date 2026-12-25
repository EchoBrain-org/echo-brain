---
schema_version: 1
id: CMP-CATALOG
kind: component-index
title: Component catalog
owners:
  - unassigned
component_ids:
  - CMP-MEETING-PROCESSING-CORE
  - CMP-PROCESSING-ADAPTERS
  - CMP-PERSON-CLIENT
  - CMP-DESKTOP-APP
  - CMP-IDENTITY-ACCESS
  - CMP-ORGANIZATION-AUTHORITY
  - CMP-PERMISSIONS
  - CMP-PROTOCOLS-CRYPTO
  - CMP-OPERATIONS-RELEASE
created_at: 2026-08-13
reviewed_at: 2026-09-27
reviewed_ref: 83c8eb63aed78ba760678294ecf7fef863743e06
---

# Component catalog

Components are the primary navigation layer. They map responsibilities and
data authority to source code, interfaces, cross-cutting records, operations,
and qualification proof.

| Component | Primary source | Responsibility |
| --- | --- | --- |
| [Meeting processing core](meeting-processing-core.md) | `packages/organization-processing/src/core/` | Provider-neutral meeting processing rules and ports |
| [Processing adapters](processing-adapters.md) | `providers/` | Provider-specific sources, processors, approval surfaces, and identity links |
| [Person client](person-client.md) | `src/product/person-client/` | Thin Person CLI and private session state |
| [Desktop app](desktop-app.md) | `product/echo-desktop/` | The Electron app people use; runs the Person client in-process |
| [Identity and access](identity-access.md) | Person client plus Authority | Person sessions, membership, and revocation state |
| [Organization Authority](organization-authority.md) | `services/organization-authority/`; `packages/organization-{control-plane,record,retrieval}/` | Organization identity, policy, record, retrieval, and API authority |
| [Permissions](permissions.md) | cross-cutting | Approval, admission, visibility, and read authorization |
| [Protocols and cryptography](protocols-crypto.md) | `packages/*` | Signed documents, canonicalization, identifiers, and HTTP contracts |
| [Operations and release](operations-release.md) | `deploy/`, `tools/`, `.github/` | Build, qualification, deployment, backup, restore, and release |

The workspace list in the root [`package.json`](../../package.json) is the
machine-readable inventory for package, provider, service, and Person-client
workspaces. `npm run check:docs` requires every workspace to remain reachable
from this catalog.

## Provider and inward workspaces

The shared implementation packages are `packages/organization-processing` and
`packages/organization-authority-kernel`. Provider ownership is physical:

| Workspace | Scope |
| --- | --- |
| `providers/openrouter` | OpenRouter processing, generation and model vocabulary |
| `providers/granola` | Person-bound Granola MCP connection, live historical meeting search, independent project-folder mappings, opt-in extraction source and normalizer |
| `providers/jira` | Person-bound Jira Nango connection store and HTTP application, and gated live reader; [authentication and support boundary](../../providers/jira/README.md) |
| `providers/jira/client` | Jira connection wire contracts and shared Person tool commands; no server dependencies |
| `providers/shared` | Reusable Nango [personal connection lifecycle](../architecture/connector-contracts.md#reusing-the-personal-connection-lifecycle), local ownership state, HTTP routes, and bounded JSON transport; product grants and readers remain separate |
| `providers/confluence` | Person-bound Confluence connection, project-space mapping, live page discovery and section reader; no retained page content |
| `providers/confluence/client` | Confluence connection and project-space wire contracts and Person tool commands; no server dependencies |
| `providers/synthetic-demo` | Fixed synthetic source, the staging synthetic personal meeting provider and the extraction evaluator |
| `providers/slack/client` | Client contracts and Person commands |
| `providers/slack/server` | Server identity, the approval presenter and click handling, connection/setup and assets |
