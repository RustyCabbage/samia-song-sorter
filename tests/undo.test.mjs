import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SORTERS, shuffled } from './sorter-harness.mjs';
const { SongSorterFactory } = await import('../sorter/SongSorterFactory.js');

// Undo takes back the last answer given: every other answer and import
// stays, the question comes back first, and the sort then ends exactly as
// one that never held the undone answer.

const settle = () => new Promise(resolve => setImmediate(resolve));

function run(factory, sorting) {
  const state = { done: false, ranking: null };
  sorting.then(r => { state.done = true; state.ranking = r; });
  return state;
}

async function answerOpen(factory, rank, pick, flip = false) {
  const queue = factory.currentSorter.sortState.compareQueue;
  assert.ok(queue.length > 0, 'sort stalled with no open question');
  const q = queue[pick % queue.length];
  factory.handleOption((rank.get(q.songA) < rank.get(q.songB)) !== flip, q.id);
  await settle();
  return [q.songA, q.songB].sort();
}

for (const name of Object.keys(SORTERS)) {
  const mergeInsertion = name === 'MergeInsertionSorter';

  test(`${name}: slips undone at once leave the exact ranking and no extra questions`, async () => {
    for (let n = 2; n <= 24; n++) {
      const items = Array.from({ length: n }, (_, i) => `song ${i}`);
      for (let seed = 1; seed <= 3; seed++) {
        const label = `n=${n} seed=${seed}`;
        const truth = shuffled(items, seed * 31 + n);
        const rank = new Map(truth.map((s, i) => [s, i]));
        const factory = new SongSorterFactory();
        let state = run(factory, factory.startSorting(items, false, mergeInsertion));
        await settle();
        assert.equal(factory.canUndo(), false);
        for (let step = 0; !state.done; step++) {
          assert.ok(step < 2000, `${label}: never ends`);
          const before = factory.getSnapshot().decisions;
          if (step % 3 === seed % 3) {
            const pair = await answerOpen(factory, rank, step * 7, true);
            // The slip ended the sort: Undo is off the screen by then
            if (state.done) break;
            state = run(factory, factory.undoLast({}));
            await settle();
            assert.deepEqual(factory.getSnapshot().decisions, before, `${label}: other answers changed`);
            const first = factory.currentSorter.sortState.compareQueue[0];
            assert.deepEqual([first.songA, first.songB].sort(), pair, `${label}: undone question is not first`);
          }
          await answerOpen(factory, rank, step * 5);
        }
        const history = factory.getDecisionHistory().filter(d => d.type === 'decision');
        const worst = factory.currentSorter.calculateWorstCase(n);
        assert.ok(history.length <= worst, `${label}: ${history.length} questions, worst case ${worst}`);
        if (history.every(d => rank.get(d.chosen) < rank.get(d.rejected))) assert.deepEqual(state.ranking, truth, label);
        else assert.equal(new Set(state.ranking).size, n);
      }
    }
  });

  test(`${name}: undo follows the order answers were given, across a resume, back to none`, async () => {
    const items = Array.from({ length: 14 }, (_, i) => `song ${i}`);
    const rank = new Map(shuffled(items, 5).map((s, i) => [s, i]));
    const factory = new SongSorterFactory();
    run(factory, factory.startSorting(items, false, mergeInsertion));
    await settle();
    const given = [];
    // The last open question each time, so the order differs from the question order
    for (let i = 0; i < 12; i++) given.push(await answerOpen(factory, rank, factory.currentSorter.sortState.compareQueue.length - 1));
    const pairs = () => factory.getSnapshot().decisions.map(d => [...d].sort());
    assert.deepEqual(pairs(), given);
    run(factory, factory.resumeSorting({ ...factory.getSnapshot(), savedAt: 5 }));
    await settle();
    assert.deepEqual(pairs(), given);
    while (given.length > 0) {
      run(factory, factory.undoLast({}));
      await settle();
      given.pop();
      assert.deepEqual(pairs(), given);
    }
    assert.equal(factory.canUndo(), false);
  });

  test(`${name}: undo keeps imports, and in a redo the kept answers`, async () => {
    const items = Array.from({ length: 10 }, (_, i) => `song ${i}`);
    const truth = shuffled(items, 3);
    const rank = new Map(truth.map((s, i) => [s, i]));
    const factory = new SongSorterFactory();
    let state = run(factory, factory.startSorting(items, false, mergeInsertion));
    await settle();
    factory.addImportedDecision({ chosen: truth[0], rejected: truth[9] });
    await answerOpen(factory, rank, 0);
    await answerOpen(factory, rank, 0, true);
    state = run(factory, factory.undoLast({}));
    await settle();
    assert.deepEqual(factory.getSnapshot().imports, [[truth[0], truth[9]]]);
    while (!state.done) await answerOpen(factory, rank, 0);
    assert.deepEqual(state.ranking, truth);

    const all = factory.getDecisionHistory().filter(d => d.type !== 'infer');
    const kept = all.filter((d, i) => i % 3 === 0);
    state = run(factory, factory.redoSorting(kept, 100));
    await settle();
    assert.equal(factory.canUndo(), false);
    factory.addImportedDecision({ chosen: truth[1], rejected: truth[8] });
    factory.checkCurrentComparison();
    await settle();
    await answerOpen(factory, rank, 0);
    await answerOpen(factory, rank, 0, true);
    for (let left = 1; left >= 0; left--) {
      state = run(factory, factory.undoLast({}));
      await settle();
      const history = factory.getDecisionHistory().filter(d => d.type !== 'infer');
      assert.deepEqual(history.slice(0, kept.length).map(d => d.comparison), kept.map(d => d.comparison));
      assert.equal(history.length, kept.length + 1 + left);
    }
    while (!state.done) await answerOpen(factory, rank, 0);
    assert.deepEqual(state.ranking, truth);
  });
}
