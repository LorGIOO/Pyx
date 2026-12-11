// Bridge between the editor cells and the persistent Python kernel.
import { state } from '../core/state.js';
import {
  kernelExec, kernelStart, kernelReset, kernelSetPython, kernelInterrupt, isTauri, fileStamps,
} from '../core/platform.js';
import { general, setGeneral } from '../solid/stores/settingsStore.js';
import { createExecState } from './exec-state.js';
import { analyzePython } from './py-deps.js';
import { cellKey } from './cell-parse.js';
import { setStarNames, clearStarNames, unknownStarModules } from './dep-plan.js';
import { notebookCodeHash, notebookDefs, linkInfo } from './notebooks.js';
import { hashString } from '../core/hash.js';
import { dirOf } from '../core/paths.js';
import { t as tr } from '../core/i18n.js';
import { K } from './kernel-state.js';
import { warmed, kernelIdle, missing, linkedNames, kernelComplete, kernelInspect, kernelMacro, prewarmModules, restartKernel } from './kernel-complete.js';
import { forgetLink, noteLinkProblem, errText, nsHasRun, resolveNotebook, linkWatchInfo, preloadNotebook, takeLinkProblems, notebookNote, runLinkEntry, saveNotebookValues } from './notebook-links.js';
export { nsHasRun, resolveNotebook, linkWatchInfo, preloadNotebook, takeLinkProblems, notebookNote, runLinkEntry, saveNotebookValues } from './notebook-links.js';
export { linkedNames, kernelComplete, kernelInspect, kernelMacro, prewarmModules, restartKernel } from './kernel-complete.js';


K.reqId = 1;
K.started = false;
// What made the last compile replace the Python process (library objects the
// document modified), for the compile log. Read once, then cleared.
K.lastRestart = null;
export function takeRestartReason() {
  const r = K.lastRestart;
  K.lastRestart = null;
  return r;
}

// ---- kernel execution lock ----
// The Python kernel serializes individual requests, but two JS-side SEQUENCES
// (e.g. the save-triggered compile, which resets the kernel and re-runs every
// cell, and a manual Shift+Enter on one cell) could interleave their requests:
// the single cell would then run right after the reset and BEFORE the imports,
// failing with NameErrors (plt, np…). Every sequence must hold this lock.
K.kernelChain = Promise.resolve();
// How many sequences are running or waiting. `restartKernel` needs to know:
// queueing politely behind a sequence is exactly the wrong thing to do when
// the sequence is the runaway cell you are trying to escape from.
K.pending = 0;
export function kernelSequenceActive() { return K.pending > 0; }
export function withKernelLock(fn) {
  K.pending++;
  const run = K.kernelChain.then(fn, fn);
  // Keep the chain alive even if fn throws.
  K.kernelChain = run.then(() => {}, () => {});
  run.then(() => { K.pending--; }, () => { K.pending--; });
  return run;
}
/** Let go of the lock whatever holds it. Only for a sequence that is known
 *  never to finish (the compile watchdog abandoned it): the chain is a chain
 *  of promises, and one that never settles would hold every later sequence —
 *  every compile, every Mayús+Intro — behind it for the rest of the session. */
export function releaseKernelLock() {
  K.kernelChain = Promise.resolve();
  K.pending = 0;
}

/* ---------------- what the namespace holds (incremental execution) ----------------
   Which version of each cell the kernel's namespace reflects, and what it
   defined: the dependency graph (dep-plan.js) re-runs only the cells a change
   reaches, and early cutoff skips those whose inputs came out equal. See
   exec-state.js for the bookkeeping and why an unknown namespace is never
   reused. */
export const ns = createExecState();

