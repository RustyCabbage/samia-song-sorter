// Reading and writing decisions as text ("1. Song A > Song B"), and working
// out which imported decisions to keep. No DOM, so tests can run it in Node.
import {
  computeTransitiveClosure, computeTransitiveReduction, decisionKey, topologicalSortPreferences
} from './GraphUtils.js';

// "1. " (or "X. ", "IV. "), then the two names
const LINE_START = /^(?:I|X|\d)+\.\s/;
const LINE_REGEX = /^(?:I|X|\d)+\.\s+(.+)$/;
const SPLIT = /\s+>\s+/g;

/**
 * Looks up pasted names in the current list. A name is matched exactly
 * first, then with spaces at either end trimmed, then without regard to case
 * when only one song of the list fits. Quote marks around a name are dropped
 * unless the quoted name is itself a song (such as "Slut!").
 */
function songMatcher(songs) {
  const exact = new Set(songs);
  const byLowerCase = new Map();
  for (const song of songs) {
    const lower = song.toLowerCase();
    // null marks a lowercase name that two songs share
    byLowerCase.set(lower, byLowerCase.has(lower) ? null : song);
  }
  const find = (name) => {
    if (exact.has(name)) return name;
    return byLowerCase.get(name.toLowerCase()) ?? null;
  };
  /** The list's own spelling, or null when no song fits */
  const match = (raw) => {
    if (exact.has(raw)) return raw;
    const name = raw.trim();
    const found = find(name);
    if (found !== null) return found;
    const quoted = name.match(/^"([^"]+)"$/);
    return quoted ? find(quoted[1].trim()) : null;
  };
  /** The list's spelling, or the name as typed (without quotes) when not in the list */
  const resolve = (raw) => {
    const found = match(raw);
    if (found !== null) return found;
    const name = raw.trim();
    const quoted = name.match(/^"([^"]+)"$/);
    return quoted ? quoted[1].trim() : name;
  };
  return {exact, match, resolve};
}

/**
 * The two names of one line, or null. A name can hold " > ", so every
 * " > " is tried: first as exported (one space after the number, names
 * untrimmed), then loosely. The first split with a song of the list on both
 * sides is taken; when none has, the line is split at its first " > ".
 */
function splitLine(line, songs) {
  const start = line.match(LINE_START);
  if (start) {
    const body = line.slice(start[0].length);
    for (let i = body.indexOf(' > '); i >= 0; i = body.indexOf(' > ', i + 1)) {
      const chosen = body.slice(0, i);
      const rejected = body.slice(i + 3);
      if (songs.exact.has(chosen) && songs.exact.has(rejected)) return [chosen, rejected];
    }
  }
  const match = line.trim().match(LINE_REGEX);
  if (!match) return null;
  const rest = match[1];
  let first = null;
  for (const split of rest.matchAll(SPLIT)) {
    if (split.index === 0) continue;
    const sides = [rest.slice(0, split.index), rest.slice(split.index + split[0].length)];
    if (!sides[1]) continue;
    first ??= sides;
    if (songs.match(sides[0]) !== null && songs.match(sides[1]) !== null) return sides;
  }
  return first;
}

/**
 * Parse pasted text into decisions. Lines that are not "#. A > B" are skipped.
 * @param {string} text
 * @param {string[]} songs - the current list, used to match names
 */
export function parseDecisions(text, songs = []) {
  const matcher = songMatcher(songs);
  const decisions = [];
  for (const rawLine of text.split('\n')) {
    const sides = splitLine(rawLine.replace(/\r$/, ''), matcher);
    if (!sides) continue;
    const chosen = matcher.resolve(sides[0]);
    const rejected = matcher.resolve(sides[1]);
    if (chosen && rejected) {
      decisions.push({comparison: "X", chosen, rejected, type: 'import'});
    }
  }
  return decisions;
}

/**
 * The decisions to export, one "#. A > B" line each. With `useClean`, only
 * the decisions that are not implied by others, in ranking order.
 */
export function formatDecisions(history, useClean = false) {
  const hist = useClean ? topologicalSortPreferences(computeTransitiveReduction(history)) : history;
  return hist
    .filter(d => d.type !== 'infer')
    .map((d, i) => `${i + 1}. ${d.chosen} > ${d.rejected}`);
}

