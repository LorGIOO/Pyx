// Which cells must run — the dependency graph (marimo's idea, made strict).
//
// The kernel's namespace is the result of running the document's cells. When
// one cell changes, a notebook either re-runs everything below it (what Pyx
// did) or only what depends on it (what marimo does). The second is what
// makes a heavy calculation report feel instant: editing the plot at the end
// no longer re-runs the thirty-second simulation above it.
//
// From what each cell defines (D) and reads (U) — py-deps.js plus what the
// kernel knows about values — the plan is the smallest set S of cells such
// that running S, in document order, leaves the namespace exactly as a full
// run would. Closure rules, for every cell i in S:
//
//   R1  a later cell that reads something i defines          → in S
//   R2  a later cell that also defines something i defines   → in S
//       (otherwise i's value would replace the later one)
//   R3  i reads n, and n is (re)defined at or after i — the namespace holds
//       that later value, not the one i must see. So the last cell defining n
//       BEFORE i joins S (and, by R2, every later definer after it). With no
//       earlier definer, n is deleted before running.
//
// Seeds: changed cells, new cells, cells marked stale, and the cells touching
// names a removed or edited cell no longer defines (those names are deleted
// first, so a reader left behind fails exactly as it would in a full run).
//
// Mutation counts as definition: `lst.append(1)` defines `lst`, so editing a
// cell that appends re-runs the cell that created the list first — otherwise
// the list would grow twice. Whether a call mutates is decided here, with
// what py-deps cannot know: which names are modules, which values are
// immutable (the kernel reports them), which methods never modify.
//
// One `opaque` cell (exec, `global`, IPython magics, star imports…) and the
// planner gives up on the graph and uses the old exact rule instead: run from
// the first cell that differs from what the kernel executed, or everything.

/* ---------------- what calls do ---------------- */

const BUILTINS = new Set(`abs aiter all anext any ascii bin bool breakpoint bytearray bytes callable chr
classmethod compile complex copyright credits delattr dict dir divmod enumerate filter float format
frozenset getattr hasattr hash help hex id input int isinstance issubclass iter len list map max
memoryview min next object oct open ord pow print property range repr reversed round set setattr
slice sorted staticmethod str sum super tuple type zip display __build_class__ Exception ValueError
TypeError KeyError IndexError RuntimeError ZeroDivisionError ArithmeticError AssertionError
AttributeError NameError NotImplementedError OSError StopIteration Warning UserWarning`.split(/\s+/));
/** A Python builtin (`len`, `round`…): never a variable of the document. */
export const isBuiltin = (name) => BUILTINS.has(name);
// Builtins that change their first argument.
const MUT_BUILTINS = new Set(['next', 'setattr', 'delattr']);

// Libraries whose functions do not modify their arguments (save the few
// listed below). A package that is not here — the project's own modules
// above all — is assumed to modify whatever it is given.
const PURE_LIBS = new Set(`numpy scipy pandas sympy math cmath statistics decimal fractions datetime
time matplotlib seaborn plotly bokeh altair pint handcalcs forallpeople uncertainties numba re json
csv itertools functools operator collections string textwrap os pathlib shutil glob io sys copy
random secrets hashlib base64 struct enum dataclasses typing warnings pprint tabulate IPython
openpyxl xlrd sklearn statsmodels networkx shapely mpmath control sectionproperties pyx
latexify efficalc`.split(/\s+/));
const LIB_MUTATORS = new Set(['shuffle', 'copyto', 'put', 'place', 'putmask', 'fill_diagonal',
  'at', 'heapify', 'heappush', 'heappop', 'heapreplace', 'heappushpop', 'insort', 'insort_left', 'insort_right']);

