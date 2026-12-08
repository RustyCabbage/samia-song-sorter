import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SORTERS, shuffled } from './sorter-harness.mjs';
import { answerChain, fewestToDrop, answerModels, countRedoQuestions, movedSongs } from '../sorter/FixMistakes.js';
import { computeTransitiveClosure } from '../GraphUtils.js';

// Fixing mistakes after a sort: dropping the wrong answers and sorting again
// must give the true order, asking only what the kept answers leave open.

const quiet = async (fn) => {
  const log = console.log;
  console.log = () => {};
  try { return await fn(); } finally { console.log = log; }
};

/** A full sort where the questions numbered in `wrong` (1-based) get the wrong answer. */
async function noisySort(Sorter, items, truth, wrong) {
  const rank = new Map(truth.map((s, i) => [s, i]));
  const sorter = new Sorter();
  let asked = 0;
  sorter.requestUserComparison = (a, b) => {
    asked++;
    const right = rank.get(a) < rank.get(b);
    return Promise.resolve({ selectedLeft: wrong.has(asked) ? !right : right, type: 'decision' });
  };
  const ranking = await quiet(() => sorter.startSorting(items));
  return { sorter, ranking };
}

/** A redo answered from `truth`, checking each question was still open when asked. */
async function redo(Sorter, order, kept, numberFrom, truth) {
  const rank = new Map(truth.map((s, i) => [s, i]));
  const sorter = new Sorter();
  const asked = [];
  sorter.requestUserComparison = (a, b) => {
    const known = sorter.getKnownPreference(a, b);
    assert.equal(known.selectedLeft, null, `asked ${a} vs ${b}, which the kept answers settle`);
    asked.push([a, b]);
    return Promise.resolve({ selectedLeft: rank.get(a) < rank.get(b), type: 'decision' });
  };
  const ranking = await quiet(() => sorter.startRedo({ order, kept, numberFrom }));
  return { sorter, ranking, asked };
}

function seeded(seed) {
  let t = seed >>> 0;
  return () => {
    t = (Math.imul(t, 1664525) + 1013904223) >>> 0;
    return t / 4294967296;
  };
}

const answersOf = (sorter) => sorter.getDecisionHistory().filter(d => d.type !== 'infer');

for (const [name, Sorter] of Object.entries(SORTERS)) {
  test(`${name}: dropping the wrong answers and redoing gives the true order`, async () => {
    for (let n = 2; n <= 30; n++) {
      for (let seed = 1; seed <= 6; seed++) {
        const items = Array.from({ length: n }, (_, i) => `Song ${i + 1}`);
        const truth = shuffled(items, seed * 97 + n);
        const rand = seeded(seed * 31 + n);
        const wrong = new Set();
        for (let q = 1; q <= n * 3; q++) if (rand() < 0.15) wrong.add(q);
        const first = await noisySort(Sorter, items, truth, wrong);
        const answers = answersOf(first.sorter);
        const bad = answers.filter(a => truth.indexOf(a.chosen) > truth.indexOf(a.rejected));
        const kept = answers.filter(a => !bad.includes(a));
        const last = Math.max(0, ...answers.map(a => a.comparison));

        const second = await redo(Sorter, first.sorter.sortState.order, kept, last, truth);
        assert.deepEqual(second.ranking, truth, `n=${n} seed=${seed}`);
        assert.ok(second.asked.length <= Sorter.prototype.calculateWorstCase.call(second.sorter, n));
        if (bad.length === 0) assert.equal(second.asked.length, 0, 'nothing dropped, nothing asked');

        // Kept answers keep their numbers; new ones follow the last answer
        const history = answersOf(second.sorter);
        for (const k of kept) assert.ok(history.some(h => h.comparison === k.comparison && h.chosen === k.chosen));
        const fresh = history.filter(h => !kept.some(k => k.comparison === h.comparison));
        assert.deepEqual(fresh.map(h => h.comparison), fresh.map((_, i) => last + i + 1));

        // The estimate answered from the true order is exact
        const estimate = await quiet(() => countRedoQuestions(() => new Sorter(), first.sorter.sortState.order, kept, [truth]));
        assert.deepEqual(estimate, { min: second.asked.length, max: second.asked.length });
      }
    }
  });

  test(`${name}: choosing the other song drops the fewest answers and puts it above`, async () => {
    for (let n = 3; n <= 20; n++) {
      for (let seed = 1; seed <= 4; seed++) {
        const items = Array.from({ length: n }, (_, i) => `Song ${i + 1}`);
        const truth = shuffled(items, seed * 13 + n);
        const first = await noisySort(Sorter, items, truth, new Set());
        const answers = answersOf(first.sorter);
        const rand = seeded(seed + n * 7);
        const hi = Math.floor(rand() * (n - 1));
        const lo = hi + 1 + Math.floor(rand() * (n - 1 - hi));
        const [above, below] = [first.ranking[hi], first.ranking[lo]];

        const drop = fewestToDrop(answers, above, below);
        const kept = answers.filter(a => !drop.includes(a));
        assert.equal(answerChain(kept, above, below).length, 0, 'a dropped set must break every chain');
        const added = { comparison: 999, chosen: below, rejected: above, type: 'decision' };
        const model = answerModels(first.ranking, drop, [added])[0];
        const second = await redo(Sorter, first.sorter.sortState.order, [...kept, added], 999, model);
        assert.ok(second.ranking.indexOf(below) < second.ranking.indexOf(above));
        // Every kept answer still holds in the new ranking
        for (const k of [...kept, added]) {
          assert.ok(second.ranking.indexOf(k.chosen) < second.ranking.indexOf(k.rejected), `n=${n} seed=${seed}: ${k.chosen} > ${k.rejected}`);
        }
      }
    }
  });
}

