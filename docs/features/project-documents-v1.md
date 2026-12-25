# Project documents V1

Status: source-tested. Release acceptance is a separate claim, and no [qualification record](../qualification/README.md) covers this feature yet. This feature adds file custody and retrieval without approving document contents as decisions. The accepted extension to the earlier text-only scope is [ADR-0014](../decisions/ADR-0014-unified-source-ingestion-and-document-custody.md). The subsequent [global/project Ask](global-project-ask-v1.md), authorized by ADR-0015, now answers from usable extracted document evidence with source citations.

The [upload projects and sharing](upload-projects-and-sharing.md) feature
extends admission to several projects with a separate sharing page, V2 document
reads and a V9 storage baseline. The V1 routes described here are retired
([ADR-0048](../decisions/ADR-0048-retire-older-person-routes.md)). Documents
uploaded as V1 stay readable through the V2 routes and keep their single
project link; that singleton behavior does not apply to V2 uploads.

## User behavior

Attach UTF-8 text/Markdown, PDF or Word `.docx` files up to **25 MiB (26,214,400 bytes)**. The app retains an immutable file snapshot for submission and retries. Notes continue to use the existing text editor. Legacy Word `.doc` and OLE-encrypted Word containers are unsupported. File extension and detected container must agree.

An upload receipt means the original was saved with its filename, title, byte count and SHA-256. Text extraction is a separate state: extracting, ready, partial, no text, encrypted, malformed, limit exceeded, timed out, unsupported or unavailable. Failed extraction leaves the original downloadable. Scanned PDFs need OCR, which this version does not provide.

Hardware, Software and QA participants can discover authorized documents in their project, search extracted text, read bounded pages with page/paragraph anchors, and download the original. A new extraction status refreshes the same document. `person open` reads a document's metadata and text page in one server read, so they always agree.

Audience and project association have separate controls. An uploader who can read the document and belongs to a target project may link it after upload. An uploader or current project lead who can read it may remove that link. A second project association conflicts: remove the existing link before linking another project. Association changes never edit the original or its audience, and an uncertain mutation retains its exact request for retry. Metadata reports the current association; the immutable full upload receipt retains the initial association. Recovery must not mistake a valid later link change for a changed original.

## Who can read an upload

Where an upload is filed and who can read it are two separate facts, for notes
and for files.

- **Filing.** An upload can be filed in no project, one project or several.
  Filing grants no access. An Only me upload that is filed in a project stays
  invisible to every other member.
- **Audience.** The audience is Only me, the organization (`team`), one project,
  or several projects. Several projects means everyone who is in at least one of
  them now, so a reader who leaves one keeps access through another.
- **Only me** is bound to the uploader's membership. A person who leaves and
  joins again has a new membership and does not get the earlier uploads back.
- **Capture** files the upload in the ticked projects and uses the same projects
  as the audience, unless the Only me lock is on
  ([ADR-0049](../decisions/ADR-0049-only-me-is-a-lock.md)).
- **What a reader sees.** A read names only the audience projects that the
  reader belongs to now, and one such project reads as a one-project audience.
  The reader cannot tell that the audience has others. Only the uploader sees a
  document's request ID
  ([ADR-0023](../decisions/ADR-0023-reader-scoped-upload-releases.md)).

## Admission and retry

New notes use `/v3/person/updates` and new files use `/v2/person/documents`.

- One upload makes one original, however many projects it is filed in. Admission
  checks every named project, then saves the original, its links, its audience
  and its receipt in one transaction.
- `association_project_ids` is a sorted list without repeats, and it can be empty.
  The `projects` audience takes `project_ids`, a sorted list of at least one ID.
  No count limits either list at upload. Afterwards, an upload that has 20 links
  takes no more (`conflict`).
- A new upload, audience or link can name active projects only. A retry of an
  upload that was accepted before a project was archived still returns its
  receipt. See [Project settings V1](project-settings-v1.md).
- A retry must repeat the request ID, the content and the choices. A request ID
  that comes back with anything else conflicts.
- The receipt keeps the projects named at upload. Status names them only while
  the uploader still belongs to every one of them, and otherwise returns the
  minimal saved proof. Metadata names the current links.

## Permissions and custody

Only me, organization (`team`) and project audiences remain independent of project association. Reads opened inside a project require both a current project grant and association with that project, in addition to the audience check. Global retrieval follows the audience independently. Current authorization is rechecked and a minimized audit committed before response release. Request replay is scoped to the uploader's exact organization membership tenure and commits the entire immutable payload. Request IDs share the Person mutation namespace, so reusing an ID for another operation conflicts.

Accepted shared documents remain in Authority custody. A contributor's departure does not cancel pending `team` or `project` extraction, delete shared originals or remove derived context. New authorized project members can read associated historical material; removed members cannot. Private `only_me` processing retains its contributor-tenure eligibility and association does not change that policy.

