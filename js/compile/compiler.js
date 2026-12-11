// Compile orchestration: save → run cells → resolve \py{...} → write a build
// copy with values substituted → run the engine → load the PDF. Single action.

import { state, activeDoc } from '../core/state.js';
import { getDocContent, getViewOfDoc } from '../editor/setup.js';
import {
  writeTextFile, readTextFile, readDir, pathExists, compileLatex, emitToWindow,
  pltxRead, fileStamps, buildDirFor, createDir, compileCancel, readSources, sheetValues, sheetTrack, pltxWrite,
} from '../core/platform.js';
import { sheetRequests, resolveSheets, gridTeX, requestKey, documentLocale, setLocaleHint } from './sheets.js';
import { rewriteFile } from './sheet-anchors.js';
import { chooseEngine, engineShim } from './engine.js';
import { svgSymbolsUsed } from '../data/svg-symbols.js';

// «Ocultar correcciones»: what was added stays, what was deleted goes.
const DIFF_HIDE = '\\long\\def\\DIFadd#1{#1}\\long\\def\\DIFdel#1{}\\def\\DIFaddbegin{}\\def\\DIFaddend{}'
  + '\\long\\def\\DIFdelbegin#1\\DIFdelend{}\\def\\DIFdelend{}\\long\\def\\DIFblock#1#2{}';
import { relativeTo, normalizePath, samePath } from '../core/paths.js';
import { execCellFor } from '../editor/cells.js';
import { parseCells, parseCellsText, cellKey, markerId } from '../editor/cell-parse.js';
import { docIdOf } from '../editor/doc-id.js';
import {
  runCellCode, evalExpressions, withKernelLock, nsReads, nsPlan, nsMarkStale, nsDrop, interruptKernel, releaseKernelLock,
  HANDCALCS_MAGIC, cachedRender, renderKnown, prewarmModules, takeRestartReason,
  execKey, programOf, forgetNames, ensureStarNames, resolveNotebook, runLinkEntry,
  saveNotebookValues, notebookNote, nsHasRun, captureScope, scopeCurrent, takeLinkProblems,
} from '../editor/cell-runner.js';
import { setLinkWatch } from '../editor/link-watch.js';
import { executePlan } from '../editor/dep-plan.js';
import { scopeExpressions, applyScopeTags, occurrencesOf, stripScopeTag } from './py-scope.js';
import { setScopedValues, refreshGhostIn } from '../editor/py-ghost.js';
import {
  resolveLinkPath, notebookRefs, loadNotebook, documentReads, documentDefs, LINK_CMD_SRC, hasLinkCmd,
} from '../editor/notebooks.js';
import { importsOf } from './py-imports.js';
import { hashString } from '../core/hash.js';
import { setPreambleHint } from '../editor/paste-table.js';
import { setBuildMaps, persistBuildMaps, ensureBuildMaps } from './build-maps.js';
import {
  findPyExprs, resolvePyText, resolvePyMapped, neutralizeCells, dirOf, joinPath, stemOf, baseName, BUILD_SUFFIX,
  findPyIfExprs, resolvePyIf, collectPyIfConds, pyifKey, createVerbatimTracker,
  safetyPreamble, injectPreamble, findPyxLeaks, defusePyxLeaks, buildToSrcLine,
  scanVerbatimUse, stripTexComment,
} from './latex-bridge.js';
import { loadPdf, getPdfPath, clearPdf } from '../pdf/preview.js';
import { auxOpen, lastArea, annotTool } from '../solid/stores/previewStore.js';
import { saveActiveAs, saveWithEncoding, markSavedIfUnchanged } from '../solid/stores/docStore.js';
import { general } from '../solid/stores/settingsStore.js';
import { collabHooks } from '../collab/hooks.js';
import { checkLatex } from '../collab/latex-guard.js';
import { t } from '../core/i18n.js';
import { isPltx, readSourceFile, resolveRootPath, rootLinkRefs, activeRootPath, activeRootDir } from './roots.js';
import { INPUT_SRC, readChildrenCached, resolveChildPath, analyzeFile, gatherTree, prewarmActive } from './gather.js';
export { prewarmActive } from './gather.js';
export { readSourceFile, resolveRootPath, rootLinkRefs, activeRootPath, activeRootDir } from './roots.js';

/* ---- live compile (TeXstudio-style) ----
   The editor schedules a background compile shortly after typing stops; the
   heavy work (xelatex, Python) runs OFF the UI thread (async Tauri commands),
   so writing never blocks. Unsaved documents are skipped — a save dialog must
   never pop up mid-keystroke.

   THE DELAY IS WHAT THE USER SET, and the compile it arms always fires.

   It used to be `max(setting, 3 × how long the last compile took)`, capped at
   two minutes, and above 40 s live compiling switched itself off. "How long
   the last compile took" was everything — the Python cells (the first compile
   of a session imports scipy and matplotlib: tens of seconds) and up to 20 s
   of waiting for the viewer. So after one slow first compile the next edit
   waited 45 s, or a minute and a half, before anything happened; past 40 s
   nothing ever happened again unless a manual compile came in under the
   limit. That is "it shows up minutes later, or never".

   What is left of the adaptation is only what protects a heavy document from
   compiling back to back: the wait is at least as long as the ENGINE took
   last time (LaTeX alone — never Python, never the viewer), and never more
   than ten seconds. Nothing suspends itself. And when the timer fires while a
   compile is running it does not arm itself again: compileActive folds the
   request into the one follow-up compile that starts when the current one
   ends, reading the text as it is then. */
let liveTimer = null;
let lastEngineMs = 0;
const LIVE_DELAY_MAX = 10_000;

