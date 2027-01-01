// The page in a real browser (Playwright). Run by `npm run check` as its own
// step; `scripts/check.mjs` says how it finds Playwright. PAGE_BROWSER picks
// the engine: chromium (unset), firefox or webkit (Safari's engine). Everything here goes through the page's own buttons.
import { test as nodeTest, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
// The repo's own install first, then one on NODE_PATH or beside Node
const require = createRequire(import.meta.url);
const ENGINE = process.env.PAGE_BROWSER || 'chromium';
assert.ok(['chromium', 'firefox', 'webkit'].includes(ENGINE), `PAGE_BROWSER: ${ENGINE}`);
const playwright = require('playwright');

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.woff2': 'font/woff2' };
// PAGE_TEST_PART=2/4 runs every fourth test, starting from the second;
// scripts/check.mjs runs all the parts side by side. Unset, every test runs.
const [part, parts] = (process.env.PAGE_TEST_PART ?? '1/1').split('/').map(Number);
assert.ok(part >= 1 && part <= parts, `PAGE_TEST_PART: ${process.env.PAGE_TEST_PART}`);
let testCount = 0;
let inPart = 0;
const test = (name, fn) => {
  if (testCount++ % parts !== part - 1) return;
  inPart++;
  nodeTest(name, fn);
};

// Safari on a Mac moves to buttons with Option+Tab; Tab alone stops at text boxes
const TAB = ENGINE === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab';
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };

let server;
let browser;
let url;

before(async () => {
  server = createServer(async (req, res) => {
    try {
      const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^([/\\]|\.\.)+/, '');
      const body = await readFile(join(ROOT, path || 'index.html'));
      res.writeHead(200, { 'content-type': TYPES[extname(path)] || 'text/html' });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${server.address().port}/index.html`;
  browser = await playwright[ENGINE].launch();
  // In WebKit the phone widths also act as a phone (touch, mobile viewport),
  // the nearest to an iPhone that Playwright has
  if (ENGINE === 'webkit') {
    const plain = browser.newContext.bind(browser);
    browser.newContext = options => plain(options.viewport.width <= PHONE.width
      ? { ...options, isMobile: true, hasTouch: true } : options);
  }
});

after(async () => {
  await browser?.close();
  server?.close();
});

/**
 * A fresh page on the chosen list, with errors collected and the clipboard
 * captured; `clipboard` 'refused' or 'missing' makes copying fail instead
 */
async function open(viewport, { listView = true, mergeInsertion = true, clipboard = 'works' } = {}) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.addInitScript(how => {
    window.__copied = [];
    const writeText = text => {
      if (how === 'refused') return Promise.reject(new DOMException('denied', 'NotAllowedError'));
      window.__copied.push(text);
      return Promise.resolve();
    };
    Object.defineProperty(navigator, 'clipboard', { value: how === 'missing' ? undefined : { writeText } });
  }, clipboard);
  await page.goto(url);
  await page.waitForSelector('#listSelector option', { state: 'attached' });
  // The first short list on the site, so a full sort stays quick and no
  // list is named here
  const list = await page.evaluate(async () => {
    const { songListRepo } = await import('./SongListFactory.js');
    for (const artist of songListRepo.getAllArtists()) {
      for (const { id } of songListRepo.getListsByArtist(artist)) {
        const songs = songListRepo.getList(id).songs;
        if (songs.length >= 8 && songs.length <= 14) return { artist, id, songs };
      }
    }
    return null;
  });
  assert.ok(list, 'no list of 8 to 14 songs to test with');
  await page.selectOption('#artistSelector', list.artist);
  await page.selectOption('#listSelector', list.id);
  // Focus mode shows one question at a time; it starts off
  if (!listView) await page.locator('#focusModeToggle').evaluate(el => el.click());
  if (!mergeInsertion) await page.locator('#mergeTypeToggle').evaluate(el => el.click());
  const songs = list.songs;
  return { page, context, errors, songs, listId: list.id };
}

// The Preference History starts closed
async function openHistory(page) {
  if (!await page.locator('#historyFold').evaluate(el => el.open)) await page.click('#historyFold summary');
}

const sideScroll = page => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const resultsShown = page => page.evaluate(() => !document.getElementById('resultsInterface').hidden);
const ranking = page => page.locator('#resultList .rank-song .name').allTextContents();

/**
 * Answer up to `limit` questions with real clicks so that songs earlier in
 * `truth` win. Returns the number of clicks made.
 */
async function answer(page, truth, limit = Infinity) {
  const rank = new Map(truth.map((song, i) => [song, i]));
  let clicks = 0;
  for (let idle = 0; clicks < limit && idle < 200;) {
    if (await resultsShown(page)) break;
    const pair = await page.evaluate(() => {
      const list = document.getElementById('pairList');
      // A row that just appeared ignores taps for a moment: answer another, or wait
      const row = list.hidden ? null : [...list.children].find(r => !r.classList.contains('answered') && !r.classList.contains('fresh'));
      const buttons = row ? [...row.querySelectorAll('.pair-button')] : [document.getElementById('btnA'), document.getElementById('btnB')];
      if (!list.hidden && !row) return null;
      return { id: row ? row.dataset.id : null, names: buttons.map(b => b.textContent) };
    });
    if (!pair || !pair.names[0]) {
      idle++;
      await page.waitForTimeout(10);
      continue;
    }
    idle = 0;
    const left = rank.get(pair.names[0]) < rank.get(pair.names[1]);
    const before = await page.locator('#comparison').textContent();
    if (pair.id === null) {
      await page.click(left ? '#btnA' : '#btnB');
    } else {
      await page.locator(`.pair-row[data-id="${pair.id}"] .pair-button`).nth(left ? 0 : 1).click();
    }
    clicks++;
    // The next question is drawn on the next frame
    await page.waitForFunction(text => !document.getElementById('resultsInterface').hidden
      || document.getElementById('comparison').textContent !== text, before);
  }
  return clicks;
}

for (const [name, viewport] of [['phone', PHONE], ['desktop', DESKTOP]]) {
  for (const listView of [true, false]) {
    for (const mergeInsertion of [true, false]) {
      const label = `${name}, ${listView ? 'list view' : 'focus mode'}, ${mergeInsertion ? 'Ford-Johnson' : 'merge sort'}`;
      test(`a full sort by clicks ends in the right ranking (${label})`, async () => {
        const { page, context, errors, songs } = await open(viewport, { listView, mergeInsertion });
        // A true order that is neither the list order nor its reverse
        const truth = [...songs].sort((a, b) => a.length - b.length || a.localeCompare(b));
        assert.equal(await sideScroll(page), 0, 'selection screen scrolls sideways');
        await page.click('#startButton');
        await answer(page, truth, 6);
        assert.equal(await sideScroll(page), 0, 'sorting screen scrolls sideways');
        const percent = await page.locator('#progress').textContent();
        assert.match(percent, /^\d+% sorted$/);
        assert.equal(Number(await page.locator('#progressBar').getAttribute('value')), Number(percent.match(/\d+/)[0]));
        await answer(page, truth);
        assert.deepEqual(await ranking(page), truth);
        assert.equal(await sideScroll(page), 0, 'results screen scrolls sideways');
        const rows = await page.locator('#decisionHistoryBody tr').count();
        assert.ok(rows >= songs.length - 1, `history has ${rows} rows`);
        assert.deepEqual(errors, []);
        await context.close();
      });
    }
  }
}

test('export, then import through the dialog, answers every question of a new sort', async () => {
  const { page, context, errors, songs } = await open(DESKTOP);
  const truth = [...songs].reverse();
  await page.click('#startButton');
  await answer(page, truth);
  await openHistory(page);
  await page.click('#copyHistoryButton');
  await page.click('#copyButton');
  const [history, rankingText] = await page.evaluate(() => window.__copied);
  assert.match(history, /Preference History:\n\n1\. .+ > .+/);
  assert.equal(rankingText.split('\n').slice(2).join('\n'), truth.map((song, i) => `${i + 1}. ${song}`).join('\n'));

  await page.click('#restartButton');
  // The finished ranking is kept, so a new sort of the list starts from its box
  await page.click('#startOverButton');
  await page.click('#importDecisionsButton');
  await page.fill('#importTextarea', history);
  await page.click('#confirmImport');
  await page.waitForFunction(() => !document.getElementById('resultsInterface').hidden);
  assert.deepEqual(await ranking(page), truth);
  const lines = history.split('\n').filter(line => /^\d+\. /.test(line)).length;
  assert.equal(await page.locator('#copyStatus').textContent(), `Imported ${lines} preferences.`);
  // The history table lists the imported decisions, not the answers worked out from them
  assert.equal(await page.locator('#decisionHistoryBody tr').count(), lines);
  assert.deepEqual(errors, []);
  await context.close();
});

test('the keyboard alone can answer, reach every control and use the import dialog', async () => {
  const { page, context, errors } = await open(DESKTOP);
  const focused = () => page.evaluate(() => {
    const el = document.activeElement;
    return el.id || (el.classList.contains('pair-button') ? 'pair-button' : el.tagName);
  });
  await page.focus('#startButton');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.pair-row');
  await page.keyboard.press(TAB);
  assert.equal(await focused(), 'pair-button');
  for (let i = 1; i <= 3; i++) {
    await page.keyboard.press('Enter');
    await page.waitForFunction(done => document.getElementById('comparison').textContent.startsWith(`${done} of `), i);
    assert.equal(await focused(), 'pair-button', `focus is lost after keyboard answer ${i}`);
  }

  const reached = new Set();
  for (let i = 0; i < 60; i++) {
    await page.keyboard.press(TAB);
    const id = await focused();
    reached.add(id);
    if (id === 'importDecisionsButton') break;
  }
  for (const id of ['copyDecisionsButton', 'importDecisionsButton']) assert.ok(reached.has(id), `Tab never reaches ${id}`);

  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.activeElement.id === 'importTextarea');
  assert.equal(await page.locator('#importModal [role="dialog"]').count(), 1);
  const stops = new Set();
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press(TAB);
    stops.add(await focused());
  }
  assert.deepEqual([...stops].sort(), ['cancelImport', 'closeModal', 'confirmImport', 'importTextarea']);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#importModal').isHidden(), true);
  assert.equal(await focused(), 'importDecisionsButton');

  for (const id of ['btnA', 'copyButton', 'copyHistoryButton', 'copyDecisionsButton', 'importDecisionsButton']) {
    assert.equal(await page.locator(`#${id}`).evaluate(el => el.tagName), 'BUTTON', id);
    assert.equal(await page.locator(`#${id}`).getAttribute('aria-label'), null, `${id} label hides its text`);
  }
  assert.deepEqual(errors, []);
  await context.close();
});

test('focus mode keeps keyboard focus on the button that was pressed', async () => {
  const { page, context, errors } = await open(PHONE, { listView: false });
  await page.click('#startButton');
  await page.waitForFunction(() => document.getElementById('btnA').textContent !== '');
  await page.focus('#btnB');
  for (let i = 2; i <= 4; i++) {
    await page.keyboard.press('Enter');
    await page.waitForFunction(n => document.getElementById('comparison').textContent.startsWith(`Comparison #${n} `), i);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'btnB');
  }
  assert.deepEqual(errors, []);
  await context.close();
});

test('a sort left part-way comes back after a reload and ends in the right ranking', async () => {
  const { page, context, errors, songs, listId } = await open(PHONE);
  const truth = [...songs].sort((a, b) => b.localeCompare(a));
  await page.click('#startButton');
  await answer(page, truth, 8);
  await page.reload();
  await page.waitForSelector('#resumeBox:not([hidden])');
  assert.equal(await page.locator('#listSelector').inputValue(), listId);
  assert.equal(await page.locator('#startButton').isHidden(), true, 'Start shows beside the resume box');
  await page.click('#resumeButton');
  await page.waitForFunction(() => /^[1-9]\d* of .* done$/.test(document.getElementById('comparison').textContent));
  await answer(page, truth);
  assert.deepEqual(await ranking(page), truth);
  await page.click('#restartButton');
  assert.equal(await page.locator('#resumeTitle').textContent(), 'Ranking finished', 'a finished sort is not offered as a ranking');
  assert.deepEqual(errors, []);
  await context.close();
});

test('a link with ?list= opens on that list; an unknown list is ignored', async () => {
  const context = await browser.newContext({ viewport: PHONE });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(url);
  await page.waitForSelector('#listSelector option', { state: 'attached' });
  // The last list of the last artist, so it is not the one shown anyway
  const want = await page.evaluate(async () => {
    const { songListRepo } = await import('./SongListFactory.js');
    const artist = songListRepo.getAllArtists().at(-1);
    return { artist, id: songListRepo.getListsByArtist(artist).at(-1).id, first: songListRepo.getAllArtists()[0] };
  });
  assert.notEqual(want.artist, want.first);
  await page.goto(`${url}?list=${encodeURIComponent(want.id)}`);
  await page.waitForSelector('#listSelector option', { state: 'attached' });
  assert.equal(await page.locator('#artistSelector').inputValue(), want.artist);
  assert.equal(await page.locator('#listSelector').inputValue(), want.id);
  await page.goto(`${url}?list=no_such_list`);
  await page.waitForSelector('#listSelector option', { state: 'attached' });
  assert.equal(await page.locator('#artistSelector').inputValue(), want.first);
  assert.deepEqual(errors, []);
  await context.close();
});

// The two big buttons still show the answered question until the next frame;
// a second click then must not answer a question that was never shown
test('focus mode: two clicks in the same frame answer one question', async () => {
  const { page, context, errors } = await open(PHONE, { listView: false });
  await page.click('#startButton');
  await page.waitForFunction(() => document.getElementById('btnA').textContent !== '');
  const shown = await page.evaluate(() => ['btnA', 'btnB'].map(id => document.getElementById(id).textContent));
  await page.evaluate(() => {
    const button = document.getElementById('btnA');
    button.click();
    button.click();
  });
  await page.waitForFunction(() => !document.getElementById('comparison').textContent.startsWith('Comparison #1 '));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const answers = await page.evaluate(async () => {
    const { songSorterFactory } = await import('./sorter/SongSorterFactory.js');
    return songSorterFactory.getDecisionHistory().filter(d => d.type === 'decision').map(d => [d.chosen, d.rejected]);
  });
  assert.deepEqual(answers, [shown]);
  assert.match(await page.locator('#comparison').textContent(), /^Comparison #2 /);
  assert.deepEqual(errors, []);
  await context.close();
});

// Storage that fills up part-way: the sorting screen switches to the note
// used when the browser blocks saving, and back once a save works again
test('the sorting screen says when saving stops working, and when it works again', async () => {
  const { page, context, errors, songs } = await open(DESKTOP);
  const truth = [...songs].reverse();
  const note = () => page.locator('#saveNote').textContent();
  await page.click('#startButton');
  await answer(page, truth, 2);
  assert.match(await note(), /^Saved in this browser/);
  assert.equal(await page.locator('#leaveButton').isHidden(), false);

  await page.evaluate(() => {
    window.__storageFull = true;
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (window.__storageFull && String(key).startsWith('savedSort:')) throw new DOMException('full', 'QuotaExceededError');
      return setItem.call(this, key, value);
    };
  });
  await answer(page, truth, 1);
  await page.waitForFunction(() => document.getElementById('saveNote').textContent.startsWith("Can't save in this browser"));
  assert.equal(await page.locator('#leaveButton').isHidden(), true);

  await page.evaluate(() => { window.__storageFull = false; });
  await answer(page, truth, 1);
  await page.waitForFunction(() => document.getElementById('saveNote').textContent.startsWith('Saved in this browser'));
  assert.equal(await page.locator('#leaveButton').isHidden(), false);
  const saved = await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('savedSort:')).map(k => JSON.parse(localStorage.getItem(k)).decisions.length));
  assert.deepEqual(saved, [4]);
  assert.deepEqual(errors, []);
  await context.close();
});

