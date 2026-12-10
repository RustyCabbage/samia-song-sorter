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
  assert.equal(importSummary(linked.stats), 'Imported 1 preference from 2 lines.');

  // Six lines through an outside song make nine decisions: no count may exceed what it counts
  const fan = planImport(parseDecisions('1. a > x\n2. b > x\n3. c > x\n4. x > d\n5. x > e\n6. x > f', ['a', 'b', 'c', 'd', 'e', 'f']), [], ['a', 'b', 'c', 'd', 'e', 'f'], true);
  assert.equal(fan.stats.added, 9);
  assert.equal(importSummary(fan.stats), 'Imported 9 preferences from 6 lines.');

  const outside = planImport(parseDecisions('1. a > b\n2. x > y', songs), [], songs, true);
  assert.equal(importSummary(outside.stats), 'Imported 1 preference from 2 lines. Skipped: 1 not in this list.');
});

test('clean import reports a loop as a contradiction and keeps the lines before it', () => {
  const songs = ['a', 'b', 'c'];
  const { toAdd, stats } = planImport(parseDecisions('1. a > b\n2. b > c\n3. c > a', songs), [], songs, true);
  assert.deepEqual(pairs(toAdd).sort(), ['a>b', 'b>c']);
  assert.equal(importSummary(stats), 'Imported 2 preferences from 3 lines. Skipped: 1 contradicts earlier answers.');
});

test('importSummary says what was added and why the rest was left out', () => {
  const base = { known: 0, notInList: 0, implied: 0, conflicts: 0 };
  assert.equal(importSummary({ ...base, total: 30, added: 30 }), 'Imported 30 preferences.');
  assert.equal(importSummary({ ...base, total: 1, added: 1 }), 'Imported 1 preference.');
  assert.equal(
    importSummary({ total: 9, added: 3, known: 2, notInList: 1, implied: 2, conflicts: 1 }),
    'Imported 3 of 9 preferences. Skipped: 2 already known, 1 not in this list, 2 implied by others, 1 contradicts earlier answers.'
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
        // Each inferred answer logs a toast; keep the test output short (the
        // check reads it through a 1 MB buffer)
        const { log, warn } = console;
        console.log = console.warn = () => {};
        let ranking;
        try {
          toAdd.forEach(d => second.addImportedDecision(d));
          ranking = await second.sort(shuffled(list.songs, 99));
        } finally {
          Object.assign(console, { log, warn });
        }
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

// Export then import must give back the same decisions for names that hold
// " > ", differ only by case, or start or end with a space (B15).
const roundTrip = (songs, history) => pairs(parseDecisions(formatDecisions(history).join('\n'), songs));
const allPairs = (songs) => songs.flatMap(a => songs.filter(b => b !== a).map(b => ({ chosen: a, rejected: b, type: 'decision' })));

test('import splits a line at the " > " that leaves a song of the list on each side', () => {
  const songs = ['A > B', 'B > C', 'A', 'D'];
  const history = allPairs(songs);
  assert.deepEqual(roundTrip(songs, history), pairs(history));
  // Both splits fit ("A" and "B > C", or "A > B" and "C"): the first is taken
  assert.deepEqual(pairs(parseDecisions('1. A > B > C', ['A', 'A > B', 'B > C', 'C'])), ['A>B > C']);
  // No split fits: read at the first " > ", as before
  assert.deepEqual(pairs(parseDecisions('1. x > y > z', songs)), ['x>y > z']);
});

test('import tells apart songs that differ only by case', () => {
  const songs = ['Hello', 'hello', 'HELLO', 'Other'];
  const history = allPairs(songs);
  assert.deepEqual(roundTrip(songs, history), pairs(history));
  // Case is still ignored when only one song fits
  assert.deepEqual(pairs(parseDecisions('1. other > Hello', songs)), ['Other>Hello']);
  // Ambiguous: kept as typed, so it is not in the list
  assert.deepEqual(pairs(parseDecisions('1. hELLo > Other', songs)), ['hELLo>Other']);
});

test('import keeps names that start or end with a space', () => {
  const songs = [' Lead', 'Trail ', ' Both ', 'Plain', 'Lead'];
  const history = allPairs(songs);
  assert.deepEqual(roundTrip(songs, history), pairs(history));
  // Pasted with extra spaces, a name still matches its trimmed song
  assert.deepEqual(pairs(parseDecisions('  2.  Plain  >  Lead  ', songs)), ['Plain>Lead']);
});

// Each line left out is counted under its own reason, in both modes (B16)
test('import counts lines that contradict earlier answers as contradictions', () => {
  const songs = ['a', 'b', 'c'];
  const history = [{ chosen: 'a', rejected: 'b', type: 'decision' }, { chosen: 'b', rejected: 'c', type: 'decision' }];
  const lines = ['c > b', 'b > a', 'c > a'];
  const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  for (const useClean of [false, true]) {
    for (const order of orders) {
      for (let k = 1; k <= 3; k++) {
        const text = order.slice(0, k).map((i, j) => `${j + 1}. ${lines[i]}`).join('\n');
        const { toAdd, stats } = planImport(parseDecisions(text, songs), history, songs, useClean);
        assert.equal(toAdd.length, 0, text);
        assert.deepEqual(stats, { total: k, added: 0, known: 0, notInList: 0, implied: 0, conflicts: k, clean: useClean }, `${useClean ? 'clean' : 'full'}: ${text}`);
      }
    }
  }
});

test('import counts a line about a song outside the list as not in the list, even "x > x"', () => {
  const songs = ['a', 'b'];
  for (const useClean of [false, true]) {
    for (const text of ['1. zz > zz', '1. zz > a\n2. a > zz', '1. a > b\n2. zz > zz']) {
      const { stats } = planImport(parseDecisions(text, songs), [], songs, useClean);
      assert.equal(stats.conflicts, 0, `${useClean ? 'clean' : 'full'}: ${text}`);
      assert.equal(stats.notInList, stats.total - stats.added, `${useClean ? 'clean' : 'full'}: ${text}`);
    }
    // A song of the list against itself contradicts
    const self = planImport(parseDecisions('1. a > a', songs), [], songs, useClean);
    assert.equal(self.stats.conflicts, 1);
  }
});

test('a line pasted twice is imported once', () => {
  const songs = ['a', 'b', 'c'];
  for (const useClean of [false, true]) {
    const { toAdd, stats } = planImport(parseDecisions('1. a > b\n2. b > c\n3. a > b', songs), [], songs, useClean);
    assert.deepEqual(pairs(toAdd), ['a>b', 'b>c'], useClean ? 'clean' : 'full');
    assert.equal(stats.added, 2);
  }
});
