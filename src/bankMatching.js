'use strict';

/**
 * Which open invoice does an incoming payment belong to? Pure calculation on loaded rows, books nothing.
 *
 * Every suggestion names its reasons:
 * - number          the purpose contains the invoice number (also with other or missing separators)
 * - number_part     the purpose contains only the running number at its end
 * - amount          exactly the open amount
 * - discount        the open amount less the cash discount, paid within the period
 * - partial         less than the open amount
 * - client          the payer is the client
 * - client_similar  only one word of the name is the same
 * - known_payer     earlier payments of this payer were matched to this client (payment services such as PayPal never count)
 *
 * `sure` marks a suggestion that needs no second look: the amount settles the invoice, the number or the client fits, and no
 * other invoice does. Only those are ticked in the interface and booked by `POST /api/banks/auto-match`.
 */

const { discountOffer } = require('./cashDiscount');
const { openAmount, round } = require('./utils');

const MAX_SUGGESTIONS = 5;
/** Shorter invoice numbers appear in any text by chance. */
const MIN_NUMBER = 3;
const MAX_TEXT = 1000;
const WEIGHT = { number: 40, amount: 20, discount: 20, client: 15, known_payer: 15, client_similar: 6, number_part: 5, partial: 0 };
const LEGAL_FORMS = new Set(['gmbh', 'mbh', 'ag', 'kg', 'kgaa', 'ohg', 'ug', 'haftungsbeschraenkt', 'gbr', 'eg', 'ek', 'ev', 'se', 'co', 'inc', 'ltd', 'llc', 'und', 'and']);

/** They pay for many people, so an earlier payment says nothing about the next one. */
const PAYMENT_SERVICES = new Set(['paypal', 'klarna', 'stripe', 'sumup', 'mollie', 'adyen', 'payone', 'unzer', 'amazon', 'zettle', 'gocardless', 'wise']);

const cents = (n) => Math.round(Number(n) * 100);

/** Words of a name without legal form, umlauts as banks write them (ä → ae). */
function nameWords(name) {
  const words = String(name || '')
    .toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .normalize('NFD').replace(/\p{M}/gu, '')
    .replace(/\be\.\s?([kv])\b\.?/g, 'e$1')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  const core = words.filter((w) => !LEGAL_FORMS.has(w));
  return [...new Set(core.length ? core : words)];
}

const LETTER = /\p{L}/u;
const DIGIT = /\p{N}/u;

/** Letters and digits of a text in lower case, and where each one stands. */
function flatten(value) {
  const source = String(value || '').slice(0, MAX_TEXT).toLowerCase();
  const positions = [];
  let flat = '';
  for (let i = 0; i < source.length; i++) {
    if (!LETTER.test(source[i]) && !DIGIT.test(source[i])) continue;
    flat += source[i];
    positions.push(i);
  }
  return { source, flat, positions };
}

/**
 * Invoice number for the search: its letters and digits, and how many characters may stand between two of them. Separators may
 * differ or be missing; with letters in the number a space may be anywhere, because banks break the purpose into lines.
 */
function numberKey(number) {
  const { flat, positions } = flatten(number);
  return { number, flat, separated: positions.map((p, i) => i > 0 && p - positions[i - 1] > 1), letters: LETTER.test(flat) };
}

/** Does the number stand at `start` as a whole? "RE-2026-1" is not in "RE-2026-10". */
function standsAt(key, text, start) {
  const { source, positions } = text;
  const end = start + key.flat.length - 1;
  const sameKind = (a, b) => (DIGIT.test(a) ? DIGIT : LETTER).test(b);
  const before = source[positions[start] - 1];
  const after = source[positions[end] + 1];
  if ((before && sameKind(key.flat[0], before)) || (after && sameKind(key.flat[key.flat.length - 1], after))) return false;
  for (let i = start + 1; i <= end; i++) {
    const gap = positions[i] - positions[i - 1] - 1;
    if (!gap) continue;
    if (key.separated[i - start] ? gap > 3 : !key.letters || gap > 1 || !/\s/.test(source[positions[i] - 1])) return false;
  }
  return true;
}

/** Is the invoice number in the text? */
function containsNumber(number, value) {
  const key = numberKey(number);
  const text = flatten(value);
  for (let i = text.flat.indexOf(key.flat); i >= 0; i = text.flat.indexOf(key.flat, i + 1)) if (standsAt(key, text, i)) return true;
  return false;
}

const group = (map, key, value) => (map.has(key) ? map.get(key).push(value) : map.set(key, [value]));

