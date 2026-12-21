// Editing lists already on the site, for the local add page
// (scripts/add-server.mjs): an album or playlist list's songs, name and
// colours; deleting one; and editing or starting the hand-built discography
// lists in SongListFactory.js. Every function takes the two file texts and
// returns new ones; nothing is written here.
//
// A discography list is an array in SongListFactory.js of whole albums
// (`...samia.songs.honey`) and single songs typed in quotes, passed to
// addArtistToRepo as `discography: { songs: <array> }`. This file reads
// that array and writes it back, one entry per line.

import { cleanName, checkName, checkSong } from './add-list.mjs';
import { themeProblems } from './cover-theme.mjs';

const has = (obj, k) => obj != null && Object.hasOwn(obj, k);
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const IDENT = /^[A-Za-z_$][\w$]*$/;

// ---------- reading SongListFactory.js ----------

// The same as formatArtistName and formatAlbumName in SongListFactory.js,
// with the album name map read from the file's text, so a name set a moment
// ago is seen (the module itself is cached once imported).
export const defaultArtistName = key => key.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
export const defaultAlbumName = key => key.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim().replace(/\b\w/g, l => l.toUpperCase());

// A JS string literal's value: '...' or "..." with \' \" \\ escapes
const STRING = String.raw`(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')`;
const ONE_STRING = new RegExp(`^${STRING}$`);

function stringValue(lit) {
  // The whole text one string literal, not 'a' + 'b'
  if (!ONE_STRING.test(lit)) return null;
  if (lit[0] === '"') { try { return JSON.parse(lit); } catch { return null; } }
  return lit.slice(1, -1).replace(/\\(.)/g, '$1');
}

function albumMapBlock(factory) {
  const m = factory.match(/const albumMap = \{\n([\s\S]*?)\n  \};/);
  if (!m) throw new Error('Could not find the album name map in SongListFactory.js');
  return m;
}

export function albumName(factory, key) {
  const m = albumMapBlock(factory);
  for (const line of m[1].split('\n')) {
    const e = line.match(new RegExp(`^\\s*(${STRING}):\\s*(${STRING}),?\\s*$`));
    if (e && stringValue(e[1]) === key) return stringValue(e[2]);
  }
  return defaultAlbumName(key);
}

// The album name map's line for a key, if it has one
const mapLine = key => new RegExp(`^ *['"]${escapeRe(key)}['"]: .*,\\n`, 'm');

// Sets the name the site shows for a list key: changes its line in the
// album name map, adds one at the top, or drops it when the name is what
// the key spells anyway.
function setAlbumName(factory, key, name) {
  albumMapBlock(factory);
  const line = `    ${JSON.stringify(key)}: ${JSON.stringify(name)},\n`;
  // Functions: in a replacement string, "$&" and the like in a name are patterns
  if (mapLine(key).test(factory)) return factory.replace(mapLine(key), () => name === defaultAlbumName(key) ? '' : line);
  if (name === defaultAlbumName(key)) return factory;
  return factory.replace('const albumMap = {\n', () => `const albumMap = {\n${line}`);
}

// Artists other than this one with a list under the same key. The name map
// and the site's list ids are per key, so such a list is shared.
const sharedWith = (data, artistKey, key) => Object.keys(data).filter(k => k !== artistKey && has(data[k].songs, key));

// Whether SongListFactory.js names this list key in code (songs.x,
// themes.x, songs["x"]), as the discography arrays and the default theme do
function namedInCode(factory, key) {
  const k = escapeRe(key);
  return new RegExp(`\\.(?:songs|themes)(?:\\.${k}\\b|\\[\\s*['"]${k}['"]\\s*\\])`).test(factory.replace(/^\s*\/\/.*$/gm, ''));
}

// The addArtistToRepo call for an artist: { start, end, text, config }
function artistCall(factory, artistKey) {
  const re = new RegExp(`^  addArtistToRepo\\(repo, ['"]${escapeRe(artistKey)}['"](?:\\);|, \\{[\\s\\S]*?\\n?\\s*\\}\\);)`, 'm');
  const m = factory.match(re);
  if (!m) return null;
  return { start: m.index, end: m.index + m[0].length, text: m[0] };
}