// Calls that set an option of a library: what they change is in no variable.
const CONFIG_CALL = /^(set$|set_|seterr|setlocale$|setcontext$|setrecursionlimit$|reset_|rc$|rcdefaults$|use$|simplefilter$|filterwarnings$|init_|enable|disable|register|switch_backend$|environment$|chdir$|putenv$|basicConfig$)/;
const CONFIG_OBJECTS = new Set(['rcParams', 'environ', 'options', 'templates']);
// Calls that draw from numpy's (or random's) global generator without saying so.
const RNG_CALLS = new Set(['rvs', 'sample', 'train_test_split', 'differential_evolution', 'dual_annealing', 'basinhopping', 'fit_predict']);
// Methods that change what they are called on, also at the end of a chain
// with calls in it (`d.get('k').append(1)`).
const MUTATORS = new Set(['append', 'extend', 'insert', 'remove', 'pop', 'popitem', 'clear', 'update', 'add', 'discard', 'sort', 'reverse', 'fill', 'setdefault']);

// Methods that never modify the object they are called on. Anything else on
// a mutable value counts as a modification.
const PURE_METHODS = new Set(`copy mean sum std var min max argmin argmax argsort cumsum cumprod prod
round astype reshape flatten ravel transpose dot tolist item any all nonzero conj conjugate trace
diagonal clip squeeze swapaxes view searchsorted sort_values sort_index head tail describe info
to_numpy to_list to_dict to_string to_latex to_markdown to_csv to_excel to_html to_json to_records
groupby agg aggregate apply map applymap merge join pivot pivot_table melt query filter drop dropna
fillna rename reset_index set_index replace assign isna isnull notna notnull unique nunique
value_counts count idxmax idxmin quantile median mode abs diff pct_change rolling expanding resample
shift iterrows itertuples items keys values get format upper lower title capitalize strip lstrip
rstrip split rsplit splitlines startswith endswith find rfind index rindex zfill center ljust rjust
encode decode isdigit isalpha isnumeric isalnum isspace partition rpartition casefold expandtabs
format_map translate hex is_integer as_integer_ratio bit_length union intersection difference
symmetric_difference issubset issuperset isdisjoint subs evalf n simplify expand factor integrate
limit series doit rewrite coeff collect cancel apart together trigsimp inv det eigenvals eigenvects
norm rank rref LUsolve solve to to_base_units m_as to_compact to_reduced_units strftime isoformat date
timestamp weekday isoweekday corr cov nlargest nsmallest between isin where mask interpolate
cummax cummin explode stack unstack crosstab sample select_dtypes memory_usage equals compare
get_xlim get_ylim get_figure get_legend_handles_labels`.split(/\s+/));

/* ---------------- star imports ----------------
   `from math import *` binds whatever the module exports — its __all__, or
   its public names — and only the kernel can say which. It does, for
   installed libraries (cell-runner.js ensureStarNames), and they are kept
   here per module. A module still unknown (or the project's own, whose names
   change as it is edited) leaves the cell as opaque as it always was. */
const starNames = new Map(); // module -> Set of names `from module import *` binds
export function setStarNames(mod, names) {
  if (typeof mod === 'string' && Array.isArray(names)) starNames.set(mod, new Set(names));
}
export function clearStarNames() { starNames.clear(); }
/** Star-imported modules the planner cannot follow yet. */
export function unknownStarModules(infos) {
  const out = new Set();
  for (const info of infos) for (const m of info.stars || []) if (!starNames.has(m)) out.add(m);
  return [...out];
}
/** A cell the planner cannot reason about: opaque, or star-importing a module
 *  whose names it does not know. */
function opaqueReason(info) {
  if (info.opaque) return info.opaque;
  if ((info.stars || []).some((m) => !starNames.has(m))) return 'from … import *';
  return false;
}
/** The import that binds `n` in this cell ("numpy", "math:sqrt"), or
 *  undefined when it is not bound by exactly one import. */
