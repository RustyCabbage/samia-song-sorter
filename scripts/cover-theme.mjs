// Turns a cover image (album, playlist or artist photo) into a site theme.
//
// The image is cut into 8x8 blocks (jpeg-thumb.mjs), the block colours are
// grouped into up to 6 colours (k-means), and the theme is built from them:
//   page        the colour covering most of the image
//   text        a cover colour with contrast 7 or more on the page, else
//               near-white or near-black tinted with the page colour
//   button      the cover colour that scores best on colourfulness, size and
//               distance from the page, among those 50 or more (RGB) from it;
//               then made lighter or darker, if needed, until its contrast
//               with the page is at least 2 so it stands out
//   button text whichever of text, page, near-white and near-black reads best
//               on the button; the button is moved until that reaches 4.5
//   hover       the button moved up to 18% away from the button text's side
//               (lighter under dark text), keeping 4.5 with the button text
//   meshColors  the 4 biggest cover colours that differ from the page and
//               each other, for the moving backdrop (MeshColors.js then
//               adjusts their lightness so the text reads on them)
// The theme is then checked against every contrast bar the site holds it to
// (themeProblems); if one fails, near-white, near-black, white and black text
// are tried in turn. Spotify's own colour picks go through the same steps
// (themeFromPicks), for when the cover cannot be read.
// Used by scripts/add-list.mjs; works on plain [r, g, b] lists, so the same
// code can run in a browser.

import { contrastRatio, fitToText, fitToAll, themeContrastProblems } from '../MeshColors.js';
import { jpegBlockColours } from './jpeg-thumb.mjs';

const toRgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const toHex = c => '#' + c.map(v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('').toUpperCase();
const dist = (a, b) => Math.hypot(...toRgb(a).map((v, i) => v - toRgb(b)[i]));
const mix = (a, b, t) => toHex(toRgb(a).map((v, i) => v * (1 - t) + toRgb(b)[i] * t));
const chroma = h => { const c = toRgb(h); return (Math.max(...c) - Math.min(...c)) / 255; };
const luma = ([r, g, b]) => 0.299 * r + 0.587 * g + 0.114 * b;

// Groups the pixels into up to k colours, biggest share first. Starts from
// pixels spread evenly by brightness, so the result is the same every run.
export function paletteFromPixels(pixels, k = 6, rounds = 20) {
  if (!pixels.length) throw new Error('The image has no pixels');
  const sorted = [...pixels].sort((a, b) => luma(a) - luma(b));
  let centres = Array.from({ length: k }, (_, i) => sorted[Math.floor((i + 0.5) * sorted.length / k)].slice());
  let counts = [];
  for (let round = 0; round < rounds; round++) {
    const sums = centres.map(() => [0, 0, 0]);
    counts = centres.map(() => 0);
    for (const p of pixels) {
      let best = 0, bestD = Infinity;
      centres.forEach((c, i) => {
        const d = (p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2 + (p[2] - c[2]) ** 2;
        if (d < bestD) { bestD = d; best = i; }
      });
      sums[best][0] += p[0]; sums[best][1] += p[1]; sums[best][2] += p[2]; counts[best]++;
    }
    centres = centres.map((c, i) => counts[i] ? sums[i].map(s => s / counts[i]) : c);
  }
  // Drop empty groups and merge groups that look the same
  const groups = [];
  centres.forEach((c, i) => {
    if (!counts[i]) return;
    const hex = toHex(c);
    const same = groups.find(g => dist(g.hex, hex) < 12);
    if (same) {
      const n = same.n + counts[i];
      same.hex = mix(same.hex, hex, counts[i] / n);
      same.n = n;
    } else groups.push({ hex, n: counts[i] });
  });
  return groups
    .map(g => ({ hex: g.hex, share: g.n / pixels.length }))
    .sort((a, b) => b.share - a.share);
}

// The button must stand out from the page by at least this contrast
const BUTTON_ON_PAGE = 2;
const VALID = /^#[0-9A-F]{6}$/;

// Button, button text and hover for a page, text and chosen button colour.
function buttonColours(page, text, picked) {
  const light = mix('#FFFFFF', page, 0.08), dark = mix('#000000', page, 0.12);
  let button = fitToText(picked, page, BUTTON_ON_PAGE).toUpperCase();
  const choices = [text, page, light, dark].sort((a, b) => contrastRatio(b, button) - contrastRatio(a, button));
  let buttonText = choices[0];
  const fitted = fitToText(button, buttonText, 4.5).toUpperCase();
  if (contrastRatio(fitted, page) >= BUTTON_ON_PAGE) button = fitted;
  else {
    // Moving the button for its text took it back toward the page: find a
    // lightness that meets both, trying each button text in turn
    for (const c of choices) {
      const both = fitToAll(button, [[page, BUTTON_ON_PAGE], [c, 4.5]]);
      if (both) { button = both.toUpperCase(); buttonText = c; break; }
    }
  }
  const away = contrastRatio(buttonText, '#000000') < contrastRatio(buttonText, '#FFFFFF') ? '#FFFFFF' : '#000000';
  let hover = button;
  for (let t = 0.18; t > 0; t -= 0.02) {
    const c = mix(button, away, t);
    if (contrastRatio(c, buttonText) >= 4.5) { hover = c; break; }
  }
  return { button, buttonText, hover };
}

// What a theme fails of the bars the site and its tests hold every theme to;
// empty when it passes. Used before a theme is written.
export function themeProblems(theme) {
  const bad = ['backgroundColor', 'textColor', 'buttonColor', 'buttonHoverColor', 'buttonTextColor']
    .filter(k => !VALID.test(String(theme[k]).toUpperCase()));
  if (theme.meshColors && !theme.meshColors.every(c => VALID.test(String(c).toUpperCase()))) bad.push('meshColors');
  if (bad.length) return [`not #RRGGBB: ${bad.join(', ')}`];
  const problems = [];
  if (contrastRatio(theme.textColor, theme.backgroundColor) < 4.5) problems.push('the text does not reach 4.5 on the page');
  if (contrastRatio(theme.buttonTextColor, theme.buttonColor) < 4.5) problems.push('the button text does not reach 4.5 on the button');
  if (contrastRatio(theme.buttonTextColor, theme.buttonHoverColor) < 4.5) problems.push('the button text does not reach 4.5 on hover');
  if (contrastRatio(theme.buttonColor, theme.backgroundColor) < BUTTON_ON_PAGE) problems.push(`the button does not reach ${BUTTON_ON_PAGE} on the page`);
  return [...problems, ...themeContrastProblems(theme)];
}

// Builds the theme with the text colour given; if that misses a bar, tries
// near-white, near-black, white and black text in turn and keeps the first
// that meets every bar. If none does, the first theme is kept and
// themeProblems says what fails. Throws rather than return a colour that is
// not #RRGGBB.
function readableTheme(page, text, make) {
  const first = make(text);
  const firstBad = themeProblems(first);
  if (firstBad[0]?.startsWith('not #RRGGBB')) throw new Error(`The cover gave a colour that is ${firstBad[0]}`);
  if (!firstBad.length) return first;
  const light = mix('#FFFFFF', page, 0.08), dark = mix('#000000', page, 0.12);
  for (const alt of [light, dark, '#FFFFFF', '#000000']) {
    if (alt === text || contrastRatio(alt, page) < 4.5) continue;
    const t = make(alt);
    if (!themeProblems(t).length) return t;
  }
  return first;
}

function pageText(page) {
  const light = mix('#FFFFFF', page, 0.08), dark = mix('#000000', page, 0.12);
  let text = contrastRatio(light, page) >= contrastRatio(dark, page) ? light : dark;
  // On a mid-tone page the tint can cost too much; plain white or black always reads
  if (contrastRatio(text, page) < 4.5) text = contrastRatio('#FFFFFF', page) >= contrastRatio('#000000', page) ? '#FFFFFF' : '#000000';
  return text;
}

export function themeFromPalette(palette) {
  const page = palette[0].hex;
  if (!VALID.test(String(page).toUpperCase())) throw new Error(`The cover gave a colour that is not #RRGGBB: ${page}`);
  const textCandidate = palette.filter(p => contrastRatio(p.hex, page) >= 7).sort((a, b) => b.share - a.share)[0]?.hex;
  const text = textCandidate ?? pageText(page);

  const others = palette.slice(1);
  const apart = others.filter(p => dist(p.hex, page) >= 50);
  const pool = apart.length ? apart : others;
  const best = pool.length
    ? pool.map(p => ({ hex: p.hex, score: chroma(p.hex) + 0.15 * Math.sqrt(p.share) + 0.002 * dist(p.hex, page) }))
        .sort((a, b) => b.score - a.score)[0].hex
    : null;

  return readableTheme(page, text, textColor => {
    const picked = best ?? mix(page, textColor, 0.35); // a one-colour image
    const { button, buttonText, hover } = buttonColours(page, textColor, picked);
    const mesh = [];
    for (const p of palette) if ([page, ...mesh].every(m => dist(m, p.hex) >= 28)) mesh.push(p.hex);
    for (const p of palette.slice(1)) if (mesh.length < 4 && !mesh.includes(p.hex)) mesh.push(p.hex);
    while (mesh.length < 4) mesh.push(mix(button, page, 0.25 * mesh.length));
    return {
      backgroundColor: page,
      textColor,
      buttonColor: button,
      buttonHoverColor: hover,
      buttonTextColor: buttonText,
      meshColors: mesh.slice(0, 4)
    };
  });
}

// A theme from three colours picked elsewhere (Spotify's own picks, used when
// the cover cannot be read), with the same adjustments a cover theme gets:
// text on the page, button on the page, button text and hover. No meshColors:
// the backdrop takes its fields from the button colours.
export function themeFromPicks({ page, text, button }) {
  for (const c of [page, text, button]) {
    if (!VALID.test(String(c).toUpperCase())) throw new Error(`Spotify's colour picks hold a colour that is not #RRGGBB: ${c}`);
  }
  const startText = contrastRatio(text, page) >= 4.5 ? text : pageText(page);
  return readableTheme(page, startText, textColor => {
    const b = buttonColours(page, textColor, button);
    return {
      backgroundColor: page,
      textColor,
      buttonColor: b.button,
      buttonHoverColor: b.hover,
      buttonTextColor: b.buttonText
    };
  });
}

export function themeFromJpeg(bytes) {
  return themeFromPalette(paletteFromPixels(jpegBlockColours(bytes).pixels));
}

// ---------- changing one colour by hand (the add page's colour picker) ----------

// The theme's five colours, by the names the add page uses
export const SLOTS = { page: 'backgroundColor', text: 'textColor', button: 'buttonColor', hover: 'buttonHoverColor', buttonText: 'buttonTextColor' };

const rgbToHsl = ([r, g, b]) => {
  [r, g, b] = [r / 255, g / 255, b / 255];
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min, s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
};
const hslToRgb = ([h, s, l]) => {
  if (s === 0) return [l, l, l].map(v => v * 255);
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = t => { t = (t + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)].map(v => v * 255);
};
const clamp = v => Math.max(0, Math.min(1, v));

// The theme with one colour changed, and the colours that depend on it made
// again the way a cover theme makes them: a new page keeps the text if it
// still reads (else near-white or near-black), and a new page, text or
// button colour remakes the button, its text and its hover. Hover and button
// text are set as given. The backdrop colours stay.
export function themeWith(theme, slot, hex) {
  if (!Object.hasOwn(SLOTS, slot)) throw new Error(`No colour called ${slot}.`);
  hex = String(hex).toUpperCase();
  if (!VALID.test(hex)) throw new Error(`Not a #RRGGBB colour: ${hex}`);
  const out = { ...theme };
  if (slot === 'hover' || slot === 'buttonText') {
    out[SLOTS[slot]] = hex;
    return out;
  }
  const page = slot === 'page' ? hex : theme.backgroundColor;
  const text = slot === 'text' ? hex : slot === 'page' && contrastRatio(theme.textColor, hex) < 4.5 ? pageText(hex) : theme.textColor;
  const b = buttonColours(page, text, slot === 'button' ? hex : theme.buttonColor);
  return { ...out, backgroundColor: page, textColor: text, buttonColor: b.button, buttonHoverColor: b.hover, buttonTextColor: b.buttonText };
}

// Colours to offer for one slot: the cover's own colours, and shades of the
// current one (darker, lighter, softer, stronger). Each comes with the theme
// it makes and whether that theme meets every bar (ok, or why not). The
// colour shown is the one the theme ends up with, so a button colour that
// had to be moved to read shows as moved. Repeats are left out.
export function colourChoices(theme, slot, palette = []) {
  const key = SLOTS[slot];
  if (!key) throw new Error(`No colour called ${slot}.`);
  const current = String(theme[key]).toUpperCase();
  const [h, s, l] = rgbToHsl(toRgb(current));
  const shades = [[0, -0.16], [0, -0.08], [0, 0.08], [0, 0.16], [0.55, 0], [1.5, 0]]
    .map(([sat, dl]) => toHex(hslToRgb([h, sat ? clamp(s * sat) : s, clamp(l + dl)])));
  const seen = new Set([current]);
  const make = list => list.map(c => String(c).toUpperCase()).filter(c => VALID.test(c)).flatMap(c => {
    const t = themeWith(theme, slot, c);
    const shown = t[key];
    if (seen.has(shown)) return [];
    seen.add(shown);
    const problems = themeProblems(t);
    return [{ hex: shown, theme: t, ok: !problems.length, why: problems[0] ?? '' }];
  });
  return { current, cover: make(palette), shades: make(shades) };
}
