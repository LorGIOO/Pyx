// The state and the geometry of the drawing instruments (rulers.jsx draws
// them): kept apart from the component so that annotate.js can ask «does
// this stroke follow an edge?» without loading any JSX.

import { createSignal } from 'solid-js';
import { getScale } from '../solid/stores/previewStore.js';

/* ---------------- state ---------------- */
// [{ id, kind: 'ruler'|'setsquare'|'protractor', x, y, a }] — x, y: the pivot in
// the overlay (CSS px); a: the angle in degrees, counter-clockwise.
export const [instruments, setInstruments] = createSignal([]);
const saved = (k, d) => { try { return localStorage.getItem(k) || d; } catch (_) { return d; } };
export const [rulerUnit, setRulerUnitSig] = createSignal(saved('pyx-ruler-unit', 'cm'));
export const [angleUnit, setAngleUnitSig] = createSignal(saved('pyx-ruler-angle', 'deg'));
export function setRulerUnit(u) { setRulerUnitSig(u); try { localStorage.setItem('pyx-ruler-unit', u); } catch (_) { /* */ } }
export function setAngleUnit(u) { setAngleUnitSig(u); try { localStorage.setItem('pyx-ruler-angle', u); } catch (_) { /* */ } }

let overlayEl = null;
/** The overlay element (set by the component). */
export function setOverlayEl(el) { overlayEl = el; }
export const getOverlayEl = () => overlayEl;
let nextId = 1;

/** Show or hide one kind of instrument (one of each at a time). */
export function toggleInstrument(kind) {
  const list = instruments();
  if (list.some((i) => i.kind === kind)) { setInstruments(list.filter((i) => i.kind !== kind)); return; }
  const r = overlayEl ? overlayEl.getBoundingClientRect() : { width: 800, height: 600 };
  const pos = {
    ruler: { x: r.width * 0.08, y: r.height * 0.1 },
    setsquare: { x: r.width * 0.5, y: r.height * 0.32 },
    protractor: { x: r.width * 0.62, y: r.height * 0.74 },
  }[kind];
  setInstruments([...list, { id: nextId++, kind, ...pos, a: 0 }]);
}
export const hasInstrument = (kind) => instruments().some((i) => i.kind === kind);

/* ---------------- units ---------------- */
// CSS px per PDF point is the viewer's scale; 72 pt = 1 in = 25.4 mm.
const pxPerMm = () => getScale() * (72 / 25.4);
// `steps`: the graduations a unit can have, finest first; `major` is the
// finest one that is ever numbered. `dec`: decimals of a measured length.
export const UNITS = {
  mm: { mm: 1, label: 'mm', major: 10, dec: 1, steps: [1, 2, 5, 10, 20, 50, 100, 200, 500] },
  cm: { mm: 10, label: 'cm', major: 1, dec: 2, steps: [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50] },
  in: { mm: 25.4, label: 'in', major: 1, dec: 2, steps: [1 / 16, 1 / 8, 1 / 4, 1 / 2, 1, 2, 4, 10, 20] },
  pt: { mm: 25.4 / 72, label: 'pt', major: 72, dec: 1, steps: [6, 12, 36, 72, 144, 360, 720, 1440] },
  px: { mm: null, label: 'px', major: 100, dec: 0, steps: [10, 20, 50, 100, 200, 500] },
};
/** CSS px in one unit of the ruler. */
export function pxPerUnit(u) {
  const U = UNITS[u] || UNITS.cm;
  return U.mm == null ? 1 : U.mm * pxPerMm();
}
export function formatAngle(deg, unit = angleUnit()) {
  const d = ((deg % 360) + 360) % 360;
  if (unit === 'rad') return `${(d * Math.PI / 180).toFixed(3)} rad`;
  if (unit === 'gon') return `${(d * 400 / 360).toFixed(1)} gon`;
  return `${d.toFixed(1)}°`;
}

const divides = (small, big) => Math.abs(big / small - Math.round(big / small)) < 1e-6;
/** What a scale `len` px long shows at this zoom: { num, tick }, the step that
 *  is numbered and the finest line, both in units. Numbers never touch each
 *  other, and every number sits on a line. */
