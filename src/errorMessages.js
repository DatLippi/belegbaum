'use strict';

/**
 * Fehlermeldungen des Servers in der Sprache der Oberfläche (ADR-0008). Der Code wirft weiterhin deutsche Meldungen;
 * `localizeErrors` übersetzt sie beim Antworten anhand dieses Katalogs (Deutsch → Englisch). `{0}`, `{1}` … stehen für
 * eingesetzte Werte; die werden selbst über TERMS übersetzt, wenn sie deutsche Begriffe sind (Modul, Feld, „Schreibrecht“).
 * Ein Schlüssel mit Leerzeichen am Ende ist ein Präfix (Rest bleibt, z. B. Meldungen externer Anbieter).
 * Vollständigkeit prüft test/errorMessages.test.js gegen alle Meldungen im Quellcode.
 */

const EN = {
  'API-Token unwirksam: Der Ersteller ist kein Mitglied dieser Firma mehr.': 'API token no longer valid: its creator is no longer a member of this company.',
  'Abrechenbar: bitte „ja“ oder „nein“ angeben': 'Billable: please enter “yes” or “no”',
  'Aktuelles Passwort ist falsch': 'Current password is incorrect',
  'Anfrage nicht erlaubt.': 'Request not allowed.',
  'Anfrage von einer fremden Website abgelehnt (CSRF-Schutz).': 'Request from a foreign website rejected (CSRF protection).',
  'Angebot nicht gefunden': 'Quote not found',
  'Angebot wurde bereits umgewandelt': 'Quote has already been converted',
  'Anhang nicht gefunden': 'Attachment not found',
  'Anzahlungen können nur in einem Rechnungsentwurf angerechnet werden.': 'Deposits can only be applied to a draft invoice.',
  'Anzahlungen können nur in einer regulären Rechnung (Schlussrechnung) angerechnet werden.': 'Deposits can only be applied to a regular (final) invoice.',
  'Anzahlungsrechnung nicht gefunden.': 'Deposit invoice not found.',
  'Archivversion nicht gefunden': 'Archive version not found',
  'Aufgabe angegeben, aber kein Projekt': 'Task given but no project',
  'Aufgabe gehört nicht zum Projekt.': 'Task does not belong to the project.',
  'Aufgabe nicht gefunden': 'Task not found',
  'Aufgabe „{0}“ im Projekt nicht gefunden': 'Task “{0}” not found in the project',
  'Aufgabe „{0}“ ist im Projekt nicht eindeutig': 'Task “{0}” is not unique in the project',
  'Ausgabe nicht gefunden': 'Expense not found',
  'Auswertung nicht gefunden': 'Report not found',
  'BELEGBAUM_PUBLIC_URL ist für Online-Zahlungen in Produktion erforderlich.': 'BELEGBAUM_PUBLIC_URL is required for online payments in production.',
  'BELEGBAUM_PUBLIC_URL muss eine gültige HTTPS-URL ohne Zugangsdaten sein.': 'BELEGBAUM_PUBLIC_URL must be a valid HTTPS URL without credentials.',
  'BELEGBAUM_PUBLIC_URL muss eine gültige HTTPS-URL sein.': 'BELEGBAUM_PUBLIC_URL must be a valid HTTPS URL.',
  'Backup nicht gefunden.': 'Backup not found.',
  'Belegnummer/Referenz fehlt (gleiche Nummer = gleicher Beleg)': 'Document number/reference missing (same number = same document)',
  'Benutzer ist bereits Mitglied dieser Firma': 'User is already a member of this company',
  'Benutzer nicht gefunden': 'User not found',
  'Beschreibung fehlt': 'Description missing',
  'Bestellung nicht gefunden': 'Purchase order not found',
  'Betrag darf nicht 0 sein': 'Amount must not be 0',
  'Betrag fehlt': 'Amount missing',
  'Betrag ist erforderlich': 'Amount is required',
  'Betrag muss größer als 0 sein': 'Amount must be greater than 0',
  'Betrag {0} übersteigt den offenen Betrag {1} der Rechnung „{2}“': 'Amount {0} exceeds the open amount {1} of invoice “{2}”',
  'Bezeichnung fehlt': 'Name missing',
  'Bezeichnung ist erforderlich': 'Name is required',
  'Bitte einen Namen für die Auswertung angeben.': 'Please enter a name for the report.',
  'Bitte genau eines angeben: Prozentsatz (percent) oder Nettobetrag (amount).': 'Please give exactly one: percentage (percent) or net amount (amount).',
  'Bitte zuerst die Einrichtung starten.': 'Please start the setup first.',
  'Code oder Passwort ist ungültig.': 'Code or password is invalid.',
  'Das Angebot hat keinen positiven Nettobetrag.': 'The quote has no positive net amount.',
  'Das Angebot ist abgelaufen.': 'The quote has expired.',
  'Das Angebot kann nicht mehr angenommen werden.': 'The quote can no longer be accepted.',
  'Das Angebot wurde bereits angenommen.': 'The quote has already been accepted.',
  'Das Angebot wurde bereits in eine Rechnung umgewandelt.': 'The quote has already been converted into an invoice.',
  'Das Logo muss ein PNG- oder JPEG-Bild sein (höchstens 1 MB und 3000 × 3000 Pixel, bitte in den Einstellungen hochladen).':
    'The logo must be a PNG or JPEG image (at most 1 MB and 3000 × 3000 pixels, please upload it in the settings).',
  'Das Modul „Verwaltung“ ist an die Rolle Eigentümer/Administrator gebunden.': 'The “Administration” module is tied to the owner/administrator role.',
  'Das Passwort ist falsch.': 'The password is incorrect.',
  'Das Passwort muss mindestens {0} Zeichen haben.': 'The password must have at least {0} characters.',
  'Das Portal-Passwort muss mindestens {0} Zeichen haben.': 'The portal password must have at least {0} characters.',
  'Das aktuelle Passwort ist falsch.': 'The current password is incorrect.',
  'Datei nicht gefunden': 'File not found',
  'Dauer fehlt (Spalte „Dauer“ in Stunden, z. B. 1,5 oder 1:30)': 'Duration missing (column “Dauer” in hours, e.g. 1.5 or 1:30)',
  'Dauer muss größer als 0 sein': 'Duration must be greater than 0',
  'Dauer {0} Minuten liegt über 24 Stunden – bitte je Tag einen Eintrag': 'Duration of {0} minutes exceeds 24 hours – please use one entry per day',
  'Der Anzahlungsbetrag ist zu klein.': 'The deposit amount is too small.',
  'Der Anzahlungswert muss größer als 0 sein.': 'The deposit value must be greater than 0.',
  'Der Code ist ungültig.': 'The code is invalid.',
  'Der Datensatz wird noch verwendet und kann nicht gelöscht werden.': 'The record is still in use and cannot be deleted.',
  'Der Datensatz wurde inzwischen geändert.': 'The record has been changed in the meantime.',
  'Der Zeitpunkt `since` ist erforderlich.': 'The `since` timestamp is required.',
  'Diese Funktion ist auf dieser Installation nicht verfügbar.': 'This feature is not available on this installation.',
  'Einrichtungscode stimmt nicht.': 'The setup code is incorrect.',
  'Bitte beschreiben, was passiert ist.': 'Please describe what happened.',
  'Bitte höchstens 5000 Zeichen.': 'Please use at most 5000 characters.',
  'Zu viele Rückmeldungen – bitte später erneut.': 'Too much feedback – please try again later.',
  'Feedback geht auf dieser Installation nicht über die App.': 'On this installation, feedback is not sent through the app.',
  'Demo-Daten konnten nicht angelegt werden': 'Sample data could not be created',
  'Demo-Daten konnten nicht gelöscht werden': 'Sample data could not be deleted',
  'Beispieldaten können nur Eigentümer und Administratoren verwalten.': 'Only owners and administrators can manage sample data.',
  'Diese Installation baut keine Verbindungen nach außen auf. Mailversand, Postfach-Abruf, Online-Zahlungen, Push und Webhooks sind abgeschaltet.':
    'This installation makes no outbound connections. Sending mail, fetching mailboxes, online payments, push and webhooks are switched off.',
  'Ungültiger Zeitpunkt (erwartet ISO 8601, z. B. 2026-10-07T09:00:00Z).': 'Invalid point in time (expected ISO 8601, e.g. 2026-10-07T09:00:00Z).',
  'Ungültiger Stand (If-Match bzw. expected_updated_at).': 'Invalid version (If-Match or expected_updated_at).',
  'expected_updated_at muss ein Text sein.': 'expected_updated_at must be a string.',
  'Der Eigentümer kann nicht entfernt werden': 'The owner cannot be removed',
  'Der Eigentümer kann nur von einem Eigentümer geändert werden': 'The owner can only be changed by an owner',
  'Der Name ist zu lang (max. 100 Zeichen).': 'The name is too long (max. 100 characters).',
  'Der Prozentsatz darf höchstens 100 % betragen.': 'The percentage must not exceed 100 %.',
  'Der Umsatz wurde bereits zugeordnet.': 'The transaction has already been matched.',
  'Der Zwei-Faktor-Code fehlt oder ist falsch.': 'The two-factor code is missing or wrong.',
  'Der letzte Eigentümer kann nicht entfernt werden.': 'The last owner cannot be removed.',
  'Der letzte Eigentümer kann nicht herabgestuft werden.': 'The last owner cannot be downgraded.',
  'Die Anzahlung ({0}) übersteigt den offenen Angebotsbetrag abzüglich bestehender Anzahlungen ({1}).':
    'The deposit ({0}) exceeds the open quote amount less existing deposits ({1}).',
  'Die Anzahlung {0} gehört zu einem anderen Kunden.': 'Deposit {0} belongs to a different client.',
  'Die Anzahlung {0} hat eine andere Währung.': 'Deposit {0} has a different currency.',
  'Die Anzahlung {0} ist noch ein Entwurf und kann nicht angerechnet werden.': 'Deposit {0} is still a draft and cannot be applied.',
  'Die Anzahlung {0} ist storniert.': 'Deposit {0} is cancelled.',
  'Die Anzahlung {0} wurde bereits angerechnet.': 'Deposit {0} has already been applied.',
  'Die Anzahlungsrechnung {0} ist in der Schlussrechnung {1} ': 'Deposit invoice {0} is applied in final invoice {1} ',
  'Die Anzahlungsrechnung {0} ist in der Schlussrechnung {1} angerechnet und kann nicht mehr geändert, storniert oder gelöscht werden.':
    'Deposit invoice {0} is applied in final invoice {1} and can no longer be changed, cancelled or deleted.',
  'Die Auswertungsdefinition muss ein Objekt sein.': 'The report definition must be an object.',
  'Die Backup-Datei ist zu groß.': 'The backup file is too large.',
  'Die Datei ist kein gültiges Belegbaum-Backup (tar.gz).': 'The file is not a valid Belegbaum backup (tar.gz).',
  'Die Registrierung ist auf dieser Instanz deaktiviert.': 'Registration is disabled on this instance.',
  'Die Zwei-Faktor-Anmeldung ist bereits aktiv.': 'Two-factor sign-in is already active.',
  'Die Zwei-Faktor-Anmeldung ist nicht aktiv.': 'Two-factor sign-in is not active.',
  'Diese Aktion ist mit einem API-Token nicht erlaubt. Bitte im Browser anmelden.': 'This action is not allowed with an API token. Please sign in in the browser.',
  'Diese Belegnummer ist bereits vergeben. Bitte eine andere Nummer wählen.': 'This document number is already taken. Please choose a different number.',
  'Diese E-Mail-Adresse ist für die Instanz-Administration reserviert und kann hier nicht angelegt werden.':
    'This email address is reserved for instance administration and cannot be created here.',
  'Diese E-Mail-Adresse ist für die Instanz-Administration reserviert.': 'This email address is reserved for instance administration.',
  'Diese Rechnung ist bereits als Ausgabe erfasst (Ausgabe #{0}).': 'This invoice has already been recorded as an expense (expense #{0}).',
  'Diese Rechnung ist bereits bezahlt.': 'This invoice has already been paid.',
  'Diese Zahlungsart ist nicht verfügbar.': 'This payment method is not available.',
  'E-Mail ist bereits registriert': 'Email is already registered',
  'E-Mail ist bereits vergeben': 'Email is already in use',
  'E-Mail ist erforderlich': 'Email is required',
  'E-Mail oder Passwort ist falsch': 'Email or password is incorrect',
  'E-Mail und Passwort erforderlich': 'Email and password required',
  'Ein Datensatz mit diesen Werten existiert bereits.': 'A record with these values already exists.',
  'Eine Auswertung mit diesem Namen existiert bereits.': 'A report with this name already exists.',
  'Eine Kundengruppe mit diesem Namen existiert bereits.': 'A client group with this name already exists.',
  'Eine stornierte Schlussrechnung mit Anzahlungsabzügen kann nicht reaktiviert werden – bitte eine neue Schlussrechnung erstellen.':
    'A cancelled final invoice with deposit deductions cannot be reactivated – please create a new final invoice.',
  'Eintrag nicht gefunden': 'Entry not found',
  'Empfängeradresse fehlt': 'Recipient address missing',
  'Es läuft bereits ein Timer – bitte zuerst stoppen.': 'A timer is already running – please stop it first.',
  'Es läuft bereits eine Sicherung oder Wiederherstellung.': 'A backup or restore is already running.',
  'Manifest der Sicherung ist nicht lesbar.': 'The backup manifest cannot be read.',
  'Das Zurückspielen ist fehlgeschlagen. Die Datenbank ist unverändert (die Wiederherstellung läuft in einer Transaktion). Einzelheiten stehen im Fehlerprotokoll der Instanz.': 'Restoring failed. The database is unchanged (the restore runs in one transaction). Details are in the instance error log.',
  Fehler: 'Error',
  'Fehlereintrag nicht gefunden': 'Error entry not found',
  'Feld nicht gefunden': 'Field not found',
  'Feldname ist erforderlich': 'Field name is required',
  'Firmenname ist erforderlich': 'Company name is required',
  'Für den Portalzugang ist ein Passwort nötig – oder senden Sie eine Einladung.': 'Portal access requires a password – or send an invitation.',
  'Für die Einladung braucht der Kunde eine gültige E-Mail-Adresse.': 'The client needs a valid email address for the invitation.',
  'Für diese Rechnung ist bereits eine Zahlung in Bearbeitung.': 'A payment for this invoice is already being processed.',
  'Für diese Rechnung ist derzeit keine Mahnstufe fällig.': 'No dunning level is currently due for this invoice.',
  'Für diese Version ist kein PDF archiviert': 'No PDF is archived for this version',
  'Für diesen Anbieter gibt es keinen Verbindungstest.': 'There is no connection test for this provider.',
  'Für diesen Kunden ist keine E-Mail-Adresse hinterlegt.': 'No email address is stored for this client.',
  'Für neue Benutzer ist ein Passwort (min. {0} Zeichen) nötig.': 'New users need a password (min. {0} characters).',
  'Gruppierungen dürfen sich nicht wiederholen.': 'Groupings must not repeat.',
  'Höchstens {0} Gruppierungen erlaubt.': 'At most {0} groupings allowed.',
  'Im Sandbox-Modus (BELEGBAUM_SANDBOX_ONLY) Stripe-Zugangsdaten nur unter Zahlungsanbieter eintragen.': 'In sandbox mode (BELEGBAUM_SANDBOX_ONLY), enter Stripe credentials only under payment providers.',
  'Im Sandbox-Modus (BELEGBAUM_SANDBOX_ONLY) nur Sandbox-Zahlungsanbieter testen.': 'In sandbox mode (BELEGBAUM_SANDBOX_ONLY), only test sandbox payment providers.',
  'Im Sandbox-Modus (BELEGBAUM_SANDBOX_ONLY) nur Stripe-Testschlüssel (sk_test_…) verwenden.': 'In sandbox mode (BELEGBAUM_SANDBOX_ONLY), only use Stripe test keys (sk_test_…).',
  'Im Sandbox-Modus (BELEGBAUM_SANDBOX_ONLY) sind nur Sandbox-Zahlungen erlaubt (Testmodus einschalten).': 'In sandbox mode (BELEGBAUM_SANDBOX_ONLY), only sandbox payments are allowed (switch on test mode).',
  'Interner Serverfehler': 'Internal server error',
  'Kein Kunde zuordenbar – bitte Kunde angeben.': 'No client can be assigned – please specify a client.',
  'Kein Timer aktiv': 'No timer running',
  'Kein Webhook-Signing-Secret hinterlegt': 'No webhook signing secret stored',
  'Kein Zielhost angegeben.': 'No target host given.',
  'Kein Zugriff auf diese Firma': 'No access to this company',
  'Keine Anzahlungsrechnungen ausgewählt (deposit_ids).': 'No deposit invoices selected (deposit_ids).',
  'Keine Archivversion gefunden': 'No archive version found',
  'Keine Backup-Datei empfangen.': 'No backup file received.',
  'Keine Belege ausgewählt': 'No documents selected',
  'Keine Berechtigung: Dieser API-Token darf keine Firmen anlegen.': 'Not permitted: this API token may not create companies.',
  'Keine Berechtigung: Team-Verwaltung nur für Eigentümer und Administratoren.': 'Not permitted: team management is only for owners and administrators.',
  'Keine Berechtigung: {0} für „{1}“ erforderlich.': 'Not permitted: {0} for “{1}” required.',
  'Keine Datei empfangen': 'No file received',
  'Keine E-Rechnung zu dieser Ausgabe': 'No e-invoice for this expense',
  'Keine Firma gefunden': 'No company found',
  'Keine Webhook-ID hinterlegt': 'No webhook ID stored',
  'Keine Zeit-Einträge ausgewählt': 'No time entries selected',
  'Keine gültige Zahlungsreferenz.': 'No valid payment reference.',
  'Keine offenen Einträge gefunden': 'No open entries found',
  'Kennzahlen dürfen sich nicht wiederholen.': 'Metrics must not repeat.',
  'Kunde fehlt': 'Client missing',
  'Kunde ist erforderlich': 'Client is required',
  'Kunde nicht gefunden': 'Client not found',
  'Der Kunde hat Belege und kann nicht gelöscht werden – bitte stattdessen archivieren.': 'The client has documents and cannot be deleted – please archive it instead.',
  'Kein Mitglied dieser Firma': 'Not a member of this company',
  'Zahlungsanbieter ist nicht eingerichtet': 'Payment provider is not set up',
  'Es läuft bereits ein Import – bitte kurz warten und erneut versuchen.': 'An import is already running – please wait a moment and try again.',
  'Es läuft bereits ein Export – bitte kurz warten und erneut versuchen.': 'An export is already running – please wait a moment and try again.',
  'Andere Administratoren kann nur der Eigentümer ändern oder entfernen.': 'Only the owner can change or remove other administrators.',
  'Bitte den aktuellen Code der Zwei-Faktor-Anmeldung angeben.': 'Please enter the current two-factor code.',
  'Der Bestätigungslink ist ungültig oder abgelaufen.': 'The confirmation link is invalid or has expired.',
  'Der Link zum Zurücksetzen ist ungültig, abgelaufen oder schon benutzt.': 'The reset link is invalid, has expired or has already been used.',
  'Passwort vergessen ist auf dieser Installation nicht eingerichtet (kein Mailserver). Bitte wenden Sie sich an den Betreiber.':
    'Forgot password is not set up on this installation (no mail server). Please contact the operator.',
  'Ausgestellte Rechnungen können nicht gelöscht werden – bitte stornieren (GoBD).': 'Issued invoices cannot be deleted – please cancel them (GoBD).',
  'Das Backup ist entpackt zu groß oder enthält zu viele Dateien.': 'The backup is too large when unpacked or contains too many files.',
  'Höchstens 200 gespeicherte Auswertungen je Firma': 'At most 200 saved reports per company',
  'Das Passwort ist zu lang (höchstens 72 Byte).': 'The password is too long (at most 72 bytes).',
  'Ungültiger Webhook-Körper': 'Invalid webhook body',
  'Ungültiger JSON-Körper.': 'Invalid JSON body.',
  'Anfrage zu groß.': 'Request too large.',
  'Höchstens 50 eigene Firmen je Konto': 'At most 50 own companies per account',
  'Ungültige Einstellung: {0}': 'Invalid setting: {0}',
  'Zeile konnte nicht gespeichert werden (ungültige Werte).': 'Row could not be saved (invalid values).',
  'Die Aufgabe gehört zu einem anderen Projekt.': 'The task belongs to a different project.',
  'Ungültiger Betrag': 'Invalid amount',
  'Ungültige Häufigkeit': 'Invalid frequency',
  'Höchstens 5000 Umsätze je Import': 'At most 5000 transactions per import',
  'Ungültige Umsätze (Datum JJJJ-MM-TT und Betrag erforderlich)': 'Invalid transactions (date YYYY-MM-DD and amount required)',
  'Ungültiger SMTP-Port': 'Invalid SMTP port',
  'Ungültige Mahnstufen': 'Invalid reminder levels',
  'Zu viele Testmails – bitte später erneut versuchen.': 'Too many test emails – please try again later.',
  'Ungültige URL': 'Invalid URL',
  'Unbekanntes Ereignis': 'Unknown event',
  'Das Secret muss 16 bis 200 Zeichen lang sein.': 'The secret must be 16 to 200 characters long.',
  'Ungültige Angaben': 'Invalid input',
  'Höchstens 500 Belege je Sammelaktion': 'At most 500 documents per bulk action',
  'Höchstens 1000 Positionen je Beleg': 'At most 1000 line items per document',
  'Zugeordnete Umsätze können nicht ignoriert oder gelöscht werden.': 'Matched transactions cannot be ignored or deleted.',
  'Der Preis muss eine Zahl ab 0 sein.': 'The price must be a number of at least 0.',
  'Die Nummer einer ausgestellten Rechnung kann nicht geändert werden.': 'The number of an issued invoice cannot be changed.',
  'Angenommene oder umgewandelte Angebote können nicht mehr geändert werden.': 'Accepted or converted quotes can no longer be changed.',
  'Die Nummer eines versendeten Angebots kann nicht geändert werden.': 'The number of a sent quote cannot be changed.',
  'Andere Empfänger als die Kundenadresse nur mit Verwaltungsrecht.': 'Recipients other than the client address require administration rights.',
  'Ungültiger Betreff': 'Invalid subject',
  'Ungültige Währung': 'Invalid currency',
  'Bitte zur Bestätigung Ihr Passwort eingeben.': 'Please enter your password to confirm.',
  'Der Eintrag ist bereits abgerechnet und kann nicht mehr geändert werden.': 'The entry has already been invoiced and can no longer be changed.',
  'Nur Zahlungseingänge können Rechnungen zugeordnet werden.': 'Only incoming payments can be matched to invoices.',
  'Die Rechnung ist nicht offen.': 'The invoice is not open.',
  'Der Betrag übersteigt den offenen Betrag der Rechnung.': 'The amount exceeds the open amount of the invoice.',
  'Zum Angebot gibt es Anzahlungsrechnungen – Kunde, Währung und Steuermodus sind nicht mehr änderbar.':
    'The quote has deposit invoices – client, currency and tax mode can no longer be changed.',
  'Die Angebotssumme darf nicht unter die bereits abgerechneten Anzahlungen fallen.': 'The quote total must not fall below the deposits already invoiced.',
  'Diese Rechnung kann nicht online bezahlt werden.': 'This invoice cannot be paid online.',
  'Eine Gutschrift ist nur zu einer ausgestellten Rechnung möglich.': 'A credit note is only possible for an issued invoice.',
  'Zu dieser Rechnung gibt es bereits die Gutschrift {0}.': 'Credit note {0} already exists for this invoice.',
  'Ungültige Position': 'Invalid line item',
  'Menge und Preis müssen Zahlen sein.': 'Quantity and price must be numbers.',
  'Der Positionsrabatt muss zwischen 0 und 100 % liegen.': 'The line discount must be between 0 and 100 %.',
  'Ungültiger Belegrabatt': 'Invalid document discount',
  'Der Wechselkurs muss größer als 0 sein.': 'The exchange rate must be greater than 0.',
  'Den Status bitte über die Statusaktion ändern.': 'Please change the status via the status action.',
  'Preise sind gesperrt: kein Belegrabatt. Abweichen dürfen nur Eigentümer und Administratoren.': 'Prices are locked: no document discount. Only owners and administrators may deviate.',
  'Preise sind gesperrt: Belege nur in der Firmenwährung {0}. Abweichen dürfen nur Eigentümer und Administratoren.':
    'Prices are locked: documents only in the company currency {0}. Only owners and administrators may deviate.',
  'Datei konnte nicht gelesen werden': 'File could not be read',
  'Zu viele Anmeldeversuche gleichzeitig – bitte kurz warten.': 'Too many simultaneous sign-in attempts – please wait a moment.',
  'Die Bestellung wurde bereits als Ausgabe übernommen.': 'The purchase order has already been converted into an expense.',
  'Die Rechnung gehört zu einem anderen Kunden.': 'The invoice belongs to a different client.',
  'Rechnung nicht gefunden.': 'Invoice not found.',
  'Unbekannte Zahlungsart': 'Unknown payment method',
  'Diese Rechnung kann nicht gemahnt werden.': 'This invoice cannot be sent a reminder.',
  'Keine E-Mail-Adresse': 'No email address',
  'Preise sind gesperrt: Preise und Rabatte ändern nur Eigentümer und Administratoren.': 'Prices are locked: only owners and administrators can change prices and discounts.',
  'Ungültiger Steuersatz': 'Invalid tax rate',
  'Einladung nicht gefunden': 'Invitation not found',
  'Einladung nicht gefunden oder bereits angenommen': 'Invitation not found or already accepted',
  'Die Einladung ist abgelaufen – bitte eine neue anfordern.': 'The invitation has expired – please request a new one.',
  'Diese E-Mail-Adresse ist inzwischen vergeben.': 'This email address has been taken in the meantime.',
  'Der Bestätigungslink ist ungültig, abgelaufen oder gehört zu einem anderen Konto.': 'The confirmation link is invalid, has expired or belongs to another account.',
  'Für diese Adresse gibt es schon ein Konto. Bitte anmelden und die Einladung annehmen.': 'An account already exists for this address. Please sign in and accept the invitation.',
  'Diese Einladung gilt für eine andere E-Mail-Adresse. Bitte mit dem eingeladenen Konto anmelden.': 'This invitation is for a different email address. Please sign in with the invited account.',
  'Zeit-Einträge wurden inzwischen abgerechnet – bitte neu laden.': 'Time entries have been invoiced in the meantime – please reload.',
  'Kunde und Währung einer Schlussrechnung mit angerechneten Anzahlungen können nicht geändert werden.':
    'Client and currency of a final invoice with applied deposits cannot be changed.',
  'Kunde „{0}“ ist nicht eindeutig (mehrere Treffer) – Spalte „Kunden-E-Mail“ ausfüllen': 'Client “{0}” is not unique (several matches) – fill in the column “Kunden-E-Mail”',
  'Kunde „{0}“ nicht gefunden': 'Client “{0}” not found',
  'Kundengruppe nicht gefunden': 'Client group not found',
  'Lieferant ist erforderlich': 'Vendor is required',
  'Lieferant nicht gefunden': 'Vendor not found',
  'Manifest ist nicht lesbar.': 'Manifest is not readable.',
  'Ausgestellte Rechnungen können nicht zurück auf Entwurf gesetzt werden – bitte stornieren (GoBD).': 'Issued invoices cannot be set back to draft – please cancel them instead (GoBD).',
  'Die Periodensperre darf höchstens bis heute reichen.': 'The period lock may extend at most to today.',
  'E-Mail oder Passwort ist falsch – oder die E-Mail-Adresse ist noch nicht bestätigt (Link in der Mail).': 'Email or password is incorrect – or the email address has not been confirmed yet (link in the email).',
  'Bitte das Passwort aus der Registrierung eingeben.': 'Please enter the password you chose when registering.',
  'Das Passwort passt nicht zu dieser Registrierung.': 'The password does not match this registration.',
  'Maximal {0} Spalten pro Zeile erlaubt.': 'At most {0} columns per row allowed.',
  'Maximal {0} Zeilen pro Import erlaubt. Bitte die Datei aufteilen.': 'At most {0} rows per import allowed. Please split the file.',
  'Eine Zelle ist länger als {0} Zeichen.': 'A cell is longer than {0} characters.',
  'Maximal {0} Zeilen pro Import erlaubt (gefunden: {1}). Bitte die Datei aufteilen.': 'At most {0} rows per import allowed (found: {1}). Please split the file.',
  'Menge darf nicht 0 sein': 'Quantity must not be 0',
  'Metriken sind deaktiviert (BELEGBAUM_METRICS_TOKEN nicht gesetzt).': 'Metrics are disabled (BELEGBAUM_METRICS_TOKEN not set).',
  'Mindestbetrag ist größer als der Höchstbetrag': 'Minimum amount is greater than the maximum amount',
  'Mindestens eine Zahlungsart auswählen': 'Select at least one payment method',
  'Mitglied nicht gefunden': 'Member not found',
  'Name fehlt': 'Name missing',
  'Name ist erforderlich': 'Name is required',
  'Name des Unterzeichners ist erforderlich.': 'Signer name is required.',
  'Name des Unterzeichners ist zu lang (höchstens 200 Zeichen).': 'Signer name is too long (at most 200 characters).',
  'Name und Unterschrift sind erforderlich.': 'Name and signature are required.',
  'Unterschrift ist erforderlich.': 'Signature is required.',
  'Die Unterschrift ist zu groß (höchstens 200 KB).': 'The signature is too large (at most 200 KB).',
  'Die Unterschrift muss ein PNG-Bild als Data-URL sein.': 'The signature must be a PNG image as a data URL.',
  'Neues Passwort muss mindestens {0} Zeichen haben': 'New password must have at least {0} characters',
  'Nicht angemeldet': 'Not signed in',
  'Nicht gefunden': 'Not found',
  'Nicht unterstütztes Format – bitte JSON (application/json) oder multipart/form-data senden.': 'Unsupported format – please send JSON (application/json) or multipart/form-data.',
  'Nur Eigentümer (nicht per API-Token) können die Rolle „Eigentümer“ vergeben.': 'Only owners (not via API token) can assign the “owner” role.',
  'Nur für Instanz-Administratoren.': 'Only for instance administrators.',
  'Nur-Lese-Zugriff: Neue Firmen können Sie nicht anlegen.': 'Read-only access: you cannot create new companies.',
  'Original nicht im Archiv gefunden': 'Original not found in the archive',
  'Passwort muss mindestens {0} Zeichen haben': 'Password must have at least {0} characters',
  'PayPal: ': 'PayPal: ',
  'PayPal: Anmeldung fehlgeschlagen – ': 'PayPal: sign-in failed – ',
  'PayPal: keine Freigabe-URL erhalten': 'PayPal: no approval URL received',
  'Positionsbeschreibung fehlt': 'Line description missing',
  'Postfach ist nicht aktiviert.': 'Mailbox is not enabled.',
  'Postfach ist nicht vollständig konfiguriert.': 'Mailbox is not fully configured.',
  'Preise sind gesperrt: kein Positionsrabatt auf „{0}“. Abweichen dürfen nur Eigentümer und Administratoren.':
    'Prices are locked: no line discount on “{0}”. Only owners and administrators may deviate.',
  'Preise sind gesperrt: „{0}“ kostet für diesen Kunden {1} (angegeben {2}). Abweichen dürfen nur Eigentümer und Administratoren.':
    'Prices are locked: “{0}” costs {1} for this client (given {2}). Only owners and administrators may deviate.',
  'Produkt ist erforderlich': 'Product is required',
  'Produkt nicht gefunden': 'Product not found',
  'Projekt fehlt': 'Project missing',
  'Projekt nicht gefunden': 'Project not found',
  'Projekt „{0}“ ist nicht eindeutig (mehrere Projekte mit diesem Namen)': 'Project “{0}” is not unique (several projects with this name)',
  'Projekt „{0}“ nicht gefunden': 'Project “{0}” not found',
  'Projektname fehlt': 'Project name missing',
  'Projektname ist erforderlich': 'Project name is required',
  'Prüfsumme des Datenbank-Dumps stimmt nicht – Backup ist beschädigt oder verändert.': 'Checksum of the database dump does not match – backup is damaged or altered.',
  'Rabatt {0} liegt außerhalb von 0–100': 'Discount {0} is outside 0–100',
  'Rechnung nicht gefunden': 'Invoice not found',
  'Rechnung „{0}“ ist {1} – Zahlungen nur auf versendete Rechnungen': 'Invoice “{0}” is {1} – payments only on sent invoices',
  'Rechnung „{0}“ nicht gefunden': 'Invoice “{0}” not found',
  'Rechnungsnummer fehlt': 'Invoice number missing',
  'Rechnungsnummer „{0}“ ist nicht eindeutig': 'Invoice number “{0}” is not unique',
  'Rechte müssen ein Objekt Modul → Stufe sein.': 'Rights must be an object module → level.',
  'Sicherheits-Backups vor einer Wiederherstellung können nicht gelöscht werden.': 'Safety backups taken before a restore cannot be deleted.',
  'Gerät nicht gefunden': 'Device not found',
  'Ungültiges Gerätetoken.': 'Invalid device token.',
  'Unbekannte Plattform.': 'Unknown platform.',
  'Unbekannte Sprache.': 'Unknown language.',
  'Ereignisse müssen eine Liste von Namen sein.': 'Events must be a list of names.',
  'Push-Benachrichtigungen gibt es nur in der App-Sitzung.': 'Push notifications are only available in an app session.',
  'Sitzung abgelaufen': 'Session expired',
  'Sitzung nicht gefunden': 'Session not found',
  'Sortierung: Richtung muss asc oder desc sein.': 'Sorting: direction must be asc or desc.',
  'Sortierung: unbekannte Angabe {0}.': 'Sorting: unknown key {0}.',
  'Sortierung: unbekannte Spalte {0} (erlaubt: {1}).': 'Sorting: unknown column {0} (allowed: {1}).',
  'Spalte {0}: unbekanntes Feld {1}.': 'Column {0}: unknown field {1}.',
  'Spalten dürfen sich nicht wiederholen.': 'Columns must not repeat.',
  'Spalten sind nur ohne Gruppierung und Kennzahlen möglich (Einzelansicht).': 'Columns are only possible without grouping and metrics (detail view).',
  'Status „{0}“ unbekannt (active, completed, archived)': 'Status “{0}” unknown (active, completed, archived)',
  'Steuersatz {0} liegt außerhalb von 0–100': 'Tax rate {0} is outside 0–100',
  'Stripe: ': 'Stripe: ',
  'Token nicht gefunden': 'Token not found',
  'Token-Rechte: „full“, „read“ oder ein Objekt Modul → Stufe.': 'Token rights: “full”, “read” or an object module → level.',
  'Umsatz nicht gefunden': 'Transaction not found',
  'Unbekannte Aktion': 'Unknown action',
  'Unbekannte Angabe in der Definition: {0}.': 'Unknown key in the definition: {0}.',
  'Unbekannte Backup-Art.': 'Unknown backup type.',
  'Unbekannte Datenquelle {0} (erlaubt: {1}).': 'Unknown data source {0} (allowed: {1}).',
  'Unbekannte Import-Art': 'Unknown import type',
  'Unbekannte Vorlage': 'Unknown template',
  'Unbekannter Webhook': 'Unknown webhook',
  'Unbekannter Zahlungsanbieter': 'Unknown payment provider',
  'Unbekanntes Modul: {0}': 'Unknown module: {0}',
  'Unbekanntes PDF-Design': 'Unknown PDF design',
  'Ungültige E-Mail-Adresse': 'Invalid email address',
  'Ungültige Eingabewerte.': 'Invalid input values.',
  'Ungültige Rolle: {0} (erlaubt: {1})': 'Invalid role: {0} (allowed: {1})',
  'Ungültige Signatur': 'Invalid signature',
  'Ungültige Sprache (erlaubt: {0})': 'Invalid language (allowed: {0})',
  'Ungültige Optik (erlaubt: {0})': 'Invalid interface style (allowed: {0})',
  'Ungültige Stufe für {0}: {1} (erlaubt: none, read, write)': 'Invalid level for {0}: {1} (allowed: none, read, write)',
  'Ungültiger API-Token': 'Invalid API token',
  'Ungültiger Backup-Name.': 'Invalid backup name.',
  'Ungültiger Port': 'Invalid port',
  'Ungültiger Status': 'Invalid status',
  'Ungültiger Status – erlaubt: {0}': 'Invalid status – allowed: {0}',
  'Ungültiger Zwei-Faktor-Code': 'Invalid two-factor code',
  'Ungültiger Zwei-Faktor-Code.': 'Invalid two-factor code.',
  'Ungültiges Datum.': 'Invalid date.',
  'Ungültiges Zahlungsdatum': 'Invalid payment date',
  'Ungültiges oder fehlendes Metrik-Token.': 'Invalid or missing metrics token.',
  'Verbindung zum Postfach fehlgeschlagen: {0}': 'Connection to the mailbox failed: {0}',
  'Vorlage der Verfahrensdokumentation nicht gefunden': 'Procedure documentation template not found',
  'Vorlage nicht gefunden': 'Template not found',
  'Wartungsmodus: Eine Wiederherstellung läuft. Bitte in Kürze erneut versuchen.': 'Maintenance mode: a restore is running. Please try again shortly.',
  'Webhook nicht gefunden': 'Webhook not found',
  'Währung ist erforderlich': 'Currency is required',
  'Zahl außerhalb des zulässigen Bereichs.': 'Number out of the permitted range.',
  'Zahlung nicht gefunden': 'Payment not found',
  'Zahlung noch nicht abgeschlossen.': 'Payment not yet completed.',
  'Zahlungsart „{0}“ unbekannt (erlaubt: {1})': 'Payment method “{0}” unknown (allowed: {1})',
  'Zahlungsreferenz gehört nicht zu dieser Rechnung.': 'Payment reference does not belong to this invoice.',
  'Zahlungsvorgang nicht gefunden': 'Payment transaction not found',
  'Zeitraum: „von“ liegt nach „bis“.': 'Period: “from” is after “to”.',
  'Zeitraumfeld {0} ist kein Datumsfeld dieser Datenquelle.': 'Period field {0} is not a date field of this data source.',
  'Ziel {0} verweist auf eine interne Adresse und ist gesperrt. ': 'Target {0} points to an internal address and is blocked. ',
  'Ziel {0} verweist auf eine interne Adresse und ist gesperrt. Für bewusst interne Ziele BELEGBAUM_OUTBOUND_ALLOW setzen.':
    'Target {0} points to an internal address and is blocked. For intentionally internal targets set BELEGBAUM_OUTBOUND_ALLOW.',
  'Zu viele Anfragen. Bitte später erneut versuchen.': 'Too many requests. Please try again later.',
  'Zu viele Fehlversuche. Bitte später erneut versuchen.': 'Too many failed attempts. Please try again later.',
  'Zum Aktivieren das Stripe-Webhook-Secret (whsec_…) hinterlegen.': 'To activate, store the Stripe webhook secret (whsec_…).',
  'Zum Aktivieren die PayPal-Sandbox-Webhook-ID hinterlegen.': 'To activate, store the PayPal sandbox webhook ID.',
  'Zum Aktivieren fehlen Zugangsdaten': 'Credentials are missing for activation',
  'Zum Aktivieren Host, Benutzername und Passwort hinterlegen.': 'To activate, store host, username and password.',
  'Zum Ändern der E-Mail-Adresse bitte das aktuelle Passwort angeben.': 'Please enter the current password to change the email address.',
  'Zwei-Faktor-Code erforderlich': 'Two-factor code required',
  'assigned: me, none oder eine Benutzer-ID': 'assigned: me, none or a user ID',
  'entity_id muss eine Zahl sein': 'entity_id must be a number',
  'ids enthält ungültige oder doppelte Aufgaben-IDs': 'ids contains invalid or duplicate task IDs',
  'ids muss eine Liste sein': 'ids must be a list',
  'project_id ist erforderlich': 'project_id is required',
  '{0} fehlgeschlagen (Code {1}): {2}': '{0} failed (code {1}): {2}',
  '{0} ist keine Anzahlungsrechnung.': '{0} is not a deposit invoice.',
  '{0} ist nicht ausführbar: {1}': '{0} is not executable: {1}',
  '{0} nicht gefunden.': '{0} not found.',
  '{0} „{1}“ ist kein gültiges Datum (erlaubt: JJJJ-MM-TT oder TT.MM.JJJJ)': '{0} “{1}” is not a valid date (allowed: YYYY-MM-DD or DD.MM.YYYY)',
  '{0} „{1}“ ist keine gültige Zahl': '{0} “{1}” is not a valid number',
  '{0}: Datum im Format JJJJ-MM-TT erwartet.': '{0}: date in the format YYYY-MM-DD expected.',
  '{0}: Feldname oder Objekt erwartet.': '{0}: field name or object expected.',
  '{0}: Liste mit mindestens einem Wert erwartet.': '{0}: list with at least one value expected.',
  '{0}: Objekt mit field, op und value erwartet.': '{0}: object with field, op and value expected.',
  '{0}: Objekt mit fn und field erwartet.': '{0}: object with fn and field expected.',
  '{0}: Operator „{1}“ ist für das Feld „{2}“ nicht erlaubt.': '{0}: operator “{1}” is not allowed for the field “{2}”.',
  '{0}: Text erwartet.': '{0}: text expected.',
  '{0}: Wahrheitswert (true/false) erwartet.': '{0}: boolean (true/false) expected.',
  '{0}: Wert fehlt.': '{0}: value missing.',
  '{0}: Wert ist zu lang (max. {1} Zeichen).': '{0}: value is too long (max. {1} characters).',
  '{0}: Zahl erwartet.': '{0}: number expected.',
  '{0}: ein Zeitraum ist nur bei Datumsfeldern möglich.': '{0}: a period is only possible for date fields.',
  '{0}: höchstens {1} Werte erlaubt.': '{0}: at most {1} values allowed.',
  '{0}: nach Zahlenfeld „{1}“ kann nicht gruppiert werden.': '{0}: cannot group by number field “{1}”.',
  '{0}: unbekannte Angabe {1}.': '{0}: unknown key {1}.',
  '{0}: unbekannte Funktion {1} (erlaubt: count, sum, avg, min, max).': '{0}: unknown function {1} (allowed: count, sum, avg, min, max).',
  '{0}: unbekannter Operator {1}.': '{0}: unknown operator {1}.',
  '{0}: unbekannter Zeitraum {1} (erlaubt: year, quarter, month).': '{0}: unknown period {1} (allowed: year, quarter, month).',
  '{0}: unbekanntes Feld {1}.': '{0}: unknown field {1}.',
  '{0}: ungültige Zahl {1}.': '{0}: invalid number {1}.',
  '{0}: ungültiges Datum {1}.': '{0}: invalid date {1}.',
  '{0}: „zwischen“ braucht genau zwei Werte.': '{0}: “between” needs exactly two values.',
  '{0}: „{1}“ ist nur für Zahlenfelder möglich.': '{0}: “{1}” is only possible for number fields.',
  '„exclude_drafts“ muss true oder false sein.': '“exclude_drafts” must be true or false.',
  '„limit“ muss eine ganze Zahl zwischen 1 und {0} sein.': '“limit” must be a whole number between 1 and {0}.',
  '„sort“ muss ein Objekt mit field und dir sein.': '“sort” must be an object with field and dir.',
  '„{0}“ ist eine Gutschrift – darauf werden keine Zahlungen gebucht': '“{0}” is a credit note – no payments are posted to it',
  '„{0}“ muss eine Liste sein.': '“{0}” must be a list.',
  '„{0}“: höchstens {1} Einträge erlaubt.': '“{0}”: at most {1} entries allowed.',
};

