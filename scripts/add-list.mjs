#!/usr/bin/env node
// Adds an album or playlist to artist_data.json from a Spotify link or a
// pasted tracklist, so new lists need no hand-editing of JSON.
//
//   npm run add -- https://open.spotify.com/album/37mwvUCrctINwVYeayXa7h
//   npm run add -- <playlist link> --artist "Samia" --name "Live Set 2025"
//   npm run add -- --file tracks.txt --artist "Samia" --name "Bloodless"
//
// Options:
//   --artist NAME   artist to file the list under (default: the album's artist;
//                   required for playlists and --file)
//   --name NAME     list name shown on the site (default: the album or playlist name)
//   --key KEY       key in artist_data.json (default: made from the name)
//   --skip SONG     leave a song out; repeat for more (matching ignores case)
//   --file PATH     read song names from a text file, one per line
//   --html PATH     read a saved Spotify embed page instead of fetching it
//   --replace       overwrite a list that already has this key
//   --dry-run       show what would change and write nothing
//
// Spotify's public embed page holds the tracklist, so no Spotify account or
// API key is needed. Playlists show at most their first 100 songs there.

import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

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
  if (!res.ok) throw new Error(`Spotify answered ${res.status} for ${url}`);
  return res.text();
}

// Returns {type, name, artist, tracks: [{title, ms}], colors} from an embed page.
export function parseEmbedHtml(html) {
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>(.*?)<\/script>/s);
  if (!m) throw new Error('No tracklist found in the Spotify page. Spotify may have changed the page; try --file instead.');
  const entity = JSON.parse(m[1])?.props?.pageProps?.state?.data?.entity;
  if (!entity || !Array.isArray(entity.trackList)) {
    throw new Error('The Spotify page has no tracklist. Try --file instead.');
  }
  return {
    type: entity.type,
    name: entity.name || entity.title || '',
    artist: entity.type === 'album' ? (entity.subtitle || '') : '',
    tracks: entity.trackList
      .filter(t => !t.entityType || t.entityType === 'track')
      .map(t => ({ title: t.title, ms: t.duration ?? null })),
    colors: entity.visualIdentity || null
  };
}

// "1. ", "1) ", "01 - ", "1<tab>" numbering, bullets and trailing play times.
// A line that is only a number (Samia's "21") stays a song name.
export function cleanLine(line) {
  return String(line).trim()
    .replace(/^[-*•]\s+/, '')
    .replace(/^\d{1,3}\s*(?:[.)]\s+|\s-\s+|\t+)/, '')
    .replace(/\s+\d{1,2}:\d{2}(?::\d{2})?$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function tracksFromText(text) {
  return String(text).split(/\r?\n/).map(cleanLine).filter(Boolean).map(title => ({ title, ms: null }));
}

// ---------- shaping the list ----------

export function makeKey(name) {
  return String(name).trim().toLowerCase()
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9&!?]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'list';
}

// Drops skipped songs and repeats (ignoring case), keeping the first spelling.
export function buildSongList(tracks, skip = []) {
  const skipSet = new Set(skip.map(s => s.trim().toLowerCase()));
  const songs = [];
  const repeats = [];
  const skipped = [];
  const seen = new Set();
  for (const { title } of tracks) {
    const name = String(title ?? '').replace(/\s+/g, ' ').trim();
    if (!name) continue;
    const k = name.toLowerCase();
    if (skipSet.has(k)) { skipped.push(name); continue; }
    if (seen.has(k)) { repeats.push(name); continue; }
    seen.add(k);
    songs.push(name);
  }
  const unmatched = [...skipSet].filter(s => !skipped.some(n => n.toLowerCase() === s));
  return { songs, repeats, skipped, unmatched };
}

const hex = c => '#' + [c.red, c.green, c.blue].map(v => Math.round(v).toString(16).padStart(2, '0')).join('').toUpperCase();
const darken = (c, f) => ({ red: c.red * f, green: c.green * f, blue: c.blue * f });

