# Changelog

Notable changes to Belegbaum. Every version has a tag and a
[release on GitHub](https://github.com/DatLippi/belegbaum/releases); `main` may already contain more. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Version 0.9.0 was never published as a release.

## Unreleased

### Before you update

- Migration 0071 stores unit prices and product prices with up to six decimals. Existing prices keep their value.

### Added

- **Unit prices with up to six decimals**, for example 1,000 screws at €0.125: in products, client group prices, quotes, invoices and recurring
  templates, and on the PDF, in the e-invoice, in the portal and over the API. Prices in whole cents look as before.

### Fixed

- **A unit price with more than two decimals gave different amounts.** It was stored with two decimals, while the amount was calculated with all of them: an
  invoice showed 1,000 × 0.13 = 125.00, and a credit note for it, or an invoice made from such a quote, came to 130.00. Amounts are now always calculated with the
  price that is stored. Credit notes, converted quotes and corrections of older documents keep the billed amount. "Check after the update" names the
  documents concerned. API clients can send `price_as_given` with an item to have a rounded price taken literally. More than four decimals in a quantity and three in a discount or tax rate are now also rounded before the calculation, not after it.
- **A credit note for a paid invoice reduced the advance VAT return too early.** With VAT calculated on supplies, it counted in the month of the credit note, even if the
  money was paid back later or not at all. The paid part now counts on the day of the refund (UStAE 17.1 (2) sentence 3), the unpaid part still with the credit note. Record
  refunds as a payment on the credit note. The VAT report and the DATEV export keep the date of the credit note and now name the credit notes concerned. "Check after the
  update" lists those from before.

## 0.18.0 – beta (2027-01-02)

### Before you update

- On a server of your own, an instance with `BELEGBAUM_OFFLINE=0` in its `instanz.env` (created with `--online`) gets access to the internet with this update. Before, the
  setting alone had no effect, and reminders that failed until now may go out. To keep it closed, run `deploy/belegbaum-host offline <name>` after `git pull` and before `update`.
- If you added a network to `deploy/instance.compose.yml` by hand for that, undo it before `git pull` (`git checkout deploy/instance.compose.yml`); otherwise
  every instance on the server keeps its access to the internet.
- If such an instance uses a mail server on the same machine, allow it with `BELEGBAUM_OUTBOUND_ALLOW=<its name>` in `instanz.env`: the server's own public address now counts as internal there.
- Migration 0070 adds the settings for the turnover warning. It changes no existing data.

### Added

- **Warning before the turnover limits of a small business.** While the exemption of § 19 UStG applies, the dashboard warns from 80% of €25,000 and €100,000 and
  once you are above them, and says what applies from then on. It counts payments on the day they arrive, without VAT, dunning fees, sales from the asset
  register and services taxable abroad. Enter under "In business since" when you started: in the first year, €25,000 applies at once. Belegbaum only knows payments entered
  in it and changes no setting by itself. You can switch the warning off in the settings. Preview, not reviewed by a tax adviser:
  [`docs/tutorial.md`](docs/tutorial.md#kleinunternehmer-im-einzelnen) (German).
- **An instance that sends mail, with one command.** On a server of your own, `deploy/belegbaum-host setup … --online` or `new … --online` is now enough. Only this one
  instance gets access to the internet; its database and the other instances stay without. `belegbaum-host online <name>` and `offline <name>` switch an existing instance.
  Internal addresses stay blocked as targets, now including the public address of the server itself (new setting `BELEGBAUM_OUTBOUND_BLOCK`):
  [`docs/selbst-hosten.md`](docs/selbst-hosten.md#rechnungen-per-mail-verschicken) (German).
- **Encrypted backup at a second place, tested every week.** On a server of your own, `deploy/belegbaum-host offsite setup <place>` backs up database, attachments and
  settings of every instance each night, to any server with SSH, S3 storage, a restic REST server or a mounted drive. Every Sunday it restores the latest backup into a
  throwaway database and checks the hash chain and the archive there. If a backup or a test fails or is overdue, or the key does not fit, the instance admins are told.
  `offsite restore` brings an instance back on a new server with nothing but the backup and the key. Keep that key outside the server:
  [`docs/selbst-hosten.md`](docs/selbst-hosten.md#sicherung-an-einen-zweiten-ort) (German).
- **Firefox and the engine of Safari are checked with every change.** Ten journeys, from creating the account to the client who opens the invoice in the portal,
  run automatically in Firefox and WebKit: on desktop and phone width, with the browser set to German and to English (`npm run test:browsers`). WebKit
  on Linux is not Safari on an iPhone; what remains untested is in [`docs/betrieb.md`](docs/betrieb.md#kompatibilität) (German).
- **Two more guides in German:** when a small business has to start charging VAT
  ([`kleinunternehmer-umsatzgrenze.md`](docs/anleitungen/kleinunternehmer-umsatzgrenze.md)) and what to do about an unpaid invoice, with sample texts
  ([`unbezahlte-rechnung.md`](docs/anleitungen/unbezahlte-rechnung.md)).
- **A comparison with other invoicing programs, in German:** prices and functions of Lexware Office, sevdesk, Papierkram and FastBill next to Belegbaum, each
  with its source and date, and what Belegbaum lacks: [`rechnungsprogramme-vergleich.md`](docs/anleitungen/rechnungsprogramme-vergleich.md).

### Fixed

- **A credited deposit was still deducted in full from the final invoice.** The client got the money back twice, and the final invoice asked for too little, VAT
  included. Now only the part that was not credited is deducted. A deposit credited in full, or with a credit note still in draft, is no longer offered, is refused
  with a message and is left out when a quote is converted. Once a deposit has been applied, its credit note can no longer be changed, cancelled or reactivated.
  The advance VAT return counts a credit note for a deposit at the latest with the final invoice, even if it was offset instead of paid out.
  "Check after the update" names the final invoices concerned.
- **Default interest was also charged on the dunning fee.** From the second reminder on, it was calculated on the open amount including the fee, which made it
  a few cents too high (€7.62 instead of €7.57 in one case). Now it is charged only on what is open of the invoice itself. A part payment counts towards the invoice
  first and the fee last, in favour of the client. "Check after the update" names the invoices concerned.
- **The first dunning notice charged a fee without saying so.** The built-in texts now name every fee that is added, in German and English, and none if the fee is 0 or the
  invoice lies in a locked period. Your own templates stay as they are; put the new placeholder `{{reminder.fee_text}}` into them for the same sentence. `{{reminder.fee}}`
  now shows 0.00 where no fee is added.
- **After a credit note for a deposit, a new deposit was refused.** The credited part now counts as open again for the quote, once the credit note has been issued. A
  dunning fee on a deposit no longer takes up part of the quote. If the amount has been used for another deposit, the credit note can no longer be cancelled or lowered.
  A new deposit is split over the tax rates by what is still open of each.
- **A deposit whose unit price had more than two decimals was deducted with another amount than billed.** €130 instead of €125 for 1,000 units at €0.125, for example.
- **Cash basis report: a refunded deposit for a sold asset stood in the wrong line.** It was deducted from the regular income instead of the proceeds of the sale
  (line 19 of the form); the total income was right. "Check after the update" names the credit notes concerned. Linking such a sale to an asset also respects
  the locked year of the refund.

## 0.17.0 – beta (2027-01-02)

### Before you update

- **Check the amounts you have typed in so far.** Up to 0.16.0, a browser set to English turned "450,50" into 45,050.00, and German browsers, too, could turn
  "1.234,56" into 1.23. This version reads them correctly, but does not change what is stored. Who is affected and how to check:
  [`docs/nach-dem-update.md`](docs/nach-dem-update.md#eingetippte-beträge-vor-0170) (German).
- New companies send e-invoices (ZUGFeRD) from the start. Existing companies keep their setting.
- Emails about failures need `BELEGBAUM_SMTP_HOST`. With a mail server in place they are on after the update; `BELEGBAUM_ALERTS=0` turns them off. With Docker Compose,
  run `git pull` first, otherwise `BELEGBAUM_ALERTS` and `BELEGBAUM_ALERT_DISK_PERCENT` do not reach the program.
- Migration 0069 adds a table for the state of these alerts. It changes no existing data.

### Added

- **Belegbaum reports its own failures.** The instance admins get an email if a backup failed or is too old, the background jobs have stopped, the disk is more than
  80 % full, the hash chain does not verify, or email does not go out. One email per fault, a reminder after a week and then every 30 days, and an all-clear. It
  needs `BELEGBAUM_SMTP_HOST`; without it, faults are on the dashboard and under Settings → System & errors. For monitoring from outside there is `GET /api/health/alerts`.
  New settings: `BELEGBAUM_ALERTS`, `BELEGBAUM_ALERT_DISK_PERCENT`. What it cannot report: [`docs/betrieb.md`](docs/betrieb.md#ausfälle-melden) (German).
- **From the empty installation to the first e-invoice:** the bar at the bottom leads from each step of "Your first invoice" straight to the next one. A script for
  watching a newcomer on this way is in [`docs/erste-rechnung-drehbuch.md`](docs/erste-rechnung-drehbuch.md) (German); an integration test clicks the whole way
  from the empty database to the e-invoice in the mailbox.
- Without a mail server, "Send email" offers the PDF to send by hand and the way to the settings, instead of failing after the text has been written.
- Before issuing, the interface recommends adding bank details if the invoice names no way to pay. The API field `missing_details` stays as it was.
- `GET /api/invoices/{id}/email` says in `mail_server` whether the company has a mail server.
- The invoice form has a second save button at its end.

### Changed

- **New companies send e-invoices from the start:** ZUGFeRD is switched on for them. Existing companies keep their setting (Settings → Company & numbering).
- An empty installation with open registration starts with creating the account, not with the sign-in.
- "Send test email" saves the details in the form first.

### Fixed

- **Amounts with a comma or a thousands separator:** the fields for money, quantities, tax rates and exchange rates read a number according to the language
  of the browser. In an English browser "450,50" became 45,050.00. "1.234,56" became 1.23 in German browsers, too, above all in the items of invoices, quotes and
  recurring templates. Both notations now give the same amount in every browser. For "1.234" Belegbaum asks which number is meant, and nothing is saved until
  that is clear. On iPhones the number pad has no minus sign; enter negative items on another device.
- **Automatic backups did not run if the server was restarted more often than the interval.** They are now due by the age of the last one. After a failure the next attempt
  follows an hour later.
- Verifying the hash chain and the archive no longer loads all entries into memory at once.
- The reminder about missing bank details also appears when the text only looks like a way to pay ("KW12 Lieferung", "Nicht in bar"). It no longer appears
  when the client can pay the invoice online in the client portal. `GET /api/auth/me` and `GET /api/settings/company` name these ways in `online_payment`.
- With `BELEGBAUM_OFFLINE=1`, "Send email" says that this installation sends nothing, instead of advising to set up a mail server.
- Leaving the tutorial while it loads no longer uses up the completion page of "Your first invoice".
- On a slow connection, the highlight of "Show me" no longer covers a dialog that is already open.
- A page that loaded slowly could draw over the page opened after it.
- "Show me" in the tutorial opens the page even if the highlight cannot be loaded.

## 0.16.0 – beta (2027-01-01)

### Before you update

- **Docker Compose: look through your `.env`.** Entries that had no effect so far now apply. Check `BELEGBAUM_SMTP_*`, `BELEGBAUM_REGISTRATION_VERIFY`,
  `BELEGBAUM_SCHEDULER`, the limits, and above all `BELEGBAUM_UPDATE_ON_START`: with `0` this update would run without its check and its backup.
- With a mail server in `.env`, new accounts have to confirm their address. Existing accounts are not affected.
- After the update, a change of the SMTP or IMAP host needs the password again, also through the API.

### Added

- **More mandatory details are checked before issuing:** the company name, the VAT IDs of both sides for EU supplies and for reverse charge with clients in other EU countries
  (§ 14a UStG), and the reason for items at 0 % (§ 14 Abs. 4 Nr. 8 UStG). The API names the same gaps in `missing_details` when a request issues an invoice; it
  refuses nothing. Which detail is checked where: [`docs/architektur.md`](docs/architektur.md#pflichtangaben-auf-der-rechnung) (German).
- The feedback dialog says who reads the message: whoever runs the installation, or the name in `BELEGBAUM_FEEDBACK_NAME`. For bugs in the program it
  links to the public reports on GitHub; the link carries nothing from the installation.
- The templates for Unraid and Coolify have fields for the mail server.
- The PDF of a credit note names the number and date of the invoice it corrects, no longer as the client's order number.

### Changed

- Sign-in, the customer portal, one-time links and the first setup each count failed attempts for themselves, and codes of the second factor are also counted per account.
- Open links end with what they were based on: a reset link when the address or the password changes, an invitation when the person who sent it leaves the company or
  loses the rights for it, portal links when the client gets a new password, all one-time links when a backup is restored.
- With mail confirmation switched on, invitations to new addresses go only through the mail server of the instance (`BELEGBAUM_SMTP_HOST`). The start warns if it is missing.
- A new SMTP or IMAP host needs the password again. Leaving the field empty keeps the stored one only for the same host. This also applies to the API.
- Members without the right for clients see on invoices, quotes and projects only the address and contact details of the client, no notes or custom fields. Client prices and group
  prices also need the right to read products. The same applies to the documents in the archive and the audit export.

### Fixed

- **Stock after deleting or cancelling:** an invoice takes its items out of the stock already as a draft, but deleting the draft or cancelling the invoice did not
  put them back. Now exactly what the document has taken comes back, once, also in bulk actions and when the sample data is removed. A deleted or cancelled credit
  note takes its items out again, and reactivating a cancelled invoice books them again. **Stock that is already wrong is not changed:** after the update, "Check
  after the update" names the products and the difference.
- An invoice with a credit note can only be cancelled after the credit note has been deleted or cancelled (409). Otherwise its amount was taken out of the
  figures twice, and its items would come back twice.
- Saving an invoice at the same moment as somebody cancels it no longer undoes the cancellation.
- **Docker Compose: settings in `.env` that never reached the program.** `docker-compose.yml` left out the mail server (`BELEGBAUM_SMTP_*`), so "forgot password"
  stayed off and no system mail was sent, and also the feedback settings, the setup code, the login lock, most limits and the background jobs. They now apply after
  `git pull` and `docker compose up -d`. Put a password with `$` or `#` in single quotes.
- The first account created with the setup code no longer has to confirm its address by mail. With a mistyped mail server nobody could sign in any more.
- System mails that fail are in the server log with the reason, and the start warns if the sender address is missing.
- **PDFs with many items or long texts:** the table header is repeated on every page, number, quantity and amount stand at the beginning of their item even if its
  description runs over several pages, and the totals are never split. Long notes no longer run into the text below them. Very large amounts and very long
  company names stay in their place. Archived PDFs are unchanged.
- PDFs show what the calculation needs: the discount of a single item below its description, and with several VAT rates the net amount for each rate
  (§ 14 Abs. 4 Nr. 7 UStG), including the part without VAT. Quantities and rates in German PDFs have a decimal comma.
- An invoice that is issued at the same moment as somebody deletes its draft is kept.
- Documents and payments of the same day keep a fixed order in the client view, the customer portal, the statement of account and the CSV exports.

## 0.15.0 – beta (2027-01-01)

### Added

- **Take all your data with you** (Settings → Export & DATEV): one ZIP file with everything of a company: every archived version of the
  invoices and quotes as PDF, receipts and uploads as they arrived, e-invoices, all records as JSON, the main lists as CSV, the cash book, the log with its
  hash chain and a SHA-256 of every file. The page `index.html` in it lists every document and works without Belegbaum and without the
  internet. Passwords and credentials are not included. Only owners and administrators can make the file, and each request is logged. API:
  `POST /api/exports/company`, then `GET` the address it returns.
- **Public demo without sign-in** (`BELEGBAUM_DEMO_MODE=1`, off by default): opening the address shows an invoice of the sample company. Visitors can look at
  everything and change nothing, language and look apply only to their own session. The server creates the sample company itself, without any
  password, and does not start with a database that contains other accounts. Setup: [`docs/betrieb.md`](docs/betrieb.md#vorführung-ohne-anmeldung)
  (German). API: `GET /api/instance` returns `demo_mode`, `POST /api/demo/preferences`.
- **Mails that did not arrive** are at the top of the dashboard: which invoice or reminder, to whom, why in plain words, and "Send again". The note
  disappears once the mail has been accepted or you mark it as settled. Only mails from this version on are listed, earlier ones are in the mail log. API:
  `GET /api/mail-failures`, `POST /api/mail-failures/{id}/settle`.
- **Check the sender address** (Settings → Email / SMTP): reads the SPF, DKIM and DMARC entries of your domain and says what is missing or wrong and who can change it.
  If the answer cannot be certain, it says so, for example for DKIM without its selector. API: `POST /api/email/sender-check`.

### Changed

- Several companies on one installation: an automatic test now calls every API endpoint with the IDs of another company and checks that the answer
  shows nothing of it and that none of its data changes. It runs with every change to the code. It found no gap in the current endpoints.
- Belegbaum needs Node.js 22.2 or newer (before: 22.0). The Docker image already has it.
- **Without a mail server nothing counts as sent any more.** Before, the mail was "simulated", and the invoice was then marked as sent although the client never got it. Now it
  stays a draft; "Issue" still issues it without a mail. API: `POST /api/invoices/{id}/email` then answers `ok: false`.
- The automatic dunning run tries a reminder that failed again about once a day instead of with every run.

### Fixed

- Dunning without a mail server added the fee to the invoice and used up the level, although no reminder was sent. The check after the update names the
  invoices concerned (`fee_not_received`).
- If the mail server refused only some of several addresses of a client, nobody was told. The refused ones are now named.
- Sending several invoices at once counted mails that failed as done, and the webhook `invoice.sent` was called for them too.
- A reminder before the due date that failed was never tried again.
- The invoices by status on the dashboard could change their order from one visit to the next.
- The notice line (`BELEGBAUM_NOTICE`) covered the end of long pages, on phones most of all.

## 0.14.0 – beta (2027-01-01)

### Added

- **Check after the update:** several versions since 0.9.0 corrected errors in calculations, so figures for past months and years can look different.
  The dashboard now says so if documents of yours are affected, and a new page names them with links, what was wrong and what you can do, figures for
  the tax office first. Nothing is converted, and you can mark every point as settled. If you are not affected, you see nothing. Some errors leave
  no trace in the data; they are listed in [`docs/nach-dem-update.md`](docs/nach-dem-update.md) (German). API: `GET /api/reports/update-review`,
  `PUT /api/reports/update-review/{check}`.
- [`docs/musterbetrieb.md`](docs/musterbetrieb.md): an invented business with about 270 transactions in one year, calculated by hand with
  the official source of every rule. A test enters the year through the API and compares dashboard, reports, VAT figures, cash basis
  overview, cash book and DATEV export with it to the cent.
- Expenses in another currency: enter what the bank charged ("Amount in EUR") next to the amount on the document. The expense then counts in
  every report with this amount, the tax in proportion. The filter "Not converted" lists the expenses that still need it. Also in the CSV import
  and export. API: `base_amount`, `GET /api/expenses?rate=missing`.
- Invoices in another currency: the exchange rate can be entered in the form, and also after the invoice was issued or paid. It is not printed on the
  invoice. The credit note of an invoice always gets the same rate. API: `PUT /api/invoices/{id}/exchange-rate`.
- Advance VAT return (preview): expenses in another currency whose tax counts as input tax are named, because only German VAT can be deducted
  there. API: `notices.foreign_input_tax`.
- Tests: random but repeatable sequences of transactions (issue, pay, change or delete a payment, credit, cancel, remind, deposits, foreign currency), after which
  all reports have to agree to the cent. A few run with every change, thousands with `npm run test:sequences`.

### Changed

- The company currency can no longer be changed while there are expenses with a converted amount.
- The demo data from `npm run seed` shows a year of a small business: 19 invoices in the order of their numbers, one of them overdue,
  expenses with receipts, and a filled archive. Before, two months had figures, most of the money was overdue and the archive was empty.

### Fixed

- An issued invoice can no longer be reduced below what has been paid on it (409): the repayment could not be recorded anywhere. Write a credit note
  for the difference. Open items and dashboard now include what clients get back for such invoices from earlier versions. Before, only
  the page of the client and sales by client showed it.
- Cash basis overview (preview): money on a pro forma or cancelled invoice is listed as a payment without an issued invoice, like in the VAT return.
  Before, the overview counted VAT in it that the VAT return did not contain. **VAT and revenue lines can change**, total income stays the same.
- Advance VAT return (preview), small businesses: money back for a deposit is no longer deducted from field 48 while no final invoice exists. The
  deposit itself was not declared there either.
- Report builder, payments: a paid out credit note counts as negative. Before, a refund increased the sum of the payments.
- Invoices in another currency: every document is converted to whole cents once, and its part payments add up to that amount. Before, reports
  could differ by a cent or more. The VAT return names payments without an issued invoice in the company currency.
- A paid invoice can no longer be cancelled: dashboard and profit and loss then left out the money received, while the cash basis overview still
  counted it. Write a credit note instead, or delete a payment recorded by mistake first. **Your figures can change after the update:** if
  you have cancelled paid invoices before, dashboard and profit and loss now count their payments too.
- A payment without a chosen invoice that is higher than the open invoices of the client is no longer cut off silently. Belegbaum names the rest and asks
  whether to record it as a payment without an invoice; it then counts in dashboard, profit and loss, cash basis overview and
  account statement, and can be assigned to an invoice later. API:
  `POST /api/payments` answers 409 with `code: "unallocated"` and records nothing, unless you send `allow_unallocated: true`. The automatic
  allocation only uses invoices in the company currency, and no longer books money on an invoice that a credit note has settled.
- Documents in another currency without an exchange rate no longer count 1:1 in dashboard, profit and loss, expenses by category, sales by client,
  open items and the report builder: 100 USD were taken as 100 EUR. They now count nowhere until you enter the rate or the amount charged, and
  dashboard and reports name them with a link. **Your figures can change after the update**, also for past years. Existing
  entries are not converted. If the document or one of its payments is in a locked period, the rate can no longer be added. API: `skipped` in these reports.
- Invoices and quotes with several tax rates: the VAT is rounded per rate, and the total is the sum of these amounts, as the PDF and the e-invoice
  already showed them. Before, the total was rounded once over all rates, so about one in four such documents could be a cent off
  its own VAT lines. Issued invoices keep their amounts, also when you correct a note
  on them. Quotes and drafts are calculated the new way the next time you save them. In reports, the VAT of an older invoice with a document
  discount and several rates can move by a cent; it now matches its e-invoice.
- Cash basis overview (preview): a dunning fee added after a part payment no longer changes how the earlier payment is split. Before, a few
  euros moved between revenue, VAT and other income, in some cases also in the year before. Part payments cover the invoice first and the
  fee last, as in the VAT return. If you charged a fee on a partly paid invoice, compare the figures with those you have already used.
- Cash discount on an invoice with a dunning fee: the discount reduces only the supply, the fee counts in full, in the cash basis overview and in the
  VAT return on receipts.
- A dunning fee adds one line and exactly its amount to the invoice. Before, all other lines were calculated again from the rounded unit price, which
  could change them for unit prices with three or more decimals.
- E-invoice with a document discount and a return at another tax rate: the discount is spread as on the invoice, so both have the same total.
- Demo data: a service for a German client was invoiced without VAT, and the client in Switzerland was charged German VAT. Now
  only the client in Austria gets invoices with reverse charge. The numbers no longer depend on the year in which the seed runs.

## 0.13.1 – beta (2026-12-30)

### Added

- Reports: profit and loss, VAT, sales by client and expenses by category have a choice of the year. Before, they only showed
  the current one, so on 1 January the figures of the old year would have disappeared from these pages.
- Cash basis overview and asset register say when the official form of a year is not published yet and the line numbers are
  therefore missing. This applies to 2027. The amounts are calculated all the same. New in the API: `form_pending`.

### Changed

- README: the badges show version, license and test status instead of file formats and tools, and the description comes before the film.

### Fixed

- Recurring invoices, quotes and expenses for the 29th, 30th or 31st no longer skip a shorter month. A monthly template
  that started on 31 January continued on 3 March, so the client got no invoice in February, and stayed on the 3rd. Now it runs on the last day of
  the shorter month and on the 31st again after that. Templates that have already moved keep their new day; if yours has, create it again with the
  right start date.
- Time tracking: a timer started shortly after midnight counts for the new day. On servers in UTC the entry got the day before, at
  the turn of the year even the old year.

## 0.13.0 – beta (2026-12-30)

### Added

- Switch from another program: Settings → Import → “legacy invoices” takes over invoices you have already sent, with their original number,
  date, amounts per tax rate and what has been paid. Open ones can be paid, matched with bank transactions and reminded. Their old
  revenue and VAT do not count again in any report or in the DATEV export; payments, cash discounts, dunning fees and credit notes
  after the take-over do. Dunning deadlines count from the day of the take-over at the earliest. The reports name the invoices they leave out. The dry run shows the total, paid and open amounts to compare with the old program.
  There is no PDF or e-invoice for these invoices, because the original is in the old program. Not included: credit notes, line items and the dates
  of earlier payments (`POST /api/import/legacy_invoices`, ADR-0018). The tax treatment is a preview, not reviewed by a tax adviser.
- A guide in German for people who switch from another invoicing program: what to save before you cancel, how long to keep it, and how
  clients, products and invoices move by CSV (`docs/anleitungen/rechnungsprogramm-wechseln.md`).

### Changed

- The film at the top of the README shows the program in its current night-blue look.
- `nodemailer` raised to 11.4.1. Settings for mail servers stay as they are.

### Fixed

- Cash book: a credit note paid out in cash now counts as money paid out (new kind `refund`). Before, it was added to the balance, so the
  cash book showed too much by twice the amount. Existing entries stay as they are. If there are wrong ones, the cash book lists them
  (`misbooked`) and corrects them with counter-entries at the press of a button; changing amount, date or payment method of the
  refund, or deleting it, does the same. A refund for which there
  is not enough cash is refused. If you have already booked a cash count since then, its result stays.
- Account statement (PDF): amounts from 1,000.00 no longer wrap their currency into the next line.
- Dashboard and profit and loss now show a payment in the same month, the month of its payment date. Before, the dashboard used the
  day on which the payment was recorded and left out part payments until the invoice was settled; profit and loss used the month of the
  invoice. Figures for past months can change; documents, payments and the hash chain stay as they are. Payments that no longer
  have an invoice now count in both. Because revenue is now made of payments, it needs the read right for payments in addition to the one
  for invoices; without it the dashboard shows no revenue and profit and loss is refused.
- `PUT /api/payments/{id}` no longer turns refunds into income: a payment on a credit note can neither be taken off its document nor be
  moved to an invoice, and a payment in a foreign currency only to an invoice in the same currency (409). Before, the refund counted as
  income and the foreign amount without its exchange rate, on the dashboard, in profit and loss and in the cash basis overview (EÜR).
  Payments taken off earlier stay as they are: assign them to their document again to correct the figures.
- Without the read right for revenue or expenses, the chart on the dashboard leaves the series out instead of showing 0.00, and it
  disappears if both are missing. `revenueByMonth` in the API then contains `null` instead of 0.

## 0.12.0 – beta (2026-12-29)

### Added

- Asset register (Anlagenverzeichnis) with depreciation: equal or declining amounts, at once up to €800 net, collective item
  (Sammelposten), computers and software in the year of purchase, electric vehicles, and special depreciation under § 7g EStG. The form shows
  the amounts for every year before you save. The cash basis overview (EÜR) counts the depreciation instead of the price, also the book value and the
  proceeds of a sold asset, and the page lists the lines of the form Anlage AVEÜR for 2025 and 2026. Years that are locked as a
  whole keep their figures. Preview, not reviewed by a tax adviser, off by default (Settings → Company & numbering;
  `/api/assets`). Not included: buildings and land, the investment deduction, later additional costs and private use.
- Sign in with a passkey: fingerprint, face or device PIN instead of password and 2FA code. The password keeps working. You add
  passkeys under Settings → Account & 2FA, confirmed with your password and, if it is on, the 2FA code. Adding or removing one signs
  out other devices. Needs a fixed HTTPS address (`BELEGBAUM_PUBLIC_URL`). For a lost device, the operator can remove all passkeys of an
  account with `scripts/reset-2fa.js <email> --passkeys` (`/api/passkeys`, `/api/auth/passkey`).
- Installation templates for Synology Container Manager, Unraid and Coolify with a guide in German
  (`docs/nas-coolify.md`). The CI starts them with plain Docker; they have not been tried on the devices themselves.
- Cash book (Kassenbuch) with consecutive numbers and a running balance. Cash payments on invoices and expenses paid in cash
  enter it by themselves; you record private deposits, withdrawals, transfers to and from the bank, and cash counts. Entries
  cannot be changed or deleted, also not in the database: a correction is a counter-entry. The balance cannot fall below zero.
  Every entry is part of the hash chain, and a month or year can be downloaded as CSV. Belegbaum is not a till and has no certified
  security device (TSE). Preview, not reviewed by a tax adviser, off by default (Settings → Company & numbering;
  `/api/cash-book`).
- Payment method on expenses (`payment_method`). The field appears once the cash book is switched on.
- Figures for the advance VAT return (Umsatzsteuer-Voranmeldung) by month or quarter, with the line numbers and field codes of the
  official form for 2026 and 2027. You type them into ELSTER yourself; Belegbaum sends nothing. VAT is calculated on supplies or on
  payments received (§ 20 UStG), also when you change the method during the year. Reverse charge, supplies within the EU
  and exports have their own codes. The report names what it cannot assign, and a CSV lists the documents behind every figure.
  Preview, not reviewed by a tax adviser, off by default (Settings → Company & numbering; `GET /api/reports/vat-return`).
- Supplies invoiced in a later month: the VAT report says that it goes by invoice date and names the invoices whose supply falls in
  another period (`other_period` in `/api/reports/tax-summary`). The advance VAT return, which goes by the date of supply, names
  invoices that change an earlier month and says whether that month is locked, so that you can correct the return. The DATEV
  check names them too (`service_month`); the file itself still contains only the invoice date.
- VAT case on expenses and recurring expenses: services and goods from abroad for which you owe the VAT yourself, and import VAT
  (`vat_case`, `vat_case_rate`). The field appears once the advance VAT return is switched on. The DATEV export posts such
  expenses without a tax key, leaves out import VAT and names both.
- GiroCode on invoice PDFs: your client scans the QR code with a banking app, and payee, IBAN, open amount and invoice number are
  filled in. It appears on open invoices in euro when the bank details contain a valid IBAN. On by default; switch it off under
  Settings → Payments & bank (`girocode` in `/api/settings/company`). Archived PDFs stay as they are.
- Order confirmations from an accepted quote and delivery notes from a quote or an invoice, each with its own number range and a
  PDF in German or English. Delivery notes show no prices, take a delivery address and have a line for the signature. For partial
  deliveries, the next delivery note suggests what is still missing. Stock still falls with the invoice only
  (`/api/order-confirmations`, `/api/delivery-notes`).
- Receipts on expenses: attach PDFs and pictures when you record or edit an expense, on the phone straight from the camera. The file is
  stored unchanged in the GoBD archive and stays there if you remove it from the expense (`/api/expenses/{id}/receipts`).
  Photos taken in the app are scaled down and lose their location data before that.
- Expenses without a receipt: a filter with their number above the list. Expenses that have no receipt of their own, such as rent
  under a contract, can be marked (`receipt=missing` and `no_receipt` in `/api/expenses`).
- The e-invoice mailbox can take over PDFs and pictures that are no e-invoice. They wait above the list of expenses as drafts until
  you enter the amount or dismiss them; nothing is booked automatically (`/api/expenses/drafts`). For a mailbox that is already
  set up, switch it on under Settings → E-invoice mailbox.
- Bank statements in the format CAMT.053 (and CAMT.052): no columns to assign. A collective credit is split into its payments when
  the file names them. Bookings that are still pending or in another currency are reported and left out (`xml` in
  `POST /api/banks/import`).
- Bank matching suggests invoices and names the reason for each one: invoice number, amount, cash discount, partial payment, client,
  or a payer who has paid for this client before. Clear matches are ticked, and nothing is booked until you confirm
  (`GET /api/banks/suggestions`, `POST /api/banks/match`).
- Cash discount (Skonto): rate and period on the invoice, in the PDF, the portal and the e-invoice (XRechnung notation). Enter
  the deduction with the payment or let bank matching find the reduced amount; the invoice is then paid. The VAT report and the
  DATEV export correct the VAT in the period of the payment (§ 17 (1) UStG). Preview, not reviewed by a tax adviser, off by
  default (Settings → Company & numbering; `cash_discount` in `/api/payments`).
- CSV import with your own column names, in the settings and for bank statements: Belegbaum suggests a column for each field, shows
  sample values and names the columns it leaves out. It remembers your assignment for the next file of the same kind in this
  browser. The API takes it as `mapping` and `header_row`; `…/columns` returns the suggestion.
- Bank statements: dry run with the totals of money in and out, account details above the column names, and separate columns for
  money in and money out.
- Guide in German: opening a CAMT.053 bank statement, getting the file from online banking and matching payments to invoices
  (`docs/anleitungen/camt-053-oeffnen.md`).

### Changed

- Small business (§ 19 UStG): if you switch the exemption on without a date under “Applies from”, or clear that date later,
  Belegbaum asks before saving. The exemption then covers the past too, and the VAT report and the DATEV export leave out the
  input tax of all earlier years. The API still accepts an empty date.
- Settings and reports on the phone: wide tables are now cards, one per entry, instead of tables you push sideways. This covers
  exchange rates, mail log, e-invoice mailbox, team, API tokens, webhooks, custom fields, restores, error log, open items, sales
  by client, activity log and your own reports with three or more columns. In the dialog for roles and rights, the choice of
  permission is now visible right away.
- Project page (draft): night blue, white and apricot, with a drawn tree whose leaves are documents.
- Project page: a bar at the top switches between DatLippi, Belegbaum and seamwalk.
- The project page can be published on GitHub Pages (`.github/workflows/site.yml`). Name and address for the imprint come from a
  repository secret; without it nothing is published. The privacy page names GitHub as the provider.
- New look of the administration: night-blue sidebar, white header, light cool ground, rounder cards and buttons. Apricot marks the
  open page; the areas no longer have their own colours. The look is called "Night blue" and replaces "Wayfinding" for everyone
  who used that. "Classic" stays available. Logo, browser icon and the pictures in README and guide follow.
- “Match automatically” in the interface is now “Review suggestions”. `POST /api/banks/auto-match` books clear matches only: when
  just the name and the amount fit and several invoices qualify, it no longer takes the oldest one but leaves the transaction open.
  Invoices in another currency than the company's are no longer matched.

### Fixed

- Bank statement import: importing the same statement again stored every transaction twice. Transactions that are already there are
  now left out and listed; you can still import single ones (`include_duplicates`).
- After deleting a payment that came from bank matching, its bank transaction stayed “matched” for good. It is open again now.
- Bank matching took RE-2026-1 for the invoice when the reference said RE-2026-10.
- Two bank transactions booked at the same moment could exceed the open amount of an invoice.
- Bank statement import: a row with an unreadable date was stored with today's date. It is now reported and left out. Without a
  recognised date or amount column the import stops with a message (`POST /api/banks/import` then answers 400).
- Bank statement import: the booking text could end up as the reference and the name of the bank as the counterparty, so that
  automatic matching found nothing.
- CSV imports read `1,234.56` as 1.23 instead of 1234.56.
- Umlauts in CSV files from older programs (Windows-1252) are read correctly.
- DATEV export: a dunning fee on a tax-free invoice (reverse charge, EU, export, small business) was posted to the revenue account of
  that invoice, for EU clients with their VAT ID. It now goes to the account for 0 %. If you have already handed over a period
  with such a fee, tell your tax adviser.
- A dunning fee on a deposit invoice was deducted from the final invoice together with the deposit, so the client got it back. The
  final invoice now deducts the deposit only. Invoices that already exist stay as they are.
- A credit note for an invoice in a foreign currency got the exchange rate 1 instead of the rate of the invoice. The dashboard, the
  VAT report and the report builder then counted it with a wrong amount; the DATEV export, the advance VAT return and the cash
  basis overview left it out and named it. New credit notes take the rate of the invoice. Existing ones stay as they are: the DATEV
  check lists them under “foreign currency without an exchange rate”. If you have already handed over such a period, tell your
  tax adviser.
- Changing the currency of an invoice or credit note kept the exchange rate of the old currency. Without a new rate it is now 1.
- Credit notes were added to revenue and open amounts instead of being deducted: on the dashboard, in the reports “Profit and loss”,
  “Open items” and “Sales by client”, on the client page, in the customer portal and on the account statement (PDF). An invoice
  with a full credit note now counts as 0. In the open items, a credit note settles its invoice in the same age bracket;
  what you owe the client beyond that is shown as a negative amount and is never overdue. VAT report, DATEV export and
  report builder were not affected. Stored documents stay as they are; account statements you have already sent may show a
  wrong balance.
- Reminders before the due date also went out for credit notes and pro forma invoices.
- Invoices with a credit note were still dunned for the full amount, with default interest on it, and reported as overdue in
  the app. Reminders, dunning letters and online payments in the customer portal now ask only for what is left after issued
  credit notes, and for nothing if the credit note covers the invoice. Stored documents stay as they are.
- The customer portal showed “Pay” on credit notes and pro forma invoices, although they cannot be paid.
- The customer portal had no menu on phones and tablets: clients saw only the overview and could not reach invoices, quotes,
  payments or the sign-out. The areas can now also be opened with the keyboard, and the tables appear as cards on narrow screens.
- The quote dialog in the customer portal showed the items and the total, but not the VAT and the discount in between. Clients now
  see how the amount comes about before they accept.
- The payments in the customer portal showed the internal name of the payment method (`bank_transfer`).
- On phones and tablets, a tap beside the menu or Esc now closes it, in the administration too.
- The invoice lists on the client page and in the customer portal show credit notes with negative amounts, like the totals.
- Drafts and pro forma invoices no longer count as sales by client, top clients or open amounts. Invoices in a foreign currency are
  converted in the sums on the client page, in the list of clients and in the customer portal.

## 0.11.0 – beta (2026-12-29)

### Added

- Text snippets (Settings → Text snippets): save texts you use often and insert them in the notes, payment terms and footer
  of invoices and quotes, in recurring templates and in mails (`/api/text-snippets`).
- Sending an invoice opens the mail first: choose a template, change subject and message, then send.
  `GET /api/invoices/{id}/email` returns this preview, and `POST` takes `template_id`.
- Cash basis overview (EÜR, § 4 (3) EStG) under Reports: receipts and expenses by payment date in the lines of the official
  form Anlage EÜR 2025 and 2026, with a CSV of the individual amounts. Preview, not reviewed by a tax adviser, off by default
  (Settings → Company & numbering; `GET /api/reports/cash-basis`).
- Expenses have a payment date or are marked as unpaid, also in the CSV import and export. For existing expenses the document
  date counts until you enter another one. An unpaid expense from a locked period can still be marked as paid later.
- Five more expense categories: subcontractors, advertising, insurance/fees, tax and legal advice, VAT to the tax office.
- Three guides in German under `docs/anleitungen/`: e-invoices without a subscription (with the deadlines for 2027 and 2028),
  opening an XRechnung, and e-invoices for small businesses under § 19 UStG. Each names its official sources.
- Draft of a project page in German and English (`website/`, `npm run site:build`) with pictures, installation, the guides and
  the manual. It is built from `docs/`, loads nothing from other servers and is not published yet: `docs/projektseite.md`.
- Belegbaum has its own logo, a document standing like a tree on its own ground, and a slogan: "All your paperwork on one
  tree." It appears in the app (both looks), in the browser tab, in the README with its film and pictures, and in the
  preview image. The rules are in `docs/marke.md`. Your company logo on documents and in the customer portal is unchanged.

### Fixed

- With several mail templates of the same type, Belegbaum always used the oldest. One of them is now marked “Used
  automatically”; for existing companies that is still the oldest until you pick another. After deleting it, the built-in
  text applies.
- An invoice mail no longer goes out without its PDF when the PDF cannot be created. The draft then stays a draft.
- Invoices could not be sent from the interface when the client had more than one email address.
- A payment recorded without choosing an invoice could be applied to an open credit note of the client. It now goes to
  invoices only.

### Changed

- The report “Profit & loss” now explains that it goes by document date and gross amounts and is no EÜR.
- Imported e-invoices and purchase orders turned into expenses start as unpaid.
- The German interface, its error messages and the mails to accounts and team members now say "du" throughout. Documents,
  mails to customers, public links and the customer portal keep "Sie".

### Security

- `POST /api/invoices/{id}/email` accepts only text for `subject` and `body`, and outgoing mails never load files or
  addresses as their content. Please update if people you do not fully trust can edit invoices.

## 0.10.0 – beta (2026-12-28)

The first published version.

### Added

- Published container image for amd64 and arm64, `ghcr.io/datlippi/belegbaum`. `docker compose up -d` loads it instead of
  building; `--build` still builds from the folder, `BELEGBAUM_IMAGE` pins a version. Every image is started on an empty
  system and used before it is published.
- The sign-in page says when signing in needs HTTPS. Over a plain http address in the network the browser drops the
  session, so the page used to greet you and then ask for the password again.
- A workflow installs Belegbaum on an empty system the way the README and `docs/selbst-hosten.md` describe it
  (`.github/workflows/install.yml`, `scripts/install-check.mjs`).
- Small business scheme under § 19 UStG (preview, not reviewed by a tax adviser, off by default): a switch per company with
  an optional period (`small_business`, `small_business_from`, `small_business_until`). New documents carry no VAT; the PDF,
  the public link, XRechnung and ZUGFeRD state the exemption (category E with a reason). The date of supply decides, so
  a change during the year works in advance. Issued documents, drafts and quotes keep their tax mode, and issuing a
  draft that does not fit shows a warning. DATEV uses accounts 8192/4184 and posts expenses without input tax.
- The document editor has a field for the tax mode. Its preview now shows no VAT for clients with reverse charge,
  intra-Community supply or export. `GET /api/clients/{id}/tax-mode` returns the default for a client.
- Date of supply or service period as fields of the invoice (`service_from`, `service_to`): on the PDF, behind the public
  link, in the portal and in XRechnung and ZUGFeRD. New invoices suggest the invoice date, issuing names a missing date.
  Invoices from time entries use the first and last day worked, the CSV import reads "Leistung von" and "Leistung bis",
  and templates for recurring invoices have a rule for the period. Existing templates show "Leistungszeitraum fehlt"
  until you choose one.
- Tutorial in eleven chapters with 35 steps (sidebar, Help menu, welcome screen): each step explains one task, "Show
  me" opens the right page and highlights the button or field, and steps tick themselves off from the company's own data
  (`GET /api/onboard/progress`, counts only for modules the user may read, sample data, blank documents and clients without an address left out).
  Steps the user's role may not carry out are locked.
  "Show me" continues inside the opened invoice or quote to the button itself, and points to "New" when none fits. While a step is open, a bar leads back to
  the tutorial; on return the page shows what was completed since the last visit. The same guide with screenshots:
  `docs/tutorial.md`.
- New companies start the tutorial with a short track, "Your first invoice in 5 steps", starting with the company details; the chapters are folded below
  it, and it ends with the finished invoice and what to do next. Their dashboard shows only the way to the first invoice until there are figures.
- Issuing or sending a draft names what is still missing (own address, tax number, client address, due date) and leads
  there; "Issue anyway" stays possible. New invoices get their due date from the company's payment term.
- Dashboard card "Up next": overdue invoices, drafts, open invoices and the next tutorial step.
- User menu in the header (account, language, look, portal, API docs, sign out) and "Help for this page".
- Forgot password for administration accounts: link on the sign-in page, `POST /api/auth/password/forgot` and
  `POST /api/auth/password/reset`, pages `#/password-forgot` and `#/password-reset/<token>`. The link goes out as a
  system mail of the instance (`BELEGBAUM_SMTP_HOST`), is valid for 60 minutes and once, ends all sessions of the
  account and keeps two-factor sign-in. The request answers the same for known and unknown addresses. Without
  `BELEGBAUM_SMTP_HOST`, or in production without an HTTPS address in `BELEGBAUM_PUBLIC_URL`, the function is off
  (`GET /api/instance` reports `password_reset`). Links in system mails never come from the request's Host header;
  a test keeps it that way.

- Security review of every pull request by two free models that do not come from Anthropic, as one comment with hints
  (`npm run review:security`, ADR-0014). Files without an answer are asked about again for up to 25 minutes. CodeQL is
  switched on for the repository.
- A check in pull requests reports README translations that are not up to date.

### Changed

- E-invoices for intra-Community supplies no longer name the invoice date as the delivery date. Without a date of supply
  the check before the download reports an error, and a template without a service period leaves such invoices as drafts
  even if they are to be marked as sent. Invoices issued before this change keep their e-invoice.
- Comments, names, output and tests are now entirely in English. `npm run check` includes a language check
  (`npm run check:language`) that reports German in the code; exceptions with their reasons are in
  `scripts/language-check/exceptions.mjs`.
- The mail to the operator about new feedback, the output of the check and demo scripts and `THIRD_PARTY_NOTICES.md` are
  in English. The variables of the area colours in the stylesheet are now called `--area-*` and `--band`.
- `CONTRIBUTING.md`, `SECURITY.md` and the templates for issues and pull requests are in English.
- `deploy/belegbaum-host` has English commands, options and output (`setup`, `new`, `backup`, `check`, `rollback` …; `help`
  lists them). The former German names keep working, also in timers and in an existing `instanz.env`. Folders, files and
  image tags on the server keep their names. The Compose files are now called `deploy/instance.compose.yml` and
  `deploy/instance.mail.compose.yml`: if you edited one of them (for `--online`), `git pull` stops until you have saved
  your change (`git stash`, `git pull`, `git stash pop`).
- The maintenance commands are English: `npm run db:check`, `node scripts/maintenance.js check|update|rollback|log|seal`
  with English options and output, `scripts/create-account.js`, and the settings `BELEGBAUM_NOTICE`,
  `BELEGBAUM_BLOCKED_TEXT`, `BELEGBAUM_DUNNING_MAX`, `BELEGBAUM_DUNNING_SECONDS` and `BELEGBAUM_UPDATE_ON_START`. All
  former German names keep working (list in `docs/betrieb.md`). Exit codes, the fields of the `--json` output, the update
  log and seals are unchanged; if you search the output for German text, adjust the search.
- The API specification (`GET /api/openapi.json`) and its page `/docs` are English, including the names of the groups
  (tags). Paths, fields and status codes are unchanged.
- The files an operator works with are English: `.env.example`, Docker and Compose files, workflows, shell scripts, the
  log lines and start warnings of the server and the help texts of the metrics. Names and values of settings are
  unchanged. If you filter logs for a German text, adjust the filter.
- Server messages are English in the code; the German texts come from `src/locales/errors.de.js`. API responses keep
  their texts and stay German without a language. English users now also get English for the messages that were always
  German before: the pop-up of blocked functions and requests that are too large or have an unsupported encoding.
- Draft invoices have an "Issue" button, quotes "Mark as accepted" under "More"; a status changed in the editor is now
  saved instead of being rejected. Leaving a dialog with unsaved input asks first, and switching the look keeps input.
- The tour and the welcome screen moved from the Help menu to the bottom of the tutorial page. On narrow screens the
  settings are a grouped, expandable list. Arrow keys move through the header menus. Read-only users no longer see
  "New invoice" on the dashboard.
- An invoice or quote can only be saved in the editor with at least one described line item; issuing one for 0.00 and
  sending an invoice by email ask first, naming the amount or the recipient.
- Feedback is an entry in the Help menu on every screen size; the button in the header is gone.
- Settings are grouped, with the sections of a long page listed under it. Invoices and quotes show one main action; rare actions moved
  to "More". Buttons use icons instead of text characters. Below 900 px the lists are cards instead of cut-off tables, and
  the header has a search icon.
- On phones the fields of a line item are labelled. An issued invoice no longer offers the status "Draft" in the editor
  (the server refused it after saving the content), and "Send reminders" is disabled when there are none.
- A dunning run and sending reminders ask first and name the number. "Send email" opens the client when the address is
  missing.
- Team invitations that the company's mail could not deliver (none set up, error, offline operation) now go out as a
  system mail whenever the instance has a mail server, for new and existing accounts.
- System mails (confirmation, invitations, forgot password, feedback) also work with `BELEGBAUM_OFFLINE=1`; a test
  keeps it that way.
- A new account takes the interface language it was created in (registration, with or without email confirmation,
  and accepting a team invitation): signing up in English gives an English account and English account mails. The
  company's own language (documents, customer mails) stays as it is.
- Demo data from `npm run seed` uses the business date of the instance instead of the UTC date.
- Touch screens: checkbox rows in the settings, the file picker and the select-all box of the document lists are
  44 px tall tap targets; table headers and chart labels are no smaller than 12 px on phones and 11 px elsewhere.
- First minute: the loading screen shows the logo, the name and what Belegbaum is for; a company without a single
  invoice sees a start card with "Create first invoice" above the dashboard figures; on a local demo instance the
  sign-in page has a button that fills in the demo access.
- Keyboard focus on the dark sidebar uses a full light outline (`outline: 2px solid`) in both looks.
- Below 1200 px the sidebar becomes a drawer, so tablets in landscape keep the full width for tables; invoice
  numbers in the document lists no longer wrap. On touch screens the sidebar's footer links are 44 px tap targets and
  its small labels 12 px.
- Shorter help texts in the settings (ZUGFeRD, mailbox, price lock).
- Very narrow phones and foldables (280–320 px): the help button keeps its 44 px, long page titles such as
  "Wiederkehrende Rechnungen" no longer break inside a word, and the time-entry checkboxes are 44 px tap targets.
- The invitation page checks the sign-in first and asks `POST /api/auth/invite/preview?optional=1`, which answers an
  invalid or expired link with `200 { data: null, error, status }` instead of 404/410; without the switch the API
  answers as before. Opening any invitation link leaves the browser console clean.
- The sign-in card says in one line what Belegbaum is for; the brand in the sidebar links to the dashboard; the demo
  access on a local instance is only the fill-in button, without the plain-text line.

### Security

- `nodemailer` raised to 11.2.0: a mail server entered by a company could block the whole instance with a single reply
  during sign-in (GHSA-6jq5-7362-344c). Malformed addresses that used to be repaired are now refused, and the mail counts
  as failed. `imapflow` raised to 2.15.2.
- `npm run seed` refuses to run with `NODE_ENV=production`, so the demo account with its publicly known password
  never appears on a production instance. `node src/seed.js --force` only resets a database that holds nothing but
  the demo account; before, it emptied every company together with the hash chain and the WORM archive.
- Development dependencies raised: `cross-spawn` 7.1.2 (command and argument injection on Windows) and `minimatch`
  11.0.12 (cache key bypass), both only pulled in by ESLint. The Docker image installs without development
  dependencies and was not affected.
- `semver` raised to 7.8.6 (regular expression denial of service in range parsing, GHSA-rfgr-cjwv-66j6), pulled in by
  `jsonwebtoken`.
- `GET /api/instance` and `GET /api/openapi.json` count towards `BELEGBAUM_RATELIMIT_MAX` like the rest of the API; a test
  checks that every documented endpoint sits behind a rate limit.

### Fixed

- A credit note keeps the tax mode of its invoice, even if the client's tax mode has changed since.
- Deposits with a different tax mode than the final invoice are refused. Before, a deposit with VAT was deducted from an
  invoice without VAT at its net amount only.
- **Check earlier VAT reports.** Reports → VAT (`GET /api/reports/tax-summary`) ignored the discount on the whole
  invoice, so net amount and VAT were too high (too low for credit notes with such a discount). Example: 1,000 € net at
  19 % with a 10 % discount appeared as 190 € VAT instead of 171 €. The report now shows the same amounts per tax rate
  as the invoices. If you gave such discounts and used the report for a VAT return, open it again for those periods and
  compare. The invoices themselves, their PDFs and e-invoices were always correct.
- **Do not use earlier DATEV exports; export the periods again.** If your tax adviser has imported one, tell them. The old
  file did not follow the DATEV format and posted wrongly: it contained drafts and pro forma invoices, booked credit notes
  as revenue, ignored exchange rates and the discount on the whole invoice, put VAT on the wrong sides, charged clients
  only the net amount, used one account for all VAT rates, and posted expenses from account 1200 to 1200 without input
  tax. The invoices themselves were always correct.
- The DATEV export now follows the
  [DATEV description](https://developer.datev.de/de/file-formats/details/datev-format/format-description/booking-batch) of
  the booking batch (version 13, 125 fields). It posts gross amounts per VAT rate to automatic accounts and expenses with
  the tax key for input tax. It is a preview, not reviewed by a tax adviser and not yet tried in a DATEV program. Rules and
  limits: `docs/tutorial.md`, chapter 10.
- DATEV accounts: choose SKR 03 or SKR 04 and, if needed, an account per kind of revenue. The former defaults 8400 and 1200
  are replaced by the defaults of the chart; accounts you entered yourself stay. If you had chosen 1200 on purpose, enter
  it again.
- After a DATEV download the page lists documents the file could not contain, with the reason
  (`GET /api/exports/datev/check`). A DATEV export covers at most one calendar year; `GET /api/exports/datev.csv` without a
  period returns the current year, and a period over two years returns 400.
- A dunning fee on a final invoice with a discount applied the discount to the deducted deposit too and changed the
  invoice total.
- **Dunning fees are no longer discounted.** On an invoice with a discount on the whole invoice, a fee of 5 € counted as
  4.50 € with 10 %; with a fixed discount the VAT of the invoice changed slightly too. Earlier invoices keep their amounts.
- Recurring invoices and quotes: on phones the line items wrap like in the document editor; quantity, unit price and
  VAT are labelled, full-width and easy to tap instead of 27 to 52 px wide. The desktop layout is unchanged.
- The hint for the bank import matches the menu entry it belongs to, and the empty task board no longer says the same
  thing twice.
- Onboarding hints in the sidebar stayed open after the pointer left and piled up while moving over several entries.
  They now close when the pointer leaves the entry (or the hint itself), on scroll and on page change; only one is
  open at a time, and it shows again on the next hover until dismissed with ×.
- Fetching the e-invoice mailbox (`POST /api/einvoice-inbox/run` and the scheduler) failed against real IMAP servers
  with "Connection not available": attachments were downloaded while the message list was still being fetched. It now
  reads the new messages first and downloads afterwards. Checked against a real mailbox with imapflow 1.7 and 2.12.

## 0.9.0 – beta (2026-12)

### Security and operation

- Docker Compose quick start: the application connects with its own database role `belegbaum_app` without superuser
  rights, created on the first start (`PGPASSWORD_APP`, `scripts/docker-db-init.sh`). Existing volumes switch over as
  described in [`docs/betrieb.md`](docs/betrieb.md#datenbank).
- `deploy/belegbaum-host` runs every instance with a restricted database role and switches existing instances on
  `update`.
- Email addresses are only bound with proof: team members are added by invitation, and a changed profile address only
  takes effect after a confirmation link.
- Findings of the security audit of 2026-12-09 fixed ([`docs/berichte/2026-12-09-security-audit.md`](docs/berichte/2026-12-09-security-audit.md)).
- The request log stores IP addresses shortened by default (IPv4 /24, IPv6 /48; `BELEGBAUM_LOG_IP`).
- `BELEGBAUM_GATEWAYS` limits the payment providers an instance offers, for example to bank transfer only.

### Updates

- Update procedure with proof of the chain: `npm run db:update`, `npm run db:pruefen`,
  `node scripts/wartung.js zurueck <Sicherung> --ja` (the way back, without a server), `deploy/belegbaum-host
  update|pruefen|zurueck`. The server start migrates an existing database only through this procedure (ADR-0013,
  [`docs/betrieb.md`](docs/betrieb.md#updates)).
- The re-check proves the existing data (users, companies, documents), the way back states beforehand what it
  discards, the log records the program version, update backups are cleaned up, and a known chain disturbance can be
  confirmed with a reason (`--kette-bekannt`).

- Backup downloads, the API viewer `/docs` and the start page also work when Belegbaum or its data directory lives
  under a hidden folder such as `~/.local` (Express answered 404 before).

- Reloading pages no longer counts against the sign-in limit: behind a shared IP address (office, NAT), people were
  sent back to the sign-in page with a valid session after a few page loads.

### Interface

- The sidebar scrolls as one column, so the last entries (Reports, Archive, Settings) are never hidden behind its
  footer on laptop screens; on touch devices the feedback button moves into the help menu; document numbers on
  the dashboard no longer wrap; on very narrow phones (320 px and below) the key figures stack so amounts fit.
- Phones: invoice selection boxes have a 44 px touch area; after an XRechnung download with notes, a short
  confirmation appears and the notes sit in a closable box below the buttons instead of a long message over them.
- On phones held sideways the floating feedback button no longer covers list rows; feedback is in the help menu.
- The feedback button sits in the header next to Help instead of floating over tables; on phones, touch screens and
  short windows it is in the help menu.
- Phones: invoice and quote line items show description, amount, quantity, price and VAT without sideways scrolling.
- On 320 px phones the header tightens so page titles stay on one line without hyphenation.
- The sign-in page loads without a failed request: `GET /api/auth/me?optional=1` answers `{ "user": null }` instead of
  401 when nobody is signed in; without `optional` the endpoint still answers 401.
- English mails: invoice, reminder and dunning mails of a company set to English are English (text, amounts,
  dates, default interest line, dunning fee item), like its PDF. Sign-up, email-change and team-invite mails follow
  the interface language.
- Empty tables on phones (bank reconciliation, archive) keep their message in view instead of cutting it off.
- Messages no longer pile up over dialogs: at most two at a time (one on phones), and a new dialog clears the
  success messages.
- New look "Leitsystem" as the default (area colours, Archivo typeface, drawn symbols, its own mark); the previous look
  stays selectable as "Klassisch" (Settings → Account & 2FA). Design rules: [`DESIGN.md`](DESIGN.md).
- Onboarding: welcome screen, optional demo data, guided tour, tooltips and empty states with next steps.
- A new invoice or quote without clients offers to create the first client in place.
- The sign-in page names the demo account only when it exists (`npm run seed`).
- On phones the invoice, quote, client and expense lists show each entry as a card with labelled fields instead of a
  table that scrolls sideways; the side menu scrolls on low screens, and buttons and fields are at least 44 px tall on
  touch screens, and the smallest text on phones is 12 px.
- The English interface no longer shows German leftovers in empty lists and PDF design names; a test checks that
  every text key the interface uses exists in German and English.
- A page that fails to load says so and offers "Try again".
- On phones the header stays one line and feedback moves into the help menu instead of floating over the content.
- The greeting after sign-in uses the account's language.
- When an XRechnung is missing required details, the check offers buttons straight to the client or company details;
  the company page highlights the missing fields and returns to the invoice after saving.

### Server operation

- `deploy/belegbaum-host`: Caddy in front, one instance per company, internal networks, offline operation and a notice
  line. Instances start empty; the first account is created in the browser with a setup code. Locked functions
  (sending, registration) stay visible and explain themselves in a pop-up.
- Feedback button in the interface; operators read the messages with `belegbaum-host feedback` and can receive them by
  email (`--feedback-mail`).
