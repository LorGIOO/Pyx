// What can be done to a Python cell: run it, edit it, and the actions VSCode puts on a notebook cell.
import { state as appState } from '../core/state.js';
import { dirOf, baseName } from '../core/paths.js';
import { notebookRefs, resolveLinkPath, loadNotebook, documentReads, documentDefs } from './notebooks.js';
import { findPyExprs, collectPyIfConds } from '../compile/latex-bridge.js';
import { randomId } from '../core/hash.js';
import { docIdOf } from './doc-id.js';
import { CELL_OPEN, CELL_CLOSE, cellKey, parseCells, cellAtLine } from './cell-parse.js';
import { runCellCode, withKernelLock, recordRender, takeRestartReason, nsRecord, nsFail, nsMarkStale, nsDrop, nsPlan, nsSettle, execKey, programOf, forgetNames, ensureStarNames, resolveNotebook, runLinkEntry, saveNotebookValues, nsHasRun } from './cell-runner.js';
import { executePlan } from './dep-plan.js';
import { general } from '../solid/stores/settingsStore.js';
import { broadcastCellRefresh } from './setup.js';
import { getOutput, setOutput, deleteOutput, clearDoc } from './cell-outputs.js';
import { ansiRuns } from './ansi.js';
import { t as tr } from '../core/i18n.js';
import { pyxActive, activeCwd, ensureCellIds } from './cells.js';

/* ---------- run / edit actions ---------- */
let execCounter = 0; // notebook-style [1], [2], ...

// The path a document is saved at (cells of unsaved documents are keyed by id).
export function docPath(docId) {
  const d = appState.documents.find((x) => x.id === docId);
  return d ? d.path : undefined;
}

/**
 * This document's cells as a planner program, and the keys they run under —
 * with every Jupyter notebook it links (\pynotebook{…}) in its place: as ONE
 * entry that loads the notebook's values (from its live Jupyter kernel, or
 * the snapshot of the last ones), or — only when there are none — as its
 * code cells, exactly as a compile does (same keys, same folder;
 * cell-runner.js resolveNotebook). Call it holding the kernel lock.
 * `nbErrors`: lines explaining what went wrong with a notebook (unreadable,
 * variables Jupyter does not have), shown when a cell that reads it fails.
 * `fresh`: the namespace is about to be emptied.
 */
async function rootLinks(path) {
  if (!path) return [];
  try {
    const m = await import('../compile/compiler.js'); // dynamic: compiler.js imports this module
    return (await m.rootLinkRefs(path)).map((r) => ({ ...r, line: 0, fromRoot: true }));
  } catch (_) {
    return [];
  }
}

