import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { meshColors, contrastRatio, fitToText, MIN_CONTRAST } from '../MeshColors.js';

const data = JSON.parse(readFileSync(new URL('../artist_data.json', import.meta.url), 'utf8'));
const themes = Object.entries(data).flatMap(([artist, entry]) => [
  ...(entry.theme ? [[`${artist} (artist photo)`, entry.theme]] : []),
  ...Object.entries(entry.themes || {}).map(([key, theme]) => [`${artist}/${key}`, theme])
]);

test('every theme gets four backdrop colours the text reads on', () => {
  assert.ok(themes.length > 0, 'no themes found');
  for (const [name, theme] of themes) {
    const colours = meshColors(theme);
    assert.equal(colours.length, 4, name);
    for (const c of colours) {
      assert.match(c, /^#[0-9a-f]{6}$/, `${name}: ${c}`);
      assert.ok(contrastRatio(c, theme.textColor) >= MIN_CONTRAST,
        `${name}: ${c} on ${theme.textColor} is ${contrastRatio(c, theme.textColor).toFixed(2)}`);
    }
  }
});

test('a colour that already reads is kept, one that does not is moved', () => {
  assert.equal(fitToText('#000000', '#ffffff'), '#000000');
  const moved = fitToText('#9acde1', '#ffffff');
  assert.notEqual(moved, '#9acde1');
  assert.ok(contrastRatio(moved, '#ffffff') >= MIN_CONTRAST);
  const lighter = fitToText('#333355', '#111111');
  assert.ok(contrastRatio(lighter, '#111111') >= MIN_CONTRAST);
});

test('a theme can list its own backdrop colours', () => {
  const theme = { backgroundColor: '#101010', textColor: '#ffffff', buttonColor: '#404040', buttonHoverColor: '#303030',
    meshColors: ['#200000', '#002000', '#000020', '#202000'] };
  assert.deepEqual(meshColors(theme), ['#200000', '#002000', '#000020', '#202000']);
});

test('the page colour under the backdrop reads with the text for every theme', async () => {
  const { pageColor } = await import('../MeshColors.js');
  for (const [name, theme] of themes) {
    const c = pageColor(theme);
    assert.ok(contrastRatio(c, theme.textColor) >= MIN_CONTRAST, `${name}: ${c} on ${theme.textColor}`);
  }
});

// The fields fade into each other and into the page, mixed in sRGB, so the
// blends need to read too, not only the solid colours.
test('blends of the page colour and the fields read with the text', async () => {
  const { pageColor } = await import('../MeshColors.js');
  const mix = (a, b, t) => '#' + [1, 3, 5].map(i =>
    Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t)
      .toString(16).padStart(2, '0')).join('');
  for (const [name, theme] of themes) {
    const colours = [pageColor(theme), ...meshColors(theme)];
    for (const a of colours) for (const b of colours) for (const t of [0.25, 0.5, 0.75]) {
      const c = mix(a, b, t);
      assert.ok(contrastRatio(c, theme.textColor) >= MIN_CONTRAST, `${name}: blend ${c} of ${a} and ${b}`);
    }
  }
});

test('fitting picks the direction the text needs', () => {
  for (const [bg, text] of [['#808000', '#ffff00'], ['#777777', '#ffffff'], ['#777777', '#000000'], ['#8a8a8a', '#808080']]) {
    const c = fitToText(bg, text);
    assert.ok(contrastRatio(c, text) >= MIN_CONTRAST || ['#000000', '#ffffff'].includes(c), `${bg} on ${text}: ${c}`);
  }
  assert.ok(contrastRatio(fitToText('#808000', '#ffff00'), '#ffff00') >= MIN_CONTRAST);
  assert.ok(contrastRatio(fitToText('#777777', '#ffffff'), '#ffffff') >= MIN_CONTRAST);
});

test('a bad meshColors list is refused', () => {
  const base = { backgroundColor: '#101010', textColor: '#ffffff', buttonColor: '#404040', buttonHoverColor: '#303030' };
  assert.throws(() => meshColors({ ...base, meshColors: ['#200000'] }));
  assert.throws(() => meshColors({ ...base, meshColors: ['red', '#002000', '#000020', '#202000'] }));
});