function importTarget(info, n) {
  const explicit = info.binds && info.binds.get(n);
  const viaStar = (info.stars || []).filter((m) => starNames.has(m) && starNames.get(m).has(n));
  if (explicit !== undefined && viaStar.length) return undefined;
  if (explicit !== undefined) return explicit;
  return viaStar.length === 1 ? `${viaStar[0]}:${n}` : undefined;
}

const randomish = (mod, path) => /(^|\.)random(\.|$)/.test(mod || '') || (path || []).includes('random');
const topPackage = (mod) => String(mod || '').replace(/^\.+/, '').split('.')[0];

/**
 * The program-wide facts that decide what a call does.
 * @param {import('./py-deps.js').CellInfo[]} infos
 * @param {Iterable<string>} immutable names whose value has always been immutable (from the kernel)
 * @param {{aliases?:string[][], live?:string[], types?:Record<string,string[]>}} facts
 *   what only the running objects tell: names that share one, names that
 *   change by being read (an iterator, a function that remembers) and the
 *   packages the objects come from
 */
function buildContext(infos, immutable = [], facts = {}) {
  const imports = new Map();
  const assigned = new Set();
  const fns = new Map();
  const methods = new Set(); // of the document's own classes: `solve` may well modify
  for (const info of infos) {
    for (const m of info.stars || []) for (const n of starNames.get(m) || []) if (!imports.has(n)) imports.set(n, m);
    for (const [name, mod] of info.imports) imports.set(name, mod);
    for (const m of info.methods || []) methods.add(m);
    for (const d of info.defs) if (!info.imports.has(d)) assigned.add(d);
    for (const [name, rec] of info.fns) {
      const prev = fns.get(name);
      fns.set(name, prev ? { muts: prev.muts.concat(rec.muts), calls: prev.calls.concat(rec.calls), refs: new Set([...prev.refs, ...rec.refs]) } : rec);
    }
  }
  // A name both imported and assigned somewhere is not reliably a module.
  for (const n of assigned) imports.delete(n);
  const partners = new Map(); // name -> names that share an object with it
  for (const group of facts.aliases || []) {
    for (const a of group) {
      let p = partners.get(a); if (!p) partners.set(a, p = new Set());
      for (const b of group) if (b !== a) p.add(b);
    }
  }
  const foreign = new Set(Object.entries(facts.types || {}).filter(([, tops]) => tops.some((p) => !PURE_LIBS.has(p))).map(([n]) => n));
  return { imports, assigned, fns, methods, partners, foreign, live: new Set(facts.live), immutable: new Set(immutable), effects: new Map() };
}

/** The library options a list of calls sets, as pseudo-names (see CFG). */
function configOf(calls, ctx) {
  const out = [];
  for (const c of calls || []) {
    if (ctx.fns.has(c.root)) {
      const sub = c.assign || c.path.length ? [] : fnEffects(c.root, ctx).config;
      if (sub.length) out.push(cfgName(`${c.root}()`, c.text + sub.join('\n'), c.varying));
      continue;
    }
    const mod = ctx.imports.get(c.root);
    if (!mod || !PURE_LIBS.has(topPackage(mod)) || randomish(mod, c.path)) continue;
    const yes = c.assign ? !(c.temp && topPackage(mod) === 'matplotlib')
      : !c.temp && ((CONFIG_CALL.test(c.name) && !c.name.endsWith('_context'))
        || ([c.root, ...c.path].some((p) => CONFIG_OBJECTS.has(p)) || (mod === 'sys' && c.path.length)) && !PURE_METHODS.has(c.name));
    if (yes) out.push(cfgName(c.key, c.text, c.varying));
  }
  return out;
}

