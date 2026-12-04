// A Pyx graph: ONE file, `name.tikz`, that is plain pgfplots for any LaTeX
// editor — `\input{graficos/perfil.tikz}` in TeXstudio, Overleaf or Pyx —
// and, in comment lines LaTeX ignores, Pyx's editable model:
//
//   %#pyxgraph {…}      the objects, sliders, axes, calibration… (JSON)
//   %#pyximage …        the original image a traced graph came from (base64)
//
// Style and content apart (the rule over everything else): the content says
// WHAT is drawn — functions, data, ranges, labels — and refers to a style by
// its name (`pyx base`); colours, line widths, grid, legend and number
// format are the style's. The file carries a copy of its style that is used
// only where the document does not define one (\pgfkeysifdefined), so it
// compiles anywhere; in Pyx the house style in Configuración wins, and
// changing it changes every graph without touching a single datum.

import { parse, compile, toPgf, namesIn, sampleFunction, fit, seriesFunction } from './graph-math.js';

export const GRAPH_MARK = '%#pyxgraph ';
export const IMAGE_MARK = '%#pyximage ';
const OWN_BEGIN = '% --- código propio: Pyx lo conserva tal cual ---';
const OWN_END = '% --- fin del código propio ---';

let seq = 0;
export const newId = () => `o${Date.now().toString(36)}${(seq++).toString(36)}`;

export function newModel() {
  return {
    v: 1,
    style: 'base',
    axes: { xmin: -5, xmax: 5, ymin: -5, ymax: 5, xlabel: '$x$', ylabel: '$y$', xmode: 'linear', ymode: 'linear', title: '' },
    vars: {},
    family: { name: 'p', log: false, label: '' },
    objects: [],
    trace: null,
    own: '',
  };
}

/* ---------------- the file ---------------- */

/** Is this text a Pyx graph file? */
export const isGraphText = (text) => /^%#pyxgraph /m.test(String(text || '').slice(0, 4000)) || /(^|\n)%#pyxgraph /.test(String(text || ''));

/** { model, image } read from a .tikz file's text. */
export function readGraphFile(text) {
  const lines = String(text || '').split(/\r?\n/);
  const json = lines.filter((l) => l.startsWith(GRAPH_MARK)).map((l) => l.slice(GRAPH_MARK.length)).join('');
  const image = lines.filter((l) => l.startsWith(IMAGE_MARK)).map((l) => l.slice(IMAGE_MARK.length)).join('');
  let model;
  try { model = json ? JSON.parse(json) : newModel(); } catch (_) { model = newModel(); }
  model = { ...newModel(), ...model, axes: { ...newModel().axes, ...(model.axes || {}) } };
  // the user's own pgfplots lines (between the markers) are kept
  const a = lines.indexOf(OWN_BEGIN), b = lines.indexOf(OWN_END);
  if (a >= 0 && b > a) model.own = lines.slice(a + 1, b).join('\n');
  return { model, image: image || null };
}

const chunk = (s, n) => { const out = []; for (let i = 0; i < s.length; i += n) out.push(s.slice(i, i + n)); return out; };

/** The whole file for a model (and its traced image, base64 PNG/JPEG). */
export function writeGraphFile(model, image = null, style = null, { name = '' } = {}) {
  const st = style || DEFAULT_STYLE;
  const head = [
    `% ${name || 'Gráfico'} — hecho con Pyx (https://lorgioo.github.io/Pyx-web/).`,
    '% Funciona en cualquier editor LaTeX: \\usepackage{pgfplots} en el preámbulo y',
    `%   \\input{${name ? `${name}.tikz` : 'este-archivo.tikz'}}  (dentro de un figure, si quieres pie y etiqueta).`,
    '% Las líneas %#pyx… guardan el modelo editable de Pyx: LaTeX no las lee.',
  ];
  const json = JSON.stringify({ ...model, own: undefined });
  const meta = chunk(json, 180).map((c) => GRAPH_MARK + c);
  const img = image ? chunk(image, 180).map((c) => IMAGE_MARK + c) : [];
  return [...head, ...meta, ...img, styleFallback(st), pgfCode(model, st)].join('\n') + '\n';
}

/* ---------------- evaluation ---------------- */

