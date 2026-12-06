import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SORTERS, runSort, shuffled } from './sorter-harness.mjs';
import { formatDecisions, importSummary, parseDecisions, planImport } from '../DecisionText.js';

const { songListRepo } = await import('../SongListFactory.js');
const ALL_LISTS = songListRepo.getAllLists().map(({ id }) => songListRepo.getList(id));

const pairs = (decisions) => decisions.map(d => `${d.chosen}>${d.rejected}`);

test('parseDecisions reads "#. A > B" lines and skips the rest', () => {
  const text = 'My Decision History:\n\n1. a > b\nnot a line\n  2.  c  >  d  \nX. e > f\na > b\n3) a > b';
  assert.deepEqual(pairs(parseDecisions(text)), ['a>b', 'c>d', 'e>f']);
});

test('parseDecisions keeps the winner on the left', () => {
  const [d] = parseDecisions('1. winner > loser');
  assert.equal(d.chosen, 'winner');
  assert.equal(d.rejected, 'loser');
});

test('parseDecisions matches names without regard to case, and drops quote marks only when the bare name is meant', () => {
  const songs = ['"Slut!"', 'Style', 'Clean'];
  assert.deepEqual(pairs(parseDecisions('1. "Slut!" > style\n2. "Clean" > STYLE', songs)), ['"Slut!">Style', 'Clean>Style']);
  // A name outside the list is kept as typed, without its quotes
  assert.deepEqual(pairs(parseDecisions('1. "Other Song" > Style', songs)), ['Other Song>Style']);
});

test('every song name on the site survives export then import', () => {
  for (const list of ALL_LISTS) {
    const songs = list.songs;
    const history = songs.slice(1).map((song, i) => ({ chosen: songs[i], rejected: song, type: 'decision' }));
    const text = `My ${list.name} Decision History:\n\n${formatDecisions(history).join('\n')}`;
    assert.deepEqual(pairs(parseDecisions(text, songs)), pairs(history), list.id);
  }
});

test('formatDecisions numbers the lines, winner first, and leaves out inferred answers', () => {
  const history = [
    { chosen: 'a', rejected: 'b', type: 'decision' },
    { chosen: 'a', rejected: 'c', type: 'infer' },
    { chosen: 'b', rejected: 'c', type: 'import' },
  ];
  assert.deepEqual(formatDecisions(history), ['1. a > b', '2. b > c']);
});

test('clean export keeps only decisions the others do not imply, in ranking order', () => {
  const history = [
    { chosen: 'b', rejected: 'c', type: 'decision' },
    { chosen: 'a', rejected: 'c', type: 'decision' },
    { chosen: 'a', rejected: 'b', type: 'decision' },
  ];
  assert.deepEqual(formatDecisions(history, true), ['1. a > b', '2. b > c']);
});

test('planImport sorts decisions into added, known, not in list and conflicts', () => {
  const songs = ['a', 'b', 'c', 'd'];
  const history = [{ chosen: 'a', rejected: 'b', type: 'decision' }];
  const decisions = parseDecisions('1. a > b\n2. b > c\n3. c > a\n4. x > a\n5. d > d\n6. c > d', songs);
  const { toAdd, stats } = planImport(decisions, history, songs);
  assert.deepEqual(pairs(toAdd), ['b>c', 'c>d']);
  assert.deepEqual(stats, { total: 6, added: 2, known: 1, notInList: 1, implied: 0, conflicts: 2, clean: false });
});

test('planImport refuses a set of decisions that contradict each other', () => {
  const songs = ['a', 'b', 'c'];
  const { toAdd, stats } = planImport(parseDecisions('1. a > b\n2. b > c\n3. c > a', songs), [], songs);
  assert.deepEqual(pairs(toAdd), ['a>b', 'b>c']);
  assert.equal(stats.conflicts, 1);
});

