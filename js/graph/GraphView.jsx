// The workspace of a graph — what the PDF viewer becomes while a .tikz graph
// is the active tab. Four jobs on one canvas (graph-model.js, graph-math.js,
// graph-trace.js, graph-render.js do the work):
//
//   Crear      the input bar (f(x) = 2x^2 − 3, m = 2, A = (1, 2), datos =
//              Excel(…)), sliders that move the curves live, the objects and
//              the axes; zoom with the wheel, drag to move, drag a point;
//   Consultar  click a curve for its coordinates; «x =» gives y on every
//              curve, «y =» the x where each one reaches it, a parameter
//              between the curves of an abacus, a whole table at once —
//              always with its ± when the curve was traced; roots, extrema,
//              intersections; a reading drawn into the PDF;
//   Calcar     an old graph from an image: calibrate the axes, click a curve
//              (its colour, its centre line), give it its parameter;
//   Comparar   the original under the new one: opacity, grey, a curtain or
//              side by side, and the deviation curve by curve.
//
// Every change rewrites the .tikz in the editor (graph-doc.js), so the
// pgfplots on the left is always what the canvas shows.

import { createSignal, createEffect, onMount, onCleanup, For, Show, batch } from 'solid-js';
import { t as tr } from '../core/i18n.js';
import { state } from '../core/state.js';
import { newModel, parseInput, evaluate, newId, describeSource } from './graph-model.js';
import { render, mapper, nearestCurve, MARGIN } from './graph-render.js';
import { roots, extrema, inflections, intersections, familyValue, seriesInverse, withUncertainty } from './graph-math.js';
import {
  axisCalibration, gridCalibration, calibrationOf, calibrationResidual, colorMask, removeGrid, traceCurve, toDataPoints,
  distanceTransform, deviation, traceUncertainty, pixelAt, curveColors,
} from './graph-trace.js';
import { activeGraphDoc, readDoc, writeDoc, imageOf, ownWrite } from './graph-doc.js';
import { graphStyle, loadStyles, saveStyles, resolveStyle } from './graph-styles.js';
import { onDocChanged } from '../editor/setup.js';

const clone = (o) => JSON.parse(JSON.stringify(o));
const fmt = (v, comma = true) => (Number.isFinite(v) ? (comma ? String(+v.toPrecision(6)).replace('.', ',') : String(+v.toPrecision(6))) : '—');