function displayNameIn(callText) {
  const m = callText?.match(new RegExp(`displayName:\\s*(${STRING})`));
  return m ? stringValue(m[1]) : null;
}

function excludedIn(callText) {
  const m = callText?.match(/excludeAlbums:\s*\[([^\]]*)\]/);
  if (!m) return [];
  return [...m[1].matchAll(new RegExp(STRING, 'g'))].map(x => stringValue(x[0]));
}

// Splits an array's text at the commas that are not inside a string
function splitEntries(body) {
  const parts = [];
  let cur = '', quote = null;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (quote) {
      cur += c;
      if (c === '\\') cur += body[++i] ?? '';
      else if (c === quote) quote = null;
    } else if (c === ',') { parts.push(cur); cur = ''; }
    else if (c === '/' && (body[i + 1] === '/' || body[i + 1] === '*')) return null; // a comment
    else { if (c === '"' || c === "'") quote = c; cur += c; }
  }
  parts.push(cur);
  return parts;
}

// The discography array for an artist: { name, start, end, items } where
// items are { album: key } and { song: name }, or { name, error } when the
// array holds something this page cannot read.
export function readDiscography(factory, artistKey) {
  const call = artistCall(factory, artistKey);
  if (!call || !/\bdiscography\s*:/.test(call.text)) return null;
  const v = call.text.match(/discography:\s*\{\s*songs:\s*([A-Za-z_$][\w$]*)\s*\}/);
  if (!v) return { name: `${artistKey} discography`, error: 'This page cannot edit this discography (it is not "discography: { songs: <name> }"). Edit it by hand.' };
  const name = v[1];
  const decl = factory.match(new RegExp(`^  const ${escapeRe(name)} = \\[\\n([\\s\\S]*?)\\n  \\];\\n`, 'm'));
  if (!decl) return { name, error: `Could not find the array ${name} in SongListFactory.js.` };
  // The names the array uses for this artist's data: ARTIST_DATA.x, or a
  // const set to it (const samia = ARTIST_DATA.samia;)
  const aliases = [`ARTIST_DATA.${artistKey}`, `ARTIST_DATA[${JSON.stringify(artistKey)}]`];
  const consts = [...factory.matchAll(new RegExp(`^  const ([A-Za-z_$][\\w$]*) = ARTIST_DATA(?:\\.${escapeRe(artistKey)}|\\[['"]${escapeRe(artistKey)}['"]\\]);`, 'gm'))].map(a => a[1]);
  aliases.push(...consts);
  const items = [];
  // Comments would be lost when the array is written back
  const parts = splitEntries(decl[1]);
  if (!parts) return { name, error: `The list ${name} in SongListFactory.js has comments in it, which saving here would drop. Edit it by hand.` };
  for (const raw of parts.map(p => p.trim()).filter(Boolean)) {
    const song = stringValue(raw);
    if (song !== null) { items.push({ song }); continue; }
    const spread = raw.match(/^\.\.\.\s*(.+?)\.songs(?:\.([A-Za-z_$][\w$]*)|\[\s*(['"])(.*?)\3\s*\])$/);
    if (spread && aliases.includes(spread[1].replace(/\s/g, ''))) { items.push({ album: spread[2] ?? spread[4] }); continue; }
    return { name, error: `The list ${name} in SongListFactory.js holds "${raw}", which this page cannot edit. Edit it by hand.` };
  }
  return { name, start: decl.index, end: decl.index + decl[0].length, items, alias: consts[0] ?? null };
}

// An album in a discography array: through the artist's const when the
// file has one (samia.songs.honey), else ARTIST_DATA.<artist>
function albumRef(artistKey, key, alias) {
  const base = alias ?? (IDENT.test(artistKey) ? `ARTIST_DATA.${artistKey}` : `ARTIST_DATA[${JSON.stringify(artistKey)}]`);
  return `...${base}.songs${IDENT.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`}`;
}

function writeDiscographyArray(name, artistKey, items, alias = null) {
  const lines = items.map(i => `    ${i.album !== undefined ? albumRef(artistKey, i.album, alias) : JSON.stringify(i.song)}`);
  return `  const ${name} = [\n${lines.join(',\n')}\n  ];\n`;
}

// ---------- each name once ----------

// How often each song name is in an artist's discography, albums opened out:
// lower-case name -> { name, count }. Empty without a readable discography.
export function discographyCounts(data, factory, artistKey) {
  const counts = new Map();
  for (const i of readDiscography(factory, artistKey)?.items ?? []) {
    for (const s of i.album !== undefined ? data[artistKey].songs[i.album] ?? [] : [i.song]) {
      const name = cleanName(s);
      const k = name.toLowerCase();
      counts.set(k, { name, count: (counts.get(k)?.count ?? 0) + 1 });
    }
  }
  return counts;
}

// Throws when the discography holds a name twice. With before (the counts
// before a change), only for repeats the change brings in.
export function checkDiscography(data, factory, artistKey, fix, before = new Map()) {
  const repeats = [...discographyCounts(data, factory, artistKey)]
    .filter(([k, r]) => r.count > 1 && r.count > (before.get(k)?.count ?? 0))
    .map(([, r]) => r.name);
  if (repeats.length) throw new Error(`The discography has a song twice: ${repeats.join(', ')}. ${fix}`);
}

// ---------- where a list shows ----------

// Sets where a list shows on the site: as its own list in the picker (its
// key not in the artist's excludeAlbums) and inside the artist's
// discography (spread in whole, added at the end). shown or inDiscography
// left undefined stays as it is. Works on LF text; returns the new factory
// text and what changed, in words.
export function placeList(data, factory, artistKey, key, { shown, inDiscography } = {}) {
  const changes = [];
  const a = data[artistKey];
  const listName = albumName(factory, key);
  if (inDiscography !== undefined) {
    const disco = readDiscography(factory, artistKey);
    const there = Boolean(disco?.items?.some(i => i.album === key));
    if (inDiscography !== there) {
      if (!disco) throw new Error(`${defaultArtistName(artistKey)} has no discography list yet. Start one under Edit a List first.`);
      if (disco.error) throw new Error(disco.error);
      const items = inDiscography ? [...disco.items, { album: key }] : disco.items.filter(i => i.album !== key);
      if (!items.length) throw new Error(`${listName} is the only thing in the discography, so it can't come out.`);
      const before = discographyCounts(data, factory, artistKey);
      factory = factory.slice(0, disco.start) + writeDiscographyArray(disco.name, artistKey, items, disco.alias) + factory.slice(disco.end);
      if (inDiscography) checkDiscography(data, factory, artistKey, `Take them out of ${listName} or the discography first, so each name appears once.`, before);
      changes.push(inDiscography ? 'added to the discography' : 'taken out of the discography');
    }
  }
  if (shown !== undefined) {
    const call = artistCall(factory, artistKey);
    if (!call) throw new Error(`No artist "${artistKey}" on the site.`);
    const excluded = excludedIn(call.text);
    if (shown === excluded.includes(key)) {
      // List ids are per key, so of two shown under one key the site keeps one.
      // (Deleting a hidden list also comes here, with its songs already gone.)
      if (shown && has(a.songs, key)) {
        const other = sharedWith(data, artistKey, key).find(k => showsList(factory, k, key));
        if (other) {
          const who = displayNameIn(artistCall(factory, other).text) || defaultArtistName(other);
          throw new Error(`${who} already shows a list with the key "${key}", and the site can only show one of the two. Hide the ${who} list first.`);
        }
      }
      if (/includeAlbums\s*:/.test(call.text)) throw new Error(`${defaultArtistName(artistKey)}'s line in SongListFactory.js picks its lists with includeAlbums, so edit which lists show by hand.`);
      let text;
      const list = shown ? excluded.filter(k => k !== key) : [...excluded, key];
      const arr = `excludeAlbums: [${list.map(k => `'${k.replace(/['\\]/g, '\\$&')}'`).join(', ')}]`;
      if (/excludeAlbums\s*:/.test(call.text)) {
        if (!/excludeAlbums:\s*\[[^\]]*\]/.test(call.text)) throw new Error(`Could not read ${defaultArtistName(artistKey)}'s excludeAlbums in SongListFactory.js. Edit it by hand.`);
        text = call.text.replace(/excludeAlbums:\s*\[[^\]]*\]/, () => arr);
      } else if (!call.text.includes('{')) {
        text = call.text.replace(/\);$/, () => `, {\n    ${arr}\n  });`);
      } else {
        // First in the options, so a trailing comma or comment there does no harm
        text = call.text.replace(/, \{/, () => `, {\n    ${arr},`);
      }
      factory = factory.slice(0, call.start) + text + factory.slice(call.end);
      changes.push(shown ? 'shown on its own' : 'hidden from the picker');
    }
  }
  return { factory, changes };
}

