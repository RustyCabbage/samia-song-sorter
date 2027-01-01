// Keeps one sort per song list in the browser (localStorage), either in
// progress or finished, so it can be picked up after a refresh or a closed
// tab. Each function takes the storage object so tests can pass their own.

export const PREFIX = 'savedSort:';
// Finished rankings set aside by a later sort of the list, one key each
export const PAST = 'pastRanking:';
const VERSION = 1;

// The save as stored, or null when there is none or it cannot be read
function readRecord(storage, listId) {
  try {
    return JSON.parse(storage.getItem(PREFIX + listId));
  } catch (e) {
    return null;
  }
}

const answerCount = (record) => (record.decisions?.length ?? 0) + (record.imports?.length ?? 0);

/**
 * Whether the stored save belongs to another run of this list (`runId`, one
 * per start or resume; another tab, say) and is a finished ranking, or holds
 * at least as many answers as `snapshot`
 */
export function isAheadElsewhere(storage, listId, snapshot) {
  const stored = readRecord(storage, listId);
  return stored !== null && stored.v === VERSION && stored.runId !== snapshot.runId &&
    (stored.finished === true || answerCount(stored) >= answerCount(snapshot));
}

/**
 * Save `snapshot` (from songSorterFactory.getSnapshot, plus the run's `runId`)
 * for `listId`. `savedAt` is the snapshot's `lastAnswerAt` when it has one,
 * else `now`. Returns false when the browser refuses (storage blocked or
 * full), or when another run is ahead (isAheadElsewhere).
 */
