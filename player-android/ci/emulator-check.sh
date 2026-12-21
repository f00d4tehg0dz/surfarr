#!/usr/bin/env bash
# Installs the app on the emulator, points it at the stand-in SurfArr on the
# host (10.0.2.2 from inside the emulator), and checks that it plays, without
# crashing, past several joins between videos.
set -u
cd "$(dirname "$0")/.."
apk="${1:-$(ls app/build/outputs/apk/release/*.apk | head -1)}"
adb install -r "$apk"
adb logcat -c
adb shell am start -W -n tv.surfarr.player/.MainActivity --es tuner 10.0.2.2:8888
sleep 60
adb logcat -d > "${RUNNER_TEMP:-/tmp}/logcat.txt"

alive=$(adb shell pidof tv.surfarr.player | tr -d '\r')
echo "--- what the app said"
grep -E "SurfArrPlayer|AndroidRuntime|ExoPlayerImpl|MediaCodec.*(rror|ail)" "${RUNNER_TEMP:-/tmp}/logcat.txt" | tail -n 60
echo "---"

fail=0
if grep -q "FATAL EXCEPTION" "${RUNNER_TEMP:-/tmp}/logcat.txt"; then
  echo "The app crashed:"
  grep -A 30 "FATAL EXCEPTION" "${RUNNER_TEMP:-/tmp}/logcat.txt" | head -n 40
  fail=1
fi
[ -n "$alive" ] || { echo "The app is not running"; fail=1; }

# The furthest it got, in ms. Each video in the stand-in is 6 s, so 30 s is
# five joins between videos played through
furthest=$(grep -o "Playing 12 at [0-9]* ms" "${RUNNER_TEMP:-/tmp}/logcat.txt" | grep -o "[0-9]* ms" | tr -d ' ms' | sort -n | tail -1)
echo "Played up to ${furthest:-0} ms"
if [ "${furthest:-0}" -lt 30000 ]; then
  echo "It didn't play through 30 s of the channel"
  fail=1
fi
if grep -q "Tuning again" "${RUNNER_TEMP:-/tmp}/logcat.txt"; then
  echo "It had to tune again:"
  grep "Tuning again" "${RUNNER_TEMP:-/tmp}/logcat.txt"
  fail=1
fi
exit $fail
