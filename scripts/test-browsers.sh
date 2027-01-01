#!/usr/bin/env bash
# The ten most important journeys in Firefox and WebKit, on desktop and phone width (test/browser/journeys.test.js).
# Usage: npm run test:browsers   (once before: npx playwright install --with-deps firefox webkit)
#
# Environment:
#   BELEGBAUM_BROWSER           browsers, separated by spaces (default: firefox webkit; chromium works too)
#   BELEGBAUM_BROWSER_DEVICE    only `desktop` or only `phone` (default: both)
#   BELEGBAUM_BROWSER_PICTURES  folder for a picture of every failure (default: none)
#   and those of scripts/test-db.sh; the browsers use one database, without copies
set -euo pipefail
cd "$(dirname "$0")/.."
export BELEGBAUM_TEST_DB_SLOTS=0
bash scripts/test-db.sh
failed=0
for browser in ${BELEGBAUM_BROWSER:-firefox webkit}; do
  BELEGBAUM_BROWSER="$browser" BELEGBAUM_TEST_DB=1 node --test --test-reporter=spec test/browser/journeys.test.js || failed=1
done
exit "$failed"
