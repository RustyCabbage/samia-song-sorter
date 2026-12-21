#!/usr/bin/env node
// The local add page: a web server on this computer that does what
// `npm run add` does, from a page with a paste box. Start it with
// add-list.bat or `npm run add:page`; it serves http://localhost:8017/add.
// It also serves this folder's copy of the site, so a new list can be tried
// at once. It listens on this computer only and is never part of the live
// site (GitHub Pages serves files, not this server).
//
//   node scripts/add-server.mjs [--port 8017] [--open]

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  parseSpotifyLink, fetchEmbedHtml, fetchCover, parseEmbedHtml, coverTheme, buildSongList,
  cleanName, listKey, artistKeyFor, addFromSource
} from './add-list.mjs';
import { paletteFromPixels, themeProblems, SLOTS } from './cover-theme.mjs';
import { jpegBlockColours } from './jpeg-thumb.mjs';
import { listsForPage, planEdit, planDiscography, defaultTheme } from './edit-list.mjs';
import { ADD_FILES, commitMessage, commitFiles, pendingCommits, pushMain, syncMain, git, isLive, uncommitted } from './add-git.mjs';

const DEFAULT_ROOT = fileURLToPath(new URL('..', import.meta.url));
const PAGE = fileURLToPath(new URL('add-page.html', import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon'
};
const MAX_BODY = 64 * 1024;

// Reads the Spotify page, then the cover. Errors are worded for the page.
export async function readLink(text, { fetchHtml = fetchEmbedHtml, fetchImage = fetchCover } = {}) {
  const link = parseSpotifyLink(text);
  if (!link) throw new Error('Not a Spotify album, playlist or artist link.');
  if (link.type === 'track') throw new Error('Spotify track links only show one song. Use an album or playlist link.');
  let html;
  try { html = await fetchHtml(link); }
  catch (e) { throw new Error(`Could not reach Spotify (${e.message}). Check your connection and try again.`); }
  const source = parseEmbedHtml(html);
  let imageBytes = null, fetchNote = '';
  if (source.image) {
    try { imageBytes = await fetchImage(source.image); }
    catch (e) { fetchNote = `Could not fetch the cover (${e.message}). `; }
  }
  const covered = coverTheme(source, imageBytes, link);
  // Colours for the picker: the cover's, else the theme's own
  let palette = [];
  if (imageBytes) {
    try { palette = paletteFromPixels(jpegBlockColours(imageBytes).pixels).map(p => p.hex); } catch {}
  }
  if (!palette.length && covered.theme) {
    const t = covered.theme;
    palette = [...new Set([t.backgroundColor, t.textColor, t.buttonColor, ...(t.meshColors ?? [])].map(c => c.toUpperCase()))];
  }
  return { link, source, theme: covered.theme, themeNote: fetchNote + covered.note, palette, image: imageData(imageBytes) };
}

// The cover as a data: URL the page can show (the page itself never
// reaches Spotify), or null
const imageData = bytes => bytes ? `data:image/jpeg;base64,${Buffer.from(bytes).toString('base64')}` : null;

// Where colours came from, for the page's "Colours from" row
function sourceOf({ link, source, theme, palette, image }) {
  return {
    cover: theme?.cover ?? null,
    name: cleanName(source.name) || 'No name',
    kind: { album: 'album cover', playlist: 'playlist cover', artist: 'artist photo' }[link.type],
    artist: cleanName(source.artist),
    image,
    theme,
    palette
  };
}

// What the page shows after Look Up: the list as it would be added, and what
// the site already holds for this artist and key.
const loadFormat = async () => (await import(pathToFileURL(join(DEFAULT_ROOT, 'SongListFactory.js')).href)).formatArtistName;
const loadData = root => JSON.parse(readFileSync(join(root, 'artist_data.json'), 'utf8'));

function findArtist(data, artist, formatArtistName) {
  const want = artist.toLowerCase();
  return artist ? Object.keys(data).find(k => k.toLowerCase() === want || formatArtistName(k).toLowerCase() === want || k.toLowerCase() === artistKeyFor(artist)) : undefined;
}

// The key for a list when none is typed: made from the name, as the command
// does. Keys are shared by every artist on the site, so when another artist
// already has it (and this one does not) the artist key is appended.
// Returns { key, usedBy }.
function freeKey(data, artist, name, formatArtistName) {
  const base = listKey(name);
  const artistKey = findArtist(data, artist, formatArtistName);
  if (!base || (artistKey && Object.hasOwn(data[artistKey].songs ?? {}, base))) return { key: base, usedBy: null };
  const usedBy = Object.keys(data).find(k => k !== artistKey && Object.hasOwn(data[k].songs ?? {}, base));
  const suffix = artistKey || artistKeyFor(artist);
  return usedBy && suffix ? { key: `${base}_${suffix}`, usedBy } : { key: base, usedBy: null };
}

async function describe(read, root) {
  const { link, source, theme, themeNote, palette } = read;
  const formatArtistName = await loadFormat();
  const data = loadData(root);
  const artist = cleanName(source.artist);
  const artistKey = findArtist(data, artist, formatArtistName);
  const { key, usedBy } = link.type === 'artist' ? { key: null, usedBy: null } : freeKey(data, artist, source.name, formatArtistName);
  const { songs, repeats } = buildSongList(source.tracks);
  const ms = new Map(source.tracks.map(t => [cleanName(t.title), t.ms]));
  return {
    type: link.type,
    name: cleanName(source.name),
    artist,
    // Spotify names "A, B" for a shared album: the page asks which one
    artistUnclear: link.type === 'album' && artist.includes(', '),
    artistKnown: Boolean(artistKey),
    key,
    keyTaken: Boolean(artistKey && key && Object.hasOwn(data[artistKey].songs ?? {}, key)),
    keyUsedBy: usedBy ? formatArtistName(usedBy) : null,
    songs: songs.map(title => ({ title, ms: ms.get(title) ?? null })),
    repeats,
    cutShort: source.type === 'playlist' && source.tracks.length >= 100,
    theme,
    themeNote,
    palette,
    colourSource: sourceOf(read),
    artists: Object.keys(data).map(k => formatArtistName(k))
  };
}

// The add script's messages name command-line options; the page has fields
// for them instead. Matches on message text in add-list.mjs: change both
// together (tests/add-server.test.mjs checks this).
export function forPage(message) {
  return message
    .replace(/Use --replace to overwrite it, or --key to pick another key\./, 'Tick "Overwrite" under More Options, or change the key there.')
    .replace(/Pick another key with --key, such as --key (\S+?)\./, 'Change the key under More Options, for example to $1.')
    .replace(/Pick another key with --key\./, 'Change the key under More Options.')
    .replace(/,? for example --key \w+/, '')
    .replace(/Name it with --key; lists:/, 'Set the key under More Options to one of:')
    .replace(/ with --artist "Name"/, ' in the Artist box')
    .replace(/Give the list a name with --name "Name"\./, 'Type a name for the list.')
    .replace(/;? ?[Tt]ry --file instead\./, '. For a pasted tracklist, run: npm run add -- --file tracks.txt')
    .replace(/\.\. For a pasted/, '. For a pasted');
}

// The server. fetchHtml and fetchImage are swapped out in tests.
export function createAddServer({ root = DEFAULT_ROOT, fetchHtml, fetchImage, fetchLive } = {}) {
  const looked = new Map(); // "album/<id>" -> readLink result, so Add needs no second fetch
  const covers = new Map(); // "album/<id>" -> promise of sourceOf(...), for /api/cover
  // What the Adds since the last Commit wrote: { files, messages, handEdits }.
  // handEdits: files that had changes before the first Add; the commit
  // includes those too.
  let lastAdd = null;
  // Git steps run one at a time, so a double click cannot commit or push twice
  let gitQueue = Promise.resolve();
  const oneAtATime = fn => { const run = gitQueue.then(fn); gitQueue = run.catch(() => {}); return run; };

  async function lookup(text) {
    const r = await readLink(text, { fetchHtml, fetchImage });
    looked.set(`${r.link.type}/${r.link.id}`, r);
    return r;
  }

  async function handleApi(path, body) {
    // Git: commit what the last Add wrote, list and push commits, check the live site
    if (path === '/api/commit') {
      return oneAtATime(async () => {
        if (!lastAdd) throw new Error('Nothing to commit: add a list first.');
        const done = await commitFiles(root, lastAdd.files, lastAdd.messages.join('; '));
        lastAdd = null;
        // Take GitHub's newer commits now, so this folder and GitHub never
        // drift apart. The commit stands either way; a failure is a note.
        try {
          const { pulled } = await syncMain(root);
          const hash = (await git(root, ['rev-parse', '--short', 'HEAD'])).trim();
          return { ...done, hash, pulled, note: '' };
        } catch (e) {
          return { ...done, pulled: 0, note: e.message };
        }
      });
    }
    if (path === '/api/pending') return oneAtATime(() => pendingCommits(root));
    // Edit a List: every list on the site, then a change to one
    if (path === '/api/lists') {
      return oneAtATime(() => {
        const [d, f] = [readText('artist_data.json'), readText('SongListFactory.js')];
        return { artists: listsForPage(d, f), defaultTheme: defaultTheme(d, f) };
      });
    }
    if (path === '/api/edit' || path === '/api/discography') {
      return oneAtATime(async () => {
        const args = {
          artistKey: String(body?.artistKey ?? ''),
          key: String(body?.key ?? ''),
          name: typeof body?.name === 'string' ? body.name : undefined,
          songs: body?.songs,
          renames: Array.isArray(body?.renames) ? body.renames.filter(r => Array.isArray(r) && r.length === 2) : [],
          items: body?.items,
          theme: body?.theme ?? null,
          remove: body?.remove === true,
          shown: typeof body?.shown === 'boolean' ? body.shown : undefined,
          inDiscography: typeof body?.inDiscography === 'boolean' ? body.inDiscography : undefined
        };
        const plan = path === '/api/edit'
          ? planEdit(readText('artist_data.json'), readText('SongListFactory.js'), args)
          : planDiscography(readText('artist_data.json'), readText('SongListFactory.js'), args);
        const before = await beforeChange();
        if (plan.files.includes('artist_data.json')) writeFileSync(join(root, 'artist_data.json'), plan.dataText);
        if (plan.files.includes('SongListFactory.js')) writeFileSync(join(root, 'SongListFactory.js'), plan.factoryText);
        return { summary: plan.summary, notes: plan.notes, written: plan.files, ...record(before, plan.files, plan.message) };
      });
    }
    if (path === '/api/push') return oneAtATime(() => pushMain(root));
    if (path === '/api/live') {
      if (typeof body?.head !== 'string' || !/^[0-9a-f]{40}$/.test(body.head)) throw new Error('No commit given.');
      return isLive(root, body.head, { fetchText: fetchLive });
    }
    if (typeof body?.link !== 'string') throw new Error('No link given.');
    if (path === '/api/lookup') return describe(await lookup(body.link), root);
    // Colours (and a thumbnail) from any album, playlist or artist link, for
    // "Colours from"; kept, so showing an artist's covers again is quick
    if (path === '/api/cover') {
      const link = parseSpotifyLink(body.link);
      const id = link ? `${link.type}/${link.id}` : body.link;
      // A read still running is shared; a failed one can be tried again
      if (!covers.has(id)) {
        const p = readLink(body.link, { fetchHtml, fetchImage }).then(read => {
          if (!read.theme) throw new Error('No colours could be made from this link.');
          return sourceOf(read);
        });
        p.catch(() => covers.delete(id));
        covers.set(id, p);
      }
      return covers.get(id);
    }
    if (path === '/api/add') return oneAtATime(() => add(body));
    return null;
  }

  const readText = name => readFileSync(join(root, name), 'utf8');

  // Before a change: drop lastAdd if it was committed outside the page, and
  // note changes already in the files (null: not a git folder)
  async function beforeChange() {
    if (lastAdd && !(await uncommitted(root, lastAdd.files).catch(() => [])).length) lastAdd = null;
    return lastAdd ? null : await uncommitted(root, ADD_FILES).catch(() => null);
  }

  // After a change: add its files and message to what Commit will commit
  function record(before, files, message) {
    if (lastAdd || before) {
      lastAdd = lastAdd ?? { files: [], messages: [], handEdits: before };
      lastAdd.files = ADD_FILES.filter(f => lastAdd.files.includes(f) || files.includes(f));
      lastAdd.messages.push(message);
    }
    return {
      commitFiles: lastAdd?.files ?? [],
      commitMessage: lastAdd?.messages.join('; ') ?? '',
      handEdits: lastAdd?.handEdits ?? []
    };
  }

  // Add writes the files, so it waits for any commit or push to finish
  async function add(body) {
    const link = parseSpotifyLink(body.link);
    const read = (link && looked.get(`${link.type}/${link.id}`)) || await lookup(body.link);
    const str = v => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
    const opts = {
      artist: str(body.artist),
      name: str(body.name),
      key: str(body.key),
      skip: Array.isArray(body.skip) ? body.skip.filter(s => typeof s === 'string') : [],
      replace: body.replace === true,
      themeOnly: body.themeOnly === true,
      // Where it shows; left out, a new list shows on its own
      shown: typeof body.shown === 'boolean' ? body.shown : undefined,
      inDiscography: typeof body.inDiscography === 'boolean' ? body.inDiscography : undefined
    };
    if (!opts.key && read.link.type !== 'artist') {
      const artist = cleanName(opts.artist || read.source.artist);
      const name = cleanName(opts.name || read.source.name);
      if (artist && name) opts.key = freeKey(loadData(root), artist, name, await loadFormat()).key || undefined;
    }
    // Colours changed by hand on the page: the same five colours and
    // backdrop, each #RRGGBB, meeting every bar a cover theme meets
    let theme = read.theme;
    if (body.theme != null) {
      if (!read.theme) throw new Error('No cover colours to change.');
      const t = body.theme;
      const hand = { ...read.theme };
      for (const k of Object.values(SLOTS)) hand[k] = String(t?.[k] ?? '').toUpperCase();
      // Colours taken from another cover bring its backdrop and cover link
      if (Array.isArray(t?.meshColors) && t.meshColors.length === 4) hand.meshColors = t.meshColors.map(c => String(c).toUpperCase());
      if (typeof t?.cover === 'string' && /^(?:album|playlist|artist)\/[A-Za-z0-9]{22}$/.test(t.cover)) hand.cover = t.cover;
      const problems = themeProblems(hand);
      if (problems.length) throw new Error(`Those colours do not work: ${problems.join('; ')}.`);
      theme = hand;
    }
    const files = read.link.type === 'artist' || opts.themeOnly ? ['artist_data.json'] : ADD_FILES;
    // Changes already in these files before the first Add since a commit.
    // Not a git folder: no commit offered, the add still works.
    const before = await beforeChange();
    const result = await addFromSource({ ...read, theme, opts, root });
    // The next Look Up of this link reads Spotify again
    looked.delete(`${read.link.type}/${read.link.id}`);
    if (!result.written) return { ...result, commitFiles: [], commitMessage: '', handEdits: [] };
    return { ...result, ...record(before, files, commitMessage(result)) };
  }

  return createServer(async (req, res) => {
    const send = (status, type, body) => {
      res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      res.end(body);
    };
    const json = (status, obj) => send(status, 'application/json; charset=utf-8', JSON.stringify(obj));
    try {
      // Only this computer, by name: a web page elsewhere that points its own
      // name at 127.0.0.1 is turned away here.
      const port = req.socket.localPort;
      const host = req.headers.host ?? '';
      if (host !== `localhost:${port}` && host !== `127.0.0.1:${port}`) return send(403, 'text/plain', 'Open this page as localhost.');
      const path = decodeURIComponent(new URL(req.url, `http://${host}`).pathname);

      if (path.startsWith('/api/')) {
        // Other sites can't send JSON here without a CORS preflight, which
        // this server never grants, so only this page can add a list.
        if (req.method !== 'POST') return json(405, { error: 'Use POST.' });
        if (!(req.headers['content-type'] ?? '').startsWith('application/json')) return json(415, { error: 'Send JSON.' });
        const origin = req.headers.origin;
        if (origin && origin !== `http://${host}`) return json(403, { error: 'Only the add page can do this.' });
        let size = 0;
        const chunks = [];
        for await (const c of req) {
          size += c.length;
          if (size > MAX_BODY) return json(413, { error: 'Request too large.' });
          chunks.push(c);
        }
        let body;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch { return json(400, { error: 'Invalid JSON.' }); }
        try {
          const out = await handleApi(path, body);
          return out ? json(200, out) : json(404, { error: 'No such action.' });
        } catch (e) {
          return json(400, { error: forPage(e.message) });
        }
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'text/plain', 'Use GET.');
      if (path === '/add' || path === '/add/') return send(200, TYPES['.html'], await readFile(PAGE));
      // The site itself, from this folder. No hidden files (.git, .env).
      const rel = path === '/' ? 'index.html' : path.slice(1);
      // Both slashes: on Windows a decoded %5C is a path separator too
      if (rel.split(/[\\/]/).some(part => part.startsWith('.') || part === 'node_modules')) return send(404, 'text/plain', 'Not found');
      const file = resolve(root, rel);
      if (!file.startsWith(resolve(root) + sep)) return send(404, 'text/plain', 'Not found');
      const st = await stat(file).catch(() => null);
      if (!st?.isFile()) return send(404, 'text/plain', 'Not found');
      return send(200, TYPES[extname(file)] || 'application/octet-stream', await readFile(file));
    } catch (e) {
      if (!res.headersSent) send(500, 'text/plain', String(e.message));
    }
  });
}

// Tries the port, then the next few, in case one is in use.
async function listen(server, port) {
  for (let p = port; p < port + 10; p++) {
    const ok = await new Promise(done => {
      const failed = () => done(false);
      server.once('error', failed);
      server.listen(p, '127.0.0.1', () => { server.off('error', failed); done(true); });
    });
    if (ok) return p;
  }
  throw new Error(`Ports ${port} to ${port + 9} are in use.`);
}

function openBrowser(url) {
  const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true }).on('error', () => {}).unref();
}

async function run(argv) {
  const at = argv.indexOf('--port');
  const port = at >= 0 ? Number(argv[at + 1]) : 8017;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('--port needs a number from 1 to 65535.');
  const server = createAddServer();
  const used = await listen(server, port);
  const url = `http://localhost:${used}/add`;
  console.log(`Add page: ${url}`);
  console.log('Keep this window open. Close it or press Ctrl+C to stop.');
  if (argv.includes('--open')) openBrowser(url);
}

// Run only when started directly (see isMain in add-list.mjs).
function isMain() {
  if (!process.argv[1]) return false;
  try {
    const norm = p => {
      const r = realpathSync(p);
      return process.platform === 'win32' ? r.toLowerCase() : r;
    };
    return norm(fileURLToPath(import.meta.url)) === norm(resolve(process.argv[1]));
  } catch {
    return false;
  }
}

if (isMain()) {
  run(process.argv.slice(2)).catch(e => { console.error(`Error: ${e.message}`); process.exit(1); });
}
