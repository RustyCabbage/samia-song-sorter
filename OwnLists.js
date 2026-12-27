// Lists a visitor pastes in: reading the pasted text, keeping the lists in the
// browser, and putting one in a link. No DOM, so tests run it in Node.
import {cleanLine, cleanName} from './SongText.js';

export const STORE_KEY = 'ownLists';
export const MAX_SONGS = 500;
const MAX_SONG_LENGTH = 200;
const MAX_NAME_LENGTH = 80;
const LINK_PREFIX = '#list=';

// Control characters are never part of a name (pair keys join names with one)
const CONTROL = /[\u0000-\u0008\u000E-\u001F\u007F-\u009F]/g;

// " > " sits between two songs in copied preferences, so a name cannot hold it
const tidy = (text, length) => [...cleanName(String(text ?? '').replace(CONTROL, ''))]
  .slice(0, length).join('').replace(/ > /g, ' / ').trim();

export const tidyListName = (name) => tidy(name, MAX_NAME_LENGTH);

// Names, each once (ignoring case, keeping the first spelling)
function unique(names) {
  const seen = new Set();
  const songs = [];
  const repeats = [];
  let extra = 0;
  for (const name of names) {
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) repeats.push(name);
    else if (songs.length === MAX_SONGS) extra++;
    else {
      seen.add(key);
      songs.push(name);
    }
  }
  return {songs, repeats, extra};
}

/**
 * Songs from pasted text, one per line, with track numbers and play times
 * trimmed. A line in `asIs` is a name the page filled in (from a kept list or a
 * link), so it is not trimmed again: "7 - Eleven" stays whole. Returns
 * {songs, repeats, extra}; `extra` counts songs over the limit.
 */
export function parsePaste(text, asIs = new Set()) {
  return unique(String(text ?? '').split(/\r?\n/)
    .map(line => tidy(asIs.has(line) ? line : cleanLine(line), MAX_SONG_LENGTH)));
}

// A stored or linked list made safe to use, or null. Names are tidied again
// but not trimmed of numbers, which parsePaste has already done.
function checkList(name, songs) {
  if (!Array.isArray(songs) || !songs.every(s => typeof s === 'string')) return null;
  const clean = unique(songs.map(s => tidy(s, MAX_SONG_LENGTH))).songs;
  if (clean.length < 2) return null;
  return {name: tidyListName(name) || 'My List', songs: clean};
}

export const newId = () => 'own:' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

/** The lists kept in this browser, oldest first; unreadable ones are left out */
export function loadOwnLists(storage) {
  let stored;
  try {
    stored = JSON.parse(storage.getItem(STORE_KEY));
  } catch (e) {
    return [];
  }
  if (!Array.isArray(stored)) return [];
  return stored.flatMap(item => {
    const list = typeof item?.id === 'string' && item.id.startsWith('own:') && checkList(item.name, item.songs);
    return list ? [{id: item.id, ...list}] : [];
  });
}

function write(storage, lists) {
  try {
    storage.setItem(STORE_KEY, JSON.stringify(lists));
    return true;
  } catch (e) {
    return false;
  }
}

// `name`, or "name (2)" and so on when another list already has it
export function freeName(lists, name, id) {
  const taken = new Set(lists.filter(l => l.id !== id).map(l => l.name));
  let free = name;
  for (let n = 2; taken.has(free); n++) {
    // Cut to leave room, or loading would cut the number off again
    const end = ` (${n})`;
    free = [...name].slice(0, MAX_NAME_LENGTH - end.length).join('') + end;
  }
  return free;
}

/**
 * Add a list, or change the one with `id`. Reads the stored lists first, so
 * another tab's lists are kept. Returns {list, saved}: `saved` is false when
 * the browser refuses, and the list then lasts only while the page is open.
 * `list` is null when there are under 2 songs.
 */
export function saveOwnList(storage, {id, name, songs}, known = []) {
  const checked = checkList(name, songs);
  if (!checked) return {list: null, saved: false};
  const stored = storage ? loadOwnLists(storage) : [];
  const all = [...stored, ...known.filter(k => !stored.some(s => s.id === k.id))];
  const list = {id: id ?? newId(), name: freeName(all, checked.name, id), songs: checked.songs};
  const at = stored.findIndex(l => l.id === list.id);
  if (at < 0) stored.push(list);
  else stored[at] = list;
  return {list, saved: Boolean(storage) && write(storage, stored)};
}

export function deleteOwnList(storage, id) {
  return Boolean(storage) && write(storage, loadOwnLists(storage).filter(l => l.id !== id));
}

/** The list among `lists` with this name and these songs, or undefined */
export function findSameList(lists, {name, songs}) {
  const wanted = new Set(songs);
  return lists.find(l => (l.name === name || l.name.replace(/ \(\d+\)$/, '') === name) &&
    l.songs.length === songs.length && l.songs.every(s => wanted.has(s)));
}

// The list travels after the "#", which browsers do not send to any server
export function encodeListLink(pageUrl, {name, songs}) {
  const bytes = new TextEncoder().encode(JSON.stringify([name, songs]));
  const text = btoa(Array.from(bytes, b => String.fromCharCode(b)).join(''));
  return pageUrl.split(/[?#]/)[0] + LINK_PREFIX + text.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export const isListLink = (hash) => String(hash).startsWith(LINK_PREFIX);

/** {name, songs} from a link's "#list=..." part, or null when it is damaged */
export function decodeListLink(hash) {
  if (!isListLink(hash)) return null;
  try {
    const text = atob(hash.slice(LINK_PREFIX.length).replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = Uint8Array.from(text, c => c.charCodeAt(0));
    const [name, songs] = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
    return checkList(name, songs);
  } catch (e) {
    return null;
  }
}