// Whether this artist's list with this key is in the picker
function showsList(factory, artistKey, key) {
  const call = artistCall(factory, artistKey);
  if (!call || excludedIn(call.text).includes(key)) return false;
  const only = call.text.match(/includeAlbums:\s*\[([^\]]*)\]/);
  return !only || [...only[1].matchAll(new RegExp(STRING, 'g'))].some(x => stringValue(x[0]) === key);
}

// Where a list shows now: { shown, inDiscography }
export function whereShown(factory, artistKey, key) {
  const call = artistCall(factory, artistKey);
  const disco = readDiscography(factory, artistKey);
  return { shown: Boolean(call) && !excludedIn(call.text).includes(key), inDiscography: Boolean(disco?.items?.some(i => i.album === key)) };
}

// Whether an artist still has something on the site: a list shown on its
// own, or a discography
export function artistOnSite(data, factory, artistKey) {
  const call = artistCall(factory, artistKey);
  if (!call) return false;
  if (/\bdiscography\s*:/.test(call.text)) return true;
  const excluded = excludedIn(call.text);
  return Object.entries(data[artistKey]?.songs ?? {}).some(([k, s]) => !excluded.includes(k) && Array.isArray(s) && s.length);
}

// ---------- what the page shows ----------

// The site's default colours (DEFAULT_THEME in SongListFactory.js), which
// an artist without colours of their own falls back to
export function defaultTheme(dataText, factoryText) {
  const m = factoryText.match(/DEFAULT_THEME = ARTIST_DATA\.([\w$]+)\.themes\.([\w$]+);/);
  return m ? JSON.parse(dataText)[m[1]]?.themes?.[m[2]] ?? null : null;
}

