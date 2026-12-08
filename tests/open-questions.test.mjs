import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SORTERS, runQueued, runSort, shuffled } from './sorter-harness.mjs';

// Every question that does not wait on another answer is open at once, and
// the person may answer them in any order. The ranking and the questions
// asked must not depend on that order.
const MAX_SONGS = 44;
const SEEDS = 2;

function seededPick(seed) {
  let t = seed >>> 0;
  return (open) => {
    t = (Math.imul(t, 1664525) + 1013904223) >>> 0;
    return t % open.length;
  };
}

for (const [name, Sorter] of Object.entries(SORTERS)) {
  test(`${name} asks the same questions whatever order open ones are answered in`, async () => {
    for (let n = 0; n <= MAX_SONGS; n++) {
      const items = Array.from({ length: n }, (_, i) => `song ${i}`);
      const worst = new Sorter().calculateWorstCase(n);
      for (let seed = 1; seed <= SEEDS; seed++) {
        const truth = shuffled(items, seed * 31337 + n);
        const at = `n=${n} seed=${seed}`;
        // Answering each question the moment it is asked: one at a time
        const oneByOne = (await runSort(Sorter, items, truth)).questions.sort();
        const first = await runQueued(Sorter, items, truth, () => 0);
        const last = await runQueued(Sorter, items, truth, (open) => open.length - 1);
        const random = await runQueued(Sorter, items, truth, seededPick(seed + n));
        for (const run of [first, last, random]) {
          assert.deepEqual(run.ranking, truth, `${at}: wrong ranking`);
          assert.deepEqual([...run.asked].sort(), oneByOne, `${at}: different questions`);
          if (n > 1) assert.ok(run.asked.length <= worst, `${at}: asked ${run.asked.length} > worst case ${worst}`);
        }
      }
    }
  });

  test(`${name} opens every first-round pairing at once`, async () => {
    for (const n of [2, 7, 20, 41]) {
      const items = Array.from({ length: n }, (_, i) => `song ${i}`);
      const { openCounts } = await runQueued(Sorter, items, shuffled(items, n));
      assert.equal(openCounts[0], Math.floor(n / 2), `n=${n}`);
    }
  });
}

test('MergeInsertionSorter progress range still closes on the count when answered out of order', async () => {
  for (let n = 2; n <= 24; n++) {
    const items = Array.from({ length: n }, (_, i) => `song ${i}`);
    const { asked, sorter } = await runQueued(SORTERS.MergeInsertionSorter, items, shuffled(items, n), seededPick(n));
    const { bestCase, worstCase } = sorter.sortState.comparisons;
    assert.equal(bestCase, asked.length, `n=${n}: best case`);
    assert.equal(worstCase, asked.length, `n=${n}: worst case`);
  }
});

test('an import answers every open question it settles, not only the first', async () => {
  const sorter = new SORTERS.MergeSorter();
  const items = ['a', 'b', 'c', 'd', 'e', 'f'];
  const origLog = console.log;
  console.log = () => {};
  try {
    sorter.startSorting(items);
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(sorter.sortState.compareQueue.map(q => `${q.songA}|${q.songB}`), ['a|b', 'c|d', 'e|f']);
    sorter.addImportedDecision({ chosen: 'd', rejected: 'c' });
    sorter.addImportedDecision({ chosen: 'e', rejected: 'f' });
    sorter.checkCurrentComparison();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(sorter.sortState.compareQueue.map(q => `${q.songA}|${q.songB}`), ['a|b']);
  } finally {
    console.log = origLog;
  }
});

test('handleOption answers the question it names', async () => {
  const sorter = new SORTERS.MergeInsertionSorter();
  const origLog = console.log;
  console.log = () => {};
  try {
    sorter.startSorting(['a', 'b', 'c', 'd']);
    await new Promise(resolve => setTimeout(resolve, 0));
    const [, second] = sorter.sortState.compareQueue;
    sorter.handleOption(false, second.id);
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(sorter.getDecisionHistory().map(d => `${d.chosen}>${d.rejected}`), ['d>c']);
    assert.equal(sorter.sortState.compareQueue[0].songA, 'a');
  } finally {
    console.log = origLog;
  }
});

test('a restart stops the old sorter showing its questions', async () => {
  const { songSorterFactory } = await import('../sorter/SongSorterFactory.js');
  const shown = [];
  const origLog = console.log;
  console.log = () => {};
  try {
    songSorterFactory.startSorting(['a', 'b', 'c', 'd'], false, true, { showAll: true, onQueueChange: (qs) => shown.push(qs.length) });
    const old = songSorterFactory.currentSorter;
    songSorterFactory.stop();
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(old.sortState.compareQueue.length, 0);
    assert.deepEqual(shown, []);
  } finally {
    console.log = origLog;
  }
});

// One-question mode: the two big buttons answer the question they show. A
// second click before the next question is drawn must not answer a question
// the person never saw (B14).
for (const [name, Sorter] of Object.entries(SORTERS)) {
  test(`${name}: the big buttons answer only the question they show`, async () => {
    const settle = () => new Promise(resolve => setTimeout(resolve, 0));
    const sorter = new Sorter();
    const items = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
    let done = false;
    sorter.startSorting(items).then(() => { done = true; });
    // The first question is drawn on the frame after it is asked
    await settle();
    await settle();
    let answers = 0;
    while (!done) {
      const shown = sorter.sortState.compareQueue[0];
      assert.ok(shown, 'stalled');
      // Two clicks in the same frame
      sorter.answerShown(true);
      sorter.answerShown(true);
      answers++;
      await settle();
      const own = sorter.getDecisionHistory().filter(d => d.type === 'decision');
      assert.equal(own.length, answers, 'a second click answered another question');
      assert.deepEqual([own.at(-1).chosen, own.at(-1).rejected], [shown.songA, shown.songB]);
    }
  });
}