async function docProgram(docId, cells, view = null, cwd = undefined, { fresh = false } = {}) {
  const path = docPath(docId);
  const own = cells.map((cell) => ({ key: execKey(path, docId, cell), cell }));
  const prefix = `${path || `doc:${docId}`}::`;
  const text = view ? view.state.doc.toString() : '';
  // The ROOT's links count too when this is one of its chapters: a compile
  // sees them, so Mayús+Intro in the chapter must see the same variables.
  const refs = view ? [...(await rootLinks(path)), ...notebookRefs(text)] : [];
  const nbErrors = [];
  const nbPrefixes = [];
  const plans = new Map(); // notebook path -> resolveNotebook result
  let entries = own;
  if (refs.length) {
    const codes = cells.map((c) => c.code);
    // What the document reads — its cells, \py{} and \pyif{} — is what it
    // takes from the notebook (the same names a compile asks for).
    const needed = documentReads(codes, [...findPyExprs(text).map((e) => e.expr), ...collectPyIfConds(text)]);
    const ownDefs = documentDefs(codes);
    entries = [];
    let k = 0;
    for (const ref of refs) {
      while (k < own.length && own[k].cell.headerLine < ref.line) entries.push(own[k++]);
      const nbPath = await resolveLinkPath(cwd || dirOf(path), ref.raw, ref.cmd, ref.fromRoot ? null : dirOf(path));
      if (!nbPath) {
        nbErrors.push(tr(`✗ No se pudo leer el cuaderno \\pynotebook{${ref.raw}}: guarda el documento para que su ruta tenga desde dónde partir`, `✗ Could not read the notebook \\pynotebook{${ref.raw}}: save the document so that its path has somewhere to start from`));
        continue;
      }
      nbPrefixes.push(`${nbPath}::`);
      try {
        const nbCells = await loadNotebook(nbPath);
        if (plans.has(nbPath)) continue; // linked twice: it takes part once, where it first appears
        let plan = null;
        if (nbCells.length) {
          plan = await resolveNotebook(nbPath, nbCells, needed, cwd || dirOf(path), { fresh, own: ownDefs });
          plans.set(nbPath, plan);
          if (plan.missing && plan.missing.length) {
            nbErrors.push(plan.source === 'jupyter'
              ? tr(`✗ Jupyter no tiene ${plan.missing.join(', ')} (${baseName(nbPath)}): ejecuta en Jupyter las celdas que las definen`, `✗ Jupyter does not have ${plan.missing.join(', ')} (${baseName(nbPath)}): run the cells that define them in Jupyter`)
              : tr(`✗ Los valores guardados de ${baseName(nbPath)} no incluyen ${plan.missing.join(', ')}`, `✗ The saved values of ${baseName(nbPath)} do not include ${plan.missing.join(', ')}`));
          }
        }
        if (plan) entries.push(...plan.entries);
      } catch (e) {
        nbErrors.push(`✗ ${tr('No se pudo leer el cuaderno', 'Could not read the notebook')} \\pynotebook{${ref.raw}}: ${String((e && e.message) || e)}`);
      }
    }
    while (k < own.length) entries.push(own[k++]);
  }
  return {
    entries,
    program: programOf(entries),
    owned: (key) => key.startsWith(prefix) || nbPrefixes.some((p) => key.startsWith(p)),
    nbErrors,
    plans,
    nbRan: new Set(), // notebooks whose cells ran (runEntry)
  };
}

/** Run one entry of a document's program: its own cell (output shown in the
 *  editor), a linked notebook's values (loaded, nothing runs) or — when it
 *  has no values to take — one of the notebook's cells (from its folder). */
function runEntry(docId, entry, cwd, meta, prog) {
  if (entry.link) return runLinkEntry(entry, cwd, meta);
  if (entry.notebook) {
    if (prog) prog.nbRan.add(entry.cell.notebook);
    return execCellFor(null, null, entry.cell, cwd, { ...meta, runCwd: entry.cell.dir });
  }
  return execCell(docId, entry.cell, cwd, meta);
}

/** A notebook whose cells had to run here: keep its values, so it is not run
 *  again (they are loaded next time). Holding the kernel lock. */
async function saveRanNotebooks(prog, cwd) {
  for (const nbPath of prog.nbRan) {
    const plan = prog.plans.get(nbPath);
    if (plan && plan.mode === 'run' && nsHasRun(plan.entries)) await saveNotebookValues(nbPath, plan, cwd);
  }
}

/** A linked notebook's cell failed (or a notebook could not be read) while
 *  running `target`: say so in that cell's output — the notebook's own
 *  output is not on screen, and a NameError alone would not explain it. */
