# Test-E-Rechnungen fremder Erzeuger

Eingangsdateien für `test/einvoiceImport.test.js` und die HTTP-E2E-Tests des E-Rechnungs-Imports. Sie stammen bewusst
nicht aus Belegbaums eigenen Exporten, damit der Import auch andere Schreibweisen abdeckt. Die Inhalte sind
Beispieldaten (keine echten Firmen).

| Datei | Erzeugt mit | Inhalt |
|---|---|---|
| `peppol-ubl-mustang.xml` | Mustang 2.17.0 `--action ubl` (CII → UBL) | PEPPOL-BIS-3-Rechnung RE-1001, Standard-Namensraum ohne Präfix für `Invoice` |
| `zugferd-pdfbox.pdf` | Mustang 2.17.0 `--action combine` (Apache PDFBox), ZUGFeRD 2 Profil EN 16931 | PDF/A-3 mit eingebetteter `zugferd-invoice.xml` (Rechnung RE-1001) |

Beide Dateien sind laut Mustang-Validator gültig (XSD, EN16931-Schematron, PDF/A-3).
