# Test e-invoices from other generators

Input files for `test/einvoiceImport.test.js` and the HTTP end-to-end tests of the e-invoice import. They deliberately do
not come from Belegbaum's own exports, so that the import also covers other ways of writing the same thing. The contents
are sample data (no real companies).

| File | Generated with | Content |
|---|---|---|
| `peppol-ubl-mustang.xml` | Mustang 2.17.0 `--action ubl` (CII → UBL) | PEPPOL BIS 3 invoice RE-1001, default namespace without a prefix for `Invoice` |
| `zugferd-pdfbox.pdf` | Mustang 2.17.0 `--action combine` (Apache PDFBox), ZUGFeRD 2 profile EN 16931 | PDF/A-3 with embedded `zugferd-invoice.xml` (invoice RE-1001) |

According to the Mustang validator, both files are valid (XSD, EN16931 Schematron, PDF/A-3).
