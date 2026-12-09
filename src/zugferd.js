'use strict';

/**
 * ZUGFeRD 2.x / Factur-X 1.0 im Profil EN 16931 („COMFORT“): Die Rechnungsdaten werden als UN/CEFACT-CII-XML
 * (Cross Industry Invoice D16B) erzeugt und als `factur-x.xml` in ein PDF/A-3b eingebettet (siehe `src/pdf.js`).
 *
 * Der Export folgt denselben Regeln wie die XRechnung in `src/exports.js`: Summen aus `xrechnungTotals()`,
 * Steuerkategorien aus `taxCategory()`, IBAN/BIC aus `bankAccount()`. Geprüft wird er in der CI mit dem
 * Mustang-Validator (XSD, EN16931-Schematron für CII, PDF/A-3 per veraPDF) – `npm run validate:einvoice`.
 */
const { xrechnungTotals, xrechnungIssues, countryCode, bankAccount, taxCategory } = require('./exports');

/** Kennung des Profils EN 16931 (BT-24) und Name der eingebetteten Datei nach Factur-X 1.0 / ZUGFeRD 2.3. */
const FACTURX_GUIDELINE = 'urn:cen.eu:en16931:2017';
const FACTURX_FILENAME = 'factur-x.xml';
const FACTURX_CONFORMANCE = 'EN 16931';

function xmlEscape(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}
const amt = (n) => (Number(n) || 0).toFixed(2);
const has = (v) => String(v ?? '').trim() !== '';
/** Datum im CII-Format 102 (JJJJMMTT). */
const date102 = (d) => String(d || '').slice(0, 10).replace(/-/g, '');

/**
 * Pflichtangaben für ZUGFeRD (Profil EN 16931) prüfen. Weniger streng als die XRechnung: Kontaktangaben des
 * Verkäufers, elektronische Adressen und die Leitweg-ID sind nur in der XRechnung Pflicht.
 */
function facturxIssues(invoice, company, client, items = []) {
  return xrechnungIssues(invoice, company, client, items, { profile: 'en16931' });
}

/** Wird für diesen Beleg ein ZUGFeRD-PDF erzeugt? Nur für Rechnungen und Gutschriften, nicht für Proforma. */
const zugferdApplies = (company, invoice) => !!(company && company.zugferd) && !!invoice && invoice.invoice_type !== 'proforma';

/**
 * Rechnung als CII-XML (Factur-X/ZUGFeRD, Profil EN 16931). Typcodes wie in der XRechnung: 380 Rechnung,
 * 386 Anzahlungsrechnung, 381 Gutschrift (mit Verweis auf die Ursprungsrechnung in `invoice.credit_for`).
 */
