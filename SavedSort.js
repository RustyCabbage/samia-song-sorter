// Keeps a sort in progress in the browser (localStorage), one per song list,
// so it can be picked up after a refresh or a closed tab. Each function takes
// the storage object so tests can pass their own.

const PREFIX = 'savedSort:';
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
 * per start or resume; another tab, say) and holds at least as many answers
 * as `snapshot`
 */
export function isAheadElsewhere(storage, listId, snapshot) {
  const stored = readRecord(storage, listId);
  return stored !== null && stored.v === VERSION && stored.runId !== snapshot.runId &&
    answerCount(stored) >= answerCount(snapshot);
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

export function clearSort(storage, listId) {
  try {
    storage.removeItem(PREFIX + listId);
  } catch (e) {
    // Storage blocked: nothing was saved either
  }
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
 * Remove the save only if run `runId` wrote it
 */
export function clearOwnSort(storage, listId, runId) {
  if (readRecord(storage, listId)?.runId === runId) clearSort(storage, listId);
}

/**
 * The saved sort for `list` ({id, songs}), or null. A save that no longer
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

function fitsList(saved, songs) {
  if (!saved || saved.v !== VERSION || typeof saved.mergeInsertion !== 'boolean') return false;
  // The page shows both: the time must be a real date, the percent 0 to 100
  if (typeof saved.savedAt !== 'number' || Number.isNaN(new Date(saved.savedAt).getTime())) return false;
  if (!Number.isFinite(saved.percent) || saved.percent < 0 || saved.percent > 100) return false;
  if (!Array.isArray(saved.order) || saved.order.length !== songs.length) return false;
  const names = new Set(songs);
  if (new Set(saved.order).size !== names.size || !saved.order.every(s => names.has(s))) return false;
  const pairsOk = (pairs) => Array.isArray(pairs) && pairs.every(p =>
    Array.isArray(p) && p.length === 2 && p[0] !== p[1] && names.has(p[0]) && names.has(p[1]));
  return pairsOk(saved.decisions) && pairsOk(saved.imports);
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
