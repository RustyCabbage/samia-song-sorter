import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { meshColors, contrastRatio, fitToText, MIN_CONTRAST } from '../MeshColors.js';

const data = JSON.parse(readFileSync(new URL('../artist_data.json', import.meta.url), 'utf8'));
const themes = Object.entries(data).flatMap(([artist, entry]) =>
  Object.entries(entry.themes || {}).map(([key, theme]) => [`${artist}/${key}`, theme]));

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
