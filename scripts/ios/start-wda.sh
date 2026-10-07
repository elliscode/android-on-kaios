#!/usr/bin/env bash
# Runs WebDriverAgent on the iPhone (built by build-wda.sh) and makes it reachable from this Mac at
# 127.0.0.1:8100, over USB only. Runs until stopped (Ctrl+C); the iphone-wda launchd agent keeps it
# running (scripts/install-autostart.sh).
#
# USE_IP=127.0.0.1 makes WDA listen only on the phone's own loopback (its control server, and its
# MJPEG server thanks to build-wda.sh's patch), so nothing on the home network can reach it. iproxy
# forwards over USB (usbmux), which arrives on that loopback, and listens only on this Mac's
# 127.0.0.1.
#
# Watchdog: WDA can stop answering while its app and xcodebuild keep running (it once stopped
# listening at 5 am and xcodebuild never noticed). So this checks /status every CHECK_SECONDS, and
# after FAILURES_ALLOWED failed checks in a row (or if xcodebuild exits, e.g. the phone was
# unplugged) it stops everything and starts WDA again.
set -uo pipefail
cd "$(dirname "$0")/../.."
source scripts/ios/common.sh

STATUS_URL=http://127.0.0.1:8100/status
STARTUP_SECONDS=180   # installing and launching WDA can take a while
CHECK_SECONDS=30
FAILURES_ALLOWED=2
RETRY_SECONDS=10      # before starting again, e.g. while the phone is unplugged

XCTESTRUN=$(ls ios/build/Build/Products/*.xctestrun 2>/dev/null | head -n 1 || true)
[ -n "$XCTESTRUN" ] || { echo "WDA isn't built: run scripts/ios/build-wda.sh first." >&2; exit 1; }
command -v iproxy >/dev/null || { echo "iproxy not found: brew install libimobiledevice" >&2; exit 1; }

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') [start-wda] $*"; }

IPROXY=""
XCODEBUILD=""

# Stops a process, forcefully if it doesn't exit within 10 seconds (a stuck xcodebuild can ignore TERM).
stop() {
  local pid=$1
  [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null || return 0
  kill "$pid" 2>/dev/null
  for _ in $(seq 1 10); do kill -0 "$pid" 2>/dev/null || return 0; sleep 1; done
  kill -9 "$pid" 2>/dev/null
}

stop_all() {
  stop "$XCODEBUILD"
  stop "$IPROXY"
  XCODEBUILD=""
  IPROXY=""
}

# Background jobs don't get Ctrl+C in a script, so stop them explicitly.
trap 'log "stopping"; stop_all; exit 0' INT TERM

ready() {
  curl -s --max-time 10 "$STATUS_URL" | grep -q '"ready" *: *true'
}

while true; do
  log "starting WebDriverAgent on $UDID"
  iproxy -u "$UDID" -s 127.0.0.1 8100:8100 >/dev/null 2>&1 &
  IPROXY=$!
  # xcodebuild passes TEST_RUNNER_* variables to the runner on the phone without the prefix.
  TEST_RUNNER_USE_IP=127.0.0.1 TEST_RUNNER_USE_PORT=8100 \
    xcodebuild test-without-building -xctestrun "$XCTESTRUN" -destination "id=$UDID" &
  XCODEBUILD=$!

  # Wait for WDA to come up.
  up=false
  for _ in $(seq 1 $((STARTUP_SECONDS / 5))); do
    kill -0 "$XCODEBUILD" 2>/dev/null || break
    if ready; then up=true; break; fi
    sleep 5
  done

  if $up; then
    log "WebDriverAgent is ready"
    failures=0
    while kill -0 "$XCODEBUILD" 2>/dev/null; do
      sleep "$CHECK_SECONDS" & wait $!   # (wait so Ctrl+C is handled right away)
      if ready; then
        failures=0
      else
        failures=$((failures + 1))
        log "WebDriverAgent didn't answer ($failures/$FAILURES_ALLOWED)"
        [ "$failures" -ge "$FAILURES_ALLOWED" ] && break
      fi
    done
    kill -0 "$XCODEBUILD" 2>/dev/null && log "WebDriverAgent stopped answering; restarting it" \
      || log "xcodebuild exited; restarting WebDriverAgent"
  else
    log "WebDriverAgent didn't come up (is the phone plugged in and unlocked?); retrying"
  fi

  stop_all
  sleep "$RETRY_SECONDS" & wait $!
done
