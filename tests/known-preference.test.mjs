import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SORTERS, runQueued, shuffled } from './sorter-harness.mjs';

// A known answer must be the same whichever way round the pair is asked,
// and whichever way round it was asked first (the lookup caches answers).
test('a known answer does not depend on the order the pair is asked in', () => {
  const songs = ['a', 'b', 'c', 'd'];
  for (const first of ['asIs', 'reversed']) {
    const sorter = new SORTERS.MergeSorter();
    // b > a > c > d, so a direct answer and inferred ones in both name orders
    sorter.addImportedDecision({ chosen: 'b', rejected: 'a' });
    sorter.addImportedDecision({ chosen: 'a', rejected: 'c' });
    sorter.addImportedDecision({ chosen: 'c', rejected: 'd' });
    const rank = new Map(['b', 'a', 'c', 'd'].map((s, i) => [s, i]));
    for (const x of songs) {
      for (const y of songs) {
        if (x === y) continue;
        const [left, right] = first === 'asIs' ? [x, y] : [y, x];
        for (const [l, r] of [[left, right], [right, left], [left, right]]) {
          assert.equal(sorter.getKnownPreference(l, r).selectedLeft, rank.get(l) < rank.get(r), `${l} vs ${r}, first asked ${first}`);
        }
      }
    }
  }
});

test('a pair with no known answer stays unknown', () => {
  const sorter = new SORTERS.MergeInsertionSorter();
  sorter.addImportedDecision({ chosen: 'a', rejected: 'b' });
  assert.equal(sorter.getKnownPreference('a', 'c').selectedLeft, null);
  assert.equal(sorter.getKnownPreference('c', 'b').selectedLeft, null);
});

// Importing part-way: open questions the import settles are answered, the
// rest of the sort goes on, and the ranking is still right.
for (const [name, Sorter] of Object.entries(SORTERS)) {
  test(`${name}: an import part-way through still ends in the right ranking with fewer questions`, async () => {
    const settle = () => new Promise(resolve => setTimeout(resolve, 0));
    for (const n of [5, 12, 23]) {
      const truth = Array.from({ length: n }, (_, i) => `song ${String(i).padStart(2, '0')}`);
      const items = shuffled(truth, n);
      const rank = new Map(truth.map((s, i) => [s, i]));
      const plain = await runQueued(Sorter, items, truth);

      const sorter = new Sorter();
      let ranking = null;
      sorter.startSorting([...items]).then(r => { ranking = r; });
      await settle();
      let asked = 0;
      const answerOne = async () => {
        const q = sorter.sortState.compareQueue[0];
        sorter.handleOption(rank.get(q.songA) < rank.get(q.songB), q.id);
        asked++;
        await settle();
      };
      await answerOne();
      // Import the top half of the true order as a chain
      for (let i = 0; i + 1 < Math.ceil(n / 2); i++) sorter.addImportedDecision({ chosen: truth[i], rejected: truth[i + 1] });
      sorter.checkCurrentComparison();
      await settle();
      for (const q of sorter.sortState.compareQueue) {
        assert.equal(sorter.getKnownPreference(q.songA, q.songB).selectedLeft, null, `n=${n}: an open question is already answered`);
      }
      while (ranking === null) {
        assert.ok(sorter.sortState.compareQueue.length > 0, `n=${n}: stalled after import`);
        await answerOne();
      }
      assert.deepEqual(ranking, truth, `n=${n}`);
      assert.ok(asked <= plain.asked.length, `n=${n}: asked ${asked}, without import ${plain.asked.length}`);
    }
  });
}

// Song names can hold "|" (as in "... | The Eras Tour"), so a pair key built
// with "|" would make ("A|B", "C") and ("A", "B|C") the same pair (B12).
test('names that hold "|" never share a pair key', async () => {
  const songs = ['A', 'A|B', 'C', 'B|C'];
  const perms = (arr) => arr.length <= 1 ? [arr] : arr.flatMap((x, i) => perms([...arr.slice(0, i), ...arr.slice(i + 1)]).map(p => [x, ...p]));
  for (const [name, Sorter] of Object.entries(SORTERS)) {
    for (const truth of perms(songs)) {
      for (const items of [songs, [...songs].reverse(), shuffled(songs, truth.length + truth[0].length)]) {
        for (const pick of [() => 0, (open) => open.length - 1]) {
          const { ranking } = await runQueued(Sorter, items, truth, pick);
          assert.deepEqual(ranking, truth, `${name}: items ${JSON.stringify(items)}`);
        }
      }
    }
  }
  // The direct lookup on its own
  const sorter = new SORTERS.MergeSorter();
  sorter.addImportedDecision({ chosen: 'A|B', rejected: 'C' });
  assert.equal(sorter.getKnownPreference('A', 'B|C').selectedLeft, null);
  assert.equal(sorter.getKnownPreference('C', 'A|B').selectedLeft, false);
});

// After a resume, inferences from imports are not toasted while saved
// answers are given back; the person's first answer ends that, so later
// inferences are toasted again.
for (const [name, Sorter] of Object.entries(SORTERS)) {
  test(`${name}: "Inferred" toasts come back after the first answer of a resumed sort`, async () => {
    const { default: notificationManager } = await import('../NotificationManager.js');
    const settle = () => new Promise(resolve => setImmediate(resolve));
    const n = 16;
    const truth = Array.from({ length: n }, (_, i) => `song ${String(i).padStart(2, '0')}`);
    const items = shuffled(truth, 5);
    const rank = new Map(truth.map((s, i) => [s, i]));
    // Imported: the bottom half as a chain, so later merges are inferred
    const imports = [];
    for (let i = n / 2; i + 1 < n; i++) imports.push([truth[i], truth[i + 1]]);
    const saved = { order: items, imports, decisions: [], savedAt: 1000 };
    const toasts = [];
    const show = notificationManager.showNotification;
    notificationManager.showNotification = (msg) => toasts.push(msg);
    try {
      const sorter = new Sorter();
      let done = false;
      sorter.startSorting([...items], false, saved).then(() => { done = true; });
      await settle();
      const caughtUp = toasts.length;
      while (!done) {
        const q = sorter.sortState.compareQueue[0];
        assert.ok(q, 'stalled');
        sorter.handleOption(rank.get(q.songA) < rank.get(q.songB), q.id);
        await settle();
      }
      assert.equal(caughtUp, 0, 'toasts while catching up');
      assert.ok(toasts.length > 0, 'no "Inferred" toast after the person answered');
    } finally {
      notificationManager.showNotification = show;
    }
  });
}
