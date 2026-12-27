// One file holding everything saved in the browser: rankings, past rankings,
// sorts in progress and your own lists. Restoring adds the file to what is
// already saved. No DOM, so tests run it in Node.
import {fitsList, isRecord, PAST, PREFIX} from './SavedSort.js';
import {findSameList, freeName, loadOwnLists, newId, STORE_KEY} from './OwnLists.js';

const APP = 'samia-song-sorter';
const VERSION = 1;

function parse(text) {
  try {
    return JSON.parse(text);
  } catch (e) {
    return null;
  }
}

/** The backup of everything in `storage`, as a plain object */
export function makeBackup(storage, now = Date.now()) {
  const backup = {app: APP, v: VERSION, madeAt: now, lists: loadOwnLists(storage), saves: [], past: []};
  const keys = Array.from({length: storage.length}, (_, i) => storage.key(i));
  for (const key of keys) {
    const inProgressOrFinished = key.startsWith(PREFIX);
    if (!inProgressOrFinished && !key.startsWith(PAST)) continue;
    const record = parse(storage.getItem(key));
    if (!isRecord(record)) continue;
    if (inProgressOrFinished) backup.saves.push({listId: key.slice(PREFIX.length), record});
    else if (record.finished) {
      backup.past.push({listId: key.slice(PAST.length, -(record.runId.length + 1)), record});
    }
  }
  return backup;
}

export const isEmptyBackup = (backup) => !backup.lists.length && !backup.saves.length && !backup.past.length;

/** A backup file's text, with anything damaged left out; null when it is not a backup */
export function readBackup(text) {
  const data = parse(text);
  if (data?.app !== APP || data.v !== VERSION || typeof data.madeAt !== 'number' ||
    Number.isNaN(new Date(data.madeAt).getTime())) return null;
  const entries = (list, ok) => (Array.isArray(list) ? list : [])
    .filter(e => typeof e?.listId === 'string' && e.listId !== '' && ok(e.record));
  return {
    madeAt: data.madeAt,
    lists: loadOwnLists({getItem: () => JSON.stringify(data.lists ?? [])}),
    saves: entries(data.saves, isRecord),
    past: entries(data.past, r => isRecord(r) && r.finished === true)
  };
}

const sameSongs = (a, b) => a.length === b.length && a.every(s => b.includes(s));

// The file's sort is this one with more answered: nothing here would be lost
function carriesOn(incoming, local) {
  if (incoming.mergeInsertion !== local.mergeInsertion || incoming.order.join('\n') !== local.order.join('\n')) {
    return false;
  }
  const pairs = (r) => [...r.decisions.map(p => `d${p.join('\n')}`), ...r.imports.map(p => `i${p.join('\n')}`)];
  const theirs = new Set(pairs(incoming));
  return theirs.size > pairs(local).length && pairs(local).every(p => theirs.has(p));
}

/**
 * What restoring `backup` would write, without writing it. `songsOf(listId)`
 * gives the site's songs for a list, or null. Returns {writes, both, kept}:
 * `writes` is a Map of storage key to value, `both` the lists ranked here and
 * in the file, `kept` the lists whose sort in progress here stays in place of
 * the file's.
 */
export function planRestore(storage, backup, songsOf) {
  const writes = new Map();
  const both = [];
  const kept = [];
  const read = (key) => writes.get(key) ?? storage.getItem(key);

  // Your own lists first: a list may arrive under another id
  const lists = loadOwnLists(storage);
  // Matched by songs only with a list the file has no other copy of
  const unmatched = lists.filter(l => !backup.lists.some(b => b.id === l.id));
  const ids = new Map();
  let added = false;
  for (const list of backup.lists) {
    const here = lists.find(l => l.id === list.id);
    const same = here && sameSongs(here.songs, list.songs) ? here : findSameList(unmatched, list);
    if (same) {
      ids.set(list.id, same.id);
      continue;
    }
    // Changed since on one side: both versions stay, as two lists
    const id = here ? newId() : list.id;
    ids.set(list.id, id);
    lists.push({id, name: freeName(lists, list.name, id), songs: list.songs});
    added = true;
  }
  if (added) writes.set(STORE_KEY, JSON.stringify(lists));
  const target = (listId) => ids.get(listId) ?? listId;
  const songs = (listId) => lists.find(l => l.id === listId)?.songs ?? songsOf(listId);
  const listName = (listId) => lists.find(l => l.id === listId)?.name;

  const addPast = (listId, record) => {
    const key = `${PAST}${listId}:${record.runId}`;
    if (read(key) === null && parse(read(PREFIX + listId))?.runId !== record.runId) {
      writes.set(key, JSON.stringify(record));
    }
  };

  for (const {listId: from, record} of backup.saves) {
    const listId = target(from);
    const key = PREFIX + listId;
    const stored = parse(read(key));
    const here = isRecord(stored) ? stored : null;
    const listSongs = songs(listId);
    // The page deletes a save that no longer fits its list
    const fits = !listSongs || fitsList(record, listSongs);
    const hereFits = here && (!listSongs || fitsList(here, listSongs));
    // A finished ranking here is never written over: it joins the past ones
    const take = () => {
      if (here?.finished) writes.set(`${PAST}${listId}:${here.runId}`, read(key));
      writes.set(key, JSON.stringify(record));
    };

    if (record.finished) {
      if (here?.runId === record.runId || read(`${PAST}${listId}:${record.runId}`) !== null) continue;
      if (here?.finished) both.push({listId, name: listName(listId)});
      if (!fits) addPast(listId, record);
      else if (!hereFits || (here.finished && record.savedAt > here.savedAt)) take();
      else addPast(listId, record);
    } else if (fits) {
      if (!here) take();
      else if (here.finished) {
        // Newer than the ranking: a later go at the list, as Rank Again is
        if (!hereFits || record.savedAt > here.savedAt) take();
      } else if (!hereFits || carriesOn(record, here)) take();
      else if (JSON.stringify([here.decisions, here.imports]) !== JSON.stringify([record.decisions, record.imports])) {
        kept.push({listId, name: listName(listId)});
      }
    }
  }
  for (const {listId, record} of backup.past) addPast(target(listId), record);

  return {writes, both, kept};
}

/** Write a plan's `writes`, all or none. Returns false when the browser refuses. */
export function applyRestore(storage, writes) {
  const before = [...writes.keys()].map(key => [key, storage.getItem(key)]);
  try {
    for (const [key, value] of writes) storage.setItem(key, value);
    return true;
  } catch (e) {
    // New keys go first, which makes room to put the changed ones back
    for (const [key, value] of before) if (value === null) storage.removeItem(key);
    for (const [key, value] of before) if (value !== null) storage.setItem(key, value);
    return false;
  }
}
