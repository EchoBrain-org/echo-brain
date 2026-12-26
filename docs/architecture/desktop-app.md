# Desktop app

**Status:** Current. Verified against `origin/main` at
`aa92138e4a7d8386b2ff51a95c7d2f82e86236be` (2026-10-30); updated 2026-11-08
for the lean-down (the Authority starts impact checks on check-in).

The desktop app (`product/echo-desktop`) is how team members use ECHO. It is an
Electron app with its own package and `node_modules`; it is not a root
workspace. It contains no Authority logic: every read and write goes through
the built Person client, which it runs in-process. This page maps its
processes, call path, local state and background work. The
[system overview](overview.md) places it in the whole system; the
[desktop README](../../product/echo-desktop/README.md) covers building,
packaging and running it.

## Processes

```mermaid
flowchart LR
  renderer["Renderer<br/>Preact app, one store"] -- "rpc via preload" --> main["Main<br/>window, tray, IPC broker"]
  main -- "host methods" --> host["Host<br/>utility process"]
  host -- "argv in, JSON lines out" --> client["Person client<br/>dist/composition.js"]
  client -- "HTTPS" --> authority["Authority"]
  main -- "notifications, updater" --> os["macOS or Linux"]
```

| Process | Code | Responsibility |
| --- | --- | --- |
| Main | `src/main/main.ts`, `src/main/update.ts` | Window, tray menu, global shortcuts, the single-instance lock, the `app://echo` page protocol with its content security policy, the IPC broker, file handles, system notifications, the host supervisor, the updater, `desktop.log`. Main never reads the session. |
| Host | `src/host/host.ts`, `cli.ts`, `views.ts`, `ask.ts`, `timeline.ts`, `session.ts` | An Electron utility process and the only process holding a token. It imports the Person client's `dist/composition.js` and `dist/session-store.js` and runs `runPersonClientCli(argv, deps)`, exactly as `person …` would, then turns the last JSON line into a token-free view model through `organization-api` validators. |
| Preload | `src/preload/preload.ts` | Exposes `window.echo = { rpc, on, dropFile }` through `contextBridge`. The renderer is sandboxed, context-isolated and has no Node access. |
| Renderer | `src/renderer/` | One Preact app (`main.tsx`), one store (`store.ts`), screens in `screens/`, and pure rule modules such as `answer`, `timeline`, `needs`, `freshness` and `format`. |
| Shared | `src/shared/protocol.ts`, `query.ts`, `folders.ts` | The whole IPC contract (host methods, main methods, events and their guards) and rules both sides apply. |

## The call path

1. The renderer calls `rpc(method, params)`.
2. Main's broker accepts it only from the app's own main frame, only as plain
   JSON up to the Authority's 1 MiB Person request bound (4 MiB for `timeline.put`
   and Copy answer, which carry one whole answer), and only for an allowlisted
   method. Main answers its own methods (dialogs, clipboard, menus, notices,
   updates) and forwards host methods, swapping file handles for paths on the
   way. Dropped files use a separate channel with the path read from a real
   `File`.
3. The host refreshes the token first when it would expire during the call and
   passes the page's account with every account-scoped command as the client's
   pin (`--expected-membership-id`, `--expected-authority`). The client sends
   nothing when another account, or none, is signed in, and withholds a result
   if the account changed while it ran; the host runs no `person status`
   around the command.
4. The Person client talks HTTPS to the Authority, for example
   `POST /v7/person/ask`, `POST /v1/person/runs`, `GET /v1/person/changes` and
   `GET /v2/person/projects`.
5. Host notices (`signin.phase`, `ask.progress`, `open-external`) return to
   main, which relays them to the renderer or opens HTTPS links itself.

In a packaged app the Person client comes from
`resources/person-client/package/dist/`, extracted from the release's exact
client tarball. In development it is `src/product/person-client/dist` in the
checkout. The renderer may import `organization-api` for types only, because
the package pulls `node:crypto`; where the page needs an API rule it keeps a
copy that a unit test proves equivalent.

