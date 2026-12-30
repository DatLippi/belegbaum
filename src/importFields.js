'use strict';

/**
 * Fields of the CSV import per kind, and of the bank statement (`BANK_FIELDS`).
 *
 * `aliases` are column names that the import recognises without an assignment, in order of priority. They are part of the
 * API: do not remove any. `hints` only serve the suggestion in the interface, where the user checks it.
 * `REQUIRED` names the fields without which no row can be imported; one of `any` must have a column.
 */

/** @typedef {{ aliases: string[], hints: string[] }} Field */

/** @returns {Field} */
const field = (aliases, hints = []) => ({ aliases, hints });

const CONTACT = {
  contact_name: field(['ansprechpartner', 'contact', 'contact_name'], ['kontakt', 'kontaktperson', 'contact person']),
  email: field(['email', 'e-mail'], ['mail', 'e-mail-adresse', 'email address', 'mailadresse']),
  phone: field(['telefon', 'phone'], ['telefonnummer', 'tel', 'festnetz', 'mobil', 'handy', 'phone number', 'mobile']),
  address1: field(['straße', 'strasse', 'address', 'adresse'], ['straße und hausnummer', 'straße/nr', 'anschrift', 'street', 'address line 1']),
  postal_code: field(['plz', 'postal_code', 'zip'], ['postleitzahl', 'zip code', 'postcode']),
  city: field(['ort', 'city', 'stadt'], ['wohnort', 'town']),
  country: field(['land', 'country'], ['ländercode', 'staat', 'country code']),
  vat_number: field(['ust-idnr', 'ust-idnr.', 'ust-id', 'ust_id', 'vat', 'vat_number'], ['umsatzsteuer-id', 'umsatzsteuer-identifikationsnummer', 'ust-id-nr', 'vat id', 'vat no']),
};
const CURRENCY = field(['währung', 'waehrung', 'currency']);
const NOTES = field(['notiz', 'notizen', 'notes'], ['bemerkung', 'bemerkungen', 'anmerkung', 'kommentar', 'note', 'comment']);
const TAX_RATE = field(['steuersatz', 'ust', 'tax', 'tax_rate'], ['mwst', 'mwst-satz', 'ust-satz', 'umsatzsteuersatz', 'vat rate', 'vat']);
const BILLABLE = field(['abrechenbar', 'billable'], ['verrechenbar']);
const HOURLY_RATE = field(['stundensatz', 'hourly_rate'], ['stundenlohn', 'rate']);
const STATUS = field(['status']);
const DESCRIPTION = field(['beschreibung', 'description'], ['details', 'langtext']);
const PROJECT = field(['projekt', 'project', 'projektname'], ['project name']);
const CLIENT = {
  client: field(['kunde', 'kundenname', 'client', 'client_name'], ['auftraggeber', 'firma', 'rechnungsempfänger', 'customer', 'customer name', 'company']),
  client_email: field(['kunden-email', 'kunden_email', 'kunde_email', 'client_email'], ['kunden-e-mail', 'kunde e-mail', 'customer email']),
};
const DOCUMENT_NUMBER = ['belegnummer', 'nummer', 'number', 'referenz', 'reference'];
const LINE = {
  description: field(['beschreibung', 'position', 'bezeichnung', 'description'], ['artikel', 'leistung', 'positionstext', 'item', 'product']),
  quantity: field(['menge', 'anzahl', 'quantity'], ['stück', 'qty']),
  unit_price: field(['einzelpreis', 'preis', 'price', 'unit_price'], ['stückpreis', 'nettopreis', 'einzelpreis netto', 'preis pro einheit']),
  tax_rate: TAX_RATE,
  discount: field(['rabatt', 'discount'], ['rabatt %', 'nachlass']),
  notes: NOTES,
};

