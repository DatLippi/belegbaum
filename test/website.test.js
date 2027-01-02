'use strict';

// Project page (website/): links, metadata and the lock that keeps an unfinished page from being published.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, '..');
const load = (file) => import(pathToFileURL(path.join(root, 'website', file)).href);
const owner = {
  SITE_URL: 'https://example.org/belegbaum',
  SITE_OWNER: 'Erika Beispiel',
  SITE_ADDRESS: 'Musterweg 1; 12345 Musterstadt',
  SITE_EMAIL: 'erika@example.org',
  SITE_HOST: 'Example Hosting; Serverstr. 2; 12345 Musterstadt',
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'belegbaum-site-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const htmlFiles = (dir) => fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.html'));
const attributes = (html, name) => [...html.matchAll(new RegExp(`\\s${name}="([^"]*)"`, 'g'))].map((m) => m[1]);
const decode = (text) => text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

/** Links and pictures whose target is missing, and everything that would be loaded from another server. */
function problems(dir) {
  const found = [];
  for (const file of htmlFiles(dir)) {
    const html = fs.readFileSync(path.join(dir, file), 'utf8');
    const loaded = [...attributes(html, 'src'), ...attributes(html, 'srcset'), ...[...html.matchAll(/<link rel="(?:stylesheet|icon)" href="([^"]+)"/g)].map((m) => m[1])];
    for (const src of loaded) if (/^(https?:)?\/\//.test(src)) found.push(`${file}: loads ${src}`);
    for (const target of [...loaded, ...attributes(html, 'href')]) {
      if (/^[a-z]+:/i.test(target)) continue;
      const [address, hash] = decode(target).split('#');
      const inSite = address.startsWith('/') ? address.replace(/^\/belegbaum\//, '') : path.join(path.dirname(file), address);
      let to = address ? path.join(dir, inSite) : path.join(dir, file);
      if (fs.existsSync(to) && fs.statSync(to).isDirectory()) to = path.join(to, 'index.html');
      if (!fs.existsSync(to)) found.push(`${file}: ${target} is missing`);
      else if (hash && !fs.readFileSync(to, 'utf8').includes(`id="${hash}"`)) found.push(`${file}: no anchor for ${target}`);
    }
  }
  return found;
}

test('draft: every link leads somewhere, nothing comes from other servers, search engines stay out', async () => {
  const { build } = await load('build.mjs');
  const out = path.join(tmp, 'draft');
  build({ out, env: {} });
  assert.deepEqual(problems(out), []);
  assert.ok(htmlFiles(out).length >= 11);
  for (const file of htmlFiles(out)) {
    const html = fs.readFileSync(path.join(out, file), 'utf8');
    assert.match(html, /<meta name="robots" content="noindex">/, file);
    assert.equal(html.match(/<h1[ >]/g)?.length, 1, `${file}: one main heading`);
    assert.doesNotMatch(html, /undefined|\[object Object\]/, file);
    // A wrapped line that starts with a date ("1. Januar") would silently become a numbered list.
    assert.doesNotMatch(html, /<li>(?:Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember)\b/, `${file}: date turned into a list`);
  }
  assert.match(fs.readFileSync(path.join(out, 'robots.txt'), 'utf8'), /Disallow: \/\n/);
  assert.doesNotMatch(fs.readFileSync(path.join(out, 'handbuch/index.html'), 'utf8'), /Für Mitwirkende/);
});

test('release: refused without imprint details, otherwise with addresses, languages and sitemap', async () => {
  const { build, RELEASE_VARIABLES } = await load('build.mjs');
  const out = path.join(tmp, 'release');
  for (const name of RELEASE_VARIABLES) {
    assert.throws(() => build({ out, release: true, env: { ...owner, [name]: ' ' } }), new RegExp(`missing: ${name}$`));
  }
  assert.throws(() => build({ out, release: true, env: { ...owner, SITE_URL: 'http://example.org' } }), /https/);
  assert.equal(fs.existsSync(out), false, 'a refused release writes nothing');

  const pages = build({ out, release: true, env: owner });
  assert.deepEqual(problems(out), []);
  const sitemap = fs.readFileSync(path.join(out, 'sitemap.xml'), 'utf8');
  const seen = new Set();
  for (const at of pages) {
    const html = fs.readFileSync(path.join(out, at, 'index.html'), 'utf8');
    const url = `https://example.org/belegbaum/${at}`;
    assert.ok(sitemap.includes(`<loc>${url}</loc>`), url);
    assert.ok(html.includes(`<link rel="canonical" href="${url}">`), url);
    assert.doesNotMatch(html, /noindex/, at);
    const [, title] = html.match(/<title>([^<]+)<\/title>/);
    const [, description] = html.match(/<meta name="description" content="([^"]+)">/);
    assert.ok(decode(title).length <= 75, `${at}: title too long for search results`);
    assert.ok(decode(description).length >= 80 && decode(description).length <= 165, `${at}: description has ${description.length} characters`);
    assert.ok(!seen.has(title), `${at}: title used twice`);
    seen.add(title);
  }
  for (const at of ['', 'en/']) {
    const html = fs.readFileSync(path.join(out, at, 'index.html'), 'utf8');
    assert.match(html, /hreflang="de" href="https:\/\/example\.org\/belegbaum\/"/);
    assert.match(html, /hreflang="en" href="https:\/\/example\.org\/belegbaum\/en\/"/);
  }
  const imprint = fs.readFileSync(path.join(out, 'impressum/index.html'), 'utf8');
  assert.match(imprint, /Erika Beispiel<br>Musterweg 1<br>12345 Musterstadt/);
  assert.match(imprint, /noindex/);
  assert.match(fs.readFileSync(path.join(out, 'datenschutz/index.html'), 'utf8'), /Example Hosting/);
});

test('release: SITE_IMPRINT holds name, address and email in one value', async () => {
  const { build } = await load('build.mjs');
  const out = path.join(tmp, 'imprint');
  const env = { SITE_URL: owner.SITE_URL, SITE_HOST: owner.SITE_HOST };
  build({ out, release: true, env: { ...env, SITE_IMPRINT: 'Erika Beispiel; Musterweg 1\n12345 Musterstadt; erika@example.org\n' } });
  const html = fs.readFileSync(path.join(out, 'impressum/index.html'), 'utf8');
  assert.ok(html.includes('<p>Erika Beispiel<br>Musterweg 1<br>12345 Musterstadt</p>'));
  assert.ok(html.includes('href="mailto:erika@example.org"'));
  for (const wrong of ['Erika Beispiel; erika@example.org', 'Erika Beispiel; Musterweg 1; 12345 Musterstadt']) {
    assert.throws(() => build({ out: path.join(tmp, 'wrong'), release: true, env: { ...env, SITE_IMPRINT: wrong } }), /SITE_IMPRINT must read/);
  }
});

test('the build never empties a folder it did not create', async () => {
  const { build } = await load('build.mjs');
  const out = path.join(tmp, 'foreign');
  fs.mkdirSync(out);
  fs.writeFileSync(path.join(out, 'notes.txt'), 'keep');
  assert.throws(() => build({ out, env: {} }), /not created by this script/);
  assert.equal(fs.readFileSync(path.join(out, 'notes.txt'), 'utf8'), 'keep');
});

test('German and English landing pages have the same texts', async () => {
  const shape = (value) => {
    if (Array.isArray(value)) return value.map(shape);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shape(v)]));
    return typeof value;
  };
  const { docs, legal, notFound, ...de } = (await load('texts/de.mjs')).default;
  assert.ok(docs && legal && notFound);
  assert.deepEqual(shape((await load('texts/en.mjs')).default), shape(de));
});

