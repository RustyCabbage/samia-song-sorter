// A small JPEG reader that returns one colour per 8x8 block: the block's
// average, read from the DC coefficient alone. That is all a palette needs,
// and it saves the inverse DCT, so the repo keeps no image dependency.
//
// Handles baseline and progressive JPEGs (only the first DC scan of a
// progressive file is read), any sampling factors, restart markers, and
// greyscale or YCbCr colour. Arithmetic coding and 12-bit files are refused.

const ZIGZAG_LEN = 64;
// Spotify covers are 640 pixels wide at most; a larger size is refused, so a
// damaged header cannot make the reader build millions of blocks.
export const MAX_SIDE = 4096;
// Zero bits fed past the end of the image data before giving up. A good file
// needs none; a few hundred blocks' worth allows for a slightly short file.
const MAX_FILL_BITS = 8192;

function buildHuffman(counts, symbols) {
  // Canonical Huffman: codes of each length are consecutive.
  const lookup = new Map();
  let code = 0, k = 0;
  for (let len = 1; len <= 16; len++) {
    for (let i = 0; i < counts[len - 1]; i++) lookup.set((len << 16) | code++, symbols[k++]);
    code <<= 1;
  }
  return lookup;
}

class BitReader {
  constructor(data, pos) { this.data = data; this.pos = pos; this.buf = 0; this.bits = 0; this.marker = null; this.fill = 0; }
  bit() {
    if (this.bits === 0) {
      if (this.pos >= this.data.length) throw new Error('The JPEG file is cut short');
      if (this.marker !== null) {
        // Past the end of the image data: feed zeros, but not for ever
        this.fill += 8;
        if (this.fill > MAX_FILL_BITS) throw new Error('The JPEG file is cut short: its image data ends long before the image does');
        this.buf = 0; this.bits = 8;
      }
      else {
        let b = this.data[this.pos];
        if (b === 0xFF) {
          const next = this.data[this.pos + 1];
          if (next === 0x00) { this.pos += 2; }
          else { this.marker = next; b = 0; }
        } else this.pos++;
        this.buf = b; this.bits = 8;
      }
    }
    this.bits--;
    return (this.buf >> this.bits) & 1;
  }
  receive(n) { let v = 0; for (let i = 0; i < n; i++) v = (v << 1) | this.bit(); return v; }
  decode(table) {
    let code = 0;
    for (let len = 1; len <= 16; len++) {
      code = (code << 1) | this.bit();
      const sym = table.get((len << 16) | code);
      if (sym !== undefined) return sym;
    }
    throw new Error('Bad Huffman code in JPEG');
  }
  // Skips to just after the next RSTn marker.
  restart() {
    this.bits = 0;
    if (this.marker === null) {
      while (this.pos < this.data.length - 1 && !(this.data[this.pos] === 0xFF && this.data[this.pos + 1] >= 0xD0 && this.data[this.pos + 1] <= 0xD7)) this.pos++;
    }
    if (this.data[this.pos] === 0xFF) this.pos += 2;
    this.marker = null;
  }
}

const extend = (v, n) => (n === 0 ? 0 : v < (1 << (n - 1)) ? v - (1 << n) + 1 : v);

