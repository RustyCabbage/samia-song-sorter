#!/usr/bin/env node
// Adds an album or playlist to artist_data.json from a Spotify link or a
// pasted tracklist. A list's colours come from its cover; an artist link sets
// the artist's colours from their photo (used by the discography list and
// lists without a cover).
//
//   npm run add -- "https://open.spotify.com/album/37mwvUCrctINwVYeayXa7h"
//   npm run add -- "<playlist link>" --artist "Samia" --name "Live Set 2025"
//   npm run add -- --file tracks.txt --artist "Samia" --name "Bloodless"
//   npm run add -- "<artist link>"
//   npm run add -- "<album link>" --theme-only --key fearless
//
// Options:
//   --artist NAME   artist to file the list under (default: the album's artist;
//                   required for playlists and --file)
//   --name NAME     name shown on the site (default: album or playlist name)
//   --key KEY       key in artist_data.json (default: made from the name)
//   --skip SONG     leave out a song; repeat for more (ignores case)
//   --file PATH     read song names from a text file, one per line
//   --html PATH     read a saved Spotify embed page instead of fetching it
//   --replace       overwrite the list (and colours) already at this key
//   --theme-only    only redo an existing list's colours from its cover
//   --image PATH    read a saved cover image (JPEG) instead of fetching it
//   --dry-run       show changes, write nothing
//
// Quote the link: share links can hold "&", which Windows shells split on.
// No Spotify account or API key needed: the tracklist comes from Spotify's
// public embed page, which shows at most a playlist's first 100 songs.

import { readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { themeFromJpeg, themeFromPicks, themeProblems } from './cover-theme.mjs';

const DEFAULT_ROOT = fileURLToPath(new URL('..', import.meta.url));

// ---------- reading input ----------

export function parseSpotifyLink(link) {
  const m = String(link).trim().match(
    /^(?:https?:\/\/(?:open|play)\.spotify\.com\/(?:intl-[\w-]+\/)?(?:embed\/)?|spotify:)(album|playlist|artist|track)[/:]([A-Za-z0-9]{22})/
  );
  return m ? { type: m[1], id: m[2] } : null;
}

export async function fetchEmbedHtml({ type, id }) {
  const url = `https://open.spotify.com/embed/${type}/${id}`;
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
      'Accept-Language': 'en'
    }
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
  return res.text();
}

// Cover images come from Spotify's image servers only.
export async function fetchCover(url) {
  const host = new URL(url).hostname;
  if (!/(^|\.)(scdn\.co|spotifycdn\.com)$/.test(host)) throw new Error(`Not a Spotify image: ${url}`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
  return new Uint8Array(await res.arrayBuffer());
}

// Returns {type, id, name, artist, tracks: [{title, ms}], colors, image} from an
// embed page. image is the cover (or artist photo) closest to 300 pixels wide.
export function parseEmbedHtml(html) {
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>(.*?)<\/script>/s);
  if (!m) throw new Error('No tracklist found on the Spotify page. Spotify may have changed it; try --file instead.');
  let blob;
  // A page cut off mid-way, or a title holding "</script>", ends the JSON early
  try { blob = JSON.parse(m[1]); }
  catch { throw new Error('The Spotify page could not be read. Spotify may have changed it; try --file instead.'); }
  const entity = blob?.props?.pageProps?.state?.data?.entity;
  if (!entity || (!Array.isArray(entity.trackList) && entity.type !== 'artist')) {
    throw new Error('The Spotify page has no tracklist. Try --file instead.');
  }
  const images = (entity.visualIdentity?.image || []).filter(i => i?.url);
  const image = images.sort((a, b) => Math.abs((a.maxWidth ?? 0) - 300) - Math.abs((b.maxWidth ?? 0) - 300))[0]?.url ?? null;
  return {
    type: entity.type,
    id: entity.id || '',
    name: entity.name || entity.title || '',
    artist: entity.type === 'album' ? (entity.subtitle || '') : entity.type === 'artist' ? (entity.name || '') : '',
    tracks: (entity.trackList || [])
      .filter(t => !t.entityType || t.entityType === 'track')
      .map(t => ({ title: t.title, ms: t.duration ?? null })),
    colors: entity.visualIdentity || null,
    image
  };
}

