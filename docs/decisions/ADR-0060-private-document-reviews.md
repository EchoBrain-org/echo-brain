---
schema_version: 1
id: ADR-0060
kind: decision
title: Review a private document change from a note
component_ids:
  - CMP-ORGANIZATION-AUTHORITY
  - CMP-PERSON-CLIENT
  - CMP-DESKTOP-APP
created_at: 2026-12-21
reviewed_at: 2026-12-21
reviewed_ref: 82c6f55f3e55edaefa90f10239c8992a3cd9b0ee
status: proposed
supersedes: []
superseded_by: []
updates: []
---

# ADR-0060: Review a private document change from a note

## Context and options

A person who records a change in a note has to find the matching line in a
document and copy the change by hand. Asking a model to edit a file directly
would give it control over both the target and the write. The pilot separates
those decisions. The person chooses the file and approves the exact change.
Echo edits only the private copy it holds. Whether that copy should become
the official document remains open.

## Decision and consequences

1. Start with an **Only me** note and one unfiled private Markdown upload.
   **Prepare draft** sends the note and the entire file to Echo's hosted
   model. The document task uses the existing research engine. It can read
   only those two inputs. An incomplete read stops the proposal.
2. Show the original line and its replacement. The line must occur exactly
   once. A correction creates a new draft and invalidates the old approval
   token. Discard leaves the file unchanged.
3. On approval, Authority checks the owner, note, draft, and current document
   revision in one transaction. It stores a new immutable upload and a
   receipt. Repeating the same request returns the recorded result. A reader
   can verify the saved text even after another version becomes current.
4. Undo writes the previous bytes as another version. It requires storage
   quota and a current, unfiled revision. Restoring identical bytes never
   revives an old approval. Search and lists show the current version.
5. A finished review can be closed to start another on the same note.
   Closing ends Undo for that save and keeps the saved version.
6. Research in a new Ask reads only the current version. An earlier Ask
   answer still reads the exact version it cited, which stays its owner's.
   Updating a document therefore does not hide that answer.
7. Preparing a draft waits on a model. Once the model is asked, the reply
   starts at once and carries a comment every 10 seconds, then the reply
   itself. A proxy that drops a silent response after 100 seconds
   ([ADR-0022](ADR-0022-agentic-ask-only.md)) cannot lose the draft.
8. If a save or Undo ends without a confirmed outcome, the desktop asks
   Authority what stands and shows it. It does not send the change again.

The pilot supports one line per change and files up to 16 KiB. The line
rule lets the reviewer check one exact replacement. A line is non-blank
text without a line break, and one rule decides that for the model, the
service and the API. A file may hold any character a Markdown upload
accepts. The size limit is a pilot constraint, separate from the model's
actual context budget. Revisit both limits under
[ADR-0055](ADR-0055-a-limit-needs-a-reason.md) before wider use.
Test whether reviewing representative changes saves time over editing by hand.

## Migration, rollback, and evidence

Authority V19 requires fresh state even when the pilot is off. Keep existing
V18 data with its matching release. Neither version opens the other's state.
Use a separate fresh instance for trials. Turning off
`ECHO_DOCUMENT_REVIEWS` on Authority and desktop stops further reviews and
preserves saved versions. It does not revert the schema. The base Compose
profile passes the operator's own `ECHO_DOCUMENT_REVIEWS` to Authority, which
serves the local lane. The staging overlay sets it with the reviewed
connector rehearsal. The desktop reads it from its own environment.

The [Authority tests](../../services/organization-authority/test/person-document-reviews-v1.test.ts)
exercise SQLite, access checks, stale approvals, and retry after restart.
The [desktop tests](../../product/echo-desktop/test/e2e/document-review.spec.ts)
drive Electron with a simulated Authority. These checks use synthetic data.
Hosted model quality and live release qualification remain open.
