// Python completion that understands the code around the cursor, with or
// without a kernel.
//
// jedi (in the kernel) is the best source when the kernel is running; this
// module is what answers when it is not — and what ranks either way. It reads
// the cells above the cursor and the current one and knows:
//   - what is imported and under which name (np → numpy, plt → pyplot…),
//   - the variables, functions and classes defined, where, and how much they
//     are used, and roughly of what type (df = pd.DataFrame(…) → a DataFrame),
//   - which call the cursor is in, so inside print(▮) the variables come first
//     and inside plt.plot(x, y, ▮) so do `label=`, `color=`…
// Everything is ranked by how likely it is to be wanted next (ac-rank.js).

import { snippetCompletion } from '@codemirror/autocomplete';
import { learnedBoost, usageBoost, clampBoost } from './ac-rank.js';
import { t } from '../core/i18n.js';

/* ---------- what Python and its usual libraries offer, most used first ---------- */

// Builtins with a prior: the bigger, the more often it is the one wanted.
const BUILTINS = {
  print: 30, len: 26, range: 26, round: 22, sum: 20, max: 20, min: 20, abs: 18, enumerate: 18,
  zip: 16, sorted: 14, list: 14, dict: 14, str: 14, int: 14, float: 14, isinstance: 10, open: 10,
  format: 8, tuple: 8, set: 8, bool: 6, map: 6, filter: 5, any: 6, all: 6, reversed: 5, type: 6,
  input: 3, repr: 3, divmod: 3, pow: 4, hasattr: 4, getattr: 4, setattr: 2, iter: 2, next: 3,
  complex: 2, chr: 2, ord: 2, hex: 2, bin: 2, id: 1, vars: 1, dir: 2, help: 1, super: 4, object: 2,
  Exception: 4, ValueError: 4, TypeError: 3, KeyError: 2, IndexError: 2, ZeroDivisionError: 2,
};
const KEYWORDS = ['return', 'in', 'not', 'and', 'or', 'is', 'else', 'elif', 'pass', 'break', 'continue',
  'raise', 'yield', 'assert', 'del', 'global', 'nonlocal', 'async', 'await', 'except', 'finally', 'as'];
const CONSTS = { None: 10, True: 12, False: 12 };

// Members of the modules a calculation report uses, in order of use.
const MODULES = {
  numpy: 'array linspace arange zeros ones sqrt pi sin cos tan exp log log10 abs sum mean max min round '
    + 'deg2rad rad2deg radians degrees interp polyfit polyval std where cumsum diff concatenate stack '
    + 'meshgrid full empty eye dot cross transpose reshape argmax argmin clip floor ceil isnan nan inf '
    + 'arcsin arccos arctan arctan2 power maximum minimum sort unique trapz gradient vstack hstack '
    + 'loadtxt savetxt random linalg ndarray float64 int64 median percentile prod e',
  pandas: 'DataFrame read_excel read_csv Series concat merge to_numeric date_range to_datetime pivot_table '
    + 'read_json isna notna cut qcut Timestamp NA ExcelWriter Index MultiIndex read_clipboard',
  'matplotlib.pyplot': 'plot subplots figure show xlabel ylabel title legend grid savefig scatter bar '
    + 'tight_layout xlim ylim axhline axvline fill_between text annotate hist pie errorbar step '
    + 'semilogx semilogy loglog xticks yticks close gca gcf subplot colorbar imshow contour contourf '
    + 'boxplot twinx suptitle rcParams style cm',
  math: 'sqrt pi sin cos tan radians degrees exp log log10 floor ceil atan2 asin acos atan e hypot fabs '
    + 'isclose inf nan factorial pow tau isnan gcd comb',
  pyx: 'figtex tabletex figure tex texesc',
  'handcalcs': 'render handcalc',
  'scipy': 'optimize integrate interpolate stats linalg signal constants',
  'sympy': 'symbols solve Symbol simplify diff integrate Eq expand factor latex sqrt pi Rational lambdify',
  'pint': 'UnitRegistry Quantity',
  'forallpeople': 'environment',
  os: 'path listdir getcwd makedirs environ remove rename walk sep',
  'os.path': 'join exists basename dirname splitext isfile isdir abspath getsize',
  re: 'sub findall search match compile split IGNORECASE fullmatch',
  json: 'load loads dump dumps',
  datetime: 'datetime date timedelta time timezone',
  random: 'random randint choice uniform shuffle seed sample gauss',
  statistics: 'mean median stdev variance mode',
};