// A starting theme from the colours Spotify picks from the cover art.
export function themeFromColors(colors) {
  const base = colors?.backgroundBase;
  const tinted = colors?.backgroundTintedBase;
  const text = colors?.textBase;
  if (!base || !tinted || !text) return null;
  return {
    backgroundColor: hex(tinted),
    textColor: hex(text),
    buttonColor: hex(base),
    buttonHoverColor: hex(darken(base, 0.7)),
    buttonTextColor: hex(text)
  };
}

// ---------- writing ----------

function findArtistKey(data, artistName, formatArtistName) {
  const want = artistName.trim().toLowerCase();
  return Object.keys(data).find(k => k.toLowerCase() === want || formatArtistName(k).toLowerCase() === want)
    ?? Object.keys(data).find(k => k.toLowerCase() === makeKey(artistName));
}

// Returns the new file texts and a summary; writes nothing.
export function planChange({ dataText, factoryText, formatArtistName, formatAlbumName }, list) {
  const data = JSON.parse(dataText);
  const notes = [];
  let factory = factoryText;

  let artistKey = findArtistKey(data, list.artist, formatArtistName);
  const newArtist = !artistKey;
  if (newArtist) {
    artistKey = makeKey(list.artist);
    data[artistKey] = { songs: {}, themes: {} };
    const display = formatArtistName(artistKey) === list.artist ? '' : `, { displayName: ${JSON.stringify(list.artist)} }`;
    const call = `  addArtistToRepo(repo, ${JSON.stringify(artistKey)}${display});\n`;
    const at = factory.lastIndexOf('\n  return repo;\n');
    if (at < 0) throw new Error('Could not find "return repo;" in SongListFactory.js');
    factory = factory.slice(0, at + 1) + call + factory.slice(at + 1);
    notes.push(`New artist "${list.artist}" (key ${artistKey}), added to SongListFactory.js.`);
  }
  const artist = data[artistKey];
  artist.songs ??= {};

  const key = list.key || makeKey(list.name);
  // List ids are shared by all artists on the site, so a key must be unique overall.
  const clash = Object.keys(data).find(k => k !== artistKey && data[k].songs?.[key]);
  if (clash) throw new Error(`${clash} already has a list "${key}". Pick another key with --key, such as --key ${key}_${artistKey}.`);
  if (artist.songs[key] && !list.replace) {
    throw new Error(`${artistKey} already has a list "${key}". Use --replace to overwrite it, or --key to pick another key.`);
  }
  if (artist.songs[key]) notes.push(`Replaced the existing "${key}" list.`);
  artist.songs[key] = list.songs;

  if (list.theme && !artist.themes?.[key]) {
    artist.themes ??= {};
    artist.themes[key] = list.theme;
    notes.push('Added a theme from the cover colours. Adjust it in artist_data.json if it looks off.');
  }

  if (formatAlbumName(key) !== list.name) {
    const anchor = "    'nonAlbumSingles': 'Non-Album Singles',";
    const entry = `    ${JSON.stringify(key)}: ${JSON.stringify(list.name)},\n`;
    if (!factory.includes(anchor)) throw new Error('Could not find the album name map in SongListFactory.js');
    if (!factory.includes(entry)) {
      factory = factory.replace(anchor, entry + anchor);
      notes.push(`Added the display name "${list.name}" to SongListFactory.js.`);
    }
  }

  const esc = artistKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const call = factory.match(new RegExp(`addArtistToRepo\\(repo, ['"]${esc}['"],[\\s\\S]*?\\n  \\}\\);`));
  if (!newArtist && call && /discography/.test(call[0])) {
    notes.push(`${list.artist} has a hand-built discography list in SongListFactory.js. Add the new songs there if they belong in it.`);
  }

  return {
    dataText: JSON.stringify(data, null, 2),
    factoryText: factory,
    artistKey,
    key,
    notes
  };
}

// ---------- command line ----------

