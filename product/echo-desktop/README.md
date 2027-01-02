# ECHO desktop

The app shares its TypeScript client, host, renderer and Electron main process
across macOS and Linux. Packages currently target macOS arm64 and Linux x64.
Windows packaging is not implemented.

The window follows the system's light or dark appearance: one theme, Signal,
in `src/renderer/styles.css`, whose single signal colour marks only what needs
you. Its type, Geist and Geist Mono (SIL Open Font License 1.1), comes from npm
and the build copies it into `build/renderer/fonts`.

## Where each part is described

[Desktop app](../../docs/architecture/desktop-app.md) maps the app's four
processes, its screens, its background work and what it keeps on the computer.
These pages hold the rules for each part:

| Part | Rules |
| --- | --- |
| Home | [Home you can zoom](../../docs/product/2026-10-29-home-altitude-v1.md) and [One place to look](../../docs/product/2026-10-30-one-place-home-v1.md) |
| Follow-ups | [Open items and Home](../../docs/product/2026-10-08-open-items-and-home-v1.md), [ADR-0033](../../docs/decisions/ADR-0033-shared-open-items.md) and, for drafts from an answer, [ADR-0053](../../docs/decisions/ADR-0053-chat-answers-may-carry-cards.md) |
| Meeting review, Capture and Only me | [ADR-0046](../../docs/decisions/ADR-0046-private-meetings-and-item-routing.md) and [ADR-0049](../../docs/decisions/ADR-0049-only-me-is-a-lock.md) |
| Ask | [Ask memory](../../docs/product/2026-11-24-ask-memory-v1.md), [ADR-0047](../../docs/decisions/ADR-0047-ask-timeline.md) for the saved conversation and [ADR-0051](../../docs/decisions/ADR-0051-ask-answer-layout-v2.md) for the answer's blocks |
| Refresh and notifications | [Desktop refresh and notifications](../../docs/product/2026-10-15-desktop-refresh-and-notifications-v1.md) and [ADR-0036](../../docs/decisions/ADR-0036-person-change-check.md) |
| A project's Tools | [Project settings](../../docs/features/project-settings-v1.md) |
| Connected folders | [Connect ECHO Desktop to ADMS](#connect-echo-desktop-to-adms) and [ADR-0063](../../docs/decisions/ADR-0063-stable-adms-endpoint.md) |
| Not built yet | [Known gaps](../../docs/product/2026-09-24-electron-desktop-known-gaps.md) |

The sections up to **Develop** hold what those pages leave out.

## Private sources in an answer

Private content carries a visible label in an Ask answer, even when the
sources are closed: **Only me**, **Approver only** or **Private**, beside each
statement and table row that uses it. An item read live from a connected tool
carries no label. **Copy** keeps the labels and puts the sources at the end of
the Markdown, so the text reads without citation numbers.

The navigation sidebar starts collapsed in Ask. Use the sidebar button to show
it. Leaving Ask restores your choice for the other pages.

## Dots for new notes

After the first activity check, a new note from your iPhone or another device
puts a dot beside its destination in the sidebar. A new dot pulses once if
the sidebar is already open and Reduce Motion is off. Dots stay still when
you reopen the sidebar or turn off Reduce Motion. Open **Only me** or the
project to clear the dot. If the destination is open, its list refreshes in place.
Saving a note on this desktop stays quiet. A note alone doesn’t increase
the Home task count.

ECHO checks at sign-in, on return to the app, and on wake. Regular refreshes
share one activity check every two minutes. The first check sets a baseline
for each destination. ECHO tracks the newest readable note time per
destination, so multiple arrivals share a dot. A newer desktop save can cover
an earlier arrival between checks.

The Person client asks for these times with
`project-activity --include-own-notes`. With an older client or Authority, the
usual project dots still work for other people's notes, documents, approved
records and follow-up changes you can read. Live Jira and Confluence edits are
excluded. Rows added since your previous project visit say **New** for that
visit.

ECHO keeps visit times per account in the window's storage. Signing out or
switching accounts clears them. A failed check leaves existing dots in place.

## Change several follow-ups at once

When an Ask answer or a recorded meeting has several follow-ups you can
dismiss, choose **Select follow-ups** to review them together. In any
follow-ups list, **Select all shown** selects the loaded follow-ups you can
dismiss under the current owner filter. Send and Dismiss act only on the
selected follow-ups that the owner filter shows. A selected follow-up that the
filter hides is neither sent nor dismissed. A meeting's list preselects drafts
that are ready to send. **Send N** counts only selected drafts ready to send.
**Dismiss N** also includes selected open tasks and drafts without owners.

ECHO stops the batch at the first failure and reports what changed. **Reopen
N** restores previously open tasks if ECHO confirmed the dismissal and the
owner and state still match. Dismissing a draft from Ask or a recorded meeting
is final. You can open **Dismissed** and send a draft from an approved record
later.

Bulk changes to open tasks need a Person client and an Authority that support
the selection check. ECHO sends the selected state, the owner and their
timestamps with each change. If the state or the owner has changed, refresh the
list and select the tasks again.

## Update a document from a note

The [private document pilot](../../docs/decisions/ADR-0060-private-document-reviews.md)
is off by default. Use a fresh Authority instance and set
`ECHO_DOCUMENT_REVIEWS=1` in both Authority and desktop. For a local
Authority, export it before `npm run authority:local`. On staging, the
Authority enables reviews for both the connector rehearsal and the four
synthetic meetings. Keep older databases on their matching release.

The [Authority integration settings](../../services/organization-authority/README.md#select-integrations-for-the-organization)
control which tools Desktop offers. For example, setting
`ECHO_INTEGRATIONS='{"adms":false}'` on the Authority keeps ECHO uploads
available while turning off connected folders and Ask document proposals.
Desktop checks the signed-in organization's settings again before handing
off a note. If the Authority cannot confirm ADMS availability, the handoff
stays closed. Use matching Desktop, Person client and Authority builds.

For a delivery, type “Slip B-02, CP01 R-210, listed 4, counted 3, 0 damaged”
in the empty Home bar. **Preview · Only me** means Enter saves one private
note and opens a connected review. In Capture, a clear private document
instruction such as “Update inventory.csv with three rollers” also offers
**Preview changes**. You can close the review and keep the note.

Both apps use the [same local rules](../document-intent.json) to recognize
instructions. A preview starts only after a matching private receipt.
Questions, ordinary notes and shared captures keep their existing paths.
To start manually, open an **Only me** note and choose **Update document**.
A private note stays eligible even when you file it in a project.

You can also start a connected folder review in **Ask**. For example, type
“Record 92 rollers in Inventory.csv and ask Pat to order eight more.”
Ask can show the inventory update and a separate task draft. For a mixed
request, confirm the proposed excerpt with **Preview changes**. A new,
explicit update command matching the entire typed request can start a preview
directly. The selected words become an **Only me** note. Retrying the same
request reuses that note. Opening an old Ask conversation never submits it.

Starting from a note offers two targets. **Connected folder** changes the original file
on your computer. **ECHO upload** changes a private Markdown file that ECHO
holds and leaves the file on your computer unchanged. ADR-0060 holds the rules
for drafts, saves and Undo on an upload. Its unfinished drafts and unconfirmed
saves or restores appear in **Needs you** on Home, so you can resume or verify
them, including after restarting ECHO.

### Connect ECHO Desktop to ADMS

Keep one local ADMS service on `127.0.0.1:8847` through upgrades and
rollbacks. [ADR-0063](../../docs/decisions/ADR-0063-stable-adms-endpoint.md)
explains the boundary. The ADMS operator owns startup, workspace selection,
data migration and recovery. ECHO uses the same address after each upgrade.

1. Sign in to the same account in Desktop and the installed `echo-brain`
   CLI. Run `echo-brain person integrations` and check that `enabled`
   includes `adms`. This shows organizational permission. Local ADMS
   availability is a separate check. There is no ADMS row in `person tools`.
2. Fully quit Desktop before changing the startup environment. Closing its
   window can leave the previous process running. For a standard macOS
   installation, start ECHO with the following command. Use the same
   invocation in a personal launcher to keep the opt-in across launches.

   ```sh
   open --env ECHO_DOCUMENT_REVIEWS=1 --env DRIFT_PORT=8847 "$HOME/Applications/ECHO.app"
   ```

   This enables the review pilot for that Desktop process, including private
   upload reviews. For an isolated test, point both apps at the same temporary
   port and use separate ADMS state. Quit and reopen Desktop normally to
   return to its default settings.
3. Check the local service without sending a note. The response must be
   HTTP 200 with both `ADMS-Review: 1` and `ADMS-Native-Review: 1`. A redirect is a failure.

   ```sh
   curl --noproxy '*' --max-time 2 -sS -D - -o /dev/null http://127.0.0.1:8847/review
   ```

   If that fails, have the ADMS operator restore the expected service on
   this port. If it passes but the folder list is wrong, check which ADMS
   workspace is active. Leave the ECHO port unchanged.
4. After an ADMS upgrade, check the running release and capabilities on
   builds that expose `/health`. This diagnostic is separate from Desktop's
   required `/review` check.

   ```sh
   curl --noproxy '*' --max-time 2 -fsS http://127.0.0.1:8847/health
   ```

   Check that `service` is `adms`, `release` matches the intended build and
   `capabilities` includes `document-review`. API version 1 can also advertise
   `excel-receiving` and `echo-receipts`. The health response describes the
   service. It cannot confirm the signed-in account or a successful save.

When `echo-receipts` is enabled, ADMS can send a completion receipt to
**Only me** after it verifies an approved change from an ECHO note. The
receipt includes the source note reference, workspace or tracker ID,
action, count, verification time and completion ID. It omits file names,
paths and contents. If delivery is pending, check the receipt in ADMS
before taking any further action. Do not repeat the file edit to retry
receipt delivery.

### Change the original file in a connected folder

Use a local ADMS installation that supports ECHO note review. Connect and
map the folder in ADMS first. Check your model and data permissions before
mapping. The pilot's standard mapping sends the folder tree, Markdown
contents, and CSV samples to Claude, even if drafting uses a local model.
The default draft model is also hosted. Run ADMS on the same computer as ECHO.
Follow the [connection checks](#connect-echo-desktop-to-adms). If ADMS
cannot find `echo-brain` on its path, its operator can set `ADMS_ECHO_CLI`
to the installed executable.

Use an ADMS build advertising `native-review-v1` with
`ADMS_ECHO_RECEIPTS=1`. A browser-only build cannot open a native review.

1. If starting from a saved note, choose **Connected folder**. A receiving
   request can go directly to its tracker. For a mapped folder, check the destination and
   model before choosing it. The model receives the note and relevant file
   contents. The original stays on the Mac.
2. Check the exact Markdown or CSV changes, or the delivery count, shortage,
   damaged units and resulting balance. Use **+** or **−** to recalculate, or
   **Edit change** to adjust any field. A fresh preview replaces the old one.
   If speech joined a part number and counts, ECHO may suggest a split
   using a unique part from the tracker. **Yes, preview** sends the proposed
   values for validation. **Edit details** lets you correct them first.
3. **Approve & save** applies the displayed changes. ADMS checks the original
   again, saves and verifies the disk result. For a multi-file change each
   file saves separately. Check any partial result before continuing.
4. If confirmation is lost, choose **Check review**. Reopening a completed
   request returns its recorded verification time. Later edits may have
   changed the file. Use a new note for a new request.

### Review from ECHO Field

Enable `ECHO_FIELD_REVIEWS=1` on one designated Desktop process in addition
to `ECHO_DOCUMENT_REVIEWS=1`. Run matching Person client, Authority and
[Field](../echo-field/README.md) builds. The Mac polls the signed-in
Authority for this account's explicit requests. Keep the Mac online.
ADMS remains on loopback. Never forward port 8847 to the phone.

Run the [document verification](../../tools/verify-documents/README.md) to
check both clients against temporary ADMS workbooks without touching your files.

## Transcribe a meeting on Mac

On an Apple silicon Mac running macOS 26 or later, a small ECHO sidebar appears at the upper-right of your screen when a supported call app or browser uses the microphone. It names the app. Choose **Start meeting** to transcribe, or dismiss it. For an ad hoc meeting, choose **Start meeting…** in the ECHO menu bar. Let participants know before starting. Allow microphone and Screen & System Audio Recording access when macOS asks. First use may download Apple's speech model for the Mac's current language.

During transcription the sidebar shows elapsed time and **End meeting**. Collapse it to a small timer and click the timer to reopen the controls. If the call app releases its mic for two consecutive checks, ECHO brings the end control forward. Choose **End meeting** to save a private summary in **Only me**. Closing the sidebar during summarization is fine. You can reopen the meeting from **Only me** to read its summary. Putting the Mac to sleep also ends capture. ECHO keeps finalized text on the Mac until the Authority acknowledges it. Retry a failed submission from the sidebar or menu bar. Remote voices share the label **Call audio**. Headphones keep the two inputs distinct. Meeting capture builds with the macOS 26 SDK or newer.

Choose **Draft tasks** in the summary sidebar or the saved meeting. Review the suggested cards, edit the task, owner, optional due date or note, and choose **Send** for each one you want. A card's line holds the task and, when more was said about it, one sentence of that context. Sending a card shares only the card: its line, owner and due date. The summary and transcript stay yours. Only me shows how many drafts and sent tasks belong to the meeting, or **No tasks found** after an empty extraction. If ECHO couldn't draft tasks, nothing is recorded: choose **Draft tasks** again. Filing a meeting in a project keeps it private. Use **Share summary copy** to make its summary readable there. Open the saved meeting to read its recap and review follow-ups below it. Each card shows the task, any supporting context, its status, and its owner.

## Develop

Use the repository's pinned Node and npm versions. The app loads the Person
client built in this checkout, so build it at the root first. From the
repository root:

```sh
npm ci
node tools/build.mjs --person-client
cd product/echo-desktop
npm ci
npm start
```

`npm start` builds the app and runs it against the test fixture Authority in a
throwaway home and app-data directory, deleted on exit; it never reads or
writes your real ECHO session. `npm start -- <mode>` selects one of the
fixture's test modes in `test/fixtures/authority.ts`: `npm start -- ask-blocks`,
for one, answers every Ask with a THERM answer in all seven blocks of answer
layout v2 (ADR-0051), and `npm start -- ask-follow-ups` answers every Ask with
one drafted follow-up (ADR-0053).

`npm run typecheck` checks the app's TypeScript. `npm test` builds the app,
then runs the unit tests (`test/unit`, Vitest) and the Electron end-to-end
tests (`test/e2e`, Playwright). The root `npm run check` runs none of these.

## Build

Use the repository's pinned Node and npm versions. From the repository root:

```sh
npm ci
cd product/echo-desktop
npm ci
npm run package:linux
```

The Linux build host needs `binutils` (the `ar` command), `tar` and `xz-utils`;
install these through the system package manager before packaging. Running the
app or its tests also requires a graphical session and Electron's system libraries.

Packaging requires a clean committed checkout. It builds and embeds the same
provenance-bound Person-client tarball as macOS and compiles out test fixtures.
It never publishes a release. `npm run package` defaults to the build machine's
OS; `npm run package -- --mac` explicitly selects macOS arm64.

Only a release package updates itself: one built with `--release`,
`--artifact` and `--update-config` as the
[release guide](../../deploy/release/README.md#desktop-release-packages)
describes.

Linux outputs are in `dist-app/`:

- `ECHO-<version>-linux-amd64.deb`: Debian/Ubuntu installer with the Electron
  runtime, dependencies, desktop launcher, sandbox integration and the update
  helper. It depends on `python3` and `openssl` and recommends `pkexec`;
  without `/usr/bin/pkexec` the updater stays off. What runs as root, or
  grants root, must equal reviewed source in `linux/`: `postinst`, `postrm`,
  the AppArmor profile, the update helper and `deb-relationships.json`.
  `postinst` never makes `chrome-sandbox` setuid, so the system must allow
  unprivileged user namespaces; Ubuntu 24.04 does through the AppArmor
  profile. `scripts/check-deb.mjs PACKAGE.deb` checks a built deb against
  `HEAD`, including
  [the rest of the deb gate](../../docs/features/client-updates-v1.md#preparing-an-approved-feed),
  such as what may sit outside `/opt/ECHO`.
- `ECHO-<version>-linux-x64.tar.gz`: the app directory for manual distribution;
  the receiving system must supply Electron's system libraries and permit its
  sandbox. It updates itself only when placed as
  [the updater requires](../../docs/features/client-updates-v1.md#desktop-app).
  Prefer the deb on Ubuntu, where the installer supplies an AppArmor profile.
- `linux-unpacked/echo-desktop`: the executable used by the package smoke test.

The macOS output is a ZIP of `ECHO.app` in `dist-app/`.

Build Linux packages on Linux for a reproducible native test environment.
Building an archive on macOS does not validate Linux execution.

## Install and verify on Linux

On an x64 Debian/Ubuntu desktop, install the deb with the system package manager:

```sh
sudo apt install ./ECHO-0.1.0-linux-amd64.deb
echo-desktop
```

The package version stays `0.1.0` across releases, so every release's deb has
the same file name and version. When a seat already has ECHO installed, apt can
report "already the newest version" and leave the old app, including its
embedded Person client, in place. Once installed, a release package updates
itself (see [Updates](#updates)). When you install by hand over an existing
ECHO, the first time or after a failed update, first quit ECHO from its tray
(Quit ECHO) in every seat signed in on the machine, then use `--reinstall`.
The deb installs ECHO for the whole machine, so one reinstall covers every
seat on it:

```sh
sudo apt install --reinstall ./ECHO-0.1.0-linux-amd64.deb
```

Then prove the installed build rather than its version string: run
`npm run smoke -- /opt/ECHO/echo-desktop` (described below) from the release's
clean build checkout, or check that the tray menu's `Build <sha7>` (also on the
Account menu's version line, `ECHO 0.1.0-internal.1 · 038f099`) matches the
release's source SHA.

The application appears as **ECHO** in the desktop launcher. The executable is
`echo-desktop`, so it does not replace the system's `echo` command. The installed
desktop filename matches `desktopName` in `package.json`, which provides the
identity used by Wayland's shortcut portal.

From a build checkout on Linux, `npm run smoke` verifies the packaged executable's
release fuses, isolated startup, client identity, clean source commit, and refusal
of remote debugging. `npm run smoke -- /opt/ECHO/echo-desktop` checks the installed
deb. These checks use temporary app state and never sign in to an Authority.
For a headless Linux runner, prefix the smoke command with
`xvfb-run -a dbus-run-session --`.

## Install on macOS

Unzip the release's ZIP and move `ECHO.app` to `~/Applications`, the
Applications folder inside your home folder; create it if it is missing. That
folder is yours to write, so ECHO can replace itself there when it updates.
In a folder it cannot write, on another volume than its settings, or when macOS
runs it from a read-only copy (translocation), ECHO still checks. When it finds
a release it shows **Move ECHO to Applications to update** right away, instead
of updating. Check that the tray menu's `Build <sha7>` matches the release's
source SHA.

## Updates

A release package updates itself from the signed client feed
([ADR-0035](../../docs/decisions/ADR-0035-desktop-updates-from-the-signed-feed.md)).
It asks every ten minutes, but contacts the feed at most once an hour after its
last completed check, even across relaunches. Relaunching does not force a
check, so a new release can take up to about 70 minutes to show. It only tells
you; nothing installs until you choose to.

One row above your account in the sidebar shows where things stand:

| State | Row |
| --- | --- |
| A release is available, or newer files are already installed | **New version · Restart** |
| Downloading, verifying, waiting for the password | **Updating** with the busy dots |
| The install failed | **Couldn't update · Try again** |
| A release is available, but the macOS app is translocated, in a folder it cannot write, or on another volume | **Move ECHO to Applications to update** |
| The updater can't start, for example because this ECHO came from another update feed than the one it first used | **Updates are off** |

**Updates are off** can't be clicked, and ECHO keeps working on its current
version.

Select **New version · Restart** to install. ECHO won't install while it still
has unfinished work, just as it won't sign out then. It checks the update, quits
and reopens on the new version. On macOS it replaces its own `ECHO.app` without
asking for a password. On Linux the system asks for an administrator password;
a helper running as root then checks the update again before reinstalling the
package. If another person on the same Linux machine already updated ECHO, the
row also reads **New version · Restart**, and restarting uses the new version.
If you cancel the quit when ECHO asks about unfinished work, ECHO stays open.
When newer files were already installed, a later quit does not reopen it. When
ECHO had downloaded an update, the update gives up after two minutes and the
row shows **Couldn't update · Try again**.

An update fails safely:

- If you cancel the password prompt, ECHO keeps running the version you had.
- A failed background check shows nothing, and the current version keeps
  running.
- If the install fails, ECHO keeps or reopens the old version and shows
  **Couldn't update · Try again**. On Linux, a rare failure after the new files
  are unpacked reopens the new version instead.
- On macOS, a failed swap puts the previous app back. macOS App Management may
  block the swap; that keeps the old app too.
- ECHO refuses a feed older than the last one it verified, within the
  [limits ADR-0035 records](../../docs/decisions/ADR-0035-desktop-updates-from-the-signed-feed.md#consequences).
  Undoing an update takes a newer release.

After an update on macOS, you may have to grant ECHO's macOS privacy
permissions again, because each build has a new code identity.

If updating keeps failing, install the release by hand: on Linux with
`--reinstall` as in [Install and verify on Linux](#install-and-verify-on-linux),
and on macOS by quitting ECHO and replacing `~/Applications/ECHO.app` with the
release's app. A desktop installed before this change also needs this once,
with a release package, before it can update itself. Development runs
(`npm start`) and test builds never update.

## Compatibility evidence and remaining desktop checks

The `desktop-app` job in [`ci.yml`](../../.github/workflows/ci.yml) runs on
macOS 26 arm64 and Ubuntu 24.04 x64, when
[`tools/ci-select-jobs.mjs`](../../tools/ci-select-jobs.mjs) selects it; both
runs are then required. Each typechecks, runs the unit and Electron end-to-end
tests, packages, and smokes the packaged app. Linux also checks, installs and
reinstalls the deb under its AppArmor profile; macOS verifies the code
signature.

Xvfb exercises X11, not a complete GNOME/KDE desktop. Before claiming support
for a particular Wayland desktop, check portal consent, global capture shortcuts,
tray visibility, window focus, native file dialogs, drag-and-drop and browser
sign-in on that desktop. Reopen ECHO through the desktop launcher if its tray or
global shortcut is unavailable. Linux ARM64 is outside this package target.

CI cannot show a polkit password prompt or a real macOS app swap, so the
[desktop update check](../../deploy/client-updates/README.md#verify-the-desktop-update)
still needs native macOS arm64 and Ubuntu 24.04 x64 seats.
