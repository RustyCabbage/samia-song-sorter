// The moving backdrop, drawn on one small canvas.
//
// styles/backdrop.css draws four colour fields as large spans that drift with
// a CSS animation. That looks right but makes the browser redraw four
// screen-sized layers 60 times a second, which slowed the dropdowns and
// everything else on weaker machines. This module draws the same fields, on
// the same paths, on a canvas at 1/8 of the screen size, about 15 times a
// second. The browser scales it up; the fields are soft, so it looks the same.
// If this module does not run, the CSS spans stay and still work.
//
// On a device that cannot keep up, the drift stops and the picture stays. The
// page cannot ask how fast a device is, so it times its own frames: after a
// draw, how long until the next two frames. That is about 33 ms at 60 frames a
// second, and 67 ms where a battery saver limits the page to 30.
//
// fieldsAt, easeInOut and lagMeter are pure and exported for tests.

// One field per span in styles/backdrop.css, in the same order. Positions are
// that file's top/left/right/bottom offsets; size is 90vmax.
const FIELDS = [
  {top: v => -35 * v.vmax, left: v => -30 * v.vmax, duration: 38, delay: 0},
  {bottom: v => -40 * v.vmax, right: v => -30 * v.vmax, duration: 46, delay: -12},
  {top: v => 20 * v.vh, right: v => -45 * v.vmax, duration: 54, delay: -30},
  {bottom: v => -30 * v.vmax, left: v => -40 * v.vmax, duration: 42, delay: -20},
];

// @keyframes drift in styles/backdrop.css (translate in vmax, scale). Its
// rotation is left out: the fields are circles, so turning one changes nothing.
const KEYFRAMES = [
  {x: 0, y: 0, scale: 1},
  {x: 14, y: 8, scale: 1.15},
  {x: -6, y: 16, scale: 0.95},
];

// At this width or less (styles/backdrop.css): three fields, 60 s each
export const PHONE_WIDTH = 600;
const PHONE_DURATION = 60;

// Canvas pixels per CSS pixel, and frames per second while moving
const SCALE = 1 / 8;
const FPS = 15;
// Theme changes fade over this many seconds.
const FADE = 0.6;

// Two frames taking longer than this (ms) is a slow sample
export const SLOW_GAP = 75;
// The drift stops when two thirds of the samples from the last LAG_MS are
// slow. Slow samples come further apart than good ones, so a busy spell has to
// last about 5 s to get there.
export const LAG_MS = 6000;
// Fewer samples than this say too little
const LAG_SAMPLES = 8;
// A pause this long (ms) between samples (a dropdown held, say) starts again
const LAG_BREAK = 2000;
// Samples taken after a page opens before it stops checking, about 20 s
const MAX_SAMPLES = 250;
// Loading is slow on any device, so wait this long (ms) before counting
const SETTLE = 3000;
// How long a slow result is remembered before the page tries moving again
export const REMEMBER_MS = 7 * 24 * 60 * 60 * 1000;
const STILL_KEY = 'backdropStill';

// add(gap, at) takes one sample, made at `at` ms, and says whether the device
// is lagging
export function lagMeter() {
  let recent = [];
  return {
    add(gap, at) {
      if (recent.length && at - recent.at(-1).at > LAG_BREAK) recent = [];
      recent.push({at, slow: gap > SLOW_GAP});
      // Keep one sample from LAG_MS ago or earlier, to show the time is covered
      while (recent.length > 1 && at - recent[1].at >= LAG_MS) recent.shift();
      return at - recent[0].at >= LAG_MS && recent.length >= LAG_SAMPLES &&
        recent.filter(s => s.slow).length >= recent.length * 2 / 3;
    },
    reset() {
      recent = [];
    },
  };
}

// The saved result is only a convenience: blocked storage just means the page
// measures again next time
function rememberedSlow() {
  try {
    const age = Date.now() - Number(localStorage.getItem(STILL_KEY) ?? NaN);
    return age >= 0 && age < REMEMBER_MS;
  } catch {
    return false;
  }
}

function rememberSlow() {
  try {
    localStorage.setItem(STILL_KEY, String(Date.now()));
  } catch {
    // Full or blocked storage
  }
}

// CSS "ease-in-out": cubic-bezier(0.42, 0, 0.58, 1)
export function easeInOut(p) {
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  // Bisect x(s) = p for s, then return y(s).
  const bez = (s, a, b) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
  let lo = 0, hi = 1;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if (bez(mid, 0.42, 0.58) < p) lo = mid; else hi = mid;
  }
  return bez((lo + hi) / 2, 0, 1);
}