/** @type {Record<string, Record<string, Field>>} */
const FIELDS = {
  clients: {
    name: field(['name', 'firma', 'kunde'], ['kundenname', 'firmenname', 'unternehmen', 'company', 'company name', 'client', 'client name', 'customer', 'customer name']),
    ...CONTACT,
    currency: CURRENCY,
  },
  products: {
    name: field(['bezeichnung', 'name', 'artikel', 'produkt'], ['artikelbezeichnung', 'artikelname', 'produktname', 'titel', 'product', 'product name', 'item', 'title']),
    description: DESCRIPTION,
    price: field(['preis', 'price', 'einzelpreis'], ['verkaufspreis', 'vk-preis', 'nettopreis', 'preis netto', 'unit price']),
    unit: field(['einheit', 'unit'], ['mengeneinheit']),
    tax_rate: TAX_RATE,
  },
  expenses: {
    date: field(['datum', 'date', 'expense_date'], ['belegdatum', 'rechnungsdatum', 'invoice date']),
    vendor: field(['lieferant', 'vendor', 'händler', 'haendler'], ['lieferantenname', 'kreditor', 'aussteller', 'supplier', 'merchant']),
    category: field(['kategorie', 'category'], ['kostenart']),
    amount: field(['betrag', 'amount', 'brutto'], ['bruttobetrag', 'betrag brutto', 'gesamtbetrag', 'gross', 'gross amount', 'total']),
    tax_amount: field(['steuerbetrag', 'steuer', 'mwst', 'tax_amount'], ['mwst-betrag', 'ust-betrag', 'umsatzsteuer', 'vorsteuer', 'tax', 'vat amount']),
    currency: CURRENCY,
    ...CLIENT,
    billable: BILLABLE,
    notes: NOTES,
    payment_date: field(['bezahlt am', 'bezahlt_am', 'zahlungsdatum', 'payment_date', 'paid on'], ['zahldatum', 'date paid']),
    base_amount: field(['betrag in firmenwährung', 'base_amount', 'amount in company currency']),
  },
  projects: {
    name: field(['name', 'projekt', 'projektname'], ['project', 'project name', 'titel']),
    ...CLIENT,
    description: DESCRIPTION,
    budget: field(['budget']),
    hourly_rate: HOURLY_RATE,
    start_date: field(['start', 'startdatum', 'start_date'], ['beginn', 'projektstart']),
    due_date: field(['fällig', 'faellig', 'ende', 'due_date'], ['enddatum', 'deadline', 'fälligkeit', 'end date']),
    status: STATUS,
  },
  tasks: {
    project: PROJECT,
    description: field(['beschreibung', 'aufgabe', 'description', 'name'], ['titel', 'task', 'title']),
    billable: BILLABLE,
    hourly_rate: HOURLY_RATE,
    status: STATUS,
  },
  vendors: {
    name: field(['name', 'firma', 'lieferant'], ['lieferantenname', 'firmenname', 'unternehmen', 'company', 'company name', 'vendor', 'supplier']),
    ...CONTACT,
    iban: field(['iban'], ['kontonummer/iban']),
    notes: NOTES,
  },
  time_entries: {
    date: field(['datum', 'date', 'entry_date'], ['tag', 'day']),
    project: PROJECT,
    task: field(['aufgabe', 'task']),
    duration: field(['dauer', 'stunden', 'duration', 'hours'], ['arbeitszeit', 'dauer (h)', 'duration (h)', 'std']),
    minutes: field(['minuten', 'minutes'], ['min']),
    description: field(['beschreibung', 'tätigkeit', 'taetigkeit', 'description'], ['notiz', 'bemerkung', 'details']),
    billable: BILLABLE,
    hourly_rate: HOURLY_RATE,
  },
  payments: {
    invoice_number: field(['rechnungsnummer', 'rechnung', 'invoice', 'invoice_number', 'belegnummer'], ['rechnungs-nr', 'rechnung nr', 're-nr', 'invoice no']),
    amount: field(['betrag', 'amount'], ['zahlbetrag', 'zahlungsbetrag', 'bezahlt', 'amount paid']),
    date: field(['datum', 'date', 'payment_date', 'zahldatum'], ['zahlungsdatum', 'bezahlt am', 'zahlungseingang', 'date paid']),
    method: field(['methode', 'zahlungsart', 'method'], ['zahlungsmethode', 'zahlungsweise', 'payment method']),
    reference: field(['referenz', 'transaktion', 'verwendungszweck', 'transaction_reference'], ['reference']),
    notes: NOTES,
    cash_discount: field(['skonto', 'cash_discount'], ['skontobetrag', 'cash discount']),
  },
  invoices: {
    number: field(['rechnungsnummer', ...DOCUMENT_NUMBER], ['rechnungs-nr', 'rechnung nr', 're-nr', 'invoice number', 'invoice no']),
    ...CLIENT,
    date: field(['datum', 'rechnungsdatum', 'invoice_date', 'date'], ['belegdatum']),
    due_date: field(['fällig', 'faellig', 'fälligkeit', 'faelligkeit', 'zahlungsziel', 'due_date'], ['fällig am', 'fälligkeitsdatum', 'zahlbar bis', 'due']),
    service_from: field(['leistung von', 'leistungsdatum', 'leistungsbeginn', 'service_from', 'service_date'], ['lieferdatum', 'leistungszeitraum von', 'delivery date']),
    service_to: field(['leistung bis', 'leistungsende', 'service_to'], ['leistungszeitraum bis']),
    currency: CURRENCY,
    ...LINE,
  },
  legacy_invoices: {
    number: field(['rechnungsnummer', ...DOCUMENT_NUMBER], ['rechnungs-nr', 'rechnung nr', 're-nr', 'invoice number', 'invoice no']),
    ...CLIENT,
    date: field(['datum', 'rechnungsdatum', 'invoice_date', 'date'], ['belegdatum']),
    due_date: field(['fällig', 'faellig', 'fälligkeit', 'faelligkeit', 'due_date'], ['fällig am', 'fälligkeitsdatum', 'zahlbar bis', 'due']),
    service_from: field(['leistung von', 'leistungsdatum', 'leistungsbeginn', 'service_from', 'service_date'], ['lieferdatum', 'leistungszeitraum von', 'delivery date']),
    service_to: field(['leistung bis', 'leistungsende', 'service_to'], ['leistungszeitraum bis']),
    net: field(['netto', 'nettobetrag', 'net'], ['betrag netto', 'summe netto', 'netto gesamt', 'net amount', 'subtotal']),
    tax_rate: field(['steuersatz', 'tax_rate'], ['mwst-satz', 'ust-satz', 'umsatzsteuersatz', 'vat rate']),
    tax_amount: field(['steuerbetrag', 'tax_amount'], ['mwst-betrag', 'ust-betrag', 'betrag ust', 'umsatzsteuer', 'steuer', 'mwst', 'ust', 'vat amount', 'tax', 'vat']),
    gross: field(['brutto', 'bruttobetrag', 'gross'], ['betrag brutto', 'summe brutto', 'gesamtbetrag', 'rechnungsbetrag', 'gross amount', 'total', 'betrag', 'amount']),
    paid: field(['bezahlt', 'bezahlter betrag', 'paid'], ['gezahlt', 'bereits bezahlt', 'summe zahlungen', 'amount paid']),
    open: field(['offen', 'offener betrag', 'open'], ['restbetrag', 'offener rest', 'saldo', 'open amount', 'balance', 'amount due']),
    status: field(['status', 'zahlungsstatus'], ['payment status']),
    currency: CURRENCY,
    exchange_rate: field(['wechselkurs', 'exchange_rate'], ['kurs', 'umrechnungskurs', 'exchange rate']),
    notes: NOTES,
  },
  quotes: {
    number: field(['angebotsnummer', ...DOCUMENT_NUMBER], ['angebots-nr', 'angebot nr', 'quote number', 'quote no']),
    ...CLIENT,
    date: field(['datum', 'angebotsdatum', 'quote_date', 'date'], ['belegdatum']),
    due_date: field(['gültig bis', 'gueltig bis', 'gültig_bis', 'gueltig_bis', 'valid_until'], ['bindefrist', 'gültigkeit']),
    ...LINE,
  },
};

