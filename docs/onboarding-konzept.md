# Onboarding-Konzept für Belegbaum

> **Status:** umgesetzt (Phasen 1–5). Am 2026-12-09 im echten Browser in beiden Optiken geprüft und nachgebessert,
> siehe Abschnitt 6. Wo der Entwurf unten vom Stand abweicht, gilt Abschnitt 6.

---

## 1. Ausgangslage

### Was heute passiert
| Schritt | Verhalten |
|---------|-----------|
| Erstzugriff auf leere Instanz | `/api/instance` liefert `setup: true` → Registrierungsmaske mit Einrichtungscode (falls gesetzt) |
| Nach Registrierung | Login → Dashboard mit leeren KPI-Karten, leeren Tabellen, leeren Charts |
| Leere Listen (Rechnungen, Kunden, …) | `emptyState()` zeigt nur Text: „Noch keine Rechnungen.“ + Button „Neu“ |
| Keine Einführung | Kein Willkommenscreen, keine Tour, keine Tooltips, keine progressiven Hinweise |

### Nutzer-Segmente (aus PRODUCT.md)
1. **Gelegenheitsnutzer** – Solo-Selbstständige, die alle 2–4 Wochen eine Rechnung schreiben, wenig Buchhaltungswissen
2. **Vielnutzer** – Inhaber/Bürokräfte, die täglich viele Belege bearbeiten, Tempo und Dichte erwarten
3. **Beta-Tester** – Fremde Personen mit echten Daten, brauchen Vertrauen und Orientierung

---

## 2. Onboarding-Strategie

### Kernprinzipien (nach `impeccable onboard`)
| Prinzip | Umsetzung bei Belegbaum |
|---------|------------------------|
| **Show, don't tell** | Echte Belege anlegen statt Erklärtexte; Demo-Daten optional vorladen |
| **Optional, nicht blockierend** | „Überspringen“ immer sichtbar; erfahrende Nutzer kommen sofort zum Dashboard |
| **Time to Value** | Erstes Erfolgserlebnis: *eine Rechnung erstellen und als PDF sehen* in < 3 Min |
| **Context over ceremony** | Leere Zustände als Einstiegspunkte; Tooltips beim ersten Kontakt mit Feature |
| **Respekt vor Intelligenz** | Keine Erklärungen für Offensichtliches („Das ist ein Button“) |

### Aha-Momente (Zielpunkte)
1. **M1 (sofort):** „Ich bin drin, meine Firma steht oben, die Seitenleiste zeigt meine Bereiche.“
2. **M2 (2 Min):** „Ich habe eine Rechnung angelegt, sie sieht professionell aus, PDF geht.“
3. **M3 (5 Min):** „Zahlung gebucht → offener Posten weg, Mahnwesen versteht sich von selbst.“
4. **M4 (später):** „E-Rechnung (XRechnung/ZUGFeRD) erzeugt, Validierung grün.“

---

## 3. Bausteine

### 3.1 Willkommens-Screen (nur beim allerersten Login)
**Auslöser:** `users.onboarding_seen_at IS NULL` nach erfolgreichem Login  
**Ort:** Modal über Dashboard (nicht separate Route, damit Back-Button nicht bricht)  
**Inhalt:**
```
┌─────────────────────────────────────────────────────────────┐
│  Willkommen bei Belegbaum                                    │
│                                                              │
│  Deine Rechnungen, Angebote, Zahlungen – selbst gehostet,   │
│  mit unveränderbarem Archiv, ohne Abo.                       │
│                                                              │
│  Was dich in den nächsten 3 Minuten erwartet:               │
│  ① Erste Rechnung anlegen & als PDF speichern               │
│  ② Zahlung verbuchen → offener Posten ist weg               │
│  ③ (Optional) E-Rechnung testen                             │
│                                                              │
│  [Loslegen]                    [Später erkunden]            │
└─────────────────────────────────────────────────────────────┘
```
- **Design:** `card` (weiß, 2px, 20px Padding), Overlay-Schatten, max 520px
- **Farben:** Primärknopf Waldgrün, Ghost-Knopf für „Später“
- **Speicherung:** `localStorage.setItem('bb-onboard-welcome:v1:'+userId, '1')` + Server-Flag `users.onboarding_seen_at = now()`

