'use strict';

/**
 * OpenAPI 3.0-Dokument für die Belegbaum-REST-API.
 *
 * Die Spezifikation wird programmatisch aus einem kompakten Manifest erzeugt,
 * damit sie ohne zusätzliche Abhängigkeiten gepflegt werden kann. Abrufbar
 * unter GET /api/openapi.json, menschenlesbar unter /docs.
 */

const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const jsonBody = (schema, required = false) => ({
  required,
  content: { 'application/json': { schema } },
});
const out = (desc, schema) =>
  schema ? { description: desc, content: { 'application/json': { schema } } } : { description: desc };
const ERR = (desc) => out(desc, ref('ApiError'));
const q = (name, description, schema = { type: 'string' }) => ({ name, in: 'query', description, schema });
const p = (name, description = 'ID') => ({ name, in: 'path', required: true, description, schema: { type: 'integer' } });

const listParams = [
  q('q', 'Volltextsuche'),
  q('from', 'Datum von (YYYY-MM-DD)', { type: 'string', format: 'date' }),
  q('to', 'Datum bis (YYYY-MM-DD)', { type: 'string', format: 'date' }),
  q('sort', 'Sortierfeld'),
  q('dir', 'Sortierrichtung (asc|desc)'),
];
/** Seitensteuerung der paginierten Listen (ohne `limit` kommen alle Zeilen, `limit` und `offset` bleiben dann leer/0). */
const pageParams = [
  q('limit', 'Seitengröße (ohne Angabe: alle Zeilen)', { type: 'integer', minimum: 1 }),
  q('offset', 'Versatz', { type: 'integer', minimum: 0 }),
];

/** Antwort-Hülle für ein einzelnes Objekt: `{ data: T }`. */
const one = (schema) => ({ type: 'object', required: ['data'], properties: { data: schema } });
/** Antwort-Hülle für Listen: `{ data: T[] }`; paginierte Listen liefern zusätzlich `total`, `limit` und `offset`. */
const list = (schema, extra = {}) => ({
  type: 'object',
  required: ['data'],
  properties: { data: { type: 'array', items: schema }, ...extra },
});
const pageMeta = {
  total: { type: 'integer', description: 'Anzahl aller Treffer (ohne `limit`)' },
  limit: { type: 'integer', nullable: true, description: '`null`, wenn ohne `limit` abgefragt wurde' },
  offset: { type: 'integer' },
};
const page = (schema, extra = {}) => list(schema, { ...pageMeta, ...extra });

/** Abgleich für die Mobile App (ADR-0011): nur seit einem Zeitpunkt geänderte Zeilen und der Stand für den nächsten Abgleich. */
const updatedSinceParam = q(
  'updated_since',
  'Nur seit diesem Zeitpunkt (ISO 8601) geänderte Zeilen; die Antwort enthält dann `server_time` für den nächsten Abgleich. ' +
    'Mit etwa 60 Sekunden Abstand vor `server_time` nachfragen; doppelt gelieferte Zeilen sind unschädlich. Gelöschte Zeilen: `GET /api/sync/deleted`. ' +
    'Zeitzonen-Versatz als `Z` oder URL-kodiert (`%2B02:00`) angeben, ein rohes `+` wird in der Query zum Leerzeichen.'
);
const serverTimeSchema = { type: 'string', description: 'Nur mit `updated_since`: Datenbankzeit vor der Abfrage, Stand für den nächsten Abgleich' };
/** Konfliktprüfung (ADR-0011): der `updated_at`-Stand, den der Aufrufer geändert hat. */
const ifMatchParam = {
  name: 'If-Match',
  in: 'header',
  required: false,
  description:
    'Der `updated_at`-Stand des Datensatzes, so wie die API ihn lieferte (mit oder ohne Anführungszeichen); alternativ `expected_updated_at` im Körper. ' +
    'Hat sich der Datensatz inzwischen geändert, antwortet der Server mit 409 und dem aktuellen Stand in `current`. Ohne Angabe gilt „letzter Schreiber gewinnt“.',
  schema: { type: 'string' },
};

/* ------------------------------------------------------------------ *
 * Schemas
 * ------------------------------------------------------------------ */
const schemas = {
  ApiError: {
    type: 'object',
    properties: { error: { type: 'string', example: 'Nicht angemeldet' } },
  },
  Client: {
    type: 'object',
    properties: {
      id: { type: 'integer', readOnly: true },
      name: { type: 'string' },
      contact_name: { type: 'string' },
      email: { type: 'string', format: 'email' },
      phone: { type: 'string' },
      website: { type: 'string' },
      address1: { type: 'string' },
      address2: { type: 'string' },
      city: { type: 'string' },
      state: { type: 'string' },
      postal_code: { type: 'string' },
      country: { type: 'string' },
      vat_number: { type: 'string' },
      buyer_reference: { type: 'string', description: 'Leitweg-ID bzw. Käuferreferenz für die XRechnung (BT-10; bei Behörden Pflicht)' },
      currency: { type: 'string', example: 'EUR' },
      tax_mode: { type: 'string', enum: ['standard', 'reverse_charge', 'intra_eu', 'export'] },
      portal_enabled: { type: 'boolean' },
      notes: { type: 'string' },
      archived: { type: 'boolean' },
      group_id: { type: 'integer', nullable: true, description: 'Kundengruppe' },
      custom: { type: 'object', additionalProperties: true },
      open_balance: {
        type: 'number',
        readOnly: true,
        description:
          'Nur in der Liste und im Einzelabruf, nur mit Leserecht auf Rechnungen: offener Betrag über alle Rechnungen des Kunden ' +
          '(in der Liste ohne Entwürfe und Stornos, im Einzelabruf ohne Stornos).',
      },
      invoice_count: { type: 'integer', readOnly: true, description: 'Nur in der Liste, nur mit Leserecht auf Rechnungen: Anzahl der Rechnungen (ohne Entwürfe und Stornos)' },
      total_invoiced: { type: 'number', readOnly: true, description: 'Nur im Einzelabruf, nur mit Leserecht auf Rechnungen: Summe aller Rechnungen (ohne Stornos)' },
      total_paid: { type: 'number', readOnly: true, description: 'Nur im Einzelabruf, nur mit Leserecht auf Rechnungen: bezahlte Summe (ohne Stornos)' },
      invoices: {
        type: 'array',
        readOnly: true,
        description: 'Nur im Einzelabruf, nur mit Leserecht auf Rechnungen',
        items: {
          type: 'object',
          properties: {
            id: { type: 'integer' },
            number: { type: 'string' },
            invoice_date: { type: 'string', format: 'date' },
            due_date: { type: 'string', format: 'date', nullable: true },
            status: { type: 'string' },
            total: { type: 'number' },
            balance: { type: 'number' },
            currency: { type: 'string' },
          },
        },
      },
      quotes: {
        type: 'array',
        readOnly: true,
        description: 'Nur im Einzelabruf, nur mit Leserecht auf Angebote',
        items: {
          type: 'object',
          properties: {
            id: { type: 'integer' },
            number: { type: 'string' },
            quote_date: { type: 'string', format: 'date' },
            status: { type: 'string' },
            total: { type: 'number' },
          },
        },
      },
      payments: { type: 'array', readOnly: true, description: 'Nur im Einzelabruf, nur mit Leserecht auf Zahlungen', items: { $ref: '#/components/schemas/Payment' } },
    },
  },
  ClientGroup: {
    type: 'object',
    properties: {
      id: { type: 'integer', readOnly: true },
      name: { type: 'string' },
      discount: { type: 'number', description: 'Gruppenrabatt in % auf den Listenpreis (0–100)' },
      client_count: { type: 'integer', readOnly: true },
    },
  },
  ClientGroupInput: {
    type: 'object',
    required: ['name'],
    properties: { name: { type: 'string' }, discount: { type: 'number' } },
  },
  ClientInput: {
    type: 'object',
    required: ['name'],
    properties: {
      name: { type: 'string' },
      contact_name: { type: 'string' },
      email: { type: 'string', format: 'email' },
      phone: { type: 'string' },
      website: { type: 'string' },
      address1: { type: 'string' },
      address2: { type: 'string' },
      city: { type: 'string' },
      state: { type: 'string' },
      postal_code: { type: 'string' },
      country: { type: 'string' },
      vat_number: { type: 'string' },
      currency: { type: 'string' },
      tax_mode: { type: 'string', enum: ['standard', 'reverse_charge', 'intra_eu', 'export'] },
      portal_enabled: { type: 'boolean' },
      notes: { type: 'string' },
      group_id: { type: 'integer', nullable: true, description: 'Kundengruppe (muss zur Firma gehören)' },
      custom: { type: 'object', additionalProperties: true },
    },
  },
  Product: {
    type: 'object',
    properties: {
      id: { type: 'integer', readOnly: true },
      name: { type: 'string' },
      description: { type: 'string' },
      price: { type: 'number', example: 100 },
      unit: { type: 'string', example: 'Stk.' },
      tax_rate: { type: 'number', example: 19 },
      track_stock: { type: 'boolean' },
      stock_quantity: { type: 'number' },
      custom: { type: 'object', additionalProperties: true },
    },
  },
  DocumentItemInput: {
    type: 'object',
    properties: {
      product_id: { type: 'integer', nullable: true },
      description: { type: 'string', description: 'Fehlt sie bei gesetzter product_id: „Name – Beschreibung“ des Produkts' },
      quantity: { type: 'number', example: 1 },
      unit_price: {
        type: 'number',
        example: 100,
        description: 'Fehlt er bei gesetzter product_id, setzt der Server den Preis für den Kunden ein: Kundenpreis → Gruppenpreis → Listenpreis abzgl. Gruppenrabatt',
      },
      tax_rate: { type: 'number', example: 19, description: 'Fehlt er bei gesetzter product_id: Steuersatz des Produkts' },
      discount: { type: 'number', description: 'Rabatt in Prozent', example: 0 },
    },
  },
  DocumentItem: {
    allOf: [
      ref('DocumentItemInput'),
      {
        type: 'object',
        properties: {
          id: { type: 'integer', readOnly: true },
          line_total: { type: 'number', readOnly: true },
          sort_order: { type: 'integer', readOnly: true },
          deposit_invoice_id: {
            type: 'integer',
            nullable: true,
            readOnly: true,
            description: 'Nur Rechnungen: Abzugszeile für diese Anzahlungsrechnung (serverseitig geführt, im Body ignoriert)',
          },
        },
      },
    ],
  },
  InvoiceInput: {
    type: 'object',
    required: ['client_id'],
    properties: {
      client_id: { type: 'integer' },
      number: { type: 'string', description: 'Leer = automatische Nummer' },
      po_number: { type: 'string' },
      invoice_date: { type: 'string', format: 'date' },
      due_date: { type: 'string', format: 'date', nullable: true },
      status: { type: 'string', enum: ['draft', 'sent', 'viewed', 'partial', 'paid', 'overdue', 'cancelled'] },
      invoice_type: { type: 'string', enum: ['invoice', 'credit', 'proforma'] },
      currency: { type: 'string' },
      exchange_rate: { type: 'number' },
      tax_mode: { type: 'string', enum: ['standard', 'reverse_charge', 'intra_eu', 'export'] },
      discount: { type: 'number' },
      is_amount_discount: { type: 'boolean' },
      notes: { type: 'string' },
      terms: { type: 'string' },
      footer: { type: 'string' },
      credit_for_invoice_id: { type: 'integer', nullable: true },
      custom: { type: 'object', additionalProperties: true },
      items: { type: 'array', items: ref('DocumentItemInput') },
    },
  },
  Invoice: {
    allOf: [
      ref('InvoiceInput'),
      {
        type: 'object',
        properties: {
          id: { type: 'integer', readOnly: true },
          subtotal: { type: 'number', readOnly: true },
          discount_total: { type: 'number', readOnly: true },
          tax_total: { type: 'number', readOnly: true },
          total: { type: 'number', readOnly: true },
          amount_paid: { type: 'number', readOnly: true },
          balance: { type: 'number', readOnly: true },
          public_token: { type: 'string', readOnly: true },
          effective_status: { type: 'string', readOnly: true },
          is_deposit: { type: 'boolean', readOnly: true, description: 'Anzahlungs-/Abschlagsrechnung' },
          deposit_quote_id: { type: 'integer', nullable: true, readOnly: true, description: 'Angebot der Anzahlung' },
          deposit_quote_number: { type: 'string', nullable: true, readOnly: true },
          deposit_applied_to: { type: 'integer', nullable: true, readOnly: true, description: 'Schlussrechnung, in der die Anzahlung angerechnet ist' },
          deposit_applied_to_number: { type: 'string', nullable: true, readOnly: true },
          applied_deposits: {
            type: 'array',
            readOnly: true,
            description: 'In dieser Schlussrechnung angerechnete Anzahlungsrechnungen',
            items: ref('DepositSummary'),
          },
          available_deposits: {
            type: 'array',
            readOnly: true,
            description: 'Nur GET /api/invoices/{id} bei Entwürfen: anrechenbare Anzahlungen (gleicher Kunde/Währung, versendet)',
            items: ref('DepositSummary'),
          },
          client: ref('Client'),
          items: { type: 'array', items: ref('DocumentItem') },
        },
      },
    ],
  },
  DepositSummary: {
    type: 'object',
    properties: {
      id: { type: 'integer' },
      number: { type: 'string' },
      invoice_date: { type: 'string', format: 'date' },
      status: { type: 'string' },
      subtotal: { type: 'number' },
      discount_total: { type: 'number' },
      tax_total: { type: 'number' },
      total: { type: 'number' },
      deposit_applied_to: { type: 'integer', nullable: true },
      deposit_applied_to_number: { type: 'string', nullable: true },
    },
  },
  QuoteInput: {
    type: 'object',
    required: ['client_id'],
    properties: {
      client_id: { type: 'integer' },
      number: { type: 'string' },
      po_number: { type: 'string' },
      quote_date: { type: 'string', format: 'date' },
      valid_until: { type: 'string', format: 'date', nullable: true },
      status: { type: 'string', enum: ['draft', 'sent', 'approved', 'expired', 'converted'] },
      currency: { type: 'string', description: 'Leer = Firmenwährung; wird bei Umwandlung und Anzahlung übernommen' },
      tax_mode: {
        type: 'string',
        nullable: true,
        enum: ['standard', 'reverse_charge', 'intra_eu', 'export', null],
        description: 'Leer = Steuermodus des Kunden bzw. der Firma; wird bei Umwandlung und Anzahlung übernommen. null nur bei Altbestand.',
      },
      discount: { type: 'number' },
      is_amount_discount: { type: 'boolean' },
      notes: { type: 'string' },
      terms: { type: 'string' },
      footer: { type: 'string' },
      custom: { type: 'object', additionalProperties: true },
      items: { type: 'array', items: ref('DocumentItemInput') },
    },
  },
  Quote: {
    allOf: [
      ref('QuoteInput'),
      {
        type: 'object',
        properties: {
          id: { type: 'integer', readOnly: true },
          subtotal: { type: 'number', readOnly: true },
          tax_total: { type: 'number', readOnly: true },
          total: { type: 'number', readOnly: true },
          public_token: { type: 'string', readOnly: true },
          converted_invoice_id: { type: 'integer', readOnly: true },
          deposits: { type: 'array', readOnly: true, description: 'Nur GET /api/quotes/{id}: Anzahlungsrechnungen zum Angebot', items: ref('DepositSummary') },
          deposit_remaining: { type: 'number', readOnly: true, description: 'Nur GET /api/quotes/{id}: noch offener Nettobetrag für Anzahlungen' },
          client: ref('Client'),
          items: { type: 'array', items: ref('DocumentItem') },
        },
      },
    ],
  },
  PaymentInput: {
    type: 'object',
    required: ['client_id', 'amount'],
    properties: {
      client_id: { type: 'integer' },
      invoice_id: { type: 'integer', nullable: true, description: 'Ohne Angabe wird automatisch verrechnet' },
      payment_date: { type: 'string', format: 'date' },
      amount: { type: 'number', example: 50 },
      method: {
        type: 'string',
        enum: ['bank_transfer', 'cash', 'credit_card', 'paypal', 'sepa', 'check', 'other'],
      },
      transaction_reference: { type: 'string' },
      notes: { type: 'string' },
    },
  },
  Payment: {
    allOf: [
      ref('PaymentInput'),
      { type: 'object', properties: { id: { type: 'integer', readOnly: true }, number: { type: 'string', readOnly: true } } },
    ],
  },
  ExpenseInput: {
    type: 'object',
    required: ['amount'],
    properties: {
      client_id: { type: 'integer', nullable: true },
      vendor: { type: 'string' },
      category: { type: 'string' },
      amount: { type: 'number' },
      tax_amount: { type: 'number' },
      expense_date: { type: 'string', format: 'date' },
      currency: { type: 'string' },
      notes: { type: 'string' },
      billable: { type: 'boolean' },
      document_number: { type: 'string', description: 'Belegnummer (Rechnungsnummer des Lieferanten)' },
    },
  },
  Expense: {
    allOf: [
      ref('ExpenseInput'),
      {
        type: 'object',
        properties: {
          id: { type: 'integer', readOnly: true },
          vendor_id: { type: 'integer', nullable: true, readOnly: true },
          einvoice: {
            type: 'object',
            nullable: true,
            readOnly: true,
            description: 'Eingelesene E-Rechnung (Format, Lieferant, Steuer, Positionen, Hinweise, Prüfsumme des Originals); null bei manuell erfassten Ausgaben',
          },
        },
      },
    ],
  },
  ProjectInput: {
    type: 'object',
    required: ['name'],
    properties: {
      client_id: { type: 'integer', nullable: true },
      name: { type: 'string' },
      description: { type: 'string' },
      budget: { type: 'number' },
      hourly_rate: { type: 'number' },
      start_date: { type: 'string', format: 'date' },
      due_date: { type: 'string', format: 'date' },
      status: { type: 'string', enum: ['active', 'paused', 'done', 'archived'] },
    },
  },
  Project: {
    allOf: [ref('ProjectInput'), { type: 'object', properties: { id: { type: 'integer', readOnly: true } } }],
  },
  TimeEntryInput: {
    type: 'object',
    properties: {
      project_id: { type: 'integer', nullable: true },
      task_id: { type: 'integer', nullable: true },
      entry_date: { type: 'string', format: 'date' },
      minutes: { type: 'integer', example: 60 },
      description: { type: 'string' },
      billable: { type: 'boolean' },
      hourly_rate: { type: 'number' },
    },
  },
  TimeEntry: {
    allOf: [ref('TimeEntryInput'), { type: 'object', properties: { id: { type: 'integer', readOnly: true } } }],
  },
  VendorInput: {
    type: 'object',
    required: ['name'],
    properties: {
      name: { type: 'string' },
      contact_name: { type: 'string' },
      email: { type: 'string', format: 'email' },
      phone: { type: 'string' },
      address1: { type: 'string' },
      postal_code: { type: 'string' },
      city: { type: 'string' },
      country: { type: 'string' },
      vat_number: { type: 'string' },
      iban: { type: 'string' },
      notes: { type: 'string' },
    },
  },
  Vendor: {
    allOf: [ref('VendorInput'), { type: 'object', properties: { id: { type: 'integer', readOnly: true } } }],
  },
  CustomField: {
    type: 'object',
    properties: {
      id: { type: 'integer', readOnly: true },
      entity: { type: 'string', example: 'client' },
      name: { type: 'string' },
      label: { type: 'string' },
      field_type: { type: 'string', enum: ['text', 'number', 'date', 'select', 'checkbox'] },
      options: { type: 'string' },
      sort_order: { type: 'integer' },
    },
  },
  TaskInput: {
    type: 'object',
    properties: {
      project_id: { type: 'integer', nullable: true },
      description: { type: 'string' },
      billable: { type: 'boolean' },
      hourly_rate: { type: 'number' },
      status: { type: 'string', enum: ['open', 'in_progress', 'done'] },
      assigned_user_id: { type: 'integer', nullable: true, description: 'Zuständige Person (Benutzer-ID eines Mitglieds der Firma, sonst 400); null = nicht zugewiesen' },
      sort_order: { type: 'integer', readOnly: true, description: 'Position in der Board-Spalte (nur über PUT /api/tasks/reorder änderbar)' },
    },
  },
  Task: {
    allOf: [
      ref('TaskInput'),
      {
        type: 'object',
        properties: {
          id: { type: 'integer', readOnly: true },
          assigned_name: { type: 'string', nullable: true, readOnly: true, description: 'Name der zuständigen Person (keine E-Mail-Adresse)' },
          project_name: { type: 'string', nullable: true, readOnly: true, description: 'Nur GET /api/tasks' },
        },
      },
    ],
  },
  Company: {
    type: 'object',
    properties: {
      id: { type: 'integer', readOnly: true },
      name: { type: 'string' },
      email: { type: 'string' },
      vat_number: { type: 'string', description: 'USt-IdNr.' },
      tax_number: { type: 'string', description: 'Steuernummer (auf Belegen und in der XRechnung als BT-32)' },
      bank_details: { type: 'string', description: 'Bankverbindung als Freitext; eine gültige IBAN (und BIC) daraus wird in die XRechnung übernommen' },
      zugferd: {
        type: 'boolean',
        description: 'Rechnungs-PDFs als ZUGFeRD/Factur-X (PDF/A-3b mit eingebetteter E-Rechnung `factur-x.xml`, Profil EN 16931) – gilt für Download, E-Mail, Kundenportal und öffentlichen Link',
      },
      currency: { type: 'string' },
      locale: { type: 'string', enum: ['de', 'en'] },
      brand_color: { type: 'string', description: 'White-Label-Markenfarbe' },
      pdf_design: { type: 'string', enum: ['classic', 'modern', 'compact'], description: 'PDF-Design der Belege (Standard: classic); ungültige Werte werden mit 400 abgelehnt' },
      logo: { type: 'string', description: 'Logo als PNG-/JPEG-Data-URL' },
      lock_date: {
        type: 'string',
        format: 'date',
        nullable: true,
        description:
          'GoBD-Periodensperre (Stichtag). Nur vorwärts: später immer; früher oder leer (aufheben) nur durch den Eigentümer, nicht per API-Token, binnen 24 h nach dem Setzen und mit `lock_reason` – danach festgeschrieben (423).',
      },
      lock_note: { type: 'string' },
      lock_reason: { type: 'string', writeOnly: true, description: 'Pflichtgrund für das Vorverlegen/Aufheben der Periodensperre (wird protokolliert)' },
      lock_date_set_at: { type: 'string', format: 'date-time', nullable: true, readOnly: true, description: 'Zeitpunkt der letzten Verschiebung der Sperre (Beginn der 24-h-Korrekturfrist)' },
      reminder_before_enabled: { type: 'boolean', description: 'Zahlungserinnerung vor Fälligkeit aktiv' },
      reminder_before_days: { type: 'integer', description: 'Vorlauf in Tagen' },
      dunning_interest_rate: { type: 'number', description: 'Verzugszinssatz in % p. a. (0 = keine Zinsen; wird in der Mahnung mitgeteilt, nicht in die Rechnung gebucht)' },
      track_email_opens: { type: 'boolean', description: 'E-Mail-Öffnungs-Tracking (Zähl-Pixel); Standard: aus, Einwilligung/Datenschutzerklärung beachten' },
    },
  },
  LoginRequest: {
    type: 'object',
    required: ['email', 'password'],
    properties: {
      email: { type: 'string', format: 'email', example: 'demo@example.org' },
      password: { type: 'string', format: 'password', example: 'demo1234' },
      totp: { type: 'string', description: '2FA-Code, falls aktiviert' },
    },
  },
  Conflict: {
    type: 'object',
    required: ['error', 'code', 'current'],
    description: 'Antwort 409 bei veraltetem Stand (siehe `If-Match`): der aktuelle Datensatz in der Form der Einzelabfrage.',
    properties: {
      error: { type: 'string' },
      code: { type: 'string', enum: ['conflict'] },
      current: { type: 'object', additionalProperties: true },
    },
  },
  PaymentResult: {
    type: 'object',
    required: ['applied'],
    properties: {
      payment_id: { type: 'integer', description: 'Nur bei Zahlung mit `invoice_id`' },
      applied: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            payment_id: { type: 'integer' },
            invoice_id: { type: 'integer' },
            amount: { type: 'number' },
          },
        },
      },
      remaining: { type: 'number', description: 'Nur bei Zahlung ohne `invoice_id`: nicht zugeordneter Rest' },
    },
  },
  Ok: { type: 'object', required: ['ok'], properties: { ok: { type: 'boolean', enum: [true] } } },
  Timer: {
    type: 'object',
    description: 'Laufender Zeit-Timer des Benutzers (höchstens einer je Firma)',
    properties: {
      id: { type: 'integer' },
      project_id: { type: 'integer', nullable: true },
      project_name: { type: 'string', nullable: true },
      task_id: { type: 'integer', nullable: true },
      description: { type: 'string' },
      billable: { type: 'boolean' },
      hourly_rate: { type: 'number' },
      started_at: { type: 'string', description: 'Startzeit (Datenbank-Zeitstempel)' },
      elapsed_seconds: { type: 'integer', description: 'Vergangene Sekunden seit dem Start (vom Server berechnet)' },
    },
  },
  Attachment: {
    type: 'object',
    properties: {
      id: { type: 'integer' },
      entity: { type: 'string', description: 'Objekttyp, z. B. `expense`, `invoice`, `client`' },
      entity_id: { type: 'integer', nullable: true },
      original_name: { type: 'string' },
      mime: { type: 'string' },
      size: { type: 'integer', description: 'Bytes (Upload höchstens 15 MB)' },
      created_at: { type: 'string' },
    },
  },
  CompanySummary: {
    type: 'object',
    properties: {
      id: { type: 'integer' },
      name: { type: 'string' },
      currency: { type: 'string' },
      role: ref('Role'),
    },
  },
  Dashboard: {
    type: 'object',
    description: 'Kennzahlen in Firmenwährung. Ohne Leserecht auf ein Modul steht der Wert auf `null` bzw. die Liste ist leer, das Modul steht in `hidden`.',
    properties: {
      currency: { type: 'string' },
      kpis: {
        type: 'object',
        properties: {
          totalRevenue: { type: 'number', nullable: true },
          openBalance: { type: 'number', nullable: true },
          overdue: { type: 'number', nullable: true },
          draftTotal: { type: 'number', nullable: true },
          expensesYear: { type: 'number', nullable: true },
          expensesMonth: { type: 'number', nullable: true },
          revenueMonth: { type: 'number', nullable: true },
          clientCount: { type: 'integer', nullable: true },
        },
      },
      statusCounts: {
        type: 'array',
        items: { type: 'object', properties: { status: { type: 'string' }, count: { type: 'integer' }, total: { type: 'number' } } },
      },
      revenueByMonth: {
        type: 'array',
        description: 'Die letzten 12 Monate, beginnend spätestens im Januar des laufenden Jahres',
        items: { type: 'object', properties: { month: { type: 'string', example: '2026-10' }, revenue: { type: 'number' }, expenses: { type: 'number' } } },
      },
      recentInvoices: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'integer' },
            number: { type: 'string' },
            invoice_date: { type: 'string', format: 'date' },
            due_date: { type: 'string', format: 'date', nullable: true },
            status: { type: 'string' },
            effective_status: { type: 'string', description: 'Aus Zahlungen und Fälligkeit abgeleitet (z. B. `overdue`, `partial`)' },
            total: { type: 'number' },
            balance: { type: 'number' },
            amount_paid: { type: 'number' },
            currency: { type: 'string' },
            client_name: { type: 'string' },
          },
        },
      },
      topClients: { type: 'array', items: { type: 'object', properties: { id: { type: 'integer' }, name: { type: 'string' }, total: { type: 'number' } } } },
      recentPayments: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'integer' },
            number: { type: 'string' },
            payment_date: { type: 'string', format: 'date' },
            amount: { type: 'number' },
            method: { type: 'string' },
            client_name: { type: 'string' },
          },
        },
      },
      hidden: { type: 'array', items: { type: 'string', enum: ['invoices', 'expenses', 'clients', 'payments', 'reports'] } },
    },
  },
  BulkResult: {
    type: 'object',
    properties: {
      action: { type: 'string' },
      requested: { type: 'integer' },
      succeeded: { type: 'integer' },
      failed: { type: 'integer' },
      items: {
        type: 'array',
        description: 'Ergebnis je Beleg; bei Fehlern steht die Meldung in `error`',
        items: {
          type: 'object',
          properties: { id: { type: 'integer' }, number: { type: 'string', nullable: true }, ok: { type: 'boolean' }, error: { type: 'string' } },
        },
      },
    },
  },
  AppLoginRequest: {
    type: 'object',
    required: ['email', 'password'],
    properties: {
      email: { type: 'string', format: 'email' },
      password: { type: 'string', format: 'password' },
      totp: { type: 'string', description: '2FA-Code, falls aktiviert (Antwort 401 mit `totp_required: true`, wenn er fehlt)' },
      device_name: { type: 'string', maxLength: 100, description: 'Gerätename für die Geräteliste, z. B. „Pixel 8“' },
    },
  },
  AppTokens: {
    type: 'object',
    required: ['access_token', 'refresh_token', 'token_type', 'expires_in'],
    properties: {
      access_token: { type: 'string', description: 'JWT für `Authorization: Bearer …`, 15 Minuten gültig' },
      refresh_token: { type: 'string', description: 'Einmal-Token (`blr_…`) für `POST /api/auth/app/refresh`; wird bei jeder Erneuerung ersetzt' },
      token_type: { type: 'string', enum: ['Bearer'] },
      expires_in: { type: 'integer', description: 'Gültigkeit des Zugriffs-Tokens in Sekunden' },
    },
  },
  AppSession: {
    type: 'object',
    properties: {
      id: { type: 'integer' },
      device_name: { type: 'string' },
      created_at: { type: 'string', format: 'date-time' },
      last_used_at: { type: 'string', format: 'date-time' },
      expires_at: { type: 'string', format: 'date-time' },
      current: { type: 'boolean', description: 'Sitzung der aktuellen Anfrage' },
    },
  },
};

