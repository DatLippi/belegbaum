#!/usr/bin/env bash
# Simple smoke test of the Belegbaum API against a running server.
set -euo pipefail
BASE="${1:-http://localhost:3000}"
JAR="$(mktemp)"
XR="$(mktemp)"
trap 'rm -f "$JAR" "$XR"' EXIT
pass=0; fail=0

check() { # name expected actual
  if [ "$2" = "$3" ]; then printf "  ✓ %s\n" "$1"; pass=$((pass+1));
  else printf "  ✗ %s (expected %s, got %s)\n" "$1" "$2" "$3"; fail=$((fail+1)); fi
}

echo "== Belegbaum smoke test against $BASE =="

# Operating endpoints (public)
code=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/api/health")
check "GET /api/health" 200 "$code"
code=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/api/ready")
check "GET /api/ready" 200 "$code"

# Login
code=$(curl -s -o /dev/null -w "%{http_code}" -c "$JAR" -X POST "$BASE/api/auth/login" \
  -H 'Content-Type: application/json' -d '{"email":"demo@example.org","password":"demo1234"}')
check "Login" 200 "$code"

# Protected endpoints
for ep in dashboard clients products invoices quotes payments expenses \
          reports/profit-loss reports/aged-receivables reports/tax-summary \
          reports/sales-by-client reports/expenses-by-category reports/activity time/timer client-groups recurring-quotes email/settings email/log text-snippets settings/pdf-designs tasks import/templates/invoices; do
  code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" "$BASE/api/$ep")
  check "GET /api/$ep" 200 "$code"
done

# Off by default, so switch it on first
curl -s -o /dev/null -b "$JAR" -X PUT "$BASE/api/settings/company" -H 'Content-Type: application/json' -d '{"cash_basis_report":true}'
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" "$BASE/api/reports/cash-basis")
check "GET /api/reports/cash-basis" 200 "$code"
curl -s -o /dev/null -b "$JAR" -X PUT "$BASE/api/settings/company" -H 'Content-Type: application/json' -d '{"vat_return_report":true}'
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" "$BASE/api/reports/vat-return")
check "GET /api/reports/vat-return" 200 "$code"

curl -s -o /dev/null -b "$JAR" -X PUT "$BASE/api/settings/company" -H 'Content-Type: application/json' -d '{"cash_book":true}'
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" "$BASE/api/cash-book")
check "GET /api/cash-book" 200 "$code"
curl -s -o /dev/null -b "$JAR" -X PUT "$BASE/api/settings/company" -H 'Content-Type: application/json' -d '{"asset_register":true}'
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" "$BASE/api/assets")
check "GET /api/assets" 200 "$code"

# Not signed in -> 401
code=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/api/invoices")
check "GET /api/invoices without login" 401 "$code"

# Create a client
client_resp=$(curl -s -b "$JAR" -X POST "$BASE/api/clients" \
  -H 'Content-Type: application/json' -d "{\"name\":\"Smoke Test GmbH $(date +%s)\"}")
client_id=$(echo "$client_resp" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.id))")
check "Create client" "true" "$([ -n "$client_id" ] && echo true || echo false)"

# Create an invoice
resp=$(curl -s -b "$JAR" -X POST "$BASE/api/invoices" -H 'Content-Type: application/json' \
  -d "{\"client_id\":$client_id,\"status\":\"sent\",\"items\":[{\"description\":\"Test\",\"quantity\":1,\"unit_price\":100,\"tax_rate\":19}]}")
inv_id=$(echo "$resp" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.id))")
check "Create invoice" "true" "$([ -n "$inv_id" ] && echo true || echo false)"

# PDF
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" "$BASE/api/invoices/$inv_id/pdf")
check "Invoice PDF" 200 "$code"

