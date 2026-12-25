---
schema_version: 1
id: INV-ADAPTERS-004
kind: invariant
title: Models select source-owned evidence references
component_ids:
  - CMP-PROCESSING-ADAPTERS
  - CMP-MEETING-PROCESSING-CORE
created_at: 2026-08-13
reviewed_at: 2026-12-25
reviewed_ref: 4e23da4a08ffb149fbeab9ff9e4028a8f9fdbe4e
normative: MUST
enforcement_status: partial
enforcement_scope: Shared LLM decision processor
failure_pattern_ids:
  - FP-ADAPTERS-004
---

# INV-ADAPTERS-004: Models select source-owned evidence references

## Statement

A model MUST select bounded identifiers for source material supplied in the
same request. Deterministic application code MUST resolve those identifiers to
canonical source evidence. A model MUST NOT author the evidence bytes stored
as provenance.

## Scope and failure behavior

A declared empty result may be valid. A nonempty result whose every reference
is invalid fails, and never becomes a successful empty extraction. ECHO holds
that meeting, because the reply may have been billed. Only an operator can
authorize another attempt. An item with no valid reference is set aside, and the
other items stay. An invalid reference cannot widen or invent evidence.

## Enforcement and verification

`packages/organization-processing/src/llm/llm-decision-processor.ts` numbers the
source units for one request and turns each cited unit into an exact slice of
its source block.
`packages/organization-processing/test/llm/llm-decision-processor.test.ts` pins
the exact slices, the set-aside item and the failed result.
`services/organization-authority/test/person-meeting-runtime-v1.test.ts` pins
that a held meeting runs again only after an operator authorizes it. Human
review still determines whether a grounded claim is semantically supported; an
identifier proves origin, not entailment.
