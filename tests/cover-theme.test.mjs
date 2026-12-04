import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { jpegBlockColours } from '../scripts/jpeg-thumb.mjs';
import { paletteFromPixels, themeFromPalette, themeFromJpeg } from '../scripts/cover-theme.mjs';
import { contrastRatio, meshColors, HEX } from '../MeshColors.js';

const JPEG = name => readFileSync(join(fileURLToPath(new URL('.', import.meta.url)), 'fixtures', 'jpeg', name));

// Each fixture is 80x72 pixels in four flat quadrants, saved by Pillow in a
// different JPEG layout. The colour boundaries sit on 16-pixel lines so that
// subsampled colour blocks never straddle two quadrants.
const QUADS = [
  { x: 0, y: 0, rgb: [220, 40, 40] }, { x: 9, y: 0, rgb: [30, 160, 60] },
  { x: 0, y: 8, rgb: [40, 60, 200] }, { x: 9, y: 8, rgb: [240, 220, 90] }
];

for (const [file, grey] of [
  ['base444.jpg'], ['base420.jpg'], ['base422.jpg'], ['prog420.jpg'], ['restart.jpg'], ['progrestart.jpg'],
  // base420.jpg with 0xFF fill bytes before a table and before the scan
  ['fillbytes.jpg'],
  ['grey.jpg', true], ['greyprog.jpg', true]
]) {
  test(`block colours come out right from ${file}`, () => {
    const img = jpegBlockColours(JPEG(file));
    assert.equal(img.width, 80);
    assert.equal(img.height, 72);
    assert.equal(img.pixels.length, img.cols * img.rows);
    assert.deepEqual([img.cols, img.rows], [10, 9]);
    for (const q of QUADS) {
      const got = img.pixels[q.y * img.cols + q.x];
      const want = grey ? Array(3).fill(Math.round(0.299 * q.rgb[0] + 0.587 * q.rgb[1] + 0.114 * q.rgb[2])) : q.rgb;
      got.forEach((v, i) => assert.ok(Math.abs(v - want[i]) <= 6, `${file} at ${q.x},${q.y}: ${got} vs ${want}`));
    }
  });
}

test('files that are not 8-bit baseline or progressive JPEGs are refused', () => {
  assert.throws(() => jpegBlockColours(new Uint8Array([0x89, 0x50, 0x4e, 0x47])), /Not a JPEG/);
  const base = JPEG('base420.jpg');
  const sof = base.indexOf(Buffer.from([0xFF, 0xC0]));
  const arithmetic = Buffer.from(base); arithmetic[sof + 1] = 0xC9;
  assert.throws(() => jpegBlockColours(arithmetic), /kind of coding/);
  const twelveBit = Buffer.from(base); twelveBit[sof + 4] = 12;
  assert.throws(() => jpegBlockColours(twelveBit), /8-bit/);
  assert.throws(() => jpegBlockColours(JPEG('cmyk.jpg')), /CMYK/);
});

test('a cut-off file or one with no image data gives an error, not grey colours', () => {
  const base = JPEG('base420.jpg');
  assert.throws(() => jpegBlockColours(base.subarray(0, base.length - 20)), /cut short/);
  const sos = base.indexOf(Buffer.from([0xFF, 0xDA]));
  assert.throws(() => jpegBlockColours(Buffer.concat([base.subarray(0, sos), Buffer.from([0xFF, 0xD9])])), /no readable image data/);
});

test('the palette holds the four quadrants, biggest share first', () => {
  const pal = paletteFromPixels(jpegBlockColours(JPEG('base444.jpg')).pixels);
  assert.equal(pal.length, 4);
  assert.ok(Math.abs(pal.reduce((s, p) => s + p.share, 0) - 1) < 1e-9);
  for (let i = 1; i < pal.length; i++) assert.ok(pal[i - 1].share >= pal[i].share);
  // The bottom-left quadrant, 48x40 of 80x72, is the largest
  assert.ok(Math.abs(parseInt(pal[0].hex.slice(5, 7), 16) - 200) <= 6, pal[0].hex);
  assert.ok(Math.abs(pal[0].share - (48 * 40) / (80 * 72)) < 0.02);
});

