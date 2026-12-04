import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, copyFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  parseSpotifyLink, parseEmbedHtml, cleanLine, tracksFromText, makeKey, buildSongList, themeFromColors, main
} from '../scripts/add-list.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FIX = name => join(ROOT, 'tests', 'fixtures', name);

test('Spotify links in their usual shapes are recognised', () => {
  const id = '37mwvUCrctINwVYeayXa7h';
  for (const link of [
    `https://open.spotify.com/album/${id}`,
    `https://open.spotify.com/album/${id}?si=abc123`,
    `https://open.spotify.com/intl-de/album/${id}`,
    `https://open.spotify.com/embed/album/${id}`,
    `spotify:album:${id}`
  ]) assert.deepEqual(parseSpotifyLink(link), { type: 'album', id }, link);
  assert.deepEqual(parseSpotifyLink(`https://open.spotify.com/playlist/${id}`), { type: 'playlist', id });
  assert.equal(parseSpotifyLink('https://music.apple.com/album/123'), null);
  assert.equal(parseSpotifyLink('https://open.spotify.com/album/short'), null);
});

test('an album embed page gives the name, artist, tracks and colours', () => {
  const r = parseEmbedHtml(readFileSync(FIX('spotify-embed-album.html'), 'utf8'));
  assert.equal(r.type, 'album');
  assert.equal(r.name, 'Bloodless');
  assert.equal(r.artist, 'Samia');
  assert.equal(r.tracks.length, 13);
  assert.deepEqual(r.tracks[0], { title: 'Biscuits Intro', ms: 15456 });
  assert.ok(r.colors.backgroundBase);
});

test('a playlist embed page has no artist and drops podcast episodes', () => {
  const r = parseEmbedHtml(readFileSync(FIX('spotify-embed-playlist.html'), 'utf8'));
  assert.equal(r.type, 'playlist');
  assert.equal(r.artist, '');
  assert.deepEqual(r.tracks.map(t => t.title), ['Pool', 'Ribs', 'pool', 'Kid Krow Intro']);
});

test('a page without the tracklist gives a clear error', () => {
  assert.throws(() => parseEmbedHtml('<html></html>'), /No tracklist found/);
});

test('pasted tracklists lose numbering and play times but keep real titles', () => {
  assert.equal(cleanLine('1. Pool'), 'Pool');
  assert.equal(cleanLine('7\tSea Lions\t3:42'), 'Sea Lions');
  assert.equal(cleanLine('01 - Lizard'), 'Lizard');
  assert.equal(cleanLine('• Proof'), 'Proof');
  assert.equal(cleanLine('21'), '21');
  assert.equal(cleanLine('Pool - Stripped'), 'Pool - Stripped');
  assert.equal(cleanLine('2.0'), '2.0');
  assert.deepEqual(tracksFromText('1. A\n\n2. B 3:00\n').map(t => t.title), ['A', 'B']);
});

test('keys follow the style already in artist_data.json', () => {
  assert.equal(makeKey('Bloodless'), 'bloodless');
  assert.equal(makeKey("emails i can't send"), 'emails_i_cant_send');
  assert.equal(makeKey('Dark & Wild'), 'dark_&_wild');
  assert.equal(makeKey('Beyoncé'), 'beyonce');
  assert.equal(makeKey('Short n’ Sweet'), 'short_n_sweet');
});

test('repeats and skipped songs are left out, and every name is unique', () => {
  const r = buildSongList(
    [{ title: 'Pool' }, { title: 'Intro' }, { title: 'pool' }, { title: ' Ribs ' }, { title: '' }],
    ['intro', 'Nope']
  );
  assert.deepEqual(r.songs, ['Pool', 'Ribs']);
  assert.deepEqual(r.repeats, ['pool']);
  assert.deepEqual(r.skipped, ['Intro']);
  assert.deepEqual(r.unmatched, ['nope']);
});

test('the cover colours become a full theme', () => {
  const t = themeFromColors({
    backgroundBase: { red: 83, green: 83, blue: 90 },
    backgroundTintedBase: { red: 50, green: 50, blue: 57 },
    textBase: { red: 255, green: 255, blue: 255 }
  });
  assert.deepEqual(t, {
    backgroundColor: '#323239',
    textColor: '#FFFFFF',
    buttonColor: '#53535A',
    buttonHoverColor: '#3A3A3F',
    buttonTextColor: '#FFFFFF'
  });
  assert.equal(themeFromColors(null), null);
});

