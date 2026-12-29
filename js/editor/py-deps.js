// What a Python cell DEFINES and what it READS — the input to the dependency
// graph (dep-plan.js). The idea is marimo's: if we know which names each cell
// produces and consumes, editing one cell only has to re-run that cell and the
// cells downstream of it, instead of everything below it.
//
// The analysis is static, over the lezer-python tree CodeMirror already ships,
// so it runs in the editor while the kernel is busy and costs well under a
// millisecond per cell. It is deliberately CONSERVATIVE: every construct it
// cannot reason about precisely makes the cell `opaque`, and one opaque cell
// switches the planner back to the old, exact rule (re-run from the first
// changed cell). Getting this wrong can only cost speed, never a wrong number:
// a missed dependency is the one thing the planner cannot recover from, so
// whenever there is doubt, a name counts as read and as written.
//
// Python scoping, as far as it matters here:
//   * module level (the cell's top level): assignments, imports, def, class,
//     for targets, `with … as`, `except … as`, `del` and `:=` define names;
//   * a function's locals are decided statically (any assignment in its body),
//     so a function body's free names are globals read when it is called —
//     they count as reads of the cell that defines it;
//   * class bodies run at definition time, methods skip the class scope;
//   * comprehensions have their own scope, but `:=` inside binds outside.
//
// Besides plain names, mutations are recorded so the planner can tell
// `lst.append(1)` (which changes a list another cell built) from `lst[0]`:
//   strong  `x.a = …`, `x[i] = …`, `x.a += …`, `del x[i]`
//   method  `x.m(…)`  — resolved later (pure method? module? immutable value?)
//   arg     `f(x)`    — resolved later (builtin? library? user function?)
// A local that stands for a piece of a global (`for v in vigas: v.L = 5` in a
// function or a comprehension) counts as that global. Whether two GLOBAL
// names share an object is not guessed here: the kernel sees it and says so.

import { parser } from '@lezer/python';

const HANDCALCS_HEADER = /^\s*%%(render|tex)\b/;
// Builtins that reach into the namespace in ways no static reading can follow.
const OPAQUE_CALLS = new Set(['exec', 'eval', 'globals', 'locals', 'vars', '__import__', 'get_ipython']);
// What gives back pieces of the very objects it is given.
const PASS_THROUGH = new Set(['enumerate', 'zip', 'reversed', 'sorted', 'list', 'tuple', 'set', 'iter', 'filter', 'next', 'max', 'min']);
const PASS_METHODS = new Set(['values', 'items', 'get', 'setdefault']);

/**
 * @typedef {{kind:'strong', root:string}
 *   | {kind:'method', root:string, method:string, path:string[], temp:boolean, inplace:boolean}
 *   | {kind:'arg', root:string, callee:{kind:'name'|'member'|'complex', root:string|null, name:string|null, path:string[]}}
 *   | {kind:'out', root:string}} Mutation
 * @typedef {{defs:Set<string>, reads:Set<string>, imports:Map<string,string>,
 *   muts:Mutation[], ownMuts:Mutation[], calls:Call[], methods:Set<string>,
 *   fns:Map<string,{muts:Mutation[], calls:Call[], refs:Set<string>}>,
 *   opaque:string|false}} CellInfo
 * @typedef {{root:string, path:string[], name:string|null, temp:boolean, assign:boolean,
 *   key:string, text:string, varying:boolean}} Call  a call (or an assignment into
 *   an attribute): the planner picks the ones that configure a library
 */

const cache = new Map();
const CACHE_MAX = 2000;

/** Analyze one cell body. Memoized by its text. @returns {CellInfo} */
export function analyzePython(code) {
  const hit = cache.get(code);
  if (hit) return hit;
  let info;
  try {
    info = analyze(code);
  } catch (_) {
    info = emptyInfo();
    info.opaque = 'análisis';
  }
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(code, info);
  return info;
}

function emptyInfo() {
  return {
    defs: new Set(), reads: new Set(), imports: new Map(), muts: [], fns: new Map(), opaque: false,
    // Module-level names bound by an import, with WHAT they import
    // ("numpy", "math:sqrt"), and names bound any other way (assignment,
    // def, for, del…). A name only ever bound by the same import is the same
    // object in every cell: re-importing it changes nothing (dep-plan.js).
    binds: new Map(), plain: new Set(),
    // Modules star-imported at module level (`from math import *`).
    stars: [],
    // Changes to objects this same cell bound: nobody else's business unless
    // the kernel says another name holds the same object.
    ownMuts: [],
    calls: [],
    methods: new Set(), // methods the cell's classes define
  };
}

