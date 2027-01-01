# Verfahrensdokumentation (Vorlage)

**zur ordnungsmäßigen Führung und Aufbewahrung der Bücher, Aufzeichnungen und Unterlagen in elektronischer Form sowie zum Datenzugriff (GoBD)**

| | |
|---|---|
| **Unternehmen** | {{COMPANY_NAME}} |
| **Anschrift** | {{COMPANY_ADDRESS}} |
| **USt-IdNr.** | {{COMPANY_VAT}} |
| **E-Mail** | {{COMPANY_EMAIL}} |
| **Telefon** | {{COMPANY_PHONE}} |
| **Verfahren / Software** | Belegbaum – Rechnungsprogramm, Version `<eintragen>` |
| **Erstellt am** | {{GENERATED_AT}} |
| **Periodensperre (Stichtag)** | {{LOCK_DATE}} |
| **Dokumentenstand** | Version `<eintragen>`, freigegeben am `<Datum>` durch `<Name>` |

> **Vorlage:** Dieses Dokument ist eine Vorlage, kein fertiger Nachweis. Angaben zum Unternehmen und zum
> Systemzustand setzt Belegbaum beim Abruf (`GET /api/audit/verfahrensdokumentation`) ein. Felder in spitzen
> Klammern `<…>` füllt das Unternehmen selbst aus; Beschreibungen, die nicht zum eigenen Betrieb passen, sind
> anzupassen oder zu streichen. Belegbaum ist weder zertifiziert noch von Steuerberatung, Wirtschaftsprüfung oder
> Finanzverwaltung geprüft.
>
> Diese Verfahrensdokumentation beschreibt den Einsatz der Software **Belegbaum** zur
> Erstellung, Verarbeitung, Speicherung und Aufbewahrung steuerrelevanter Unterlagen.
> Sie orientiert sich am BMF-Schreiben zu den GoBD (vom 28.11.2019) sowie an den
> einschlägigen handels- und steuerrechtlichen Vorschriften (§ 238, § 239, § 257 HGB;
> § 145–147 AO). Sie ist **keine Steuer- oder Rechtsberatung**; die konkreten
> Aufbewahrungsfristen und Pflichten sind im Einzelfall mit dem Steuerberater abzustimmen.

---

## 1. Zweck und Geltungsbereich

Diese Dokumentation dient dem Nachweis, dass das eingesetzte Verfahren geeignet ist,
Bücher, Aufzeichnungen und sonstige Unterlagen vollständig, richtig, zeitgerecht,
geordnet und unveränderbar zu führen. Sie richtet sich an:

- die Geschäftsführung und das mit der Buchhaltung betraute Personal,
- den Steuerberater / die Steuerberaterin,
- die Finanzverwaltung im Rahmen von Außenprüfungen sowie
- Datenschutz- und Revisionseinrichtungen.

Erfasst sind alle in Belegbaum abgebildeten Geschäftsvorfälle:

| Vorgang | Beschreibung |
|---|---|
| Angebote | Erstellung, Versionierung, Annahme (inkl. E-Signatur) |
| Auftragsbestätigungen, Lieferscheine | Erstellung aus Angebot oder Rechnung, Ausstellung, Stornierung |
| Rechnungen | Standard, Gutschrift, Pro-forma, wiederkehrend, Anzahlungs-/Schlussrechnung |
| Zahlungen | manuell, Teil-/Vollzahlung, Online-Zahlung, Bankabgleich |
| Ausgaben | laufende und wiederkehrende Ausgaben |
| Kassenbuch (optional) | bare Zahlungen, bar bezahlte Ausgaben, Einlagen, Entnahmen, Kassensturz |
| Anlagenverzeichnis (optional) | Anlagen mit Anschaffungskosten, Abschreibung, Buchwert und Abgang |
| Mahnwesen | Mahnstufen, Mahnlauf, Mahngebühren, Verzugszinsen (berechnet und mitgeteilt, nicht in die Rechnung gebucht) |
| Stammdaten | Kunden, Produkte, Lieferanten, Projekte |
| Exporte | XRechnung (UBL 2.1 / EN16931), DATEV, CSV |
| Kundenportal | Einsicht und Annahme durch den Kunden |

---

## 2. Anwender und Verantwortlichkeiten

| Rolle | Verantwortung | Name (ausfüllen) |
|---|---|---|
| Geschäftsführung / Inhaber | Freigabe der Verfahrensdokumentation, Einrichtung des internen Kontrollsystems | `<Name>` |
| Buchhaltung / Finanzen | Erfassung und Prüfung der Belege, Mahnwesen, Zahlungsabgleich | `<Name>` |
| IT-Verantwortliche(r) | Betrieb, Datensicherung, Zugriffsschutz, Updates | `<Name>` |
| Steuerberater(in) | Prüfung und Übernahme der Daten, Fristenüberwachung | `<Name>` |
| Datenschutzbeauftragte(r) | Überwachung der DSGVO-Konformität | `<Name>` |

Die Rollen werden in Belegbaum technisch über **Benutzerrollen** abgebildet:

- **owner** – Vollzugriff, Mandanten-/Teamverwaltung, Vergabe der Eigentümerrolle,
- **admin** – Vollzugriff inkl. Einstellungen und Team (keine Eigentümer),
- **member** – Erfassung und Bearbeitung der Fachmodule, keine Verwaltungsbereiche,
- **accountant** – Belege, Zahlungen, Ausgaben, Berichte und Export bearbeiten; Kunden, Produkte und Projekte nur lesen,
- **viewer** – ausschließlich Lesezugriff (serverseitig erzwungen, HTTP 403 bei Schreibversuchen).

