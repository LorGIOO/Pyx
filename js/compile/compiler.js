// Compile orchestration: save → run cells → resolve \py{...} → write a build
// copy with values substituted → run the engine → load the PDF. Single action.

import { state, activeDoc } from '../core/state.js';
import { getDocContent } from '../editor/setup.js';
import { pathExists, compileLatex, fileStamps, copyFile } from '../core/platform.js';
import { chooseEngine, engineShim } from './engine.js';
import { svgSymbolsUsed } from '../data/svg-symbols.js';
import { samePath } from '../core/paths.js';
import { HANDCALCS_MAGIC } from '../editor/cell-runner.js';
import { stripScopeTag } from './py-scope.js';
import { setPreambleHint } from '../editor/paste-table.js';
import { dirOf, joinPath, stemOf, baseName, pyifKey, safetyPreamble } from './latex-bridge.js';
import { getPdfPath } from '../pdf/preview.js';
import { auxOpen } from '../solid/stores/previewStore.js';
import { saveActiveAs, saveWithEncoding, markSavedIfUnchanged } from '../solid/stores/docStore.js';
import { general } from '../solid/stores/settingsStore.js';
import { collabHooks } from '../collab/hooks.js';
import { checkLatex } from '../collab/latex-guard.js';
import { t } from '../core/i18n.js';
import { isPltx, isDocumentPath, readSourceFile, resolveRootPath, viewerRootPath } from './roots.js';
import { gatherTree } from './gather.js';
import { C } from './compile-state.js';
import { beat, startWatchdog, inputsUnchanged, NEEDS_REFS, finishCompile } from './compile-control.js';
import { runProjectPython } from './run-python.js';
import { readProjectSheets } from './read-sheets.js';
import { writeBuilds } from './write-builds.js';
import { showCompiledPdf, markPdfForeign } from './show-pdf.js';
import { cancelLiveCompile } from './live-compile.js';
export { liveDelay, liveCompileSuspended, cancelLiveCompile, scheduleLiveCompile } from './live-compile.js';
export { reloadLastPdf, showSavedPdf } from './show-pdf.js';
export { cancelCompile } from './compile-control.js';
export { prewarmActive } from './gather.js';
export { readSourceFile, resolveRootPath, rootLinkRefs, activeRootPath, activeRootDir } from './roots.js';

// «Ocultar correcciones»: what was added stays, what was deleted goes.
const DIFF_HIDE = '\\long\\def\\DIFadd#1{#1}\\long\\def\\DIFdel#1{}\\def\\DIFaddbegin{}\\def\\DIFaddend{}'
  + '\\long\\def\\DIFdelbegin#1\\DIFdelend{}\\def\\DIFdelend{}\\long\\def\\DIFblock#1#2{}';

let lastBuild = null;
/** The last compile's build file, folder, engine and search folders. */
export const lastBuildInfo = () => lastBuild;
let lastRoot = null; // the root document the last compile was for

/** For an export: compile what changed, wait for the end, and answer this
 *  document's own PDF on disk — `pdf` null when it has none (never another
 *  document's), `failed` when what is written now does not compile and the PDF
 *  is of an earlier version. A collaborator's PDF is the host's: null too. */
export async function compiledPdf(signal = null) {
  const doc = activeDoc();
  if (!doc || doc.kind || collabHooks.compile) return { pdf: null, failed: '' };
  if (!state.compiling) lastRoot = null;
  await compileActive(false);
  while ((state.compiling || state.compileQueued) && !signal?.aborted) await new Promise((r) => setTimeout(r, 100));
  const b = lastBuild;
  const own = b && lastRoot && b.stem === stemOf(lastRoot) && samePath(b.cwd, dirOf(lastRoot));
  const pdf = own ? joinPath(dirOf(b.buildPath), `${b.stem}.pdf`) : null;
  return {
    pdf: pdf && await pathExists(pdf) ? pdf : null,
    failed: state.lastCompileOk === false ? state.compileReason || t('la última compilación no terminó', 'the last compile did not finish') : '',
  };
}

