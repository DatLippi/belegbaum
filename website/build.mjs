// Builds the project page as plain files: landing page (German, English), guides, manual and hosting guide.
//
//   npm run site:build                       draft in website/dist, opens with a double click, hidden from search engines
//   npm run site:build -- --release          for publishing; needs the variables in RELEASE_VARIABLES
//   npm run site:build -- --out <folder>     another target folder (only an empty one or one built before)
//
// The guides come from docs/, so there is one source for GitHub and the page. Links between them stay on the page, links to
// other files of the repository lead to GitHub. Nothing is loaded from other servers.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Marked } from 'marked';
import { docPage, landingPage, legalPages, notFoundPage } from './layout.mjs';
import de from './texts/de.mjs';
import en from './texts/en.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
const REPO = 'https://github.com/DatLippi/belegbaum';
/** Left in the target folder so that the next build recognises it and may empty it. */
const MARKER = '.belegbaum-site';

/** Address of the page and the details the imprint and the privacy page have to name. */
export const RELEASE_VARIABLES = ['SITE_URL', 'SITE_OWNER', 'SITE_ADDRESS', 'SITE_EMAIL', 'SITE_HOST'];

/** Splits SITE_IMPRINT ("name; street; town; email") into the single details; single variables take precedence. */
function withImprint(env) {
  const parts = (env.SITE_IMPRINT || '').split(/[;\n]/).map((part) => part.trim()).filter(Boolean);
  if (!parts.length) return env;
  if (parts.length < 4 || !/^[^\s@]+@[^\s@]+$/.test(parts.at(-1))) throw new Error('SITE_IMPRINT must read "name; street; town; email"');
  return { SITE_OWNER: parts[0], SITE_ADDRESS: parts.slice(1, -1).join(';'), SITE_EMAIL: parts.at(-1), ...env };
}

/** Documents that become pages: file in the repository → folder on the page. */
const DOCS = {
  'docs/anleitungen/README.md': 'anleitungen/',
  'docs/anleitungen/e-rechnung-ohne-abo.md': 'anleitungen/e-rechnung-ohne-abo/',
  'docs/anleitungen/xrechnung-oeffnen.md': 'anleitungen/xrechnung-oeffnen/',
  'docs/anleitungen/e-rechnung-kleinunternehmer.md': 'anleitungen/e-rechnung-kleinunternehmer/',
  'docs/anleitungen/kleinunternehmer-umsatzgrenze.md': 'anleitungen/kleinunternehmer-umsatzgrenze/',
  'docs/anleitungen/unbezahlte-rechnung.md': 'anleitungen/unbezahlte-rechnung/',
  'docs/anleitungen/rechnungsprogramm-wechseln.md': 'anleitungen/rechnungsprogramm-wechseln/',
  'docs/anleitungen/rechnungsprogramme-vergleich.md': 'anleitungen/rechnungsprogramme-vergleich/',
  'docs/anleitungen/camt-053-oeffnen.md': 'anleitungen/camt-053-oeffnen/',
  'docs/tutorial.md': 'handbuch/',
  'docs/selbst-hosten.md': 'selbst-hosten/',
  'docs/nas-coolify.md': 'nas-coolify/',
};
/** Sections of other documents that the landing page covers itself. */
const SECTIONS = { 'README.de.md#schnellstart-mit-docker': '#install' };

export const escapeHtml = (text) =>
  String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Anchor of a heading, the same as on GitHub, so that links in docs/ work in both places. */
const slug = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s/g, '-');

/** Width and height of a PNG or WebP file, so that the page does not jump while pictures load. */
export function imageSize(file) {
  const b = fs.readFileSync(file);
  if (b.toString('latin1', 1, 4) === 'PNG') return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  const kind = b.toString('latin1', 12, 16);
  if (kind === 'VP8 ') return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
  if (kind === 'VP8X') return { width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1 };
  throw new Error(`Unknown picture format: ${file}`);
}