export function graduation(len, unit = rulerUnit()) {
  const U = UNITS[unit] || UNITS.cm, k = pxPerUnit(unit);
  const room = String(Math.round(len / k)).length * 6 + 8; // the widest number, and air
  const last = U.steps[U.steps.length - 1];
  const num = U.steps.find((s) => s >= U.major && s * k >= room) || last;
  return { num, tick: U.steps.find((s) => s * k >= 4 && divides(s, num)) || num };
}
/** The lines of that scale: [{ x, h, label }], from 0 along +x. */
export function ticksAlong(len, unit = rulerUnit()) {
  const { num, tick } = graduation(len, unit), k = pxPerUnit(unit);
  return Array.from({ length: Math.floor(len / (tick * k) + 1e-6) + 1 }, (_, i) => {
    const v = i * tick;
    const major = divides(num, v);
    return { x: v * k, h: major ? 14 : divides(num / 2, v) ? 10 : 6, label: major ? +v.toFixed(3) : null };
  });
}
export const formatLength = (px, unit = rulerUnit()) => `${(px / pxPerUnit(unit)).toFixed((UNITS[unit] || UNITS.cm).dec)} ${unit}`;
/** Length and angle of the straight stroke (dx, dy), in screen px. */
export const lineText = (dx, dy) => `${formatLength(Math.hypot(dx, dy))} · ${formatAngle(Math.atan2(-dy, dx) * 180 / Math.PI)}`;

/* ---------------- geometry (local coordinates, y down) ---------------- */
export const RULER_H = 64;
export function sizeOf(kind) {
  const mm = pxPerMm();
  if (kind === 'ruler') return { L: Math.max(160, 160 * mm) };        // 16 cm
  if (kind === 'setsquare') return { R: Math.max(110, 80 * mm) };     // 8 cm per side of the 0
  return { R: Math.max(90, 55 * mm) };                                  // 5.5 cm radius
}
/** The straight edges (and the rim) of an instrument, local coordinates.
 *  `zero`: how far along the edge its scale starts (none: a plain edge). */
function localEdges(ins) {
  const s = sizeOf(ins.kind);
  if (ins.kind === 'ruler') return [{ seg: [[-12, 0], [s.L + 12, 0]], zero: 12, len: s.L }, { seg: [[-12, RULER_H], [s.L + 12, RULER_H]], zero: 12, len: s.L }];
  if (ins.kind === 'setsquare') return [{ seg: [[-s.R, 0], [s.R, 0]], zero: s.R, len: s.R }, { seg: [[-s.R, 0], [0, s.R]] }, { seg: [[s.R, 0], [0, s.R]] }];
  return [{ circle: s.R }, { seg: [[0, 0], [s.R, 0]], zero: 0, len: s.R }];
}

/** Local point → overlay point. */
function toOverlay(ins, [lx, ly]) {
  const r = -ins.a * Math.PI / 180;
  return [ins.x + lx * Math.cos(r) - ly * Math.sin(r), ins.y + lx * Math.sin(r) + ly * Math.cos(r)];
}

/* ---------------- strokes along an edge ---------------- */
const SNAP_PX = 18;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
/** The edge a stroke starting at (clientX, clientY) should follow, or null. */
export function rulerSnapStart(clientX, clientY) {
  if (!overlayEl || !instruments().length) return null;
  const box = overlayEl.getBoundingClientRect();
  const o = [box.left, box.top];
  const p = sub([clientX, clientY], o);
  let best = null;
  for (const ins of instruments()) {
    for (const e of localEdges(ins)) {
      if (e.seg) {
        const a = toOverlay(ins, e.seg[0]), ab = sub(toOverlay(ins, e.seg[1]), a);
        const L = Math.hypot(...ab), u = [ab[0] / L, ab[1] / L], n = [-u[1], u[0]];
        const t = dot(sub(p, a), u), d = Math.abs(dot(sub(p, a), n));
        if (t > -0.02 * L && t < 1.02 * L && d <= SNAP_PX && (!best || d < best.d)) best = { d, o, p, a, u, n, zero: e.zero, len: e.len };
      } else {
        const c = [ins.x, ins.y], v = sub(p, c);
        const d = Math.abs(Math.hypot(...v) - e.circle);
        if (d <= SNAP_PX && (!best || d < best.d)) best = { d, o, p, c, r: e.circle, turn: ins.a, last: Math.atan2(v[1], v[0]), sweep: 0 };
      }
    }
  }
  return best;
}

