#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"

python3 -B FieldUITests/test_fixture.py

device=$(xcrun simctl create "Echo Field test" com.apple.CoreSimulator.SimDeviceType.iPhone-16)
cleanup() {
  if [[ -n ${fixture_pid:-} ]]; then
    kill "$fixture_pid" 2>/dev/null || true
    wait "$fixture_pid" 2>/dev/null || true
  fi
  xcrun simctl delete "$device"
}
trap cleanup EXIT
python3 FieldUITests/fixture.py &
fixture_pid=$!
xcrun simctl bootstatus "$device" -b
kill -0 "$fixture_pid"

xcodebuild test -project EchoField.xcodeproj -scheme EchoField \
  -destination "platform=iOS Simulator,id=$device" \
  -parallel-testing-enabled NO