function reportNotebookProblem(docId, target, fail, nbErrors) {
  const lines = [];
  if (fail && fail.entry.link) {
    const e = fail.res.error;
    lines.push(`✗ ${(e && e.msg) || fail.res.stderr || tr('no se pudieron cargar los valores del cuaderno', 'the notebook values could not be loaded')} (${baseName(fail.entry.cell.notebook)})`);
  } else if (fail) {
    const e = fail.res.error;
    const what = e ? `${e.type}: ${e.msg}${e.line != null ? ` (línea ${e.line} de la celda)` : ''}` : (fail.res.stderr || 'error');
    lines.push(tr(`✗ Falló el cuaderno ${baseName(fail.entry.cell.notebook)}, celda ${fail.entry.cell.nth}: ${what}`, `✗ The notebook ${baseName(fail.entry.cell.notebook)} failed, cell ${fail.entry.cell.nth}: ${what}`));
  }
  for (const m of nbErrors || []) lines.push(m);
  if (!lines.length || !target) return;
  const key = cellKey(target);
  const prev = getOutput(docId, key) || {};
  if (!fail && prev.ok !== false) return; // the cell ran fine: nothing to explain
  setOutput(docId, key, {
    ...prev, ok: false, running: false, codeHash: target.codeHash,
    stderr: [prev.stderr, ...lines].filter(Boolean).join('\n'),
  });
  broadcastCellRefresh();
}

// Internal executor — callers must hold the kernel lock. The lock keeps a cell
// run from slipping INTO another sequence (e.g. between the compile's kernel
// reset and its import cells), which produced phantom NameErrors (plt, np…).
// `meta`: the key it runs under, what it defines (D) and the names whose
// value the kernel should report as unchanged (early cutoff).
async function execCell(docId, cell, cwd, meta = {}) {
  const key = cellKey(cell);
  const prev = getOutput(docId, key) || {};
  setOutput(docId, key, { ...prev, running: true, codeHash: cell.codeHash });
  broadcastCellRefresh();
  const t0 = performance.now();
  const res = await runCellCode(cell.code, { cwd, watch: meta.watch });
  const ms = performance.now() - t0;
  const count = res.ok ? ++execCounter : prev.count || null;
  setOutput(docId, key, { ...res, running: false, count, ms, codeHash: cell.codeHash });
  // What this cell puts in the document, for a compile that later skips it.
  recordRender(cell.codeHash, cell.code, res);
  const nsKey = meta.key || execKey(docPath(docId), docId, cell);
  if (res.ok) nsRecord(nsKey, cell.codeHash, cwd, res.reads, meta.D);
  else nsFail(nsKey, meta.D);
  broadcastCellRefresh();
  return res;
}

/* A MANUALLY run handcalcs cell (%%render/%%tex) IS document content: the PDF
   must show it right away, so a background compile fires automatically after
   the run. Debounced (run-all fires once at the end) and it retries while a
   compile is in flight. */
let hcTimer = null;

function scheduleHandcalcsCompile() {
  clearTimeout(hcTimer);
  const fire = () => {
    if (appState.compiling) { hcTimer = setTimeout(fire, 300); return; }
    const d = appState.documents[appState.activeIndex];
    if (!d || d.kind || !d.path) return; // unsaved docs can't compile yet
    import('../compile/compiler.js').then((m) => m.compileActive(false)).catch(() => {});
  };
  hcTimer = setTimeout(fire, 120);
}

/**
 * Mayús+Intro. Reactive by default, like marimo: the cell runs, and so does
 * every cell that depends on what it defines — only those, and only if what
 * they read actually changed. A cell it needs that has never run runs first.
 * With "Ejecución reactiva" off it is Jupyter's: this cell alone, and the
 * cells that depend on it are marked outdated.
 */
