// Reports German in the parts of the repository that developers and operators read (AGENTS.md, rule 1).
//
//   npm run check:language        part of npm run check; exit code 1 if there are findings
//
// It checks file names and, depending on the kind of file:
//   JavaScript            comments, identifiers and strings; texts for the log and the hash chain as "log entry",
//                         console output and error messages as "output"
//   tests                 comments, identifiers, test titles and assertion messages (test data may be German;
//                         test/helpers counts as JavaScript)
//   everything else       the whole text (shell, YAML, SQL, CSS, HTML, Dockerfile, .env.example, English Markdown)
//
// German means: a word from german-words.txt or a letter that English does not have. In comments, Markdown and CSS, text in
// backticks or quotation marks does not count, because it names a value or a label. What may stay German is listed in
// exceptions.mjs with a reason; an exception that no longer matches anything is a finding too.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as espree from 'espree';
import { exceptions, terms } from './exceptions.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const words = new Set(fs.readFileSync(path.join(here, 'german-words.txt'), 'utf8').split('\n').filter(Boolean));
const allowedTerms = new Set(terms);

/** German words in a text. */
export function germanWords(text) {
  return (text.match(/[A-Za-zÀ-ÿ]+/g) || []).filter((w) => {
    const word = w.toLowerCase();
    return !allowedTerms.has(w) && (words.has(word) || /[äöüß]/.test(word));
  });
}

/** Splits an identifier or file name into its parts: `firmaMitKette` → firma, Mit, Kette. */
const parts = (name) => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').replace(/[_$\d.\-/]+/g, ' ');