/** Names a list of mutation records modifies, and whether the RNG is touched. */
function resolveMuts(muts, ctx, mutated, rng) {
  const isLib = (n) => ctx.imports.has(n);
  const knownLib = (n) => PURE_LIBS.has(topPackage(ctx.imports.get(n)));
  // PURE_METHODS speaks of the libraries' own objects: a `solve` or an
  // `apply` of the document's classes, or of another package's, says nothing.
  const mayModify = (m) => ctx.foreign.has(m.root) || (ctx.methods.has(m.method) && !ctx.imports.has(m.root));
  for (const m of muts) {
    switch (m.kind) {
      case 'strong': case 'out':
        if (isLib(m.root) && knownLib(m.root)) break; // an option of the library: configOf
        mutated(m.root, true);
        break;
      case 'method':
        if (RNG_CALLS.has(m.method)) rng();
        if (isLib(m.root)) {
          if (randomish(ctx.imports.get(m.root), m.path)) rng();
          if (!knownLib(m.root)) mutated(m.root, false); // the project's own module keeps state
        } else if (m.temp) {
          if (m.inplace || MUTATORS.has(m.method) || /^set_/.test(m.method) || mayModify(m)) mutated(m.root, false);
        } else if (m.inplace || !PURE_METHODS.has(m.method) || mayModify(m)) {
          mutated(m.root, false);
        }
        break;
      case 'augment':
        mutated(m.root, false);
        break;
      case 'arg': {
        if (isLib(m.root)) break; // a module handed to a function
        const c = m.callee;
        if (c.kind === 'name') {
          if (ctx.assigned.has(c.root)) mutated(m.root, false);         // the document's own function
          else if (isLib(c.root)) {
            if (randomish(ctx.imports.get(c.root), [])) rng();
            if (!knownLib(c.root) || LIB_MUTATORS.has(c.name)) mutated(m.root, false);
          } else if (BUILTINS.has(c.root)) {
            if (MUT_BUILTINS.has(c.root)) mutated(m.root, false);
          }
          // A name nothing defines can only raise NameError: no effect.
        } else if (c.kind === 'member') {
          if (isLib(c.root)) {
            if (randomish(ctx.imports.get(c.root), c.path)) rng();
            if (!knownLib(c.root) || LIB_MUTATORS.has(c.name)) mutated(m.root, false);
          }
          // An object's method: the receiver rule (above) covers the object.
        } else mutated(m.root, false);
        break;
      }
      default:
    }
  }
}

/** What calling the document's function `name` may modify (transitively). */
function fnEffects(name, ctx, seen = new Set()) {
  if (ctx.effects.has(name)) return ctx.effects.get(name);
  const out = { names: new Set(), rng: false, config: [] };
  if (seen.has(name)) return out;
  seen.add(name);
  const rec = ctx.fns.get(name);
  if (rec) {
    resolveMuts(rec.muts, ctx, (n, strong) => {
      if (strong || !ctx.immutable.has(n)) out.names.add(n);
    }, () => { out.rng = true; });
    out.config = configOf(rec.calls, ctx);
    if (callsRng(rec.calls)) out.rng = true;
    for (const ref of rec.refs) {
      if (ctx.live.has(ref)) out.names.add(ref);
      if (ref === name || !ctx.fns.has(ref)) continue;
      const sub = fnEffects(ref, ctx, seen);
      for (const n of sub.names) out.names.add(n);
      if (sub.rng) out.rng = true;
    }
  }
  ctx.effects.set(name, out);
  return out;
}

/** For the cells `infos`: names → those names and what the document's
 *  functions among them read when they are called. */
export function readsThrough(infos) {
  const { fns } = buildContext(infos);
  return (names) => {
    const out = new Set(names);
    for (const n of out) for (const ref of (fns.get(n) || { refs: [] }).refs) out.add(ref); // (a Set visits what it gains)
    return out;
  };
}

const RNG = '@rng';
const callsRng = (calls) => (calls || []).some((c) => RNG_CALLS.has(c.name));

/* An option a cell sets in a library (`handcalcs.set_option(…)`,
   `plt.rcParams[…] = …`) changes what OTHER cells give without any name in
   common. It travels in D as a pseudo-name — what is set, the statement, and
   whether the statement reads variables — so the ledger remembers it; the
   planner compares them (configChanged) instead of following them. */