/* ---------------- IPython syntax ----------------
   A notebook cell is Python plus IPython's line syntax: `%magic …`, `!cmd`,
   `x = !cmd` and, on the first line, `%%cellmagic`. One such line used to
   make the whole cell — and so the whole document — unanalyzable, and every
   edit anywhere re-ran every cell from scratch. That is the price of
   `%matplotlib inline` at the top of a notebook: reading the 500 000-row CSV
   again after changing a plot title.

   The magics whose effect on the namespace is known are rewritten into the
   Python that has that effect (nothing, the statement they wrap, or the name
   they assign); every other magic still makes the cell opaque. Only lines
   that START a logical line are IPython syntax — `a\n% b` inside brackets is
   Python's modulo — so a small scanner tracks brackets, strings and line
   continuations first. */

// Line magics that never touch the namespace (display, environment of the
// interpreter, package installs).
const NOOP_LINE_MAGICS = new Set(['matplotlib', 'config', 'precision', 'xmode', 'pdb', 'autosave', 'who',
  'whos', 'lsmagic', 'pwd', 'pip', 'conda', 'mamba', 'quickref', 'magic', 'colors', 'pinfo', 'pinfo2',
  'page', 'tb', 'killbgscripts']);
// Line magics that run the Python statement they are given, in the namespace.
const STMT_LINE_MAGICS = new Set(['time', 'timeit', 'prun']);
// Cell magics whose body is Python run in the namespace.
const PY_CELL_MAGICS = new Set(['time', 'timeit', 'prun', 'capture']);
// Cell magics whose body is not Python run here at all (displayed, written
// to a file, or run by another program).
const FOREIGN_CELL_MAGICS = new Set(['html', 'HTML', 'latex', 'markdown', 'javascript', 'js', 'svg',
  'writefile', 'file', 'bash', 'sh', 'cmd', 'powershell', 'script', 'perl', 'ruby', 'python', 'python3']);
// Options of %time/%timeit/%prun (with their argument, when they take one).
const MAGIC_OPTS = /^(?:\s*-(?:[nrpsTDl]\s+\S+|[qotcl]))*\s*/;

/** For every line, whether it starts a logical line (not inside brackets, a
 *  triple-quoted string or a backslash continuation). */
function logicalStarts(lines) {
  const starts = [];
  let depth = 0;
  let triple = null; // '"""' or "'''" while inside one
  let cont = false;
  for (const ln of lines) {
    starts.push(depth === 0 && !triple && !cont);
    cont = false;
    let i = 0;
    while (i < ln.length) {
      if (triple) {
        const e = ln.indexOf(triple, i);
        if (e < 0) { i = ln.length; break; }
        i = e + 3;
        triple = null;
        continue;
      }
      const ch = ln[i];
      if (ch === '#') break;
      if (ch === '"' || ch === "'") {
        if (ln.startsWith(ch.repeat(3), i)) { triple = ch.repeat(3); i += 3; continue; }
        // A one-line string: skip to its closing quote (escapes honoured).
        let j = i + 1;
        while (j < ln.length && ln[j] !== ch) j += ln[j] === '\\' ? 2 : 1;
        i = j + 1;
        continue;
      }
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1);
      else if (ch === '\\' && i === ln.length - 1) cont = true;
      i++;
    }
  }
  return starts;
}

/**
 * The cell as plain Python, with IPython syntax replaced by its effect on the
 * namespace. `{ code, opaque, foreign }`: opaque = a reason when some line
 * cannot be accounted for; foreign = the body is not Python run here.
 */
