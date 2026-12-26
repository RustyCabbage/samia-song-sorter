import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  archiveFinished, clearList, clearPast, isPastStored, loadPast, loadSort, saveFinished, savePast, saveSort
} from '../SavedSort.js';

// `limit` is the most characters the storage holds, as a browser's quota
function memoryStorage(limit = Infinity) {
  const data = new Map();
  return {
    get length() { return data.size; },
    key: (i) => [...data.keys()][i] ?? null,
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => {
      const others = [...data].filter(([key]) => key !== k).reduce((n, [, value]) => n + value.length, 0);
      if (others + v.length > limit) throw new Error('full');
      data.set(k, String(v));
    },
    removeItem: (k) => data.delete(k),
    data
  };
}

const songs = ['a', 'b', 'c'];
const result = (runId, ranking = songs) => ({
  order: songs, mergeInsertion: true, ranking, runId,
  log: [{ comparison: 1, chosen: ranking[0], rejected: ranking[1], elapsedTime: null, type: 'decision' }]
});

test('each finished ranking set aside stays, newest first, apart per list', () => {
  const storage = memoryStorage();
  // A list id can hold a colon and begin like another
  for (const id of ['own:x', 'own:xy']) {
    for (const [i, run] of ['r1', 'r2', 'r3'].entries()) {
      saveFinished(storage, id, result(run), 100 + i);
      assert.equal(archiveFinished(storage, id), true);
      assert.equal(loadSort(storage, { id, songs }), null);
    }
  }
  assert.deepEqual(loadPast(storage, 'own:x').map(r => [r.runId, r.savedAt]), [['r3', 102], ['r2', 101], ['r1', 100]]);
  clearPast(storage, 'own:x', 'r2');
  assert.equal(isPastStored(storage, 'own:x', 'r2'), false);
  saveFinished(storage, 'own:x', result('r4'), 200);
  clearList(storage, 'own:x');
  assert.deepEqual([...storage.data.keys()].filter(k => !k.includes('own:xy')), []);
  assert.equal(loadPast(storage, 'own:xy').length, 3);
});

test('a sort in progress is never set aside', () => {
  const storage = memoryStorage();
  saveSort(storage, 'x', { order: songs, mergeInsertion: true, imports: [], decisions: [['a', 'b']], percent: 10, runId: 'r' }, 1);
  const before = storage.data.get('savedSort:x');
  archiveFinished(storage, 'x');
  assert.equal(storage.data.get('savedSort:x'), before);
  assert.deepEqual(loadPast(storage, 'x'), []);
});

test('with storage full the finished ranking stays where it was', () => {
  const storage = memoryStorage();
  saveFinished(storage, 'x', result('r1'), 1);
  const raw = storage.data.get('savedSort:x');
  const { setItem } = storage;
  storage.setItem = (k, v) => {
    if (k.startsWith('pastRanking:')) throw new Error('full');
    setItem(k, v);
  };
  assert.equal(archiveFinished(storage, 'x'), false);
  assert.equal(storage.data.get('savedSort:x'), raw);
  // Room for one copy is enough to move it
  const tight = memoryStorage(raw.length);
  saveFinished(tight, 'x', result('r1'), 1);
  assert.equal(archiveFinished(tight, 'x'), true);
});

test('a fixed past ranking replaces the old one and keeps its time', () => {
  const storage = memoryStorage();
  saveFinished(storage, 'x', result('r1'), 50);
  archiveFinished(storage, 'x');
  assert.equal(savePast(storage, 'x', result('r2', ['b', 'a', 'c']), 50, 'r1'), true);
  assert.deepEqual(loadPast(storage, 'x').map(r => [r.runId, r.savedAt, r.ranking[0]]), [['r2', 50, 'b']]);
});

test('unreadable past rankings are removed; one from before a list change stays', () => {
  const storage = memoryStorage();
  saveFinished(storage, 'x', result('good'), 1);
  archiveFinished(storage, 'x');
  storage.setItem('pastRanking:x:bad', '{');
  storage.setItem('pastRanking:x:short', JSON.stringify({ v: 1, finished: true, savedAt: 1, ...result('short', ['a', 'b']) }));
  assert.deepEqual(loadPast(storage, 'x').map(r => r.runId), ['good']);
  assert.equal(storage.data.size, 1);
});