function parseArgs(argv) {
  const opts = { skip: [] };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (a === '--artist') opts.artist = val();
    else if (a === '--name') opts.name = val();
    else if (a === '--key') opts.key = val();
    else if (a === '--skip') opts.skip.push(val());
    else if (a === '--file') opts.file = val();
    else if (a === '--html') opts.html = val();
    else if (a === '--root') opts.root = val();
    else if (a === '--replace') opts.replace = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (a.startsWith('--')) throw new Error(`Unknown option ${a}`);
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
    log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 23).map(l => l.replace(/^\/\/ ?/, '')).join('\n'));
    return opts.help ? 0 : 1;
  }
  const root = opts.root || DEFAULT_ROOT;

  let source;
  if (opts.file) {
    source = { type: 'text', name: '', artist: '', tracks: tracksFromText(readFileSync(opts.file, 'utf8')), colors: null };
  } else {
    const link = parseSpotifyLink(opts.link);
    if (!link) throw new Error('That is not a Spotify album or playlist link.');
    if (link.type === 'artist' || link.type === 'track') {
      throw new Error(`Spotify ${link.type} links only show a few songs. Use an album or playlist link.`);
    }
    const html = opts.html ? readFileSync(opts.html, 'utf8') : await fetchEmbedHtml(link);
    source = parseEmbedHtml(html);
  }

  const artist = opts.artist || source.artist;
  const name = opts.name || source.name;
  if (!artist) throw new Error('Say which artist this list goes under with --artist "Name".');
  if (!name) throw new Error('Give the list a name with --name "Name".');

  const { songs, repeats, skipped, unmatched } = buildSongList(source.tracks, opts.skip);
  if (songs.length < 2) throw new Error(`Only ${songs.length} song(s) found; a list needs at least 2.`);

  // Name formatting comes from this repo's own factory. Importing the --root copy
  // here would cache its artist_data.json before the write.
  const { formatArtistName, formatAlbumName } = await import(pathToFileURL(join(DEFAULT_ROOT, 'SongListFactory.js')).href);
  const dataPath = join(root, 'artist_data.json');
  const factoryPath = join(root, 'SongListFactory.js');
  const plan = planChange({
    dataText: readFileSync(dataPath, 'utf8'),
    factoryText: readFileSync(factoryPath, 'utf8'),
    formatArtistName,
    formatAlbumName
  }, { artist, name, key: opts.key, songs, replace: opts.replace, theme: themeFromColors(source.colors) });

  log(`${name} by ${artist}: ${songs.length} songs (key ${plan.artistKey}.${plan.key})`);
  const byTitle = new Map(source.tracks.map(t => [t.title, t.ms]));
  songs.forEach((s, i) => log(`  ${String(i + 1).padStart(2)}. ${s}${byTitle.get(s) != null ? `  ${fmtTime(byTitle.get(s))}` : ''}`));
  const short = songs.filter(s => byTitle.get(s) != null && byTitle.get(s) < 60000);
  if (short.length) log(`Under a minute: ${short.map(s => `"${s}"`).join(', ')}. Leave out with --skip if these are intros or interludes.`);
  if (skipped.length) log(`Left out: ${skipped.join(', ')}`);
  if (unmatched.length) log(`No song matched --skip ${unmatched.map(s => `"${s}"`).join(', ')}`);
  if (repeats.length) log(`Left out repeats: ${repeats.join(', ')}`);
  if (source.type === 'playlist' && source.tracks.length >= 100) log('Spotify only shows the first 100 songs of a playlist, so the list may be cut short.');
  for (const n of plan.notes) log(n);

  if (opts.dryRun) {
    log('Dry run: nothing written.');
    return 0;
  }
  writeFileSync(dataPath, plan.dataText);
  writeFileSync(factoryPath, plan.factoryText);
  log('Written. Run `npm run check`, then look at it with `python3 -m http.server`.');
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main(process.argv.slice(2)).then(
    code => process.exit(code),
    err => { console.error(`Error: ${err.message}`); process.exit(1); }
  );
}
