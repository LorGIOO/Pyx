// The graph on screen, as fast as GeoGebra: a canvas drawing that imitates
// the house style (palette, line widths, grid, decimal comma) — what pgfplots
// will print, without compiling LaTeX on every slider move. The faithful
// version is one click away («Vista fiel»: pgfplots itself).
//
// A view is { xmin, xmax, ymin, ymax, xlog, ylog, w, h } in CSS pixels; the
// plot area leaves margins for the tick labels.

import { sampleFunction, niceTicks, logTicks } from './graph-math.js';
import { DEFAULT_STYLE } from './graph-model.js';

export const MARGIN = { l: 58, r: 18, t: 18, b: 44 };

export function mapper(v) {
  const L = (log) => (u) => (log ? Math.log10(u) : u);
  const lx = L(v.xlog), ly = L(v.ylog);
  const x0 = MARGIN.l, x1 = v.w - MARGIN.r, y0 = v.h - MARGIN.b, y1 = MARGIN.t;
  const ax = lx(v.xmin), bx = lx(v.xmax), ay = ly(v.ymin), by = ly(v.ymax);
  const sx = (x) => x0 + ((lx(x) - ax) / (bx - ax)) * (x1 - x0);
  const sy = (y) => y0 + ((ly(y) - ay) / (by - ay)) * (y1 - y0);
  const ix = (px) => { const u = ax + ((px - x0) / (x1 - x0)) * (bx - ax); return v.xlog ? 10 ** u : u; };
  const iy = (py) => { const u = ay + ((py - y0) / (y1 - y0)) * (by - ay); return v.ylog ? 10 ** u : u; };
  return { sx, sy, ix, iy, box: { x0, x1, y0, y1 } };
}