const CFG = '@cfg:';
const cfgName = (key, text, varying) => `${CFG}${varying ? '~' : '='}${key}\0${text}`;
const isCfg = (n) => n.startsWith(CFG);
const cfgKey = (n) => n.slice(CFG.length + 1, n.indexOf('\0'));

/** Would running only `S` leave some cell with other library options than a
 *  full run gives it? Options cannot be un-set one by one: only a reset can. */
function configChanged(program, effects, ran, S) {
  const now = effects.map((e) => [...e.D].filter(isCfg));
  const before = new Set();
  for (const r of ran.values()) for (const d of r.D || []) if (isCfg(d)) before.add(d);
  const all = new Set(now.flat());
  if (!all.size && !before.size) return false;
  if (ran.size && (all.size !== before.size || [...all].some((d) => !before.has(d)))) return true;
  // Each cell that runs must find the options it would find in its place.
  const final = new Map();
  for (const list of now) for (const d of list) final.set(cfgKey(d), d);
  const here = new Map();
  for (let i = 0; i < program.length; i++) {
    for (const d of now[i]) here.set(cfgKey(d), d);
    if (!ran.size || !S.has(i)) continue;
    if (now[i].some((d) => d[CFG.length] === '~')) return true;
    for (const [k, d] of final) if (here.get(k) !== d) return true;
  }
  return false;
}

/** A cell's effective definitions and reads, mutations and calls included. */
function effective(info, ctx) {
  const D = new Set(info.defs);
  const U = new Set(info.reads);
  // `from math import *` defines what the module exports.
  for (const m of info.stars || []) for (const n of starNames.get(m) || []) D.add(n);
  const mutated = (n, strong) => {
    if (!strong && ctx.immutable.has(n)) return; // an int or a str cannot change in place
    D.add(n);
    U.add(n);
    shared(n);
  };
  // `m = lst` … `m.append(1)`: lst changed too.
  const shared = (n) => { for (const p of ctx.partners.get(n) || []) { D.add(p); if (!info.defs.has(p)) U.add(p); } };
  const rng = () => { D.add(RNG); U.add(RNG); };
  resolveMuts(info.muts, ctx, mutated, rng);
  resolveMuts(info.ownMuts || [], ctx, shared, rng);
  if (callsRng(info.calls)) rng();
  for (const c of configOf(info.calls, ctx)) D.add(c);
  for (const n of info.reads) {
    if (ctx.live.has(n)) mutated(n, true);
    if (!ctx.fns.has(n)) continue;
    const eff = fnEffects(n, ctx);
    for (const m of eff.names) mutated(m, true);
    if (eff.rng) rng();
  }
  return { D, U };
}

/**
 * Names that hold the SAME object whichever cell bound them: every cell that
 * defines (or modifies) the name does it with the same import — `import
 * numpy as np` in ten cells — and nothing else binds it. Python hands back
 * the one module object every time, so re-running any of those imports
 * changes nothing anyone can see.
 *
 * Without this, a notebook that imports what it uses in each cell — the
 * usual way — had every cell "redefine" np: R2 pulled every later importer
 * into the run, R3 every earlier one, and one Mayús+Intro re-ran the whole
 * document.
 */
function stableNames(infos, effects) {
  const target = new Map(); // name -> import target | false
  infos.forEach((info, i) => {
    for (const n of effects[i].D) {
      const t = info.plain && !info.plain.has(n) && !effects[i].U.has(n) ? importTarget(info, n) : undefined;
      const prev = target.get(n);
      if (t === undefined || (prev !== undefined && prev !== t)) target.set(n, false);
      else if (prev === undefined) target.set(n, t);
    }
  });
  const out = new Set();
  for (const [n, t] of target) if (t) out.add(n);
  return out;
}

/* ---------------- the plan ---------------- */

