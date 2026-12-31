// Backdrop.js: the drift timing and field layout that the canvas draws.
// The browser test checks these against the CSS animation itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { easeInOut, fieldsAt, lagMeter, LAG_MS, PHONE_WIDTH, SLOW_GAP } from '../Backdrop.js';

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

// Samples as the page takes them: a draw every 80 ms or so, and none while the
// last sample is still waiting for its frames
function feeder(meter) {
  let at = 0;
  return (gap, ms) => {
    const results = [];
    for (const end = at + ms; at < end;) {
      at += Math.ceil(gap / 80) * 80;
      results.push({at, lagging: meter.add(gap, at)});
    }
    return results;
  };
}
const lags = results => results.some(r => r.lagging);

test('steady lag stops the drift, after LAG_MS of it and not before', () => {
  for (const gap of [SLOW_GAP + 10, 200, 500]) {
    const first = feeder(lagMeter())(gap, 20000).find(r => r.lagging);
    assert.ok(first && first.at >= LAG_MS && first.at < LAG_MS + 1500, `${gap}: ${first?.at}`);
  }
});

test('normal frames do not stop the drift, nor does a battery saver at 30 a second', () => {
  for (const gap of [17, 33, 67]) assert.ok(!lags(feeder(lagMeter())(gap, 60000)), String(gap));
});

test('a busy spell of a few seconds does not stop the drift', () => {
  for (const gap of [90, 100, 160, 500]) {
    const feed = feeder(lagMeter());
    for (let i = 0; i < 5; i++) {
      assert.ok(!lags(feed(33, 10000)));
      assert.ok(!lags(feed(gap, 3500)), String(gap));
    }
  }
});

test('a break in sampling, or a reset, starts the count again', () => {
  const meter = lagMeter();
  for (let at = 0; at < LAG_MS; at += 160) assert.equal(meter.add(100, at), false);
  // A dropdown held for a minute
  assert.equal(meter.add(100, LAG_MS + 60000), false);
  for (let at = 0; at < LAG_MS; at += 160) meter.add(100, at);
  meter.reset();
  assert.equal(meter.add(100, LAG_MS), false);
});