/** How long to wait after typing stops before compiling in the background. */
export function liveDelay() {
  const base = Math.max(300, +general.liveDelay || 1000);
  return Math.max(base, Math.min(lastEngineMs, LIVE_DELAY_MAX));
}

/** Kept for callers of the old API: live compile no longer suspends itself. */
export function liveCompileSuspended() {
  return false;
}

/** Drop a background compile that was armed and has not fired. */
function cancelLiveCompile() {
  clearTimeout(liveTimer);
  liveTimer = null;
  state.livePending = false;
}

// When the typing pause started being waited for. In a shared session the
// text can change without pause for minutes (several people writing): the
// timer is then not pushed back past a limit, so the PDF keeps coming.
let livePendingSince = 0;

export function scheduleLiveCompile() {
  if (!state.liveCompile) { cancelLiveCompile(); return; }
  const target = collabHooks.compileTarget ? collabHooks.compileTarget() : null;
  const doc = target || activeDoc();
  if (!doc || doc.kind || !doc.path) return;
  if (target && liveTimer && livePendingSince
    && performance.now() - livePendingSince > Math.max(2500, liveDelay() * 2.5)) return;
  clearTimeout(liveTimer);
  if (!liveTimer) livePendingSince = performance.now();
  state.livePending = true; // the status LED shows "programada"
  liveTimer = setTimeout(() => {
    liveTimer = null;
    livePendingSince = 0;
    state.livePending = false;
    const d = (collabHooks.compileTarget && collabHooks.compileTarget()) || activeDoc();
    if (!d || d.kind || !d.path) return;
    // Python-only documents (cells, no LaTeX, no master) run cells ON DEMAND:
    // auto-running them on every typing pause could re-trigger long
    // computations. CHILD files of a master (text fragments) DO live compile —
    // compileActive resolves and builds their root document.
    //
    // The gate reads the OPEN EDITOR STATE when there is one: `getDocContent`
    // materializes the whole rope into a string and splits it into lines, and
    // this runs on every typing pause. `parseCells` is memoized on the rope, so
    // the common path now costs nothing.
    const view = getViewOfDoc(d.id);
    const cellCount = view
      ? parseCells(view.state).length
      : parseCellsText(getDocContent(d.id)).length;
    const isPyx = !(d.fileName || '').toLowerCase().endsWith('.tex') || cellCount > 0;
    if (isPyx && cellCount > 0) {
      // Only materialize the text when we actually have to answer "is there a
      // \documentclass or a % !TEX root in here?".
      const c = getDocContent(d.id);
      if (!/\\documentclass|\\begin\s*\{document\}/.test(c)
        && !/^\s*%\s*!TEX\s+root/im.test(c)) return;
    }
    // Compiling already? compileActive queues it — no second timer.
    compileActive(false);
  }, liveDelay());
}

// Last successfully compiled PDF — reloaded into the in-app pane when the
// auxiliary viewer window closes (all updates went THERE while it was open).
let lastPdfPath = null;
// The root document the compile in flight is building, so the viewer can tell
// "wait, a newer PDF of what you are looking at is coming" from "that is
// another project's compile".
let compilingRoot = null;
export function reloadLastPdf() {
  if (lastPdfPath) loadPdf(lastPdfPath).catch(() => {});
}

/* The compile and the viewer are two things.
 *
 * The compile used to wait for the viewer — up to 20 s — before it counted as
 * finished. While it waited the next compile could not start, the wait was
 * added to "how long compiling takes" (which stretched the live-compile
 * delay), and if the viewer never answered the compile ended as "done" with
 * the old PDF on screen. Now the compile ends when the ENGINE ends. The viewer
 * loads the PDF on its own, says so while it does (state.pdfLoading), has its
 * own time limit and retry (preview.js), and reports its own failure. The
 * newest load always wins; an older one that finishes late is discarded there.
 */
let viewLoads = 0;
function showCompiledPdf(pdfPath, { gen, follow }) {
  if (auxOpen()) {
    // The detached window is the active viewer: refresh THAT one (the in-app
    // pane is closed; it reloads via reloadLastPdf when that window closes).
    emitToWindow('pdf-viewer', 'viewer:load', encodeURIComponent(pdfPath));
    return;
  }
  const mine = ++viewLoads;
  state.pdfLoading = true;
  loadPdf(pdfPath).then(async (info) => {
    if (!info) return; // superseded by a newer PDF, or no pane to show it in
    // A compile that typing fired: let the PDF show what was typed.
    // Never while a drawing tool is in hand: the page must stay under the pen.
    if (follow && general.pdfFollowCursor !== false && lastArea() !== 'pdf' && !annotTool()) {
      import('../editor/commands.js').then((m) => m.followCursorInPdf()).catch(() => {});
    }
    const paintMs = await Promise.race([info.painted, new Promise((r) => setTimeout(() => r(null), 15000))]);
    // Where the viewer's time went, under the engine's — if that log is
    // still this compile's.
    if (gen === lastRealGen && state.lastLog.includes('===== Tiempos de Pyx =====') && !state.lastLog.includes('\nVisor PDF     :')) {
      state.lastLog += `\nVisor PDF     : ${paintMs == null ? '—' : Math.round(paintMs)} ms hasta la primera página `
        + `(leer ${Math.round(info.readMs)} ms, analizar ${Math.round(info.parseMs)} ms)`;
      lastReal = { ...lastReal, log: state.lastLog };
    }
  }).catch((e) => {
    if (mine !== viewLoads) return;
    // The viewer's failure is ADDED to the engine's log — it used to replace
    // it, and the one line left ("Invalid PDF structure") hid every error
    // that explained it.
    const why = t(`El visor no pudo abrir el PDF: ${String((e && e.message) || e)}`, `The viewer could not open the PDF: ${String((e && e.message) || e)}`);
    state.compileReason = why;
    const body = state.lastLog.replace(/^===== Avisos de Pyx =====\n?/, '');
    state.lastLog = `===== Avisos de Pyx =====\n[Visor] ${why}\n${state.lastLog.startsWith('===== Avisos de Pyx =====') ? '' : '\n'}${body}`;
    state.lastCompileOk = false;
    lastReal = { ok: false, log: state.lastLog };
  }).finally(() => {
    if (mine === viewLoads) state.pdfLoading = false;
  });
}

