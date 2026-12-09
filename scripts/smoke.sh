#!/usr/bin/env bash
# Einfacher Smoke-Test der Belegbaum-API gegen einen laufenden Server.
set -euo pipefail
BASE="${1:-http://localhost:3000}"
JAR="$(mktemp)"
XR="$(mktemp)"
trap 'rm -f "$JAR" "$XR"' EXIT
pass=0; fail=0

check() { # name expected actual
  if [ "$2" = "$3" ]; then printf "  ✓ %s\n" "$1"; pass=$((pass+1));
  else printf "  ✗ %s (erwartet %s, war %s)\n" "$1" "$2" "$3"; fail=$((fail+1)); fi
}

echo "== Belegbaum Smoke-Test gegen $BASE =="

# Betriebs-Endpunkte (öffentlich)
code=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/api/health")
check "GET /api/health" 200 "$code"
code=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/api/ready")
check "GET /api/ready" 200 "$code"

# Login
code=$(curl -s -o /dev/null -w "%{http_code}" -c "$JAR" -X POST "$BASE/api/auth/login" \
  -H 'Content-Type: application/json' -d '{"email":"demo@example.org","password":"demo1234"}')
check "Login" 200 "$code"

# Geschützte Endpunkte
for ep in dashboard clients products invoices quotes payments expenses \
          reports/profit-loss reports/aged-receivables reports/tax-summary \
          reports/sales-by-client reports/expenses-by-category reports/activity time/timer client-groups recurring-quotes email/settings email/log settings/pdf-designs tasks import/templates/invoices; do
  code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" "$BASE/api/$ep")
  check "GET /api/$ep" 200 "$code"
done

# Unauthentifiziert -> 401
code=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/api/invoices")
check "GET /api/invoices ohne Login" 401 "$code"

# Kunde anlegen
client_resp=$(curl -s -b "$JAR" -X POST "$BASE/api/clients" \
  -H 'Content-Type: application/json' -d "{\"name\":\"Smoke Test GmbH $(date +%s)\"}")
client_id=$(echo "$client_resp" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.id))")
check "Kunde anlegen" "true" "$([ -n "$client_id" ] && echo true || echo false)"

# Rechnung anlegen
resp=$(curl -s -b "$JAR" -X POST "$BASE/api/invoices" -H 'Content-Type: application/json' \
  -d "{\"client_id\":$client_id,\"status\":\"sent\",\"items\":[{\"description\":\"Test\",\"quantity\":1,\"unit_price\":100,\"tax_rate\":19}]}")
inv_id=$(echo "$resp" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.id))")
check "Rechnung anlegen" "true" "$([ -n "$inv_id" ] && echo true || echo false)"

# PDF
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" "$BASE/api/invoices/$inv_id/pdf")
check "Rechnungs-PDF" 200 "$code"

# XRechnung: Demo-Rechnung RE-2026-0001 erfüllt alle Pflichtangaben (Stammdaten aus den Demo-Daten)
valid=$(curl -s -b "$JAR" "$BASE/api/invoices/1/xrechnung/check" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.valid))")
check "XRechnung-Prüfung Demo-Rechnung" "true" "$valid"
xr=$(curl -s -b "$JAR" "$BASE/api/invoices/1/xrechnung" | grep -c "urn:xeinkauf.de:kosit:xrechnung_3.0")
check "XRechnung 3.0 (Kennung)" "1" "$xr"
# ZUGFeRD: In den Demo-Daten eingeschaltet – das PDF der Demo-Rechnung ist ein PDF/A-3 mit eingebetteter factur-x.xml
zf=$(curl -s -b "$JAR" "$BASE/api/invoices/1/pdf" | grep -ac "/UF (factur-x.xml)")
check "ZUGFeRD-PDF (factur-x.xml eingebettet)" "1" "$zf"
# E-Rechnung empfangen: die eigene XRechnung als Eingangsrechnung einlesen (nur Vorschau, speichert nichts)
curl -s -b "$JAR" "$BASE/api/invoices/1/xrechnung" -o "$XR"
imported=$(curl -s -b "$JAR" -F "file=@$XR" "$BASE/api/expenses/einvoice?dry_run=1" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.invoice.number))")
check "E-Rechnung einlesen (Vorschau)" "RE-2026-0001" "$imported"