Je Mitglied können die Rechte **pro Modul** (Rechnungen, Angebote, Kunden, Produkte, Zahlungen, Ausgaben, Projekte,
Berichte, Export/Import, Archiv/GoBD, Verwaltung) auf *keine*, *lesen* oder *schreiben* gesetzt werden. Änderungen an
Rollen und Rechten werden in der Hash-Kette protokolliert. API-Tokens handeln mit der Rolle ihres Erstellers, auf Wunsch zusätzlich eingeschränkt (nur lesen oder je Modul).

---

## 3. Systemübersicht und technische Umgebung

| Komponente | Ausprägung |
|---|---|
| Anwendung | Belegbaum, Node.js + Express |
| Datenbank | PostgreSQL 14+ (in diesem Betrieb: Version `<eintragen>`) |
| Frontend | Webbrowser (SPA, ES-Module, kein Build-Schritt) |
| Anmeldung | JWT im HttpOnly-Cookie; optionale Zwei-Faktor-Authentifizierung (TOTP); optional Passkey (WebAuthn) |
| API-Zugriff | API-Tokens (`Authorization`-Header) mit pro Token definierter Firma |
| PDF-Erzeugung | PDFKit (serverseitig) |
| Ablage Anhänge | Dateisystem, Ordner `data/uploads` |
| Betrieb | Self-hosted (Docker oder Node.js-Dienst): `<Betriebsform, Standort und Betreiber des Servers eintragen>` |

**Mandantentrennung:** Alle Fachdaten sind über `company_id` einer Firma zugeordnet.
Mehrere Firmen/Mandanten können von einem Benutzerkonto aus verwaltet werden; die
aktive Firma wird serverseitig aufgelöst und bei jeder Abfrage berücksichtigt.

---

## 4. Ordnungsmäßigkeit der Datenerfassung

### 4.1 Belegarten und Nummernkreise

Jeder Beleg erhält eine **fortlaufende, eindeutige Belegnummer** je Firma und Belegart.
Die Nummernkreise sind frei konfigurierbar (Präfix, nächste Nummer, Vorlage mit
Platzhaltern `{prefix}{YYYY}{MM}-{0000}`). Eindeutigkeit wird durch einen
Datenbank-Index (`UNIQUE (company_id, number)`, bei Auftragsbestätigungen und
Lieferscheinen zusätzlich je Belegart) erzwungen; eine doppelte Vergabe ist
technisch ausgeschlossen.

| Belegart | Standardpräfix | Nummernkreis |
|---|---|---|
| Rechnungen | `RE-` | fortlaufend |
| Gutschriften | `GU-` | fortlaufend |
| Pro-forma | `PF-` | fortlaufend |
| Angebote | `AN-` | fortlaufend |
| Auftragsbestätigungen | `AB-` | fortlaufend |
| Lieferscheine | `LS-` | fortlaufend |
| Zahlungen | `ZA-` | fortlaufend |
| Kasseneinträge | ohne | fortlaufend ab 1, lückenlos |

### 4.2 Erfassungsprozesse

1. **Angebot:** Erfassung der Positionen, Kunde, Steuermodus; Versand per E-Mail oder
   öffentlichem Link; Annahme durch den Kunden inkl. E-Signatur (Name, Unterschrift,
   IP-Adresse, Zeitstempel).
2. **Rechnung:** Übernahme aus Angebot oder Neuerfassung; Berechnung von Rabatten,
   Umsatzsteuer und Summen serverseitig (`calculateTotals`).
3. **Zahlung:** Erfassung manuell, automatisch (Teilzahlung/Verrechnung offener Posten),
   über Online-Zahlung (Stripe oder PayPal; experimentell, vor produktiver Nutzung
   gesondert zu prüfen) mit Rückkehr-Verifikation oder als Sammelaktion
   „als bezahlt markieren“ (je Rechnung eine Zahlung über den offenen Betrag; Entwürfe,
   stornierte Rechnungen und Gutschriften sind ausgeschlossen). Der Zahlungsstatus der
   Rechnung wird serverseitig aus den verrechneten Beträgen neu abgeleitet. Ein Rest, der auf keine offene
   Rechnung passt, wird nur nach Rückfrage erfasst, als Zahlung ohne Rechnung. Ein Beleg mit Zahlungen kann nicht
   storniert werden; Rechnungen werden dann per Gutschrift korrigiert.
4. **Ausgabe:** Erfassung mit Datum, Kategorie, Vorsteuer und optionaler Weiterberechnung.
   Belege (PDF oder Bild) werden beim Speichern unverändert im WORM-Archiv abgelegt. Fotos, die in der Anwendung
   aufgenommen werden, verkleinert der Browser vorher (längste Kante höchstens 3000 Pixel, JPEG). Eine Übersicht nennt
   Ausgaben ohne Beleg. Anhänge aus dem Postfach ohne E-Rechnung erscheinen als Entwurf und werden erst gebucht und
   archiviert, wenn ein Benutzer sie übernimmt; verworfene Entwürfe werden protokolliert, ihre Dateien gelöscht.
   Umgang mit Papierbelegen nach der Digitalisierung: `<Aufbewahrung oder Vernichtung, Kontrolle, Zuständigkeit eintragen>`.