// Every artist on the site with its lists and discography, for Edit a List
export function listsForPage(dataText, factoryText) {
  const data = JSON.parse(dataText);
  const factory = factoryText.replace(/\r\n/g, '\n');
  return Object.keys(data).flatMap(artistKey => {
    const call = artistCall(factory, artistKey);
    if (!call) return []; // not on the site (its line is missing or commented out)
    const a = data[artistKey];
    const excluded = excludedIn(call.text);
    const disco = readDiscography(factory, artistKey);
    const lists = Object.entries(a.songs ?? {}).map(([key, songs]) => ({
      key,
      name: albumName(factory, key),
      songs,
      theme: a.themes?.[key] ?? null,
      shown: !excluded.includes(key),
      inDiscography: Boolean(disco?.items?.some(i => i.album === key)),
      // Named in SongListFactory.js's code: the site's default colours
      // come from Bloodless, and discographies spread albums in
      inCode: namedInCode(factory, key),
      sharedWith: sharedWith(data, artistKey, key)
    }));
    const name = displayNameIn(call.text) || defaultArtistName(artistKey);
    // What "Start a Discography" begins with: the shown albums in data
    // order, leaving out one that repeats a song from an earlier one
    let start = null;
    if (!disco) {
      const seen = new Set(), items = [], leftOut = [];
      for (const l of lists.filter(x => x.shown)) {
        if (l.songs.some(s => seen.has(s.toLowerCase()))) { leftOut.push({ key: l.key, name: l.name }); continue; }
        l.songs.forEach(s => seen.add(s.toLowerCase()));
        items.push({ album: l.key });
      }
      start = { items, leftOut };
    }
    return [{
      key: artistKey,
      name,
      theme: a.theme ?? null,
      lists,
      discography: disco && (disco.error ? { error: disco.error } : { items: disco.items, key: `${artistKey}_discography`, name: `${name} Discography` }),
      start
    }];
  });
}

