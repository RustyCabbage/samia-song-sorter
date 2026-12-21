// The local add page's server (scripts/add-server.mjs), with Spotify's
// replies taken from tests/fixtures so no network is used.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { readFileSync, mkdtempSync, copyFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createAddServer, forPage } from '../scripts/add-server.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FIX = name => join(ROOT, 'tests', 'fixtures', name);
const ALBUM_ID = '37mwvUCrctINwVYeayXa7h';
const COVER = 'https://i.scdn.co/image/test-cover';

// The album fixture as a new artist's album, with a cover to read
const albumHtml = readFileSync(FIX('spotify-embed-album.html'), 'utf8')
  .replace(/"subtitle":"Samia"/g, '"subtitle":"Phoebe Bridgers"')
  .replace('"image":[]', `"image":[{"url":"${COVER}","maxWidth":300}]`);

let dir, server, port, fetches;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'add-server-'));
  copyFileSync(join(ROOT, 'artist_data.json'), join(dir, 'artist_data.json'));
  copyFileSync(join(ROOT, 'SongListFactory.js'), join(dir, 'SongListFactory.js'));
  writeFileSync(join(dir, 'index.html'), '<!DOCTYPE html><title>site</title>');
  writeFileSync(join(dir, '.env'), 'SECRET=1');
  fetches = [];
  server = createAddServer({
    root: dir,
    fetchHtml: async link => {
      fetches.push(`${link.type}/${link.id}`);
      if (link.id === 'B'.repeat(22)) throw new Error('getaddrinfo ENOTFOUND open.spotify.com');
      if (link.type === 'playlist') {
        return readFileSync(FIX('spotify-embed-playlist.html'), 'utf8')
          .replace('"trackList":', `"visualIdentity":{"image":[{"url":"${COVER}","maxWidth":300}]},"trackList":`);
      }
      return albumHtml;
    },
    fetchImage: async url => {
      assert.equal(url, COVER);
      return readFileSync(FIX('jpeg/base420.jpg'));
    }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
});