/** Deutsche Begriffe, die als Wert in Meldungen eingesetzt werden (Module, Verweisarten, Importfelder …). */
const TERMS = {
  Schreibrecht: 'write access',
  Leserecht: 'read access',
  'ein Entwurf': 'a draft',
  storniert: 'cancelled',
  // Module (src/permissions.js)
  Rechnungen: 'Invoices',
  Angebote: 'Quotes',
  Kunden: 'Clients',
  Produkte: 'Products',
  Zahlungen: 'Payments',
  Ausgaben: 'Expenses',
  Projekte: 'Projects',
  Berichte: 'Reports',
  'Export & Import': 'Export & import',
  'Archiv & GoBD': 'Archive & GoBD',
  Verwaltung: 'Administration',
  // Verweisarten (src/ownership.js)
  Kunde: 'Client',
  Kundengruppe: 'Client group',
  Rechnung: 'Invoice',
  Angebot: 'Quote',
  Projekt: 'Project',
  Aufgabe: 'Task',
  Lieferant: 'Vendor',
  Produkt: 'Product',
  Zahlung: 'Payment',
  Ausgabe: 'Expense',
  Bestellung: 'Purchase order',
  Zeiteintrag: 'Time entry',
  Teammitglied: 'Team member',
  // Importfelder (src/importer.js)
  Betrag: 'Amount',
  Budget: 'Budget',
  Datum: 'Date',
  Dauer: 'Duration',
  Einzelpreis: 'Unit price',
  Fällig: 'Due',
  Menge: 'Quantity',
  Minuten: 'Minutes',
  Preis: 'Price',
  Rabatt: 'Discount',
  Start: 'Start',
  Steuerbetrag: 'Tax amount',
  Steuersatz: 'Tax rate',
  Stundensatz: 'Hourly rate',
  Zahlungsdatum: 'Payment date',
};
/** Eingesetzte Werte mit Muster (Report-Builder: „Filter 2“ …). @type {Array<[RegExp, string]>} */
const TERM_PATTERNS = [
  [/^Filter (\d+)$/, 'Filter $1'],
  [/^Gruppierung (\d+)$/, 'Grouping $1'],
  [/^Kennzahl (\d+)$/, 'Metric $1'],
];