// ---------- checks ----------

function checkSongs(songs, what) {
  if (!Array.isArray(songs) || songs.some(s => typeof s !== 'string')) throw new Error('No songs given.');
  const clean = songs.map(s => checkSong(cleanName(s)));
  if (clean.some(s => !s)) throw new Error('A song has no name. Type one or remove the song.');
  const seen = new Map();
  const repeats = [];
  for (const s of clean) {
    const k = s.toLowerCase();
    if (seen.has(k)) repeats.push(s); else seen.set(k, s);
  }
  if (repeats.length) throw new Error(`${what} has a song twice: ${[...new Set(repeats)].join(', ')}. Each name can be in a list once.`);
  if (clean.length < 2) throw new Error(`${what} needs at least 2 songs.`);
  return clean;
}

// The five colours from the page, and the backdrop colours and cover link
// too when the page sends them (colours taken from a cover with Change)
function checkTheme(theme, old) {
  const t = { ...(old ?? {}) };
  for (const k of ['backgroundColor', 'textColor', 'buttonColor', 'buttonHoverColor', 'buttonTextColor']) t[k] = String(theme?.[k] ?? '').toUpperCase();
  if (Array.isArray(theme?.meshColors) && theme.meshColors.length === 4) t.meshColors = theme.meshColors.map(c => String(c).toUpperCase());
  if (typeof theme?.cover === 'string' && /^(?:album|playlist|artist)\/[A-Za-z0-9]{22}$/.test(theme.cover)) t.cover = theme.cover;
  const problems = themeProblems(t);
  if (problems.length) throw new Error(`Those colours do not work: ${problems.join('; ')}.`);
  return t;
}

function texts(dataText, factoryText) {
  return {
    data: JSON.parse(dataText),
    factory: factoryText.replace(/\r\n/g, '\n'),
    out: (data, factory) => ({
      dataText: dataText.includes('\r\n') ? JSON.stringify(data, null, 2).replace(/\n/g, '\r\n') : JSON.stringify(data, null, 2),
      factoryText: factoryText.includes('\r\n') ? factory.replace(/\n/g, '\r\n') : factory
    })
  };
}

// ---------- changes ----------