/** Variables a model knows: sliders, x, t, θ, the family parameter. */
export function knownNames(model) {
  const s = new Set(['x', 't', 'θ', 'theta', ...Object.keys(model.vars || {}), model.family?.name || 'p']);
  for (const o of model.objects) if (o.kind === 'function' && o.name) s.add(`__fn_${o.name}`);
  return (n) => s.has(n);
}

/**
 * The model ready to draw and query: every function compiled (they may call
 * each other: g(x) = f(x)/2), every series as y(x), with the sliders' values.
 * Returns { env, fns: name → (x) → y, items: [{ obj, f?, points?, error? }] }.
 */
export function evaluate(model, overrides = {}) {
  const env = {};
  for (const [k, v] of Object.entries(model.vars || {})) env[k] = +v.value;
  Object.assign(env, overrides);
  const known = knownNames(model);
  const fnNames = new Set(model.objects.filter((o) => o.kind === 'function' && o.name).map((o) => o.name));
  const fns = {};
  const items = [];
  const logx = model.axes.xmode === 'log', logy = model.axes.ymode === 'log';
  const fam = model.family?.name || 'p';
  for (const o of model.objects) {
    const it = { obj: o };
    try {
      if (o.kind === 'function') {
        const tree = parse(o.expr, known, fnNames);
        const g = compile(tree);
        const local = o.param != null ? { [fam]: +o.param } : {};
        const [a, b] = o.domain || [-Infinity, Infinity];
        it.tree = tree;
        it.f = (x) => (x < a || x > b ? NaN : g({ ...env, ...local, x }, fns));
        if (o.name) fns[o.name] = it.f;
      } else if (o.kind === 'data') {
        it.points = (o.points || []).filter((p) => Array.isArray(p) && Number.isFinite(+p[0]) && Number.isFinite(+p[1])).map((p) => [+p[0], +p[1]]);
        it.f = seriesFunction(it.points, { logx, logy, method: o.interp || 'linear' });
        if (o.name) fns[o.name] = it.f;
      } else if (o.kind === 'parametric' || o.kind === 'polar') {
        const tv = o.kind === 'polar' ? (o.var || 'θ') : 't';
        const k2 = (n) => known(n) || n === tv;
        if (o.kind === 'polar') {
          const r = compile(parse(o.expr, k2, fnNames));
          it.xy = (t) => { const rr = r({ ...env, [tv]: t, theta: t, θ: t }, fns); return [rr * Math.cos(t), rr * Math.sin(t)]; };
        } else {
          const X = compile(parse(o.exprX, k2, fnNames)), Y = compile(parse(o.exprY, k2, fnNames));
          it.xy = (t) => [X({ ...env, t }, fns), Y({ ...env, t }, fns)];
        }
      } else if (o.kind === 'point' || o.kind === 'text') {
        const X = compile(parse(String(o.x), known, fnNames)), Y = compile(parse(String(o.y), known, fnNames));
        it.at = () => [X(env, fns), Y(env, fns)];
      } else if (o.kind === 'hline' || o.kind === 'vline') {
        const V = compile(parse(String(o.value), known, fnNames));
        it.value = () => V(env, fns);
      }
    } catch (e) { it.error = String(e.message || e); }
    items.push(it);
  }
  // what depends on others: fits, derivatives, tangents, areas
  for (const it of items) {
    const o = it.obj;
    try {
      if (o.kind === 'fit') {
        const src = items.find((x) => x.obj.id === o.of || x.obj.name === o.of);
        if (!src || !src.points) throw new Error('Elige una serie de datos');
        const r = fit(src.points, o.model || 'linear');
        it.f = r.f; it.fit = r;
        if (o.name) fns[o.name] = it.f;
      } else if (o.kind === 'derivative') {
        const f = fns[o.of];
        if (!f) throw new Error(`No hay ninguna función ${o.of}`);
        it.f = (x) => { const h = 1e-5 * Math.max(1, Math.abs(x)); return (f(x + h) - f(x - h)) / (2 * h); };
        if (o.name) fns[o.name] = it.f;
      } else if (o.kind === 'tangent') {
        const f = fns[o.of];
        if (!f) throw new Error(`No hay ninguna función ${o.of}`);
        const a = +compile(parse(String(o.at), known, fnNames))(env, fns);
        const h = 1e-5 * Math.max(1, Math.abs(a));
        const m = (f(a + h) - f(a - h)) / (2 * h), b = f(a);
        it.f = (x) => b + m * (x - a); it.tangent = { a, m, b };
      } else if (o.kind === 'area') {
        const f = fns[o.f], g = o.g ? fns[o.g] : () => 0;
        if (!f) throw new Error(`No hay ninguna función ${o.f}`);
        it.area = { f, g, a: +compile(parse(String(o.a), known, fnNames))(env, fns), b: +compile(parse(String(o.b), known, fnNames))(env, fns) };
      }
    } catch (e) { it.error = String(e.message || e); }
  }
  return { env, fns, items };
}

