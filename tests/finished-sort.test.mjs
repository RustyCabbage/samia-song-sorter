import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SORTERS, runSort, shuffled } from './sorter-harness.mjs';
import { saveSort, saveFinished, loadSort, latestSavedListId, isAheadElsewhere } from '../SavedSort.js';
const { songSorterFactory } = await import('../sorter/SongSorterFactory.js');

// A finished sort is stored, so its ranking and history can be shown and
// fixed again after a reload, as if the page had never closed.

function memoryStorage() {
  const data = new Map();
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k)
  };
}

// The history as the page keeps it: answers and imports, no inferred ones
const logOf = (history) => history.filter(d => d.type !== 'infer')
  .map(({ comparison, chosen, rejected, elapsedTime, type }) => ({ comparison, chosen, rejected, elapsedTime, type }));

// Run `redo` through the factory, answering from `truth`
async function redo(kept, numberFrom, truth) {
  const rank = new Map(truth.map((s, i) => [s, i]));
  const questions = [];
  let done = false;
  let ranking;
  songSorterFactory.redoSorting(kept, numberFrom).then(r => { ranking = r; done = true; });
  const sorter = songSorterFactory.currentSorter;
  for (;;) {
    await new Promise(resolve => setTimeout(resolve, 0));
    if (done) break;
    const q = sorter.sortState.compareQueue[0];
    assert.ok(q, 'redo stalled with no open question');
    questions.push([q.songA, q.songB]);
    sorter.handleOption(rank.get(q.songA) < rank.get(q.songB), q.id);
  }
  return { ranking, questions, sorter: songSorterFactory.getSnapshot().mergeInsertion, history: logOf(sorter.getDecisionHistory()).map(e => ({ ...e, elapsedTime: null })) };
}

for (const [name, Sorter] of Object.entries(SORTERS)) {
  const mergeInsertion = name === 'MergeInsertionSorter';

  test(`${name}: a redo from a restored sort equals one from the original`, async () => {
    for (let n = 2; n <= 30; n++) {
      const items = Array.from({ length: n }, (_, i) => `song ${i}`);
      for (let seed = 1; seed <= 3; seed++) {
        const truth = shuffled(items, seed * 7919 + n);
        // One pair the wrong way round, so the redo has something to fix
        const slipped = [...truth];
        const at = seed % (n - 1);
        [slipped[at], slipped[at + 1]] = [slipped[at + 1], slipped[at]];
        const first = await runSort(Sorter, items, slipped);
        const log = logOf(first.sorter.getDecisionHistory());
        const storage = memoryStorage();
        assert.ok(saveFinished(storage, 'x', { order: items, mergeInsertion, ranking: first.ranking, log, runId: 'r' }, 77));
        const saved = loadSort(storage, { id: 'x', songs: items });
        const label = `n=${n} seed=${seed}`;
        assert.ok(saved, `${label}: finished sort did not load`);
        assert.equal(saved.savedAt, 77);
        assert.deepEqual(saved.ranking, first.ranking, label);
        assert.deepEqual(saved.log, log, label);

        // The wrong answers, dropped as the page would
        const kept = log.filter(e => truth.indexOf(e.chosen) < truth.indexOf(e.rejected));
        const numberFrom = Math.max(...log.map(e => e.comparison));
        songSorterFactory.restoreSorter(saved.order, saved.mergeInsertion, saved.log);
        assert.deepEqual(songSorterFactory.getDecisionHistory(), log, `${label}: history not restored`);
        assert.deepEqual(songSorterFactory.getOrder(), items, label);
        const restored = await redo(kept, numberFrom, truth);
        // The original sorter, as it is right after the sort
        songSorterFactory.currentSorter = first.sorter;
        first.sorter.sortState.order = [...items];
        const original = await redo(kept, numberFrom, truth);
        assert.deepEqual(restored, original, label);
        assert.equal(restored.sorter, mergeInsertion, label);
        assert.deepEqual(restored.ranking, truth, label);
      }
    }
  });
}

const songs = ['A', 'B', 'C'];
const list = { id: 'x', songs };
const entry = { comparison: 1, chosen: 'A', rejected: 'B', elapsedTime: null, type: 'decision' };
const result = {
  order: ['B', 'A', 'C'], mergeInsertion: true, ranking: songs, runId: 'one',
  log: [entry, { ...entry, comparison: 'X', rejected: 'C', type: 'import' },
    { ...entry, comparison: 2, chosen: 'C', elapsedTime: '0m:02s', dropped: true, isNew: true }]
};