// "1. ", "1) ", "01 - ", "1<tab>" numbering, bullets and trailing play times.
// A line that is only a number (Samia's "21") stays a song name.
const IS_NUMBER = /^\d{1,3}\.?$/;
const IS_TIME = /^\d{1,2}:\d{2}(?::\d{2})?$/;

export function cleanLine(line) {
  let text = String(line);
  // A row copied from a table ("1<tab>Pool<tab>Samia<tab>3:42"): the first
  // column that is not a track number or a play time is the title.
  if (text.includes('\t')) {
    const cells = text.split('\t').map(c => c.trim()).filter(Boolean);
    text = cells.find(c => !IS_NUMBER.test(c) && !IS_TIME.test(c)) ?? '';
  }
  return text.trim()
    .replace(/^[-*•]\s+/, '')
    .replace(/^\d{1,3}\s*(?:[.)]\s+|\s-\s+|\t+)/, '')
    .replace(/\s+\d{1,2}:\d{2}(?::\d{2})?$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// A text file as typed or saved: UTF-8, or UTF-16 when it starts with a byte
// order mark (Windows Notepad's "Unicode" saves UTF-16 little-endian).
export function decodeText(bytes) {
  const b = Buffer.from(bytes);
  if (b[0] === 0xFF && b[1] === 0xFE) return new TextDecoder('utf-16le').decode(b.subarray(2));
  if (b[0] === 0xFE && b[1] === 0xFF) return new TextDecoder('utf-16be').decode(b.subarray(2));
  return new TextDecoder('utf-8').decode(b); // drops a UTF-8 byte order mark
}

export function tracksFromText(text) {
  if (/open\.spotify\.com\/track\/|spotify:track:/.test(text)) {
    throw new Error('The file holds track links, not song names. Use the album or playlist link.');
  }
  return String(text).split(/\r?\n/).map(cleanLine).filter(Boolean).map(title => ({ title, ms: null }));
}

// ---------- shaping the list ----------

export function makeKey(name) {
  return String(name).trim().toLowerCase()
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N}&!?]+/gu, '_')
    .replace(/^_+|_+$/g, '');
}

// A key made only of digits (the album "30") would come first among a JSON
// object's keys, so the site would list it as the oldest. Such keys get a
// word in front; the name shown stays "30".
const DIGITS = /^\d+$/;
const prefixed = (prefix, key) => DIGITS.test(key) ? `${prefix}_${key}` : key;
export const listKey = name => prefixed('album', makeKey(name));
export const artistKeyFor = name => prefixed('artist', makeKey(name));

// Song names in one form: composed accents (NFC), no zero-width characters,
// single spaces. Names that look the same then compare the same.
const ZERO_WIDTH = /[\u200B-\u200D\uFEFF]/g;
export const cleanName = s => String(s ?? '').normalize('NFC').replace(ZERO_WIDTH, '').replace(/\s+/g, ' ').trim();
const CONTROL = /[\u0000-\u001F\u007F-\u009F]/;

export function checkName(name, what = 'Song name') {
  if (CONTROL.test(name)) {
    throw new Error(`${what} ${JSON.stringify(name)} contains a control character. If it came from a file, save it as UTF-8 and try again.`);
  }
  return name;
}

// Copied preferences read "A > B", so a song name holding " > " could be read two ways
export function checkSong(name) {
  if (checkName(name).includes(' > ')) throw new Error(`The song name "${name}" has " > " in it, which copied preferences use between two songs. Change it and try again.`);
  return name;
}

