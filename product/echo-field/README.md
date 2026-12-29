# Echo Field

Echo Field is a SwiftUI iPhone app for capturing text in Echo Brain staging. It requires iOS 17 or later and a Google account already enrolled in staging. Use the iOS keyboard for typing or dictation.

Choose **Only me** or one of your active projects for each capture. Project captures are visible to current members of that project. **Save capture** writes the note to the iPhone before attempting delivery. Pending captures stay with the account that saved them. Check the message on each pending note. If delivery is unconfirmed, use **Retry pending** to check the original capture. If a destination is unavailable, check your project access. If prompted, sign in again with the same account. After a private capture is delivered, open it under **Only me** on ECHO desktop and choose **Update document** for a private edit.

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

The UI tests cover project and Only me captures, including offline relaunch, account isolation, and matching delivery receipts.

For a manual test, launch the signed Debug simulator build with the fixture origin.

```sh
SIMCTL_CHILD_ECHO_FIELD_AUTHORITY_URL=http://127.0.0.1:45710 \
  xcrun simctl launch --terminate-running-process booted org.echobrain.field.staging
```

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