async function runOne(view, cell) {
  const docId = docIdOf(view.state);
  const cwd = await activeCwd();
  let render = false;
  await withKernelLock(async () => {
    const cells = parseCells(view.state);
    const prog = await docProgram(docId, cells, view, cwd);
    const { entries, program, owned, nbErrors } = prog;
    const me = entries.findIndex((e) => !e.notebook && cellKey(e.cell) === cellKey(cell));
    if (me < 0) return;
    const target = entries[me].cell;
    await ensureStarNames(program, cwd);
    const plan = nsPlan(program, { dir: cwd, forced: [entries[me].key], interactive: true, owned });
    const meta = (i, watch) => ({ key: entries[i].key, D: plan.effects[i].D, watch });
    if (plan.mode !== 'graph' || general.reactiveCells === false) {
      // A linked notebook's values above it are loaded first if they are not
      // in the namespace yet: that runs nothing, and the cell can read them.
      for (let i = 0; i < me; i++) {
        if (entries[i].link && !nsHasRun([entries[i]])) await runEntry(docId, entries[i], cwd, meta(i), prog);
      }
      const res = await execCell(docId, target, cwd, meta(me));
      render = !!(res && res.ok && res.render);
      if (plan.mode === 'graph') {
        // What depends on this cell now holds results from its old version.
        nsMarkStale(plan.run.filter((i) => i > me).map((i) => entries[i].key));
        // It needed a fresher input than the namespace had: its own result
        // is not reproducible until the cells above run again.
        if (plan.run.some((i) => i < me)) nsMarkStale([entries[me].key]);
        nsSettle({ ran: [me], skipped: [], notRun: plan.run.filter((i) => i !== me) });
        broadcastCellRefresh();
      }
      reportNotebookProblem(docId, target, null, nbErrors);
      return;
    }
    let nbFail = null;
    const out = await executePlan(plan, {
      forget: forgetNames,
      dropped: nsDrop,
      run: async (i, watch) => {
        const res = await runEntry(docId, entries[i], cwd, meta(i, watch), prog);
        if (res && res.ok && res.render && !entries[i].notebook) render = true;
        if (res && res.ok === false && entries[i].notebook) nbFail = { entry: entries[i], res };
        return res;
      },
    });
    if (!out.ok) { nsMarkStale(out.notRun.map((i) => entries[i].key)); broadcastCellRefresh(); }
    nsSettle(out);
    await saveRanNotebooks(prog, cwd);
    reportNotebookProblem(docId, target, nbFail, nbErrors);
  });
  if (render) scheduleHandcalcsCompile();
}

function findByKey(view, key) {
  return parseCells(view.state).find((c) => cellKey(c) === key) || null;
}

export function runCellByKey(view, key) {
  const cells = ensureCellIds(view);
  // The id assignment may have turned an ordinal key into a real id: re-locate
  // by position rather than by the (possibly stale) key.
  const cell = cells.find((c) => cellKey(c) === key)
    || (key.startsWith('#') ? cells[+key.slice(1)] : null);
  if (cell) runOne(view, cell);
}

export function deleteCellByKey(view, key) {
  const cell = findByKey(view, key);
  if (!cell) return;
  const docId = docIdOf(view.state);
  const from = view.state.doc.line(cell.headerLine).from;
  const endLine = view.state.doc.line(cell.endLine);
  const to = cell.endLine < view.state.doc.lines ? view.state.doc.line(cell.endLine + 1).from : endLine.to;
  view.dispatch({ changes: { from, to, insert: '' } });
  deleteOutput(docId, key);
  view.focus();
}

/* ---------- the actions VSCode puts on a notebook cell ----------
   Same set, same meaning, so muscle memory transfers: run everything above,
   run this one and everything below, split at the caret, and a "…" menu for
   the rest. They all go through the kernel lock, because a half-run sequence
   leaves the namespace describing a document that never existed. */

/** Run cells[from…to) in order, stopping at the first failure. The cells
 *  below the range that depend on it are marked outdated. */