5. **Bankabgleich:** Import von Kontoauszügen (CAMT.053, CAMT.052, CSV); bereits vorhandene
   Umsätze werden erkannt und ausgelassen. Das Programm schlägt Rechnungen mit Begründung vor,
   gebucht wird nach Bestätigung oder bei manueller Zuordnung. Über die Schnittstelle lassen sich
   eindeutige Zuordnungen auch automatisch buchen.
6. **Sammelaktionen:** Statuswechsel, Versand, Umwandlung von Angeboten, Bezahlt-Markierung
   und Löschung mehrerer Belege werden **je Beleg einzeln** ausgeführt – mit Prüfung der
   Periodensperre, Eintrag in der Hash-Kette und Archivversion wie bei der Einzelaktion.
   Nicht zulässige Belege werden übersprungen und mit Grund gemeldet.
7. **Anzahlungs- und Schlussrechnung:** Zu einem Angebot können Anzahlungsrechnungen
   (Prozentsatz oder Nettobetrag, zusammen höchstens der Nettobetrag des Angebots) erstellt
   werden. Sie sind reguläre Rechnungen aus dem Rechnungs-Nummernkreis mit Kennzeichen
   `is_deposit` und Verweis auf das Angebot; bei mehreren Steuersätzen wird je Satz eine
   anteilige Position gebildet. Bei der Umwandlung des Angebots (bzw. nachträglich über
   „Anzahlungen anrechnen“ in einer Entwurfs-Schlussrechnung) werden **versendete, nicht
   stornierte** Anzahlungen je Steuersatz als Abzugsposition (Menge −1, positiver
   Einzelpreis) angerechnet; so mindern sich Entgelt und Umsatzsteuer der Schlussrechnung
   um die bereits abgerechneten Beträge (§ 14 Abs. 5 UStG). Ein Belegrabatt wirkt nicht auf
   Abzugspositionen. Die Anrechnung (`deposit_applied_to`) wird in derselben Transaktion
   gesetzt, protokolliert und als neue Archivversion der Anzahlungsrechnung abgelegt; eine
   doppelte Anrechnung ist technisch ausgeschlossen. Angerechnete Anzahlungsrechnungen
   können nicht mehr geändert, storniert oder gelöscht werden. Wird die Schlussrechnung
   storniert oder gelöscht, wird die Anrechnung (protokolliert) aufgehoben; eine stornierte
   Schlussrechnung mit Abzugspositionen kann nicht reaktiviert werden. In der XRechnung
   trägt die Anzahlungsrechnung den Typcode 386, die Schlussrechnung verweist auf die
   angerechneten Anzahlungen (BG-3). *Die steuerliche Darstellung ist vor produktiver
   Nutzung mit der Steuerberatung abzustimmen.*

8. **Import:** Beim CSV-Import entstehen Rechnungen und Angebote als **Entwurf mit neuer Nummer**
   (die Ursprungsnummer steht in den Notizen) und durchlaufen Periodensperre, Archivierung und Hash-Kette wie
   manuell erfasste Belege; Fremdverweise werden nur innerhalb der eigenen Firma aufgelöst. Ein Trockenlauf
   schreibt nichts.
   Ausnahme sind **Altbelege**: Rechnungen, die in einem anderen Programm ausgestellt wurden, kommen mit Originalnummer,
   Datum, Beträgen und dem vorher bezahlten Betrag in den Bestand. Sie sind gekennzeichnet, lassen sich weder bearbeiten noch
   löschen und verbrauchen keine Nummer aus dem eigenen Nummernkreis. Umsatz und Umsatzsteuer weist das frühere Programm nach; hier zählt nur, was nach der
   Übernahme geschieht (Zahlung, Skonto, Mahngebühr, Gutschrift). Jede Übernahme steht mit eigenem Eintrag in der Hash-Kette
   und mit eigener Version im Archiv. Eine falsche Übernahme wird storniert, nicht gelöscht. Das Original der Rechnung liegt
   nicht in Belegbaum. Aufbewahrung der Unterlagen aus dem früheren Programm: `<Programm, Ablageort, Zugriff eintragen>`.
9. **Auftragsbestätigung und Lieferschein:** Eine Auftragsbestätigung entsteht aus einem angenommenen Angebot und
   übernimmt dessen Positionen, Preise und Summen unverändert; je Angebot ist höchstens eine nicht stornierte möglich.
   Ein Lieferschein entsteht aus einem angenommenen Angebot oder einer Rechnung und enthält **keine Preise**, auch nicht
   in Datenbank und Archiv. Teillieferungen sind möglich: Vorgeschlagen werden die Mengen, die noch auf keinem anderen
   nicht stornierten Lieferschein desselben Auftrags stehen. Beide Belege beginnen als Entwurf. Nur Entwürfe können
   geändert oder gelöscht werden, ausgestellte Belege werden storniert. Belegänderung, Archivversion mit PDF und Eintrag
   in der Hash-Kette werden in **einer** Transaktion geschrieben. Die Periodensperre gilt für das Belegdatum:
   In einer gesperrten Periode wird nichts angelegt, geändert, ausgestellt oder gelöscht. Zwei Ausnahmen verhindern, dass
   ein alter Beleg seinen Auftrag dauerhaft blockiert: Ein liegen gebliebener Entwurf kann auf ein Datum in einer offenen
   Periode verschoben werden, und ein ausgestellter Beleg kann storniert werden; Archiv und Hash-Kette halten das unter dem
   Tag der Stornierung fest. Beide Belege buchen nichts: Der Lagerbestand sinkt allein mit der Rechnung.
   Wird deren Entwurf gelöscht oder die Rechnung storniert, wird die entnommene Menge in derselben Transaktion zurückgebucht.