/* ------------------------------------------------------------------ *
 * Paths
 * ------------------------------------------------------------------ */
const paths = {};

/* --- Betrieb (öffentlich) --- */
paths['/api/health'] = {
  get: { tags: ['Betrieb'], summary: 'Liveness-Check', security: [], responses: { 200: out('OK') } },
};
paths['/api/ready'] = {
  get: { tags: ['Betrieb'], summary: 'Readiness-Check (inkl. DB)', security: [], responses: { 200: out('Bereit'), 503: ERR('Nicht bereit oder Wartungsmodus') } },
};
paths['/api/metrics'] = {
  get: {
    tags: ['Betrieb'],
    summary: 'Prometheus-Metriken (Textformat 0.0.4)',
    description: 'Authentifizierung per `Authorization: Bearer <BELEGBAUM_METRICS_TOKEN>`. Ohne gesetztes Token ist der Endpunkt deaktiviert (404). Bleibt im Wartungsmodus erreichbar.',
    security: [],
    responses: { 200: { description: 'Metriken', content: { 'text/plain': { schema: { type: 'string' } } } }, 401: ERR('Token fehlt/falsch'), 404: ERR('Deaktiviert') },
  },
};

/* --- Auth --- */
paths['/api/auth/register'] = {
  post: {
    tags: ['Auth'],
    summary: 'Konto + Firma registrieren',
    description:
      'Abschaltbar mit `BELEGBAUM_REGISTRATION=closed` (dann 403). Die E-Mail-Adresse wird kleingeschrieben gespeichert; ' +
      'das Feld `token` in der Antwort ist veraltet – für Integrationen API-Tokens verwenden. Mit Mail-Bestätigung ' +
      '(`BELEGBAUM_SMTP_HOST` oder `BELEGBAUM_REGISTRATION_VERIFY=1`) antwortet der Endpunkt für neue und bekannte Adressen ' +
      'gleich mit `{ verify_required: true }` und setzt keine Sitzung; angemeldet wird erst über `POST /api/auth/verify`.',
    security: [],
    requestBody: jsonBody(
      {
        type: 'object',
        required: ['email', 'password'],
        properties: {
          email: { type: 'string', format: 'email' },
          password: { type: 'string', format: 'password', minLength: 8 },
          name: { type: 'string' },
        },
      },
      true
    ),
    responses: {
      200: out('Registriert (ohne Mail-Bestätigung) bzw. `verify_required`', {
        type: 'object',
        properties: {
          user: { type: 'object', properties: { id: { type: 'integer' }, email: { type: 'string' }, name: { type: 'string' } } },
          token: { type: 'string', deprecated: true },
          verify_required: { type: 'boolean' },
          message: { type: 'string' },
        },
      }),
      400: ERR('Ungültige Eingabe'),
      403: ERR('Registrierung deaktiviert'),
    },
  },
};
paths['/api/auth/verify'] = {
  post: {
    tags: ['Auth'],
    summary: 'E-Mail-Adresse bestätigen (Link aus der Registrierungsmail und Passwort der Registrierung) und anmelden',
    description:
      'Bestätigt wird nur mit dem Link **und** dem Passwort der letzten Registrierung dieser Adresse; eine erneute ' +
      'Registrierung einer noch unbestätigten Adresse ersetzt die Zugangsdaten und entwertet ältere Links. ' +
      'Falsches Passwort: 400 mit `password_required: true`, der Link bleibt gültig.',
    security: [],
    requestBody: jsonBody({ type: 'object', required: ['token', 'password'], properties: { token: { type: 'string' }, password: { type: 'string' } } }, true),
    responses: { 200: out('Bestätigt und angemeldet', { type: 'object', properties: { user: { type: 'object' } } }), 400: ERR('Link ungültig oder abgelaufen, oder Passwort fehlt/passt nicht'), 429: ERR('Zu viele Versuche') },
  },
};
paths['/api/auth/password/forgot'] = {
  post: {
    tags: ['Auth'],
    summary: 'Passwort vergessen: Link zum Zurücksetzen per Systemmail anfordern',
    description:
      'Nur mit Mailserver der Instanz (`BELEGBAUM_SMTP_HOST`), sonst 404 mit `password_reset: false`; ob der Endpunkt ' +
      'aktiv ist, steht in `GET /api/instance` (`password_reset`). Läuft auch mit `BELEGBAUM_OFFLINE=1` (Systemmail). ' +
      'Antwortet für bekannte und unbekannte Adressen gleich mit `{ ok: true }` (keine Konto-Enumeration); der Link ' +
      '`#/password-reset/<token>` gilt 60 Minuten und einmal, ein neuer entwertet ältere. Je Adresse höchstens 3 Mails ' +
      'je Stunde (darüber gleiche Antwort ohne Mail), je IP 20 Anforderungen je Stunde.',
    security: [],
    requestBody: jsonBody({ type: 'object', required: ['email'], properties: { email: { type: 'string', format: 'email' } } }, true),
    responses: {
      200: out('Angenommen (immer gleich)', ref('Ok')),
      400: ERR('Ungültige E-Mail-Adresse'),
      404: ERR('Nicht eingerichtet (kein Mailserver der Instanz)'),
      429: ERR('Zu viele Anforderungen'),
    },
  },
};
paths['/api/auth/password/reset'] = {
  post: {
    tags: ['Auth'],
    summary: 'Neues Passwort mit dem Link aus „Passwort vergessen“ setzen',
    description:
      'Gleiche Passwortregeln wie bei der Registrierung. Danach ist der Link verbraucht, offene Reset-Links des Kontos ' +
      'verfallen, alle Sitzungen (Browser und App) enden, das Konto bekommt einen Hinweis per Mail. Es wird nicht ' +
      'angemeldet; eine aktive Zwei-Faktor-Anmeldung bleibt bestehen und wird beim nächsten Login verlangt.',
    security: [],
    requestBody: jsonBody(
      { type: 'object', required: ['token', 'password'], properties: { token: { type: 'string', description: 'Token aus #/password-reset/<token>' }, password: { type: 'string', format: 'password', minLength: 8 } } },
      true
    ),
    responses: {
      200: out('Passwort gesetzt', ref('Ok')),
      400: ERR('Link ungültig, abgelaufen oder benutzt; Passwort zu kurz oder zu schwach'),
      404: ERR('Nicht eingerichtet (kein Mailserver der Instanz)'),
      429: ERR('Zu viele Fehlversuche'),
    },
  },
};
paths['/api/auth/login'] = {
  post: {
    tags: ['Auth'],
    summary: 'Anmelden (JWT im HttpOnly-Cookie + Token)',
    description:
      'Bei aktiver 2FA ist `totp` nötig; jeder Code gilt nur einmal. Das Feld `token` in der Antwort ist veraltet – ' +
      'für Integrationen API-Tokens verwenden.',
    security: [],
    requestBody: jsonBody(ref('LoginRequest'), true),
    responses: {
      200: out('Angemeldet', {
        type: 'object',
        properties: {
          user: { type: 'object', properties: { id: { type: 'integer' }, email: { type: 'string' }, name: { type: 'string' }, totp_enabled: { type: 'boolean' } } },
          token: { type: 'string', deprecated: true, description: 'Veraltet – die Sitzung steckt im Cookie. Apps nutzen `POST /api/auth/app/login`.' },
        },
      }),
      401: ERR('Falsche Zugangsdaten oder 2FA-Code nötig (`totp_required`)'),
    },
  },
};
paths['/api/auth/app/login'] = {
  post: {
    tags: ['Auth'],
    summary: 'Anmelden für die Mobile App (Zugriffs-Token + Refresh-Token, kein Cookie)',
    description:
      'Gleiche Prüfung wie `POST /api/auth/login` (Login-Sperre, 2FA mit Einmal-Codes, Mail-Bestätigung). Das Zugriffs-Token ' +
      'gilt 15 Minuten; erneuert wird über `POST /api/auth/app/refresh`. Die Firma wählt die App je Anfrage mit `X-Company-Id`.',
    security: [],
    requestBody: jsonBody(ref('AppLoginRequest'), true),
    responses: {
      200: out('Angemeldet', { allOf: [ref('AppTokens'), { type: 'object', properties: { user: { type: 'object' } } }] }),
      401: ERR('Falsche Zugangsdaten, mit Mail-Bestätigung auch „noch nicht bestätigt“ (gleiche Antwort), oder 2FA-Code nötig (`totp_required`)'),
      429: ERR('Zu viele Fehlversuche'),
    },
  },
};
paths['/api/auth/app/refresh'] = {
  post: {
    tags: ['Auth'],
    summary: 'Zugriffs-Token erneuern (Refresh-Token wird ersetzt)',
    description:
      'Jedes Refresh-Token gilt genau einmal. Wird ein bereits ersetztes Token erneut vorgelegt, sperrt der Server die ganze ' +
      'Sitzung (abgegriffenes Token). Die App muss Erneuerungen daher nacheinander ausführen. Sitzungen laufen nach 30 Tagen ' +
      'ohne Nutzung bzw. 180 Tagen nach der Anmeldung ab und enden bei Passwort-/E-Mail-Wechsel, 2FA-Änderung und „überall abmelden“.',
    security: [],
    requestBody: jsonBody({ type: 'object', required: ['refresh_token'], properties: { refresh_token: { type: 'string' } } }, true),
    responses: { 200: out('Neues Token-Paar', ref('AppTokens')), 401: ERR('Sitzung abgelaufen oder gesperrt') },
  },
};
paths['/api/auth/app/logout'] = {
  post: {
    tags: ['Auth'],
    summary: 'App-Sitzung beenden (mit dem Refresh-Token)',
    security: [],
    requestBody: jsonBody({ type: 'object', required: ['refresh_token'], properties: { refresh_token: { type: 'string' } } }, true),
    responses: { 200: out('Abgemeldet', ref('Ok')) },
  },
};
paths['/api/auth/app/sessions'] = {
  get: {
    tags: ['Auth'],
    summary: 'Angemeldete Geräte (App-Sitzungen) des Benutzers',
    description: 'Nur mit echter Sitzung, nicht per API-Token.',
    responses: {
      200: out('Geräte', { type: 'object', properties: { data: { type: 'array', items: ref('AppSession') } } }),
      401: ERR('Nicht angemeldet'),
      403: ERR('Per API-Token nicht erlaubt'),
    },
  },
};
paths['/api/auth/app/sessions/{id}'] = {
  delete: {
    tags: ['Auth'],
    summary: 'Gerät abmelden (App-Sitzung beenden)',
    parameters: [p('id')],
    responses: { 200: out('Beendet', ref('Ok')), 403: ERR('Per API-Token nicht erlaubt'), 404: ERR('Sitzung nicht gefunden') },
  },
};
paths['/api/auth/logout'] = {
  post: { tags: ['Auth'], summary: 'Abmelden (mit einem App-Zugriffs-Token endet auch die App-Sitzung)', responses: { 200: out('Abgemeldet', ref('Ok')) } },
};
paths['/api/auth/logout-all'] = {
  post: {
    tags: ['Auth'],
    summary: 'Überall abmelden (alle Sitzungen des Benutzers beenden, auch die aktuelle)',
    description: 'Nur mit echter Sitzung, nicht per API-Token.',
    responses: { 200: out('Abgemeldet', ref('Ok')), 401: ERR('Nicht angemeldet'), 403: ERR('Per API-Token nicht erlaubt') },
  },
};
paths['/api/auth/me'] = {
  get: {
    tags: ['Auth'],
    summary: 'Aktueller Benutzer + Firma, Rolle und effektive Modulrechte',
    description: 'Mit `optional=1` antwortet die Route ohne gültige Anmeldung mit `200 { user: null }` statt 401.',
    parameters: [{ name: 'optional', in: 'query', required: false, schema: { type: 'string', enum: ['1'] }, description: 'Ohne Anmeldung `{ user: null }` statt 401' }],
    responses: {
      200: out('Angemeldet (oder `{ user: null }` mit `optional=1`)', {
        type: 'object',
        properties: {
          user: { type: 'object', nullable: true, description: 'Enthält u. a. `locale` (Oberflächensprache des Benutzers); `null` mit `optional=1` ohne Anmeldung' },
          company: ref('Company'),
          locale: { type: 'string', enum: ['de', 'en'], description: 'Oberflächensprache des Benutzers (Standard `de`)' },
          role: ref('Role'),
          permissions: ref('ModulePermissions'),
        },
      }),
      401: ERR('Nicht angemeldet'),
    },
  },
};