// Drops skipped songs and repeats (ignoring case), keeping the first spelling.
export function buildSongList(tracks, skip = []) {
  const skipSet = new Set(skip.map(s => cleanName(s).toLowerCase()));
  const songs = [];
  const repeats = [];
  const skipped = [];
  const seen = new Set();
  for (const { title } of tracks) {
    const name = checkName(cleanName(title));
    if (!name) continue;
    const k = name.toLowerCase();
    if (skipSet.has(k)) { skipped.push(name); continue; }
    checkSong(name);
    if (seen.has(k)) { repeats.push(name); continue; }
    seen.add(k);
    songs.push(name);
  }
  const unmatched = [...skipSet].filter(s => !skipped.some(n => n.toLowerCase() === s));
  return { songs, repeats, skipped, unmatched };
}

const hex = c => '#' + [c.red, c.green, c.blue].map(v => Math.round(v).toString(16).padStart(2, '0')).join('').toUpperCase();
const channel = v => Number.isFinite(v) && v >= 0 && v <= 255;

// Spotify's own colour picks, used only when the cover image can't be read.
// They get the same adjustments as a cover theme (button against the page,
// button text, hover, text on the page), so they meet the same bars.
export function themeFromColors(colors) {
  const base = colors?.backgroundBase;
  const tinted = colors?.backgroundTintedBase;
  const text = colors?.textBase;
  if (![base, tinted, text].every(c => c && [c.red, c.green, c.blue].every(channel))) return null;
  return themeFromPicks({ page: hex(tinted), text: hex(text), button: hex(base) });
}

const COVER_ID = /^[A-Za-z0-9]{22}$/;
const COVER_TYPES = ['album', 'playlist', 'artist'];

// Where the colours came from: the link typed (already checked), else the
// page's own id if it is a valid one. Null when neither is.
function coverOf(source, link) {
  if (link && COVER_TYPES.includes(link.type) && COVER_ID.test(link.id)) return `${link.type}/${link.id}`;
  if (COVER_TYPES.includes(source.type) && COVER_ID.test(source.id ?? '')) return `${source.type}/${source.id}`;
  return null;
}

// The theme for a list or artist, from the cover image when it can be read,
// else from Spotify's own colour picks. Returns { theme, note }. A theme
// always records its cover; with no valid id there is no theme.
export function coverTheme(source, imageBytes, link = null) {
  const cover = coverOf(source, link);
  if (!cover) {
    return { theme: null, note: (source.image || imageBytes || source.colors) ? 'No valid Spotify id for the cover; no colours set.' : 'No cover; the list uses the artist colours.' };
  }
  const checked = (theme, note) => {
    const problems = theme ? themeProblems(theme) : [];
    return { theme: theme && { ...theme, cover }, note: problems.length ? `${note} Warning: ${problems.join('; ')}; \`npm run check\` will fail.` : note };
  };
  if (imageBytes) {
    try {
      return checked(themeFromJpeg(imageBytes), 'Colours taken from the cover.');
    } catch (e) {
      const fallback = themeFromColors(source.colors);
      return checked(fallback, `Could not read the cover image (${e.message}); ${fallback ? "used Spotify's colour picks" : 'no colours set'}.`);
    }
  }
  const fallback = themeFromColors(source.colors);
  return checked(fallback, fallback ? "No cover image found; used Spotify's colour picks." : 'No cover; the list uses the artist colours.');
}

// ---------- writing ----------

const VALID_KEY = /^[\p{L}\p{N}_&!?.-]+$/u;
const has = (obj, k) => obj != null && Object.hasOwn(obj, k);
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function isRegistered(factory, artistKey) {
  return new RegExp(`^\\s*addArtistToRepo\\(repo, ['"]${escapeRe(artistKey)}['"]`, 'm').test(factory);
}

function addArtistLine(factory, artistKey, artistName, formatArtistName) {
  const display = formatArtistName(artistKey) === artistName ? '' : `, { displayName: ${JSON.stringify(artistName)} }`;
  const call = `  addArtistToRepo(repo, ${JSON.stringify(artistKey)}${display});\n`;
  const at = factory.lastIndexOf('\n  return repo;\n');
  if (at < 0) throw new Error('Could not find "return repo;" in SongListFactory.js');
  return factory.slice(0, at + 1) + call + factory.slice(at + 1);
}