10. **Kassenbuch (optional, je Firma einschaltbar):** Es beginnt mit einem gezählten Anfangsbestand. Zahlungen mit der Zahlungsart
    „Bar“ (auf Gutschriften als Auszahlung) und bar bezahlte Ausgaben werden in derselben Datenbanktransaktion eingetragen, in der sie gespeichert werden. Von Hand
    werden nur Privateinlagen und -entnahmen, Bankabhebungen und -einzahlungen sowie Kassenstürze erfasst.
    Einträge haben lückenlos fortlaufende Nummern und können weder geändert noch gelöscht werden. Korrekturen erfolgen durch Gegenbuchung mit
    Verweis auf den ursprünglichen Eintrag, bei Einträgen von Hand mit Pflicht-Begründung. Eine Gegenbuchung trägt den Tag
    des ursprünglichen Eintrags; ist dieser gesperrt, bei Einträgen von Hand den Tag der Korrektur. Der Tag der Erfassung wird
    gesondert gespeichert und bei Abweichung angezeigt. Buchungen, durch die der Bestand an irgendeinem Tag unter null fiele, werden
    abgewiesen, ebenso Buchungen in der Zukunft und in gesperrten Perioden. Beim Kassensturz wird der gezählte Betrag
    festgehalten und eine Differenz gebucht. Ein begonnenes Kassenbuch lässt sich nicht ausschalten. Belegbaum ist keine
    Registrierkasse und hat keine technische Sicherheitseinrichtung (§ 146a AO).
    Zuständigkeit, Aufbewahrungsort der Kasse und Rhythmus der Kassenstürze: `<eintragen; streichen, wenn kein Kassenbuch geführt wird>`.
11. **Anlagenverzeichnis (optional, je Firma einschaltbar):** Erfasst werden Bezeichnung, Anschaffungstag und -kosten, Methode,
    Nutzungsdauer und Abgang. Abschreibungen und Buchwerte berechnet Belegbaum bei jedem Aufruf neu aus diesen Angaben. Jede
    Erfassung, Änderung und Löschung steht mit altem und neuem Wert in der Hash-Kette. Liegt das Sperrdatum auf oder nach dem
    31. Dezember eines Jahres, weist der Server Eingaben ab, die Beträge dieses Jahres ändern würden. Eine Ausgabe mit Anlage lässt
    sich nicht löschen und nicht unter die Kosten der Anlage senken. Schaltet man das Verzeichnis aus, bleiben die Anlagen
    gespeichert, die EÜR-Übersicht zählt aber wieder die vollen Kaufpreise, auch für gesperrte Jahre.
    Ein- und Ausschalten steht in der Hash-Kette.
    Zuständigkeit und Prüfung der Nutzungsdauern: `<eintragen; streichen, wenn kein Anlagenverzeichnis geführt wird>`.

Alle Datums- und Betragsangaben werden serverseitig validiert; leere Datumswerte werden
als `NULL` geführt. Eine Belegerfassung ohne Pflichtangaben (z. B. Kunde, Betrag) wird
abgewiesen.

---

## 5. Unveränderbarkeit und Nachvollziehbarkeit

Belegbaum kombiniert drei Mechanismen zur Erfüllung der GoBD-Anforderungen an
Unveränderbarkeit und Nachvollziehbarkeit.

### 5.1 Periodensperre

Für jede Firma kann ein **Sperrdatum** (`lock_date`) gesetzt werden. Buchungen bis
einschließlich dieses Datums sind unveränderlich. Der Server prüft dies bei jedem
Erstellen, Ändern, Löschen und Statuswechsel von Rechnungen, Angeboten, Zahlungen und
Ausgaben und weist den Vorgang mit **HTTP 423 (Locked)** ab.

Die Sperre wirkt als **Festschreibung** und lässt sich nur **vorwärts** verschieben (Eigentümer und Administratoren).
- **Korrektur eines Tippfehlers:** Ein früheres Datum oder das Aufheben der Sperre ist nur **binnen 24 Stunden** nach
  dem Setzen möglich. Das darf ausschließlich der Eigentümer (nicht per API-Token), mit **Pflicht-Begründung**.
- **Grenze:** Auch dann geht eine Korrektur nie hinter die zuvor bereits festgeschriebene Sperre zurück.
- **Danach** ist die Sperre endgültig.
- **Protokoll:** Jede Änderung steht mit altem und neuem Datum sowie der Begründung im Aktivitätsprotokoll und in der
  Hash-Kette.

### 5.2 Hash-Kette (append-only Audit-Log)

Jede protokollierte Aktion (Erstellen, Ändern, Löschen, Statuswechsel, Versand,
Mahnung, Export, Anmeldung u. a.) erzeugt ein **Kettenglied** in der Tabelle
`audit_chain`. Es gilt:

```
hash_n = SHA-256( prev_hash_n | seq | event_type | entity | entity_id |
                  user_id | message | payload_hash | occurred_at )
prev_hash_n = hash_(n-1)
```

- Die Nutzdaten werden **kanonisch** serialisiert (rekursiv sortierte Objektschlüssel),
  sodass der Hash reproduzierbar ist.