/* ---------------- the house style ---------------- */

export const DEFAULT_STYLE = {
  name: 'base',
  width: '0.85\\linewidth',
  height: '6.5cm',
  font: '\\small',
  lineWidth: 1.2,
  palette: ['#1F4E9C', '#C0392B', '#2E7D32', '#E67E22', '#6A1B9A', '#00838F', '#5D4037', '#546E7A'],
  dashes: ['solid', 'dashed', 'dotted', 'dashdotted', 'densely dashed', 'loosely dotted'],
  marks: ['*', 'square*', 'triangle*', 'o', 'diamond*', 'pentagon*'],
  grid: 'major',
  legend: 'north east',
  comma: true,
  thousands: '\\,',
  axisLines: 'box',
};

const hexRgb = (h) => { const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(h || ''); return m ? [1, 2, 3].map((i) => parseInt(m[i], 16)) : [0, 0, 0]; };
const xc = (h) => { const [r, g, b] = hexRgb(h); return `{rgb,255:red,${r};green,${g};blue,${b}}`; };

/** The style's pgfplots keys (the body of `pyx <name>/.style`). */
export function styleKeys(st = DEFAULT_STYLE) {
  const s = { ...DEFAULT_STYLE, ...st };
  const n = Math.max(s.palette.length, 1);
  const cycle = Array.from({ length: n }, (_, i) => `{color=${xc(s.palette[i % n])}, mark=${s.marks[i % s.marks.length] || '*'}, ${s.dashes[Math.floor(i / n) % s.dashes.length] || 'solid'}}`).join(', ');
  return [
    `width=${s.width}`, `height=${s.height}`,
    s.grid === 'none' ? 'grid=none' : `grid=${s.grid}`, 'grid style={black!12}', 'minor grid style={black!6}',
    `legend pos=${s.legend}`, 'legend cell align=left', 'legend style={font=\\footnotesize, draw=black!25}',
    `tick label style={font=${s.font}}`, `label style={font=${s.font}}`, `title style={font=${s.font}}`,
    s.comma ? '/pgf/number format/use comma' : '/pgf/number format/use period',
    `/pgf/number format/1000 sep={${s.thousands}}`,
    s.axisLines === 'left' ? 'axis lines=left' : s.axisLines === 'middle' ? 'axis lines=middle' : 'axis lines=box',
    `every axis plot/.append style={line width=${s.lineWidth}pt}`,
    `cycle list={${cycle}}`,
    'scaled ticks=false', 'trig format plots=rad',
  ];
}

/** The copy of the style a file carries: used only where the document does
 *  not define `pyx <name>` itself. */
export function styleFallback(st = DEFAULT_STYLE) {
  const name = `pyx ${st.name || 'base'}`;
  return [
    `% Estilo «${name}» de reserva: solo se usa si el documento no lo define (en Pyx, el de Configuración).`,
    `\\pgfkeysifdefined{/pgfplots/${name}/.@cmd}{}{\\pgfplotsset{${name}/.style={%`,
    ...styleKeys(st).map((k) => `  ${k},`),
    '}}}%',
  ].join('\n');
}

/** The style for a document's preamble: `\pgfplotsset{pyx base/.style={…}}`. */
export function stylePreamble(st = DEFAULT_STYLE) {
  return `\\pgfplotsset{pyx ${st.name || 'base'}/.style={${styleKeys(st).join(', ')}}}`;
}

/* ---------------- pgfplots ---------------- */

const num = (v) => {
  if (!Number.isFinite(v)) return 'nan';
  const s = String(+v.toPrecision(8));
  return s.includes('e') ? v.toExponential(6) : s;
};
const texEsc = (s) => String(s ?? '');

function coordinates(points) {
  const out = [];
  for (let i = 0; i < points.length; i += 6) out.push('  ' + points.slice(i, i + 6).map(([x, y]) => `(${num(x)},${num(y)})`).join(' '));
  return `coordinates {\n${out.join('\n')}\n}`;
}

