---
schema_version: 1
id: INV-ADAPTERS-002
kind: invariant
title: External object identity is durable before verification
component_ids:
  - CMP-PROCESSING-ADAPTERS
  - CMP-PERSON-CLIENT
  - CMP-PERMISSIONS
created_at: 2026-08-13
reviewed_at: 2026-12-25
reviewed_ref: 4e23da4a08ffb149fbeab9ff9e4028a8f9fdbe4e
normative: MUST
enforcement_status: partial
enforcement_scope: Slack approval card delivery, with the two gaps named below
failure_pattern_ids:
  - FP-ADAPTERS-002
---

# INV-ADAPTERS-002: External object identity is durable before verification

## Statement

After a provider identifies a successful external write, ECHO MUST durably
retain that provider object identity before further verification. Verification
MUST read the authoritative stored object. A retry with an acquired reference
MUST reconcile that same object and MUST NOT create another.

## Scope and failure behavior

A response lost before any reference is acquired remains an explicit unknown
outcome governed by provider-specific idempotency, lookup, or operator
reconciliation. Exact-once delivery must not be claimed across that boundary
without provider support.

## Enforcement and verification

The Slack approval presenter
(`providers/slack/server/src/private-approval/slack-approval-presenter-v1.ts`)
posts a marker that nobody can act on, and publishes the card into it. It
records that a post is in flight before it calls Slack. After a lost reply or a
restart it looks for the marker in the direct message instead of posting again
(`slack-approval-presenter-v1.test.ts`). When it finds several markers, it keeps
the earliest and makes the others inert
(`private-slack-approval-card-poster-v1.test.ts`).

Two parts of the rule are not met:

- The presenter checks that its target is still current before it stores the
  message timestamp that Slack returned. If the target changed during the post,
  the timestamp is lost.
- No code reads a published card back. The presenter trusts Slack's answer to
  `chat.update`.
