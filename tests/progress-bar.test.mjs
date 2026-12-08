import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SORTERS } from './sorter-harness.mjs';

// The bar under "Progress: x% sorted" must show the same percent as the text.
test('progress bar value matches the percent in the progress text', () => {
  for (const SorterClass of Object.values(SORTERS)) {
    const sorter = new SorterClass();
    sorter.resetState();
    for (const [completed, bestCase, worstCase] of [[0, 12, 15], [3, 12, 15], [7, 25, 30], [30, 30, 30]]) {
      Object.assign(sorter.sortState.comparisons, { completed, bestCase, worstCase });
      sorter.updateProgressDisplay();
      const percent = Number(sorter.DOM.progress.textContent.match(/(\d+)%/)[1]);
      assert.equal(sorter.DOM.progressBar.value, percent, `${SorterClass.name} at ${completed} of ${bestCase}`);
    }
    // 299 of 300 is 99.7%: a question is still showing, so neither may say 100
    Object.assign(sorter.sortState.comparisons, { completed: 299, bestCase: 300, worstCase: 310 });
    sorter.updateProgressDisplay();
    assert.equal(sorter.DOM.progressBar.value, 99);
    assert.match(sorter.DOM.progress.textContent, /99% sorted/);
  }
});

test('the page has the progress bar the sorter fills', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /<progress[^>]*id="progressBar"[^>]*max="100"/);
});

test('the percent is a number for a list of 0 or 1 songs', () => {
  for (const SorterClass of Object.values(SORTERS)) {
    for (const n of [0, 1]) {
      const sorter = new SorterClass();
      sorter.resetState();
      Object.assign(sorter.sortState.comparisons, { completed: 0, bestCase: sorter.calculateBestCase(n), worstCase: sorter.calculateWorstCase(n) });
      sorter.updateProgressDisplay();
      assert.match(sorter.DOM.progress.textContent, /^Progress: \d+% sorted$/, `${SorterClass.name}, ${n} songs`);
      assert.ok(Number.isFinite(sorter.DOM.progressBar.value), `${SorterClass.name}, ${n} songs: bar value`);
      assert.doesNotMatch(sorter.DOM.comparison.textContent, /NaN/);
    }
  }
});
