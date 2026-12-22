// Showing the compiled PDF (and the saved one, when nothing has been compiled yet).
import { state, activeDoc } from '../core/state.js';
import { getDocContent } from '../editor/setup.js';
import { emitToWindow, fileStamps, buildDirFor } from '../core/platform.js';
import { samePath } from '../core/paths.js';
import { ensureBuildMaps } from './build-maps.js';
import { dirOf, joinPath, stemOf } from './latex-bridge.js';
import { loadPdf, getPdfPath, clearPdf } from '../pdf/preview.js';
import { auxOpen, lastArea, annotTool } from '../solid/stores/previewStore.js';
import { general } from '../solid/stores/settingsStore.js';
import { t } from '../core/i18n.js';
import { readSourceFile, viewerRootPath } from './roots.js';
import { readChildrenCached, resolveChildPath, analyzeFile } from './gather.js';
import { C } from './compile-state.js';

// Last successfully compiled PDF — reloaded into the in-app pane when the
// auxiliary viewer window closes (all updates went THERE while it was open).
C.lastPdfPath = null;

// The project whose PDF is on screen: { root, files } (its root document and
// every file of its \input tree). Its .sty, .bib and drawings keep that PDF
// up (roots.js, viewerRootPath).
C.project = null;

// The root document the compile in flight is building, so the viewer can tell
// "wait, a newer PDF of what you are looking at is coming" from "that is
// another project's compile".
C.compilingRoot = null;

export function reloadLastPdf() {
  if (C.lastPdfPath) loadPdf(C.lastPdfPath).catch(() => {});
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
C.viewLoads = 0;

export function showCompiledPdf(pdfPath, { gen, follow }) {
  if (auxOpen()) {
    // The detached window is the active viewer: refresh THAT one (the in-app
    // pane is closed; it reloads via reloadLastPdf when that window closes).
    emitToWindow('pdf-viewer', 'viewer:load', encodeURIComponent(pdfPath));
    return;
  }
  const mine = ++C.viewLoads;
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
    if (gen === C.lastRealGen && state.lastLog.includes('===== Tiempos de Pyx =====') && !state.lastLog.includes('\nVisor PDF     :')) {
      state.lastLog += `\nVisor PDF     : ${paintMs == null ? '—' : Math.round(paintMs)} ms hasta la primera página `
        + `(leer ${Math.round(info.readMs)} ms, analizar ${Math.round(info.parseMs)} ms)`;
      C.lastReal = { ...C.lastReal, log: state.lastLog };
    }
  }).catch((e) => {
    if (mine !== C.viewLoads) return;
    // The viewer's failure is ADDED to the engine's log — it used to replace
    // it, and the one line left ("Invalid PDF structure") hid every error
    // that explained it.
    const why = t(`El visor no pudo abrir el PDF: ${String((e && e.message) || e)}`, `The viewer could not open the PDF: ${String((e && e.message) || e)}`);
    state.compileReason = why;
    const body = state.lastLog.replace(/^===== Avisos de Pyx =====\n?/, '');
    state.lastLog = `===== Avisos de Pyx =====\n[Visor] ${why}\n${state.lastLog.startsWith('===== Avisos de Pyx =====') ? '' : '\n'}${body}`;
    state.lastCompileOk = false;
    C.lastReal = { ok: false, log: state.lastLog };
  }).finally(() => {
    if (mine === C.viewLoads) state.pdfLoading = false;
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
export function markPdfForeign(on) {
  // Another document's PDF is not shown at all: the viewer is emptied and
  // says «Compila el documento…» (it showed the last PDF with a warning, and
  // a new file then seemed to have someone else's text).
  if (on) {
    if (getPdfPath()) clearPdf();
    C.project = null;
  }
  state.pdfForeign = false;
}

export async function showSavedPdf() {
  const doc = activeDoc();
  // Every tab closed: nothing of anyone's on screen.
  if (!doc && !state.documents.some((d) => !d.kind)) { if (!state.compiling) markPdfForeign(true); return; }
  if (!doc || doc.kind || doc.remote) return; // a collaborator's PDF comes from the host
  // No file on disk yet: no project, so no PDF of its own can exist.
  if (!doc.path) { markPdfForeign(true); return; }
  try {
    const content = getDocContent(doc.id);
    const root = await viewerRootPath(doc, content);
    // A compile of THIS project is about to show a newer PDF — wait for it.
    // One of ANOTHER project is not: switching documents while that ran used
    // to leave its PDF on screen, because this returned for any compile.
    if (state.compiling && samePath(C.compilingRoot, root)) return;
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
    if (state.compiling && samePath(C.compilingRoot, root)) return;
    C.lastPdfPath = pdf;
    state.lastPdfPath = pdf;
    C.project = { root, files: [root, ...children] };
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
export const lastBuildWritten = new Map(); // buildPath -> { fp, mtime, size }
