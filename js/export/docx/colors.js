/* xcolor colours: names, \definecolor and expressions like blue!40!black. */

const BASE = {
  red: [255, 0, 0], green: [0, 255, 0], blue: [0, 0, 255], cyan: [0, 255, 255], magenta: [255, 0, 255],
  yellow: [255, 255, 0], black: [0, 0, 0], white: [255, 255, 255], gray: [128, 128, 128], darkgray: [64, 64, 64],
  lightgray: [191, 191, 191], brown: [191, 128, 64], lime: [191, 255, 0], olive: [128, 128, 0], orange: [255, 128, 0],
  pink: [255, 191, 191], purple: [191, 0, 64], teal: [0, 128, 128], violet: [128, 0, 128],
  // a few dvipsnames
  NavyBlue: [0, 110, 184], RoyalBlue: [0, 113, 188], MidnightBlue: [0, 103, 149], ForestGreen: [0, 155, 85],
  OliveGreen: [60, 128, 49], BrickRed: [182, 50, 28], Maroon: [175, 50, 53], Orange: [245, 129, 55],
  Goldenrod: [255, 223, 66], Gray: [148, 150, 152], Cerulean: [0, 162, 227], Emerald: [0, 169, 157],
  RedOrange: [242, 96, 53], Plum: [146, 38, 143], Sepia: [103, 24, 0], Black: [0, 0, 0],
};

export class Colors {
  constructor() { this.named = new Map(Object.entries(BASE)); }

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
    let cur = this.named.get(parts[0].trim()) || this.named.get(parts[0].trim().toLowerCase());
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
  if (m === 'html') { const h = String(spec).trim().replace('#', ''); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) || 0); }
  if (m === 'rgb') return nums.slice(0, 3).map((v) => v * 255);
  if (m === 'rgb255' || String(model).trim() === 'RGB') return nums.slice(0, 3);
  if (m === 'gray') return [nums[0] * 255, nums[0] * 255, nums[0] * 255];
  if (m === 'cmyk') { const [c, mm, y, k] = nums; return [255 * (1 - c) * (1 - k), 255 * (1 - mm) * (1 - k), 255 * (1 - y) * (1 - k)]; }
  if (m === 'cmy') { const [c, mm, y] = nums; return [255 * (1 - c), 255 * (1 - mm), 255 * (1 - y)]; }
  if (m === 'named' || m === '') return colors.rgb(spec);
  return null;
}