const fmtNum = (v, comma) => {
  const a = Math.abs(v);
  let s = a !== 0 && (a >= 1e5 || a < 1e-3) ? v.toExponential(1) : String(+v.toPrecision(6));
  if (comma) s = s.replace('.', ',');
  return s.replace('-', '−');
};
const plain = (t) => String(t || '').replace(/\$/g, '').replace(/\\(?:mathrm|text|textrm|mathit)\{([^{}]*)\}/g, '$1').replace(/\\,/g, ' ').replace(/\{,\}/g, ',').replace(/\\([a-zA-Z]+)/g, (m, n) => ({ alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', Delta: 'Δ', theta: 'θ', lambda: 'λ', mu: 'μ', sigma: 'σ', rho: 'ρ', phi: 'φ', varphi: 'φ', omega: 'ω', pi: 'π', tau: 'τ', cdot: '·', times: '×', circ: '°' }[n] || '')).replace(/[{}]/g, '').replace(/_/g, '').replace(/\^/g, '');

const DASH = { solid: [], dashed: [6, 4], dotted: [1.5, 3], dashdotted: [6, 3, 1.5, 3], 'densely dashed': [4, 2], 'loosely dotted': [1.5, 6] };

/** The colour and dash of the n-th plot, from the style's cycle. */
export function plotStyle(n, st = DEFAULT_STYLE, obj = {}) {
  const pal = st.palette || DEFAULT_STYLE.palette;
  const color = obj.color || pal[n % pal.length];
  const dash = DASH[obj.dash] || DASH[(st.dashes || [])[Math.floor(n / pal.length) % (st.dashes || ['solid']).length]] || [];
  return { color, dash, mark: (st.marks || [])[n % (st.marks || ['*']).length] || '*' };
}

function drawMark(ctx, x, y, mark, r, color) {
  ctx.fillStyle = color; ctx.strokeStyle = color;
  ctx.beginPath();
  if (mark.startsWith('square')) ctx.rect(x - r, y - r, 2 * r, 2 * r);
  else if (mark.startsWith('triangle')) { ctx.moveTo(x, y - r * 1.2); ctx.lineTo(x + r * 1.1, y + r * 0.8); ctx.lineTo(x - r * 1.1, y + r * 0.8); ctx.closePath(); }
  else if (mark.startsWith('diamond')) { ctx.moveTo(x, y - r * 1.3); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r * 1.3); ctx.lineTo(x - r, y); ctx.closePath(); }
  else ctx.arc(x, y, r, 0, 2 * Math.PI);
  if (mark.endsWith('*') || mark === 'square*') ctx.fill(); else { ctx.fillStyle = '#fff'; ctx.fill(); ctx.stroke(); }
}

/**
 * Draw `ev` (graph-model evaluate) in view `v` on `ctx` (already scaled for
 * the device pixel ratio). `extra`: { image: { bitmap, cal, alpha, gray },
 * curtain: x in px | null, highlight: [{ x, y, label, color }],
 * readings: [{ x, y, curve }], hover: [px, py] }.
 */
export function render(ctx, model, ev, v, st = DEFAULT_STYLE, extra = {}) {
  const m = mapper(v);
  const { box } = m;
  const comma = st.comma !== false;
  const font = '13px "Latin Modern Roman", "CMU Serif", "Times New Roman", serif';
  const small = '12px "Latin Modern Roman", "CMU Serif", "Times New Roman", serif';
  ctx.save();
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, v.w, v.h);

  // the original image under everything (tracing / checking)
  if (extra.image && extra.image.bitmap && extra.image.cal) {
    ctx.save();
    ctx.beginPath(); ctx.rect(box.x0, box.y1, box.x1 - box.x0, box.y0 - box.y1); ctx.clip();
    if (extra.curtain != null) { ctx.beginPath(); ctx.rect(0, 0, extra.curtain, v.h); ctx.clip(); }
    ctx.globalAlpha = extra.image.alpha ?? 0.6;
    if (extra.image.gray) ctx.filter = 'grayscale(1)';
    if (extra.image.invert) ctx.filter = (ctx.filter === 'none' ? '' : ctx.filter) + ' invert(1)';
    drawWarped(ctx, extra.image.bitmap, extra.image.cal, m, extra.image.tiles || (extra.image.cal.kind === 'grid' ? 12 : 1));
    ctx.restore();
  }

  // grid and ticks
  const xt = v.xlog ? logTicks(v.xmin, v.xmax) : niceTicks(v.xmin, v.xmax, Math.max(3, Math.round((box.x1 - box.x0) / 80))).map((t) => ({ v: t, major: true }));
  const yt = v.ylog ? logTicks(v.ymin, v.ymax) : niceTicks(v.ymin, v.ymax, Math.max(3, Math.round((box.y0 - box.y1) / 55))).map((t) => ({ v: t, major: true }));
  if ((st.grid || 'major') !== 'none') {
    ctx.lineWidth = 1;
    for (const t of xt) { if (!t.major && st.grid !== 'both') continue; ctx.strokeStyle = t.major ? 'rgba(0,0,0,0.12)' : 'rgba(0,0,0,0.06)'; const x = Math.round(m.sx(t.v)) + 0.5; ctx.beginPath(); ctx.moveTo(x, box.y0); ctx.lineTo(x, box.y1); ctx.stroke(); }
    for (const t of yt) { if (!t.major && st.grid !== 'both') continue; ctx.strokeStyle = t.major ? 'rgba(0,0,0,0.12)' : 'rgba(0,0,0,0.06)'; const y = Math.round(m.sy(t.v)) + 0.5; ctx.beginPath(); ctx.moveTo(box.x0, y); ctx.lineTo(box.x1, y); ctx.stroke(); }
  }
  // axes box
  ctx.strokeStyle = '#000'; ctx.lineWidth = 0.8;
  ctx.strokeRect(box.x0 + 0.5, box.y1 + 0.5, box.x1 - box.x0, box.y0 - box.y1);
  ctx.fillStyle = '#000'; ctx.font = small; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  for (const t of xt) if (t.major) { const x = m.sx(t.v); ctx.fillText(v.xlog ? `10^${Math.round(Math.log10(t.v))}`.replace('10^0', '1').replace('10^1', '10') : fmtNum(t.v, comma), x, box.y0 + 5); ctx.beginPath(); ctx.moveTo(x, box.y0); ctx.lineTo(x, box.y0 - 4); ctx.stroke(); }
  ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  for (const t of yt) if (t.major) { const y = m.sy(t.v); ctx.fillText(v.ylog ? `10^${Math.round(Math.log10(t.v))}`.replace('10^0', '1').replace('10^1', '10') : fmtNum(t.v, comma), box.x0 - 5, y); ctx.beginPath(); ctx.moveTo(box.x0, y); ctx.lineTo(box.x0 + 4, y); ctx.stroke(); }
  ctx.font = font; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
  if (model.axes.xlabel) ctx.fillText(plain(model.axes.xlabel), (box.x0 + box.x1) / 2, v.h - 4);
  if (model.axes.ylabel) { ctx.save(); ctx.translate(14, (box.y0 + box.y1) / 2); ctx.rotate(-Math.PI / 2); ctx.textBaseline = 'middle'; ctx.fillText(plain(model.axes.ylabel), 0, 0); ctx.restore(); }

  // the plot area
  ctx.save();
  ctx.beginPath(); ctx.rect(box.x0, box.y1, box.x1 - box.x0, box.y0 - box.y1); ctx.clip();
  if (extra.curtain != null) { ctx.beginPath(); ctx.rect(extra.curtain, 0, v.w, v.h); ctx.clip(); }
  const lw = (st.lineWidth || 1.2) * 1.35;
  let n = 0;
  const legend = [];
  const fam = model.family?.name || 'p';
  for (const it of ev.items) {
    const o = it.obj;
    if (o.visible === false || it.error) continue;
    if (o.kind === 'area' && it.area) {
      const { f, g, a, b } = it.area;
      ctx.fillStyle = 'rgba(0,0,0,0.12)';
      ctx.beginPath();
      const N = 160;
      for (let k = 0; k <= N; k++) { const x = a + ((b - a) * k) / N; const p = [m.sx(x), m.sy(f(x))]; if (k) ctx.lineTo(...p); else ctx.moveTo(...p); }
      for (let k = N; k >= 0; k--) { const x = a + ((b - a) * k) / N; ctx.lineTo(m.sx(x), m.sy(g(x))); }
      ctx.closePath(); ctx.fill();
    }
  }
  for (const it of ev.items) {
    const o = it.obj;
    if (o.visible === false || it.error) continue;
    const curve = it.f && ['function', 'fit', 'derivative', 'tangent'].includes(o.kind);
    if (curve) {
      const ps = plotStyle(n++, st, o);
      const a = Math.max(v.xmin, o.domain ? o.domain[0] : -Infinity), b = Math.min(v.xmax, o.domain ? o.domain[1] : Infinity);
      const segs = sampleFunction(it.f, a, b, { n: Math.max(120, Math.round((box.x1 - box.x0) / 3)), logx: v.xlog, yRange: [v.ymin, v.ymax] });
      ctx.strokeStyle = ps.color; ctx.lineWidth = lw; ctx.setLineDash(ps.dash); ctx.lineJoin = 'round';
      for (const seg of segs) {
        ctx.beginPath();
        seg.forEach(([x, y], k) => { const py = Math.max(-1e5, Math.min(1e5, m.sy(y))); if (k) ctx.lineTo(m.sx(x), py); else ctx.moveTo(m.sx(x), py); });
        ctx.stroke();
      }
      ctx.setLineDash([]);
      legend.push({ ps, label: o.label || (o.param != null ? `${fam} = ${o.param}` : o.kind === 'fit' ? `${o.name || 'ajuste'}${it.fit ? ` (R² = ${comma ? it.fit.r2.toFixed(4).replace('.', ',') : it.fit.r2.toFixed(4)})` : ''}` : `${o.name || 'f'}(x)`), line: true });
      if (o.param != null && model.family?.labels !== false) {
        // the parameter written on the curve, near its right end, as in an abacus
        const last = segs.length ? segs[segs.length - 1] : null;
        const pt = last && [...last].reverse().find(([x, y]) => y >= v.ymin && y <= v.ymax && x <= v.xmax);
        if (pt) { ctx.fillStyle = ps.color; ctx.font = small; ctx.textAlign = 'right'; ctx.textBaseline = 'bottom'; ctx.fillText(String(o.param), m.sx(pt[0]) - 3, m.sy(pt[1]) - 3); }
      }
    } else if (o.kind === 'data' && it.points) {
      const ps = plotStyle(n++, st, o);
      const pts = it.points.filter(([x, y]) => (!v.xlog || x > 0) && (!v.ylog || y > 0));
      if (o.line !== false && pts.length > 1) {
        ctx.strokeStyle = ps.color; ctx.lineWidth = lw; ctx.setLineDash(ps.dash);
        ctx.beginPath(); pts.forEach(([x, y], k) => (k ? ctx.lineTo(m.sx(x), m.sy(y)) : ctx.moveTo(m.sx(x), m.sy(y)))); ctx.stroke();
        ctx.setLineDash([]);
      }
      if (o.marks !== false) for (const [x, y] of pts.length > 400 ? pts.filter((_, i) => i % Math.ceil(pts.length / 400) === 0) : pts) drawMark(ctx, m.sx(x), m.sy(y), ps.mark, 2.6, ps.color);
      legend.push({ ps, label: o.label || (o.param != null ? `${fam} = ${o.param}` : o.name || 'datos'), line: o.line !== false, mark: o.marks !== false });
      if (o.param != null && pts.length) {
        const pt = [...pts].reverse().find(([x, y]) => y >= v.ymin && y <= v.ymax && x <= v.xmax && x >= v.xmin);
        if (pt) { ctx.fillStyle = ps.color; ctx.font = small; ctx.textAlign = 'right'; ctx.textBaseline = 'bottom'; ctx.fillText(String(o.param), m.sx(pt[0]) - 3, m.sy(pt[1]) - 3); }
      }
    } else if (it.xy) {
      const ps = plotStyle(n++, st, o);
      const [t0, t1] = o.t || [0, 2 * Math.PI];
      ctx.strokeStyle = ps.color; ctx.lineWidth = lw; ctx.beginPath();
      for (let k = 0; k <= 600; k++) { const [x, y] = it.xy(t0 + ((t1 - t0) * k) / 600); if (!Number.isFinite(x) || !Number.isFinite(y)) continue; if (k) ctx.lineTo(m.sx(x), m.sy(y)); else ctx.moveTo(m.sx(x), m.sy(y)); }
      ctx.stroke();
      legend.push({ ps, label: o.label || o.name || 'curva', line: true });
    } else if ((o.kind === 'hline' || o.kind === 'vline') && it.value) {
      const val = it.value();
      ctx.strokeStyle = 'rgba(0,0,0,0.55)'; ctx.lineWidth = 1; ctx.setLineDash([5, 4]); ctx.beginPath();
      if (o.kind === 'hline') { ctx.moveTo(box.x0, m.sy(val)); ctx.lineTo(box.x1, m.sy(val)); } else { ctx.moveTo(m.sx(val), box.y0); ctx.lineTo(m.sx(val), box.y1); }
      ctx.stroke(); ctx.setLineDash([]);
    } else if (o.kind === 'reading') {
      ctx.strokeStyle = 'rgba(0,0,0,0.65)'; ctx.lineWidth = 1; ctx.setLineDash([4, 3]); ctx.beginPath();
      ctx.moveTo(m.sx(o.x), box.y0); ctx.lineTo(m.sx(o.x), m.sy(o.y)); ctx.lineTo(box.x0, m.sy(o.y)); ctx.stroke(); ctx.setLineDash([]);
      drawMark(ctx, m.sx(o.x), m.sy(o.y), 'o', 3.5, '#000');
      if (o.label) { ctx.fillStyle = '#000'; ctx.font = small; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom'; ctx.fillText(plain(o.label), m.sx(o.x) + 5, m.sy(o.y) - 4); }
    }
  }
  for (const it of ev.items) {
    const o = it.obj;
    if (o.visible === false || it.error || !it.at) continue;
    const [x, y] = it.at();
    if (o.kind === 'point') {
      drawMark(ctx, m.sx(x), m.sy(y), '*', 3.8, o.color || '#1F4E9C');
      if (o.name) { ctx.fillStyle = '#000'; ctx.font = font; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom'; ctx.fillText(o.name, m.sx(x) + 6, m.sy(y) - 4); }
    } else if (o.kind === 'text') {
      ctx.fillStyle = '#000'; ctx.font = small; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom'; ctx.fillText(plain(o.text), m.sx(x), m.sy(y));
    }
  }
  // what a query found: reading lines, points and values
  for (const h of extra.highlight || []) {
    const px = m.sx(h.x), py = m.sy(h.y);
    if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
    ctx.strokeStyle = h.color || '#E8590C'; ctx.lineWidth = 1; ctx.setLineDash([4, 3]);
    if (h.lines !== false) { ctx.beginPath(); ctx.moveTo(px, box.y0); ctx.lineTo(px, py); ctx.lineTo(box.x0, py); ctx.stroke(); }
    ctx.setLineDash([]);
    ctx.beginPath(); ctx.arc(px, py, 4.5, 0, 2 * Math.PI); ctx.fillStyle = '#fff'; ctx.fill(); ctx.lineWidth = 2; ctx.stroke();
    if (h.label) {
      ctx.font = small; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
      const tw = ctx.measureText(h.label).width;
      const lx = Math.min(px + 7, box.x1 - tw - 4);
      ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.fillRect(lx - 2, py - 20, tw + 4, 15);
      ctx.fillStyle = h.color || '#E8590C'; ctx.fillText(h.label, lx, py - 6);
    }
  }
  ctx.restore();

  // legend (style position)
  if (legend.length && model.legend !== false && legend.some((l) => l.label)) {
    ctx.font = small;
    const lh = 16, wmax = Math.max(...legend.map((l) => ctx.measureText(l.label).width)) + 34;
    const H = legend.length * lh + 6;
    const pos = st.legend || 'north east';
    const lx = /west/.test(pos) ? box.x0 + 8 : box.x1 - wmax - 8;
    const ly = /south/.test(pos) ? box.y0 - H - 8 : box.y1 + 8;
    ctx.fillStyle = 'rgba(255,255,255,0.92)'; ctx.fillRect(lx, ly, wmax, H);
    ctx.strokeStyle = 'rgba(0,0,0,0.25)'; ctx.lineWidth = 1; ctx.strokeRect(lx + 0.5, ly + 0.5, wmax, H);
    legend.forEach((l, k) => {
      const y = ly + 4 + k * lh + lh / 2;
      ctx.strokeStyle = l.ps.color; ctx.lineWidth = lw; ctx.setLineDash(l.ps.dash);
      if (l.line) { ctx.beginPath(); ctx.moveTo(lx + 6, y); ctx.lineTo(lx + 26, y); ctx.stroke(); }
      ctx.setLineDash([]);
      if (l.mark) drawMark(ctx, lx + 16, y, l.ps.mark, 2.6, l.ps.color);
      ctx.fillStyle = '#000'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(l.label, lx + 30, y);
    });
  }

  // the hover crosshair and its coordinates
  if (extra.hover) {
    const [hx, hy] = extra.hover;
    if (hx >= box.x0 && hx <= box.x1 && hy >= box.y1 && hy <= box.y0) {
      ctx.strokeStyle = 'rgba(0,0,0,0.25)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(hx + 0.5, box.y1); ctx.lineTo(hx + 0.5, box.y0); ctx.moveTo(box.x0, hy + 0.5); ctx.lineTo(box.x1, hy + 0.5); ctx.stroke();
    }
  }
  ctx.restore();
  return m;
}

/** The image, placed by its calibration: one affine piece per tile (one for
 *  plain axes, a mesh for a perspective). */
function drawWarped(ctx, bmp, cal, m, tiles) {
  const W = bmp.width, H = bmp.height;
  const at = (px, py) => { const [x, y] = cal.toData([px, py]); return [m.sx(x), m.sy(y)]; };
  for (let i = 0; i < tiles; i++) for (let j = 0; j < tiles; j++) {
    const x0 = (W * i) / tiles, x1 = (W * (i + 1)) / tiles, y0 = (H * j) / tiles, y1 = (H * (j + 1)) / tiles;
    const p00 = at(x0, y0), p10 = at(x1, y0), p01 = at(x0, y1);
    if (![...p00, ...p10, ...p01].every(Number.isFinite)) continue;
    const a = (p10[0] - p00[0]) / (x1 - x0), b = (p10[1] - p00[1]) / (x1 - x0);
    const c = (p01[0] - p00[0]) / (y1 - y0), d = (p01[1] - p00[1]) / (y1 - y0);
    ctx.save();
    const base = ctx.getTransform();
    ctx.setTransform(base.multiply(new DOMMatrix([a, b, c, d, p00[0] - a * x0 - c * y0, p00[1] - b * x0 - d * y0])));
    // a hair of overlap: no seams between the tiles
    ctx.drawImage(bmp, x0, y0, x1 - x0, y1 - y0, x0 - 0.3, y0 - 0.3, x1 - x0 + 0.6, y1 - y0 + 0.6);
    ctx.restore();
  }
}

/** The object nearest to a screen point (px, py), within `tol` pixels:
 *  { it, x, y, d } on a curve or series, or null. */
export function nearestCurve(ev, v, px, py, tol = 12) {
  const m = mapper(v);
  let best = null;
  for (const it of ev.items) {
    const o = it.obj;
    if (o.visible === false || it.error || !it.f || !['function', 'fit', 'derivative', 'tangent', 'data'].includes(o.kind)) continue;
    // search along x around the pointer
    for (let dx = -tol; dx <= tol; dx += 1) {
      const x = m.ix(px + dx);
      const y = it.f(x);
      if (!Number.isFinite(y)) continue;
      const d = Math.hypot(m.sx(x) - px, m.sy(y) - py);
      if (d <= tol && (!best || d < best.d)) best = { it, x, y, d };
    }
  }
  return best;
}