After losing project access, the uploader's still-active original membership may recover a minimal `echo-person-document-saved-v2` receipt. It contains schema/kind, request ID, document ID, receipt time and saved state, without title, filename, audience, project IDs or bytes. `status-v2` and an exact V2 upload replay can return that proof without restoring content access, for a document stored as V1 too.

Since V8, the Authority baseline separates immutable metadata, original BLOBs, extracted chunks, work state, associations, receipts and audits. Lists and searches never load original BLOBs. Original admission, quota accounting, receipt and initial extraction work commit together. The retained-item count caps remain shared across notes and documents: **100 originals per membership**, **1,000 per organization**. Document bytes have separate caps of **250 MiB per membership** and **25 GiB per organization**. Filling the document byte budget does not prevent small editor notes; the shared item count still applies. A rejected document returns `quota_exceeded` (HTTP 409); legacy note count-cap errors retain their existing `rate_limited` contract. These are retained-corpus limits, not rolling rate limits; this version has no deletion or quota-reset command.

Document search uses an opaque continuation bound to its account and query with the last returned sort key. New uploads do not shift an offset and repeat earlier results. Text pages use bounded chunk ordinals tied to the original and extractor. Continuation never grants access; each page applies current authorization again.

## Shared source processing

One `PersonSourceAdapterV1` pulls accepted documents from the Authority inbox through `SourceAdapterV1<TContent>`. The same `pullAndAdmitSourceBatchV1()` boundary also admits meeting content through `MeetingSourceBridgeV1`. Format-specific parsers sit behind the Person adapter; they are not separate source identities.

Shared metadata is split across `authority_sources_v1` (organization-scoped identity and custody), `authority_source_revisions_v1` (immutable capture/provenance and hashes), `authority_source_contents_v1` (typed domain content) and `authority_source_representations_v1` (versioned derived output). The document source contains a descriptor referencing its retained original; byte custody stays in the document original table. The versioned representation retains canonical derived evidence separately from the document read/search rows. This intentionally duplicates bounded extracted text (up to 2 MiB plus JSON encoding overhead per document) so shared source provenance is self-contained; replacing it with immutable content references is a future storage optimization. Contributor principal and membership are provenance, not ongoing processing credentials. Authority supplies custody and access-policy references separately from source content.

The worker automatically extracts supported text and populates authorized document search. Its source policy is `on_request`: it does not automatically infer decisions/actions, send source text to a decision model or create approval cards. This version does not provide a new request-driven analysis endpoint. The existing meeting workflow retains its explicit automatic analysis policy, and original/Ask read paths remain distinct.

Malformed retained editor notes receive an immutable, content-free failed-admission disposition, so one invalid row cannot block later notes. The worker emits bounded stage/error codes without source text or raw exception messages, backs off when idle, and wakes for new document uploads. Notes admitted while idle can wait up to five seconds for this internal step; their direct reads are already available. Admission replay is separate from processing completion. A worker can resume an accepted revision after interruption without creating a second source. Derived output references the exact original revision and extractor version; richer future extraction must create a new representation instead of replacing evidence. Notes stored under the note-editor `/v2/person/updates` contract also enter the shared Person source through server pull without a model, and their existing read indexes remain available; only its search route is still served ([ADR-0048](../decisions/ADR-0048-retire-older-person-routes.md)), for released desktops until a later release, and the per-note search-hint enrichment was retired on 2026-11-08. As of 2026-09-26 the client-less `/v1/person/updates` route and its search-hint worker are retired. V1 notes already retained stay in custody, enter the shared Person source the same way, and remain citable by Ask.

## Extraction and transfer limits

Word container identification at admission accepts at most 2,000 archive entries. Extraction uses an isolated, serialized worker with a 30-second deadline. It retains up to 2 MiB of UTF-8 text, processes up to 500 PDF pages, and bounds DOCX archives to 2,000 entries and 128 MiB expanded data before XML parsing. Text chunks carry original/extractor provenance and one-based page or paragraph anchors. Consecutive text lines and Word paragraphs are packed into chunks of at most 3,072 UTF-8 bytes; the anchor identifies the first paragraph in the chunk. PDF chunks stay within a page. Packing preserves the exact extracted text and avoids exhausting the 4,096-chunk budget on short lines. Partial output identifies limits reached or Word content the parser omitted. External relationships, scripts and network fetching are disabled.

Transient `unavailable` and `timed_out` results retry automatically after one second and then two seconds, with at most three claims in total. Expired leases consume the same attempt budget. The final failed result remains explicit and the original remains available to authorized readers. Terminal evidence is not rewritten, and this version has no manual re-extraction command.