/** @typedef {{ any: string[], label: string }[]} Required `label` appears in the message and is a term in errors.de.js */
/** @type {Record<string, Required>} */
const REQUIRED = {
  clients: [{ any: ['name'], label: 'Name' }],
  products: [{ any: ['name'], label: 'Name' }],
  expenses: [{ any: ['amount'], label: 'Amount' }],
  projects: [{ any: ['name'], label: 'Name' }],
  tasks: [{ any: ['project'], label: 'Project' }, { any: ['description'], label: 'Description' }],
  vendors: [{ any: ['name'], label: 'Name' }],
  time_entries: [{ any: ['duration', 'minutes'], label: 'Duration' }],
  payments: [{ any: ['invoice_number'], label: 'Invoice number' }, { any: ['amount'], label: 'Amount' }],
  invoices: [{ any: ['number'], label: 'Document number' }, { any: ['client'], label: 'Client' }, { any: ['description'], label: 'Description' }],
  // Without a column for what was paid, settled invoices would be reminded
  legacy_invoices: [
    { any: ['number'], label: 'Invoice number' }, { any: ['client'], label: 'Client' }, { any: ['date'], label: 'Date' },
    { any: ['net', 'gross'], label: 'Amount' }, { any: ['paid', 'open', 'status'], label: 'Paid' },
  ],
  quotes: [{ any: ['number'], label: 'Document number' }, { any: ['client'], label: 'Client' }, { any: ['description'], label: 'Description' }],
};

