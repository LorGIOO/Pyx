/* xcolor colours: names, \definecolor and expressions like blue!40!black. */

import { DVIPS, SVG } from './color-names.js';

const BASE = {
  red: [255, 0, 0], green: [0, 255, 0], blue: [0, 0, 255], cyan: [0, 255, 255], magenta: [255, 0, 255],
  yellow: [255, 255, 0], black: [0, 0, 0], white: [255, 255, 255], gray: [128, 128, 128], darkgray: [64, 64, 64],
  lightgray: [191, 191, 191], brown: [191, 128, 64], lime: [191, 255, 0], olive: [128, 128, 0], orange: [255, 128, 0],
  pink: [255, 191, 191], purple: [191, 0, 64], teal: [0, 128, 128], violet: [128, 0, 128],
};

const fromHex = (h) => [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) || 0);

// ninecolors (tabularray's palette): a hue in nine steps, 1 dark … 9 light
const HUES = { gray: null, red: 0, brown: 30, yellow: 60, olive: 90, green: 120, teal: 150, cyan: 180, azure: 210, blue: 240, violet: 270, magenta: 300, purple: 330 };
const STEPS = [0.12, 0.2, 0.27, 0.35, 0.42, 0.53, 0.66, 0.78, 0.9];
function nineColor(name) {
  const m = /^([a-z]+)([1-9])$/.exec(name);
  if (!m || !(m[1] in HUES)) return null;
  const l = STEPS[m[2] - 1], h = HUES[m[1]], a = h == null ? 0 : 0.7 * Math.min(l, 1 - l);
  return [0, 8, 4].map((n) => { const k = (n + (h || 0) / 30) % 12; return 255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))); });
}

export class Colors {
  /** `opts`: xcolor's package options (they decide what a shared name means). */
  constructor(opts = '') {
    const svgOnly = /svgnames/.test(opts) && !/dvipsnames/.test(opts);
    const [weak, strong] = svgOnly ? [DVIPS, SVG] : [SVG, DVIPS];
    this.named = new Map([...weak, ...strong].map(([n, h]) => [n, fromHex(h)]));
    for (const [n, c] of Object.entries(BASE)) this.named.set(n, c);
  }

  define(name, model, spec) {
    const c = fromModel(model, spec, this);
    if (c) this.named.set(name, c);
  }

  /** An xcolor expression → [r,g,b] (0-255) or null. */
  rgb(expr) {
    let e = String(expr || '').trim();
    if (!e) return null;
    let neg = false;
    if (e.startsWith('-')) { neg = true; e = e.slice(1); }
    const parts = e.split('!');
    let cur = this.named.get(parts[0].trim()) || this.named.get(parts[0].trim().toLowerCase()) || nineColor(parts[0].trim());
    if (!cur) return null;
    // c!p!d!q…: p% of c with (100-p)% of d (white by default)
    for (let k = 1; k < parts.length; k += 2) {
      const pct = Math.max(0, Math.min(100, parseFloat(parts[k]) || 0)) / 100;
      const other = parts[k + 1] !== undefined ? this.rgb(parts[k + 1]) || [255, 255, 255] : [255, 255, 255];
      cur = cur.map((v, i) => v * pct + other[i] * (1 - pct));
    }
    if (neg) cur = cur.map((v) => 255 - v);
    return cur.map((v) => Math.round(v));
  }

  hex(expr, model, spec) {
    const c = model ? fromModel(model, spec, this) : this.rgb(expr);
    return c ? c.map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase() : null;
  }
}

function fromModel(model, spec, colors) {
  const m = String(model).trim().toLowerCase();
  const nums = String(spec).split(/[\s,]+/).filter(Boolean).map(Number);
  if (m === 'html') return fromHex(String(spec).trim().replace('#', ''));
  // «RGB» counts 0–255, «rgb» 0–1
  if (m === 'rgb255' || String(model).trim() === 'RGB') return nums.slice(0, 3);
  if (m === 'rgb') return nums.slice(0, 3).map((v) => v * 255);
  if (m === 'gray') return [nums[0] * 255, nums[0] * 255, nums[0] * 255];
  if (m === 'cmyk') { const [c, mm, y, k] = nums; return [255 * (1 - c) * (1 - k), 255 * (1 - mm) * (1 - k), 255 * (1 - y) * (1 - k)]; }
  if (m === 'cmy') { const [c, mm, y] = nums; return [255 * (1 - c), 255 * (1 - mm), 255 * (1 - y)]; }
  if (m === 'named' || m === '') return colors.rgb(spec);
  return null;
}