/**
 * @param {object} p
 * @param {{key:string, hash:string, info:import('./py-deps.js').CellInfo}[]} p.program  cells in run order
 * @param {Map<string,{hash:string|null, D:Set<string>, stale?:boolean}>} p.ran  what the namespace holds
 * @param {{key:string, hash:string|null}[]} p.history  cells executed since the reset, in order
 * @param {Iterable<string>} [p.forced]  keys that must run even if unchanged
 * @param {Iterable<string>} [p.immutable]
 * @param {object} [p.facts]  what the kernel says of its objects (buildContext)
 * @param {string[]} [p.order]  the cells' keys in the order the namespace reflects
 * @param {boolean} [p.interactive]  a manual run: seeds are only the forced cells
 * @param {(key:string)=>boolean} [p.owned]  which absent keys count as removed
 *   cells (a single file's run must not delete the other files' names)
 * @returns {{mode:'graph'|'prefix'|'full', run:number[], forget:string[], reason?:string,
 *            effects:{D:Set<string>,U:Set<string>}[]}}
 */
export function planRun({ program, ran, history, forced = [], immutable = [], facts = {}, order = [], interactive = false, owned = null }) {
  const n = program.length;
  const opaque = program.find((c) => opaqueReason(c.info));
  const ctx = buildContext(program.map((c) => c.info), immutable, facts);
  const effects = program.map((c) => effective(c.info, ctx));
  const all = () => Array.from({ length: n }, (_, i) => i);
  const forcedSet = new Set(forced);

  if (opaque) {
    // The exact rule: the kernel's history must be precisely the first cells.
    let m = 0;
    while (m < history.length && m < n && history[m].key === program[m].key
      && history[m].hash === program[m].hash) m++;
    const firstForced = program.findIndex((c) => forcedSet.has(c.key));
    if (m !== history.length || (firstForced >= 0 && firstForced < m)) {
      return { mode: 'full', run: all(), forget: [], reason: `celda ${program.indexOf(opaque) + 1}: ${opaqueReason(opaque.info)}`, effects };
    }
    return { mode: 'prefix', run: all().slice(m), forget: [], effects };
  }

  // Cells that changed places: every pair of them may now read or replace the
  // other's values. Rare, and only a full run is sure.
  const place = new Map(program.map((c, i) => [c.key, i]));
  const kept = order.filter((k) => place.has(k)).map((k) => place.get(k));
  if (!interactive && kept.some((p, i) => i && p < kept[i - 1])) {
    return { mode: 'full', run: all(), forget: [], reason: 'celdas cambiadas de sitio', effects };
  }

  const stable = stableNames(program.map((c) => c.info), effects);
  const definers = new Map();
  const readers = new Map();
  const push = (map, k, i) => { let a = map.get(k); if (!a) map.set(k, a = []); a.push(i); };
  effects.forEach((e, i) => {
    for (const d of e.D) if (!isCfg(d)) push(definers, d, i);
    for (const u of e.U) push(readers, u, i);
  });

  const S = new Set();
  // Seeds MUST run. The rest only reached S through what a seed (or another
  // member) defines: at run time each of them runs only if one of those names
  // actually changed value (executePlan's early cutoff).
  const seeds = new Set();
  const queue = [];
  const add = (i, seed = true) => {
    if (seed) seeds.add(i);
    if (!S.has(i)) { S.add(i); queue.push(i); }
  };
  const forget = new Set();
  const dropName = (name) => {
    if (forget.has(name) || isCfg(name)) return;
    const defs = stable.has(name) ? definers.get(name) || [] : [];
    const rdrs = readers.get(name) || [];
    if (defs.length && rdrs.every((j) => defs.some((k) => k < j))) {
      // Still imported, above every cell that reads it: running those
      // imports again binds what a full run would; whoever reads the name
      // runs only if the kernel then reports a different object.
      for (const i of defs) add(i);
      for (const i of rdrs) add(i, false);
      return;
    }
    forget.add(name);
    for (const i of definers.get(name) || []) add(i);      // re-create it
    for (const i of readers.get(name) || []) add(i, false); // runs: the name is in `changed`
  };

  const present = new Set(program.map((c) => c.key));
  // A cell that was run and is gone: its names go, and what read them re-runs.
  // ONCE: executePlan hands these keys back (`io.dropped`) so the ledger lets
  // go of them. They used to stay in it for the whole session, and every later
  // compile deleted their names again and re-ran whatever defines them now — a
  // script saved from another editor (its cells are named after their content)
  // or a notebook that Jupyter stopped serving then ran on every compile.
  const gone = [];
  for (const [key, r] of ran) {
    if (present.has(key) || (owned && !owned(key))) continue;
    gone.push(key);
    if (r.D) for (const d of r.D) dropName(d);
  }
  program.forEach((c, i) => {
    const r = ran.get(c.key);
    if (forcedSet.has(c.key)) add(i);
    // Compile: every cell whose code is not what the namespace reflects.
    // Interactive (Mayús+Intro): only the cell run and what it reaches, as in
    // marimo — an edited cell elsewhere waits until it is run itself.
    else if (!interactive && (!r || r.hash !== c.hash || r.stale)) add(i);
  });

  while (queue.length) {
    const i = queue.pop();
    const r = ran.get(program[i].key);
    // Names the old version of this cell defined and the new one does not.
    if (r && r.hash !== program[i].hash && r.D) for (const d of r.D) if (!effects[i].D.has(d)) dropName(d);
    for (const d of effects[i].D) {
      if (stable.has(d)) continue; // the same module again: nothing to propagate
      for (const j of readers.get(d) || []) if (j > i) add(j, false);   // R1
      for (const j of definers.get(d) || []) if (j > i) add(j, false);  // R2
    }
    for (const u of effects[i].U) {
      const defs = definers.get(u);
      if (!defs) continue;
      if (interactive) {
        // A cell never run that provides an input of this one runs first.
        for (const k of defs) if (k < i && !ran.has(program[k].key)) add(k);
      }
      if (!defs.some((k) => k >= i)) continue;                         // R3
      // A stable name imported above already holds the object a full run
      // would give this cell. (With no import above, a full run would fail
      // here: that case keeps the rule below.)
      if (stable.has(u) && defs.some((k) => k < i)) continue;
      let prev = -1;
      for (const k of defs) if (k < i && k > prev) prev = k;
      if (prev >= 0) add(prev);
      else {
        forget.add(u);
        for (const k of defs) if (k >= i) add(k);
      }
    }
  }
  if (!interactive && configChanged(program, effects, ran, S)) {
    return { mode: 'full', run: all(), forget: [], reason: 'opciones de una librería', effects };
  }
  forget.delete(RNG);
  return { mode: 'graph', run: [...S].sort((a, b) => a - b), seeds, forget: [...forget], effects, stable, gone };
}