## Screens

| Screen | Code | What it is for |
| --- | --- | --- |
| Home | `screens/home.tsx`, `screens/altitude.tsx` | What needs you, grouped by kind, then your projects; zoom into a project or a person. Home always opens at its top. |
| Decision | `screens/decision.tsx`, `card.tsx`, `impact-card.tsx` | Approve a meeting, route each item, see its impact checks |
| Ask | `screens/ask.tsx` | Question bar, chronological conversation for the selected scope, inline clarification and expandable sources below each answer |
| Project | `screens/project.tsx`, `items.tsx`, `project-settings.tsx`, `people.tsx` | The project feed, settings, Tools mappings and members |
| Only me | `screens/only-me.tsx`, `only-me-row.tsx` | Items locked to you |
| Follow-ups | `screens/follow-ups.tsx` | Follow-up lists and the item page |
| Reader | `screens/reader.tsx` | Any item by reference |
| Capture | `screens/compose.tsx`, `project-picker.tsx`, `new-project.tsx` | Notes, documents and new projects |
| Tools | `screens/tools.tsx`, `meetings.tsx` | Personal connections and Granola meetings; Slack is labeled for approval notifications |
| Organization | `screens/organization.tsx` | People and invitations, for owners |
| Sign-in | `screens/signin.tsx`, `account.tsx` | Invitation or returning sign-in, sign-out |

**Escape** closes one thing at a time (`escape` and `back` in `main.tsx`): an
open source, the text in the Ask bar, a sheet, Capture, the answer, a follow-up,
the reader, and then the page, which returns to Home. Back to a list keeps its
scroll position. Closing Capture keeps the draft while the app runs. Capture
cannot be closed while a save is in flight.

Ask takes one question at a time. While an answer is running, or while this
account's saved Ask history is still loading, a new question is not sent and does
not replace the running one.

While another app is in front, ECHO covers the page. Home, a decision, a
project, Only me, follow-ups and a follow-up's page, an answer, an opened item,
Tools and People & invites show only the word ECHO. The text in the Ask bar and
any toast are hidden with it. The sidebar's project rows stay, so a file can
still be dropped on one. The actions of a covered page are blocked, and live
reads of connected tools wait. The change check keeps running. When ECHO is in
front again, the page comes back and is read again. An answer and an opened item
keep the text they showed.

A toast that confirms something goes away by itself after a few seconds. A toast
that warns that files or people may not have been saved or added stays until the
person goes to another page.

## Background work

- **Change check and notifications**
  ([ADR-0036](../decisions/ADR-0036-person-change-check.md)). The renderer's
  `freshness.ts` runs `changes.read` at sign-in, on return to the window, when
  a page opens (at most every 10 s), on wake, right after an approval, and at
  the pace the Authority sets. It re-reads only the areas that moved, decides
  what deserves a notification and asks main to show it. A click sends
  `notice.open` and brings the window forward.
- **Impact checks.** The desktop does not start them itself. After each change
  check that reached the Authority, and on Try again, it checks in with
  `person runs` `next`, and the Authority starts the person's oldest queued
  check. The Authority sets a 15 s pace while one of the person's checks is
  queued or running, so checks keep moving on any page while a person is
  signed in. A failed check waits on Home until the person retries it. Nothing
  starts once the app quits; see
  [impact checks and open items](impact-checks-and-open-items.md).
