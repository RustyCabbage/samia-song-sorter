import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { jpegBlockColours } from '../scripts/jpeg-thumb.mjs';
import { paletteFromPixels, themeFromPalette, themeFromJpeg, themeWith, colourChoices, themeProblems, SLOTS } from '../scripts/cover-theme.mjs';
import { contrastRatio, meshColors, HEX } from '../MeshColors.js';
import { themeBarFailures } from './theme-bars.mjs';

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

// A JPEG fixture with its frame header changed: size, or one sampling byte.
function withFrame(file, change) {
  const b = Buffer.from(JPEG(file));
  const sof = b.indexOf(Buffer.from([0xFF, 0xC0]));
  change(b, sof);
  return b;
}

test('a JPEG that declares a huge size is refused at once, not read for minutes', () => {
  const t0 = Date.now();
  const huge = withFrame('base444.jpg', (b, sof) => { b.writeUInt16BE(65535, sof + 5); b.writeUInt16BE(65535, sof + 7); });
  assert.throws(() => jpegBlockColours(huge), /4096/);
  const wide = withFrame('base444.jpg', (b, sof) => b.writeUInt16BE(5000, sof + 7));
  assert.throws(() => jpegBlockColours(wide), /4096/);
  const empty = withFrame('base444.jpg', (b, sof) => b.writeUInt16BE(0, sof + 7));
  assert.throws(() => jpegBlockColours(empty), /size/);
  assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0} ms`);
});

test('image data that runs out long before the declared blocks gives an error, not made-up blocks', () => {
  // 4000x4000 is under the size cap, but the data only holds 80x72 pixels
  const t0 = Date.now();
  const big = withFrame('base420.jpg', (b, sof) => { b.writeUInt16BE(4000, sof + 5); b.writeUInt16BE(4000, sof + 7); });
  assert.throws(() => jpegBlockColours(big), /cut short/);
  const prog = withFrame('prog420.jpg', () => {});
  const sofP = prog.indexOf(Buffer.from([0xFF, 0xC2]));
  prog.writeUInt16BE(4000, sofP + 5); prog.writeUInt16BE(4000, sofP + 7);
  assert.throws(() => jpegBlockColours(prog), /cut short/);
  assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0} ms`);
});

test('a sampling factor outside 1 to 4 is refused, not turned into NaN colours', () => {
  for (const v of [0x00, 0x01, 0x10, 0x55, 0xFF]) {
    const bad = withFrame('base444.jpg', (b, sof) => { b[sof + 11] = v; });
    assert.throws(() => jpegBlockColours(bad), /sampling/, `sampling byte ${v.toString(16)}`);
    assert.throws(() => themeFromJpeg(bad), /sampling/);
  }
});

