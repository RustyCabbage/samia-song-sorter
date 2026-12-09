// The page in a real browser (Chromium through Playwright). Run by
// `npm run check` as its own step; `scripts/check.mjs` says how it finds
// Playwright. Everything here goes through the page's own buttons.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
// The repo's own install first, then one on NODE_PATH or beside Node
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };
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
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  server?.close();
});

/** A fresh page on the chosen list, with errors collected and the clipboard captured */
async function open(viewport, { focusMode = true, mergeInsertion = true } = {}) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.addInitScript(() => {
    window.__copied = [];
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: text => { window.__copied.push(text); return Promise.resolve(); } } });
  });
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
  if (!focusMode) await page.locator('#focusModeToggle').evaluate(el => el.click());
  if (!mergeInsertion) await page.locator('#mergeTypeToggle').evaluate(el => el.click());
  const songs = list.songs;
  return { page, context, errors, songs, listId: list.id };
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
  for (const focusMode of [true, false]) {
    for (const mergeInsertion of [true, false]) {
      const label = `${name}, ${focusMode ? 'focus mode' : 'one question'}, ${mergeInsertion ? 'Ford-Johnson' : 'merge sort'}`;
      test(`a full sort by clicks ends in the right ranking (${label})`, async () => {
        const { page, context, errors, songs } = await open(viewport, { focusMode, mergeInsertion });
        // A true order that is neither the list order nor its reverse
        const truth = [...songs].sort((a, b) => a.length - b.length || a.localeCompare(b));
        assert.equal(await sideScroll(page), 0, 'selection screen scrolls sideways');
        await page.click('#startButton');
        await answer(page, truth, 6);
        assert.equal(await sideScroll(page), 0, 'sorting screen scrolls sideways');
        const percent = await page.locator('#progress').textContent();
        assert.match(percent, /^Progress: \d+% sorted$/);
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
  await page.click('#copyHistoryButton');
  await page.click('#copyButton');
  const [history, rankingText] = await page.evaluate(() => window.__copied);
  assert.match(history, /Decision History:\n\n1\. .+ > .+/);
  assert.equal(rankingText.split('\n').slice(2).join('\n'), truth.map((song, i) => `${i + 1}. ${song}`).join('\n'));

  await page.click('#restartButton');
  await page.click('#startButton');
  await page.click('#importDecisionsButton');
  await page.fill('#importTextarea', history);
  await page.click('#confirmImport');
  await page.waitForFunction(() => !document.getElementById('resultsInterface').hidden);
  assert.deepEqual(await ranking(page), truth);
  const lines = history.split('\n').filter(line => /^\d+\. /.test(line)).length;
  assert.equal(await page.locator('#copyStatus').textContent(), `Imported ${lines} decisions.`);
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
  await page.keyboard.press('Tab');
  assert.equal(await focused(), 'pair-button');
  for (let i = 1; i <= 3; i++) {
    await page.keyboard.press('Enter');
    await page.waitForFunction(done => document.getElementById('comparison').textContent.startsWith(`${done} done`), i);
    assert.equal(await focused(), 'pair-button', `focus is lost after keyboard answer ${i}`);
  }

  const reached = new Set();
  for (let i = 0; i < 60; i++) {
    await page.keyboard.press('Tab');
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
    await page.keyboard.press('Tab');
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

test('one-question mode keeps keyboard focus on the button that was pressed', async () => {
  const { page, context, errors } = await open(PHONE, { focusMode: false });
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
  assert.equal(await page.locator('#startButton').isHidden(), true, 'Start Ranking shows beside the resume box');
  await page.click('#resumeButton');
  await page.waitForFunction(() => /^[1-9]\d* done/.test(document.getElementById('comparison').textContent));
  await answer(page, truth);
  assert.deepEqual(await ranking(page), truth);
  await page.click('#restartButton');
  assert.equal(await page.locator('#resumeBox').isHidden(), true, 'a finished sort is still offered for resume');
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
test('one-question mode: two clicks in the same frame answer one question', async () => {
  const { page, context, errors } = await open(PHONE, { focusMode: false });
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
  assert.match(await note(), /^Each answer is saved/);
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
  await page.waitForFunction(() => document.getElementById('saveNote').textContent.startsWith("This browser isn't letting the page save"));
  assert.equal(await page.locator('#leaveButton').isHidden(), true);

  await page.evaluate(() => { window.__storageFull = false; });
  await answer(page, truth, 1);
  await page.waitForFunction(() => document.getElementById('saveNote').textContent.startsWith('Each answer is saved'));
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
    assert.match(await page.locator('#fixNote').textContent(), /^Fixed: \d+ answers? dropped/);
    assert.ok(await page.locator('#decisionHistoryBody tr.dropped').count() >= 1);
    assert.ok(await page.locator('#decisionHistoryBody tr.new').count() >= 1);
    // Dropped answers are left out of the copied history
    const droppedPairs = await page.locator('#decisionHistoryBody tr.dropped').evaluateAll(trs =>
      trs.map(tr => `${tr.children[1].textContent} > ${tr.children[2].textContent}`));
    await page.click('#copyHistoryButton');
    const copied = await page.evaluate(() => window.__copied.at(-1));
    for (const pair of droppedPairs) assert.ok(!copied.includes(pair), `copied a dropped answer: ${pair}`);
    // Copy ranking gives song names only, without the move arrows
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
  for (const [, i] of wrong) await page.locator('#decisionHistoryBody tr').nth(i).locator('.wrong-tick').check();
  await page.waitForSelector('#redoBar:not([hidden])');
  assert.match(await page.locator('#redoCount').textContent(), new RegExp(`^${wrong.length} answers? marked wrong`));
  await page.waitForFunction(() => /^(Redo asks|Your other)/.test(document.getElementById('redoCost').textContent));
  await page.click('#redoButton');
  await answer(page, truth);
  assert.deepEqual(await ranking(page), truth);
  assert.equal(await page.locator('#decisionHistoryBody tr.dropped').count(), wrong.length);
  assert.equal(await page.locator('#redoBar').isHidden(), true);
  assert.deepEqual(errors, []);
  await context.close();
});

// Focus mode: a new question takes the place of the answered row, so the
// rows under the pointer do not change, and it ignores taps for a moment
test('focus mode: a new question takes the answered row\'s place and waits before it can be tapped', async () => {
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
  assert.match(await page.locator('#comparison').textContent(), /^1 done of /);
  // After the wait it can be answered
  await page.waitForFunction(() => !document.querySelector('.pair-row.fresh'));
  await page.mouse.click(...point);
  await page.waitForFunction(() => document.getElementById('comparison').textContent.startsWith('2 done of '));
  assert.deepEqual(errors, []);
  await context.close();
});

// When no question is waiting, the rows under an answered one move up. Each
// move starts the wait again: an earlier move's timer must not unlock a row early.
test('focus mode: rows that move up twice wait from their last move', async () => {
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
          if (el === link || el.closest('[hidden]')) return false;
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

// The local add page (scripts/add-server.mjs) on a copy of this folder, with
// Spotify's replies taken from tests/fixtures.
for (const [name, viewport] of [['phone', PHONE], ['desktop', DESKTOP]]) {
  test(`add page: look up, untick, add, then open the new list in the sorter (${name})`, async () => {
    const { createAddServer } = await import('../../scripts/add-server.mjs');
    const { cpSync, mkdtempSync, readFileSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(join(tmpdir(), 'add-page-'));
    cpSync(ROOT, dir, { recursive: true, filter: src => !/[\\/](\.git|node_modules|tests|reports)$/.test(src) });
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
      assert.equal(await page.locator('#addButton').textContent(), 'Add 12 songs');
      await page.locator('#songs li').nth(1).locator('label').click();
      assert.equal(await page.locator('#addButton').textContent(), 'Add 11 songs');
      await page.fill('#name', 'Bloodless (Phoebe)');
      assert.equal(await sideScroll(page), 0, 'add page scrolls sideways');
      await page.screenshot({ path: join(tmpdir(), `add-page-preview-${name}.png`), fullPage: true });

      await page.click('#addButton');
      await page.waitForSelector('#done:not([hidden])');
      assert.equal(await page.locator('#doneTitle').textContent(), 'Added Bloodless (Phoebe) by Phoebe Bridgers, 11 songs.');
      await page.screenshot({ path: join(tmpdir(), `add-page-done-${name}.png`), fullPage: true });
      const data = JSON.parse(readFileSync(join(dir, 'artist_data.json'), 'utf8'));
      // The key comes from the name typed, as with --name
      assert.equal(data.phoebe_bridgers.songs.bloodless_phoebe.length, 11);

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
    }
  });
}