/** The pgfplots of a model, readable and commented: one \addplot per object. */
export function pgfCode(model, st = DEFAULT_STYLE) {
  const ax = model.axes;
  const ev = evaluate(model);
  const logx = ax.xmode === 'log';
  const opts = [`pyx ${st.name || model.style || 'base'}`];
  if (ax.title) opts.push(`title={${texEsc(ax.title)}}`);
  for (const k of ['xmin', 'xmax', 'ymin', 'ymax']) if (Number.isFinite(+ax[k])) opts.push(`${k}=${num(+ax[k])}`);
  if (ax.xmode === 'log') opts.push('xmode=log');
  if (ax.ymode === 'log') opts.push('ymode=log');
  if (ax.xlabel) opts.push(`xlabel={${texEsc(ax.xlabel)}}`);
  if (ax.ylabel) opts.push(`ylabel={${texEsc(ax.ylabel)}}`);
  opts.push('unbounded coords=jump');
  if (ax.extra) opts.push(ax.extra);
  const body = [];
  const fam = model.family?.name || 'p';
  // pgfplots gives legend entries to the plots IN ORDER: either every curve
  // has one, or none - a lone entry would land on the first curve drawn
  const wantLegend = model.legend !== false && ev.items.some((it) => !it.error && it.obj.visible !== false && (it.obj.label || it.obj.param != null));
  const legend = (o) => {
    if (!wantLegend) return '';
    const l = o.label || (o.param != null ? `$${fam}=${o.param}$`
      : o.kind === 'function' ? `$${o.name || 'f'}(x)$` : o.kind === 'derivative' ? `$${o.of}'(x)$`
        : o.kind === 'fit' ? `${o.name || 'ajuste'}` : o.kind === 'tangent' ? 'tangente' : texEsc(o.name || ''));
    return `\\addlegendentry{${texEsc(l)}}`;
  };
  const color = (o) => (o.color ? `, color=${xc(o.color)}` : '');
  for (const it of ev.items) {
    const o = it.obj;
    if (o.visible === false || it.error) { if (it.error) body.push(`% ${o.name || o.kind}: ${it.error}`); continue; }
    const a = o.domain ? o.domain[0] : +ax.xmin, b = o.domain ? o.domain[1] : +ax.xmax;
    if (o.kind === 'function' || o.kind === 'fit' || o.kind === 'derivative' || o.kind === 'tangent') {
      const title = o.kind === 'function' ? `${o.name || 'f'}(x) = ${o.expr}${o.param != null ? `  (${fam} = ${o.param})` : ''}`
        : o.kind === 'fit' ? `ajuste ${o.model} de ${o.of}: ${it.fit ? `${it.fit.expr}, R² = ${it.fit.r2.toFixed(4)}` : ''}`
          : o.kind === 'derivative' ? `derivada de ${o.of}` : `tangente a ${o.of} en x = ${o.at}`;
      body.push(`% ${title}`);
      // a simple function as a pgfplots expression; anything else as points
      let expr = null;
      if (o.kind === 'function' && it.tree && !logx) {
        const vars = namesIn(it.tree).vars;
        const local = { ...ev.env, ...(o.param != null ? { [fam]: +o.param } : {}) };
        if ([...vars].every((v) => v === 'x' || v in local) && !namesIn(it.tree).calls.size) expr = toPgf(it.tree, local);
        if (expr && /(sin|cos|tan|if|\?|floor|ceil|mod|sign|abs)/.test(expr)) expr = null; // kinks and trig: sampled
      } else if (o.kind === 'tangent' && it.tangent) expr = `${num(it.tangent.b)} + ${num(it.tangent.m)}*(x - ${num(it.tangent.a)})`;
      else if (o.kind === 'fit' && it.fit && o.model === 'linear') expr = `${num(it.fit.coef[0])} + ${num(it.fit.coef[1])}*x`;
      const style = `no marks, smooth${o.dash ? `, ${o.dash}` : ''}${color(o)}`;
      if (expr) body.push(`\\addplot+[${style}, domain=${num(a)}:${num(b)}, samples=161] {${expr}};`);
      else {
        // one curve; its pieces (a pole, a domain) apart with nan
        const segs = sampleFunction(it.f, a, b, { n: 160, logx, yRange: [+ax.ymin, +ax.ymax], maxDepth: 4 });
        const joined = segs.flatMap((seg, k) => (k ? [[NaN, NaN], ...thin(seg, 400)] : thin(seg, 400)));
        body.push(`\\addplot+[${style.replace(', smooth', '')}] ${coordinates(joined)};`);
      }
      const lg = legend(o);
      if (lg) body.push(lg);
    } else if (o.kind === 'data') {
      const src = o.source && o.source.type !== 'inline' ? `  (${describeSource(o.source)})` : '';
      body.push(`% ${o.name || 'datos'}${src}${o.param != null ? `  (${fam} = ${o.param})` : ''}`);
      const how = o.marks === false ? 'no marks' : o.line === false ? 'only marks' : 'mark size=1.6pt';
      body.push(`\\addplot+[${how}${o.smooth ? ', smooth' : ''}${color(o)}] ${coordinates(it.points)};`);
      const lg = legend(o);
      if (lg) body.push(lg);
    } else if ((o.kind === 'parametric' || o.kind === 'polar') && it.xy) {
      const [t0, t1] = o.t || [0, 2 * Math.PI];
      const pts = Array.from({ length: 301 }, (_, k) => it.xy(t0 + ((t1 - t0) * k) / 300)).filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
      body.push(`% ${o.name || 'curva'}: ${o.kind === 'polar' ? `r = ${o.expr}` : `(${o.exprX}, ${o.exprY})`}`);
      body.push(`\\addplot+[no marks${color(o)}] ${coordinates(pts)};`);
      const lg = legend(o);
      if (lg) body.push(lg);
    } else if (o.kind === 'point' && it.at) {
      const [x, y] = it.at();
      body.push(`% punto ${o.name || ''}`);
      body.push(`\\addplot+[only marks, mark=*, forget plot${color(o)}] coordinates {(${num(x)},${num(y)})}${o.name ? ` node[above right, font=\\footnotesize] {$${o.name}$}` : ''};`);
    } else if (o.kind === 'hline' && it.value) {
      body.push(`\\draw[black!55, dashed] (axis cs:${num(+ax.xmin)},${num(it.value())}) -- (axis cs:${num(+ax.xmax)},${num(it.value())});`);
    } else if (o.kind === 'vline' && it.value) {
      body.push(`\\draw[black!55, dashed] (axis cs:${num(it.value())},${num(+ax.ymin)}) -- (axis cs:${num(it.value())},${num(+ax.ymax)});`);
    } else if (o.kind === 'text' && it.at) {
      const [x, y] = it.at();
      body.push(`\\node[font=\\footnotesize, anchor=south west] at (axis cs:${num(x)},${num(y)}) {${texEsc(o.text)}};`);
    } else if (o.kind === 'area' && it.area) {
      const { f, g, a: a0, b: b0 } = it.area;
      const n = 120;
      const up = Array.from({ length: n + 1 }, (_, k) => { const x = a0 + ((b0 - a0) * k) / n; return [x, f(x)]; });
      const down = Array.from({ length: n + 1 }, (_, k) => { const x = b0 - ((b0 - a0) * k) / n; return [x, g(x)]; });
      body.push(`% área entre ${o.f} y ${o.g || 'el eje'} de ${o.a} a ${o.b}`);
      body.push(`\\addplot[draw=none, fill=black, fill opacity=0.12, forget plot] ${coordinates([...up, ...down])} -- cycle;`);
    } else if (o.kind === 'reading') {
      // a reading drawn as by hand: from the axis to the curve and across
      const [x, y] = [o.x, o.y];
      body.push(`% lectura: ${o.label || ''}`);
      body.push(`\\draw[black!65, densely dashed, thin] (axis cs:${num(x)},${num(+ax.ymin)}) -- (axis cs:${num(x)},${num(y)}) -- (axis cs:${num(+ax.xmin)},${num(y)});`);
      body.push(`\\addplot+[only marks, mark=o, black, forget plot] coordinates {(${num(x)},${num(y)})}${o.label ? ` node[above right, font=\\footnotesize] {${texEsc(o.label)}}` : ''};`);
    }
  }
  const own = model.own ? model.own.split('\n') : ['% (escribe aquí pgfplots propio: \\addplot, \\node…)'];
  return [
    '\\begin{tikzpicture}',
    `\\begin{axis}[\n  ${opts.join(',\n  ')},\n]`,
    ...body,
    OWN_BEGIN,
    ...own,
    OWN_END,
    '\\end{axis}',
    '\\end{tikzpicture}',
  ].join('\n');
}

