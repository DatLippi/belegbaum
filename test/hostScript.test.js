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
printf '%s\\n' "$* [image=$BELEGBAUM_IMAGE mail=$BELEGBAUM_MAIL_NETWORK block=$BELEGBAUM_OUTBOUND_BLOCK]" >> "${log}"
case "$1" in
  ps) echo belegbaum-proxy ;;
  inspect) case "$*" in *State.Running*) [ -n "$STOPPED" ] && echo false || echo true ;; *) echo running ;; esac ;;
  # Reads its input like psql: otherwise the script is sometimes still writing when the pipe closes, and fails
  compose) case "$*" in *' psql '*) cat >/dev/null ;; esac ;;
  run) case "$*" in *envAliases.js*|*BELEGBAUM_OUTBOUND_BLOCK*) [ -z "$OLD_IMAGE" ]; exit ;; esac ;;
esac
exit 0
`,
    { mode: 0o755 }
  );
  fs.writeFileSync(
    path.join(bin, 'ip'),
    `#!/bin/sh
[ -z "$NO_ADDRESS" ] || exit 0
echo '2: eth0    inet 192.0.2.10/24 brd 192.0.2.255 scope global eth0\\       valid_lft forever'
echo '2: eth0    inet6 2001:db8::10/64 scope global \\       valid_lft forever'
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
    assert.match(docker, /instance\.compose\.yml -f \S+instance\.mail\.compose\.yml up -d --wait \[image=belegbaum:lokal mail=post /, name);
  }
});

test('belegbaum-host: only an online instance joins a network with internet access, and every command keeps that', (t) => {
  const s = withInstance(t);
  const online = /instance\.online\.compose\.yml/;
  const settings = (name) => fs.readFileSync(path.join(s.instance(name), 'instanz.env'), 'utf8');
  const created = s.run(['new', 'two', 'two.example.org', '--online']);
  assert.equal(created.status, 0, created.out);
  assert.match(created.docker, online);
  assert.match(s.run(['start', 'two']).docker, online);
  assert.doesNotMatch(s.run(['start', 'one']).docker, online);
  const compose = s.run(['update']).docker.split('\n').filter((l) => l.startsWith('compose ') && l.includes('instanz.env'));
  assert.ok(compose.some((l) => online.test(l)));
  // The database and the one-off containers of the update stay without it
  for (const l of compose) assert.equal(online.test(l), l.includes('/two/') && / up -d --wait \[/.test(l), l);
  assert.match(s.run(['list']).out, /^one .* yes +running\ntwo .* no +running$/m);
  assert.match(settings('two'), /^BELEGBAUM_OFFLINE=0$/m);
});

test('belegbaum-host: online and offline switch an existing instance and change nothing else', (t) => {
  const s = withInstance(t);
  const file = path.join(s.instance('one'), 'instanz.env');
  const lines = () => fs.readFileSync(file, 'utf8').split('\n').sort();
  const before = lines();
  const on = s.run(['online', 'one']);
  assert.equal(on.status, 0, on.out);
  assert.match(on.docker, /instance\.online\.compose\.yml up -d --wait/);
  assert.deepEqual(lines(), before.map((l) => (l === 'BELEGBAUM_OFFLINE=1' ? 'BELEGBAUM_OFFLINE=0' : l)).sort());
  assert.equal(fs.statSync(file).mode & 0o777, 0o600, 'the passwords stay private');
  const off = s.run(['offline', 'one']);
  assert.equal(off.status, 0, off.out);
  assert.doesNotMatch(off.docker, /instance\.online/);
  const cut = off.docker.indexOf('network disconnect -f belegbaum-one-online belegbaum-one ');
  assert.ok(cut >= 0 && cut < off.docker.indexOf(' up -d'), 'cut off before the restart');
  assert.match(off.docker, /^network rm belegbaum-one-online /m);
  assert.deepEqual(lines(), before);
  assert.equal(s.run(['online', 'missing']).status, 1);
});

test('belegbaum-host: without a clear BELEGBAUM_OFFLINE=0 an instance stays without internet access', (t) => {
  const s = withInstance(t);
  const file = path.join(s.instance('one'), 'instanz.env');
  const rest = fs.readFileSync(file, 'utf8').replace(/^BELEGBAUM_OFFLINE=.*\n/m, '');
  for (const line of ['', 'BELEGBAUM_OFFLINE=\n', 'BELEGBAUM_OFFLINE=0\nBELEGBAUM_OFFLINE=1\n']) {
    fs.writeFileSync(file, rest + line);
    assert.doesNotMatch(s.run(['start', 'one']).docker, /instance\.online/, JSON.stringify(line));
  }
});

test('belegbaum-host: an online instance learns the addresses of the server', (t) => {
  const s = withInstance(t);
  assert.match(s.run(['online', 'one']).docker, /up -d --wait \[.* block=192\.0\.2\.10,2001:db8::10\]/);
  assert.match(s.run(['offline', 'one']).docker, /up -d --wait \[.* block=\]/);
  fs.appendFileSync(path.join(s.instance('one'), 'instanz.env'), 'BELEGBAUM_OUTBOUND_BLOCK=192.0.2.99\n');
  assert.match(s.run(['online', 'one']).docker, / block=192\.0\.2\.10,192\.0\.2\.99,2001:db8::10\]/, 'further addresses are kept');
  const file = path.join(s.instance('one'), 'instanz.env');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/192\.0\.2\.99$/m, '"192.0.2.99"'));
  assert.match(s.run(['start', 'one']).docker, / block=192\.0\.2\.10,192\.0\.2\.99,2001:db8::10\]/, 'quotes do not hide an address');
});

test('belegbaum-host: without the addresses or with an older program, nothing joins the network, but the instance still runs', (t) => {
  for (const [env, reason] of /** @type {[Record<string, string>, RegExp][]} */ ([[{ NO_ADDRESS: '1' }, /addresses of this server/], [{ OLD_IMAGE: '1' }, /too old/]])) {
    const s = withInstance(t);
    const file = path.join(s.instance('one'), 'instanz.env');
    const refused = s.run(['online', 'one'], { env });
    assert.equal(refused.status, 1);
    assert.match(refused.out, reason);
    assert.match(fs.readFileSync(file, 'utf8'), /^BELEGBAUM_OFFLINE=1$/m, 'nothing changed');
    assert.equal(s.run(['online', 'one']).status, 0);
    const started = s.run(['start', 'one'], { env });
    assert.equal(started.status, 0, started.out);
    assert.match(started.out, reason);
    assert.match(started.docker, /up -d --wait/);
    assert.doesNotMatch(started.docker, /instance\.online/);
    assert.equal(s.run(['stop', 'one'], { env }).status, 0);
  }
});

test('belegbaum-host: switching a stopped instance does not start it', (t) => {
  const s = withInstance(t);
  for (const [command, value] of [['online', '0'], ['offline', '1']]) {
    const r = s.run([command, 'one'], { env: { STOPPED: '1' } });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /stays so/);
    assert.doesNotMatch(r.docker, / up /);
    assert.match(fs.readFileSync(path.join(s.instance('one'), 'instanz.env'), 'utf8'), new RegExp(`^BELEGBAUM_OFFLINE=${value}$`, 'm'));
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
