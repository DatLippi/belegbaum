// Warning on the dashboard before the turnover limits of a small business, § 19 UStG (src/turnover.js).
import { money, date, html } from '../ui.js';
import { at } from '../i18n/admin.js';
import '../i18n/locales/turnover.js';

const GUIDE_URL = 'https://github.com/DatLippi/belegbaum/blob/main/docs/anleitungen/kleinunternehmer-umsatzgrenze.md';
const LIMIT_PREVIOUS = 25000;
/** The exemption has already ended. */
const ENDED = ['previous_crossed', 'previous_over', 'crossed'];

/** Whole euros without cents, as the limits are always written. */
const limitText = (/** @type {number} */ n) => money(n, 'EUR').replace(/[.,]00(?=\D*$)/, '');

/** @param {any} turnover  `turnover` from `/api/dashboard` */
function note(type, turnover) {
  const { current, previous, start_known, switched_this_year } = turnover;
  const before = type.startsWith('previous');
  const y = before ? previous : current;
  const limit = type === 'near' || type.endsWith('crossed') ? y.limit : LIMIT_PREVIOUS;
  const values = {
    year: y.year,
    next: y.year + 1,
    amount: money(y.total, 'EUR'),
    limit: limitText(limit),
    upper: limitText(current.limit),
    left: money(Math.max(0, limit - y.total), 'EUR'),
    number: y.crossed?.number || '',
    date: y.crossed ? date(y.crossed.date) : '',
  };
  // Without the start of the business nobody knows whether the lower limit already applied within the year
  const switched = type === 'previous_over' && switched_this_year;
  const firstYear = !start_known && !switched && !(type === 'near' && turnover.notes.includes('next_year'));
  return html`<div class="turnover-note" data-turnover="${type}">
    <p><strong>${at(`turnover.${type}.title`, values)}</strong></p>
    <p>${at(`turnover.${type}.text`, values)} ${at(switched ? 'turnover.switched' : `turnover.${type}.advice`, values)}</p>
    ${firstYear ? html`<p>${at(type === 'next_year_near' ? 'turnover.first_year_near' : 'turnover.first_year', { ...values, limit: limitText(LIMIT_PREVIOUS) })}</p>` : ''}
  </div>`;
}

/** Card with the warnings, or nothing. */
export function turnoverCard(turnover, canSettings) {
  if (!turnover?.notes.length) return '';
  const tone = turnover.notes.some((n) => ENDED.includes(n)) ? 'danger' : 'warning';
  // All notes are about the same year
  const y = turnover.notes[0].startsWith('previous') ? turnover.previous : turnover.current;
  return html`<section class="card card-pad turnover-card tone-${tone}" aria-labelledby="turnover-title">
    <div class="section-title"><h2 id="turnover-title"><span class="next-mark" aria-hidden="true"></span>${at('turnover.card')}</h2>
      ${canSettings ? html`<a class="btn sm" href="#/settings?tab=company">${at('turnover.to_settings')}</a>` : ''}</div>
    ${turnover.notes.map((n) => note(n, turnover))}
    ${y.unassigned ? html`<p>${at('turnover.unassigned', { amount: money(y.unassigned, 'EUR') })}</p>` : ''}
    ${y.skipped ? html`<p>${at(y.skipped === 1 ? 'turnover.skipped_one' : 'turnover.skipped', { count: y.skipped })}</p>` : ''}
    <p class="muted">${at('turnover.limits')} <a href="${GUIDE_URL}" target="_blank" rel="noopener noreferrer">${at('turnover.guide')}</a></p>
  </section>`;
}
