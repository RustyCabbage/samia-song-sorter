import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SORTERS, runSort, shuffled } from './sorter-harness.mjs';
import { formatDecisions, parseDecisions, planImport } from '../DecisionText.js';

const { songListRepo } = await import('../SongListFactory.js');

// The longest list on the site, so the bound holds for every other list
const LIST = songListRepo.getAllLists()
  .map(({ id }) => songListRepo.getList(id))
  .reduce((a, b) => (b.songCount > a.songCount ? b : a));

// Importing a full export of the longest list must not freeze the page.
// Rebuilding the transitive closure after each inferred answer took 14 to
// 20 s here; the sort through the imports now takes well under a second.
// The bound leaves room for a slow or busy machine.
const BOUND_MS = 2000;

const cpuMs = (start) => {
  const { user, system } = process.cpuUsage(start);
  return (user + system) / 1000;
};

for (const [name, Sorter] of Object.entries(SORTERS)) {
  test(`${name}: importing a full export of the longest list is quick`, async () => {
    assert.ok(LIST.songCount >= 250, `longest list has ${LIST.songCount} songs`);
    const truth = shuffled(LIST.songs, 11);
    const first = await runSort(Sorter, shuffled(LIST.songs, 1), truth);
    const text = formatDecisions(first.sorter.getDecisionHistory()).join('\n');
    const { toAdd, stats } = planImport(parseDecisions(text, LIST.songs), [], LIST.songs);
    assert.equal(stats.added, stats.total);

    const second = new Sorter();
    second.resetState();
    let asked = 0;
    second.requestUserComparison = () => { asked++; return new Promise(() => {}); };
    // Each inferred answer logs a toast; keep the test output short
    const { log, warn } = console;
    console.log = console.warn = () => {};
    let ranking;
    let ms;
    try {
      const start = process.cpuUsage();
      toAdd.forEach(d => second.addImportedDecision(d));
      ranking = await second.sort(shuffled(LIST.songs, 2));
      ms = cpuMs(start);
    } finally {
      Object.assign(console, { log, warn });
    }
    assert.equal(asked, 0, 'asked a question the import answers');
    assert.deepEqual(ranking, truth);
    assert.ok(ms < BOUND_MS, `${LIST.id}: import and sort took ${Math.round(ms)} ms of CPU`);
  });
}