function findArtistKey(data, artistName, formatArtistName) {
  const want = artistName.trim().toLowerCase();
  return Object.keys(data).find(k => k.toLowerCase() === want || formatArtistName(k).toLowerCase() === want)
    ?? Object.keys(data).find(k => k.toLowerCase() === artistKeyFor(artistName));
}

// Returns the new file texts and a summary; writes nothing.
export function planChange({ dataText, factoryText, formatArtistName, formatAlbumName }, list) {
  const data = JSON.parse(dataText);
  const notes = [];
  // Work in LF; a Windows checkout may use CRLF, which is put back on return.
  const crlf = factoryText.includes('\r\n');
  let factory = factoryText.replace(/\r\n/g, '\n');

  let artistKey = findArtistKey(data, list.artist, formatArtistName);
  const newArtist = !artistKey;
  if (newArtist) {
    artistKey = artistKeyFor(list.artist);
    if (!artistKey) throw new Error(`Could not make a key from "${list.artist}". Use an artist name with letters or numbers.`);
    data[artistKey] = { songs: {}, themes: {} };
    factory = addArtistLine(factory, artistKey, list.artist, formatArtistName);
    notes.push(`New artist "${list.artist}" (key ${artistKey}) added to SongListFactory.js.`);
  } else if (!isRegistered(factory, artistKey)) {
    // In the data but not shown on the site (for example "other", whose line is commented out).
    factory = addArtistLine(factory, artistKey, list.artist, formatArtistName);
    notes.push(`"${list.artist}" was in artist_data.json but not on the site; added it to SongListFactory.js.`);
  }
  const artist = data[artistKey];
  artist.songs ??= {};

  const key = list.key || listKey(list.name);
  if (!key || !VALID_KEY.test(key) || key in Object.prototype) {
    throw new Error(`Invalid key "${key}". Use letters, numbers and _, for example --key my_list.`);
  }
  if (DIGITS.test(key) && !has(artist.songs, key)) {
    throw new Error(`The key "${key}" is only digits, so the site would list it first. Pick another key with --key, such as --key album_${key}.`);
  }
  // List ids are shared by all artists on the site, so a key must be unique
  // overall. "<artist>_discography" ids belong to the hand-built lists.
  if (key.endsWith('_discography')) {
    throw new Error(`Keys ending in "_discography" are reserved for discography lists. Pick another key with --key.`);
  }
  const clash = Object.keys(data).find(k => k !== artistKey && has(data[k].songs, key));
  if (clash) throw new Error(`${clash} already has a list "${key}". Pick another key with --key, such as --key ${key}_${artistKey}.`);
  if (has(artist.songs, key) && !list.replace) {
    throw new Error(`${artistKey} already has a list "${key}". Use --replace to overwrite it, or --key to pick another key.`);
  }
  if (has(artist.songs, key)) notes.push(`Replaced the existing "${key}" list.`);
  artist.songs[key] = list.songs;

  if (list.theme && (!has(artist.themes, key) || list.replace)) {
    artist.themes ??= {};
    artist.themes[key] = list.theme;
    notes.push('Set the list colours from the cover.');
  } else if (!list.theme && list.replace && has(artist.themes, key)) {
    // The old colours belong to the old cover; the list now uses the artist's
    delete artist.themes[key];
    notes.push('Removed the old list colours; it now uses the artist colours.');
  }

  if (formatAlbumName(key) !== list.name) {
    const anchor = "    'nonAlbumSingles': 'Non-Album Singles',";
    const entry = `    ${JSON.stringify(key)}: ${JSON.stringify(list.name)},\n`;
    const existing = new RegExp(`^ *['"]${escapeRe(key)}['"]: .*,\\n`, 'm');
    if (!factory.includes(anchor)) throw new Error('Could not find the album name map in SongListFactory.js');
    // Functions: in a replacement string, "$&" and the like in a name are patterns
    if (existing.test(factory)) factory = factory.replace(existing, () => entry);
    else factory = factory.replace(anchor, () => entry + anchor);
    notes.push(`Set the display name "${list.name}" in SongListFactory.js.`);
  }

  const call = factory.match(new RegExp(`addArtistToRepo\\(repo, ['"]${escapeRe(artistKey)}['"],[\\s\\S]*?\\n  \\}\\);`));
  if (!newArtist && call && /discography/.test(call[0])) {
    notes.push(`${list.artist} has a hand-built discography list in SongListFactory.js; add the new songs there if they belong.`);
  }

  return {
    dataText: dataText.includes('\r\n') ? JSON.stringify(data, null, 2).replace(/\n/g, '\r\n') : JSON.stringify(data, null, 2),
    factoryText: crlf ? factory.replace(/\n/g, '\r\n') : factory,
    artistKey,
    key,
    notes
  };
}