test('the muted text colour reads on every card colour of every theme', async () => {
  const { mutedTextColor, cardColours, MUTED_CONTRAST } = await import('../MeshColors.js');
  for (const [name, theme] of themes) {
    const muted = mutedTextColor(theme);
    assert.match(muted, /^#[0-9a-f]{6}$/, `${name}: ${muted}`);
    for (const card of cardColours(theme)) {
      assert.ok(contrastRatio(muted, card) >= MUTED_CONTRAST,
        `${name}: ${muted} on ${card} is ${contrastRatio(muted, card).toFixed(2)}`);
    }
  }
});

test('the muted text is softer than the text where there is room', async () => {
  const { mutedTextColor } = await import('../MeshColors.js');
  // Light grey on near-black has plenty of room: the muted colour sits between
  const theme = { backgroundColor: '#111111', textColor: '#eeeeee', buttonColor: '#777777', buttonHoverColor: '#888888' };
  const muted = mutedTextColor(theme);
  assert.notEqual(muted, '#eeeeee');
  assert.ok(contrastRatio(muted, '#111111') < contrastRatio('#eeeeee', '#111111'));
});

test('the default muted colour in main.css matches the default theme', async () => {
  const { mutedTextColor } = await import('../MeshColors.js');
  const css = readFileSync(new URL('../styles/main.css', import.meta.url), 'utf8');
  const bloodless = data.samia.themes.bloodless;
  assert.match(css, new RegExp(`--muted-text-color: ${mutedTextColor(bloodless)};`));
});

test('ranking rows and the decision table keep the text at 4.5 on every theme', async () => {
  const { tileBackgrounds } = await import('../MeshColors.js');
  for (const [name, theme] of themes) {
    for (const bg of tileBackgrounds(theme)) {
      assert.ok(contrastRatio(theme.textColor, bg) >= MIN_CONTRAST,
        `${name}: ${theme.textColor} on ${bg} is ${contrastRatio(theme.textColor, bg).toFixed(2)}`);
    }
  }
});

// Fields aim at 4.7, not just the 4.5 bar, so blends of fields that each just
// pass still read. A field that has to move must land at 4.7 or more.
test('a field that has to move is moved to contrast 4.7, not just 4.5', () => {
  const theme = { backgroundColor: '#000000', textColor: '#ffffff', buttonColor: '#777777', buttonHoverColor: '#777777',
    meshColors: ['#777777', '#7a7a7a', '#808080', '#777777'] };
  for (const c of meshColors(theme)) {
    const r = contrastRatio(c, '#ffffff');
    assert.ok(r >= 4.7, `${c} on #ffffff is ${r.toFixed(2)}`);
    assert.ok(r < 4.95, `${c} on #ffffff is ${r.toFixed(2)}: moved further than needed`);
  }
});

// The album name is text, so it needs 4.5, not the 3 the accent is held to.
// The accent is picked as interface.js does: the button colour when it is 3
// or more against the page, otherwise the text colour.
test('the album name colour reads at 4.5 on every card colour of every theme', async () => {
  const { accentTextColor, cardColours, pageColor } = await import('../MeshColors.js');
  let moved = 0;
  for (const [name, theme] of themes) {
    const accent = contrastRatio(theme.buttonColor, pageColor(theme)) >= 3 ? theme.buttonColor : theme.textColor;
    const colour = accentTextColor(theme, accent);
    assert.match(colour, /^#[0-9a-f]{6}$/, `${name}: ${colour}`);
    const worst = Math.min(...cardColours(theme).map(card => contrastRatio(colour, card)));
    const textWorst = Math.min(...cardColours(theme).map(card => contrastRatio(theme.textColor, card)));
    // Where even the text colour is under 4.5 on some card, the name takes the text colour
    assert.ok(worst >= MIN_CONTRAST || colour.toLowerCase() === theme.textColor.toLowerCase(),
      `${name}: ${colour} is ${worst.toFixed(2)} on its worst card (text colour: ${textWorst.toFixed(2)})`);
    if (colour.toLowerCase() !== accent.toLowerCase()) moved++;
  }
  // Some themes need the move (Bloodless is one), and most keep their accent
  assert.ok(moved >= 1 && moved < themes.length / 2, `${moved} of ${themes.length} themes moved`);
});

test('an accent that already reads is kept, and the default in main.css matches Bloodless', async () => {
  const { accentTextColor } = await import('../MeshColors.js');
  const honey = data.samia.themes.honey;
  assert.equal(accentTextColor(honey, honey.buttonColor), honey.buttonColor.toLowerCase());
  const bloodless = data.samia.themes.bloodless;
  const css = readFileSync(new URL('../styles/main.css', import.meta.url), 'utf8');
  assert.match(css, new RegExp(`--accent-text-color: ${accentTextColor(bloodless, bloodless.buttonColor)};`));
  assert.match(css, /\.list-name \{\s*color: var\(--accent-text-color\);/);
});