/* --- Abgleich für die Mobile App (ADR-0011) --- */
paths['/api/sync/deleted'] = {
  get: {
    tags: ['Abgleich'],
    summary: 'Seit einem Zeitpunkt gelöschte Datensätze je Art (nur Arten mit Leserecht)',
    description:
      'Zum Entfernen aus dem Zwischenspeicher der App. Liegt `since` vor der Aufbewahrungszeit (`retention_days`, 90) oder vor einem Zurücksetzen des Bestands (Backup-Restore) oder gibt es mehr als ' +
      '10 000 Vermerke, ist `full_resync_required` gesetzt und `data` leer: Die App lädt dann alles neu. `server_time` ist der Stand für den nächsten Abgleich.',
    parameters: [q('since', 'Zeitpunkt (ISO 8601), ab dem Löschungen geliefert werden', { type: 'string', format: 'date-time' })],
    responses: {
      200: out('Gelöschte IDs', {
        type: 'object',
        required: ['data', 'full_resync_required', 'server_time'],
        properties: {
          data: {
            type: 'object',
            description: 'IDs je Art: clients, invoices, quotes, expenses, time, tasks, projects, products',
            additionalProperties: { type: 'array', items: { type: 'integer' } },
          },
          full_resync_required: { type: 'boolean' },
          server_time: { type: 'string' },
          retention_days: { type: 'integer' },
          safety_seconds: { type: 'integer', description: 'Empfohlener Abstand, mit dem die App vor `server_time` nachfragt' },
        },
      }),
      400: ERR('`since` fehlt oder ist ungültig'),
    },
  },
};

/* --- CRUD-Helfer für die Standardressourcen --- */
function crud(base, tag, { input = 'ClientInput', model = 'Client', query = listParams, idName = 'id', paged = false, listExtra = {}, getOne = true, sync = false } = {}) {
  const baseParams = paged ? [...query, ...pageParams.filter((x) => !query.some((y) => y.name === x.name))] : query;
  const parameters = sync ? [...baseParams, updatedSinceParam] : baseParams;
  const extra = sync ? { ...listExtra, server_time: serverTimeSchema } : listExtra;
  paths[base] = {
    get: {
      tags: [tag],
      summary: `${tag} auflisten`,
      parameters,
      responses: { 200: out('Liste', paged ? page(ref(model), extra) : list(ref(model), extra)) },
    },
    post: {
      tags: [tag],
      summary: `${tag} anlegen`,
      requestBody: jsonBody(ref(input), true),
      responses: { 201: out('Erstellt', one(ref(model))), 400: ERR('Ungültige Eingabe') },
    },
  };
  paths[`${base}/{${idName}}`] = {
    // Nicht jede Ressource hat ein Einzel-GET (die Liste liefert dann alles Nötige)
    ...(getOne && {
      get: {
        tags: [tag],
        summary: `${tag} abrufen`,
        parameters: [p(idName)],
        responses: { 200: out('Gefunden', one(ref(model))), 404: ERR('Nicht gefunden') },
      },
    }),
    put: {
      tags: [tag],
      summary: `${tag} aktualisieren`,
      parameters: sync ? [p(idName), ifMatchParam] : [p(idName)],
      requestBody: jsonBody(ref(input), true),
      responses: {
        200: out('Aktualisiert', one(ref(model))),
        404: ERR('Nicht gefunden'),
        ...(sync && { 409: out('Der Datensatz wurde inzwischen geändert (nur mit If-Match / expected_updated_at)', ref('Conflict')) }),
      },
    },
    delete: {
      tags: [tag],
      summary: `${tag} löschen`,
      parameters: [p(idName)],
      responses: { 200: out('Gelöscht', ref('Ok')), 404: ERR('Nicht gefunden') },
    },
  };
}

crud('/api/clients', 'Kunden', { input: 'ClientInput', model: 'Client', paged: true, sync: true });
paths['/api/clients/{id}/portal-invite'] = {
  post: {
    tags: ['Kunden'],
    summary: 'Einladung ins Kundenportal per E-Mail senden',
    description:
      'Aktiviert den Portalzugang bei Bedarf und sendet einen 7 Tage gültigen Einmal-Link (`#/portal/invite/<token>`) zum Festlegen ' +
      'des Passworts; ältere offene Einladungen werden entwertet. `mail_status`: `sent`, `simulated` (kein SMTP – nichts versendet) oder `failed`.',
    parameters: [p('id')],
    responses: {
      200: out('Einladung erstellt (`mail_status`)', {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          portal_enabled: { type: 'boolean' },
          mail_status: { type: 'string', enum: ['sent', 'simulated', 'failed'] },
          mail_error: { type: 'string' },
          expires_in_days: { type: 'integer' },
        },
      }),
      400: ERR('Keine gültige E-Mail-Adresse'),
      404: ERR('Nicht gefunden'),
    },
  },
};
paths['/api/clients/{id}/portal-2fa-reset'] = {
  post: {
    tags: ['Kunden'],
    summary: 'Zwei-Faktor-Anmeldung eines Portal-Kunden zurücksetzen',
    description: 'Löscht das 2FA-Secret, schaltet 2FA aus und beendet alle Portal-Sitzungen des Kunden.',
    parameters: [p('id')],
    responses: { 200: out('Zurückgesetzt', { type: 'object', properties: { ok: { type: 'boolean' }, portal_totp_enabled: { type: 'boolean' } } }), 404: ERR('Nicht gefunden') },
  },
};
crud('/api/products', 'Produkte', { input: 'Product', model: 'Product', paged: true, getOne: false, sync: true });
const RecurringQuoteProps = {
  client_id: { type: 'integer' },
  frequency: { type: 'string', enum: ['daily', 'weekly', 'monthly', 'quarterly', 'yearly'] },
  interval_count: { type: 'integer' },
  start_date: { type: 'string', format: 'date' },
  end_date: { type: 'string', format: 'date', nullable: true },
  remaining_cycles: { type: 'integer', description: '0 = unbegrenzt' },
  valid_days: { type: 'integer', description: 'Gültigkeit des erzeugten Angebots in Tagen' },
  mark_sent: { type: 'boolean', description: 'Erzeugte Angebote direkt als „versendet“ markieren (kein E-Mail-Versand)' },
  status: { type: 'string', enum: ['active', 'paused', 'completed'] },
  currency: { type: 'string', description: 'Währung der erzeugten Angebote (leer = Firmenwährung); Steuermodus kommt beim Erzeugen vom Kunden' },
  items: { type: 'array', items: ref('DocumentItem') },
};
schemas.RecurringQuoteInput = { type: 'object', required: ['client_id'], properties: RecurringQuoteProps };
schemas.RecurringQuote = { type: 'object', properties: { id: { type: 'integer', readOnly: true }, next_run_date: { type: 'string', format: 'date' }, generated_count: { type: 'integer', readOnly: true }, last_error: { type: 'string', readOnly: true }, ...RecurringQuoteProps } };
crud('/api/recurring-quotes', 'Wiederkehrende Angebote', { input: 'RecurringQuoteInput', model: 'RecurringQuote', query: [] });
paths['/api/recurring-quotes/run'] = {
  post: { tags: ['Wiederkehrende Angebote'], summary: 'Fällige Vorlagen jetzt ausführen (Fehler je Vorlage in errors[])', responses: { 200: out('Ergebnis') } },
};

crud('/api/client-groups', 'Kundengruppen', { input: 'ClientGroupInput', model: 'ClientGroup', query: [], getOne: false });
delete paths['/api/client-groups/{id}'].get; // nur Liste, kein Einzelabruf
paths['/api/client-groups/{id}/prices'] = {
  get: { tags: ['Kundengruppen'], summary: 'Gruppenpreise auflisten', parameters: [p('id')], responses: { 200: out('Liste'), 404: ERR('Nicht gefunden') } },
  post: {
    tags: ['Kundengruppen'],
    summary: 'Gruppenpreis für ein Produkt setzen (Upsert)',
    parameters: [p('id')],
    requestBody: jsonBody({ type: 'object', required: ['product_id'], properties: { product_id: { type: 'integer' }, price: { type: 'number' } } }, true),
    responses: { 201: out('Gespeichert'), 400: ERR('Fremdes Produkt'), 404: ERR('Nicht gefunden') },
  },
};
paths['/api/client-groups/{id}/prices/{priceId}'] = {
  delete: { tags: ['Kundengruppen'], summary: 'Gruppenpreis entfernen', parameters: [p('id'), p('priceId')], responses: { 200: out('Gelöscht') } },
};
crud('/api/invoices', 'Rechnungen', { input: 'InvoiceInput', model: 'Invoice', query: [...listParams, q('status', 'Status')], paged: true, sync: true });
crud('/api/quotes', 'Angebote', { input: 'QuoteInput', model: 'Quote', query: [...listParams, q('status', 'Status')], paged: true, sync: true });
crud('/api/payments', 'Zahlungen', { input: 'PaymentInput', model: 'Payment', paged: true });
paths['/api/payments'].post.description =
  'Mit `invoice_id` wird die Zahlung genau dieser Rechnung zugeordnet; ohne `invoice_id` verteilt der Server den Betrag auf die ' +
  'ältesten offenen Rechnungen des Kunden (`remaining` = nicht zugeordneter Rest). Die Antwort beschreibt die Verteilung, ' +
  'die angelegten Zahlungen liefert `GET /api/payments`.';
paths['/api/payments'].post.responses[201] = out('Zahlung(en) erfasst', one(ref('PaymentResult')));

/* --- Zahlungsanbieter je Firma --- */
const gatewayId = { name: 'gateway', in: 'path', required: true, description: 'Anbieter-Kennung (stripe, paypal, bank_transfer)', schema: { type: 'string' } };
paths['/api/gateways'] = {
  get: {
    tags: ['Zahlungsanbieter'],
    summary: 'Verfügbare Zahlungsanbieter mit Konfiguration (Secrets nur als Hinweis)',
    responses: { 200: out('Liste der Anbieter'), 401: ERR('Nicht angemeldet') },
  },
};
paths['/api/gateways/{gateway}'] = {
  put: {
    tags: ['Zahlungsanbieter'],
    summary: 'Konfiguration eines Anbieters speichern',
    description:
      'Leere Secret-Felder lassen gespeicherte Werte unverändert. Zugangsdaten werden verschlüsselt gespeichert (AES-256-GCM) und nie zurückgegeben. Beim ersten Speichern wandern alte Stripe-Spalten in die neue Ablage.',
    parameters: [gatewayId],
    requestBody: jsonBody(
      {
        type: 'object',
        properties: {
          enabled: { type: 'boolean' },
          test_mode: { type: 'boolean' },
          config: { type: 'object', additionalProperties: true, description: 'Zugangsdaten je Anbieter' },
          methods: { type: 'array', items: { type: 'string' } },
          min_amount: { type: 'number', nullable: true },
          max_amount: { type: 'number', nullable: true },
          sort_order: { type: 'integer' },
        },
      },
      true
    ),
    responses: { 200: out('Gespeicherte Konfiguration'), 400: ERR('Ungültige Eingabe'), 404: ERR('Unbekannter Anbieter') },
  },
};
paths['/api/gateways/{gateway}/test'] = {
  post: {
    tags: ['Zahlungsanbieter'],
    summary: 'Zugangsdaten beim Anbieter prüfen',
    parameters: [gatewayId],
    responses: { 200: out('Testergebnis'), 400: ERR('Konfiguration nicht lesbar/prüfbar'), 404: ERR('Unbekannter Anbieter') },
  },
};

paths['/api/gateways/{gateway}/rotate-webhook-key'] = {
  post: {
    tags: ['Zahlungsanbieter'],
    summary: 'Geheimen Schlüssel der Webhook-URL erneuern (alte URL sofort ungültig; nicht per API-Token)',
    parameters: [gatewayId],
    responses: { 200: out('Neue Konfiguration inkl. webhook_url'), 403: ERR('API-Token'), 404: ERR('Anbieter nicht eingerichtet') },
  },
};