/** At most `max` points, keeping the ends. */
function thin(pts, max) {
  if (pts.length <= max) return pts;
  const step = (pts.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, k) => pts[Math.round(k * step)]);
}

export function describeSource(src) {
  if (!src) return '';
  if (src.type === 'excel') return `Excel: ${src.book}${src.sheet ? ` › ${src.sheet}` : ''} ${src.range}`;
  if (src.type === 'python') return `Python: ${src.expr}`;
  if (src.type === 'csv') return `CSV: ${src.file}`;
  if (src.type === 'trace') return 'calcado de la imagen original';
  return '';
}

/* ---------------- the input bar ---------------- */

const ES_CMD = {
  ajuste: 'fit', regresion: 'fit', regresión: 'fit', fit: 'fit',
  derivada: 'derivative', derivative: 'derivative',
  tangente: 'tangent', tangent: 'tangent',
  integral: 'area', area: 'area', área: 'area',
  texto: 'text', text: 'text',
  excel: 'excel', py: 'python', python: 'python',
};
const FIT_ES = { lineal: 'linear', linear: 'linear', polinomica: 'poly2', polinómica: 'poly2', cuadratica: 'poly2', cuadrática: 'poly2', cubica: 'poly3', cúbica: 'poly3', exponencial: 'exp', exp: 'exp', logaritmica: 'log', logarítmica: 'log', log: 'log', potencial: 'power', power: 'power', spline: 'spline' };

