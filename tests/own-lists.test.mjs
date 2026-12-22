import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeListLink, deleteOwnList, encodeListLink, findSameList, loadOwnLists, parsePaste, saveOwnList, MAX_SONGS, STORE_KEY
} from '../OwnLists.js';

const memory = () => {
  const data = new Map();
  return { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), removeItem: k => data.delete(k) };
};

test('pasted text: numbers and play times trimmed, repeats left out', () => {
  const { songs, repeats } = parsePaste('1. Pool\r\n\r\n3) Bovine Excision\nLizard\nlizard\nSea Lions   3:42\n21\nA > B');
  assert.deepEqual(songs, ['Pool', 'Bovine Excision', 'Lizard', 'Sea Lions', '21', 'A / B']);
  assert.deepEqual(repeats, ['lizard']);
});

test('names the page filled in are not trimmed again', () => {
  const asIs = new Set(['7 - Eleven', 'Live 10:30']);
  assert.deepEqual(parsePaste('7 - Eleven\nLive 10:30\n2. Pool', asIs).songs, ['7 - Eleven', 'Live 10:30', 'Pool']);
});

test('two long names stay apart after loading', () => {
  const storage = memory();
  const name = 'n'.repeat(80);
  saveOwnList(storage, { name, songs: ['a', 'b'] });
  saveOwnList(storage, { name, songs: ['c', 'd'] });
  const [first, second] = loadOwnLists(storage).map(l => l.name);
  assert.notEqual(first, second);
});

test('pasted text stops at the limit and drops control characters', () => {
  const many = Array.from({ length: MAX_SONGS + 3 }, (_, i) => `Song ${i}`).join('\n');
  assert.equal(parsePaste(many).songs.length, MAX_SONGS);
  assert.equal(parsePaste(many).extra, 3);
  assert.deepEqual(parsePaste('a\u0000b\nc\u0001').songs, ['ab', 'c']);
});

test('lists are kept, renamed, told apart and deleted', () => {
  const storage = memory();
  const first = saveOwnList(storage, { name: 'Mix', songs: ['a', 'b'] });
  const second = saveOwnList(storage, { name: 'Mix', songs: ['c', 'd'] });
  assert.equal(first.saved, true);
  assert.equal(second.list.name, 'Mix (2)');
  saveOwnList(storage, { id: first.list.id, name: 'Mix', songs: ['a', 'b', 'e'] });
  assert.deepEqual(loadOwnLists(storage).map(l => [l.name, l.songs.length]), [['Mix', 3], ['Mix (2)', 2]]);
  deleteOwnList(storage, first.list.id);
  assert.deepEqual(loadOwnLists(storage).map(l => l.id), [second.list.id]);
});

test('a list under 2 songs is refused; refused storage still gives the list', () => {
  assert.equal(saveOwnList(memory(), { name: 'x', songs: ['only'] }).list, null);
  const full = { getItem: () => null, setItem: () => { throw new Error('full'); } };
  const result = saveOwnList(full, { name: 'x', songs: ['a', 'b'] });
  assert.equal(result.saved, false);
  assert.equal(result.list.songs.length, 2);
});

test('damaged stored lists are left out', () => {
  const storage = memory();
  storage.setItem(STORE_KEY, 'not json');
  assert.deepEqual(loadOwnLists(storage), []);
  storage.setItem(STORE_KEY, JSON.stringify([null, { id: 'honey', name: 'x', songs: ['a', 'b'] },
    { id: 'own:1', name: 'ok', songs: ['a', 'b'] }, { id: 'own:2', name: 'x', songs: 'ab' }]));
  assert.deepEqual(loadOwnLists(storage).map(l => l.id), ['own:1']);
});

test('a link carries the list, after the #, and back', () => {
  const list = { name: 'Summer ☀ / 2026?', songs: ['Pool', 'Beyoncé', '21', '<b>x</b>', '__proto__', '7 - Eleven'] };
  const link = encodeListLink('https://example.test/site/?list=honey#old', list);
  assert.match(link, /^https:\/\/example\.test\/site\/#list=[A-Za-z0-9_-]+$/);
  assert.deepEqual(decodeListLink(new URL(link).hash), list);
});

test('a damaged link is refused', () => {
  for (const hash of ['', '#list=', '#list=!!!', '#list=aGVsbG8', `#list=${btoa('["x",["a"]]')}`, `#list=${btoa('["x",[1,2]]')}`]) {
    assert.equal(decodeListLink(hash), null, hash);
  }
});

test('the same list opened again is found, whatever the song order', () => {
  const lists = [{ id: 'own:1', name: 'Mix (2)', songs: ['b', 'a'] }];
  assert.equal(findSameList(lists, { name: 'Mix', songs: ['a', 'b'] }).id, 'own:1');
  assert.equal(findSameList(lists, { name: 'Other', songs: ['a', 'b'] }), undefined);
});
