import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SORTERS, runSort, shuffled } from './sorter-harness.mjs';
import {
  saveSort, loadSort, clearSort, latestSavedListId, canSave, claimSort, clearOwnSort, isAheadElsewhere
} from '../SavedSort.js';
const { default: notificationManager } = await import('../NotificationManager.js');

// A sort left part-way and picked up later must end with the same ranking,
// never ask again a question already answered, and ask exactly the questions
// an unbroken sort would.

const settle = () => new Promise(resolve => setImmediate(resolve));

function memoryStorage() {
  const data = new Map();
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
    data
  };
}

function seededPick(seed) {
  let t = seed >>> 0;
  return (open) => {
    t = (Math.imul(t, 1664525) + 1013904223) >>> 0;
    return t % open.length;
  };
}

/**
 * Answer up to `stopAfter` open questions (Infinity: to the end), picking
 * which open one with `pick`. `beforeAnswer(sorter, answered)` runs before
 * each answer. Returns the sorter, the questions answered and the ranking
 * if the sort ended.
 */
async function drive(Sorter, items, truth, { saved = null, stopAfter = Infinity, pick = () => 0, beforeAnswer = null } = {}) {
  const rank = new Map(truth.map((s, i) => [s, i]));
  const sorter = new Sorter();
  const asked = [];
  let ranking = null;
  let done = false;
  sorter.startSorting([...items], false, saved).then(r => { ranking = r; done = true; });
  await settle();
  while (!done && asked.length < stopAfter) {
    await beforeAnswer?.(sorter, asked.length);
    if (done) break;
    const open = sorter.sortState.compareQueue;
    if (open.length === 0) throw new Error('sort stalled with no open question');
    const q = open[pick(open)];
    asked.push([q.songA, q.songB].sort().join('|'));
    sorter.handleOption(rank.get(q.songA) < rank.get(q.songB), q.id);
    await settle();
  }
  return { sorter, asked, ranking, done };
}

// What the page stores, read back the way the page reads it
function roundTrip(sorter, Sorter, songs) {
  const storage = memoryStorage();
  const snapshot = { ...sorter.getSnapshot(), mergeInsertion: Sorter === SORTERS.MergeInsertionSorter };
  assert.ok(saveSort(storage, 'list', snapshot));
  const saved = loadSort(storage, { id: 'list', songs });
  assert.ok(saved, 'saved sort did not load');
  return saved;
}

