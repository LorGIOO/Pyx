// What the kernel's namespace holds — the bookkeeping behind incremental runs.
//
// Two facts are kept, both since the last reset:
//   * `history`: the cells executed, in order (the exact rule: a namespace
//     built by running cells 1…m is reused only for a program that starts with
//     those very cells);
//   * `ran`: for every cell, the version of its code the namespace reflects
//     and what it defined — what the dependency graph (dep-plan.js) needs to
//     re-run only the cells a change reaches.
// Plus the names whose values are immutable, as the kernel last reported
// them: an int handed to a function cannot be modified by it.
//
// Anything we cannot describe — a crashed or replaced kernel, a run in an
// unknown folder — makes the state unknown, and an unknown namespace is never
// reused: the next run starts from a clean one.
// And what it knows of the objects themselves (which names share one…), that
// no reading of the code can tell: a run is checked against it afterwards
// (`settle`), and one that turns out wrong is done again from scratch.
//
// WHAT A CELL READ. Code is not all a cell depends on: `pd.read_excel(...)`
// returns different numbers the moment the spreadsheet changes. The kernel
// reports the files each cell opened, with {mtime, size}; the caller checks
// them before trusting a cell it would otherwise skip.

import { planRun, planHeld } from './dep-plan.js';

export function createExecState() {
  let known = true;
  let cwd;
  let history = [];
  let ran = new Map();
  let immutable = new Set();
  let facts = {};      // the kernel's _object_facts
  let order = [];      // the cells' keys, in the order the namespace reflects
  let doubtful = false; // the next compile must start from scratch
  let planned = null;  // the last plan, for settle()

  // How many times the namespace was emptied or lost: what was put in it
  // before (a notebook's restored values) is only there within one epoch.
  let epoch = 0;

  const clear = () => { history = []; ran = new Map(); immutable = new Set(); facts = {}; order = []; doubtful = false; epoch++; };

  return {
    get epoch() { return epoch; },

    /** The kernel was reset: the namespace is empty, and we know it exactly. */
    reset(dir) { clear(); cwd = dir; known = true; },

    /** The namespace changed in a way we cannot describe. */
    invalidate() { clear(); known = false; },

    get known() { return known; },

    /** A cell ran to completion. `D` = what it defines (dep-plan effects). */
    record(key, hash, dir, reads, D) {
      if (!known) return;
      if (cwd !== undefined && dir !== undefined && dir !== cwd) { clear(); known = false; return; }
      if (dir !== undefined) cwd = dir;
      history.push({ key, hash });
      ran.set(key, { hash, D: D || new Set(), reads: Array.isArray(reads) ? reads : [], stale: false });
    },

    /** A cell failed or was interrupted: it left part of its work behind. It
     *  must run again, and the exact rule can no longer trust the history. */
    fail(key, D) {
      if (!known) return;
      history.push({ key, hash: null });
      ran.set(key, { hash: null, D: D || new Set(), reads: [], stale: true });
    },

    /** These cells' results were computed from inputs that have changed. */
    markStale(keys) {
      for (const k of keys) {
        const r = ran.get(k);
        if (r) r.stale = true;
      }
    },

    isStale(key) { const r = ran.get(key); return !!(r && r.stale); },

    /** Cells that are gone from the program and whose names were deleted (or
     *  re-created by what defines them now): nothing of them is left in the
     *  namespace, so nothing of them stays here. The history keeps them — the
     *  exact rule must still see that they ran. */
    drop(keys) { for (const k of keys) ran.delete(k); },

    /** What the kernel says of the values, after a cell ran. */
    setFacts(res) {
      if (Array.isArray(res.immutable)) immutable = new Set(res.immutable);
      if (res.facts) facts = res.facts;
    },
    get facts() { return facts; },

    /** A linked notebook's values were put back in the namespace, with the
     *  cells they came from: they stand together, in this order. */
    place(keys) { const own = new Set(keys); order = [...order.filter((k) => !own.has(k)), ...keys]; },

    /** The namespace was changed by something that is not a cell. */
    doubt() { doubtful = true; },

    /**
     * After running a plan: check it against what the kernel knows now of
     * the objects, and put the ledger up to date with it.
     * @returns {boolean} false: the namespace is not what a full run would
     *   leave, and the next compile starts from scratch
     */
    settle(out) {
      const { program, plan, args } = planned || {};
      if (!program || !known) { planned = null; return true; }
      const late = this.learn();
      planned = null;
      // A run from an empty namespace is a full run, whatever was known.
      if (args.ran.size && !planHeld(plan, late, out)) { doubtful = true; return false; }
      if (!args.interactive) order = program.map((c) => c.key);
      return true;
    },

    /** What each cell of the plan being run defines, with what the kernel
     *  knows by now of the objects (an alias seen only once it ran). */
    learn() {
      if (!planned) return null;
      const { program, args } = planned;
      const late = planRun({ ...args, immutable, facts });
      program.forEach((c, i) => {
        const r = ran.get(c.key);
        if (r && (r.hash === c.hash || r.hash === null)) r.D = late.effects[i].D;
      });
      return late;
    },

    /**
     * What to run for `program` ([{key, hash, info}], run order).
     * @returns {{mode:'graph'|'prefix'|'full', run:number[], forget:string[], reason?:string, effects:object[]}}
     */
    plan(program, { dir, forced = [], interactive = false, owned = null } = {}) {
      if (!known || (cwd !== undefined && dir !== undefined && dir !== cwd)) {
        const effects = planRun({ program, ran: new Map(), history: [], immutable: [] }).effects;
        return { mode: 'full', run: program.map((_, i) => i), forget: [], reason: known ? 'otra carpeta' : 'estado desconocido', effects };
      }
      const args = { program, ran: new Map([...ran].map(([k, r]) => [k, { ...r }])), history: [...history], order, forced, interactive, owned };
      let plan = planRun({ ...args, immutable, facts });
      if (doubtful && !interactive) plan = { mode: 'full', run: program.map((_, i) => i), forget: [], reason: 'valores modificados fuera de su celda', effects: plan.effects };
      planned = { program, plan, args };
      return plan;
    },

    /** The data files the given cells read, as [{key, path, mtime, size}]. */
    reads(keys) {
      const out = [];
      for (const key of keys) {
        const r = ran.get(key);
        if (!r) continue;
        for (const f of r.reads) {
          if (Array.isArray(f) && typeof f[0] === 'string') out.push({ key, path: f[0], mtime: f[1], size: f[2] });
        }
      }
      return out;
    },

    /** Introspection, for tests and diagnostics. */
    state() {
      return { known, cwd, history: history.map((h) => ({ ...h })), ran: new Map(ran), immutable: new Set(immutable) };
    },
  };
}
