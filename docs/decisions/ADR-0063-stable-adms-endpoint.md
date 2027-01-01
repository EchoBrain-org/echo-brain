---
schema_version: 1
id: ADR-0063
kind: decision
title: ECHO Desktop uses one local ADMS endpoint across upgrades
component_ids:
  - CMP-DESKTOP-APP
created_at: 2027-01-01
reviewed_at: 2027-01-01
reviewed_ref: dfea3ac00adbf68ac859c5f673e9cc994d8619ec
status: accepted
supersedes: []
superseded_by: []
updates: []
---

# ADR-0063: ECHO Desktop uses one local ADMS endpoint across upgrades

## Context and options

Two ADMS builds on different ports can each answer a review request while
showing different folders and history. Picking the first service that replies
could send a private note reference to the wrong workspace. Assigning a new
port to each release also makes every upgrade a Desktop configuration change.

## Decision and consequences

Use one ADMS service at `http://127.0.0.1:8847/review` for normal use. Keep
the address stable across upgrades and rollbacks. Reserve `DRIFT_PORT`
overrides for deliberate tests with isolated ADMS state. ECHO never scans
for another listener, starts a second ADMS, or changes ADMS state directories.

Desktop requires the local review switch and the signed-in organization's
`adms` permission. An Ask handoff first saves the chosen excerpt in **Only me**.
For a saved note, Desktop verifies private access, checks the organization
again and probes the exact loopback URL. A direct HTTP 200 with
`ADMS-Review: 1` and `ADMS-Native-Review: 1` signals native compatibility. These markers cannot establish
the service's identity. A missing or incompatible service stops the handoff.

Desktop rechecks the account and posts a note reference, account fingerprint
and a bounded review action to `/echo/review`. This runs in the main process
and returns structured data for the native review. ADMS uses the signed-in
`echo-brain` CLI to read the note for that account. ADMS owns the draft,
approval, and write to the original file. ECHO's separate
[private upload review](ADR-0060-private-document-reviews.md) edits a copy.

Field submits explicit private requests to `POST /v1/person/native-reviews`.
One opted-in Desktop polls for the same person, checks the source and
integration again and returns the native preview. The Authority temporarily
holds the preview, which may include changed file content. It expires each
exchange after five minutes, binds replies to the claiming client and
does not replay an unconfirmed write. This pilot needs one Authority process.
ADMS owns the current draft and durable receipt. After a restart, reopen
the note to check the receipt or prepare a fresh preview. A fresh preview
needs fresh approval.

## Migration, rollback, and evidence

The ADMS operator selects the intended build and preserves its workspace
state. Changing ports does not move data. After a switch, follow the
[Desktop setup and checks](../../product/echo-desktop/README.md#connect-echo-desktop-to-adms).
Treat a port conflict as a service ownership problem. Leave a failed review
closed and retry on the same endpoint after the service is restored.

The [handoff](../../product/echo-desktop/src/main/folder-review.ts) and
[boundary tests](../../product/echo-desktop/test/unit/folder-review.test.ts)
cover the marker, private note, account and URL checks. The
[Desktop scenarios](../../product/echo-desktop/test/e2e/document-review.spec.ts)
use a simulated service. Live workspace and file checks belong to ADMS.
