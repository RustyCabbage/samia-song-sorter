// The countdown on each question (QuickTimer.js) and the mark its random
// picks carry through saves, resume, undo and redo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SORTERS } from './sorter-harness.mjs';
import { QuickTimer, STREAK_LIMIT } from '../QuickTimer.js';
import { fitsList } from '../SavedSort.js';

const { songSorterFactory } = await import('../sorter/SongSorterFactory.js');

function fakeTimer() {
  let now = 0;
  let tick = null;
  const picks = [];
  const timer = new QuickTimer({
    onExpire: id => picks.push(id),
    clock: { now: () => now, start: fn => (tick = fn), stop: () => (tick = null) }
  });
  const pass = (ms) => {
    for (let t = 0; t < ms; t += 100) {
      now += 100;
      tick?.();
    }
  };
  return { timer, picks, pass, jump: ms => { now += ms; tick?.(); } };
}

test('a question is picked once its time is up, and only while the timer is on', () => {
  const { timer, picks, pass } = fakeTimer();
  timer.show(1);
  pass(60000);
  assert.deepEqual(picks, []);
  timer.setSeconds(10);
  pass(9900);
  timer.show(1);
  assert.deepEqual(picks, []);
  pass(100);
  assert.deepEqual(picks, [1]);
});

test('a new question gets the whole time, and so does one shown as the timer starts', () => {
  const { timer, picks, pass } = fakeTimer();
  timer.setSeconds(10);
  timer.show(1);
  pass(8000);
  timer.answered();
  timer.show(2);
  pass(9900);
  assert.deepEqual(picks, []);
  pass(100);
  assert.deepEqual(picks, [2]);
});

test('paused, hidden or behind the import box, the time left stays', () => {
  const { timer, picks, pass } = fakeTimer();
  timer.setSeconds(10);
  timer.show(1);
  pass(4000);
  for (const reason of ['paused', 'hidden', 'import']) {
    timer.hold(reason, true);
    pass(60000);
    timer.hold(reason, false);
  }
  assert.equal(timer.left, 6000);
  assert.deepEqual(picks, []);
});

test('it stops after random picks in a row, until the person answers', () => {
  const { timer, picks, pass } = fakeTimer();
  timer.setSeconds(10);
  for (let id = 1; id <= STREAK_LIMIT; id++) {
    timer.show(id);
    pass(10000);
  }
  timer.show(99);
  pass(60000);
  assert.equal(picks.length, STREAK_LIMIT);
  assert.ok(timer.holds.has('stopped'));
  timer.answered();
  timer.show(100);
  pass(10000);
  assert.equal(picks.length, STREAK_LIMIT + 1);
  assert.ok(!timer.holds.has('stopped'));
});

test('a computer waking from sleep does not use up the time', () => {
  const { timer, picks, jump } = fakeTimer();
  timer.setSeconds(10);
  timer.show(1);
  jump(3600000);
  assert.deepEqual(picks, []);
});

const songs = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
const settle = () => new Promise(resolve => setImmediate(resolve));
const marked = () => songSorterFactory.getDecisionHistory().filter(d => d.random);
const open = () => songSorterFactory.currentSorter.sortState.compareQueue[0];

async function finish() {
  while (open()) {
    songSorterFactory.handleOption(true, open().id);
    await settle();
  }
}

for (const [name, SorterClass] of Object.entries(SORTERS)) {
  const merge = SorterClass === SORTERS.MergeInsertionSorter;

  test(`a random pick stays marked through a save, a resume, undo and redo (${name})`, async () => {
    songSorterFactory.startSorting(songs, false, merge);
    await settle();
    songSorterFactory.pickAtRandom(open().id);
    await settle();
    songSorterFactory.handleOption(true, open().id);
    await settle();
    assert.equal(marked().length, 1);
    const pick = [marked()[0].chosen, marked()[0].rejected];

    const snapshot = songSorterFactory.getSnapshot();
    assert.deepEqual(snapshot.random, [pick]);
    const saved = { v: 1, savedAt: 1, ...snapshot };
    assert.ok(fitsList(saved, songs));
    assert.ok(!fitsList({ ...saved, random: [['a', 'zz']] }, songs));

    songSorterFactory.resumeSorting(saved);
    await settle();
    await settle();
    assert.deepEqual(marked().map(d => [d.chosen, d.rejected]), [pick]);

    // Undo the answer by hand: the pick keeps its mark. Undo the pick and
    // answer it by hand: the mark goes
    songSorterFactory.undoLast();
    await settle();
    assert.equal(marked().length, 1);
    songSorterFactory.undoLast();
    await settle();
    assert.equal(marked().length, 0);
    songSorterFactory.handleOption(true, open().id);
    await settle();
    assert.equal(marked().length, 0);

    songSorterFactory.undoLast();
    await settle();
    songSorterFactory.pickAtRandom(open().id);
    await settle();
    await finish();
    assert.equal(marked().length, 1);

    // A redo keeps the mark on a kept pick, through an undo part-way too
    const log = songSorterFactory.getDecisionHistory().filter(d => d.type !== 'infer');
    const drop = log.findLast(d => !d.random);
    const kept = log.filter(d => d === log.find(e => e.random) || log.indexOf(d) < 2);
    assert.ok(drop && kept.length < log.length);
    songSorterFactory.redoSorting(kept, log.length);
    await settle();
    assert.equal(marked().length, 1);
    songSorterFactory.pickAtRandom(open().id);
    await settle();
    songSorterFactory.handleOption(true, open().id);
    await settle();
    songSorterFactory.undoLast();
    await settle();
    await settle();
    assert.equal(marked().length, 2);
  });
}