/** The kernel was just reset: the namespace is empty and we know it exactly. */
export const nsReset = (cwd) => ns.reset(cwd);
/** The namespace changed in a way we cannot describe (crash, restart). */
export const nsInvalidate = () => ns.invalidate();
/** A cell ran to completion: `D` is what it defines (the plan's effects). */
export const nsRecord = (key, hash, cwd, reads, D) => ns.record(key, hash, cwd, reads, D);
/** A cell failed or was interrupted. */
export const nsFail = (key, D) => ns.fail(key, D);
/** These cells' results were computed from inputs that have since changed. */
export const nsMarkStale = (keys) => ns.markStale(keys);
export const nsIsStale = (key) => ns.isStale(key);
/** Removed cells whose names a plan just dealt with (executePlan `dropped`). */
export const nsDrop = (keys) => ns.drop(keys);
/** The data files the given cells read, to check against the disk. */
export const nsReads = (keys) => ns.reads(keys);
/** Names bound to immutable values, as the kernel last reported them. */
export const nsImmutable = () => ns.state().immutable;
/** What to run for a program ([{key, hash, info}]). */
export const nsPlan = (program, opts) => ns.plan(program, opts);

/** The key a cell's run is filed under: unique across a project's files. */
export const execKey = (path, docId, cell) => `${path || `doc:${docId}`}::${cellKey(cell)}`;
/** A planner program from [{key, cell, info?}] (`info`: an entry that is not
 *  code, such as a linked notebook's values, says what it defines). */
export const programOf = (entries) => entries.map(({ key, cell, info }) => ({
  key, hash: cell.codeHash, info: info || analyzePython(cell.code),
}));


/* ---------------- what each cell or file gave a name, where it stands ----------------
   \py{x} between two linked files (or cells) that both define x shows the
   x of the one ABOVE it (compiler.js scopeExpressions). The kernel keeps,
   per entry, the values it gave those names (`_SCOPES`); this remembers
   which entries' copies belong to the run the ledger describes, so an entry
   whose copy is missing — or older than its last run — is run again (a
   linked file's values: just loaded again). */
const scopeMarks = new Map(); // entry key -> the ledger record it was taken from
export function markScope(key) {
  const r = ns.state().ran.get(key);
  if (r) scopeMarks.set(key, r);
}
/** Is the kernel's copy of what this entry gave its names current? */
export function scopeCurrent(key) {
  const r = ns.state().ran.get(key);
  return !!r && scopeMarks.get(key) === r;
}
/** Right after a cell ran: keep what it gave these names, for the \py{} below it. */
export async function captureScope(key, names, cwd) {
  if (!isTauri() || !names || !names.length) return;
  try {
    await kernelExec({ id: K.reqId++, nblink: 'capture', key, names, cwd });
    markScope(key);
  } catch (e) {
    // The \py{} falls back to the final value — which may be another file's.
    noteLinkProblem(`no se pudo conservar el valor de ${names.slice(0, 5).join(', ')} tal como lo dejó su celda (${errText(e)}): un \\py{} que lo lea mostrará el último valor`);
  }
}

/** Delete names from the namespace (a removed cell's, before its readers re-run). */
export async function forgetNames(names) {
  if (!isTauri() || !names.length) return;
  await kernelExec({ id: K.reqId++, forget: names });
}

/** Ask the kernel what `from X import *` binds for the modules a program
 *  star-imports and the planner does not know yet (dep-plan.js). Call it
 *  holding the kernel lock, before planning. Never fails: a module it cannot
 *  answer for just keeps its cells as unanalyzable. */
export async function ensureStarNames(program, cwd) {
  if (!isTauri()) return;
  const mods = unknownStarModules(program.map((p) => p.info));
  if (!mods.length) return;
  try {
    await ensureKernel();
    const r = await kernelExec({ id: K.reqId++, starnames: mods, cwd });
    for (const [mod, names] of Object.entries((r && r.starnames) || {})) setStarNames(mod, names);
  } catch (_) { /* the planner falls back to the exact rule */ }
}

/** The interpreter process changed: what it had imported, and what modules
 *  export (a library may have been upgraded), is no longer known. */
export function forgetProcess() {
  warmed.clear();
  missing.clear();
  state.missingModules = [];
  clearStarNames();
}

/* ---------------- handcalcs output, whichever way a cell ran ----------------
   A cell may inject LaTeX into the document ONLY when it declares one of the
   handcalcs cell magics on its own line. Anything else (stdout, results,
   figures) stays in the editor.

   The typeset block is cached by the fingerprint of the cell body. A cell the
   compile skips because the ledger says the kernel already ran it still has to
   contribute its block to the build — and the cache is where that block comes
   from. So EVERY run must fill it, not only the compile's own: this used to
   live in the compiler, and a %%render cell run with Shift+Enter or "Ejecutar
   todo" was recorded in the ledger but never cached. The next compile skipped
   the cell, found nothing to put in its place, and dropped the calculation
   from the PDF — compile after compile, until something forced a re-run. */
