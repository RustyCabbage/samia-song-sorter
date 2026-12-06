import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SORTERS, runSort, shuffled } from './sorter-harness.mjs';
import { saveSort, loadSort, clearSort, latestSavedListId, canSave } from '../SavedSort.js';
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
