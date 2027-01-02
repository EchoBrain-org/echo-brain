# Echo Field

Echo Field is a SwiftUI iPhone app for capturing a note in Echo Brain staging in a few seconds. It requires iOS 17 or later and a Google account already enrolled in staging.

A new account starts in **Only me**. To share with a project, tap the destination. The app remembers your choice for that account. If a project becomes unavailable, choose a destination before sending again. Current members of a project can see its notes.

To capture a note, hold **Hold to talk**, speak, and let go. The app sends the note once you release the button and the iPhone returns a final transcript. You can slide up to cancel before you let go, even if recording has already stopped.

If recognition fails or takes more than a second to finish after release, the words you have stay in the text field. Review or edit them and tap **Send**. This draft stays out of the delivery queue and is lost if you quit or sign out.

The iPhone turns speech into text on the device, so audio never leaves the phone. iOS asks for microphone and speech recognition access when you first reach the home screen. To write a note instead, tap **Type a note**.

The app saves each note on the iPhone first. **Saved on this phone** means delivery is still pending. The note stays with the account that saved it. When notes are waiting, a strip above **Hold to talk** shows how many. Tap **Retry** on the strip once to try every saved note again. If a destination is unavailable, check your project access. If prompted, sign in again with the same account.

A checkmark beside **Sent** means ECHO confirmed delivery to the selected destination. On the next desktop activity check, ECHO marks **Only me** or the project with a dot. If you already have that destination open, the list updates in place. Choose **Update document** on a sent private note to open its review.

## Review a document or delivery

With **Only me** selected, hold to talk or type a document request and
tap **Preview**. ECHO uses the [same local rules as Desktop](../document-intent.json)
and opens a review after delivery. Ordinary notes and questions stay notes.
Choose **Update document** on a sent private note to review it manually.
A project capture stays with the project and never starts a review.

For example, say “Slip B-02, CP01 R-210, listed four, counted three,
zero damaged.” Check the proposed part, totals and discrepancy. Supply any
missing values. If ECHO asks about merged words like “counted 30 damaged,”
choose **Yes, preview** only if the suggested breakdown is right, or use
**Edit details**. You can adjust counted and damaged quantities directly
on the preview. Check the new totals before tapping **Approve & save**.
Folder edits show the model before drafting. Expand **Your request** to
compare the original wording or discard a draft.

A compatible [Mac running ECHO and ADMS](../echo-desktop/README.md#review-from-echo-field)
must be connected to the same account. The signed-in Authority carries the
preview and corrections, which can contain private file excerpts. A request
waits for up to five minutes. If the Mac disconnects, use **Check review**
to look up the result. **Sent** confirms the note. Only a verified save
confirms the file change.

For an end-to-end check, run [document verification](../../tools/verify-documents/README.md).
It drives Hold to Talk with a scripted transcript, approves on the simulator
and checks the saved workbook on the Mac.

## Build and test

Open `EchoField.xcodeproj` in Xcode and select the `EchoField` scheme and an iPhone simulator. Keep simulator code signing enabled for Keychain access.

From this directory, run the test script to start the fixture and test on a fresh iPhone 16 simulator.

```sh
./test-simulator.sh
```

To run the tests manually, start the fixture from this directory.

```sh
python3 FieldUITests/fixture.py
```

In another terminal, run the Swift and simulator UI tests.

```sh
xcodebuild test -project EchoField.xcodeproj -scheme EchoField \
  -destination 'platform=iOS Simulator,name=iPhone 16' \
  -parallel-testing-enabled NO
```

The UI tests cover typed project and Only me notes, including offline relaunch, account isolation, and matching delivery receipts. They also cover a spoken note, a press that is too short, and a slide away to cancel. Scripted recognition errors during a hold, errors after release and a missing final result must each produce zero requests until the user sends the edited draft.

For a manual test, launch the signed Debug simulator build with the fixture origin.

```sh
SIMCTL_CHILD_ECHO_FIELD_AUTHORITY_URL=http://127.0.0.1:45710 \
  xcrun simctl launch --terminate-running-process booted org.echobrain.field.staging
```

To try **Hold to talk** without a microphone, also set `SIMCTL_CHILD_ECHO_FIELD_SPOKEN_TEXT` to the words the app should hear. Only Debug simulator builds read it.

The remote origin is `https://authority-staging.echobrain.org`. Debug simulator builds also support the numeric loopback override for fixtures.

## Build for iPhone

Use the same `EchoField` scheme. Supply your Apple development team locally through Xcode or the `DEVELOPMENT_TEAM` build setting. The default app bundle ID is `org.echobrain.field.staging`.

To build an update for an existing Echo Pilot app, set the local shell variables `TEAM_ID` and `PILOT_BUNDLE_ID` to its original signing team and app bundle ID. Build with the original settings.

```sh
xcodebuild build -project EchoField.xcodeproj -scheme EchoField \
  -destination 'generic/platform=iOS' \
  DEVELOPMENT_TEAM="$TEAM_ID" ECHO_FIELD_BUNDLE_ID="$PILOT_BUNDLE_ID"
```

The override preserves the existing Pilot app identity and Keychain service when signed with its original team. The staging bundle ID uses its existing staging Keychain service. Both builds use staging, and the unit and UI test bundle IDs derive from the selected app bundle ID.
