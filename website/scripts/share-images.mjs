// Draws the pictures shown when a page is shared (public/media/share/*.jpg, 1200x630) and media/logo.png.
// Needs Playwright: node --experimental-strip-types scripts/share-images.mjs   Run it again after changing a cover line; with names behind it (APIs/Status) it draws only those.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { MARKETS } from '../content/markets.ts';
import { LETTERS } from '../components/logoPaths.ts';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = new URL('../public/', import.meta.url), b64 = p => readFileSync(new URL(p, root)).toString('base64');
const logo = `<svg viewBox="0 0 634 226"><path d="M6.5 188.75H625M353.7 6V221" stroke="#2FB6AA" stroke-width="2.5"/>${LETTERS.map(d => `<path d="${d}" fill="#fff" fill-rule="evenodd"/>`).join('')}<circle cx="352.8" cy="157.7" r="17.8" fill="#EF3938"/></svg>`;
const fonts = `<style>@font-face{font-family:Inter;src:url(data:font/woff2;base64,${b64('fonts/inter.woff2')});font-weight:100 900}@font-face{font-family:IS;src:url(data:font/woff2;base64,${b64('fonts/serif-italic.woff2')});font-style:italic}*{margin:0;box-sizing:border-box}</style>`;
const card = (pic, soft, strong, focus) => `${fonts}<style>body{width:1200px;height:630px;position:relative;overflow:hidden;color:#fff;background:#06100F}.p{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;object-position:${focus}% 30%}.s{position:absolute;inset:0;background:linear-gradient(180deg,rgba(6,16,15,.5),rgba(6,16,15,.05) 32%,rgba(6,16,15,.88) 92%)}svg{position:absolute;left:56px;top:40px;width:210px}h1{position:absolute;left:60px;right:60px;bottom:48px;font:800 78px/1 Inter;letter-spacing:-.045em}em{display:block;font:italic 400 86px/1 IS;letter-spacing:-.02em;margin-bottom:6px}</style><img class="p" src="data:image/webp;base64,${b64(`media/${pic}.webp`)}"><div class="s"></div>${logo}<h1><em>${soft}</em>${strong}</h1>`;

// The homepage shows the logo itself, large and in the middle: WhatsApp cuts the picture to a small square.
const brand = `${fonts}<style>body{width:1200px;height:630px;position:relative;overflow:hidden;color:#fff;background:#06100F}svg{position:absolute;left:323px;top:138px;width:554px}h1{position:absolute;inset:auto 0 118px;text-align:center;font:800 50px/1 Inter;letter-spacing:-.045em}em{font:italic 400 56px/1 IS;letter-spacing:-.02em}</style>${logo.replace('M6.5 188.75H625', 'M-400 188.75H1034')}<h1><em>Don’t join a network.</em> Be one.</h1>`.replace('width:554px}', 'width:554px;overflow:visible}');
const cards = [['logo'], ['platform', 'crossing', 'One name in front.', 'Everything behind it.', 50], ['why', 'whypay', 'Why brands', 'become networks.', 50], ['investors', 'crossing', 'The next mobile networks', 'will be brands.', 50], ['privacy', 'founders', 'Your own', 'mobile brand.', 50], ['terms', 'founders', 'Your own', 'mobile brand.', 50], ['APIs/Documentation', 'founders', 'Mobile plans,', 'in your code.', 50], ['APIs/Documentation/B2B', 'crossing', 'Your system', 'sells the plan.', 50], ['APIs/Documentation/B2C', 'travel', 'Your storefront', 'sells the plan.', 50], ['APIs/Reference', 'crossing', 'Every call,', 'on one page.', 50], ['APIs/Libraries', 'founders', 'Your language,', 'in one file.', 50], ['APIs/Apps', 'travel', 'Take it ready,', 'or build it.', 50], ['APIs/Integrations', 'crossing', 'Works with', 'what you use.', 50], ['APIs/Samples', 'founders', 'Copy the job,', 'not one line.', 50], ['APIs/Blog', 'whypay', 'What changed,', 'and why.', 50], ['APIs/Status', 'crossing', 'Is it working', 'right now?', 50], ...MARKETS.map(m => [m.slug, m.slug, m.soft, m.strong, m.focus])];
const browser = await chromium.launch(), page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
const only = process.argv.slice(2);
for (const [name, ...c] of cards.filter(x => !only.length || only.includes(x[0]))) {
  await page.setContent(c.length ? card(...c) : brand); await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: new URL(`media/share/${name}.jpg`, root).pathname, type: 'jpeg', quality: 84 });
}
if (only.length) { await browser.close(); process.exit(); }
await page.setViewportSize({ width: 512, height: 512 });
await page.setContent(`<style>*{margin:0}svg{display:block;width:512px;height:512px}</style>${readFileSync(new URL('favicon.svg', root), 'utf8').replace(' rx="14"', '')}`);
await page.screenshot({ path: new URL('media/logo.png', root).pathname });
await browser.close();
