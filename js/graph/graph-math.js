// The mathematics of Pyx's graphs, in plain JavaScript so a slider moves
// the curve at screen speed (no LaTeX, no Python in the loop):
//
//   · expressions as GeoGebra takes them — «2x^2 - 3», «m*x + n»,
//     «sin(x)/x», «if(x<0, -x, x)» — compiled once to a fast function, and
//     the same expression written for pgfplots when it can be;
//   · sampling that puts more points where the curve bends and breaks it at
//     discontinuities;
//   · roots, extrema, inflections, intersections, derivative, integral;
//   · regressions (linear, polynomial, exponential, logarithmic, power) with
//     their R², and interpolation (linear, monotone cubic, spline);
//   · the family of curves of an abacus: a value for a parameter that is not
//     drawn (125 between the curves of 100 and 150), from the trend of the
//     whole family, with its uncertainty.
//
// Axes may be logarithmic: wherever "the scale of the axis" matters, the
// arithmetic is done in log10 of that axis.

/* ---------------- expressions ---------------- */

const FUNCS = {
  sin: Math.sin, cos: Math.cos, tan: Math.tan,
  sec: (x) => 1 / Math.cos(x), csc: (x) => 1 / Math.sin(x), cot: (x) => 1 / Math.tan(x),
  asin: Math.asin, acos: Math.acos, atan: Math.atan, atan2: Math.atan2,
  sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh, asinh: Math.asinh, acosh: Math.acosh, atanh: Math.atanh,
  exp: Math.exp, ln: Math.log, log10: Math.log10, log2: Math.log2,
  // log(x) is base 10 (as on a calculator); log(b, x) any base
  log: (a, b) => (b === undefined ? Math.log10(a) : Math.log(b) / Math.log(a)),
  sqrt: Math.sqrt, cbrt: Math.cbrt, abs: Math.abs, floor: Math.floor, ceil: Math.ceil,
  round: (x, n) => (n === undefined ? Math.round(x) : Math.round(x * 10 ** n) / 10 ** n),
  sign: Math.sign, min: Math.min, max: Math.max, hypot: Math.hypot,
  mod: (a, b) => ((a % b) + b) % b, pow: Math.pow,
  if: (c, a, b) => (c ? a : (b === undefined ? NaN : b)),
};
export const FUNCTION_NAMES = Object.keys(FUNCS);
const CONSTS = { pi: Math.PI, 'π': Math.PI, e: Math.E };

function tokenize(src) {
  const out = [];
  const s = String(src);
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    const num = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(s.slice(i));
    if (num) { out.push({ t: 'num', v: parseFloat(num[0]) }); i += num[0].length; continue; }
    const id = /^[A-Za-z_À-ɏͰ-Ͽ][A-Za-z0-9_À-ɏͰ-Ͽ]*'*/.exec(s.slice(i));
    if (id) { out.push({ t: 'id', v: id[0] }); i += id[0].length; continue; }
    const op = /^(?:<=|>=|==|!=|&&|\|\||[-+*/^(),<>!·×÷²³])/.exec(s.slice(i));
    if (op) {
      let v = op[0];
      if (v === '·' || v === '×') v = '*';
      if (v === '÷') v = '/';
      if (v === '²') { out.push({ t: 'op', v: '^' }, { t: 'num', v: 2 }); i++; continue; }
      if (v === '³') { out.push({ t: 'op', v: '^' }, { t: 'num', v: 3 }); i++; continue; }
      out.push({ t: 'op', v });
      i += op[0].length;
      continue;
    }
    throw new Error(`Carácter no válido: «${c}»`);
  }
  return out;
}

/**
 * Parse `src` into a tree. `known(name)` says whether a name is a variable
 * the graph knows (sliders, x, t, the parameter): an unknown run of letters
 * made of known ones is split ("mx" → m·x), as GeoGebra does.
 */
