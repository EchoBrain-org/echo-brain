# Architecture decision records

Architecture decision records preserve why an important, expensive, risky, or
hard-to-reverse choice was made.

## Lifecycle

1. Create an ADR as `proposed` when the alternatives and tradeoffs are ready
   for review.
2. Mark it `accepted` or `rejected` after the decision, or `withdrawn` when
   what it proposes is removed before a decision, with a dated reason.
3. Do not rewrite accepted or rejected rationale to match later history. Only
   lifecycle and relationship metadata may be appended after disposition.
4. When direction changes, create a new ADR. The old ADR changes to
   `superseded` and links `superseded_by`; the new ADR links `supersedes`.
5. Use `updates` only when both records remain necessary to understand the
   current decision.

Decision status does not imply implementation or qualification. Record those
separately.

## Index

| ADR                                                                      | Title                                            | Status     |
| ------------------------------------------------------------------------ | ------------------------------------------------ | ---------- |
| [ADR-0001](ADR-0001-organization-operated-server-core.md)                | Organization-operated server-core processing     | accepted   |
| [ADR-0002](ADR-0002-external-oidc-person-sessions.md)                    | External OIDC person sessions                    | accepted   |
| [ADR-0006](ADR-0006-permission-aware-clean-v1-completion.md)             | Permission-aware clean V1 completion             | accepted   |
| [ADR-0007](ADR-0007-lean-layer-4-answer-composition-v1.md)               | Lean Layer 4 answer composition V1               | accepted   |
| [ADR-0008](ADR-0008-echo-hosted-authority-by-default.md)                 | ECHO-hosted Authority by default                  | accepted   |
| [ADR-0009](ADR-0009-retained-authority-data-volume-boundary.md)          | Retained Authority data-volume boundary          | accepted   |
| [ADR-0010](ADR-0010-disposable-related-atom-projection-v1.md)           | Disposable related-atom projection V1            | superseded |
| [ADR-0011](ADR-0011-bm25-lexical-scoring-v1.md)                         | BM25 lexical scoring V1                          | accepted   |
| [ADR-0012](ADR-0012-person-public-response-privacy.md) | Person public response privacy and internal release witnesses | accepted |
| [ADR-0013](ADR-0013-project-context-v1-contract.md) | Project context V1 contract | accepted |
| [ADR-0014](ADR-0014-unified-source-ingestion-and-document-custody.md) | Unified source ingestion and project-owned document processing | accepted |
| [ADR-0015](ADR-0015-global-and-project-scoped-person-ask.md) | Global and project-scoped Person Ask over authorized evidence | accepted |
| [ADR-0016](ADR-0016-organization-people-directory.md) | Organization people directory for any active member | accepted |
| [ADR-0017](ADR-0017-project-meeting-approval-v1.md) | Project audiences and explicit transcript release for meeting approval | accepted |
| [ADR-0018](ADR-0018-project-settings-v1.md) | Minimum project settings with reversible archive | accepted |
| [ADR-0019](ADR-0019-agentic-ask-v1.md) | Bounded agentic Ask and the evidence desk | accepted |
| [ADR-0020](ADR-0020-minimized-person-layer-1-record-projection.md) | Minimized Person Layer 1 record projection | accepted |
| [ADR-0021](ADR-0021-ask-reach-and-approval-owners.md) | Ask over shared transcripts, refused project choices, and confirmed action owners | accepted |
| [ADR-0022](ADR-0022-agentic-ask-only.md) | Agentic Ask is the only Ask | accepted |
| [ADR-0023](ADR-0023-reader-scoped-upload-releases.md) | Reader-scoped upload audiences and uploader-only request IDs | accepted |
| [ADR-0024](ADR-0024-person-list-open-and-mine-scope.md) | Person list, open by ref, and the mine scope | accepted |
| [ADR-0025](ADR-0025-nango-holds-slack-connection-credentials.md) | Nango holds Slack connection credentials | accepted |
| [ADR-0026](ADR-0026-jira-person-live-evidence-nango.md) | Person-bound Jira live evidence with Nango custody | accepted |
| [ADR-0027](ADR-0027-rebind-lost-nango-slack-connection.md) | Rebind a lost Nango Slack connection under the same credential handle | accepted |
| [ADR-0030](ADR-0030-personal-meeting-custody-and-review.md) | Personal Granola custody and shared in-app meeting review | accepted |
| [ADR-0031](ADR-0031-unified-meeting-approval-core.md) | One meeting approval core with optional surfaces | accepted |
| [ADR-0032](ADR-0032-stored-trigger-runs.md) | Stored trigger runs keep pointers and judgments, not outside text | accepted |
| [ADR-0033](ADR-0033-shared-open-items.md) | Open items are one shared row per affected item, seen by the decision's audience | accepted |
| [ADR-0034](ADR-0034-confluence-person-live-page-evidence.md) | Person-bound Confluence live page evidence with Nango custody | accepted |
| [ADR-0035](ADR-0035-desktop-updates-from-the-signed-feed.md) | The desktop app updates itself from the signed client feed | accepted |
| [ADR-0036](ADR-0036-person-change-check.md) | A Person change check tells the desktop what moved in their own view | accepted |
| [ADR-0037](ADR-0037-openrouter-routing-for-research-calls.md) | Research model calls skip measured bad hosts, run at temperature 0 and record the serving host | accepted |
| [ADR-0038](ADR-0038-incremental-access-check-before-model-calls.md) | The access check before a model call re-reads only new evidence | accepted |
| [ADR-0039](ADR-0039-ask-progress-names-after-the-access-check.md) | Ask streams its progress and names what it read only after the access check | accepted |
| [ADR-0040](ADR-0040-follow-ups-as-ask-evidence.md) | Follow-ups are an Ask source, seen exactly as Home shows them | accepted |
| [ADR-0041](ADR-0041-complete-lists-as-ask-evidence.md) | A complete list is Ask evidence of which items exist | accepted |
| [ADR-0042](ADR-0042-research-tool-contract.md) | Ask reads every source by what it declares, and reaches the asker's workspace | accepted |
| [ADR-0043](ADR-0043-ask-receipt-counts-what-research-looked-through.md) | The Ask receipt counts every item research looked through | accepted |
| [ADR-0044](ADR-0044-search-rebuilds-make-no-model-call.md) | Search rebuilds make no model call; the related-atom projection is removed | accepted |
| [ADR-0045](ADR-0045-ask-answer-layout.md) | An Ask answer carries its layout, and the desktop sets its type | superseded |
| [ADR-0046](ADR-0046-private-meetings-and-item-routing.md) | Meetings stay private until each item is approved to its destination | accepted |
| [ADR-0047](ADR-0047-ask-timeline.md) | Ask keeps a device-only timeline that says what changed, and answers follow-ups | accepted |
| [ADR-0048](ADR-0048-retire-older-person-routes.md) | Retire the older Person routes and fallbacks kept only for compatibility | accepted |
| [ADR-0049](ADR-0049-only-me-is-a-lock.md) | Only me is a lock on an item, Ask shows one thread per place, and Mine goes | accepted |
| [ADR-0050](ADR-0050-update-floor-only-rises.md) | The update floor only rises, and the desktop says when updates are off | accepted |
| [ADR-0051](ADR-0051-ask-answer-layout-v2.md) | The Ask writer arranges an answer from a catalog of seven blocks | accepted |
| [ADR-0052](ADR-0052-external-meeting-search.md) | Search external meetings independently of extraction and approval | proposed |
| [ADR-0053](ADR-0053-chat-answers-may-carry-cards.md) | A chat answer may carry a not-sent card, and a card no longer needs a meeting | proposed |
| [ADR-0054](ADR-0054-research-advises-the-writer-decides.md) | Research advises, the writer decides, the checker verifies | accepted |
| [ADR-0055](ADR-0055-a-limit-needs-a-reason.md) | The only limits are capability limits | proposed |
| [ADR-0056](ADR-0056-ask-threads.md) | Ask is one page of threads kept on the device, and ECHO picks the thread | proposed |
| [ADR-0057](ADR-0057-ask-memory.md) | Ask shows one conversation, threads are memory underneath, and ECHO links instead of moving | proposed |
| [ADR-0058](ADR-0058-a-project-page-is-where-ask-starts.md) | A project page is where Ask starts, not a fence | proposed |
| [ADR-0059](ADR-0059-a-task-about-a-meeting-is-filed-on-it.md) | A task Ask drafts about a meeting is filed on that meeting, and the model decides which | proposed |
| [ADR-0060](ADR-0060-private-document-reviews.md) | Review a private document change from a note | proposed |
| [ADR-0061](ADR-0061-fresh-state-for-authority-v20.md) | Authority V20 accepts only fresh state and drops storage no code reads | proposed |
| [ADR-0062](ADR-0062-sign-in-again-after-a-year.md) | A person signs in again after a year, not a week | proposed |
| [ADR-0063](ADR-0063-stable-adms-endpoint.md) | ECHO Desktop uses one local ADMS endpoint across upgrades | accepted |

The numbers ADR-0003, ADR-0004, ADR-0005, ADR-0028 and ADR-0029 stay reserved.
None of the five is in force. Their text is in git at `39db068`.

Use the [ADR template](../_templates/adr.md).