- Die Sequenz `seq` ist je Firma fortlaufend und lückenlos.
- Konkurrierende Schreiber werden über einen PostgreSQL-Advisory-Lock serialisiert.
- Aktivitätsprotokoll und Kettenglied werden **atomar in einer Transaktion** geschrieben.

Eine nachträgliche Änderung, Löschung oder Umordnung eines Glieds ist damit
technisch erkennbar: Die Kette bricht, und die Integritätsprüfung meldet die erste
fehlerhafte Sequenz mit Begründung.

### 5.3 WORM-Belegarchiv

Bei Erstellung, Änderung, Statuswechsel und Löschung wird ein **versionierter,
unveränderlicher Snapshot** des Belegs in `archive_documents` abgelegt. Der Snapshot
enthält:

- den vollständigen Beleginhalt als JSON (Positionen, Summen, Kunde, Steuerfelder),
- den SHA-256-Hash des Inhalts (`content_hash`),
- das **zum Ausstellungszeitpunkt gültige PDF** als Binärdaten (`pdf`) – bei eingeschaltetem ZUGFeRD das PDF/A-3 mit
  eingebetteter E-Rechnung (`factur-x.xml`), also genau die Fassung, die der Kunde erhält; deren strukturierter
  XML-Teil ist maßgeblich,
- den SHA-256-Hash des PDFs (`pdf_hash`; eine spätere Änderung des PDF-Designs betrifft nur neu erzeugte PDFs, nie archivierte Snapshots),
- bei **empfangenen E-Rechnungen** (Belegart `expense`) statt eines erzeugten PDFs die **Originaldatei**, so wie sie
  eingegangen ist (XRechnung-XML oder ZUGFeRD-PDF), bitgenau und mit ihrem SHA-256-Hash; der Snapshot enthält die daraus
  gelesenen Daten der Ausgabe. Wird die Ausgabe gelöscht, bleibt das Original erhalten und die Löschung wird als neue
  Version vermerkt,
- bei **Belegen zu Ausgaben** (PDF, JPEG, PNG, WebP) ebenso die **Originaldatei**, je Beleg eine Version; wird ein Beleg
  von der Ausgabe entfernt, bleibt seine Version erhalten und das Entfernen steht in der Hash-Kette,
- die Versionsnummer sowie den Hash der Vorgängerversion (Verkettung),
- Zeitpunkt und auslösenden Benutzer.

**Schreibschutz (WORM):** PostgreSQL-Trigger (`belegbaum_block_mutation`) verbieten
`UPDATE`, `DELETE` und `TRUNCATE` auf `archive_documents`, `audit_chain` und `cash_entries` (Kassenbuch). Ein
Änderungsversuch wird von der Datenbank mit einem Fehler abgewiesen — auch dann, wenn
er nicht über die Anwendung erfolgt.

### 5.4 Integritätsprüfung

Die Anwendung stellt unter *Archiv & GoBD* sowie über die API eine Prüfung bereit, die:

- die Hash-Kette rekonstruiert und mit den gespeicherten Hashes vergleicht,
- die Vorgänger-Verkettung und die Lückenlosigkeit der Sequenz prüft,
- die Inhalts-Hashes aller Archivversionen nachrechnet,
- optional (**Tiefenprüfung**) die archivierten PDF-Bytes erneut hasht,
- die Vollständigkeit gegen die Anzahl der Aktivitätsprotokolleinträge abgleicht.

Ein **Audit-Export (JSON)** enthält die vollständige Kette, das Kassenbuch, das Anlagenverzeichnis, das Archiv (ohne Binär-PDF)
und das aktuelle Prüfergebnis und kann der Betriebsprüfung übergeben werden.

---

## 6. Zugriffsberechtigungen und Datensicherheit

- **Authentifizierung:** JWT im HttpOnly-Cookie (kein Zugriff per JavaScript) bzw.
  API-Token mit SHA-256-gehashtem Token. Passwörter werden mit **bcrypt** gehasht.
- **Zwei-Faktor-Authentifizierung:** optional per TOTP (RFC 6238), Einrichtung mit
  QR-Code.
- **Passkeys:** optional (WebAuthn), Anmeldung nur mit entsperrtem Gerät; Hinzufügen und Entfernen
  stehen im Protokoll.
- **Rollenmodell:** siehe Abschnitt 2; Rechte sind je Modul abstufbar (keine/lesen/schreiben).
- **Mandantentrennung:** siehe Abschnitt 3. Verweise in Eingaben (Kunde, Rechnung,
  Produkt, Projekt, Lieferant) werden serverseitig auf Zugehörigkeit zur eigenen Firma
  geprüft; fremde Datensätze werden abgewiesen.
- **Instanz-Administratoren:** Datensicherung, Wiederherstellung und Systemüberwachung
  betreffen alle Mandanten und sind nur den per `BELEGBAUM_ADMIN_EMAILS` festgelegten
  Personen zugänglich (ohne Festlegung: dem zuerst registrierten Benutzer).
- **Transportverschlüsselung:** im Produktivbetrieb über Reverse-Proxy (HTTP**S**).
- **Öffentliche Links:** Belege sind nur über zufällige, nicht erratbare
  `public_token` erreichbar; der Zugriff wird nicht über Suchmaschinen gefördert.
