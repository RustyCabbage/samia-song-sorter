// Reading and writing decisions as text ("1. Song A > Song B"), and working
// out which imported decisions to keep. No DOM, so tests can run it in Node.
import {
  computeTransitiveClosure, computeTransitiveReduction, topologicalSortPreferences
} from './GraphUtils.js';

const LINE_REGEX = /^(?:I|X|\d)+\.\s+(.+?)\s+>\s+(.+)$/;

/**
 * The list's own spelling of a pasted song name. Case is ignored. Quote
 * marks around a name are dropped unless the quoted name is itself a song
 * (such as "Slut!"). A name not in the list is returned as typed.
 */
function resolveSong(raw, byLowerCase) {
  const name = raw.trim();
  const exact = byLowerCase.get(name.toLowerCase());
  if (exact) return exact;
  const quoted = name.match(/^"([^"]+)"$/);
  if (!quoted) return name;
  const inner = quoted[1].trim();
  return byLowerCase.get(inner.toLowerCase()) || inner;
}

/**
 * Parse pasted text into decisions. Lines that are not "#. A > B" are skipped.
 * @param {string} text
 * @param {string[]} songs - the current list, used to match names
 */
export function parseDecisions(text, songs = []) {
  const byLowerCase = new Map(songs.map(song => [song.toLowerCase(), song]));
  const decisions = [];
  for (const line of text.split('\n')) {
    const match = line.trim().match(LINE_REGEX);
    if (!match) continue;
    const chosen = resolveSong(match[1], byLowerCase);
    const rejected = resolveSong(match[2], byLowerCase);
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

function wouldCreateCycle(decisions, newDecision) {
  if (newDecision.chosen === newDecision.rejected) return true;
  const graph = new Map();
  for (const {chosen, rejected} of decisions) {
    if (!graph.has(chosen)) graph.set(chosen, new Set());
    graph.get(chosen).add(rejected);
  }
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
    // A line that contradicts the lines before it is dropped first, so the
    // rest has no loop for the closure to spread
    const consistent = [];
    for (const decision of decisions) {
      if (wouldCreateCycle(consistent, decision)) stats.conflicts++;
      else consistent.push(decision);
    }
    // The closure comes before the list filter: a decision about a song
    // outside the list can still link two songs inside it
    const inScopeClosure = computeTransitiveClosure(consistent).filter(isInList);
    candidates = computeTransitiveReduction(inScopeClosure, true);
    // When a link came through an outside song, lines and decisions no
    // longer match one to one, so the reasons below are not counted
    if (candidates.every(d => d.type !== 'infer')) {
      stats.notInList = consistent.filter(d => !isInList(d)).length;
      stats.implied = Math.max(0, consistent.length - stats.notInList - candidates.length);
    }
  }

  const existing = new Set(currentHistory.map(d => `${d.chosen}|${d.rejected}`));
  const working = [...currentHistory];
  const toAdd = [];
  for (const decision of candidates) {
    if (!isInList(decision)) {
      stats.notInList++;
      continue;
    }
    const key = `${decision.chosen}|${decision.rejected}`;
    if (existing.has(key)) {
      stats.known++;
      continue;
    }
    if (wouldCreateCycle(working, decision)) {
      stats.conflicts++;
      continue;
    }
    existing.add(key);
    working.push(decision);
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
    head = `Imported ${plural(total, 'decision')}.`;
  } else if (clean) {
    // Clean import can join two lines into one decision, so it counts lines
    head = `Imported ${plural(added, 'decision')} from ${plural(total, 'line')}.`;
  } else {
    head = `Imported ${added} of ${total} decisions.`;
  }
  const left = [
    [known, 'already known'],
    [notInList, 'not in this list'],
    [implied, 'implied by the others'],
    [conflicts, `${conflicts === 1 ? 'contradicts' : 'contradict'} earlier answers`]
  ].filter(([count]) => count > 0).map(([count, why]) => `${count} ${why}`);
  return left.length ? `${head} Left out: ${left.join(', ')}.` : head;
}
