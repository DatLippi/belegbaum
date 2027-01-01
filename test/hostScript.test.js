'use strict';

/**
 * deploy/belegbaum-host with a dummy instead of Docker: every former German command name and option does the same as the
 * current one, and instances whose instanz.env still has the old setting names keep working.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..');
const script = path.join(root, 'deploy', 'belegbaum-host');

/** Server folder of its own with a dummy `docker` that records its calls. */
function server(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-host-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin');
  const home = path.join(dir, 'home');
  const log = path.join(dir, 'docker.log');
  fs.mkdirSync(bin);
  fs.mkdirSync(path.join(home, 'proxy', 'sites'), { recursive: true }); // created by `belegbaum-host proxy`
  fs.writeFileSync(
    path.join(bin, 'docker'),
    `#!/bin/sh
printf '%s\\n' "$* [image=$BELEGBAUM_IMAGE mail=$BELEGBAUM_MAIL_NETWORK]" >> "${log}"
case "$1" in
  ps) echo belegbaum-proxy ;;
  inspect) echo running ;;
  # Reads its input like psql: otherwise the script is sometimes still writing when the pipe closes, and fails
  compose) case "$*" in *' psql '*) cat >/dev/null ;; esac ;;
  run) case "$*" in *envAliases.js*) [ -z "$OLD_IMAGE" ]; exit ;; esac ;;
esac
exit 0
`,
    { mode: 0o755 }
  );
  /** Runs the script; returns exit code, output and Docker calls without paths and times. */
  const run = (args, { input = '', env = {} } = {}) => {
    fs.rmSync(log, { force: true });
    const r = spawnSync('bash', [script, ...args], {
      input,
      encoding: 'utf8',
      env: { PATH: `${bin}:${process.env.PATH}`, HOME: dir, BELEGBAUM_HOME: home, BELEGBAUM_BUILD: 'test', ...env },
    });
    const plain = (s) => s.replaceAll(dir, '<dir>').replace(/\d{4}-\d{2}-\d{2}-\d{6}/g, '<time>');
    return { status: r.status, out: plain(r.stdout + r.stderr), docker: plain(fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '') };
  };
  return { home, run, instance: (name) => path.join(home, 'instanzen', name) };
}

const withInstance = (t) => {
  const s = server(t);
  const r = s.run(['new', 'one', 'one.example.org']);
  assert.equal(r.status, 0, r.out);
  return s;
};

for (const [old, current, args] of /** @type {[string, string, string[]][]} */ ([
  ['bauen', 'build', []],
  ['konto', 'account', ['one', 'a@example.org', 'Anna']],
  ['einrichtungscode', 'setup-code', ['one']],
  ['liste', 'list', []],
  ['stopp', 'stop', ['one']],
  ['sicherung', 'backup', ['one']],
  ['pruefen', 'check', ['one']],
  ['update-protokoll', 'update-log', ['one']],
  ['siegel', 'seal', ['one', '--json']],
  ['hilfe', 'help', []],
])) {
  test(`belegbaum-host: ${old} is ${current}`, (t) => {
    const s = withInstance(t);
    const now = s.run([current, ...args]);
    assert.equal(now.status, 0, now.out);
    assert.ok(now.out || now.docker, 'does something');
    assert.deepEqual(s.run([old, ...args]), now);
  });
}

for (const [old, current] of [['zurueck', 'rollback'], ['loeschen', 'delete']]) {
  test(`belegbaum-host: ${old} is ${current}`, (t) => {
    const results = [current, old].map((command) => {
      const s = withInstance(t);
      assert.equal(s.run(['backup', 'one']).status, 0);
      const cancelled = s.run([command, 'one'], { input: 'two\n' });
      assert.equal(cancelled.status, 1);
      assert.match(cancelled.out, /Cancelled/);
      const r = s.run([command, 'one'], { input: 'one\n' });
      assert.equal(r.status, 0, r.out);
      assert.equal(fs.existsSync(s.instance('one')), current === 'rollback', 'only delete removes the folder');
      return r;
    });
    assert.deepEqual(results[1], results[0]);
  });
}