# XRechnung: the first demo invoice has all mandatory details (master data from the demo data)
valid=$(curl -s -b "$JAR" "$BASE/api/invoices/1/xrechnung/check" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.valid))")
check "XRechnung check of the demo invoice" "true" "$valid"
xr=$(curl -s -b "$JAR" "$BASE/api/invoices/1/xrechnung" | grep -c "urn:xeinkauf.de:kosit:xrechnung_3.0")
check "XRechnung 3.0 (identifier)" "1" "$xr"
# ZUGFeRD: switched on in the demo data – the PDF of the demo invoice is a PDF/A-3 with an embedded factur-x.xml
zf=$(curl -s -b "$JAR" "$BASE/api/invoices/1/pdf" | grep -ac "/UF (factur-x.xml)")
check "ZUGFeRD PDF (factur-x.xml embedded)" "1" "$zf"
# Receive an e-invoice: read our own XRechnung as an incoming invoice (preview only, stores nothing)
curl -s -b "$JAR" "$BASE/api/invoices/1/xrechnung" -o "$XR"
# Its number contains the year of the demo data, so ask for it instead of expecting a fixed one
number=$(curl -s -b "$JAR" "$BASE/api/invoices/1" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.number))")
check "Number of the demo invoice (RE-<year>-0001)" true "$([[ "$number" =~ ^RE-20[0-9]{2}-0001$ ]] && echo true || echo false)"
imported=$(curl -s -b "$JAR" -F "file=@$XR" "$BASE/api/expenses/einvoice?dry_run=1" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.invoice.number))")
check "Read e-invoice (preview)" "$number" "$imported"

# Partial payment -> status partial
total=$(echo "$resp" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.total))")
curl -s -o /dev/null -b "$JAR" -X POST "$BASE/api/payments" -H 'Content-Type: application/json' \
  -d "{\"client_id\":$client_id,\"invoice_id\":$inv_id,\"amount\":10}"
status=$(curl -s -b "$JAR" "$BASE/api/invoices/$inv_id" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.status))")
check "Partial payment sets status=partial" "partial" "$status"

# OpenAPI documentation
code=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/api/openapi.json")
check "GET /api/openapi.json" 200 "$code"
code=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/docs")
check "GET /docs" 200 "$code"

# Period lock (GoBD): posting in a locked period -> 423
curl -s -o /dev/null -b "$JAR" -X PUT "$BASE/api/settings/company" -H 'Content-Type: application/json' -d '{"lock_date":"2000-01-01"}'
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" -X POST "$BASE/api/invoices" -H 'Content-Type: application/json' \
  -d "{\"client_id\":$client_id,\"invoice_date\":\"1999-12-31\",\"items\":[]}")
check "Locked period -> 423" 423 "$code"
curl -s -o /dev/null -b "$JAR" -X PUT "$BASE/api/settings/company" -H 'Content-Type: application/json' -d '{"lock_date":"","lock_note":"","lock_reason":"Smoke-Test"}'

# Tamper-proof GoBD archive (hash chain + WORM)
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" "$BASE/api/audit/stats")
check "GET /api/audit/stats" 200 "$code"
ok=$(curl -s -b "$JAR" "$BASE/api/audit/verify" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.ok))")
check "Hash chain & archive verified" true "$ok"
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" "$BASE/api/audit/archive")
check "GET /api/audit/archive" 200 "$code"
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" "$BASE/api/audit/verfahrensdokumentation")
check "GET /api/audit/verfahrensdokumentation" 200 "$code"

# Scheduler: trigger scheduled jobs manually
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" -X POST "$BASE/api/settings/run-jobs" -H 'Content-Type: application/json' -d '{}')
check "POST /api/settings/run-jobs" 200 "$code"

# OpenAPI contract: spec reachable and sufficiently documented
paths=$(curl -s "$BASE/api/openapi.json" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(Object.keys(JSON.parse(s).paths).length))")
check "OpenAPI paths > 70" "$( [ "$paths" -gt 70 ] && echo ok || echo left )" ok

# Bulk action: set the status
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" -X POST "$BASE/api/invoices/bulk" -H 'Content-Type: application/json' -d "{\"action\":\"status\",\"status\":\"sent\",\"ids\":[$inv_id]}")
check "POST /api/invoices/bulk (status)" 200 "$code"
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" -X POST "$BASE/api/invoices/bulk" -H 'Content-Type: application/json' -d '{"action":"status","status":"sent","ids":[]}')
check "Bulk without a selection -> 400" 400 "$code"
paid=$(curl -s -b "$JAR" -X POST "$BASE/api/invoices/bulk" -H 'Content-Type: application/json' -d "{\"action\":\"mark_paid\",\"ids\":[$inv_id]}" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.succeeded))")
check "POST /api/invoices/bulk (mark as paid)" 1 "$paid"
status=$(curl -s -b "$JAR" "$BASE/api/invoices/$inv_id" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.status))")
check "Marked as paid -> status=paid" "paid" "$status"

