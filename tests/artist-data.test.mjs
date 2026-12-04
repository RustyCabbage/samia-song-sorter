import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const data = JSON.parse(readFileSync(new URL('../artist_data.json', import.meta.url), 'utf8'));

test('every artist has song lists of non-empty, trimmed names', () => {
  for (const [artist, entry] of Object.entries(data)) {
    assert.equal(typeof entry.songs, 'object', `${artist}: no songs object`);
    for (const [list, songs] of Object.entries(entry.songs)) {
      assert.ok(Array.isArray(songs) && songs.length > 0, `${artist}/${list}: empty or not a list`);
      for (const s of songs) {
        assert.ok(typeof s === 'string' && s.length > 0 && s === s.trim(), `${artist}/${list}: bad name ${JSON.stringify(s)}`);
      }
    }
  }
});

// The sorter keys decisions by song name, so a name repeated inside one
// sortable list would merge two entries into one. The same song on two
// albums is fine, since each album is its own list.
test('no song name repeats within a sortable list', async () => {
  const { songListRepo } = await import('../SongListFactory.js');
  const lists = songListRepo.getAllLists().map(({ id }) => songListRepo.getList(id));
  assert.ok(lists.length > 0, 'no lists built');
  for (const list of lists) {
    const seen = new Set();
    for (const s of list.songs) {
      assert.ok(!seen.has(s), `${list.id}: "${s}" appears twice`);
      seen.add(s);
    }
  }
});