const rarestWord = (index, words) => words.reduce((a, b) => ((index.words.get(b) || []).length < (index.words.get(a) || []).length ? b : a));

/** Lookup tables, so that the work grows with the transactions and not with transactions × invoices. */
function buildIndex({ invoices, otherNumbers, payers, discounts }) {
  const index = { numbers: new Map(), lengths: new Set(), amounts: new Map(), clients: new Map(), words: new Map(), rarest: new Map(), payers: new Map(), prefixes: [] };
  const addNumber = (number, invoice) => {
    const key = numberKey(number);
    if (key.flat.length < MIN_NUMBER) return;
    index.lengths.add(key.flat.length);
    group(index.numbers, key.flat, { key, invoice });
  };
  for (const inv of invoices) {
    const open = openAmount(inv);
    const offer = discounts ? discountOffer(inv) : null;
    const entry = { inv, open, offer: offer && offer.available ? offer : null, tail: (String(inv.number).match(/\d{3,}$/) || [''])[0] };
    addNumber(inv.number, entry);
    group(index.amounts, cents(open), entry);
    if (entry.offer && cents(offer.payable) !== cents(open)) group(index.amounts, cents(offer.payable), entry);
    if (!index.clients.has(inv.client_id)) {
      const client = { id: inv.client_id, words: nameWords(inv.client_name), entries: [] };
      index.clients.set(inv.client_id, client);
      for (const w of client.words) group(index.words, w, client);
    }
    index.clients.get(inv.client_id).entries.push(entry);
  }
  // A word many clients share ("Praxis") must not make every payment go through all of them
  for (const client of index.clients.values()) if (client.words.length) group(index.rarest, rarestWord(index, client.words), client);
  for (const number of otherNumbers) addNumber(number, null);
  // Beginnings such as "RE" or "INV": followed by digits they name an invoice, even one that Belegbaum does not know
  const prefixes = new Set([...invoices.map((i) => i.number), ...otherNumbers].map((n) => (String(n).toLowerCase().match(/^\p{L}+/u) || [''])[0]).filter(Boolean));
  index.prefixes = [...prefixes].map((p) => new RegExp(`(?<!\\p{L})${p}[^\\p{L}\\p{N}]{0,3}\\d[\\d\\s./-]*\\d`, 'u'));
  for (const p of payers) {
    const words = nameWords(p.counterparty);
    if (!words.some((w) => PAYMENT_SERVICES.has(w))) group(index.payers, words.sort().join(' '), p.client_id);
  }
  return index;
}

/** Invoice numbers in a text: open invoices, numbers of other ones, and whether something else looks like a number. */
function findNumbers(index, value) {
  const entries = new Set();
  const others = new Set();
  const text = flatten(value);
  for (const length of index.lengths) {
    for (let i = 0; i + length <= text.flat.length; i++) {
      for (const hit of index.numbers.get(text.flat.slice(i, i + length)) || []) {
        if (!standsAt(hit.key, text, i)) continue;
        if (hit.invoice) entries.add(hit.invoice);
        else others.add(hit.key.number);
      }
    }
  }
  const unknown = !entries.size && !others.size && index.prefixes.some((p) => p.test(text.source));
  return { entries, others: [...others], unknown };
}

/** Clients the payer may be: id → reason. */
function findClients(index, counterparty) {
  const found = new Map();
  const words = nameWords(counterparty);
  if (!words.length) return found;
  const own = new Set(words);
  // All words of the shorter name have to be in the other one: either those of the client in the payer or the other way round
  const candidates = new Set([...words.flatMap((w) => index.rarest.get(w) || []), ...(index.words.get(rarestWord(index, words)) || [])]);
  for (const client of candidates) {
    const n = client.words.filter((w) => own.has(w)).length;
    if (n < Math.min(words.length, client.words.length)) continue;
    const same = words.length === client.words.length || n >= 2;
    found.set(client.id, same ? 'client' : 'client_similar');
  }
  const known = new Set(index.payers.get([...words].sort().join(' ')) || []);
  if (known.size === 1) {
    const [id] = known;
    if (found.get(id) !== 'client' && index.clients.has(id)) found.set(id, 'known_payer');
  }
  return found;
}

const isFull = (reasons) => reasons.includes('amount') || reasons.includes('discount');