export default function GraphView() {
  const [model, setModel] = createSignal(newModel());
  const [image, setImage] = createSignal(null);     // base64 of the original
  const [bitmap, setBitmap] = createSignal(null);   // its ImageBitmap
  const [style, setStyle] = createSignal(null);
  const [tab, setTab] = createSignal('crear');      // crear | consultar | calcar | estilo
  const [hover, setHover] = createSignal(null);     // [px, py]
  const [hl, setHl] = createSignal([]);             // query highlights
  const [msg, setMsg] = createSignal('');
  const [inputErr, setInputErr] = createSignal('');
  const [step, setStep] = createSignal(null);       // calibration / tracing step
  const [overlay, setOverlay] = createSignal({ alpha: 0.55, gray: false, invert: false, mode: 'layers', curtain: 0.5, show: true });
  const [fiel, setFiel] = createSignal(null);       // faithful preview (data URL)
  const [busy, setBusy] = createSignal('');
  let canvas, wrap;
  let docId = null;
  const undo = [], redo = [];

  const doc = () => activeGraphDoc();

  /* ---- the model, from and to the document ---- */
  const load = async () => {
    const d = doc();
    if (!d) return;
    docId = d.id;
    const { model: m, image: img } = readDoc(d);
    batch(() => { setModel(m); setImage(img); });
    setBitmap(img ? await imageOf(d.id, img) : null);
    setStyle(await graphStyle(m.style || 'base'));
  };
  let writeTimer = 0;
  const scheduleWrite = () => {
    clearTimeout(writeTimer);
    writeTimer = setTimeout(() => { const d = doc(); if (d) writeDoc(d, model(), image()); }, 220);
  };
  const update = (fn, { history = true } = {}) => {
    const draft = clone(model());
    fn(draft);
    if (history) { undo.push(JSON.stringify(model())); if (undo.length > 200) undo.shift(); redo.length = 0; }
    setModel(draft);
    scheduleWrite();
  };
  const doUndo = () => { if (!undo.length) return; redo.push(JSON.stringify(model())); setModel(JSON.parse(undo.pop())); scheduleWrite(); };
  const doRedo = () => { if (!redo.length) return; undo.push(JSON.stringify(model())); setModel(JSON.parse(redo.pop())); scheduleWrite(); };

  createEffect(() => { const d = doc(); if (d && d.id !== docId) load(); });
  onMount(() => {
    load();
    let lastOwn = ownWrite();
    const off = onDocChanged((id) => {
      const d = doc();
      if (!d || id !== d.id) return;
      // our own write: nothing to read back
      if (ownWrite() !== lastOwn) { lastOwn = ownWrite(); return; }
      clearTimeout(readTimer);
      readTimer = setTimeout(() => {
        const { model: m, image: img } = readDoc(d);
        if (JSON.stringify(m) !== JSON.stringify(model())) setModel(m);
        if (img !== image()) { setImage(img); imageOf(d.id, img).then(setBitmap); }
      }, 300);
    });
    let readTimer = 0;
    onCleanup(() => { off(); clearTimeout(readTimer); clearTimeout(writeTimer); });
  });

  /* ---- drawing ---- */
  const evaluated = () => { try { return evaluate(model()); } catch (e) { return { env: {}, fns: {}, items: [] }; } };
  const cal = () => { try { return calibrationOf(model().trace && model().trace.calib); } catch (_) { return null; } };
  const rawImage = () => !!bitmap() && !cal(); // calibrating: the image alone
  const viewOf = () => {
    const a = model().axes;
    const r = wrap ? wrap.getBoundingClientRect() : { width: 600, height: 400 };
    return { xmin: +a.xmin, xmax: +a.xmax, ymin: +a.ymin, ymax: +a.ymax, xlog: a.xmode === 'log', ylog: a.ymode === 'log', w: Math.max(200, r.width), h: Math.max(160, r.height) };
  };
  // the raw image fitted in the canvas (before the axes are calibrated)
  const rawFit = () => {
    const b = bitmap(), v = viewOf();
    if (!b) return null;
    const k = Math.min((v.w - 20) / b.width, (v.h - 20) / b.height);
    return { k, ox: (v.w - b.width * k) / 2, oy: (v.h - b.height * k) / 2 };
  };
  let raf = 0;
  const draw = () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      if (!canvas || !wrap) return;
      const v = viewOf();
      const dpr = window.devicePixelRatio || 1;
      if (canvas.width !== Math.round(v.w * dpr) || canvas.height !== Math.round(v.h * dpr)) {
        canvas.width = Math.round(v.w * dpr); canvas.height = Math.round(v.h * dpr);
        canvas.style.width = `${v.w}px`; canvas.style.height = `${v.h}px`;
      }
      const ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (rawImage()) { drawRaw(ctx, v); return; }
      const ov = overlay();
      const st = style() || undefined;
      const extra = { highlight: hl(), hover: hover() };
      if (bitmap() && cal() && ov.show) extra.image = { bitmap: bitmap(), cal: cal(), alpha: ov.alpha, gray: ov.gray, invert: ov.invert };
      if (ov.mode === 'curtain' && extra.image) extra.curtain = MARGIN.l + (v.w - MARGIN.l - MARGIN.r) * ov.curtain;
      if (ov.mode === 'side' && extra.image) {
        // the original on the left, the new one on the right, same axes
        const half = { ...v, w: v.w / 2 };
        ctx.save(); render(ctx, model(), { items: [] }, half, st, { image: { ...extra.image, alpha: 1 } }); ctx.restore();
        ctx.save(); ctx.translate(v.w / 2, 0); render(ctx, model(), evaluated(), half, st, { highlight: hl() }); ctx.restore();
        return;
      }
      render(ctx, model(), evaluated(), v, st, extra);
    });
  };
  const drawRaw = (ctx, v) => {
    const f = rawFit();
    ctx.fillStyle = '#f3f3f3'; ctx.fillRect(0, 0, v.w, v.h);
    ctx.drawImage(bitmap(), f.ox, f.oy, bitmap().width * f.k, bitmap().height * f.k);
    const c = (model().trace && model().trace.calib) || {};
    const mark = (p, label, color) => {
      if (!p) return;
      const x = f.ox + p.px * f.k, y = f.oy + p.py * f.k;
      ctx.strokeStyle = color; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(x - 9, y); ctx.lineTo(x + 9, y); ctx.moveTo(x, y - 9); ctx.lineTo(x, y + 9); ctx.stroke();
      ctx.fillStyle = color; ctx.font = 'bold 12px sans-serif'; ctx.fillText(label, x + 6, y - 6);
    };
    mark(c.X1, `X1 = ${c.X1 ? c.X1.v : ''}`, '#C0392B'); mark(c.X2, `X2 = ${c.X2 ? c.X2.v : ''}`, '#C0392B');
    mark(c.Y1, `Y1 = ${c.Y1 ? c.Y1.v : ''}`, '#1F4E9C'); mark(c.Y2, `Y2 = ${c.Y2 ? c.Y2.v : ''}`, '#1F4E9C');
    (c.grid || []).forEach((p, i) => mark(p, `(${p.x}, ${p.y})`, '#2E7D32'));
    if (crop()) { const [a, b] = crop(); ctx.strokeStyle = '#E8590C'; ctx.setLineDash([5, 4]); ctx.strokeRect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])); ctx.setLineDash([]); }
  };
  createEffect(() => { model(); bitmap(); hl(); hover(); overlay(); style(); draw(); });
  onMount(() => {
    const ro = new ResizeObserver(() => draw());
    ro.observe(wrap);
    onCleanup(() => ro.disconnect());
  });

  /* ---- mouse: zoom, pan, drag points, query, calibrate, trace ---- */
  const local = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const imgPx = (p) => {
    if (rawImage()) { const f = rawFit(); return [(p[0] - f.ox) / f.k, (p[1] - f.oy) / f.k]; }
    const m = mapper(viewOf());
    return cal().toPixel([m.ix(p[0]), m.iy(p[1])]);
  };
  const onWheel = (e) => {
    if (rawImage()) return;
    e.preventDefault();
    const [px, py] = local(e);
    const v = viewOf(), m = mapper(v);
    const k = Math.exp(e.deltaY * 0.0015);
    const zx = !e.shiftKey || e.ctrlKey, zy = !e.ctrlKey || e.shiftKey; // Ctrl: only x, Shift: only y
    const cx = m.ix(px), cy = m.iy(py);
    const scale = (a, b, c, log, on) => {
      if (!on) return [a, b];
      if (log) { const la = Math.log10(a), lb = Math.log10(b), lc = Math.log10(c); return [10 ** (lc + (la - lc) * k), 10 ** (lc + (lb - lc) * k)]; }
      return [c + (a - c) * k, c + (b - c) * k];
    };
    update((d) => {
      [d.axes.xmin, d.axes.xmax] = scale(v.xmin, v.xmax, cx, v.xlog, zx).map((n) => +n.toPrecision(8));
      [d.axes.ymin, d.axes.ymax] = scale(v.ymin, v.ymax, cy, v.ylog, zy).map((n) => +n.toPrecision(8));
    }, { history: false });
  };
  let drag = null;
  const onDown = (e) => {
    if (e.button !== 0 && e.button !== 1) return;
    const p = local(e);
    canvas.setPointerCapture(e.pointerId);
    if (rawImage()) { drag = step() === 'crop' ? { kind: 'crop', a: p } : { kind: 'pan', p, moved: false, raw: true }; return; }
    const v = viewOf(), m = mapper(v);
    // a free point (literal coordinates) is dragged; otherwise the view pans
    const ev = evaluated();
    const pt = ev.items.find((it) => it.obj.kind === 'point' && it.at && /^-?[\d.]+$/.test(String(it.obj.x)) && /^-?[\d.]+$/.test(String(it.obj.y)) && (() => { const [x, y] = it.at(); return Math.hypot(m.sx(x) - p[0], m.sy(y) - p[1]) < 8; })());
    if (pt && e.button === 0 && tab() === 'crear') { undo.push(JSON.stringify(model())); drag = { kind: 'point', id: pt.obj.id }; return; }
    drag = { kind: 'pan', p, v, moved: false, button: e.button };
  };
  const onMove = (e) => {
    const p = local(e);
    setHover(p);
    if (!drag) return;
    if (drag.kind === 'crop') { setCrop([drag.a, p]); draw(); return; }
    if (drag.raw) { if (Math.hypot(p[0] - drag.p[0], p[1] - drag.p[1]) > 3) drag.moved = true; return; }
    const v = viewOf(), m = mapper(v);
    if (drag.kind === 'point') {
      const x = +m.ix(p[0]).toPrecision(5), y = +m.iy(p[1]).toPrecision(5);
      update((d) => { const o = d.objects.find((q) => q.id === drag.id); if (o) { o.x = String(x); o.y = String(y); } }, { history: false });
      return;
    }
    const dx = p[0] - drag.p[0], dy = p[1] - drag.p[1];
    if (Math.hypot(dx, dy) > 3) drag.moved = true;
    if (!drag.moved) return;
    const m0 = mapper(drag.v);
    const shift = (a, b, d, log) => (log ? [a * 10 ** d, b * 10 ** d] : [a + d, b + d]);
    const ddx = drag.v.xlog ? Math.log10(m0.ix(drag.p[0])) - Math.log10(m0.ix(p[0])) : m0.ix(drag.p[0]) - m0.ix(p[0]);
    const ddy = drag.v.ylog ? Math.log10(m0.iy(drag.p[1])) - Math.log10(m0.iy(p[1])) : m0.iy(drag.p[1]) - m0.iy(p[1]);
    update((d) => {
      [d.axes.xmin, d.axes.xmax] = shift(drag.v.xmin, drag.v.xmax, ddx, drag.v.xlog).map((n) => +n.toPrecision(8));
      [d.axes.ymin, d.axes.ymax] = shift(drag.v.ymin, drag.v.ymax, ddy, drag.v.ylog).map((n) => +n.toPrecision(8));
    }, { history: false });
  };
  const onUp = (e) => {
    const p = local(e);
    const d = drag;
    drag = null;
    if (!d) return;
    if (d.kind === 'crop') { doCrop(); return; }
    if (d.kind === 'point') { scheduleWrite(); return; }
    if (d.kind === 'pan' && !d.moved) onClick(p, e);
    else scheduleWrite();
  };
  const onClick = (p, e) => {
    if (step()) return calibClick(p, e);
    if (tab() === 'consultar' || tab() === 'crear') {
      const v = viewOf(), m = mapper(v);
      const hit = nearestCurve(evaluated(), v, p[0], p[1]);
      if (hit) {
        const u = sigmaOf(hit.it, hit.x, hit.y);
        setHl([{ x: hit.x, y: hit.y, label: `${hit.it.obj.name || ''}(${fmt(hit.x)}) = ${u ? withUncertainty(hit.y, u, true) : fmt(hit.y)}` }]);
      } else setHl([{ x: m.ix(p[0]), y: m.iy(p[1]), label: `(${fmt(m.ix(p[0]))}; ${fmt(m.iy(p[1]))})`, lines: false, color: '#555' }]);
    }
  };

  /* ---- the input bar ---- */
  const [input, setInput] = createSignal('');
  const submit = () => {
    try {
      const r = parseInput(input(), model());
      update((d) => { if (r.kind === 'var') d.vars[r.name] = r.value; else d.objects.push(r.object); });
      setInput(''); setInputErr('');
      if (r.refresh) refreshData(r.object.id);
    } catch (e) { setInputErr(String(e.message || e)); }
  };

  /* ---- data from Excel or Python ---- */
  const refreshData = async (id) => {
    const o = model().objects.find((q) => q.id === id);
    if (!o || !o.source) return;
    setBusy(tr('Leyendo datos…', 'Reading data…'));
    try {
      let pts = [];
      if (o.source.type === 'excel') {
        const { sheetValues } = await import('../core/platform.js');
        const cm = await import('../compile/compiler.js');
        const { joinPath } = await import('../core/paths.js');
        const base = (await cm.activeRootDir()) || '';
        const book = /^([a-zA-Z]:[\\/]|\/)/.test(o.source.book) ? o.source.book : joinPath(base, o.source.book);
        const [v] = await sheetValues(book, o.source.sheet || null, [o.source.range]);
        if (!v || !v.ok) throw new Error((v && v.error) || 'No se pudo leer');
        const g = v.grid;
        pts = g[0] && g[0].length >= 2 ? g.map((r) => [+r[0], +r[1]]) : g.length === 2 ? g[0].map((x, i) => [+x, +g[1][i]]) : [];
      } else if (o.source.type === 'python') {
        const cr = await import('../editor/cell-runner.js');
        const code = `import json as _j\n_v = (${o.source.expr})\ntry:\n    import numpy as _np\n    _v = _np.asarray(_v, dtype=float).tolist()\nexcept Exception:\n    _v = [list(map(float, r)) for r in _v]\nif len(_v) == 2 and len(_v[0]) != 2: _v = list(zip(_v[0], _v[1]))\nprint(_j.dumps(_v))`;
        const res = await cr.withKernelLock(() => cr.runCellCode(code, {}));
        if (!res.ok) throw new Error(res.stderr || 'Error de Python');
        pts = JSON.parse(String(res.stdout).trim().split('\n').pop());
      }
      update((d) => { const q = d.objects.find((x) => x.id === id); if (q) q.points = pts.filter((p) => Number.isFinite(+p[0]) && Number.isFinite(+p[1])); });
      setMsg(tr(`${pts.length} puntos leídos.`, `${pts.length} points read.`));
    } catch (e) { setMsg(String(e.message || e)); } finally { setBusy(''); }
  };

  /* ---- view ---- */
  const fitView = () => {
    const ev = evaluated();
    let xs = [], ys = [];
    for (const it of ev.items) {
      if (it.points) { xs.push(...it.points.map((p) => p[0])); ys.push(...it.points.map((p) => p[1])); }
      if (it.at) { const [x, y] = it.at(); xs.push(x); ys.push(y); }
    }
    if (bitmap() && cal()) { const b = bitmap(); for (const c of [[0, 0], [b.width, 0], [0, b.height], [b.width, b.height]]) { const [x, y] = cal().toData(c); xs.push(x); ys.push(y); } }
    const a = model().axes;
    if (!xs.length) { xs = [+a.xmin, +a.xmax]; }
    const xmin = Math.min(...xs), xmax = Math.max(...xs);
    if (!ys.length) {
      for (const it of ev.items) if (it.f) for (let k = 0; k <= 100; k++) { const y = it.f(xmin + ((xmax - xmin) * k) / 100); if (Number.isFinite(y)) ys.push(y); }
    }
    if (!ys.length) ys = [+a.ymin, +a.ymax];
    const ymin = Math.min(...ys), ymax = Math.max(...ys);
    const pad = (lo, hi, log) => (log ? [lo / 1.1, hi * 1.1] : [lo - (hi - lo || 1) * 0.06, hi + (hi - lo || 1) * 0.06]);
    update((d) => {
      [d.axes.xmin, d.axes.xmax] = pad(xmin, xmax, a.xmode === 'log').map((n) => +n.toPrecision(6));
      [d.axes.ymin, d.axes.ymax] = pad(ymin, ymax, a.ymode === 'log').map((n) => +n.toPrecision(6));
    });
  };

  /* ---- uncertainty of a value read on a curve ---- */
  const sigmaOf = (it, x, y) => {
    const o = it.obj;
    if (o.sigma && o.source && o.source.type === 'trace') {
      // the traced curve's own: σ in y plus the slope times σ in x
      const h = (it.f(x * 1.001 + 1e-9) - it.f(x)) / (x * 0.001 + 1e-9);
      return Math.hypot(o.sigma.y || 0, Number.isFinite(h) ? h * (o.sigma.x || 0) : 0);
    }
    return 0;
  };

  /* ---- queries ---- */
  const [qx, setQx] = createSignal('');
  const [qy, setQy] = createSignal('');
  const [qp, setQp] = createSignal('');
  const [results, setResults] = createSignal([]);
  const [batchIn, setBatchIn] = createSignal('');
  const [batchOut, setBatchOut] = createSignal([]);
  const curves = () => evaluated().items.filter((it) => it.f && !it.error && it.obj.visible !== false && ['function', 'data', 'fit', 'derivative', 'tangent'].includes(it.obj.kind));
  const family = () => curves().filter((it) => it.obj.param != null && Number.isFinite(+it.obj.param)).map((it) => ({ p: +it.obj.param, f: it.f, it }));
  const num = (s) => Number(String(s).trim().replace(',', '.'));
  const queryX = () => {
    const x = num(qx());
    if (!Number.isFinite(x)) return;
    const a = model().axes;
    const out = [], marks = [];
    if (qp() !== '' && family().length) {
      const p = num(qp());
      const fam = family();
      const r = familyValue(fam, x, p, { logy: a.ymode === 'log', logp: !!model().family?.log });
      if (r.y == null) out.push({ name: `${model().family?.name || 'p'} = ${p}`, text: r.why });
      else {
        const s = Math.max(...fam.map((c) => sigmaOf(c.it, x, c.f(x))).filter(Number.isFinite), 0);
        const u = Math.hypot(s, r.spread || 0);
        out.push({ name: `${model().family?.name || 'p'} = ${p}${r.extrapolated ? ' (extrapolado)' : ''}`, text: u ? withUncertainty(r.y, u, true) : fmt(r.y), x, y: r.y });
        marks.push({ x, y: r.y, label: `${model().family?.name || 'p'}=${p}: ${u ? withUncertainty(r.y, u, true) : fmt(r.y)}` });
      }
    } else {
      for (const it of curves()) {
        const y = it.f(x);
        const u = sigmaOf(it, x, y);
        out.push({ name: it.obj.name || it.obj.kind, text: Number.isFinite(y) ? (u ? withUncertainty(y, u, true) : fmt(y)) : tr('fuera de su dominio', 'outside its domain'), x, y });
        if (Number.isFinite(y)) marks.push({ x, y, label: `${it.obj.name || ''}: ${u ? withUncertainty(y, u, true) : fmt(y)}` });
      }
    }
    setResults(out); setHl(marks);
  };
  const queryY = () => {
    const y0 = num(qy());
    if (!Number.isFinite(y0)) return;
    const a = model().axes;
    const out = [], marks = [];
    for (const it of curves()) {
      const xs = it.points ? seriesInverse(it.points, y0, { logx: a.xmode === 'log', logy: a.ymode === 'log' })
        : roots((x) => it.f(x) - y0, it.obj.domain ? it.obj.domain[0] : +a.xmin, it.obj.domain ? it.obj.domain[1] : +a.xmax);
      out.push({ name: it.obj.name || it.obj.kind, text: xs.length ? xs.map((x) => `x = ${fmt(x)}`).join('; ') : tr('no lo alcanza en la vista', 'does not reach it in view') });
      for (const x of xs) marks.push({ x, y: y0, label: `${it.obj.name || ''}: x = ${fmt(x)}` });
    }
    setResults(out); setHl(marks);
  };
  const runBatch = () => {
    const rows = batchIn().split(/\r?\n/).map((l) => l.split(/[\t;]/).map(num)).filter((r) => Number.isFinite(r[0]));
    const a = model().axes;
    const out = rows.map(([x, p]) => {
      if (Number.isFinite(p) && family().length) {
        const r = familyValue(family(), x, p, { logy: a.ymode === 'log', logp: !!model().family?.log });
        return [x, p, r.y == null ? NaN : r.y, r.spread || 0];
      }
      const it = curves()[0];
      return [x, NaN, it ? it.f(x) : NaN, 0];
    });
    setBatchOut(out);
  };
  const copyBatch = () => {
    const txt = batchOut().map((r) => r.filter((v, i) => i !== 1 || Number.isFinite(v)).map((v) => String(+(+v).toPrecision(8)).replace('.', ',')).join('\t')).join('\n');
    try { navigator.clipboard.writeText(txt); setMsg(tr('Copiado: pégalo en Excel.', 'Copied: paste it in Excel.')); } catch (_) { /* no clipboard */ }
  };
  const addReadings = () => update((d) => { for (const h of hl()) if (h.lines !== false) d.objects.push({ id: newId(), kind: 'reading', x: h.x, y: h.y, label: h.label.split(': ').pop() }); });
  const analyze = (what, id, other) => {
    const ev = evaluated();
    const it = ev.items.find((q) => q.obj.id === id);
    if (!it || !it.f) return;
    const a = model().axes;
    const lo = it.obj.domain ? Math.max(+a.xmin, it.obj.domain[0]) : +a.xmin, hi = it.obj.domain ? Math.min(+a.xmax, it.obj.domain[1]) : +a.xmax;
    let pts = [];
    if (what === 'roots') pts = roots(it.f, lo, hi).map((x) => ({ x, y: 0, label: `raíz x = ${fmt(x)}` }));
    if (what === 'extrema') pts = extrema(it.f, lo, hi).map((e) => ({ x: e.x, y: e.y, label: `${e.kind === 'max' ? 'máximo' : 'mínimo'} (${fmt(e.x)}; ${fmt(e.y)})` }));
    if (what === 'inflections') pts = inflections(it.f, lo, hi).map((e) => ({ x: e.x, y: e.y, label: `inflexión (${fmt(e.x)}; ${fmt(e.y)})` }));
    if (what === 'intersect') {
      const g = ev.items.find((q) => q.obj.id === other);
      if (g && g.f) pts = intersections(it.f, g.f, lo, hi).map((e) => ({ x: e.x, y: e.y, label: `(${fmt(e.x)}; ${fmt(e.y)})` }));
    }
    setHl(pts);
    setResults(pts.length ? pts.map((p) => ({ name: '', text: p.label })) : [{ name: '', text: tr('Ninguno en la vista.', 'None in view.') }]);
  };
  const keepPoints = () => update((d) => { let k = 1; for (const h of hl()) d.objects.push({ id: newId(), kind: 'point', name: `P${k++}`, x: String(+h.x.toPrecision(8)), y: String(+h.y.toPrecision(8)) }); });

  /* ---- tracing: image, calibration, curves ---- */
  const [crop, setCrop] = createSignal(null);
  let imgData = null; // ImageData of the original, made once
  const ensureImageData = () => {
    const b = bitmap();
    if (!b) return null;
    if (imgData && imgData.width === b.width && imgData.height === b.height) return imgData;
    const c = document.createElement('canvas'); c.width = b.width; c.height = b.height;
    const x = c.getContext('2d'); x.drawImage(b, 0, 0);
    imgData = x.getImageData(0, 0, b.width, b.height);
    return imgData;
  };
  createEffect(() => { bitmap(); imgData = null; masks.clear(); });
  const setImageFromBlob = async (blob) => {
    // big scans are reduced to 2400 px: enough for sub-pixel tracing, light in the file
    const bmp = await createImageBitmap(blob);
    const k = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const png = c.toDataURL('image/png'), jpg = c.toDataURL('image/jpeg', 0.9);
    const b64 = (png.length < jpg.length * 1.4 ? png : jpg).replace(/^data:image\/\w+;base64,/, '');
    setImage(b64);
    setBitmap(await imageOf(doc().id, b64));
    update((d) => { d.trace = { calib: { xlog: d.axes.xmode === 'log', ylog: d.axes.ymode === 'log' }, curves: [] }; });
    setStep('X1');
    setMsg(tr('Imagen cargada. Si quieres, recórtala; luego marca los ejes.', 'Image loaded. Crop it if you like; then mark the axes.'));
  };
  const pickImage = () => {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'image/*';
    inp.onchange = () => { if (inp.files && inp.files[0]) setImageFromBlob(inp.files[0]); };
    inp.click();
  };
  const fromPdf = async () => {
    const pv = await import('../pdf/preview.js');
    const n = Number(window.prompt(tr('¿Qué página del PDF abierto?', 'Which page of the open PDF?'), '1'));
    if (!n) return;
    const data = await pv.renderPageImage(n, 3);
    if (!data) { setMsg(tr('No hay ningún PDF abierto en el visor.', 'There is no PDF open in the viewer.')); return; }
    await setImageFromBlob(await (await fetch(`data:image/png;base64,${data}`)).blob());
    setStep('crop');
    setMsg(tr('Arrastra un rectángulo alrededor del gráfico para recortarlo.', 'Drag a rectangle around the graph to crop it.'));
  };
  onMount(() => {
    const onPaste = async (e) => {
      if (!doc() || tab() !== 'calcar') return;
      const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith('image/'));
      if (item) { e.preventDefault(); await setImageFromBlob(item.getAsFile()); }
    };
    window.addEventListener('paste', onPaste);
    onCleanup(() => window.removeEventListener('paste', onPaste));
  });
  const doCrop = async () => {
    const c = crop(); setCrop(null);
    if (!c) return;
    const f = rawFit();
    const [a, b] = c.map(([x, y]) => [(x - f.ox) / f.k, (y - f.oy) / f.k]);
    const x0 = Math.max(0, Math.min(a[0], b[0])), y0 = Math.max(0, Math.min(a[1], b[1]));
    const w = Math.min(bitmap().width - x0, Math.abs(b[0] - a[0])), h = Math.min(bitmap().height - y0, Math.abs(b[1] - a[1]));
    if (w < 20 || h < 20) return;
    const cv = document.createElement('canvas'); cv.width = Math.round(w); cv.height = Math.round(h);
    cv.getContext('2d').drawImage(bitmap(), x0, y0, w, h, 0, 0, w, h);
    const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
    await setImageFromBlob(blob);
  };
  const [pendingVal, setPendingVal] = createSignal(null); // a clicked point waiting for its value
  const [valText, setValText] = createSignal('');
  const calibClick = (p) => {
    const s = step();
    const [px, py] = imgPx(p);
    if (s === 'pick' || s === 'edit-add') return tracePick([px, py], p);
    if (['X1', 'X2', 'Y1', 'Y2', 'grid'].includes(s)) { setPendingVal({ s, px, py }); setValText(''); }
  };
  const confirmVal = () => {
    const pv = pendingVal();
    if (!pv) return;
    const parts = valText().split(/[;\s]+/).map(num).filter(Number.isFinite);
    if (pv.s === 'grid') {
      if (parts.length < 2) { setMsg(tr('Escribe «x; y» del cruce de rejilla.', 'Type «x; y» of the grid crossing.')); return; }
      update((d) => { d.trace.calib.grid = [...(d.trace.calib.grid || []), { px: pv.px, py: pv.py, x: parts[0], y: parts[1] }]; });
    } else {
      if (!parts.length) return;
      update((d) => { d.trace.calib[pv.s] = { px: pv.px, py: pv.py, v: parts[0] }; });
      const next = { X1: 'X2', X2: 'Y1', Y1: 'Y2', Y2: null }[pv.s];
      setStep(next);
      if (!next) finishCalibration();
    }
    setPendingVal(null);
  };
  const finishCalibration = () => {
    const c = model().trace.calib;
    try {
      const k = c.grid && c.grid.length >= 4 ? gridCalibration(c.grid, c) : axisCalibration(c);
      const res = calibrationResidual(k, c);
      update((d) => {
        d.trace.residual = +res.toFixed(3);
        d.axes.xmode = c.xlog ? 'log' : 'linear'; d.axes.ymode = c.ylog ? 'log' : 'linear';
        const b = bitmap();
        const cs = [[0, 0], [b.width, 0], [0, b.height], [b.width, b.height]].map((q) => k.toData(q));
        const xs = cs.map((q) => q[0]), ys = cs.map((q) => q[1]);
        d.axes.xmin = +Math.min(...xs).toPrecision(6); d.axes.xmax = +Math.max(...xs).toPrecision(6);
        d.axes.ymin = +Math.min(...ys).toPrecision(6); d.axes.ymax = +Math.max(...ys).toPrecision(6);
      });
      setStep(null);
      setMsg(tr(`Ejes calibrados (residuo ${res.toFixed(2)} px). Ahora «Nueva curva» y pincha sobre cada curva.`, `Axes calibrated (residual ${res.toFixed(2)} px). Now «New curve» and click on each curve.`));
    } catch (e) { setMsg(String(e.message || e)); }
  };
  const [tol, setTol] = createSignal(70);
  const [curveParam, setCurveParam] = createSignal('');
  const masks = new Map();
  const maskFor = (rgb) => {
    const key = `${rgb.join(',')}|${tol()}`;
    if (masks.has(key)) return masks.get(key);
    const im = ensureImageData();
    const mk = removeGrid(colorMask(im, rgb, tol()), im.width, im.height);
    masks.set(key, mk);
    return mk;
  };
  const tracePick = ([px, py]) => {
    const im = ensureImageData();
    if (!im || !cal()) return;
    try {
      // the colour of the ink under the click (the darkest of a small window: the stroke's centre)
      let best = null;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const c = pixelAt(im, Math.min(im.width - 1, Math.max(0, px + dx)), Math.min(im.height - 1, Math.max(0, py + dy)));
        const lum = c[0] + c[1] + c[2];
        if (!best || lum < best.lum) best = { c, lum };
      }
      const rgb = best.c;
      const mk = maskFor(rgb);
      const t0 = traceCurve(mk, im.width, im.height, px, py);
      const k = cal();
      const pts = toDataPoints(t0.points, k);
      const mid = pts[Math.floor(pts.length / 2)] || [0, 0];
      const sig = traceUncertainty(k, mid, { residualPx: model().trace.residual || 0.5 });
      const param = curveParam() === '' ? null : num(curveParam());
      // the stretches with no ink, in x: never filled, and left out of the check
      const gapsX = t0.gaps.map(([a, b]) => [k.toData([a, py])[0], k.toData([b, py])[0]].sort((u, v) => u - v).map((v) => +v.toPrecision(6)));
      const name = `curva${(model().objects.filter((o) => o.source && o.source.type === 'trace').length) + 1}`;
      update((d) => {
        const id = newId();
        d.objects.push({ id, kind: 'data', name, points: pts.map(([x, y]) => [+x.toPrecision(8), +y.toPrecision(8)]), source: { type: 'trace' }, line: true, marks: false, interp: 'monotone', param, sigma: { x: +sig.x.toPrecision(3), y: +sig.y.toPrecision(3) }, gaps: gapsX });
        d.trace.curves = [...(d.trace.curves || []), { id, rgb, tol: tol() }];
      });
      setMsg(tr(`${name}: ${pts.length} puntos${t0.gaps.length ? `, ${t0.gaps.length} hueco(s) sin tinta (no se inventan)` : ''}; incertidumbre ±${fmt(+sig.y.toPrecision(2))} en y.`, `${name}: ${pts.length} points${t0.gaps.length ? `, ${t0.gaps.length} gap(s) with no ink (not invented)` : ''}; uncertainty ±${fmt(+sig.y.toPrecision(2))} in y.`));
      setStep(null);
    } catch (e) { setMsg(String(e.message || e)); }
  };
  const [devs, setDevs] = createSignal([]);
  const [devTol, setDevTol] = createSignal('');
  const checkDeviation = () => {
    const im = ensureImageData(), k = cal();
    if (!im || !k) return;
    const ev = evaluated();
    const out = [];
    for (const c of model().trace?.curves || []) {
      const it = ev.items.find((q) => q.obj.id === c.id);
      if (!it || !it.points) continue;
      const dt = distanceTransform(maskFor(c.rgb), im.width, im.height);
      // the redrawn curve, densely: the interpolation the PDF will use
      const xs = it.points.map((p) => p[0]);
      const lo = Math.min(...xs), hi = Math.max(...xs);
      const gaps = Array.isArray(it.obj.gaps) ? it.obj.gaps : [];
      const dense = Array.from({ length: 400 }, (_, i) => { const x = lo + ((hi - lo) * i) / 399; return [x, it.f(x)]; })
        .filter((p) => Number.isFinite(p[1]) && !gaps.some(([a, b]) => p[0] > a && p[0] < b));
      const r = deviation(dense, k, dt, im.width, im.height);
      out.push({ name: it.obj.name, ...r });
    }
    setDevs(out);
  };

  /* ---- the faithful preview: pgfplots itself ---- */
  const faithful = async () => {
    const d = doc();
    if (!d) return;
    setBusy(tr('Compilando con pgfplots…', 'Compiling with pgfplots…'));
    try {
      const { getDocContent } = await import('../editor/setup.js');
      const { buildDirFor, compileLatex, writeTextFile, readBinaryFile } = await import('../core/platform.js');
      const { joinPath, dirOf } = await import('../core/paths.js');
      const { stylesPreamble } = await import('./graph-styles.js');
      const base = d.path ? dirOf(d.path) : null;
      const dir = await buildDirFor(d.path || joinPath(base || '', 'grafico.tikz'));
      const tex = joinPath(dir, 'pyx-grafico-vista.tex');
      await writeTextFile(tex, `\\documentclass[border=6pt]{standalone}\n\\usepackage{pgfplots}\n\\pgfplotsset{compat=1.18}\n${await stylesPreamble()}\n\\begin{document}\n${getDocContent(d.id)}\n\\end{document}\n`);
      const res = await compileLatex(tex, base || dir, 'pdflatex', 1, null, [], false, false, false);
      if (!res || !res.pdf_path) throw new Error(tr('pgfplots no generó el PDF: mira el código.', 'pgfplots made no PDF: check the code.'));
      const bytes = await readBinaryFile(res.pdf_path);
      const { renderPdfBytes } = await import('../pdf/preview.js');
      setFiel(await renderPdfBytes(new Uint8Array(bytes), 1, 2));
    } catch (e) { setMsg(String(e.message || e)); } finally { setBusy(''); }
  };
  const exportPng = () => {
    const a = document.createElement('a');
    a.href = canvas.toDataURL('image/png');
    a.download = `${(doc()?.fileName || 'grafico').replace(/\.tikz$/i, '')}.png`;
    a.click();
  };

  /* ---- style ---- */
  const [styles, setStyles] = createSignal([]);
  onMount(async () => setStyles(await loadStyles()));
  const editStyle = async (patch) => {
    const list = clone(styles());
    const i = list.findIndex((s) => s.name === (model().style || 'base'));
    if (i < 0) return;
    list[i] = { ...list[i], ...patch };
    setStyles(list);
    await saveStyles(list);
    setStyle(resolveStyle(list, model().style || 'base'));
    scheduleWrite();
  };

  /* ---- keys: undo, redo, Escape ---- */
  const onKey = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); doUndo(); }
    else if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) { e.preventDefault(); doRedo(); }
    else if (e.key === 'Escape') { setStep(null); setPendingVal(null); setHl([]); }
  };

  const obj = (o) => {
    const it = evaluated().items.find((q) => q.obj.id === o.id);
    if (o.kind === 'function') return `${o.name}(x) = ${o.expr}${o.domain ? `  [${o.domain.join(', ')}]` : ''}`;
    if (o.kind === 'data') return `${o.name}: ${(o.points || []).length} ${tr('puntos', 'points')}${o.source && o.source.type !== 'inline' ? ` · ${describeSource(o.source)}` : ''}`;
    if (o.kind === 'fit') return `${o.name} = ${tr('ajuste', 'fit')} ${o.model} (${o.of})${it && it.fit ? `: ${it.fit.expr}, R² = ${it.fit.r2.toFixed(4)}` : ''}`;
    if (o.kind === 'point') return `${o.name} = (${o.x}, ${o.y})`;
    if (o.kind === 'parametric') return `${o.name}(t) = (${o.exprX}, ${o.exprY})`;
    if (o.kind === 'polar') return `r = ${o.expr}`;
    if (o.kind === 'hline' || o.kind === 'vline') return `${o.kind === 'hline' ? 'y' : 'x'} = ${o.value}`;
    if (o.kind === 'derivative') return `${o.of}'(x)`;
    if (o.kind === 'tangent') return `${tr('tangente a', 'tangent to')} ${o.of} ${tr('en', 'at')} x = ${o.at}`;
    if (o.kind === 'area') return `∫ ${o.f}${o.g ? ` − ${o.g}` : ''} ${tr('de', 'from')} ${o.a} ${tr('a', 'to')} ${o.b}${it && it.area ? ` ≈ ${fmt(areaOf(it.area))}` : ''}`;
    if (o.kind === 'text') return `"${o.text}"`;
    if (o.kind === 'reading') return `${tr('lectura', 'reading')} (${fmt(o.x)}; ${fmt(o.y)})`;
    return o.kind;
  };
  const areaOf = ({ f, g, a, b }) => { let s = 0; const n = 400; for (let k = 0; k < n; k++) { const x = a + ((b - a) * (k + 0.5)) / n; s += (f(x) - g(x)) * ((b - a) / n); } return s; };
  const errOf = (o) => evaluated().items.find((q) => q.obj.id === o.id)?.error;
  const fnObjs = () => model().objects.filter((o) => ['function', 'fit', 'data', 'derivative'].includes(o.kind));

  return (
    <div class="graph-view" tabIndex={0} onKeyDown={onKey}>
      <div class="gv-toolbar">
        <For each={[['crear', tr('Crear', 'Create')], ['consultar', tr('Consultar', 'Query')], ['calcar', tr('Calcar', 'Trace')], ['estilo', tr('Estilo', 'Style')]]}>
          {([id, label]) => <button class={`gv-tab${tab() === id ? ' on' : ''}`} onClick={() => setTab(id)}>{label}</button>}
        </For>
        <span class="gv-sep" />
        <button class="gv-btn" title={tr('Ajustar la vista a todo lo dibujado', 'Fit the view to everything drawn')} onClick={fitView}>⤢</button>
        <button class="gv-btn" title={tr('Deshacer (Ctrl+Z)', 'Undo (Ctrl+Z)')} onClick={doUndo}>↶</button>
        <button class="gv-btn" title={tr('Rehacer (Ctrl+Y)', 'Redo (Ctrl+Y)')} onClick={doRedo}>↷</button>
        <span class="gv-sep" />
        <button class="gv-btn wide" title={tr('Compilar el gráfico con pgfplots y verlo tal como saldrá en el PDF', 'Compile the graph with pgfplots and see it as the PDF will print it')} onClick={faithful}>{tr('Vista fiel', 'Faithful view')}</button>
        <button class="gv-btn wide" title={tr('Guardar la vista como imagen PNG', 'Save the view as a PNG image')} onClick={exportPng}>PNG</button>
        <Show when={busy()}><span class="gv-busy">{busy()}</span></Show>
      </div>
      <div class="gv-main">
        <div class="gv-side">
          <Show when={tab() === 'crear'}>
            <div class="gv-input">
              <input type="text" spellcheck={false} value={input()} placeholder={tr('f(x) = 2x^2 − 3   ·   m = 2   ·   A = (1, 2)', 'f(x) = 2x^2 − 3   ·   m = 2   ·   A = (1, 2)')}
                onInput={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') submit(); }} />
              <Show when={inputErr()}><div class="gv-err">{inputErr()}</div></Show>
              <details class="gv-help"><summary>{tr('Qué puedo escribir', 'What can I type')}</summary>
                <div>f(x) = 2x^2 − 3 · y = m x + n · f(x) = sqrt(x) [0, 4] · m = 2 [0, 5] · A = (1, f(1)) · x = 3 · c(t) = (cos(t), sin(t)) · r = 1 + cos(θ) · datos = {'{'}(1,2), (2,3){'}'} · datos = Excel("libro.xlsx", "Hoja1!A2:B20") · datos = py("df[['x','y']].values") · Ajuste(datos, lineal | cuadrática | exponencial | logarítmica | potencial | spline) · Derivada(f) · Tangente(f, 2) · Integral(f, 0, 3) · Texto("Zona A", 1, 2)</div>
              </details>
            </div>
            <Show when={Object.keys(model().vars || {}).length}>
              <div class="gv-section">{tr('Deslizadores', 'Sliders')}</div>
              <For each={Object.entries(model().vars)}>
                {([name, v]) => (
                  <div class="gv-slider">
                    <span class="gv-var">{name}</span>
                    <input type="range" min={v.min} max={v.max} step={v.step || 0.01} value={v.value}
                      onInput={(e) => update((d) => { d.vars[name].value = +e.target.value; }, { history: false })}
                      onChange={() => { undo.push(JSON.stringify(model())); }} />
                    <input class="gv-num" type="text" value={v.value} onChange={(e) => update((d) => { d.vars[name].value = num(e.target.value); })} />
                    <button class="gv-x" title={tr('Quitar', 'Remove')} onClick={() => update((d) => { delete d.vars[name]; })}>✕</button>
                  </div>
                )}
              </For>
            </Show>
            <div class="gv-section">{tr('Objetos', 'Objects')}</div>
            <For each={model().objects} fallback={<div class="gv-hint">{tr('Escribe arriba una función, unos datos o un punto, o calca un gráfico antiguo en «Calcar».', 'Type a function, some data or a point above, or trace an old graph in «Trace».')}</div>}>
              {(o, i) => (
                <div class={`gv-obj${errOf(o) ? ' bad' : ''}`}>
                  <input type="checkbox" checked={o.visible !== false} title={tr('Mostrar', 'Show')} onChange={(e) => update((d) => { d.objects[i()].visible = e.target.checked; })} />
                  <span class="gv-obj-text" title={errOf(o) || ''}
                    onDblClick={() => { const v = window.prompt(tr('Expresión', 'Expression'), o.expr ?? o.value ?? ''); if (v != null) update((d) => { const q = d.objects[i()]; if ('expr' in q) q.expr = v; else if ('value' in q) q.value = v; }); }}>{obj(o)}</span>
                  <Show when={o.kind === 'function' || o.kind === 'data'}>
                    <input class="gv-param" type="text" placeholder={model().family?.name || 'p'} title={tr('Valor del parámetro de la familia (ábaco)', 'Value of the family parameter (abacus)')} value={o.param ?? ''}
                      onChange={(e) => update((d) => { d.objects[i()].param = e.target.value === '' ? null : num(e.target.value); })} />
                  </Show>
                  <Show when={o.source && (o.source.type === 'excel' || o.source.type === 'python')}>
                    <button class="gv-x" title={tr('Volver a leer los datos', 'Read the data again')} onClick={() => refreshData(o.id)}>⟳</button>
                  </Show>
                  <button class="gv-x" title={tr('Quitar', 'Remove')} onClick={() => update((d) => { d.objects.splice(i(), 1); })}>✕</button>
                </div>
              )}
            </For>
            <div class="gv-section">{tr('Ejes', 'Axes')}</div>
            <div class="gv-axes">
              <For each={[['xmin', 'x mín'], ['xmax', 'x máx'], ['ymin', 'y mín'], ['ymax', 'y máx']]}>
                {([k, label]) => <label>{label}<input type="text" value={model().axes[k]} onChange={(e) => update((d) => { d.axes[k] = num(e.target.value); })} /></label>}
              </For>
              <label>{tr('Título x', 'x label')}<input type="text" value={model().axes.xlabel || ''} onChange={(e) => update((d) => { d.axes.xlabel = e.target.value; })} /></label>
              <label>{tr('Título y', 'y label')}<input type="text" value={model().axes.ylabel || ''} onChange={(e) => update((d) => { d.axes.ylabel = e.target.value; })} /></label>
              <label class="gv-check"><input type="checkbox" checked={model().axes.xmode === 'log'} onChange={(e) => update((d) => { d.axes.xmode = e.target.checked ? 'log' : 'linear'; if (e.target.checked && d.axes.xmin <= 0) d.axes.xmin = 0.1; })} /> x log</label>
              <label class="gv-check"><input type="checkbox" checked={model().axes.ymode === 'log'} onChange={(e) => update((d) => { d.axes.ymode = e.target.checked ? 'log' : 'linear'; if (e.target.checked && d.axes.ymin <= 0) d.axes.ymin = 0.1; })} /> y log</label>
              <label>{tr('Parámetro', 'Parameter')}<input type="text" value={model().family?.name || 'p'} onChange={(e) => update((d) => { d.family = { ...(d.family || {}), name: e.target.value || 'p' }; })} /></label>
              <label class="gv-check"><input type="checkbox" checked={!!model().family?.log} onChange={(e) => update((d) => { d.family = { ...(d.family || {}), log: e.target.checked }; })} /> {tr('parámetro log', 'log parameter')}</label>
            </div>
          </Show>

          <Show when={tab() === 'consultar'}>
            <div class="gv-hint">{tr('Pincha una curva para leer sus coordenadas, o escribe un valor:', 'Click a curve to read its coordinates, or type a value:')}</div>
            <div class="gv-q"><span>x =</span><input type="text" value={qx()} onInput={(e) => setQx(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && queryX()} /><button onClick={queryX}>{tr('y en cada curva', 'y on each curve')}</button></div>
            <Show when={family().length}>
              <div class="gv-q"><span>{model().family?.name || 'p'} =</span><input type="text" value={qp()} placeholder={tr('entre curvas', 'between curves')} onInput={(e) => setQp(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && queryX()} /><span class="gv-hint">{tr(`(${family().length} curvas: ${family().map((c) => c.p).join(', ')})`, `(${family().length} curves: ${family().map((c) => c.p).join(', ')})`)}</span></div>
            </Show>
            <div class="gv-q"><span>y =</span><input type="text" value={qy()} onInput={(e) => setQy(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && queryY()} /><button onClick={queryY}>{tr('x donde lo alcanza', 'x where it reaches it')}</button></div>
            <div class="gv-results">
              <For each={results()}>{(r) => <div><b>{r.name}</b> {r.text}</div>}</For>
            </div>
            <Show when={hl().length}>
              <div class="gv-row"><button onClick={addReadings}>{tr('Dibujar la lectura en el PDF', 'Draw the reading in the PDF')}</button><button onClick={keepPoints}>{tr('Guardar como puntos', 'Keep as points')}</button><button onClick={() => setHl([])}>{tr('Borrar', 'Clear')}</button></div>
            </Show>
            <div class="gv-section">{tr('Análisis', 'Analysis')}</div>
            <AnalysisRow objs={fnObjs()} run={analyze} />
            <div class="gv-section">{tr('Por lotes (pega una columna de Excel)', 'In batch (paste an Excel column)')}</div>
            <textarea class="gv-batch" placeholder={tr('x  (o  x ⇥ parámetro)  por línea', 'x  (or  x ⇥ parameter)  per line')} value={batchIn()} onInput={(e) => setBatchIn(e.target.value)} />
            <div class="gv-row"><button onClick={runBatch}>{tr('Calcular', 'Compute')}</button><Show when={batchOut().length}><button onClick={copyBatch}>{tr('Copiar para Excel', 'Copy for Excel')}</button></Show></div>
            <Show when={batchOut().length}>
              <table class="gv-table"><tbody><For each={batchOut()}>{(r) => <tr><td>{fmt(r[0])}</td><Show when={Number.isFinite(r[1])}><td>{fmt(r[1])}</td></Show><td>{r[3] ? withUncertainty(r[2], r[3], true) : fmt(r[2])}</td></tr>}</For></tbody></table>
            </Show>
            <div class="gv-hint">{tr('Desde Python: from pyx import grafico; g = grafico("este.tikz"); g.y(3.2, p=125)', 'From Python: from pyx import grafico; g = grafico("this.tikz"); g.y(3.2, p=125)')}</div>
          </Show>

          <Show when={tab() === 'calcar'}>
            <div class="gv-hint">{tr('Rehaz un gráfico antiguo (escaneo, foto, captura): carga la imagen, marca dos valores en cada eje y pincha cada curva. Los datos salen de la imagen; lo que no se ve no se inventa.', 'Redo an old graph (scan, photo, capture): load the image, mark two values on each axis and click each curve. The data come from the image; what cannot be seen is not invented.')}</div>
            <div class="gv-row">
              <button onClick={pickImage}>{tr('Imagen…', 'Image…')}</button>
              <button onClick={fromPdf}>{tr('Página del PDF', 'PDF page')}</button>
              <span class="gv-hint">{tr('o pega con Ctrl+V', 'or paste with Ctrl+V')}</span>
            </div>
            <Show when={bitmap()}>
              <div class="gv-section">{tr('1 · Ejes', '1 · Axes')}</div>
              <div class="gv-row">
                <button onClick={() => setStep('crop')}>{tr('Recortar', 'Crop')}</button>
                <button class={step() && step()[0] === 'X' ? 'on' : ''} onClick={() => setStep('X1')}>X1 · X2</button>
                <button class={step() && step()[0] === 'Y' ? 'on' : ''} onClick={() => setStep('Y1')}>Y1 · Y2</button>
                <button class={step() === 'grid' ? 'on' : ''} title={tr('Para una foto torcida o en perspectiva: 4 o más cruces de rejilla con su x e y', 'For a skewed photo or one in perspective: 4 or more grid crossings with their x and y')} onClick={() => setStep('grid')}>{tr('Rejilla', 'Grid')}</button>
              </div>
              <div class="gv-row">
                <label class="gv-check"><input type="checkbox" checked={!!model().trace?.calib?.xlog} onChange={(e) => update((d) => { d.trace.calib.xlog = e.target.checked; })} /> x log</label>
                <label class="gv-check"><input type="checkbox" checked={!!model().trace?.calib?.ylog} onChange={(e) => update((d) => { d.trace.calib.ylog = e.target.checked; })} /> y log</label>
                <Show when={(model().trace?.calib?.grid || []).length >= 4}><button onClick={finishCalibration}>{tr('Aplicar rejilla', 'Apply grid')}</button></Show>
                <Show when={cal()}><span class="gv-ok">✓ {tr('calibrado', 'calibrated')}{model().trace?.residual != null ? ` · ${model().trace.residual} px` : ''}</span></Show>
              </div>
              <Show when={step() && ['X1', 'X2', 'Y1', 'Y2', 'grid'].includes(step()) && !pendingVal()}>
                <div class="gv-step">{({ X1: tr('Pincha un valor conocido del eje x (una marca).', 'Click a known value of the x axis (a tick).'), X2: tr('Ahora otro valor del eje x, lejos del primero.', 'Now another value of the x axis, far from the first.'), Y1: tr('Un valor conocido del eje y.', 'A known value of the y axis.'), Y2: tr('Otro valor del eje y, lejos del primero.', 'Another value of the y axis, far from the first.'), grid: tr('Pincha cruces de la rejilla y escribe su «x; y».', 'Click grid crossings and type their «x; y».') })[step()]}</div>
              </Show>
              <Show when={pendingVal()}>
                <div class="gv-q"><span>{pendingVal().s === 'grid' ? 'x; y =' : `${pendingVal().s} =`}</span><input type="text" autofocus value={valText()} onInput={(e) => setValText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && confirmVal()} /><button onClick={confirmVal}>OK</button></div>
              </Show>
              <Show when={cal()}>
                <div class="gv-section">{tr('2 · Curvas', '2 · Curves')}</div>
                <div class="gv-row">
                  <button class={step() === 'pick' ? 'on' : ''} onClick={() => setStep('pick')}>{tr('Nueva curva', 'New curve')}</button>
                  <span>{model().family?.name || 'p'} =</span><input class="gv-param" type="text" value={curveParam()} placeholder={tr('opcional', 'optional')} onInput={(e) => setCurveParam(e.target.value)} />
                </div>
                <div class="gv-slider"><span class="gv-var">{tr('tolerancia de color', 'colour tolerance')}</span><input type="range" min="15" max="160" value={tol()} onInput={(e) => setTol(+e.target.value)} /><span>{tol()}</span></div>
                <Show when={step() === 'pick'}><div class="gv-step">{tr('Pincha justo sobre la curva: se sigue sola en los dos sentidos.', 'Click right on the curve: it follows itself both ways.')}</div></Show>
                <div class="gv-colors">
                  <For each={ensureImageData() ? curveColors(ensureImageData()) : []}>{(c) => <span class="gv-swatch" style={{ background: `rgb(${c.join(',')})` }} title={tr('Colores de curva en la imagen', 'Curve colours in the image')} />}</For>
                </div>
                <div class="gv-section">{tr('3 · Comparar con el original', '3 · Compare with the original')}</div>
                <div class="gv-row">
                  <For each={[['layers', tr('Capas', 'Layers')], ['curtain', tr('Cortina', 'Curtain')], ['side', tr('Lado a lado', 'Side by side')]]}>
                    {([id, l]) => <button class={overlay().mode === id ? 'on' : ''} onClick={() => setOverlay({ ...overlay(), mode: id })}>{l}</button>}
                  </For>
                </div>
                <div class="gv-slider"><span class="gv-var">{tr('original', 'original')}</span><input type="range" min="0" max="1" step="0.05" value={overlay().alpha} onInput={(e) => setOverlay({ ...overlay(), alpha: +e.target.value })} /></div>
                <Show when={overlay().mode === 'curtain'}><div class="gv-slider"><span class="gv-var">{tr('cortina', 'curtain')}</span><input type="range" min="0" max="1" step="0.01" value={overlay().curtain} onInput={(e) => setOverlay({ ...overlay(), curtain: +e.target.value })} /></div></Show>
                <div class="gv-row">
                  <label class="gv-check"><input type="checkbox" checked={overlay().show} onChange={(e) => setOverlay({ ...overlay(), show: e.target.checked })} /> {tr('ver original', 'show original')}</label>
                  <label class="gv-check"><input type="checkbox" checked={overlay().gray} onChange={(e) => setOverlay({ ...overlay(), gray: e.target.checked })} /> {tr('en gris', 'grey')}</label>
                  <label class="gv-check"><input type="checkbox" checked={overlay().invert} onChange={(e) => setOverlay({ ...overlay(), invert: e.target.checked })} /> {tr('invertir', 'invert')}</label>
                </div>
                <div class="gv-row"><button onClick={checkDeviation}>{tr('Comprobar desviación', 'Check deviation')}</button><span>{tr('tolerancia', 'tolerance')}</span><input class="gv-param" type="text" value={devTol()} placeholder="y" onInput={(e) => setDevTol(e.target.value)} /></div>
                <For each={devs()}>{(d) => (
                  <div class={`gv-dev${devTol() !== '' && d.maxY > num(devTol()) ? ' bad' : ''}`}>
                    <b>{d.name}</b> {tr('máx', 'max')} {fmt(d.maxY)} ({d.maxPx.toFixed(2)} px) · {tr('media', 'mean')} {fmt(d.meanY)} ({d.meanPx.toFixed(2)} px){d.outside ? ` · ${d.outside} ${tr('puntos sin tinta cerca', 'points with no ink near')}` : ''}
                  </div>
                )}</For>
              </Show>
            </Show>
          </Show>

          <Show when={tab() === 'estilo'}>
            <div class="gv-hint">{tr('El estilo es de la casa: se define una vez y lo usan todos los gráficos por su nombre. Cambiarlo no toca ningún dato.', 'The style is the house\'s: defined once, every graph uses it by name. Changing it touches no data.')}</div>
            <div class="gv-axes">
              <label>{tr('Estilo', 'Style')}<select value={model().style || 'base'} onChange={async (e) => { update((d) => { d.style = e.target.value; }); setStyle(resolveStyle(styles(), e.target.value)); }}>
                <For each={styles()}>{(s) => <option value={s.name}>{s.name}</option>}</For></select></label>
              <label>{tr('Ancho', 'Width')}<input type="text" value={style()?.width || ''} onChange={(e) => editStyle({ width: e.target.value })} /></label>
              <label>{tr('Alto', 'Height')}<input type="text" value={style()?.height || ''} onChange={(e) => editStyle({ height: e.target.value })} /></label>
              <label>{tr('Grosor (pt)', 'Line (pt)')}<input type="text" value={style()?.lineWidth || ''} onChange={(e) => editStyle({ lineWidth: num(e.target.value) })} /></label>
              <label>{tr('Rejilla', 'Grid')}<select value={style()?.grid || 'major'} onChange={(e) => editStyle({ grid: e.target.value })}><option value="major">{tr('principal', 'major')}</option><option value="both">{tr('principal y secundaria', 'major and minor')}</option><option value="none">{tr('sin rejilla', 'none')}</option></select></label>
              <label>{tr('Leyenda', 'Legend')}<select value={style()?.legend || 'north east'} onChange={(e) => editStyle({ legend: e.target.value })}>
                <For each={['north east', 'north west', 'south east', 'south west', 'outer north east']}>{(p) => <option value={p}>{p}</option>}</For></select></label>
              <label class="gv-check"><input type="checkbox" checked={style()?.comma !== false} onChange={(e) => editStyle({ comma: e.target.checked })} /> {tr('coma decimal', 'decimal comma')}</label>
            </div>
            <div class="gv-section">{tr('Paleta de series', 'Series palette')}</div>
            <div class="gv-row"><For each={style()?.palette || []}>{(c, i) => <input type="color" value={c} onChange={(e) => { const p = [...style().palette]; p[i()] = e.target.value; editStyle({ palette: p }); }} />}</For></div>
            <div class="gv-hint">{tr('Para cada documento, Pyx pone estos estilos en el preámbulo al compilar; cada .tikz guarda además una copia para compilarse fuera de Pyx.', 'For each document, Pyx puts these styles in the preamble when compiling; each .tikz also keeps a copy to compile outside Pyx.')}</div>
          </Show>
          <Show when={msg()}><div class="gv-msg">{msg()}</div></Show>
        </div>
        <div class="gv-canvas" ref={wrap}>
          <canvas ref={canvas} class={step() ? 'picking' : ''} onWheel={onWheel} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerLeave={() => setHover(null)} />
          <Show when={hover() && !rawImage()}>
            <div class="gv-coords">{(() => { const m = mapper(viewOf()); const [px, py] = hover(); return `x = ${fmt(m.ix(px))}   y = ${fmt(m.iy(py))}`; })()}</div>
          </Show>
          <Show when={fiel()}>
            <div class="gv-fiel" onClick={() => setFiel(null)}>
              <img src={fiel()} alt="pgfplots" />
              <div class="gv-hint">{tr('Así lo imprime pgfplots. Clic para cerrar.', 'This is how pgfplots prints it. Click to close.')}</div>
            </div>
          </Show>
        </div>
      </div>
    </div>
  );
}

function AnalysisRow(props) {
  const [a, setA] = createSignal('');
  const [b, setB] = createSignal('');
  const first = () => a() || (props.objs[0] && props.objs[0].id) || '';
  return (
    <div class="gv-analysis">
      <select value={first()} onChange={(e) => setA(e.target.value)}><For each={props.objs}>{(o) => <option value={o.id}>{o.name || o.kind}</option>}</For></select>
      <div class="gv-row">
        <button onClick={() => props.run('roots', first())}>{tr('Raíces', 'Roots')}</button>
        <button onClick={() => props.run('extrema', first())}>{tr('Máx./mín.', 'Max/min')}</button>
        <button onClick={() => props.run('inflections', first())}>{tr('Inflexiones', 'Inflections')}</button>
      </div>
      <div class="gv-row">
        <select value={b()} onChange={(e) => setB(e.target.value)}><option value="">{tr('— con —', '— with —')}</option><For each={props.objs}>{(o) => <option value={o.id}>{o.name || o.kind}</option>}</For></select>
        <button onClick={() => props.run('intersect', first(), b())}>{tr('Intersección', 'Intersection')}</button>
      </div>
    </div>
  );
}
