// German texts of the project page. The keys match en.mjs (checked in test/website.test.js); `docs`, `legal` and `notFound`
// exist only here, because the guides and the legal pages are German.
export default {
  lang: 'de',
  title: 'Belegbaum: Rechnungsprogramm ohne Abo, selbst gehostet',
  description:
    'Kostenloses Rechnungsprogramm für kleine Unternehmen: Angebote, Rechnungen, XRechnung und ZUGFeRD. Läuft auf deinem Server, ohne Abo, mit offenem Quellcode.',
  skip: 'Zum Inhalt',
  products: 'DatLippi und Produkte',
  copy: 'Kopieren',
  copied: 'Kopiert',
  nav: { label: 'Hauptmenü', features: 'Funktionen', guides: 'Anleitungen', manual: 'Handbuch', other: 'EN', otherLabel: 'English version' },
  hero: {
    title: 'Alle Belege, ein Baum.',
    text: 'Angebote, Rechnungen und <span class="together">E-Rechnungen</span> für kleine Unternehmen in Deutschland. Belegbaum läuft auf deinem eigenen Server, ohne Abo und mit offenem Quellcode.',
    install: 'Belegbaum installieren',
    source: 'Quellcode auf GitHub',
    status: (version) => `Beta, Version ${version}. Kostenlos unter der MIT-Lizenz.`,
    tree: {
      label: 'Gezeichneter Baum, an dessen Ästen Belege hängen: Angebot, Rechnung, E-Rechnung, Zahlung, Quittung, Ausgabe und Mahnung',
      leaves: [
        ['Angebot', '890,00 €'], ['Mahnung', '5,00 €'], ['Rechnung', '1.428,00 €'], ['Ausgabe', '64,90 €'],
        ['E-Rechnung', '3.570,00 €'], ['Quittung', '12,50 €'], ['Zahlung', '600,00 €'],
      ],
    },
    picture: 'Dashboard von Belegbaum mit Umsatz, offenen Rechnungen und nächsten Schritten',
  },
  areas: [
    {
      id: 'sales',
      title: 'Verkauf: vom Angebot zur E-Rechnung',
      text: [
        'Dein Kunde nimmt das Angebot online an, auf Wunsch mit Unterschrift. Du wandelst es in eine Rechnung um und schickst sie als ZUGFeRD-PDF, das sich wie jedes PDF öffnen lässt. Für Behörden gibt es die XRechnung.',
      ],
      list: [
        'Anzahlungs- und Schlussrechnungen, Rabatte, Gutschriften',
        'Wiederkehrende Rechnungen zum Termin',
        'Kleinunternehmer nach § 19 UStG (Vorschau, nicht steuerlich geprüft)',
      ],
      picture: 'Bezahlte Rechnung mit Positionen, Umsatzsteuer und dem Knopf für das ZUGFeRD-PDF',
    },
    {
      id: 'finance',
      title: 'Finanzen: sehen, wer noch zahlen muss',
      text: [
        'Lade den Kontoauszug als CAMT.053 oder CSV hoch. Belegbaum schlägt zu jeder Zahlung die passende Rechnung vor und nennt den Grund. Gebucht wird, wenn du bestätigst.',
        'Bei überfälligen Rechnungen schlägt das Mahnwesen die nächste Stufe vor. Fristen, Gebühren und Verzugszinsen legst du selbst fest.',
      ],
      list: [
        'E-Rechnungen von Lieferanten einlesen, als Datei oder aus dem Postfach',
        'Ausgaben mit Beleg, am Handy direkt fotografiert',
        'DATEV-Export (Vorschau, nicht steuerlich geprüft)',
      ],
      picture: 'Mahnwesen mit einer überfälligen Rechnung, Tagen über Fälligkeit, nächster Stufe und Gebühr',
    },
    {
      id: 'work',
      title: 'Arbeit: Stunden direkt abrechnen',
      text: [
        'Starte den Timer oder trag die Zeit später nach. Offene Stunden hakst du an, und Belegbaum macht daraus einen Rechnungsentwurf. Der Leistungszeitraum ist dann schon eingetragen.',
      ],
      list: ['Projekte mit Stundensatz und Budget', 'Aufgaben als Liste oder Tafel'],
      picture: 'Zeiterfassung mit Timer und drei offenen Einträgen eines Projekts',
    },
    {
      id: 'system',
      title: 'System: ein Archiv, in dem Änderungen auffallen',
      text: [
        'Jede Änderung an einem Beleg kommt als neue Version ins Archiv und ist per Hash mit der vorherigen verknüpft. Die Prüfung zeigt, ob später etwas verändert wurde. Abgeschlossene Monate kannst du sperren.',
        'Das erschwert Manipulation, schließt sie aber nicht aus: Wer Administratorrechte an der Datenbank hat, kann den Schutz umgehen.',
      ],
      list: [
        'Export für die Betriebsprüfung, Vorlage für die Verfahrensdokumentation',
        'Sicherung und Wiederherstellung in der Oberfläche',
        'Mehrere Firmen, Rechte je Bereich, Anmeldung mit zweitem Faktor',
      ],
      picture: 'Archiv mit bestätigter Integrität und dem Hash des letzten Kettenglieds',
    },
  ],
  limits: {
    title: 'Was du vorher wissen solltest',
    items: [
      ['Belegbaum ist eine Beta', 'Es ist noch nicht im Dauereinsatz erprobt. Eine Person entwickelt es, unterstützt von KI-Werkzeugen.'],
      ['Es ersetzt keine Buchhaltung', 'EÜR, Umsatzsteuer-Voranmeldung und Jahresabschluss erledigst du weiter mit einem Buchhaltungsprogramm oder deiner Steuerberatung.'],
      ['Es ist nicht zertifiziert', 'Niemand garantiert, dass deine Belege alle Vorschriften erfüllen. Klär vor dem Einsatz mit deiner Steuerberatung, ob es zu deinem Betrieb passt.'],
      ['Um den Server kümmerst du dich', 'Dazu gehören Einrichtung, Updates und eine Kopie der Sicherungen an einem anderen Ort.'],
      ['PEPPOL fehlt', 'E-Rechnungen gehen als Datei oder per E-Mail hinaus und kommen als Datei oder aus dem Postfach herein.'],
    ],
  },
  guides: {
    title: 'Fragen zu Rechnung und Zahlung',
    items: [
      ['anleitungen/e-rechnung-ohne-abo/', 'E-Rechnung ohne Abo', 'Ab wann du E-Rechnungen schreiben musst und was du dafür brauchst.'],
      ['anleitungen/xrechnung-oeffnen/', 'XRechnung öffnen', 'Du hast eine XML-Datei bekommen und willst sie lesen.'],
      ['anleitungen/e-rechnung-kleinunternehmer/', 'E-Rechnung für Kleinunternehmer', 'Was nach § 19 UStG Pflicht ist und was nicht.'],
      ['anleitungen/kleinunternehmer-umsatzgrenze/', 'Umsatzgrenze für Kleinunternehmer', 'Was bei 25.000 € und 100.000 € passiert und ab wann du Umsatzsteuer berechnest.'],
      ['anleitungen/unbezahlte-rechnung/', 'Kunde zahlt Rechnung nicht', 'Mustertexte für Erinnerung und Mahnung, dazu Verzugszinsen und die Pauschale von 40 €.'],
      ['anleitungen/rechnungsprogramm-wechseln/', 'Rechnungsprogramm wechseln', 'Was du vor der Kündigung sicherst und wie offene Rechnungen mit ihrer Nummer mitkommen.'],
      ['anleitungen/rechnungsprogramme-vergleich/', 'Rechnungsprogramme im Vergleich', 'Belegbaum neben Lexware Office, sevdesk, Papierkram und FastBill, auch mit dem, was Belegbaum fehlt.'],
      ['anleitungen/camt-053-oeffnen/', 'CAMT.053 öffnen', 'Was im Kontoauszug als XML steht und wie du Zahlungen den Rechnungen zuordnest.'],
      ['handbuch/', 'Handbuch', 'Belegbaum in elf Kapiteln mit Bildern, von den Firmendaten bis zum Monatsabschluss.'],
    ],
  },
  install: {
    title: 'Belegbaum installieren',
    try: {
      title: 'Auf deinem Rechner ausprobieren',
      text: 'Du brauchst Docker mit Compose, Git und OpenSSL. Danach öffnest du <a href="http://127.0.0.1:3000">127.0.0.1:3000</a> und legst dein Konto an.',
    },
    server: {
      title: 'Auf einem eigenen Server',
      text: 'Du brauchst einen Linux-Server mit 1 GB RAM, Docker, Git, OpenSSL und eine eigene Adresse. Führ die Befehle als root aus, sie richten auch HTTPS ein. Das erste Konto legst du im Browser mit dem angezeigten Einrichtungscode an.',
      more: 'Server einrichten, Schritt für Schritt',
    },
    download: (version) => `Version ${version} herunterladen`,
    downloadText: 'Quellcode und Änderungen liegen auf GitHub.',
    feedback: 'Fehler oder Wunsch melden',
  },
  footer: { imprint: 'Impressum', privacy: 'Datenschutz', license: 'MIT-Lizenz', security: 'Sicherheitslücke melden', label: 'Fußzeile', note: 'Belegbaum ist Software, keine Steuer- oder Rechtsberatung.' },
  docs: {
    'anleitungen/': { title: 'Anleitungen zu E-Rechnung, Mahnung und Kleinunternehmern', description: 'E-Rechnung ohne Abo, Umsatzgrenze für Kleinunternehmer, unbezahlte Rechnungen mahnen, Rechnungsprogramm wechseln, Kontoauszug lesen. Mit amtlichen Quellen.' },
    'anleitungen/e-rechnung-ohne-abo/': { title: 'E-Rechnung ohne Abo: Fristen ab 2027 und was du brauchst', description: 'Ab wann du E-Rechnungen schreiben musst, welche Ausnahmen gelten und wie es kostenlos und ohne Abo geht. Mit amtlichen Quellen.' },
    'anleitungen/xrechnung-oeffnen/': { title: 'XRechnung öffnen: XML-Rechnung kostenlos ansehen', description: 'So liest du eine XRechnung, prüfst, ob ein PDF eine E-Rechnung ist, und bewahrst die Datei richtig auf.' },
    'anleitungen/e-rechnung-kleinunternehmer/': { title: 'E-Rechnung für Kleinunternehmer: was Pflicht ist', description: 'Kleinunternehmer müssen keine E-Rechnungen schreiben, aber empfangen können. Was auf der Rechnung stehen muss, mit Beispiel.' },
    'anleitungen/kleinunternehmer-umsatzgrenze/': { title: 'Kleinunternehmer: Umsatzgrenze überschritten, was nun?', description: 'Ab wann Kleinunternehmer Umsatzsteuer berechnen: 25.000 € im Vorjahr, 100.000 € im laufenden Jahr, Sonderfall Gründungsjahr. Mit Beispielen und Quellen.' },
    'anleitungen/unbezahlte-rechnung/': { title: 'Kunde zahlt Rechnung nicht: Mahnung mit Muster und Zinsen 2027', description: 'Wann dein Kunde in Verzug ist, Mustertexte für Zahlungserinnerung und Mahnung, Verzugszinsen 2027 und die Pauschale von 40 €. Mit amtlichen Quellen.' },
    'anleitungen/rechnungsprogramm-wechseln/': { title: 'Rechnungsprogramm wechseln, ohne offene Rechnungen zu verlieren', description: 'Was du vor der Kündigung sicherst, wie lange du es aufbewahrst und wie Kunden, Artikel und offene Rechnungen per CSV mit ihrer Nummer umziehen.' },
    'anleitungen/rechnungsprogramme-vergleich/': { title: 'Alternative zu sevdesk, Lexware Office, Papierkram und FastBill', description: 'Fünf Rechnungsprogramme im Vergleich: Preise, E-Rechnung, Bankabruf, ELSTER und Lohn. Mit Quellen und dem, was Belegbaum als kostenloser Alternative fehlt.' },
    'anleitungen/camt-053-oeffnen/': { title: 'CAMT.053 öffnen und Zahlungen den Rechnungen zuordnen', description: 'Was in einer CAMT.053-Datei steht, wie du sie aus dem Onlinebanking bekommst und Zahlungseingänge kostenlos mit deinen Rechnungen abgleichst.' },
    'handbuch/': { title: 'Handbuch: Belegbaum Schritt für Schritt', description: 'Belegbaum in elf Kapiteln mit Bildern: Firma einrichten, Rechnungen schreiben, Zahlungen zuordnen, mahnen, Monat abschließen.' },
    'selbst-hosten/': { title: 'Belegbaum auf dem eigenen Server einrichten', description: 'Belegbaum auf einem Linux-Server einrichten: Voraussetzungen, ein Befehl für Programm und HTTPS, Updates, Sicherung, Fehlersuche.' },
    'nas-coolify/': { title: 'Belegbaum auf Synology, Unraid oder Coolify installieren', description: 'Rechnungsprogramm auf dem eigenen NAS: fertige Vorlagen für Synology Container Manager, Unraid und Coolify, mit HTTPS, Updates und Sicherung.' },
  },
  legal: {
    'impressum/': { title: 'Impressum', draft: 'Entwurf: Name, Anschrift und E-Mail-Adresse kommen vor der Veröffentlichung hierher.', contact: 'E-Mail', responsible: 'Angaben gemäß § 5 DDG' },
    'datenschutz/': {
      title: 'Datenschutz',
      draft: 'Entwurf: Verantwortlicher und Hosting-Anbieter kommen vor der Veröffentlichung hierher.',
      own: 'Diese Seite setzt keine Cookies, zählt keine Besuche und lädt nichts von anderen Servern. Schrift und Bilder liegen beim selben Anbieter wie die Seite.',
      logsTitle: 'Was beim Aufruf passiert',
      logs: 'Damit die Seite bei dir ankommt, verarbeitet der Hosting-Anbieter deine IP-Adresse und technische Angaben wie Uhrzeit, aufgerufene Seite und Browser. Rechtsgrundlage ist Art. 6 Abs. 1 Buchst. f DSGVO: Ohne diese Daten lässt sich die Seite weder ausliefern noch vor Angriffen schützen.',
      host: 'Hosting-Anbieter',
      responsible: 'Verantwortlich',
      linksTitle: 'GitHub',
      links: 'Diese Seite liegt bei GitHub Pages. GitHub speichert deine IP-Adresse beim Aufruf aus Sicherheitsgründen und kann Daten auch in den USA verarbeiten. Auch Quellcode, Download und Fehlermeldungen liegen dort. Einzelheiten stehen in der <a href="https://docs.github.com/de/site-policy/privacy-policies/github-general-privacy-statement">Datenschutzerklärung von GitHub</a>.',
      rightsTitle: 'Deine Rechte',
      rights: 'Du kannst Auskunft, Berichtigung, Löschung und Einschränkung der Verarbeitung verlangen, der Verarbeitung widersprechen und dich bei einer Datenschutz-Aufsichtsbehörde beschweren.',
    },
  },
  notFound: { title: 'Seite nicht gefunden', text: 'Diese Adresse gibt es hier nicht. Vielleicht findest du das Gesuchte von hier aus:', home: 'Startseite' },
};