// chosen -> Set of the songs it beat, to add decisions to one at a time
function addToGraph(graph, {chosen, rejected}) {
  if (!graph.has(chosen)) graph.set(chosen, new Set());
  graph.get(chosen).add(rejected);
}

function graphOf(decisions) {
  const graph = new Map();
  for (const decision of decisions) addToGraph(graph, decision);
  return graph;
}

function wouldCreateCycle(graph, newDecision) {
  if (newDecision.chosen === newDecision.rejected) return true;
  // A path from the loser back to the winner means the new decision contradicts the rest
  const visited = new Set();
  const stack = [newDecision.rejected];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === newDecision.chosen) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    for (const next of graph.get(current) || []) stack.push(next);
  }
  return false;
}

/**
 * Decide which parsed decisions to add to a sort.
 * @param {Array} decisions - from parseDecisions
 * @param {Array} currentHistory - the sort's decisions so far
 * @param {string[]} songs - the current list
 * @param {boolean} useClean - drop decisions the others already imply
 * @returns {{toAdd: Array, stats: {total, added, known, notInList, implied, conflicts, clean}}}
 */
export function planImport(decisions, currentHistory, songs, useClean = false) {
  const inList = new Set(songs);
  const isInList = d => inList.has(d.chosen) && inList.has(d.rejected);
  const stats = {total: decisions.length, added: 0, known: 0, notInList: 0, implied: 0, conflicts: 0, clean: useClean};

  let candidates = decisions;
  if (useClean) {
    // A line that contradicts the sort's answers or the lines before it is
    // dropped first, so the rest has no loop for the closure to spread. A
    // dropped line that names a song outside the list counts as that.
    const consistent = [];
    const working = graphOf(currentHistory);
    for (const decision of decisions) {
      if (wouldCreateCycle(working, decision)) {
        if (isInList(decision)) stats.conflicts++;
        else stats.notInList++;
      } else {
        consistent.push(decision);
        addToGraph(working, decision);
      }
    }
    // The closure comes before the list filter: a decision about a song
    // outside the list can still link two songs inside it
    const inScopeClosure = computeTransitiveClosure(consistent).filter(isInList);
    candidates = computeTransitiveReduction(inScopeClosure, true);
    // When a link came through an outside song, lines and decisions no
    // longer match one to one, so the reasons below are not counted
    if (candidates.every(d => d.type !== 'infer')) {
      const outside = consistent.filter(d => !isInList(d)).length;
      stats.notInList += outside;
      stats.implied = Math.max(0, consistent.length - outside - candidates.length);
    }
  }

  const existing = new Set(currentHistory.map(d => decisionKey(d.chosen, d.rejected)));
  const working = graphOf(currentHistory);
  const toAdd = [];
  for (const decision of candidates) {
    if (!isInList(decision)) {
      stats.notInList++;
      continue;
    }
    const key = decisionKey(decision.chosen, decision.rejected);
    if (existing.has(key)) {
      stats.known++;
      continue;
    }
    if (wouldCreateCycle(working, decision)) {
      stats.conflicts++;
      continue;
    }
    existing.add(key);
    addToGraph(working, decision);
    toAdd.push(decision);
    stats.added++;
  }
  return {toAdd, stats};
}

/** The message shown after an import */
export function importSummary(stats) {
  const {total, added, known, notInList, implied, conflicts, clean} = stats;
  const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
  let head;
  if (added === total && known + notInList + implied + conflicts === 0) {
    head = `Imported ${plural(total, 'preference')}.`;
  } else if (clean) {
    // Clean import can join two lines into one decision, so it counts lines
    head = `Imported ${plural(added, 'preference')} from ${plural(total, 'line')}.`;
  } else {
    head = `Imported ${added} of ${total} preferences.`;
  }
  const left = [
    [known, 'already known'],
    [notInList, 'not in this list'],
    [implied, 'implied by others'],
    [conflicts, `${conflicts === 1 ? 'contradicts' : 'contradict'} earlier answers`]
  ].filter(([count]) => count > 0).map(([count, why]) => `${count} ${why}`);
  return left.length ? `${head} Skipped: ${left.join(', ')}.` : head;
}