export function parse(src, known = () => false, userFns = new Set()) {
  const toks = tokenize(src);
  // split «mx» into m·x when both are known and «mx» is not
  const flat = [];
  for (const tk of toks) {
    if (tk.t === 'id' && !known(tk.v) && !FUNCS[tk.v] && !(tk.v in CONSTS) && !userFns.has(tk.v) && tk.v.length > 1 && !tk.v.endsWith("'")) {
      const parts = [];
      let rest = tk.v;
      while (rest) {
        const hit = [...rest].map((_, k) => rest.slice(0, rest.length - k)).find((p) => known(p) || p in CONSTS);
        if (!hit) { parts.length = 0; break; }
        parts.push(hit);
        rest = rest.slice(hit.length);
      }
      if (parts.length > 1) { parts.forEach((p, k) => { if (k) flat.push({ t: 'op', v: '*' }); flat.push({ t: 'id', v: p }); }); continue; }
    }
    flat.push(tk);
  }
  // implicit multiplication: 2x, 2(x+1), (a)(b), x(…) for a variable
  const T = [];
  for (let k = 0; k < flat.length; k++) {
    const a = flat[k - 1], b = flat[k];
    if (a && b) {
      const aEnds = a.t === 'num' || (a.t === 'id' && !FUNCS[a.v] && !userFns.has(a.v)) || (a.t === 'op' && a.v === ')');
      const bStarts = b.t === 'num' || b.t === 'id' || (b.t === 'op' && b.v === '(');
      if (aEnds && bStarts && !(a.t === 'num' && b.t === 'num')) T.push({ t: 'op', v: '*' });
    }
    T.push(b);
  }
  let p = 0;
  const peek = () => T[p];
  const eat = (v) => { if (T[p] && T[p].v === v) { p++; return true; } return false; };
  const expect = (v) => { if (!eat(v)) throw new Error(`Falta «${v}»`); };
  function orExpr() { let l = andExpr(); while (eat('||')) l = { op: '||', a: l, b: andExpr() }; return l; }
  function andExpr() { let l = cmp(); while (eat('&&')) l = { op: '&&', a: l, b: cmp() }; return l; }
  function cmp() {
    let l = add();
    for (;;) {
      const t = peek();
      if (t && t.t === 'op' && ['<', '>', '<=', '>=', '==', '!='].includes(t.v)) { p++; l = { op: t.v, a: l, b: add() }; } else return l;
    }
  }
  function add() {
    let l = mul();
    for (;;) {
      if (eat('+')) l = { op: '+', a: l, b: mul() };
      else if (eat('-')) l = { op: '-', a: l, b: mul() };
      else return l;
    }
  }
  function mul() {
    let l = unary();
    for (;;) {
      if (eat('*')) l = { op: '*', a: l, b: unary() };
      else if (eat('/')) l = { op: '/', a: l, b: unary() };
      else return l;
    }
  }
  function unary() {
    if (eat('-')) return { op: 'neg', a: unary() };
    if (eat('+')) return unary();
    if (eat('!')) return { op: '!', a: unary() };
    return power();
  }
  function power() {
    const base = atom();
    if (eat('^')) return { op: '^', a: base, b: unary() }; // right-assoc, -x^2 = -(x^2)
    return base;
  }
  function atom() {
    const t = peek();
    if (!t) throw new Error('Expresión incompleta');
    if (t.t === 'num') { p++; return { num: t.v }; }
    if (t.t === 'id') {
      p++;
      if ((FUNCS[t.v] || userFns.has(t.v.replace(/'+$/, ''))) && peek() && peek().v === '(') {
        p++;
        const args = [];
        if (!eat(')')) { do args.push(orExpr()); while (eat(',')); expect(')'); }
        return { call: t.v, args };
      }
      if (t.v in CONSTS && !known(t.v)) return { num: CONSTS[t.v] };
      return { id: t.v };
    }
    if (eat('(')) { const e = orExpr(); expect(')'); return e; }
    throw new Error(`No se esperaba «${t.v}»`);
  }
  const tree = orExpr();
  if (p < T.length) throw new Error(`Sobra «${T[p].v}»`);
  return tree;
}

/** Names a tree uses (variables, and user functions it calls). */
export function namesIn(tree, out = { vars: new Set(), calls: new Set() }) {
  if (!tree) return out;
  if (tree.id) out.vars.add(tree.id);
  if (tree.call) { if (!FUNCS[tree.call]) out.calls.add(tree.call); tree.args.forEach((a) => namesIn(a, out)); }
  if (tree.a) namesIn(tree.a, out);
  if (tree.b) namesIn(tree.b, out);
  return out;
}

/** A tree as a JS function of (env) — env: name → number, fns: name → fn. */
export function compile(tree) {
  const js = (n) => {
    if (n.num !== undefined) return `(${n.num})`;
    if (n.id) return `E[${JSON.stringify(n.id)}]`;
    if (n.call) {
      const prime = /'+$/.exec(n.call);
      if (prime) return `D(${JSON.stringify(n.call.replace(/'+$/, ''))},${prime[0].length},${js(n.args[0])})`;
      return FUNCS[n.call] ? `F.${n.call === 'if' ? 'if' : n.call}(${n.args.map(js).join(',')})` : `U(${JSON.stringify(n.call)},${n.args.map(js).join(',')})`;
    }
    const a = n.a ? js(n.a) : '', b = n.b ? js(n.b) : '';
    switch (n.op) {
      case 'neg': return `(-${a})`;
      case '!': return `(+!${a})`;
      case '^': return `Math.pow(${a},${b})`;
      case '==': return `(+(${a}===${b}))`;
      case '!=': return `(+(${a}!==${b}))`;
      case '&&': case '||': return `(+(${a}${n.op}${b}))`;
      case '<': case '>': case '<=': case '>=': return `(+(${a}${n.op}${b}))`;
      default: return `(${a}${n.op}${b})`;
    }
  };
  // eslint-disable-next-line no-new-func
  const fn = new Function('E', 'F', 'U', 'D', `return ${js(tree)};`);
  return (env, user = {}) => fn(env, FUNCS, (name, ...args) => (user[name] ? user[name](...args) : NaN), (name, order, x) => {
    const f = user[name];
    if (!f) return NaN;
    let g = f;
    for (let k = 0; k < order; k++) { const h = g; g = (t) => derivative(h, t); }
    return g(x);
  });
}

/** The expression for pgfplots (x as the variable, values substituted), or
 *  null when it cannot be written there faithfully (then a table is used). */
export function toPgf(tree, env = {}) {
  const deg = (s) => `deg(${s})`;
  const w = (n) => {
    if (n.num !== undefined) return String(+n.num.toPrecision(12));
    if (n.id) {
      if (n.id === 'x') return 'x';
      if (n.id in env) return `(${+(+env[n.id]).toPrecision(12)})`;
      throw new Error('var');
    }
    if (n.call) {
      const A = n.args.map(w);
      switch (n.call) {
        case 'sin': case 'cos': case 'tan': case 'sec': case 'cosec': case 'cot': return `${n.call}(${deg(A[0])})`;
        case 'csc': return `cosec(${deg(A[0])})`;
        case 'asin': case 'acos': case 'atan': return `rad(${n.call}(${A[0]}))`;
        case 'atan2': return `rad(atan2(${A[0]},${A[1]}))`;
        case 'sinh': case 'cosh': case 'tanh': case 'exp': case 'ln': case 'sqrt': case 'abs': case 'floor': case 'ceil': case 'sign': return `${n.call}(${A[0]})`;
        case 'log10': return `log10(${A[0]})`;
        case 'log2': return `log2(${A[0]})`;
        case 'log': return A.length === 1 ? `log10(${A[0]})` : `(ln(${A[1]})/ln(${A[0]}))`;
        case 'round': if (A.length === 1) return `round(${A[0]})`; throw new Error('fn');
        case 'min': case 'max': return `${n.call}(${A.join(',')})`;
        case 'mod': return `mod(${A[0]},${A[1]})`;
        case 'pow': return `(${A[0]})^(${A[1]})`;
        case 'if': return `((${A[0]}) ? (${A[1]}) : (${A[2] ?? 'nan'}))`;
        default: throw new Error('fn');
      }
    }
    const a = n.a ? w(n.a) : '', b = n.b ? w(n.b) : '';
    switch (n.op) {
      case 'neg': return `(-${a})`;
      case '^': return `(${a})^(${b})`;
      case '!': return `(!${a})`;
      default: return `(${a}${n.op}${b})`;
    }
  };
  try { return w(tree).replace(/^\((.*)\)$/s, (m, inner) => (balanced(inner) ? inner : m)); } catch (_) { return null; }
}
function balanced(s) { let d = 0; for (const c of s) { if (c === '(') d++; else if (c === ')' && --d < 0) return false; } return d === 0; }

/* ---------------- numerics ---------------- */

export function derivative(f, x) {
  const h = 1e-5 * Math.max(1, Math.abs(x));
  return (f(x + h) - f(x - h)) / (2 * h);
}
export function derivative2(f, x) {
  const h = 1e-4 * Math.max(1, Math.abs(x));
  return (f(x + h) - 2 * f(x) + f(x - h)) / (h * h);
}

/** ∫ f from a to b (adaptive Simpson). */
export function integrate(f, a, b, eps = 1e-9) {
  const simpson = (a0, b0, fa, fm, fb) => ((b0 - a0) / 6) * (fa + 4 * fm + fb);
  const rec = (a0, b0, fa, fm, fb, whole, depth) => {
    const m = (a0 + b0) / 2, lm = (a0 + m) / 2, rm = (m + b0) / 2;
    const flm = f(lm), frm = f(rm);
    const left = simpson(a0, m, fa, flm, fm), right = simpson(m, b0, fm, frm, fb);
    if (depth > 40 || Math.abs(left + right - whole) <= 15 * eps) return left + right + (left + right - whole) / 15;
    return rec(a0, m, fa, flm, fm, left, depth + 1) + rec(m, b0, fm, frm, fb, right, depth + 1);
  };
  const fa = f(a), fb = f(b), fm = f((a + b) / 2);
  return rec(a, b, fa, fm, fb, simpson(a, b, fa, fm, fb), 0);
}

/** A root of f in [a, b] where it changes sign (Brent-like bisection + secant). */
export function bisect(f, a, b, tol = 1e-12) {
  let fa = f(a), fb = f(b);
  if (fa === 0) return a;
  if (fb === 0) return b;
  if (Math.sign(fa) === Math.sign(fb)) return NaN;
  for (let k = 0; k < 200; k++) {
    // secant step, kept inside the bracket; bisection when it does not shrink it
    let m = b - fb * (b - a) / (fb - fa);
    if (!(m > Math.min(a, b) && m < Math.max(a, b)) || k % 3 === 2) m = (a + b) / 2;
    const fm = f(m);
    if (fm === 0 || Math.abs(b - a) < tol * Math.max(1, Math.abs(m))) return m;
    if (Math.sign(fm) === Math.sign(fa)) { a = m; fa = fm; } else { b = m; fb = fm; }
  }
  return (a + b) / 2;
}

/** Every root of f in [a, b]: sign changes on a fine grid, refined; also
 *  roots where the curve only touches zero. */
export function roots(f, a, b, n = 2000) {
  const out = [];
  let x0 = a, y0 = f(a);
  for (let k = 1; k <= n; k++) {
    const x1 = a + ((b - a) * k) / n, y1 = f(x1);
    if (Number.isFinite(y0) && Number.isFinite(y1)) {
      if (y0 === 0) out.push(x0);
      else if (Math.sign(y0) !== Math.sign(y1) && y1 !== 0) {
        // a jump through infinity (1/x) is not a root
        const r = bisect(f, x0, x1);
        if (Number.isFinite(r) && Math.abs(f(r)) < 1e-6 * (1 + Math.abs(y0) + Math.abs(y1))) out.push(r);
      }
    }
    x0 = x1; y0 = y1;
  }
  if (Number.isFinite(y0) && y0 === 0) out.push(b);
  // touching zero (x² at 0): a local minimum of |f| that is ~0
  const g = (x) => Math.abs(f(x));
  for (const e of extremaOf(g, a, b, n / 4)) if (e.y < 1e-9 && !out.some((r) => Math.abs(r - e.x) < (b - a) / n)) out.push(e.x);
  return dedupe(out.sort((p, q) => p - q), (b - a) * 1e-9);
}
function dedupe(xs, eps) { return xs.filter((x, i) => i === 0 || Math.abs(x - xs[i - 1]) > eps); }

function extremaOf(f, a, b, n = 800) {
  const out = [];
  const xs = Array.from({ length: n + 1 }, (_, k) => a + ((b - a) * k) / n);
  const ys = xs.map(f);
  for (let k = 1; k < n; k++) {
    if (!Number.isFinite(ys[k - 1]) || !Number.isFinite(ys[k]) || !Number.isFinite(ys[k + 1])) continue;
    const isMax = ys[k] >= ys[k - 1] && ys[k] > ys[k + 1];
    const isMin = ys[k] <= ys[k - 1] && ys[k] < ys[k + 1];
    if (!isMax && !isMin) continue;
    // golden section on [x(k-1), x(k+1)]
    let lo = xs[k - 1], hi = xs[k + 1];
    const sgn = isMax ? -1 : 1;
    const g = (x) => sgn * f(x);
    const R = (Math.sqrt(5) - 1) / 2;
    let c = hi - R * (hi - lo), d = lo + R * (hi - lo);
    for (let it = 0; it < 80; it++) {
      if (g(c) < g(d)) hi = d; else lo = c;
      c = hi - R * (hi - lo); d = lo + R * (hi - lo);
    }
    const x = (lo + hi) / 2;
    out.push({ x, y: f(x), kind: isMax ? 'max' : 'min' });
  }
  return out;
}
/** Local maxima and minima of f in [a, b]. */
export const extrema = (f, a, b) => extremaOf(f, a, b);
/** Inflection points: where the second derivative changes sign. */
export function inflections(f, a, b) {
  return roots((x) => derivative2(f, x), a, b, 600).filter((x) => x > a && x < b).map((x) => ({ x, y: f(x) }));
}
/** Where f and g cross. */
export function intersections(f, g, a, b) {
  return roots((x) => f(x) - g(x), a, b).map((x) => ({ x, y: f(x) }));
}

/* ---------------- sampling ---------------- */

/**
 * Points of y = f(x) on [a, b] for drawing: more where the curve bends,
 * broken into segments at discontinuities and outside the domain.
 * `logx`: equal steps in log10(x). Returns [[x, y], …] segments.
 */
export function sampleFunction(f, a, b, { n = 240, logx = false, yRange = null, maxDepth = 7 } = {}) {
  if (!(b > a)) return [];
  const toX = (u) => (logx ? 10 ** u : u);
  const ua = logx ? Math.log10(a) : a, ub = logx ? Math.log10(b) : b;
  const span = yRange ? Math.abs(yRange[1] - yRange[0]) || 1 : null;
  const segs = [];
  let cur = [];
  const push = (x, y) => {
    if (!Number.isFinite(y)) { if (cur.length > 1) segs.push(cur); cur = []; return; }
    cur.push([x, y]);
  };
  const ev = (u) => { const x = toX(u); return [x, f(x)]; };
  const refine = (p, q, depth) => {
    const um = (p.u + q.u) / 2;
    const [xm, ym] = ev(um);
    const m = { u: um, x: xm, y: ym };
    const bad = !Number.isFinite(p.y) || !Number.isFinite(q.y) || !Number.isFinite(ym);
    // bend: the midpoint far from the chord, measured against the view
    const chord = (p.y + q.y) / 2;
    const off = Math.abs(ym - chord);
    const tol = span ? span * 0.002 : Math.max(1e-9, Math.abs(chord) * 1e-3);
    if (depth < maxDepth && (bad || off > tol)) { refine(p, m, depth + 1); refine(m, q, depth + 1); return; }
    // a jump far larger than the view: a discontinuity, not a steep slope
    if (span && Number.isFinite(p.y) && Number.isFinite(q.y) && Math.abs(q.y - p.y) > span * 4 && Math.sign(q.y - ym) !== Math.sign(ym - p.y)) {
      push(m.x, NaN);
    }
    push(q.x, q.y);
  };
  let prev = null;
  for (let k = 0; k <= n; k++) {
    const u = ua + ((ub - ua) * k) / n;
    const [x, y] = ev(u);
    const pt = { u, x, y };
    if (!prev) push(x, y); else refine(prev, pt, 0);
    prev = pt;
  }
  if (cur.length > 1) segs.push(cur);
  return segs;
}

/* ---------------- interpolation ---------------- */

const L = (log) => (v) => (log ? Math.log10(v) : v);
const iL = (log) => (v) => (log ? 10 ** v : v);

/** Natural cubic spline through (xs, ys) (xs increasing): a function. */
export function naturalSpline(xs, ys) {
  const n = xs.length;
  if (n < 3) return linearInterp(xs, ys);
  const h = xs.slice(1).map((x, i) => x - xs[i]);
  const al = Array(n).fill(0);
  for (let i = 1; i < n - 1; i++) al[i] = (3 / h[i]) * (ys[i + 1] - ys[i]) - (3 / h[i - 1]) * (ys[i] - ys[i - 1]);
  const l = Array(n).fill(1), mu = Array(n).fill(0), z = Array(n).fill(0);
  for (let i = 1; i < n - 1; i++) {
    l[i] = 2 * (xs[i + 1] - xs[i - 1]) - h[i - 1] * mu[i - 1];
    mu[i] = h[i] / l[i];
    z[i] = (al[i] - h[i - 1] * z[i - 1]) / l[i];
  }
  const c = Array(n).fill(0), b = Array(n).fill(0), d = Array(n).fill(0);
  for (let j = n - 2; j >= 0; j--) {
    c[j] = z[j] - mu[j] * c[j + 1];
    b[j] = (ys[j + 1] - ys[j]) / h[j] - (h[j] * (c[j + 1] + 2 * c[j])) / 3;
    d[j] = (c[j + 1] - c[j]) / (3 * h[j]);
  }
  return (x) => {
    if (!(x >= xs[0] && x <= xs[n - 1])) return NaN;
    let i = upper(xs, x) - 1;
    i = Math.max(0, Math.min(n - 2, i));
    const t = x - xs[i];
    return ys[i] + b[i] * t + c[i] * t * t + d[i] * t * t * t;
  };
}
/** Cubic spline with «not-a-knot» ends: exact for any cubic trend, so the
 *  first and last gaps are as good as the middle ones (a natural spline
 *  bends them straight). Three points: the parabola through them. */
export function notAKnotSpline(xs, ys) {
  const n = xs.length;
  if (n < 3) return linearInterp(xs, ys);
  if (n === 3) {
    const [x0, x1, x2] = xs, [y0, y1, y2] = ys;
    return (x) => (!(x >= x0 && x <= x2) ? NaN
      : y0 * ((x - x1) * (x - x2)) / ((x0 - x1) * (x0 - x2)) + y1 * ((x - x0) * (x - x2)) / ((x1 - x0) * (x1 - x2)) + y2 * ((x - x0) * (x - x1)) / ((x2 - x0) * (x2 - x1)));
  }
  const h = xs.slice(1).map((x, i) => x - xs[i]);
  const d = h.map((hi, i) => (ys[i + 1] - ys[i]) / hi);
  const A = Array.from({ length: n }, () => Array(n).fill(0));
  const r = Array(n).fill(0);
  A[0][0] = h[1]; A[0][1] = -(h[0] + h[1]); A[0][2] = h[0];
  for (let i = 1; i < n - 1; i++) { A[i][i - 1] = h[i - 1]; A[i][i] = 2 * (h[i - 1] + h[i]); A[i][i + 1] = h[i]; r[i] = 6 * (d[i] - d[i - 1]); }
  A[n - 1][n - 3] = h[n - 2]; A[n - 1][n - 2] = -(h[n - 3] + h[n - 2]); A[n - 1][n - 1] = h[n - 3];
  const M = solve(A, r);
  if (!M) return naturalSpline(xs, ys);
  return (x) => {
    if (!(x >= xs[0] && x <= xs[n - 1])) return NaN;
    const i = Math.max(0, Math.min(n - 2, upper(xs, x) - 1));
    const a = xs[i + 1] - x, b = x - xs[i], hi = h[i];
    return (M[i] * a ** 3 + M[i + 1] * b ** 3) / (6 * hi) + (ys[i] / hi - (M[i] * hi) / 6) * a + (ys[i + 1] / hi - (M[i + 1] * hi) / 6) * b;
  };
}

function upper(xs, x) { let lo = 0, hi = xs.length; while (lo < hi) { const m = (lo + hi) >> 1; if (xs[m] <= x) lo = m + 1; else hi = m; } return lo; }

export function linearInterp(xs, ys) {
  return (x) => {
    const n = xs.length;
    if (n === 0 || !(x >= xs[0] && x <= xs[n - 1])) return NaN;
    if (n === 1) return ys[0];
    let i = Math.max(0, Math.min(n - 2, upper(xs, x) - 1));
    const t = (x - xs[i]) / (xs[i + 1] - xs[i] || 1);
    return ys[i] + t * (ys[i + 1] - ys[i]);
  };
}

/** Monotone cubic (Fritsch–Carlson): no overshoot between data points. */
export function monotoneInterp(xs, ys) {
  const n = xs.length;
  if (n < 3) return linearInterp(xs, ys);
  const d = xs.slice(1).map((x, i) => (ys[i + 1] - ys[i]) / (x - xs[i]));
  const m = Array(n);
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
    if (s > 9) { const tt = 3 / Math.sqrt(s); m[i] = tt * a * d[i]; m[i + 1] = tt * b * d[i]; }
  }
  return (x) => {
    if (!(x >= xs[0] && x <= xs[n - 1])) return NaN;
    const i = Math.max(0, Math.min(n - 2, upper(xs, x) - 1));
    const h = xs[i + 1] - xs[i], t = (x - xs[i]) / h;
    const h00 = 2 * t ** 3 - 3 * t ** 2 + 1, h10 = t ** 3 - 2 * t ** 2 + t, h01 = -2 * t ** 3 + 3 * t ** 2, h11 = t ** 3 - t ** 2;
    return h00 * ys[i] + h10 * h * m[i] + h01 * ys[i + 1] + h11 * h * m[i + 1];
  };
}

/** y(x) on a data series, in the axes' scale (log where they are log). */
export function seriesFunction(points, { logx = false, logy = false, method = 'linear' } = {}) {
  const pts = points.filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y) && (!logx || x > 0) && (!logy || y > 0))
    .map(([x, y]) => [L(logx)(x), L(logy)(y)]).sort((a, b) => a[0] - b[0]);
  const xs = [], ys = [];
  for (const [x, y] of pts) { if (xs.length && x === xs[xs.length - 1]) { ys[ys.length - 1] = (ys[ys.length - 1] + y) / 2; continue; } xs.push(x); ys.push(y); }
  const g = method === 'spline' ? notAKnotSpline(xs, ys) : method === 'monotone' ? monotoneInterp(xs, ys) : linearInterp(xs, ys);
  return (x) => iL(logy)(g(L(logx)(x)));
}

/** Every x where a polyline (data series) reaches y0. */
export function seriesInverse(points, y0, { logx = false, logy = false } = {}) {
  const out = [];
  const P = points.filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y)).sort((a, b) => a[0] - b[0]);
  const fy = L(logy), fx = L(logx);
  const t0 = fy(y0);
  for (let i = 0; i < P.length - 1; i++) {
    const [x1, y1] = P[i], [x2, y2] = P[i + 1];
    const a = fy(y1) - t0, b = fy(y2) - t0;
    if (a === 0) out.push(x1);
    else if (Math.sign(a) !== Math.sign(b) && b !== 0) {
      const u = fx(x1) + ((fx(x2) - fx(x1)) * a) / (a - b);
      out.push(iL(logx)(u));
    }
  }
  if (P.length && fy(P[P.length - 1][1]) === t0) out.push(P[P.length - 1][0]);
  return dedupe(out, 1e-12);
}

