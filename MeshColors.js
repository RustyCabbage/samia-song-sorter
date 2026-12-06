// Colours for the moving backdrop behind the page.
//
// Each album theme has five colours. The backdrop needs four colour fields,
// so they are taken from the button colours plus two neighbours of the
// button and page hues. A theme may list its own `meshColors` instead (for
// example colours picked from the cover art). Every field is then moved
// lighter or darker, keeping its hue, until the theme's text colour reads
// on it with a contrast ratio of at least MIN_CONTRAST, so the title and the
// "source" link outside the card stay readable wherever the fields drift.

export const MIN_CONTRAST = 4.5;
// Fields aim a little higher, since fields that each just pass can blend
// (in sRGB) into a colour that just misses
const FIELD_CONTRAST = 4.7;
export const HEX = /^#(?:[0-9a-fA-F]{3}){1,2}$/;

function hexToRgb(hex) {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? [...h].map(c => c + c).join('') : h;
  return [0, 2, 4].map(i => parseInt(full.slice(i, i + 2), 16));
}

function rgbToHex(rgb) {
  return '#' + rgb.map(v => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('');
}

export function contrastRatio(hexA, hexB) {
  const luminance = (hex) => {
    const [r, g, b] = hexToRgb(hex).map(v => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [hi, lo] = [luminance(hexA), luminance(hexB)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}

function rgbToHsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h * 60, s, l];
}

function hslToRgb([h, s, l]) {
  h = ((h % 360) + 360) % 360 / 360;
  if (s === 0) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const ch = (t) => {
    t = (t + 1) % 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [ch(h + 1 / 3) * 255, ch(h) * 255, ch(h - 1 / 3) * 255];
}

function shiftHue(hex, degrees, saturate = 1) {
  const [h, s, l] = rgbToHsl(hexToRgb(hex));
  return rgbToHex(hslToRgb([h + degrees, Math.min(1, s * saturate), l]));
}

// Moves the colour's lightness, keeping hue and saturation, until the text
// reads on it. Both directions are tried and the smaller move wins; if
// neither reaches `min`, black or white is used, whichever reads better.
export function fitToText(hex, textColor, min = MIN_CONTRAST) {
  if (contrastRatio(hex, textColor) >= min) return rgbToHex(hexToRgb(hex));
  const [h, s, l0] = rgbToHsl(hexToRgb(hex));
  for (let step = 1; step <= 100; step++) {
    for (const dir of [-1, 1]) {
      const l = l0 + dir * step * 0.01;
      if (l < 0 || l > 1) continue;
      const c = rgbToHex(hslToRgb([h, s, l]));
      if (contrastRatio(c, textColor) >= min) return c;
    }
  }
  return contrastRatio('#000000', textColor) >= contrastRatio('#ffffff', textColor) ? '#000000' : '#ffffff';
}

// The page colour under the fields, held to the same contrast rule. Most
// themes already pass and keep their colour.
export function pageColor(theme) {
  return fitToText(theme.backgroundColor, theme.textColor);
}

export function meshColors(theme) {
  const { backgroundColor, textColor, buttonColor, buttonHoverColor } = theme;
  const own = theme.meshColors;
  if (own !== undefined && !(Array.isArray(own) && own.length === 4 && own.every(c => HEX.test(c)))) {
    throw new Error('meshColors must be a list of 4 "#rrggbb" colours');
  }
  const sources = own
    ? own
    : [
        buttonColor,
        buttonHoverColor,
        shiftHue(buttonColor, 28, 1.2),
        shiftHue(backgroundColor, -28, 1.3)
      ];
  // Raise the target until every 25/50/75% blend of page and fields reads
  const page = pageColor(theme);
  let fields;
  for (let target = FIELD_CONTRAST; target <= 12; target += 0.2) {
    fields = sources.map(c => fitToText(c, textColor, target));
    if (blendsRead([page, ...fields], textColor)) break;
  }
  return fields;
}

function blendsRead(colours, textColor) {
  const rgb = colours.map(hexToRgb);
  for (const a of rgb) for (const b of rgb) for (const t of [0.25, 0.5, 0.75]) {
    const c = rgbToHex(a.map((v, i) => v * (1 - t) + b[i] * t));
    if (contrastRatio(c, textColor) < MIN_CONTRAST) return false;
  }
  return true;
}

// Card colours the text can sit on: the card (82% of the surface colour,
// which is 7% text over the page) over the page, over each field and over
// an even blend of any two. Matches styles/backdrop.css.
export const CARD_OPACITY = 0.82;
const SURFACE_TEXT_SHARE = 0.07;

function mixHex(a, b, shareOfA) {
  const [ra, rb] = [hexToRgb(a), hexToRgb(b)];
  return rgbToHex(ra.map((v, i) => v * shareOfA + rb[i] * (1 - shareOfA)));
}

export function cardColours(theme) {
  const page = pageColor(theme);
  const under = [page, ...meshColors(theme)];
  const blends = under.flatMap((a, i) => under.slice(i + 1).map(b => mixHex(a, b, 0.5)));
  const surface = mixHex(theme.textColor, page, SURFACE_TEXT_SHARE);
  return [...under, ...blends].map(u => mixHex(surface, u, CARD_OPACITY));
}

// Softer text for notes, counts and hints. It starts as 75% text over the
// card and moves back toward the text colour until it reads at MUTED_CONTRAST
// on every card colour. If the text colour itself falls short, its lightness
// is moved away from the cards until it reads.
export const MUTED_SHARE = 0.75;
export const MUTED_CONTRAST = 4.6;

export function mutedTextColor(theme) {
  const cards = cardColours(theme);
  const reads = c => cards.every(card => contrastRatio(c, card) >= MUTED_CONTRAST);
  const plainCard = cards[0];
  for (let share = MUTED_SHARE; share <= 1.0001; share += 0.01) {
    const c = mixHex(theme.textColor, plainCard, Math.min(1, share));
    if (reads(c)) return c;
  }
  // Text is lighter than the cards: go lighter; darker: go darker
  const [h, s, l0] = rgbToHsl(hexToRgb(theme.textColor));
  const dir = contrastRatio(theme.textColor, '#ffffff') < contrastRatio(theme.textColor, '#000000') ? 1 : -1;
  for (let step = 1; step <= 100; step++) {
    const l = l0 + dir * step * 0.01;
    if (l < 0 || l > 1) break;
    const c = rgbToHex(hslToRgb([h, s, l]));
    if (reads(c)) return c;
  }
  return dir > 0 ? '#ffffff' : '#000000';
}

// Background for the ranking rows and the decision table. A tint toward the
// text colour would cut contrast, so it tints the other way: white under dark
// text, black under light text, at TILE_TINT over the card.
export const TILE_TINT = 0.12;

export function tileColor(theme) {
  const t = rgbToHex(hexToRgb(theme.textColor));
  return contrastRatio(t, '#ffffff') > contrastRatio(t, '#000000') ? '#ffffff' : '#000000';
}

export function tileBackgrounds(theme) {
  const tint = tileColor(theme);
  return cardColours(theme).map(card => mixHex(tint, card, TILE_TINT));
}