for (const [old, current, first] of [['neu', 'new', 'one'], ['einrichten', 'setup', null]]) {
  test(`belegbaum-host: ${old} is ${current}, --hinweis is --notice and --sperrhinweis is --blocked-text`, (t) => {
    const settings = (command, notice, blocked) => {
      const s = server(t);
      const where = first ? [first, 'one.example.org'] : ['one.example.org', 'admin@example.org'];
      const r = s.run([command, ...where, notice, 'Trial run', blocked, 'Not here']);
      assert.equal(r.status, 0, r.out);
      return fs.readFileSync(path.join(s.instance('one'), 'instanz.env'), 'utf8').replace(/=[0-9a-f]{24,}$/gm, '=<secret>').replace(/^INSTANZ_DIR=.*$/m, '');
    };
    const now = settings(current, '--notice', '--blocked-text');
    assert.match(now, /^BELEGBAUM_NOTICE="Trial run"$/m);
    assert.match(now, /^BELEGBAUM_BLOCKED_TEXT="Not here"$/m);
    assert.equal(settings(old, '--hinweis', '--sperrhinweis'), now);
  });
}

test('belegbaum-host: with an image from before the rename, a new instance gets the setting names that image reads', (t) => {
  const s = server(t);
  assert.equal(s.run(['new', 'one', 'one.example.org', '--beta'], { env: { OLD_IMAGE: '1' } }).status, 0);
  const env = fs.readFileSync(path.join(s.instance('one'), 'instanz.env'), 'utf8');
  assert.match(env, /^BELEGBAUM_HINWEIS="Beta-Testlauf/m);
  assert.match(env, /^BELEGBAUM_SPERRHINWEIS="Beta-Testlauf/m);
});

test('belegbaum-host: seal --compare reaches containers under the name that older images know too', (t) => {
  const s = withInstance(t);
  const r = s.run(['seal', 'one', '--compare'], { input: '{}' });
  assert.match(r.docker, /scripts\/wartung\.js siegel --vergleiche /);
  assert.deepEqual(s.run(['siegel', 'one', '--vergleiche'], { input: '{}' }), r);
});

test('belegbaum-host: BELEGBAUM_HINWEIS_STANDARD is BELEGBAUM_NOTICE_DEFAULT', (t) => {
  for (const name of ['BELEGBAUM_HINWEIS_STANDARD', 'BELEGBAUM_NOTICE_DEFAULT']) {
    const s = server(t);
    assert.equal(s.run(['new', 'one', 'one.example.org'], { env: { [name]: 'Trial run' } }).status, 0);
    assert.match(fs.readFileSync(path.join(s.instance('one'), 'instanz.env'), 'utf8'), /^BELEGBAUM_NOTICE="Trial run"$/m, name);
  }
});

test('belegbaum-host: BELEGBAUM_IMAGE_VORHER is BELEGBAUM_IMAGE_PREVIOUS; the default tag stays belegbaum:vorher-<name>', (t) => {
  const s = withInstance(t);
  assert.match(s.run(['update']).docker, /^tag belegbaum:lokal belegbaum:vorher-one /m);
  for (const name of ['BELEGBAUM_IMAGE_VORHER', 'BELEGBAUM_IMAGE_PREVIOUS']) {
    assert.match(s.run(['update'], { env: { [name]: 'shop:old' } }).docker, /^tag belegbaum:lokal shop:old-one /m, name);
  }
});

test('belegbaum-host: an instanz.env with BELEGBAUM_MAILNETZ joins the mail network like BELEGBAUM_MAIL_NETWORK', (t) => {
  for (const name of ['BELEGBAUM_MAILNETZ', 'BELEGBAUM_MAIL_NETWORK']) {
    const s = withInstance(t);
    fs.appendFileSync(path.join(s.instance('one'), 'instanz.env'), `${name}=post\n`);
    const { docker } = s.run(['start', 'one']);
    assert.match(docker, /instance\.compose\.yml -f \S+instance\.mail\.compose\.yml up -d --wait \[image=belegbaum:lokal mail=post\]/, name);
  }
});

test('belegbaum-host: a marker left by an older version still counts', (t) => {
  const s = withInstance(t);
  fs.writeFileSync(path.join(s.instance('one'), 'UPDATE-ANGEHALTEN'), 'Update von one abgebrochen\nSICHERUNG=/x.dump\nVERAENDERT=1\n');
  const r = s.run(['start', 'one']);
  assert.match(r.out, /was halted/);
  assert.match(r.docker, /up -d --wait \[image=belegbaum:vorher-one /);
});

test('belegbaum-host: unknown commands show the help and end with exit code 2', (t) => {
  const r = server(t).run(['gibtsnicht']);
  assert.equal(r.status, 2);
  assert.match(r.out, /First setup/);
});