function splitArgs(s) {
  const out = []; let d = 0, cur = '', q = false;
  for (const c of s) {
    if (c === '"') q = !q;
    if (!q && (c === '(' || c === '[' || c === '{')) d++;
    if (!q && (c === ')' || c === ']' || c === '}')) d--;
    if (!q && c === ',' && d === 0) { out.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
const unq = (s) => String(s || '').trim().replace(/^"(.*)"$/s, '$1');
const nextName = (model, base) => { let i = 0; const has = (n) => model.objects.some((o) => o.name === n) || n in (model.vars || {}); let n = base; while (has(n)) n = `${base}${++i}`; return n; };

/**
 * What a line of the input bar means, GeoGebra-style. Returns { kind:
 * 'var', name, value } for a slider, or { object } to add, or throws.
 *   f(x) = 2x^2 - 3            y = m x + n           f(x) = x^2 [0, 3]
 *   m = 2      m = 2 [0, 5]    A = (1, 2)            x = 3   (vertical)
 *   c(t) = (cos(t), sin(t))    r = 1 + cos(θ)        datos = {(1,2), (2,3)}
 *   datos = Excel("libro.xlsx", "Hoja1!A2:B20")       datos = py("df[['x','y']].values")
 *   Ajuste(datos, lineal)      Derivada(f)          Tangente(f, 2)
 *   Integral(f, 0, 3)          Texto("Zona A", 1, 2)
 */
export function parseInput(line, model) {
  const s = String(line).trim();
  if (!s) throw new Error('Escribe algo, por ejemplo f(x) = 2x^2 - 3');
  let m;
  // a command: Ajuste(...), Derivada(...)
  if ((m = /^([A-Za-zÁÉÍÓÚáéíóúñÑ]+)\s*\((.*)\)\s*$/s.exec(s)) && ES_CMD[m[1].toLowerCase()] && !/=/.test(s.slice(0, m[1].length))) {
    const cmd = ES_CMD[m[1].toLowerCase()];
    const args = splitArgs(m[2]);
    if (cmd === 'fit') return { object: { id: newId(), kind: 'fit', name: nextName(model, 'ajuste'), of: args[0], model: FIT_ES[(args[1] || 'lineal').toLowerCase()] || args[1] || 'linear' } };
    if (cmd === 'derivative') return { object: { id: newId(), kind: 'derivative', name: `${args[0]}'`, of: args[0] } };
    if (cmd === 'tangent') return { object: { id: newId(), kind: 'tangent', name: nextName(model, 't'), of: args[0], at: args[1] || '0' } };
    if (cmd === 'area') return { object: { id: newId(), kind: 'area', f: args[0], g: args.length > 3 ? args[1] : null, a: args[args.length - 2], b: args[args.length - 1] } };
    if (cmd === 'text') return { object: { id: newId(), kind: 'text', text: unq(args[0]), x: args[1] || '0', y: args[2] || '0' } };
  }
  const eq = s.indexOf('=');
  if (eq < 0) {
    // a bare expression: a function of x
    if (/^\(.*,.*\)$/.test(s)) {
      const [x, y] = splitArgs(s.slice(1, -1));
      if (/\bt\b/.test(s)) return { object: { id: newId(), kind: 'parametric', name: nextName(model, 'c'), exprX: x, exprY: y, t: [0, 2 * Math.PI] } };
      return { object: { id: newId(), kind: 'point', name: nextName(model, 'A'), x, y } };
    }
    return { object: { id: newId(), kind: 'function', name: nextName(model, 'f'), expr: s } };
  }
  let lhs = s.slice(0, eq).trim(), rhs = s.slice(eq + 1).trim();
  // a domain at the end: «… [0, 3]» (not inside the expression)
  let domain = null;
  const dm = /\[\s*([^\[\],]+)\s*,\s*([^\[\],]+)\s*\]\s*$/.exec(rhs);
  if (dm && !/^\{/.test(rhs)) { domain = [Number(dm[1].replace(',', '.')), Number(dm[2].replace(',', '.'))]; rhs = rhs.slice(0, dm.index).trim(); }
  if ((m = /^([A-Za-z_]\w*)\s*\(\s*([A-Za-zθ])\s*\)$/.exec(lhs))) {
    const [, name, v] = m;
    if (/^\(.*,.*\)$/.test(rhs) && v === 't') {
      const [x, y] = splitArgs(rhs.slice(1, -1));
      return { object: { id: newId(), kind: 'parametric', name, exprX: x, exprY: y, t: domain || [0, 2 * Math.PI] } };
    }
    if (v === 'θ' || name === 'r') return { object: { id: newId(), kind: 'polar', name, expr: rhs, var: v, t: domain || [0, 2 * Math.PI] } };
    return { object: { id: newId(), kind: 'function', name, expr: v === 'x' ? rhs : rhs.replace(new RegExp(`\\b${v}\\b`, 'g'), 'x'), domain } };
  }
  if (lhs === 'y') return { object: { id: newId(), kind: 'function', name: nextName(model, 'f'), expr: rhs, domain } };
  if (lhs === 'x') return { object: { id: newId(), kind: 'vline', value: rhs } };
  if (lhs === 'r') return { object: { id: newId(), kind: 'polar', name: nextName(model, 'r'), expr: rhs, var: 'θ', t: domain || [0, 2 * Math.PI] } };
  if (!/^[A-Za-z_Ͱ-Ͽ]\w*$/.test(lhs)) throw new Error(`No sé qué es «${lhs}»`);
  // data: {(1,2), (2,3)} · Excel(...) · py(...)
  if (/^\{.*\}$/s.test(rhs)) {
    const pts = [...rhs.matchAll(/\(\s*([-+0-9.eE]+)\s*[,;]\s*([-+0-9.eE]+)\s*\)/g)].map((x) => [+x[1], +x[2]]);
    return { object: { id: newId(), kind: 'data', name: lhs, points: pts, source: { type: 'inline' }, line: true } };
  }
  if ((m = /^(excel|py|python)\s*\((.*)\)$/is.exec(rhs))) {
    const args = splitArgs(m[2]).map(unq);
    const source = m[1].toLowerCase() === 'excel' ? { type: 'excel', book: args[0], range: args[1] || 'A1:B10', sheet: args[2] || '' } : { type: 'python', expr: args[0] };
    return { object: { id: newId(), kind: 'data', name: lhs, points: [], source, line: true }, refresh: true };
  }
  if (/^\(.*,.*\)$/.test(rhs)) {
    const [x, y] = splitArgs(rhs.slice(1, -1));
    return { object: { id: newId(), kind: 'point', name: lhs, x, y } };
  }
  // a number: a slider (with its range, if given)
  const n = Number(rhs.replace(',', '.'));
  if (Number.isFinite(n) && rhs !== '') {
    const span = Math.max(5, Math.abs(n) * 2);
    return { kind: 'var', name: lhs, value: { value: n, min: domain ? domain[0] : +(n - span).toPrecision(3), max: domain ? domain[1] : +(n + span).toPrecision(3), step: domain ? (domain[1] - domain[0]) / 100 : Math.max(0.01, +(span / 100).toPrecision(1)) } };
  }
  return { object: { id: newId(), kind: 'function', name: lhs, expr: rhs, domain } };
}
