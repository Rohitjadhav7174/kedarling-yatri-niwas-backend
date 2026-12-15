#!/bin/bash
# Double-click to start. Keeps the notifier running and restarts it if it stops.
cd "$(dirname "$0")"
if [ ! -d node_modules ]; then PUPPETEER_SKIP_DOWNLOAD=1 npm install --no-audit --no-fund; fi
while true; do
  node notifier.js
  echo "Notifier stopped. Restarting in 10 seconds… (close this window to stop)"
  sleep 10
done