for (const [name, Sorter] of Object.entries(SORTERS)) {
  test(`${name}: a resumed sort asks only the questions left`, async () => {
    for (let n = 2; n <= 34; n++) {
      const items = Array.from({ length: n }, (_, i) => `song ${i}`);
      for (let seed = 1; seed <= 3; seed++) {
        const truth = shuffled(items, seed * 7919 + n);
        const pick = seededPick(seed * 13 + n);
        const unbroken = (await runSort(Sorter, items, truth)).questions.sort();
        // Stop at a few points, including after the first and before the last answer
        for (const stopAfter of [1, Math.floor(unbroken.length / 2), unbroken.length - 1]) {
          if (stopAfter < 1) continue;
          const at = `n=${n} seed=${seed} stop=${stopAfter}`;
          const first = await drive(Sorter, items, truth, { stopAfter, pick });
          const saved = roundTrip(first.sorter, Sorter, items);
          const order = first.sorter.sortState.order;
          assert.deepEqual(saved.order, order, `${at}: order not saved`);
          const second = await drive(Sorter, items, truth, { saved, pick });
          assert.ok(second.done, `${at}: resumed sort did not finish`);
          assert.deepEqual(second.ranking, truth, `${at}: wrong ranking`);
          const before = new Set(first.asked);
          for (const q of second.asked) assert.ok(!before.has(q), `${at}: asked ${q} again`);
          assert.deepEqual([...first.asked, ...second.asked].sort(), unbroken, `${at}: different questions`);
          // The history after resuming holds every answer, as one sort would
          const decisions = second.sorter.getDecisionHistory().filter(d => d.type === 'decision').length;
          assert.equal(decisions, unbroken.length, `${at}: history lost answers`);
        }
      }
    }
  });

  test(`${name}: imports made before leaving are kept`, async () => {
    for (let n = 6; n <= 30; n += 3) {
      const items = Array.from({ length: n }, (_, i) => `song ${i}`);
      const truth = shuffled(items, 4242 + n);
      // Import three true decisions after the second answer
      const imports = [[truth[0], truth[n - 1]], [truth[1], truth[2]], [truth[n - 3], truth[n - 2]]];
      const importOnce = async (sorter, answered) => {
        if (answered !== 2) return;
        for (const [chosen, rejected] of imports) sorter.addImportedDecision({ chosen, rejected });
        sorter.checkCurrentComparison();
        await settle();
      };
      const first = await drive(Sorter, items, truth, { stopAfter: 4, beforeAnswer: importOnce });
      if (first.done) continue;
      const saved = roundTrip(first.sorter, Sorter, items);
      assert.deepEqual(saved.imports, imports, `n=${n}: imports not saved`);
      // Toasts about imports were shown before leaving; a resume must not repeat them
      const toasts = [];
      const show = notificationManager.showNotification;
      notificationManager.showNotification = (msg) => toasts.push(msg);
      let caughtUp;
      try {
        caughtUp = await drive(Sorter, items, truth, { saved, stopAfter: 0 });
      } finally {
        notificationManager.showNotification = show;
      }
      assert.deepEqual(toasts, [], `n=${n}: toasts repeated on resume`);
      // With no new answer, the time of the last answer stays as it was
      assert.equal(caughtUp.sorter.getSnapshot().lastAnswerAt, saved.savedAt, `n=${n}: last answer time moved`);

      const second = await drive(Sorter, items, truth, { saved });
      assert.deepEqual(second.ranking, truth, `n=${n}: wrong ranking`);
      // Every saved answer is given back as the person's own, even where the
      // imports alone would now settle it
      const own = second.sorter.getDecisionHistory().filter(d => d.type === 'decision').length;
      assert.equal(own, first.asked.length + second.asked.length, `n=${n}: own answers lost on resume`);
      const before = new Set(first.asked);
      for (const q of second.asked) assert.ok(!before.has(q), `n=${n}: asked ${q} again`);
      for (const [a, b] of imports) {
        assert.ok(!second.asked.includes([a, b].sort().join('|')), `n=${n}: asked an imported pair`);
      }
    }
  });
}

test('a resume of a long sort is quick', async () => {
  // Every saved answer is given again on resume, so it must not cost what
  // asking did. 150 songs, all but 3 answers saved.
  const n = 150;
  const items = Array.from({ length: n }, (_, i) => `song ${i}`);
  const truth = shuffled(items, 99);
  for (const [name, Sorter] of Object.entries(SORTERS)) {
    const full = await runSort(Sorter, items, truth);
    const decisions = full.sorter.getDecisionHistory().filter(d => d.type === 'decision').map(d => [d.chosen, d.rejected]);
    const saved = { order: items, imports: [], decisions: decisions.slice(0, -3) };
    const start = performance.now();
    const second = await drive(Sorter, items, truth, { saved, stopAfter: 0 });
    const ms = performance.now() - start;
    assert.equal(second.sorter.sortState.compareQueue.length > 0, true, `${name}: no question left open`);
    assert.ok(ms < 1000, `${name}: resume took ${Math.round(ms)} ms`);
    const rest = await drive(Sorter, items, truth, { saved });
    assert.deepEqual(rest.ranking, truth, `${name}: wrong ranking`);
    assert.equal(rest.asked.length, 3, `${name}: asked ${rest.asked.length}, expected the 3 left`);
  }
});