after(() => {
  server?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function call(path, { method = 'GET', body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1', port, path, method,
      headers: { host: `localhost:${port}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, type: res.headers['content-type'], text, json });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}
const post = (path, body, headers) => call(path, { method: 'POST', body, headers });
const link = `https://open.spotify.com/album/${ALBUM_ID}?si=abc`;

test('Look up shows the list, its cover colours and what the site already has', async () => {
  const r = await post('/api/lookup', { link });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.name, 'Bloodless');
  assert.equal(r.json.artist, 'Phoebe Bridgers');
  assert.equal(r.json.artistKnown, false);
  // Samia has a "bloodless" list, and keys are shared by all artists
  assert.equal(r.json.key, 'bloodless_phoebe_bridgers');
  assert.equal(r.json.keyUsedBy, 'Samia');
  assert.equal(r.json.songs.length, 13);
  assert.deepEqual(r.json.songs[0], { title: 'Biscuits Intro', ms: 15456 });
  assert.equal(r.json.theme.cover, `album/${ALBUM_ID}`);
  assert.match(r.json.themeNote, /from the cover/);
  assert.ok(r.json.artists.includes('Samia'));
});

test('Add writes the list with the songs left unticked left out, then the site shows it', async () => {
  await post('/api/lookup', { link });
  const before = fetches.length;
  const r = await post('/api/add', { link, artist: 'Phoebe Bridgers', name: 'Bloodless (test)', key: 'bloodless_pb', skip: ['Biscuits Intro'] });
  assert.equal(r.status, 200, r.text);
  assert.equal(fetches.length, before, 'Add read Spotify again instead of using the look-up');
  assert.equal(r.json.written, true);
  assert.equal(r.json.key, 'bloodless_pb');
  assert.equal(r.json.songs.length, 12);
  const data = JSON.parse(readFileSync(join(dir, 'artist_data.json'), 'utf8'));
  assert.equal(data.phoebe_bridgers.songs.bloodless_pb.length, 12);
  assert.ok(!data.phoebe_bridgers.songs.bloodless_pb.includes('Biscuits Intro'));
  assert.equal(data.phoebe_bridgers.themes.bloodless_pb.cover, `album/${ALBUM_ID}`);
  const repo = (await import(pathToFileURL(join(dir, 'SongListFactory.js')).href + `?v=${Math.random()}`)).songListRepo;
  assert.equal(repo.getList('bloodless_pb').name, 'Bloodless (test)');

  // Same key again: refused unless overwrite is ticked; the look-up shows it is taken
  const again = await post('/api/lookup', { link });
  assert.equal(again.json.artistKnown, true);
  const refused = await post('/api/add', { link, artist: 'Phoebe Bridgers', name: 'Bloodless (test)', key: 'bloodless_pb' });
  assert.equal(refused.status, 400);
  assert.match(refused.json.error, /already has a list "bloodless_pb"\. Tick "Overwrite" under More Options/);
  const replaced = await post('/api/add', { link, artist: 'Phoebe Bridgers', name: 'Bloodless (test)', key: 'bloodless_pb', replace: true });
  assert.equal(replaced.status, 200, replaced.text);
  assert.equal(replaced.json.songs.length, 13);
});

test('Only redo the colours changes the theme and not the songs', async () => {
  const path = join(dir, 'artist_data.json');
  const data = JSON.parse(readFileSync(path, 'utf8'));
  data.samia.themes.bloodless.backgroundColor = '#000000';
  writeFileSync(path, JSON.stringify(data, null, 2));
  const songs = data.samia.songs.bloodless;
  const r = await post('/api/add', { link, artist: 'Samia', key: 'bloodless', themeOnly: true });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.kind, 'list-theme');
  const after = JSON.parse(readFileSync(path, 'utf8'));
  assert.notEqual(after.samia.themes.bloodless.backgroundColor, '#000000');
  assert.deepEqual(after.samia.songs.bloodless, songs);
});

test('bad links and a failed fetch come back as plain messages', async () => {
  assert.match((await post('/api/lookup', { link: 'https://music.apple.com/x' })).json.error, /Not a Spotify/);
  assert.match((await post('/api/lookup', { link: `https://open.spotify.com/track/${ALBUM_ID}` })).json.error, /track links only show one song/);
  const down = await post('/api/lookup', { link: `https://open.spotify.com/album/${'B'.repeat(22)}` });
  assert.equal(down.status, 400);
  assert.match(down.json.error, /Could not reach Spotify/);
  assert.match((await post('/api/lookup', {})).json.error, /No link/);
  assert.equal((await post('/api/lookup', '{not json')).status, 400);
});

test('only this computer\'s own page can use the actions', async () => {
  assert.equal((await post('/api/lookup', { link }, { host: `evil.example:${port}` })).status, 403);
  assert.equal((await post('/api/lookup', { link }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await post('/api/lookup', { link }, { origin: `http://localhost:${port}` })).status, 200);
  assert.equal((await post('/api/lookup', JSON.stringify({ link }), { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await call('/api/lookup')).status, 405);
  assert.equal((await post('/api/lookup', { link: 'x'.repeat(70000) })).status, 413);
});

test('it serves the add page and the site, but no hidden files or files outside the folder', async () => {
  const page = await call('/add');
  assert.equal(page.status, 200);
  assert.match(page.text, /<title>Add a list/);
  assert.equal((await call('/')).text, '<!DOCTYPE html><title>site</title>');
  assert.match((await call('/artist_data.json')).type, /application\/json/);
  assert.equal((await call('/.env')).status, 404);
  assert.equal((await call('/%2e%2e/%2e%2e/etc/passwd')).status, 404);
  assert.equal((await call('/..%2f..%2fetc%2fpasswd')).status, 404);
  assert.equal((await call('/nope.js')).status, 404);
  // A decoded %5C is a path separator on Windows, so hidden files stay hidden
  assert.equal((await call('/a%5c..%5c.env')).status, 404);
  assert.equal((await call('/x%5c..%5cnode_modules%5cx')).status, 404);
  // An absolute path is caught by the outside-the-folder check alone
  assert.equal((await call('/%2fetc%2fpasswd')).status, 404);

});

test('a playlist with no typed key gets one made from the typed name and artist, like the command', async () => {
  const plink = `https://open.spotify.com/playlist/${'P'.repeat(22)}`;
  const look = await post('/api/lookup', { link: plink });
  assert.equal(look.status, 200, look.text);
  assert.equal(look.json.artist, '');
  // Samia already has "bloodless": the new list's key gets the artist added
  const r = await post('/api/add', { link: plink, artist: 'Lorde', name: 'Bloodless', key: '' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.artistKey, 'lorde');
  assert.equal(r.json.key, 'bloodless_lorde');
  // A changed name changes the key, as --name does
  const named = await post('/api/add', { link: plink, artist: 'Lorde', name: 'Live Set Test' });
  assert.equal(named.json.key, 'live_set_test');
  // Redoing the colours finds the list under its own key again
  const redo = await post('/api/add', { link: plink, artist: 'Lorde', name: 'Bloodless', themeOnly: true });
  assert.equal(redo.status, 200, redo.text);
  assert.equal(redo.json.key, 'bloodless_lorde');
});

test('messages that name command-line options are reworded for the page', () => {
  assert.equal(forPage('No tracklist found on the Spotify page. Spotify may have changed it; try --file instead.'),
    'No tracklist found on the Spotify page. Spotify may have changed it. For a pasted tracklist, run: npm run add -- --file tracks.txt');
  assert.equal(forPage('The Spotify page has no tracklist. Try --file instead.'),
    'The Spotify page has no tracklist. For a pasted tracklist, run: npm run add -- --file tracks.txt');
  assert.match(forPage('Say which artist this list goes under with --artist "Name".'), /in the Artist box\.$/);
  assert.doesNotMatch(forPage('samia already has a list "x". Use --replace to overwrite it, or --key to pick another key.'), /--/);
  assert.equal(forPage('The key "30" is only digits, so the site would list it first. Pick another key with --key, such as --key album_30.'),
    'The key "30" is only digits, so the site would list it first. Change the key under More Options, for example to album_30.');
});

test('Look up gives the cover colours for the picker, and Add takes colours changed by hand once they pass every bar', async () => {
  const look = await post('/api/lookup', { link });
  assert.ok(look.json.palette.length >= 2, 'no cover colours');
  assert.ok(look.json.palette.every(c => /^#[0-9A-F]{6}$/.test(c)));
  const { colourChoices } = await import('../scripts/cover-theme.mjs');
  const pick = colourChoices(look.json.theme, 'button', look.json.palette).shades.find(c => c.ok);
  assert.ok(pick, 'no shade of the button passes');
  const r = await post('/api/add', { link, artist: 'Phoebe Bridgers', name: 'Hand colours', key: 'hand_colours', theme: pick.theme });
  assert.equal(r.status, 200, r.text);
  // Not a git folder: nothing to commit, and the add still works
  assert.deepEqual(r.json.commitFiles, []);
  const saved = JSON.parse(readFileSync(join(dir, 'artist_data.json'), 'utf8')).phoebe_bridgers.themes.hand_colours;
  assert.equal(saved.buttonColor, pick.theme.buttonColor);
  assert.equal(saved.buttonTextColor, pick.theme.buttonTextColor);
  // The backdrop colours and the cover link are the cover's, whatever is sent
  assert.deepEqual(saved.meshColors, look.json.theme.meshColors);
  assert.equal(saved.cover, `album/${ALBUM_ID}`);

  // Unreadable colours are refused and nothing is written
  await post('/api/lookup', { link });
  const bad = await post('/api/add', { link, artist: 'Phoebe Bridgers', name: 'Bad colours', key: 'bad_colours', theme: { ...look.json.theme, textColor: look.json.theme.backgroundColor } });
  assert.equal(bad.status, 400);
  assert.match(bad.json.error, /Those colours do not work: the text does not reach 4\.5 on the page/);
  const notHex = await post('/api/add', { link, artist: 'Phoebe Bridgers', name: 'Bad colours', key: 'bad_colours', theme: { ...look.json.theme, buttonColor: 'red; x' } });
  assert.match(notHex.json.error, /not #RRGGBB/);
  assert.equal(JSON.parse(readFileSync(join(dir, 'artist_data.json'), 'utf8')).phoebe_bridgers.songs.bad_colours, undefined);
});

test('Colours from another cover: any link gives its colours and thumbnail once, and Add keeps that cover', async () => {
  const playlist = 'https://open.spotify.com/playlist/37i9dQZF1DX0XUsuxWHRQd';
  const before = fetches.length;
  const r = await post('/api/cover', { link: playlist });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.cover, 'playlist/37i9dQZF1DX0XUsuxWHRQd');
  assert.equal(r.json.kind, 'playlist cover');
  assert.ok(r.json.name);
  assert.match(r.json.image, /^data:image\/jpeg;base64,\/9j\//);
  assert.equal(r.json.theme.cover, r.json.cover);
  assert.ok(r.json.palette.length >= 2);
  // Asked again (the page's cover tiles), Spotify is not read again
  await post('/api/cover', { link: `${playlist}?si=x` });
  assert.equal(fetches.length, before + 1);
  // A bad link or a failed read is a plain message
  assert.match((await post('/api/cover', { link: 'not a link' })).json.error, /Spotify/);
  assert.equal((await post('/api/cover', { link: `https://open.spotify.com/album/${'B'.repeat(22)}` })).status, 400);

  // Add the album in the playlist's colours: its backdrop and cover link are saved
  const look = await post('/api/lookup', { link });
  assert.equal(look.json.colourSource.cover, `album/${ALBUM_ID}`);
  assert.equal(look.json.colourSource.kind, 'album cover');
  assert.equal(look.json.colourSource.artist, 'Phoebe Bridgers');
  assert.match(look.json.colourSource.image, /^data:image\/jpeg;base64,/);
  // Both fixtures share one image, so the backdrop colours sent are
  // reordered: the saved ones must be the ones sent, not the album's
  const mesh = [...r.json.theme.meshColors].reverse();
  assert.notDeepEqual(mesh, look.json.theme.meshColors);
  const add = await post('/api/add', { link, artist: 'Phoebe Bridgers', name: 'Other cover', key: 'other_cover', theme: { ...r.json.theme, meshColors: mesh } });
  assert.equal(add.status, 200, add.text);
  const saved = JSON.parse(readFileSync(join(dir, 'artist_data.json'), 'utf8')).phoebe_bridgers.themes.other_cover;
  assert.equal(saved.cover, 'playlist/37i9dQZF1DX0XUsuxWHRQd');
  assert.deepEqual(saved.meshColors, mesh);
  assert.equal(saved.backgroundColor, r.json.theme.backgroundColor);
});

test('Edit a list: the lists come from the files, and edits are written and checked', async () => {
  const lists = await post('/api/lists', {});
  assert.equal(lists.status, 200, lists.text);
  const lorde = lists.json.artists.find(a => a.key === 'lorde');
  assert.ok(lorde.lists.some(l => l.key === 'virgin'));
  const songs = lorde.lists.find(l => l.key === 'virgin').songs;
  const r = await post('/api/edit', { artistKey: 'lorde', key: 'virgin', name: 'Virgin', songs: [...songs].reverse() });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.summary, 'Saved Virgin: new order.');
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'artist_data.json'), 'utf8')).lorde.songs.virgin, [...songs].reverse());
  // Not a git folder: nothing to commit
  assert.deepEqual(r.json.commitFiles, []);
  const bad = await post('/api/edit', { artistKey: '__proto__', key: 'toString', songs: ['a', 'b'] });
  assert.equal(bad.status, 400);
  assert.match(bad.json.error, /No list/);
  const twice = await post('/api/discography', { artistKey: 'lorde', items: [{ album: 'virgin' }, { song: songs[0] }] });
  assert.match(twice.json.error, /has a song twice/);
  // Other sites still can't drive it
  assert.equal((await post('/api/edit', { artistKey: 'lorde' }, { origin: 'https://evil.example' })).status, 403);
});

test('a list named in digits gets a key with a word in front; a typed one is refused', async () => {
  const typed = await post('/api/add', { link, artist: 'Phoebe Bridgers', name: '30', key: '30' });
  assert.equal(typed.status, 400);
  assert.match(typed.json.error, /only digits.*under More Options, for example to album_30\./);
  const r = await post('/api/add', { link, artist: 'Phoebe Bridgers', name: '30' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.key, 'album_30');
});