// Fixing mistakes after a sort. `slipped` is the true order with two songs
// swapped, so answering from it gets at least one answer wrong.
async function sortWithSlip(viewport) {
  const opened = await open(viewport);
  const { page, songs } = opened;
  const truth = [...songs].sort((a, b) => a.localeCompare(b));
  const slipped = [...truth];
  [slipped[3], slipped[5]] = [slipped[5], slipped[3]];
  await page.click('#startButton');
  await answer(page, slipped);
  assert.deepEqual(await ranking(page), slipped);
  return { ...opened, truth };
}

for (const [name, viewport] of [['phone', PHONE], ['desktop', DESKTOP]]) {
  test(`${name}: moving a song above another shows the answers behind it and fixes the ranking`, async () => {
    const { page, context, errors, truth } = await sortWithSlip(viewport);
    const [low, high] = [truth[3], truth[5]];
    await page.click(`.rank-song[data-song="${low}"]`);
    assert.match(await page.locator('#moveBannerText').textContent(), new RegExp(`Move ${low} above`));
    // Songs below the one being moved cannot be picked
    assert.equal(await page.locator('#resultList li.dim').count(), truth.length - 6);
    await page.click(`.rank-song[data-song="${high}"]`);
    await page.waitForSelector('.why');
    assert.equal(await page.locator('.why h3').textContent(), `Why ${high} is above ${low}`);
    assert.ok(await page.locator('.why .chain li').count() >= 1);
    await page.waitForFunction(() => /^Picking /.test(document.querySelector('.why .pick-cost')?.textContent ?? ''));
    assert.equal(await sideScroll(page), 0);
    await page.click(`.why-pick[data-song="${low}"]`);
    await answer(page, truth);
    const after = await ranking(page);
    // Only this pair was fixed: other wrong answers (here the song between
    // them) can stay, so the rest of the ranking is not checked
    assert.ok(after.indexOf(low) < after.indexOf(high), `${low} should now be above ${high}`);
    // Each arrow points the way its song went, by as many places
    const before = [...truth];
    [before[3], before[5]] = [before[5], before[3]];
    const arrows = await page.locator('#resultList .rank-song').evaluateAll(buttons => buttons.map(b => {
      const tag = b.querySelector('.move');
      return tag ? [tag.textContent, tag.getAttribute('aria-label')] : null;
    }));
    assert.deepEqual(arrows, after.map((song, i) => {
      const places = before.indexOf(song) - i;
      if (places === 0) return null;
      const n = Math.abs(places);
      return [`${places > 0 ? '▲' : '▼'} ${n}`, `moved ${places > 0 ? 'up' : 'down'} ${n} place${n === 1 ? '' : 's'}`];
    }));
    assert.ok(after.indexOf(low) < before.indexOf(low), 'no song moved up, so no up arrow was checked');
    assert.match(await page.locator('#fixNote').textContent(), /^Fixed: \d+ answers? dropped/);
    assert.ok(await page.locator('#decisionHistoryBody tr.dropped').count() >= 1);
    assert.ok(await page.locator('#decisionHistoryBody tr.new').count() >= 1);
    // Dropped answers are left out of the copied history
    const droppedPairs = await page.locator('#decisionHistoryBody tr.dropped').evaluateAll(trs =>
      trs.map(tr => `${tr.children[1].textContent} > ${tr.children[2].textContent}`));
    await openHistory(page);
    await page.click('#copyHistoryButton');
    const copied = await page.evaluate(() => window.__copied.at(-1));
    for (const pair of droppedPairs) assert.ok(!copied.includes(pair), `copied a dropped answer: ${pair}`);
    // Copy Ranking gives song names only, without the move arrows
    await page.click('#copyButton');
    const copiedRanking = await page.evaluate(() => window.__copied.at(-1));
    assert.deepEqual(copiedRanking.split('\n').filter(l => /^\d+\. /.test(l)), after.map((s, i) => `${i + 1}. ${s}`));
    assert.equal(await sideScroll(page), 0);
    assert.deepEqual(errors, []);
    await context.close();
  });
}

test('ticking wrong answers in the history and redoing gives the true order', async () => {
  const { page, context, errors, truth } = await sortWithSlip(PHONE);
  const rows = await page.locator('#decisionHistoryBody tr').evaluateAll(trs => trs.map(tr => [tr.children[1].textContent, tr.children[2].textContent]));
  const wrong = rows.map((r, i) => [r, i]).filter(([[chosen, rejected]]) => truth.indexOf(chosen) > truth.indexOf(rejected));
  assert.ok(wrong.length >= 1);
  await openHistory(page);
  for (const [, i] of wrong) await page.locator('#decisionHistoryBody tr').nth(i).locator('.wrong-tick').check();
  await page.waitForSelector('#redoBar:not([hidden])');
  assert.match(await page.locator('#redoCount').textContent(), new RegExp(`^${wrong.length} answers? marked wrong`));
  await page.waitForFunction(() => /^(About \d|No questions)/.test(document.getElementById('redoCost').textContent));
  await page.click('#redoButton');
  await answer(page, truth);
  assert.deepEqual(await ranking(page), truth);
  assert.equal(await page.locator('#decisionHistoryBody tr.dropped').count(), wrong.length);
  assert.equal(await page.locator('#redoBar').isHidden(), true);
  assert.deepEqual(errors, []);
  await context.close();
});

// Focus mode means one question at a time; the list of open questions is
// the default (owner, 2026-12-09)
test('focus mode shows one question; off by default, the page lists several', async () => {
  const { page, context, errors } = await open(PHONE);
  assert.equal(await page.locator('#focusModeToggle').isChecked(), false);
  assert.match(await page.locator('#focusModeLabel').textContent(), /^\s*Focus mode\s*$/);
  await page.click('#startButton');
  await page.waitForFunction(() => document.querySelectorAll('.pair-row').length > 1);
  assert.equal(await page.locator('#choices').isHidden(), true);
  await context.close();
  const focused = await open(PHONE, { listView: false });
  assert.equal(await focused.page.locator('#focusModeToggle').isChecked(), true);
  await focused.page.click('#startButton');
  await focused.page.waitForSelector('#choices', { state: 'visible' });
  assert.equal(await focused.page.locator('#pairList').isHidden(), true);
  assert.equal(await focused.page.locator('.pair-row:visible').count(), 0);
  assert.deepEqual([...errors, ...focused.errors], []);
  await focused.context.close();
});