test('a save that no longer fits its list is dropped', () => {
  const songs = ['A', 'B', 'C'];
  const good = { order: ['B', 'A', 'C'], imports: [], decisions: [['A', 'B']], percent: 33, mergeInsertion: true };
  const storage = memoryStorage();
  saveSort(storage, 'x', good, 1000);
  assert.equal(loadSort(storage, { id: 'x', songs }).decisions.length, 1);

  const cases = {
    'song added to the list': () => loadSort(storage, { id: 'x', songs: [...songs, 'D'] }),
    'song renamed': () => loadSort(storage, { id: 'x', songs: ['A', 'B', 'Z'] }),
    'answer names an unknown song': () => (saveSort(storage, 'x', { ...good, decisions: [['A', 'Q']] }), loadSort(storage, { id: 'x', songs })),
    'answer pairs a song with itself': () => (saveSort(storage, 'x', { ...good, decisions: [['A', 'A']] }), loadSort(storage, { id: 'x', songs })),
    'repeated song in order': () => (saveSort(storage, 'x', { ...good, order: ['A', 'A', 'C'] }), loadSort(storage, { id: 'x', songs })),
    'no sorter named': () => (saveSort(storage, 'x', { ...good, mergeInsertion: undefined }), loadSort(storage, { id: 'x', songs })),
    'not JSON': () => (storage.setItem('savedSort:x', '{oops'), loadSort(storage, { id: 'x', songs })),
    'older format': () => (storage.setItem('savedSort:x', JSON.stringify({ ...good, v: 0, savedAt: 1 })), loadSort(storage, { id: 'x', songs }))
  };
  for (const [label, run] of Object.entries(cases)) {
    saveSort(storage, 'x', good, 1000);
    assert.equal(run(), null, label);
    assert.equal(storage.getItem('savedSort:x'), null, `${label}: not removed`);
  }
});

test('the most recent save is the one the page opens on', () => {
  const storage = memoryStorage();
  const lists = [{ id: 'a', songs: ['A', 'B'] }, { id: 'b', songs: ['C', 'D'] }, { id: 'c', songs: ['E', 'F'] }];
  assert.equal(latestSavedListId(storage, lists), null);
  const save = (id, order, at) => saveSort(storage, id, { order, imports: [], decisions: [[order[0], order[1]]], percent: 0, mergeInsertion: false }, at);
  save('a', ['A', 'B'], 100);
  save('b', ['C', 'D'], 300);
  save('c', ['E', 'F'], 200);
  assert.equal(latestSavedListId(storage, lists), 'b');
  clearSort(storage, 'b');
  assert.equal(latestSavedListId(storage, lists), 'c');
  // A list that is no longer on the site is skipped
  assert.equal(latestSavedListId(storage, lists.slice(0, 1)), 'a');
});

test('blocked storage saves nothing and does not throw', () => {
  const blocked = {
    getItem() { throw new Error('blocked'); },
    setItem() { throw new Error('blocked'); },
    removeItem() { throw new Error('blocked'); }
  };
  assert.equal(canSave(blocked), false);
  assert.equal(saveSort(blocked, 'x', { order: [] }), false);
  assert.equal(loadSort(blocked, { id: 'x', songs: [] }), null);
  assert.doesNotThrow(() => clearSort(blocked, 'x'));
  assert.equal(canSave(memoryStorage()), true);
});

test('a save keeps the time of the last answer, not the time it was written', () => {
  const storage = memoryStorage();
  const songs = ['A', 'B'];
  const snapshot = { order: songs, imports: [], decisions: [['A', 'B']], percent: 50, mergeInsertion: false };
  saveSort(storage, 'x', { ...snapshot, lastAnswerAt: 500 }, 1000);
  assert.equal(loadSort(storage, { id: 'x', songs }).savedAt, 500);
  // With no answer time, the time it was written
  saveSort(storage, 'x', snapshot, 1000);
  assert.equal(loadSort(storage, { id: 'x', songs }).savedAt, 1000);
});