/* ---------------- regressions ---------------- */

function solve(A, b) {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    [M[c], M[piv]] = [M[piv], M[c]];
    if (Math.abs(M[c][c]) < 1e-300) return null;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}
function polyfit(xs, ys, deg) {
  // least squares, centred and scaled x for conditioning
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const sx = Math.max(...xs.map((x) => Math.abs(x - mx))) || 1;
  const u = xs.map((x) => (x - mx) / sx);
  const A = Array.from({ length: deg + 1 }, (_, i) => Array.from({ length: deg + 1 }, (_, j) => u.reduce((s, v) => s + v ** (i + j), 0)));
  const b = Array.from({ length: deg + 1 }, (_, i) => u.reduce((s, v, k) => s + ys[k] * v ** i, 0));
  const cu = solve(A, b);
  if (!cu) return null;
  // back to coefficients in x: expand Σ cu_i ((x - mx)/sx)^i
  const c = Array(deg + 1).fill(0);
  for (let i = 0; i <= deg; i++) {
    for (let k = 0; k <= i; k++) {
      const binom = fact(i) / (fact(k) * fact(i - k));
      c[k] += cu[i] * binom * (-mx) ** (i - k) / sx ** i;
    }
  }
  return c;
}
function fact(n) { let r = 1; for (let k = 2; k <= n; k++) r *= k; return r; }
const fmt = (v) => {
  const s = Math.abs(v) >= 1e5 || (Math.abs(v) < 1e-3 && v !== 0) ? v.toExponential(4) : String(+v.toPrecision(6));
  return s;
};