test('the cover theme never returns a colour that is not #RRGGBB', () => {
  assert.throws(() => themeFromPalette([{ hex: '#NANNANNAN', share: 1 }]), /not #RRGGBB/);
  assert.throws(() => themeFromPalette([{ hex: '#336699', share: 0.5 }, { hex: '#NaN', share: 0.5 }]), /not #RRGGBB/);
});

// The covers the audit found that broke a bar: the muted text, a blend of the
// page and the fields, or the text on a ranking row.
test('covers that used to break a contrast bar now meet every bar', () => {
  for (const pal of [
    [{ hex: '#DD2705', share: 1 }],
    [{ hex: '#8A5F9D', share: 1 }],
    [{ hex: '#806E63', share: 1 }],
    [{ hex: '#E6189C', share: 0.5 }, { hex: '#00FF00', share: 0.2 }, { hex: '#AFFDB2', share: 0.15 }, { hex: '#AD5275', share: 0.15 }],
    [{ hex: '#FF0000', share: 0.294 }, { hex: '#20AB05', share: 0.273 }, { hex: '#EACDA0', share: 0.231 }, { hex: '#808080', share: 0.202 }],
    [{ hex: '#FF00FF', share: 0.326 }, { hex: '#FF00FF', share: 0.26 }, { hex: '#00FF00', share: 0.194 }, { hex: '#F88E65', share: 0.167 }, { hex: '#CB95D7', share: 0.053 }],
    [{ hex: '#E60F61', share: 0.294 }, { hex: '#5C1A9E', share: 0.224 }, { hex: '#1BCEA5', share: 0.215 }, { hex: '#FADF46', share: 0.176 }, { hex: '#70F68A', share: 0.091 }],
    [{ hex: '#FF0000', share: 0.366 }, { hex: '#052511', share: 0.358 }, { hex: '#AD5617', share: 0.109 }, { hex: '#9DF78F', share: 0.086 }, { hex: '#FF0000', share: 0.081 }]
  ]) {
    const t = themeFromPalette(pal);
    assert.deepEqual(themeBarFailures(t), [], pal.map(p => p.hex).join(' '));
  }
});

// Seeded random cover palettes, a quarter of the colours taken from pure and
// mid-grey extremes, through themeFromPalette: every documented bar holds.
test('every bar holds for 600 random cover palettes', () => {
  let seed = 12345;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const extremes = ['#000000', '#FFFFFF', '#808080', '#777777', '#FF0000', '#00FF00', '#0000FF', '#FFFF00', '#00FFFF', '#FF00FF'];
  const randHex = () => '#' + [0, 0, 0].map(() => Math.floor(rnd() * 256).toString(16).padStart(2, '0')).join('').toUpperCase();
  const failed = [];
  for (let i = 0; i < 600; i++) {
    const k = 1 + Math.floor(rnd() * 6);
    let sh = Array.from({ length: k }, () => rnd() + 0.01);
    const s = sh.reduce((a, b) => a + b);
    sh = sh.map(x => x / s).sort((a, b) => b - a);
    const pal = sh.map(x => ({ hex: rnd() < 0.25 ? extremes[Math.floor(rnd() * 10)] : randHex(), share: x }));
    const f = themeBarFailures(themeFromPalette(pal));
    if (f.length) failed.push(`${pal.map(p => p.hex).join(' ')}: ${f[0]} (+${f.length - 1})`);
  }
  assert.deepEqual(failed, [], `${failed.length} of 600 palettes break a bar`);
});

// The add page's colour picker
const HONEY = JSON.parse(readFileSync(fileURLToPath(new URL('../artist_data.json', import.meta.url)), 'utf8')).samia.themes.honey;
const HONEY_COVER = ['#95CADE', '#0D527D', '#1F7A9F', '#E8C27A', '#080D1A', '#5E8FA8'];

test('a new button colour remakes its hover and text so both still read', () => {
  const t = themeWith(HONEY, 'button', '#E8C27A');
  assert.equal(t.buttonColor, '#E8C27A');
  assert.ok(contrastRatio(t.buttonTextColor, t.buttonColor) >= 4.5);
  assert.ok(contrastRatio(t.buttonTextColor, t.buttonHoverColor) >= 4.5);
  assert.notEqual(t.buttonHoverColor, t.buttonColor);
  // Page, text, backdrop and cover stay
  for (const k of ['backgroundColor', 'textColor', 'meshColors', 'cover']) assert.deepEqual(t[k], HONEY[k]);
  assert.deepEqual(themeProblems(t), []);
});

test('a new page colour keeps the text when it reads, and swaps it when it does not', () => {
  assert.equal(themeWith(HONEY, 'page', '#080D1A').textColor, HONEY.textColor);
  const light = themeWith(HONEY, 'page', '#E8C27A');
  assert.notEqual(light.textColor, HONEY.textColor);
  assert.ok(contrastRatio(light.textColor, light.backgroundColor) >= 4.5);
});

test('hover and button text are set as picked; nothing else changes', () => {
  const t = themeWith(HONEY, 'hover', '#89c5da');
  assert.deepEqual(t, { ...HONEY, buttonHoverColor: '#89C5DA' });
  assert.throws(() => themeWith(HONEY, 'hover', 'blue'), /Not a #RRGGBB/);
  assert.throws(() => themeWith(HONEY, 'cover', '#000000'), /No colour called/);
});

test('the picker offers cover colours and shades for every slot, marks the ones that fail, and shows no repeats', () => {
  for (const slot of Object.keys(SLOTS)) {
    const c = colourChoices(HONEY, slot, HONEY_COVER);
    const all = [...c.cover, ...c.shades];
    assert.equal(c.current, HONEY[SLOTS[slot]]);
    assert.ok(c.shades.length >= 4, `${slot}: ${c.shades.length} shades`);
    assert.equal(new Set([c.current, ...all.map(x => x.hex)]).size, all.length + 1, `${slot}: a colour shows twice`);
    for (const x of all) {
      assert.equal(x.theme[SLOTS[slot]], x.hex);
      assert.equal(x.ok, themeProblems(x.theme).length === 0);
      assert.equal(x.ok, !x.why);
    }
    assert.ok(all.some(x => x.ok), `${slot}: nothing to pick`);
  }
  // Dark cover colours as text on the dark Honey page are crossed out
  const text = colourChoices(HONEY, 'text', HONEY_COVER).cover;
  assert.equal(text.find(x => x.hex === '#080D1A').ok, false);
  assert.match(text.find(x => x.hex === '#080D1A').why, /text does not reach 4\.5/);
});
