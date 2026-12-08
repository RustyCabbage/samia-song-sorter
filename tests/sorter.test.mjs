import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SORTERS, runSort, shuffled } from './sorter-harness.mjs';

// Ford-Johnson's worst-case comparison counts for n = 1..42 (OEIS A001768).
const FORD_JOHNSON_WORST = [0, 1, 3, 5, 7, 10, 13, 16, 19, 22, 26, 30, 34, 38, 42, 46, 50, 54, 58, 62,
  66, 71, 76, 81, 86, 91, 96, 101, 106, 111, 116, 121, 126, 131, 136, 141, 146, 151, 156, 161, 166, 171];
const SEEDS = 15;

for (const [name, Sorter] of Object.entries(SORTERS)) {
  test(`${name} ranks every order correctly within its worst case`, async () => {
    for (let n = 0; n <= FORD_JOHNSON_WORST.length; n++) {
      const items = Array.from({ length: n }, (_, i) => `song ${i}`);
      const worst = new Sorter().calculateWorstCase(n);
      for (let seed = 1; seed <= SEEDS; seed++) {
        const truth = shuffled(items, seed * 7919 + n);
        const { ranking, asked } = await runSort(Sorter, items, truth);
        assert.deepEqual(ranking, truth, `n=${n} seed=${seed}: wrong ranking`);
        if (n > 1) assert.ok(asked <= worst, `n=${n} seed=${seed}: asked ${asked} > worst case ${worst}`);
      }
    }
  });
}

test('MergeInsertionSorter worst case matches Ford-Johnson', () => {
  const sorter = new SORTERS.MergeInsertionSorter();
  FORD_JOHNSON_WORST.forEach((expected, i) => {
    assert.equal(sorter.calculateWorstCase(i + 1), expected, `n=${i + 1}`);
  });
});

// Group sizes are twice the Jacobsthal numbers: 2, 2, 6, 10, 22, 42, ...
// Random orders rarely hit the worst case, so check the sequence directly.
test('MergeInsertionSorter insertion groups follow the Ford-Johnson sequence', () => {
  const groups = new SORTERS.MergeInsertionSorter().calculateInsertionGroups(2000);
  assert.deepEqual(groups.slice(0, 10), [2, 2, 6, 10, 22, 42, 86, 170, 342, 682]);
  assert.equal(groups.reduce((a, b) => a + b, 0), 2000);
});

test('no songs means no questions, in both sorters', async () => {
  for (const [name, Sorter] of Object.entries(SORTERS)) {
    const sorter = new Sorter();
    assert.equal(sorter.calculateWorstCase(0), 0, `${name} worst case`);
    assert.equal(sorter.calculateBestCase(0), 0, `${name} best case`);
    for (const songs of [[], ['only']]) {
      const ranking = await sorter.startSorting(songs);
      assert.deepEqual(ranking, songs);
      const { bestCase, worstCase } = sorter.sortState.comparisons;
      assert.deepEqual([bestCase, worstCase], [0, 0], `${name}, ${songs.length} songs`);
      assert.equal(sorter.getSnapshot().percent, 0);
    }
  }
});
