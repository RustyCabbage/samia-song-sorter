// Song names from a Spotify, Apple Music or Deezer link. No DOM: the two ways
// of asking another site are passed in, so tests run it in Node.
//
// - Apple Music: Apple's lookup service, which any page may read. Albums only.
// - Deezer: its public API, which a page can read only as a script (JSONP).
// - Spotify: a page may not read Spotify's tracklist page, so a small relay
//   does (relay/spotify-relay.js, docs/spotify-relay.md).
export const SPOTIFY_RELAY = 'https://song-sorter-relay.rustycabbage.workers.dev/';

const MAX_PAGES = 10;

export class LinkError extends Error {}

const BAD_LINK = 'That link isn\'t one the page can read. Paste the full address of an album or playlist.';

/** {service, type, id, country} for a link the page can read; else throws */
export function parseMusicLink(text) {
  const link = String(text ?? '').trim();
  let match = link.match(/^spotify:(album|playlist):([A-Za-z0-9]{22})$/);
  if (match) return {service: 'spotify', type: match[1], id: match[2]};

  let url;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(link) ? link : `https://${link}`);
  } catch (e) {
    throw new LinkError(BAD_LINK);
  }
  const host = url.hostname.replace(/^www\./, '');
  const path = url.pathname;

  if (host === 'open.spotify.com' || host === 'play.spotify.com') {
    match = path.match(/^\/(?:intl-[\w-]+\/)?(?:embed\/)?(album|playlist)\/([A-Za-z0-9]{22})\/?$/);
    if (match) return {service: 'spotify', type: match[1], id: match[2]};
  } else if (host === 'music.apple.com') {
    if (/\/playlist\//.test(path)) {
      throw new LinkError('Apple Music playlists can\'t be read. Use an album link, or paste the song names.');
    }
    match = path.match(/^(?:\/([a-z]{2}))?\/album\/(?:[^/]+\/)?(\d+)\/?$/i);
    if (match) return {service: 'apple', type: 'album', id: match[2], country: (match[1] ?? 'us').toLowerCase()};
  } else if (host === 'deezer.com') {
    match = path.match(/^(?:\/[a-z]{2})?\/(album|playlist)\/(\d+)\/?$/i);
    if (match) return {service: 'deezer', type: match[1].toLowerCase(), id: match[2]};
  } else if (host === 'spotify.link' || host === 'link.deezer.com' || host === 'deezer.page.link') {
    throw new LinkError('Short links can\'t be read. Open it, then copy the address of the album or playlist.');
  }
  throw new LinkError(BAD_LINK);
}

const NOTHING = 'No songs found at that link. It may be private or removed.';

async function apple({id, country}, {fetchJson}) {
  const data = await fetchJson(`https://itunes.apple.com/lookup?id=${id}&entity=song&limit=200&country=${country}`);
  const results = data?.results ?? [];
  const tracks = results.filter(r => r.wrapperType === 'track' && r.kind === 'song')
    .sort((a, b) => (a.discNumber - b.discNumber) || (a.trackNumber - b.trackNumber));
  return {name: results.find(r => r.wrapperType === 'collection')?.collectionName, songs: tracks.map(t => t.trackName)};
}

async function deezer({type, id}, {jsonp}) {
  const base = `https://api.deezer.com/${type}/${id}`;
  const info = await jsonp(base);
  const songs = [];
  let next = `${base}/tracks?limit=100`;
  for (let page = 0; next && page < MAX_PAGES; page++) {
    const data = await jsonp(next);
    if (data?.error) throw new LinkError(NOTHING);
    songs.push(...(data?.data ?? []).map(t => t.title));
    // Only ever follow Deezer's own address
    next = data?.next?.startsWith('https://api.deezer.com/') ? data.next : null;
  }
  return {name: info?.title, songs};
}

async function spotify({type, id}, {fetchJson, relay}) {
  if (!relay) throw new LinkError('Spotify links aren\'t set up yet. Paste the song names instead.');
  const data = await fetchJson(`${relay}?type=${type}&id=${id}`);
  return {name: data?.name, songs: data?.songs ?? [], capped: Boolean(data?.capped)};
}

const SERVICES = {apple, deezer, spotify};

/**
 * {name, songs, capped} for the link. Throws a LinkError with words for the
 * page when the link can't be read.
 */
export async function songsFromLink(text, {fetchJson, jsonp, relay = SPOTIFY_RELAY}) {
  const link = parseMusicLink(text);
  let found;
  try {
    found = await SERVICES[link.service](link, {fetchJson, jsonp, relay});
  } catch (e) {
    if (e instanceof LinkError) throw e;
    throw new LinkError('Couldn\'t get the songs. Try again, or paste the song names.');
  }
  const songs = found.songs.filter(s => typeof s === 'string' && s.trim());
  if (!songs.length) throw new LinkError(NOTHING);
  return {name: typeof found.name === 'string' ? found.name : '', songs, capped: Boolean(found.capped)};
}
