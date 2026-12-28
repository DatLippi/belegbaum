'use strict';

/**
 * Reads the messages for users from the source code (for test/errorMessages.test.js): texts of errors
 * (`new Error('…')`, `httpError(4xx, '…')`, `badInput('…')` …), the fields `error`, `message`, `reason` and `notice` of
 * objects, notes of the e-invoice check and return values of helper functions that report a problem as text.
 * Template literals become patterns: `${…}` → `{0}`, `{1}` …; texts joined with `+` count as one.
 */
const fs = require('fs');
const path = require('path');
const espree = require('espree');

const SRC = path.join(__dirname, '..', '..', 'src');

/** Functions whose first or second argument is a message. */
const CALLS = new Set(['Error', 'httpError', 'badInput', 'badRequest', 'tooLarge', 'unauthorized', 'importError', 'xmlError', 'lockError', 'bad', 'blockedError', 'PeriodLockedError', 'resolveStaleUpdate', 'confirmCode', 'err', 'warn']);
const FIELDS = new Set(['error', 'message', 'reason', 'notice', 'duplicate']);
/** Helper functions that return a problem as text (`null` = everything all right). */
const RETURNING = new Set(['depositApplyError', 'quoteAcceptanceError', 'weakPassword', 'checkUrl', 'invalid', 'invalidWebhook']);

function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return ['fonts', 'locales', 'migrations'].includes(e.name) ? [] : files(p);
    return e.name.endsWith('.js') ? [p] : [];
  });
}

/** Texts of an expression as patterns: both branches of a condition, joined texts as one. @returns {string[]} */
function texts(node) {
  if (!node) return [];
  if (node.type === 'Literal') return typeof node.value === 'string' ? [node.value] : [];
  if (node.type === 'TemplateLiteral') {
    return [node.quasis.map((q, i) => q.value.cooked + (i < node.expressions.length ? `{${i}}` : '')).join('')];
  }
  if (node.type === 'ConditionalExpression') return [...texts(node.consequent), ...texts(node.alternate)];
  if (node.type === 'LogicalExpression') return [...texts(node.left), ...texts(node.right)];
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const [left] = texts(node.left);
    const [right] = texts(node.right);
    if (left === undefined) return [];
    return [right === undefined ? left : left + right];
  }
  return [];
}

const calleeName = (node) => (node.callee.type === 'Identifier' ? node.callee.name : node.callee.type === 'MemberExpression' && !node.callee.computed ? node.callee.property.name : '');

/** Every node of a syntax tree with the name of the function around it. */
function walk(node, visit, fn = '') {
  if (!node || typeof node.type !== 'string') return;
  const name = node.type === 'FunctionDeclaration' ? node.id.name : fn;
  visit(node, name);
  for (const key of Object.keys(node)) {
    const child = node[key];
    if (Array.isArray(child)) child.forEach((c) => walk(c, visit, name));
    else if (child && typeof child === 'object') walk(child, visit, name);
  }
}

/** Only sentences and terms, no keys such as 'conflict' and no numbers. */
const isText = (s) => /[a-z]{2}/i.test(s) && (/\s/.test(s.trim()) || /^[A-Z]/.test(s));

/** @returns {Map<string, string[]>} pattern → places (file:line) */
function scanMessages() {
  const found = new Map();
  for (const file of files(SRC)) {
    const rel = path.relative(path.join(SRC, '..'), file);
    // API description, command line and database set-up have no messages for users of the interface
    if (['openapi.js', 'updateProcedure.js', 'seed.js', 'securityChecks.js'].includes(path.basename(file))) continue;
    const ast = espree.parse(fs.readFileSync(file, 'utf8'), { ecmaVersion: 'latest', loc: true });
    const add = (node, list) => {
      for (const s of list) if (isText(s)) found.set(s, [...(found.get(s) || []), `${rel}:${node.loc.start.line}`]);
    };
    walk(ast, (node, fn) => {
      if ((node.type === 'CallExpression' || node.type === 'NewExpression') && CALLS.has(calleeName(node))) {
        // console.warn/logger.warn write to the log
        if (node.callee.type === 'MemberExpression') return;
        for (const arg of node.arguments) add(node, texts(arg));
      } else if (node.type === 'CallExpression' && calleeName(node) === 'push' && node.callee.type === 'MemberExpression' && node.callee.object.name === 'warnings') {
        add(node, texts(node.arguments[0]));
      } else if (node.type === 'Property' && !node.computed && FIELDS.has(node.key.name)) {
        add(node, texts(node.value));
      } else if (node.type === 'ReturnStatement' && RETURNING.has(fn)) {
        add(node, texts(node.argument));
      }
    });
  }
  return found;
}

/** All texts in the source code as patterns, to find entries of the catalogue that nobody uses any more. */
function allTexts() {
  const all = new Set();
  for (const file of files(SRC)) {
    walk(espree.parse(fs.readFileSync(file, 'utf8'), { ecmaVersion: 'latest' }), (node) => {
      if (['Literal', 'TemplateLiteral', 'BinaryExpression'].includes(node.type)) for (const s of texts(node)) all.add(s);
    });
  }
  return all;
}

module.exports = { scanMessages, allTexts };