export const FIT_MODELS = ['linear', 'poly2', 'poly3', 'poly4', 'exp', 'log', 'power', 'spline'];

/**
 * Fit `model` to points [[x, y]…]: { f, expr (GeoGebra-style), coef, r2 }.
 * exp: y = a·e^(b·x); log: y = a + b·ln(x); power: y = a·x^b.
 */
export function fit(points, model) {
  const P = points.filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
  const xs = P.map((p) => p[0]), ys = P.map((p) => p[1]);
  let f, expr, coef;
  if (model === 'linear' || /^poly\d$/.test(model)) {
    const deg = model === 'linear' ? 1 : +model.slice(4);
    if (P.length <= deg) throw new Error(`Hacen falta al menos ${deg + 1} puntos`);
    coef = polyfit(xs, ys, deg);
    if (!coef) throw new Error('No se pudo ajustar');
    f = (x) => coef.reduce((s, c, i) => s + c * x ** i, 0);
    expr = coef.map((c, i) => (i === 0 ? fmt(c) : `${c < 0 ? '- ' : '+ '}${fmt(Math.abs(c))}${i === 1 ? 'x' : `x^${i}`}`)).reverse().join(' ').replace(/^\+ /, '');
  } else if (model === 'exp') {
    const Q = P.filter(([, y]) => y > 0);
    if (Q.length < 2) throw new Error('El ajuste exponencial necesita y > 0');
    const [ln_a, b] = polyfit(Q.map((p) => p[0]), Q.map((p) => Math.log(p[1])), 1);
    const a = Math.exp(ln_a);
    coef = [a, b]; f = (x) => a * Math.exp(b * x); expr = `${fmt(a)}*exp(${fmt(b)}x)`;
  } else if (model === 'log') {
    const Q = P.filter(([x]) => x > 0);
    if (Q.length < 2) throw new Error('El ajuste logarítmico necesita x > 0');
    const [a, b] = polyfit(Q.map((p) => Math.log(p[0])), Q.map((p) => p[1]), 1);
    coef = [a, b]; f = (x) => a + b * Math.log(x); expr = `${fmt(a)} + ${fmt(b)}*ln(x)`;
  } else if (model === 'power') {
    const Q = P.filter(([x, y]) => x > 0 && y > 0);
    if (Q.length < 2) throw new Error('El ajuste potencial necesita x > 0 e y > 0');
    const [ln_a, b] = polyfit(Q.map((p) => Math.log(p[0])), Q.map((p) => Math.log(p[1])), 1);
    const a = Math.exp(ln_a);
    coef = [a, b]; f = (x) => a * x ** b; expr = `${fmt(a)}*x^${fmt(b)}`;
  } else if (model === 'spline') {
    f = seriesFunction(P, { method: 'spline' }); coef = []; expr = 'spline';
  } else throw new Error(`Modelo desconocido: ${model}`);
  const mean = ys.reduce((a, b) => a + b, 0) / (ys.length || 1);
  const ssTot = ys.reduce((s, y) => s + (y - mean) ** 2, 0);
  const ssRes = P.reduce((s, [x, y]) => s + (y - f(x)) ** 2, 0);
  return { f, expr, coef, r2: ssTot > 0 ? 1 - ssRes / ssTot : 1 };
}