// Across the edge rather than along it: clearly more out than sideways.
const isAcross = (out, along) => Math.abs(out) > 8 && Math.abs(out) > 1.2 * Math.abs(along);

/** The mark nearest to where the stroke started: { t, text }, `t` along a
 *  straight edge (px) or around the rim (screen radians). */
function markAt(edge) {
  if (edge.c) {
    const v = sub(edge.p, edge.c);
    const deg = Math.round(-Math.atan2(v[1], v[0]) * 180 / Math.PI - edge.turn);
    return { t: -(deg + edge.turn) * Math.PI / 180, text: formatAngle(deg) };
  }
  const t = dot(sub(edge.p, edge.a), edge.u);
  if (edge.zero == null) return { t, text: '' };
  const step = graduation(edge.len).tick * pxPerUnit(rulerUnit());
  const at = Math.round((t - edge.zero) / step) * step;
  return { t: edge.zero + at, text: formatLength(Math.abs(at)) };
}
/** What the scale reads next to the pointer ('' when it is not on one). */
export function rulerReading(clientX, clientY) {
  const edge = rulerSnapStart(clientX, clientY);
  return edge ? markAt(edge).text : '';
}

/** The stroke that began on `edge`, with the pointer now at (clientX,
 *  clientY): { pts, text }, its points (client px) and what it measures.
 *  Along the edge it follows it; pulled away from it, it is a cross mark,
 *  square to the edge and on the nearest line of its scale. `exact` (Shift):
 *  it starts and ends on lines of the scale. */
export function rulerStroke(edge, clientX, clientY, exact) {
  const { o, p: p0 } = edge;
  const p = sub([clientX, clientY], o);
  const client = (pts) => pts.map((q) => [q[0] + o[0], q[1] + o[1]]);
  if (edge.c) {
    const { c, r } = edge;
    const on = (ang, rad) => [c[0] + rad * Math.cos(ang), c[1] + rad * Math.sin(ang)];
    const v = sub(p, c), v0 = sub(p0, c);
    const ang = Math.atan2(v[1], v[0]), from = Math.atan2(v0[1], v0[0]);
    // Counted turn by turn, so an arc can go past 180°.
    const step = ang - edge.last;
    edge.sweep = Math.max(-2 * Math.PI, Math.min(2 * Math.PI, edge.sweep + step - 2 * Math.PI * Math.round(step / (2 * Math.PI))));
    edge.last = ang;
    if (isAcross(Math.hypot(...v) - Math.hypot(...v0), edge.sweep * r)) {
      const { t, text } = markAt(edge);
      return { pts: client([on(t, r), on(t, Math.hypot(...v))]), text };
    }
    const deg = Math.PI / 180;
    const a0 = exact ? markAt(edge).t : from;
    const sweep = exact ? Math.round(edge.sweep / deg) * deg : edge.sweep;
    const n = Math.max(1, Math.ceil(Math.abs(sweep) / (3 * deg)));
    return {
      pts: client(Array.from({ length: n + 1 }, (_, i) => on(a0 + sweep * (i / n), r))),
      // A whole turn reads 360°, not 0°.
      text: `${formatAngle(Math.min(359.999, Math.abs(sweep) / deg))} · ${formatLength(Math.abs(sweep) * r)}`,
    };
  }
  const { a, u, n } = edge;
  const at = (t, h = 0) => [a[0] + u[0] * t + n[0] * h, a[1] + u[1] * t + n[1] * h];
  const moved = sub(p, p0);
  const along = dot(moved, u);
  if (isAcross(dot(moved, n), along)) {
    const { t, text } = markAt(edge);
    const h = dot(sub(p, a), n);
    return { pts: client([at(t), at(t, h)]), text: text || formatLength(Math.abs(h)) };
  }
  let t0 = dot(sub(p0, a), u), len = along;
  if (exact) {
    const step = graduation(edge.len || 1).tick * pxPerUnit(rulerUnit());
    t0 = markAt(edge).t;
    len = Math.round(along / step) * step;
  }
  return { pts: client([at(t0), at(t0 + len)]), text: lineText(u[0] * len, u[1] * len) };
}
