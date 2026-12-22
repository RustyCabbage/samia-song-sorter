// Tidying song names typed or pasted by a person. Shared by the page (your own
// lists) and scripts/add-list.mjs. No DOM, so tests run it in Node.

// "1. ", "1) ", "01 - ", "1<tab>" numbering, bullets and trailing play times.
// A line that is only a number (Samia's "21") stays a song name.
const IS_NUMBER = /^\d{1,3}\.?$/;
const IS_TIME = /^\d{1,2}:\d{2}(?::\d{2})?$/;

export function cleanLine(line) {
  let text = String(line);
  // A row copied from a table ("1<tab>Pool<tab>Samia<tab>3:42"): the first
  // column that is not a track number or a play time is the title.
  if (text.includes('\t')) {
    const cells = text.split('\t').map(c => c.trim()).filter(Boolean);
    text = cells.find(c => !IS_NUMBER.test(c) && !IS_TIME.test(c)) ?? '';
  }
  return text.trim()
    .replace(/^[-*•]\s+/, '')
    .replace(/^\d{1,3}\s*(?:[.)]\s+|\s-\s+|\t+)/, '')
    .replace(/\s+\d{1,2}:\d{2}(?::\d{2})?$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Song names in one form: composed accents (NFC), no zero-width characters,
// single spaces. Names that look the same then compare the same.
const ZERO_WIDTH = /[\u200B-\u200D\uFEFF]/g;
export const cleanName = s => String(s ?? '').normalize('NFC').replace(ZERO_WIDTH, '').replace(/\s+/g, ' ').trim();
