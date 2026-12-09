// API-Dokumentation (/docs): rendert /api/openapi.json. Ausgelagert aus docs.html, damit die
// Content-Security-Policy ohne Inline-Skripte auskommt.

/** @param {any} s */
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** @param {any} schema @returns {string} */
function schemaLabel(schema) {
  if (!schema) return '';
  if (schema.$ref) return schema.$ref.split('/').pop();
  if (schema.type === 'array') return 'Array<' + schemaLabel(schema.items) + '>';
  if (schema.type) return schema.type + (schema.format ? ' (' + schema.format + ')' : '');
  if (schema.allOf) return schema.allOf.map(schemaLabel).join(' + ');
  return 'object';
}

/** @param {any} op */
function renderParams(op) {
  const params = op.parameters || [];
  const body = op.requestBody;
  let html = '';
  if (params.length) {
    html += '<h4>Parameter</h4><table><thead><tr><th>Name</th><th>In</th><th>Typ</th><th>Beschreibung</th></tr></thead><tbody>';
    html += params
      .map(
        (/** @type {any} */ p) =>
          `<tr><td><code>${esc(p.name)}</code>${p.required ? ' <span class="req">*</span>' : ''}</td><td>${esc(p.in)}</td><td>${esc(schemaLabel(p.schema))}</td><td>${esc(p.description || '')}</td></tr>`
      )
      .join('');
    html += '</tbody></table>';
  }
  if (body) {
    const schema = body.content && body.content['application/json'] && body.content['application/json'].schema;
    html += '<h4>Request-Body' + (body.required ? ' <span class="req">erforderlich</span>' : '') + '</h4>';
    html += `<pre>${esc(JSON.stringify(schema, null, 2))}</pre>`;
  }
  const responses = op.responses || {};
  html += '<h4>Antworten</h4><table><thead><tr><th>Code</th><th>Beschreibung</th></tr></thead><tbody>';
  for (const [code, r] of Object.entries(responses)) {
    html += `<tr><td><code>${esc(code)}</code></td><td>${esc(/** @type {any} */ (r).description || '')}</td></tr>`;
  }
  html += '</tbody></table>';
  return html;
}

async function load() {
  const docs = /** @type {HTMLElement} */ (document.getElementById('docs'));
  const res = await fetch('/api/openapi.json', { credentials: 'same-origin' });
  // In Produktion ist die Spezifikation nur für angemeldete Benutzer sichtbar (BELEGBAUM_PUBLIC_API_DOCS)
  if (res.status === 401) {
    docs.innerHTML = '<div class="muted">Die API-Dokumentation ist nur für angemeldete Benutzer sichtbar. <a href="/">Zur Anmeldung</a></div>';
    return;
  }
  const spec = await res.json();
  /** @type {HTMLElement} */ (document.getElementById('title')).textContent = spec.info.title + ' · v' + spec.info.version;
  /** @type {HTMLElement} */ (document.getElementById('description')).textContent = spec.info.description || '';
  /** @type {Record<string, Array<{ path: string, method: string, op: any }>>} */
  const groups = {};
  for (const [path, methods] of Object.entries(spec.paths)) {
    for (const [method, op] of Object.entries(/** @type {Record<string, any>} */ (methods))) {
      const tag = (op.tags && op.tags[0]) || 'Allgemein';
      (groups[tag] = groups[tag] || []).push({ path, method, op });
    }
  }
  const render = (needle = '') => {
    const n = needle.toLowerCase();
    docs.innerHTML =
      Object.entries(groups)
        .map(([tag, ops]) => {
          const shown = ops.filter(({ path, method, op }) => {
            if (!n) return true;
            return (path + ' ' + method + ' ' + tag + ' ' + (op.summary || '')).toLowerCase().includes(n);
          });
          if (!shown.length) return '';
          return (
            `<section class="tag"><h2>${esc(tag)} <span class="badge">${shown.length}</span></h2>` +
            shown
              .map(
                ({ path, method, op }) => `
              <details class="op"><summary>
                <span class="m ${method}">${method}</span>
                <span class="path">${esc(path)}</span>
                <span class="sum">${esc(op.summary || '')}</span>
              </summary>
              <div class="detail">${renderParams(op)}</div>
            </details>`
              )
              .join('') +
            '</section>'
          );
        })
        .join('') || '<div class="muted">Keine Treffer.</div>';
  };
  render();
  /** @type {HTMLInputElement} */ (document.getElementById('filter')).addEventListener('input', (e) =>
    render(/** @type {HTMLInputElement} */ (e.target).value)
  );
}

load().catch((e) => {
  /** @type {HTMLElement} */ (document.getElementById('docs')).innerHTML = '<div class="muted">Fehler: ' + esc(e.message) + '</div>';
});

export {}; // als ES-Modul behandeln (eigener Gültigkeitsbereich)
