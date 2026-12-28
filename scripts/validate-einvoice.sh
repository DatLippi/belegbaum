#!/usr/bin/env bash
# Checks the generated e-invoices against the official rules:
# - XRechnung files (*.xml): XSD (UBL 2.1), EN16931 Schematron (CEN) and XRechnung 3.0 Schematron (KoSIT),
# - ZUGFeRD PDFs (*.pdf): PDF/A-3b (veraPDF), Factur-X metadata and the embedded CII XML (XSD + EN16931 Schematron).
# The Mustang validator (Apache-2.0, Maven Central) contains all of this. scripts/einvoice-samples.js generates the
# samples from src/exports.js and src/zugferd.js – so CI checks every change to the export against the rules.
#
# Usage: bash scripts/validate-einvoice.sh [target-folder]   (needs Java ≥ 11 and curl)
set -euo pipefail

VERSION="2.17.0"
SHA256="c4d5379b6209fe4a52878d634237e16d6ef1442d2a8bedbcec0b4eb7e3240507"
URL="https://repo1.maven.org/maven2/org/mustangproject/Mustang-CLI/${VERSION}/Mustang-CLI-${VERSION}.jar"
CACHE="${BELEGBAUM_TOOL_CACHE:-${HOME}/.cache/belegbaum}"
JAR="${CACHE}/Mustang-CLI-${VERSION}.jar"
OUT="${1:-$(mktemp -d)}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

mkdir -p "$CACHE"
if ! echo "${SHA256}  ${JAR}" | sha256sum -c --status 2>/dev/null; then
  echo "Downloading Mustang validator ${VERSION} …"
  curl -fsSL -o "${JAR}.tmp" "$URL"
  if ! echo "${SHA256}  ${JAR}.tmp" | sha256sum -c --status; then
    echo "Checksum of the validator does not match – aborting." >&2
    rm -f "${JAR}.tmp"
    exit 1
  fi
  mv "${JAR}.tmp" "$JAR"
fi

node "${ROOT}/scripts/einvoice-samples.js" "$OUT" >/dev/null

# Every file starts a JVM of its own – so check in parallel (BELEGBAUM_VALIDATE_JOBS, default 4).
validate() {
  local f="$1" log="${1}.log" out
  # Exit code 0 = valid (notes allowed), otherwise invalid; also check the status in the report
  if java -jar "$JAR" --action validate --source "$f" --disable-file-logging >"$log" 2>&1 && grep -q '<summary status="valid"/>' "$log"; then
    echo "✓ $(basename "$f")"
  else
    out="✗ $(basename "$f") – invalid:"$'\n'"$(grep -E '<(error|warning) ' "$log" | sed -E 's/^\s+//' | cut -c1-400 || true)"
    echo "$out"
    return 1
  fi
}
export -f validate
export JAR

ls "$OUT"/*.xml "$OUT"/*.pdf | xargs -P "${BELEGBAUM_VALIDATE_JOBS:-4}" -I{} bash -c 'validate "$1"' _ {}