async function runRange(view, from, to) {
  const docId = docIdOf(view.state);
  const cwd = await activeCwd();
  let render = false;
  await withKernelLock(async () => {
    const cells = parseCells(view.state);
    const prog = await docProgram(docId, cells, view, cwd);
    const { entries, program, owned, nbErrors } = prog;
    // The document cells [from, to) and the notebook cells linked among them
    // (above the first one too, when the range starts at the top).
    const at = (c) => entries.findIndex((e) => !e.notebook && cellKey(e.cell) === cellKey(c));
    const start = from <= 0 ? 0 : at(cells[from]);
    const end = to >= cells.length ? entries.length : at(cells[to]);
    if (start < 0 || end < 0) return;
    const keys = entries.slice(start, end).map((e) => e.key);
    await ensureStarNames(program, cwd);
    const plan = nsPlan(program, { dir: cwd, forced: keys, interactive: true, owned });
    let last = null;
    const ran = [];
    for (let i = start; i < end; i++) {
      const res = await runEntry(docId, entries[i], cwd, { key: entries[i].key, D: plan.effects[i].D }, prog);
      if (!entries[i].notebook) last = entries[i].cell;
      if (res && res.ok === false) {
        nsMarkStale(entries.slice(i + 1, end).map((e) => e.key));
        // A notebook cell stopped the run: say it on the next cell of the document.
        if (entries[i].notebook) {
          const next = entries.slice(i + 1).find((e) => !e.notebook);
          reportNotebookProblem(docId, (next && next.cell) || last, { entry: entries[i], res }, nbErrors);
        }
        break;
      }
      ran.push(i);
      if (res && res.render && !entries[i].notebook) render = true;
    }
    if (plan.mode === 'graph') {
      const notRun = plan.run.filter((i) => i >= end);
      nsMarkStale(notRun.map((i) => entries[i].key));
      // A list one of these cells appends to, and the cell that creates it
      // above the range: the next compile starts from scratch.
      nsSettle({ ran, skipped: [], notRun: [...notRun, ...plan.run.filter((i) => i > (ran.at(-1) ?? -1) && i < end)] });
    }
    await saveRanNotebooks(prog, cwd);
  });
  broadcastCellRefresh();
  if (render) scheduleHandcalcsCompile();
}

function indexOfKey(view, key) {
  return ensureCellIds(view).findIndex((c) => cellKey(c) === key);
}

/** Everything ABOVE this cell — what you run to rebuild the state it needs. */
export function runCellsAbove(view, key) {
  const i = indexOfKey(view, key);
  if (i > 0) runRange(view, 0, i);
}

/** This cell and everything BELOW it. */
export function runCellsBelow(view, key) {
  const i = indexOfKey(view, key);
  if (i >= 0) runRange(view, i, Infinity);
}

/**
 * Split the cell at the caret: the lines above stay, the rest becomes a new
 * cell right below. The result of the original cell stays with the original
 * (its id does not move), which is what VSCode does too.
 */
export function splitCellByKey(view, key) {
  const cell = findByKey(view, key);
  if (!cell) return;
  const head = view.state.selection.main.head;
  const ln = view.state.doc.lineAt(head).number;
  // Only meaningful strictly inside the code, with a line on each side.
  if (ln <= cell.headerLine + 1 || ln > cell.endLine - 1) return;
  const at = view.state.doc.line(ln).from;
  const insert = `${CELL_CLOSE}\n${CELL_OPEN} id=${randomId()}\n`;
  view.dispatch({ changes: { from: at, insert }, selection: { anchor: at + insert.length } });
  view.focus();
}

/** Insert an empty cell immediately above or below this one. */
export function insertCellNear(view, key, where) {
  const cell = findByKey(view, key);
  if (!cell) return;
  const doc = view.state.doc;
  const at = where === 'above'
    ? doc.line(cell.headerLine).from
    : (cell.endLine < doc.lines ? doc.line(cell.endLine + 1).from : doc.line(cell.endLine).to);
  const open = `${CELL_OPEN} id=${randomId()}`;
  const snippet = `${open}\n\n${CELL_CLOSE}\n`;
  const pre = where === 'above' || at === doc.length ? '' : '';
  view.dispatch({
    changes: { from: at, insert: pre + snippet },
    selection: { anchor: at + pre.length + open.length + 1 },
  });
  view.focus();
}

/** The cell's code, as text — for "copiar celda". */
export function cellText(view, key) {
  const cell = findByKey(view, key);
  return cell ? cell.code : '';
}

/** Did this cell actually produce anything? */
export function hasOutput(out) {
  if (!out) return false;
  return !!(out.stdout || out.stderr || out.error || out.count
    || (out.result != null && out.result !== '')
    || (out.displays && out.displays.length) || (out.images && out.images.length));
}

