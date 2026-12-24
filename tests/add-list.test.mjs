import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, copyFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { themeFromJpeg } from '../scripts/cover-theme.mjs';
import {
  parseSpotifyLink, parseEmbedHtml, cleanLine, tracksFromText, makeKey, buildSongList, themeFromColors, coverTheme, fetchCover, main,
  decodeText, addFromSource, listKey, artistKeyFor
} from '../scripts/add-list.mjs';
import { commitMessage } from '../scripts/add-git.mjs';
import { contrastRatio } from '../MeshColors.js';
import { themeBarFailures } from './theme-bars.mjs';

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

test("Spotify's colour picks become a full theme that meets every bar", () => {
  const t = themeFromColors({
    backgroundBase: { red: 83, green: 83, blue: 90 },
    backgroundTintedBase: { red: 50, green: 50, blue: 57 },
    textBase: { red: 255, green: 255, blue: 255 }
  });
  // Page and text are Spotify's; the button (#53535A, 1.67 on the page) is
  // made lighter until it stands out
  assert.equal(t.backgroundColor, '#323239');
  assert.equal(t.textColor, '#FFFFFF');
  assert.ok(contrastRatio(t.buttonColor, '#323239') >= 2, t.buttonColor);
  // Pinned, so a change to how the picks are adjusted shows up here
  assert.equal(t.buttonColor, '#5F5F67');
  assert.equal(t.buttonHoverColor, '#4E4E54');
  assert.deepEqual(Object.keys(t).sort(), ['backgroundColor', 'buttonColor', 'buttonHoverColor', 'buttonTextColor', 'textColor']);
  assert.deepEqual(themeBarFailures(t), []);
  assert.equal(themeFromColors(null), null);
});

// The checks tests/artist-data.test.mjs runs on every theme in the data
const COVER = /^(album|playlist|artist)\/[A-Za-z0-9]{22}$/;
function dataTestFailures(t) {
  const f = [];
  if (!COVER.test(t.cover ?? '')) f.push(`cover ${t.cover}`);
  if (!(contrastRatio(t.buttonTextColor, t.buttonColor) >= 4.5)) f.push('button text on button');
  if (!(contrastRatio(t.buttonTextColor, t.buttonHoverColor) >= 4.5)) f.push('button text on hover');
  if (!(contrastRatio(t.buttonColor, t.backgroundColor) >= 2)) f.push('button on page');
  return f;
}

test("the fallback theme from each fixture's colour picks passes the data test and every bar", () => {
  for (const f of ['spotify-embed-album.html', 'spotify-embed-artist.html']) {
    const source = parseEmbedHtml(readFileSync(FIX(f), 'utf8'));
    const link = { type: source.type, id: source.id };
    for (const bytes of [null, new Uint8Array([1, 2, 3])]) {
      const { theme } = coverTheme(source, bytes, link);
      assert.ok(theme, f);
      assert.deepEqual(dataTestFailures(theme), [], f);
      assert.deepEqual(themeBarFailures(theme), [], f);
    }
  }
  // Spotify picks that break every bar as given are still fixed
  const harsh = { backgroundBase: { red: 120, green: 120, blue: 120 }, backgroundTintedBase: { red: 128, green: 128, blue: 128 }, textBase: { red: 140, green: 140, blue: 140 } };
  const t = themeFromColors(harsh);
  assert.deepEqual(themeBarFailures(t), []);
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
    // No cover image in the page, so Spotify's colour picks, made to pass the bars
    const written = data.phoebe_bridgers.themes.pb_bloodless;
    assert.deepEqual(written, { ...themeFromColors(parseEmbedHtml(html).colors), cover: 'album/37mwvUCrctINwVYeayXa7h' });
    assert.deepEqual(dataTestFailures(written), []);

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
      '--artist', 'Samia', '--name', "sam's Road Trip"
    ]);
    assert.equal(code, 0);
    const data = JSON.parse(readFileSync(join(dir, 'artist_data.json'), 'utf8'));
    assert.deepEqual(data.samia.songs.sams_road_trip, ['Pool', 'Ribs', 'Kid Krow Intro']);
    const repo = await loadRepo(dir);
    assert.equal(repo.getList('sams_road_trip').name, "sam's Road Trip");
    assert.ok(repo.getListsByArtist('Samia').some(l => l.id === 'sams_road_trip'));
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
    await assert.rejects(plain(dir, ['--artist', 'Samia', '--name', 'Mix', '--key', 'constructor']), /Invalid key/);
    await assert.rejects(plain(dir, ['--artist', 'Samia', '--name', 'Mix', '--key', 'my key']), /Invalid key/);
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
  const { theme, note } = coverTheme(source, new Uint8Array([1, 2, 3]), { type: 'album', id: '37mwvUCrctINwVYeayXa7h' });
  assert.match(note, /Could not read the cover image/);
  assert.equal(theme.buttonColor, themeFromColors(source.colors).buttonColor);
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

