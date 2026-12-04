// Runs the real sorter classes in Node by stubbing the few browser globals
// they touch, and answers each comparison from a hidden true order.
globalThis.document ??= { getElementById: () => ({ textContent: '' }) };
globalThis.requestAnimationFrame ??= (fn) => setTimeout(fn, 0);

const { default: MergeSorter } = await import('../sorter/MergeSorter.js');
const { default: MergeInsertionSorter } = await import('../sorter/MergeInsertionSorter.js');

export const SORTERS = { MergeSorter, MergeInsertionSorter };

/**
 * Sort `items` with `SorterClass`, answering every question so that items
 * earlier in `trueOrder` win. Returns the ranking and the questions asked.
 * `onAsk(sorter)`, if given, runs as each question is shown.
 */
export async function runSort(SorterClass, items, trueOrder = items, onAsk = null) {
  const rank = new Map(trueOrder.map((s, i) => [s, i]));
  const sorter = new SorterClass();
  let asked = 0;
  sorter.requestUserComparison = (a, b) => {
    asked++;
    onAsk?.(sorter);
    return Promise.resolve({ selectedLeft: rank.get(a) < rank.get(b), type: 'decision' });
  };
  const origLog = console.log;
  console.log = () => {};
  try {
    sorter.resetState();
    sorter.sortState.comparisons.worstCase = sorter.calculateWorstCase(items.length);
    sorter.sortState.comparisons.bestCase = sorter.calculateBestCase(items.length);
    const ranking = await sorter.sort([...items]);
    return { ranking, asked, sorter };
  } finally {
    console.log = origLog;
  }
}

/** Seeded shuffle (mulberry32) so failures can be replayed. */
export function shuffled(arr, seed) {
  let t = seed >>> 0;
  const rand = () => {
    t += 0x6D2B79F5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