// Sets only colours: an existing list's (key given) or the artist's own
// (key null, from their photo). Returns the new data text; writes nothing.
export function planTheme({ dataText, formatArtistName }, { artist: artistName, key, theme }) {
  if (!theme) throw new Error('No colours could be made from this link.');
  const data = JSON.parse(dataText);
  const artistKey = findArtistKey(data, artistName, formatArtistName);
  if (!artistKey) throw new Error(`"${artistName}" is not in artist_data.json. Add one of their lists first.`);
  const artist = data[artistKey];
  if (key === null) {
    artist.theme = theme;
  } else {
    if (!has(artist.songs, key)) {
      throw new Error(`${artistKey} has no list "${key}". Name it with --key; lists: ${Object.keys(artist.songs || {}).join(', ')}.`);
    }
    artist.themes ??= {};
    artist.themes[key] = theme;
  }
  const text = JSON.stringify(data, null, 2);
  return { dataText: dataText.includes('\r\n') ? text.replace(/\n/g, '\r\n') : text, artistKey };
}

// ---------- command line ----------

function parseArgs(argv) {
  const opts = { skip: [] };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value.`);
      return argv[++i];
    };
    if (a === '--artist') opts.artist = val();
    else if (a === '--name') opts.name = val();
    else if (a === '--key') opts.key = val();
    else if (a === '--skip') opts.skip.push(val());
    else if (a === '--file') opts.file = val();
    else if (a === '--html') opts.html = val();
    else if (a === '--root') opts.root = val();
    else if (a === '--image') opts.image = val();
    else if (a === '--replace') opts.replace = true;
    else if (a === '--theme-only') opts.themeOnly = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (a.startsWith('--')) throw new Error(`Unknown option ${a}.`);
    else rest.push(a);
  }
  opts.link = rest[0];
  return opts;
}

const fmtTime = ms => {
  if (ms == null) return '';
  const sec = Math.round(ms / 1000);
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
};

export async function main(argv, log = console.log) {
  const opts = parseArgs(argv);
  if (opts.help || (!opts.link && !opts.file)) {
    const lines = readFileSync(fileURLToPath(import.meta.url), 'utf8').split(/\r?\n/).slice(1);
    const end = lines.findIndex(l => !l.startsWith('//'));
    log(lines.slice(0, end).map(l => l.replace(/^\/\/ ?/, '')).join('\n'));
    return opts.help ? 0 : 1;
  }
  const root = opts.root || DEFAULT_ROOT;
  // npm runs scripts from the repo root; INIT_CWD is where the command was typed.
  const here = p => resolve(process.env.INIT_CWD || process.cwd(), p);

  let source;
  let link = null;
  if (opts.file) {
    if (opts.themeOnly) throw new Error('--theme-only needs a Spotify link, not --file.');
    if (opts.image) throw new Error('--image needs a Spotify link too, to record which cover the colours came from.');
    source = { type: 'text', id: '', name: '', artist: '', tracks: tracksFromText(decodeText(readFileSync(here(opts.file)))), colors: null, image: null };
  } else {
    link = parseSpotifyLink(opts.link);
    if (!link) throw new Error('Not a Spotify album, playlist or artist link.');
    if (link.type === 'track') {
      throw new Error('Spotify track links only show one song. Use an album or playlist link.');
    }
    const html = opts.html ? readFileSync(here(opts.html), 'utf8') : await fetchEmbedHtml(link);
    source = parseEmbedHtml(html);
  }
  let imageBytes = null, fetchNote = '';
  if (opts.image) imageBytes = readFileSync(here(opts.image));
  else if (source.image) {
    try { imageBytes = await fetchCover(source.image); }
    catch (e) { fetchNote = `Could not fetch the cover (${e.message}). `; }
  }
  const covered = coverTheme(source, imageBytes, link);
  await addFromSource({ source, link, theme: covered.theme, themeNote: fetchNote + covered.note, opts, root, log });
  return 0;
}

// Everything after reading the input: checks the names, builds the song list,
// prints what it found and writes the files (unless opts.dryRun). Used by the
// command line and by scripts/add-server.mjs. Returns what was done; error
// messages are worded to show as they are.
export async function addFromSource({ source, link, theme, themeNote, opts, root = DEFAULT_ROOT, log = () => {} }) {
  // Name formatting comes from this repo's own factory. Importing the --root copy
  // here would cache its artist_data.json before the write.
  const { formatArtistName, formatAlbumName } = await import(pathToFileURL(join(DEFAULT_ROOT, 'SongListFactory.js')).href);
  const dataPath = join(root, 'artist_data.json');

  if (link?.type === 'artist' || opts.themeOnly) {
    if (!link) throw new Error('--theme-only needs a Spotify link.');
    const forArtist = link.type === 'artist';
    const artistName = (opts.artist || source.artist || '').trim();
    if (!artistName) throw new Error('Say which artist this is for with --artist "Name".');
    const key = forArtist ? null : (opts.key || listKey(opts.name || source.name));
    const plan = planTheme({ dataText: readFileSync(dataPath, 'utf8'), formatArtistName }, { artist: artistName, key, theme });
    log(forArtist
      ? `${artistName}: colours from the artist photo (for the discography list and lists without a cover).`
      : `${artistName}, ${key}: colours from the cover.`);
    log(themeNote);
    const result = { kind: forArtist ? 'artist-theme' : 'list-theme', artist: artistName, artistKey: plan.artistKey, key, theme, notes: [themeNote], written: false };
    if (opts.dryRun) {
      log(JSON.stringify(theme, null, 2));
      log('Dry run: nothing written.');
      return result;
    }
    writeFileSync(dataPath, plan.dataText);
    log('Done. Run `npm run check`, then preview with `python3 -m http.server`.');
    return { ...result, written: true };
  }

  const artist = checkName(cleanName(opts.artist || source.artist), 'The artist name');
  const name = checkName(cleanName(opts.name || source.name), 'The list name');
  if (!opts.artist && source.artist.includes(', ')) {
    throw new Error(`Spotify lists this album under "${source.artist}". Say which artist it goes under with --artist "Name".`);
  }
  if (!artist) throw new Error('Say which artist this list goes under with --artist "Name".');
  if (!name) throw new Error('Give the list a name with --name "Name".');

  const { songs, repeats, skipped, unmatched } = buildSongList(source.tracks, opts.skip || []);
  if (songs.length < 2) throw new Error(`Only ${songs.length} song(s) found; a list needs at least 2.`);

  const factoryPath = join(root, 'SongListFactory.js');
  const plan = planChange({
    dataText: readFileSync(dataPath, 'utf8'),
    factoryText: readFileSync(factoryPath, 'utf8'),
    formatArtistName,
    formatAlbumName
  }, { artist, name, key: opts.key, songs, replace: opts.replace, theme });

  const { placeList, artistOnSite, whereShown, discographyCounts, checkDiscography } = await import('./edit-list.mjs');
  const lf = text => text.replace(/\r\n/g, '\n');
  const repeatsBefore = discographyCounts(JSON.parse(readFileSync(dataPath, 'utf8')), lf(readFileSync(factoryPath, 'utf8')), plan.artistKey);

  // Where it shows: page ticks (opts.shown, opts.inDiscography), left as
  // they are when not given
  if (typeof opts.shown === 'boolean' || typeof opts.inDiscography === 'boolean') {
    const crlf = plan.factoryText.includes('\r\n');
    const data = JSON.parse(plan.dataText);
    const placed = placeList(data, plan.factoryText.replace(/\r\n/g, '\n'), plan.artistKey, plan.key, {
      shown: typeof opts.shown === 'boolean' ? opts.shown : undefined,
      inDiscography: typeof opts.inDiscography === 'boolean' ? opts.inDiscography : undefined
    });
    if (!artistOnSite(data, placed.factory, plan.artistKey)) {
      throw new Error(`That would leave ${artist} with nothing on the site. Show it as its own list, or put it in a discography.`);
    }
    plan.factoryText = crlf ? placed.factory.replace(/\n/g, '\r\n') : placed.factory;
    plan.placed = placed.changes;
    // The hand-built discography note is moot once the list is placed in it
    if (opts.inDiscography === true) plan.notes = plan.notes.filter(n => !/hand-built discography list/.test(n));
    const now = whereShown(placed.factory, plan.artistKey, plan.key);
    const added = placed.changes.includes('added to the discography');
    if (!now.shown && now.inDiscography) plan.notes.push(`Shown only inside the ${artist} Discography${added ? ', at the end. Move it into place under Edit a List' : ''}.`);
    else if (added) plan.notes.push(`Also added to the end of the ${artist} Discography. Move it into place under Edit a List.`);
    else if (!now.shown && !now.inDiscography) plan.notes.push('Not on the site: it is neither its own list nor in a discography. Its songs stay in artist_data.json.');
  }

  // A new or replaced list must not bring a name into the discography twice
  checkDiscography(JSON.parse(plan.dataText), lf(plan.factoryText), plan.artistKey,
    'Leave them out of this list, or take them out of the discography first, so each name appears once.', repeatsBefore);

  log(`${name} by ${artist}: ${songs.length} songs (key ${plan.artistKey}.${plan.key})`);
  const byTitle = new Map(source.tracks.map(t => [cleanName(t.title), t.ms]));
  songs.forEach((s, i) => log(`  ${String(i + 1).padStart(2)}. ${s}${byTitle.get(s) != null ? `  ${fmtTime(byTitle.get(s))}` : ''}`));
  const notes = [];
  const short = songs.filter(s => byTitle.get(s) != null && byTitle.get(s) < 60000);
  if (short.length) log(`Under a minute: ${short.map(s => `"${s}"`).join(', ')}. Use --skip to leave out intros or interludes.`);
  if (skipped.length) log(`Left out: ${skipped.join(', ')}`);
  if (unmatched.length) { const n = `No song matched --skip ${unmatched.map(s => `"${s}"`).join(', ')}`; log(n); notes.push(n); }
  if (repeats.length) { const n = `Left out repeats: ${repeats.join(', ')}`; log(n); notes.push(n); }
  if (source.type === 'playlist' && source.tracks.length >= 100) {
    const n = "Spotify shows only a playlist's first 100 songs; the list may be cut short.";
    log(n); notes.push(n);
  }
  log(themeNote);
  for (const n of plan.notes) log(n);
  const result = { kind: 'list', artist, name, artistKey: plan.artistKey, key: plan.key, songs, skipped, theme, notes: [...notes, themeNote, ...plan.notes], placed: plan.placed ?? [], written: false };

  if (opts.dryRun) {
    log('Dry run: nothing written.');
    return result;
  }
  writeFileSync(dataPath, plan.dataText);
  writeFileSync(factoryPath, plan.factoryText);
  log('Done. Run `npm run check`, then preview with `python3 -m http.server`.');
  return { ...result, written: true };
}

// Run only when started directly, not when a test imports this file. Real
// paths, compared without case on Windows, so links and drive-letter case match.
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
  main(process.argv.slice(2)).then(
    code => process.exit(code),
    err => { console.error(`Error: ${err.message}`); process.exit(1); }
  );
}
