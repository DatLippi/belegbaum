'use strict';

/**
 * Common passwords: a selection from publicly known evaluations of leaks, international and German, only from
 * 8 characters up (shorter ones already fail the minimum length). Lower case – the comparison ignores upper/lower case.
 * The list is short on purpose: it catches the most obvious passwords, which attackers use first when trying them out.
 */
module.exports = [
  // Digit sequences and keyboard patterns
  '12345678', '123456789', '1234567890', '12345678910', '0123456789', '87654321', '987654321', '11111111',
  '00000000', '99999999', '12341234', '11223344', '12344321', '123123123', '147258369', '159753123', '1122334455',
  '1q2w3e4r', '1q2w3e4r5t', '1qaz2wsx', 'q1w2e3r4', '123qweasd', '1234qwer', 'qwer1234', 'qwertyuiop', 'qwerty123',
  'qwertz123', 'qwertzuiop', 'asdfghjk', 'asdfghjkl', 'asdf1234', 'yxcvbnm1', 'zxcvbnm1', 'aa123456', 'abc12345',
  'abcd1234', 'abcdefgh', '12qwaszx', 'q2w3e4r5',
  // "Passwort" in all variants
  'password', 'password1', 'password12', 'password123', 'password!', 'passw0rd', 'p@ssw0rd', 'p@ssword', 'passwort',
  'passwort1', 'passwort12', 'passwort123', 'passwort!', 'passw0rt', 'kennwort', 'kennwort1', 'kennwort123',
  'geheimnis', 'changeme', 'changeme1', 'default1', 'letmein1', 'welcome1', 'welcome123', 'willkommen',
  'willkommen1', 'willkommen123', 'trustno1', 'admin123', 'admin1234', 'administrator', 'adminadmin', 'root1234',
  // Words and names at the very top of leaks
  'iloveyou', 'iloveyou1', 'ichliebedich', 'sunshine', 'princess', 'football', 'fussball', 'fussball1', 'baseball',
  'superman', 'starwars', 'whatever', 'computer', 'internet', 'hallo123', 'hallo1234', 'hallihallo', 'schalke04',
  'borussia', 'borussia09', 'bayern1900', 'blablabla', 'lollipop', 'sommer2024', 'sommer2025', 'sommer2026',
  'winter2024', 'winter2025', 'winter2026', 'herbst2025', 'fruehling2026',
  // Product-related
  'belegbaum', 'belegbaum1', 'belegbaum123', 'rechnung', 'rechnung1', 'rechnung123', 'buchhaltung', 'buchhaltung1',
];