/* --- Öffentliche Zahlungsabläufe --- */
paths['/api/pay/return/{token}'] = {
  get: {
    tags: ['Zahlungsanbieter'],
    summary: 'Rückkehr vom Zahlungsanbieter: Status abfragen und übernehmen',
    description: 'Leitet danach ins Kundenportal weiter (`#/portal?pay=<status>`). Der Status wird beim Anbieter abgefragt, nie der URL vertraut.',
    security: [],
    parameters: [{ name: 'token', in: 'path', required: true, description: 'Token des Zahlungsvorgangs', schema: { type: 'string' } }],
    responses: { 303: out('Weiterleitung ins Kundenportal'), 404: ERR('Vorgang nicht gefunden') },
  },
};
paths['/api/pay/cancel/{token}'] = {
  get: {
    tags: ['Zahlungsanbieter'],
    summary: 'Abbruch beim Zahlungsanbieter: offenen Vorgang beenden',
    security: [],
    parameters: [{ name: 'token', in: 'path', required: true, description: 'Token des Zahlungsvorgangs', schema: { type: 'string' } }],
    responses: { 303: out('Weiterleitung ins Kundenportal'), 404: ERR('Vorgang nicht gefunden') },
  },
};
paths['/api/pay/webhook/{id}/{key}'] = {
  post: {
    tags: ['Zahlungsanbieter'],
    summary: 'Webhook des Zahlungsanbieters (Signatur wird geprüft)',
    description: 'Doppelte Zustellungen sind idempotent: eine Anbieter-Transaktion wird höchstens einmal gebucht.',
    security: [],
    parameters: [
      { name: 'id', in: 'path', required: true, description: 'ID des Anbieter-Datensatzes', schema: { type: 'integer' } },
      { name: 'key', in: 'path', required: true, description: 'Geheimer Webhook-Schlüssel', schema: { type: 'string' } },
    ],
    responses: { 200: out('Verarbeitet'), 400: ERR('Ungültige Signatur'), 404: ERR('Unbekannter Webhook'), 503: ERR('Konfiguration nicht lesbar') },
  },
};
crud('/api/expenses', 'Ausgaben', {
  input: 'ExpenseInput',
  model: 'Expense',
  query: [...listParams, q('category', 'Kategorie'), q('billable', 'Abrechenbar (true/false)')],
  paged: true,
  getOne: false,
  sync: true,
  // Abweichung: `total` ist hier die Summe der Treffer, die Anzahl steht in `count`
  listExtra: {
    total: { type: 'number', description: 'Summe der Beträge aller Treffer (nicht die Anzahl)' },
    count: { type: 'integer', description: 'Anzahl aller Treffer' },
  },
});
paths['/api/expenses/einvoice'] = {
  post: {
    tags: ['Ausgaben'],
    summary: 'Empfangene E-Rechnung einlesen und als Ausgabe erfassen (XRechnung UBL/CII, ZUGFeRD/Factur-X-PDF)',
    description:
      'Mit `dry_run=1` nur Vorschau: eingelesene Daten, Hinweise der Plausibilitätsprüfung, zugeordneter Lieferant (USt-IdNr., IBAN oder Name) ' +
      'und eine eventuelle Dublette (gleiche Rechnungsnummer vom selben Lieferanten). Beim Erfassen wird ein unbekannter Lieferant angelegt, ' +
      'die Ausgabe gebucht (Gutschriften negativ) und das Original unverändert im GoBD-Archiv abgelegt (Belegart `expense`). ' +
      'Periodensperre (423) gilt für das Rechnungsdatum.',
    parameters: [q('dry_run', '`1`: nur einlesen und prüfen, nichts speichern', { type: 'string', enum: ['1'] })],
    requestBody: {
      content: {
        'multipart/form-data': {
          schema: {
            type: 'object',
            required: ['file'],
            properties: {
              file: { type: 'string', format: 'binary', description: 'XML (UBL Invoice/CreditNote, CII) oder PDF mit eingebettetem XML' },
              category: { type: 'string', description: 'Kategorie der Ausgabe (siehe `/api/expenses/meta`)' },
              notes: { type: 'string', description: 'Notiz; leer = automatisch aus Rechnungsnummer, Fälligkeit und Positionen' },
            },
          },
        },
      },
    },
    responses: {
      200: out('Vorschau (dry_run)', { type: 'object', properties: { invoice: { type: 'object' }, expense: { type: 'object' }, vendor: { type: 'object' }, duplicate: { type: 'object', nullable: true } } }),
      201: out('Erfasst', { type: 'object', properties: { expense: ref('Expense'), vendor: { type: 'object' }, warnings: { type: 'array', items: { type: 'string' } } } }),
      400: ERR('Keine Datei, kein E-Rechnungsformat oder Pflichtfelder fehlen'),
      409: ERR('Bereits als Ausgabe erfasst'),
      423: ERR('Periode gesperrt'),
    },
  },
};
paths['/api/expenses/{id}/einvoice'] = {
  get: {
    tags: ['Ausgaben'],
    summary: 'Original der erfassten E-Rechnung (unverändert aus dem GoBD-Archiv, XML oder PDF)',
    parameters: [p('id')],
    responses: {
      200: { description: 'Originaldatei', content: { 'application/xml': { schema: { type: 'string' } }, 'application/pdf': { schema: { type: 'string', format: 'binary' } } } },
      404: ERR('Keine E-Rechnung zu dieser Ausgabe'),
    },
  },
};
paths['/api/einvoice-inbox'] = {
  get: {
    tags: ['Ausgaben'],
    summary: 'E-Rechnungs-Postfach: Konfiguration und Status (ohne Passwort)',
    responses: { 200: out('Konfiguration'), 401: ERR('Nicht angemeldet') },
  },
  put: {
    tags: ['Ausgaben'],
    summary: 'E-Rechnungs-Postfach einrichten/ändern',
    description:
      'Ein IMAP-Postfach je Firma, aus dem der Scheduler regelmäßig neue Mails mit XRechnung-XML- oder ZUGFeRD-PDF-Anhang abruft und wie beim ' +
      'Upload als Ausgabe erfasst (`src/expenseEinvoice.js`). Leeres Passwort lässt das gespeicherte unverändert; verschlüsselt über `src/secretBox.js`. ' +
      'Mails ohne tauglichen Anhang werden übersprungen, Mails MIT Anhang, die sich nicht einlesen/buchen lassen, stehen in `recent_failures`.',
    requestBody: jsonBody(
      {
        type: 'object',
        properties: {
          enabled: { type: 'boolean' },
          host: { type: 'string' },
          port: { type: 'integer', minimum: 1, maximum: 65535 },
          secure: { type: 'boolean', description: 'TLS beim Verbinden (Port 993); aus = STARTTLS (Port 143), falls vom Server angeboten' },
          username: { type: 'string' },
          password: { type: 'string', description: 'Leer = gespeichertes Passwort unverändert' },
          folder: { type: 'string', description: 'Standard INBOX' },
        },
      },
      true
    ),
    responses: { 200: out('Gespeicherte Konfiguration'), 400: ERR('Ungültige Eingabe bzw. zum Aktivieren fehlen Zugangsdaten') },
  },
};
paths['/api/einvoice-inbox/test'] = {
  post: {
    tags: ['Ausgaben'],
    summary: 'Verbindung zum Postfach prüfen (ohne Mails abzurufen)',
    responses: { 200: out('Testergebnis ({ ok, error? })'), 400: ERR('Postfach nicht vollständig konfiguriert') },
  },
};
paths['/api/einvoice-inbox/run'] = {
  post: {
    tags: ['Ausgaben'],
    summary: 'Postfach jetzt abrufen (sonst nur über den Scheduler)',
    responses: {
      200: out('Ergebnis ({ imported, duplicates, skipped, failed, config })'),
      400: ERR('Postfach nicht aktiviert'),
      502: ERR('Verbindung zum Postfach fehlgeschlagen'),
    },
  },
};
crud('/api/projects', 'Projekte', { input: 'ProjectInput', model: 'Project', sync: true });
crud('/api/vendors', 'Lieferanten', { input: 'VendorInput', model: 'Vendor', getOne: false });

/* --- Rechnungs-Aktionen --- */
paths['/api/invoices/bulk'] = {
  post: {
    tags: ['Rechnungen'],
    summary: 'Sammelaktion: Status setzen, als bezahlt markieren, per E-Mail senden oder löschen',
    description:
      '`mark_paid` erfasst je Rechnung eine Zahlung über den offenen Betrag (nicht für Entwürfe, stornierte Rechnungen und Gutschriften).',
    requestBody: jsonBody(
      {
        type: 'object',
        required: ['action', 'ids'],
        properties: {
          action: { type: 'string', enum: ['status', 'mark_paid', 'email', 'delete'] },
          status: { type: 'string', enum: ['draft', 'sent', 'viewed', 'cancelled', 'overdue'] },
          payment_date: { type: 'string', format: 'date', description: 'nur mark_paid, Standard: heute' },
          method: { type: 'string', description: 'nur mark_paid, Standard: bank_transfer (siehe GET /api/payments/meta)' },
          ids: { type: 'array', items: { type: 'integer' } },
        },
      },
      true
    ),
    responses: { 200: out('Ergebnis der Sammelaktion', one(ref('BulkResult'))), 400: ERR('Ungültige Eingabe'), 423: ERR('Zahlungsdatum im gesperrten Zeitraum') },
  },
};
paths['/api/invoices/{id}/status'] = {
  post: {
    tags: ['Rechnungen'],
    summary: 'Status setzen',
    parameters: [p('id')],
    requestBody: jsonBody({ type: 'object', properties: { status: { type: 'string' } } }, true),
    responses: { 200: out('Status gesetzt', one(ref('Invoice'))), 400: ERR('Ungültiger Status'), 423: ERR('Zeitraum gesperrt') },
  },
};
paths['/api/invoices/{id}/email'] = {
  post: {
    tags: ['Rechnungen'],
    summary: 'Per E-Mail versenden (SMTP)',
    parameters: [p('id')],
    requestBody: jsonBody({ type: 'object', properties: { to: { type: 'string' }, subject: { type: 'string' }, body: { type: 'string' }, attach_pdf: { type: 'boolean' } } }),
    responses: {
      200: out('Versandstatus', {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          status: { type: 'string', description: '`sent` oder `simulated` (kein SMTP konfiguriert)' },
          error: { type: 'string', nullable: true },
          message: { type: 'string' },
        },
      }),
      400: ERR('Keine E-Mail-Adresse'),
    },
  },
};
paths['/api/invoices/{id}/pdf'] = {
  get: {
    tags: ['Rechnungen'],
    summary: 'PDF herunterladen (mit Logo & Markenfarbe)',
    description:
      'Ist bei der Firma `zugferd` eingeschaltet, kommt ein PDF/A-3b mit eingebetteter E-Rechnung (Factur-X/ZUGFeRD, Profil EN 16931) – ' +
      'sofern die Pflichtangaben vollständig sind (`…/xrechnung/check?format=zugferd`), sonst das normale PDF. Proforma-Rechnungen bleiben normale PDFs.',
    parameters: [p('id')],
    responses: { 200: { description: 'PDF', content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } } } },
  },
};
paths['/api/invoices/{id}/xrechnung'] = {
  get: {
    tags: ['Rechnungen'],
    summary: 'XRechnung 3.0 (UBL 2.1, EN16931); Gutschriften als UBL-CreditNote (381)',
    description:
      'Vorher `…/xrechnung/check` aufrufen: Ohne Pflichtangaben (z. B. E-Mail des Kunden) ist das XML ungültig. ' +
      'Es wird trotzdem mit 200 ausgeliefert; die Kopfzeile `X-Einvoice-Valid` sagt, ob die Pflichtangaben vollständig sind.',
    parameters: [p('id')],
    responses: {
      200: {
        description: 'XML',
        headers: {
          'X-Einvoice-Valid': {
            description: '`true`, wenn die Pflichtprüfung (wie `…/xrechnung/check`) keinen Fehler meldet, sonst `false`',
            schema: { type: 'string', enum: ['true', 'false'] },
          },
        },
        content: { 'application/xml': { schema: { type: 'string' } } },
      },
      404: ERR('Rechnung nicht gefunden'),
    },
  },
};
paths['/api/invoices/{id}/xrechnung/check'] = {
  get: {
    tags: ['Rechnungen'],
    summary: 'Pflichtangaben für eine gültige XRechnung bzw. ein ZUGFeRD-PDF prüfen',
    parameters: [p('id'), q('format', '`zugferd`: Angaben für ZUGFeRD/Factur-X (Profil EN 16931) prüfen – ohne die nur in der XRechnung geforderten Kontaktangaben, elektronischen Adressen und Leitweg-ID', { type: 'string', enum: ['xrechnung', 'zugferd'] })],
    responses: {
      200: out(
        'Ergebnis; `valid=false`, sobald ein Eintrag mit level=error vorliegt',
        {
          type: 'object',
          properties: {
            valid: { type: 'boolean' },
            issues: {
              type: 'array',
              items: {
                type: 'object',
                properties: { level: { type: 'string', enum: ['error', 'warning'] }, field: { type: 'string', example: 'client.email' }, message: { type: 'string' } },
              },
            },
          },
        }
      ),
      404: ERR('Rechnung nicht gefunden'),
    },
  },
};
paths['/api/invoices/{id}/apply-deposits'] = {
  post: {
    tags: ['Rechnungen'],
    summary: 'Anzahlungsrechnungen in einer Entwurfs-Schlussrechnung anrechnen',
    description:
      'Hängt je Anzahlung und Steuersatz eine Abzugszeile an (Menge −1, positiver Einzelpreis, EN16931 BR-27) und setzt ' +
      '`deposit_applied_to`. Nur versendete, nicht stornierte und noch nicht angerechnete Anzahlungen desselben Kunden.',
    parameters: [p('id')],
    requestBody: jsonBody(
      { type: 'object', required: ['deposit_ids'], properties: { deposit_ids: { type: 'array', items: { type: 'integer' } } } },
      true
    ),
    responses: {
      200: out('Schlussrechnung mit Abzugszeilen', ref('Invoice')),
      400: ERR('Ungültige Auswahl, Entwurf/storniert/bereits angerechnet oder Rechnung kein Entwurf'),
      404: ERR('Rechnung nicht gefunden'),
      423: ERR('Periode gesperrt'),
    },
  },
};
paths['/api/invoices/{id}/credit'] = {
  post: {
    tags: ['Rechnungen'],
    summary: 'Gutschrift zu einer Rechnung erzeugen',
    parameters: [p('id')],
    responses: { 201: out('Gutschrift erstellt', ref('Invoice')) },
  },
};

/* --- Angebots-Aktionen --- */
paths['/api/quotes/bulk'] = {
  post: {
    tags: ['Angebote'],
    summary: 'Sammelaktion: Status setzen, in Rechnungen umwandeln oder löschen',
    requestBody: jsonBody(
      {
        type: 'object',
        required: ['action', 'ids'],
        properties: {
          action: { type: 'string', enum: ['status', 'convert', 'delete'] },
          status: { type: 'string', enum: ['draft', 'sent', 'approved', 'expired'] },
          ids: { type: 'array', items: { type: 'integer' } },
        },
      },
      true
    ),
    responses: { 200: out('Ergebnis der Sammelaktion', one(ref('BulkResult'))), 400: ERR('Ungültige Eingabe') },
  },
};
paths['/api/quotes/{id}/status'] = {
  post: {
    tags: ['Angebote'],
    summary: 'Status setzen',
    parameters: [p('id')],
    requestBody: jsonBody({ type: 'object', properties: { status: { type: 'string' } } }, true),
    responses: { 200: out('Status gesetzt', one(ref('Quote'))) },
  },
};
paths['/api/quotes/{id}/accept-onsite'] = {
  post: {
    tags: ['Angebote'],
    summary: 'Unterschrift vor Ort: Angebot annehmen',
    description:
      'Der Kunde unterschreibt auf dem Gerät eines Mitarbeiters (Mobile App). Das Angebot wird angenommen (`approved`), ' +
      'die Unterschrift gespeichert; der angemeldete Mitarbeiter steht als Erfasser in Unterschrift und Protokoll. ' +
      'Nur offene (Entwurf, versendet, angesehen), nicht abgelaufene und nicht umgewandelte Angebote, genau einmal. ' +
      '`signature_data` ist ein PNG als Data-URL (`data:image/png;base64,…`), höchstens 200 KB.',
    parameters: [p('id')],
    requestBody: jsonBody(
      {
        type: 'object',
        required: ['signer_name', 'signature_data'],
        properties: {
          signer_name: { type: 'string', maxLength: 200, description: 'Name des Unterzeichners (Kunde)' },
          signature_data: { type: 'string', description: 'Unterschrift als PNG-Data-URL (`data:image/png;base64,…`), höchstens 200 KB' },
        },
      },
      true
    ),
    responses: {
      200: out('Angebot angenommen', one(ref('Quote'))),
      400: ERR('Name/Unterschrift ungültig, Angebot bereits angenommen, abgelaufen, umgewandelt oder nicht mehr annehmbar'),
      403: ERR('Kein Schreibrecht auf Angebote'),
      404: ERR('Angebot nicht gefunden'),
      423: ERR('Periode gesperrt'),
    },
  },
};
paths['/api/quotes/{id}/convert'] = {
  post: {
    tags: ['Angebote'],
    summary: 'In Rechnung umwandeln',
    description:
      'Versendete, nicht angerechnete Anzahlungsrechnungen des Angebots werden als Abzugszeilen angerechnet. ' +
      'Antwort zusätzlich mit `deposits_applied`, `deposits_skipped` (Entwürfe) und ggf. `notice`.',
    parameters: [p('id')],
    responses: {
      200: out('Rechnung erstellt', {
        type: 'object',
        required: ['data'],
        properties: {
          data: ref('Invoice'),
          deposits_applied: { type: 'array', items: { type: 'object' } },
          deposits_skipped: { type: 'array', items: { type: 'object' } },
          notice: { type: 'string' },
        },
      }),
      400: ERR('Bereits umgewandelt'),
    },
  },
};
paths['/api/quotes/{id}/deposit'] = {
  post: {
    tags: ['Angebote'],
    summary: 'Anzahlungs-/Abschlagsrechnung zum Angebot anlegen',
    description:
      'Genau eines von `percent` (0–100) oder `amount` (netto). Die Summe aller nicht stornierten Anzahlungen darf den ' +
      'Nettobetrag des Angebots nicht übersteigen. Bei mehreren Steuersätzen entsteht je Satz eine anteilige Position. ' +
      'Das Angebot bleibt unverändert.',
    parameters: [p('id')],
    requestBody: jsonBody(
      {
        type: 'object',
        properties: {
          percent: { type: 'number', example: 30 },
          amount: { type: 'number', description: 'Nettobetrag', example: 500 },
          notes: { type: 'string' },
        },
      },
      true
    ),
    responses: {
      201: out('Anzahlungsrechnung (Entwurf) erstellt', ref('Invoice')),
      400: ERR('Ungültiger Wert oder Obergrenze überschritten'),
      404: ERR('Angebot nicht gefunden'),
      423: ERR('Periode gesperrt'),
    },
  },
};
paths['/api/quotes/{id}/pdf'] = {
  get: {
    tags: ['Angebote'],
    summary: 'PDF herunterladen',
    parameters: [p('id')],
    responses: { 200: { description: 'PDF', content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } } } },
  },
};

/* --- Kundenportal --- */
paths['/api/portal/login'] = {
  post: {
    tags: ['Kundenportal'],
    summary: 'Kunde am Portal anmelden',
    description:
      'Ist die E-Mail bei mehreren Firmen mit demselben Passwort hinterlegt, antwortet der Endpunkt ohne Anmeldung mit `choose` ' +
      '(Liste aus `client_id`, `client_name`, `company_name`); der Kunde meldet sich dann mit `client_id` erneut an. ' +
      'Bei aktiver Zwei-Faktor-Anmeldung folgt `{ totp_required: true }` (ohne Cookie); dann erneut mit `code`. ' +
      'Unbekannte E-Mail, inaktiver Zugang und falsches Passwort liefern dieselbe Meldung.',
    security: [],
    requestBody: jsonBody(
      {
        type: 'object',
        required: ['email', 'password'],
        properties: {
          email: { type: 'string' },
          password: { type: 'string' },
          client_id: { type: 'integer', description: 'Auswahl aus `choose` bei mehreren Firmen' },
          code: { type: 'string', description: 'TOTP-Code bei aktiver Zwei-Faktor-Anmeldung' },
        },
      },
      true
    ),
    responses: { 200: out('Angemeldet (`client`), Firmenauswahl (`choose`) oder Code nötig (`totp_required`)'), 401: ERR('Falsche Zugangsdaten oder Code') },
  },
};
paths['/api/portal/summary'] = { get: { tags: ['Kundenportal'], summary: 'Übersicht (Saldo, offen)', security: [], responses: { 200: out('OK') } } };
paths['/api/portal/invoices'] = { get: { tags: ['Kundenportal'], summary: 'Rechnungen des Kunden', security: [], responses: { 200: out('OK') } } };
paths['/api/portal/quotes'] = { get: { tags: ['Kundenportal'], summary: 'Angebote des Kunden', security: [], responses: { 200: out('OK') } } };
paths['/api/portal/quotes/{id}/accept'] = {
  post: {
    tags: ['Kundenportal'],
    summary: 'Angebot mit E-Signatur annehmen',
    description: 'Nur aus Entwurf/versendet/angesehen, vor Ablauf von `valid_until`, nicht nach Umwandlung und nur einmal (sonst 400); protokolliert und archiviert.',
    security: [],
    parameters: [p('id')],
    requestBody: jsonBody({ type: 'object', properties: { signer_name: { type: 'string' }, signature_data: { type: 'string', description: 'Data-URL der Unterschrift' } } }),
    responses: { 200: out('Angenommen'), 400: ERR('Nicht (mehr) annehmbar oder Unterschrift fehlt') },
  },
};