/* ---------------- families (abacus) ---------------- */

/**
 * y at x for a parameter value `p` that may not be drawn, from the curves
 * of a family: [{ p, f (y of x) }]. Across the parameter, a natural spline
 * through every curve's y (the trend of the whole family, not just the two
 * neighbours); linear with two curves. In the axes' scale (logy) and, if
 * asked, in log of the parameter. Out of the drawn range: null with a reason
 * unless `extrapolate`.
 *
 * Returns { y, spread } — spread: how much the answer changes between a
 * linear and a spline interpolation, a measure of the interpolation's own
 * uncertainty (0 on a drawn curve).
 */
export function familyValue(curves, x, p, { logy = false, logp = false, extrapolate = false } = {}) {
  const rows = curves.map((c) => ({ p: c.p, y: c.f(x) })).filter((r) => Number.isFinite(r.p) && Number.isFinite(r.y) && (!logy || r.y > 0)).sort((a, b) => a.p - b.p);
  if (!rows.length) return { y: null, why: 'Ninguna curva de la familia llega a ese x.' };
  const lp = L(logp), ly = L(logy);
  const ps = rows.map((r) => lp(r.p)), ys = rows.map((r) => ly(r.y));
  const u = lp(p);
  const exact = rows.find((r) => r.p === p);
  if (exact) return { y: exact.y, spread: 0 };
  if (u < ps[0] || u > ps[ps.length - 1]) {
    if (!extrapolate) return { y: null, why: `El parámetro ${p} queda fuera de las curvas dibujadas (${rows[0].p} a ${rows[rows.length - 1].p}): no se extrapola.` };
    const k = u < ps[0] ? 0 : ps.length - 2;
    const yv = ys[k] + ((ys[k + 1] - ys[k]) * (u - ps[k])) / (ps[k + 1] - ps[k]);
    return { y: iL(logy)(yv), spread: Math.abs(iL(logy)(yv) - rows[u < ps[0] ? 0 : rows.length - 1].y), extrapolated: true };
  }
  if (rows.length === 1) return { y: null, why: 'Con una sola curva no se puede interpolar el parámetro.' };
  const lin = linearInterp(ps, ys)(u);
  const spl = rows.length >= 3 ? notAKnotSpline(ps, ys)(u) : lin;
  return { y: iL(logy)(spl), spread: Math.abs(iL(logy)(spl) - iL(logy)(lin)) };
}