/** Bank statement: either one signed amount or separate columns for money in and money out. */
const BANK_FIELDS = {
  booking_date: field(['buchungstag', 'buchungsdatum', 'datum', 'date', 'booking date'], ['buchung', 'transaktionsdatum', 'wertstellung', 'wertstellungsdatum', 'valuta', 'valutadatum', 'value date']),
  amount: field(['betrag', 'amount', 'umsatz'], ['buchungsbetrag', 'betrag in eur', 'umsatz in eur']),
  credit: field(['haben', 'eingang', 'credit'], ['gutschrift', 'einnahmen', 'zahlungseingang', 'money in', 'paid in', 'amount in']),
  debit: field(['soll', 'ausgang', 'debit'], ['lastschrift', 'belastung', 'ausgaben', 'zahlungsausgang', 'money out', 'paid out', 'amount out']),
  counterparty: field(
    ['auftraggeber/empfänger', 'beguenstigter/zahlungspflichtiger', 'empfänger', 'empfaenger', 'name', 'auftraggeber', 'counterparty', 'beguenstigter'],
    ['name zahlungsbeteiligter', 'zahlungsbeteiligter', 'zahlungspflichtiger', 'zahlungspflichtige*r', 'begünstigter/auftraggeber', 'auftraggeber/begünstigter', 'empfänger/auftraggeber', 'zahlungsempfänger', 'zahlungsempfänger*in', 'partner name', 'payee', 'payer']
  ),
  reference: field(['verwendungszweck', 'reference', 'betreff'], ['payment reference', 'vorgang/verwendungszweck', 'description', 'beschreibung', 'buchungstext', 'text', 'memo']),
};
/** @type {Required} */
const BANK_REQUIRED = [{ any: ['booking_date'], label: 'Booking date' }, { any: ['amount', 'credit', 'debit'], label: 'Amount' }];

module.exports = { FIELDS, REQUIRED, BANK_FIELDS, BANK_REQUIRED };