paths['/api/portal/magic-link/request'] = {
  post: {
    tags: ['Kundenportal'],
    summary: 'Anmeldelink per E-Mail anfordern',
    description:
      'Antwortet immer gleich – unabhängig davon, ob ein Portalzugang existiert. Bei mehreren Firmen mit derselben E-Mail erhält jeder ' +
      'Zugang einen eigenen Link (15 Minuten gültig, einmalig, höchstens einer je Kunde alle 2 Minuten). Begrenzt je IP und je E-Mail.',
    security: [],
    requestBody: jsonBody({ type: 'object', required: ['email'], properties: { email: { type: 'string' } } }, true),
    responses: { 200: out('Immer dieselbe Bestätigung'), 429: ERR('Zu viele Anfragen') },
  },
};
paths['/api/portal/magic-link/consume'] = {
  post: {
    tags: ['Kundenportal'],
    summary: 'Anmeldelink einlösen (setzt das Portal-Cookie)',
    description: 'Nur per POST, damit Link-Scanner den Einmal-Link nicht verbrauchen.',
    security: [],
    requestBody: jsonBody({ type: 'object', required: ['token'], properties: { token: { type: 'string' }, code: { type: 'string', description: 'TOTP-Code bei aktiver 2FA' } } }, true),
    responses: { 200: out('Angemeldet (`client`) oder Code nötig (`totp_required`)'), 400: ERR('Link ungültig oder abgelaufen'), 401: ERR('Falscher Code') },
  },
};
paths['/api/portal/invite/accept'] = {
  post: {
    tags: ['Kundenportal'],
    summary: 'Einladung annehmen: Passwort festlegen und anmelden',
    security: [],
    requestBody: jsonBody(
      {
        type: 'object',
        required: ['token', 'password'],
        properties: { token: { type: 'string' }, password: { type: 'string', minLength: 8 }, code: { type: 'string', description: 'TOTP-Code bei aktiver 2FA' } },
      },
      true
    ),
    responses: { 200: out('Angemeldet (`client`) oder Code nötig (`totp_required`)'), 400: ERR('Link ungültig/abgelaufen oder Passwort zu kurz'), 401: ERR('Falscher Code') },
  },
};
paths['/api/portal/link-info'] = {
  post: {
    tags: ['Kundenportal'],
    summary: 'Einmal-Link prüfen, ohne ihn einzulösen (Firma inkl. Branding, Empfänger, `totp_required`)',
    security: [],
    requestBody: jsonBody(
      { type: 'object', required: ['token'], properties: { token: { type: 'string' }, purpose: { type: 'string', enum: ['invite', 'magic'] } } },
      true
    ),
    responses: { 200: out('Link gültig'), 400: ERR('Link ungültig oder abgelaufen') },
  },
};

paths['/api/portal/me'] = {
  get: {
    tags: ['Kundenportal'],
    summary: 'Angemeldeter Kunde und Firma (öffentliche Felder inkl. Logo, Markenfarbe, Begrüßung)',
    security: [],
    responses: { 200: out('OK'), 401: ERR('Nicht angemeldet') },
  },
};
paths['/api/portal/logout-all'] = {
  post: { tags: ['Kundenportal'], summary: 'Alle Portal-Sitzungen des Kunden beenden', security: [], responses: { 200: out('Abgemeldet') } },
};
paths['/api/portal/password'] = {
  post: {
    tags: ['Kundenportal'],
    summary: 'Passwort ändern oder erstmals festlegen (beendet andere Sitzungen)',
    security: [],
    requestBody: jsonBody(
      { type: 'object', required: ['new'], properties: { current: { type: 'string', description: 'Pflicht, wenn bereits ein Passwort gesetzt ist' }, new: { type: 'string', minLength: 8 } } },
      true
    ),
    responses: { 200: out('Geändert'), 400: ERR('Aktuelles Passwort falsch oder neues zu kurz'), 429: ERR('Zu viele Fehlversuche') },
  },
};
paths['/api/portal/2fa/setup'] = {
  post: { tags: ['Kundenportal'], summary: 'Zwei-Faktor-Anmeldung einrichten (Secret, otpauth-URL, QR als Data-URL)', security: [], responses: { 200: out('Secret erzeugt'), 400: ERR('Bereits aktiv') } },
};
paths['/api/portal/2fa/enable'] = {
  post: {
    tags: ['Kundenportal'],
    summary: 'Zwei-Faktor-Anmeldung mit Code aktivieren (beendet andere Sitzungen)',
    security: [],
    requestBody: jsonBody({ type: 'object', required: ['code'], properties: { code: { type: 'string' } } }, true),
    responses: { 200: out('Aktiviert'), 400: ERR('Code ungültig') },
  },
};
paths['/api/portal/2fa/disable'] = {
  post: {
    tags: ['Kundenportal'],
    summary: 'Zwei-Faktor-Anmeldung mit Code oder Passwort ausschalten (beendet andere Sitzungen)',
    security: [],
    requestBody: jsonBody({ type: 'object', properties: { code: { type: 'string' }, password: { type: 'string' } } }, true),
    responses: { 200: out('Deaktiviert'), 400: ERR('Code oder Passwort ungültig'), 429: ERR('Zu viele Fehlversuche') },
  },
};

/* --- Steuerung / Reports --- */
paths['/api/dashboard'] = {
  get: {
    tags: ['Auswertungen'],
    summary: 'Dashboard-Kennzahlen (mit Währungsumrechnung)',
    responses: { 200: out('Kennzahlen', one(ref('Dashboard'))), 401: ERR('Nicht angemeldet') },
  },
};
paths['/api/search'] = {
  get: {
    tags: ['Auswertungen'],
    summary: 'Globale Suche (gruppiert)',
    parameters: [q('q', 'Suchbegriff (min. 2 Zeichen)'), q('limit', 'Treffer je Gruppe')],
    responses: { 200: out('OK') },
  },
};
for (const [ep, summary] of [
  ['profit-loss', 'Gewinn- & Verlustrechnung'],
  ['aged-receivables', 'Offene Posten (Fälligkeitsanalyse)'],
  ['tax-summary', 'Steuerübersicht'],
  ['sales-by-client', 'Umsatz je Kunde'],
  ['expenses-by-category', 'Ausgaben je Kategorie'],
  ['activity', 'Aktivitätsprotokoll'],
]) {
  paths[`/api/reports/${ep}`] = {
    get: { tags: ['Auswertungen'], summary, parameters: [q('from', 'von', { type: 'string', format: 'date' }), q('to', 'bis', { type: 'string', format: 'date' })], responses: { 200: out('OK') } },
  };
}
paths['/api/reports/aged-receivables'].get.description =
  'Summen je Altersstufe (`buckets`) und `total` über alle offenen Posten; `rows` enthält die ältesten `limit` Posten (Standard 500, max. 5000), `count` die Gesamtzahl, `truncated` ob gekürzt wurde.';
paths['/api/reports/aged-receivables'].get.parameters = [q('limit', 'Anzahl Zeilen (Standard 500, max. 5000)', { type: 'integer' })];

/* --- Report-Builder (eigene Auswertungen) --- */
const ReportFilter = {
  type: 'object',
  required: ['field', 'op'],
  properties: {
    field: { type: 'string', description: 'Feld aus der Whitelist der Datenquelle (siehe /builder/meta)' },
    op: { type: 'string', enum: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'in', 'between', 'is_null'] },
    value: { description: 'Wert (bei in: Liste, bei between: zwei Werte, bei is_null: true/false)' },
  },
};
schemas.ReportDefinition = {
  type: 'object',
  required: ['entity'],
  description:
    'Auswertungsdefinition. Felder, Operatoren und Funktionen sind fest hinterlegt (Whitelist); Werte werden nur als Parameter gebunden. ' +
    'Gutschriften zählen negativ; Rechnungsbeträge in Firmenwährung. Ohne group_by/metrics entsteht eine Einzelansicht (columns). ' +
    'Grenzen: max. 5000 Zeilen, 3 Gruppierungen, 20 Filter, 10 Kennzahlen.',
  properties: {
    entity: { type: 'string', enum: ['invoices', 'quotes', 'payments', 'expenses', 'time_entries'] },
    filters: { type: 'array', items: ReportFilter },
    group_by: {
      type: 'array',
      maxItems: 3,
      items: { type: 'object', required: ['field'], properties: { field: { type: 'string' }, period: { type: 'string', enum: ['year', 'quarter', 'month'], description: 'Nur bei Datumsfeldern' } } },
    },
    metrics: {
      type: 'array',
      items: { type: 'object', required: ['fn'], properties: { fn: { type: 'string', enum: ['count', 'sum', 'avg', 'min', 'max'] }, field: { type: 'string', description: 'Zahlenfeld (bei count optional)' } } },
    },
    columns: { type: 'array', items: { type: 'string' }, description: 'Spalten der Einzelansicht (ohne Gruppierung/Kennzahlen)' },
    date_field: { type: 'string', description: 'Datumsfeld für den Zeitraum (Standard je Datenquelle)' },
    from: { type: 'string', format: 'date', nullable: true },
    to: { type: 'string', format: 'date', nullable: true },
    exclude_drafts: { type: 'boolean', default: true, description: 'Rechnungen: Entwürfe, Stornierte und Proforma ausschließen; Angebote: Entwürfe' },
    sort: { type: 'object', properties: { field: { type: 'string', description: 'Schlüssel einer Ausgabespalte' }, dir: { type: 'string', enum: ['asc', 'desc'] } } },
    limit: { type: 'integer', minimum: 1, maximum: 5000, default: 1000 },
  },
};
schemas.SavedReport = {
  type: 'object',
  properties: {
    id: { type: 'integer', readOnly: true },
    name: { type: 'string', maxLength: 100 },
    definition: ref('ReportDefinition'),
    user_id: { type: 'integer', nullable: true, readOnly: true },
    created_at: { type: 'string', readOnly: true },
    updated_at: { type: 'string', readOnly: true },
  },
};
schemas.SavedReportInput = {
  type: 'object',
  required: ['name', 'definition'],
  properties: { name: { type: 'string', maxLength: 100 }, definition: ref('ReportDefinition') },
};
const runParams = [
  q('format', 'csv = Download statt JSON', { type: 'string', enum: ['json', 'csv'] }),
  q('limit', 'Seitengröße (max. 5000)', { type: 'integer' }),
  q('offset', 'Versatz', { type: 'integer' }),
];
const RunResult = out('Ergebnis: data (Zeilen), total, limit, offset, columns, totals (Summenzeile), truncated, mode (grouped|detail), definition');
const NOT_FOUND_SAVED = ERR('Auswertung nicht gefunden');
paths['/api/reports/builder/meta'] = {
  get: { tags: ['Auswertungen'], summary: 'Report-Builder: Felder, Operatoren und Grenzen je Datenquelle', responses: { 200: out('OK') } },
};
paths['/api/reports/builder/run'] = {
  post: {
    tags: ['Auswertungen'],
    summary: 'Report-Builder: Definition ausführen (reine Lesefunktion, Leserecht genügt)',
    parameters: runParams,
    requestBody: jsonBody({ type: 'object', properties: { definition: ref('ReportDefinition') } }, true),
    responses: { 200: RunResult, 400: ERR('Ungültige Definition (unbekanntes Feld/Operator, Limit überschritten)') },
    'x-required-permission': { module: 'reports', level: 'read' },
  },
};
paths['/api/reports/saved'] = {
  get: { tags: ['Auswertungen'], summary: 'Gespeicherte Auswertungen der Firma', responses: { 200: out('OK') } },
  post: {
    tags: ['Auswertungen'],
    summary: 'Auswertung speichern (Name je Firma eindeutig)',
    requestBody: jsonBody(ref('SavedReportInput'), true),
    responses: { 201: out('Gespeichert', ref('SavedReport')), 400: ERR('Ungültige Definition oder Name'), 409: ERR('Name bereits vergeben') },
  },
};
paths['/api/reports/saved/{id}'] = {
  put: {
    tags: ['Auswertungen'],
    summary: 'Gespeicherte Auswertung ändern',
    parameters: [p('id')],
    requestBody: jsonBody(ref('SavedReportInput')),
    responses: { 200: out('OK', ref('SavedReport')), 400: ERR('Ungültige Definition oder Name'), 404: NOT_FOUND_SAVED, 409: ERR('Name bereits vergeben') },
  },
  delete: { tags: ['Auswertungen'], summary: 'Gespeicherte Auswertung löschen', parameters: [p('id')], responses: { 200: out('Gelöscht'), 404: NOT_FOUND_SAVED } },
};
paths['/api/reports/saved/{id}/run'] = {
  post: {
    tags: ['Auswertungen'],
    summary: 'Gespeicherte Auswertung ausführen (reine Lesefunktion, Leserecht genügt)',
    parameters: [p('id'), ...runParams],
    responses: { 200: RunResult, 404: NOT_FOUND_SAVED },
    'x-required-permission': { module: 'reports', level: 'read' },
  },
};

/* --- Mahnwesen / wiederkehrend / Bank --- */
paths['/api/dunning/preview'] = { get: { tags: ['Automatisierung'], summary: 'Fällige Mahnungen ermitteln', responses: { 200: out('OK') } } };
paths['/api/dunning/run'] = { post: { tags: ['Automatisierung'], summary: 'Mahnlauf ausführen', responses: { 200: out('Ergebnis') } } };
paths['/api/dunning/preview-reminders'] = {
  get: { tags: ['Automatisierung'], summary: 'Erinnerungen vor Fälligkeit ermitteln', responses: { 200: out('OK') } },
};
paths['/api/dunning/run-reminders'] = {
  post: { tags: ['Automatisierung'], summary: 'Erinnerungen vor Fälligkeit versenden', responses: { 200: out('Ergebnis') } },
};
paths['/api/recurring/run'] = { post: { tags: ['Automatisierung'], summary: 'Fällige wiederkehrende Rechnungen erzeugen', responses: { 200: out('Ergebnis') } } };
paths['/api/recurring-expenses/run'] = { post: { tags: ['Automatisierung'], summary: 'Fällige wiederkehrende Ausgaben erzeugen', responses: { 200: out('Ergebnis') } } };
paths['/api/banks/import'] = {
  post: {
    tags: ['Automatisierung'],
    summary: 'Kontoauszug-CSV importieren',
    requestBody: jsonBody({ type: 'object', properties: { csv: { type: 'string' }, content: { type: 'string' } } }),
    responses: { 200: out('Importiert') },
  },
};
paths['/api/banks/auto-match'] = { post: { tags: ['Automatisierung'], summary: 'Umsätze automatisch zuordnen', description: 'Bucht passende Zahlungseingänge (mit Protokoll und Archiv-Snapshot der Rechnung). Umsätze in einer gesperrten Periode oder parallel zugeordnete stehen in `skipped`.', responses: { 200: out('OK (`matched_count`, `matched`, `skipped`)') } } };

/* --- Einstellungen --- */
paths['/api/settings/company'] = {  get: { tags: ['Einstellungen'], summary: 'Firmeneinstellungen inkl. Logo, Markenfarbe, Periodensperre', responses: { 200: out('OK', ref('Company')) } },
  put: {
    tags: ['Einstellungen'],
    summary: 'Firmeneinstellungen aktualisieren',
    description: '`logo` nur als PNG-/JPEG-Data-URL (`data:image/png;base64,…`); URLs und Dateipfade werden abgelehnt.',
    requestBody: jsonBody(ref('Company')),
    responses: {
      200: out('Aktualisiert', ref('Company')),
      400: ERR('Ungültige Eingabe (z. B. Logo als URL, Korrektur der Periodensperre ohne Grund)'),
      403: ERR('Periodensperre vorverlegen/aufheben: nur Eigentümer, nicht per API-Token'),
      423: ERR('Periodensperre festgeschrieben (Korrekturfrist abgelaufen)'),
    },
  },
};
paths['/api/settings/pdf-designs'] = {
  get: {
    tags: ['Einstellungen'],
    summary: 'Verfügbare PDF-Designs (id, label, description)',
    responses: { 200: out('OK') },
  },
};
paths['/api/settings/pdf-preview'] = {
  get: {
    tags: ['Einstellungen'],
    summary: 'PDF-Vorschau eines Designs mit Beispieldaten der eigenen Firma (Logo, Markenfarbe); speichert nichts',
    parameters: [{ name: 'design', in: 'query', required: false, schema: { type: 'string', enum: ['classic', 'modern', 'compact'] }, description: 'Standard: das gespeicherte Design der Firma' }],
    responses: {
      200: { description: 'PDF', content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } } },
      400: { description: 'Unbekanntes Design' },
    },
  },
};
paths['/api/settings/profile'] = {
  put: {
    tags: ['Einstellungen'],
    summary: 'Eigenes Profil ändern (auch für Rolle viewer), inkl. Oberflächensprache und Optik',
    description:
      'Eine neue E-Mail-Adresse verlangt `current_password`, darf keine Adresse aus `BELEGBAUM_ADMIN_EMAILS` sein und ' +
      'beendet alle anderen Sitzungen. Mit Mail-Bestätigung (`BELEGBAUM_SMTP_HOST` bzw. `BELEGBAUM_REGISTRATION_VERIFY=1`) gilt ' +
      'sie erst nach dem Link an die neue Adresse: Die Antwort nennt sie dann als `email_pending`, `data.email` bleibt ' +
      'unverändert, eingelöst wird über `POST /api/auth/email/confirm`. Nicht per API-Token.',
    requestBody: jsonBody({ type: 'object', properties: { name: { type: 'string' }, email: { type: 'string' }, current_password: { type: 'string', format: 'password' }, locale: { type: 'string', enum: ['de', 'en'] }, look: { type: 'string', enum: ['leitsystem', 'klassisch'], description: 'Optik der Verwaltungsoberfläche' } } }),
    responses: {
      200: out('OK', { type: 'object', properties: { data: { type: 'object' }, email_pending: { type: 'string', description: 'Neue Adresse, die auf Bestätigung wartet (nur mit Mail-Bestätigung)' } } }),
      400: ERR('Ungültige Eingabe, Sprache, Optik oder Passwort fehlt'),
      403: ERR('Reservierte Adresse bzw. per API-Token'),
      429: ERR('Zu viele Fehlversuche'),
    },
  },
};
paths['/api/settings/password'] = {
  put: {
    tags: ['Einstellungen'],
    summary: 'Passwort ändern',
    description: 'Mindestens 8 Zeichen; beendet alle anderen Sitzungen. Nicht per API-Token.',
    requestBody: jsonBody({ type: 'object', required: ['current', 'next'], properties: { current: { type: 'string' }, next: { type: 'string', minLength: 8 } } }, true),
    responses: { 200: out('OK'), 400: ERR('Falsches Passwort'), 403: ERR('Per API-Token nicht erlaubt'), 429: ERR('Zu viele Fehlversuche') },
  },
};
paths['/api/settings/run-jobs'] = {
  post: { tags: ['Automatisierung'], summary: 'Geplante Jobs jetzt ausführen (wiederkehrende Belege/Ausgaben, Mahnwesen)', responses: { 200: out('Lauf-Zusammenfassung') } },
};

