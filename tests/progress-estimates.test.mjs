import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SORTERS, runSort, shuffled } from './sorter-harness.mjs';

// The page shows "Comparison #x of best to worst". That range must hold the
// real final count at every question, only narrow, and close on it at the end.
const MAX_SONGS = 60;
const SEEDS = 12;

for (const name of ['MergeInsertionSorter', 'MergeSorter']) test(`${name} progress range holds the real count and closes on it`, async () => {
  for (let n = 1; n <= MAX_SONGS; n++) {
    const items = Array.from({ length: n }, (_, i) => `song ${i}`);
    for (let seed = 1; seed <= SEEDS; seed++) {
      const truth = shuffled(items, seed * 104729 + n);
      const shown = [];
      const { asked, sorter } = await runSort(SORTERS[name], items, truth, (s) => {
        shown.push({ ...s.sortState.comparisons });
      });
      const at = `n=${n} seed=${seed}`;
      const { bestCase, worstCase } = sorter.sortState.comparisons;
      if (shown.length > 0) {
        assert.equal(shown[0].worstCase, sorter.calculateWorstCase(n), `${at}: first range starts at the worst case`);
        assert.equal(shown[0].bestCase, sorter.calculateBestCase(n), `${at}: first range starts at the best case`);
      }
      assert.equal(bestCase, asked, `${at}: best case ends at ${bestCase}, asked ${asked}`);
      assert.equal(worstCase, asked, `${at}: worst case ends at ${worstCase}, asked ${asked}`);
      shown.forEach((c, i) => {
        const q = `${at} question ${i + 1}`;
        assert.ok(c.bestCase <= asked && asked <= c.worstCase, `${q}: range ${c.bestCase} to ${c.worstCase} misses ${asked}`);
        if (i > 0) {
          assert.ok(c.bestCase >= shown[i - 1].bestCase, `${q}: best case went down`);
          assert.ok(c.worstCase <= shown[i - 1].worstCase, `${q}: worst case went up`);
        }
      });
    }
  }
});