# Bulk action for quotes: set the status and convert
quote_id=$(curl -s -b "$JAR" -X POST "$BASE/api/quotes" -H 'Content-Type: application/json' \
  -d "{\"client_id\":$client_id,\"items\":[{\"description\":\"Test\",\"quantity\":1,\"unit_price\":100,\"tax_rate\":19}]}" \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.id))")
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" -X POST "$BASE/api/quotes/bulk" -H 'Content-Type: application/json' -d "{\"action\":\"status\",\"status\":\"sent\",\"ids\":[$quote_id]}")
check "POST /api/quotes/bulk (status)" 200 "$code"
conv=$(curl -s -b "$JAR" -X POST "$BASE/api/quotes/bulk" -H 'Content-Type: application/json' -d "{\"action\":\"convert\",\"ids\":[$quote_id]}" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.items[0].invoice_id ? 'ok' : 'bad'))")
check "POST /api/quotes/bulk (convert)" ok "$conv"

# Reminders before the due date (preview)
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" "$BASE/api/dunning/preview-reminders")
check "GET /api/dunning/preview-reminders" 200 "$code"

# Global search & pagination
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" "$BASE/api/search?q=demo")
check "GET /api/search" 200 "$code"
page=$(curl -s -b "$JAR" "$BASE/api/invoices?limit=1" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const j=JSON.parse(s);console.log(j.data.length<=1 && typeof j.total==='number' && j.total>=0 && j.limit===1 ? 'ok' : 'bad')})")
check "Pagination (limit=1 + total)" ok "$page"

# Backup (as the first user the demo user is instance admin)
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" "$BASE/api/backups")
check "GET /api/backups" 200 "$code"
bk=$(curl -s -b "$JAR" -X POST "$BASE/api/backups" -H 'Content-Type: application/json' -d '{}' | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{console.log(JSON.parse(s).data.name||'')}catch(e){console.log('')}})")
check "POST /api/backups (create backup)" true "$([ -n "$bk" ] && echo true || echo false)"
if [ -n "$bk" ]; then
  code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" -X DELETE "$BASE/api/backups/$bk")
  check "DELETE /api/backups/:name" 200 "$code"
fi

# Monitoring (status for instance admins, metrics only with a token)
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" "$BASE/api/monitoring/status")
check "GET /api/monitoring/status" 200 "$code"
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" "$BASE/api/monitoring/errors")
check "GET /api/monitoring/errors" 200 "$code"
code=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/api/metrics")
check "GET /api/metrics without a token -> 401/404" true "$([ "$code" = 401 ] || [ "$code" = 404 ] && echo true || echo false)"

# Security checks: headers, CSRF, body format, SSRF, account endpoints via API token
has() { grep -qi "$1" && echo true || echo false; }
hdrs=$(curl -s -D - -o /dev/null "$BASE/")
check "Header: Content-Security-Policy" true "$(echo "$hdrs" | has '^content-security-policy:')"
check "Header: X-Frame-Options DENY" true "$(echo "$hdrs" | has '^x-frame-options: *deny')"
check "Header: X-Content-Type-Options nosniff" true "$(echo "$hdrs" | has '^x-content-type-options: *nosniff')"
check "Header: no X-Powered-By" false "$(echo "$hdrs" | has '^x-powered-by:')"
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" -X POST "$BASE/api/clients" \
  -H 'Content-Type: application/json' -H 'Sec-Fetch-Site: cross-site' -d '{"name":"CSRF test"}')
check "CSRF: request from a foreign website -> 403" 403 "$code"
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" -X POST "$BASE/api/clients" \
  -H 'Content-Type: text/plain' -d '{"name":"Form test"}')
check "Form encoding (text/plain) -> 415" 415 "$code"
code=$(curl -s -o /dev/null -w "%{http_code}" -b "$JAR" -X POST "$BASE/api/webhooks" \
  -H 'Content-Type: application/json' -d '{"url":"http://127.0.0.1:5432/","event":"invoice.created"}')
check "Webhook to an internal address -> 400" 400 "$code"
tok=$(curl -s -b "$JAR" -X POST "$BASE/api/api-tokens" -H 'Content-Type: application/json' -d '{"name":"Smoke security","password":"demo1234"}' \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{const d=JSON.parse(s).data;console.log(d.id+' '+d.token)}catch(e){console.log('')}})")
tok_id=${tok%% *}; tok_value=${tok#* }
code=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BASE/api/2fa/setup" \
  -H "Authorization: Bearer $tok_value" -H 'Content-Type: application/json' -d '{}')
check "2FA set-up via API token -> 403" 403 "$code"
[ -n "$tok_id" ] && curl -s -o /dev/null -b "$JAR" -X DELETE "$BASE/api/api-tokens/$tok_id"

echo
echo "Result: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