export const HANDCALCS_MAGIC = /^\s*%%(render|tex)\b/m;
const renderCache = new Map(); // codeHash -> latex | null
const RENDER_CACHE_MAX = 500;
/** Record what a cell produced for the document (null = nothing). */
export function recordRender(hash, code, res) {
  const latex = res && res.render && HANDCALCS_MAGIC.test(code) ? res.render : null;
  if (!renderCache.has(hash) && renderCache.size >= RENDER_CACHE_MAX) {
    renderCache.delete(renderCache.keys().next().value);
  }
  renderCache.set(hash, latex);
}
/** The block a cell body contributes: LaTeX, null (nothing) or undefined (unknown). */
export const cachedRender = (hash) => renderCache.get(hash);
export const renderKnown = (hash) => renderCache.has(hash);

export async function ensureKernel() {
  if (K.started) return;
  if (!isTauri()) { state.kernelStatus = 'error'; return; }
  state.kernelStatus = 'starting';
  try {
    // Honor the user's chosen interpreter (Python tab) on first start; empty =
    // automatic detection (prefers an interpreter with numpy).
    const path = general.pythonPath;
    const res = path ? await kernelSetPython(path) : await kernelStart();
    if (res && res.python) state.env.python = res.python;
    K.started = true; forgetProcess();
    nsReset(undefined);
    state.kernelStatus = 'ready';
  } catch (e) {
    state.kernelStatus = 'error';
    nsInvalidate();
    throw e;
  }
}

// Choose the interpreter the kernel runs (path = '' / null → automatic). Persists
// the choice and respawns the kernel with it.
export async function setKernelPython(path) {
  if (!isTauri()) return;
  setGeneral({ pythonPath: path || '' });
  state.kernelStatus = 'starting';
  try {
    const res = await kernelSetPython(path);
    K.started = true; forgetProcess();
    forgetLink(); // another interpreter may not read the same value files
    nsReset(undefined);
    state.kernelStatus = 'ready';
    if (res && res.python) state.env.python = res.python;
  } catch (_) {
    state.kernelStatus = 'error';
    nsInvalidate();
  }
}

/* ---- interrupt ----
   A SOFT interrupt first: the kernel raises KeyboardInterrupt inside the
   running cell, exactly like Jupyter, and the variables you spent minutes
   computing survive. The old behaviour — kill the process — meant stopping a
   runaway loop also threw away the whole session.

   Pressing stop again within a few seconds escalates to the hard kill, for the
   cases a soft interrupt cannot reach (a C extension spinning without ever
   checking signals).

   That escalation used to be invisible: the button said "Interrumpir" before
   and after, so someone whose soft interrupt had not taken had no reason to
   press it a second time rather than conclude the button was broken. Two
   seconds after a soft interrupt that has not landed, `state.kernelForceHint`
   goes true and the button says so. */
K.interrupting = false;
K.lastInterruptAt = 0;
K.hintTimer = 0;

export function clearForceHint() {
  if (K.hintTimer) { clearTimeout(K.hintTimer); K.hintTimer = 0; }
  state.kernelForceHint = false;
}

export async function interruptKernel() {
  if (!isTauri()) return;
  const now = Date.now();
  // Once the hint is up, the next press escalates however long the user took
  // to read it — the 4 s window alone gave them two seconds to notice, decide
  // and click.
  const hard = state.kernelForceHint === true || now - K.lastInterruptAt < 4000;
  K.lastInterruptAt = now;
  K.interrupting = true;
  clearForceHint();
  try { await kernelInterrupt(hard); } catch (_) { /* best effort */ }
  if (hard) {
    // The process is gone: the next request respawns an empty kernel.
    K.started = false; forgetProcess();
    nsInvalidate();
    state.kernelStatus = 'ready';
  } else {
    // The cell will come back with a KeyboardInterrupt; the namespace kept
    // whatever the cell had already assigned, so it is no longer describable.
    nsInvalidate();
    // Still running two seconds on? The signal did not reach the cell. Offer
    // the escalation instead of leaving the user guessing.
    K.hintTimer = setTimeout(() => {
      K.hintTimer = 0;
      if (state.kernelStatus === 'busy') state.kernelForceHint = true;
    }, 2000);
  }
}