/**
 * Muster (mit Platzhaltern oder Präfix) → feste Textteile; spezifischere (längerer fester Text) zuerst. Gematcht wird
 * ohne reguläre Ausdrücke (indexOf, linear): Regex mit mehreren `(.+?)` liefen bei langen Werten aus Anfragen in
 * kubisches Backtracking und blockierten die ganze Instanz (ReDoS).
 */
const PATTERNS = Object.entries(EN)
  .filter(([de]) => /\{\d+\}/.test(de) || de.endsWith(' '))
  .map(([de, en]) => {
    const order = [...de.matchAll(/\{(\d+)\}/g)].map((m) => Number(m[1]));
    return { parts: de.split(/\{\d+\}/), en, order, prefix: de.endsWith(' '), weight: de.replace(/\{\d+\}/g, '').length };
  })
  .sort((a, b) => b.weight - a.weight);

/**
 * Meldung gegen ein Muster prüfen: feste Teile der Reihe nach (Platzhalter nie leer, kürzester Treffer wie `(.+?)`).
 * @returns {{ values: string[], rest: string } | null}
 */
function matchPattern(p, message) {
  if (!message.startsWith(p.parts[0])) return null;
  let pos = p.parts[0].length;
  const values = [];
  for (let i = 1; i < p.parts.length; i++) {
    const lit = p.parts[i];
    const last = i === p.parts.length - 1;
    let idx;
    if (last && !p.prefix) {
      if (!message.endsWith(lit)) return null;
      idx = message.length - lit.length;
    } else {
      if (!lit) return null; // zwei Platzhalter ohne Text dazwischen: nicht eindeutig
      idx = message.indexOf(lit, pos + 1);
    }
    if (idx < pos + 1) return null;
    values.push(message.slice(pos, idx));
    pos = idx + lit.length;
  }
  if (!p.prefix && pos !== message.length) return null;
  return { values, rest: message.slice(pos) };
}