// Where the drift is, t seconds after the page started: {x, y, scale}
function drift(t, duration, delay) {
  const local = Math.max(0, t - delay);
  const iteration = Math.floor(local / duration);
  let p = local / duration - iteration;
  if (iteration % 2 === 1) p = 1 - p; // animation-direction: alternate
  const [from, to, q] = p < 0.5 ? [KEYFRAMES[0], KEYFRAMES[1], p * 2] : [KEYFRAMES[1], KEYFRAMES[2], p * 2 - 1];
  const e = easeInOut(q);
  return {x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, scale: from.scale + (to.scale - from.scale) * e};
}

/**
 * The circles the CSS backdrop shows at time t (seconds) in a width x height
 * window, in CSS pixels: [{cx, cy, r}], back to front. moving false gives the
 * resting place (prefers-reduced-motion).
 */
export function fieldsAt(t, width, height, moving = true) {
  const v = {vmax: Math.max(width, height) / 100, vh: height / 100};
  const size = 90 * v.vmax;
  const phone = width <= PHONE_WIDTH;
  return FIELDS.slice(0, phone ? 3 : 4).map(f => {
    const left = f.left ? f.left(v) : width - f.right(v) - size;
    const top = f.top ? f.top(v) : height - f.bottom(v) - size;
    const d = moving ? drift(t, phone ? PHONE_DURATION : f.duration, f.delay) : {x: 0, y: 0, scale: 1};
    return {cx: left + size / 2 + d.x * v.vmax, cy: top + size / 2 + d.y * v.vmax, r: (size / 2) * d.scale};
  });
}

// Colours as [r, g, b] from any CSS colour, read back through the canvas
function parseColour(ctx, css, fallback) {
  ctx.fillStyle = '#000';
  ctx.fillStyle = css || fallback;
  const s = ctx.fillStyle;
  if (s.startsWith('#')) return [1, 3, 5].map(i => parseInt(s.slice(i, i + 2), 16));
  const m = s.match(/[\d.]+/g);
  return m ? m.slice(0, 3).map(Number) : [0, 0, 0];
}

const mix = (a, b, k) => a.map((x, i) => Math.round(x + (b[i] - x) * k));
const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