function ipythonToPython(raw) {
  const lines = raw.split('\n');
  const starts = logicalStarts(lines);
  let opaque = false;
  let first = true; // the first non-blank line (where a cell magic may sit)
  let hcSeen = false;
  const out = lines.map((ln, idx) => {
    const t = ln.trim();
    const isFirst = first && t !== '';
    if (t !== '') first = false;
    if (!starts[idx]) return ln;
    const indent = ln.slice(0, ln.length - ln.trimStart().length);
    // Pyx's handcalcs header: it may follow setup lines (`import
    // handcalcs.render` above it), and only decides how the body is shown.
    if (!hcSeen && HANDCALCS_HEADER.test(ln)) { hcSeen = true; return ''; }
    let m;
    if (isFirst && (m = /^%%([A-Za-z_]\w*)\s*(.*)$/.exec(t))) {
      const [, name, args] = m;
      if (FOREIGN_CELL_MAGICS.has(name) && !/--(out|err|proc)\b/.test(args)) return { foreign: true };
      if (PY_CELL_MAGICS.has(name)) {
        if (name === 'capture') {
          // %%capture [--no-stdout --no-stderr --no-display] [var]
          const v = args.replace(/--?[\w-]+/g, '').trim();
          if (!v) return '';
          if (/^[A-Za-z_]\w*$/.test(v)) return `${v} = None`;
          opaque = 'magia de IPython';
          return '';
        }
        return '';
      }
      opaque = 'magia de IPython';
      return ln;
    }
    if (t.startsWith('!')) return `${indent}pass`;
    if ((m = /^%([A-Za-z_]\w*)(.*)$/.exec(t))) {
      const [, name, rest] = m;
      if (NOOP_LINE_MAGICS.has(name)) return `${indent}pass`;
      // `%env` / `%env NAME` only show; `%env NAME=valor` changes os.environ.
      const arg = rest.trim();
      if (name === 'env' && !arg.includes('=') && !/\s/.test(arg)) return `${indent}pass`;
      if (STMT_LINE_MAGICS.has(name)) {
        const stmt = rest.replace(MAGIC_OPTS, '');
        return stmt.trim() ? `${indent}${stmt.trim()}` : `${indent}pass`;
      }
      opaque = 'magia de IPython';
      return ln;
    }
    // `x = !cmd`, `x = %sx cmd`, `r = %timeit -o f()`: x is assigned.
    if ((m = /^([A-Za-z_]\w*)\s*=\s*([!%])\s*(\w*)(.*)$/.exec(t))) {
      const [, name, kind, magic, rest] = m;
      if (kind === '!' || ['sx', 'system'].includes(magic)) return `${indent}${name} = None`;
      if (STMT_LINE_MAGICS.has(magic)) {
        const stmt = rest.replace(MAGIC_OPTS, '').trim();
        return stmt ? `${indent}${name} = (${stmt})` : `${indent}${name} = None`;
      }
      opaque = 'magia de IPython';
      return ln;
    }
    if (t.startsWith('%')) { opaque = 'magia de IPython'; return ln; }
    return ln;
  });
  if (out.some((l) => l && typeof l === 'object')) return { code: '', opaque: false, foreign: true };
  return { code: out.join('\n'), opaque, foreign: false };
}

