---
schema_version: 1
id: INV-ADAPTERS-001
kind: invariant
title: Provider transport is part of the verified contract
component_ids:
  - CMP-PROCESSING-ADAPTERS
created_at: 2026-08-13
reviewed_at: 2026-12-25
reviewed_ref: 4e23da4a08ffb149fbeab9ff9e4028a8f9fdbe4e
normative: MUST
enforcement_status: partial
enforcement_scope: Slack Web API calls
failure_pattern_ids:
  - FP-ADAPTERS-001
---

# INV-ADAPTERS-001: Provider transport is part of the verified contract

## Statement

An adapter MUST verify the exact provider method, parameter placement and
encoding, credential placement, redirect policy, success envelope, and
required response object before treating a provider operation as successful.

## Scope and failure behavior

This applies to every external provider method, including methods offered by
the same provider. An `ok` envelope without the requested bounded object fails
closed and must not produce authorization-grade evidence.

## Enforcement and verification

For Slack, `providers/slack/server/test/shared/slack-web-api-v1.test.ts` pins
the HTTP method, the parameter placement, the bearer header and the refused
redirect of each request encoding.
`providers/slack/server/test/processing/adapters/shared/slack/slack-web-api-client.test.ts`
pins the object that `conversations.open` and `conversations.history` must
return. `slack-web-api-client.ts` sends `bots.info` as a GET and checks the
returned bot, but no test pins that request. A future provider needs the same
kind of tests and a sanitized real-provider probe before qualification.