/**
 * @param {boolean} showViewer  someone asked to SEE the result (open the viewer)
 * @param {{force?: boolean}} [opts]  force = run the engine even when nothing
 *   the PDF depends on changed. An explicit "Compilar" forces — it is the user
 *   asking for ground truth, and it also picks up an image or .sty edited
 *   outside Pyx. A save, and the follow-up of a request that arrived while a
 *   compile was running, do not: when the build is already exactly what is on
 *   screen, running LaTeX again only made the user wait twice for the same PDF.
 *
 *   fresh = rebuild from NOTHING: a new Python namespace (every cell runs), no
 *   .aux/lists/SyncTeX from earlier runs, and two passes when the document has
 *   references. That is "Recompilar desde cero" — the escape hatch, never the
 *   default. Forcing it on every "Compilar" (as 1.4.x did) made each press pay
 *   for every import, dataset and simulation again plus two or three full
 *   xelatex passes, although the dependency graph (cells) and the rerun detection in
 *   latex.rs (references, lists) already guarantee the same result
 *   incrementally — and fall back to a full run on any doubt.
 */
export async function compileActive(showViewer = true, { force = showViewer, fresh = false } = {}) {
  // A collaborator does not compile: the host's Pyx does, for everyone.
  if (collabHooks.compile && collabHooks.compile(showViewer)) return null;
  if (fresh) force = true;
  if (state.compiling) {
    C.queued = !!(C.queued || showViewer);
    C.queuedForce = C.queuedForce || force;
    C.queuedFresh = C.queuedFresh || fresh;
    state.compileQueued = true;
    return;
  }
  C.cancelRequested = false;
  // Hosting a session: the shared project, even while the host looks at
  // something else.
  let doc = (collabHooks.compileTarget && collabHooks.compileTarget()) || activeDoc();
  if (!doc) return;

  // Claim the slot BEFORE the first await: a second request arriving while the
  // save dialog below is open must queue, not start a compile of its own.
  state.compiling = true;
  state.compilePhase = 'prep';
  state.compileFresh = fresh;
  // This run's number. `mine()` turns false if the watchdog abandons it: from
  // then on it must not touch the app's state, whatever it still has to do.
  const run = ++C.runSeq;
  const mine = () => run === C.runSeq;
  const gen = ++state.compileGen;
  // A background compile that was armed is this one, or is overtaken by it.
  cancelLiveCompile();
  startWatchdog();

  // A file must exist on disk for the engine (and relative paths) to work.
  if (!doc.path) {
    C.lastBeat = Infinity; // a save dialog is open: the user's time, not a stall
    const ok = await saveActiveAs().catch(() => false);
    beat();
    if (!mine()) return;
    doc = activeDoc();
    if (!ok || !doc || !doc.path) {
      clearInterval(C.watchdog);
      C.watchdog = null;
      state.compiling = false;
      state.compilePhase = null;
      state.compileFresh = false;
      C.queued = null; // nothing to compile until the document has a place on disk
      state.compileQueued = false;
      return;
    }
  }
  state.lastCompileOk = null;
  const t0 = performance.now();
  // Where the time actually goes, reported at the end of the log. Compiling is
  // this app's inner loop, and when it feels slow the only useful question is
  // "slow doing what" — guessing that answer has already been wrong once.
  const phase = { cells: 0, tex: 0, ran: 0, total: 0, prep: 0, build: 0 };
  // Did the ENGINE run in this compile (and for how long)? Only that feeds
  // the live-compile delay.
  let engineMs = null;
  // The detached viewer replaces the in-app pane: don't reopen it while the
  // auxiliary window is the one showing the PDF.
  if (showViewer && !auxOpen()) state.previewVisible = true;
  try {
    const content = getDocContent(doc.id);
    // Persist the SOURCE to disk on compile so the engine sees the latest —
    // but a .pltx is a ZIP container (packed only on explicit Save): writing
    // plain text to it would corrupt it, so we compile from the .build.tex and
    // leave the container untouched (stays 'modified' until the user saves).
    //
    // Only when the buffer differs from the file: a live compile fires on
    // every typing pause, and rewriting an unchanged source each time was
    // pure disk churn (and bumped its mtime for every sync tool watching it).
    if (!isPltx(doc.path) && doc.modified) {
      await saveWithEncoding(doc.path, content);
      markSavedIfUnchanged(doc, content);
    }

    // 0) Master document: compiling a child compiles its ROOT (and the whole
    //    \input tree below it). The root may be open (use its live content) or
    //    only on disk.
    const rootPath = await resolveRootPath(doc, content);
    beat();
    if (!mine()) return null;
    if (!isDocumentPath(rootPath)) {
      // A .bib, a .sty or a note that no document uses: nothing to typeset.
      state.lastLog = `===== Avisos de Pyx =====\n[Pyx] ${t(`«${doc.fileName}» no es un documento y ningún documento lo usa todavía: no hay nada que compilar.`, `“${doc.fileName}” is not a document and no document uses it yet: there is nothing to compile.`)}`;
      return null;
    }
    lastRoot = rootPath;
    C.compilingRoot = rootPath; // which project this run is building (showSavedPdf)
    let rootDoc = doc;
    let rootContent = content;
    if (rootPath !== doc.path) {
      const open = state.documents.find((d) => !d.kind && samePath(d.path, rootPath));
      if (open) {
        rootDoc = open;
        rootContent = getDocContent(open.id);
        if (!isPltx(rootPath) && open.modified) {
          await saveWithEncoding(rootPath, rootContent);
          markSavedIfUnchanged(open, rootContent);
        }
      } else {
        rootDoc = { id: -1, path: rootPath, fileName: baseName(rootPath), engine: doc.engine };
        try { rootContent = await readSourceFile(rootPath); } catch (_) { rootContent = ''; }
      }
    }

    const cwd = dirOf(rootPath);
    const stem = stemOf(rootPath);
    // What a table pasted into a chapter reads to choose its rules (booktabs?).
    setPreambleHint(rootContent.slice(0, 20000));
    let problems = '';

    // 1) Gather the \input tree and run every Python cell in DOCUMENT ORDER
    //    (a child's cells run at its \input position). Per-file rule: .tex is
    //    pure LaTeX; only .pltx files get cells and \py{}.
    //
    //    gatherTree analyzed each file exactly once — read the results, never
    //    rescan the text here.
    const files = await gatherTree(rootPath, rootContent, cwd);
    beat();
    if (!mine()) return null;
    // Hosting: text other people wrote is about to be typeset on THIS
    // machine. A file read from outside the project would end up in the PDF
    // every guest receives — refused here (and by the engine, locked down in
    // latex.rs, on TeX Live).
    const shared = collabHooks.restricted && collabHooks.restricted();
    if (shared) {
      const g = checkLatex(files, { shareRoot: typeof shared === 'string' ? shared : null, cwd });
      if (g.error) throw new Error(g.error);
      // Paranoid file access in the engine too, unless the project needs `..`.
      if (collabHooks.lockMode) await collabHooks.lockMode(!g.climbs);
    }
    phase.prep = performance.now() - t0;
    const pythonOnly = files.get(rootPath).isPyx && !/\\documentclass|\\begin\s*\{document\}/.test(rootContent);

    // 2) The cells a change reaches, and every \py{} (run-python.js).
    const py = await runProjectPython({ files, rootPath, cwd, pythonOnly, fresh, phase, mine });
    if (!py) return null;
    const { valueMap, pyValExprs, condExprs, pythonNote, nbNotes } = py;
    const beforePython = problems;
    problems += py.problems;

    if (C.cancelRequested) {
      state.lastLog = '===== Avisos de Pyx =====\n[Pyx] ' + t('Compilación detenida por el usuario.', 'Compile stopped by the user.');
      state.lastCompileOk = false;
      state.compileReason = t('Compilación detenida por el usuario.', 'Compile stopped by the user.');
      return null;
    }
    // Python-only .pltx (no LaTeX document): running the cells IS the compile.
    if (pythonOnly) {
      state.lastLog =
        (problems ? `===== Avisos de Pyx =====${problems}\n\n` : '') +
        t('Documento sin LaTeX: se han ejecutado las celdas Python (no se genera PDF).', 'Document without LaTeX: the Python cells were run (no PDF is made).')
        + (nbNotes.length ? `\n\nArchivos vinculados:\n${nbNotes.map((n) => `  ${n}`).join('\n')}` : '');
      state.lastCompileOk = !problems;
      state.compileReason = '';
      return;
    }

    for (const e of pyValExprs) {
      if (valueMap[e] && !valueMap[e].ok) problems += `\n[\\py{${stripScopeTag(e)}}] ${valueMap[e].value}`;
    }
    for (const c of condExprs) {
      const v = valueMap[pyifKey(c)];
      if (v && !v.ok) problems += `\n[\\pyif{${stripScopeTag(c)}}] ${v.value}`;
    }
    // A cell that failed leaves blanks in the PDF (and every \pyif on its
    // «no» side): never a clean compile, whatever LaTeX says.
    const pythonFailed = problems !== beforePython;

    // Guards for the ROOT preamble: every verbatim environment and lstlisting
    // style the PROJECT uses must actually exist, and a \py{}/\pyif{} that
    // survived resolution must print nothing. Without this, an environment the
    // preamble forgot to load (\usepackage{listings}…) makes the engine typeset
    // the block as prose, spilling Python cells and \py{} internals onto the
    // page. Aggregated over every file — a child's lstlisting needs `listings`
    // loaded in the ROOT.
    const use = {
      envs: new Set(), styles: new Set(), usesPy: false, usesGraphics: false, usesRender: false,
    };
    for (const [path, f] of files) {
      for (const e of f.verbEnvs) use.envs.add(e);
      for (const s of f.verbStyles) use.styles.add(s);
      if (f.usesPy) use.usesPy = true;
      if (f.usesGraphics) use.usesGraphics = true;
      if (f.usesSheets) use.usesSheets = true;
      // Whether any cell asks handcalcs to typeset it (its blocks need amsmath).
      if (!use.usesRender && f.cells.some((c) => HANDCALCS_MAGIC.test(c.code))) {
        use.usesRender = true;
      }
      if (f.unterminated) {
        problems += `\n[${baseName(path)} · ${t('línea', 'line')} ${f.unterminated}] `
          + t('celda sin %#end: no se ejecuta y el resto del archivo no llega al PDF.', 'cell without %#end: it does not run and the rest of the file does not reach the PDF.');
      }
      for (const [raw, why] of f.unreadable || []) {
        problems += `\n[${baseName(path)}] ${t('no se pudo leer', 'could not read')} \\input{${raw}}`
          + `${why ? ` (${why})` : ''}: ${t('en el PDF aparece «No se pudo leer» en su lugar.', 'the PDF shows “Could not read” in its place.')}`;
      }
    }
    use.floatBarrier = general.floatBarrier !== false;
    // \todo notes (todonotes): shown on a wider page, or hidden from the viewer.
    const usesTodo = [...files.values()].some((f) => /\{[^}]*\btodonotes\b/.test(f.content));
    // shown on wider pages, or kept inside the page's own margin
    use.todoWide = usesTodo && general.todoNotes !== 'hidden' && general.todoLayout !== 'margin';
    use.todoMargin = usesTodo && general.todoNotes !== 'hidden' && general.todoLayout === 'margin';
    // «Mis símbolos» drawn from an SVG that this project uses: defined here
    // (TikZ, svg.path), so the document needs nothing of its own.
    const svgUsed = svgSymbolsUsed([...files.values()].map((f) => f.content).join('\n'));
    use.extra = svgUsed.length
      ? '\\makeatletter\\@ifpackageloaded{graphicx}{}{\\RequirePackage{graphicx}}\\@ifpackageloaded{tikz}{}{\\RequirePackage{tikz}}\\makeatother'
        + '\\usetikzlibrary{svg.path}\n' + svgUsed.map((x) => x.def).join('\n')
      : '';
    const shim = safetyPreamble(use);

    /* The engine (compile/engine.js): this document's choice, a % !TeX
     * program line, what the source needs (pdfTeX primitives, fontspec,
     * \directlua…), the default, the first installed — never one that is not
     * installed. Decided here, before the copies are written, because an
     * engine other than pdfTeX gets a line of compatibility for pdfTeX-only
     * primitives in front of the root document. */
    const allText = [...files.values()].map((f) => f.content).join('\n');
    const pick = chooseEngine({
      docEngine: rootDoc.engine || doc.engine,
      rootText: rootContent + '\n' + allText,
      defaultEngine: general.defaultEngine,
      installed: state.env.engines || [],
    });
    const engine = pick.engine;
    // The status bar shows the engine this document really compiles with.
    try { doc.lastEngine = engine; } catch (_) { /* a plain object */ }
    if (pick.note) {
      problems += `\n[${t('Motor', 'Engine')}] ${t(`${pick.note.split(' → ')[0]} no está instalado: se compila con ${engine}.`, `${pick.note.split(' → ')[0]} is not installed: compiling with ${engine}.`)}`;
    }
    const compat = engineShim(engine, allText)
      // Notes hidden from the viewer: todonotes' own [disable], as if the
      // document asked for it — the page and the text go back to normal.
      + (usesTodo && general.todoNotes === 'hidden' ? '\\PassOptionsToPackage{disable}{todonotes}' : '')
      // A document made by «Comparar versiones» with its corrections hidden:
      // the current version alone. These come before the document's own
      // \providecommand definitions, which then leave them alone.
      + (general.diffMarks === 'hidden' && allText.includes('%DIF PREAMBLE EXTENSION ADDED BY PYX') ? DIFF_HIDE : '');
    // (No «draft» images in live compiles any more: an image that turned into
    // a box while typing and came back on Ctrl+S looked as if it had been
    // deleted. Images are always the real ones.)

    const sheets = await readProjectSheets(files, rootPath);
    problems += sheets.problems;

    // 3) Write the processed copies the engine compiles (write-builds.js).
    const tBuild = performance.now();
    const built = await writeBuilds({ files, rootPath, cwd, valueMap, sheets, shim, compat, fresh, mine });
    if (!built) return null;
    const { outDir, buildPath, wroteAny } = built;
    problems += built.problems;
    phase.build = performance.now() - tBuild;
    beat();

    // ONE pass. The engine asks for more when it needs them, and the backend
    // listens: labels that moved ("Rerun to get cross-references right"), a
    // listing that did not exist yet, or a .toc/.lof/.lot whose content this
    // pass changed — which LaTeX never warns about (see latex.rs).
    //
    // This used to force TWO passes whenever the text merely contained \ref,
    // \cite or \tableofcontents: nearly every real document, on every compile,
    // although the .aux is kept between compiles and the references are
    // already settled. With xelatex, which has no draft mode, that was a
    // second full typesetting of the whole document almost every time.
    const usesRefs = [...files.values()].some((f) => NEEDS_REFS.test(f.content));
    // From scratch the .aux is gone, so references need a second pass up
    // front; otherwise the kept .aux settles them and latex.rs adds a pass
    // only when TeX asks for one.
    const passes = fresh && usesRefs ? 2 : 1;
    // (The engine was chosen above, before the copies were written.)

    // Nothing the engine reads changed: running it again would burn seconds to
    // produce the same bytes. Skipped ONLY when all of this holds —
    //  - a background compile (a MANUAL one always runs: it is the user asking
    //    for ground truth, and it also picks up an image or .sty edited outside);
    //  - no build file had to be (re)written, checked against the disk;
    //  - no cell ran: a cell can rewrite a figure the text merely points at,
    //    and the build text of `\includegraphics{xref/f.png}` does not change
    //    when f.png does;
    //  - the viewer is showing THIS document's PDF — after switching to another
    //    project, "nothing changed" is not a reason to keep someone else's.
    const expectedPdf = joinPath(outDir, `${stem}.pdf`);
    if (!force && !wroteAny && phase.ran === 0
      && samePath(C.lastPdfPath, expectedPdf) && await pathExists(C.lastPdfPath)
      && await inputsUnchanged()) {
      state.lastLog = (problems ? `===== Avisos de Pyx =====${problems}\n\n` : '')
        + (C.lastReal.log || 'Sin cambios que afecten al PDF: no se ha recompilado.');
      state.lastCompileOk = pythonFailed ? 'warn' : (C.lastReal.ok ?? true);
      state.compileReason = '';
      if (showViewer && !auxOpen() && !samePath(getPdfPath(), expectedPdf)) {
        markPdfForeign(false);
        showCompiledPdf(expectedPdf, { gen, follow: false });
      }
      return null;
    }

    // The folder of every file in the tree, so an image or .sty beside a
    // chapter in a subfolder resolves (behind the project folder; latex.rs).
    const searchDirs = [...new Set([...files.keys()].map(dirOf))].filter((d) => !samePath(d, cwd));

    const tTex = performance.now();
    // "Recompilar desde cero" starts the engine from nothing as well: no
    // .aux, no lists, no SyncTeX index from earlier runs. Any other compile
    // keeps them — that is what lets most compiles finish in ONE pass.
    // (A damaged .aux from an interrupted run is cleaned by latex.rs anyway.)
    state.compilePhase = 'latex';
    beat();
    // The engine left paused after the last compile (preamble already typeset)
    // runs BACKGROUND compiles only. One the user asked for — "Compilar" — is
    // the ground truth: a fresh engine from the first line, as TeXstudio would
    // run it. Either kind leaves the next engine paused, for the typing that
    // follows.
    const warmOn = general.warmEngine !== false;
    // The paused engine serves "Compilar y ver" too, not only the compiles a
    // save or a typing pause fires. It was kept from the manual compile "to
    // run it the way TeXstudio would" — which on a document with a heavy
    // preamble (measured: 7 s of a 17 s pass, 122 packages) meant the button
    // the user presses most was the one compile that paid for all of it,
    // every time. The paused engine is only taken when the preamble is
    // byte-for-byte the same and nothing it read has changed (latex.rs), so
    // the result is the same PDF; «Recompilar desde cero» still starts from
    // nothing.
    // what «Guardar como Word» needs to compile the drawings apart, the same way
    lastBuild = { buildPath, cwd, engine, searchDirs, stem };
    const res = await compileLatex(buildPath, cwd, engine, passes, stem, searchDirs, fresh,
      warmOn && !fresh, warmOn, gen, general.pdfCompress !== 'max');
    phase.tex = performance.now() - tTex;
    engineMs = phase.tex;
    beat();
    if (!mine()) return null;
    // Remember what this run read, to know next time whether it may be
    // skipped. A file changed WHILE it ran may not be in this PDF: then the
    // next compile must run.
    C.lastInputs = null;
    if (!res.stopped && Array.isArray(res.inputs)) {
      try {
        const st = res.inputs.length ? await fileStamps(res.inputs) : [];
        if (st.every((x) => x && x.mtime >= 0 && x.mtime < (res.started_ms || 0))) {
          C.lastInputs = { paths: res.inputs, stamps: st };
        }
      } catch (_) { /* unknown → never skipped */ }
    }
    if (res.stopped) {
      problems += res.stopped === 'cancelado'
        ? '\n[LaTeX] ' + t('Compilación detenida por el usuario.', 'Compile stopped by the user.')
        : res.stopped === 'sustituida'
          ? '\n[LaTeX] ' + t('Sustituida por una compilación más reciente.', 'Replaced by a newer compile.')
          : '\n[LaTeX] ' + t('Pyx detuvo el motor: ', 'Pyx stopped the engine: ')
            + (res.stopped === 'bucle' ? t('el mismo error se repetía sin fin (bucle).', 'the same error repeated endlessly (loop).')
              : res.stopped === 'sin-progreso' ? t('llevaba demasiado tiempo sin avanzar (bucle infinito).', 'it had made no progress for too long (infinite loop).')
                : t('superó el tiempo máximo de una pasada.', 'it exceeded the maximum time of a pass.'))
            + t(' Detalles al final del registro.', ' Details at the end of the log.');
    }
    // A compile ends in a new PDF or in a reason — never in "done" over the
    // PDF of an hour ago. latex.rs always gives one when it wrote no PDF.
    const reason = res.pdf_path ? '' : (res.reason || t('El motor terminó sin escribir un PDF.', 'The engine finished without writing a PDF.'));
    state.compileReason = reason;
    // What the engine actually did: the backend adds passes when TeX needs them.
    const ranPasses = ((res.log || '').match(/===== Pasada /g) || []).length || passes;
    // The engine died writing the PDF (latex.rs explains why and names any
    // missing image): list it as a problem, not only deep in the raw log.
    const cut = /===== Pyx: el PDF no se completó =====\n([\s\S]*?)(?:\n=====|$)/.exec(res.log || '');
    if (cut) problems += `\n[PDF] ${cut[1].trim().replace(/\s*\n\s*/g, ' ')}`;
    else if (reason && !res.stopped) problems += `\n[PDF] ${t('No hay PDF nuevo', 'No new PDF')}: ${reason.replace(/\s*\n\s*/g, ' ')}`;
    const tm = res.timings || {};
    const passesMs = (tm.passes_ms || []).map((x) => `${x} ms`).join(' + ');

    state.lastLog =
      (problems ? `===== Avisos de Pyx =====${problems}\n\n` : '') + (res.log || '')
      + `\n\n===== Tiempos de Pyx =====\n`
      + `Celdas Python : ${Math.round(phase.cells)} ms `
      + `(${phase.ran} ejecutada${phase.ran === 1 ? '' : 's'} de ${phase.total})\n`
      + `Motor LaTeX   : ${Math.round(phase.tex)} ms `
      + `(${engine}, ${ranPasses} pasada${ranPasses === 1 ? '' : 's'}`
      + `${tm.warm ? ', preámbulo ya cargado' : ''})\n`
      + (passesMs ? `  pasadas     : ${passesMs}`
        + `${tm.tools_ms ? `; bibliografía e índices ${tm.tools_ms} ms` : ''}`
        + `${tm.driver_ms ? `; PDF (xdvipdfmx, una vez) ${tm.driver_ms} ms` : ''}`
        + `; antes ${tm.prep_ms || 0} ms; PDF y lista de archivos ${tm.finish_ms || 0} ms`
        + `${tm.wait_ms > 20 ? `; en espera ${tm.wait_ms} ms` : ''}\n` : '')
      + `Preparación   : ${Math.round(phase.prep)} ms leer el proyecto, ${Math.round(phase.build)} ms escribir las copias\n`
      + `Total         : ${Math.round(performance.now() - t0)} ms`
      + (fresh ? '\nModo          : desde cero (kernel nuevo, sin datos auxiliares)' : '')
      + (pythonNote ? `\nPython        : ${pythonNote}` : '')
      + nbNotes.map((n) => `\nVinculado     : ${n}`).join('');
    // Three outcomes, not two. A PDF that LaTeX produced while recovering from
    // errors is not a failed compile — the document IS there, with its
    // problems listed — and painting it with the same red as "no PDF at all"
    // is what sent people pressing compile again and again.
    const engineOk = res.ok ? true : (res.pdf_path ? 'warn' : false);
    state.lastCompileOk = engineOk === true && pythonFailed ? 'warn' : engineOk;
    C.lastReal = { ok: engineOk, log: state.lastLog };
    C.lastRealGen = gen;

    // TeXstudio-style: pdf_path is only set when THIS run wrote a PDF, so show
    // it even if TeX recovered from errors — they stay listed in the log panel.
    if (res.pdf_path) {
      // Settings → Compile → «Save the PDF next to the document»: a copy with
      // the main document's name, in its folder (never over the document)
      if (general.autoSavePdf) {
        const dest = rootPath.replace(/\.(pltx|tex)$/i, '') + '.pdf';
        if (!samePath(dest, res.pdf_path) && !samePath(dest, rootPath)) {
          copyFile(res.pdf_path, dest).catch((e) => {
            // usually the PDF is open in a reader that locks it (Acrobat)
            state.lastLog = `${state.lastLog || ''}\n${t(`Aviso: no se pudo guardar el PDF en ${dest} (¿está abierto en otro programa?): ${String((e && e.message) || e)}`, `Warning: could not save the PDF to ${dest} (is it open in another program?): ${String((e && e.message) || e)}`)}`;
          });
        }
      }
      C.lastPdfPath = res.pdf_path;
      state.lastPdfPath = res.pdf_path; // forward search reads this
      // Hosting: the collaborators get it too, whatever this window shows.
      if (collabHooks.pdf) { try { collabHooks.pdf(res.pdf_path, rootPath); } catch (e) { console.error(e); } }
      // Did the user move to a DIFFERENT project while this ran? Then the
      // viewer is showing that one, and this PDF must not take it over; it is
      // on disk, and coming back to this document brings it up (switchTo).
      const project = { root: rootPath, files: [...files.keys()] };
      const now = activeDoc();
      if (now && !now.kind && now.path && now.id !== doc.id) {
        const nowRoot = await viewerRootPath(now, getDocContent(now.id), project).catch(() => null);
        if (nowRoot && !samePath(nowRoot, rootPath)) return res;
      }
      C.project = project;
      // This PDF IS the active document's: whatever warning was up is stale.
      markPdfForeign(false);
      // The compile is done. Showing its PDF is the viewer's business and
      // holds nothing back (see showCompiledPdf).
      showCompiledPdf(res.pdf_path, { gen, follow: !showViewer });
    }
    // Never force the log open: compilation is silent unless the user opens it.
    return res;
  } catch (e) {
    if (!mine()) return null;
    // In the "Avisos de Pyx" shape, so the Problems view LISTS the failure. A
    // bare message there read "✓ Sin errores ni avisos detectados" under a
    // status bar that said the compile had failed.
    const why = String((e && e.message) || e);
    state.lastLog = `===== Avisos de Pyx =====\n[Pyx] ${why}`;
    state.lastCompileOk = false;
    state.compileReason = why;
  } finally {
    // Abandoned by the watchdog: the slot was freed there, and may already
    // belong to another compile.
    if (mine()) {
      clearInterval(C.watchdog);
      C.watchdog = null;
      // Only the engine's own time stretches the wait before the next
      // background compile — and only when the engine ran.
      if (engineMs != null) C.lastEngineMs = engineMs;
      state.compileMs = Math.round(performance.now() - t0);
      state.liveSuspended = false;
      if (collabHooks.compileDone) { try { collabHooks.compileDone(doc); } catch (e) { console.error(e); } }
      finishCompile();
    }
  }
}