test('a near-black cover like Bloodless gives a dark page with light text', () => {
  const t = themeFromPalette([
    { hex: '#282827', share: 0.85 }, { hex: '#2F2F32', share: 0.07 }, { hex: '#696C70', share: 0.03 },
    { hex: '#46484F', share: 0.024 }, { hex: '#959A9B', share: 0.023 }
  ]);
  assert.equal(t.backgroundColor, '#282827');
  assert.equal(t.buttonColor, '#959A9B');
  assert.ok(contrastRatio(t.textColor, t.backgroundColor) >= 7);
  assert.ok(contrastRatio(t.buttonTextColor, t.buttonColor) >= 4.5);
});

test('a light cover gives a light page, and its colours feed the backdrop', () => {
  const t = themeFromPalette([
    { hex: '#94C9DE', share: 0.214 }, { hex: '#11426C', share: 0.183 }, { hex: '#167098', share: 0.177 },
    { hex: '#0E2546', share: 0.172 }, { hex: '#080B15', share: 0.145 }, { hex: '#599DBC', share: 0.109 }
  ]);
  assert.equal(t.backgroundColor, '#94C9DE');
  assert.equal(t.textColor, '#0E2546'); // a cover colour, not plain black
  assert.notEqual(t.buttonColor, t.backgroundColor);
  assert.equal(t.meshColors.length, 4);
  assert.ok(!t.meshColors.includes(t.backgroundColor));
});

// Seeded random palettes, as from many different covers
function* palettes(n) {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const hex = () => '#' + Array.from({ length: 3 }, () => Math.floor(rnd() * 256).toString(16).padStart(2, '0')).join('').toUpperCase();
  for (let i = 0; i < n; i++) {
    const k = 1 + Math.floor(rnd() * 6);
    const raw = Array.from({ length: k }, () => rnd());
    const sum = raw.reduce((a, b) => a + b, 0);
    yield raw.map(r => ({ hex: hex(), share: r / sum })).sort((a, b) => b.share - a.share);
  }
}

test('every theme keeps its button text readable and its button visible on the page', () => {
  for (const pal of palettes(400)) {
    const t = themeFromPalette(pal);
    const name = pal.map(p => p.hex).join(' ');
    assert.ok(contrastRatio(t.buttonTextColor, t.buttonColor) >= 4.5, `button text on button: ${name}`);
    assert.ok(contrastRatio(t.buttonTextColor, t.buttonHoverColor) >= 4.5, `button text on hover: ${name}`);
    assert.ok(contrastRatio(t.textColor, t.backgroundColor) >= 4.5, `text on page: ${name}`);
  }
});

test('a button colour close to the page is moved until it stands out', () => {
  // Lover-like: pink page, pale blue as the only colourful group
  const t = themeFromPalette([{ hex: '#F0CBDF', share: 0.5 }, { hex: '#8DB1CF', share: 0.3 }, { hex: '#1D181B', share: 0.2 }]);
  assert.ok(contrastRatio(t.buttonColor, t.backgroundColor) >= 2, t.buttonColor);
});

test('a one-colour image still gives a full, valid theme', () => {
  const t = themeFromPalette([{ hex: '#336699', share: 1 }]);
  for (const k of ['backgroundColor', 'textColor', 'buttonColor', 'buttonHoverColor', 'buttonTextColor']) assert.match(t[k], HEX, k);
  assert.equal(t.meshColors.length, 4);
  assert.doesNotThrow(() => meshColors(t));
});

test('a JPEG goes straight to a theme the backdrop accepts', () => {
  for (const f of ['base420.jpg', 'grey.jpg', 'prog420.jpg']) {
    const t = themeFromJpeg(JPEG(f));
    assert.ok(t.meshColors.every(c => HEX.test(c)), f);
    assert.doesNotThrow(() => meshColors(t), f);
  }
});