// The page shows the time and percent of a save, so a save whose time is
// not a real date or whose percent is not 0 to 100 is dropped (B17)
test('a save with a time outside the date range or a percent outside 0 to 100 is dropped', () => {
  const songs = ['A', 'B', 'C'];
  const good = { order: songs, imports: [], decisions: [['A', 'B']], percent: 33, mergeInsertion: true };
  const storage = memoryStorage();
  for (const [label, change] of Object.entries({
    'savedAt 9e15': { lastAnswerAt: 9e15 },
    'savedAt 1e300': { lastAnswerAt: 1e300 },
    'savedAt -9e15': { lastAnswerAt: -9e15 },
    'savedAt as text': { lastAnswerAt: '1000' },
    'percent 1e9': { percent: 1e9 },
    'percent 101': { percent: 101 },
    'percent -1': { percent: -1 },
  })) {
    saveSort(storage, 'x', { ...good, ...change }, 1000);
    assert.equal(loadSort(storage, { id: 'x', songs }), null, label);
    assert.equal(storage.getItem('savedSort:x'), null, `${label}: not removed`);
  }
  for (const change of [{ percent: 0 }, { percent: 100 }, { lastAnswerAt: 8.64e15 }, { lastAnswerAt: 0 }]) {
    saveSort(storage, 'x', { ...good, ...change }, 1000);
    assert.ok(loadSort(storage, { id: 'x', songs }), JSON.stringify(change));
  }
});

// Two tabs on one list share one save. Each run has its own id, and a run may
// not write over another run's save unless it holds more answers.
test('a run does not overwrite or delete the save of another run that is ahead', () => {
  const storage = memoryStorage();
  const songs = ['A', 'B', 'C'];
  const list = { id: 'x', songs };
  const run = (runId, decisions, imports = []) =>
    ({ order: songs, imports, decisions, percent: 0, mergeInsertion: false, runId });
  const two = [['A', 'B'], ['B', 'C']];

  assert.ok(saveSort(storage, 'x', run('one', two)), 'no save yet');
  assert.ok(saveSort(storage, 'x', run('one', [['A', 'B']])), 'a run rewrites its own save');
  assert.ok(saveSort(storage, 'x', run('one', two)));
  for (const [label, snapshot] of [['fewer', run('two', [['A', 'C']])], ['as many', run('two', [['A', 'C'], ['B', 'C']])]]) {
    assert.equal(isAheadElsewhere(storage, 'x', snapshot), true, label);
    assert.equal(saveSort(storage, 'x', snapshot), false, label);
    assert.equal(loadSort(storage, list).runId, 'one', label);
  }
  clearOwnSort(storage, 'x', 'two');
  assert.equal(loadSort(storage, list).runId, 'one', 'deleted by a run that did not write it');
  // Imports count as answers
  assert.ok(saveSort(storage, 'x', run('two', two, [['A', 'C']])), 'more answers');
  assert.equal(loadSort(storage, list).runId, 'two');
  assert.equal(isAheadElsewhere(storage, 'x', run('one', two)), true);
  clearOwnSort(storage, 'x', 'two');
  assert.equal(storage.getItem('savedSort:x'), null);
});

test('a resumed run takes over its save, including one from before runs had ids', () => {
  const storage = memoryStorage();
  const list = { id: 'x', songs: ['A', 'B', 'C'] };
  const old = { v: 1, savedAt: 5, order: list.songs, imports: [], decisions: [['A', 'B']], percent: 33, mergeInsertion: false };
  storage.setItem('savedSort:x', JSON.stringify(old));
  const saved = loadSort(storage, list);
  assert.ok(saved, 'a save with no run id did not load');
  assert.ok(claimSort(storage, 'x', saved, 'new'));
  assert.deepEqual(loadSort(storage, list), { ...old, runId: 'new' });
  // Its first save holds no more answers than the one it came from
  assert.ok(saveSort(storage, 'x', { ...saved, runId: 'new' }));
  clearOwnSort(storage, 'x', 'new');
  assert.equal(storage.getItem('savedSort:x'), null);
});