/** Everything the output shows, as plain text — for "copiar la salida". */
export function outputText(out) {
  if (!out) return '';
  const parts = [];
  // What the output SHOWS: colour codes gone, progress lines (CR) settled.
  const plain = (t) => ansiRuns(t).map((r) => r.text).join('');
  if (out.stdout) parts.push(plain(out.stdout));
  if (out.stderr) parts.push(plain(out.stderr));
  if (out.error) {
    const e = out.error;
    parts.push(`${e.type || 'Error'}: ${e.msg || ''}`.trim());
  }
  if (out.result != null && out.result !== '') parts.push(String(out.result));
  return parts.join('\n').replace(/\n+$/, '');
}

export function copyText(text) {
  if (!text) return;
  try {
    navigator.clipboard.writeText(text);
  } catch (_) {
    // Clipboard API unavailable (older WebView2 / no focus): fall back.
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (__) {}
    ta.remove();
  }
}

export function runCellAtCursor(view) {
  if (!pyxActive()) return false;
  const ln = view.state.doc.lineAt(view.state.selection.main.head).number;
  if (!cellAtLine(parseCells(view.state), ln)) return false;
  const cells = ensureCellIds(view);
  const cell = cellAtLine(cells, view.state.doc.lineAt(view.state.selection.main.head).number);
  if (cell) { runOne(view, cell); return true; }
  return false;
}

// Shift+Enter, Jupyter-style: run the cell AND move the cursor below it. When
// the cell is the last line of the document, a new line is created so you can
// keep writing right away.
export function runCellAndAdvance(view) {
  if (!pyxActive()) return false;
  const ln0 = view.state.doc.lineAt(view.state.selection.main.head).number;
  if (!cellAtLine(parseCells(view.state), ln0)) return false;
  const cells = ensureCellIds(view);
  const cell = cellAtLine(cells, view.state.doc.lineAt(view.state.selection.main.head).number);
  if (!cell) return false;
  runOne(view, cell);
  const doc = view.state.doc;
  if (cell.endLine >= doc.lines) {
    view.dispatch({
      changes: { from: doc.length, insert: '\n' },
      selection: { anchor: doc.length + 1 },
      scrollIntoView: true,
    });
  } else {
    view.dispatch({
      selection: { anchor: doc.line(cell.endLine + 1).from },
      scrollIntoView: true,
    });
  }
  view.focus();
  return true;
}

/**
 * Run ONE cell identified by its stable key — through a view when the file is
 * open (inline outputs update) or directly against the kernel otherwise. Used
 * by the multi-file compiler. Callers must hold the kernel lock.
 */
export async function execCellFor(view, docId, cell, cwd, meta = {}) {
  if (view && docId != null) return execCell(docId, cell, cwd, meta);
  // `runCwd`: where the code runs, when not the project's folder — a linked
  // notebook's cells run from the notebook's own folder, as in Jupyter. The
  // namespace bookkeeping stays on the project's (`cwd`).
  const res = await runCellCode(cell.code, { cwd: meta.runCwd || cwd, watch: meta.watch });
  recordRender(cell.codeHash, cell.code, res);
  if (res.ok) nsRecord(meta.key, cell.codeHash, cwd, res.reads, meta.D);
  else nsFail(meta.key, meta.D);
  return res;
}

/**
 * Run every cell of the document.
 *
 * INCREMENTAL BY DEFAULT: the dependency graph (dep-plan.js) runs only the
 * cells whose code changed and what they reach, with early cutoff. Anything
 * it cannot follow falls back to the exact rule — run from the first cell
 * that differs, or reset and run everything.
 *
 * `force` (the "Run all" button) always resets: it is the ground truth.
 */