/* --- Onboarding --- */
paths['/api/onboard/status'] = {
  get: {
    tags: ['Onboarding'],
    summary: 'Onboarding-Status des aktuellen Benutzers',
    responses: {
      200: out('OK', { type: 'object', properties: { welcome_seen: { type: 'boolean' }, demo_data_loaded: { type: 'boolean' }, demo_allowed: { type: 'boolean', description: 'Darf der Aufrufer Beispieldaten anlegen/entfernen (Eigentümer/Admin in echter Sitzung)' } } }),
    },
  },
};
paths['/api/onboard/progress'] = {
  get: {
    tags: ['Onboarding'],
    summary: 'Fakten für den Tutorial-Fortschritt: Zahlen je Datenart der Firma, null ohne Leserecht auf das Modul',
    responses: {
      200: out('OK', {
        type: 'object',
        properties: {
          facts: {
            type: 'object',
            description: 'company_profile, company_logo, lock_date (boolean); team_members und je Datenart eine Zahl (clients, products, invoices, invoices_issued, invoices_emailed, credit_notes, recurring_invoices, reminders, quotes, quotes_accepted, payments, bank_transactions, expenses, einvoices_received, vendors, projects, time_entries) oder null',
            additionalProperties: { oneOf: [{ type: 'integer' }, { type: 'boolean' }], nullable: true },
          },
        },
      }),
      401: ERR('Nicht angemeldet'),
    },
  },
};
paths['/api/onboard/welcome'] = {
  post: {
    tags: ['Onboarding'],
    summary: 'Welcome-Screen als gesehen markieren',
    responses: { 200: out('OK'), 401: ERR('Nicht angemeldet') },
  },
};
paths['/api/onboard/demo-data'] = {
  post: {
    tags: ['Onboarding'],
    summary: 'Beispieldaten anlegen (idempotent; nur Eigentümer/Admin ohne API-Token, Rechnungen als Entwürfe)',
    responses: { 200: out('OK'), 401: ERR('Nicht angemeldet'), 403: ERR('Nur Eigentümer und Administratoren mit Schreibrecht auf Kunden, Produkte, Rechnungen, Ausgaben'), 423: ERR('Periode gesperrt') },
  },
  delete: {
    tags: ['Onboarding'],
    summary: 'Gemerkte Beispieldaten entfernen, soweit löschbar (Entwürfe, offene Periode, Kunden ohne Belege)',
    responses: {
      200: out('OK', { type: 'object', properties: { ok: { type: 'boolean' }, kept: { type: 'integer', description: 'Beispieldatensätze, die bleiben (ausgestellt, gesperrt oder mit Belegen)' } } }),
      401: ERR('Nicht angemeldet'),
      403: ERR('Nur Eigentümer und Administratoren'),
    },
  },
};

/* --- Exporte / Import --- */
for (const [ep, summary] of [
  ['invoices.csv', 'Rechnungen als CSV'],
  ['expenses.csv', 'Ausgaben als CSV'],
  ['payments.csv', 'Zahlungen als CSV'],
  ['clients.csv', 'Kunden als CSV'],
  ['products.csv', 'Produkte als CSV'],
  ['datev.csv', 'DATEV-Buchungsstapel (CSV)'],
]) {
  paths[`/api/exports/${ep}`] = {
    get: { tags: ['Export & Import'], summary, responses: { 200: { description: 'CSV', content: { 'text/csv': { schema: { type: 'string' } } } } } },
  };
}
const IMPORT_KINDS = [
  ['clients', 'Kunden', 'Gleicher Name + E-Mail in der Firma gilt als Duplikat und wird übersprungen (Hinweis in `warnings`).'],
  ['products', 'Produkte', 'Gleicher Name gilt als Duplikat und wird übersprungen (Hinweis in `warnings`). Leerer Steuersatz = 19 %, 0 ist erlaubt.'],
  ['expenses', 'Ausgaben', 'Kunde optional per Name. Periodensperre (HTTP 423) wird als Zeilenfehler gemeldet.'],
  ['payments', 'Zahlungen', 'Rechnung per Rechnungsnummer (versendet, nicht Entwurf/storniert); bucht wie POST /api/payments inkl. Periodensperre und Neuberechnung des Rechnungsstatus. Ein Datensatz pro Zeile, keine gemeinsame Transaktion.'],
  ['projects', 'Projekte', 'Kunde optional per Name.'],
  ['tasks', 'Aufgaben', 'Projekt per Name (muss eindeutig sein).'],
  ['vendors', 'Lieferanten', 'Gleicher Name gilt als Duplikat und wird übersprungen (Hinweis in `warnings`). Recht: Ausgaben schreiben.'],
  ['time_entries', 'Zeiteinträge', 'Für den importierenden Benutzer. Dauer in Stunden (1,5 oder 1:30) oder Spalte „Minuten“; Projekt/Aufgabe optional per Name; leerer Stundensatz = Satz der Aufgabe bzw. des Projekts. Gleicher Eintrag (Datum, Dauer, Beschreibung, Projekt, Aufgabe) wird übersprungen. Recht: Projekte schreiben.'],
  ['quotes', 'Angebote', 'Mehrere Zeilen mit gleicher Angebotsnummer bilden ein Angebot (Kopfdaten aus der ersten Zeile). Immer Entwurf mit neuer Nummer; Ursprungsnummer als „Import: <Nr>“ in den Notizen. Beleg für Beleg, keine gemeinsame Transaktion.'],
  ['invoices', 'Rechnungen', 'Mehrere Zeilen mit gleicher Rechnungsnummer bilden eine Rechnung (Kopfdaten aus der ersten Zeile). Immer Entwurf mit neuer Nummer; Ursprungsnummer als „Import: <Nr>“ in den Notizen. Beleg für Beleg, keine gemeinsame Transaktion.'],
];
schemas.ImportRowMessage = {
  type: 'object',
  properties: {
    row: { type: 'integer', description: '1-basierte Nummer der Datenzeile (die Kopfzeile zählt nicht; leere Zeilen werden nicht mitgezählt)' },
    message: { type: 'string' },
  },
};
schemas.ImportResult = {
  type: 'object',
  properties: {
    data: {
      type: 'object',
      properties: {
        created: { type: 'integer', description: 'Angelegte Datensätze (bei Rechnungen/Angeboten: Belege)' },
        skipped: { type: 'integer', description: 'Übersprungene Datensätze (fehlerhaft oder Duplikat)' },
        errors: { type: 'array', items: ref('ImportRowMessage') },
        warnings: { type: 'array', items: ref('ImportRowMessage'), description: 'Hinweise, z. B. Duplikate' },
        dry_run: { type: 'boolean', description: 'true = Trockenlauf, es wurde nichts geschrieben' },
        documents: { type: 'array', description: 'Nur Rechnungen/Angebote: angelegte Belege', items: { type: 'object', properties: { id: { type: 'integer' }, number: { type: 'string' }, source: { type: 'string', description: 'Ursprungsnummer aus der CSV' } } } },
      },
    },
  },
};
for (const [kind, label, note] of IMPORT_KINDS) {
  paths[`/api/import/${kind}`] = {
    post: {
      tags: ['Export & Import'],
      summary: `${label} per CSV importieren`,
      description: `${note} Maximal 5000 Zeilen (sonst 400). Fehlerhafte Zeilen brechen den Import nicht ab, sondern erscheinen in \`errors\`.`,
      parameters: [q('dry_run', 'Trockenlauf (1/true): validieren, ohne zu schreiben (alternativ Body-Feld dry_run)')],
      requestBody: jsonBody(
        { type: 'object', required: ['csv'], properties: { csv: { type: 'string', description: 'CSV-Inhalt inkl. Kopfzeile (Semikolon oder Komma)' }, dry_run: { type: 'boolean' } } },
        true
      ),
      responses: { 200: out('Importergebnis', ref('ImportResult')), 400: ERR('Ungültige Anfrage oder mehr als 5000 Zeilen') },
    },
  };
}
paths['/api/import/templates/{kind}'] = {
  get: {
    tags: ['Export & Import'],
    summary: 'CSV-Vorlage für den Import',
    parameters: [{ name: 'kind', in: 'path', required: true, description: 'Import-Art', schema: { type: 'string', enum: IMPORT_KINDS.map((k) => k[0]) } }],
    responses: { 200: { description: 'CSV mit Kopfzeile und Beispielzeile(n)', content: { 'text/csv': { schema: { type: 'string' } } } }, 404: ERR('Unbekannte Vorlage') },
  },
};

/* --- Team / Mandanten / API-Tokens / Webhooks --- */
paths['/api/companies'] = {
  get: {
    tags: ['Team & Mandanten'],
    summary: 'Firmen des Benutzers',
    description: 'Die Mobile App wählt die Firma je Anfrage mit dem Header `X-Company-Id`; `current` ist die Firma der Anfrage.',
    responses: {
      200: out('OK', { type: 'object', required: ['data'], properties: { data: { type: 'array', items: ref('CompanySummary') }, current: { type: 'integer' } } }),
    },
  },
  post: { tags: ['Team & Mandanten'], summary: 'Firma anlegen (nicht für Rolle `viewer` in der aktuellen Firma)', responses: { 201: out('Erstellt', one(ref('Company'))), 400: ERR('Ungültige Angaben'), 403: ERR('Nur-Lese-Zugriff') } },
};
paths['/api/companies/{id}/switch'] = { post: { tags: ['Team & Mandanten'], summary: 'Aktive Firma wechseln (setzt das Firmen-Cookie; Bearer-Clients senden stattdessen `X-Company-Id`)', parameters: [p('id')], responses: { 200: out('OK', { type: 'object', properties: { ok: { type: 'boolean' }, company_id: { type: 'integer' } } }) } } };
paths['/api/companies/users'] = {
  get: {
    tags: ['Team & Mandanten'],
    summary: 'Teammitglieder inkl. effektiver Rechte, dazu Rollen-Presets und Module',
    description: 'E-Mail-Adressen und Rechte nur für Eigentümer/Administratoren; übrige Mitglieder erhalten je Eintrag nur `id`, `name`, `role`, `created_at`.',
    responses: {
      200: out('OK', {
        type: 'object',
        properties: {
          data: { type: 'array', items: ref('TeamMember') },
          roles: { type: 'array', items: { type: 'object', properties: { id: ref('Role'), label: { type: 'string' }, hint: { type: 'string' }, preset: ref('ModulePermissions') } } },
          modules: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, label: { type: 'string' }, hint: { type: 'string' } } } },
        },
      }),
    },
  },
  post: {
    tags: ['Team & Mandanten'],
    summary: 'Mitglied einladen (nur Owner/Admin in einer Browser-Sitzung; Rolle „owner“ nur durch Owner)',
    description:
      'Jede Adresse wird eingeladen (7 Tage, per Mail), niemand wird direkt eingetragen (202). Bestehendes Konto: Mitglied ' +
      'erst mit `POST /api/auth/invite/accept`. Neue Adresse (`new_account`): Die Person legt ihr Konto mit eigenem Passwort ' +
      'über `POST /api/auth/invite/register` an. `link` dient zum Weitergeben, wenn die Mail nicht versendet werden konnte; ' +
      'für neue Adressen mit Mail-Bestätigung bleibt er leer (`link_withheld`), weil er das Postfach nachweist. Nie per API-Token.',
    requestBody: jsonBody(ref('TeamMemberInput'), true),
    responses: {
      202: out('Eingeladen', {
        type: 'object',
        properties: {
          data: {
            type: 'object',
            properties: {
              invited: { type: 'boolean' },
              id: { type: 'integer' },
              email: { type: 'string' },
              role: ref('Role'),
              expires_at: { type: 'string', format: 'date-time' },
              new_account: { type: 'boolean', description: 'Für die Adresse gibt es noch kein Konto' },
              mailed: { type: 'boolean' },
              link: { type: 'string' },
              link_withheld: { type: 'boolean', description: 'Link nur per Mail an die Adresse (neue Adresse, Mail-Bestätigung aktiv)' },
            },
          },
        },
      }),
      400: ERR('Ungültige Rolle/Rechte oder fehlende Angaben'),
      403: ERR('Keine Berechtigung oder API-Token'),
      409: ERR('Bereits Mitglied'),
    },
  },
};
paths['/api/companies/invites'] = {
  get: {
    tags: ['Team & Mandanten'],
    summary: 'Offene Team-Einladungen der Firma (nur Owner/Admin)',
    responses: {
      200: out('OK', {
        type: 'object',
        properties: {
          data: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'integer' },
                email: { type: 'string' },
                role: ref('Role'),
                permissions: ref('ModulePermissions'),
                created_at: { type: 'string', format: 'date-time' },
                expires_at: { type: 'string', format: 'date-time' },
                expired: { type: 'boolean' },
              },
            },
          },
        },
      }),
      403: ERR('Keine Berechtigung'),
    },
  },
};
paths['/api/companies/invites/{id}'] = {
  delete: {
    tags: ['Team & Mandanten'],
    summary: 'Offene Einladung widerrufen (nur Owner/Admin)',
    parameters: [p('id', 'Einladungs-ID')],
    responses: { 200: out('OK', { type: 'object', properties: { ok: { type: 'boolean' } } }), 403: ERR('Keine Berechtigung'), 404: ERR('Nicht gefunden') },
  },
};
const inviteToken = jsonBody({ type: 'object', required: ['token'], properties: { token: { type: 'string', description: 'Token aus dem Einladungslink (#/invite/<token>)' } } }, true);
paths['/api/auth/invite/info'] = {
  post: {
    tags: ['Team & Mandanten'],
    summary: 'Team-Einladung ansehen (angemeldetes, eingeladenes Konto; auch ohne eigene Firma, nie per API-Token)',
    requestBody: inviteToken,
    responses: {
      200: out('OK', { type: 'object', properties: { data: { type: 'object', properties: { company_id: { type: 'integer' }, company_name: { type: 'string' }, role: ref('Role'), role_label: { type: 'string' }, expires_at: { type: 'string', format: 'date-time' } } } } }),
      401: ERR('Nicht angemeldet'),
      403: ERR('Einladung gilt für eine andere E-Mail-Adresse oder API-Token'),
      404: ERR('Nicht gefunden oder bereits angenommen'),
      410: ERR('Abgelaufen'),
    },
  },
};
paths['/api/auth/invite/accept'] = {
  post: {
    tags: ['Team & Mandanten'],
    summary: 'Team-Einladung annehmen (einmalig; die aktive Firma bleibt unverändert)',
    requestBody: inviteToken,
    responses: {
      200: out('OK', { type: 'object', properties: { ok: { type: 'boolean' }, data: { type: 'object', properties: { company_id: { type: 'integer' }, company_name: { type: 'string' }, role: ref('Role') } } } }),
      401: ERR('Nicht angemeldet'),
      403: ERR('Einladung gilt für eine andere E-Mail-Adresse oder API-Token'),
      404: ERR('Nicht gefunden oder bereits angenommen'),
      410: ERR('Abgelaufen'),
    },
  },
};
paths['/api/auth/invite/preview'] = {
  post: {
    tags: ['Team & Mandanten'],
    summary: 'Team-Einladung ohne Anmeldung ansehen (Annahme-Seite): Firma, Rolle, eingeladene Adresse, ob es dafür ein Konto gibt',
    description: 'Mit `?optional=1` antwortet ein ungültiger oder abgelaufener Link mit `200 { data: null, error, status }` statt 404/410.',
    parameters: [{ name: 'optional', in: 'query', schema: { type: 'string', enum: ['1'] } }],
    requestBody: inviteToken,
    responses: {
      200: out('OK', {
        type: 'object',
        properties: {
          data: {
            type: 'object',
            properties: { company_name: { type: 'string' }, role: ref('Role'), role_label: { type: 'string' }, email: { type: 'string' }, account_exists: { type: 'boolean' }, expires_at: { type: 'string', format: 'date-time' } },
          },
        },
      }),
      404: ERR('Nicht gefunden oder bereits angenommen'),
      410: ERR('Abgelaufen'),
    },
  },
};
paths['/api/auth/invite/register'] = {
  post: {
    tags: ['Team & Mandanten'],
    summary: 'Konto über eine Team-Einladung anlegen (neue Adresse; eigenes Passwort; danach angemeldet und Mitglied)',
    description: 'Gilt auch bei geschlossener Selbstregistrierung. Die Adresse kommt aus der Einladung; Admin-Adressen aus `BELEGBAUM_ADMIN_EMAILS` sind ausgeschlossen.',
    requestBody: jsonBody(
      {
        type: 'object',
        required: ['token', 'password'],
        properties: { token: { type: 'string' }, password: { type: 'string', format: 'password', minLength: 8 }, name: { type: 'string' } },
      },
      true
    ),
    responses: {
      201: out('Konto angelegt', {
        type: 'object',
        properties: {
          data: {
            type: 'object',
            properties: { user: { type: 'object' }, company_id: { type: 'integer' }, company_name: { type: 'string' }, role: ref('Role') },
          },
        },
      }),
      400: ERR('Passwort zu kurz oder zu schwach'),
      403: ERR('Reservierte Admin-Adresse'),
      404: ERR('Nicht gefunden oder bereits angenommen'),
      409: ERR('Für die Adresse gibt es schon ein Konto (anmelden und annehmen)'),
      410: ERR('Abgelaufen'),
    },
  },
};
paths['/api/auth/email/confirm'] = {
  post: {
    tags: ['Einstellungen'],
    summary: 'Neue Profiladresse bestätigen (Link aus der Mail an die neue Adresse; nur das anfordernde Konto, angemeldet)',
    description: 'Danach ist die neue Adresse die Anmeldeadresse; andere Sitzungen enden. Nie per API-Token.',
    requestBody: jsonBody({ type: 'object', required: ['token'], properties: { token: { type: 'string', description: 'Token aus #/email-confirm/<token>' } } }, true),
    responses: {
      200: out('OK', { type: 'object', properties: { data: { type: 'object', properties: { id: { type: 'integer' }, email: { type: 'string' }, name: { type: 'string' } } } } }),
      400: ERR('Link ungültig, abgelaufen oder von einem anderen Konto'),
      401: ERR('Nicht angemeldet'),
      409: ERR('Adresse inzwischen vergeben'),
    },
  },
};
paths['/api/companies/users/{userId}'] = {
  put: {
    tags: ['Team & Mandanten'],
    summary: 'Rolle und/oder Rechte-Overrides ändern (nur Owner/Admin; Owner nur durch Owner; letzter Owner bleibt)',
    parameters: [p('userId', 'Benutzer-ID')],
    requestBody: jsonBody({
      type: 'object',
      properties: {
        role: ref('Role'),
        permissions: { allOf: [ref('PermissionOverrides')], nullable: true, description: '`null` = Rollen-Preset' },
      },
    }),
    responses: { 200: out('Geändert', { type: 'object', properties: { ok: { type: 'boolean' }, data: ref('TeamMember') } }), 400: ERR('Ungültig, Owner-Schutz oder letzter Owner'), 403: ERR('Keine Berechtigung'), 404: ERR('Mitglied nicht gefunden') },
  },
  delete: {
    tags: ['Team & Mandanten'],
    summary: 'Mitglied entfernen (nur Owner/Admin; Owner nur durch Owner; letzter Owner bleibt)',
    parameters: [p('userId', 'Benutzer-ID')],
    responses: { 200: out('Entfernt', ref('Ok')), 400: ERR('Owner-Schutz oder letzter Owner'), 403: ERR('Keine Berechtigung'), 404: ERR('Mitglied nicht gefunden') },
  },
};
schemas.ApiTokenInput = {
  type: 'object',
  properties: {
    name: { type: 'string', example: 'Buchhaltungs-Export' },
    scopes: {
      description:
        'Rechte des Tokens. Leer/„full“ = wie der Ersteller; „read“ = alle Module lesen, Verwaltung nicht; Objekt Modul → none/read/write (fehlende Module = none). Wirksam ist je Modul das Minimum aus Ersteller- und Token-Rechten.',
      oneOf: [{ type: 'string', enum: ['full', 'read'] }, { type: 'object', additionalProperties: { type: 'string', enum: ['none', 'read', 'write'] } }],
    },
  },
};
paths['/api/api-tokens'] = {
  get: { tags: ['Team & Mandanten'], summary: 'API-Tokens auflisten (inkl. scopes; null = Rechte des Erstellers)', responses: { 200: out('OK') } },
  post: {
    tags: ['Team & Mandanten'],
    summary: 'API-Token erzeugen (nur mit echter Sitzung, nicht per API-Token)',
    requestBody: jsonBody(ref('ApiTokenInput')),
    responses: { 201: out('Erstellt'), 400: ERR('Ungültige Rechte'), 403: ERR('Per API-Token nicht erlaubt') },
  },
};
paths['/api/webhooks'] = { get: { tags: ['Team & Mandanten'], summary: 'Webhooks auflisten', responses: { 200: out('OK') } }, post: {
    tags: ['Team & Mandanten'],
    summary: 'Webhook anlegen (HMAC-signiert)',
    description:
      'Nur öffentliche http(s)-Ziele ohne Zugangsdaten; interne Adressen (localhost, private Netze, Link-Local) werden ' +
      'abgelehnt und auch bei der Zustellung geprüft, Weiterleitungen nicht verfolgt. Freigabe interner Ziele: ' +
      '`BELEGBAUM_OUTBOUND_ALLOW`.',
    responses: { 201: out('Erstellt'), 400: ERR('Ungültiges oder internes Ziel') },
  } };

