// HTML of the project page. Texts come from texts/, the look from site.css, the drawing of the first screen from tree.mjs.
import { escapeHtml } from './build.mjs';
import { tree } from './tree.mjs';

/** Frame of every page: head, header, content, footer. */
function layout(c, body, { landing = false } = {}) {
  const { t, link, draft, siteUrl, at, repo } = c;
  const home = t.lang === 'en' ? 'en/' : '';
  const name = landing ? c.title : `${c.title} | Belegbaum`;
  const hidden = draft || c.noindex;
  const alternates = c.other !== undefined
    ? [[t.lang, at], [t.lang === 'de' ? 'en' : 'de', c.other], ['x-default', 'en/']]
      .map(([lang, to]) => `<link rel="alternate" hreflang="${lang}" href="${siteUrl}${to}">`).join('\n')
    : '';
  const published = hidden
    ? ''
    : `<link rel="canonical" href="${siteUrl}${at}">
${alternates}
<meta property="og:url" content="${siteUrl}${at}">
<meta property="og:image" content="${siteUrl}assets/social-preview.png">
<meta name="twitter:card" content="summary_large_image">`;
  return `<!doctype html>
<html lang="${t.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(name)}</title>
<meta name="description" content="${escapeHtml(c.description)}">
${hidden ? '<meta name="robots" content="noindex">' : ''}
<meta name="theme-color" content="#0f1728">
<meta property="og:type" content="${landing ? 'website' : 'article'}">
<meta property="og:title" content="${escapeHtml(c.title)}">
<meta property="og:description" content="${escapeHtml(c.description)}">
${published}
<link rel="icon" href="${link('assets/icon.svg')}" type="image/svg+xml">
<link rel="stylesheet" href="${link('assets/site.css')}">
<script src="${link('assets/copy.js')}" data-copy="${t.copy}" data-copied="${t.copied}" defer></script>
</head>
<body>
<a class="skip" href="#content">${t.skip}</a>
<nav class="products" aria-label="${t.products}"><ul>
<li><a href="https://datlippi.de/">DatLippi</a></li>
<li><a href="${link(home)}" aria-current="true">Belegbaum</a></li>
<li><a href="https://github.com/DatLippi/seamwalk">seamwalk</a></li>
</ul></nav>
<header class="top">
<a class="logo" href="${link(home)}"><img src="${link('assets/logo.svg')}" alt="Belegbaum" width="241" height="40"></a>
<nav aria-label="${t.nav.label}">
<a href="${link(`${home}#features`)}">${t.nav.features}</a>
<a href="${link('anleitungen/')}">${t.nav.guides}</a>
<a href="${link('handbuch/')}">${t.nav.manual}</a>
<a href="${repo}">GitHub</a>
${c.other !== undefined ? `<a href="${link(c.other)}" hreflang="${t.lang === 'de' ? 'en' : 'de'}" aria-label="${t.nav.otherLabel}">${t.nav.other}</a>` : ''}
</nav>
</header>
<main id="content">
${body}
</main>
<footer>
<p>${t.footer.note}</p>
<nav aria-label="${t.footer.label}">
<a href="${link('impressum/')}">${t.footer.imprint}</a>
<a href="${link('datenschutz/')}">${t.footer.privacy}</a>
<a href="${repo}/blob/main/LICENSE">${t.footer.license}</a>
<a href="${repo}/blob/main/SECURITY.md">${t.footer.security}</a>
</nav>
</footer>
</body>
</html>
`;
}

const img = ({ src, width, height }, alt, attributes) =>
  `<img src="${src}" alt="${escapeHtml(alt)}" width="${width}" height="${height}" ${attributes}>`;

// The commands are those of the README ("Quick start with Docker") and of `docs/selbst-hosten.md`; the test compares them.
const TRY = [
  'git clone https://github.com/datlippi/belegbaum.git',
  'cd belegbaum',
  'cat > .env <<EOF',
  'BELEGBAUM_SECRET=$(openssl rand -hex 32)',
  'PGPASSWORD=$(openssl rand -hex 24)',
  'PGPASSWORD_APP=$(openssl rand -hex 24)',
  'BELEGBAUM_SANDBOX_ONLY=1',
  'EOF',
  'docker compose up -d',
];
const SERVER = [
  'git clone https://github.com/datlippi/belegbaum.git /opt/belegbaum',
  'cd /opt/belegbaum',
  'deploy/belegbaum-host setup rechnungen.example.org admin@example.org',
];
const commands = (lines) => `<pre tabindex="0"><code>${escapeHtml(lines.join('\n'))}</code></pre>`;

/** Landing page. `picture(name)` returns address and size of a screenshot in the language of the page. */
export function landingPage(c, picture) {
  const { t, link, repo, version } = c;
  const phone = picture('dashboard-phone');
  const areas = t.areas.map((area) => `<section class="area area-${area.id}" aria-labelledby="${area.id}">
<h2 id="${area.id}">${area.title}</h2>
<div class="area-body">
<div class="area-text">
<div>
${area.text.map((p) => `<p>${p}</p>`).join('\n')}
</div>
<ul>
${area.list.map((item) => `<li>${item}</li>`).join('\n')}
</ul>
</div>
<div class="area-picture">${img(picture(area.id), area.picture, 'loading="lazy"')}</div>
</div>
</section>`).join('\n');
  const data = {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: 'Belegbaum',
    description: t.description,
    applicationCategory: 'BusinessApplication',
    operatingSystem: 'Linux, Docker',
    softwareVersion: version,
    license: `${repo}/blob/main/LICENSE`,
    downloadUrl: `${repo}/releases/latest`,
    sameAs: repo,
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'EUR' },
  };
  return layout(c, `<div class="hero">
<div class="hero-text">
<h1>${t.hero.title}</h1>
<p class="lead">${t.hero.text}</p>
<p class="actions"><a class="button" href="#install">${t.hero.install}</a> <a class="quiet" href="${repo}">${t.hero.source}</a></p>
<p class="status">${t.hero.status(version)}</p>
</div>
<div class="hero-tree">${tree(t.hero.tree)}</div>
<div class="hero-picture"><picture>
<source media="(max-width: 700px)" srcset="${phone.src}" width="${phone.width}" height="${phone.height}">
${img(picture('dashboard'), t.hero.picture, 'fetchpriority="high"')}
</picture></div>
</div>
<div class="content">
<div id="features">
${areas}
</div>
<section class="limits" aria-labelledby="limits">
<h2 id="limits">${t.limits.title}</h2>
<dl>
${t.limits.items.map(([term, text]) => `<div><dt>${term}</dt><dd>${text}</dd></div>`).join('\n')}
</dl>
</section>
<section class="guides" aria-labelledby="guides">
<h2 id="guides">${t.guides.title}</h2>
<ul>
${t.guides.items.map(([to, name, text]) => `<li><a href="${link(to)}" hreflang="de">${name}</a><span>${text}</span></li>`).join('\n')}
</ul>
</section>
</div>
<section class="ground" id="install" aria-labelledby="install-title">
<h2 id="install-title">${t.install.title}</h2>
<div class="ways">
<div>
<h3>${t.install.try.title}</h3>
<p>${t.install.try.text}</p>
${commands(TRY)}
</div>
<div>
<h3>${t.install.server.title}</h3>
<p>${t.install.server.text}</p>
${commands(SERVER)}
<p><a href="${link('selbst-hosten/')}" hreflang="de">${t.install.server.more}</a></p>
</div>
</div>
<p class="download"><a class="button" href="${repo}/releases/latest">${t.install.download(version)}</a> <span>${t.install.downloadText} <a href="${repo}/issues">${t.install.feedback}</a></span></p>
</section>
<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`, { landing: true });
}

/** Guide or manual, converted from docs/. */
export const docPage = (c, html) => layout(c, `<article class="doc">\n${html}</article>`);

const lines = (text) => text.split(/\s*[;\n]\s*/).filter(Boolean).map(escapeHtml).join('<br>');
const contact = (owner, label) => `<p>${escapeHtml(owner.name)}<br>${lines(owner.address)}</p>
<p>${label}: <a href="mailto:${escapeHtml(owner.email)}">${escapeHtml(owner.email)}</a></p>`;

/** Imprint and privacy page; without `owner` (draft) they say what is still missing. */
export const legalPages = {
  'impressum/': (c, owner) => {
    const t = c.t.legal['impressum/'];
    return layout(c, `<article class="doc"><h1>${t.title}</h1>
${owner ? `<p>${t.responsible}</p>\n${contact(owner, t.contact)}` : `<p class="missing">${t.draft}</p>`}
</article>`);
  },
  'datenschutz/': (c, owner) => {
    const t = c.t.legal['datenschutz/'];
    return layout(c, `<article class="doc"><h1>${t.title}</h1>
<p>${t.own}</p>
<h2>${t.logsTitle}</h2>
<p>${t.logs}</p>
${owner
    ? `<h3>${t.host}</h3><p>${lines(owner.host)}</p>\n<h3>${t.responsible}</h3>${contact(owner, c.t.legal['impressum/'].contact)}`
    : `<p class="missing">${t.draft}</p>`}
<h2>${t.linksTitle}</h2>
<p>${t.links}</p>
<h2>${t.rightsTitle}</h2>
<p>${t.rights}</p>
</article>`);
  },
};

export const notFoundPage = (c) => layout(c, `<article class="doc"><h1>${c.t.notFound.title}</h1>
<p>${c.t.notFound.text}</p>
<ul>
<li><a href="${c.link('')}">${c.t.notFound.home}</a></li>
<li><a href="${c.link('anleitungen/')}">${c.t.nav.guides}</a></li>
<li><a href="${c.link('handbuch/')}">${c.t.nav.manual}</a></li>
</ul></article>`);
