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
// Used by scripts/add-list.mjs; works on plain [r, g, b] lists, so the same
// code can run in a browser.

import { contrastRatio, fitToText } from '../MeshColors.js';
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

export function themeFromPalette(palette) {
  const page = palette[0].hex;
  const light = mix('#FFFFFF', page, 0.08), dark = mix('#000000', page, 0.12);
  const textCandidate = palette.filter(p => contrastRatio(p.hex, page) >= 7).sort((a, b) => b.share - a.share)[0]?.hex;
  let text = textCandidate ?? (contrastRatio(light, page) >= contrastRatio(dark, page) ? light : dark);
  // On a mid-tone page the tint can cost too much; plain white or black always reads
  if (contrastRatio(text, page) < 4.5) text = contrastRatio('#FFFFFF', page) >= contrastRatio('#000000', page) ? '#FFFFFF' : '#000000';

  const others = palette.slice(1);
  const apart = others.filter(p => dist(p.hex, page) >= 50);
  const pool = apart.length ? apart : others;
  const picked = pool.length
    ? pool.map(p => ({ hex: p.hex, score: chroma(p.hex) + 0.15 * Math.sqrt(p.share) + 0.002 * dist(p.hex, page) }))
        .sort((a, b) => b.score - a.score)[0].hex
    : mix(page, text, 0.35); // a one-colour image
  let button = fitToText(picked, page, BUTTON_ON_PAGE).toUpperCase();
  const buttonText = [text, page, light, dark].sort((a, b) => contrastRatio(b, button) - contrastRatio(a, button))[0];
  button = fitToText(button, buttonText, 4.5).toUpperCase();
  const away = contrastRatio(buttonText, '#000000') < contrastRatio(buttonText, '#FFFFFF') ? '#FFFFFF' : '#000000';
  let hover = button;
  for (let t = 0.18; t > 0; t -= 0.02) {
    const c = mix(button, away, t);
    if (contrastRatio(c, buttonText) >= 4.5) { hover = c; break; }
  }

  const mesh = [];
  for (const p of palette) if ([page, ...mesh].every(m => dist(m, p.hex) >= 28)) mesh.push(p.hex);
  for (const p of palette.slice(1)) if (mesh.length < 4 && !mesh.includes(p.hex)) mesh.push(p.hex);
  while (mesh.length < 4) mesh.push(mix(button, page, 0.25 * mesh.length));

  return {
    backgroundColor: page,
    textColor: text,
    buttonColor: button,
    buttonHoverColor: hover,
    buttonTextColor: buttonText,
    meshColors: mesh.slice(0, 4)
  };
}

export function themeFromJpeg(bytes) {
  return themeFromPalette(paletteFromPixels(jpegBlockColours(bytes).pixels));
}