// Methods and attributes of the types the inference recognises.
const TYPES = {
  DataFrame: 'head loc iloc columns index plot describe to_excel to_csv groupby sort_values sum mean max min '
    + 'apply round copy drop rename set_index reset_index merge fillna dropna shape values at iat query '
    + 'tail T to_latex to_numpy astype pivot_table iterrows itertuples items cumsum diff idxmax idxmin '
    + 'nlargest nsmallest unique value_counts isna notna std median count agg transform dtypes info',
  Series: 'sum mean max min plot values index round apply idxmax idxmin to_numpy astype cumsum diff '
    + 'value_counts unique std median count head tail sort_values iloc loc at map fillna dropna name',
  ndarray: 'shape sum mean max min round reshape T tolist size ndim dtype argmax argmin cumsum std '
    + 'copy flatten astype dot clip sort any all prod',
  Axes: 'plot set_xlabel set_ylabel set_title legend grid scatter bar set_xlim set_ylim axhline axvline '
    + 'fill_between text annotate hist twinx set_xticks set_yticks set_aspect errorbar step pie '
    + 'tick_params invert_yaxis set_xscale set_yscale imshow contour contourf boxplot spines',
  Figure: 'savefig tight_layout suptitle add_subplot subplots_adjust set_size_inches colorbar axes legend',
  str: 'format replace split join strip upper lower startswith endswith find count title capitalize '
    + 'splitlines lstrip rstrip zfill center isdigit encode partition',
  list: 'append extend insert remove pop index count sort reverse copy clear',
  dict: 'items keys values get update pop setdefault copy clear',
  set: 'add remove discard union intersection difference update pop clear',
  int: 'bit_length to_bytes', float: 'is_integer as_integer_ratio hex',
};

