// English texts of the project page; the keys match de.mjs.
export default {
  lang: 'en',
  title: 'Belegbaum: self-hosted invoicing for Germany, no subscription',
  description:
    'Free, open source invoicing for small businesses in Germany: quotes, invoices, XRechnung and ZUGFeRD e-invoices. Runs on your own server, no subscription.',
  skip: 'Skip to content',
  products: 'DatLippi and products',
  copy: 'Copy',
  copied: 'Copied',
  nav: { label: 'Main menu', features: 'Features', guides: 'Guides (German)', manual: 'Manual (German)', other: 'DE', otherLabel: 'Deutsche Version' },
  hero: {
    title: 'All your paperwork on one tree.',
    text: 'Quotes, invoices and e-invoices for small businesses in Germany. Belegbaum runs on your own server. It is open source and needs no subscription.',
    install: 'Install Belegbaum',
    source: 'Source code on GitHub',
    status: (version) => `Beta, version ${version}. Free under the MIT licence.`,
    tree: {
      label: 'Drawing of a tree with documents on its branches: quote, invoice, e-invoice, payment, receipt, expense and reminder',
      leaves: [
        ['Quote', '€890.00'], ['Reminder', '€5.00'], ['Invoice', '€1,428.00'], ['Expense', '€64.90'],
        ['E-invoice', '€3,570.00'], ['Receipt', '€12.50'], ['Payment', '€600.00'],
      ],
    },
    picture: 'Belegbaum dashboard with revenue, open invoices and next steps',
  },
  areas: [
    {
      id: 'sales',
      title: 'Sales: from quote to e-invoice',
      text: [
        'Your client accepts the quote online, with a signature if you want one. You convert it into an invoice and send it as a ZUGFeRD PDF, which opens like any other PDF. For public authorities you can download an XRechnung.',
      ],
      list: [
        'Down-payment and final invoices, discounts, credit notes',
        'Recurring invoices, created on schedule',
        'Small businesses under § 19 UStG (preview, not reviewed by a tax adviser)',
      ],
      picture: 'Paid invoice with line items, VAT and the button for the ZUGFeRD PDF',
    },
    {
      id: 'finance',
      title: 'Finance: see who still has to pay',
      text: [
        'Upload your bank statement as CAMT.053 or CSV. Belegbaum suggests the matching invoice for each payment and names the reason. Nothing is booked until you confirm.',
        'For overdue invoices, dunning suggests the next level. You set the deadlines, fees and late-payment interest.',
      ],
      list: [
        'Read e-invoices from vendors, as a file or from a mailbox',
        'Expenses with receipts, photographed with your phone',
        'DATEV export (preview, not reviewed by a tax adviser)',
      ],
      picture: 'Dunning with one overdue invoice, days overdue, next level and fee',
    },
    {
      id: 'work',
      title: 'Work: bill your hours directly',
      text: [
        'Start the timer or enter the time later. Tick the open hours and Belegbaum turns them into a draft invoice, with the service period already filled in.',
      ],
      list: ['Projects with hourly rate and budget', 'Tasks as a list or a board'],
      picture: 'Time tracking with a timer and three open entries of one project',
    },
    {
      id: 'system',
      title: 'System: an archive that shows changes',
      text: [
        'Every change to a document goes into the archive as a new version, linked to the previous one by a hash. The check shows whether anything was altered later. You can lock months you have closed.',
        'This makes tampering harder but does not rule it out: anyone with administrator rights on the database can bypass the protection.',
      ],
      list: [
        'Export for tax audits, template for the Verfahrensdokumentation (process documentation)',
        'Backup and restore in the interface',
        'Several companies, rights per area, two-factor sign-in',
      ],
      picture: 'Archive with confirmed integrity and the hash of the latest chain link',
    },
  ],
  limits: {
    title: 'What to know before you start',
    items: [
      ['Belegbaum is a beta', 'It has not been proven in long-term use. One person develops it with the help of AI tools.'],
      ['It does not replace accounting', 'For profit statements, VAT returns and annual accounts you still need accounting software or a tax adviser.'],
      ['It is not certified', 'Nobody guarantees that your documents meet every rule. Ask your tax adviser whether it suits your business before you rely on it.'],
      ['You look after the server', 'That includes setup, updates and a copy of the backups in another place.'],
      ['PEPPOL is missing', 'E-invoices go out as a file or by email, and come in as a file or from a mailbox.'],
    ],
  },
  guides: {
    title: 'Guides in German',
    items: [
      ['anleitungen/e-rechnung-ohne-abo/', 'E-Rechnung ohne Abo', 'When you have to write e-invoices, and what you need for it.'],
      ['anleitungen/xrechnung-oeffnen/', 'XRechnung öffnen', 'You received an XML file and want to read it.'],
      ['anleitungen/e-rechnung-kleinunternehmer/', 'E-Rechnung für Kleinunternehmer', 'What small businesses under § 19 UStG must and need not do.'],
      ['anleitungen/kleinunternehmer-umsatzgrenze/', 'Umsatzgrenze für Kleinunternehmer', 'When a small business under § 19 UStG has to start charging VAT.'],
      ['anleitungen/unbezahlte-rechnung/', 'Kunde zahlt Rechnung nicht', 'Sample texts for reminders, plus default interest and the €40 flat fee.'],
      ['anleitungen/rechnungsprogramm-wechseln/', 'Rechnungsprogramm wechseln', 'What to save before you cancel your old invoicing program, and how open invoices keep their number.'],
      ['anleitungen/rechnungsprogramme-vergleich/', 'Rechnungsprogramme im Vergleich', 'Belegbaum next to Lexware Office, sevdesk, Papierkram and FastBill, including what Belegbaum lacks.'],
      ['anleitungen/camt-053-oeffnen/', 'CAMT.053 öffnen', 'What a bank statement in XML contains, and how to match payments to invoices.'],
      ['handbuch/', 'Handbuch', 'The manual: eleven chapters with pictures, from company details to closing the month.'],
    ],
  },
  install: {
    title: 'Install Belegbaum',
    try: {
      title: 'Try it on your computer',
      text: 'You need Docker with Compose, Git and OpenSSL. Then open <a href="http://127.0.0.1:3000">127.0.0.1:3000</a> and create your account.',
    },
    server: {
      title: 'On your own server',
      text: 'You need a Linux server with 1 GB of RAM, Docker, Git, OpenSSL and an address of your own. Run the commands as root; they also set up HTTPS. You create the first account in the browser with the setup code it shows.',
      more: 'Server setup step by step (German)',
    },
    download: (version) => `Download version ${version}`,
    downloadText: 'Source code and changes are on GitHub.',
    feedback: 'Report a bug or an idea',
  },
  footer: { imprint: 'Imprint (German)', privacy: 'Privacy (German)', license: 'MIT licence', security: 'Report a vulnerability', label: 'Footer', note: 'Belegbaum is software, not tax or legal advice.' },
};