# Teilzahlung -> Status partial
total=$(echo "$resp" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.total))")
curl -s -o /dev/null -b "$JAR" -X POST "$BASE/api/payments" -H 'Content-Type: application/json' \
  -d "{\"client_id\":$client_id,\"invoice_id\":$inv_id,\"amount\":10}"
status=$(curl -s -b "$JAR" "$BASE/api/invoices/$inv_id" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.status))")
check "Teilzahlung setzt Status=partial" "partial" "$status"

# OpenAPI-Dokumentation
code=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/api/openapi.json")
check "GET /api/openapi.json" 200 "$code"
code=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/docs")
check "GET /docs" 200 "$code"

# Periodensperre (GoBD): Buchung in gesperrter Periode -> 423
curl -s -o /dev/null -b "$JAR" -X PUT "$BASE/api/settings/company" -H 'Content-Type: application/json' -d '{"lock_date":"2000-01-01"}'
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" -X POST "$BASE/api/invoices" -H 'Content-Type: application/json' \
  -d "{\"client_id\":$client_id,\"invoice_date\":\"1999-12-31\",\"items\":[]}")
check "Gesperrte Periode -> 423" 423 "$code"
curl -s -o /dev/null -b "$JAR" -X PUT "$BASE/api/settings/company" -H 'Content-Type: application/json' -d '{"lock_date":"","lock_note":"","lock_reason":"Smoke-Test"}'

# Manipulationssichere GoBD-Archivierung (Hash-Kette + WORM)
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" "$BASE/api/audit/stats")
check "GET /api/audit/stats" 200 "$code"
ok=$(curl -s -b "$JAR" "$BASE/api/audit/verify" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.ok))")
check "Hash-Kette & Archiv verifiziert" true "$ok"
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" "$BASE/api/audit/archive")
check "GET /api/audit/archive" 200 "$code"
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" "$BASE/api/audit/verfahrensdokumentation")
check "GET /api/audit/verfahrensdokumentation" 200 "$code"

# Scheduler: geplante Jobs manuell auslösen
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" -X POST "$BASE/api/settings/run-jobs" -H 'Content-Type: application/json' -d '{}')
check "POST /api/settings/run-jobs" 200 "$code"

# OpenAPI-Contract: Spec erreichbar und ausreichend dokumentiert
paths=$(curl -s "$BASE/api/openapi.json" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(Object.keys(JSON.parse(s).paths).length))")
check "OpenAPI-Pfade > 70" "$( [ "$paths" -gt 70 ] && echo ok || echo left )" ok

# Bulk-Aktion: Status setzen
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" -X POST "$BASE/api/invoices/bulk" -H 'Content-Type: application/json' -d "{\"action\":\"status\",\"status\":\"sent\",\"ids\":[$inv_id]}")
check "POST /api/invoices/bulk (Status)" 200 "$code"
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" -X POST "$BASE/api/invoices/bulk" -H 'Content-Type: application/json' -d '{"action":"status","status":"sent","ids":[]}')
check "Bulk ohne Auswahl -> 400" 400 "$code"
paid=$(curl -s -b "$JAR" -X POST "$BASE/api/invoices/bulk" -H 'Content-Type: application/json' -d "{\"action\":\"mark_paid\",\"ids\":[$inv_id]}" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.succeeded))")
check "POST /api/invoices/bulk (als bezahlt markieren)" 1 "$paid"
status=$(curl -s -b "$JAR" "$BASE/api/invoices/$inv_id" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.status))")
check "Als bezahlt markiert -> Status=paid" "paid" "$status"

# Bulk-Aktion Angebote: Status setzen und umwandeln
quote_id=$(curl -s -b "$JAR" -X POST "$BASE/api/quotes" -H 'Content-Type: application/json' \
  -d "{\"client_id\":$client_id,\"items\":[{\"description\":\"Test\",\"quantity\":1,\"unit_price\":100,\"tax_rate\":19}]}" \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.id))")
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" -X POST "$BASE/api/quotes/bulk" -H 'Content-Type: application/json' -d "{\"action\":\"status\",\"status\":\"sent\",\"ids\":[$quote_id]}")
check "POST /api/quotes/bulk (Status)" 200 "$code"
conv=$(curl -s -b "$JAR" -X POST "$BASE/api/quotes/bulk" -H 'Content-Type: application/json' -d "{\"action\":\"convert\",\"ids\":[$quote_id]}" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.items[0].invoice_id ? 'ok' : 'bad'))")
check "POST /api/quotes/bulk (Umwandeln)" ok "$conv"

