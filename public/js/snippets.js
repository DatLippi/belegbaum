// Text snippets (settings → "Textbausteine"): a small list beside a text field inserts a saved text where the cursor is.
import { api } from './api.js';
import { html } from './ui.js';
import { at } from './i18n/admin.js';
import './i18n/locales/snippets.js';

/** Places of use in the order of the settings; empty = everywhere. */
export const SNIPPET_FIELDS = ['', 'notes', 'terms', 'footer', 'mail'];

/** @typedef {{ id: number, name: string, body: string, field: string }} Snippet */

/**
 * The company's snippets; empty when they cannot be loaded, because a form also works without them.
 * @returns {Promise<Snippet[]>}
 */
export const loadSnippets = () => api.get('/text-snippets').then((r) => r.data, () => []);

/**
 * Text and cursor position after inserting. At the end, or without a cursor (`start` null), the snippet starts on a line of
 * its own; a selection is replaced.
 * @param {string} value
 * @param {string} snippet
 * @param {number|null} start
 * @param {number|null} end
 */
export function insertSnippet(value, snippet, start = null, end = start) {
  if (start === null || start === value.length) {
    const gap = value && !value.endsWith('\n') ? '\n' : '';
    return { value: value + gap + snippet, cursor: value.length + gap.length + snippet.length };
  }
  return { value: value.slice(0, start) + snippet + value.slice(end ?? start), cursor: start + snippet.length };
}

/**
 * Label of a text field with the list of matching snippets beside it; without a matching one, only the label.
 * @param {{ id: string, label: string, field: string, snippets: Snippet[] }} o
 */
export function snippetLabel({ id, label, field, snippets }) {
  const matching = snippets.filter((s) => !s.field || s.field === field);
  if (!matching.length) return html`<label for="${id}">${label}</label>`;
  return html`<div class="field-head"><label for="${id}">${label}</label>
    <select data-snippets-for="${id}" aria-label="${at('snippets.insert_into', { field: label })}">
      <option value="">${at('snippets.insert')}</option>
      ${matching.map((s) => html`<option value="${s.id}">${s.name}</option>`)}
    </select></div>`;
}

/**
 * Connects the lists from `snippetLabel` below `root` with their text fields.
 * @param {ParentNode} root
 * @param {Snippet[]} snippets
 */
export function bindSnippets(root, snippets) {
  for (const select of /** @type {NodeListOf<HTMLSelectElement>} */ (root.querySelectorAll('[data-snippets-for]'))) {
    const area = /** @type {HTMLTextAreaElement} */ (root.querySelector(`#${select.dataset.snippetsFor}`));
    // Before the first visit the browser reports position 0; the snippet then belongs at the end
    let visited = false;
    area.addEventListener('focus', () => { visited = true; });
    select.onchange = () => {
      const snippet = snippets.find((s) => String(s.id) === select.value);
      select.value = '';
      if (!snippet) return;
      const next = insertSnippet(area.value, snippet.body, visited ? area.selectionStart : null, visited ? area.selectionEnd : null);
      area.value = next.value;
      area.focus();
      area.setSelectionRange(next.cursor, next.cursor);
      // Counts as input: the question about unsaved changes relies on it
      area.dispatchEvent(new Event('input', { bubbles: true }));
    };
  }
}
