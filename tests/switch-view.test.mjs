import { test } from 'node:test';
import assert from 'node:assert/strict';
import './sorter-harness.mjs';

// Focus mode can be switched in the middle of a sort (SongSorterFactory.setShowAll):
// the open questions are shown again the new way, and nothing is lost.
const { SongSorterFactory } = await import('../sorter/SongSorterFactory.js');
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

for (const mergeInsertion of [true, false]) {
  test(`switching focus mode mid-sort keeps the queue and ranking (${mergeInsertion ? 'Ford-Johnson' : 'merge sort'})`, async () => {
    const items = Array.from({ length: 12 }, (_, i) => `song ${i}`);
    const truth = [...items].reverse();
    const rank = new Map(truth.map((s, i) => [s, i]));
    const factory = new SongSorterFactory();
    const shown = [];
    const view = { showAll: true, maxShown: 10, onQueueChange: (open, count) => shown.push({ open: open.length, count }) };
    const origLog = console.log;
    console.log = () => {};
    try {
      let ranking = null;
      factory.startSorting(items, false, mergeInsertion, view).then(r => { ranking = r; });
      await settle();
      let answers = 0;
      while (ranking === null) {
        const sorter = factory.currentSorter;
        const queue = sorter.sortState.compareQueue;
        assert.ok(queue.length > 0, 'sort stalled');
        if (answers === 3 || answers === 9) {
          const before = queue.map(q => q.id);
          const switchTo = !sorter.showAll;
          shown.length = 0;
          factory.setShowAll(switchTo);
          assert.equal(sorter.showAll, switchTo);
          assert.deepEqual(sorter.sortState.compareQueue.map(q => q.id), before, 'queue changed');
          // Drawn again at once, the new way
          assert.equal(shown.length, 1);
          assert.equal(shown[0].open, switchTo ? Math.min(10, before.length) : 1);
          assert.equal(shown[0].count, before.length);
          if (!switchTo) assert.equal(sorter.shownId, before[0]);
        }
        const q = sorter.showAll ? queue[queue.length - 1] : queue[0];
        const left = rank.get(q.songA) < rank.get(q.songB);
        if (sorter.showAll) factory.handleOption(left, q.id);
        else factory.answerShown(left);
        answers++;
        await settle();
        await settle();
      }
      assert.deepEqual(ranking, truth);
      // Switched to one at a time after 3 answers, back to the list after 9
      assert.equal(factory.currentSorter.showAll, true);
    } finally {
      console.log = origLog;
    }
  });
}

test('setShowAll with no sort running, or after the sort is stopped, does nothing', async () => {
  assert.doesNotThrow(() => new SongSorterFactory().setShowAll(false));
  const factory = new SongSorterFactory();
  let calls = 0;
  const origLog = console.log;
  console.log = () => {};
  try {
    factory.startSorting(['a', 'b', 'c', 'd'], false, true, { showAll: true, onQueueChange: () => calls++ });
    await settle();
    factory.stop();
    calls = 0;
    factory.setShowAll(false);
    assert.equal(factory.currentSorter.showAll, true);
    assert.equal(calls, 0);
  } finally {
    console.log = origLog;
  }
});