# Erinnerungen vor Fälligkeit (Vorschau)
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" "$BASE/api/dunning/preview-reminders")
check "GET /api/dunning/preview-reminders" 200 "$code"

# Globale Suche & Paginierung
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" "$BASE/api/search?q=demo")
check "GET /api/search" 200 "$code"
page=$(curl -s -b "$JAR" "$BASE/api/invoices?limit=1" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const j=JSON.parse(s);console.log(j.data.length<=1 && typeof j.total==='number' && j.total>=0 && j.limit===1 ? 'ok' : 'bad')})")
check "Paginierung (limit=1 + total)" ok "$page"

# Datensicherung (Demo-Benutzer ist als erster Benutzer Instanz-Admin)
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" "$BASE/api/backups")
check "GET /api/backups" 200 "$code"
bk=$(curl -s -b "$JAR" -X POST "$BASE/api/backups" -H 'Content-Type: application/json' -d '{}' | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{console.log(JSON.parse(s).data.name||'')}catch(e){console.log('')}})")
check "POST /api/backups (Backup erstellen)" true "$([ -n "$bk" ] && echo true || echo false)"
if [ -n "$bk" ]; then
  code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" -X DELETE "$BASE/api/backups/$bk")
  check "DELETE /api/backups/:name" 200 "$code"
fi

# Monitoring (Status für Instanz-Admins, Metriken nur mit Token)
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" "$BASE/api/monitoring/status")
check "GET /api/monitoring/status" 200 "$code"
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" "$BASE/api/monitoring/errors")
check "GET /api/monitoring/errors" 200 "$code"
code=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/api/metrics")
check "GET /api/metrics ohne Token -> 401/404" true "$([ "$code" = 401 ] || [ "$code" = 404 ] && echo true || echo false)"

# Sicherheits-Checks: Header, CSRF, Body-Format, SSRF, Konto-Endpunkte per API-Token
has() { grep -qi "$1" && echo true || echo false; }
hdrs=$(curl -s -D - -o /dev/null "$BASE/")
check "Header: Content-Security-Policy" true "$(echo "$hdrs" | has '^content-security-policy:')"
check "Header: X-Frame-Options DENY" true "$(echo "$hdrs" | has '^x-frame-options: *deny')"
check "Header: X-Content-Type-Options nosniff" true "$(echo "$hdrs" | has '^x-content-type-options: *nosniff')"
check "Header: kein X-Powered-By" false "$(echo "$hdrs" | has '^x-powered-by:')"
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" -X POST "$BASE/api/clients" \
  -H 'Content-Type: application/json' -H 'Sec-Fetch-Site: cross-site' -d '{"name":"CSRF-Test"}')
check "CSRF: Anfrage einer fremden Website -> 403" 403 "$code"
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" -X POST "$BASE/api/clients" \
  -H 'Content-Type: text/plain' -d '{"name":"Formular-Test"}')
check "Formular-Kodierung (text/plain) -> 415" 415 "$code"
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" -X POST "$BASE/api/webhooks" \
  -H 'Content-Type: application/json' -d '{"url":"http://127.0.0.1:5432/","event":"invoice.created"}')
check "Webhook auf interne Adresse -> 400" 400 "$code"
tok=$(curl -s -b "$JAR" -X POST "$BASE/api/api-tokens" -H 'Content-Type: application/json' -d '{"name":"Smoke-Sicherheit","password":"demo1234"}' \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{const d=JSON.parse(s).data;console.log(d.id+' '+d.token)}catch(e){console.log('')}})")
tok_id=${tok%% *}; tok_value=${tok#* }
code=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BASE/api/2fa/setup" \
  -H "Authorization: Bearer $tok_value" -H 'Content-Type: application/json' -d '{}')
check "2FA-Einrichtung per API-Token -> 403" 403 "$code"
[ -n "$tok_id" ] && curl -s -o /dev/null -b "$JAR" -X DELETE "$BASE/api/api-tokens/$tok_id"

echo
echo "Ergebnis: $pass bestanden, $fail fehlgeschlagen"
[ "$fail" -eq 0 ]
