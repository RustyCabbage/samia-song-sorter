import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseMusicLink, songsFromLink, LinkError } from '../LinkImport.js';
import { handle, readEmbed } from '../relay/spotify-relay.js';
import { parseEmbedHtml } from '../scripts/add-list.mjs';

const ID = '37mwvUCrctINwVYeayXa7h';
const fixture = name => readFileSync(new URL(`./fixtures/spotify-embed-${name}.html`, import.meta.url), 'utf8');

test('links from the three services are read', () => {
  const cases = {
    [`https://open.spotify.com/album/${ID}?si=abc&x=1`]: ['spotify', 'album', ID],
    [`open.spotify.com/intl-de/playlist/${ID}`]: ['spotify', 'playlist', ID],
    [`spotify:album:${ID}`]: ['spotify', 'album', ID],
    'https://music.apple.com/ca/album/honey/1696656568?i=1696656569': ['apple', 'album', '1696656568'],
    'https://music.apple.com/us/album/1696656568': ['apple', 'album', '1696656568'],
    'https://www.deezer.com/en/playlist/908622995': ['deezer', 'playlist', '908622995'],
    'deezer.com/album/302127': ['deezer', 'album', '302127']
  };
  for (const [link, [service, type, id]] of Object.entries(cases)) {
    const parsed = parseMusicLink(link);
    assert.deepEqual([parsed.service, parsed.type, parsed.id], [service, type, id], link);
  }
});

test('links that cannot be read say why', () => {
  for (const link of ['', 'hello', `https://open.spotify.com/track/${ID}`, 'https://open.spotify.com.evil.test/album/' + ID,
    'https://music.apple.com/us/playlist/x/pl.123', 'https://spotify.link/abc', 'https://youtube.com/playlist?list=1']) {
    assert.throws(() => parseMusicLink(link), LinkError, link);
  }
});

test('Apple Music tracks come back in disc and track order', async () => {
  const fetchJson = async () => ({ results: [
    { wrapperType: 'collection', collectionName: 'Honey' },
    { wrapperType: 'track', kind: 'song', discNumber: 2, trackNumber: 1, trackName: 'C' },
    { wrapperType: 'track', kind: 'song', discNumber: 1, trackNumber: 2, trackName: 'B' },
    { wrapperType: 'track', kind: 'music-video', discNumber: 1, trackNumber: 3, trackName: 'video' },
    { wrapperType: 'track', kind: 'song', discNumber: 1, trackNumber: 1, trackName: 'A' }
  ] });
  const found = await songsFromLink('music.apple.com/us/album/x/1', { fetchJson });
  assert.deepEqual([found.name, found.songs], ['Honey', ['A', 'B', 'C']]);
});

test('Deezer follows its pages, and only to its own address', async () => {
  const asked = [];
  const jsonp = async url => {
    asked.push(url);
    if (!url.includes('/tracks')) return { title: 'Mix' };
    return url.includes('index=') ? { data: [{ title: 'B' }], next: 'https://evil.test/x' }
      : { data: [{ title: 'A' }], next: 'https://api.deezer.com/playlist/5/tracks?index=1' };
  };
  const found = await songsFromLink('deezer.com/playlist/5', { jsonp });
  assert.deepEqual([found.name, found.songs], ['Mix', ['A', 'B']]);
  assert.equal(asked.length, 3);
});

test('Spotify goes through the relay, and says so when there is none', async () => {
  await assert.rejects(songsFromLink(`spotify:album:${ID}`, { relay: '' }), /aren't set up/);
  const fetchJson = async url => {
    assert.equal(url, `https://relay.test?type=album&id=${ID}`);
    return { name: 'N', songs: ['a', 'b'] };
  };
  assert.deepEqual((await songsFromLink(`spotify:album:${ID}`, { fetchJson, relay: 'https://relay.test' })).songs, ['a', 'b']);
});

test('a failed request or an empty list is a LinkError', async () => {
  const fail = async () => { throw new Error('offline'); };
  await assert.rejects(songsFromLink('music.apple.com/us/album/x/1', { fetchJson: fail }), LinkError);
  await assert.rejects(songsFromLink('music.apple.com/us/album/x/1', { fetchJson: async () => ({ results: [] }) }), /No songs/);
});

test('the relay reads an embed page as the add command does', () => {
  for (const name of ['album', 'playlist']) {
    const html = fixture(name);
    const here = parseEmbedHtml(html);
    const there = readEmbed(html);
    assert.equal(there.name, here.name);
    assert.deepEqual(there.songs, here.tracks.map(t => t.title));
  }
  assert.equal(readEmbed('<html></html>'), null);
});

test('the relay answers only the site, for a checked id, from Spotify alone', async () => {
  const asked = [];
  const page = async url => { asked.push(url); return new Response(fixture('album')); };
  const call = (query, origin = 'https://rustycabbage.github.io') =>
    handle(new Request(`https://relay.test/${query}`, { headers: { Origin: origin } }), page);

  const good = await call(`?type=album&id=${ID}`);
  assert.equal(good.status, 200);
  assert.equal(good.headers.get('Access-Control-Allow-Origin'), 'https://rustycabbage.github.io');
  assert.ok((await good.json()).songs.length > 1);
  assert.equal((await call(`?type=album&id=${ID}`, 'http://localhost:8000')).status, 200);
  assert.deepEqual(asked, Array(2).fill(`https://open.spotify.com/embed/album/${ID}`));

  assert.equal((await call(`?type=album&id=${ID}`, 'https://evil.test')).status, 403);
  assert.equal((await call(`?type=artist&id=${ID}`)).status, 400);
  assert.equal((await call('?type=album&id=../x')).status, 400);
  assert.equal(asked.length, 2);
  const broken = await handle(new Request(`https://relay.test/?type=album&id=${ID}`, { headers: { Origin: 'https://rustycabbage.github.io' } }),
    async () => new Response('no', { status: 404 }));
  assert.equal(broken.status, 502);
});