// Focus mode and the font can be switched during a sort, from the sorting
// screen (owner, 2026-12-10)
for (const [name, viewport] of [['phone', PHONE], ['desktop', DESKTOP]]) {
  test(`focus mode and sans-serif switch mid-sort and the ranking stays right (${name})`, async () => {
    const { page, context, errors, songs } = await open(viewport);
    const truth = [...songs].sort((a, b) => a.length - b.length || a.localeCompare(b));
    await page.click('#startButton');
    await answer(page, truth, 3);
    assert.match(await page.locator('#comparison').textContent(), /^3 of .* done$/);
    // To one question at a time
    await page.click('#sortFocusModeLabel');
    await page.waitForSelector('#choices', { state: 'visible' });
    assert.equal(await page.locator('#pairList').isHidden(), true);
    assert.match(await page.locator('#comparison').textContent(), /^Comparison #4 of /);
    await answer(page, truth, 3);
    // Font, both ways
    const sans = () => page.evaluate(() => document.documentElement.classList.contains('sans-font'));
    const before = await sans();
    await page.click('#sortSansFontLabel');
    assert.equal(await sans(), !before);
    assert.equal(await page.locator('#sortSansFontToggle').isChecked(), !before);
    // And back to the list
    await page.click('#sortFocusModeLabel');
    await page.waitForFunction(() => document.querySelectorAll('.pair-row').length > 0);
    assert.equal(await page.locator('#choices').isHidden(), true);
    // The rows land where the switch was, so they wait before taking taps
    const rows = await page.locator('.pair-row').count();
    assert.ok(rows > 1);
    assert.equal(await page.locator('.pair-row.fresh').count(), rows);
    assert.match(await page.locator('#comparison').textContent(), /^6 of .* done$/);
    assert.equal(await sideScroll(page), 0);
    await answer(page, truth);
    assert.deepEqual(await ranking(page), truth);
    // The selection screen's switches show the same choices
    await page.click('#restartButton');
    assert.equal(await page.locator('#focusModeToggle').isChecked(), false);
    assert.equal(await page.locator('#sansFontToggle').isChecked(), !before);
    assert.equal(await page.evaluate(() => localStorage.getItem('fontStyle')), before ? 'serif' : 'sans');
    assert.deepEqual(errors, []);
    await context.close();
  });
}

// Sans-serif uses Inter from fonts/ (owner picked it, 2026-12-10), so the
// page looks the same on every system
test('sans-serif loads Inter from the site for titles and song buttons', async () => {
  const { page, context, errors } = await open(PHONE);
  await page.click('#sansFontLabel');
  await page.click('#startButton');
  await page.waitForFunction(() => document.querySelectorAll('.pair-row').length > 0);
  const loaded = await page.evaluate(async () => {
    await document.fonts.ready;
    const family = getComputedStyle(document.querySelector('.pair-button')).fontFamily;
    return { family, inter: [...document.fonts].some(f => f.family.replace(/"/g, '') === 'Inter' && f.status === 'loaded') };
  });
  assert.match(loaded.family, /^"?Inter"?,/);
  assert.equal(loaded.inter, true);
  assert.deepEqual(errors, []);
  await context.close();
});

// List view: a new question takes the place of the answered row, so the
// rows under the pointer do not change, and it ignores taps for a moment
test('list view: a new question takes the answered row\'s place and waits before it can be tapped', async () => {
  const { page, context, errors } = await open(PHONE);
  // A long list, so questions are waiting behind the 10 shown
  const long = await page.evaluate(async () => {
    const { songListRepo } = await import('./SongListFactory.js');
    for (const artist of songListRepo.getAllArtists()) {
      for (const { id } of songListRepo.getListsByArtist(artist)) {
        if (songListRepo.getList(id).songs.length >= 28) return { artist, id };
      }
    }
    return null;
  });
  assert.ok(long, 'no list of 28 or more songs');
  await page.selectOption('#artistSelector', long.artist);
  await page.selectOption('#listSelector', long.id);
  await page.click('#startButton');
  await page.waitForFunction(() => document.querySelectorAll('.pair-row').length === 10);
  await page.waitForFunction(() => !document.querySelector('.pair-row.fresh'));
  const ids = () => page.locator('.pair-row').evaluateAll(rows => rows.map(r => r.dataset.id));
  const before = await ids();
  const spot = await page.locator('.pair-row').nth(2).locator('.pair-button').first().boundingBox();
  const point = [spot.x + spot.width / 2, spot.y + spot.height / 2];
  await page.mouse.click(...point);
  await page.waitForFunction(old => {
    const row = document.querySelectorAll('.pair-row')[2];
    return row && row.dataset.id !== old;
  }, before[2]);
  const after = await ids();
  assert.equal(after.length, 10);
  assert.deepEqual(after.filter((_, i) => i !== 2), before.filter((_, i) => i !== 2), 'the other rows moved');
  assert.ok(!before.includes(after[2]), 'the third row is not a new question');
  assert.equal(await page.locator('.pair-row').nth(2).evaluate(r => r.classList.contains('fresh')), true);
  // A second tap in the same spot, at once, answers nothing
  await page.mouse.click(...point);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.deepEqual(await ids(), after);
  assert.match(await page.locator('#comparison').textContent(), /^1 of .* done$/);
  // After the wait it can be answered
  await page.waitForFunction(() => !document.querySelector('.pair-row.fresh'));
  await page.mouse.click(...point);
  await page.waitForFunction(() => document.getElementById('comparison').textContent.startsWith('2 of '));
  assert.deepEqual(errors, []);
  await context.close();
});

// When no question is waiting, the rows under an answered one move up. Each
// move starts the wait again: an earlier move's timer must not unlock a row early.
test('list view: rows that move up twice wait from their last move', async () => {
  const { page, context, errors } = await open(PHONE);
  await page.click('#startButton');
  await page.waitForFunction(() => document.querySelectorAll('.pair-row').length >= 5);
  await page.waitForFunction(() => !document.querySelector('.pair-row.fresh'));
  const seen = await page.evaluate(async () => {
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    const frames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const rows = () => [...document.querySelectorAll('.pair-row:not(.answered)')];
    const start = rows().length;
    rows()[1].querySelector('.pair-button').click();
    await frames();
    const afterFirst = { count: rows().length, top: rows()[0].classList.contains('fresh'), rest: rows().slice(1).every(r => r.classList.contains('fresh')) };
    await wait(300);
    // Not the top row: its winner and the first answer's would make a new question
    rows()[2].querySelector('.pair-button').click();
    await frames();
    const second = performance.now();
    await wait(200);
    // 500 ms after the first move, 200 ms after the second
    const held = { count: rows().length, fresh: rows().slice(2).every(r => r.classList.contains('fresh')), ms: performance.now() - second };
    await wait(400);
    held.dbg = [...document.querySelectorAll(".pair-row")].map(r => r.className + ":" + r.dataset.id).join(" "); return { start, afterFirst, held, left: document.querySelectorAll('.pair-row.fresh').length };
  });
  assert.equal(seen.afterFirst.count, seen.start - 1, 'a new question joined, so this list cannot show rows closing up');
  assert.deepEqual([seen.afterFirst.top, seen.afterFirst.rest], [false, true], 'only the rows under the answered one wait');
  assert.equal(seen.held.count, seen.start - 2, seen.held.dbg);
  assert.ok(seen.held.ms < 350, `the page was too slow to judge (${Math.round(seen.held.ms)} ms)`);
  assert.equal(seen.held.fresh, true, 'a row was unlocked by the timer of its first move');
  assert.equal(seen.left, 0);
  assert.deepEqual(errors, []);
  await context.close();
});

// The "source" link sits at the end of the page, never on top of a control,
// and has a tap area of 24 px or more each way
test('the source link is at the end of the page, off every control, and big enough to tap', async () => {
  for (const viewport of [{ width: 320, height: 568 }, PHONE, DESKTOP]) {
    const { page, context, errors, songs } = await open(viewport);
    const check = async (screen) => {
      const result = await page.evaluate(() => {
        const link = document.querySelector('.source a');
        const box = link.getBoundingClientRect();
        const fixed = [link, link.parentElement, link.closest('footer')].some(el => getComputedStyle(el).position === 'fixed');
        const over = [...document.querySelectorAll('button, select, input, label, a')].filter(el => {
          // What a closed fold holds has a size but is not on screen
          if (el === link || el.closest('[hidden]') || el.closest('details:not([open]) > :not(summary)')) return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && Math.min(r.right, box.right) > Math.max(r.left, box.left) + 0.5
            && Math.min(r.bottom, box.bottom) > Math.max(r.top, box.top) + 0.5;
        }).map(el => el.id || el.textContent.trim());
        const last = [...document.querySelectorAll('.card, #selectionInterface, #sortingInterface, #resultsInterface')]
          .filter(el => !el.closest('[hidden]') && el.getBoundingClientRect().height > 0)
          .map(el => el.getBoundingClientRect().bottom + window.scrollY);
        return { fixed, over, width: box.width, height: box.height, top: box.top + window.scrollY, lowest: Math.max(...last) };
      });
      assert.equal(result.fixed, false, `${screen}: the link is fixed to the screen`);
      assert.deepEqual(result.over, [], `${screen}: the link covers a control`);
      assert.ok(result.width >= 24 && result.height >= 24, `${screen}: tap area ${result.width} by ${result.height}`);
      assert.ok(result.top >= result.lowest - 1, `${screen}: the link is not below the page content`);
      assert.equal(await sideScroll(page), 0, `${screen} scrolls sideways`);
    };
    await check(`selection at ${viewport.width}`);
    await page.click('#startButton');
    await page.waitForSelector('.pair-row');
    await check(`sorting at ${viewport.width}`);
    await answer(page, [...songs].reverse());
    await page.waitForSelector('.rank-song');
    await check(`results at ${viewport.width}`);
    await openHistory(page);
    await check(`results with the history open at ${viewport.width}`);
    assert.deepEqual(errors, []);
    await context.close();
  }
});

// Text at twice the size on a phone: nothing runs off the side, and the "?"
// buttons do not sit on their labels
test('at 200% text size on a phone nothing scrolls sideways or overlaps', async () => {
  for (const viewport of [{ width: 320, height: 568 }, PHONE]) {
    const { page, context, errors, songs } = await open(viewport);
    await page.addStyleTag({ content: 'html { font-size: 32px; }' });
    const check = async (screen) => {
      assert.equal(await sideScroll(page), 0, `${screen} scrolls sideways`);
      const clashes = await page.evaluate(() => {
        const out = [];
        for (const help of document.querySelectorAll('.help-button')) {
          if (help.closest('[hidden]')) continue;
          const h = help.getBoundingClientRect();
          const label = help.parentElement.querySelector('.slider-label');
          const range = document.createRange();
          range.selectNodeContents(label);
          for (const r of range.getClientRects()) {
            if (Math.min(r.right, h.right) > Math.max(r.left, h.left) + 1 && Math.min(r.bottom, h.bottom) > Math.max(r.top, h.top) + 1) {
              out.push(label.textContent.trim().slice(0, 30));
              break;
            }
          }
        }
        return out;
      });
      assert.deepEqual(clashes, [], `${screen}: a "?" sits on its label`);
    };
    await check(`selection at ${viewport.width}`);
    await page.click('#startButton');
    await page.waitForSelector('.pair-row');
    await check(`sorting at ${viewport.width}`);
    await answer(page, [...songs].reverse());
    await page.waitForSelector('.rank-song');
    await check(`results at ${viewport.width}`);
    assert.deepEqual(errors, []);
    await context.close();
  }
});

// Answer numbers in the history stay on one line, also with 3 digits
test('answer numbers in the decision history stay on one line', async () => {
  const { page, context, errors, songs } = await open({ width: 320, height: 568 });
  await page.click('#startButton');
  await answer(page, [...songs].reverse());
  await openHistory(page);
  await page.waitForSelector('#decisionHistoryBody tr');
  const heights = await page.evaluate(() => {
    const cell = document.querySelector('#decisionHistoryBody td.number');
    const original = cell.textContent;
    cell.textContent = '1888';
    const range = document.createRange();
    range.selectNodeContents(cell);
    const lines = new Set([...range.getClientRects()].map(r => Math.round(r.top))).size;
    cell.textContent = original;
    return { lines };
  });
  assert.equal(heights.lines, 1, 'a 4-digit answer number broke onto two lines');
  assert.deepEqual(errors, []);
  await context.close();
});

// Edit a List on the local add page, on a copy of this folder
for (const [name, viewport] of [['phone', PHONE], ['desktop', DESKTOP]]) {
  test(`add page: edit a list and start a discography, then commit (${name})`, async () => {
    const { createAddServer } = await import('../../scripts/add-server.mjs');
    const { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { execFileSync } = await import('node:child_process');
    const dir = mkdtempSync(join(tmpdir(), 'edit-page-'));
    cpSync(ROOT, dir, { recursive: true, filter: src => !/[\\/](\.git|node_modules|tests|reports)$/.test(src) });
    const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main');
    for (const [k, v] of [['user.name', 'Test'], ['user.email', 'test@example.com'], ['commit.gpgsign', 'false']]) git('config', k, v);
    git('add', '.');
    git('commit', '-q', '-m', 'Start');
    // Spotify's replies from tests/fixtures, for the cover picker
    const fix = f => readFileSync(join(ROOT, 'tests/fixtures', f));
    const cover = 'https://i.scdn.co/image/test-cover';
    const editServer = createAddServer({
      root: dir,
      fetchHtml: async link => link.type === 'playlist'
        ? fix('spotify-embed-playlist.html').toString().replace('"trackList":', `"visualIdentity":{"image":[{"url":"${cover}","maxWidth":300}]},"trackList":`)
        : fix('spotify-embed-album.html').toString().replace('"image":[]', `"image":[{"url":"${cover}","maxWidth":300}]`),
      fetchImage: async () => fix('jpeg/base420.jpg')
    });
    await new Promise(r => editServer.listen(0, '127.0.0.1', r));
    const base = `http://localhost:${editServer.address().port}`;
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    try {
      await page.goto(`${base}/add`);
      await page.click('#tabEdit');
      await page.waitForSelector('#editCard:not([hidden])');
      await page.selectOption('#editArtist', 'samia');
      await page.selectOption('#editList', 'list:honey');
      const before = JSON.parse(readFileSync(join(dir, 'artist_data.json'), 'utf8')).samia.songs.honey;
      assert.equal(await page.locator('#editSongs li').count(), before.length);
      assert.equal(await page.locator('#saveButton').isDisabled(), true);
      // Colours from: the list's own cover, with a thumbnail
      assert.equal(await page.locator('#srcName').textContent(), 'Honey');
      assert.equal(await page.locator('#srcKind').textContent(), '· album cover, Samia');
      await page.waitForFunction(() => document.getElementById('srcImg').style.backgroundImage.includes('data:image/jpeg'));
      // Change lists the artist's covers, this one first and marked
      await page.click('#srcChange');
      const tiles = page.locator('#srcCovers .cover');
      assert.deepEqual(await tiles.allTextContents(), ['Honey', 'The Baby', 'Bloodless', 'Samia (artist photo)']);
      assert.equal(await page.locator('#srcCovers .cover[aria-pressed=true]').textContent(), 'Honey');
      assert.match(await page.locator('#srcNote').textContent(), /until you press Save\.$/);
      await page.waitForFunction(() => [...document.querySelectorAll('#srcCovers .thumb')].every(e => e.style.backgroundImage.includes('data:image/jpeg')));
      assert.equal(await sideScroll(page), 0, 'cover picker scrolls sideways');
      await page.screenshot({ path: join(tmpdir(), `edit-page-covers-${name}.png`), fullPage: true });
      // A pasted link: Enter uses it (and does not save, with Save on), Undo takes it back
      const btn = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--btn').trim());
      const honeyButton = await btn();
      await page.fill('#editName', 'Honey Two');
      assert.equal(await page.locator('#saveButton').isDisabled(), false);
      await page.fill('#srcLink', 'https://open.spotify.com/playlist/37i9dQZF1DX0XUsuxWHRQd');
      await page.press('#srcLink', 'Enter');
      await page.waitForFunction(() => document.getElementById('srcName').textContent === 'Road Trip Mix');
      assert.equal(await page.locator('#srcKind').textContent(), '· playlist cover');
      assert.equal(await page.locator('#srcLink').inputValue(), '');
      assert.equal(await page.locator('#saveButton').textContent(), 'Save 2 Changes');
      assert.equal(await page.locator('#done').isHidden(), true);
      assert.notEqual(await btn(), honeyButton);
      await page.click('#undoColour');
      await page.fill('#editName', 'Honey');
      assert.equal(await page.locator('#srcName').textContent(), 'Honey');
      assert.equal(await btn(), honeyButton);
      assert.equal(await page.locator('#saveButton').isDisabled(), true);
      // A tile takes that cover's colours
      await tiles.nth(1).click();
      await page.waitForFunction(() => document.querySelector('#srcCovers .cover[aria-pressed=true]')?.textContent === 'The Baby');
      assert.equal(await page.locator('#saveButton').textContent(), 'Save 1 Change');
      await page.click('#undoColour');
      await page.click('#srcChange');
      assert.equal(await page.locator('#srcPicker').isHidden(), true);
      // Rename the first song, remove the second, add one, move the last up
      await page.locator('#editSongs li').nth(0).locator('input').fill(`${before[0]} (Live)`);
      await page.locator('#editSongs li').nth(1).getByRole('button', { name: `Remove ${before[1]}` }).click();
      await page.fill('#newSong', 'A New Song');
      await page.press('#newSong', 'Enter');
      assert.equal(await page.locator('#saveButton').textContent(), 'Save 3 Changes');
      assert.equal(await page.locator('#editSongs li.gone').count(), 1);
      assert.equal(await page.locator('#editSongs li').nth(0).locator('.tag').textContent(), 'renamed');
      assert.equal(await sideScroll(page), 0, 'edit page scrolls sideways');
      await page.screenshot({ path: join(tmpdir(), `edit-page-list-${name}.png`), fullPage: true });
      await page.click('#saveButton');
      await page.waitForSelector('#done:not([hidden])');
      assert.equal(await page.locator('#doneTitle').textContent(), 'Saved Honey: 1 renamed, 1 removed, 1 added.');
      const after = JSON.parse(readFileSync(join(dir, 'artist_data.json'), 'utf8')).samia.songs.honey;
      assert.deepEqual(after, [`${before[0]} (Live)`, ...before.slice(2), 'A New Song']);
      assert.match(await page.locator('#commitNote').textContent(), /as "Edit Honey \(Samia\): 1 renamed, 1 removed, 1 added"/);
      assert.equal(await page.locator('#againButton').textContent(), 'Edit Another');

      // Start a Discography for an artist without one
      await page.click('#againButton');
      await page.selectOption('#editArtist', 'lorde');
      await page.selectOption('#editList', 'start');
      assert.equal(await page.locator('#editTitle').textContent(), 'Lorde Discography');
      assert.equal(await page.locator('#editSongs li .album').count(), 4);
      await page.fill('#newSong', 'Royals (Remix)');
      await page.click('#newSongButton');
      await page.click('#saveButton');
      await page.waitForSelector('#done:not([hidden])');
      assert.equal(await page.locator('#doneTitle').textContent(), 'Started Lorde Discography.');
      assert.match(await page.locator('#commitNote').textContent(), /as "Edit Honey \(Samia\): 1 renamed, 1 removed, 1 added; Start Lorde Discography"/);
      await page.click('#commitButton');
      await page.waitForFunction(() => /^Committed as/.test(document.getElementById('commitNote').textContent));
      assert.deepEqual(git('show', '--name-only', '--format=', 'HEAD').split('\n').sort(), ['SongListFactory.js', 'artist_data.json']);
      // The sorter shows the new discography
      const [sorter] = await Promise.all([context.waitForEvent('page'), page.click('#openSorter')]);
      sorter.on('pageerror', e => errors.push(e.message));
      await sorter.waitForSelector('#listSelector option', { state: 'attached' });
      assert.equal(await sorter.locator('#listSelector').inputValue(), 'lorde_discography');
      assert.equal(await sorter.locator('#listSelector option:checked').textContent(), 'Lorde Discography');
      // Reopened, the discography reads back as saved
      await page.click('#againButton');
      await page.selectOption('#editArtist', 'lorde');
      await page.selectOption('#editList', 'disco');
      assert.equal(await page.locator('#editSongs li').count(), 5);
      assert.equal(await page.locator('#editSongs li').nth(4).locator('input').inputValue(), 'Royals (Remix)');
      assert.equal(await page.locator('#deleteList').isHidden(), true);
      assert.equal(await page.locator('#editWhere').isHidden(), true);
      // Where it shows: Melodrama kept only inside the new discography
      await page.selectOption('#editList', 'list:melodrama');
      assert.equal(await page.locator('#editShown').isChecked(), true);
      assert.equal(await page.locator('#editInDisco').isChecked(), true);
      assert.equal(await page.locator('#editWhereNote').textContent(), 'Its own list, and part of the Lorde Discography.');
      await page.uncheck('#editShown');
      assert.equal(await page.locator('#editWhereNote').textContent(), 'Only inside the Lorde Discography (entry 2 of 5).');
      assert.equal(await page.locator('#saveButton').textContent(), 'Save 1 Change');
      assert.equal(await sideScroll(page), 0, 'edit page scrolls sideways');
      await page.screenshot({ path: join(tmpdir(), `edit-page-where-${name}.png`), fullPage: true });
      await page.click('#saveButton');
      await page.waitForSelector('#done:not([hidden])');
      assert.equal(await page.locator('#doneTitle').textContent(), 'Saved Melodrama: hidden from the picker.');
      await page.click('#againButton');
      await page.selectOption('#editArtist', 'lorde');
      assert.equal(await page.locator('#editList option[value="list:melodrama"]').textContent(), 'Melodrama (only in the discography)');
      await sorter.reload();
      await sorter.waitForSelector('#listSelector option', { state: 'attached' });
      assert.equal(await sorter.locator('#listSelector option[value=melodrama]').count(), 0);
      assert.equal(await sorter.locator('#listSelector option[value=lorde_discography]').count(), 1);
      // A refresh shows changed song data too, not the copy fetched ahead
      const dataPath = join(dir, 'artist_data.json');
      const data = JSON.parse(readFileSync(dataPath, 'utf8'));
      data.samia.songs.honey.push('Added Later');
      writeFileSync(dataPath, JSON.stringify(data, null, 2));
      await sorter.reload();
      await sorter.waitForSelector('#listSelector option', { state: 'attached' });
      assert.ok(await sorter.evaluate(async () => (await import('./SongListFactory.js')).songListRepo.getList('honey').songs.includes('Added Later')), 'the refresh kept the old song data');
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
      editServer.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

// The local add page (scripts/add-server.mjs) on a copy of this folder, with
// Spotify's replies taken from tests/fixtures.
for (const [name, viewport] of [['phone', PHONE], ['desktop', DESKTOP]]) {
  test(`add page: look up, untick, add, then open the new list in the sorter (${name})`, async () => {
    const { createAddServer } = await import('../../scripts/add-server.mjs');
    const { cpSync, mkdtempSync, readFileSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(join(tmpdir(), 'add-page-'));
    cpSync(ROOT, dir, { recursive: true, filter: src => !/[\\/](\.git|node_modules|tests|reports)$/.test(src) });
    // The copy is a git repo with a bare one standing in for GitHub, for Commit and Push
    const { execFileSync } = await import('node:child_process');
    const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
    const origin = `${dir}-origin.git`;
    git(tmpdir(), 'init', '-q', '--bare', '-b', 'main', origin);
    git(dir, 'init', '-q', '-b', 'main');
    for (const [k, v] of [['user.name', 'Test'], ['user.email', 'test@example.com'], ['commit.gpgsign', 'false']]) git(dir, 'config', k, v);
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'Start');
    git(dir, 'remote', 'add', 'origin', origin);
    git(dir, 'push', '-q', '-u', 'origin', 'main');
    const fixture = readFileSync(join(ROOT, 'tests/fixtures/spotify-embed-album.html'), 'utf8')
      .replace(/"subtitle":"Samia"/g, '"subtitle":"Phoebe Bridgers"');
    const addServer = createAddServer({ root: dir, fetchHtml: async () => fixture, fetchImage: async () => { throw new Error('offline'); } });
    await new Promise(r => addServer.listen(0, '127.0.0.1', r));
    const base = `http://localhost:${addServer.address().port}`;
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    try {
      await page.goto(`${base}/add`);
      // Every theme on the site reads on the add page: text and muted text on
      // the page and the cards, the text in the boxes, and button text
      const unreadable = await page.evaluate(async () => {
        const { contrastRatio } = await import('/MeshColors.js');
        const data = await (await fetch('/artist_data.json')).json();
        const out = [];
        for (const [artist, a] of Object.entries(data)) {
          for (const [key, t] of [['(artist)', a.theme], ...Object.entries(a.themes ?? {})]) {
            if (!t) continue;
            const c = window.addPageColours(t);
            for (const [what, fg, bg] of [['text on page', c.text, c.bg], ['text on card', c.text, c.card], ['muted on card', c.muted, c.card],
              ['muted on page', c.muted, c.bg], ['button text', c.btnText, c.btn]]) {
              const r = contrastRatio(fg, bg);
              if (r < 4.5) out.push(`${artist} ${key}: ${what} ${r.toFixed(2)}`);
            }
          }
        }
        return out;
      });
      assert.deepEqual(unreadable, []);
      await page.fill('#link', 'https://open.spotify.com/track/37mwvUCrctINwVYeayXa7h');
      await page.click('#lookupButton');
      await page.waitForSelector('#errorBox:not([hidden])');
      assert.match(await page.locator('#errorText').textContent(), /track links only show one song/);

      await page.fill('#link', 'https://open.spotify.com/album/37mwvUCrctINwVYeayXa7h');
      await page.press('#link', 'Enter');
      await page.waitForSelector('#preview:not([hidden])');
      assert.equal(await page.locator('#errorBox').isHidden(), true);
      assert.equal(await page.locator('#listTitle').textContent(), 'Bloodless');
      assert.equal(await page.locator('#artist').inputValue(), 'Phoebe Bridgers');
      assert.equal(await page.locator('#songs li').count(), 13);
      // The 15-second intro starts unticked
      assert.equal(await page.locator('#songs li').first().locator('input').isChecked(), false);
      assert.equal(await page.locator('#addButton').textContent(), 'Add 12 Songs');
      await page.locator('#songs li').nth(1).locator('label').click();
      assert.equal(await page.locator('#addButton').textContent(), 'Add 11 Songs');
      await page.fill('#name', 'Bloodless (Phoebe)');
      // Colours from: the looked-up cover, first among the artist's covers
      assert.equal(await page.locator('#srcName').textContent(), 'Bloodless');
      assert.equal(await page.locator('#srcKind').textContent(), '· album cover, Phoebe Bridgers');
      await page.click('#srcChange');
      await page.waitForFunction(() => document.querySelectorAll('#srcCovers .cover').length >= 1);
      assert.equal(await page.locator('#srcCovers .cover').first().textContent(), 'Bloodless');
      assert.equal(await page.locator('#srcCovers .cover').first().getAttribute('aria-pressed'), 'true');
      assert.match(await page.locator('#srcNote').textContent(), /until you press Add\.$/);
      await page.click('#srcChange');
      // The page sits on the site's moving backdrop, in the list's colours
      assert.equal(await page.locator('.backdrop.backdrop-canvas canvas').count(), 1);
      assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--mesh-1').trim().length > 0), true);
      // Hovering a colour outlines what it colours and says what that is
      assert.equal(await page.locator('#chips .chip').count(), 5);
      await page.hover('.chip[data-slot=button]');
      assert.match(await page.locator('#slotTip').textContent(), /^Button: the song buttons/);
      assert.equal(await page.locator('#sampleSong1.lit').count(), 1);
      assert.equal(await page.locator('#addButton.lit').count(), 1);
      assert.equal(await page.locator('#sampleSong2.dim').count(), 1);
      await page.hover('.chip[data-slot=hover]');
      assert.equal(await page.locator('#sampleSong2.lit').count(), 1);
      await page.mouse.move(0, 0);
      assert.equal(await page.locator('#preview .lit').count(), 0);
      // Clicking one opens the picker; a picked shade recolours the page
      await page.click('.chip[data-slot=button]');
      assert.equal(await page.locator('#picker').isVisible(), true);
      assert.equal(await page.locator('#pickerTitle').textContent(), 'Button colour');
      const oldButton = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--btn').trim());
      const shade = page.locator('#shadeDots .dot:not(.current):not([disabled])').first();
      const picked = (await shade.getAttribute('title')).slice(0, 7);
      await shade.click();
      assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--btn').trim()), picked);
      assert.notEqual(picked, oldButton);
      assert.match(await page.locator('#listMeta').textContent(), /Colours changed by hand\./);
      assert.equal(await page.locator('#resetColours').isVisible(), true);
      assert.equal(await page.locator('#shadeDots .dot.current').getAttribute('title'), `${picked} (now)`);
      // Undo takes back one pick at a time, by button or Ctrl+Z
      const btn = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--btn').trim());
      const second = page.locator('#shadeDots .dot:not(.current):not([disabled])').first();
      const picked2 = (await second.getAttribute('title')).slice(0, 7);
      await second.click();
      assert.equal(await btn(), picked2);
      await page.click('#undoColour');
      assert.equal(await btn(), picked);
      await page.click('#shadeDots .dot:not(.current):not([disabled]) >> nth=0');
      await page.locator('#chips .chip').first().focus();
      await page.keyboard.press('Control+z');
      assert.equal(await btn(), picked);
      await page.click('#resetColours');
      assert.equal(await btn(), oldButton);
      await page.click('#undoColour');
      assert.equal(await btn(), picked);
      await page.click('#undoColour');
      assert.equal(await btn(), oldButton);
      assert.equal(await page.locator('#undoColour').isHidden(), true);
      // Ctrl+Z in a text box is the box's own
      await page.locator(`#shadeDots .dot[title="${picked}"]`).click();
      await page.focus('#name');
      await page.keyboard.press('Control+z');
      assert.equal(await btn(), picked);
      assert.equal(await page.locator('#undoColour').isVisible(), true);
      // Where it shows: a new artist has no discography to put it in
      assert.equal(await page.locator('#addShown').isChecked(), true);
      assert.equal(await page.locator('#addInDisco').isDisabled(), true);
      assert.match(await page.locator('#addWhereNote').textContent(), /^A new artist has no discography yet\./);
      await page.fill('#artist', 'Samia');
      assert.equal(await page.locator('#addInDiscoLabel').textContent(), 'In the Samia Discography');
      // A typed key of a list being replaced: the ticks start as that list has them
      await page.locator('#more summary').click();
      await page.fill('#key', 'preBaby');
      assert.equal(await page.locator('#addShown').isChecked(), false);
      assert.equal(await page.locator('#addInDisco').isChecked(), true);
      assert.equal(await page.locator('#addWhereNote').textContent(), 'Only inside the Samia Discography (entry 1 of 12).');
      await page.fill('#key', '');
      assert.equal(await page.locator('#addShown').isChecked(), true);
      assert.equal(await page.locator('#addInDisco').isChecked(), false);
      await page.locator('#more summary').click();
      await page.check('#addInDisco');
      assert.equal(await page.locator('#addWhereNote').textContent(), 'Its own list, and also at the end of the Samia Discography.');
      await page.uncheck('#addShown');
      assert.equal(await page.locator('#addWhereNote').textContent(), 'Only inside the Samia Discography, added at the end. Move it into place under Edit a List.');
      await page.locator('#addWhere').screenshot({ path: join(tmpdir(), `add-page-where-${name}.png`) });
      await page.check('#addShown');
      await page.fill('#artist', 'Phoebe Bridgers');
      assert.equal(await page.locator('#addInDisco').isChecked(), false);
      await page.fill('#name', 'Bloodless (Phoebe)');
      assert.equal(await sideScroll(page), 0, 'add page scrolls sideways');
      await page.screenshot({ path: join(tmpdir(), `add-page-picker-${name}.png`), fullPage: true });
      await page.screenshot({ path: join(tmpdir(), `add-page-preview-${name}.png`), fullPage: true });

      await page.click('#addButton');
      await page.waitForSelector('#done:not([hidden])');
      assert.equal(await page.locator('#doneTitle').textContent(), 'Added Bloodless (Phoebe) by Phoebe Bridgers, 11 songs.');
      // After Add the colour steps are gone: Ctrl+Z does not bring an old colour back
      await page.locator('body').click({ position: { x: 2, y: 2 } });
      await page.keyboard.press('Control+z');
      assert.equal(await btn(), picked);
      await page.screenshot({ path: join(tmpdir(), `add-page-done-${name}.png`), fullPage: true });
      const data = JSON.parse(readFileSync(join(dir, 'artist_data.json'), 'utf8'));
      // The key comes from the name typed, as with --name
      assert.equal(data.phoebe_bridgers.songs.bloodless_phoebe.length, 11);
      // The picked colour was saved
      assert.equal(data.phoebe_bridgers.themes.bloodless_phoebe.buttonColor, picked);

      // Commit, then Push lists it and sends it to "GitHub"
      assert.match(await page.locator('#commitNote').textContent(), /^Commit saves artist_data\.json and SongListFactory\.js to git in this folder as "Add Bloodless \(Phoebe\) by Phoebe Bridgers"\. Nothing goes to GitHub until you push\.$/);
      assert.equal(await page.locator('#pushCard').isHidden(), true);
      await page.click('#commitButton');
      await page.waitForSelector('#pushCard:not([hidden])');
      assert.match(await page.locator('#commitNote').textContent(), /^Committed as [0-9a-f]{7}\./);
      assert.equal(await page.locator('#pushTitle').textContent(), '1 commit not on GitHub yet');
      assert.match(await page.locator('#pushList li').textContent(), /^Add Bloodless \(Phoebe\) by Phoebe Bridgers \(2 files, today /);
      assert.equal(await page.locator('#pushButton').textContent(), 'Push 1 to main');
      assert.equal(await sideScroll(page), 0, 'add page scrolls sideways');
      await page.screenshot({ path: join(tmpdir(), `add-page-push-${name}.png`), fullPage: true });
      await page.click('#pushButton');
      await page.waitForFunction(() => document.getElementById('pushTitle').textContent.startsWith('Pushed'));
      assert.equal(await page.locator('#pushTitle').textContent(), 'Pushed 1 commit to main');
      assert.equal(git(origin, 'log', '-1', '--format=%s', 'main'), 'Add Bloodless (Phoebe) by Phoebe Bridgers');
      assert.match(await page.locator('#pushNote').textContent(), /Waiting for GitHub/);

      const [sorter] = await Promise.all([context.waitForEvent('page'), page.click('#openSorter')]);
      sorter.on('pageerror', e => errors.push(e.message));
      await sorter.waitForSelector('#listSelector option', { state: 'attached' });
      assert.equal(await sorter.locator('#artistSelector').inputValue(), 'Phoebe Bridgers');
      assert.equal(await sorter.locator('#listSelector').inputValue(), 'bloodless_phoebe');
      assert.equal(await sorter.locator('#listSelector option:checked').textContent(), 'Bloodless (Phoebe)');
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
      addServer.close();
      rmSync(dir, { recursive: true, force: true });
      rmSync(origin, { recursive: true, force: true });
    }
  });
}

// Backdrop.js draws the colour fields on a canvas in place of the CSS spans.
// The canvas fields must sit where the CSS animation puts each span, at
// phone and desktop width and at any time.
test('the canvas backdrop follows the same paths as the CSS one', async () => {
  for (const viewport of [PHONE, DESKTOP]) {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    await page.goto(url);
    await page.waitForSelector('#listSelector option', { state: 'attached' });
    const state = await page.evaluate(() => ({
      canvas: Boolean(document.querySelector('.backdrop canvas')),
      spansShown: [...document.querySelectorAll('.backdrop span')].filter(s => getComputedStyle(s).display !== 'none').length,
    }));
    assert.equal(state.canvas, true, 'no backdrop canvas');
    assert.equal(state.spansShown, 0, 'CSS spans still drawn beside the canvas');
    const gaps = await page.evaluate(async () => {
      const { fieldsAt } = await import('./Backdrop.js');
      const box = document.querySelector('.backdrop');
      box.classList.remove('backdrop-canvas'); // show the spans to compare
      const spans = [...box.querySelectorAll('span')].filter(s => getComputedStyle(s).display !== 'none');
      const worst = [];
      for (const t of [0, 7.3, 19, 41.5, 95, 230]) {
        document.getAnimations().forEach(a => { a.pause(); a.currentTime = t * 1000; });
        const fields = fieldsAt(t, innerWidth, innerHeight);
        if (fields.length !== spans.length) return [`${fields.length} fields for ${spans.length} spans`];
        spans.forEach((s, i) => {
          const m = new DOMMatrix(getComputedStyle(s).transform);
          const cx = s.offsetLeft + s.offsetWidth / 2 + m.e;
          const cy = s.offsetTop + s.offsetHeight / 2 + m.f;
          const r = s.offsetWidth / 2 * Math.hypot(m.a, m.b);
          worst.push(Math.max(Math.abs(cx - fields[i].cx), Math.abs(cy - fields[i].cy), Math.abs(r - fields[i].r)));
        });
      }
      return worst;
    });
    assert.ok(gaps.every(g => typeof g === 'number' && g < 1.5), `${viewport.width} wide: fields off by ${gaps.join(', ')} px`);
    await context.close();
  }
});

test('the canvas backdrop changes to the new list colour after a list change', async () => {
  const context = await browser.newContext({ viewport: DESKTOP });
  const page = await context.newPage();
  await page.goto(url);
  await page.waitForSelector('#listSelector option', { state: 'attached' });
  // A spot no colour field reaches (fields at rest under reduced motion)
  const sample = () => page.evaluate(async () => {
    const { fieldsAt } = await import('./Backdrop.js');
    const c = document.querySelector('.backdrop canvas');
    const fields = fieldsAt(0, innerWidth, innerHeight, false);
    for (let y = 0; y < c.height; y++) {
      for (let x = 0; x < c.width; x++) {
        const cssX = (x + 0.5) * innerWidth / c.width, cssY = (y + 0.5) * innerHeight / c.height;
        if (fields.every(f => Math.hypot(cssX - f.cx, cssY - f.cy) > 0.72 * f.r + 20)) {
          const d = c.getContext('2d').getImageData(x, y, 1, 1).data;
          return [d[0], d[1], d[2]];
        }
      }
    }
    return null;
  });
  const pageColour = () => page.evaluate(() => {
    const x = document.createElement('canvas').getContext('2d');
    x.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--page-color').trim();
    const h = x.fillStyle;
    return [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const first = await pageColour();
  const artists = await page.$$eval('#artistSelector option', os => os.map(o => o.value));
  let next = null;
  for (const a of artists.slice(1)) {
    await page.selectOption('#artistSelector', a);
    next = await pageColour();
    if (next.some((v, i) => Math.abs(v - first[i]) > 20)) break;
  }
  assert.ok(next.some((v, i) => Math.abs(v - first[i]) > 20), 'no artist has a different page colour to test with');
  await page.waitForTimeout(1000);
  const shown = await sample();
  assert.ok(shown, 'no spot on the canvas is free of the colour fields');
  // The front field's middle shows its own colour, solid
  const field = await page.evaluate(async () => {
    const { fieldsAt } = await import('./Backdrop.js');
    const c = document.querySelector('.backdrop canvas');
    const fields = fieldsAt(0, innerWidth, innerHeight, false);
    const f = fields[fields.length - 1];
    const x = c.getContext('2d');
    const d = x.getImageData(Math.floor(f.cx * c.width / innerWidth), Math.floor(f.cy * c.height / innerHeight), 1, 1).data;
    x.fillStyle = getComputedStyle(document.documentElement).getPropertyValue(`--mesh-${fields.length}`).trim();
    const h = x.fillStyle;
    return { shown: [d[0], d[1], d[2]], want: [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)) };
  });
  assert.ok(field.shown.every((v, i) => Math.abs(v - field.want[i]) <= 3), `front field shows ${field.shown}, its colour is ${field.want}`);
  assert.ok(shown.every((v, i) => Math.abs(v - next[i]) <= 3), `canvas shows ${shown}, page colour is ${next}`);
  await context.close();
});

test('a list change in the middle of a fade carries on from the colour on screen', async () => {
  const context = await browser.newContext({ viewport: DESKTOP });
  const page = await context.newPage();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(url);
  await page.waitForSelector('#listSelector option', { state: 'attached' });
  // Change artist every 150 ms (mid-fade) and record the canvas corner every frame
  const jumps = await page.evaluate(() => new Promise(resolve => {
    const c = document.querySelector('.backdrop canvas');
    const x = c.getContext('2d');
    const sel = document.getElementById('artistSelector');
    const seen = [];
    let changes = 0;
    const timer = setInterval(() => {
      sel.selectedIndex = (sel.selectedIndex + 1) % sel.options.length;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      if (++changes === 6) clearInterval(timer);
    }, 150);
    const t0 = performance.now();
    const step = () => {
      const d = x.getImageData(0, c.height - 1, 1, 1).data;
      seen.push([d[0], d[1], d[2]]);
      if (performance.now() - t0 < 1700) requestAnimationFrame(step);
      else resolve(seen.slice(1).map((v, i) => Math.max(...v.map((n, k) => Math.abs(n - seen[i][k])))));
    };
    requestAnimationFrame(step);
  }));
  // A 0.6 s fade moves at most about a fifth of the way in one 16 ms frame
  // at its fastest; a snap moves the whole way at once
  assert.ok(Math.max(...jumps) <= 60, `largest one-frame change ${Math.max(...jumps)} of 255`);
  await context.close();
});

test('the backdrop moves again after a dropdown choice, even while the dropdown keeps focus', async () => {
  // A touch screen keeps the browser's own dropdown, which keeps focus on a pick
  const context = await browser.newContext({ viewport: DESKTOP, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await page.goto(url);
  await page.waitForSelector('#listSelector option', { state: 'attached' });
  const pixels = () => page.evaluate(() => {
    const c = document.querySelector('.backdrop canvas');
    return Array.from(c.getContext('2d').getImageData(0, 0, c.width, c.height).data).join();
  });
  await page.focus('#listSelector');
  // A key press on the dropdown holds the drift; a choice starts it again.
  // Shift changes nothing in any engine (arrow keys do not pick in Safari).
  await page.keyboard.press('Shift');
  await page.waitForTimeout(800); // past any colour fade, so only the drift is left
  const held = await pixels();
  await page.waitForTimeout(800);
  assert.equal(await pixels(), held, 'the backdrop did not hold still for the dropdown');
  // A real key pick where arrow keys pick; a Mac opens the menu instead
  if (ENGINE === 'webkit' && process.platform === 'darwin') {
    await page.selectOption('#listSelector', { index: 1 });
  } else {
    await page.keyboard.press('ArrowDown');
  }
  assert.equal(await page.evaluate(() => document.activeElement.id), 'listSelector');
  await page.waitForTimeout(800);
  const a = await pixels();
  await page.waitForTimeout(800);
  assert.notEqual(await pixels(), a, 'the backdrop stopped while the dropdown kept focus');
  await context.close();
});

test('mouse screens get dropdowns in the list colours, and touch screens keep their own', async () => {
  // Firefox has no mobile mode, so only its mouse screen is checked
  const screens = [[{}, true], [{ hasTouch: true, isMobile: true }, false]];
  for (const [options, mouse] of ENGINE === 'firefox' ? screens.slice(0, 1) : screens) {
    const context = await browser.newContext({ viewport: DESKTOP, ...options });
    const page = await context.newPage();
    await page.goto(url);
    await page.waitForSelector('#listSelector option', { state: 'attached' });
    const supported = await page.evaluate(() => CSS.supports('appearance', 'base-select'));
    if (ENGINE === 'chromium') assert.ok(supported, 'Chromium should support base-select');
    const styled = mouse && supported;
    const appearance = await page.$eval('#listSelector', e => getComputedStyle(e).appearance);
    assert.equal(appearance === 'base-select', styled, `appearance ${appearance}`);
    if (styled) {
      await page.click('#listSelector');
      const option = page.locator('#listSelector option').nth(1);
      await option.hover();
      const [hovered, button] = await option.evaluate(o => {
        const probe = document.body.appendChild(document.createElement('div'));
        probe.style.backgroundColor = 'var(--button-color)';
        const colours = [getComputedStyle(o).backgroundColor, getComputedStyle(probe).backgroundColor];
        probe.remove();
        return colours;
      });
      assert.equal(hovered, button);
      const name = await option.textContent();
      await option.click();
      assert.equal(await page.$eval('#listSelector', e => e.selectedOptions[0].textContent), name);
    } else {
      // The browser's own dropdown still picks a list
      await page.selectOption('#listSelector', { index: 1 });
      assert.equal(await page.$eval('#listSelector', e => e.selectedIndex), 1);
    }
    await context.close();
  }
});

test('if the canvas fails to draw, it goes and the CSS backdrop shows', async () => {
  const context = await browser.newContext({ viewport: DESKTOP });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    CanvasRenderingContext2D.prototype.createRadialGradient = () => { throw new Error('no gradients'); };
  });
  await page.goto(url);
  await page.waitForSelector('#listSelector option', { state: 'attached' });
  const state = await page.evaluate(() => ({
    canvas: Boolean(document.querySelector('.backdrop canvas')),
    spansShown: [...document.querySelectorAll('.backdrop span')].filter(s => getComputedStyle(s).display !== 'none').length,
  }));
  assert.equal(state.canvas, false, 'the broken canvas is still there');
  assert.ok(state.spansShown >= 3, `${state.spansShown} CSS fields shown`);
  assert.deepEqual(errors, []);
  await context.close();
});

// A refused clipboard, or none at all (C13)
for (const clipboard of ['refused', 'missing']) {
  test(`a ${clipboard} clipboard says the copy failed, never that it copied`, async () => {
    const { page, context, errors, songs } = await open(PHONE, { clipboard });
    // Console messages are expected here; thrown errors are not
    const thrown = [];
    page.on('pageerror', e => thrown.push(e.message));
    const failedToast = async (button) => {
      await page.evaluate(() => { document.getElementById('copyStatus').textContent = ''; });
      await page.click(button);
      await page.waitForFunction(() => document.getElementById('copyStatus').textContent !== '');
      await page.waitForTimeout(100);
      assert.equal(await page.locator('#copyStatus').textContent(), 'Copy failed. Try again.', button);
      assert.equal(await page.locator('#copyStatus').evaluate(el => el.classList.contains('error')), true);
    };
    await page.click('#startButton');
    await answer(page, songs, 2);
    await failedToast('#copyDecisionsButton');
    await answer(page, songs);
    await failedToast('#copyButton');
    await openHistory(page);
    await failedToast('#copyHistoryButton');
    assert.deepEqual(thrown, []);
    await context.close();
  });
}

// The scripts or the song lists do not load (C16)
const loadFailures = {
  'the song file is missing': ['**/artist_data.json', route => route.fulfill({ status: 404 })],
  'the page script is missing': ['**/interface.js', route => route.fulfill({ status: 404 })],
  // As in a browser too old to read a script: it arrives but does not parse
  'a script does not parse': ['**/SongListFactory.js', route => route.fulfill({ contentType: 'text/javascript', body: 'import x from;' })],
};

async function assertLoadError(page) {
  await page.waitForSelector('#loadError', { state: 'visible', timeout: 5000 });
  assert.equal(await page.locator('#loadError').textContent(), "The song lists didn't load. Refresh the page, or try a newer browser.");
  assert.equal(await page.locator('#startButton').isHidden(), true, 'Start shows with nothing to start');
}

for (const [label, [pattern, handler]] of Object.entries(loadFailures)) {
  test(`load error: the first screen says so when ${label}`, async () => {
    const context = await browser.newContext({ viewport: PHONE });
    const page = await context.newPage();
    await page.route(pattern, handler);
    await page.goto(url);
    await assertLoadError(page);
    assert.equal(await sideScroll(page), 0);
    await context.close();
  });
}

test('load error: shown when index.html is opened from disk', async () => {
  const context = await browser.newContext({ viewport: PHONE });
  const page = await context.newPage();
  await page.goto(pathToFileURL(join(ROOT, 'index.html')).href);
  // Playwright's Firefox lets a page from disk load its own folder, so there
  // the lists simply load; the others block it and must say so
  if (ENGINE === 'firefox') {
    await page.waitForSelector('#listSelector option', { state: 'attached' });
    assert.equal(await page.locator('#loadError').isHidden(), true, 'the load error shows over a working page');
  }
  else await assertLoadError(page);
  await context.close();
});

test('load error: never shown on a slow load that works', async () => {
  const context = await browser.newContext({ viewport: PHONE });
  const page = await context.newPage();
  await page.addInitScript(() => {
    window.__errorShown = false;
    new MutationObserver(() => {
      const note = document.getElementById('loadError');
      if (note && !note.hidden) window.__errorShown = true;
    }).observe(document, { subtree: true, childList: true, attributes: true });
  });
  await page.route('**/artist_data.json', async route => {
    await new Promise(resolve => setTimeout(resolve, 1500));
    await route.continue();
  });
  await page.goto(url);
  await page.waitForSelector('#listSelector option', { state: 'attached' });
  assert.equal(await page.evaluate(() => window.__errorShown), false);
  assert.equal(await page.locator('#startButton').isVisible(), true);
  await context.close();
});

test('load error: with JavaScript off, a line says it is needed', async () => {
  const context = await browser.newContext({ viewport: PHONE, javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto(url);
  const line = page.locator('#selectionInterface noscript p');
  assert.equal(await line.textContent(), 'This page needs JavaScript. Turn it on and refresh.');
  assert.equal(await line.isVisible(), true);
  assert.equal(await page.locator('#startButton').isHidden(), true);
  assert.equal(await page.locator('#loadError').isHidden(), true);
  await context.close();
});

// Two tabs on one list (C17)
test('two tabs on one list: the one with fewer answers does not write over the other', async () => {
  const { page: first, context, errors, songs, listId } = await open(DESKTOP);
  const truth = [...songs].reverse();
  const stored = page => page.evaluate(id => JSON.parse(localStorage.getItem(`savedSort:${id}`)), listId);
  const note = page => page.locator('#saveNote').textContent();
  const AHEAD = "Another tab saved this list too. Answers here aren't saved.";
  const saves = page => page.waitForTimeout(50);

  const second = await context.newPage();
  second.on('pageerror', e => errors.push(e.message));
  await second.goto(`${url}?list=${listId}`);
  await second.waitForSelector('#listSelector option', { state: 'attached' });

  // Both start before either has saved
  await second.click('#startButton');
  await first.click('#startButton');
  await answer(first, truth, 4);
  await saves(first);
  const ahead = await stored(first);
  assert.equal(ahead.decisions.length, 4);

  await answer(second, truth, 1);
  await second.waitForFunction(text => document.getElementById('saveNote').textContent === text, AHEAD);
  assert.equal(await second.locator('#leaveButton').isHidden(), true);
  assert.deepEqual(await stored(first), ahead);

  // Once it holds more, it saves again, and the first tab is the one behind
  await answer(second, truth, 4);
  await second.waitForFunction(() => document.getElementById('saveNote').textContent.startsWith('Saved in this browser'));
  assert.equal(await second.locator('#leaveButton').isHidden(), false);
  assert.equal((await stored(second)).decisions.length, 5);
  // It says so at once, before its next answer
  await first.waitForFunction(text => document.getElementById('saveNote').textContent === text, AHEAD);
  await answer(first, truth, 1);
  assert.equal(await note(first), AHEAD);

  // The tab behind finishes: finishing always writes. The other save is made
  // far ahead here, so this sort cannot overtake it before it ends.
  const real = await stored(second);
  const far = { ...real, runId: 'far-ahead', decisions: Array(200).fill(real.decisions[0]) };
  await first.evaluate(([id, record]) => localStorage.setItem(`savedSort:${id}`, JSON.stringify(record)), [listId, far]);
  await answer(first, truth);
  assert.deepEqual(await ranking(first), truth);
  const done = await stored(first);
  assert.equal(done.finished, true);
  assert.deepEqual(done.ranking, truth);
  await first.evaluate(([id, record]) => localStorage.setItem(`savedSort:${id}`, JSON.stringify(record)), [listId, real]);

  // The second tab can see the first one's write a moment later (WebKit)
  await second.waitForFunction(([id, runId]) => JSON.parse(localStorage.getItem(`savedSort:${id}`)).runId === runId, [listId, real.runId]);

  // A resume takes the save over at once, with no new answer
  const before = await stored(second);
  await second.reload();
  await second.waitForSelector('#resumeBox:not([hidden])');
  await second.click('#resumeButton');
  await second.waitForFunction(() => /^5 of /.test(document.getElementById('comparison').textContent));
  await saves(second);
  assert.match(await note(second), /^Saved in this browser/);
  assert.equal(await second.locator('#leaveButton').isHidden(), false);
  const resumed = await stored(second);
  assert.notEqual(resumed.runId, before.runId);
  // The same answers, though a resume can give them again in another order
  assert.deepEqual(resumed.decisions.toSorted(), before.decisions.toSorted());

  // Finishing replaces the save with the finished ranking
  await answer(second, truth);
  assert.equal((await stored(second)).finished, true);
  assert.deepEqual(errors, []);
  await context.close();
});

// A finished ranking stays in the browser
const SAVED_NOTE = 'Saved in this browser. Safe to close the tab.';
const LOST_NOTE = "Can't save in this browser. Refreshing loses this ranking.";
const historyRows = page => page.locator('#decisionHistoryBody tr').evaluateAll(trs => trs.map(tr =>
  [tr.className, ...[...tr.children].slice(0, 3).map(td => td.textContent)]));
const record = (page, listId) => page.evaluate(id => JSON.parse(localStorage.getItem(`savedSort:${id}`)), listId);

for (const [name, viewport] of [['phone', PHONE], ['desktop', DESKTOP]]) {
  test(`${name}: a finished ranking comes back after a reload, can be fixed, and Rank Again keeps it as a past one`, async () => {
    const { page, context, errors, truth, listId, songs } = await sortWithSlip(viewport);
    assert.equal(await page.locator('#resultsSaveNote').textContent(), SAVED_NOTE);
    const shown = await ranking(page);
    const rows = await historyRows(page);
    await openHistory(page);
    await page.click('#copyButton');
    await page.click('#copyHistoryButton');
    const copied = await page.evaluate(() => window.__copied.slice(-2));
    const answers = (await record(page, listId)).log.length;

    const reload = async () => {
      await page.reload();
      await page.waitForSelector('#resumeBox:not([hidden])');
    };
    await reload();
    assert.equal(await page.locator('#listSelector').inputValue(), listId);
    assert.equal(await page.locator('#startButton').isHidden(), true);
    assert.equal(await page.locator('#resumeTitle').textContent(), 'Ranking finished');
    const detail = await page.locator('#resumeDetail').textContent();
    assert.match(detail, new RegExp(`: ${answers} answers, finished .+\\. Top 3: `));
    assert.ok(detail.endsWith(`Top 3: ${shown.slice(0, 3).join(', ')}.`), detail);
    assert.equal(await page.locator('#resumeButton').textContent(), 'See Ranking');
    assert.equal(await page.locator('#startOverButton').textContent(), 'Rank Again');
    assert.equal(await sideScroll(page), 0);

    await page.click('#resumeButton');
    assert.equal(await resultsShown(page), true);
    assert.equal(await page.locator('#sortingInterface').isHidden(), true);
    assert.deepEqual(await ranking(page), shown);
    assert.deepEqual(await historyRows(page), rows);
    assert.equal(await page.locator('#resultsSaveNote').textContent(), SAVED_NOTE);
    await openHistory(page);
    await page.click('#copyButton');
    await page.click('#copyHistoryButton');
    assert.deepEqual(await page.evaluate(() => window.__copied.slice(-2)), copied);
    assert.equal(await sideScroll(page), 0);

    // Fix a mistake from the restored ranking: pick the pair again
    const [low, high] = [truth[3], truth[5]];
    await page.click(`.rank-song[data-song="${low}"]`);
    await page.click(`.rank-song[data-song="${high}"]`);
    await page.waitForFunction(() => /^Picking /.test(document.querySelector('.why .pick-cost')?.textContent ?? ''));
    const before = await record(page, listId);
    // With every answer marked wrong the redo is sure to have questions, so
    // the note and the stored ranking can be read part-way
    for (const tick of await page.locator('#decisionHistoryBody .wrong-tick').all()) await tick.check();
    await page.click(`.why-pick[data-song="${low}"]`);
    assert.equal(await resultsShown(page), false);
    assert.equal(await page.locator('#saveNote').textContent(), 'Fixes are saved when you finish.');
    await answer(page, truth, 1);
    assert.deepEqual(await record(page, listId), before);
    await answer(page, truth);
    const fixed = await ranking(page);
    assert.ok(fixed.indexOf(low) < fixed.indexOf(high));
    const fixedRows = await historyRows(page);
    assert.ok(fixedRows.some(([classes]) => classes.includes('dropped')));
    assert.ok(fixedRows.some(([classes]) => classes.includes('new')));

    await reload();
    await page.click('#resumeButton');
    assert.deepEqual(await ranking(page), fixed);
    assert.deepEqual(await historyRows(page), fixedRows);
    assert.equal(await page.locator('#resultList .move').count(), 0);
    assert.equal(await page.locator('#fixNote').isHidden(), true);

    // Rank Another List shows the box again; Rank Again moves the ranking
    await page.click('#restartButton');
    assert.equal(await page.locator('#resumeTitle').textContent(), 'Ranking finished');
    await page.click('#startOverButton');
    assert.equal(await record(page, listId), null);
    await answer(page, songs, 1);
    await page.waitForFunction(id => JSON.parse(localStorage.getItem(`savedSort:${id}`))?.decisions?.length === 1, listId);
    await reload();
    assert.equal(await page.locator('#resumeTitle').textContent(), 'Sort in progress');
    assert.equal(await page.locator('#resumeButton').textContent(), 'Resume');
    assert.equal(await page.locator('.past-ranking').count(), 1);
    await page.click('.past-ranking');
    assert.deepEqual(await ranking(page), fixed);
    assert.deepEqual(await historyRows(page), fixedRows);
    assert.deepEqual(errors, []);
    await context.close();
  });
}

test('storage full at finish: the results say the ranking is not saved, and nothing shows it as finished', async () => {
  const { page, context, errors, songs, listId } = await open(PHONE);
  await page.click('#startButton');
  await answer(page, songs, 5);
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (String(key).startsWith('savedSort:') && JSON.parse(value).finished) throw new DOMException('full', 'QuotaExceededError');
      return setItem.call(this, key, value);
    };
  });
  await answer(page, songs);
  assert.deepEqual(await ranking(page), songs);
  assert.equal(await page.locator('#resultsSaveNote').textContent(), LOST_NOTE);
  assert.equal((await record(page, listId)).finished, undefined);
  // A redo then cannot promise to save either
  await openHistory(page);
  for (const tick of await page.locator('#decisionHistoryBody .wrong-tick').all()) await tick.check();
  await page.click('#redoButton');
  assert.equal(await resultsShown(page), false);
  assert.equal(await page.locator('#saveNote').textContent(), "Fixes aren't saved. Finish before closing the tab.");
  await answer(page, songs);
  await page.click('#restartButton');
  assert.equal(await page.locator('#resumeTitle').textContent(), 'Sort in progress');
  assert.deepEqual(errors, []);
  await context.close();
});

test('two tabs: a sort part-way does not write over a finished ranking, and finishing does', async () => {
  const { page: first, context, errors, songs, listId } = await open(DESKTOP);
  const second = await context.newPage();
  second.on('pageerror', e => errors.push(e.message));
  await second.goto(`${url}?list=${listId}`);
  await second.waitForSelector('#listSelector option', { state: 'attached' });

  await second.click('#startButton');
  await answer(second, songs, 2);
  const third = await context.newPage();
  await third.goto(`${url}?list=${listId}`);
  await third.waitForSelector('#resumeBox:not([hidden])');
  assert.equal(await third.locator('#resumeTitle').textContent(), 'Sort in progress');
  // The first tab's screen follows the second tab's save: start over there
  await first.waitForSelector('#resumeBox:not([hidden])');
  await first.click('#startOverButton');
  await answer(first, songs);
  const finished = await record(first, listId);
  assert.equal(finished.finished, true);
  // A list screen open since before then shows the ranking, not Start Over
  await third.waitForFunction(() => document.getElementById('resumeTitle').textContent === 'Ranking finished');
  assert.equal(await third.locator('#startOverButton').textContent(), 'Rank Again');
  const AHEAD = "Another tab saved this list too. Answers here aren't saved.";
  await second.waitForFunction(text => document.getElementById('saveNote').textContent === text, AHEAD);
  await answer(second, songs, 2);
  await second.waitForTimeout(50);
  assert.equal(await second.locator('#saveNote').textContent(), AHEAD);
  assert.equal(await second.locator('#leaveButton').isHidden(), true);
  assert.deepEqual(await record(first, listId), finished);

  const reversed = [...songs].reverse();
  await answer(second, reversed);
  const replaced = await record(first, listId);
  assert.equal(replaced.finished, true);
  assert.notEqual(replaced.runId, finished.runId);
  assert.deepEqual(replaced.ranking, await ranking(second));
  assert.equal(await second.locator('#resultsSaveNote').textContent(), SAVED_NOTE);
  // The first tab's ranking is kept as a past one, and its screen follows
  await first.waitForSelector('#deletePast:not([hidden])');
  await first.waitForFunction(text => document.getElementById('resultsSaveNote').textContent === text, SAVED_NOTE);
  assert.deepEqual(await first.locator('#compareSelect option').count(), 2);
  // Deleted elsewhere, it is no longer stored, and the screen says so
  await second.evaluate(([id, run]) => localStorage.removeItem(`pastRanking:${id}:${run}`), [listId, finished.runId]);
  await first.waitForFunction(() => document.getElementById('resultsSaveNote').textContent
    === 'Another tab cleared or replaced this ranking. Refreshing loses it.');
  assert.deepEqual(errors, []);
  await context.close();
});

for (const [name, viewport, listView] of [['phone, list view', PHONE, true], ['desktop, focus mode', DESKTOP, false]]) {
  test(`${name}: Undo takes back answers one at a time, also after a reload`, async () => {
    const { page, context, errors, songs, listId } = await open(viewport, { listView });
    // The save can land before the next frame draws the question
    const drawn = (n, asList = listView) => page.waitForFunction(text => document.getElementById('comparison').textContent.startsWith(text),
      asList ? `${n} of ` : `Comparison #${n + 1} of `);
    const saved = n => page.waitForFunction(([id, n]) =>
      (JSON.parse(localStorage.getItem(`savedSort:${id}`))?.decisions.length ?? 0) === n, [listId, n]);
    const firstPair = () => page.evaluate(() => {
      const row = document.querySelector('#pairList .pair-row');
      return (row ? [...row.querySelectorAll('.pair-button')] : ['btnA', 'btnB'].map(id => document.getElementById(id)))
        .map(b => b.textContent).sort();
    });
    await page.click('#startButton');
    await page.waitForFunction(() => document.getElementById('comparison').textContent !== '');
    assert.equal(await page.locator('#undoButton').isDisabled(), true);
    await answer(page, songs, 5);
    await saved(5);
    const last = (await record(page, listId)).decisions;
    await page.click('#undoButton');
    await saved(4);
    assert.deepEqual((await record(page, listId)).decisions, last.slice(0, 4));
    await drawn(4);
    assert.deepEqual(await firstPair(), [...last[4]].sort(), 'the undone question does not come back first');

    await page.reload();
    await page.click('#resumeButton');
    await page.click('#undoButton');
    await saved(3);
    assert.deepEqual((await record(page, listId)).decisions, last.slice(0, 3));
    for (const n of [2, 1, 0]) {
      await page.click('#undoButton');
      await saved(n);
    }
    assert.equal(await record(page, listId), null);
    // A reload keeps the focus mode switch in Firefox and turns it off in others
    await drawn(0, !await page.locator('#sortFocusModeToggle').isChecked());
    await page.waitForFunction(() => document.getElementById('undoButton').disabled);
    assert.equal(await sideScroll(page), 0);
    // Answered the other way round now: nothing of the first answers is left
    const other = [...songs].reverse();
    await answer(page, other);
    assert.deepEqual(await ranking(page), other);
    assert.deepEqual(errors, []);
    await context.close();
  });

  test(`${name}: past rankings are listed, compared and deleted`, async () => {
    const { page, context, errors, songs, listId } = await open(viewport, { listView });
    page.on('dialog', d => d.accept());
    await page.click('#startButton');
    await answer(page, songs);
    assert.equal(await page.locator('#compareRow').isHidden(), true);
    await page.click('#restartButton');
    await page.click('#startOverButton');
    // The big buttons show the last sort's songs until the first question is drawn
    await page.waitForFunction(() => /^(0 of|Comparison #1 )/.test(document.getElementById('comparison').textContent));
    const second = [songs[1], songs[0], ...songs.slice(2)];
    await answer(page, second);
    // Compared with the first ranking, on the results of the second
    const options = page.locator('#compareSelect option');
    assert.equal(await options.count(), 2);
    await page.selectOption('#compareSelect', { index: 1 });
    const tags = () => page.locator('#resultList .compared').allTextContents();
    assert.deepEqual(await tags(), ['▲ was 2', '▼ was 1', ...songs.slice(2).map(() => 'same')]);
    assert.equal(await sideScroll(page), 0);
    await page.selectOption('#compareSelect', '');
    assert.deepEqual(await tags(), []);

    await page.click('#restartButton');
    assert.equal(await page.locator('.past-ranking').count(), 1);
    assert.ok((await page.locator('.past-ranking').textContent()).endsWith(`Top 3: ${songs.slice(0, 3).join(', ')}`));
    assert.equal(await sideScroll(page), 0);
    await page.click('.past-ranking');
    assert.deepEqual(await ranking(page), songs);
    assert.match(await page.locator('#pastDate').textContent(), /^Finished /);
    await page.selectOption('#compareSelect', { index: 1 });
    assert.deepEqual((await tags()).slice(0, 2), ['▼ later 2', '▲ later 1']);

    // Fixing a past ranking changes it alone
    const current = await record(page, listId);
    await openHistory(page);
    for (const tick of await page.locator('#decisionHistoryBody .wrong-tick').all()) await tick.check();
    await page.click('#redoButton');
    const reversed = [...songs].reverse();
    await page.waitForFunction(() => /^Redo: (0|question 1)/.test(document.getElementById('comparison').textContent));
    await answer(page, reversed);
    assert.deepEqual(await ranking(page), reversed);
    assert.deepEqual(await record(page, listId), current);
    await page.click('#restartButton');
    assert.equal(await page.locator('.past-ranking').count(), 1);
    await page.click('.past-ranking');
    assert.deepEqual(await ranking(page), reversed);
    await page.click('#deletePast');
    assert.equal(await page.locator('#selectionInterface').isVisible(), true);
    assert.equal(await page.locator('#pastBox').isHidden(), true);
    assert.deepEqual(await record(page, listId), current);
    assert.deepEqual(errors, []);
    await context.close();
  });
}

test('Undo keeps the view picked mid-sort, list or focus mode', async () => {
  for (const listView of [true, false]) {
    const { page, context, errors, songs } = await open(DESKTOP, { listView });
    await page.click('#startButton');
    await answer(page, songs, 2);
    await page.locator('#sortFocusModeToggle').evaluate(el => el.click());
    await page.click('#undoButton');
    const text = listView ? /^Comparison #2 / : /^1 of /;
    await page.waitForFunction(t => new RegExp(t).test(document.getElementById('comparison').textContent), text.source);
    const rows = await page.locator('.pair-row').count();
    assert.ok(listView ? rows === 0 : rows > 1, `${rows} rows`);
    assert.deepEqual(errors, []);
    await context.close();
  }
});

test('a past ranking keeps to its own songs when an import names one added since', async () => {
  const { page, context, errors, songs, listId } = await open(DESKTOP);
  // As if the last song had been added to the list after the ranking
  await page.evaluate(([id, order]) => {
    const log = order.slice(1).map((s, i) => ({ comparison: i + 1, chosen: order[i], rejected: s, elapsedTime: null, type: 'decision' }));
    localStorage.setItem(`pastRanking:${id}:old`, JSON.stringify({ v: 1, finished: true, savedAt: 1, order, mergeInsertion: true, ranking: order, log, runId: 'old' }));
  }, [listId, songs.slice(0, -1)]);
  await page.reload();
  await page.selectOption('#listSelector', listId);
  await page.click('.past-ranking');
  await openHistory(page);
  await page.locator('.wrong-tick').first().check();
  await page.locator('.wrong-tick').nth(1).check();
  await page.click('#redoButton');
  await page.click('#importDecisionsButton');
  await page.fill('#importTextarea', `1. ${songs.at(-1)} > ${songs[0]}`);
  await page.click('#confirmImport');
  await page.keyboard.press('Escape');
  await answer(page, songs);
  await page.click('#restartButton');
  assert.equal(await page.locator('.past-ranking').count(), 1);
  await page.click('.past-ranking');
  assert.equal((await ranking(page)).length, songs.length - 1);
  assert.deepEqual(errors, []);
  await context.close();
});

test('two tabs: a results screen leaves the other tab\'s saves alone and keeps its focus', async () => {
  const { page: first, context, errors, songs, listId } = await sortWithSlip(DESKTOP);
  const second = await context.newPage();
  await second.goto(`${url}?list=${listId}`);
  await second.waitForSelector('#resumeBox:not([hidden])');
  const focused = songs[2];
  await first.focus(`.rank-song[data-song="${focused}"]`);
  // A save for songs the first tab does not know
  const other = JSON.stringify({ v: 1, savedAt: 5, order: ['x', 'y'], mergeInsertion: true, imports: [], decisions: [['x', 'y']], percent: 5, runId: 'z' });
  await second.evaluate(([id, raw]) => localStorage.setItem(`savedSort:${id}`, raw), [listId, other]);
  await first.waitForFunction(() => /^Another tab/.test(document.getElementById('resultsSaveNote').textContent));
  assert.equal(await second.evaluate(id => localStorage.getItem(`savedSort:${id}`), listId), other);
  assert.equal(await first.evaluate(() => document.activeElement.dataset.song), focused);
  assert.deepEqual(errors, []);
  await context.close();
});

test('two tabs: Rank Again during the other tab\'s redo, and no room for its finished ranking', async () => {
  const { page: first, context, errors, songs, listId, truth } = await sortWithSlip(DESKTOP);
  await openHistory(first);
  for (const tick of await first.locator('#decisionHistoryBody .wrong-tick').all()) await tick.check();
  const second = await context.newPage();
  await second.goto(`${url}?list=${listId}`);
  await first.click('#redoButton');
  await second.click('#startOverButton');
  await answer(second, songs, 1);
  await second.waitForFunction(id => localStorage.getItem(`savedSort:${id}`), listId);
  await answer(first, truth);
  const pastCount = () => first.evaluate(id => Object.keys(localStorage).filter(k => k.startsWith(`pastRanking:${id}:`)).length, listId);
  assert.equal(await pastCount(), 1);
  assert.equal(await first.locator('#pastDate').isVisible(), true);
  assert.equal((await record(first, listId)).decisions.length, 1, 'the other tab\'s sort was replaced');

  // The second tab finishes; the first ranks the list too, with no room to set that aside
  await first.click('#restartButton');
  await first.click('#startOverButton');
  await answer(first, songs, 1);
  await answer(second, songs);
  const kept = await record(first, listId);
  assert.equal(kept.finished, true);
  await first.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (String(key).startsWith('pastRanking:')) throw new DOMException('full', 'QuotaExceededError');
      return setItem.call(this, key, value);
    };
  });
  await answer(first, songs);
  assert.deepEqual(await record(first, listId), kept);
  assert.equal(await first.locator('#resultsSaveNote').textContent(), LOST_NOTE);
  // Rank Again also stops there, with the ranking kept
  await first.click('#restartButton');
  assert.equal(await first.evaluate(() => document.activeElement.id), 'resumeButton');
  await first.click('#startOverButton');
  assert.equal(await first.locator('#selectionInterface').isVisible(), true);
  assert.deepEqual(await record(first, listId), kept);
  assert.deepEqual(errors, []);
  await context.close();
});

test('Undo during a redo takes back only the redo\'s own answers', async () => {
  const { page, context, errors, truth } = await sortWithSlip(PHONE);
  await openHistory(page);
  for (const tick of await page.locator('#decisionHistoryBody .wrong-tick').all()) await tick.check();
  await page.click('#redoButton');
  await page.waitForFunction(() => document.getElementById('comparison').textContent === 'Redo: 0 answered');
  assert.equal(await page.locator('#undoButton').isDisabled(), true);
  // Two wrong answers, taken back
  await answer(page, [...truth].reverse(), 2);
  for (const left of [1, 0]) {
    await page.click('#undoButton');
    await page.waitForFunction(n => document.getElementById('comparison').textContent === `Redo: ${n} answered`, left);
  }
  assert.equal(await page.locator('#undoButton').isDisabled(), true);
  await answer(page, truth);
  assert.deepEqual(await ranking(page), truth);
  assert.deepEqual(errors, []);
  await context.close();
});

test('a long Preference History starts closed and shows 50 answers a page, keeping ticks', async () => {
  const { page, context, errors, listId } = await open(PHONE);
  // A stored ranking of the list, with its history repeated to 120 answers
  await page.evaluate(id => import('./SongListFactory.js').then(({ songListRepo }) => {
    const order = songListRepo.getList(id).songs;
    const log = Array.from({ length: 120 }, (_, i) => ({
      comparison: i + 1, chosen: order[i % (order.length - 1)], rejected: order[i % (order.length - 1) + 1], elapsedTime: null, type: 'decision'
    }));
    localStorage.setItem(`savedSort:${id}`, JSON.stringify({ v: 1, finished: true, savedAt: Date.now(), order, mergeInsertion: true, ranking: order, log, runId: 'r' }));
  }), listId);
  await page.reload();
  await page.click('#resumeButton');
  assert.equal(await page.locator('.decision-table').isVisible(), false);
  assert.equal(await page.locator('#historyCount').textContent(), '120 answers');
  await openHistory(page);
  const numbers = () => page.locator('#decisionHistoryBody td.number').allTextContents().then(n => [n.length, n[0], n.at(-1)]);
  assert.deepEqual(await numbers(), [50, '1', '50']);
  assert.equal(await page.locator('#historyPrevious').isDisabled(), true);
  await page.locator('.wrong-tick').nth(2).check();
  await page.click('#historyNext');
  await page.click('#historyNext');
  assert.deepEqual(await numbers(), [20, '101', '120']);
  assert.equal(await page.locator('#historyRange').textContent(), '101 to 120 of 120');
  assert.equal(await page.locator('#historyNext').isDisabled(), true);
  await page.locator('.wrong-tick').nth(0).check();
  assert.equal(await page.locator('#redoCount').textContent(), '2 answers marked wrong');
  await page.click('#historyPrevious');
  await page.click('#historyPrevious');
  assert.equal(await page.locator('.wrong-tick').nth(2).isChecked(), true);
  assert.equal(await sideScroll(page), 0);
  assert.deepEqual(errors, []);
  await context.close();
});

test('the Back button returns to the list screen, and asks before losing anything', async () => {
  const { page, context, errors, songs, truth, listId } = await sortWithSlip(PHONE);
  const listShown = () => page.waitForSelector('#selectionInterface:not([hidden])');
  const goBack = () => page.evaluate(() => history.back());
  await goBack();
  await listShown();
  assert.equal(await page.locator('#resumeTitle').textContent(), 'Ranking finished');
  // Mid-sort, with the answers saved
  await page.click('#startOverButton');
  await answer(page, songs, 2);
  await goBack();
  await listShown();
  assert.equal(await page.locator('#resumeTitle').textContent(), 'Sort in progress');
  assert.equal((await record(page, listId)).decisions.length, 2);
  // Forward stays on the list screen
  await page.evaluate(() => history.forward());
  await page.waitForTimeout(200);
  assert.equal(await page.locator('#selectionInterface').isVisible(), true);
  // Finish Later takes its entry off again, also with a new start right after
  await page.click('#resumeButton');
  await page.evaluate(() => {
    document.getElementById('leaveButton').click();
    document.getElementById('resumeButton').click();
  });
  await page.waitForFunction(() => history.state?.away === true);
  await page.waitForTimeout(200);
  assert.equal(await page.locator('#sortingInterface').isVisible(), true);
  await goBack();
  await listShown();

  // A redo is not saved part-way: Back asks, and staying keeps it
  await page.click('.past-ranking');
  await openHistory(page);
  for (const tick of await page.locator('#decisionHistoryBody .wrong-tick').all()) await tick.check();
  await page.click('#redoButton');
  await answer(page, truth, 2);
  const asked = [];
  let accept = false;
  page.on('dialog', d => { asked.push(d.message()); return accept ? d.accept() : d.dismiss(); });
  await goBack();
  await page.waitForFunction(() => history.state?.away === true);
  assert.equal(await page.locator('#sortingInterface').isVisible(), true);
  assert.match(await page.locator('#comparison').textContent(), /^Redo: 2 answered/);
  accept = true;
  await goBack();
  await listShown();
  assert.deepEqual(asked, ['Leave and lose these fixes?', 'Leave and lose these fixes?']);
  assert.equal(await page.locator('.past-ranking').count(), 1);
  assert.deepEqual(errors, []);
  await context.close();
});

// The tab icon keeps the list's colours after "Rank Another List" (C24)
test('the tab icon keeps the list colours after Rank Another List', async () => {
  const { page, context, errors, songs } = await open(DESKTOP);
  const icon = () => page.locator("link[rel~='icon']").getAttribute('href');
  const themed = await icon();
  assert.match(themed, /^data:image\/png/);
  await page.click('#startButton');
  await answer(page, songs);
  await page.click('#restartButton');
  assert.equal(await icon(), themed);
  assert.deepEqual(errors, []);
  await context.close();
});

// Reduced motion: the canvas backdrop holds still (C19)
test('with reduced motion asked for, the backdrop canvas does not move', async () => {
  const { page, context, errors } = await open(DESKTOP);
  const picture = () => page.locator('.backdrop canvas').evaluate(c => c.toDataURL());
  // Past the fade to the chosen list's colours
  const moved = async () => {
    await page.waitForTimeout(1000);
    const first = await picture();
    await page.waitForTimeout(1500);
    // A resize draws a frame at the time it is now, even with no frames due
    await page.evaluate(() => window.dispatchEvent(new Event('resize')));
    return await picture() !== first;
  };
  assert.equal(await moved(), true, 'the backdrop does not move at all, so stillness shows nothing');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await moved(), false, 'the backdrop moves');
  assert.deepEqual(errors, []);
  await context.close();
});

// A device that cannot keep up: the drift stops, and the next visit starts still
test('when frames keep coming late the backdrop stops moving, and stays stopped after a reload', async () => {
  const { page, context, errors } = await open(DESKTOP);
  const picture = () => page.locator('.backdrop canvas').evaluate(c => c.toDataURL());
  const moved = async () => {
    await page.waitForTimeout(1000);
    const first = await picture();
    await page.waitForTimeout(1500);
    await page.evaluate(() => window.dispatchEvent(new Event('resize')));
    return await picture() !== first;
  };
  assert.equal(await moved(), true, 'the backdrop does not move to begin with');
  // Every frame now arrives 60 ms late, as on a device that is struggling
  await page.evaluate(() => {
    const frame = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = fn => setTimeout(() => frame(fn), 60);
  });
  await page.waitForFunction(() => localStorage.getItem('backdropStill'), null, { timeout: 30000 });
  assert.equal(await moved(), false, 'the backdrop moves on a slow device');
  await page.reload();
  await page.locator('.backdrop canvas').waitFor();
  assert.equal(await moved(), false, 'the backdrop moves again after a reload');
  // A day later the page tries again
  await page.evaluate(() => localStorage.setItem('backdropStill', String(Date.now() - 25 * 60 * 60 * 1000)));
  await page.reload();
  await page.locator('.backdrop canvas').waitFor();
  assert.equal(await moved(), true, 'an old result still holds the backdrop');
  assert.deepEqual(errors, []);
  await context.close();
});

// Your own list: paste, sort, come back, share by link, edit, delete
for (const viewport of [PHONE, DESKTOP]) {
  test(`your own list at ${viewport.width}px: paste, sort, keep, share, edit, delete`, async () => {
    const { page, context, errors } = await open(viewport);
    const songs = ['Pool', '<img src=x onerror=alert(1)>', '__proto__', 'constructor', 'Sea Lions', 'Honey'];
    await page.selectOption('#artistSelector', 'Your Own List');
    await page.click('#startButton');
    assert.equal(await page.locator('#ownError').textContent(), 'Add at least 2 songs, one per line.');
    await page.fill('#ownName', 'Summer');
    await page.fill('#ownSongs', `1. ${songs.join('\n')}\npool`);
    assert.match(await page.locator('#ownCount').textContent(), /^6 songs\. 1 repeat left out \("pool"\)/);
    assert.equal(await sideScroll(page), 0);
    await page.click('#startButton');
    assert.equal(await page.locator('#sortingInterface .list-name').textContent(), 'Summer');
    assert.equal(await page.locator('#appTitle').textContent(), 'Yet Another Song Sorter');
    await answer(page, songs);
    assert.deepEqual(await ranking(page), songs);

    // Still there after a reload, with its ranking
    await page.reload();
    await page.waitForFunction(() => window.appStarted);
    assert.equal(await page.inputValue('#artistSelector'), 'Your Own List');
    assert.equal(await page.locator('#resumeTitle').textContent(), 'Ranking finished');
    assert.equal(await page.locator('#songCount').textContent(), '6 songs');
    assert.equal(await sideScroll(page), 0);

    await page.click('#ownCopy');
    const link = await page.evaluate(() => window.__copied.at(-1));
    const friend = await browser.newContext({ viewport });
    const other = await friend.newPage();
    other.on('pageerror', e => errors.push(e.message));
    await other.goto(link);
    await other.waitForFunction(() => window.appStarted);
    assert.equal(await other.locator('#listSelector option:checked').textContent(), 'Summer');
    assert.equal(await other.locator('#songCount').textContent(), '6 songs');
    assert.equal(new URL(other.url()).hash, '');
    // The same link again, in the open tab, picks the list already there
    await other.evaluate(hash => { location.hash = hash; }, new URL(link).hash);
    await other.waitForFunction(() => location.hash === '');
    assert.equal(await other.locator('#listSelector option').count(), 2);
    await friend.close();

    // A new name keeps the ranking; new songs clear it
    await page.click('#ownEdit');
    assert.equal(await page.isVisible('#startButton'), false);
    await page.fill('#ownName', 'Winter');
    await page.click('#ownSave');
    assert.equal(await page.locator('#listSelector option:checked').textContent(), 'Winter');
    assert.equal(await page.isVisible('#resumeBox'), true);
    await page.click('#ownEdit');
    await page.fill('#ownSongs', 'Pool\nHoney');
    assert.match(await page.locator('#ownCount').textContent(), /clears this list's ranking/);
    await page.click('#ownCancel');
    assert.equal(await page.locator('#songCount').textContent(), '6 songs');
    await page.click('#ownEdit');
    await page.fill('#ownSongs', 'Pool\nHoney');
    await page.click('#ownSave');
    assert.equal(await page.isVisible('#resumeBox'), false);
    assert.equal(await page.isVisible('#startButton'), true);

    // Delete asks first
    page.once('dialog', d => d.dismiss());
    await page.click('#ownDelete');
    assert.equal(await page.locator('#listSelector option').count(), 2);
    page.once('dialog', d => d.accept());
    await page.click('#ownDelete');
    assert.equal(await page.locator('#listSelector option').count(), 1);
    assert.equal(await page.isVisible('#ownForm'), true);
    // Back to a real artist: the form goes
    await page.selectOption('#artistSelector', { index: 0 });
    assert.equal(await page.isVisible('#ownForm'), false);
    assert.equal(await page.isVisible('#ownActions'), false);
    assert.deepEqual(errors, []);
    await context.close();
  });
}

async function newOwnList(page, songs) {
  await page.selectOption('#artistSelector', 'Your Own List');
  await page.selectOption('#listSelector', 'own:new');
  await page.fill('#ownSongs', songs.join('\n'));
}

test('a list changed or deleted in another tab stops the sort saving, once', async () => {
  const { page, context, errors } = await open(DESKTOP);
  const songs = ['7 - Eleven', 'Pool', 'Honey', 'Lizard', 'Proof', 'Dare'];
  await newOwnList(page, songs.map((s, i) => `${i + 1}. ${s}`));
  await page.click('#startButton');
  await answer(page, songs, 1);

  const other = await context.newPage();
  other.on('pageerror', e => errors.push(e.message));
  await other.goto(url);
  await other.waitForFunction(() => window.appStarted);
  // A rename keeps every title as it was, and the sort
  await other.click('#ownEdit');
  await other.fill('#ownName', 'Renamed');
  await other.click('#ownSave');
  assert.equal(await other.isVisible('#resumeBox'), true);
  assert.equal(await other.locator('#songCount').textContent(), '6 songs');
  // New songs: the sorting tab says so and does not write its save back
  await other.evaluate(() => { window.__events = 0; addEventListener('storage', () => window.__events++); });
  await other.click('#ownEdit');
  await other.fill('#ownSongs', 'Pool\nHoney');
  await other.click('#ownSave');
  await page.waitForFunction(() => document.getElementById('saveNote').textContent.startsWith('This list was changed'));
  await other.waitForTimeout(500);
  assert.ok(await other.evaluate(() => window.__events) < 3, 'the two tabs keep answering each other');
  assert.equal(await page.isVisible('#leaveButton'), false);

  // Deleted elsewhere while sorting: the results screen does not offer it again
  other.once('dialog', d => d.accept());
  await other.click('#ownDelete');
  await answer(page, songs);
  await page.click('#restartButton');
  assert.equal(await page.locator('#listSelector option').count(), 1);
  assert.equal(await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('savedSort:own')).length), 0);
  assert.deepEqual(errors, []);
  await context.close();
});

test('a damaged list link says so and leaves an edit alone', async () => {
  const { page, context, errors } = await open(PHONE);
  // A fresh load of the link, not a change of "#" on the open page
  await page.goto('about:blank');
  await page.goto(`${url}#list=zzz`);
  await page.waitForFunction(() => document.getElementById('copyStatus').textContent === 'That list link is damaged.');
  await newOwnList(page, ['a', 'b']);
  await page.fill('#ownName', 'M');
  await page.click('#startButton');
  await page.click('#leaveButton').catch(() => {});
  await page.reload();
  await page.waitForFunction(() => window.appStarted);
  await page.selectOption('#artistSelector', 'Your Own List');
  await page.click('#ownEdit');
  await page.evaluate(() => { location.hash = 'list=zzz'; });
  await page.waitForFunction(() => location.hash === '');
  assert.equal(await page.inputValue('#ownSongs'), 'a\nb');
  assert.equal(await page.isVisible('#ownSave'), true);
  assert.deepEqual(errors, []);
  await context.close();
});

// The music services are stood in for: no test reaches the internet
test('songs from an Apple Music or Deezer link fill the form', async () => {
  const { page, context, errors } = await open(PHONE);
  await page.route('https://itunes.apple.com/**', route => route.fulfill({
    headers: { 'access-control-allow-origin': '*' },
    json: { results: [{ wrapperType: 'collection', collectionName: 'Honey' },
      ...['Kill Her Freak Out', 'Honey'].map((trackName, i) => ({ wrapperType: 'track', kind: 'song', discNumber: 1, trackNumber: i + 1, trackName }))] }
  }));
  await page.route('https://api.deezer.com/**', route => {
    const address = new URL(route.request().url());
    const data = address.pathname.endsWith('/tracks') ? { data: [{ title: 'One' }, { title: 'Two' }] } : { title: 'Mix' };
    return route.fulfill({ contentType: 'text/javascript', body: `${address.searchParams.get('callback')}(${JSON.stringify(data)})` });
  });
  await page.selectOption('#artistSelector', 'Your Own List');
  await page.fill('#ownLink', 'https://music.apple.com/us/album/honey/1696656568');
  await page.click('#ownGet');
  await page.waitForFunction(() => document.getElementById('ownSongs').value === 'Kill Her Freak Out\nHoney');
  assert.equal(await page.inputValue('#ownName'), 'Honey');
  await page.fill('#ownLink', 'deezer.com/playlist/5');
  await page.press('#ownLink', 'Enter');
  await page.waitForFunction(() => document.getElementById('ownSongs').value === 'One\nTwo');
  // Spotify: through the relay once one is set, else the page says it is not
  const { SPOTIFY_RELAY } = await import('../../LinkImport.js');
  if (SPOTIFY_RELAY) {
    await page.route(`${SPOTIFY_RELAY}**`, route => route.fulfill({
      headers: { 'access-control-allow-origin': '*' }, json: { name: 'S', songs: ['Three', 'Four'] }
    }));
  }
  await page.fill('#ownLink', 'https://open.spotify.com/album/37mwvUCrctINwVYeayXa7h');
  await page.click('#ownGet');
  await page.waitForFunction(set => set ? document.getElementById('ownSongs').value === 'Three\nFour'
    : document.getElementById('ownError').textContent.includes('set up'), Boolean(SPOTIFY_RELAY));
  assert.deepEqual(errors, []);
  await context.close();
});

for (const [name, viewport] of [['phone', PHONE], ['desktop', DESKTOP]]) {
  test(`${name}: a saved backup brings a ranking and your own list back after the browser is cleared`, async () => {
    const { page, context, errors, songs, listId } = await open(viewport);
    await page.click('#startButton');
    await answer(page, songs);
    await page.click('#restartButton');
    await page.selectOption('#artistSelector', 'Your Own List');
    await page.fill('#ownName', 'Mine');
    await page.fill('#ownSongs', 'One\nTwo\nThree');
    await page.click('#startButton');
    await page.waitForSelector('#sortingInterface:not([hidden])');
    await page.click('#leaveButton');
    assert.equal(await sideScroll(page), 0);

    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#saveBackup')]);
    assert.match(download.suggestedFilename(), /^song-sorter-backup-\d{4}-\d\d-\d\d\.json$/);
    const saved = await readFile(await download.path());

    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.waitForSelector('#listSelector option', { state: 'attached' });
    // Restored from the empty paste form, with something typed in it
    await page.selectOption('#artistSelector', 'Your Own List');
    await page.fill('#ownName', 'Half typed');
    const choose = async (buffer) => {
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#restoreBackup')]);
      await chooser.setFiles({ name: 'backup.json', mimeType: 'application/json', buffer });
    };

    await choose(Buffer.from('My Honey Ranking'));
    await page.waitForFunction(() => document.getElementById('copyStatus').textContent === "That file isn't a backup.");
    assert.equal(await page.locator('#restoreDialog').isVisible(), false);

    await choose(saved);
    await page.waitForSelector('#restoreDialog[open]');
    assert.deepEqual(await page.locator('#restoreCounts li').allTextContents(),
      ['1 finished ranking', '1 list of your own']);
    assert.equal(await page.locator('#restoreBoth').isHidden(), true);
    assert.equal(await sideScroll(page), 0);
    await page.click('#confirmRestore');
    assert.ok((await page.locator('#listSelector option').allTextContents()).includes('Mine'));
    assert.equal(await page.locator('#ownName').inputValue(), 'Half typed');

    // The list on screen shows its ranking without a reload
    await page.selectOption('#artistSelector', await page.evaluate(async id => {
      const { songListRepo } = await import('./SongListFactory.js');
      return songListRepo.getList(id).artist;
    }, listId));
    await page.selectOption('#listSelector', listId);
    assert.equal(await page.locator('#resumeTitle').textContent(), 'Ranking finished');
    await page.selectOption('#artistSelector', 'Your Own List');
    assert.ok((await page.locator('#listSelector option').allTextContents()).includes('Mine'));
    assert.deepEqual(errors, []);
    await context.close();
  });
}

for (const [name, viewport] of [['phone', PHONE], ['desktop', DESKTOP]]) {
  test(`the timer picks at random, stops after three, and the picks can be ticked (${name})`, async () => {
    const { page, context, errors, songs } = await open(viewport);
    await page.clock.install();
    await page.locator('#timerToggle').evaluate(el => el.click());
    assert.ok(await page.locator('#focusModeToggle').isChecked(), 'the timer turns focus mode on');
    assert.equal(await sideScroll(page), 0, 'selection screen scrolls sideways');
    await page.click('#startButton');
    await page.clock.runFor(200);
    assert.ok(await page.locator('#timerRow').isVisible());
    assert.equal(await sideScroll(page), 0, 'sorting screen scrolls sideways');

    // Paused, and behind the import box, nothing is picked
    await page.click('#timerPause');
    await page.clock.runFor(11000);
    await page.click('#timerPause');
    await page.click('#importDecisionsButton');
    await page.clock.runFor(11000);
    await page.click('#closeModal');
    assert.match(await page.locator('#comparison').textContent(), /^Comparison #1 /);

    for (let i = 0; i < 3; i++) await page.clock.runFor(10500);
    await page.clock.runFor(11000);
    assert.ok(await page.locator('#timerStopped').isVisible());
    assert.ok(await page.locator('#choices').isHidden());
    assert.match(await page.locator('#comparison').textContent(), /^Comparison #4 /);
    await page.click('#timerContinue');
    await page.clock.runFor(200);
    assert.ok(await page.locator('#choices').isVisible());

    // Answer the rest by hand
    for (let i = 0; i < 100 && !await resultsShown(page); i++) {
      await page.click('#btnA');
      await page.clock.runFor(500);
    }
    assert.equal((await ranking(page)).length, songs.length);
    await openHistory(page);
    assert.equal(await page.locator('.random-tag').count(), 3);
    assert.equal(await page.locator('#randomCount').textContent(), '3 picked at random');
    await page.click('#tickRandom');
    assert.equal(await page.locator('#redoCount').textContent(), '3 answers marked wrong');
    assert.equal(await sideScroll(page), 0, 'results screen scrolls sideways');

    // A redo has no timer. Dropping many answers makes sure it asks something
    for (const box of (await page.locator('#decisionHistoryBody tr:not(.marked) .wrong-tick').all()).slice(0, 10)) {
      await box.check();
    }
    await page.click('#redoButton');
    await page.clock.runFor(200);
    assert.equal(await resultsShown(page), false);
    const question = await page.locator('#comparison').textContent();
    await page.clock.runFor(11000);
    assert.equal(await page.locator('#comparison').textContent(), question);
    assert.ok(await page.locator('#timerRow').isHidden());
    assert.ok(await page.locator('#sortTimerToggle').isHidden());
    assert.deepEqual(errors, []);
    await context.close();
  });
}

// scripts/check.mjs adds these up, so no part can drop a test unseen
console.log(`part ${part} has ${inPart} of ${testCount} tests`);
