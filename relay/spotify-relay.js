// A Cloudflare Worker that reads the song names of a public Spotify album or
// playlist for the site, which a web page may not do itself. It fetches only
// Spotify's public embed page for a checked id, needs no key and keeps
// nothing. Setup: docs/spotify-relay.md. One file, so it can be pasted into
// the Cloudflare editor.

const SITE = 'https://rustycabbage.github.io';
// The site, and a local copy of it being worked on
const allowed = (origin) => origin === SITE || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);

// The embed page lists at most this many songs
const EMBED_LIMIT = 100;

/** {name, songs, capped} from a Spotify embed page, or null */
export function readEmbed(html) {
  const match = html.match(/<script id="__NEXT_DATA__"[^>]*>(.*?)<\/script>/s);
  if (!match) return null;
  let entity;
  try {
    entity = JSON.parse(match[1])?.props?.pageProps?.state?.data?.entity;
  } catch (e) {
    return null;
  }
  if (!Array.isArray(entity?.trackList)) return null;
  const songs = entity.trackList
    .filter(t => !t.entityType || t.entityType === 'track')
    .map(t => t.title)
    .filter(t => typeof t === 'string' && t);
  return {
    name: entity.name || entity.title || '',
    songs,
    capped: entity.type === 'playlist' && entity.trackList.length >= EMBED_LIMIT
  };
}

export async function handle(request, fetchPage = fetch) {
  const origin = request.headers.get('Origin') ?? '';
  const headers = {'Content-Type': 'application/json; charset=utf-8', 'Vary': 'Origin'};
  if (allowed(origin)) headers['Access-Control-Allow-Origin'] = origin;
  const reply = (status, body) => new Response(JSON.stringify(body), {status, headers});

  if (!allowed(origin)) return reply(403, {error: 'This relay only answers the song sorter.'});
  if (request.method !== 'GET') return reply(405, {error: 'GET only.'});
  const params = new URL(request.url).searchParams;
  const type = params.get('type');
  const id = params.get('id');
  if (!['album', 'playlist'].includes(type) || !/^[A-Za-z0-9]{22}$/.test(id ?? '')) {
    return reply(400, {error: 'Give type=album or playlist and a Spotify id.'});
  }

  const page = await fetchPage(`https://open.spotify.com/embed/${type}/${id}`, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
      'Accept-Language': 'en'
    }
  });
  const list = page.ok ? readEmbed(await page.text()) : null;
  if (!list) return reply(502, {error: 'Spotify did not give a tracklist.'});
  headers['Cache-Control'] = 'public, max-age=300';
  return reply(200, list);
}

export default {
  fetch: (request) => handle(request)
};