test('clean import drops implied decisions and links songs through one outside the list', () => {
  const songs = ['a', 'b', 'c'];
  const implied = planImport(parseDecisions('1. a > b\n2. b > c\n3. a > c', songs), [], songs, true);
  assert.deepEqual(pairs(implied.toAdd).sort(), ['a>b', 'b>c']);
  assert.deepEqual(implied.stats, { total: 3, added: 2, known: 0, notInList: 0, implied: 1, conflicts: 0, clean: true });

  const linked = planImport(parseDecisions('1. a > x\n2. x > b', songs), [], songs, true);
  assert.deepEqual(pairs(linked.toAdd), ['a>b']);
  assert.equal(importSummary(linked.stats), 'Imported 1 decision from 2 lines.');

  // Six lines through an outside song make nine decisions: no count may exceed what it counts
  const fan = planImport(parseDecisions('1. a > x\n2. b > x\n3. c > x\n4. x > d\n5. x > e\n6. x > f', ['a', 'b', 'c', 'd', 'e', 'f']), [], ['a', 'b', 'c', 'd', 'e', 'f'], true);
  assert.equal(fan.stats.added, 9);
  assert.equal(importSummary(fan.stats), 'Imported 9 decisions from 6 lines.');

  const outside = planImport(parseDecisions('1. a > b\n2. x > y', songs), [], songs, true);
  assert.equal(importSummary(outside.stats), 'Imported 1 decision from 2 lines. Left out: 1 not in this list.');
});

test('clean import reports a loop as a contradiction and keeps the lines before it', () => {
  const songs = ['a', 'b', 'c'];
  const { toAdd, stats } = planImport(parseDecisions('1. a > b\n2. b > c\n3. c > a', songs), [], songs, true);
  assert.deepEqual(pairs(toAdd).sort(), ['a>b', 'b>c']);
  assert.equal(importSummary(stats), 'Imported 2 decisions from 3 lines. Left out: 1 contradicts earlier answers.');
});

test('importSummary says what was added and why the rest was left out', () => {
  const base = { known: 0, notInList: 0, implied: 0, conflicts: 0 };
  assert.equal(importSummary({ ...base, total: 30, added: 30 }), 'Imported 30 decisions.');
  assert.equal(importSummary({ ...base, total: 1, added: 1 }), 'Imported 1 decision.');
  assert.equal(
    importSummary({ total: 9, added: 3, known: 2, notInList: 1, implied: 2, conflicts: 1 }),
    'Imported 3 of 9 decisions. Left out: 2 already known, 1 not in this list, 2 implied by the others, 1 contradicts earlier answers.'
  );
});

// A finished sort, exported and imported into a new sort of the same songs
// in another order, must give the same ranking with no question left to ask.
for (const [name, Sorter] of Object.entries(SORTERS)) {
  for (const useClean of [false, true]) {
    test(`${name}: ${useClean ? 'clean' : 'full'} export answers every question of a new sort`, async () => {
      for (const list of ALL_LISTS.filter(l => l.songCount <= 31)) {
        const truth = shuffled(list.songs, list.songCount);
        const first = await runSort(Sorter, shuffled(list.songs, 7), truth);
        const text = formatDecisions(first.sorter.getDecisionHistory(), useClean).join('\n');
        const { toAdd, stats } = planImport(parseDecisions(text, list.songs), [], list.songs, useClean);
        assert.equal(stats.added, stats.total, `${list.id}: every exported line is imported`);

        const second = new Sorter();
        let asked = 0;
        second.requestUserComparison = () => { asked++; throw new Error(`${list.id}: asked a question the import answers`); };
        second.resetState();
        toAdd.forEach(d => second.addImportedDecision(d));
        const ranking = await second.sort(shuffled(list.songs, 99));
        assert.equal(asked, 0);
        assert.deepEqual(ranking, truth, list.id);
      }
    });
  }
}

test('the page loads DecisionText.js through ImportExportManager.js', () => {
  const src = readFileSync(new URL('../ImportExportManager.js', import.meta.url), 'utf8');
  for (const fn of ['formatDecisions', 'importSummary', 'parseDecisions', 'planImport']) {
    assert.ok(src.includes(`${fn}(`), `${fn} is called`);
  }
});
