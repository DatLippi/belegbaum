// Dictionary of the messages at number fields (public/js/numberText.js, public/js/numberInput.js).
import { registerMessages } from '../admin.js';

registerMessages('numbers', {
  de: {
    'unreadable': 'Diese Zahl kann Belegbaum nicht lesen. Schreib sie zum Beispiel so: {example}',
    'ambiguous': '„{text}“ ist nicht eindeutig. Welche Zahl meinst du?',
    'ambiguous_one': '„{text}“ ist nicht eindeutig. Meinst du diese Zahl?',
    'decimals': 'Hier sind höchstens {n} Nachkommastellen möglich.',
    'min': 'Der kleinste mögliche Wert ist {limit}.',
    'max': 'Der größte mögliche Wert ist {limit}.',
    'take': '{value} übernehmen',
  },
  en: {
    'unreadable': 'Belegbaum cannot read this number. Write it like this, for example: {example}',
    'ambiguous': '“{text}” is not clear. Which number do you mean?',
    'ambiguous_one': '“{text}” is not clear. Do you mean this number?',
    'decimals': 'At most {n} decimals are possible here.',
    'min': 'The lowest possible value is {limit}.',
    'max': 'The highest possible value is {limit}.',
    'take': 'Use {value}',
  },
});
