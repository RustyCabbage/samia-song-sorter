import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyRestore, isEmptyBackup, makeBackup, planRestore, readBackup } from '../Backup.js';
import { archiveFinished, loadPast, loadSort, saveFinished, saveSort } from '../SavedSort.js';
import { loadOwnLists, saveOwnList } from '../OwnLists.js';

// `limit` is the most characters the storage holds, as a browser's quota
function memoryStorage(limit = Infinity) {
  const data = new Map();
  return {
    get length() { return data.size; },
    key: (i) => [...data.keys()][i] ?? null,
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem(k, v) {
      const others = [...data].filter(([key]) => key !== k).reduce((n, [, value]) => n + value.length, 0);
      if (others + v.length > this.limit) throw new Error('full');
      data.set(k, String(v));
    },
    removeItem: (k) => data.delete(k),
    limit,
    data
  };
}

const songs = ['a', 'b', 'c'];
const list = { id: 'x', songs };
const songsOf = (id) => (id === 'x' || id === 'y' ? songs : null);
const finished = (runId, ranking = songs) => ({
  order: songs, mergeInsertion: true, ranking, runId,
  log: [{ comparison: 1, chosen: ranking[0], rejected: ranking[1], elapsedTime: null, type: 'decision' }]
});
const partWay = (runId, decisions) => ({ order: songs, mergeInsertion: true, imports: [], decisions, percent: 10, runId });

const fileOf = (storage) => readBackup(JSON.stringify(makeBackup(storage, 1000)));
function restore(into, from) {
  const plan = planRestore(into, fileOf(from), songsOf);
  assert.equal(applyRestore(into, plan.writes), true);
  return plan;
}

function fullBrowser() {
  const storage = memoryStorage();
  saveFinished(storage, 'x', finished('old'), 1);
  archiveFinished(storage, 'x');
  saveFinished(storage, 'x', finished('new'), 2);
  saveSort(storage, 'y', partWay('p', [['a', 'b']]), 3);
  const { list: own } = saveOwnList(storage, { name: 'Mine', songs });
  saveFinished(storage, own.id, finished('o'), 4);
  storage.setItem('fontStyle', 'sans');
  return storage;
}

test('a backup restored into an empty browser brings everything back, once', () => {
  const from = fullBrowser();
  const to = memoryStorage();
  restore(to, from);
  from.data.delete('fontStyle');
  assert.deepEqual([...to.data].sort(), [...from.data].sort());
  assert.equal(restore(to, from).writes.size, 0);
  assert.equal(restore(from, from).writes.size, 0);
});

test('of two finished rankings the newer shows and the older becomes a past one', () => {
  for (const [hereAt, fileAt] of [[1, 2], [2, 1]]) {
    const here = memoryStorage();
    saveFinished(here, 'x', finished('here'), hereAt);
    const other = memoryStorage();
    saveFinished(other, 'x', finished('file'), fileAt);
    const { both } = restore(here, other);
    assert.equal(both.length, 1);
    const newer = hereAt > fileAt ? 'here' : 'file';
    assert.equal(loadSort(here, list).runId, newer);
    assert.deepEqual(loadPast(here, 'x').map(r => r.runId), [newer === 'here' ? 'file' : 'here']);
    assert.equal(restore(here, other).writes.size, 0);
  }
});

test('a sort in progress here stays unless the file is the same sort further on', () => {
  const here = memoryStorage();
  saveSort(here, 'x', partWay('here', [['a', 'b']]), 1);
  const other = memoryStorage();
  saveSort(other, 'x', partWay('file', [['c', 'b']]), 9);
  assert.equal(restore(here, other).kept.length, 1);
  assert.equal(loadSort(here, list).runId, 'here');

  const further = memoryStorage();
  saveSort(further, 'x', partWay('file', [['a', 'b'], ['a', 'c']]), 9);
  assert.equal(restore(here, further).kept.length, 0);
  assert.equal(loadSort(here, list).decisions.length, 2);
});

test('a finished ranking and a sort in progress: neither is lost to the other', () => {
  const ranked = memoryStorage();
  saveFinished(ranked, 'x', finished('done'), 5);
  const sorting = memoryStorage();
  saveSort(sorting, 'x', partWay('p', [['a', 'b']]), 9);
  restore(ranked, sorting);
  assert.equal(loadSort(ranked, list).runId, 'p');
  assert.deepEqual(loadPast(ranked, 'x').map(r => r.runId), ['done']);
  // The other way round the sort here stays, and the ranking joins the past ones
  const file = memoryStorage();
  saveFinished(file, 'x', finished('done'), 5);
  restore(sorting, file);
  assert.equal(loadSort(sorting, list).runId, 'p');
  assert.deepEqual(loadPast(sorting, 'x').map(r => r.runId), ['done']);

  // An unfinished sort older than the ranking does not take its place
  const old = memoryStorage();
  saveSort(old, 'x', partWay('stale', [['a', 'b']]), 1);
  assert.equal(restore(file, old).writes.size, 0);
});