function analyze(raw) {
  const info = emptyInfo();
  const py = ipythonToPython(raw);
  if (py.foreign) return info; // %%html, %%writefile, %%bash…: nothing in the namespace
  if (py.opaque) { info.opaque = py.opaque; return info; }
  const code = py.code;
  const tree = parser.parse(code);
  let broken = false;
  tree.iterate({ enter: (n) => { if (n.type.isError) broken = true; } });
  if (broken) { info.opaque = 'error de sintaxis'; return info; }

  const text = (n) => code.slice(n.from, n.to);
  const kids = (n) => { const out = []; for (let c = n.firstChild; c; c = c.nextSibling) out.push(c); return out; };
  const isTok = (n, s) => n.name === s || (n.to - n.from === s.length && text(n) === s && !n.firstChild);

  // ---- scopes ----
  // module: {kind, bound:Set (unconditionally bound so far), cond:number}
  // function/class/comp: {kind, locals:Set, parent, fn (record of the
  //   module-level def/class this code belongs to, for its side effects)}
  const moduleScope = { kind: 'module', bound: new Set(), cond: 0 };

  /** Resolve a load. 'local' | 'module' (bound earlier in this cell) | 'free'. */
  function resolve(name, scope) {
    for (let s = scope; s; s = s.parent) {
      if (s.kind === 'module') return s.bound.has(name) ? 'module' : 'free';
      if (s.locals.has(name)) return 'local';
    }
    return 'free';
  }
  function fnOf(scope) {
    for (let s = scope; s; s = s.parent) if (s.fn) return s.fn;
    return null;
  }
  function load(name, scope, phase) {
    if (phase !== 'resolve') return;
    const r = resolve(name, scope);
    if (r === 'free') info.reads.add(name);
    const fn = fnOf(scope);
    if (fn && r !== 'local') fn.refs.add(name);
  }
  // What the import statement being walked binds the next stored name to
  // (null: the name is bound by something else).
  let importing = null;
  function store(name, scope, phase) {
    let s = scope;
    if (s.kind === 'module') {
      if (phase !== 'resolve') return;
      info.defs.add(name);
      if (importing !== null) {
        // Two DIFFERENT imports of one name in a cell: not one stable object.
        if (info.binds.has(name) && info.binds.get(name) !== importing) info.plain.add(name);
        info.binds.set(name, importing);
      } else info.plain.add(name);
      if (s.cond === 0) s.bound.add(name);
      return;
    }
    if (phase === 'collect') s.locals.add(name);
  }
  /** Record a mutation of the object `root` names, if that object can belong
   *  to ANOTHER cell: a free name at module level, or any module-level name
   *  from inside a function (calling it later mutates the shared object). */
  function mutate(m, scope, phase, seen = new Set()) {
    if (phase !== 'resolve' || !m.root || seen.has(m.root)) return;
    seen.add(m.root);
    const r = resolve(m.root, scope);
    if (r === 'local') {
      for (const root of originsOf(m.root, scope)) mutate({ ...m, root }, scope, phase, seen);
      return;
    }
    const fn = fnOf(scope);
    if (fn) { fn.muts.push(m); return; }
    // A module imported by this very cell still has state of its own (the
    // random number generator): calls on it matter to other cells.
    if (r === 'free' || info.imports.has(m.root)) info.muts.push(m);
    else info.ownMuts.push(m);
  }
  /** The names whose contents a local was taken from (see bindOrigin). */
  function originsOf(name, scope) {
    for (let s = scope; s && s.kind !== 'module'; s = s.parent) {
      if (s.locals.has(name)) return (s.origins && s.origins.get(name)) || [];
    }
    return [];
  }
  /** `target = value` or `for target in value`: when value is (a piece of)
   *  a name, changing the local changes what that name holds. */
  function bindOrigin(target, value, scope, phase) {
    if (phase !== 'collect' || scope.kind === 'module') return;
    const roots = rootsOf(value);
    if (!roots.length) return;
    if (!scope.origins) scope.origins = new Map();
    const visit = (n) => {
      if (n.name === 'VariableName') {
        const name = text(n);
        scope.origins.set(name, [...(scope.origins.get(name) || []), ...roots]);
      } else if (n.name !== 'MemberExpression') for (const c of kids(n)) visit(c);
    };
    visit(target);
  }
  function rootsOf(n) {
    if (n.name === 'TupleExpression' || n.name === 'ArrayExpression') return kids(n).flatMap(rootsOf);
    if (n.name === 'CallExpression') {
      const callee = n.firstChild;
      const args = kids(n).find((c) => c.name === 'ArgList');
      if (callee.name === 'VariableName') return PASS_THROUGH.has(text(callee)) && args ? kids(args).flatMap(rootsOf) : [];
      const last = callee.lastChild;
      if (callee.name !== 'MemberExpression' || !last || !PASS_METHODS.has(text(last))) return [];
      return rootsOf(callee.firstChild);
    }
    const ch = ['VariableName', 'MemberExpression', 'ParenthesizedExpression'].includes(n.name) ? chainOf(n) : null;
    return ch && !ch.temp ? [ch.root] : [];
  }

  /** Note a call, or an assignment into an attribute or item (`node`: the
   *  whole statement, `target`: what is assigned). */
  function noteCall(c, node, scope, phase, target = null) {
    if (phase !== 'resolve' || !c.root || resolve(c.root, scope) === 'local') return;
    const first = kids(target ? node : kids(node).find((k) => k.name === 'ArgList') || node)
      .find((k) => k.name === 'String');
    let varying = false;
    node.cursor().iterate((n) => {
      if (n.name !== 'VariableName' || varying) return;
      const name = text(n);
      const next = n.node.nextSibling;
      if (name === c.root || info.imports.has(name) || (next && next.name === 'AssignOp' && n.node.parent.name === 'ArgList')) return;
      varying = true;
    });
    const key = target ? text(target) : `${[c.root, ...c.path, c.name].join('.')}(${first ? text(first) : ''}`;
    (fnOf(scope) || info).calls.push({ ...c, assign: !!target, key, text: text(node), varying });
  }

  // ---- expressions ----
  /** The leftmost name of a member/subscript chain, its attribute path, and
   *  whether a call happens along the way (then the object is a temporary). */
  function chainOf(n) {
    const path = [];
    let temp = false;
    let cur = n;
    for (;;) {
      if (cur.name === 'VariableName') return { root: text(cur), path: path.reverse(), temp };
      if (cur.name === 'MemberExpression') {
        const k = kids(cur);
        const prop = k.find((c) => c.name === 'PropertyName');
        if (prop && k[k.length - 1] === prop) path.push(text(prop));
        cur = k[0];
        continue;
      }
      if (cur.name === 'CallExpression') { temp = true; cur = cur.firstChild; continue; }
      if (cur.name === 'ParenthesizedExpression') { const k = kids(cur).filter((c) => c.name !== '(' && c.name !== ')'); if (k.length !== 1) return null; cur = k[0]; continue; }
      return null;
    }
  }

  function walkArgs(argList, scope, phase, onArg) {
    const k = kids(argList);
    for (let i = 0; i < k.length; i++) {
      const c = k[i];
      if (c.name === '(' || c.name === ')' || c.name === ',' || c.name === '*' || c.name === '**' || isTok(c, '*') || isTok(c, '**')) continue;
      // keyword=value: the keyword is not a name being read.
      if (c.name === 'VariableName' && k[i + 1] && k[i + 1].name === 'AssignOp') {
        const kw = text(c);
        const val = k[i + 2];
        if (val) {
          walkExpr(val, scope, phase);
          if (onArg) onArg(val, kw);
        }
        i += 2;
        continue;
      }
      walkExpr(c, scope, phase);
      if (onArg) onArg(c, null);
    }
  }

  function walkCall(n, scope, phase) {
    const callee = n.firstChild;
    const args = kids(n).find((c) => c.name === 'ArgList');
    walkExpr(callee, scope, phase);
    let shape;
    if (callee.name === 'VariableName') {
      const name = text(callee);
      if (OPAQUE_CALLS.has(name) && resolve(name, scope) === 'free') info.opaque = `llamada a ${name}()`;
      shape = { kind: 'name', root: name, name, path: [] };
    } else if (callee.name === 'MemberExpression') {
      const ch = chainOf(callee);
      const k = kids(callee);
      const last = k[k.length - 1];
      if (ch && last && last.name === 'PropertyName') {
        shape = { kind: 'member', root: ch.root, name: text(last), path: ch.path.slice(0, -1), temp: ch.temp };
      } else shape = { kind: 'complex', root: ch ? ch.root : null, name: null, path: [] };
    } else shape = { kind: 'complex', root: null, name: null, path: [] };

    if (shape.kind !== 'complex') noteCall({ root: shape.root, path: shape.path, name: shape.name, temp: !!shape.temp }, n, scope, phase);

    let inplace = false;
    const outs = [];
    const argRoots = [];
    if (args) {
      walkArgs(args, scope, phase, (val, kw) => {
        if (kw === 'inplace' && text(val) === 'True') inplace = true;
        const ch = chainOf(val);
        const root = ch && !ch.temp ? ch.root : (val.name === 'VariableName' ? text(val) : null);
        if (kw === 'out' && root) outs.push(root);
        else if (root && kw !== 'inplace') argRoots.push(root);
      });
    }
    for (const root of outs) mutate({ kind: 'out', root }, scope, phase);
    if (shape.kind === 'member') {
      mutate({ kind: 'method', root: shape.root, method: shape.name, path: shape.path, temp: !!shape.temp, inplace }, scope, phase);
    }
    // Arguments handed to a function may be modified by it; whether that can
    // happen is decided by the planner, which knows what the callee is.
    for (const root of argRoots) mutate({ kind: 'arg', root, callee: { kind: shape.kind, root: shape.root, name: shape.name, path: shape.path } }, scope, phase);
  }

  function walkComprehension(n, scope, phase) {
    const comp = { kind: 'comp', locals: new Set(), parent: scope };
    const k = kids(n);
    // Targets: between each `for` and its `in`.
    const targetIdx = new Set();
    let firstIter = -1;
    for (let i = 0; i < k.length; i++) {
      if (isTok(k[i], 'for')) {
        let j = i + 1;
        while (j < k.length && !isTok(k[j], 'in')) { targetIdx.add(j); j++; }
        if (firstIter < 0) firstIter = j + 1;
        i = j;
      }
    }
    let last = [];
    for (let i = 0; i < k.length; i++) {
      if (targetIdx.has(i)) { walkTarget(k[i], comp, 'collect'); last.push(k[i]); }
      else if (isTok(k[i], 'in')) { for (const tg of last) if (k[i + 1]) bindOrigin(tg, k[i + 1], comp, 'collect'); last = []; }
    }
    for (let i = 0; i < k.length; i++) {
      const c = k[i];
      if (targetIdx.has(i) || ['[', ']', '{', '}', '(', ')', ',', ':'].includes(c.name) || isTok(c, 'for') || isTok(c, 'in') || isTok(c, 'if') || isTok(c, 'async')) continue;
      // The first iterable is evaluated in the enclosing scope.
      walkExpr(c, i === firstIter ? scope : comp, phase);
    }
  }

  function walkLambda(n, scope, phase) {
    const fnScope = { kind: 'function', locals: new Set(), parent: scope };
    const params = kids(n).find((c) => c.name === 'ParamList');
    if (params) walkParams(params, scope, fnScope, phase);
    const body = n.lastChild;
    if (body && body !== params && body.name !== ':' && body.name !== 'lambda') walkExpr(body, fnScope, phase);
  }

  function walkExpr(n, scope, phase) {
    if (!n) return;
    switch (n.name) {
      case 'VariableName': load(text(n), scope, phase); return;
      case 'PropertyName': case 'String': case 'Number': case 'Boolean': case 'None': case 'Ellipsis': case 'Comment': return;
      case 'CallExpression': walkCall(n, scope, phase); return;
      case 'LambdaExpression': walkLambda(n, scope, phase); return;
      case 'ArrayComprehensionExpression': case 'DictionaryComprehensionExpression':
      case 'SetComprehensionExpression': case 'ComprehensionExpression':
        walkComprehension(n, scope, phase); return;
      case 'NamedExpression': {
        const k = kids(n);
        if (k[2]) walkExpr(k[2], scope, phase);
        let s = scope;
        while (s.kind === 'comp') s = s.parent;
        if (k[0] && k[0].name === 'VariableName') {
          if (s.kind === 'module') {
            // Inside an expression: may or may not run (short-circuit).
            s.cond++; store(text(k[0]), s, phase); s.cond--;
          } else store(text(k[0]), s, phase);
        }
        return;
      }
      default:
        for (let c = n.firstChild; c; c = c.nextSibling) walkExpr(c, scope, phase);
    }
  }

  // ---- targets ----
  function walkTarget(n, scope, phase) {
    switch (n.name) {
      case 'VariableName': store(text(n), scope, phase); return;
      case 'TupleExpression': case 'ArrayExpression': case 'ParenthesizedExpression':
        for (let c = n.firstChild; c; c = c.nextSibling) {
          if ([',', '(', ')', '[', ']', '*'].includes(c.name) || isTok(c, '*')) continue;
          walkTarget(c, scope, phase);
        }
        return;
      case 'MemberExpression': {
        // `x.a = …` / `x[i] = …`: reads x and the index, and changes x.
        walkExpr(n, scope, phase);
        const ch = chainOf(n);
        if (ch && !ch.temp) mutate({ kind: 'strong', root: ch.root }, scope, phase);
        return;
      }
      default:
        if (n.name === '*' || isTok(n, '*')) return;
        walkExpr(n, scope, phase);
    }
  }

  function walkParams(params, outer, fnScope, phase) {
    const k = kids(params);
    for (let i = 0; i < k.length; i++) {
      const c = k[i];
      if (c.name === 'VariableName') {
        fnScope.locals.add(text(c));
      } else if (c.name === 'AssignOp') {
        // default value: evaluated where the function is DEFINED.
        if (k[i + 1]) walkExpr(k[i + 1], outer, phase);
        i++;
      } else if (c.name === 'TypeDef') {
        walkExpr(c, outer, phase);
      }
    }
  }

  // ---- statements ----
  function walkBody(n, scope, phase) {
    for (let c = n.firstChild; c; c = c.nextSibling) walkStmt(c, scope, phase);
  }
  function conditional(scope, fn) {
    if (scope.kind === 'module') scope.cond++;
    try { fn(); } finally { if (scope.kind === 'module') scope.cond--; }
  }

  function walkFunction(n, scope, phase, decorators) {
    const k = kids(n);
    const nameNode = k.find((c) => c.name === 'VariableName');
    const params = k.find((c) => c.name === 'ParamList');
    const body = k.find((c) => c.name === 'Body');
    for (const d of decorators || []) walkExpr(d, scope, phase);
    // Return annotation.
    for (const c of k) if (c.name === 'TypeDef') walkExpr(c, scope, phase);
    if (nameNode) store(text(nameNode), scope, phase);
    if (phase !== 'resolve') return; // its body is not part of the enclosing collect
    if (nameNode && scope.kind === 'class') info.methods.add(text(nameNode));
    let rec = fnOf(scope);
    if (!rec && scope.kind === 'module' && nameNode) {
      rec = { muts: [], calls: [], refs: new Set() };
      info.fns.set(text(nameNode), rec);
    }
    const fnScope = { kind: 'function', locals: new Set(), parent: scope.kind === 'class' ? scope.parent : scope, fn: rec };
    if (params) walkParams(params, scope, fnScope, 'collect');
    if (body) { walkBody(body, fnScope, 'collect'); walkBody(body, fnScope, 'resolve'); }
    if (params) {
      // Default values and annotations run where the function is DEFINED.
      const pk = kids(params);
      for (let i = 0; i < pk.length; i++) {
        if (pk[i].name === 'AssignOp' && pk[i + 1]) { walkExpr(pk[i + 1], scope, 'resolve'); i++; }
        else if (pk[i].name === 'TypeDef') walkExpr(pk[i], scope, 'resolve');
      }
    }
  }

  function walkClass(n, scope, phase, decorators) {
    const k = kids(n);
    const nameNode = k.find((c) => c.name === 'VariableName');
    const args = k.find((c) => c.name === 'ArgList');
    const body = k.find((c) => c.name === 'Body');
    for (const d of decorators || []) walkExpr(d, scope, phase);
    if (args) walkArgs(args, scope, phase);
    if (nameNode) store(text(nameNode), scope, phase);
    if (phase !== 'resolve') return;
    let rec = fnOf(scope);
    if (!rec && scope.kind === 'module' && nameNode) {
      rec = { muts: [], calls: [], refs: new Set() };
      info.fns.set(text(nameNode), rec);
    }
    const cls = { kind: 'class', locals: new Set(), parent: scope, fn: rec };
    if (body) { walkBody(body, cls, 'collect'); walkBody(body, cls, 'resolve'); }
  }

  function walkImport(n, scope, phase) {
    const k = kids(n);
    const isFrom = k[0] && isTok(k[0], 'from');
    let i = 0;
    if (isFrom) {
      i = 1;
      let mod = '';
      while (i < k.length && !isTok(k[i], 'import')) { mod += text(k[i]); i++; }
      i++;
      for (; i < k.length; i++) {
        const c = k[i];
        if (c.name === '*' || isTok(c, '*')) {
          // What `from math import *` binds is only known to the kernel: the
          // planner asks it (dep-plan.js setStarNames) and, until it knows,
          // treats the document as it treats an opaque cell.
          if (scope.kind !== 'module' || !mod || mod.startsWith('.')) { info.opaque = 'from … import *'; return; }
          if (phase === 'resolve' && !info.stars.includes(mod)) info.stars.push(mod);
          continue;
        }
        if (c.name !== 'VariableName') continue;
        const member = text(c);
        let name = member;
        if (k[i + 1] && isTok(k[i + 1], 'as') && k[i + 2]) { name = text(k[i + 2]); i += 2; }
        // A relative import (`from . import x`) depends on the package it
        // runs in: never treated as one stable object.
        importing = mod.startsWith('.') ? null : `${mod}:${member}`;
        store(name, scope, phase);
        importing = null;
        if (phase === 'resolve' && scope.kind === 'module') info.imports.set(name, mod);
      }
      return;
    }
    // import a.b.c [as d], e
    i = 1;
    while (i < k.length) {
      if (k[i].name !== 'VariableName') { i++; continue; }
      const first = text(k[i]);
      let mod = first;
      let j = i + 1;
      while (j < k.length && (k[j].name === '.' || (k[j].name === 'VariableName' && k[j - 1].name === '.'))) { mod += text(k[j]); j++; }
      let name = first;
      // `import a.b` binds `a` (the package); `import a.b as c` binds the submodule.
      if (k[j] && isTok(k[j], 'as') && k[j + 1]) { name = text(k[j + 1]); j += 2; } else mod = first;
      importing = mod;
      store(name, scope, phase);
      importing = null;
      if (phase === 'resolve' && scope.kind === 'module') info.imports.set(name, mod);
      i = j;
    }
  }

  function noteAssign(target, node, scope, phase) {
    const ch = target.name === 'MemberExpression' ? chainOf(target) : null;
    if (ch) noteCall({ root: ch.root, path: ch.path, name: null, temp: ch.temp }, node, scope, phase, target);
  }

  function walkStmt(n, scope, phase) {
    switch (n.name) {
      case 'Comment': case ':': case ';': case 'PassStatement': case 'BreakStatement': case 'ContinueStatement': return;
      case 'StatementGroup': walkBody(n, scope, phase); return;
      case 'AssignStatement': {
        const k = kids(n);
        const segs = [[]];
        for (const c of k) {
          if (c.name === 'AssignOp') segs.push([]);
          else segs[segs.length - 1].push(c);
        }
        if (segs.length === 1) {
          // `x: int` — an annotation without a value.
          for (const c of segs[0]) (c.name === 'TypeDef' ? walkExpr(c, scope, phase) : walkTarget(c, scope, phase));
          return;
        }
        for (const c of segs[segs.length - 1]) walkExpr(c, scope, phase);
        for (const seg of segs.slice(0, -1)) {
          for (const c of seg) {
            if (c.name === ',' ) continue;
            if (c.name === 'TypeDef') { walkExpr(c, scope, phase); continue; }
            walkTarget(c, scope, phase);
            noteAssign(c, n, scope, phase);
            for (const v of segs[segs.length - 1]) bindOrigin(c, v, scope, phase);
          }
        }
        return;
      }
      case 'UpdateStatement': {
        const k = kids(n);
        const target = k[0];
        for (const c of k.slice(2)) walkExpr(c, scope, phase);
        if (target.name === 'VariableName') {
          load(text(target), scope, phase);
          mutate({ kind: 'augment', root: text(target) }, scope, phase); // `A += 1` changes the array itself
          store(text(target), scope, phase);
        } else { walkTarget(target, scope, phase); noteAssign(target, n, scope, phase); }
        return;
      }
      case 'ImportStatement': walkImport(n, scope, phase); return;
      case 'DecoratedStatement': {
        const k = kids(n);
        const decos = k.filter((c) => c.name === 'Decorator').flatMap((d) => kids(d).filter((c) => c.name !== 'At' && c.name !== '@'));
        const def = k.find((c) => c.name === 'FunctionDefinition' || c.name === 'ClassDefinition');
        if (def && def.name === 'FunctionDefinition') walkFunction(def, scope, phase, decos);
        else if (def) walkClass(def, scope, phase, decos);
        return;
      }
      case 'FunctionDefinition': walkFunction(n, scope, phase); return;
      case 'ClassDefinition': walkClass(n, scope, phase); return;
      case 'ForStatement': {
        const k = kids(n);
        const inAt = k.findIndex((c) => isTok(c, 'in'));
        const bodies = k.filter((c) => c.name === 'Body');
        for (let i = inAt + 1; i < k.length; i++) if (k[i].name !== 'Body') walkExpr(k[i], scope, phase);
        conditional(scope, () => {
          for (let i = 0; i < inAt; i++) {
            if (isTok(k[i], 'for') || isTok(k[i], 'async') || k[i].name === ',') continue;
            walkTarget(k[i], scope, phase);
            for (let j = inAt + 1; j < k.length; j++) if (k[j].name !== 'Body') bindOrigin(k[i], k[j], scope, phase);
          }
          for (const b of bodies) walkBody(b, scope, phase);
        });
        return;
      }
      case 'WhileStatement': case 'IfStatement': {
        for (const c of kids(n)) {
          if (c.name === 'Body') conditional(scope, () => walkBody(c, scope, phase));
          else if (!['if', 'elif', 'else', 'while'].includes(c.name)) walkExpr(c, scope, phase);
        }
        return;
      }
      case 'TryStatement': {
        const k = kids(n);
        conditional(scope, () => {
          for (let i = 0; i < k.length; i++) {
            const c = k[i];
            if (c.name === 'Body') walkBody(c, scope, phase);
            else if (isTok(c, 'as') && k[i + 1]) { walkTarget(k[i + 1], scope, phase); i++; }
            else if (!['try', 'except', 'finally', 'else', '*'].includes(c.name)) walkExpr(c, scope, phase);
          }
        });
        return;
      }
      case 'WithStatement': {
        const k = kids(n);
        for (let i = 0; i < k.length; i++) {
          const c = k[i];
          if (c.name === 'Body') walkBody(c, scope, phase);
          else if (isTok(c, 'as') && k[i + 1]) { walkTarget(k[i + 1], scope, phase); i++; }
          else if (!['with', 'async', ',', '(', ')'].includes(c.name)) walkExpr(c, scope, phase);
        }
        return;
      }
      case 'DeleteStatement': {
        for (const c of kids(n)) {
          if (c.name === 'VariableName') {
            store(text(c), scope, phase);
            if (scope.kind === 'module') scope.bound.delete(text(c));
          } else if (c.name !== 'del' && c.name !== ',') walkTarget(c, scope, phase);
        }
        return;
      }
      case 'ScopeStatement': {
        if (scope.kind !== 'module' && n.firstChild && isTok(n.firstChild, 'global')) info.opaque = 'global';
        return;
      }
      case 'MatchStatement': info.opaque = 'match'; return;
      case 'TypeDefinition': {
        const k = kids(n);
        const nameNode = k.find((c) => c.name === 'VariableName');
        for (const c of k) if (c !== nameNode && c.name !== 'type' && c.name !== 'AssignOp') walkExpr(c, scope, phase);
        if (nameNode) store(text(nameNode), scope, phase);
        return;
      }
      default:
        // Expression, return, raise, assert, yield, print…
        for (let c = n.firstChild; c; c = c.nextSibling) {
          if (['return', 'raise', 'assert', 'yield', 'from', 'print', ','].includes(c.name)) continue;
          walkExpr(c, scope, phase);
        }
    }
  }

  walkBody(tree.topNode, moduleScope, 'resolve');
  // IPython's history variables change with every run, whatever the cell.
  for (const r of info.reads) {
    if (/^(In|Out|_+|_i+|_ih|_oh|_\d+|_i\d+)$/.test(r)) { info.opaque = 'historial de IPython'; break; }
  }
  return info;
}
