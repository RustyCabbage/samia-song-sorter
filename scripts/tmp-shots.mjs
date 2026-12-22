// Temporary: screenshots in each engine, removed before merge
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { createRequire } from 'node:module';
const playwright = createRequire(import.meta.url)('playwright');
const engine = process.env.PAGE_BROWSER;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.woff2': 'font/woff2' };
const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://x').pathname.slice(1) || 'index.html';
    res.writeHead(200, { 'content-type': TYPES[extname(path)] || 'text/html' });
    res.end(await readFile(path));
  } catch { res.writeHead(404); res.end(); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
await mkdir('shots', { recursive: true });
const browser = await playwright[engine].launch();
const views = { phone: { viewport: { width: 390, height: 844 }, ...(engine === 'webkit' ? { isMobile: true, hasTouch: true } : {}) }, desktop: { viewport: { width: 1280, height: 800 } } };
for (const [name, options] of Object.entries(views)) {
  const page = await (await browser.newContext(options)).newPage();
  const shot = async n => {
    const b = (await page.screenshot({ type: 'jpeg', quality: 45, fullPage: true, scale: 'css' })).toString('base64');
    for (let i = 0; i < b.length; i += 4000) console.log(`@@${engine}-${name}-${n} ${b.slice(i, i + 4000)}`);
  };
  await page.goto(`http://127.0.0.1:${server.address().port}/index.html`);
  await page.waitForSelector('#listSelector option', { state: 'attached' });
  await page.waitForTimeout(1500);
  await shot('1-start');
  console.log(name, JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('select, textarea, input[type=text]')].map(e => [e.id, getComputedStyle(e).fontSize, e.getBoundingClientRect().height]))));
  await page.click('#startButton');
  await page.waitForTimeout(1500);
  await shot('2-sorting');
  for (let i = 0; i < 300; i++) {
    if (await page.evaluate(() => !document.getElementById('resultsInterface').hidden)) break;
    await page.evaluate(() => document.querySelector('.pair-row:not(.fresh):not(.answered) .pair-button')?.click());
    await page.waitForTimeout(60);
  }
  await page.waitForTimeout(1000);
  await shot('3-results');
  await page.locator('#resultList .rank-song').nth(4).click();
  await page.locator('#resultList .rank-song').nth(1).click();
  await page.waitForTimeout(800);
  await shot('4-why');
  await page.click('#restartButton');
  await page.click('#startOverButton');
  await page.click('#importDecisionsButton').catch(() => {});
  await page.waitForTimeout(500);
  await shot('5-import');
}
await browser.close();
server.close();