/** @type {Map<string, string> | null} */
let reportTerms = null;
/** Deutsche Report-Builder-Begriffe (Feld, Operator …) → englische; erst bei Bedarf geladen. */
function reportTerm(v) {
  if (!reportTerms) reportTerms = require('./reportBuilder').labelTermsEn();
  return reportTerms.get(v);
}

/** Eingesetzten Wert übersetzen, falls er ein bekannter deutscher Begriff ist; sonst unverändert. */
function term(v) {
  if (Object.prototype.hasOwnProperty.call(TERMS, v)) return TERMS[v];
  for (const [re, out] of TERM_PATTERNS) if (re.test(v)) return v.replace(re, out);
  if (Object.prototype.hasOwnProperty.call(EN, v)) return EN[v];
  return reportTerm(v) || v;
}

/**
 * Meldung in die Sprache `locale` übersetzen (derzeit `en`; sonst unverändert). Unbekannte Meldungen bleiben Deutsch.
 * @param {unknown} message
 * @param {string} [locale]
 */
function translateError(message, locale) {
  if (locale !== 'en' || typeof message !== 'string' || !message) return message;
  if (Object.prototype.hasOwnProperty.call(EN, message)) return EN[message];
  for (const p of PATTERNS) {
    const m = matchPattern(p, message);
    if (!m) continue;
    let out = p.en;
    p.order.forEach((n, i) => {
      out = out.split(`{${n}}`).join(term(m.values[i]));
    });
    return p.prefix ? out + m.rest : out;
  }
  return message;
}