// Keyword arguments, in order of use, of the calls people make most often.
const KWARGS = {
  print: 'sep end file flush',
  round: 'ndigits', sorted: 'key reverse', open: 'mode encoding newline', max: 'key default', min: 'key default',
  enumerate: 'start', range: '', zip: 'strict', sum: 'start', 'str.format': '',
  'numpy.linspace': 'num endpoint dtype', 'numpy.arange': 'step dtype', 'numpy.round': 'decimals',
  'numpy.array': 'dtype', 'numpy.zeros': 'dtype', 'numpy.interp': 'left right', 'numpy.loadtxt': 'delimiter skiprows usecols',
  'numpy.polyfit': 'deg full', 'numpy.sum': 'axis', 'numpy.mean': 'axis', 'numpy.max': 'axis', 'numpy.min': 'axis',
  'matplotlib.pyplot.plot': 'label color linewidth linestyle marker markersize alpha zorder',
  'matplotlib.pyplot.subplots': 'nrows ncols figsize sharex sharey dpi constrained_layout',
  'matplotlib.pyplot.figure': 'figsize dpi', 'matplotlib.pyplot.savefig': 'dpi bbox_inches transparent',
  'matplotlib.pyplot.legend': 'loc frameon fontsize ncol title', 'matplotlib.pyplot.grid': 'visible which alpha linestyle',
  'matplotlib.pyplot.scatter': 'c s marker label alpha cmap', 'matplotlib.pyplot.bar': 'width color label align edgecolor',
  'matplotlib.pyplot.xlabel': 'fontsize', 'matplotlib.pyplot.ylabel': 'fontsize', 'matplotlib.pyplot.title': 'fontsize loc',
  'matplotlib.pyplot.axhline': 'color linestyle linewidth label', 'matplotlib.pyplot.axvline': 'color linestyle linewidth label',
  'matplotlib.pyplot.fill_between': 'alpha color label where', 'matplotlib.pyplot.text': 'fontsize ha va color',
  'matplotlib.pyplot.hist': 'bins color alpha label density', 'matplotlib.pyplot.annotate': 'xy xytext arrowprops fontsize',
  'Axes.plot': 'label color linewidth linestyle marker markersize alpha', 'Axes.legend': 'loc frameon fontsize ncol',
  'Axes.scatter': 'c s marker label alpha', 'Axes.bar': 'width color label', 'Axes.set_xlabel': 'fontsize',
  'Axes.set_ylabel': 'fontsize', 'Axes.set_title': 'fontsize loc', 'Axes.grid': 'visible which alpha linestyle',
  'Axes.fill_between': 'alpha color label', 'Axes.axhline': 'color linestyle linewidth', 'Axes.axvline': 'color linestyle linewidth',
  'Figure.savefig': 'dpi bbox_inches transparent',
  'pandas.DataFrame': 'data index columns dtype', 'pandas.Series': 'data index name dtype',
  'pandas.read_excel': 'sheet_name header usecols index_col skiprows nrows decimal',
  'pandas.read_csv': 'sep header index_col usecols decimal encoding skiprows nrows names',
  'pandas.concat': 'axis ignore_index keys', 'pandas.merge': 'on how left_on right_on',
  'DataFrame.plot': 'x y kind ax label title figsize grid legend color', 'DataFrame.to_excel': 'sheet_name index',
  'DataFrame.to_csv': 'index sep', 'DataFrame.sort_values': 'by ascending', 'DataFrame.groupby': 'by as_index',
  'DataFrame.round': 'decimals', 'DataFrame.drop': 'columns index axis', 'DataFrame.rename': 'columns index',
  'DataFrame.set_index': 'drop', 'DataFrame.reset_index': 'drop', 'DataFrame.to_latex': 'index float_format caption label',
  'DataFrame.fillna': 'value method', 'DataFrame.apply': 'axis', 'DataFrame.sum': 'axis', 'DataFrame.mean': 'axis',
  'Series.plot': 'kind ax label color title', 'Series.round': 'decimals',
  'pyx.figtex': 'caption label width fig dpi placement', 'pyx.tabletex': 'caption label prec index placement',
  'pyx.figure': 'fig dpi', 'pyx.tex': 'prec env index',
};
const words = (s) => (s ? s.split(/\s+/).filter(Boolean) : []);

/* ---------- reading the code ---------- */

const ID = /[A-Za-z_]\w*/g;