test('answerChain finds the shortest run of answers', () => {
  const a = (n, chosen, rejected) => ({ comparison: n, chosen, rejected, type: 'decision' });
  const answers = [a(1, 'A', 'B'), a(2, 'B', 'C'), a(3, 'C', 'D'), a(4, 'A', 'E'), a(5, 'E', 'D')];
  assert.deepEqual(answerChain(answers, 'A', 'D').map(x => x.comparison), [4, 5]);
  assert.deepEqual(answerChain(answers, 'A', 'B').map(x => x.comparison), [1]);
  assert.deepEqual(answerChain(answers, 'D', 'A'), []);
  // The example from the mock-up: Charm You over Pink Balloon, Pink Balloon over Sea Lions
  const honey = [a(12, 'Pink Balloon', 'Sea Lions'), a(21, 'Charm You', 'Pink Balloon'), a(22, 'Amelia', 'Charm You')];
  assert.deepEqual(answerChain(honey, 'Charm You', 'Sea Lions').map(x => x.comparison), [21, 12]);
});

test('fewestToDrop is a smallest set that breaks every chain', () => {
  // Brute force over every subset on small random answer sets
  for (let seed = 1; seed <= 60; seed++) {
    const rand = seeded(seed);
    const songs = ['A', 'B', 'C', 'D', 'E', 'F'];
    const order = shuffled(songs, seed);
    const answers = [];
    for (let i = 0; i < order.length; i++) {
      for (let j = i + 1; j < order.length; j++) {
        if (rand() < 0.45) answers.push({ comparison: answers.length + 1, chosen: order[i], rejected: order[j] });
      }
    }
    if (answers.length > 12) answers.length = 12;
    const closure = computeTransitiveClosure(answers);
    const pair = closure.find(d => d.type === 'infer') ?? answers[0];
    if (!pair) continue;
    const cut = fewestToDrop(answers, pair.chosen, pair.rejected);
    assert.equal(answerChain(answers.filter(x => !cut.includes(x)), pair.chosen, pair.rejected).length, 0);
    let best = Infinity;
    for (let mask = 0; mask < 1 << answers.length; mask++) {
      const size = mask.toString(2).replace(/0/g, '').length;
      if (size >= best) continue;
      const left = answers.filter((_, i) => !(mask & (1 << i)));
      if (answerChain(left, pair.chosen, pair.rejected).length === 0) best = size;
    }
    assert.equal(cut.length, best, `seed ${seed}`);
  }
});

test('movedSongs counts places moved, up is positive', () => {
  const moved = movedSongs(['A', 'B', 'C', 'D'], ['A', 'C', 'D', 'B']);
  assert.deepEqual([...moved], [['C', 1], ['D', 1], ['B', -2]]);
});

// Worked-out answers are never kept in a redo: one that no longer follows
// from the kept answers would settle its pair wrongly
test('a redo leaves out kept entries the sorter worked out', async () => {
  for (const Sorter of Object.values(SORTERS)) {
    const sorter = new Sorter();
    sorter.detached = true;
    sorter.startRedo({
      order: ['a', 'b', 'c'],
      kept: [
        { comparison: 1, chosen: 'a', rejected: 'b', type: 'decision' },
        { comparison: 2, chosen: 'c', rejected: 'a', type: 'infer' }
      ],
      numberFrom: 2
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(sorter.getKnownPreference('a', 'b').selectedLeft, true);
    assert.equal(sorter.getKnownPreference('c', 'a').selectedLeft, null);
    assert.ok(sorter.getDecisionHistory().every(d => d.type !== 'infer' || d.comparison !== 2));
  }
});