/** Relative links work under any address, also in a subfolder. A draft names index.html, because it is opened as a file. */
export const linker = (from, draft) => (to) => {
  const [folder, hash] = to.split('#');
  const up = '../'.repeat(from.split('/').length - 1);
  const isPage = folder === '' || folder.endsWith('/');
  const target = `${up}${folder}${isPage && draft ? 'index.html' : ''}` || './';
  return hash ? `${folder === from ? '' : target}#${hash}` : target;
};

/** The manual ends with a section for contributors, which does not belong on the page. */
function forReaders(source) {
  return source
    .replace(/^- \[Für Mitwirkende[^\n]*\n/m, '')
    .replace(/^## Für Mitwirkende[\s\S]*?(?=^## |(?![\s\S]))/m, '');
}

/** Converts a document; `copyImage` receives every local picture and returns its address on the page. */
function renderDoc(file, link, copyImage) {
  const used = new Map();
  const dir = path.posix.dirname(file);
  const resolveLink = (href) => {
    if (/^[a-z]+:/i.test(href) || href.startsWith('#')) return href;
    const [target, hash] = href.split('#');
    const inRepo = path.posix.normalize(path.posix.join(dir, target));
    const suffix = hash ? `#${hash}` : '';
    if (SECTIONS[inRepo + suffix]) return link(SECTIONS[inRepo + suffix]);
    if (DOCS[inRepo]) return link(DOCS[inRepo] + suffix);
    if (!fs.existsSync(path.join(root, inRepo))) throw new Error(`${file}: link to a missing file: ${href}`);
    return `${REPO}/blob/main/${inRepo.replace(/\/$/, '')}${suffix}`;
  };
  const picture = (href) => copyImage(path.posix.normalize(path.posix.join(dir, href)));
  let title = '';
  const marked = new Marked({
    renderer: {
      heading({ tokens, depth }) {
        const html = this.parser.parseInline(tokens);
        const plain = this.parser.parseInline(tokens, this.parser.textRenderer);
        if (depth === 1) {
          title = plain;
          return `<h1>${html}</h1>\n`;
        }
        const base = slug(plain);
        const count = used.get(base) || 0;
        used.set(base, count + 1);
        return `<h${depth} id="${count ? `${base}-${count}` : base}">${html}</h${depth}>\n`;
      },
      link({ href, tokens }) {
        return `<a href="${escapeHtml(resolveLink(href))}">${this.parser.parseInline(tokens)}</a>`;
      },
      image({ href, text }) {
        const { src, width, height } = picture(href);
        return `<img src="${src}" alt="${escapeHtml(text)}" width="${width}" height="${height}" loading="lazy">`;
      },
      // The only raw HTML in the documents is <img> with a fixed width.
      html({ text }) {
        return text.replace(/<img src="([^"]+)"/g, (_, href) => `<img src="${picture(href).src}" loading="lazy"`);
      },
    },
  });
  const html = String(marked.parse(forReaders(fs.readFileSync(path.join(root, file), 'utf8'))))
    .replace(/<table>/g, '<div class="table-scroll" tabindex="0"><table>')
    .replace(/<\/table>/g, '</table></div>');
  return { html, title };
}

/** Empties the target folder, but only if an earlier build created it. */
function prepareFolder(out) {
  if (fs.existsSync(out) && fs.readdirSync(out).length) {
    if (!fs.existsSync(path.join(out, MARKER))) throw new Error(`${out} is not empty and was not created by this script`);
    fs.rmSync(out, { recursive: true });
  }
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, MARKER), '');
}

/**
 * Builds the page.
 * @param {{ out: string, release?: boolean, env?: Record<string, string | undefined> }} options
 */