// Paths from Rust carry the OS separator, paths built here forward slashes.
// samePath (paths.js): case- and separator-insensitive, `.`/`..` resolved.

/* Show a document's PDF the moment it opens.
 *
 * A .pltx carries the PDF of its last save, and opening it already unpacks it
 * into the working directory — but nothing displayed it: the viewer waited for
 * a compile, which the first time also means running every cell. On a long
 * report "opening" took as long as a full build. Word opens instantly because
 * it shows what was saved; so does this. The next compile replaces it. */
/* Does the PDF on screen belong to the document being edited?
 *
 * Every early return below used to leave the PREVIOUS project's PDF on screen
 * with nothing saying so: open a second report next to the first and you are
 * reading one document's text beside the other document's numbers. Saying it
 * out loud is the whole fix — the viewer is not cleared, because an old PDF is
 * still useful to look at as long as you know whose it is. */
function markPdfForeign(on) {
  // Another document's PDF is not shown at all: the viewer is emptied and
  // says «Compila el documento…» (it showed the last PDF with a warning, and
  // a new file then seemed to have someone else's text).
  if (on && getPdfPath()) clearPdf();
  state.pdfForeign = false;
}

export async function showSavedPdf() {
  const doc = activeDoc();
  // Every tab closed: nothing of anyone's on screen.
  if (!doc && !state.documents.some((d) => !d.kind)) { if (getPdfPath() && !state.compiling) clearPdf(); return; }
  if (!doc || doc.kind || doc.remote) return; // a collaborator's PDF comes from the host
  // No file on disk yet: no project, so no PDF of its own can exist.
  if (!doc.path) { markPdfForeign(true); return; }
  try {
    const content = getDocContent(doc.id);
    const root = await resolveRootPath(doc, content);
    // A compile of THIS project is about to show a newer PDF — wait for it.
    // One of ANOTHER project is not: switching documents while that ran used
    // to leave its PDF on screen, because this returned for any compile.
    if (state.compiling && samePath(compilingRoot, root)) return;
    const work = await buildDirFor(root);
    const pdf = joinPath(work, `${stemOf(root)}.pdf`);
    // Already on screen — and this is also the case of a chapter and its root,
    // which share one PDF: nothing to load and nothing to warn about.
    if (samePath(pdf, getPdfPath())) { markPdfForeign(false); return; }
    // Only a PDF at least as new as the document is ITS PDF. An older one was
    // built from some other version of the file — edited outside Pyx, copied
    // over from another machine — and showing it would present text and
    // numbers the document no longer contains.
    //
    // "The document" is the root AND the chapters it \inputs, as deep as the
    // compile follows them (3 levels). Checking the root alone showed a
    // report's old PDF as current after its chapters had been rewritten: the
    // chapters are where the text lives, and editing them never touches the
    // root. Chapters come through the compile's own read cache.
    const rootText = samePath(root, doc.path) ? content : await readSourceFile(root).catch(() => '');
    const children = [];
    const seen = new Set([root]);
    let level = [[root, rootText]];
    for (let depth = 0; depth < 3 && level.length; depth++) {
      const found = [];
      for (const [p, text] of level) {
        const kids = await Promise.all(analyzeFile(p, text).events
          .filter((e) => e.kind === 'input')
          .map((e) => resolveChildPath(dirOf(root), e.raw)));
        for (const c of kids) if (c && !seen.has(c)) { seen.add(c); found.push(c); }
      }
      children.push(...found);
      const texts = depth < 2 ? await readChildrenCached(found) : new Map();
      level = found.filter((c) => texts.has(c)).map((c) => [c, texts.get(c)]);
    }
    const [out, ...srcs] = await fileStamps([pdf, root, ...children]);
    // No PDF, or one older than the sources: this document has nothing current
    // to show, so whatever is up belongs to something else.
    if (!out || out.mtime < 0 || srcs.some((s) => s && s.mtime > out.mtime)) { markPdfForeign(true); return; }
    // A compile of this project started meanwhile: its PDF will be newer.
    if (state.compiling && samePath(compilingRoot, root)) return;
    lastPdfPath = pdf;
    state.lastPdfPath = pdf;
    markPdfForeign(false);
    // The line maps saved next to this PDF (pyx-mapas.json): without them a
    // Ctrl+click before the first compile of the session opened the internal
    // .build.tex copy, and forward search found nothing.
    await ensureBuildMaps(work).catch(() => false);
    await loadPdf(pdf);
  } catch (_) {
    // No saved PDF: the first compile will make one. Until then, say that what
    // is on screen is not this document's.
    markPdfForeign(true);
  }
}

/* What we last wrote to each .build.tex: the text's fingerprint, and the file's
   {mtime, size} right after writing it. On a big project most chapters are
   identical between compiles, so re-writing them all every time was pure disk
   churn. Storing the FINGERPRINT rather than the text keeps a thousand-page
   project from being held in memory a second time.

   A write is skipped only when the text matches AND the file on disk is still
   the one we wrote. Trusting the memory alone is how edits went missing: when
   something else rewrote a build file — restoring a .pltx's saved working
   directory did, on every read — the record still said "up to date", the
   write was skipped, and the engine compiled whatever was on disk. */
