# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Kleine Unternehmen in Deutschland, gemischt: Solo-Selbstständige und Kleinstbetriebe (1–5 Personen), die Rechnungen
nebenbei schreiben und wenig Buchhaltungswissen haben, ebenso Inhaber oder Bürokräfte, die täglich viele Belege
bearbeiten und Tempo und Dichte erwarten. Welche Gruppe überwiegt, soll die Beta zeigen. Daneben: Endkunden im
Kundenportal und Empfänger öffentlicher Beleglinks.

## Product Purpose

Selbst gehostetes Rechnungsprogramm: Angebote, Rechnungen, Zahlungen, Ausgaben, Mahnwesen, Projekte und Zeiterfassung,
E-Rechnung (XRechnung, ZUGFeRD) ein- und ausgehend, Exporte (DATEV, CSV), mehrere Firmen je Instanz. Erfolg heißt:
Belege sind schnell erstellt, korrekt und unveränderbar abgelegt, ohne dass der Nutzer Angst vor Fehlern haben muss.

## Positioning

Ordnung ohne Angst und ein Werkzeug, das dem Nutzer gehört: selbst gehostet, offen (MIT), ohne Abo-Plattform. Jede
Belegänderung landet in einem unveränderlichen Archiv mit Hash-Kette; die Sicherheit ist eingebaut statt versprochen.

## Operating Context

Arbeit am Laptop oder Desktop im Büro bzw. abends nach Feierabend; Listen, Formulare, Belegvorschau als PDF,
Bankumsatz-Import, Monatsabschluss mit Periodensperre. Beta-Instanzen laufen je Tester, teils offline; gesperrte
Funktionen bleiben sichtbar und zeigen ein Pop-up.

## Capabilities and Constraints

- Single-Page-App ohne Build-Schritt (ES-Module), Backend Node/Express, PostgreSQL.
- Strikte CSP: keine Inline-Skripte. Externe Schriften/Skripte nur, wenn selbst ausgeliefert.
- Verwaltung DE/EN je Benutzer umschaltbar; kundenorientierte Texte DE und EN.
- Oberflächentests in jsdom (`npm run test:ui`) prüfen Routen, Maskierung und XSS.
- Kein PEPPOL, Stripe/PayPal experimentell.

## Brand Commitments

Name „Belegbaum“. Logo: ein Beleg, der wie ein Baum auf festem Boden steht, einfarbig in Nachtblau oder Weiß. Slogan:
„Alle Belege, ein Baum.“ / “All your paperwork on one tree.” Schrift: Archivo. Regeln, Dateien und Tonfall stehen in
`docs/marke.md` (Entscheidung der Maintainer, 2026-12-28). Richtung der
Oberfläche (Entscheidung der Maintainer, 2026-12-07): warm und eigenständig, eigene Identität.

## Evidence on Hand

Demo-Daten über `npm run seed` (erfundene Firma und Kunden). Keine Kundenstimmen, keine Nutzerzahlen, keine
Referenzen; nichts davon erfinden.

## Product Principles

1. Sicherheit spürbar, nicht laut: GoBD-Schutz zeigt sich als Ruhe und Klarheit, nicht als Warnflut.
2. Dichte für Vielnutzer, Führung für Gelegenheitsnutzer; beides auf derselben Oberfläche.
3. Ehrlich: gesperrte oder experimentelle Funktionen werden als solche gezeigt.
4. Eigenes Werkzeug statt Plattform: nichts wirkt wie Abo-SaaS.

## Accessibility & Inclusion

Kontrast nach WCAG 2.2 AA für Text und Bedienelemente; Tastaturbedienung bleibt vollständig.