/* ---------------- numbers for people ---------------- */

/** `v ± u` with as many decimals as the uncertainty allows (two significant
 *  digits of u), decimal comma optional. */
export function withUncertainty(v, u, comma = false) {
  if (!Number.isFinite(v)) return '—';
  const c = (s) => (comma ? s.replace('.', ',') : s);
  if (!(u > 0)) return c(String(+v.toPrecision(6)));
  const e = Math.floor(Math.log10(u)) - 1;
  const d = Math.max(0, -e);
  return `${c(v.toFixed(d))} ± ${c(u.toFixed(d))}`;
}

/** «Nice» tick values for an axis from a to b (about `n` of them). */
export function niceTicks(a, b, n = 7) {
  if (!(b > a)) return [];
  const raw = (b - a) / n;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw) || 10 * p;
  const out = [];
  for (let v = Math.ceil(a / step) * step; v <= b + step * 1e-9; v += step) out.push(+v.toPrecision(12));
  return out;
}
export function logTicks(a, b) {
  const out = [];
  for (let e = Math.floor(Math.log10(a)); e <= Math.ceil(Math.log10(b)); e++) {
    for (const m of [1, 2, 3, 4, 5, 6, 7, 8, 9]) { const v = m * 10 ** e; if (v >= a && v <= b) out.push({ v, major: m === 1 }); }
  }
  return out;
}