const lastBuildWritten = new Map(); // buildPath -> { fp, mtime, size }


/* A compile asked for while another one runs.
 *
 * One compile at a time is still the rule — two would run cells twice and race
 * on the same .build.tex. But a request arriving mid-compile used to be DROPPED
 * (and the button was disabled): press "Compilar" a second after typing, while
 * the live compile that the pause fired was still running, and nothing
 * happened — that run had read the text from before your last edit, so the
 * PDF came back without it.
 *
 * Now the request waits. However many arrive, they fold into ONE follow-up
 * compile that starts the moment the current one ends and reads the text as it
 * is THEN — so the last thing on screen is always the last thing you wrote.
 * `true` = someone asked to see the viewer. */
let queued = null;
let queuedForce = false; // a queued request that was an explicit "Compilar"
let queuedFresh = false; // …or a "Recompilar desde cero"

/* "Detener compilación".
 *
 * A compile is the cells, then the engine. Stopping it means stopping
 * whichever is running — the Python cell (a soft interrupt, as the cell's own
 * stop button does) or the LaTeX engine with the PDF driver it started — and
 * dropping the follow-up compile a queued request would have started. */
let cancelRequested = false;
export async function cancelCompile() {
  cancelLiveCompile(); // one that is only armed: it must not fire after a stop
  if (!state.compiling) return;
  cancelRequested = true;
  queued = null;
  queuedForce = false;
  queuedFresh = false;
  state.compileQueued = false;
  try { await compileCancel(); } catch (_) { /* no engine running */ }
  if (state.kernelStatus === 'busy') {
    try { await interruptKernel(); } catch (_) { /* best effort */ }
  }
}

/* The compile's own watchdog.
 *
 * Every step of a compile that can take long has a limit where it runs — the
 * engine in latex.rs (a loop, a silent stall, a ceiling per pass), a request
 * to Python in kernel.rs — so none of them should be able to hold a compile
 * for ever. This is the net under all of them, for the one thing they cannot
 * see: a step on THIS side that never comes back (an IPC call that is never
 * answered, a promise chain that lost its end). Without it that meant
 * "Compilando…" until Pyx was restarted, with every later request queued
 * behind it.
 *
 * Each step that makes progress marks the time (`beat`). When a phase has
 * gone longer than its limit without one, the compile is abandoned: the
 * engine and the running cell are stopped, the slot is freed, the reason is
 * shown, and whatever was queued runs. The abandoned run is ignored if it
 * ever unwinds (`runSeq`).
 *
 * The limits are far above anything the steps' own watchdogs allow, so this
 * never fires on a compile that is merely slow. Running the user's cells has
 * none unless a time limit per cell is set: a long simulation is not a hang,
 * the status says Python is running, and "Detener" stops it. */
let runSeq = 0;        // the compile that owns state.compiling
let lastBeat = 0;
let watchdog = null;
const beat = () => { lastBeat = performance.now(); };
function phaseLimit(phase) {
  if (phase === 'prep') return 3 * 60_000;
  // Three passes of at most 20 min each, plus the tools between them.
  if (phase === 'latex') return 80 * 60_000;
  if (phase === 'python') {
    const perCell = +general.cellTimeout || 0;
    return perCell > 0 ? perCell * 1000 + 60_000 : 0;
  }
  return 0;
}
function startWatchdog() {
  beat();
  clearInterval(watchdog);
  watchdog = setInterval(() => {
    if (!state.compiling) { clearInterval(watchdog); watchdog = null; return; }
    const limit = phaseLimit(state.compilePhase);
    if (!limit || !Number.isFinite(lastBeat) || performance.now() - lastBeat < limit) return;
    abandonCompile(state.compilePhase, limit);
  }, 5000);
}
function abandonCompile(phase, limit) {
  const what = phase === 'latex' ? t('el motor LaTeX', 'the LaTeX engine') : phase === 'python' ? 'Python' : t('la preparación', 'the preparation');
  const why = t(`La compilación se abandonó: ${what} llevaba más de ${Math.round(limit / 60000)} min sin avanzar. `
    + 'Vuelve a compilar; si se repite, usa «Recompilar desde cero».',
  `The compile was abandoned: ${what} had made no progress for more than ${Math.round(limit / 60000)} min. `
    + 'Compile again; if it happens again, use “Recompile from scratch”.');
  runSeq++; // the run in flight no longer owns anything
  clearInterval(watchdog);
  watchdog = null;
  compileCancel().catch(() => {});
  interruptKernel(true).catch(() => {});
  releaseKernelLock();
  state.lastLog = `===== Avisos de Pyx =====\n[Pyx] ${why}`;
  state.lastCompileOk = false;
  state.compileReason = why;
  lastReal = { ok: false, log: state.lastLog };
  finishCompile();
}

/* What the last engine run READ (its recorder list + graphics), with each
   file's {mtime, size} as it was then. A background compile may skip the
   engine only when every one of them is still that file: a plain .tex
   chapter, a .sty, a .bib or an image edited since would otherwise never reach
   the PDF — the build copies alone cannot see them. null = unknown, so the
   engine always runs. */
let lastInputs = null;

async function inputsUnchanged() {
  if (!lastInputs || !lastInputs.paths.length) return lastInputs !== null;
  try {
    const now = await fileStamps(lastInputs.paths);
    return now.every((st, i) => st && st.mtime === lastInputs.stamps[i].mtime
      && st.size === lastInputs.stamps[i].size);
  } catch (_) {
    return false;
  }
}

