#!/usr/bin/env bash
# Prüft die erzeugten E-Rechnungen gegen die offiziellen Regeln:
# - XRechnungen (*.xml): XSD (UBL 2.1), EN16931-Schematron (CEN) und XRechnung-3.0-Schematron (KoSIT),
# - ZUGFeRD-PDFs (*.pdf): PDF/A-3b (veraPDF), Factur-X-Metadaten und das eingebettete CII-XML (XSD + EN16931-Schematron).
# Alles bringt der Mustang-Validator (Apache-2.0, Maven Central) mit. Die Beispiele erzeugt scripts/einvoice-samples.js
# aus src/exports.js bzw. src/zugferd.js – jede Änderung am Export wird so in der CI gegen die Regeln geprüft.
#
# Aufruf: bash scripts/validate-einvoice.sh [zielverzeichnis]   (Java ≥ 11 und curl nötig)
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
  echo "Lade Mustang-Validator ${VERSION} …"
  curl -fsSL -o "${JAR}.tmp" "$URL"
  if ! echo "${SHA256}  ${JAR}.tmp" | sha256sum -c --status; then
    echo "Prüfsumme des Validators stimmt nicht – Abbruch." >&2
    rm -f "${JAR}.tmp"
    exit 1
  fi
  mv "${JAR}.tmp" "$JAR"
fi

node "${ROOT}/scripts/einvoice-samples.js" "$OUT" >/dev/null

# Jede Datei startet eine eigene JVM – daher parallel prüfen (BELEGBAUM_VALIDATE_JOBS, Standard 4).
validate() {
  local f="$1" log="${1}.log" out
  # Exit-Code 0 = gültig (Hinweise erlaubt), sonst ungültig; zusätzlich den Status im Bericht prüfen
  if java -jar "$JAR" --action validate --source "$f" --disable-file-logging >"$log" 2>&1 && grep -q '<summary status="valid"/>' "$log"; then
    echo "✓ $(basename "$f")"
  else
    out="✗ $(basename "$f") – ungültig:"$'\n'"$(grep -E '<(error|warning) ' "$log" | sed -E 's/^\s+//' | cut -c1-400 || true)"
    echo "$out"
    return 1
  fi
}
export -f validate
export JAR

ls "$OUT"/*.xml "$OUT"/*.pdf | xargs -P "${BELEGBAUM_VALIDATE_JOBS:-4}" -I{} bash -c 'validate "$1"' _ {}