Binary upload/download use dedicated routes, never base64 bodies or CLI stdout. Upload metadata is canonical JSON encoded as base64url in `x-echo-document-metadata`; the original is a streamed `application/octet-stream` body with exact Content-Length and SHA-256. At most two uploads transfer at once. At most two original downloads may retain output buffers until completion or disconnection. Both directions allow up to ten minutes for transfer, with a 60-second inactivity timeout at the Authority. Native upload/retry/download commands allow twelve minutes for transfer plus startup, snapshot and session overhead. These remain absolute bounds, so arbitrarily slow links are not guaranteed to complete. The Authority reads each upload into one memory buffer of its declared length, so two slow uploads hold up to 50 MiB while they arrive. The document store checks the digest when it saves an original, when it reads one for download and when it claims one for extraction, and the extraction worker checks it again. The HTTP route checks the length only. Metadata/search responses remain at most 32 KiB; extracted-text responses at most 24 KiB. Existing V1/V2 note body bounds remain unchanged. Node’s server-wide request deadline is ten minutes to admit these transfers; header timeout stays at sixty seconds, and ordinary CLI calls retain their fifteen-second timeout.

## CLI and local recovery

The CLI uses `echo-brain person documents`:

| Command | Behavior |
| --- | --- |
| `upload-v2 --file …` | Captures and submits an immutable original with selected audience and association. |
| `status-v2 --request-id …` | Returns current authorized metadata or the minimal saved proof. |
| `search-v2` | Lists or searches authorized documents; project context is selected with `--project-id`. |
| `download-v2 --document-id … --out …` | Verifies bytes/hash and atomically installs a file without overwriting an existing destination. |
| `associate --document-id … --project-id … --request-id …` | Adds a project link without changing audience. |
| `dissociate --document-id … --project-id … --request-id …` | Removes the specified link without deleting the original. |
| `pending` | Lists this account's retained local upload requests without a network call or exposing original filesystem paths. |
| `retry --request-id …` | Resends the exact retained bytes and metadata, including after restart or original file deletion. |
| `abandon --request-id …` | Explicitly removes local retry material only; the Authority outcome is unchanged. |

`person open --ref document:<document-id>` reads a document's extracted text,
paged, under current access
([ADR-0024](../decisions/ADR-0024-person-list-open-and-mine-scope.md)). The V1
`upload`, `status`, `read`, `search` and `download` commands and `read-v2` were
retired from the CLI on 2026-09-30, and every `/v1/person/documents` route
from the Authority on 2026-10-25
([ADR-0048](../decisions/ADR-0048-retire-older-person-routes.md)). Documents
uploaded as V1 are read through the V2 routes, and `associate` and
`dissociate` use the V2 routes too.

Unknown upload outcomes retain the bounded account-scoped immutable request snapshot. Matching full or minimal saved receipts reconcile it. A snapshot an older client kept from a V1 upload cannot be resent: `pending` lists it as unreadable, and `abandon` removes it. Abandoning local recovery cannot cancel a server save; retain the request ID and check `status-v2` or `search-v2` before starting a new upload. A definitive first-attempt rejection fails that queue item and continues to the next; an earlier uncertain attempt remains recoverable. Known input/quota/snapshot rejections remain distinct from an unknown mutation outcome.

While it runs, the desktop app offers **Check status**, **Try again** and **Start over** for an unconfirmed upload, where Start over abandons this computer's kept copy of the file, and **Try again** or **Dismiss** for an unconfirmed link change. It keeps that record in memory only, so after a quit or crash it does not offer them again; `pending` and `retry` above still reach the kept upload copies. See the desktop app's [known gaps](../product/2026-09-24-electron-desktop-known-gaps.md).

## Staging and validation

Historical SQL remains in Git history. New bootstrap uses the current fresh-state Authority baseline (see the [operator playbook](../operations/PB-OPERATIONS-001-authority-operator-lane.md)). The founder confirmed the staging data is disposable and there are no live users, so retaining or migrating its old data is not a prerequisite. A fresh environment at the current baseline is the target through the existing operator lane; ordinary startup must never reset state implicitly.

The optional offline V7-to-V8 copier was later removed with the other pre-V10 lanes, since current releases accept only fresh state at the current baseline. Exact candidate release, matched client/Authority installation and a bounded live rehearsal remain required.

Focused proofs cover larger Markdown, exact-limit rejection, real PDF/DOCX extraction, byte-exact download, immutable retry, shared-custody departure, new-member history, private association, minimal receipt recovery, keyset continuation, cross-operation request conflicts, project scope, bounded extraction, restart leases and interrupted transfer. Link/video capture, OCR, legacy `.doc` and cross-document semantic analysis remain outside this release; document Ask shipped separately with [global/project Ask](global-project-ask-v1.md).