function facturxXml(invoice, company, client, items) {
  // Nur ISO-Buchstaben: der Code steht unmaskiert in Attributen/Elementen der XML (keine XML-Injection)
  const currency = String(invoice.currency || company.currency || 'EUR').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3) || 'EUR';
  const totals = xrechnungTotals(invoice, items);
  const isCredit = invoice.invoice_type === 'credit';
  const mode = invoice.tax_mode || 'standard';
  const exempt = ['reverse_charge', 'intra_eu', 'export'].includes(mode);
  const typeCode = isCredit ? '381' : invoice.is_deposit ? '386' : '380';
  const cc = (p) => countryCode(p.country_code || p.country) || 'DE';

  const dateTime = (tag, d) => `<ram:${tag}><udt:DateTimeString format="102">${date102(d)}</udt:DateTimeString></ram:${tag}>`;
  const address = (p) => `<ram:PostalTradeAddress>${has(p.postal_code) ? `<ram:PostcodeCode>${xmlEscape(p.postal_code)}</ram:PostcodeCode>` : ''}${
    has(p.address1) ? `<ram:LineOne>${xmlEscape(p.address1)}</ram:LineOne>` : ''
  }${has(p.address2) ? `<ram:LineTwo>${xmlEscape(p.address2)}</ram:LineTwo>` : ''}${
    has(p.city) ? `<ram:CityName>${xmlEscape(p.city)}</ram:CityName>` : ''
  }<ram:CountryID>${cc(p)}</ram:CountryID></ram:PostalTradeAddress>`;
  const contact = (name, phone, email) =>
    has(name) || has(phone) || has(email)
      ? `<ram:DefinedTradeContact>${has(name) ? `<ram:PersonName>${xmlEscape(name)}</ram:PersonName>` : ''}${
          has(phone) ? `<ram:TelephoneUniversalCommunication><ram:CompleteNumber>${xmlEscape(phone)}</ram:CompleteNumber></ram:TelephoneUniversalCommunication>` : ''
        }${has(email) ? `<ram:EmailURIUniversalCommunication><ram:URIID>${xmlEscape(email)}</ram:URIID></ram:EmailURIUniversalCommunication>` : ''}</ram:DefinedTradeContact>`
      : '';
  const endpoint = (email) => (has(email) ? `<ram:URIUniversalCommunication><ram:URIID schemeID="EM">${xmlEscape(email)}</ram:URIID></ram:URIUniversalCommunication>` : '');
  const taxRegistration = (id, scheme) => (has(id) ? `<ram:SpecifiedTaxRegistration><ram:ID schemeID="${scheme}">${xmlEscape(id)}</ram:ID></ram:SpecifiedTaxRegistration>` : '');

  const seller = `<ram:SellerTradeParty>${
    // Ohne USt-IdNr. verlangt BR-CO-26 eine Verkäuferkennung (BT-29): die Steuernummer
    !has(company.vat_number) && has(company.tax_number) ? `<ram:ID>${xmlEscape(company.tax_number)}</ram:ID>` : ''
  }<ram:Name>${xmlEscape(company.name)}</ram:Name>${contact(company.contact_name || company.name, company.phone, company.email)}${address(company)}${endpoint(company.email)}${
    taxRegistration(company.vat_number, 'VA')
  }${taxRegistration(company.tax_number, 'FC')}</ram:SellerTradeParty>`;
  const buyer = `<ram:BuyerTradeParty><ram:Name>${xmlEscape(client.name)}</ram:Name>${contact(client.contact_name, client.phone, client.email)}${address(client)}${
    endpoint(client.email)
  }${taxRegistration(client.vat_number, 'VA')}</ram:BuyerTradeParty>`;

  const lines = items.map((it, idx) => {
    const price = Number(it.unit_price) || 0;
    // BR-27: kein negativer Preis – Vorzeichen in die Menge verlagern (Menge × Preis bleibt gleich)
    const qty = price < 0 ? -(Number(it.quantity) || 0) : Number(it.quantity) || 0;
    const gross = Math.round((Number(it.quantity) || 0) * price * 100) / 100;
    // Positionsrabatt als Nachlass, damit Menge × Preis − Nachlass = Positionsnetto
    const lineAllowance = Math.round((gross - (Number(it.line_total) || 0)) * 100) / 100;
    const c = taxCategory(mode, it.tax_rate);
    return `
    <ram:IncludedSupplyChainTradeLineItem>
      <ram:AssociatedDocumentLineDocument><ram:LineID>${idx + 1}</ram:LineID></ram:AssociatedDocumentLineDocument>
      <ram:SpecifiedTradeProduct><ram:Name>${xmlEscape(it.description || '–')}</ram:Name></ram:SpecifiedTradeProduct>
      <ram:SpecifiedLineTradeAgreement><ram:NetPriceProductTradePrice><ram:ChargeAmount>${amt(Math.abs(price))}</ram:ChargeAmount></ram:NetPriceProductTradePrice></ram:SpecifiedLineTradeAgreement>
      <ram:SpecifiedLineTradeDelivery><ram:BilledQuantity unitCode="C62">${qty.toFixed(4)}</ram:BilledQuantity></ram:SpecifiedLineTradeDelivery>
      <ram:SpecifiedLineTradeSettlement>
        <ram:ApplicableTradeTax><ram:TypeCode>VAT</ram:TypeCode><ram:CategoryCode>${c.id}</ram:CategoryCode><ram:RateApplicablePercent>${amt(c.rate)}</ram:RateApplicablePercent></ram:ApplicableTradeTax>${
          lineAllowance > 0
            ? `
        <ram:SpecifiedTradeAllowanceCharge><ram:ChargeIndicator><udt:Indicator>false</udt:Indicator></ram:ChargeIndicator><ram:ActualAmount>${amt(lineAllowance)}</ram:ActualAmount><ram:Reason>Rabatt</ram:Reason></ram:SpecifiedTradeAllowanceCharge>`
            : ''
        }
        <ram:SpecifiedTradeSettlementLineMonetarySummation><ram:LineTotalAmount>${amt(it.line_total)}</ram:LineTotalAmount></ram:SpecifiedTradeSettlementLineMonetarySummation>
      </ram:SpecifiedLineTradeSettlement>
    </ram:IncludedSupplyChainTradeLineItem>`;
  });

  // Steueraufschlüsselung je Kategorie und Satz (BG-23); bei Befreiungen fallen alle Sätze in eine Kategorie
  const breakdown = new Map();
  for (const g of totals.groups) {
    const c = taxCategory(mode, g.rate);
    const key = `${c.id}:${c.rate}`;
    const b = breakdown.get(key) || { c, basis: 0, tax: 0 };
    b.basis = Math.round((b.basis + g.taxable) * 100) / 100;
    b.tax = exempt ? 0 : Math.round((b.tax + g.tax) * 100) / 100;
    breakdown.set(key, b);
  }
  const taxTotal = exempt ? 0 : totals.taxTotal;
  const grandTotal = Math.round((totals.taxExclusive + taxTotal) * 100) / 100;
  const tradeTaxes = [...breakdown.values()].map(
    ({ c, basis, tax }) => `
      <ram:ApplicableTradeTax><ram:CalculatedAmount>${amt(tax)}</ram:CalculatedAmount><ram:TypeCode>VAT</ram:TypeCode>${
        c.reason ? `<ram:ExemptionReason>${xmlEscape(c.reason)}</ram:ExemptionReason>` : ''
      }<ram:BasisAmount>${amt(basis)}</ram:BasisAmount><ram:CategoryCode>${c.id}</ram:CategoryCode>${
        c.code ? `<ram:ExemptionReasonCode>${c.code}</ram:ExemptionReasonCode>` : ''
      }<ram:RateApplicablePercent>${amt(c.rate)}</ram:RateApplicablePercent></ram:ApplicableTradeTax>`
  );

  // Belegrabatt je Steuersatz als Nachlass auf Belegebene (BG-20)
  const allowances = totals.groups
    .filter((g) => g.allowance > 0)
    .map((g) => {
      const c = taxCategory(mode, g.rate);
      return `
      <ram:SpecifiedTradeAllowanceCharge><ram:ChargeIndicator><udt:Indicator>false</udt:Indicator></ram:ChargeIndicator><ram:ActualAmount>${amt(g.allowance)}</ram:ActualAmount><ram:Reason>Rabatt</ram:Reason><ram:CategoryTradeTax><ram:TypeCode>VAT</ram:TypeCode><ram:CategoryCode>${c.id}</ram:CategoryCode><ram:RateApplicablePercent>${amt(c.rate)}</ram:RateApplicablePercent></ram:CategoryTradeTax></ram:SpecifiedTradeAllowanceCharge>`;
    });

  // Zahlungsanweisung (BG-16): Überweisung auf die IBAN der Firma; bei Gutschriften keine
  const bank = bankAccount(company.bank_details);
  const payment =
    !isCredit && bank.iban
      ? `
      <ram:SpecifiedTradeSettlementPaymentMeans><ram:TypeCode>58</ram:TypeCode><ram:PayeePartyCreditorFinancialAccount><ram:IBANID>${bank.iban}</ram:IBANID><ram:AccountName>${xmlEscape(company.name)}</ram:AccountName></ram:PayeePartyCreditorFinancialAccount>${
        bank.bic ? `<ram:PayeeSpecifiedCreditorFinancialInstitution><ram:BICID>${bank.bic}</ram:BICID></ram:PayeeSpecifiedCreditorFinancialInstitution>` : ''
      }</ram:SpecifiedTradeSettlementPaymentMeans>`
      : '';
  const terms =
    has(invoice.terms) || invoice.due_date
      ? `
      <ram:SpecifiedTradePaymentTerms>${has(invoice.terms) ? `<ram:Description>${xmlEscape(invoice.terms)}</ram:Description>` : ''}${
        invoice.due_date ? dateTime('DueDateDateTime', invoice.due_date) : ''
      }</ram:SpecifiedTradePaymentTerms>`
      : '';

  // Vorausgegangene Rechnung (BT-25/26): gutgeschriebene Rechnung bzw. angerechnete Anzahlungen. Das Profil
  // EN 16931 erlaubt in CII nur einen Verweis – weitere Anzahlungen stehen in den Positionen (Abzugszeilen).
  const refs = isCredit && (invoice.credit_for || has(invoice.po_number)) ? [invoice.credit_for || { number: invoice.po_number }] : [...(invoice.applied_deposits || [])];
  const ref = refs[0]
    ? `
      <ram:InvoiceReferencedDocument><ram:IssuerAssignedID>${xmlEscape(refs[0].number)}</ram:IssuerAssignedID>${
        refs[0].invoice_date ? `<ram:FormattedIssueDateTime><qdt:DateTimeString format="102">${date102(refs[0].invoice_date)}</qdt:DateTimeString></ram:FormattedIssueDateTime>` : ''
      }</ram:InvoiceReferencedDocument>`
    : '';

  // Käuferreferenz (BT-10) und Bestellnummer (BT-13); in EN 16931 optional
  const buyerReference = has(client.buyer_reference) ? client.buyer_reference : !isCredit && has(invoice.po_number) ? invoice.po_number : '';
  const orderRef = !isCredit && has(invoice.po_number) ? `<ram:BuyerOrderReferencedDocument><ram:IssuerAssignedID>${xmlEscape(invoice.po_number)}</ram:IssuerAssignedID></ram:BuyerOrderReferencedDocument>` : '';

  // Innergemeinschaftliche Lieferung: Lieferdatum und Bestimmungsland sind Pflicht (BR-IC-11/12)
  const delivery =
    mode === 'intra_eu'
      ? `<ram:ShipToTradeParty><ram:Name>${xmlEscape(client.name)}</ram:Name>${address(client)}</ram:ShipToTradeParty><ram:ActualDeliverySupplyChainEvent>${dateTime(
          'OccurrenceDateTime',
          invoice.invoice_date
        )}</ram:ActualDeliverySupplyChainEvent>`
      : '';

  return `<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100"
  xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100"
  xmlns:qdt="urn:un:unece:uncefact:data:standard:QualifiedDataType:100"
  xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">
  <rsm:ExchangedDocumentContext>
    <ram:GuidelineSpecifiedDocumentContextParameter><ram:ID>${FACTURX_GUIDELINE}</ram:ID></ram:GuidelineSpecifiedDocumentContextParameter>
  </rsm:ExchangedDocumentContext>
  <rsm:ExchangedDocument>
    <ram:ID>${xmlEscape(invoice.number)}</ram:ID>
    <ram:TypeCode>${typeCode}</ram:TypeCode>
    ${dateTime('IssueDateTime', invoice.invoice_date)}${has(invoice.notes) ? `\n    <ram:IncludedNote><ram:Content>${xmlEscape(invoice.notes)}</ram:Content></ram:IncludedNote>` : ''}
  </rsm:ExchangedDocument>
  <rsm:SupplyChainTradeTransaction>${lines.join('')}
    <ram:ApplicableHeaderTradeAgreement>${has(buyerReference) ? `<ram:BuyerReference>${xmlEscape(buyerReference)}</ram:BuyerReference>` : ''}
      ${seller}
      ${buyer}${orderRef ? `\n      ${orderRef}` : ''}
    </ram:ApplicableHeaderTradeAgreement>
    <ram:ApplicableHeaderTradeDelivery>${delivery}</ram:ApplicableHeaderTradeDelivery>
    <ram:ApplicableHeaderTradeSettlement>${payment ? `\n      <ram:PaymentReference>${xmlEscape(invoice.number)}</ram:PaymentReference>` : ''}
      <ram:InvoiceCurrencyCode>${currency}</ram:InvoiceCurrencyCode>${payment}${tradeTaxes.join('')}${allowances.join('')}${terms}
      <ram:SpecifiedTradeSettlementHeaderMonetarySummation>
        <ram:LineTotalAmount>${amt(totals.lineSum)}</ram:LineTotalAmount>${
          totals.allowanceSum > 0 ? `\n        <ram:AllowanceTotalAmount>${amt(totals.allowanceSum)}</ram:AllowanceTotalAmount>` : ''
        }
        <ram:TaxBasisTotalAmount>${amt(totals.taxExclusive)}</ram:TaxBasisTotalAmount>
        <ram:TaxTotalAmount currencyID="${currency}">${amt(taxTotal)}</ram:TaxTotalAmount>
        <ram:GrandTotalAmount>${amt(grandTotal)}</ram:GrandTotalAmount>
        <ram:DuePayableAmount>${amt(grandTotal)}</ram:DuePayableAmount>
      </ram:SpecifiedTradeSettlementHeaderMonetarySummation>${ref}
    </ram:ApplicableHeaderTradeSettlement>
  </rsm:SupplyChainTradeTransaction>
</rsm:CrossIndustryInvoice>
`;
}