// A cover JPEG whose header declares 65535x65535: refused at once, and the
// list still gets Spotify's colour picks.
test('a cover JPEG with a huge declared size falls back to the colour picks within 2 seconds', async () => {
  const dir = sandbox();
  try {
    const jpg = Buffer.from(readFileSync(FIX('jpeg/base444.jpg')));
    const sof = jpg.indexOf(Buffer.from([0xFF, 0xC0]));
    jpg.writeUInt16BE(65535, sof + 5); jpg.writeUInt16BE(65535, sof + 7);
    writeFileSync(join(dir, 'huge.jpg'), jpg);
    const t0 = Date.now();
    const { code, out } = await run(dir, ['https://open.spotify.com/album/37mwvUCrctINwVYeayXa7h', '--html', FIX('spotify-embed-album.html'),
      '--image', join(dir, 'huge.jpg'), '--key', 'bloodless_2']);
    assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0} ms`);
    assert.equal(code, 0, out);
    assert.match(out, /Could not read the cover image \(.*4096.*\); used Spotify's colour picks/);
    const t = JSON.parse(readFileSync(join(dir, 'artist_data.json'), 'utf8')).samia.themes.bloodless_2;
    assert.deepEqual(dataTestFailures(t), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a tracklist saved as UTF-16 (Notepad "Unicode") is read by its byte order mark', async () => {
  const le = Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from('1. Pool\r\n2. Ribs\r\n', 'utf16le')]);
  const be = Buffer.from(Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from('Pool\nRibs\n', 'utf16le')]).swap16());
  assert.equal(decodeText(le), '1. Pool\r\n2. Ribs\r\n');
  assert.equal(decodeText(be), 'Pool\nRibs\n');
  assert.equal(decodeText(Buffer.from('﻿Pool\n', 'utf8')), 'Pool\n');
  const dir = sandbox();
  try {
    writeFileSync(join(dir, 't.txt'), le);
    const { code, out } = await run(dir, ['--file', join(dir, 't.txt'), '--artist', 'Samia', '--name', 'Utf Sixteen']);
    assert.equal(code, 0, out);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'artist_data.json'), 'utf8')).samia.songs.utf_sixteen, ['Pool', 'Ribs']);
    // UTF-16 with no byte order mark reads as names full of NUL characters: refused, nothing written
    const before = readFileSync(join(dir, 'artist_data.json'), 'utf8');
    writeFileSync(join(dir, 'nobom.txt'), Buffer.from('Pool\nRibs\n', 'utf16le'));
    await assert.rejects(run(dir, ['--file', join(dir, 'nobom.txt'), '--artist', 'Samia', '--name', 'No Bom']), /control character/);
    assert.equal(readFileSync(join(dir, 'artist_data.json'), 'utf8'), before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a song name holding a control character is refused with a clear message', () => {
  assert.throws(() => buildSongList([{ title: 'Pool' }, { title: 'Ri\u0000bs' }]), /"Ri\\u0000bs".*control character/);
  assert.throws(() => buildSongList([{ title: 'Bell\u0007' }, { title: 'Two' }]), /control character/);
  // Tabs and line breaks are only spaces
  assert.deepEqual(buildSongList([{ title: 'Line\nbreak' }, { title: 'Tab\there' }]).songs, ['Line break', 'Tab here']);
});

test('names that only look different count as repeats, and are written in composed form', () => {
  const r = buildSongList([
    { title: 'Café' }, { title: 'Café' }, { title: 'Pool' }, { title: 'Pool​' },
    { title: '﻿Ribs' }, { title: 'Ri‍bs' }, { title: 'Fit‌n' }, { title: 'Näive' }
  ], ['ribs​']);
  assert.deepEqual(r.songs, ['Café', 'Pool', 'Fitn', 'Näive']);
  assert.deepEqual(r.repeats, ['Café', 'Pool']);
  assert.deepEqual(r.skipped, ['Ribs', 'Ribs']);
  assert.deepEqual(r.unmatched, []);
});

test('a Spotify page cut off mid-tracklist, or with "</script>" in a title, gives the usual message', () => {
  const html = readFileSync(FIX('spotify-embed-album.html'), 'utf8');
  const cut = html.slice(0, html.indexOf('"trackList"') + 200) + '</script></body></html>';
  assert.throws(() => parseEmbedHtml(cut), /^Error: The Spotify page could not be read\. .*try --file instead\.$/);
  const script = html.replace('"title":"Biscuits Intro"', '"title":"A </script> B"');
  assert.notEqual(script, html);
  assert.throws(() => parseEmbedHtml(script), /The Spotify page could not be read\. .*try --file instead\./);
});

test('the cover is recorded from the link typed, and a theme is never written without one', async () => {
  const dir = sandbox();
  try {
    const link = 'https://open.spotify.com/album/37mwvUCrctINwVYeayXa7h';
    const html = readFileSync(FIX('spotify-embed-album.html'), 'utf8');
    const page = (id, name) => {
      const p = join(dir, name);
      writeFileSync(p, html.replace('"id":"37mwvUCrctINwVYeayXa7h"', id === null ? '"idx":"gone"' : `"id":${JSON.stringify(id)}`));
      return p;
    };
    assert.notEqual(page(null, 'x.html') && readFileSync(join(dir, 'x.html'), 'utf8'), html);
    for (const [id, key] of [[null, 'no_id'], ['AAAAAAAAAAAAAAAAAAAAAA', 'other_id'], ['bad id!', 'bad_id']]) {
      const { code, out } = await run(dir, [link, '--html', page(id, `${key}.html`), '--image', FIX('jpeg/base420.jpg'), '--key', key]);
      assert.equal(code, 0, out);
      const t = JSON.parse(readFileSync(join(dir, 'artist_data.json'), 'utf8')).samia.themes[key];
      assert.equal(t.cover, 'album/37mwvUCrctINwVYeayXa7h', key);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // With neither a link id nor a page id there is no cover, so no theme
  const source = { ...parseEmbedHtml(readFileSync(FIX('spotify-embed-album.html'), 'utf8')), id: '' };
  const { theme, note } = coverTheme(source, readFileSync(FIX('jpeg/base420.jpg')), null);
  assert.equal(theme, null);
  assert.match(note, /no colours set/i);
  // The page's id is used when no link is given, if it is a valid id
  assert.equal(coverTheme({ ...source, id: '37mwvUCrctINwVYeayXa7h' }, null, null).theme.cover, 'album/37mwvUCrctINwVYeayXa7h');
});

// The add page's "Where it shows" ticks
test('an added list can go only inside the discography, at its end', async () => {
  const dir = sandbox();
  const source = { type: 'playlist', name: 'Early Demos', artist: '', tracks: [{ title: 'Demo One', ms: 200000 }, { title: 'Demo Two', ms: 200000 }] };
  const add = opts => addFromSource({ source, link: null, theme: null, themeNote: '', opts: { artist: 'Samia', ...opts }, root: dir });
  try {
    // A song the discography already has is refused before anything is written
    const clash = { ...source, tracks: [...source.tracks, { title: 'Desperado', ms: 200000 }] };
    const dataBefore = readFileSync(join(dir, 'artist_data.json'), 'utf8');
    await assert.rejects(addFromSource({ source: clash, link: null, theme: null, themeNote: '', opts: { artist: 'Samia', shown: false, inDiscography: true }, root: dir }),
      /has a song twice: Desperado/);
    assert.equal(readFileSync(join(dir, 'artist_data.json'), 'utf8'), dataBefore);

    const r = await add({ shown: false, inDiscography: true });
    assert.deepEqual(r.placed, ['added to the discography', 'hidden from the picker']);
    assert.match(r.notes.join(' '), /Shown only inside the Samia Discography, at the end\. Move it into place under Edit a List\./);
    assert.ok(!r.notes.some(n => /hand-built discography/.test(n)));
    assert.equal(commitMessage(r), 'Add Early Demos by Samia (added to the discography, hidden from the picker)');
    const repo = await loadRepo(dir);
    assert.ok(!repo.getListsByArtist('Samia').some(l => l.id === 'early_demos'));
    assert.deepEqual(repo.getList('samia_discography').songs.slice(-2), ['Demo One', 'Demo Two']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an added list with both ticks off stays in the data only; an artist with no discography cannot take one', async () => {
  const dir = sandbox();
  const source = { type: 'playlist', name: 'Early Demos', artist: '', tracks: [{ title: 'Demo One', ms: 200000 }, { title: 'Demo Two', ms: 200000 }] };
  try {
    await assert.rejects(addFromSource({ source, link: null, theme: null, themeNote: '', opts: { artist: 'Lorde', inDiscography: true }, root: dir }),
      /Lorde has no discography list yet/);
    // A new artist whose only list is hidden would have nothing on the site
    await assert.rejects(addFromSource({ source, link: null, theme: null, themeNote: '', opts: { artist: 'Someone New', shown: false }, root: dir }),
      /leave Someone New with nothing on the site/);
    const r = await addFromSource({ source, link: null, theme: null, themeNote: '', opts: { artist: 'Lorde', shown: false, inDiscography: false }, root: dir });
    assert.match(r.notes.join(' '), /Not on the site/);
    const repo = await loadRepo(dir);
    assert.ok(!repo.getListsByArtist('Lorde').some(l => l.id === 'early_demos'));
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'artist_data.json'), 'utf8')).lorde.songs.early_demos, ['Demo One', 'Demo Two']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Adds these songs as the add page does, from an album of that name
function addSongs(dir, titles, { artist = 'Lorde', name = 'New One', ...opts } = {}) {
  const source = { type: 'album', id: 'A'.repeat(22), name, artist, tracks: titles.map(title => ({ title, ms: 200000 })), colors: null, image: null };
  return addFromSource({ source, link: { type: 'album', id: 'A'.repeat(22) }, theme: null, themeNote: '', opts: { skip: [], ...opts }, root: dir });
}
// The site as these files stand now. An imported JSON file is cached by its
// path, so a second load from one folder would see the old data.
async function loadNow(dir) {
  const copy = sandbox();
  try {
    for (const f of ['artist_data.json', 'SongListFactory.js']) copyFileSync(join(dir, f), join(copy, f));
    return await loadRepo(copy);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}
const files = dir => ['artist_data.json', 'SongListFactory.js'].map(f => readFileSync(join(dir, f), 'utf8'));

test('a list name holding "$" is saved as typed, for a new list and a replaced one', async () => {
  for (const name of ["Big $'s", 'A $& B', 'Cash $$ Only', 'Then $` Now']) {
    const dir = sandbox();
    try {
      // A new line in the album name map, then the same line replaced
      const { key } = await addSongs(dir, ['x1', 'x2'], { name });
      assert.equal((await loadNow(dir)).getList(key).name, name);
      await addSongs(dir, ['x1', 'x2'], { name: 'First Name', key: 'typed', replace: true });
      await addSongs(dir, ['x1', 'x2'], { name, key: 'typed', replace: true });
      assert.equal((await loadNow(dir)).getList('typed').name, name);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('Add and --replace refuse to put a song in the discography twice, and write nothing', async () => {
  const dir = sandbox();
  try {
    const { samia } = JSON.parse(files(dir)[0]);
    const songs = [...samia.songs.honey, samia.songs.bloodless[0]];
    const twice = new RegExp(`The discography has a song twice: ${samia.songs.bloodless[0]}\\. Leave them out`);
    const before = files(dir);
    const replace = { artist: 'Samia', name: 'Honey', key: 'honey', replace: true };
    // Without the page's ticks, and with them sent
    await assert.rejects(addSongs(dir, songs, replace), twice);
    await assert.rejects(addSongs(dir, songs, { ...replace, shown: true, inDiscography: true }), twice);
    await assert.rejects(addSongs(dir, songs, { ...replace, dryRun: true }), twice);
    assert.deepEqual(files(dir), before);
    // Taking the list out of the discography in the same step leaves no repeat
    await addSongs(dir, songs, { ...replace, inDiscography: false });

    // A repeat already in the discography does not block other changes
    const factory = join(dir, 'SongListFactory.js');
    const text = readFileSync(factory, 'utf8');
    writeFileSync(factory, text.replace('"Cinder Block"', '"Cinder Block",\n    "Cinder Block"'));
    assert.notEqual(readFileSync(factory, 'utf8'), text);
    await addSongs(dir, ['x1', 'x2'], { artist: 'Samia', name: 'Demos' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a name of only digits gets a key with a word in front, so it lists in order', async () => {
  assert.equal(listKey('30'), 'album_30');
  assert.equal(listKey('1989 (Live)'), '1989_live');
  assert.equal(artistKeyFor('311'), 'artist_311');
  const dir = sandbox();
  try {
    await addSongs(dir, ['a', 'b'], { artist: 'Adele', name: 'Zeta' });
    const r = await addSongs(dir, ['c', 'd'], { artist: 'Adele', name: '30' });
    assert.equal(r.key, 'album_30');
    const repo = await loadNow(dir);
    assert.deepEqual(repo.getListsByArtist('Adele').map(l => l.name), ['30', 'Zeta']);

    // Typed by hand it is refused, with a key that works
    const before = files(dir);
    await assert.rejects(addSongs(dir, ['e', 'f'], { artist: 'Adele', name: '25', key: '25' }), /only digits.*--key album_25\./);
    assert.deepEqual(files(dir), before);

    // An artist named in digits keeps their first list when a second is added
    await addSongs(dir, ['a', 'b'], { artist: '311', name: 'One' });
    await addSongs(dir, ['c', 'd'], { artist: '311', name: 'Two' });
    const data = JSON.parse(files(dir)[0]);
    assert.deepEqual(Object.keys(data.artist_311.songs), ['one', 'two']);
    assert.equal(data['311'], undefined);
    assert.equal((await loadNow(dir)).getList('two').artist, '311');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a song name holding " > " is refused when added or edited, but can be skipped', async () => {
  const { buildSongList } = await import('../scripts/add-list.mjs');
  const { planEdit } = await import('../scripts/edit-list.mjs');
  const tracks = [{ title: 'A > B' }, { title: 'C' }, { title: 'D' }];
  assert.throws(() => buildSongList(tracks), /The song name "A > B" has " > " in it/);
  assert.deepEqual(buildSongList(tracks, ['A > B']).songs, ['C', 'D']);
  const [data, factory] = ['artist_data.json', 'SongListFactory.js'].map(f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));
  assert.throws(() => planEdit(data, factory, { artistKey: 'lorde', key: 'melodrama', songs: ['A > B', 'C'] }), /has " > " in it/);
});

test('an edit is not refused for a repeat the discography already had', async () => {
  const { planEdit } = await import('../scripts/edit-list.mjs');
  const [text, factory] = ['artist_data.json', 'SongListFactory.js'].map(f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));
  const data = JSON.parse(text);
  data.samia.songs.honey.push(data.samia.songs.bloodless[0]);
  const songs = [...data.samia.songs.scout].reverse();
  assert.match(planEdit(JSON.stringify(data), factory, { artistKey: 'samia', key: 'scout', songs }).summary, /new order/);
});