/* --- GoBD-Archiv & Hash-Kette --- */
paths['/api/audit'] = {
  get: {
    tags: ['Archiv & GoBD'],
    summary: 'Hash-Kette auflisten',
    parameters: [q('entity', 'Objekttyp'), q('entity_id', 'Objekt-ID'), q('limit', 'Max. Einträge'), q('offset', 'Offset')],
    responses: { 200: out('OK') },
  },
};
paths['/api/audit/stats'] = { get: { tags: ['Archiv & GoBD'], summary: 'Kennzahlen der Kette/das Archivs', responses: { 200: out('OK') } } };
paths['/api/audit/verify'] = {
  get: {
    tags: ['Archiv & GoBD'],
    summary: 'Integrität prüfen (Hash-Kette + Archiv)',
    parameters: [q('deep', 'PDF-Tiefenprüfung (1/true)')],
    responses: { 200: out('Prüfergebnis') },
  },
};
paths['/api/audit/export'] = {
  get: {
    tags: ['Archiv & GoBD'],
    summary: 'Vollständigen Audit-Export (JSON) herunterladen',
    description: 'Archivierte Belege nur der Belegarten mit Leserecht (`invoices`/`quotes`); fehlende stehen in `archive_omitted`.',
    responses: { 200: { description: 'JSON-Export' } },
  },
};
paths['/api/audit/verfahrensdokumentation'] = {
  get: {
    tags: ['Archiv & GoBD'],
    summary: 'Firmenspezifische GoBD-Verfahrensdokumentation (Markdown)',
    responses: { 200: { description: 'Markdown-Dokument', content: { 'text/markdown': { schema: { type: 'string' } } } } },
  },
};
paths['/api/audit/archive'] = {
  get: {
    tags: ['Archiv & GoBD'],
    summary: 'Archivierte Belege auflisten',
    parameters: [q('entity', 'Objekttyp (invoice|quote)'), q('entity_id', 'Objekt-ID')],
    responses: { 200: out('OK') },
  },
};
paths['/api/audit/archive/{entity}/{id}'] = {
  get: {
    tags: ['Archiv & GoBD'],
    summary: 'Alle Archivversionen eines Belegs',
    description: 'Braucht zusätzlich Leserecht auf die Belegart (`invoices` bzw. `quotes`), sonst 403.',
    parameters: [
      { name: 'entity', in: 'path', required: true, schema: { type: 'string', enum: ['invoice', 'quote'] } },
      p('id'),
    ],
    responses: { 200: out('OK'), 404: ERR('Nicht gefunden') },
  },
};
paths['/api/audit/archive/{entity}/{id}/{version}'] = {
  get: {
    tags: ['Archiv & GoBD'],
    summary: 'Eine Archivversion inkl. Inhalt',
    description: 'Braucht zusätzlich Leserecht auf die Belegart (`invoices` bzw. `quotes`), sonst 403.',
    parameters: [
      { name: 'entity', in: 'path', required: true, schema: { type: 'string', enum: ['invoice', 'quote'] } },
      p('id'),
      p('version'),
    ],
    responses: { 200: out('OK'), 404: ERR('Nicht gefunden') },
  },
};
paths['/api/audit/archive/{entity}/{id}/{version}/pdf'] = {
  get: {
    tags: ['Archiv & GoBD'],
    summary: 'Archiviertes PDF einer Version',
    description: 'Braucht zusätzlich Leserecht auf die Belegart (`invoices` bzw. `quotes`), sonst 403.',
    parameters: [
      { name: 'entity', in: 'path', required: true, schema: { type: 'string', enum: ['invoice', 'quote'] } },
      p('id'),
      p('version'),
    ],
    responses: { 200: { description: 'PDF', content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } } }, 404: ERR('Kein PDF') },
  },
};

/* --- Aufgaben & Zeiterfassung --- */
crud('/api/tasks', 'Aufgaben', {
  input: 'TaskInput',
  model: 'Task',
  getOne: false,
  sync: true,
  query: [
    { name: 'project_id', in: 'query', description: 'Nur Aufgaben dieses Projekts', schema: { type: 'integer' } },
    { name: 'status', in: 'query', description: 'open, in_progress oder done', schema: { type: 'string' } },
    { name: 'assigned', in: 'query', description: 'me = eigene, none = nicht zugewiesen, sonst Benutzer-ID', schema: { type: 'string' } },
  ],
});
paths['/api/tasks/reorder'] = {
  put: {
    tags: ['Aufgaben'],
    summary: 'Aufgaben-Board: Reihenfolge einer Spalte setzen (Status + sort_order je Index, eine Transaktion)',
    requestBody: jsonBody(
      {
        type: 'object',
        required: ['project_id', 'status', 'ids'],
        properties: {
          project_id: { type: 'integer' },
          status: { type: 'string', enum: ['open', 'in_progress', 'done'] },
          ids: { type: 'array', items: { type: 'integer' }, description: 'Aufgaben-IDs in der neuen Reihenfolge' },
        },
      },
      true
    ),
    responses: { 200: out('Aktualisierte Aufgaben in neuer Reihenfolge', { type: 'object', properties: { data: { type: 'array', items: ref('Task') } } }), 400: ERR('Ungültiger Status, fremde oder projektfremde Aufgabe') },
  },
};
crud('/api/time', 'Zeiterfassung', {
  input: 'TimeEntryInput',
  model: 'TimeEntry',
  getOne: false,
  sync: true,
  query: [
    q('project_id', 'Nur Einträge dieses Projekts', { type: 'integer' }),
    q('from', 'Datum von (YYYY-MM-DD)', { type: 'string', format: 'date' }),
    q('to', 'Datum bis (YYYY-MM-DD)', { type: 'string', format: 'date' }),
    q('billable', 'true/false'),
    q('uninvoiced', 'true = nur nicht abgerechnete'),
    q('limit', 'Seitengröße (ohne: alle Einträge); Antwort mit total/limit/offset, total_minutes und unbilled über alle Treffer', { type: 'integer' }),
    q('offset', 'Versatz', { type: 'integer' }),
  ],
  paged: true,
  listExtra: {
    total_minutes: { type: 'integer', description: 'Summe der Minuten über alle Treffer' },
    unbilled: { type: 'number', description: 'Noch nicht abgerechneter Betrag über alle Treffer' },
  },
});
paths['/api/time/invoice'] = {
  post: { tags: ['Zeiterfassung'], summary: 'Abrechenbare Zeiten in eine Rechnung überführen', responses: { 201: out('Rechnung erstellt', one(ref('Invoice'))) } },
};

paths['/api/time/timer'] = {
  get: { tags: ['Zeiterfassung'], summary: 'Laufenden Timer abfragen (data ist null, wenn keiner läuft)', responses: { 200: out('Timer oder null', one({ nullable: true, allOf: [ref('Timer')] })) } },
  delete: { tags: ['Zeiterfassung'], summary: 'Laufenden Timer verwerfen', responses: { 200: out('OK', ref('Ok')) } },
};
paths['/api/time/timer/start'] = {
  post: {
    tags: ['Zeiterfassung'],
    summary: 'Timer starten (je Benutzer und Firma höchstens einer; Stundensatz aus Aufgabe bzw. Projekt)',
    requestBody: jsonBody({ type: 'object', properties: { project_id: { type: 'integer' }, task_id: { type: 'integer' }, description: { type: 'string' }, billable: { type: 'boolean' }, hourly_rate: { type: 'number' } } }),
    responses: { 201: out('Timer gestartet', one(ref('Timer'))), 400: ERR('Fremde Referenz'), 409: ERR('Es läuft bereits ein Timer') },
  },
};
paths['/api/time/timer/stop'] = {
  post: { tags: ['Zeiterfassung'], summary: 'Timer stoppen und als Zeiteintrag buchen (aufgerundet auf volle Minuten, mindestens 1)', responses: { 201: out('Zeiteintrag', one(ref('TimeEntry'))), 404: ERR('Kein Timer aktiv') } },
};