// Returns { width, height, cols, rows, pixels } where pixels holds one
// [r, g, b] per 8x8 block of the full-size image, row by row.
export function jpegBlockColours(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (data[0] !== 0xFF || data[1] !== 0xD8) throw new Error('Not a JPEG file');
  const qt = [], dcTables = [], acTables = [];
  let frame = null, restartInterval = 0, progressive = false, dcDone = false;
  const dcRead = new Set();
  let pos = 2;

  while (pos < data.length) {
    if (data[pos] !== 0xFF) { pos++; continue; }
    const marker = data[pos + 1];
    pos += 2;
    if (marker === 0xFF) { pos--; continue; } // fill byte: the next 0xFF starts the marker
    if (marker === 0x00 || marker === 0xD8 || marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) continue;
    if (marker === 0xD9) break;
    const len = (data[pos] << 8) | data[pos + 1];
    const seg = pos + 2, end = pos + len;

    if (marker === 0xDB) {
      for (let p = seg; p < end;) {
        const wide = data[p] >> 4, id = data[p] & 15;
        qt[id] = wide ? (data[p + 1] << 8) | data[p + 2] : data[p + 1]; // only the DC entry is needed
        p += 1 + ZIGZAG_LEN * (wide ? 2 : 1);
      }
    } else if (marker === 0xC4) {
      for (let p = seg; p < end;) {
        const cls = data[p] >> 4, id = data[p] & 15;
        const counts = data.subarray(p + 1, p + 17);
        const total = counts.reduce((a, b) => a + b, 0);
        const table = buildHuffman(counts, data.subarray(p + 17, p + 17 + total));
        (cls === 0 ? dcTables : acTables)[id] = table;
        p += 17 + total;
      }
    } else if (marker === 0xDD) {
      restartInterval = (data[seg] << 8) | data[seg + 1];
    } else if (marker === 0xC0 || marker === 0xC1 || marker === 0xC2) {
      if (data[seg] !== 8) throw new Error('Only 8-bit JPEGs can be read');
      progressive = marker === 0xC2;
      const height = (data[seg + 1] << 8) | data[seg + 2];
      const width = (data[seg + 3] << 8) | data[seg + 4];
      if (!width || !height) throw new Error('The JPEG does not give its size');
      if (width > MAX_SIDE || height > MAX_SIDE) {
        throw new Error(`The JPEG says it is ${width}x${height} pixels; covers over ${MAX_SIDE} pixels a side are not read`);
      }
      const n = data[seg + 5];
      if (n !== 1 && n !== 3) throw new Error('Only greyscale or colour (YCbCr) JPEGs can be read, not CMYK');
      const comps = [];
      for (let i = 0; i < n; i++) {
        const p = seg + 6 + i * 3;
        const c = { id: data[p], h: data[p + 1] >> 4, v: data[p + 1] & 15, tq: data[p + 2] };
        if (c.h < 1 || c.h > 4 || c.v < 1 || c.v > 4) throw new Error(`The JPEG has a bad sampling factor (${c.h}x${c.v}; 1 to 4 allowed)`);
        comps.push(c);
      }
      const hmax = Math.max(...comps.map(c => c.h)), vmax = Math.max(...comps.map(c => c.v));
      const mcusX = Math.ceil(width / (8 * hmax)), mcusY = Math.ceil(height / (8 * vmax));
      for (const c of comps) {
        c.bw = mcusX * c.h; c.bh = mcusY * c.v; // blocks stored, padded to whole MCUs
        c.cw = Math.ceil(Math.ceil(width * c.h / hmax) / 8); // blocks a single-component scan covers
        c.ch = Math.ceil(Math.ceil(height * c.v / vmax) / 8);
        c.dc = new Int32Array(c.bw * c.bh);
      }
      frame = { width, height, comps, hmax, vmax, mcusX, mcusY };
    } else if (marker >= 0xC3 && marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC) {
      throw new Error('This JPEG uses a kind of coding that cannot be read here');
    } else if (marker === 0xDA) {
      if (!frame) throw new Error('JPEG scan before its frame header');
      const ns = data[seg];
      const scomps = [];
      for (let i = 0; i < ns; i++) {
        const c = frame.comps.find(x => x.id === data[seg + 1 + i * 2]);
        const t = data[seg + 2 + i * 2];
        if (!c) throw new Error('JPEG scan names an unknown colour channel');
        scomps.push({ c, dc: dcTables[t >> 4], ac: acTables[t & 15] });
      }
      const p = seg + 1 + ns * 2;
      const ss = data[p], se = data[p + 1], ah = data[p + 2] >> 4, al = data[p + 2] & 15;
      pos = end;
      const wanted = progressive ? (ss === 0 && ah === 0 && !dcDone) : true;
      if (wanted && scomps.some(s => !s.dc || (!progressive && !s.ac))) throw new Error('JPEG scan uses a missing Huffman table');
      if (wanted) {
        pos = readScan(data, pos, frame, scomps, { progressive, se, al, restartInterval });
        scomps.forEach(s => dcRead.add(s.c));
        if (progressive) dcDone = frame.comps.every(c => dcRead.has(c));
      }
      continue; // pos is now in or after the entropy data; the loop finds the next marker
    }
    pos = end;
  }
  if (!frame) throw new Error('No image found in the JPEG');
  if (!frame.comps.every(c => dcRead.has(c))) throw new Error('The JPEG has no readable image data');
  return toPixels(frame, qt);
}

function readScan(data, pos, frame, scomps, { progressive, se, al, restartInterval }) {
  const r = new BitReader(data, pos);
  const pred = new Map(scomps.map(s => [s.c, 0]));
  const single = scomps.length === 1;
  const units = single
    ? scomps[0].c.cw * scomps[0].c.ch
    : frame.mcusX * frame.mcusY;

  const block = (s, bx, by) => {
    const t = r.decode(s.dc);
    const diff = extend(r.receive(t), t);
    const v = pred.get(s.c) + diff;
    pred.set(s.c, v);
    if (bx < s.c.bw && by < s.c.bh) s.c.dc[by * s.c.bw + bx] = progressive ? v * (1 << al) : v;
    if (!progressive) {
      for (let k = 1; k <= 63;) {
        const rs = r.decode(s.ac);
        const run = rs >> 4, size = rs & 15;
        if (size === 0) { if (run === 15) { k += 16; continue; } break; }
        k += run;
        r.receive(size);
        k++;
      }
    }
  };

  for (let u = 0; u < units; u++) {
    if (restartInterval && u > 0 && u % restartInterval === 0) {
      r.restart();
      for (const k of pred.keys()) pred.set(k, 0);
    }
    if (single) {
      const s = scomps[0];
      block(s, u % s.c.cw, Math.floor(u / s.c.cw));
    } else {
      const mx = u % frame.mcusX, my = Math.floor(u / frame.mcusX);
      for (const s of scomps) {
        for (let y = 0; y < s.c.v; y++) for (let x = 0; x < s.c.h; x++) block(s, mx * s.c.h + x, my * s.c.v + y);
      }
    }
  }
  return r.pos;
}

function toPixels(frame, qt) {
  const { width, height, comps, hmax, vmax } = frame;
  const cols = Math.ceil(width / 8), rows = Math.ceil(height / 8);
  const pixels = [];
  const clamp = v => Math.max(0, Math.min(255, Math.round(v)));
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const vals = comps.map(c => {
        const bx = Math.min(c.bw - 1, Math.floor(x * c.h / hmax));
        const by = Math.min(c.bh - 1, Math.floor(y * c.v / vmax));
        return c.dc[by * c.bw + bx] * (qt[c.tq] ?? 1) / 8 + 128;
      });
      if (vals.length === 1) pixels.push([clamp(vals[0]), clamp(vals[0]), clamp(vals[0])]);
      else {
        const [Y, cb, cr] = vals;
        pixels.push([
          clamp(Y + 1.402 * (cr - 128)),
          clamp(Y - 0.344136 * (cb - 128) - 0.714136 * (cr - 128)),
          clamp(Y + 1.772 * (cb - 128))
        ]);
      }
    }
  }
  return { width, height, cols, rows, pixels };
}