test('a ranking made before the list changed is kept as a past one', () => {
  const from = memoryStorage();
  saveFinished(from, 'x', finished('before'), 1);
  const to = memoryStorage();
  const plan = planRestore(to, fileOf(from), () => [...songs, 'd']);
  applyRestore(to, plan.writes);
  assert.deepEqual(loadPast(to, 'x').map(r => r.runId), ['before']);
  assert.equal(to.getItem('savedSort:x'), null);
});

test('your own list changed on one side arrives as a second list with its ranking', () => {
  const from = memoryStorage();
  const { list: own } = saveOwnList(from, { name: 'Mine', songs });
  saveFinished(from, own.id, finished('theirs'), 1);
  const to = memoryStorage();
  saveOwnList(to, { id: own.id, name: 'Mine', songs: ['a', 'd'] });
  restore(to, from);
  const lists = loadOwnLists(to);
  assert.deepEqual(lists.map(l => l.name), ['Mine', 'Mine (2)']);
  assert.equal(loadSort(to, lists[1]).runId, 'theirs');
  assert.equal(restore(to, from).writes.size, 0);
});

test('with no room for all of it, nothing changes', () => {
  const to = memoryStorage();
  saveFinished(to, 'x', finished('here'), 1);
  const before = [...to.data];
  const plan = planRestore(to, fileOf(fullBrowser()), songsOf);
  to.limit = [...to.data.values()].join('').length + 300;
  assert.equal(applyRestore(to, plan.writes), false);
  assert.deepEqual([...to.data].sort(), before.sort());
});

test('a file that is not a backup is refused and damaged parts are left out', () => {
  for (const text of ['', 'null', '[]', '{}', 'My Honey Ranking', '{"app":"samia-song-sorter","v":2,"madeAt":1}']) {
    assert.equal(readBackup(text), null, text);
  }
  const backup = makeBackup(fullBrowser(), 1);
  backup.saves[0].record.order = 'abc';
  backup.past[0].record.runId = 'a:b';
  backup.lists.push({ id: 'savedSort:x', name: 'n', songs });
  const read = readBackup(JSON.stringify(backup));
  assert.equal(read.saves.length, backup.saves.length - 1);
  assert.equal(read.past.length, 0);
  assert.equal(read.lists.length, 1);
  assert.equal(isEmptyBackup(makeBackup(memoryStorage())), true);
});

test('a sort saved before runs had ids is backed up and not written over', () => {
  const here = memoryStorage();
  saveSort(here, 'x', partWay(undefined, [['a', 'b']]), 1);
  assert.equal(makeBackup(here).saves.length, 1);
  const file = memoryStorage();
  saveFinished(file, 'x', finished('done'), 5);
  restore(here, file);
  assert.equal(loadSort(here, list).decisions.length, 1);
});

test('two of your own lists with the same songs both arrive', () => {
  const from = memoryStorage();
  from.setItem('ownLists', JSON.stringify([
    { id: 'own:two', name: 'Mine (2)', songs }, { id: 'own:one', name: 'Mine', songs }]));
  const to = memoryStorage();
  restore(to, from);
  assert.deepEqual(loadOwnLists(to).map(l => l.id), ['own:two', 'own:one']);
});

test('a ranking here from before the list changed is kept when the file takes its place', () => {
  const here = memoryStorage();
  saveFinished(here, 'x', finished('before'), 9);
  const more = [...songs, 'd'];
  const file = memoryStorage();
  saveFinished(file, 'x', { ...finished('after'), order: more, ranking: more }, 5);
  applyRestore(here, planRestore(here, fileOf(file), () => more).writes);
  assert.equal(loadSort(here, { id: 'x', songs: more }).runId, 'after');
  assert.deepEqual(loadPast(here, 'x').map(r => r.runId), ['before']);
});

test('a backup dated with text is refused', () => {
  assert.equal(readBackup('{"app":"samia-song-sorter","v":1,"madeAt":"2026-01-01"}'), null);
});