### 3.2 Leere-Zustände als Einstiegspunkte (Empty States 2.0)
**Prinzip:** Jeder leere Listen-View wird zur Landingpage für dieses Modul.

**Beispiel Rechnungen (aktuell → neu):**

| Aktuell | Neu |
|---------|-----|
| „Noch keine Rechnungen.“ + [Neu] | **Illustration** (SVG, 120px, `marke-verkauf` auf `bg`) + **Wertversprechen** + **Primär-CTA** + **Sekundär: Vorlage laden** |

**Struktur (5 Teile, nach `onboard.md`):**
```
┌────────────────────────────────────────────────────────────┐
│  [Illustration: Rechnungs-Icon in Verkaufsgrün-Quadrat]    │
│                                                            │
│  Deine Rechnungen                                          │
│  Hier landen alle ausgestellten Rechnungen. Du siehst      │
│  Status, Betrag und kannst sie als PDF oder E-Rechnung     │
│  versenden.                                                 │
│                                                            │
│  [➕ Erste Rechnung anlegen]    [📄 Beispiel-Rechnung laden]│
│                                                            │
│  Brauchst du Hilfe? [2-min-Video ansehen]                  │
└────────────────────────────────────────────────────────────┘
```

**Umsetzung:** Erweiterung von `emptyState()` in `ui.js` um optionale `illustration`, `valueProp`, `secondaryAction`. Bestehende Aufrufe bleiben kompatibel. Den Hilfe-Link („2-min-Video“) gibt es nicht, solange keine Videos existieren.

### 3.3 Kontextuelle Tooltips (Feature Discovery)
**Auslöser:** Erstmalige Interaktion mit Feature (Hover/Focus auf Kern-Element)  
**Speicherung:** `localStorage` pro Feature + User (`bb-tooltip:invoice-create:v1:42`)  
**Design:** `popover` (weiß, 2px, Overlay-Schatten, Pfeil), max 280px, `primary-soft` Fokusring am Ziel-Element

**Beispiele:**
| Feature | Ziel-Element | Tooltip-Text (DE) |
|---------|--------------|-------------------|
| Erste Rechnung | Button „Neu“ in Rechnungsliste | „Hier legst du deine erste Rechnung an. Pflichtfelder sind markiert.“ |
| E-Rechnung | Checkbox „XRechnung/ZUGFeRD“ im Editor | „Erzeugt eine maschinenlesbare Rechnung nach EN 16931. Für Behörden oft Pflicht.“ |
| Periodensperre | Sperr-Datum in Einstellungen | „Belege bis einschließlich diesem Datum lassen sich nicht mehr ändern (GoBD). Das Datum darf höchstens heute sein und lässt sich jederzeit später setzen. Früher setzen oder aufheben kann nur der Eigentümer, binnen 24 Stunden und mit Begründung.“ |
| Bankimport | Button „CSV importieren“ | „Ziehe eine CSV-Kontoauszugsdatei hierher. Belegbaum schlägt passende Zahlungen vor.“ |

**Verhalten:**
- Erscheint beim Überfahren oder Fokussieren des Ziels, bis der Nutzer sie mit × ausblendet (LocalStorage-Flag pro
  User + Feature)
- Schließt beim Verlassen des Ziels nach kurzer Frist (200 ms); solange die Maus auf der Box steht, bleibt sie offen,
  damit das × erreichbar ist
- ESC, Klick außerhalb, Scrollen und Seitenwechsel schließen; es ist immer höchstens eine Box offen
- Kein Blockieren der UI

