'use strict';

/**
 * `belegbaum-host offsite` with a dummy instead of Docker: what it reports when restic or the restore test fails, that the test never touches
 * the instance, and that nothing is lost on the way. The real thing, with restic, SFTP and PostgreSQL, runs in .github/workflows/install.yml.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const script = path.join(__dirname, '..', 'deploy', 'belegbaum-host');

// Answers like Docker. FAIL holds `<step>=<exit code>` pairs: a restic command, `dump`, `load` or `verdict`.
const DOCKER = `#!/bin/bash
echo "\${*//$'\\n'/ }" >>"$DUMMY/docker.log"
step() { local f; for f in $FAIL; do [ "\${f%=*}" = "$1" ] && exit "\${f#*=}"; done; return 0; }
all=" $* "
case "$all" in
  *' --retry-lock 30m '*)
    rest="\${all#*--retry-lock 30m }"; rest="\${rest#--no-cache }"; command="\${rest%% *}"
    for a in "$@"; do case "$a" in *:/offsite/key:ro) key="$(cat "\${a%%:*}")" ;; *:/belegbaum/backup.env:ro) cp "\${a%%:*}" "$DUMMY/backup.env" ;; *:/restored) target="\${a%%:*}" ;; esac; done
    step "$command"
    if [ "$command" = cat ]; then
      [ -f "$DUMMY/repository" ] || exit 10
      [ "$key" = "$(cat "$DUMMY/repository")" ] || exit 12
    fi
    [ "$command" = init ] && echo "$key" >"$DUMMY/repository"
    [ "$command" = snapshots ] && echo '[{"id":"0123456789abcdef"}]'
    [ "$command" = stats ] && echo '{"total_size":1000,"total_file_count":1}'
    # Only the way back restores into a folder, the test into a volume
    if [ "$command" = restore ] && [[ "$target" == /* ]]; then cp "$DUMMY/backup.env" "$DUMMY/saved/instanz.env" "$target/"; echo dump >"$target/database.dump"; fi
    exit 0 ;;
  *' pg_dump '*) echo partial; step dump ;;
  *' pg_restore '*) cat >/dev/null; step load ;;
  *' psql '*pg_database_size*) echo 8000 ;;
  *' psql '*) cat >/dev/null ;;
  *' check-restored '*) step verdict ;;
  *'offsite-status.json'*' -i '*|*' -i '*'offsite-status.json'*) cat >"$DUMMY/status.json" ;;
  *' cat /restored/backup.env '*) cat "$DUMMY/backup.env" ;;
  *' --entrypoint ssh-keygen '*) for a in "$@"; do case "$a" in *:/ssh) touch "\${a%%:*}/id_ed25519" ;; esac; done ;;
  *'find /restored'*) for a in "$@"; do case "$a" in *:/restored) find "\${a%%:*}" -mindepth 1 -maxdepth 1 ! -name RESTORE-INCOMPLETE -exec rm -rf {} + ;; esac; done ;;
  *' --entrypoint cat '*) echo 'ssh-ed25519 AAAA belegbaum-offsite' ;;
  ' ps '*) echo belegbaum-proxy ;;
  ' info -f '*) echo / ;;
esac
exit 0
`;

/** Server with one instance. `place` is the folder that stands for the second place. */
function server(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-offsite-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  const place = path.join(dir, 'place');
  const systemd = path.join(dir, 'systemd');
  for (const d of ['bin', 'saved', 'place', 'systemd', 'home/proxy/sites']) fs.mkdirSync(path.join(dir, d), { recursive: true });
  fs.writeFileSync(path.join(dir, 'bin', 'docker'), DOCKER, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'bin', 'systemctl'), '#!/bin/sh\necho "$*" >>"$DUMMY/systemctl.log"\n', { mode: 0o755 });
  const run = (args, { input = '', fail = '', env = {} } = {}) => {
    fs.rmSync(path.join(dir, 'docker.log'), { force: true });
    const r = spawnSync('bash', [script, ...args], {
      input,
      encoding: 'utf8',
      env: { PATH: `${dir}/bin:${process.env.PATH}`, HOME: dir, DUMMY: dir, FAIL: fail, BELEGBAUM_HOME: home, BELEGBAUM_SYSTEMD_DIR: systemd, BELEGBAUM_BUILD: 'test', ...env },
    });
    return { status: r.status, out: r.stdout + r.stderr, docker: fs.existsSync(path.join(dir, 'docker.log')) ? fs.readFileSync(path.join(dir, 'docker.log'), 'utf8') : '' };
  };
  const instance = path.join(home, 'instanzen', 'one');
  const created = run(['new', 'one', 'one.example.org']);
  assert.equal(created.status, 0, created.out);
  fs.copyFileSync(path.join(instance, 'instanz.env'), path.join(dir, 'saved', 'instanz.env'));
  return {
    dir, home, place, systemd, run, instance,
    key: () => fs.readFileSync(path.join(home, 'offsite', 'key'), 'utf8').trim(),
    /** What the instance gets to read (src/failureAlerts.js). */
    status: () => JSON.parse(fs.readFileSync(path.join(dir, 'status.json'), 'utf8')),
  };
}

function withOffsite(t) {
  const s = server(t);
  const r = s.run(['offsite', 'setup', s.place]);
  assert.equal(r.status, 0, r.out);
  return { ...s, setup: r };
}

test('setup: creates the key, says what it is for, backs up, tests and sets the timers', (t) => {
  const s = withOffsite(t);
  assert.match(s.key(), /^([0-9a-f]{4}-){7}[0-9a-f]{4}$/);
  assert.ok(s.setup.out.includes(s.key()));
  assert.match(s.setup.out, /outside this server[\s\S]*worthless/);
  assert.match(s.setup.out, /same disk as the instances/, 'the folder of the test is on the same disk');
  assert.equal(fs.statSync(path.join(s.home, 'offsite', 'key')).mode & 0o077, 0);
  assert.equal(fs.statSync(path.join(s.home, 'offsite', 'offsite.env')).mode & 0o077, 0);
  const { backup, test: drill } = s.status();
  assert.ok(Date.parse(backup.ok_at) && Date.parse(drill.ok_at));
  assert.deepEqual([backup.failed_at, drill.failed_at], ['', '']);
  assert.match(fs.readFileSync(path.join(s.systemd, 'belegbaum-offsite-backup.service'), 'utf8'), /ExecStart=".*belegbaum-host" offsite backup\n/);
  assert.match(fs.readFileSync(path.join(s.systemd, 'belegbaum-offsite-test.timer'), 'utf8'), /OnCalendar=Sun /);
  assert.deepEqual(fs.readdirSync(path.join(s.home, 'offsite', 'work')), [], 'no unencrypted dump stays behind');
});

test('backup: database, attachments and settings, but not the backups of the app', (t) => {
  const s = withOffsite(t);
  const { docker } = s.run(['offsite', 'backup', 'one']);
  const call = docker.split('\n').find((l) => l.includes(' backup --quiet ')) || '';
  for (const part of ['database.dump', 'data', 'instanz.env', 'backup.env']) assert.ok(call.includes(`:/belegbaum/${part}:ro`), part);
  assert.match(call, /--exclude \/belegbaum\/data\/backups\/\*/);
  assert.match(call, /restic\/restic:[\d.]+@sha256:[0-9a-f]{64}/, 'fixed version with checksum');
  assert.ok(!docker.includes(s.key()), 'the key is no argument, it would show up in the process list');
});

test('backup fails: reported, the last success stays known', (t) => {
  const s = withOffsite(t);
  const before = s.status().backup.ok_at;
  for (const [fail, reason] of [['backup=1', 'failed'], ['backup=3', 'failed'], ['backup=10', 'failed'], ['dump=1', 'failed'], ['backup=12', 'key']]) {
    const r = s.run(['offsite', 'backup'], { fail });
    assert.equal(r.status, 1, fail);
    const { backup } = s.status();
    assert.equal(backup.reason, reason, fail);
    assert.ok(backup.failed_at, fail);
    assert.equal(backup.ok_at, before, fail);
    if (fail === 'dump=1') assert.doesNotMatch(r.docker, / backup --quiet /, 'half a dump is not stored');
  }
  assert.equal(s.run(['offsite', 'backup']).status, 0);
  assert.deepEqual([s.status().backup.failed_at, s.status().backup.reason], ['', '']);
});

test('restore test: a damaged backup, a wrong key and a broken chain are reported, and old backups stay', (t) => {
  const s = withOffsite(t);
  for (const [fail, reason] of [['check=1', 'failed'], ['check=12', 'key'], ['restore=1', 'failed'], ['restore=12', 'key'], ['load=1', 'failed'], ['verdict=1', 'failed']]) {
    const r = s.run(['offsite', 'test'], { fail });
    assert.equal(r.status, 1, fail);
    assert.equal(s.status().test.reason, reason, fail);
    assert.match(r.out, /restore test NOT passed/);
    assert.doesNotMatch(r.docker, / forget /, `${fail}: nothing is deleted after a failed test`);
  }
  const good = s.run(['offsite', 'test']);
  assert.equal(good.status, 0, good.out);
  assert.equal(s.status().test.failed_at, '');
  assert.match(good.docker, / forget .*--keep-daily 14 .*--prune/);
});

test('restore test: an image that does not know the check says nothing about the backup', (t) => {
  const s = withOffsite(t);
  const r = s.run(['offsite', 'test'], { fail: 'verdict=64' });
  assert.equal(r.status, 1);
  assert.match(r.out, /belegbaum-host update/);
  assert.equal(s.status().test.failed_at, '');
});

test('setup on an existing backup: an instance of the same name has to be confirmed', (t) => {
  const s = withOffsite(t);
  const key = s.key();
  fs.rmSync(path.join(s.home, 'offsite', 'key'));
  const no = s.run(['offsite', 'setup', s.place], { input: `${key}\n\n` });
  assert.equal(no.status, 1);
  assert.match(no.out, /offsite restore one/);
  assert.doesNotMatch(no.docker, / backup --quiet /);
  const yes = s.run(['offsite', 'setup', s.place], { input: `${key}\none\n` });
  assert.equal(yes.status, 0, yes.out);
});

test('a restore that was cut off is skipped by update and backup, and can be repeated', (t) => {
  const s = withOffsite(t);
  fs.writeFileSync(path.join(s.instance, 'RESTORE-INCOMPLETE'), '');
  assert.match(s.run(['offsite', 'backup']).out, /No instances yet/);
  assert.match(s.run(['update']).out, /one is skipped/);
  for (const command of ['start', 'rollback']) assert.match(s.run([command, 'one'], { input: 'one\n' }).out, /was cut off\. Repeat it/, command);
  assert.match(s.run(['offsite', 'restore', 'one']).docker, /find \/restored -mindepth 1/);
});

test('restore test: works on a volume, a network and a database of its own, and removes them', (t) => {
  const s = withOffsite(t);
  for (const fail of ['', 'load=1']) {
    const { docker } = s.run(['offsite', 'test', 'one'], { fail });
    const lines = docker.split('\n');
    // Reads the folder of the instance nowhere except for handing over the result
    for (const line of lines.filter((l) => l.includes(s.instance))) assert.match(line, /offsite-status\.json/);
    assert.ok(!lines.some((l) => l.startsWith('compose') && !l.startsWith('compose version')), 'no command reaches the containers of the instance');
    assert.match(docker, /network create --internal belegbaum-offsite-test-one/);
    const removed = lines.lastIndexOf('volume rm -f belegbaum-offsite-test-one');
    assert.ok(removed > lines.findIndex((l) => l.includes('pg_restore')), 'cleaned up afterwards');
    assert.match(docker, /pg_restore -U belegbaum_app /, 'not as superuser');
  }
});

test('restore test: the latest backup is missing at the second place', (t) => {
  const s = withOffsite(t);
  fs.writeFileSync(path.join(s.dir, 'backup.env'), 'NAME=one\nCREATED=2020-01-01T00:00:00Z\n');
  const r = s.run(['offsite', 'test']);
  assert.equal(r.status, 1);
  assert.match(r.out, /It is missing there/);
  assert.equal(s.status().test.reason, 'failed');
});

test('OFFSITE_KEEP=off deletes nothing, and a new setup keeps that', (t) => {
  const s = withOffsite(t);
  const file = path.join(s.home, 'offsite', 'offsite.env');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^OFFSITE_KEEP=.*$/m, 'OFFSITE_KEEP=off'));
  const key = s.key();
  const again = s.run(['offsite', 'setup', s.place]);
  assert.equal(again.status, 0, again.out);
  assert.equal(s.key(), key);
  assert.doesNotMatch(again.docker, / forget /);
});

