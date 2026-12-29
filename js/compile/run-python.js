// The Python half of a compile: run the project's cells that a change reaches,
// in document order, and evaluate every \py{} and \pyif{} of its files.
import { state } from '../core/state.js';
import { getViewOfDoc } from '../editor/setup.js';
import { fileStamps } from '../core/platform.js';
import { samePath } from '../core/paths.js';
import { t } from '../core/i18n.js';
import { execCellFor } from '../editor/cells.js';
import { cellKey } from '../editor/cell-parse.js';
import { docIdOf } from '../editor/doc-id.js';
import {
  runCellCode, evalExpressions, withKernelLock, nsReads, nsPlan, nsSettle, nsMarkStale, nsDrop,
  HANDCALCS_MAGIC, cachedRender, renderKnown, takeRestartReason,
  execKey, programOf, forgetNames, ensureStarNames, resolveNotebook, runLinkEntry,
  saveNotebookValues, notebookNote, nsHasRun, captureScope, scopeCurrent, takeLinkProblems,
} from '../editor/cell-runner.js';
import { setLinkWatch } from '../editor/link-watch.js';
import { executePlan } from '../editor/dep-plan.js';
import { scopeExpressions, applyScopeTags, occurrencesOf } from './py-scope.js';
import { setScopedValues, refreshGhostIn } from '../editor/py-ghost.js';
import { documentReads, documentDefs } from '../editor/notebooks.js';
import { findPyExprs, collectPyIfConds, pyifKey, baseName } from './latex-bridge.js';
import { C } from './compile-state.js';
import { beat } from './compile-control.js';

/** Of these cells, the ones that read a file that has changed since. */
async function changedReads(keys) {
  const deps = nsReads(keys);
  if (!deps.length) return [];
  const st = await fileStamps(deps.map((d) => d.path));
  return deps.filter((d, i) => !st[i] || st[i].mtime !== d.mtime || st[i].size !== d.size).map((d) => d.key);
}

/**
 * @param files     the project's tree (gatherTree); each file gets its `tagged`
 *                  text and its `renders` (the handcalcs blocks)
 * @param phase     the compile's stopwatch: `cells`, `ran` and `total` are filled in
 * @param mine      false once the watchdog has abandoned this compile
 * @returns null when abandoned, else the values and what to tell the user
 */