// An album or playlist list: new songs (in order), name and colours, with
// renames ([old, new]) carried into the artist's discography where the old
// name is typed there. Or delete: true. Returns { dataText, factoryText,
// files, notes, summary }.
export function planEdit(dataText, factoryText, { artistKey, key, name, songs, renames = [], theme, remove = false, shown, inDiscography }) {
  const { data, factory: f0, out } = texts(dataText, factoryText);
  let factory = f0;
  const a = data[artistKey];
  if (!a || !has(a.songs, key)) throw new Error(`No list "${key}" for ${artistKey}.`);
  const notes = [];
  const files = new Set();
  const listName = albumName(factory, key);
  const disco = readDiscography(factory, artistKey);

  if (remove) {
    if (disco?.items?.some(i => i.album === key)) throw new Error(`${listName} is in the discography list. Take it out of the discography first.`);
    if (namedInCode(factory, key)) throw new Error(`SongListFactory.js uses ${listName} in its code (a discography or the site's default colours), so it can't be deleted here.`);
    if (Object.keys(a.songs).length === 1) throw new Error(`${listName} is the only list for this artist, so it can't be deleted.`);
    delete a.songs[key];
    if (has(a.themes, key)) delete a.themes[key];
    files.add('artist_data.json');
    // The name map line stays while another artist has a list with this key
    const before = factory;
    if (!sharedWith(data, artistKey, key).length) factory = factory.replace(mapLine(key), '');
    // A hidden list's key leaves the artist's excludeAlbums too
    if (!whereShown(factory, artistKey, key).shown && !/includeAlbums\s*:/.test(artistCall(factory, artistKey)?.text ?? '')) {
      factory = placeList(data, factory, artistKey, key, { shown: true }).factory;
    }
    if (factory !== before) files.add('SongListFactory.js');
    return { ...out(data, factory), files: [...files], notes, summary: `Deleted ${listName}.`, message: `Delete ${listName} (${defaultArtistName(artistKey)})` };
  }

  const clean = checkSongs(songs, listName);
  const old = a.songs[key];
  const changes = [];
  if (JSON.stringify(clean) !== JSON.stringify(old)) {
    a.songs[key] = clean;
    files.add('artist_data.json');
    const oldSet = new Set(old), newSet = new Set(clean);
    const renamed = renames.filter(([o, n]) => typeof o === 'string' && typeof n === 'string' && oldSet.has(o) && newSet.has(cleanName(n)) && o !== cleanName(n));
    const renamedFrom = new Set(renamed.map(([o]) => o)), renamedTo = new Set(renamed.map(([, n]) => cleanName(n)));
    const added = clean.filter(s => !oldSet.has(s) && !renamedTo.has(s));
    const removed = old.filter(s => !newSet.has(s) && !renamedFrom.has(s));
    if (renamed.length) changes.push(`${renamed.length} renamed`);
    if (removed.length) changes.push(`${removed.length} removed`);
    if (added.length) changes.push(`${added.length} added`);
    if (!changes.length) changes.push('new order');
    // Renames reach the discography where the old name is typed in it
    if (renamed.length && disco?.items) {
      let hit = 0;
      for (const i of disco.items) {
        const r = renamed.find(([o]) => i.song === o);
        if (r) { i.song = cleanName(r[1]); hit++; }
      }
      if (hit) {
        factory = factory.slice(0, disco.start) + writeDiscographyArray(disco.name, artistKey, disco.items, disco.alias) + factory.slice(disco.end);
        notes.push(`Renamed ${hit} song${hit === 1 ? '' : 's'} in the discography list too.`);
      }
    } else if (renamed.length && disco?.error) {
      notes.push('Could not read the discography list; rename these songs there by hand if they are in it.');
    }
    const typedInDisco = new Set((disco?.items ?? []).filter(i => i.song !== undefined).map(i => i.song));
    const stillThere = removed.filter(s => typedInDisco.has(s));
    if (stillThere.length) notes.push(`Still in the discography list: ${stillThere.join(', ')}. Remove them there too if needed.`);
  }

  const newName = cleanName(name ?? listName);
  if (!newName) throw new Error('The list needs a name.');
  checkName(newName, 'The list name');
  if (newName !== listName) {
    const others = sharedWith(data, artistKey, key);
    if (others.length) throw new Error(`The name of "${key}" is shared with ${others.map(defaultArtistName).join(', ')}'s list of that key, so it can't be renamed here. Edit it by hand in SongListFactory.js.`);
    factory = setAlbumName(factory, key, newName);
    changes.push(`named "${newName}"`);
  }

  if (theme != null) {
    // A list without its own colours: start from the artist's backdrop, not its photo link
    const t = checkTheme(theme, a.themes?.[key] ?? (a.theme ? { meshColors: a.theme.meshColors } : null));
    if (JSON.stringify(t) !== JSON.stringify(a.themes?.[key])) {
      a.themes ??= {};
      a.themes[key] = t;
      files.add('artist_data.json');
      changes.push('new colours');
    }
  }
  // Where it shows: own list in the picker, in the discography
  const placed = placeList(data, factory, artistKey, key, {
    shown: typeof shown === 'boolean' ? shown : undefined,
    inDiscography: typeof inDiscography === 'boolean' ? inDiscography : undefined
  });
  factory = placed.factory;
  changes.push(...placed.changes);
  if (placed.changes.length && !artistOnSite(data, factory, artistKey)) {
    throw new Error(`That would leave ${defaultArtistName(artistKey)} with nothing on the site. Keep a list shown on its own, or start a discography.`);
  }
  const now = whereShown(factory, artistKey, key);
  if (placed.changes.length && !now.shown && !now.inDiscography) notes.push(`${newName} is not on the site now. Its songs stay in artist_data.json.`);
  if (factory !== f0) files.add('SongListFactory.js');
  if (!files.size) throw new Error('Nothing changed.');
  // The discography takes this list in (or types its songs): it must still
  // hold each name once
  checkDiscography(data, factory, artistKey, 'Change the song here or in the discography so each name appears once.',
    discographyCounts(JSON.parse(dataText), f0, artistKey));
  return {
    ...out(data, factory),
    files: ADD_ORDER.filter(x => files.has(x)),
    notes,
    summary: `Saved ${newName}: ${changes.join(', ')}.`,
    message: `Edit ${newName} (${defaultArtistName(artistKey)}): ${changes.join(', ')}`
  };
}