- **Portal:** Kunden melden sich mit eigenem Passwort an und sehen ausschließlich ihre
  eigenen, versendeten Belege (Eigentumsprüfung serverseitig). Ist dieselbe E-Mail-Adresse
  bei mehreren Firmen hinterlegt, wählt der Kunde nach erfolgreicher Passwortprüfung die
  Firma aus; die Sitzung ist an genau einen Kunden und eine Firma gebunden.

---

## 7. Datensicherung und Wiederherstellung

| Maßnahme | Beschreibung |
|---|---|
| Datenbanksicherung | `pg_dump` der gesamten PostgreSQL-Datenbank (alle Mandanten, inkl. Hash-Kette und WORM-Archiv) – manuell unter *Einstellungen → Datensicherung* oder automatisch (`BELEGBAUM_BACKUP_INTERVAL_H`) |
| Anhänge | Werden im selben Backup-Archiv mitgesichert (`uploads/`) |
| Integrität der Sicherung | Jedes Archiv enthält ein Manifest mit SHA-256-Prüfsumme des Dumps, Programmversion und Migrationsstand |
| Aufbewahrung der Sicherungen | Versionierte, externe Sicherung (getrennt vom Produktivsystem): `<Ort, Verschlüsselung, Aufbewahrungsdauer eintragen>`; automatische Backups werden rotiert (`BELEGBAUM_BACKUP_KEEP`) |
| Wiederherstellung | Aus der Anwendung (Instanz-Admin, Passwortbestätigung) oder manuell per `pg_restore` |

**Ablauf einer Wiederherstellung aus der Anwendung:**

1. Das Archiv wird geprüft (nur erlaubte Inhalte, Prüfsumme, keine Sicherung aus einer neueren
   Programmversion).
2. Der aktuelle Stand wird automatisch als **Sicherheits-Backup** (`…-pre-restore.tar.gz`)
   gesichert. Diese Sicherungen lassen sich in der Anwendung nicht löschen, damit nachvollziehbar
   bleibt, welcher Stand überschrieben wurde.
3. Die Anwendung wechselt in den Wartungsmodus (keine Buchungen möglich), der Dump wird in einer
   einzigen Transaktion eingespielt (alles oder nichts), ausstehende Migrationen werden nachgezogen.
4. In der Hash-Kette **jeder Firma** wird der Vorgang als `system.backup_restored` protokolliert
   (Quelle, Stand, Sicherheits-Backup); anschließend wird die Kette jeder Firma geprüft.
5. Zusätzlich wird jeder Vorgang in `restore-log.jsonl` im Backup-Verzeichnis festgehalten – außerhalb
   der Datenbank, damit das Protokoll jede Wiederherstellung übersteht.

> **Wichtig:** Nach einer Wiederherstellung entspricht die Hash-Kette dem Stand der Sicherung.
> Buchungen, die danach erfolgt waren, sind nur noch im Sicherheits-Backup enthalten und müssen –
> sofern fachlich erforderlich – erneut erfasst werden. Eine Wiederherstellung ist daher ein
> dokumentationspflichtiger Vorgang (Grund, Freigabe, Nacherfassung); Abstimmung mit der
> Steuerberatung empfohlen.

Empfohlenes Sicherungskonzept (an die eigenen Erfordernisse anzupassen):

- **täglich** vollständige logische Sicherung, Aufbewahrung mindestens 30 Tage,
- **monatlich** eine Sicherung außer Haus (Off-Site),
- **regelmäßiger Wiederherstellungstest** (mindestens jährlich) mit Dokumentation.

> Hinweis: Die Datenbank-Trigger schützen die Integrität im laufenden Betrieb. Da ein
> Datenbank-Administrator Trigger technisch entfernen könnte, sind ergänzend die
> **DB-Benutzerrechte einzuschränken**, Sicherungen unveränderbar aufzubewahren und
> periodisch Prüfsummen (z. B. den letzten Ketten-Hash) extern zu sichern
> (`node scripts/maintenance.js seal --json`; Vergleich später mit `seal --compare`). Siehe
> Abschnitt 12.

**Programm-Updates.** Neue Programmstände werden über eine feste Update-Prozedur eingespielt
(`npm run db:update`, auf dem eigenen Server `belegbaum-host update`; der Programmstart nutzt
dieselbe Prozedur, wenn Datenbankänderungen ausstehen):

1. **Vorprüfung** (ändert nichts): Hash-Kette und Belegarchiv jeder Firma werden vollständig
   geprüft, einschließlich der archivierten PDF-Dateien; der Schreibschutz (WORM-Trigger) muss
   aktiv sein. Ist etwas nicht in Ordnung, bricht das Update ab, ohne die Datenbank zu verändern.
2. **Sicherung** des gesamten Bestands (`…-update.tar.gz`), bevor die Datenbank angepasst wird.
3. **Anpassung der Datenbankstruktur** (Migrationen). Bestehende Kettenglieder und Archivversionen
   werden dabei nicht verändert.
4. **Nachprüfung**: Kette und Archiv jeder Firma werden erneut vollständig geprüft und mit dem
   Stand vor dem Update verglichen. Zusätzlich wird der Bestand verglichen: Kein Benutzer, keine
   Firma und kein Datensatz der Kerntabellen (Mitgliedschaften, Kunden, Rechnungen, Angebote,
   Zahlungen, Ausgaben) darf durch das Update verloren gegangen sein.
5. **Nachweis**: In der Hash-Kette jeder Firma entsteht ein Eintrag `system.update` mit
   Programmversion, angewendeten Änderungen und Name der Sicherung; jeder Lauf steht zusätzlich in
   `update-log.jsonl` im Backup-Verzeichnis.

