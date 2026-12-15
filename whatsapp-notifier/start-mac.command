#!/bin/bash
# Double-click to start. A setup page opens in your browser.
# Keeps running and restarts by itself if it stops. Close this window to stop.
cd "$(dirname "$0")"
echo "Starting Kedarling WhatsApp messages… (first time takes a minute)"
PUPPETEER_SKIP_DOWNLOAD=1 npm install --no-audit --no-fund --silent >/dev/null 2>&1
OPEN=""
while true; do
  node notifier.js $OPEN
  OPEN="--no-open"
  echo "Stopped. Restarting in 5 seconds… (close this window to stop)"
  sleep 5
done
