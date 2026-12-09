'use strict';

/**
 * Minimaler OpenAPI-3.0-Schema-Prüfer für den Vertragstest (`http-openapi-contract.integration.test.js`):
 * prüft echte Antworten gegen die Spec. Unterstützt `$ref`, `allOf`, `type`, `nullable`, `enum`, `required`,
 * `properties` und `items`. Unbekannte Zusatzfelder sind erlaubt.
 *
 * `nullTolerant`: `null` gilt für jedes Feld als gültig. Die Modellschemas (Client, Invoice, …) deklarieren die
 * Nullbarkeit der Datenbankspalten noch nicht durchgängig; die Hülle und alle Werte ungleich `null` werden trotzdem
 * streng geprüft. Neu geschriebene Schemas (Dashboard, Timer, …) werden ohne diese Toleranz geprüft.
 */
const spec = /** @type {any} */ (require('../../src/openapi'));

/** @param {any} schema */
function deref(schema) {
  let s = schema;
  while (s && s.$ref) s = s.$ref.slice(2).split('/').reduce((o, k) => o[k], spec);
  return s;
}

const isInteger = (v) => typeof v === 'number' && Number.isInteger(v);

/**
 * @param {any} schema
 * @param {any} value
 * @param {{ nullTolerant?: boolean }} [opts]
 * @param {string} [at]
 * @returns {string[]} Abweichungen (leer = gültig)
 */
function validate(schema, value, opts = {}, at = '$') {
  const s = deref(schema);
  if (!s) return [];
  if (value === null) {
    return opts.nullTolerant || s.nullable ? [] : [`${at}: null, aber nicht nullable`];
  }
  const errors = [];
  if (s.allOf) {
    for (const part of s.allOf) errors.push(...validate(part, value, opts, at));
  }
  if (s.enum && !s.enum.includes(value)) errors.push(`${at}: ${JSON.stringify(value)} nicht in ${JSON.stringify(s.enum)}`);
  switch (s.type) {
    case 'integer':
      if (!isInteger(value)) errors.push(`${at}: Ganzzahl erwartet, ${JSON.stringify(value)}`);
      break;
    case 'number':
      if (typeof value !== 'number') errors.push(`${at}: Zahl erwartet, ${JSON.stringify(value)}`);
      break;
    case 'string':
      if (typeof value !== 'string') errors.push(`${at}: String erwartet, ${JSON.stringify(value)}`);
      break;
    case 'boolean':
      if (typeof value !== 'boolean') errors.push(`${at}: Boolean erwartet, ${JSON.stringify(value)}`);
      break;
    case 'array':
      if (!Array.isArray(value)) errors.push(`${at}: Array erwartet`);
      else if (s.items) value.forEach((v, i) => errors.push(...validate(s.items, v, opts, `${at}[${i}]`)));
      break;
    case 'object':
      if (typeof value !== 'object' || Array.isArray(value)) {
        errors.push(`${at}: Objekt erwartet`);
        break;
      }
      for (const key of s.required || []) {
        if (!(key in value)) errors.push(`${at}.${key}: Pflichtfeld fehlt`);
      }
      for (const [key, sub] of Object.entries(s.properties || {})) {
        if (key in value) errors.push(...validate(sub, value[key], opts, `${at}.${key}`));
      }
      break;
    default:
  }
  return errors;
}

/**
 * Antwort einer Operation gegen die Spec prüfen.
 * @param {string} specPath Pfad wie in der Spec, z. B. `/api/clients/{id}`
 * @param {string} method kleingeschrieben
 * @param {number} status
 * @param {any} body
 * @param {{ nullTolerant?: boolean }} [opts]
 */
function checkResponse(specPath, method, status, body, opts = { nullTolerant: true }) {
  const op = spec.paths[specPath] && spec.paths[specPath][method];
  if (!op) return [`${method.toUpperCase()} ${specPath}: nicht in der Spec`];
  const res = op.responses[String(status)];
  if (!res) return [`${method.toUpperCase()} ${specPath}: Status ${status} nicht dokumentiert`];
  const schema = res.content && res.content['application/json'] && res.content['application/json'].schema;
  if (!schema) return [`${method.toUpperCase()} ${specPath} (${status}): kein JSON-Schema in der Spec`];
  return validate(schema, body, opts);
}

module.exports = { validate, checkResponse };