/** A document that needs a second pass from a clean start (references, a
 *  table of contents, lists, a bibliography, LastPage): its first pass then
 *  skips writing a PDF nobody will see. */
const NEEDS_REFS = /\\(?:label|ref|pageref|eqref|autoref|cref|Cref|cite|tableofcontents|listof\w*|printbibliography|bibliography|newlistof|addcontentsline)\b|LastPage/;

/* The last compile that actually ran the engine: its status and its log. A
   compile that finds nothing to do reports THAT, instead of a bare "no
   changes" that wiped the Problems list and turned the status bar green over
   a document that still has errors. */
let lastReal = { ok: null, log: '' };
let lastRealGen = 0; // the request whose log `lastReal` holds

/** Free the compile slot and serve whatever was asked for meanwhile. */
function finishCompile() {
  state.compiling = false;
  state.compilePhase = null;
  state.compileFresh = false;
  compilingRoot = null;
  // Serve whatever was asked for while this one ran (see `queued`).
  if (queued !== null && !cancelRequested) {
    const wantViewer = queued;
    const wantForce = queuedForce;
    const wantFresh = queuedFresh;
    queued = null;
    queuedForce = false;
    queuedFresh = false;
    state.compileQueued = false;
    // A queued "Compilar" still runs the engine (and a queued "desde cero"
    // stays one); a queued background compile may still skip the engine
    // when nothing it reads has changed.
    compileActive(wantViewer, { force: wantForce, fresh: wantFresh });
  }
  cancelRequested = false;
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
    queued = !!(queued || showViewer);
    queuedForce = queuedForce || force;
    queuedFresh = queuedFresh || fresh;
    state.compileQueued = true;
    return;
  }
  cancelRequested = false;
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
  const run = ++runSeq;
  const mine = () => run === runSeq;
  const gen = ++state.compileGen;
  // A background compile that was armed is this one, or is overtaken by it.
  cancelLiveCompile();
  startWatchdog();

  // A file must exist on disk for the engine (and relative paths) to work.
  if (!doc.path) {
    lastBeat = Infinity; // a save dialog is open: the user's time, not a stall
    const ok = await saveActiveAs().catch(() => false);
    beat();
    if (!mine()) return;
    doc = activeDoc();
    if (!ok || !doc || !doc.path) {
      clearInterval(watchdog);
      watchdog = null;
      state.compiling = false;
      state.compilePhase = null;
      state.compileFresh = false;
      queued = null; // nothing to compile until the document has a place on disk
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
    compilingRoot = rootPath; // which project this run is building (showSavedPdf)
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
    let pythonNote = ''; // why the Python process was replaced, if it was
    const cellProblem = (label, stderr, docLine) => {
      const last = (stderr || '').split('\n').filter((l) => l.trim()).pop();
      const at = docLine ? ` · ${t('línea', 'line')} ${docLine}` : '';
      problems += `\n[${label}${at}] ${last || t('error de ejecución', 'runtime error')}`;
    };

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
    const rootF = files.get(rootPath);
    const isPyx = rootF.isPyx;
    const pythonOnly = isPyx && !/\\documentclass|\\begin\s*\{document\}/.test(rootContent);
    const pyFiles = [...files.keys()].filter((p) => files.get(p).isPyx);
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
          const deps = nsReads(program.filter((_, i) => !mustRun(i)).map((p) => p.key));
          if (deps.length) {
            try {
              const st = await fileStamps(deps.map((d) => d.path));
              st.forEach((x, i) => {
                if (!x || x.mtime !== deps[i].mtime || x.size !== deps[i].size) forced.push(deps[i].key);
              });
            } catch (_) {
              plan = null;
            }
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
        const out = await executePlan(plan, {
          stop: () => cancelRequested, // "Detener": not one more cell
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
        // Everything a failed cell feeds would run against a namespace we can
        // no longer describe: it stops there, and what did not run is marked
        // outdated so the next compile runs it.
        if (!out.ok) nsMarkStale(out.notRun.map((i) => program[i].key));
        // A notebook whose cells had to run here: its values are saved now,
        // so the next compile (or the next session) loads them instead.
        for (const [nbPath, nbPlan] of nbPlans) {
          if (nbPlan.mode === 'run' && nbRan.has(nbPath) && !cancelRequested && nsHasRun(nbPlan.entries)) {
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
        if (exprs.length && !cancelRequested) valueMap = await evalExpressions(exprs, { cwd, scopes: scope.scopes });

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
        if (!cancelRequested && !fromScratch && !failed && exprs.some((x) => valueMap[x] && !valueMap[x].ok)) {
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

    if (cancelRequested) {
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

    // 3) Write a processed .build copy of every file that needs one (cells,
    //    \py{}, or a rewritten \input below it), point parents at their
    //    children's builds, and compile the ROOT build as <stem>.pdf.
    //    `needsBuild` came from the single per-file analysis; this only
    //    propagates it up the tree.
    const needs = new Map();
    const calcNeeds = (path) => {
      if (needs.has(path)) return needs.get(path);
      needs.set(path, false); // cycle guard
      const f = files.get(path);
      // A file whose \input points at an unreadable chapter needs its own
      // copy, with that \input replaced — the original would feed the engine
      // the damaged file.
      let n = f.needsBuild || !!(f.unreadable && f.unreadable.size);
      for (const child of f.raws.values()) if (calcNeeds(child)) n = true;
      needs.set(path, n);
      return n;
    };
    calcNeeds(rootPath);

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

    /* \hoja / \celda: read every cell the project places, one call per
     * workbook and sheet, before the copies are written. A chapter with no
     * \hoja of its own before its cells uses the main document's first one. */
    const sheetVals = new Map();
    // decimal comma and names of errors: the main document's language
    const sheetLocale = documentLocale(files.get(rootPath)?.content || '');
    setLocaleHint(sheetLocale);
    const rootSheetLink = files.get(rootPath)?.usesSheets
      ? (sheetRequests(files.get(rootPath).content).reqs[0]?.link
        || sheetRequests(files.get(rootPath).content).last)
      : null;
    if (use.usesSheets) {
      const base = dirOf(rootPath);
      const absOf = (p) => (/^([a-zA-Z]:[\\/]|[\\/])/.test(p) ? p : joinPath(base, p));
      const groups = new Map();
      const occurrences = []; // every \celda of the project: { path, r, key, g }
      for (const [path, f] of files) {
        if (!f.usesSheets) continue;
        for (const r of sheetRequests(f.content, path === rootPath ? null : rootSheetLink).reqs) {
          const key = requestKey(r, base);
          if (!r.link || !r.link.path) {
            sheetVals.set(key, { ok: false, error: t('falta un \\hoja{libro.xlsx} antes, que diga de qué libro', 'a \\hoja{workbook.xlsx} is missing before it, to say which workbook') });
            continue;
          }
          const g = `${absOf(r.link.path)}\u0000${r.link.sheet || ''}`;
          if (!groups.has(g)) groups.set(g, new Map());
          groups.get(g).set(key, r);
          occurrences.push({ path, r, key, g });
        }
      }
      // Anchors: rows or columns inserted / deleted in Excel since the last
      // compile. This compile reads each cell where it went, and the files
      // are rewritten to say so (sheet-anchors.js).
      const moved = new Map(); // key -> address now
      await Promise.all([...groups].map(async ([g, reqMap]) => {
        const [file, sheet] = g.split('\u0000');
        const list = [...reqMap.entries()];
        let tr = null;
        try { tr = await sheetTrack(base, file, sheet || null, list.map(([, r]) => r.ref), false); } catch (_) { return; }
        list.forEach(([key, r], i) => {
          const m = tr && tr[i];
          if (m && m.moved) moved.set(key, m.moved);
          else if (m && m.error) problems += `\n[${baseName(file)}] \\celda{${r.ref}}: ${m.error}`;
        });
      }));
      const anchorFailed = new Set(); // groups whose files could not be rewritten
      if (moved.size) {
        const byPath = new Map();
        for (const o of occurrences) {
          const to = moved.get(o.key);
          if (!to) continue;
          if (!byPath.has(o.path)) byPath.set(o.path, []);
          byPath.get(o.path).push({ start: o.r.cmd.start, to, g: o.g, from: o.r.ref });
        }
        for (const [path, edits] of byPath) {
          const od = state.documents.find((d) => !d.kind && samePath(d.path, path));
          const ok = await rewriteFile(path, edits, {
            content: files.get(path).content,
            view: od ? getViewOfDoc(od.id) : null,
            isPltx: isPltx(path), pltxRead, pltxWrite, readTextFile, writeTextFile,
          });
          if (!ok) { for (const e of edits) anchorFailed.add(e.g); continue; }
          const seen = new Set();
          for (const e of edits) {
            if (seen.has(e.from)) continue;
            seen.add(e.from);
            problems += `\n[${baseName(path)}] ${t(`\\celda{${e.from}} → \\celda{${e.to}}: la celda se movió en Excel (filas o columnas insertadas o eliminadas) y Pyx la ha seguido.`, `\\celda{${e.from}} → \\celda{${e.to}}: the cell moved in Excel (rows or columns inserted or deleted) and Pyx followed it.`)}`;
          }
        }
      }
      await Promise.all([...groups].map(async ([g, reqMap]) => {
        const [file, sheet] = g.split('\u0000');
        const list = [...reqMap.entries()];
        try {
          const res = await sheetValues(file, sheet || null, list.map(([key, r]) => moved.get(key) || r.ref));
          // a new look at the sheet, now that the documents say where its cells are
          if (!anchorFailed.has(g)) Promise.resolve().then(() => sheetTrack(base, file, sheet || null, list.map(([key, r]) => moved.get(key) || r.ref), true)).catch(() => {});
          list.forEach(([key, r], i) => {
            const v = res[i] || {};
            sheetVals.set(key, v.ok ? { ok: true, grid: v.grid, formats: v.formats, error: v.error || '' } : { ok: false, error: v.error });
          });
        } catch (err) {
          for (const [key] of list) sheetVals.set(key, { ok: false, error: String(err && err.message || err) });
        }
      }));
    }

    /* Where each file's processed copy goes.
     *
     * Inside the project's WORKING DIRECTORY, which lives outside the user's
     * folder (see src-tauri/src/workspace.rs), mirroring the project's own
     * layout so `\input{cap/uno}` keeps working — the engine finds it through
     * TEXINPUTS. A file that sits outside the project (a chapter reached with
     * `../shared/…`) gets a flattened, fingerprinted name instead. */
    const tBuild = performance.now();
    const outDir = await buildDirFor(rootPath);
    const buildRel = new Map();
    for (const path of files.keys()) {
      const rel = relativeTo(cwd, path);
      const name = rel !== null && rel !== ''
        ? rel.replace(/\.(tex|pltx)$/i, '') + BUILD_SUFFIX
        : `_ext/${hashString(path.toLowerCase())}-${stemOf(path)}${BUILD_SUFFIX}`;
      buildRel.set(path, name);
    }

    const lineMaps = {};
    /* Did anything the engine reads actually change?
     *
     * The build text is the ONLY thing that can move the PDF: it already
     * carries the resolved \py{} values and the handcalcs blocks, so if every
     * build file is byte-identical to the one compiled last time, a new run
     * would reproduce the same PDF. On a background compile that means the
     * whole 2-3 second engine pass — and the PDF reload after it — can be
     * skipped outright. Typing prose, editing a comment or running a cell that
     * prints to the editor now costs nothing at all. */
    let wroteAny = false;
    const buildFileOf = (p) => joinPath(outDir, buildRel.get(p));
    const building = [...files.keys()].filter((p) => p === rootPath || needs.get(p));
    const onDisk = new Map(); // ONE round-trip for the whole project
    try {
      const st = await fileStamps(building.map(buildFileOf));
      building.forEach((p, i) => onDisk.set(buildFileOf(p), st[i]));
    } catch (_) { /* no stamps: everything is rewritten, which is always correct */ }
    const written = [];
    for (const [path, f] of files) {
      if (path !== rootPath && !needs.get(path)) continue;
      let processed = f.content;
      const buildFile = joinPath(outDir, buildRel.get(path));
      const mapKey = baseName(buildFile).toLowerCase();
      if (f.isPyx) {
        // The build is CLEAN LaTeX (cells removed, \py{} substituted): it
        // compiles standalone in TeXstudio. Removing lines shifts everything
        // below a cell, so keep the build↔source map for SyncTeX and the log.
        const neut = neutralizeCells(f.tagged || f.content, f.renders);
        // …and so does a \py{} whose value has several lines (a table, a
        // whole figure) or a \pyif{} written over several: the map follows
        // them too, or every Ctrl+click below one lands lines away.
        const res = resolvePyMapped(neut.text, valueMap, neut.srcLines);
        processed = res.text;
        if (res.lines) lineMaps[mapKey] = res.lines;
      }
      // \celda{…} → its value, in any file (it needs no Python).
      if (f.usesSheets) {
        const base = dirOf(rootPath);
        const r = resolveSheets(processed, path === rootPath ? null : rootSheetLink, (q) => sheetVals.get(requestKey(q, base)), sheetLocale);
        processed = r.text;
        for (const pr of r.problems) {
          const buildLine = processed.slice(0, pr.at).split('\n').length;
          problems += `\n[${baseName(path)} · ${t('línea', 'line')} ${buildToSrcLine(lineMaps[mapKey], buildLine)}] ${pr.message}`;
        }
      }
      /* A \py{} the build still carries.
       *
       * In a file Pyx processes it means the value could not be substituted —
       * an incident to report, silenced on the page by the preamble's guard.
       * In a plain .tex (no cells: pure LaTeX by the per-file rule) it is
       * simply not Pyx's to resolve, and the guard prints nothing, as before.
       *
       * Either way, one whose braces do NOT close has to go: the guard would
       * eat an argument that never ends and take the whole document with it
       * ("Emergency stop", no PDF). That check used to live inside the
       * processed-file branch, so a plain .tex with a broken \py{} still lost
       * its whole compile. */
      const leaks = findPyxLeaks(processed);
      for (const lk of leaks) {
        if (!f.isPyx && lk.balanced) continue; // not this file's business
        const src = buildToSrcLine(lineMaps[mapKey], lk.line);
        problems += `\n[${baseName(path)} · ${t('línea', 'line')} ${src}] ${lk.token} `
          + (lk.balanced
            ? t('sin resolver: no se imprimirá nada en el PDF.', 'unresolved: nothing will be printed in the PDF.')
            : t('con las llaves sin cerrar: se ignora el comando y se compila el resto.', 'with unclosed braces: the command is ignored and the rest is compiled.'));
      }
      processed = defusePyxLeaks(processed, leaks.filter((lk) => !lk.balanced));
      processed = processed.replace(new RegExp(INPUT_SRC, 'g'), (all, cmd, raw) => {
        if (f.unreadable && f.unreadable.has(raw)) {
          return `\\fbox{\\normalfont\\ttfamily\\small No se pudo leer: \\detokenize{${raw}}}`;
        }
        const child = f.raws.get(raw);
        if (!child || !needs.get(child)) return all;
        // Point at the child's copy by its path INSIDE the working directory.
        // It is relative, so the engine resolves it through TEXINPUTS.
        return `\\${cmd}{${buildRel.get(child)}}`;
      });
      // pdfTeX-only primitives made harmless for another engine: one line of
      // TeX in front of the first line, so no line number moves.
      if (compat && path === rootPath) processed = compat + processed;
      if (shim && path === rootPath) {
        const inj = injectPreamble(processed, shim);
        if (inj) {
          processed = inj.text;
          // The guards add lines: keep the build↔source map exact, or SyncTeX
          // and every reported error line drift by the size of the block.
          const map = lineMaps[mapKey];
          const src = map ? buildToSrcLine(map, inj.buildLine) : inj.buildLine;
          if (map) {
            map.splice(inj.atIndex, 0, ...new Array(inj.count).fill(src));
          } else {
            // No map yet (the build was line-for-line the source): the
            // identity now has a step at the guards, so make it explicit.
            const lines = processed.split('\n').length;
            const built = new Array(lines);
            for (let i = 0; i < inj.atIndex; i++) built[i] = i + 1;
            for (let i = 0; i < inj.count; i++) built[inj.atIndex + i] = src;
            for (let i = inj.atIndex + inj.count; i < lines; i++) built[i] = i + 1 - inj.count;
            lineMaps[mapKey] = built;
          }
        }
      }
      // Don't rewrite a build file whose content didn't change. On a big project
      // most chapters are untouched between compiles, and skipping their writes
      // keeps the engine's own dependency checks (and the disk) quiet.
      const stampNow = processed.length + ':' + hashString(processed);
      const rec = lastBuildWritten.get(buildFile);
      const disk = onDisk.get(buildFile);
      if (!fresh && rec && rec.fp === stampNow && disk && disk.mtime >= 0
        && disk.mtime === rec.mtime && disk.size === rec.size) continue;
      // The working directory mirrors the project's folders; create the branch
      // the first time a chapter in a subfolder is written.
      const parent = dirOf(buildFile);
      if (parent && parent !== outDir) await createDir(parent).catch(() => {});
      await writeTextFile(buildFile, processed);
      lastBuildWritten.set(buildFile, { fp: stampNow });
      written.push(buildFile);
      wroteAny = true;
    }
    // Record what we wrote AS IT NOW IS ON DISK, again in one round-trip. A
    // record without a stamp never matches, so a failure here only costs a
    // rewrite next time.
    if (written.length) {
      try {
        const st = await fileStamps(written);
        written.forEach((b, i) => Object.assign(lastBuildWritten.get(b), st[i]));
      } catch (_) { /* unstamped → rewritten next compile */ }
    }
    const buildPath = joinPath(outDir, buildRel.get(rootPath));
    phase.build = performance.now() - tBuild;
    beat();
    if (!mine()) return null;

    // Published for forward/inverse SyncTeX and the log parser — keyed by the
    // build file's lowercase basename. These are plain data (arrays of tens of
    // thousands of integers) that nothing renders, so they live outside the
    // reactive store: behind a Proxy, every lookup paid a trap.
    const buildMapData = {
      lineMaps,
      project: cwd,
      work: outDir,
      root: baseName(buildPath),
      buildToReal: Object.fromEntries([...files.keys()].map((p) => [
        (baseName(p).replace(/\.(tex|pltx)$/i, '') + BUILD_SUFFIX).toLowerCase(), p,
      ])),
      known: new Set([...files.keys()].flatMap((p) => [
        baseName(p).toLowerCase(),
        (baseName(p).replace(/\.(tex|pltx)$/i, '') + BUILD_SUFFIX).toLowerCase(),
      ])),
      // build path (relative to the working directory) -> real source path:
      // what SyncTeX reports is matched by its FULL relative path, so two
      // chapters with the same name in different folders cannot be confused.
      files: Object.fromEntries([...files.keys()]
        .filter((p) => p === rootPath || needs.get(p))
        .map((p) => [buildRel.get(p), p])),
    };
    setBuildMaps(buildMapData);
    // …and on disk, next to the PDF: Ctrl+click works right after opening a
    // document, before this session has compiled it.
    persistBuildMaps(buildMapData).catch(() => {});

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
      && samePath(lastPdfPath, expectedPdf) && await pathExists(lastPdfPath)
      && await inputsUnchanged()) {
      state.lastLog = (problems ? `===== Avisos de Pyx =====${problems}\n\n` : '')
        + (lastReal.log || 'Sin cambios que afecten al PDF: no se ha recompilado.');
      state.lastCompileOk = problems ? false : (lastReal.ok ?? true);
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
    const res = await compileLatex(buildPath, cwd, engine, passes, stem, searchDirs, fresh,
      warmOn && !fresh, warmOn, gen, general.pdfCompress !== 'max');
    phase.tex = performance.now() - tTex;
    engineMs = phase.tex;
    beat();
    if (!mine()) return null;
    // Remember what this run read, to know next time whether it may be
    // skipped. A file changed WHILE it ran may not be in this PDF: then the
    // next compile must run.
    lastInputs = null;
    if (!res.stopped && Array.isArray(res.inputs)) {
      try {
        const st = res.inputs.length ? await fileStamps(res.inputs) : [];
        if (st.every((x) => x && x.mtime >= 0 && x.mtime < (res.started_ms || 0))) {
          lastInputs = { paths: res.inputs, stamps: st };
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
    state.lastCompileOk = res.ok ? true : (res.pdf_path ? 'warn' : false);
    lastReal = { ok: state.lastCompileOk, log: state.lastLog };
    lastRealGen = gen;

    // TeXstudio-style: pdf_path is only set when THIS run wrote a PDF, so show
    // it even if TeX recovered from errors — they stay listed in the log panel.
    if (res.pdf_path) {
      lastPdfPath = res.pdf_path;
      state.lastPdfPath = res.pdf_path; // forward search reads this
      // Hosting: the collaborators get it too, whatever this window shows.
      if (collabHooks.pdf) { try { collabHooks.pdf(res.pdf_path, rootPath); } catch (e) { console.error(e); } }
      // Did the user move to a DIFFERENT project while this ran? Then the
      // viewer is showing that one, and this PDF must not take it over; it is
      // on disk, and coming back to this document brings it up (switchTo).
      const now = activeDoc();
      if (now && !now.kind && now.path && now.id !== doc.id) {
        const nowRoot = await resolveRootPath(now, getDocContent(now.id)).catch(() => null);
        if (nowRoot && !samePath(nowRoot, rootPath)) return res;
      }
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
      clearInterval(watchdog);
      watchdog = null;
      // Only the engine's own time stretches the wait before the next
      // background compile — and only when the engine ran.
      if (engineMs != null) lastEngineMs = engineMs;
      state.compileMs = Math.round(performance.now() - t0);
      state.liveSuspended = false;
      if (collabHooks.compileDone) { try { collabHooks.compileDone(doc); } catch (e) { console.error(e); } }
      finishCompile();
    }
  }
}
