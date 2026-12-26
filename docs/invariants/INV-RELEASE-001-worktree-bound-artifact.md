---
schema_version: 1
id: INV-RELEASE-001
kind: invariant
title: Artifact identity is bound to the exact source worktree
component_ids:
  - CMP-OPERATIONS-RELEASE
created_at: 2026-08-13
reviewed_at: 2026-12-26
reviewed_ref: d5dd5c42d37b57ccccfb9b8d9c2ca77a6ec1e2da
normative: MUST
enforcement_status: partial
enforcement_scope: Person client, desktop and Authority packaging, staging release checks and client updates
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

The packaging and release checks use `tools/lib/git-env.mjs` to discard
inherited Git settings that can select another repository, worktree or index.
They check the worktree root before reading the commit. The runtime profile
can use a tracked subdirectory of that worktree.

`tests/architecture/packaging-git-env.test.ts` points Git at a second
repository. It checks that the build records the intended commit, that a
clean second repository cannot hide local edits and that the Linux package
checker compares files with the intended commit.