const ADD_ORDER = ['artist_data.json', 'SongListFactory.js'];

// An artist's discography list: items in order ({ album } or { song }) and
// the artist's colours (theme, which the discography and lists without
// their own colours use). Starts the list when the artist has none.
export function planDiscography(dataText, factoryText, { artistKey, items, theme }) {
  const { data, factory: f0, out } = texts(dataText, factoryText);
  let factory = f0;
  const a = data[artistKey];
  const call = artistCall(factory, artistKey);
  if (!a || !call) throw new Error(`No artist "${artistKey}" on the site.`);
  const name = `${displayNameIn(call.text) || defaultArtistName(artistKey)} Discography`;
  if (!Array.isArray(items) || !items.length) throw new Error('The discography is empty.');
  const clean = items.map(i => {
    if (typeof i?.album === 'string') {
      if (!has(a.songs, i.album)) throw new Error(`No list "${i.album}" for this artist.`);
      return { album: i.album };
    }
    if (typeof i?.song === 'string') return { song: checkName(cleanName(i.song)) };
    throw new Error('The discography holds something that is neither an album nor a song.');
  });
  // Songs are keyed by name: the whole list, albums opened out, once each
  checkSongs(clean.flatMap(i => i.album !== undefined ? a.songs[i.album] : [i.song]), name);

  const disco = readDiscography(factory, artistKey);
  if (disco?.error) throw new Error(disco.error);
  const changes = [];
  if (disco) {
    if (JSON.stringify(disco.items) !== JSON.stringify(clean)) {
      factory = factory.slice(0, disco.start) + writeDiscographyArray(disco.name, artistKey, clean, disco.alias) + factory.slice(disco.end);
      changes.push('new songs or order');
    }
  } else {
    // A new array before the artist's call, and the call given a discography
    const varName = `${artistKey.replace(/[^A-Za-z0-9]+(.)?/g, (_, c) => (c ?? '').toUpperCase()).replace(/^[^A-Za-z_$]+/, '')}Discography`.replace(/^./, c => c.toLowerCase());
    if (!IDENT.test(varName) || new RegExp(`\\b${escapeRe(varName)}\\b`).test(factory)) throw new Error(`Could not pick a name for the new list in SongListFactory.js (${varName}).`);
    const disc = `discography: {\n      songs: ${varName}\n    }`;
    // First in the config, so a trailing comma or comment there does no harm
    const newCall = !call.text.includes('{')
      ? call.text.replace(/\);$/, `, {\n    ${disc}\n  });`)
      : call.text.replace(/, \{/, `, {\n    ${disc},`);
    factory = factory.slice(0, call.start) + writeDiscographyArray(varName, artistKey, clean) + newCall + factory.slice(call.end);
    changes.push('started');
  }
  if (theme != null) {
    const t = checkTheme(theme, a.theme);
    if (JSON.stringify(t) !== JSON.stringify(a.theme)) {
      a.theme = t;
      changes.push('new artist colours');
    }
  }
  if (!changes.length) throw new Error('Nothing changed.');
  const files = [];
  if (JSON.stringify(data) !== JSON.stringify(JSON.parse(dataText))) files.push('artist_data.json');
  if (factory !== f0) files.push('SongListFactory.js');
  const verb = changes[0] === 'started' ? 'Start' : 'Edit';
  return {
    ...out(data, factory),
    files,
    notes: [],
    summary: verb === 'Start' ? `Started ${name}.` : `Saved ${name}: ${changes.join(', ')}.`,
    message: verb === 'Start' ? `Start ${name}` : `Edit ${name}: ${changes.join(', ')}`
  };
}