/** The type an assignment's right side most likely has (or null). */
function typeOf(rhs, imports, vars) {
  const r = rhs.trim();
  const call = /^([A-Za-z_][\w.]*)\s*\(/.exec(r);
  if (call) {
    const full = resolve(call[1], imports, vars);
    if (/^pandas\.(DataFrame|read_excel|read_csv|read_json|concat|merge|pivot_table)$/.test(full)) return 'DataFrame';
    if (/^pandas\.Series$/.test(full)) return 'Series';
    if (/^numpy\.(array|linspace|arange|zeros|ones|full|empty|eye|sqrt|sin|cos|exp|log|abs|where|cumsum|diff|concatenate|stack|vstack|hstack|meshgrid|loadtxt|interp|polyval|clip|radians|deg2rad|round|unique|sort)$/.test(full)) return 'ndarray';
    if (/^matplotlib\.pyplot\.figure$/.test(full)) return 'Figure';
    if (/^matplotlib\.pyplot\.(gca|subplot)$/.test(full)) return 'Axes';
    if (/^(str|repr|format)$/.test(full)) return 'str';
    if (/^(list|sorted)$/.test(full)) return 'list';
    if (full === 'dict') return 'dict';
    if (full === 'set') return 'set';
    if (/^(int|len|round)$/.test(full)) return 'int';
    if (full === 'float') return 'float';
    // df.head(), df.copy(), df.sort_values(…) keep being DataFrames
    const dot = /^([A-Za-z_]\w*)\.(\w+)\s*\(/.exec(r);
    if (dot && vars.has(dot[1])) {
      const t = vars.get(dot[1]).type;
      if (t === 'DataFrame' && /^(head|tail|copy|sort_values|drop|rename|set_index|reset_index|round|fillna|dropna|query|apply|merge|groupby|describe|astype|loc|iloc)$/.test(dot[2])) return 'DataFrame';
      if (t === 'ndarray' && /^(copy|reshape|round|flatten|astype|clip)$/.test(dot[2])) return 'ndarray';
      if (t === 'str' && /^(format|replace|strip|upper|lower|title|capitalize|lstrip|rstrip|zfill)$/.test(dot[2])) return 'str';
      if (t === 'str' && dot[2] === 'split') return 'list';
    }
    return null;
  }
  // df["col"] → Series
  const idx = /^([A-Za-z_]\w*)\s*\[\s*['"][^'"]*['"]\s*\]$/.exec(r);
  if (idx && vars.has(idx[1]) && vars.get(idx[1]).type === 'DataFrame') return 'Series';
  if (/^[rbuf]*['"]/.test(r)) return 'str';
  if (/^\[/.test(r)) return 'list';
  if (/^\{\s*\}$/.test(r) || /^\{[^}]*:/.test(r)) return 'dict';
  if (/^\{/.test(r)) return 'set';
  if (/^-?\d+$/.test(r)) return 'int';
  if (/^-?[\d.]+(e-?\d+)?$/.test(r)) return 'float';
  return null;
}

/** `np.linspace` → `numpy.linspace`, `ax.plot` → `Axes.plot`. */
function resolve(dotted, imports, vars) {
  const parts = dotted.split('.');
  const head = parts[0];
  if (imports.has(head)) return [imports.get(head), ...parts.slice(1)].join('.');
  if (vars && vars.has(head) && vars.get(head).type && parts.length > 1) return [vars.get(head).type, ...parts.slice(1)].join('.');
  return dotted;
}

/**
 * Everything the cursor can see: imports, names with where they were defined
 * and how often used, defs with their parameters.
 * `code` is the cells up to and including the current one; `curStart` is the
 * line (0-based) where the current cell starts, `curLine` the cursor's line.
 */
export function analyzeScope(code, curStart = 0, curLine = Infinity) {
  const imports = new Map(); // alias -> module
  const vars = new Map(); // name -> { line, type, kind, params }
  const uses = new Map();
  const lines = code.split('\n');
  const define = (name, line, extra = {}) => {
    if (!/^[A-Za-z_]\w*$/.test(name) || name === '_') return;
    const old = vars.get(name);
    // The definition nearest ABOVE the cursor wins (a later one may not exist yet).
    if (line > curLine && old) return;
    vars.set(name, { kind: 'variable', type: null, ...(old || {}), line, ...extra });
  };
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const ln = raw.replace(/#.*$/, '');
    if (!ln.trim()) continue;
    let m;
    if ((m = /^\s*import\s+(.+)$/.exec(ln))) {
      for (const part of m[1].split(',')) {
        const mm = /^\s*([\w.]+)(?:\s+as\s+(\w+))?\s*$/.exec(part);
        if (!mm) continue;
        const alias = mm[2] || mm[1].split('.')[0];
        imports.set(alias, mm[2] ? mm[1] : mm[1].split('.')[0]);
        define(alias, i, { kind: 'module' });
      }
    } else if ((m = /^\s*from\s+([\w.]+)\s+import\s+\(?(.+?)\)?\s*$/.exec(ln))) {
      for (const part of m[2].split(',')) {
        const mm = /^\s*(\w+)(?:\s+as\s+(\w+))?\s*$/.exec(part);
        if (!mm || mm[1] === '*') continue;
        const alias = mm[2] || mm[1];
        const full = m[1] + '.' + mm[1];
        // `from matplotlib import pyplot as plt` is a module too
        if (MODULES[full]) imports.set(alias, full);
        define(alias, i, { kind: MODULES[full] ? 'module' : (/^[A-Z]/.test(mm[1]) ? 'class' : 'function'), from: full });
      }
    } else if ((m = /^\s*(?:async\s+)?def\s+(\w+)\s*\(([^)]*)\)?/.exec(ln))) {
      const params = m[2].split(',').map((p) => p.trim().replace(/[:=].*$/, '').replace(/^\*+/, '').trim())
        .filter((p) => p && p !== 'self' && p !== '/' && p !== '*');
      define(m[1], i, { kind: 'function', params });
      // Its parameters are names inside its body only: from the def to the
      // last line indented deeper than it.
      const ind = raw.match(/^\s*/)[0].length;
      let end = i;
      for (let j = i + 1; j < lines.length; j++) {
        if (!lines[j].trim()) continue;
        if (lines[j].match(/^\s*/)[0].length <= ind) break;
        end = j;
      }
      if (curLine > i && curLine <= end + 1) for (const p of params) define(p, i, { kind: 'variable', local: true });
    } else if ((m = /^\s*class\s+(\w+)/.exec(ln))) {
      define(m[1], i, { kind: 'class' });
    } else if ((m = /^\s*for\s+(.+?)\s+in\s+/.exec(ln))) {
      for (const n of m[1].replace(/[()]/g, '').split(',')) define(n.trim(), i);
    } else if ((m = /^\s*with\s+.+\s+as\s+(\w+)/.exec(ln))) {
      define(m[1], i);
    } else if ((m = /^\s*([A-Za-z_][\w\s,()[\]]*?)\s*(?:[+\-*/%]|\/\/|\*\*)?=(?!=)\s*(.*)$/.exec(ln)) && !/^\s*(if|elif|while|return|assert)\b/.test(ln)) {
      const lhs = m[1].replace(/[()[\]]/g, '').split(',').map((s) => s.trim()).filter(Boolean);
      const rhs = m[2];
      // fig, ax = plt.subplots(…)
      if (lhs.length === 2 && /\bsubplots\s*\(/.test(rhs)) {
        define(lhs[0], i, { type: 'Figure' });
        define(lhs[1], i, { type: /subplots\s*\(\s*(\d+\s*,\s*\d+|nrows|ncols)/.test(rhs) && !/subplots\s*\(\s*1\s*,\s*1/.test(rhs) ? 'ndarray' : 'Axes' });
      } else if (lhs.length === 1 && /^[A-Za-z_]\w*$/.test(lhs[0])) {
        define(lhs[0], i, { type: typeOf(rhs, imports, vars) });
      } else {
        for (const n of lhs) define(n, i);
      }
    }
    ID.lastIndex = 0;
    let x;
    while ((x = ID.exec(ln))) uses.set(x[0], (uses.get(x[0]) || 0) + 1);
  }
  return { imports, vars, uses, curStart, curLine };
}

/* ---------- where the cursor is ---------- */

/**
 * The call the cursor is inside, if any: { callee, args: [kwargs already
 * given], inValue } — `inValue` when right after `name=`.
 * Looks back across the lines of the statement (a call can span lines).
 */
export function callContext(textBefore) {
  let depth = 0;
  let inStr = null;
  // walk backwards, skipping strings roughly
  for (let i = textBefore.length - 1; i >= 0; i--) {
    const ch = textBefore[i];
    if (inStr) { if (ch === inStr && textBefore[i - 1] !== '\\') inStr = null; continue; }
    if (ch === '"' || ch === "'") { inStr = ch; continue; }
    if (ch === ')' || ch === ']' || ch === '}') depth++;
    else if (ch === '[' || ch === '{') { if (depth === 0) return null; depth--; }
    else if (ch === '(') {
      if (depth > 0) { depth--; continue; }
      const head = /([A-Za-z_][\w.]*)\s*$/.exec(textBefore.slice(0, i));
      if (!head) return null;
      const callee = head[1];
      // `if (a > b` and the like: inside parentheses, but not a call.
      if (/^(if|elif|while|for|return|and|or|not|in|is|assert|yield|else|lambda)$/.test(callee)) return { callee: '', given: new Set(), inValue: false, argIndex: 0 };
      // a definition's own parameters are not a call
      if (/\b(def|class)\s+[\w.]*$/.test(textBefore.slice(0, i))) return null;
      const inside = textBefore.slice(i + 1);
      const given = new Set();
      let m;
      const re = /(?:^|,)\s*(\w+)\s*=(?!=)/g;
      while ((m = re.exec(inside))) given.add(m[1]);
      const inValue = /(?:^|,)\s*\w+\s*=\s*\w*$/.test(inside);
      const argIndex = (inside.match(/,/g) || []).length;
      return { callee, given, inValue, argIndex };
    } else if (ch === '\n' && depth === 0 && !/[,(\\]\s*$/.test(textBefore.slice(0, i))) {
      return null;
    }
  }
  return null;
}

/* ---------- the options ---------- */

const fn = (label, detail, boost, type = 'function') =>
  snippetCompletion(`${label}(\${})`, { label, detail, type, boost: clampBoost(boost) });
const plain = (label, detail, boost, type = 'variable') => ({ label, detail, type, boost: clampBoost(boost) });

function nameOption(name, info, scope, ctx) {
  const n = scope.uses.get(name) || 0;
  // Nearer the cursor = more likely: same cell, then the lines just above.
  const dist = Math.max(0, scope.curLine - info.line);
  const near = info.line >= scope.curStart ? 14 : dist < 40 ? 8 : dist < 200 ? 4 : 0;
  let b = 30 + usageBoost(n) + near + learnedBoost('py', name);
    const detail = info.type || (info.kind === 'module' ? (scope.imports.get(name) || t('módulo', 'module')) : info.from || info.kind);
  if (ctx && ctx.inCall && info.kind === 'module') b -= 15;
  if (info.kind === 'function' || info.kind === 'class') return fn(name, detail, b, info.kind);
  return plain(name, detail, b, info.kind === 'module' ? 'namespace' : 'variable');
}

/** Members after a dot: `np.`, `df.`, `ax.`, `"x".` … (null: unknown). */
export function memberOptions(base, scope) {
  let list = null, detail = '';
  const full = resolve(base, scope.imports, scope.vars);
  if (MODULES[full]) { list = words(MODULES[full]); detail = full; }
  else if (scope.vars.has(base) && scope.vars.get(base).type && TYPES[scope.vars.get(base).type]) {
    detail = scope.vars.get(base).type;
    list = words(TYPES[detail]);
  } else if (/^[rbuf]*['"].*['"]$/.test(base)) { list = words(TYPES.str); detail = 'str'; }
  if (!list) return null;
  const ATTR = /^(shape|columns|index|values|T|size|ndim|dtype|dtypes|loc|iloc|at|iat|pi|e|inf|nan|tau|rcParams|cm|style|spines|path|environ|sep|name|NA|IGNORECASE|axes|linalg|random|optimize|integrate|interpolate|stats|signal|constants)$/;
  return list.map((m, i) => {
    const b = 26 - Math.min(24, i * 0.6) + learnedBoost('py', m);
    const isClass = /^[A-Z]/.test(m) && !ATTR.test(m);
    return ATTR.test(m) ? plain(m, detail, b, 'property') : fn(m, detail, b, isClass ? 'class' : 'method');
  });
}

/** Keyword arguments for the call the cursor is in. */
function kwargOptions(ctx, scope) {
  const full = resolve(ctx.callee, scope.imports, scope.vars);
  let list = KWARGS[full];
  if (list == null) {
    const own = scope.vars.get(ctx.callee);
    if (own && own.params) list = own.params.join(' ');
  }
  // from x import y: `figtex(` is pyx.figtex
  if (list == null && scope.vars.has(ctx.callee) && scope.vars.get(ctx.callee).from) list = KWARGS[scope.vars.get(ctx.callee).from];
  if (!list) return [];
  // With the positional arguments given (plt.plot(x, y, ▮), the keywords are
  // what comes next; on the first argument, a variable usually is.
  const lift = ctx.argIndex >= 2 ? 24 : ctx.argIndex === 1 ? 10 : 0;
  return words(list).filter((k) => !ctx.given.has(k)).map((k, i) =>
    ({ label: k + '=', type: 'property', detail: t('argumento', 'argument'), boost: clampBoost(34 + lift - i * 1.5 + learnedBoost('py', k + '=')) }));
}

/**
 * Static completions for Python.
 * `before` is the text of the current line up to the cursor; `stmtBefore` the
 * statement (which may begin lines above); `word` the identifier being typed.
 */
export function staticPython({ scope, before, stmtBefore, word, snippets = [] }) {
  // After a dot: members.
  const dot = /([A-Za-z_][\w.]*|[rbuf]*'[^']*'|[rbuf]*"[^"]*")\.(\w*)$/.exec(before);
  if (dot) {
    const opts = memberOptions(dot[1], scope);
    return opts ? { typed: dot[2], options: opts } : null;
  }
  const ctx = callContext(stmtBefore);
  const atStatementStart = before.trim() === (word || '');
  const out = [];
  const seen = new Set();
  const add = (o) => { if (!seen.has(o.label)) { seen.add(o.label); out.push(o); } };

  if (ctx && !ctx.inValue) for (const o of kwargOptions(ctx, scope)) add(o);
  for (const [name, info] of scope.vars) add(nameOption(name, info, scope, ctx ? { inCall: true } : null));
  for (const [b, p] of Object.entries(BUILTINS)) {
    const boost = p * 0.8 + learnedBoost('py', b) - (ctx ? 4 : 0);
    add(/^[A-Z]/.test(b) && /Error|Exception/.test(b) ? fn(b, t('excepción', 'exception'), boost - 6, 'class') : fn(b, 'builtin', boost));
  }
  for (const [c, p] of Object.entries(CONSTS)) add(plain(c, '', p + learnedBoost('py', c), 'keyword'));
  if (!ctx) {
    for (const k of KEYWORDS) add(plain(k, '', 2 + learnedBoost('py', k), 'keyword'));
    // Snippets (for, if, def…) where a statement can start; low otherwise.
    for (const s of snippets) add({ ...s, boost: clampBoost(atStatementStart ? 12 + learnedBoost('py', s.label) : -30) });
  } else {
    add(plain('lambda', '', 2, 'keyword'));
    add(plain('not', '', 2, 'keyword'));
  }
  return { typed: word || '', options: out };
}

/** Re-rank options from jedi with what we know of the code and of the person. */
export function rankJedi(options, scope, ctx) {
  const extra = ctx && !ctx.inValue ? kwargOptions(ctx, scope) : [];
  const have = new Set(options.map((o) => o.label));
  const ranked = options.map((o) => {
    const name = o.label.replace(/=$/, '');
    let b = o.boost || 0;
    const info = scope.vars.get(name);
    if (info) b = Math.max(b, nameOption(name, info, scope, ctx ? { inCall: true } : null).boost || 0);
    else if (BUILTINS[name]) b += BUILTINS[name] * 0.5;
    if (o.label.endsWith('=')) b = Math.max(b, 34);
    if (name.startsWith('__')) b -= 30;
    else if (name.startsWith('_')) b -= 12;
    b += learnedBoost('py', o.label);
    return { ...o, boost: clampBoost(b) };
  });
  for (const e of extra) if (!have.has(e.label)) ranked.push(e);
  return ranked;
}
