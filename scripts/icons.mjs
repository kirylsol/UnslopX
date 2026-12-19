// Renders scripts/icon.svg to the PNG sizes Chrome needs. Run after changing the icon.
import { readFileSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const svg = readFileSync(new URL('icon.svg', import.meta.url), 'utf8');
const browser = await puppeteer.launch({ channel: 'chrome' });
const page = await browser.newPage();
for (const size of [16, 32, 48, 128]) {
  await page.setViewport({ width: size, height: size });
  await page.setContent(`<style>body{margin:0}svg{display:block}</style>${svg}`);
  await page.screenshot({ path: `public/icon/${size}.png`, omitBackground: true });
}
await browser.close();
