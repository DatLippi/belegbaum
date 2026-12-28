#!/usr/bin/env bash
# Restarts the Belegbaum server cleanly.
set -e
cd "$(dirname "$0")/.."
for pid in $(pgrep -f "node src/server.js" || true); do
  # only real node processes, not this shell
  if [ -r "/proc/$pid/comm" ] && [ "$(cat /proc/$pid/comm)" = "node" ]; then
    kill "$pid" 2>/dev/null || true
  fi
done
sleep 1
nohup node src/server.js > /tmp/belegbaum.log 2>&1 &
disown
sleep 2
if curl -s -o /dev/null localhost:3000/; then
  echo "Belegbaum is running at http://localhost:3000"
else
  echo "Server start failed:"; tail -20 /tmp/belegbaum.log; exit 1
fi
