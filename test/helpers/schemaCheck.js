'use strict';

/**
 * Minimal OpenAPI 3.0 schema checker for the contract test (`http-openapi-contract.integration.test.js`):
 * checks real responses against the spec. Supports `$ref`, `allOf`, `type`, `nullable`, `enum`, `required`,
 * `properties` and `items`. Unknown additional fields are allowed.
 *
 * `nullTolerant`: `null` counts as valid for every field. The model schemas (Client, Invoice, …) do not yet declare the
 * nullability of the database columns throughout; the envelope and all values other than `null` are checked strictly
 * all the same. Newly written schemas (Dashboard, Timer, …) are checked without this tolerance.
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
 * @returns {string[]} deviations (empty = valid)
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
 * Check the response of an operation against the spec.
 * @param {string} specPath path as in the spec, e.g. `/api/clients/{id}`
 * @param {string} method in lower case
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