test('a finished record that does not fit is dropped', () => {
  const storage = memoryStorage();
  saveFinished(storage, 'x', result, 1000);
  assert.ok(loadSort(storage, list));
  const changes = {
    'ranking misses a song': { ranking: ['A', 'B'] },
    'ranking repeats a song': { ranking: ['A', 'B', 'B'] },
    'ranking names an unknown song': { ranking: ['A', 'B', 'Z'] },
    'no ranking': { ranking: undefined },
    'no log': { log: undefined },
    'log names an unknown song': { log: [{ ...entry, chosen: 'Z' }] },
    'log pairs a song with itself': { log: [{ ...entry, rejected: 'A' }] },
    'log entry of no type': { log: [{ ...entry, type: 'infer' }] },
    'log number as text': { log: [{ ...entry, comparison: '<b>' }] },
    'log time as an object': { log: [{ ...entry, elapsedTime: {} }] },
    'log mark as text': { log: [{ ...entry, dropped: 'no' }] },
    'log entry null': { log: [null] },
    'time out of range': { savedAt: 9e15 },
    'time as text': { savedAt: '1000' },
    'no run id': { runId: undefined },
    'finished as text': { finished: 'yes' },
    'holds a percent too': { percent: 50 },
    'holds decisions too': { decisions: [] },
    'no longer marked finished': { finished: undefined },
    'marked unfinished, with a percent and answers': { finished: false, percent: 50, decisions: [], imports: [] }
  };
  for (const [label, change] of Object.entries(changes)) {
    saveFinished(storage, 'x', result, 1000);
    storage.setItem('savedSort:x', JSON.stringify({ ...JSON.parse(storage.getItem('savedSort:x')), ...change }));
    assert.equal(loadSort(storage, list), null, label);
    assert.equal(storage.getItem('savedSort:x'), null, `${label}: not removed`);
  }
  saveFinished(storage, 'x', result, 1000);
  assert.equal(loadSort(storage, { id: 'x', songs: [...songs, 'D'] }), null, 'a song added to the list');
});

test('a sort in progress is never read as finished', () => {
  const storage = memoryStorage();
  const progress = { order: songs, imports: [], decisions: [['A', 'B']], percent: 33, mergeInsertion: true };
  saveSort(storage, 'x', progress, 1000);
  assert.equal(loadSort(storage, list).finished, undefined);
  for (const change of [{ finished: true }, { ranking: songs }, { log: [] }]) {
    saveSort(storage, 'x', progress, 1000);
    storage.setItem('savedSort:x', JSON.stringify({ ...JSON.parse(storage.getItem('savedSort:x')), runId: 'r', ...change }));
    assert.equal(loadSort(storage, list), null, JSON.stringify(change));
  }
});

test('only finishing writes over another run\'s finished record', () => {
  const storage = memoryStorage();
  const snapshot = (runId) => ({ order: songs, imports: [], decisions: Array(50).fill(['A', 'B']), percent: 99, mergeInsertion: true, runId });
  saveFinished(storage, 'x', result, 1000);
  assert.equal(isAheadElsewhere(storage, 'x', snapshot('two')), true);
  assert.equal(saveSort(storage, 'x', snapshot('two')), false);
  assert.equal(loadSort(storage, list).finished, true);
  assert.ok(saveFinished(storage, 'x', { ...result, runId: 'two' }, 2000));
  assert.equal(loadSort(storage, list).runId, 'two');
  // Finishing writes over a sort in progress that holds more answers too
  storage.removeItem('savedSort:x');
  assert.ok(saveSort(storage, 'x', snapshot('three')));
  assert.ok(saveFinished(storage, 'x', result, 3000));
  assert.equal(loadSort(storage, list).finished, true);
});

test('a finished sort counts as the most recent save', () => {
  const storage = memoryStorage();
  const other = { id: 'y', songs };
  saveSort(storage, 'y', { order: songs, imports: [], decisions: [['A', 'B']], percent: 0, mergeInsertion: false }, 500);
  saveFinished(storage, 'x', result, 1000);
  assert.equal(latestSavedListId(storage, [other, list]), 'x');
});

test('a full or blocked storage does not throw at finish', () => {
  const full = { setItem() { throw new Error('full'); } };
  assert.equal(saveFinished(full, 'x', result), false);
});