### 3.4 Geführte Tour (optional, auf Wunsch)
**Auslöser:** Button „Tour starten“ im Willkommens-Screen oder Hilfe-Menü  
**Bibliothek:** **driver.js 1.14.0** (MIT), unverändert aus npm in `public/vendor/driver.js.iife.js` und `driver.css` (Herkunft in `public/vendor/README.md`)  
**Schritte (max. 5):**
1. **Seitenleiste** – „Deine Bereiche: Verkauf, Finanzen, Arbeit, System“
2. **Kopfband** – „Farbe zeigt, wo du bist. Suche, Sprache, Account oben rechts.“
3. **Rechnungen** – „Hier erstellst du Belege. Probier's aus.“ → Klick auf „Neu“ führt in Editor
4. **Dashboard-KPIs** – „Offene Posten, Überfälliges, Umsatz – immer im Blick.“
5. **Einstellungen** – „Firma, Nummernkreise, E-Rechnung, Backup – einmal einrichten.“

**Wichtig:** Tour dimmt Seite nicht komplett ab (CSP-freundlich), sondern nutzt `box-shadow` Highlight auf Ziel-Element. Nutzer kann jederzeit klicken, Tour pausiert.

### 3.5 Demo-Daten-Option (für Gelegenheitsnutzer)
**Auslöser:** Checkbox „Beispieldaten laden“ im Willkommens-Screen oder leerer Dashboard-Karte  
**Aktion:** `POST /api/onboard/demo-data` → legt 3 Kunden, 2 Produkte, 2 Rechnungsentwürfe und 1 Ausgabe an, über dieselben Wege wie die Fachrouten (Nummernkreis, Periodensperre, Protokoll, GoBD-Archiv). Jeder Datensatz wird in `demo_records` gemerkt (Migration `0044_demo_records`).  
**Rechte:** nur Eigentümer und Administratoren in einer echten Sitzung (kein API-Token) mit Schreibrecht auf Kunden, Produkte, Rechnungen und Ausgaben; die Checkbox erscheint nur, wenn `demo_allowed` gesetzt ist. Grund: Security-Audit 2026-12-09 (vorher konnten auch Leser und Lese-Tokens ausgestellte Belege anlegen und löschen).  
**Vorteil:** Sofort sichtbare KPIs, Charts, offene Posten – Nutzer versteht Zusammenhänge ohne eigene Eingabe  
**Löschen:** Button „Beispieldaten entfernen“ in Einstellungen → `DELETE /api/onboard/demo-data`. Entfernt nur Datensätze aus `demo_records`: Rechnungen nur als Entwurf (mit Löschvermerk im Archiv), Ausgaben nur in offener Periode, Kunden nur ohne Belege. Was bleibt, meldet die Antwort als `kept`.

---

## 4. Technische Umsetzung

### 4.1 Speicher-Schema (Client-seitig)
```javascript
// Namespace: bb-onboard:v1:{userId}
const KEYS = {
  welcome:      'bb-onboard:welcome:v1:',
  tooltip:      'bb-onboard:tooltip:v1:',
  tour:         'bb-onboard:tour:v1:',
  demoData:     'bb-onboard:demo:v1:',
};
```
- Version `v1` im Key → spätere Änderungen brechen alte Einträge nicht
- Pro User getrennt (wenn Browser geteilt wird)

### 4.2 Server-Seite (minimal)
| Endpunkt | Zweck |
|----------|-------|
| `GET /api/onboard/status` | Liefert `{ welcome_seen: bool, demo_data_loaded: bool, demo_allowed: bool }` |
| `POST /api/onboard/welcome` | Setzt `users.onboarding_seen_at = now()` |
| `POST /api/onboard/demo-data` | Legt Beispieldaten an (idempotent; nur Eigentümer/Admin, 423 bei gesperrter Periode) |
| `DELETE /api/onboard/demo-data` | Entfernt nur die in `demo_records` gemerkten und noch löschbaren Beispieldaten; `{ ok, kept }` |

### 4.3 Dateien (neu / geändert)
```
public/js/
├── onboard.js           # Neue Modul: Willkommens-Screen, Tour-Controller, Tooltip-Registry
├── ui.js                # emptyState() erweitert (illustration, valueProp, secondaryAction)
├── app.js               # Initialisierung: loadInstance() → onboardingStatus → ggf. Welcome-Modal
└── vendor/
    ├── driver.js.iife.js  # driver.js 1.14.0 (MIT, selbst gehostet)
    └── driver.css

public/css/app.css       # .popover, .onboard-welcome, .empty--illustrated, Tour-Highlight-Styles

src/routes/onboard.js    # Neue Router: /api/onboard/*
src/migrations/00NN_onboarding.js  # users.onboarding_seen_at, Demo-Daten-Flag
```

