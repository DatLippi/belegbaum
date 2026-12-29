// Dictionary of the cash discount in the payment dialogs, bank matching and the invoice editor (public/js/cashDiscount.js).
import { registerMessages } from '../admin.js';

registerMessages('discount', {
  de: {
    'number_locale': 'de-DE',
    'field': 'Abgezogenes Skonto',
    'offer': 'Vereinbart sind {percent} % bis {until}: {payable} statt {total}.',
    'late': 'Die Frist ist zum Zahlungsdatum abgelaufen.',
    'apply': 'Beträge mit Skonto eintragen',
    'none_agreed': 'Auf dieser Rechnung ist kein Skonto mehr offen oder keins vereinbart. Du kannst einen Abzug trotzdem anerkennen.',
    'pick_invoice': 'Für Skonto wähl zuerst die Rechnung aus.',
    'percent': 'Skonto (%)',
    'days': 'Skontofrist (Tage ab Rechnungsdatum)',
    'preview': 'Zahlt dein Kunde bis {until}, sind es {payable} statt {total}.',
    'contradiction': 'In den Zahlungsbedingungen steht noch, dass ohne Abzug zu zahlen ist. Pass den Text an.',
    'detail': 'Skonto',
    'taken': 'Skonto {amount}',
    'match_rest': 'Rest von {amount} als Skonto buchen',
  },
  en: {
    'number_locale': 'en-GB',
    'field': 'Cash discount taken',
    'offer': 'Agreed: {percent} % until {until}, {payable} instead of {total}.',
    'late': 'The period was over on the payment date.',
    'apply': 'Fill in the discounted amounts',
    'none_agreed': 'No cash discount is agreed or left on this invoice. You can still accept a deduction.',
    'pick_invoice': 'Choose the invoice first to enter a cash discount.',
    'percent': 'Cash discount (%)',
    'days': 'Discount period (days from the invoice date)',
    'preview': 'If your client pays by {until}, the amount is {payable} instead of {total}.',
    'contradiction': 'The payment terms still ask for payment without deduction. Please adjust the text.',
    'detail': 'Cash discount',
    'taken': 'Cash discount {amount}',
    'match_rest': 'Book the remaining {amount} as cash discount',
  },
});