// Runs the command on a copy of the real data and factory, then loads the
// copy's SongListFactory.js to check the site would show the new list.
function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'add-list-'));
  copyFileSync(join(ROOT, 'artist_data.json'), join(dir, 'artist_data.json'));
  copyFileSync(join(ROOT, 'SongListFactory.js'), join(dir, 'SongListFactory.js'));
  return dir;
}
async function run(dir, args) {
  const out = [];
  const code = await main([...args, '--root', dir], l => out.push(l));
  return { code, out: out.join('\n') };
}
async function loadRepo(dir) {
  const url = pathToFileURL(join(dir, 'SongListFactory.js')).href + `?v=${Math.random()}`;
  return (await import(url)).songListRepo;
}

test('a new artist from an album link shows up on the site with its own theme', async () => {
  const dir = sandbox();
  try {
    // Pretend the album is by someone new, so the artist is created.
    const html = readFileSync(FIX('spotify-embed-album.html'), 'utf8').replace(/"subtitle": "Samia"/g, '"subtitle": "Phoebe Bridgers"');
    const htmlPath = join(dir, 'page.html');
    writeFileSync(htmlPath, html);
    const link = 'https://open.spotify.com/album/37mwvUCrctINwVYeayXa7h';
    // Samia already has a "bloodless" list, and list ids are shared site-wide.
    await assert.rejects(run(dir, [link, '--html', htmlPath]), /samia already has a list "bloodless".*--key bloodless_phoebe_bridgers/);
    const { code, out } = await run(dir, [link, '--html', htmlPath, '--key', 'pb_bloodless', '--skip', 'Biscuits Intro']);
    assert.equal(code, 0, out);
    assert.match(out, /Bloodless by Phoebe Bridgers: 12 songs/);
    assert.doesNotMatch(out, /Under a minute/);

    const data = JSON.parse(readFileSync(join(dir, 'artist_data.json'), 'utf8'));
    assert.equal(data.phoebe_bridgers.songs.pb_bloodless.length, 12);
    assert.ok(!data.phoebe_bridgers.songs.pb_bloodless.includes('Biscuits Intro'));
    assert.equal(data.phoebe_bridgers.themes.pb_bloodless.buttonColor, '#53535A');

    const repo = await loadRepo(dir);
    assert.ok(repo.getAllArtists().includes('Phoebe Bridgers'));
    const list = repo.getList('pb_bloodless');
    assert.equal(list.name, 'Bloodless');
    assert.equal(list.songCount, 12);
    assert.equal(repo.getList('bloodless').artist, 'Samia');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an existing list is not overwritten without --replace, and a dry run writes nothing', async () => {
  const dir = sandbox();
  try {
    const before = readFileSync(join(dir, 'artist_data.json'), 'utf8');
    const args = ['https://open.spotify.com/album/37mwvUCrctINwVYeayXa7h', '--html', FIX('spotify-embed-album.html')];
    await assert.rejects(run(dir, args), /samia already has a list "bloodless"/);
    const dry = await run(dir, [...args, '--replace', '--dry-run']);
    assert.equal(dry.code, 0);
    assert.match(dry.out, /Dry run: nothing written/);
    assert.match(dry.out, /Under a minute: "Biscuits Intro"/);
    assert.match(dry.out, /hand-built discography/);
    assert.equal(readFileSync(join(dir, 'artist_data.json'), 'utf8'), before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a playlist goes under the artist given, with a display name when the key cannot spell it', async () => {
  const dir = sandbox();
  try {
    await assert.rejects(
      run(dir, ['https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M', '--html', FIX('spotify-embed-playlist.html')]),
      /--artist/
    );
    const { code } = await run(dir, [
      'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M', '--html', FIX('spotify-embed-playlist.html'),
      '--artist', 'Samia', '--name', "aly's Road Trip"
    ]);
    assert.equal(code, 0);
    const data = JSON.parse(readFileSync(join(dir, 'artist_data.json'), 'utf8'));
    assert.deepEqual(data.samia.songs.alys_road_trip, ['Pool', 'Ribs', 'Kid Krow Intro']);
    const repo = await loadRepo(dir);
    assert.equal(repo.getList('alys_road_trip').name, "aly's Road Trip");
    assert.ok(repo.getListsByArtist('Samia').some(l => l.id === 'alys_road_trip'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a pasted tracklist file adds a list for an artist whose name needs a display name', async () => {
  const dir = sandbox();
  try {
    const file = join(dir, 'tracks.txt');
    writeFileSync(file, '1. Intro\n2. Song One 3:01\n3. Song Two\n');
    const { code } = await run(dir, ['--file', file, '--artist', 'MUNA', '--name', 'MUNA']);
    assert.equal(code, 0);
    const factory = readFileSync(join(dir, 'SongListFactory.js'), 'utf8');
    assert.match(factory, /addArtistToRepo\(repo, "muna", \{ displayName: "MUNA" \}\);\n  return repo;/);
    const repo = await loadRepo(dir);
    assert.ok(repo.getAllArtists().includes('MUNA'));
    assert.deepEqual(repo.getList('muna').songs, ['Intro', 'Song One', 'Song Two']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