async function runAllCellsHeld(view, { force = false, cwd } = {}) {
  if (!pyxActive()) return;
  const docId = docIdOf(view.state);
  const cells = parseCells(view.state);
  const dir = cwd !== undefined ? cwd : await activeCwd();
  // "Ejecutar todo" starts from an empty namespace, but a linked notebook's
  // values are still loaded, not recomputed.
  const prog = await docProgram(docId, cells, view, dir, { fresh: force });
  const { entries, program, nbErrors } = prog;
  if (!entries.length) return;
  if (!force) await ensureStarNames(program, dir);
  let plan = force ? null : nsPlan(program, { dir });
  if (!plan || plan.mode === 'full') {
    await runCellCode('', { cwd: dir, reset: true });
    takeRestartReason(); // reported by compiles only
    plan = nsPlan(program, { dir });
  }
  let nbFail = null;
  const out = await executePlan(plan, {
    forget: forgetNames,
    dropped: nsDrop,
    run: async (i, watch) => {
      const res = await runEntry(docId, entries[i], dir, { key: entries[i].key, D: plan.effects[i].D, watch }, prog);
      if (res && res.ok === false && entries[i].notebook) nbFail = { entry: entries[i], res, at: i };
      return res;
    },
  });
  if (!out.ok) nsMarkStale(out.notRun.map((i) => entries[i].key));
  if (!nsSettle(out) && out.ok) return runAllCellsHeld(view, { force: true, cwd: dir });
  await saveRanNotebooks(prog, dir);
  if (nbFail || nbErrors.length) {
    // On the first cell of the document the problem kept from running.
    const after = nbFail ? entries.slice(nbFail.at + 1).find((e) => !e.notebook) : null;
    const first = entries.find((e) => !e.notebook);
    reportNotebookProblem(docId, ((after || first) || {}).cell, nbFail, nbErrors);
  }
}

export async function runAllCells(view, { force = true } = {}) {
  if (!pyxActive()) return;
  // Cells of its own, or a linked notebook's (\pynotebook) to run.
  if (!parseCells(view.state).length && !notebookRefs(view.state.doc.toString()).length) return;
  const cells = ensureCellIds(view);
  const docId = docIdOf(view.state);
  // One lock for the WHOLE sequence: reset + every cell runs atomically, so a
  // concurrent Shift+Enter can never land between the reset and the imports.
  await withKernelLock(() => runAllCellsHeld(view, { force }));
  // If any cell produced a handcalcs render, refresh the PDF now (one compile
  // for the whole run, not one per cell).
  const any = cells.some((c) => {
    const o = getOutput(docId, cellKey(c));
    return o && o.ok && o.render;
  });
  if (any) scheduleHandcalcsCompile();
}

// Ctrl+A: inside a cell selects only the cell's code; otherwise returns false
// so the editor's default "select all" runs.
export function selectCellOrAll(view) {
  const ln = view.state.doc.lineAt(view.state.selection.main.head).number;
  const cell = cellAtLine(parseCells(view.state), ln);
  if (!cell || cell.endLine - 1 < cell.headerLine + 1) return false;
  const from = view.state.doc.line(cell.headerLine + 1).from;
  const to = view.state.doc.line(cell.endLine - 1).to;
  view.dispatch({ selection: { anchor: from, head: to } });
  return true;
}

export function clearCellOutputs(view) {
  if (view) clearDoc(docIdOf(view.state));
  broadcastCellRefresh();
}

// New cells are EMPTY with the caret already inside (Ctrl+Alt+C), so you can
// start typing instantly without clicking into the cell. The stable id is
// written from the start.
export function insertCellTemplate(view) {
  if (!pyxActive()) return; // cells exist only in text documents
  const line = view.state.doc.lineAt(view.state.selection.main.head);
  const prefix = line.length ? '\n' : '';
  const open = `${CELL_OPEN} id=${randomId()}`;
  const snippet = `${prefix}${open}\n\n${CELL_CLOSE}\n`;
  view.dispatch({
    changes: { from: line.to, insert: snippet },
    selection: { anchor: line.to + prefix.length + open.length + 1 },
  });
  view.focus();
}