const LOCALES = ['de', 'en'];

/** Sprache für Fehlermeldungen: angezeigte Oberfläche (Header) → Portal-Firma → Benutzer → Deutsch. */
function errorLocale(req) {
  const header = String(req.headers['x-ui-locale'] || '').slice(0, 2).toLowerCase();
  if (LOCALES.includes(header)) return header;
  if (req.portalCompany && req.portalCompany.locale) return req.portalCompany.locale;
  if (req.user && req.user.locale) return req.user.locale;
  return 'de';
}

/**
 * Express-Middleware: übersetzt `error` sowie Meldungen je Zeile/Beleg (`data.errors[].message`,
 * `data.warnings[].message`, `data.items[].error`) in JSON-Antworten.
 */
function localizeErrors(req, res, next) {
  const json = res.json.bind(res);
  res.json = (body) => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return json(body);
    const locale = errorLocale(req);
    if (locale === 'de') return json(body);
    const out = { ...body };
    if (typeof out.error === 'string') out.error = translateError(out.error, locale);
    const data = out.data;
    if (data && typeof data === 'object' && !Array.isArray(data) && ['errors', 'warnings', 'items'].some((k) => Array.isArray(data[k]))) {
      const d = { ...data };
      const mapList = (key, field) => {
        if (Array.isArray(d[key])) d[key] = d[key].map((x) => (x && typeof x[field] === 'string' ? { ...x, [field]: translateError(x[field], locale) } : x));
      };
      mapList('errors', 'message');
      mapList('warnings', 'message');
      mapList('items', 'error');
      out.data = d;
    }
    return json(out);
  };
  next();
}

module.exports = { EN, TERMS, translateError, errorLocale, localizeErrors };