- **Ask** ([ADR-0039](../decisions/ADR-0039-ask-progress-names-after-the-access-check.md),
  [ADR-0047](../decisions/ADR-0047-ask-timeline.md),
  [ADR-0051](../decisions/ADR-0051-ask-answer-layout-v2.md)). `ask.run` builds
  `person ask --question … --progress --expected-membership-id …
  --expected-authority …`, forwards each progress line tagged with the page's
  cancel id, renders the answer in the blocks the writer arranged it in, and
  keeps each turn with `timeline.put`. Answer layout v1
  ([ADR-0045](../decisions/ADR-0045-ask-answer-layout.md)) and the plain
  answer are retired. `timeline.read` first deletes the files of every other
  account. The timeline file is version 2: the read finds no turns in the
  account's own file of another version, and the next question keeps that file
  aside as `<digest>.unread.json`. A turn the page cannot show stays in the
  file. Opening an old turn runs `ask.check`, a content-free check that its
  sources are still readable.

  The renderer shows all turns in submission order for the selected scope
  (Home or one project). Topics link related turns in the account file.
  The Ask title opens a searchable list for choosing a conversation.
  Before research starts, the renderer saves the pending question with
  `timeline.put`. A retry, clarification or completed answer updates that turn
  by ID, so an interrupted question can be resumed in place.

  Only completed turns supply research context. An explicitly opened turn
  anchors the next question. Otherwise the desktop selects recent context and
  offers the resolver other topics from the same scope. It marks an implicit
  context at least seven days old, or a topic picked automatically from another
  conversation, with `previous.candidate`. The resolver can continue a named
  subject directly or ask for clarification in the transcript when choosing a
  subject would change the research. Each turn records the IDs that informed
  its request in `carried`. Before reusing model-written wording, the desktop
  checks that the contributing turns and their sources are still readable.
  If that check fails, it sends the person's own words. [Ask memory milestone](../product/2026-11-24-ask-memory-v1.md#november-27-milestone)

## Updates

Only release packages update themselves
([ADR-0035](../decisions/ADR-0035-desktop-updates-from-the-signed-feed.md),
[ADR-0050](../decisions/ADR-0050-update-floor-only-rises.md)). Main loads the
updater from the embedded Person client, checks 10 s after start and every 10
minutes (the client's own gate contacts the feed at most hourly), and shows the
result in the sidebar's update row. Each launch re-offers the release
identity's bootstrap, so the floor only rises and a different publisher shows
"Updates are off". Installing is refused while a save or project change is
unresolved.

- **macOS:** stages and verifies the signed `ECHO.app` on the same volume,
  quits, and a detached helper swaps the bundles.
- **Linux:** stages the `.deb` and feed; `pkexec` runs a root helper that
  verifies again, then reinstalls with `apt-get`.

## Local state

| What | Where |
| --- | --- |
| Person session | `~/.local/share/echo-brain/person/`, owned by the Person client |
| Ask timeline | `<person dir>/ask-timeline-v1/<digest>.json`, one file per account, every turn kept, each with the thread it belongs to, until the file would pass what the runtime can read back as one string (then the oldest go), deleted at sign-out |
| Updater state | `<appData>/ECHO/desktop/updater/` |
| Chromium data and log | `<appData>/ECHO/chromium`; `<userData>/logs/desktop.log` (codes only, rotated at 1 MiB) |
| Renderer conveniences | Three `localStorage` keys: sidebar open, last Authority, projects seen |
| Document review links | One `localStorage` key per account (`document-reviews.ts`) for the [private document pilot](../decisions/ADR-0060-private-document-reviews.md): review links and pending request IDs, so a person can check an interrupted save. The Authority owns the draft and the document versions. |

## Tests

Unit tests (`test/unit`, Vitest) cover the pure rules and the host. The
Playwright suite (`test/e2e`) launches the real app against a stateful fake
Authority (`test/fixtures/authority.ts`). The separate `desktop-app` CI job runs
typecheck, unit tests, Playwright, packaging with its release leak check, and a
packaged smoke test on macOS arm64 and Linux x64. The root `npm run check`
reaches part of the desktop: `tests/architecture/ask-progress-roundtrip.test.ts`
imports the host's client runner, Ask reader and views and the renderer's
progress, openers and store, and root `tsc` typechecks that test. Removing or
renaming one of those exports breaks the root check.

See also: [Desktop app component](../components/desktop-app.md),
[Person client architecture](person-client-architecture.md).
