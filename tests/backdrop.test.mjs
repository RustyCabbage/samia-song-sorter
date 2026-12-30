// Backdrop.js: the drift timing and field layout that the canvas draws.
// The browser test checks these against the CSS animation itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { easeInOut, fieldsAt, lagMeter, LAG_WINDOW, PHONE_WIDTH, SLOW_GAP } from '../Backdrop.js';

test('ease-in-out matches CSS at its ends, middle and known points', () => {
  assert.equal(easeInOut(0), 0);
  assert.equal(easeInOut(1), 1);
  assert.ok(Math.abs(easeInOut(0.5) - 0.5) < 1e-6);
  // cubic-bezier(0.42, 0, 0.58, 1) at x = 0.25 is about 0.1291
  assert.ok(Math.abs(easeInOut(0.25) - 0.1291) < 1e-3, String(easeInOut(0.25)));
  for (const p of [0.1, 0.3, 0.45]) assert.ok(Math.abs(easeInOut(p) + easeInOut(1 - p) - 1) < 1e-6);
});

test('phones get three fields, wider screens four, each 90vmax across at rest', () => {
  assert.equal(fieldsAt(0, PHONE_WIDTH, 900).length, 3);
  assert.equal(fieldsAt(0, PHONE_WIDTH + 1, 900).length, 4);
  for (const f of fieldsAt(0, 1280, 800, false)) assert.equal(f.r, 0.9 * 1280 / 2);
});

test('reduced motion keeps the fields where they rest', () => {
  assert.deepEqual(fieldsAt(123, 1280, 800, false), fieldsAt(0, 1280, 800, false));
  assert.notDeepEqual(fieldsAt(30, 1280, 800), fieldsAt(0, 1280, 800, false));
});

test('the drift goes back and forth: one full cycle later each field is in the same place', () => {
  // Phone fields all take 60 s each way, so 120 s is one cycle
  const a = fieldsAt(17, 390, 844), b = fieldsAt(137, 390, 844);
  a.forEach((f, i) => {
    assert.ok(Math.abs(f.cx - b[i].cx) < 1e-6 && Math.abs(f.cy - b[i].cy) < 1e-6);
  });
});

const feed = (meter, gap, times) => Array.from({length: times}, () => meter.add(gap));

test('steady lag stops the drift, after a full window of samples and not before', () => {
  const results = feed(lagMeter(), SLOW_GAP + 10, LAG_WINDOW);
  assert.equal(results.indexOf(true), LAG_WINDOW - 1);
});

test('normal frames do not stop the drift, nor does a battery saver at 30 a second', () => {
  for (const gap of [17, 33, 67]) assert.ok(!feed(lagMeter(), gap, 500).includes(true), String(gap));
});

test('a short busy spell does not stop the drift', () => {
  const meter = lagMeter();
  for (let i = 0; i < 10; i++) {
    assert.ok(!feed(meter, 33, 30).includes(true));
    assert.ok(!feed(meter, 500, 15).includes(true));
  }
});

test('reset forgets the samples so far', () => {
  const meter = lagMeter();
  feed(meter, 200, LAG_WINDOW - 1);
  meter.reset();
  assert.equal(meter.add(200), false);
});