Scheitert ein Update nach einer Änderung, bleibt in der Datenbank ein Vermerk „Update
unvollständig“ stehen; solange er steht, startet das Programm nicht. Entweder wird die Ursache
behoben und das Update fortgesetzt (ohne neue Sicherung, aber mit Vergleich gegen den Stand vor dem
abgebrochenen Update (vor jeder Änderung festgehalten, auch gegen einen harten Abbruch des Prozesses), Nachprüfung und Nachweis wie oben; der Eintrag nennt die Fortsetzung und alle
Migrationen), oder die Sicherung aus Schritt 2 wird eingespielt; das ist eine
Wiederherstellung im Sinne dieses Abschnitts. Die Prüfung aus Schritt 1 lässt sich jederzeit
ohne Update ausführen (`npm run db:check`) und eignet sich für die regelmäßige Kontrolle im IKS
(Abschnitt 11). Wer trotz einer bereits dokumentierten Kettenstörung aktualisieren muss, bestätigt sie mit
Begründung (`--known-chain-fault`); die Begründung steht im Protokoll und in der Kette, die Störung wird nicht
repariert. Ein Fingerabdruck über den ganzen Inhalt von Kette und Belegarchiv vor und nach dem Update belegt, dass
bis zum Stand von vor dem Update nichts weiter verändert wurde; die Prozedur meldet in diesem Fall ausdrücklich,
dass die Nachweiskette weiterhin nicht intakt ist. Wird beim Zurückspielen einer Sicherung
verworfen, was danach entstanden ist, nennt das Kettenglied der Wiederherstellung es je Firma; der
jetzige Stand bleibt in der Sicherung „Vor Wiederherstellung“.

---

## 8. Aufbewahrung und Löschung

- Steuerrelevante Unterlagen unterliegen den gesetzlichen Aufbewahrungsfristen nach
  **§ 147 AO** (Bücher/Abschlüsse und Buchungsbelege) sowie **§ 257 HGB**. Die
  jeweils gültigen Fristen ändern sich durch Gesetzgebung; sie sind vom Anwender mit
  der Steuerberatung festzulegen und zu überwachen: `<geltende Fristen je Unterlagenart eintragen>`.
- **Auftragsbestätigungen** sind in der Regel abgesandte Handels- oder Geschäftsbriefe (§ 147 Abs. 1 Nr. 3 AO).
  **Lieferscheine**, die keine Buchungsbelege sind, müssen nach § 147 Abs. 3 AO nur bis zum Versand (abgesandte) bzw.
  Erhalt (empfangene) der Rechnung aufbewahrt werden. Verweist die Rechnung für Angaben wie den Lieferzeitpunkt auf den
  Lieferschein, gehört er zur Rechnung und teilt deren Frist: `<eigene Handhabung eintragen>`. Belegbaum bewahrt beide
  im Archiv auf und löscht sie nicht automatisch.
- Die Aufbewahrung erfolgt **unveränderbar** im WORM-Belegarchiv sowie in der
  Hash-Kette. Ein Löschen eines Belegs über die Anwendung erzeugt eine neue
  Archivversion mit dem Status `deleted`; die früheren Versionen bleiben erhalten.
- Nach Ablauf der Fristen zulässige Löschungen sind zu dokumentieren. Aufgrund der
  WORM-Eigenschaft ist ein physisches Löschen einzelner Datensätze nur über einen
  kontrollierten, protokollierten Administrationsvorgang möglich.

---

## 9. Datenschutz (DSGVO)

- Personenbezogene Daten werden ausschließlich zur Erfüllung des Vertrags und zur
  Erfüllung rechtlicher Pflichten verarbeitet (Art. 6 Abs. 1 lit. b und c DSGVO).
- Betroffenenrechte (Auskunft, Berichtigung, Löschung) sind unter Beachtung der
  gesetzlichen Aufbewahrungspflichten zu erfüllen; ein „Recht auf Vergessen" besteht
  nicht für aufbewahrungspflichtige Unterlagen.
- Der Zugriff ist rollenbasiert beschränkt; Zugriffe werden protokolliert.
- Für Auftragsverarbeitung und Drittlandbezug (z. B. Zahlungsdienstleister) sind
  gesonderte Vereinbarungen erforderlich.

---

## 10. Schnittstellen, Exporte und Datenzugriff

| Schnittstelle | Format | Zweck |
|---|---|---|
| XRechnung / E-Rechnung | XML (UBL 2.1, EN16931) | Rechnungsaustausch mit Behörden |
| ZUGFeRD / Factur-X (optional je Firma) | PDF/A-3b mit eingebettetem CII-XML (Profil EN 16931) | E-Rechnung im Geschäftsverkehr (B2B), zugleich lesbares PDF |
| E-Rechnung empfangen (Import) | XRechnung (UBL/CII), ZUGFeRD/Factur-X-PDF | Eingangsrechnungen als Ausgabe erfassen; Original unverändert im WORM-Archiv |
| DATEV-Buchungsstapel | CSV | Übergabe an die Finanzbuchhaltung |
| CSV-Exporte | CSV | Rechnungen, Ausgaben, Zahlungen, Kunden, Produkte |
| Audit-Export | JSON | Integritätsnachweis / Betriebsprüfung |
| Datenauszug der Firma | ZIP (PDF, Originale, XML, JSON, CSV, SHA-256) | Archivierte Dokumente, Belege, Stammdaten und Protokoll zum Aufbewahren oder Mitnehmen; jeder Abruf wird protokolliert |
| REST-API | JSON (OpenAPI 3.0) | maschineller Datenzugriff, dokumentiert unter `/docs` |