export function saveSort(storage, listId, snapshot, now = Date.now()) {
  if (isAheadElsewhere(storage, listId, snapshot)) return false;
  try {
    const {lastAnswerAt, ...rest} = snapshot;
    const record = {v: VERSION, savedAt: lastAnswerAt ?? now, ...rest};
    storage.setItem(PREFIX + listId, JSON.stringify(record));
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * Store a finished sort for `listId`, over whatever is there: `result` is
 * {order, mergeInsertion, ranking, log, runId}, `log` every answer in the
 * history with dropped ones marked. `savedAt` is the finish time. Returns
 * false when the browser refuses.
 */
export function saveFinished(storage, listId, result, now = Date.now()) {
  try {
    storage.setItem(PREFIX + listId, JSON.stringify({v: VERSION, finished: true, savedAt: now, ...result}));
    return true;
  } catch (e) {
    return false;
  }
}

export function clearSort(storage, listId) {
  try {
    storage.removeItem(PREFIX + listId);
  } catch (e) {
    // Storage blocked: nothing was saved either
  }
}

// A finished record that holds together, whatever songs its list has now
const isFinished = (record) => record?.finished === true && Array.isArray(record.order) &&
  fitsList(record, record.order);

/**
 * The list's stored finished ranking, or null. Unlike loadSort it removes
 * nothing, so a tab showing an older version of a list can use it.
 */
export function readFinished(storage, listId) {
  const record = readRecord(storage, listId);
  return isFinished(record) ? record : null;
}

const pastKey = (listId, runId) => `${PAST}${listId}:${runId}`;

/**
 * Move the list's finished ranking to its past rankings, so a new sort can
 * take its place. Returns false, with nothing changed, when the browser
 * refuses.
 */
export function archiveFinished(storage, listId) {
  const record = readRecord(storage, listId);
  if (record?.finished !== true) return true;
  // Removed first: with storage nearly full there is no room for both
  const raw = storage.getItem(PREFIX + listId);
  try {
    storage.removeItem(PREFIX + listId);
    storage.setItem(pastKey(listId, record.runId), raw);
    return true;
  } catch (e) {
    storage.setItem(PREFIX + listId, raw);
    return false;
  }
}

/**
 * The list's past rankings, newest first. Each is checked against its own
 * song order, not the list, so they outlast songs added to the list later.
 * One that cannot be read is removed.
 */
export function loadPast(storage, listId) {
  const prefix = pastKey(listId, '');
  const found = [];
  try {
    const keys = Array.from({length: storage.length}, (_, i) => storage.key(i)).filter(k => k.startsWith(prefix));
    for (const key of keys) {
      let record = null;
      try {
        record = JSON.parse(storage.getItem(key));
      } catch (e) {
        // Unreadable: removed below
      }
      if (isFinished(record) && key === prefix + record.runId) found.push(record);
      else storage.removeItem(key);
    }
  } catch (e) {
    return [];
  }
  return found.sort((a, b) => b.savedAt - a.savedAt);
}

/**
 * Store a past ranking after a redo, in place of run `replaces`. `savedAt` is
 * the time the ranking was first finished, so it keeps its place.
 */
export function savePast(storage, listId, result, savedAt, replaces) {
  try {
    storage.setItem(pastKey(listId, result.runId), JSON.stringify({v: VERSION, finished: true, savedAt, ...result}));
  } catch (e) {
    return false;
  }
  clearPast(storage, listId, replaces);
  return true;
}

export function isPastStored(storage, listId, runId) {
  try {
    return storage.getItem(pastKey(listId, runId)) !== null;
  } catch (e) {
    return false;
  }
}

export function clearPast(storage, listId, runId) {
  try {
    storage.removeItem(pastKey(listId, runId));
  } catch (e) {
    // Storage blocked: nothing was saved either
  }
}

/**
 * Remove the list's save and every past ranking, when the list is deleted
 */
export function clearList(storage, listId) {
  clearSort(storage, listId);
  for (const {runId} of loadPast(storage, listId)) clearPast(storage, listId, runId);
}

/**
 * A resumed run takes over the save it came from: `saved` (from loadSort) is
 * stored again under the new `runId`. Returns false when the browser refuses.
 */
export function claimSort(storage, listId, saved, runId) {
  try {
    storage.setItem(PREFIX + listId, JSON.stringify({...saved, runId}));
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * Whether the stored save is the one run `runId` wrote
 */
export function isStored(storage, listId, runId) {
  return readRecord(storage, listId)?.runId === runId;
}

/**
 * Remove the save only if run `runId` wrote it
 */
export function clearOwnSort(storage, listId, runId) {
  if (isStored(storage, listId, runId)) clearSort(storage, listId);
}

/**
 * The saved sort for `list` ({id, songs}), or null; `finished` is true on a
 * finished one. A save that no longer
 * fits the list (songs added, removed or renamed since) or cannot be read
 * is removed.
 */
export function loadSort(storage, list) {
  let raw;
  try {
    raw = storage.getItem(PREFIX + list.id);
  } catch (e) {
    return null;
  }
  if (raw === null) return null;

  let saved = null;
  try {
    saved = JSON.parse(raw);
  } catch (e) {
    // Unreadable: removed below
  }
  if (!fitsList(saved, list.songs)) {
    clearSort(storage, list.id);
    return null;
  }
  return saved;
}

// Whether a record holds together against its own song order, as a backup's must
export const isRecord = (record) => Array.isArray(record?.order) && fitsList(record, record.order) &&
  // Saves made before runs had ids have none; a finished one always has one
  (record.runId === undefined || (typeof record.runId === 'string' && /^[^:]+$/.test(record.runId)));

export function fitsList(saved, songs) {
  if (!saved || saved.v !== VERSION || typeof saved.mergeInsertion !== 'boolean') return false;
  // The page shows the time, so it must be a real date
  if (typeof saved.savedAt !== 'number' || Number.isNaN(new Date(saved.savedAt).getTime())) return false;
  const names = new Set(songs);
  // Every song of the list, each once
  const allSongs = (list) => Array.isArray(list) && list.length === songs.length &&
    new Set(list).size === names.size && list.every(s => names.has(s));
  const pairOk = (a, b) => a !== b && names.has(a) && names.has(b);
  if (!allSongs(saved.order)) return false;

  // A record is finished or in progress, never a mix of the two
  if (saved.finished !== undefined) {
    return saved.finished === true && typeof saved.runId === 'string' &&
      saved.decisions === undefined && saved.imports === undefined && saved.percent === undefined &&
      saved.random === undefined &&
      allSongs(saved.ranking) && Array.isArray(saved.log) && saved.log.every(e => logEntryOk(e, pairOk));
  }
  if (saved.ranking !== undefined || saved.log !== undefined) return false;
  if (!Number.isFinite(saved.percent) || saved.percent < 0 || saved.percent > 100) return false;
  const pairsOk = (pairs) => Array.isArray(pairs) && pairs.every(p =>
    Array.isArray(p) && p.length === 2 && pairOk(p[0], p[1]));
  return pairsOk(saved.decisions) && pairsOk(saved.imports) && (saved.random === undefined || pairsOk(saved.random));
}

// One row of a finished sort's history: an answer numbered from 1, or an
// import numbered "X"
function logEntryOk(entry, pairOk) {
  if (!entry || !pairOk(entry.chosen, entry.rejected)) return false;
  const numbered = entry.type === 'decision'
    ? Number.isInteger(entry.comparison) && entry.comparison > 0
    : entry.type === 'import' && entry.comparison === 'X';
  const flagOk = (flag) => flag === undefined || typeof flag === 'boolean';
  return numbered && (entry.elapsedTime === null || typeof entry.elapsedTime === 'string') &&
    flagOk(entry.dropped) && flagOk(entry.isNew) && flagOk(entry.random);
}

/**
 * The id of the list saved most recently, among `lists`, or null
 */
export function latestSavedListId(storage, lists) {
  let best = null;
  for (const list of lists) {
    const saved = loadSort(storage, list);
    if (saved && (best === null || saved.savedAt > best.savedAt)) {
      best = {id: list.id, savedAt: saved.savedAt};
    }
  }
  return best?.id ?? null;
}

/**
 * Whether this browser lets the page save at all
 */
export function canSave(storage) {
  try {
    storage.setItem(PREFIX + 'test', '1');
    storage.removeItem(PREFIX + 'test');
    return true;
  } catch (e) {
    return false;
  }
}