const anyIn = (names, set) => { for (const n of names) if (set.has(n)) return true; return false; };

/**
 * Run a plan, in order, with EARLY CUTOFF: a cell that is in the plan only
 * because of what an earlier cell defines runs only if one of those names
 * really changed value. Re-running `g = 9.81` leaves g equal, so nothing that
 * reads g runs again.
 *
 * @param {{run:number[], seeds?:Set<number>, forget:string[], effects:{D:Set<string>,U:Set<string>}[]}} plan
 * @param {{run:(i:number, watch:string[]) => Promise<{ok:boolean, unchanged?:string[]}>,
 *          forget:(names:string[]) => Promise<void>, stop?:() => boolean,
 *          dropped?:(keys:string[]) => void}} io
 *   dropped — the removed cells whose names were just dealt with: the ledger
 *   forgets them (a cell this run then leaves undone is marked by the caller).
 * @returns {Promise<{ok:boolean, ran:number[], skipped:number[], failedAt?:number, notRun:number[]}>}
 */
export async function executePlan(plan, io) {
  const changed = new Set(plan.forget || []);
  if (plan.forget && plan.forget.length) await io.forget(plan.forget);
  if (io.dropped && plan.gone && plan.gone.length) io.dropped(plan.gone);
  // "Unchanged" compares the namespace before and after the cell ran. That
  // is what the cells reading the name last saw only when this cell is the
  // name's ONLY definer: with several, the value in the namespace may come
  // from another one (`import cmath as mm` below the reader, `import math as
  // mm` above it), and the reader saw something else. So a name defined in
  // more than one cell always counts as changed.
  const definerCount = new Map();
  for (const e of plan.effects || []) for (const d of e.D) definerCount.set(d, (definerCount.get(d) || 0) + 1);
  const trustUnchanged = (n) => definerCount.get(n) === 1;
  const ran = [];
  const skipped = [];
  const order = plan.run;
  for (let k = 0; k < order.length; k++) {
    const i = order[k];
    if (io.stop && io.stop()) return { ok: false, ran, skipped, notRun: order.slice(k) };
    const e = plan.effects[i];
    const mustRun = !plan.seeds || plan.seeds.has(i);
    if (!mustRun && !anyIn(e.U, changed) && !anyIn(e.D, changed)) { skipped.push(i); continue; }
    const res = await io.run(i, [...e.D]);
    if (!res || res.ok === false) return { ok: false, ran, skipped, failedAt: i, notRun: order.slice(k + 1) };
    ran.push(i);
    const same = new Set(res.unchanged || []);
    for (const n of e.D) if (!(same.has(n) && trustUnchanged(n))) changed.add(n);
  }
  return { ok: true, ran, skipped, notRun: [] };
}