### 4.4 i18n
- Neue Keys in `public/js/i18n/locales/onboard.js` (DE + EN)
- Tooltip-Texte ebenfalls in `public/js/i18n/locales/onboard.js` unter `onboard.tooltip.*` (DE + EN); `registerTooltip()` bekommt den Schlüssel (`textKey`) und löst ihn erst beim Anzeigen auf
- Bestehende `at()`-Funktion genutzt, kein neuer Mechanismus

---

## 5. Design-Spezifikation (Leitsystem-konform)

### Farben
| Element | Variable | Wert |
|---------|----------|------|
| Willkommens-Card | `panel` + `--shadow-lg` | weiß + Overlay-Schatten |
| Primär-CTA | `primary` / `primary-dark` | Waldgrün |
| Sekundär-CTA | `button-ghost` | transparent, Hover `primary-soft` |
| Illustration | `marke-verkauf` / `marke-finanzen` / … | Bereichsfarbe als Quadrat (10px → 120px) |
| Tooltip-Hintergrund | `panel` | weiß |
| Tooltip-Pfeil | `border` | Haarlinie |
| Tour-Highlight | `box-shadow: 0 0 0 3px var(--primary-soft)` | Fokushof (wie Input-Fokus) |

### Typografie
| Element | Token |
|---------|-------|
| Willkommens-Titel | `display` (26px/800) |
| Willkommens-Text | `body` (14px/400) |
| Tooltip-Text | `body-dense` (13px/400) |
| Empty-State-Überschrift | `title` (16px/700) |
| Empty-State-Text | `body` (14px/400) |

### Abstände
- Card-Padding: `spacing.card` (20px)
- Gap zwischen Elementen: `spacing.md` (16px)
- Illustration oben: `spacing.lg` (24px) Rand

### Illustrationen
- **Stil:** Gezeichnete 16px-Strich-Icons (wie `icon()`), auf 120px skaliert, in Bereichsfarbe (`marke-*`) als gefülltes Quadrat mit weißem Icon
- **Quelle:** `public/img/onboard/*.svg` (neu, 6 Stück: invoice, payment, client, project, expense, einvoice)
- **Fallback:** Keine Illustration → Text-Only Empty State (bestehendes Verhalten)

---

## 6. Rollout-Plan

| Phase | Umfang | Ziel |
|-------|--------|------|
| **1. Empty States 2.0** | `ui.js` + 6 SVG + i18n | Alle leeren Listen werden zu Einstiegspunkten; sofortiger Wert für Beta-Tester |
| **2. Willkommens-Screen** | `onboard.js` + Modal + Server-Flag | Erstlogin-Erlebnis; „Loslegen“ führt zu Rechnung neu |
| **3. Tooltips** | `onboard.js` + Registry + 8 Tooltips | Kontextuelle Hilfe bei Kern-Features |
| **4. Demo-Daten** | `/api/onboard/demo-data` + Button | Ein-Klick-Beispieldaten für Gelegenheitsnutzer |
| **5. Tour** | Driver.js + 5 Schritte | Optional, über Hilfe-Menü erreichbar |

**Abhängigkeiten:** Phase 1 unabhängig. Phase 2 braucht Migration. Phase 3–5 bauen auf Phase 2 auf.

---

## 7. Offene Entscheidungen

1. **Demo-Daten standardmäßig laden?** – Nein, Opt-in (Checkbox im Welcome-Screen). Vermeidet „Müll“ in echten Firmen.
2. **Tour automatisch beim ersten Login?** – Nein, nur auf Wunsch („Tour starten“). Erfahrene Nutzer nicht nerven.
3. **Video-Links in Empty States?** – Ja, Platzhalter für spätere 2-Min-Tutorials (YouTube/Vimeo, `rel="noopener"`).
4. **Server-seitiges Onboarding-Flag (`users.onboarding_seen_at`) nötig?** – Ja, damit Gerätewechsel/Inkognito nicht Welcome-Screen wiederholen.
5. **Driver.js als Vendor-File oder npm?** – Vendor-File in `public/vendor/` (kein Build-Schritt, CSP-konform).