function suggestFor(index, txn, clientsOf) {
  const amount = cents(txn.amount);
  const day = String(txn.booking_date).slice(0, 10);
  const named = findNumbers(index, txn.reference);
  const clients = clientsOf(txn.counterparty);
  const tokens = new Set(String(txn.reference || '').slice(0, MAX_TEXT).match(/\d+/g) || []);

  const candidates = new Set(named.entries);
  for (const entry of index.amounts.get(amount) || []) candidates.add(entry);
  for (const [id, reason] of clients) if (reason !== 'client_similar') index.clients.get(id).entries.forEach((e) => candidates.add(e));

  const suggestions = [];
  for (const entry of candidates) {
    const { inv, open, offer } = entry;
    const reasons = [];
    let discount = 0;
    if (named.entries.has(entry)) reasons.push('number');
    if (cents(open) === amount) reasons.push('amount');
    else if (offer && cents(offer.payable) === amount && day <= offer.until) {
      reasons.push('discount');
      discount = round(open - Number(txn.amount));
    } else if (amount < cents(open)) reasons.push('partial');
    else continue; // more than is open cannot be booked on this invoice
    const client = clients.get(inv.client_id);
    if (client) reasons.push(client);
    if (!reasons.includes('number') && isFull(reasons) && entry.tail && tokens.has(entry.tail)) reasons.push('number_part');
    // The amount alone below what is open says nothing
    if (reasons.length === 1 && reasons[0] === 'partial') continue;
    suggestions.push({
      invoice_id: inv.id,
      number: inv.number,
      client_name: inv.client_name,
      invoice_date: inv.invoice_date,
      due_date: inv.due_date,
      open_amount: open,
      cash_discount: discount,
      reasons,
    });
  }
  const score = (s) => s.reasons.reduce((sum, r) => sum + WEIGHT[r], 0);
  suggestions.sort((a, b) => score(b) - score(a) || String(a.invoice_date).localeCompare(String(b.invoice_date)) || a.invoice_id - b.invoice_id);

  const notes = [];
  const numbers = named.entries.size + named.others.length;
  const allFull = suggestions.filter((s) => isFull(s.reasons)).length;
  // Paying for somebody before is a weaker sign than the name: nobody else may have an invoice over this amount
  const isClient = (reasons) => reasons.includes('client') || (reasons.includes('known_payer') && allFull === 1);
  const fitting = suggestions.filter((s) => isFull(s.reasons) && (numbers
    ? s.reasons.includes('number')
    // Money that came before the invoice was written belongs to an older one
    : isClient(s.reasons) && String(s.invoice_date).slice(0, 10) <= day));
  const sure = fitting.length === 1 && numbers <= 1 && !named.unknown && fitting[0] === suggestions[0];
  if (fitting.length > 1 || (!sure && !numbers && allFull > 1)) notes.push('several');
  if (named.others.length) notes.push('other_invoice');
  if (named.unknown) notes.push('unknown_invoice');
  return { sure, notes, other_number: named.others[0] || null, suggestions: suggestions.slice(0, MAX_SUGGESTIONS) };
}

/**
 * Suggestions for incoming payments, oldest first. Transactions without any are left out.
 * @param {Record<string, any>[]} transactions open ones with a positive amount
 * `otherNumbers`: invoices that cannot be matched (paid, cancelled, draft, other currency); a payment naming one is never sure.
 * @param {{ invoices: Record<string, any>[], otherNumbers?: string[], payers?: { counterparty: string, client_id: number }[],
 *   discounts?: boolean, isLocked?: (day: string) => boolean }} data
 */
function suggestMatches(transactions, { invoices, otherNumbers = [], payers = [], discounts = false, isLocked = () => false }) {
  const index = buildIndex({ invoices, otherNumbers, payers, discounts });
  const cache = new Map();
  const clientsOf = (name) => {
    if (!cache.has(name)) cache.set(name, findClients(index, name));
    return cache.get(name);
  };
  const taken = new Set();
  const result = [];
  const sorted = [...transactions].sort((a, b) => String(a.booking_date).localeCompare(String(b.booking_date)) || a.id - b.id);
  for (const txn of sorted) {
    const found = suggestFor(index, txn, clientsOf);
    if (!found.suggestions.length) continue;
    const locked = isLocked(String(txn.booking_date).slice(0, 10));
    if (locked) found.notes.push('locked');
    else if (found.sure) {
      // A second payment for the same invoice needs a look: the first one already settles it
      if (taken.has(found.suggestions[0].invoice_id)) {
        found.sure = false;
        found.notes.push('invoice_taken');
      } else taken.add(found.suggestions[0].invoice_id);
    }
    result.push({
      transaction_id: txn.id,
      booking_date: txn.booking_date,
      amount: Number(txn.amount),
      counterparty: txn.counterparty,
      reference: txn.reference,
      locked,
      ...found,
    });
  }
  return result;
}

module.exports = { suggestMatches, nameWords, containsNumber };