Der Datenzugriff im Sinne der GoBD (Direktzugriff, mittelbarer Zugriff,
Datenträgerüberlassung) wird durch den Audit-Export, die CSV-Exporte und die
dokumentierte REST-API unterstützt.

---

## 11. Internes Kontrollsystem (IKS)

| Kontrolle | Ausgestaltung in Belegbaum |
|---|---|
| Zugriffskontrolle | Rollen mit Modulrechten, 2FA (auch Kundenportal), Token, Mandantentrennung |
| Erfassungskontrolle | Pflichtfelder, serverseitige Validierung, eindeutige Nummernkreise |
| Vollständigkeitskontrolle | Abgleich Kette ↔ Aktivitätsprotokoll; fortlaufende Sequenzen |
| Richtigkeit | Plausibilitäts- und Summenprüfungen beim Buchen |
| Unveränderbarkeit | Periodensperre, Hash-Kette, WORM-Archiv |
| Nachvollziehbarkeit | Aktivitätsprotokoll, Benutzer- und Zeitstempel |
| Ordnung | feste Belegarten, Nummernkreise, Versionierung |
| Datenzugriff | Exporte, API, Audit-Export |
| Sicherung | Backup-Konzept (Abschnitt 7) |
| Prüfung | Integritätsprüfung (Abschnitt 5.4) |

Typische manuelle Kontrollen (auszufüllen und zu dokumentieren):

- Vier-Augen-Prinzip bei Freigabe/Versand von Rechnungen,
- regelmäßige Abstimmung von Bankkonto und Zahlungserfassung,
- monatliche Kontrolle offener Posten und des Mahnwesens,
- Stichprobenprüfung der Eingangsrechnungen (Ausgaben),
- dokumentierte Durchsicht der Integritätsprüfung (mindestens monatlich).

---

## 12. Prüfung durch Dritte / Außenprüfung

Für den Datenzugriff der Finanzverwaltung (Z1, Z2, Z3) stehen bereit:

- **Direktzugriff:** Lesezugriff auf die Datenbank (nur auf Anforderung, protokolliert),
- **Mittelbarer Zugriff:** Exporte (CSV, DATEV, XRechnung, Audit-JSON),
- **Datenträgerüberlassung:** vollständiger Audit-Export, Datenauszug der Firma (ZIP).

Die Integrität kann durch Nachrechnen der Hash-Kette und der Archiv-Hashes jederzeit
nachvollzogen werden. Der Stand der Kette wird bei jeder Prüfung mit Zeitstempel
ausgewiesen.

**Empfehlung zur Härtung im Produktivbetrieb:**

1. Der Anwendungs-DB-Rolle die Rechte auf `UPDATE`, `DELETE`, `TRUNCATE` für
   `audit_chain` und `archive_documents` zusätzlich auf Datenbankebene entziehen.
2. Den letzten Ketten-Hash bzw. das Prüfergebnis periodisch extern
   (protokolliert oder per Zeitstempeldienst) dokumentieren.
3. Sicherungen unveränderbar (WORM-Speicher) vorhalten.

---

## 13. Änderungshistorie und Pflege

| Datum | Version | Änderung | Bearbeiter |
|---|---|---|---|
| {{GENERATED_AT}} | 1.0 | Ersterstellung | {{COMPANY_NAME}} |

Die Verfahrensdokumentation ist bei wesentlichen Änderungen an Software, Prozessen,
Organisation oder Rechtslage fortzuschreiben und erneut freizugeben. Die Freigabe ist
zu dokumentieren.

---

## 14. Systemzustand zum Erstellungszeitpunkt (Integritätssiegel)

Diese Angaben dienen als Referenz für spätere Prüfungen:

| Kennzahl | Wert |
|---|---|
| Kettenglieder (Hash-Kette) | {{CHAIN_COUNT}} |
| Letzter Ketten-Hash | `{{CHAIN_LAST_HASH}}` |
| Letztes Kettenglied | Sequenz {{CHAIN_LAST_SEQ}}, {{CHAIN_LAST_TIME}} |
| Archivversionen | {{ARCHIVE_COUNT}} |
| Aktivitätsprotokolleinträge | {{ACTIVITY_COUNT}} |
| Prüfergebnis zum Erstellungszeitpunkt | {{VERIFY_STATUS}} |

> Dieser Auszug belegt den Systemzustand zum oben genannten Erstellungszeitpunkt.
> Da neue Vorgänge die Kette fortschreiben, ist bei späteren Prüfungen der dann
> aktuelle Stand maßgeblich.

---

## 15. Anlagen (empfohlen)

- [ ] Organigramm / Zuständigkeiten
- [ ] Backup- und Wiederherstellungskonzept
- [ ] Berechtigungskonzept / Benutzerliste
- [ ] Nummernkreis-Übersicht
- [ ] Protokoll der letzten Integritätsprüfung
- [ ] Exemplarischer Audit-Export (JSON)
- [ ] Datenschutzinformationen / Verzeichnis der Verarbeitungstätigkeiten

---

*Erstellt mit Belegbaum. Dieses Dokument ist eine Arbeitsgrundlage und ersetzt keine
individuelle steuerliche oder rechtliche Beratung.*