export function startBackdrop(root = document) {
  const box = root.querySelector('.backdrop');
  if (!box) return null;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', {alpha: false});
  if (!ctx) return null;
  canvas.setAttribute('aria-hidden', 'true');
  box.append(canvas); // after the spans, so their nth-child rules hold
  box.classList.add('backdrop-canvas');

  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const start = 0; // the CSS animations count from page start too
  let colours = null; // {page, fields: [..4]}, each [r, g, b]
  let fadeFrom = null;
  let shown = null; // the colours last drawn, mid-fade or not
  let stopped = false;
  let themed = false;
  let fadeStart = 0;
  let frame = 0;
  // While a dropdown has focus the drift holds still (time stops); theme
  // fades still run
  let pausedAt = null;
  let pausedFor = 0;
  const clock = now => (pausedAt ?? now) - pausedFor;
  // Set once the device is found too slow: the time the picture stays at. A
  // visit that remembers this stays where the drift starts, as the CSS spans do.
  let stillAt = rememberedSlow() ? 0 : null;
  const meter = lagMeter();
  let samples = 0;
  let sampling = false;
  let settledAt = performance.now() + SETTLE;

  function readColours() {
    const style = getComputedStyle(document.documentElement);
    const get = name => style.getPropertyValue(name).trim();
    const page = parseColour(ctx, get('--page-color'), '#000');
    return {page, fields: [1, 2, 3, 4].map(i => parseColour(ctx, get(`--mesh-${i}`), rgba(page, 1)))};
  }

  function size() {
    canvas.width = Math.max(1, Math.ceil(innerWidth * SCALE));
    canvas.height = Math.max(1, Math.ceil(innerHeight * SCALE));
  }

  function draw(now) {
    let c = colours;
    let fading = false;
    if (fadeFrom) {
      const k = Math.min(1, (now - fadeStart) / 1000 / FADE);
      if (k >= 1) fadeFrom = null;
      else {
        fading = true;
        const e = easeInOut(k);
        c = {page: mix(fadeFrom.page, colours.page, e), fields: colours.fields.map((f, i) => mix(fadeFrom.fields[i], f, e))};
      }
    }
    shown = c;
    const t = stillAt ?? (clock(now) - start) / 1000;
    ctx.setTransform(canvas.width / innerWidth, 0, 0, canvas.height / innerHeight, 0, 0);
    ctx.fillStyle = rgba(c.page, 1);
    ctx.fillRect(0, 0, innerWidth, innerHeight);
    fieldsAt(t, innerWidth, innerHeight, !reduced.matches).forEach(({cx, cy, r}, i) => {
      // radial-gradient(closest-side, colour 30%, transparent 72%)
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      g.addColorStop(0.3, rgba(c.fields[i], 1));
      g.addColorStop(0.72, rgba(c.fields[i], 0));
      ctx.fillStyle = g;
      ctx.fillRect(cx - r, cy - r, 2 * r, 2 * r);
    });
    return fading;
  }

  // Draw, then sleep until the next of FPS frames a second; a theme fade
  // draws every frame until it ends
  // Any error: take the canvas away so the CSS spans show and move again
  function giveUp() {
    stopped = true;
    canvas.remove();
    box.classList.remove('backdrop-canvas');
  }

  function safely(fn) {
    return (...args) => {
      if (stopped) return;
      try {
        fn(...args);
      } catch (e) {
        giveUp();
      }
    };
  }

  const tick = safely(now => {
    frame = 0;
    const fading = draw(now);
    const moving = !reduced.matches && stillAt === null && pausedAt === null;
    if (moving && !fading) measure(now);
    if (fading) frame = requestAnimationFrame(tick);
    else if (moving) frame = setTimeout(() => {
      frame = requestAnimationFrame(tick);
    }, 1000 / FPS);
  });

  // Time the two frames after this draw; stop the drift if they keep being late
  function measure(now) {
    if (sampling || samples >= MAX_SAMPLES || now < settledAt || document.hidden) return;
    sampling = true;
    const from = performance.now();
    const drawnAt = settledAt;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      sampling = false;
      // The tab was hidden in between, so the gap says nothing
      if (drawnAt !== settledAt || document.hidden) return;
      samples++;
      if (meter.add(performance.now() - from, performance.now())) {
        stillAt = (clock(now) - start) / 1000;
        rememberSlow();
      }
    }));
  }

  function wake() {
    if (!frame) frame = requestAnimationFrame(tick);
  }

  const themeChanged = safely(() => {
    const next = readColours();
    if (colours && JSON.stringify(next) === JSON.stringify(colours)) return;
    // The first theme is set as the page opens: show it at once
    // A still backdrop changes at once: a fade is many frames
    if (colours && themed && stillAt === null) {
      // From what is on screen, so a change mid-fade does not jump
      fadeFrom = shown ?? colours;
      fadeStart = performance.now();
    }
    colours = next;
    themed = true;
    wake();
  });

  try {
    size();
    colours = readColours();
    draw(performance.now());
  } catch (e) {
    giveUp();
    return null;
  }
  wake();

  // interface.js sets the theme as inline custom properties on <html>
  new MutationObserver(themeChanged).observe(document.documentElement, {attributes: true, attributeFilter: ['style']});
  addEventListener('resize', safely(() => {
    size();
    draw(performance.now());
    wake();
  }));
  reduced.addEventListener?.('change', wake);
  // Coming back to a tab is slow for a moment: start the count again
  document.addEventListener('visibilitychange', () => {
    meter.reset();
    settledAt = performance.now() + SETTLE;
  });
  // Hold still while a list is being picked, so the dropdown opens without
  // the browser also redrawing the backdrop. A choice (change) or leaving
  // the dropdown starts the drift again, so a dropdown that keeps focus after
  // a pick does not freeze it.
  const hold = e => {
    if (e.target instanceof HTMLSelectElement && pausedAt === null) pausedAt = performance.now();
  };
  const resume = e => {
    if (e.target instanceof HTMLSelectElement && pausedAt !== null) {
      pausedFor += performance.now() - pausedAt;
      pausedAt = null;
      wake();
    }
  };
  document.addEventListener('pointerdown', hold);
  document.addEventListener('keydown', hold);
  document.addEventListener('change', resume);
  document.addEventListener('focusout', resume);
  return {canvas, draw};
}

if (typeof document !== 'undefined') {
  try {
    startBackdrop();
  } catch (e) {
    // The CSS spans are still there and still move
    document.querySelector('.backdrop canvas')?.remove();
    document.querySelector('.backdrop')?.classList.remove('backdrop-canvas');
  }
}