/* --- Anhänge --- */
paths['/api/attachments'] = {
  get: { tags: ['Anhänge'], summary: 'Anhänge auflisten', parameters: [q('entity', 'Objekttyp'), q('entity_id', 'Objekt-ID')], responses: { 200: out('OK', list(ref('Attachment'))) } },
  post: {
    tags: ['Anhänge'],
    summary: 'Anhang hochladen (multipart/form-data)',
    requestBody: { content: { 'multipart/form-data': { schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' }, entity: { type: 'string' }, entity_id: { type: 'integer' } } } } } },
    responses: { 201: out('Erstellt', one(ref('Attachment'))), 400: ERR('Datei fehlt, zu groß oder nicht erlaubt') },
  },
};
paths['/api/attachments/{id}/download'] = {
  get: { tags: ['Anhänge'], summary: 'Anhang herunterladen', parameters: [p('id')], responses: { 200: { description: 'Datei', content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } } } },
};
paths['/api/attachments/{id}'] = { delete: { tags: ['Anhänge'], summary: 'Anhang löschen', parameters: [p('id')], responses: { 200: out('Gelöscht', ref('Ok')) } } };

/* --- Zusatzfelder --- */
crud('/api/custom-fields', 'Zusatzfelder', { input: 'CustomField', model: 'CustomField', getOne: false });

/* --- E-Mail --- */
paths['/api/email/settings'] = {
  get: { tags: ['E-Mail'], summary: 'SMTP-Einstellungen', responses: { 200: out('OK') } },
  put: { tags: ['E-Mail'], summary: 'SMTP-Einstellungen speichern', responses: { 200: out('OK') } },
};
paths['/api/email/templates'] = {
  get: { tags: ['E-Mail'], summary: 'Vorlagen inkl. Standard', responses: { 200: out('OK') } },
  post: { tags: ['E-Mail'], summary: 'Vorlage anlegen', responses: { 201: out('Erstellt') } },
};
paths['/api/email/templates/{id}'] = {
  put: { tags: ['E-Mail'], summary: 'Vorlage ändern', parameters: [p('id')], responses: { 200: out('OK') } },
  delete: { tags: ['E-Mail'], summary: 'Vorlage löschen', parameters: [p('id')], responses: { 200: out('OK') } },
};
paths['/api/email/log'] = {
  get: {
    tags: ['E-Mail'],
    summary: 'Versandprotokoll (mit Öffnungs-Tracking, falls aktiv)',
    description: 'Liefert je Eintrag `tracked` (Tracking war aktiv), `opened_at` und `open_count`. Der Tracking-Token wird nie ausgeliefert. Öffnungen sind nur ein Hinweis („vermutlich geöffnet“).',
    parameters: [
      { name: 'entity', in: 'query', schema: { type: 'string', example: 'invoice' }, description: 'Nur Einträge dieser Belegart' },
      { name: 'entity_id', in: 'query', schema: { type: 'integer' }, description: 'Nur Einträge dieses Belegs' },
    ],
    responses: { 200: out('OK'), 400: ERR('Ungültige entity_id') },
  },
};
paths['/api/email/test'] = {
  post: {
    tags: ['E-Mail'],
    summary: 'Testmail senden',
    description: 'SMTP-Server im internen Netz werden nur mit Freigabe (`BELEGBAUM_OUTBOUND_ALLOW`) kontaktiert.',
    responses: { 200: out('OK (Status sent/simulated/failed)') },
  },
};

/* --- Zwei-Faktor --- */
paths['/api/2fa/status'] = { get: { tags: ['Sicherheit'], summary: '2FA-Status', responses: { 200: out('OK') } } };
paths['/api/2fa/setup'] = {
  post: {
    tags: ['Sicherheit'],
    summary: '2FA einrichten (QR/Secret)',
    description: 'Ist 2FA bereits aktiv, nur mit gültigem aktuellem Code (`token`). Alle /api/2fa-Endpunkte: nicht per API-Token.',
    responses: { 200: out('OK'), 400: ERR('Code fehlt oder ist ungültig'), 403: ERR('Per API-Token nicht erlaubt'), 429: ERR('Zu viele Fehlversuche') },
  },
};
paths['/api/2fa/enable'] = { post: { tags: ['Sicherheit'], summary: '2FA aktivieren', responses: { 200: out('OK') } } };
paths['/api/2fa/disable'] = { post: { tags: ['Sicherheit'], summary: '2FA deaktivieren', responses: { 200: out('OK') } } };

/* --- Wechselkurse --- */
paths['/api/exchange-rates'] = {
  get: { tags: ['Finanzen'], summary: 'Wechselkurse auflisten', responses: { 200: out('OK') } },
  post: { tags: ['Finanzen'], summary: 'Wechselkurs speichern', responses: { 201: out('Erstellt') } },
};
paths['/api/exchange-rates/{currency}'] = {
  get: { tags: ['Finanzen'], summary: 'Kurs einer Währung', parameters: [{ name: 'currency', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: out('OK') } },
};
paths['/api/exchange-rates/{id}'] = { delete: { tags: ['Finanzen'], summary: 'Kurs löschen', parameters: [p('id')], responses: { 200: out('OK') } } };

/* --- Öffentliche Beleglinks (ohne Login, Token-basiert) --- */
paths['/api/public/invoice/{token}'] = {
  get: { tags: ['Öffentliche Belege'], summary: 'Rechnung über öffentlichen Link', security: [], parameters: [{ name: 'token', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: out('OK'), 404: ERR('Nicht gefunden') } },
};
paths['/api/public/invoice/{token}/pdf'] = {
  get: { tags: ['Öffentliche Belege'], summary: 'Rechnungs-PDF über öffentlichen Link', security: [], parameters: [{ name: 'token', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'PDF', content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } } } } },
};
paths['/api/public/quote/{token}'] = {
  get: { tags: ['Öffentliche Belege'], summary: 'Angebot über öffentlichen Link', security: [], parameters: [{ name: 'token', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: out('OK'), 404: ERR('Nicht gefunden') } },
};
paths['/api/public/quote/{token}/pdf'] = {
  get: { tags: ['Öffentliche Belege'], summary: 'Angebots-PDF über öffentlichen Link', security: [], parameters: [{ name: 'token', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'PDF', content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } } } } },
};
paths['/api/public/quote/{token}/approve'] = {
  post: { tags: ['Öffentliche Belege'], summary: 'Angebot über öffentlichen Link annehmen (E-Signatur)', description: 'Nur aus Entwurf/versendet/angesehen, vor Ablauf von `valid_until`, nicht nach Umwandlung und nur einmal (sonst 400); protokolliert und archiviert.', security: [], parameters: [{ name: 'token', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: out('Angenommen'), 400: ERR('Nicht (mehr) annehmbar') } },
};

paths['/api/public/track/{token}.gif'] = {
  get: {
    tags: ['Öffentliche Belege'],
    summary: 'Zähl-Pixel für das E-Mail-Öffnungs-Tracking',
    description: 'Liefert immer dasselbe 1×1-GIF (auch bei unbekanntem Token). Bei bekanntem Token werden `opened_at` (einmalig) und `open_count` (max. 1000) im Versandprotokoll gesetzt. Speichert weder IP noch User-Agent und ändert nie den Belegstatus. Wird nur in Mails eingebettet, wenn `track_email_opens` aktiv und `BELEGBAUM_PUBLIC_URL` gesetzt ist.',
    security: [],
    parameters: [{ name: 'token', in: 'path', required: true, schema: { type: 'string', pattern: '^[a-f0-9]{32}$' } }],
    responses: { 200: { description: '1×1-GIF', content: { 'image/gif': { schema: { type: 'string', format: 'binary' } } } } },
  },
};

/* --- Betrieb: Datensicherung (nur Instanz-Admins) --- */
const backupName = { name: 'name', in: 'path', required: true, description: 'Dateiname, z. B. belegbaum-20260928-164500-manual.tar.gz', schema: { type: 'string' } };
const restoreConfirm = {
  type: 'object',
  required: ['password'],
  properties: { password: { type: 'string', description: 'Passwort des angemeldeten Admins' }, totp: { type: 'string', description: '2FA-Code, falls aktiviert' } },
};
const ADMIN_ONLY = ERR('Nur für Instanz-Administratoren');
paths['/api/backups'] = {
  get: { tags: ['Betrieb'], summary: 'Backups auflisten (inkl. pg_dump-Versionsprüfung)', responses: { 200: out('Liste'), 403: ADMIN_ONLY } },
  post: { tags: ['Betrieb'], summary: 'Backup jetzt erstellen (Datenbank + Anhänge)', responses: { 201: out('Erstellt'), 403: ADMIN_ONLY, 409: ERR('Es läuft bereits ein Backup/Restore') } },
};
paths['/api/backups/restores'] = {
  get: { tags: ['Betrieb'], summary: 'Verlauf der Wiederherstellungen', responses: { 200: out('Liste'), 403: ADMIN_ONLY } },
};
paths['/api/backups/restore-upload'] = {
  post: {
    tags: ['Betrieb'],
    summary: 'Instanz aus hochgeladener Backup-Datei wiederherstellen',
    description: 'Überschreibt alle Mandanten. Vorher wird automatisch ein Sicherheits-Backup angelegt; während des Restores antwortet die API mit 503.',
    requestBody: {
      required: true,
      content: { 'multipart/form-data': { schema: { type: 'object', required: ['file', 'password'], properties: { file: { type: 'string', format: 'binary' }, ...restoreConfirm.properties } } } },
    },
    responses: { 200: out('Wiederhergestellt'), 400: ERR('Ungültiges Archiv'), 403: ERR('Passwort falsch / kein Admin'), 409: ERR('Backup aus neuerer Version oder Vorgang läuft'), 413: ERR('Datei zu groß') },
  },
};
paths['/api/backups/{name}/download'] = {
  get: { tags: ['Betrieb'], summary: 'Backup herunterladen', parameters: [backupName], responses: { 200: { description: 'tar.gz', content: { 'application/gzip': { schema: { type: 'string', format: 'binary' } } } }, 404: ERR('Nicht gefunden') } },
};
paths['/api/backups/{name}/impact'] = {
  get: {
    tags: ['Betrieb'],
    summary: 'Was ein Zurückspielen dieser Sicherung verwerfen würde',
    description: 'Je Firma die Kettenglieder und Archivversionen, die nach der Sicherung entstanden sind und beim Zurückspielen fehlen würden, dazu die Benutzer, die erst danach angelegt wurden (sie bleiben im Sicherheits-Backup). `abweichend: true` heißt: die Kette weicht von der der Sicherung ab, die Zahl ist eine Obergrenze. `lost` ist `null`, wenn die Sicherung keinen Kettenstand trägt (ältere Sicherungen).',
    parameters: [backupName],
    responses: { 200: out('{ data: { lost: { firmen: [{ company_id, name, chain_links, archive_versions, abweichend }], benutzer: [{ id, email }] } | null } }'), 403: ADMIN_ONLY, 404: ERR('Nicht gefunden') },
  },
};
paths['/api/backups/{name}/restore'] = {
  post: {
    tags: ['Betrieb'],
    summary: 'Instanz aus vorhandenem Backup wiederherstellen',
    description: 'Überschreibt alle Mandanten. Vorher wird automatisch ein Sicherheits-Backup angelegt; der Restore wird in der GoBD-Kette jeder Firma protokolliert.',
    parameters: [backupName],
    requestBody: jsonBody(restoreConfirm, true),
    responses: { 200: out('Wiederhergestellt'), 400: ERR('Ungültiges Archiv'), 403: ERR('Passwort falsch / kein Admin'), 404: ERR('Nicht gefunden'), 409: ERR('Backup aus neuerer Version oder Vorgang läuft') },
  },
};
paths['/api/monitoring/status'] = {
  get: { tags: ['Betrieb'], summary: 'Systemstatus: Version, DB/Pool, Scheduler, letztes Backup, offene Fehler, Sentry', responses: { 200: out('OK'), 403: ADMIN_ONLY } },
};
paths['/api/monitoring/errors'] = {
  get: {
    tags: ['Betrieb'],
    summary: 'Gruppierte Serverfehler (Fehler-Tracking)',
    parameters: [q('resolved', '0 = offen (Standard), 1 = erledigt, all = alle'), q('limit', 'Seitengröße', { type: 'integer' }), q('offset', 'Versatz', { type: 'integer' })],
    responses: { 200: out('Liste { data, total, limit, offset }'), 403: ADMIN_ONLY },
  },
  delete: { tags: ['Betrieb'], summary: 'Erledigte Fehlereinträge löschen', responses: { 200: out('Gelöscht'), 403: ADMIN_ONLY } },
};
paths['/api/monitoring/errors/{id}'] = {
  get: { tags: ['Betrieb'], summary: 'Fehlereintrag inkl. Stacktrace', parameters: [p('id')], responses: { 200: out('OK'), 404: ERR('Nicht gefunden') } },
};
paths['/api/monitoring/errors/{id}/resolve'] = {
  post: { tags: ['Betrieb'], summary: 'Fehlereintrag als erledigt markieren (tritt er erneut auf, wird er wieder geöffnet)', parameters: [p('id')], responses: { 200: out('OK'), 404: ERR('Nicht gefunden') } },
};
paths['/api/backups/{name}'] = {
  delete: { tags: ['Betrieb'], summary: 'Backup löschen (nicht bei Sicherheits-Backups vor einem Restore)', parameters: [backupName], responses: { 200: out('Gelöscht'), 404: ERR('Nicht gefunden'), 409: ERR('Nicht löschbar') } },
};

/* --- Push-Geräte der Mobile App (ADR-0012) --- */
const PUSH_EVENTS = ['payment_received', 'quote_accepted', 'invoice_overdue', 'einvoice_received'];
schemas.PushDevice = {
  type: 'object',
  description: 'Registriertes Gerät einer App-Sitzung. Das Gerätetoken wird nie ausgeliefert.',
  properties: {
    id: { type: 'integer' },
    platform: { type: 'string', enum: ['android', 'ios'] },
    locale: { type: 'string', enum: ['de', 'en'] },
    events: { type: 'array', items: { type: 'string', enum: PUSH_EVENTS }, description: 'Am Gerät eingeschaltete Ereignisse' },
    created_at: { type: 'string', format: 'date-time' },
    last_seen_at: { type: 'string', format: 'date-time' },
  },
};
const PUSH_NOTE =
  'Nur mit App-Sitzung (Zugriffs-JWT der App, ADR-0010), nie per API-Token. Push läuft nur, wenn der Server `BELEGBAUM_FCM_CREDENTIALS` kennt; ' +
  'ohne läuft die Registrierung trotzdem, es wird nur nichts gesendet. Empfänger sind Geräte aktiver Sitzungen von Mitgliedern mit Leserecht ' +
  'auf das Modul des Ereignisses; die Nachricht enthält nur das Ereignis, die Firma und IDs (`event`, `company_id`, `entity`, `id`).';
paths['/api/devices'] = {
  get: {
    tags: ['Push'],
    summary: 'Gerät dieser App-Sitzung (ohne Token)',
    description: PUSH_NOTE,
    responses: { 200: out('Geräte der Sitzung', list(ref('PushDevice'))), 403: ERR('Keine App-Sitzung oder API-Token') },
  },
  post: {
    tags: ['Push'],
    summary: 'Gerät für Push registrieren oder das FCM-Token erneuern',
    description:
      PUSH_NOTE +
      ' Eine Sitzung hat höchstens ein Token; ein Token gehört immer nur einer Zeile (anderes Konto auf demselben Gerät übernimmt es). ' +
      'Höchstens 10 Geräte je Konto, die am längsten ungenutzten fallen zuerst weg.',
    requestBody: jsonBody(
      {
        type: 'object',
        required: ['fcm_token'],
        properties: {
          fcm_token: { type: 'string', description: 'FCM-Registrierungstoken des Geräts' },
          platform: { type: 'string', enum: ['android', 'ios'], default: 'android' },
          locale: { type: 'string', enum: ['de', 'en'], description: 'Sprache der Nachrichten; Standard: Sprache des Kontos' },
          events: { type: 'array', items: { type: 'string', enum: PUSH_EVENTS }, description: 'Eingeschaltete Ereignisse; Standard: alle' },
        },
      },
      true
    ),
    responses: { 201: out('Registriert', one(ref('PushDevice'))), 400: ERR('Ungültiges Token, Ereignis, Sprache oder Plattform'), 403: ERR('Keine App-Sitzung oder API-Token') },
  },
};
paths['/api/devices/{id}'] = {
  put: {
    tags: ['Push'],
    summary: 'Ereignisse und Sprache des eigenen Geräts ändern',
    description: PUSH_NOTE,
    parameters: [p('id')],
    requestBody: jsonBody({ type: 'object', properties: { locale: { type: 'string', enum: ['de', 'en'] }, events: { type: 'array', items: { type: 'string', enum: PUSH_EVENTS } } } }),
    responses: { 200: out('Geändert', one(ref('PushDevice'))), 400: ERR('Ungültiges Ereignis oder ungültige Sprache'), 404: ERR('Gerät nicht gefunden (oder zu einer anderen Sitzung)') },
  },
  delete: {
    tags: ['Push'],
    summary: 'Gerät abmelden',
    description: PUSH_NOTE,
    parameters: [p('id')],
    responses: { 200: out('Abgemeldet', ref('Ok')), 404: ERR('Gerät nicht gefunden (oder zu einer anderen Sitzung)') },
  },
};

/* --- Rollen & Rechte --- */
const PERM_MODULES = ['invoices', 'quotes', 'clients', 'products', 'payments', 'expenses', 'projects', 'reports', 'exports', 'audit', 'admin'];
const LEVEL = { type: 'string', enum: ['none', 'read', 'write'] };
schemas.Role = { type: 'string', enum: ['owner', 'admin', 'member', 'accountant', 'viewer'], description: 'Rolle in der Firma (Preset der Modulrechte)' };
schemas.ModulePermissions = {
  type: 'object',
  description: 'Effektive Rechte je Modul (none/read/write)',
  properties: Object.fromEntries(PERM_MODULES.map((m) => [m, LEVEL])),
};
schemas.PermissionOverrides = {
  type: 'object',
  description: 'Abweichungen vom Rollen-Preset. Nicht erlaubt: Modul `admin`; bei `owner`/`admin` wirkungslos; `viewer` höchstens `read`.',
  properties: Object.fromEntries(PERM_MODULES.filter((m) => m !== 'admin').map((m) => [m, LEVEL])),
  additionalProperties: false,
};
schemas.TeamMember = {
  type: 'object',
  properties: {
    id: { type: 'integer', description: 'Benutzer-ID' },
    email: { type: 'string' },
    name: { type: 'string' },
    role: ref('Role'),
    permissions: { allOf: [ref('PermissionOverrides')], nullable: true },
    effective_permissions: ref('ModulePermissions'),
    created_at: { type: 'string', format: 'date-time' },
  },
};
schemas.TeamMemberInput = {
  type: 'object',
  required: ['email'],
  properties: {
    email: { type: 'string' },
    name: { type: 'string' },
    role: { allOf: [ref('Role')], default: 'member' },
    permissions: { allOf: [ref('PermissionOverrides')], nullable: true },
  },
};

/** Pfad-Präfix → Modul, dessen Recht verlangt wird (GET/HEAD = read, sonst write). */
const MODULE_BY_PREFIX = [
  ['/api/invoices', 'invoices'], ['/api/dunning', 'invoices'], ['/api/recurring-quotes', 'quotes'], ['/api/recurring-expenses', 'expenses'],
  ['/api/recurring', 'invoices'], ['/api/quotes', 'quotes'], ['/api/client-groups', 'clients'], ['/api/clients', 'clients'],
  ['/api/products', 'products'], ['/api/payments', 'payments'], ['/api/banks', 'payments'], ['/api/expenses', 'expenses'],
  ['/api/vendors', 'expenses'], ['/api/projects', 'projects'], ['/api/tasks', 'projects'], ['/api/time', 'projects'],
  ['/api/reports', 'reports'], ['/api/exports', 'exports'], ['/api/import', 'exports'], ['/api/audit', 'audit'],
  ['/api/gateways', 'admin'], ['/api/email', 'admin'], ['/api/api-tokens', 'admin'], ['/api/webhooks', 'admin'],
  ['/api/einvoice-inbox', 'admin'], ['/api/custom-fields', 'admin'], ['/api/exchange-rates', 'invoices'],
];
/** Hier ist Lesen für jeden Angemeldeten frei; nur Schreiben verlangt das Modulrecht. */
const READ_OPEN = ['/api/custom-fields', '/api/exchange-rates'];
const OPEN_PREFIXES = ['/api/auth', '/api/public', '/api/portal', '/api/pay', '/api/health', '/api/ready', '/api/metrics', '/api/openapi'];
for (const [path, ops] of Object.entries(paths)) {
  if (OPEN_PREFIXES.some((x) => path.startsWith(x))) continue;
  const hit = MODULE_BY_PREFIX.find(([prefix]) => path === prefix || path.startsWith(prefix + '/'));
  for (const [method, op] of Object.entries(ops)) {
    if (!op || typeof op !== 'object' || !op.responses || (op.security && op.security.length === 0)) continue;
    const level = method === 'get' ? 'read' : 'write';
    if (hit && !op['x-required-permission'] && !(level === 'read' && READ_OPEN.includes(hit[0]))) op['x-required-permission'] = { module: hit[1], level };
    if (!op.responses[403]) op.responses[403] = ERR('Keine Berechtigung (Rolle bzw. Modulrecht fehlt)');
  }
}

/** `updated_at` an den synchronisierten Modellen (Stand für `If-Match` und `updated_since`). */
for (const name of ['Client', 'Invoice', 'Quote', 'Expense', 'TimeEntry', 'Task', 'Project', 'Product']) {
  const schema = schemas[name];
  const target = schema.allOf ? schema.allOf[schema.allOf.length - 1] : schema;
  target.properties = {
    ...target.properties,
    updated_at: { type: 'string', readOnly: true, description: 'Stand des Datensatzes; unverändert als `If-Match` bzw. `expected_updated_at` zurückschicken' },
  };
}

const spec = {
  openapi: '3.0.3',
  info: {
    title: 'Belegbaum API',
    version: '1.0.0',
    description:
      'REST-API der Belegbaum Buchhaltungs- & Rechnungssoftware. Authentifizierung per JWT (HttpOnly-Cookie oder `Authorization: Bearer <token>`) oder API-Token (`X-Api-Token: blb_…`). Die aktive Firma kann über den Header `X-Company-Id` gewählt werden.\n\n' +
      '**Periodensperre (GoBD):** Buchungen bis einschließlich `lock_date` der Firma sind unveränderlich – Änderungsversuche liefern HTTP 423.\n\n' +
      '**Browser-Schutz:** Schreibende Anfragen mit Anmelde-Cookie, die ein Browser von einer fremden Website sendet (`Sec-Fetch-Site: cross-site`/`same-site`), ' +
      'lehnt die API mit HTTP 403 ab (CSRF-Schutz); Anfragen mit API-Token oder `Authorization`-Header sind nicht betroffen. Schreibende Anfragen mit Körper ' +
      'müssen JSON (`application/json`) oder `multipart/form-data` senden, sonst HTTP 415. Unerwartete Serverfehler ' +
      'liefern nur `{ error: "Interner Serverfehler", request_id }`. Öffentliche Beleglinks (`/api/public`) sind je IP begrenzt (HTTP 429 mit `Retry-After`). ' +
      'Diese Spezifikation ist in Produktion nur angemeldet abrufbar.\n\n' +
      '**Rollen & Rechte:** Jede Mitgliedschaft hat eine Rolle (`owner`, `admin`, `member`, `accountant`, `viewer`) als Preset und optional ' +
      'Overrides je Modul (`none`/`read`/`write`). Lesen (GET/HEAD) braucht `read`, alles andere `write`, sonst HTTP 403. ' +
      'Operationen nennen ihr Modul in `x-required-permission`. Das Modul `admin` (Einstellungen, API, Webhooks, E-Mail, Zahlungsanbieter, ' +
      'Zusatzfelder anlegen) haben nur `owner`/`admin`. Suche und Dashboard liefern nur Bereiche mit Leserecht; Anhänge folgen dem Modul ihrer Entität. ' +
      'API-Tokens handeln mit der aktuellen Rolle und den Overrides ihres Erstellers in der Token-Firma (Herabstufung wirkt sofort; ' +
      'ist der Ersteller kein Mitglied mehr, antwortet die API mit 401). Die Rolle `owner` wird per Token nie vergeben, Backups/Monitoring sind per Token gesperrt. ' +
      '`viewer` kann keine neuen Firmen anlegen. Firmen ganz ohne Mitgliedschaftseinträge (Altdaten) gehören `companies.user_id` als `owner`. Rolle und Rechte liefert `GET /api/auth/me`.',
  },
  servers: [{ url: '/', description: 'Aktuelle Instanz' }],
  tags: [
    { name: 'Auth' },
    { name: 'Abgleich' },
    { name: 'Push' },
    { name: 'Kunden' },
    { name: 'Produkte' },
    { name: 'Rechnungen' },
    { name: 'Angebote' },
    { name: 'Zahlungen' },
    { name: 'Zahlungsanbieter' },
    { name: 'Ausgaben' },
    { name: 'Projekte' },
    { name: 'Lieferanten' },
    { name: 'Kundenportal' },
    { name: 'Auswertungen' },
    { name: 'Automatisierung' },
    { name: 'Einstellungen' },
    { name: 'Export & Import' },
    { name: 'Team & Mandanten' },
    { name: 'Archiv & GoBD' },
    { name: 'Anhänge' },
    { name: 'Zusatzfelder' },
    { name: 'E-Mail' },
    { name: 'Sicherheit' },
    { name: 'Finanzen' },
    { name: 'Aufgaben' },
    { name: 'Zeiterfassung' },
    { name: 'Öffentliche Belege' },
    { name: 'Betrieb' },
  ],
  security: [{ bearerAuth: [] }, { apiToken: [] }],
  paths,
  components: {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      apiToken: { type: 'apiKey', in: 'header', name: 'X-Api-Token' },
    },
    schemas,
  },
};

module.exports = spec;