/**
 * XMP-Metadaten für Factur-X/ZUGFeRD: PDF/A-Erweiterungsschema (Pflicht für eigene XMP-Eigenschaften in PDF/A) und
 * die Factur-X-Angaben (Dokumenttyp, Dateiname, Version, Profil). Wird per `pdf.appendXML()` in die Metadaten gehängt.
 */
function facturxXmp() {
  const prop = (name, description) => `
              <rdf:li rdf:parseType="Resource">
                <pdfaProperty:name>${name}</pdfaProperty:name>
                <pdfaProperty:valueType>Text</pdfaProperty:valueType>
                <pdfaProperty:category>external</pdfaProperty:category>
                <pdfaProperty:description>${description}</pdfaProperty:description>
              </rdf:li>`;
  return `
        <rdf:Description rdf:about="" xmlns:pdfaExtension="http://www.aiim.org/pdfa/ns/extension/" xmlns:pdfaSchema="http://www.aiim.org/pdfa/ns/schema#" xmlns:pdfaProperty="http://www.aiim.org/pdfa/ns/property#">
          <pdfaExtension:schemas>
            <rdf:Bag>
              <rdf:li rdf:parseType="Resource">
                <pdfaSchema:schema>Factur-X PDFA Extension Schema</pdfaSchema:schema>
                <pdfaSchema:namespaceURI>urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#</pdfaSchema:namespaceURI>
                <pdfaSchema:prefix>fx</pdfaSchema:prefix>
                <pdfaSchema:property>
                  <rdf:Seq>${prop('DocumentFileName', 'Name of the embedded XML invoice file')}${prop('DocumentType', 'INVOICE')}${prop(
                    'Version',
                    'The actual version of the Factur-X XML schema'
                  )}${prop('ConformanceLevel', 'The conformance level of the embedded Factur-X data')}
                  </rdf:Seq>
                </pdfaSchema:property>
              </rdf:li>
            </rdf:Bag>
          </pdfaExtension:schemas>
        </rdf:Description>
        <rdf:Description rdf:about="" xmlns:fx="urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#">
          <fx:DocumentType>INVOICE</fx:DocumentType>
          <fx:DocumentFileName>${FACTURX_FILENAME}</fx:DocumentFileName>
          <fx:Version>1.0</fx:Version>
          <fx:ConformanceLevel>${FACTURX_CONFORMANCE}</fx:ConformanceLevel>
        </rdf:Description>
        `;
}

module.exports = { facturxXml, facturxIssues, facturxXmp, zugferdApplies, FACTURX_FILENAME, FACTURX_GUIDELINE, FACTURX_CONFORMANCE };
