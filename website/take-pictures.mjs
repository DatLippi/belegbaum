// Takes the pictures of the project page from a running server with fresh demo data (npm run seed).
//
//   PLAYWRIGHT=<path to playwright/index.mjs> BELEGBAUM_URL=http://127.0.0.1:3000 node website/take-pictures.mjs
//
// Playwright is not a dependency of Belegbaum; without PLAYWRIGHT the script looks for an installed one. The pictures of the
// areas leave out sidebar and header, because the page draws the header band itself.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const out = path.join(path.dirname(fileURLToPath(import.meta.url)), 'images');
const base = process.env.BELEGBAUM_URL || 'http://127.0.0.1:3000';
const { chromium } = await import(process.env.PLAYWRIGHT ? pathToFileURL(process.env.PLAYWRIGHT).href : 'playwright');

const SIDEBAR = 240;
const HEADER = 76;
/** Name of the picture, route and the size of the visible part. */
const areas = [
  { name: 'sales', route: 'invoice', width: 1000, height: 640 },
  { name: 'finance', route: '#/dunning', width: 1000, height: 196 },
  { name: 'work', route: '#/time', width: 1000, height: 368 },
  { name: 'system', route: '#/archive', width: 1000, height: 436 },
];

const browser = await chromium.launch();
/** Encodes a PNG as WebP in the browser, so that no image tool is needed. */
async function saveWebp(page, png, file) {
  const url = await page.evaluate(async (data) => {
    const blob = await (await fetch(`data:image/png;base64,${data}`)).blob();
    const bitmap = await createImageBitmap(blob);
    const canvas = Object.assign(document.createElement('canvas'), { width: bitmap.width, height: bitmap.height });
    canvas.getContext('2d').drawImage(bitmap, 0, 0);
    return canvas.toDataURL('image/webp', 0.86);
  }, png.toString('base64'));
  fs.writeFileSync(path.join(out, file), Buffer.from(url.split(',')[1], 'base64'));
  console.log(file, Math.round(fs.statSync(path.join(out, file)).size / 1024), 'KB');
}

try {
  const encoder = await (await browser.newContext()).newPage();
  for (const locale of ['de', 'en']) {
    const context = await browser.newContext({ viewport: { width: SIDEBAR + 1000, height: 800 }, deviceScaleFactor: 2, locale });
    const login = await context.request.post(`${base}/api/auth/login`, { data: { email: 'demo@example.org', password: 'demo1234' } });
    if (!login.ok()) throw new Error(`Login failed: ${login.status()}`);
    const saved = await context.request.put(`${base}/api/settings/profile`, { data: { locale } });
    if (!saved.ok()) throw new Error(`Language not saved: ${saved.status()}`);
    const { data: invoices } = await (await context.request.get(`${base}/api/invoices`)).json();
    const invoice = invoices.find((i) => i.status === 'paid') || invoices[0];

    const page = await context.newPage();
    const open = async (route) => {
      await page.goto(`${base}/${route}`, { waitUntil: 'networkidle' });
      const later = page.getByRole('button', { name: /Später erkunden|Explore later/ });
      if (await later.isVisible()) await later.click();
      await page.locator('.table-wrap, table, .card').first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(300);
    };
    await open('#/dashboard');
    await saveWebp(encoder, await page.screenshot({ clip: { x: 0, y: 0, width: 1240, height: 800 } }), `dashboard-${locale}.webp`);
    for (const area of areas) {
      await open(area.route === 'invoice' ? `#/invoices/${invoice.id}` : area.route);
      const clip = { x: SIDEBAR, y: HEADER, width: area.width, height: area.height };
      await saveWebp(encoder, await page.screenshot({ clip }), `${area.name}-${locale}.webp`);
    }
    await page.setViewportSize({ width: 390, height: 560 });
    await open('#/dashboard');
    await saveWebp(encoder, await page.screenshot(), `dashboard-phone-${locale}.webp`);
    await context.close();
  }
} finally {
  await browser.close();
}