/**
 * Run a block of Python in the kernel.
 * @param {string} code
 * @param {{cwd?: string, reset?: boolean, watch?: string[]}} opts  `watch`: names
 *   whose value the response should say came out unchanged (early cutoff)
 */
export async function runCellCode(code, { cwd, reset, watch } = {}) {
  if (!isTauri()) {
    return {
      ok: false,
      stdout: '',
      stderr: tr('Las celdas Python requieren la app de escritorio (npm run tauri:dev).', 'Python cells need the desktop app (npm run tauri:dev).'),
      result: null,
      images: [],
    };
  }
  try {
    // Inside the try: a Python that cannot start is this cell's error, shown
    // in it — not an exception that left the cell spinning forever.
    await ensureKernel();
    state.kernelStatus = 'busy';
    // The user's "tiempo máximo por celda", if any (kernel.rs enforces it:
    // a soft interrupt first, a new interpreter if that is ignored).
    const timeout_ms = Math.max(0, +general.cellTimeout || 0) * 1000;
    let res = await kernelExec({ id: K.reqId++, code, cwd, reset: !!reset, watch: watch || [], timeout_ms });
    if (reset && res && Array.isArray(res.restart) && res.restart.length) {
      // The document modified a library in the running process
      // (`scipy.constants.g = 10`, `math.pi = …`): no in-process reset can
      // undo that, so the kernel asked for a new process. Replacing it here,
      // inside the caller's sequence, keeps the compile's promise — every
      // result comes from the document as it is now.
      await kernelReset();
      K.started = true; forgetProcess();
      K.lastRestart = res.restart;
      if (code && code.trim()) res = await kernelExec({ id: K.reqId++, code, cwd, watch: watch || [], timeout_ms });
      else res = { ...res, restarted: true };
    }
    if (reset) nsReset(cwd);
    if (res && Array.isArray(res.immutable)) ns.setImmutable(res.immutable);
    state.kernelStatus = res.ok ? 'ready' : 'error';
    return res;
  } catch (e) {
    state.kernelStatus = 'error';
    nsInvalidate();
    // A user interrupt kills the kernel, so the in-flight request fails — show a
    // clear "interrupted" message instead of the generic "terminated" one.
    const msg = K.interrupting
      ? tr('⏹ Ejecución interrumpida por el usuario.', '⏹ Run interrupted by the user.')
      : String((e && e.message) || e);
    return {
      ok: false,
      stdout: '',
      stderr: msg,
      result: null,
      images: [],
    };
  } finally {
    K.interrupting = false;
    clearForceHint();
    if (state.kernelStatus === 'busy') state.kernelStatus = 'ready';
  }
}

/**
 * Evaluate a list of \py{...} expressions in the kernel namespace.
 * @returns {Promise<Record<string,{ok:boolean,value:string}>>}
 */
export async function evalExpressions(exprs, { cwd, silent, scopes } = {}) {
  if (!isTauri() || !exprs.length) return {};
  // `silent` (the editor's live ghost values) must not flip the status indicator
  // on every keystroke, nor mark the kernel busy. Nor may it change the
  // namespace: `pure` makes the kernel skip expressions with side effects
  // (\py{lst.pop()}, \py{next(it)}, \py{rng.random()}), which would otherwise
  // run every half second and shift the values the next compile prints.
  try {
    await ensureKernel();
    if (!silent) state.kernelStatus = 'busy';
    const res = await kernelExec({ id: K.reqId++, evals: exprs, cwd, pure: !!silent, scopes: scopes || {} });
    if (!silent) state.kernelStatus = 'ready';
    return res.evals || {};
  } catch (e) {
    if (!silent) state.kernelStatus = 'error';
    nsInvalidate();
    // Surface the failure on every expression: the compile log then explains
    // each missing value instead of silently substituting with no clue.
    const msg = String((e && e.message) || e);
    const out = {};
    for (const x of exprs) out[x] = { ok: false, value: msg };
    return out;
  }
}