test('new server: setup asks for the key, a wrong one changes nothing, restore creates the instance', (t) => {
  const s = withOffsite(t);
  const key = s.key();
  const other = path.join(s.dir, 'new-home');
  fs.mkdirSync(path.join(other, 'proxy', 'sites'), { recursive: true });
  const env = { BELEGBAUM_HOME: other };
  const wrong = s.run(['offsite', 'setup', s.place], { env, input: 'abcd\n' });
  assert.equal(wrong.status, 1);
  assert.match(wrong.out, /does not open the backup/);
  assert.equal(fs.existsSync(path.join(other, 'offsite', 'key')), false);
  assert.equal(s.run(['offsite', 'restore', 'one'], { env }).status, 1, 'not without a second place');

  const right = s.run(['offsite', 'setup', s.place], { env, input: ` ${key} \n` });
  assert.equal(right.status, 0, right.out);
  assert.match(right.out, /No instances yet/);

  const dir = path.join(other, 'instanzen', 'one');
  for (const fail of ['restore=1', 'restore=12', 'load=1']) {
    assert.equal(s.run(['offsite', 'restore', 'one'], { env, fail }).status, 1);
    assert.equal(fs.existsSync(dir), false, `${fail}: nothing stays behind`);
  }
  const r = s.run(['offsite', 'restore', 'one', '--address', 'new.example.org'], { env });
  assert.equal(r.status, 0, r.out);
  const settings = fs.readFileSync(path.join(dir, 'instanz.env'), 'utf8');
  const old = fs.readFileSync(path.join(s.instance, 'instanz.env'), 'utf8');
  const secret = /^BELEGBAUM_SECRET=.+$/m;
  assert.equal((secret.exec(settings) || [])[0], (secret.exec(old) || ['?'])[0]);
  assert.match(settings, new RegExp(`^INSTANZ_DIR=${dir}$`, 'm'));
  assert.match(settings, /^BELEGBAUM_PUBLIC_URL=https:\/\/new\.example\.org$/m);
  assert.match(fs.readFileSync(path.join(other, 'proxy', 'sites', 'one.caddy'), 'utf8'), /new\.example\.org \{/);
  assert.match(s.run(['offsite', 'restore', 'one'], { env }).out, /never overwrites one/);
});

test('restore: with findings the data stays, but the instance does not start', (t) => {
  const s = withOffsite(t);
  fs.renameSync(s.instance, `${s.instance}-old`);
  const r = s.run(['offsite', 'restore', 'one'], { fail: 'verdict=1' });
  assert.equal(r.status, 1);
  assert.match(r.out, /not started/);
  assert.ok(fs.existsSync(path.join(s.instance, 'instanz.env')));
  assert.doesNotMatch(r.docker, /compose .* up -d --wait$/m);
});

test('SFTP: the first call shows the public key and stops, the second one goes on', (t) => {
  const s = server(t);
  const first = s.run(['offsite', 'setup', 'sftp://backup@nas.example.org//belegbaum']);
  assert.equal(first.status, 1);
  assert.match(first.out, /ssh-ed25519 AAAA[\s\S]*run the same command again/);
  const second = s.run(['offsite', 'setup', 'sftp://backup@nas.example.org//belegbaum']);
  assert.equal(second.status, 0, second.out);
});

test('S3 and REST: credentials go into the protected file, never into an argument', (t) => {
  const s = server(t);
  assert.match(s.run(['offsite', 'setup', 's3:https://s3.example.org/bucket']).out, /Access key ID is missing/);
  const r = s.run(['offsite', 'setup', 's3:https://s3.example.org/bucket'], { input: 'my-id\nmy-secret\n' });
  assert.equal(r.status, 0, r.out);
  assert.match(fs.readFileSync(path.join(s.home, 'offsite', 'offsite.env'), 'utf8'), /^AWS_SECRET_ACCESS_KEY=my-secret$/m);
  assert.doesNotMatch(r.docker + r.out, /my-secret/);
  assert.match(s.run(['offsite', 'setup', 'rest:https://me:pw@host/x']).out, /without user and password/);
});

test('place that cannot be reached or does not exist: nothing is set up', (t) => {
  const s = server(t);
  assert.match(s.run(['offsite', 'setup', path.join(s.dir, 'not-mounted')]).out, /Is the drive mounted/);
  const r = s.run(['offsite', 'setup', s.place], { fail: 'cat=1' });
  assert.equal(r.status, 1);
  assert.match(r.out, /cannot be reached/);
  assert.equal(fs.existsSync(path.join(s.home, 'offsite', 'offsite.env')), false);
});

test('off stops the timers and keeps key and settings; delete points to the backups that remain', (t) => {
  const s = withOffsite(t);
  assert.equal(s.run(['offsite', 'off']).status, 0);
  assert.deepEqual(fs.readdirSync(s.systemd), []);
  assert.ok(s.key());
  assert.match(s.run(['delete', 'one'], { input: 'one\n' }).out, /offsite forget one/);
  assert.equal(s.run(['offsite', 'forget', 'one'], { input: 'two\n' }).status, 1);
  assert.match(s.run(['offsite', 'forget', 'one'], { input: 'one\n' }).docker, /forget --quiet --host one --unsafe-allow-remove-all --prune/);
});
