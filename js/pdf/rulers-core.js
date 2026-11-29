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
export const pxPerMm = () => getScale() * (72 / 25.4);
export const UNITS = {
  mm: { mm: 1, label: 'mm', major: 10, minor: 1, mid: 5, every: 10 },
  cm: { mm: 10, label: 'cm', major: 1, minor: 0.1, mid: 0.5, every: 1 },
  in: { mm: 25.4, label: 'in', major: 1, minor: 1 / 16, mid: 0.5, every: 1 },
  pt: { mm: 25.4 / 72, label: 'pt', major: 72, minor: 6, mid: 36, every: 72 },
  px: { mm: null, label: 'px', major: 100, minor: 10, mid: 50, every: 100 },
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

/* ---------------- geometry (local coordinates, y down) ---------------- */
export const RULER_H = 64;
export function sizeOf(kind) {
  const mm = pxPerMm();
  if (kind === 'ruler') return { L: Math.max(160, 160 * mm) };        // 16 cm
  if (kind === 'setsquare') return { R: Math.max(110, 80 * mm) };     // 8 cm per side of the 0
  return { R: Math.max(90, 55 * mm) };                                  // 5.5 cm radius
}
/** The straight edges (and the rim) of an instrument, local coordinates. */
export function localEdges(ins) {
  const s = sizeOf(ins.kind);
  if (ins.kind === 'ruler') return [{ seg: [[-12, 0], [s.L + 12, 0]] }, { seg: [[-12, RULER_H], [s.L + 12, RULER_H]] }];
  if (ins.kind === 'setsquare') return [{ seg: [[-s.R, 0], [s.R, 0]] }, { seg: [[-s.R, 0], [0, s.R]] }, { seg: [[s.R, 0], [0, s.R]] }];
  return [{ circle: s.R }, { seg: [[0, 0], [s.R, 0]] }];
}

/** Local point → overlay point. */
export function toOverlay(ins, [lx, ly]) {
  const r = -ins.a * Math.PI / 180;
  return [ins.x + lx * Math.cos(r) - ly * Math.sin(r), ins.y + lx * Math.sin(r) + ly * Math.cos(r)];
}

/* ---------------- strokes along an edge ---------------- */
const SNAP_PX = 18;
function project(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy || 1;
  const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2;
  return { t, q: [a[0] + t * dx, a[1] + t * dy] };
}
/** The edge a stroke starting at (clientX, clientY) should follow, or null. */
export function rulerSnapStart(clientX, clientY) {
  if (!overlayEl || !instruments().length) return null;
  const o = overlayEl.getBoundingClientRect();
  const p = [clientX - o.left, clientY - o.top];
  let best = null;
  for (const ins of instruments()) {
    for (const e of localEdges(ins)) {
      if (e.seg) {
        const a = toOverlay(ins, e.seg[0]), b = toOverlay(ins, e.seg[1]);
        const { t, q } = project(p, a, b);
        const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
        if (t > -0.02 && t < 1.02 && d <= SNAP_PX && (!best || d < best.d)) best = { d, a, b, o: [o.left, o.top] };
      } else {
        const c = [ins.x, ins.y];
        const d = Math.abs(Math.hypot(p[0] - c[0], p[1] - c[1]) - e.circle);
        if (d <= SNAP_PX && (!best || d < best.d)) best = { d, c, r: e.circle, o: [o.left, o.top] };
      }
    }
  }
  return best;
}
/** A point of the stroke, moved onto the edge chosen at its start. */
export function rulerSnap(edge, clientX, clientY) {
  const p = [clientX - edge.o[0], clientY - edge.o[1]];
  let q;
  if (edge.a) q = project(p, edge.a, edge.b).q;
  else {
    const ang = Math.atan2(p[1] - edge.c[1], p[0] - edge.c[0]);
    q = [edge.c[0] + edge.r * Math.cos(ang), edge.c[1] + edge.r * Math.sin(ang)];
  }
  return [q[0] + edge.o[0], q[1] + edge.o[1]];
}

