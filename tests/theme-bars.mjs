// Every contrast bar a theme written by `npm run add` must meet, as the docs
// and tests/artist-data.test.mjs state them. Returns a list of failures, empty
// when the theme passes. Shared by the cover-theme and add-list tests.
import {
  contrastRatio, pageColor, meshColors, cardColours, mutedTextColor, tileBackgrounds, MIN_CONTRAST, MUTED_CONTRAST
} from '../MeshColors.js';

const HEX6 = /^#[0-9a-fA-F]{6}$/;
const mix = (a, b, t) => '#' + [1, 3, 5].map(i =>
  Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t)
    .toString(16).padStart(2, '0')).join('');

export function themeBarFailures(t) {
  const fails = [];
  const bar = (what, a, b, min) => {
    const r = contrastRatio(a, b);
    if (!(r >= min)) fails.push(`${what}: ${a} on ${b} is ${r.toFixed(2)} (bar ${min})`);
  };
  for (const k of ['backgroundColor', 'textColor', 'buttonColor', 'buttonHoverColor', 'buttonTextColor']) {
    if (!HEX6.test(t[k] ?? '')) fails.push(`${k} is not #RRGGBB: ${t[k]}`);
  }
  if (t.meshColors !== undefined && !(Array.isArray(t.meshColors) && t.meshColors.length === 4 && t.meshColors.every(c => HEX6.test(c)))) {
    fails.push(`meshColors is not 4 #RRGGBB colours: ${t.meshColors}`);
  }
  if (fails.length) return fails;
  const text = t.textColor;
  bar('text on page', text, t.backgroundColor, MIN_CONTRAST);
  bar('button text on button', t.buttonTextColor, t.buttonColor, 4.5);
  bar('button text on hover', t.buttonTextColor, t.buttonHoverColor, 4.5);
  bar('button on page', t.buttonColor, t.backgroundColor, 2);
  const page = pageColor(t), fields = meshColors(t);
  bar('text on page colour', text, page, MIN_CONTRAST);
  for (const f of fields) bar('text on field', text, f, MIN_CONTRAST);
  const under = [page, ...fields];
  for (const a of under) for (const b of under) for (const s of [0.25, 0.5, 0.75]) bar('text on blend', text, mix(a, b, s), MIN_CONTRAST);
  const muted = mutedTextColor(t);
  for (const card of cardColours(t)) bar('muted on card', muted, card, MUTED_CONTRAST);
  for (const tile of tileBackgrounds(t)) bar('text on tile', text, tile, MIN_CONTRAST);
  return fails;
}
