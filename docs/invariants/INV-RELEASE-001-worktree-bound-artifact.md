---
schema_version: 1
id: INV-RELEASE-001
kind: invariant
title: Artifact identity is bound to the exact source worktree
component_ids:
  - CMP-OPERATIONS-RELEASE
created_at: 2026-08-13
reviewed_at: 2026-12-25
reviewed_ref: 4e23da4a08ffb149fbeab9ff9e4028a8f9fdbe4e
normative: MUST
enforcement_status: partial
enforcement_scope: Person client, desktop and Authority image packaging; an inherited Git environment is unguarded
failure_pattern_ids:
  - FP-RELEASE-001
---

# INV-RELEASE-001: Artifact identity is bound to the exact source worktree

## Statement

Every packaging command MUST run with its process working directory and Git
identity bound to the exact unchanged source worktree. Before install,
qualification, or publication, the artifact's embedded source identity MUST
match the external build claim.

## Scope and failure behavior

An identity mismatch quarantines the bytes. The artifact is never relabeled or
repaired after the fact. A newly built artifact resets exact-artifact
qualification.

## Enforcement and verification

`tools/pack-person-client.mjs` runs Git and the build in its own repository,
whatever the caller's working directory. It refuses uncommitted changes. After
the build it checks that the embedded `source_sha` still equals `HEAD` and that
the tree is still clean. The installer,
`deploy/release/install-person-client-clean-v1.sh`, compares the same field with
the release record. `tools/build-authority-image.mjs` checks the image label
against `HEAD`. For a release, `product/echo-desktop/scripts/package.mjs`
requires `HEAD` to be the release's `source_sha`.

One gap is open. No tool clears `GIT_DIR` or `GIT_WORK_TREE`, so an inherited
value can make Git answer for another repository. No test covers that case.