---

## 8. Nächste Schritte

1. **Entscheidung:** Welche Phasen jetzt bauen? (Empfehlung: 1 + 2 für Beta-Start)
2. **Illustrationen:** 6 SVGs zeichnen (oder aus vorhandenem Icon-Set ableiten)
3. **Migration:** `00NN_onboarding.js` anlegen (`users.onboarding_seen_at TIMESTAMP NULL`)
4. **Implementation:** `onboard.js` + `emptyState()`-Erweiterung + Router
5. **Test:** `npm run test:ui` deckt neue Modals/Tooltips ab; manueller Durchlauf mit Beta-Testern

---

## 6. Stand nach der Browser-Prüfung (2026-12-09)

Durchgespielt im Browser gegen eine Wegwerf-Datenbank, mit neuem Konto über das Registrierungsformular, in den Optiken
„Leitsystem“ und „Klassisch“. Gefunden und behoben:

| Befund | Behebung |
|---|---|
| Willkommens-Screen erschien nach Registrierung oder Anmeldung erst nach einem Neuladen | `startOnboarding()` in `app.js` läuft auch nach der Anmeldung |
| Nach „Loslegen“ mit Beispieldaten blieb das Dashboard leer bis zum Neuladen | Ansicht wird nach dem Willkommens-Screen neu gezeichnet |
| Abstände fehlten (Variablen `--spacing-*` nirgends definiert): Häkchen überdeckten Text, leere Ansichten ohne Luft | Variablen in `:root` von `app.css`, gelten für beide Optiken |
| Tour startete nicht: `public/vendor/driver.min.js` war kein lauffähiges driver.js | echtes driver.js 1.14.0, Tour auf das Dashboard, Texte ohne falsche Versprechen (kein Autospeichern, keine klickbaren Kennzahlen, keine Farben in „Klassisch“) |
| Tooltips erschienen doppelt (jede Ansicht hängte neue Listener an), Schließen-Knopf zeigte einen Mülleimer | ein Element wird nur einmal belegt, Schließen mit × |
| Knöpfe „Beispieldaten laden“ in leeren Ansichten ohne Wirkung, auch bei Angeboten, Lieferanten und Projekten, für die es keine Beispieldaten gibt | Klick lädt die Beispieldaten; Knopf nur bei Kunden, Produkten, Rechnungen und Ausgaben und nur für Eigentümer/Admins |
| Links „2-min-Tutorial ansehen: rechnung-erstellen“ führten ins Leere | entfernt |
| „Beispieldaten entfernen“ gab es nur als API | Karte in Einstellungen → Firma & Nummern, solange Beispieldaten da sind |
| Hilfe-Menü nannte die Willkommensseite „Später erkunden“; `#/` zeigte „Seite nicht gefunden“ | Eintrag „Willkommensseite“; `#/` führt zum Dashboard |

### Nachtrag 2026-12-22: Einstieg, Tour, Willkommen

- Der Willkommens-Screen nennt fünf Schritte (Firmendaten, Kunde, Rechnung, Ausstellen, PDF); „Tutorial starten“ öffnet dieselben fünf
  als Strecke „Deine erste Rechnung“ über den eingeklappten Kapiteln.
- Firmendaten stehen am Anfang: Ohne sie entstand in vier Schritten eine Rechnung ohne Anschrift und Steuernummer, die sich
  nach dem Ausstellen nicht mehr ergänzen lässt (Gutachten Runde 5). Aus demselben Grund zählt ein Kunde erst mit
  Anschrift, und das Ausstellen nennt fehlende Angaben, statt sie zu verbieten.
- Tour und Willkommensseite stehen unten auf der Tutorial-Seite statt im Hilfe-Menü: Fünf Einträge, darunter Tour und
  Tutorial nebeneinander, waren für neue Nutzer nicht zu unterscheiden (Gutachten Runde 3).

*Anhang: driver.js-Lizenz (MIT) – erlaubt Selbsthosting und Änderung. Lizenztext: `public/vendor/driver.js.LICENSE`.*