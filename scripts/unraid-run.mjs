/**
 * Starts a container from an Unraid template without Unraid, with the `docker run` options that Unraid derives from it:
 * network, extra parameters, ports, paths and variables. An empty value takes the default, as in the form of Unraid.
 * The CI tries the templates in deploy/unraid with it (.github/workflows/install.yml); the form itself is not covered.
 *
 * Usage: node scripts/unraid-run.mjs [--print] <template.xml> [<target>=<value> ...]
 *        <target> is the attribute Target of the template, e.g. PGPASSWORD=… or /app/data=/tmp/data
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const { parseXml, children, text } = createRequire(import.meta.url)('../src/xml.js');

const args = process.argv.slice(2);
const print = args[0] === '--print';
if (print) args.shift();
const [file, ...settings] = args;
if (!file) {
  console.error('Usage: unraid-run.mjs [--print] <template.xml> [<target>=<value> ...]');
  process.exit(2);
}

const values = new Map(settings.map((s) => [s.slice(0, s.indexOf('=')), s.slice(s.indexOf('=') + 1)]));
const template = parseXml(fs.readFileSync(file, 'utf8'));
const run = ['run', '-d', `--name=${text(template, 'Name')}`, `--net=${text(template, 'Network')}`];
run.push(...(text(template, 'ExtraParams') || '').split(/\s+/).filter(Boolean));

for (const { attrs } of children(template, 'Config')) {
  const value = values.get(attrs.Target) || attrs.Default;
  values.delete(attrs.Target);
  if (!value && attrs.Required === 'true') throw new Error(`${file}: "${attrs.Name}" (${attrs.Target}) needs a value`);
  if (attrs.Type === 'Port') run.push('-p', `${value}:${attrs.Target}/${attrs.Mode}`);
  else if (attrs.Type === 'Path') run.push('-v', `${value}:${attrs.Target}:${attrs.Mode}`);
  else if (attrs.Type === 'Variable') run.push('-e', `${attrs.Target}=${value}`);
  else throw new Error(`${file}: unknown type ${attrs.Type}`);
}
if (values.size) throw new Error(`${file}: no such target: ${[...values.keys()].join(', ')}`);
run.push(text(template, 'Repository'));

if (print) console.log(JSON.stringify(run));
else process.exit(spawnSync('docker', run, { stdio: 'inherit' }).status ?? 1);