/**
 * A run is planned with what was known of the objects BEFORE it. `late` is
 * the same plan made with what is known after: did the run leave the
 * namespace a full run would? If not, only a full run will.
 */
export function planHeld(plan, late, out) {
  if (late.mode !== plan.mode) return false;
  if (plan.mode !== 'graph') return true;
  // What a failure left undone is marked, and runs next time.
  const ran = new Set([...out.ran, ...out.notRun, out.failedAt]);
  const grown = new Set();
  for (const i of out.ran) for (const d of late.effects[i].D) if (!plan.effects[i].D.has(d)) grown.add(d);
  return late.run.every((i) => ran.has(i)
    || (out.skipped.includes(i) && !anyIn(late.effects[i].U, grown) && !anyIn(late.effects[i].D, grown)))
    && late.forget.every((n) => plan.forget.includes(n));
}

/**
 * The cells a change would re-run, for the editor's "outdated" marks — the
 * R1/R2 closure of planRun, without the kernel's state: `changed` are the
 * cells whose code differs from what produced their output.
 */
export function downstreamOf(infos, changed, immutable = [], facts = {}) {
  const out = new Set();
  if (!changed.size) return out;
  if (infos.some((i) => opaqueReason(i))) {
    const first = Math.min(...changed);
    infos.forEach((_, i) => { if (i > first && !changed.has(i)) out.add(i); });
    return out;
  }
  const ctx = buildContext(infos, immutable, facts);
  const eff = infos.map((i) => effective(i, ctx));
  const stable = stableNames(infos, eff); // re-importing np outdates nothing
  const users = new Map(); // name -> cells that read or define it
  eff.forEach((e, i) => {
    for (const n of [...e.U, ...e.D]) {
      if (stable.has(n)) continue;
      let a = users.get(n); if (!a) users.set(n, a = new Set()); a.add(i);
    }
  });
  const queue = [...changed];
  const seen = new Set(changed);
  while (queue.length) {
    const i = queue.pop();
    for (const d of eff[i].D) {
      for (const j of users.get(d) || []) {
        if (j > i && !seen.has(j)) { seen.add(j); out.add(j); queue.push(j); }
      }
    }
  }
  return out;
}