/** Removes text in backticks and quotation marks (also across lines of a comment) and the targets of Markdown links. */
const withoutQuotes = (text) =>
  text
    .replace(/```[\s\S]*?```/g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/`[^`]*`|(?<=\])\([^)\s]*\)|„[^“”]*[“”]|“[^”]*”|"[^"]*"|(?<![A-Za-z])'[^'\n]*'(?![A-Za-z])/g, (m) => m.replace(/[^\n]/g, ' '));

/** Resolves escape sequences of a string without changing its lines: `\\u00fc` → ü, `\\n` → space. */
const withoutEscapes = (raw) =>
  raw
    .replace(/\\(?:u\{([0-9a-f]+)\}|u([0-9a-f]{4})|x([0-9a-f]{2}))/gi, (_, a, b, c) => String.fromCodePoint(parseInt(a || b || c, 16)))
    .replace(/\\[^\n]/g, ' ');

/** Findings in a text, one per line. */
function inText(text, kind, firstLine = 1) {
  return text.split('\n').flatMap((line, i) => {
    const found = germanWords(line);
    return found.length ? [{ line: firstLine + i, kind, words: found, text: line.trim() }] : [];
  });
}

const ASSERTIONS = /^(assert|ok|equal|deepEqual|strictEqual|notEqual|notDeepEqual|match|doesNotMatch|rejects|doesNotReject|throws|doesNotThrow|fail)$/;

/** Position of the message among the arguments of an assertion. For `throws` and `rejects` a string can already be second. */
const messageIndex = (name) => (name === 'fail' ? 0 : /^(ok|assert|throws|rejects|doesNotThrow|doesNotReject)$/.test(name) ? 1 : 2);

const calledName = (call) => (call.callee.type === 'MemberExpression' ? call.callee.property.name : call.callee.name);

/** `log(…)` and `appendAuditEntry(…)` write into the log and the hash chain; `console.log(…)` does not. */
const isLogEntry = (call) => /^(log|appendAuditEntry)$/.test(calledName(call)) && !(call.callee.object && /^(console|logger)$/.test(call.callee.object.name));

/** `test(…)`, `t.test(…)`, `test.skip(…)` and the like, but not `/…/.test(…)`. */
const isTest = ({ callee }) =>
  callee.type === 'MemberExpression'
    ? /^(test|t|it|describe)$/.test(callee.object.name) && /^(test|skip|only|todo)$/.test(callee.property.name)
    : /^(test|it|describe)$/.test(callee.name);

/** Functions that build an error with a message, besides `new …Error(…)`. */
const ERRORS = /^(\w*Error|badInput|badRequest|tooLarge|unauthorized|bad)$/;

/** `console.…(…)`, `logger.…(…)`, `new Error(…)`, `httpError(…)`: read by operators and developers, whatever else the file contains. */
const isOutput = (node) =>
  (node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && /^(console|logger)$/.test(node.callee.object.name)) ||
  (node.type === 'CallExpression' && node.callee.type === 'Identifier' && ERRORS.test(node.callee.name)) ||
  (node.type === 'NewExpression' && /Error$/.test(node.callee.name || ''));

/** Findings in JavaScript: comments, identifiers and strings (in tests only titles and assertion messages). */
export function inJavaScript(source, { test = false, module = false } = {}) {
  const ast = espree.parse(source, { ecmaVersion: 'latest', sourceType: module ? 'module' : 'commonjs', range: true, loc: true, comment: true });
  const findings = [];
  for (const c of ast.comments) findings.push(...inText(withoutQuotes(c.value), 'comment', c.loc.start.line));

  const string = (node, kind = 'string') => {
    if (node.type === 'TemplateLiteral') for (const q of node.quasis) findings.push(...inText(withoutEscapes(q.value.raw), kind, q.loc.start.line));
    else if (node.type === 'BinaryExpression' && node.operator === '+') [node.left, node.right].forEach((n) => string(n, kind));
    else if (node.type === 'Literal' && (typeof node.value === 'string' || node.regex)) findings.push(...inText(node.regex ? node.raw : withoutEscapes(node.raw.slice(1, -1)), kind, node.loc.start.line));
  };
  const visit = (node, kind = 'string') => {
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'Identifier') {
      const found = germanWords(parts(node.name));
      if (found.length) findings.push({ line: node.loc.start.line, kind: 'identifier', words: found, text: node.name });
    }
    if (test && node.type === 'CallExpression') {
      const name = calledName(node);
      if (isTest(node) && node.arguments[0]) string(node.arguments[0]);
      if (ASSERTIONS.test(name) && node.arguments.length > messageIndex(name)) {
        const message = node.arguments.at(-1);
        // `rejects(p, /…/)`: the pattern is what the test expects, not a message
        if (!message.regex) string(message);
      }
    }
    if (!test && node.type !== 'BinaryExpression') string(node, kind);
    if (node.type === 'CallExpression' && isLogEntry(node)) kind = 'log entry';
    if (isOutput(node)) kind = 'output';
    for (const k of Object.keys(node)) {
      if (k === 'range' || k === 'loc' || k === 'comments' || k === 'tokens') continue;
      const child = node[k];
      if (Array.isArray(child)) child.forEach((c) => visit(c, kind));
      else if (child && typeof child.type === 'string') visit(child, kind);
    }
  };
  visit(ast);
  // Every name once: a renamed variable otherwise fills the list
  const names = new Set();
  return findings.filter((f) => f.kind !== 'identifier' || (!names.has(f.text) && names.add(f.text))).sort((a, b) => a.line - b.line);
}

/** All findings in one file. */
export function inFile(file, source) {
  const name = germanWords(parts(file));
  const findings = name.length ? [{ line: 0, kind: 'name', words: name, text: file }] : [];
  if (/\.(js|mjs)$/.test(file)) findings.push(...inJavaScript(source, { test: file.startsWith('test/') && !file.startsWith('test/helpers/'), module: /\.mjs$|^public\/js\//.test(file) }));
  else findings.push(...inText(/\.(md|css)$/.test(file) ? withoutQuotes(source) : source, 'text'));
  return findings;
}

/** `*` matches within a folder, `**` across folders. */
const matches = (pattern, file) => {
  const source = pattern.split('**').map((part) => part.split('*').map((t) => t.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')).join('.*');
  return new RegExp(`^${source}$`).test(file);
};

const BINARY = /\.(png|jpe?g|webp|gif|ico|svg|woff2?|ttf|pdf|xsd|xsl|xslt|sch|gz|zip|lock)$/i;

/** Checks the given files; returns the findings that no exception covers, and the exceptions that cover nothing. */
export function check(files, read, list = exceptions) {
  const used = new Set();
  const open = [];
  for (const file of files) {
    const rules = list.filter((e) => e.files.some((p) => matches(p, file)));
    const whole = rules.find((e) => !e.kinds && !e.words);
    if (whole) {
      used.add(whole);
      continue;
    }
    for (const f of inFile(file, read(file))) {
      const left = f.words.filter((w) => {
        const rule = rules.find((e) => (!e.kinds || e.kinds.includes(f.kind)) && (!e.words || e.words.includes(w.toLowerCase())));
        if (rule) used.add(rule);
        return !rule;
      });
      if (left.length) open.push({ file, ...f, words: left });
    }
  }
  return { open, unused: list.filter((e) => !used.has(e)) };
}

/** Files under version control and new ones that are not ignored. */
export function repositoryFiles(root) {
  const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' });
  return out.split('\0').filter((f) => f && !BINARY.test(f) && fs.existsSync(path.join(root, f)) && fs.statSync(path.join(root, f)).isFile());
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.join(here, '..', '..');
  const { open, unused } = check(repositoryFiles(root), (f) => fs.readFileSync(path.join(root, f), 'utf8'));
  for (const f of open) console.log(`${f.file}${f.line ? `:${f.line}` : ''}  ${f.kind}  ${[...new Set(f.words)].join(', ')}  ${f.text.slice(0, 120)}`);
  for (const e of unused) console.log(`scripts/language-check/exceptions.mjs  exception without a match: ${e.files.join(', ')} (${e.reason})`);
  if (open.length || unused.length) {
    console.log(`\n${open.length} German passages, ${unused.length} unused exceptions. Translate them, or add an exception with a reason.`);
    process.exit(1);
  }
  console.log('Language check: no German outside the exceptions.');
}
