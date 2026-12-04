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

// Themes are made from Spotify images by `npm run add`, not by hand, so each
// one records the image it came from.
test('every list on the site has colours made from a Spotify cover or artist photo', async () => {
  const { songListRepo, DEFAULT_THEME } = await import('../SongListFactory.js');
  const COVER = /^(album|playlist|artist)\/[A-Za-z0-9]{22}$/;
  assert.match(DEFAULT_THEME.cover, COVER, 'default (Bloodless) theme');
  for (const { id } of songListRepo.getAllLists()) {
    const theme = songListRepo.getList(id).theme;
    assert.match(theme?.cover ?? '', COVER, `${id}: theme not from a Spotify image`);
  }
  for (const [artist, entry] of Object.entries(data)) {
    for (const [key, theme] of Object.entries(entry.themes || {})) {
      assert.ok(Object.hasOwn(entry.songs, key), `${artist}: theme "${key}" has no list`);
      assert.match(theme.cover ?? '', COVER, `${artist}/${key}`);
    }
  }
});

test('every theme has readable button text and a button that stands out from the page', async () => {
  const { contrastRatio } = await import('../MeshColors.js');
  for (const [artist, entry] of Object.entries(data)) {
    for (const [key, t] of Object.entries({ '(artist photo)': entry.theme, ...(entry.themes || {}) })) {
      if (!t) continue;
      const name = `${artist}/${key}`;
      assert.ok(contrastRatio(t.buttonTextColor, t.buttonColor) >= 4.5, `${name}: button text on button`);
      assert.ok(contrastRatio(t.buttonTextColor, t.buttonHoverColor) >= 4.5, `${name}: button text on hover`);
      assert.ok(contrastRatio(t.buttonColor, t.backgroundColor) >= 2, `${name}: button on page`);
    }
  }
});
