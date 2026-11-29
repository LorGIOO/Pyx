// Drawing instruments over the PDF, like Xournal++'s: a straight RULER, a
// SET SQUARE (escuadra, with its protractor) and a round PROTRACTOR
// (transportador). They measure in the paper's real units at any zoom —
// 1 cm on the ruler is 1 cm of the printed page — in mm, cm, inches, points
// or pixels, and give their angle in degrees, radians or gon.
//
//   · drag one to move it; drag the round handle (or the wheel over it) to
//     turn it — the wheel: 1° a notch, Shift 15°, Alt 0.1°; turning by the
//     handle sticks to multiples of 15° unless Alt is held;
//   · a click on the angle bubble puts it back at 0; right click closes it;
//   · with the pen, the marker, the line or the arrow, a stroke that starts
//     next to an edge follows that edge — straight lines along the ruler, at
//     any angle — and one that starts on the protractor's rim draws an arc.

import { createSignal, For, Show, onCleanup } from 'solid-js';
import { getScale } from '../solid/stores/previewStore.js';
import { t as tr } from '../core/i18n.js';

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
export const UNITS = {
  mm: { mm: 1, label: 'mm', major: 10, minor: 1, mid: 5, every: 10 },
  cm: { mm: 10, label: 'cm', major: 1, minor: 0.1, mid: 0.5, every: 1 },
  in: { mm: 25.4, label: 'in', major: 1, minor: 1 / 16, mid: 0.5, every: 1 },
  pt: { mm: 25.4 / 72, label: 'pt', major: 72, minor: 6, mid: 36, every: 72 },
  px: { mm: null, label: 'px', major: 100, minor: 10, mid: 50, every: 100 },
};
/** CSS px in one unit of the ruler. */
function pxPerUnit(u) {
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
const RULER_H = 64;
function sizeOf(kind) {
  const mm = pxPerMm();
  if (kind === 'ruler') return { L: Math.max(160, 160 * mm) };        // 16 cm
  if (kind === 'setsquare') return { R: Math.max(110, 80 * mm) };     // 8 cm per side of the 0
  return { R: Math.max(90, 55 * mm) };                                  // 5.5 cm radius
}
/** The straight edges (and the rim) of an instrument, local coordinates. */
function localEdges(ins) {
  const s = sizeOf(ins.kind);
  if (ins.kind === 'ruler') return [{ seg: [[-12, 0], [s.L + 12, 0]] }, { seg: [[-12, RULER_H], [s.L + 12, RULER_H]] }];
  if (ins.kind === 'setsquare') return [{ seg: [[-s.R, 0], [s.R, 0]] }, { seg: [[-s.R, 0], [0, s.R]] }, { seg: [[s.R, 0], [0, s.R]] }];
  return [{ circle: s.R }, { seg: [[0, 0], [s.R, 0]] }];
}

/** Local point → overlay point. */
function toOverlay(ins, [lx, ly]) {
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

/* ---------------- drawing ---------------- */
function ticksAlong(len, unit, from = 0, dir = 1) {
  // ticks along +x from `from`, for `len` px, of unit `unit`; y down from 0
  const U = UNITS[unit] || UNITS.cm;
  const ppu = pxPerUnit(unit);
  let step = U.minor;
  while (step * ppu < 4) step *= U.px ? 2 : 2; // never denser than 4 px
  const out = [];
  const n = Math.floor(len / (step * ppu));
  for (let k = 0; k <= n; k++) {
    const v = k * step;
    const x = from + dir * v * ppu;
    const isMajor = Math.abs(v / U.major - Math.round(v / U.major)) < 1e-6;
    const isMid = !isMajor && Math.abs(v / U.mid - Math.round(v / U.mid)) < 1e-6;
    out.push({ x, h: isMajor ? 14 : isMid ? 10 : 6, label: isMajor ? +(v).toFixed(3) : null });
  }
  return out;
}

function Ruler(p) {
  const s = () => sizeOf('ruler');
  return (
    <g>
      <rect x={-12} y={0} width={s().L + 24} height={RULER_H} rx="3" class="ri-body" />
      <For each={ticksAlong(s().L, rulerUnit())}>
        {(tk) => (
          <>
            <line x1={tk.x} y1={0} x2={tk.x} y2={tk.h} class="ri-tick" />
            <line x1={tk.x} y1={RULER_H} x2={tk.x} y2={RULER_H - tk.h} class="ri-tick" />
            <Show when={tk.label != null}><text x={tk.x} y={26} class="ri-num">{tk.label}</text></Show>
          </>
        )}
      </For>
      <text x={s().L / 2} y={RULER_H - 18} class="ri-unit">{UNITS[rulerUnit()].label}</text>
      {p.children}
    </g>
  );
}

function SetSquare(p) {
  const s = () => sizeOf('setsquare');
  const arcR = () => s().R * 0.55;
  const degTicks = () => Array.from({ length: 181 }, (_, d) => d);
  return (
    <g>
      <path d={`M${-s().R} 0 L${s().R} 0 L0 ${s().R} Z`} class="ri-body" />
      {/* the ruler on the long side, from the middle outwards */}
      <For each={ticksAlong(s().R - 8, rulerUnit(), 0, 1)}>
        {(tk) => <><line x1={tk.x} y1={0} x2={tk.x} y2={tk.h} class="ri-tick" /><Show when={tk.label != null}><text x={tk.x} y={24} class="ri-num">{tk.label}</text></Show></>}
      </For>
      <For each={ticksAlong(s().R - 8, rulerUnit(), 0, -1).slice(1)}>
        {(tk) => <><line x1={tk.x} y1={0} x2={tk.x} y2={tk.h} class="ri-tick" /><Show when={tk.label != null}><text x={tk.x} y={24} class="ri-num">{tk.label}</text></Show></>}
      </For>
      {/* the protractor inside */}
      <For each={degTicks()}>
        {(d) => {
          const r = arcR();
          const a = d * Math.PI / 180;
          const len = d % 10 === 0 ? 10 : d % 5 === 0 ? 7 : 4;
          return (
            <>
              <line x1={-r * Math.cos(a)} y1={r * Math.sin(a)} x2={-(r - len) * Math.cos(a)} y2={(r - len) * Math.sin(a)} class="ri-tick ri-deg" />
              <Show when={d % 30 === 0 && d > 0 && d < 180}>
                <text x={-(r + 12) * Math.cos(a)} y={(r + 12) * Math.sin(a) + 4} class="ri-num ri-deg">{180 - d}</text>
                <text x={-(r - 20) * Math.cos(a)} y={(r - 20) * Math.sin(a) + 4} class="ri-num ri-deg ri-small">{d}</text>
              </Show>
            </>
          );
        }}
      </For>
      <line x1={0} y1={0} x2={0} y2={18} class="ri-tick ri-mid" />
      {p.children}
    </g>
  );
}

function Protractor(p) {
  const s = () => sizeOf('protractor');
  return (
    <g>
      <circle cx={0} cy={0} r={s().R} class="ri-body" />
      <For each={Array.from({ length: 360 }, (_, d) => d)}>
        {(d) => {
          const r = s().R;
          const a = d * Math.PI / 180;
          const len = d % 10 === 0 ? 12 : d % 5 === 0 ? 8 : 4;
          return (
            <>
              <line x1={r * Math.cos(a)} y1={-r * Math.sin(a)} x2={(r - len) * Math.cos(a)} y2={-(r - len) * Math.sin(a)} class="ri-tick ri-deg" />
              <Show when={d % 30 === 0}>
                <text x={(r * 0.42) * Math.cos(a)} y={-(r * 0.42) * Math.sin(a) + 4} class="ri-num ri-deg">{d}</text>
              </Show>
            </>
          );
        }}
      </For>
      <For each={ticksAlong(s().R, rulerUnit())}>
        {(tk) => <><line x1={tk.x} y1={0} x2={tk.x} y2={-tk.h} class="ri-tick" /><Show when={tk.label != null}><text x={tk.x} y={14} class="ri-num">{tk.label}</text></Show></>}
      </For>
      <line x1={0} y1={0} x2={s().R} y2={0} class="ri-tick ri-radius" />
      {p.children}
    </g>
  );
}

/** Where the turning handle and the angle bubble go, local coordinates. */
function handlesOf(kind) {
  const s = sizeOf(kind);
  if (kind === 'ruler') return { rot: [s.L + 4, RULER_H / 2], bubble: [s.L * 0.75, RULER_H / 2 + 6] };
  if (kind === 'setsquare') return { rot: [0, s.R - 18], bubble: [0, s.R * 0.72] };
  return { rot: [s.R + 16, 0], bubble: [0, -s.R * 0.68] };
}

/** The overlay with the instruments (in the viewer, above the pages). */
export function Rulers() {
  let drag = null;
  const update = (id, patch) => setInstruments(instruments().map((i) => (i.id === id ? { ...i, ...patch } : i)));
  const local = (e) => {
    const r = overlayEl.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  const down = (ins, mode) => (e) => {
    if (e.button === 2) return;
    e.preventDefault(); e.stopPropagation();
    const [x, y] = local(e);
    drag = { id: ins.id, mode, x0: x, y0: y, ix: ins.x, iy: ins.y, a0: ins.a, ang0: Math.atan2(-(y - ins.y), x - ins.x) * 180 / Math.PI };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch (_) { /* */ }
  };
  const move = (e) => {
    if (!drag) return;
    const [x, y] = local(e);
    if (drag.mode === 'move') update(drag.id, { x: drag.ix + x - drag.x0, y: drag.iy + y - drag.y0 });
    else {
      const ins = instruments().find((i) => i.id === drag.id);
      if (!ins) return;
      const ang = Math.atan2(-(y - ins.y), x - ins.x) * 180 / Math.PI;
      let a = drag.a0 + (ang - drag.ang0);
      // sticks to 0°, 15°, 30°… within 1.5°, unless Alt
      if (!e.altKey) { const n = Math.round(a / 15) * 15; if (Math.abs(a - n) < 1.5) a = n; }
      update(drag.id, { a: ((a % 360) + 360) % 360 });
    }
  };
  const up = () => { drag = null; };
  const wheel = (ins) => (e) => {
    e.preventDefault(); e.stopPropagation();
    const step = e.altKey ? 0.1 : e.shiftKey ? 15 : 1;
    const a = ins.a + (e.deltaY < 0 ? step : -step);
    update(ins.id, { a: Math.round((((a % 360) + 360) % 360) * 10) / 10 });
  };
  onCleanup(() => { overlayEl = null; });
  return (
    <svg class="pdf-rulers" ref={(el) => { overlayEl = el; }} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      {/* keyed by id: moving one replaces its object, and re-creating its
          element mid-drag would drop the pointer */}
      <For each={instruments().map((i) => i.id)}>
        {(id) => {
          const first = instruments().find((i) => i.id === id);
          const ins = { id, kind: first.kind };
          const h = () => handlesOf(ins.kind);
          const cur = () => instruments().find((i) => i.id === id) || first;
          const Body = { ruler: Ruler, setsquare: SetSquare, protractor: Protractor }[ins.kind];
          return (
            <g class="ri" transform={`translate(${cur().x} ${cur().y}) rotate(${-cur().a})`}
              onPointerDown={(e) => down(cur(), 'move')(e)} onWheel={(e) => wheel(cur())(e)}
              onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setInstruments(instruments().filter((i) => i.id !== ins.id)); }}>
              <Body>
                <circle cx={h().rot[0]} cy={h().rot[1]} r="9" class="ri-rot" onPointerDown={(e) => down(cur(), 'rotate')(e)}>
                  <title>{tr('Arrastra para girar (Alt: sin imán a 15°). La rueda gira 1° (Mayús 15°, Alt 0,1°)', 'Drag to turn (Alt: no 15° snapping). The wheel turns 1° (Shift 15°, Alt 0.1°)')}</title>
                </circle>
                <g class="ri-bubble" transform={`translate(${h().bubble[0]} ${h().bubble[1]}) rotate(${cur().a})`}
                  onPointerDown={(e) => { e.stopPropagation(); update(ins.id, { a: 0 }); }}>
                  <title>{tr('Ángulo. Un clic lo pone a 0', 'Angle. A click sets it to 0')}</title>
                  <rect x="-34" y="-11" width="68" height="22" rx="11" />
                  <text x="0" y="4">{formatAngle(cur().a)}</text>
                </g>
              </Body>
            </g>
          );
        }}
      </For>
    </svg>
  );
}
