import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, copyFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { themeFromJpeg } from '../scripts/cover-theme.mjs';
import {
  parseSpotifyLink, parseEmbedHtml, cleanLine, tracksFromText, makeKey, buildSongList, themeFromColors, coverTheme, fetchCover, main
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
  // A table row copied with tabs keeps only the title column.
  assert.equal(cleanLine('1\tPool\tSamia\tThe Baby\t3:42'), 'Pool');
  assert.equal(cleanLine('Pool\tSamia'), 'Pool');
  assert.throws(() => tracksFromText('https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC\n'), /track links/);
  assert.deepEqual(tracksFromText('1. A\n\n2. B 3:00\n').map(t => t.title), ['A', 'B']);
});

test('keys follow the style already in artist_data.json', () => {
  assert.equal(makeKey('Bloodless'), 'bloodless');
  assert.equal(makeKey("emails i can't send"), 'emails_i_cant_send');
  assert.equal(makeKey('Dark & Wild'), 'dark_&_wild');
  assert.equal(makeKey('Beyoncé'), 'beyonce');
  assert.equal(makeKey('Short n’ Sweet'), 'short_n_sweet');
  // Names without Latin letters keep their own letters instead of collapsing to one key.
  assert.equal(makeKey('東京事変'), '東京事変');
  assert.notEqual(makeKey('東京'), makeKey('大阪'));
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
    const html = readFileSync(FIX('spotify-embed-album.html'), 'utf8').replace(/"subtitle":"Samia"/g, '"subtitle":"Phoebe Bridgers"');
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

async function plain(dir, args) {
  return run(dir, ['--file', join(dir, 't.txt'), ...args]);
}
function sandboxWithFile() {
  const dir = sandbox();
  writeFileSync(join(dir, 't.txt'), 'One\nTwo\n');
  return dir;
}

test('a Windows checkout with CRLF line endings keeps CRLF and still gets the new artist line', async () => {
  const dir = sandboxWithFile();
  try {
    for (const f of ['artist_data.json', 'SongListFactory.js']) {
      const p = join(dir, f);
      writeFileSync(p, readFileSync(p, 'utf8').replace(/\n/g, '\r\n'));
    }
    const { code, out } = await plain(dir, ['--artist', 'New Person', '--name', 'Thing One']);
    assert.equal(code, 0, out);
    const factory = readFileSync(join(dir, 'SongListFactory.js'), 'utf8');
    const data = readFileSync(join(dir, 'artist_data.json'), 'utf8');
    assert.match(factory, /addArtistToRepo\(repo, "new_person"\);\r\n  return repo;/);
    assert.doesNotMatch(factory.replace(/\r\n/g, ''), /\n/, 'factory has a bare LF');
    assert.doesNotMatch(data.replace(/\r\n/g, ''), /\n/, 'data has a bare LF');
    assert.deepEqual(JSON.parse(data).new_person.songs.thing_one, ['One', 'Two']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('keys that would clash with a hand-built discography or are not plain names are refused', async () => {
  const dir = sandboxWithFile();
  try {
    await assert.rejects(plain(dir, ['--artist', 'X', '--name', 'Mix', '--key', 'samia_discography']), /_discography/);
    await assert.rejects(plain(dir, ['--artist', 'Conan Gray', '--name', 'Conan Gray Discography']), /_discography/);
    await assert.rejects(plain(dir, ['--artist', 'Samia', '--name', 'Mix', '--key', 'constructor']), /can't be a key/);
    await assert.rejects(plain(dir, ['--artist', 'Samia', '--name', 'Mix', '--key', 'my key']), /can't be a key/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an artist in the data but missing from the site gets its line added', async () => {
  const dir = sandboxWithFile();
  try {
    const { code, out } = await plain(dir, ['--artist', 'Other', '--name', 'Mix']);
    assert.equal(code, 0, out);
    assert.match(out, /not on the site/);
    const repo = await loadRepo(dir);
    assert.deepEqual(repo.getList('mix').songs, ['One', 'Two']);
    assert.equal(repo.getList('mix').artist, 'Other');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('replacing a list with a new name changes its display name instead of adding a second one', async () => {
  const dir = sandboxWithFile();
  try {
    const { code } = await plain(dir, ['--artist', 'Sabrina Carpenter', '--name', ' emails i still can\'t send ', '--key', 'emails', '--replace']);
    assert.equal(code, 0);
    const factory = readFileSync(join(dir, 'SongListFactory.js'), 'utf8');
    assert.equal(factory.match(/^ *['"]emails['"]:/gm).length, 1);
    const repo = await loadRepo(dir);
    assert.equal(repo.getList('emails').name, "emails i still can't send");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an album credited to several artists asks which one it goes under', async () => {
  const dir = sandbox();
  try {
    const htmlPath = join(dir, 'page.html');
    writeFileSync(htmlPath, readFileSync(FIX('spotify-embed-album.html'), 'utf8').replace(/"subtitle":"Samia"/g, '"subtitle":"Samia, Someone Else"'));
    const link = 'https://open.spotify.com/album/37mwvUCrctINwVYeayXa7h';
    await assert.rejects(run(dir, [link, '--html', htmlPath]), /--artist/);
    const { code } = await run(dir, [link, '--html', htmlPath, '--artist', 'Samia', '--key', 'bloodless_2', '--dry-run']);
    assert.equal(code, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('relative --file paths are read from the folder the command was typed in', async () => {
  const dir = sandboxWithFile();
  const saved = process.env.INIT_CWD;
  try {
    process.env.INIT_CWD = dir;
    const { code } = await run(dir, ['--file', 't.txt', '--artist', 'Samia', '--name', 'Rel', '--dry-run']);
    assert.equal(code, 0);
  } finally {
    if (saved === undefined) delete process.env.INIT_CWD; else process.env.INIT_CWD = saved;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the embed page gives the cover closest to 300 pixels wide', () => {
  const r = parseEmbedHtml(readFileSync(FIX('spotify-embed-artist.html'), 'utf8'));
  assert.equal(r.type, 'artist');
  assert.equal(r.artist, 'Samia');
  assert.equal(r.image, 'https://image-cdn-ak.spotifycdn.com/image/ab676161000051742d2126fd7b1dac0a7e138d54');
  assert.equal(parseEmbedHtml(readFileSync(FIX('spotify-embed-album.html'), 'utf8')).image, null);
});

test('cover images are only fetched from Spotify image servers', async () => {
  await assert.rejects(fetchCover('https://example.com/x.jpg'), /Not a Spotify image/);
});

test('a new list takes its colours from the cover image and records where they came from', async () => {
  const dir = sandbox();
  try {
    const link = 'https://open.spotify.com/album/37mwvUCrctINwVYeayXa7h';
    const { code, out } = await run(dir, [link, '--html', FIX('spotify-embed-album.html'), '--image', FIX('jpeg/base420.jpg'), '--key', 'bloodless_2']);
    assert.equal(code, 0, out);
    assert.match(out, /Colours taken from the cover/);
    const t = JSON.parse(readFileSync(join(dir, 'artist_data.json'), 'utf8')).samia.themes.bloodless_2;
    assert.deepEqual(t, { ...themeFromJpeg(readFileSync(FIX('jpeg/base420.jpg'))), cover: 'album/37mwvUCrctINwVYeayXa7h' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an unreadable cover falls back to Spotify's colour picks", () => {
  const source = parseEmbedHtml(readFileSync(FIX('spotify-embed-album.html'), 'utf8'));
  const { theme, note } = coverTheme(source, new Uint8Array([1, 2, 3]));
  assert.match(note, /Could not read the cover image/);
  assert.equal(theme.buttonColor, '#53535A');
  assert.equal(theme.cover, 'album/37mwvUCrctINwVYeayXa7h');
});

test('an artist link sets the artist colours, used by the discography list and lists without a cover', async () => {
  const dir = sandbox();
  try {
    const data = JSON.parse(readFileSync(join(dir, 'artist_data.json'), 'utf8'));
    delete data.samia.themes.honey;
    writeFileSync(join(dir, 'artist_data.json'), JSON.stringify(data, null, 2));
    const before = readFileSync(join(dir, 'SongListFactory.js'), 'utf8');
    const { code, out } = await run(dir, [
      'https://open.spotify.com/artist/1Uk1GyijF6fSfX4mWq5bfR', '--html', FIX('spotify-embed-artist.html'), '--image', FIX('jpeg/base444.jpg')
    ]);
    assert.equal(code, 0, out);
    assert.match(out, /artist photo/);
    assert.equal(readFileSync(join(dir, 'SongListFactory.js'), 'utf8'), before);
    const after = JSON.parse(readFileSync(join(dir, 'artist_data.json'), 'utf8'));
    assert.equal(after.samia.theme.cover, 'artist/1Uk1GyijF6fSfX4mWq5bfR');
    assert.deepEqual(after.samia.songs, data.samia.songs);
    const repo = await loadRepo(dir);
    assert.equal(repo.getList('samia_discography').theme.cover, 'artist/1Uk1GyijF6fSfX4mWq5bfR');
    assert.equal(repo.getList('honey').theme.cover, 'artist/1Uk1GyijF6fSfX4mWq5bfR');
    assert.notEqual(repo.getList('bloodless').theme.cover, 'artist/1Uk1GyijF6fSfX4mWq5bfR');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--theme-only redoes one list\'s colours and leaves its songs alone', async () => {
  const dir = sandbox();
  try {
    const before = JSON.parse(readFileSync(join(dir, 'artist_data.json'), 'utf8'));
    const args = ['https://open.spotify.com/album/37mwvUCrctINwVYeayXa7h', '--html', FIX('spotify-embed-album.html'), '--image', FIX('jpeg/prog420.jpg'), '--theme-only'];
    const { code, out } = await run(dir, args);
    assert.equal(code, 0, out);
    const after = JSON.parse(readFileSync(join(dir, 'artist_data.json'), 'utf8'));
    assert.deepEqual(after.samia.songs, before.samia.songs);
    assert.equal(after.samia.themes.bloodless.cover, 'album/37mwvUCrctINwVYeayXa7h');
    await assert.rejects(run(dir, [...args, '--key', 'nope']), /samia has no list "nope"/);
    await assert.rejects(run(dir, ['--file', FIX('jpeg/base444.jpg'), '--theme-only']), /needs a Spotify link/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--image needs a Spotify link, and --replace from a tracklist drops the old cover colours', async () => {
  const dir = sandboxWithFile();
  try {
    await assert.rejects(plain(dir, ['--artist', 'Samia', '--name', 'X', '--image', FIX('jpeg/base444.jpg')]), /--image needs a Spotify link/);
    const { code, out } = await plain(dir, ['--artist', 'Samia', '--name', 'Honey', '--replace']);
    assert.equal(code, 0, out);
    assert.match(out, /now uses the artist colours/);
    const data = JSON.parse(readFileSync(join(dir, 'artist_data.json'), 'utf8'));
    assert.ok(!Object.hasOwn(data.samia.themes, 'honey'));
    const repo = await loadRepo(dir);
    assert.equal(repo.getList('honey').theme.cover, data.samia.theme.cover);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