test('the commands on the page are those of the README and the hosting guide', async () => {
  const { build } = await load('build.mjs');
  const out = path.join(tmp, 'commands');
  build({ out, env: {} });
  const html = decode(fs.readFileSync(path.join(out, 'index.html'), 'utf8'));
  const block = (file, first) => {
    const text = fs.readFileSync(path.join(root, file), 'utf8').split('```bash\n').slice(1).map((b) => b.split('```')[0]);
    return text.find((b) => b.startsWith(first)).split('\n').filter((l) => l && !l.startsWith('#')).join('\n');
  };
  assert.ok(html.includes(`<code>${block('README.md', 'git clone')}</code>`), 'README.md');
  assert.ok(html.includes(`<code>${block('docs/selbst-hosten.md', 'git clone')}</code>`), 'docs/selbst-hosten.md');
});

test('landing page: the tree shows every document with its amount, in the language of the page', async () => {
  const { build } = await load('build.mjs');
  const out = path.join(tmp, 'tree');
  build({ out, env: {} });
  for (const [at, file] of [['', 'texts/de.mjs'], ['en/', 'texts/en.mjs']]) {
    const { hero } = (await load(file)).default;
    const [svg] = fs.readFileSync(path.join(out, at, 'index.html'), 'utf8').match(/<svg class="receipt-tree"[\s\S]*?<\/svg>/);
    const texts = [...svg.matchAll(/<text [^>]*>([^<]*)<\/text>/g)].map((m) => decode(m[1]));
    assert.deepEqual(texts, hero.tree.leaves.flat());
    assert.ok(svg.includes('role="img"') && decode(svg).includes(hero.tree.label));
  }
});