export function build({ out, release = false, env: given = process.env }) {
  const env = release ? withImprint(given) : given;
  const missing = release ? RELEASE_VARIABLES.filter((name) => !env[name]?.trim()) : [];
  if (missing.length) throw new Error(`Not ready to publish, missing: ${missing.join(', ')}`);
  const siteUrl = release ? `${env.SITE_URL.trim().replace(/\/+$/, '')}/` : '';
  if (release && !/^https:\/\/[^/]/.test(siteUrl)) throw new Error('SITE_URL must start with https://');
  prepareFolder(out);

  const write = (file, content) => {
    fs.mkdirSync(path.dirname(path.join(out, file)), { recursive: true });
    fs.writeFileSync(path.join(out, file), content);
  };
  const copy = (from, to) => write(to, fs.readFileSync(path.join(root, from)));
  copy('website/site.css', 'assets/site.css');
  copy('website/copy.js', 'assets/copy.js');
  copy('public/fonts/archivo-latin.woff2', 'assets/archivo-latin.woff2');
  copy('public/fonts/archivo-latin-ext.woff2', 'assets/archivo-latin-ext.woff2');
  copy('public/fonts/LICENSE', 'assets/archivo-license.txt');
  copy('public/img/belegbaum-icon.svg', 'assets/icon.svg');
  copy('docs/media/logo/belegbaum-logo-dark.svg', 'assets/logo.svg');
  copy('docs/media/social-preview.png', 'assets/social-preview.png');

  const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const pages = [];
  /** Adds a page: `at` is its folder, `other` the same page in the other language. */
  const page = (at, texts, options, render) => {
    const context = { at, t: texts, draft: !release, siteUrl, version, repo: REPO, link: linker(at, !release), ...options };
    write(`${at}index.html`, render(context));
    if (!options.noindex) pages.push(at);
  };

  for (const [at, texts, other] of [['', de, 'en/'], ['en/', en, '']]) {
    const link = linker(at, !release);
    const picture = (name) => {
      const file = `${name}-${texts.lang}.webp`;
      copy(`website/images/${file}`, `assets/${file}`);
      return { src: link(`assets/${file}`), ...imageSize(path.join(here, 'images', file)) };
    };
    page(at, texts, { other, title: texts.title, description: texts.description }, (c) => landingPage(c, picture));
  }

  for (const [file, at] of Object.entries(DOCS)) {
    const link = linker(at, !release);
    const { html, title } = renderDoc(file, link, (source) => {
      const target = `assets/${path.posix.basename(source)}`;
      copy(source, target);
      return { src: link(target), ...imageSize(path.join(root, source)) };
    });
    const texts = de.docs[at];
    page(at, de, { title: texts.title || title, description: texts.description }, (c) => docPage(c, html));
  }

  const owner = release
    ? { name: env.SITE_OWNER, address: env.SITE_ADDRESS, email: env.SITE_EMAIL, host: env.SITE_HOST }
    : null;
  for (const [at, texts] of Object.entries(de.legal)) {
    page(at, de, { title: texts.title, description: texts.title, noindex: true }, (c) => legalPages[at](c, owner));
  }
  // A missing page can be reported at any depth, so its links start at the address of the page.
  const base = release ? new URL(siteUrl).pathname : '';
  const absolute = (to) => base + linker('404', !release)(to).replace(/^\.\/$/, '');
  write('404.html', notFoundPage({ at: '', t: de, draft: !release, siteUrl, version, repo: REPO, title: de.notFound.title, description: de.notFound.title, noindex: true, link: absolute }));

  if (release) {
    write('robots.txt', `User-agent: *\nAllow: /\nSitemap: ${siteUrl}sitemap.xml\n`);
    write('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${pages.map((at) => `  <url><loc>${siteUrl}${at}</loc></url>`).join('\n')}\n</urlset>\n`);
  } else {
    write('robots.txt', 'User-agent: *\nDisallow: /\n');
  }
  return pages;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--out');
  const out = path.resolve(at >= 0 ? args[at + 1] || '' : path.join(here, 'dist'));
  try {
    const release = args.includes('--release');
    const pages = build({ out, release });
    console.log(`${release ? 'Release' : 'Draft'} with ${pages.length} pages: ${path.join(out, 'index.html')}`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