export async function runProjectPython({ files, rootPath, cwd, pythonOnly, fresh, phase, mine }) {
  const pyFiles = [...files.keys()].filter((p) => files.get(p).isPyx);
  let problems = '';
  let pythonNote = ''; // why the Python process was replaced, if it was
  const cellProblem = (label, stderr, docLine) => {
    const last = (stderr || '').split('\n').filter((l) => l.trim()).pop();
    const at = docLine ? ` · ${t('línea', 'line')} ${docLine}` : '';
    problems += `\n[${label}${at}] ${last || t('error de ejecución', 'runtime error')}`;
  };
  let pyValExprs = pythonOnly ? [] : [
    ...new Set(pyFiles.flatMap((p) => files.get(p).pyExprs.map((e) => e.expr))),
  ];
  // \pyif{cond}{…}{…} conditions are evaluated as bool(cond) alongside \py{}.
  let condExprs = pythonOnly ? [] : [
    ...new Set(pyFiles.flatMap((p) => files.get(p).conds)),
  ];
  let exprs = [...pyValExprs, ...condExprs.map(pyifKey)];
  let valueMap = {};
  const nbFiles = [...files.values()].filter((f) => f.notebooks);
  const anyCells = pyFiles.some((p) => files.get(p).cells.length > 0)
    || nbFiles.some((f) => [...f.notebooks.values()].some((nb) => nb.cells.length > 0));
  // A notebook that could not be read is said, with the reason: its
  // variables are then missing, and the NameError alone would not explain why.
  let nbProblems = '';
  const nbNotes = []; // where each linked notebook's values came from (log)
  let watched = [];   // the linked files this compile used (link-watch.js)
  for (const f of nbFiles) {
    for (const nb of f.notebooks.values()) {
      if (nb.error) nbProblems += `\n[${baseName(nb.path || nb.raw)}] ${t('No se pudo leer', 'Could not read')}: ${nb.error}`;
    }
  }

  if (anyCells || exprs.length) {
    /* Linked notebooks (\pynotebook): their VALUES, or their cells.
       The document takes the variables it uses from the notebook's live
       Jupyter kernel — or from the snapshot of the last ones while the
       notebook's code is unchanged — and nothing of the notebook runs.
       Only when neither exists do its cells run here (and a snapshot is
       taken from that run). See cell-runner.js resolveNotebook. */
    const docCodes = nbFiles.length ? pyFiles.flatMap((p) => files.get(p).cells.map((c) => c.code)) : [];
    const docNeeds = nbFiles.length ? documentReads(docCodes, [...pyValExprs, ...condExprs]) : null;
    const docOwn = nbFiles.length ? documentDefs(docCodes) : null;
    const nbPlans = new Map(); // notebook path -> resolveNotebook result
    /* The project's cells in EXECUTION order: document order, descending
       into each \input where it appears. gatherTree already recorded that
       order as a flat event list per file (analyzeFile), so this walks it
       directly instead of re-splitting every file of the project.
       Runs inside the kernel lock: resolving a notebook asks the kernel. */
    let runOrder = [];
    let program = [];
    let scope = { scopes: {}, captures: new Map() }; // py-scope.js
    const nbRan = new Set();   // notebooks whose cells ran in this compile
    const nbSaved = new Set(); // ... and whose values were then saved
    const nbFresh = new Map(); // notebook → names its cells that ran define
    const prepare = async (fresh) => {
      nbPlans.clear();
      for (const f of nbFiles) {
        for (const nb of f.notebooks.values()) {
          if (nbPlans.has(nb.path) || !nb.cells.length) continue;
          nbPlans.set(nb.path, await resolveNotebook(nb.path, nb.cells, docNeeds, cwd, { fresh, own: docOwn }));
        }
      }
      runOrder = [];
      const seen = new Set();
      const placed = new Set(); // a notebook linked twice takes part once, where it first appears
      const visits = []; // [path, entries before the file] — where each \py{} stands
      const walkOrder = (path) => {
        if (seen.has(path)) return;
        seen.add(path);
        const f = files.get(path);
        if (!f) return;
        visits.push([path, runOrder.length]);
        let n = 0;
        for (const ev of f.events) {
          walkEvent(path, f, ev, () => ++n);
          ev.end = runOrder.length;
        }
      };
      const walkEvent = (path, f, ev, nth) => {
        if (ev.kind === 'input') {
          const child = f.raws.get(ev.raw);
          if (child) walkOrder(child);
          return;
        }
        if (ev.kind === 'notebook') {
          // The notebook's values (one entry) or its code cells, here.
          const nb = f.notebooks && f.notebooks.get(ev.ref);
          const plan = nb && !placed.has(nb.path) && nbPlans.get(nb.path);
          if (nb) placed.add(nb.path);
          for (const e of (plan && plan.entries) || []) {
            runOrder.push({ path: nb.path, file: f, cell: e.cell, nth: e.cell.nth, notebook: true, link: e.link, info: e.info });
          }
          return;
        }
        runOrder.push({ path, file: f, cell: ev.cell, nth: nth() });
      };
      walkOrder(rootPath);
      phase.total = runOrder.filter((e) => !e.link).length;
      program = programOf(runOrder.map((e) => ({ key: execKey(e.path, null, e.cell), cell: e.cell, info: e.info })));
      // \py{x} reads the x of the nearest file or cell above it when x is
      // given more than once (py-scope.js): mark those, in a tagged copy of
      // each file's text, and re-list the expressions to evaluate.
      for (const f of files.values()) f.tagged = null;
      if (!pythonOnly) {
        const occ = visits.flatMap(([p, start]) => occurrencesOf(p, files.get(p), start));
        const sc = scopeExpressions(program, occ);
        scope = sc;
        for (const [p, list] of sc.tags) files.get(p).tagged = applyScopeTags(files.get(p).content, list);
      }
      // The expressions to evaluate are the ones the build will look up —
      // marked or not — every time (a second prepare may mark none).
      const fileOf = (p) => files.get(p).tagged || files.get(p).content;
      if (pythonOnly) return;
      pyValExprs = [...new Set(pyFiles.flatMap((p) => findPyExprs(fileOf(p)).map((e) => e.expr)))];
      condExprs = [...new Set(pyFiles.flatMap((p) => collectPyIfConds(fileOf(p))))];
      exprs = [...pyValExprs, ...condExprs.map(pyifKey)];
    };

    /* Run only the cells a change reaches.
     *
     * The dependency graph (dep-plan.js) knows what each cell defines and
     * reads, and what version of each cell the kernel's namespace reflects.
     * A compile runs the cells whose code changed, the cells that depend on
     * them — each only if what it reads really came out different (early
     * cutoff) — and nothing else. Editing the plot at the end of a report no
     * longer re-runs the simulation above it; editing a paragraph runs no
     * Python at all.
     *
     * Whatever the graph cannot follow (exec, `global`, IPython magics…)
     * falls back to the exact rule: reuse the namespace only when the
     * kernel ran exactly the first cells of this document, otherwise reset
     * and run everything. An unknown namespace is never reused, and "Recompilar
     * desde cero" always starts from an empty one. */
    // Says whether everything ran from a clean namespace, and whether a cell failed.
    const runTree = async (force) => {
      problems = '';
      phase.ran = 0; // "N ejecutadas de M" speaks of THIS run (a self-heal is a second one)
      await prepare(force);
      if (!force) await ensureStarNames(program, cwd);
      let plan = force ? null : nsPlan(program, { dir: cwd });
      if (plan && plan.mode !== 'full') {
        const mustRun = (i) => (plan.seeds ? plan.seeds.has(i) : plan.run.includes(i));
        const forced = [];
        // A handcalcs cell that is skipped must have its typeset block on
        // hand, or the PDF would silently lose the calculation. Every run
        // fills the cache; this only fires after an eviction.
        program.forEach((p, i) => {
          if (!mustRun(i) && !runOrder[i].notebook && HANDCALCS_MAGIC.test(runOrder[i].cell.code)
            && !renderKnown(p.hash)) forced.push(p.key);
        });
        // A cell is only "already run" if what it READ is still the same: a
        // spreadsheet or CSV edited since gives different numbers with the
        // same code. That cell runs again, with what depends on it.
        try {
          forced.push(...await changedReads(program.filter((_, i) => !mustRun(i)).map((p) => p.key)));
        } catch (_) {
          plan = null;
        }
        // An entry whose copy of what it gave a name is missing (a \py{}
        // between two definers needs it): run it once more to keep it.
        for (const k of scope.captures.keys()) if (!scopeCurrent(k)) forced.push(k);
        if (plan && forced.length) plan = nsPlan(program, { dir: cwd, forced });
      }
      let fromScratch = false;
      if (!plan || plan.mode === 'full') {
        await runCellCode('', { cwd, reset: true });
        const why = takeRestartReason();
        if (why) pythonNote = `proceso nuevo: el documento modificaba ${why.join(', ')}`;
        plan = nsPlan(program, { dir: cwd });
        fromScratch = true;
      }
      const execute = () => executePlan(plan, {
        stop: () => C.cancelRequested, // "Detener": not one more cell
        forget: forgetNames,
        dropped: nsDrop,
        run: async (i, watch) => {
          beat(); // a cell starting is progress
          const { path, cell, nth, notebook, link } = runOrder[i];
          if (link) {
            // A notebook's values: loaded, not computed (nothing of it runs).
            const res = await runLinkEntry(runOrder[i], cwd, { key: program[i].key, D: plan.effects[i].D });
            if (res.stderr) cellProblem(`${baseName(path)} · valores`, res.stderr);
            return res;
          }
          phase.ran++;
          if (notebook) {
            nbRan.add(path);
            // What it (re)defines: only these are pickled again on save.
            if (!nbFresh.has(path)) nbFresh.set(path, new Set());
            for (const d of plan.effects[i].D || []) nbFresh.get(path).add(d);
          }
          const od = notebook ? null : state.documents.find((d) => !d.kind && samePath(d.path, path));
          const view = od ? getViewOfDoc(od.id) : null;
          // A notebook's cells run from the notebook's folder, as in Jupyter.
          const res = await execCellFor(view, view ? docIdOf(view.state) : null, cell, cwd,
            { key: program[i].key, D: plan.effects[i].D, watch, runCwd: notebook ? cell.dir : undefined });
          // execCellFor recorded the cell's typeset block (recordRender, where
          // the HARD RULE lives: only a cell that EXPLICITLY declares
          // %%render / %%tex may put anything into the PDF).
          if (res && res.ok === false) {
            // Absolute document line of the failure (VSCode-style precision).
            const el = res.error && res.error.line != null ? cell.headerLn + res.error.line : null;
            // The traceback is structured (colored in the cell): the problem
            // message comes from it, with lines mapped to the document.
            const emsg = res.error
              ? `${res.error.type}: ${String(res.error.msg || '').replace(
                  /\b(line|línea)\s+(\d+)/gi, (a, w, m2) => `${w} ${cell.headerLn + +m2}`)}`
              : res.stderr;
            cellProblem(`${baseName(path)} · celda ${nth}`, emsg, el);
          } else {
            const keep = new Set(scope.captures.get(program[i].key) || []);
            // A linked file run here: what its cell gave the file's names,
            // NOW — a file linked further down may give them other values
            // before its snapshot is taken (saveNotebookValues).
            const nbp = notebook ? nbPlans.get(path) : null;
            if (nbp && nbp.mode === 'run') {
              const want = new Set([...(nbp.names || []), ...(nbp.extras || [])]);
              for (const d of program[i].info.defs) if (want.has(d)) keep.add(d);
            }
            if (keep.size) await captureScope(program[i].key, [...keep], cwd);
          }
          return res;
        },
      });
      let out = await execute();
      // A cell that ran may have written a file another one reads: a full run
      // would have read the new one. (A bound, for cells that write what an
      // earlier one reads.)
      for (let pass = 0; out.ran.length && pass < 4 && !C.cancelRequested; pass++) {
        if (!nsSettle(out) && out.ok) return runTree(true);
        if (!out.ok) break;
        const done = new Set(out.ran);
        const first = Math.min(...done);
        const forced = await changedReads(program.filter((_, i) => i > first && !done.has(i)).map((p) => p.key));
        if (!forced.length) break;
        plan = nsPlan(program, { dir: cwd, forced });
        if (plan.mode === 'full') return runTree(true);
        out = await execute();
      }
      // Everything a failed cell feeds would run against a namespace we can
      // no longer describe: it stops there, and what did not run is marked
      // outdated so the next compile runs it.
      if (!out.ok) nsMarkStale(out.notRun.map((i) => program[i].key));
      // A notebook whose cells had to run here: its values are saved now,
      // so the next compile (or the next session) loads them instead.
      for (const [nbPath, nbPlan] of nbPlans) {
        if (nbPlan.mode === 'run' && nbRan.has(nbPath) && !C.cancelRequested && nsHasRun(nbPlan.entries)) {
          const saved = await saveNotebookValues(nbPath, nbPlan, cwd, (nbPlan.restored || nbPlan.ranHere) ? nbFresh.get(nbPath) : null);
          if (saved && saved.saved) nbSaved.add(nbPath);
        }
      }
      // Every cell contributes its typeset block, skipped ones included:
      // their code is unchanged, so the cached render is exactly current.
      for (const f of files.values()) f.renders = {};
      for (const { file, cell, notebook } of runOrder) {
        if (notebook) continue; // a notebook's handcalcs stay in the notebook
        const latex = cachedRender(cell.codeHash);
        if (latex) file.renders[cellKey(cell)] = latex;
      }
      return { fromScratch, failed: out.failedAt !== undefined };
    };

    // ONE lock for the whole sequence: reset + every cell + \py{} evaluation
    // run atomically — a manual Shift+Enter can never mutate the namespace
    // between running the cells and reading the values for the document.
    const tCells = performance.now();
    state.compilePhase = 'python';
    await withKernelLock(async () => {
      // Only "Recompilar desde cero" discards what the kernel holds; any
      // other compile reuses what the dependency graph proves current.
      const { fromScratch, failed } = await runTree(fresh);

      // 2) Resolve \py{...} expressions against that exact namespace.
      if (exprs.length && !C.cancelRequested) valueMap = await evalExpressions(exprs, { cwd, scopes: scope.scopes });

      // Self-heal: if an incremental run met a namespace that had drifted
      // (the kernel was restarted between compiles, a cell was interrupted),
      // rerun everything once inside the same lock.
      //
      // This is the ONLY thing standing between an incremental run and a
      // wrong number, and it is enough: a namespace that no longer holds
      // what the document expects shows up as a \py{} that fails to
      // evaluate, and that triggers the full re-run right here, before
      // anything reaches the PDF.
      //
      // Only when cells were SKIPPED, though. After a run that started from
      // an empty namespace there is nothing to heal: a \py{} that fails
      // there fails because of what it says — a typo, a division by zero, a
      // cell that errored or was interrupted — and running every cell a
      // second time cannot change that. It did exactly that, doubling the
      // work of every compile with a broken \py{} (and turning one
      // interrupted 30-second cell into sixty), and the log said "2
      // ejecutadas de 1".
      // Never after "Detener": the stop interrupted a cell, and healing
      // would re-run every cell the user just asked to stop. Nor after a
      // cell failed: the values it should have produced are missing because
      // of that cell, and running everything again cannot change it.
      if (!C.cancelRequested && !fromScratch && !failed && exprs.some((x) => valueMap[x] && !valueMap[x].ok)) {
        await runTree(true);
        if (exprs.length) valueMap = await evalExpressions(exprs, { cwd, scopes: scope.scopes });
      }
    });
    phase.cells = performance.now() - tCells;
    beat();
    if (!mine()) return null;
    state.compilePhase = 'prep';
    for (const [nbPath, nbPlan] of nbPlans) {
      const note = notebookNote(nbPath, nbPlan, nbRan.has(nbPath));
      if (note) nbNotes.push(note);
      const name = baseName(nbPath);
      if (nbPlan.missing && nbPlan.missing.length) {
        nbProblems += nbPlan.source === 'jupyter'
          ? t(`\n[${name}] Jupyter no tiene ${nbPlan.missing.join(', ')}: ejecuta en Jupyter las celdas que las definen.`, `\n[${name}] Jupyter does not have ${nbPlan.missing.join(', ')}: run the cells that define them in Jupyter.`)
          : `\n[${name}] Los valores guardados no incluyen ${nbPlan.missing.join(', ')}.`;
      }
      const bad = Object.entries(nbPlan.errors || {}).filter(([n]) => (nbPlan.asked || []).includes(n));
      if (bad.length) {
        nbProblems += `\n[${name}] ${t('No se pudieron copiar del cuaderno', 'Could not copy from the notebook')}: ${bad.map(([n, e]) => `${n} (${e})`).join('; ')}`;
      }
      // (A notebook that FAILED is not saved, on purpose: its error is listed.)
      if (nbRan.has(nbPath) && nbPlan.mode === 'run' && !nbSaved.has(nbPath) && nbPlan.names && nbPlan.names.length
        && nsHasRun(nbPlan.entries)) {
        nbNotes.push(t(`${name}: no se pudieron guardar sus valores; la próxima vez se tomarán de Jupyter si está abierto`, `${name}: its values could not be saved; next time they will be taken from Jupyter if it is open`));
      }
    }
    // What went wrong around a notebook without stopping the compile
    // (values not saved, a snapshot that could not be put back).
    for (const p of takeLinkProblems()) nbNotes.push(`Aviso: ${p}`);
    // From here on these files are watched (link-watch.js): run in Jupyter
    // or saved from another editor, they reach the PDF without typing here.
    watched = [...nbPlans].map(([path, p]) => ({
      path, needed: docNeeds, cwd, codeHash: p.codeHash, linked: p.mode === 'link',
      // Cells that ran here: the data files they opened are watched too
      // (linked values bring theirs in the kernel's answer).
      reads: p.mode === 'run' ? [...new Set(nsReads(p.entries.map((e) => e.key)).map((r) => r.path))] : [],
    }));
  }
  setLinkWatch(watched);
  problems += nbProblems;

  // The editor's ghost value of a \py{} that reads the value of the file or
  // cell above it shows THAT value, as the PDF does (py-ghost.js).
  for (const [p, f] of files) {
    const od = state.documents.find((d) => !d.kind && samePath(d.path, p));
    const key = od ? od.path : p;
    if (!f.tagged) { setScopedValues(key, []); continue; }
    const orig = findPyExprs(f.content);
    const tagged = findPyExprs(f.tagged);
    const count = new Map();
    const list = [];
    orig.forEach((o, i) => {
      const n = count.get(o.expr) || 0;
      count.set(o.expr, n + 1);
      const t = tagged[i];
      if (t && t.expr !== o.expr && valueMap[t.expr]) list.push({ expr: o.expr, ordinal: n, value: valueMap[t.expr] });
    });
    setScopedValues(key, list);
    const v = od ? getViewOfDoc(od.id) : null;
    if (v) refreshGhostIn(v);
  }
  return { valueMap, pyValExprs, condExprs, problems, pythonNote, nbNotes };
}
