import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shuffled } from './sorter-harness.mjs';
import { computeTransitiveClosure, computeTransitiveReduction, topologicalSortPreferences } from '../GraphUtils.js';

const pairs = (decisions) => decisions.map(d => `${d.chosen}>${d.rejected}`).sort();
const chain = (songs) => songs.slice(1).map((song, i) => ({ chosen: songs[i], rejected: song, type: 'decision' }));

test('closure of a chain holds every pair, with the added ones marked as inferred', () => {
  for (const n of [2, 3, 5, 12]) {
    const songs = Array.from({ length: n }, (_, i) => `s${i}`);
    for (let seed = 1; seed <= 5; seed++) {
      // The chain in a shuffled order, so no song is always last in the matrix
      const closure = computeTransitiveClosure(shuffled(chain(songs), seed));
      const want = [];
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) want.push(`s${i}>s${j}`);
      assert.deepEqual(pairs(closure), want.sort(), `n=${n} seed=${seed}`);
      assert.equal(closure.filter(d => d.type === 'infer').length, want.length - (n - 1));
    }
  }
});

test('closure adds nothing between songs that are not linked', () => {
  const closure = computeTransitiveClosure([
    { chosen: 'a', rejected: 'b', type: 'decision' },
    { chosen: 'c', rejected: 'd', type: 'decision' },
  ]);
  assert.deepEqual(pairs(closure), ['a>b', 'c>d']);
});

test('reduction of every pair of a ranking is the chain', () => {
  for (const n of [2, 3, 6, 11]) {
    const songs = Array.from({ length: n }, (_, i) => `s${i}`);
    const all = [];
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) all.push({ chosen: songs[i], rejected: songs[j], type: 'decision' });
    assert.deepEqual(pairs(computeTransitiveReduction(shuffled(all, n))), pairs(chain(songs)), `n=${n}`);
  }
});

test('reduction keeps a decision nothing else implies', () => {
  const history = [
    { chosen: 'a', rejected: 'b', type: 'decision' },
    { chosen: 'a', rejected: 'c', type: 'decision' },
  ];
  assert.deepEqual(pairs(computeTransitiveReduction(history)), ['a>b', 'a>c']);
});

test('topological sort lists decisions from the top of the ranking down', () => {
  const songs = ['a', 'b', 'c', 'd', 'e'];
  const sorted = topologicalSortPreferences(shuffled(chain(songs), 3));
  assert.deepEqual(sorted.map(d => `${d.chosen}>${d.rejected}`), ['a>b', 'b>c', 'c>d', 'd>e']);
});

test('closure keys edges so names holding "|" stay apart', () => {
  // "A|B" > "C" and the inferred "A" > "B|C" must not share a key
  const closure = computeTransitiveClosure([
    { chosen: 'A|B', rejected: 'C', type: 'decision' },
    { chosen: 'A', rejected: 'X', type: 'decision' },
    { chosen: 'X', rejected: 'B|C', type: 'decision' },
  ]);
  assert.deepEqual(pairs(closure), ['A>B|C', 'A>X', 'A|B>C', 'X>B|C']);
});

test('topological sort lists decisions with the same winner from the top down', () => {
  // a > b > c > d, given with each winner's losers out of order
  const given = [
    { chosen: 'a', rejected: 'd', type: 'decision' },
    { chosen: 'a', rejected: 'c', type: 'decision' },
    { chosen: 'a', rejected: 'b', type: 'decision' },
    { chosen: 'b', rejected: 'd', type: 'decision' },
    { chosen: 'b', rejected: 'c', type: 'decision' },
    { chosen: 'c', rejected: 'd', type: 'decision' },
  ];
  assert.deepEqual(topologicalSortPreferences(given).map(d => `${d.chosen}>${d.rejected}`),
    ['a>b', 'a>c', 'a>d', 'b>c', 'b>d', 'c>d']);
});
