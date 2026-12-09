# ADR-0007: HTTP-Sicherheitsschicht als eigene Middleware, HTML nur über den `html`-Tag

- **Status:** Angenommen
- **Datum:** 2026-09-30

## Kontext

Eine Sicherheitsprüfung fand unter anderem: keine Security-Header und
keine Content-Security-Policy, keinen CSRF-Schutz für Cookie-Anmeldungen, SSRF über Webhook-, SMTP- und Logo-Ziele
sowie `innerHTML` mit von Hand maskierten Werten in allen Views (eine vergessene `esc()`-Stelle genügt für XSS).
Übliche Lösungen wären `helmet`, `csurf` und ein Frontend-Framework gewesen – jeweils neue Abhängigkeiten bzw. ein
Build-Schritt, den das Projekt bewusst nicht hat.

## Entscheidung

- **Eigene Middleware** `src/securityHeaders.js`:
  - `securityHeaders()`: CSP mit `script-src 'self'` (keine Inline-Skripte, keine fremden Quellen),
    `frame-ancestors 'none'`/`X-Frame-Options: DENY`, `nosniff`, Referrer-Policy, HSTS nur in Produktion über HTTPS.
    Inline-Styles bleiben erlaubt.
  - `sameOriginGuard()`: schreibende Cookie-Anfragen mit `Sec-Fetch-Site: cross-site|same-site` → 403; ohne diesen
    Header wird `Origin` gegen `BELEGBAUM_PUBLIC_URL` geprüft. Kein Host-Vergleich (Reverse-Proxys schreiben `Host` um),
    kein CSRF-Token. Anfragen mit `Authorization`/`X-Api-Token` sind nicht betroffen.
  - `contentTypeGuard()`: schreibende Anfragen nur mit JSON- oder Multipart-Körper (415), außer Zahlungs-Webhooks.
  - Notausgänge ohne Codeänderung: `BELEGBAUM_CSP=report-only|off`, `BELEGBAUM_CSRF=off`.
- **Frontend ohne Inline-Handler:** klickbare Zeilen mit `data-href`, Elemente darin mit `data-stop`, ein delegierter
  Listener in `public/js/app.js`; `docs.html` mit ausgelagertem Skript.
- **HTML nur über den `html`-Tag** aus `public/js/ui.js`: Interpolationen werden automatisch maskiert, geprüftes Markup
  kommt als `SafeHtml` (`raw()`, `statusBadge()` …). Alle Views sind umgestellt; `scripts/ui-smoke.mjs` prüft mit einer
  XSS-Probe auf fehlende und mit einer Sichtprüfung auf doppelte Maskierung.
- **Ausgehende Verbindungen** zu Zielen, die Firmen selbst eintragen, nur über `src/netGuard.js`: `checkUrl()` beim
  Speichern, geprüfter DNS-`lookup` beim Verbinden (auch gegen DNS-Rebinding), keine Weiterleitungen; interne Ziele nur
  per `BELEGBAUM_OUTBOUND_ALLOW`. Logos nur als PNG/JPEG-Data-URL, nie URL oder Dateipfad.

## Konsequenzen

- Keine neuen Abhängigkeiten, kein Build-Schritt; die Regeln stehen in `AGENTS.md` und werden durch
  UI-Smoke, HTTP-E2E-Tests und `npm run smoke` geprüft.
- jsdom erzwingt keine CSP: Oberflächenänderungen müssen im echten Browser geprüft werden (Konsole zeigt Verstöße).
- Eigene Anpassungen an `public/` mit Inline-Skripten oder externen Ressourcen werden blockiert.
- SMTP-Relays und Webhook-Empfänger im eigenen Netz brauchen eine Freigabe per `BELEGBAUM_OUTBOUND_ALLOW`.
- Ältere Browser ohne `Sec-Fetch-Site` sind nur mit gesetztem `BELEGBAUM_PUBLIC_URL` gegen CSRF geschützt.
