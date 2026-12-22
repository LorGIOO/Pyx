// PDF preview (PDF.js), virtualized for documents of ANY size.
//
// PERFORMANCE CONTRACT — read this before touching the layout code.
//
// The viewer must stay fluid on a 7 000-page report. Two rules make that work,
// and breaking either one brings back the freeze:
//
//  1. GEOMETRY IS ARITHMETIC, NEVER MEASURED. Page positions come from a prefix
//     sum over the page heights (`tops[]`), and "which page is at y?" is a
//     bisect. The old viewer walked all N pages reading `offsetTop` on every
//     scroll frame — and every one of those reads forces the browser to flush
//     layout, so scrolling a big document meant thousands of synchronous
//     layout passes per second.
//
//  2. ONLY VISIBLE PAGES EXIST IN THE DOM. Pages are absolutely positioned
//     inside a single sizer div whose height is the whole document; the ones
//     outside the viewport are not placeholder divs, they are *nothing*. The
//     old viewer created N page divs up front and rewrote the inline width and
//     height of every one of them on each zoom tick — 7 000 style writes per
//     wheel notch.
//
// The upshot: scrolling and zooming cost O(visible pages), not O(document).
//
// 3. PAGES ARE RASTERIZED OFF THE MAIN THREAD (PDF.js's renderer worker, an
//    OffscreenCanvas). A page with a dense vector plot — 700 000 drawing
//    operations, a 100 000-point scatter — took 4–5 s on the main thread at
//    every zoom and recompile; in the worker it re-renders in ~1 s while the
//    viewer and the editor stay fluid, and a few pages render at once so the
//    light ones never wait behind a heavy one.
//
// Everything else is unchanged: cursor-anchored Ctrl/right-wheel zoom, pinch,
// the circular loupe, select/pan tools, a selectable text layer, clickable
// links and SyncTeX both ways.

// The LEGACY build: same speed here, and it carries the polyfills (e.g.
// Map.prototype.getOrInsertComputed) that Linux's WebKit lacks.
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import rendererUrl from 'pdfjs-dist/legacy/build/pdf.renderer.min.mjs?url';
import { readPdfFile } from '../core/platform.js';
import { baseName } from '../core/paths.js';
import { destroyPdf } from './pdf-release.js';
import { ensureDarkFilter } from './dark-filter.js';

ensureDarkFilter();
import { setAnnotDoc } from './annotate.js';
import {
  getScale, setScale, getFitMode, setFitMode, setNumPages, setCurrentPage, setPreviewFile, setHasPdf, pdfVersion,
  setPdfVersion, setLoadError, invert,
} from '../solid/stores/previewStore.js';
import { t } from '../core/i18n.js';
import { V } from './viewer-state.js';
import {
  readPadding, clampScale, recomputeGeometry, pageCount, syncFitClass, applyFit, centerHorizontally, showWholePage, topAnchor,
} from './viewer-layout.js';
import { mounted, cancelRenders, stashClear, syncWindow, renderVisible } from './viewer-render.js';
import { cancelTextIndex } from './viewer-search.js';
import { attachEvents } from './viewer-events.js';
import { zoomAtPoint, currentVisiblePage, scheduleVisible } from './viewer-nav.js';
import { restoreTopAnchor } from './viewer-synctex.js';
export { flashWordOnPage, showPdfLocation, revealPdfLocation, wordAtPoint, synctexJump, synctexResolve, sourceOfInput } from './viewer-synctex.js';
export { rerender, pdfOutline, goToOutline, zoomAtPoint, goToPage, goFirst, goLast, goPrev, goNext, pdfPointFromClient, clientFromPdfPoint, visiblePage, pdfContainer, currentVisiblePage, scheduleVisible } from './viewer-nav.js';
export { pdfSearch, pdfFindNext } from './viewer-search.js';
export { setLoupeZoom } from './viewer-loupe.js';


pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;
// Where PDF.js may rasterize pages (it falls back to the main thread by itself
// when OffscreenCanvas or module workers are missing).
pdfjsLib.GlobalWorkerOptions.rendererSrc = rendererUrl;

/* A PDF.js promise of a document that is destroyed while it is pending NEVER
 * settles: PDF.js drops the document's message handler without rejecting what
 * was in flight (a page, its text, its links). Awaited bare, one of them froze
 * the render loop for good — and, in openDoc, the compile that was loading the
 * PDF — so after a few quick compiles nothing compiled or repainted again
 * until Pyx was restarted. Every await on a document goes through alive(),
 * which gives up the moment that document is retired. */
const gone = new WeakMap(); // document -> {promise, reject}
// What a wait on a retired document rejects with: "superseded", not "failed".
export const GONE = new Error('PDF sustituido');
function goneOf(doc) {
  let g = gone.get(doc);
  if (!g) {
    g = Promise.withResolvers();
    g.promise.catch(() => {});
    gone.set(doc, g);
  }
  return g;
}
export const alive = (doc, p) => Promise.race([p, goneOf(doc).promise]);
function retire(doc) {
  if (!doc) return;
  goneOf(doc).reject(GONE);
  destroyPdf(doc);
}

/* ONE PDF.js worker for the life of the viewer.
 *
 * getDocument() without a worker spins up a new Web Worker for every document,
 * and destroying the document tears it down again — so every recompile paid
 * for starting a worker from scratch to parse a PDF nearly identical to the
 * last one. Measured on a 494-page report at 1.5× density, repainting the view
 * after a recompile went from ~135 ms to ~34 ms. Destroying a document loaded
 * through a shared worker releases that document, not the worker. */
V.pdfWorker = null;
const sharedWorker = () => (V.pdfWorker ??= new pdfjsLib.PDFWorker({ name: 'pyx-pdf' }));

/* …but not at any price. One worker for everything also means one way for
 * everything to stop: a worker that died (out of memory) or is stuck on a page
 * never answers again, and every later getDocument() just queued behind it —
 * the compile said "done" and no PDF ever loaded until Pyx was restarted. A
 * load that fails or does not answer in time throws the worker away and tries
 * once more with a new one. */
function dropWorker() {
  const w = V.pdfWorker;
  V.pdfWorker = null;
  if (w) { try { w.destroy(); } catch (_) { /* already gone */ } }
}

/* Pages are rasterized in PDF.js's renderer worker (see the top of the file).
 * If that worker fails — a WebView without what it needs, a driver that gives
 * up — rendering goes back to the main thread for the rest of the session:
 * slower, but a page on screen instead of a blank one. */
V.workerRendering = true;
V.renderFailures = 0;

const PARSE_MS = 20000; // plus a second per megabyte

/** Parse a PDF; never waits for ever. `bytes` is handed over to the worker
 *  (not copied), so it is unusable afterwards. */
function parseOnce(bytes) {
  const size = bytes.byteLength || 0;
  const task = pdfjsLib.getDocument({
    data: bytes,
    worker: sharedWorker(),
    disableWorkerRendering: !V.workerRendering,
    // Night mode: glyphs are drawn as paths, not with the PDF's fonts through
    // the canvas's text engine. On Windows that engine smooths text with
    // ClearType (red and blue fringes on every letter of an opaque canvas);
    // the night filter keeps colours, so the fringes became a violet halo on
    // dark paper. Paths are smoothed in grey: black letters turn white, clean.
    disableFontFace: invert(),
    // Never compile code out of a PDF: in a shared session the PDF comes
    // from another machine (and the CSP forbids eval anyway).
    isEvalSupported: false,
  });
  let timer = 0;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(t('el lector de PDF no respondió', 'the PDF reader did not respond'))), PARSE_MS + size / 1000);
  });
  return Promise.race([task.promise, late])
    .finally(() => clearTimeout(timer))
    .catch((e) => {
      // Whatever it was doing, it is not this viewer's document any more.
      try { Promise.resolve(task.destroy()).catch(() => {}); } catch (_) { /* never started */ }
      throw e;
    });
}

V.container = null;      // the scrolling element
V.sizer = null;          // single child; its height IS the document height
V.pdfDoc = null;
V.currentPath = null;
V.loadedPath = null;     // path of the document currently laid out (see openDoc)

V.scrollRaf = 0;
V.resizeObs = null;
V.lastWidth = 0;
V.lastHeight = 0;
V.resizeTimer = null;

export function setPreviewContainer(el) {
  // The preview pane unmounts/remounts (maximize viewer, hide/show preview,
  // closing the detached window). The mounted page nodes belong to the OLD
  // container's DOM, so on a NEW element they must be dropped.
  if (V.container !== el) {
    mounted.clear();
    V.sizer = null;
  }
  V.container = el;
  if (V.resizeObs) V.resizeObs.disconnect();
  if (!el) {
    // The pane went away (viewer hidden): nothing to paint into. The document
    // stays loaded; what was being rasterized is dropped.
    V.renderSeq++;
    cancelRenders();
    return;
  }
  readPadding();
  // Events must attach to EVERY new container element, not once per module.
  attachEvents(el);
  // The pane's OUTER size (scrollbars included). The inner one also changes
  // when a scrollbar appears or goes, and re-fitting on that made the fit
  // chase its own scrollbar. Width AND height: "Ajustar al alto" ignored every
  // change of height — leaving zen mode, opening the terminal, a smaller
  // window — and the page no longer fitted.
  V.lastWidth = el.offsetWidth;
  V.lastHeight = el.offsetHeight;
  V.resizeObs = new ResizeObserver(() => {
    const w = V.container.offsetWidth, h = V.container.offsetHeight;
    const dw = Math.abs(w - V.lastWidth) >= 2, dh = Math.abs(h - V.lastHeight) >= 2;
    if (!dw && !dh) return;
    V.lastWidth = w;
    V.lastHeight = h;
    const mode = getFitMode();
    if (mode === 'none' || (!dw && mode === 'width')) { recomputeGeometry(); scheduleVisible(); return; }
    clearTimeout(V.resizeTimer);
    V.resizeTimer = setTimeout(refitKeepingPlace, 120);
  });
  V.resizeObs.observe(el, { box: 'border-box' });
  // The document outlives the pane: lay it out again in the new element. One
  // that was asked for while there was no pane to show it in is loaded now.
  if (V.pdfDoc && V.loadedPath === V.currentPath) layoutDoc(V.pdfDoc);
  else if (V.currentPath) loadPdf(V.currentPath).catch(() => {});
}

/* Loads overlap whenever compiles finish close together, and the older one
 * must never win. Reading the file and parsing it are both awaits: without a
 * guard, the PDF that finished parsing LAST was the one left on screen — often
 * the previous version, which looked exactly like "my change did not compile".
 * Every load takes a number; anything that resolves after a newer load started
 * is discarded. */
V.loadSeq = 0;

// What the last load cost, for the compile's "Tiempos de Pyx": reading the
// file, parsing it, and until the first page was on screen.
V.onFirstPaint = null;

/**
 * Show the PDF at `path`.
 *
 * Resolves once the document is laid out (its pages start painting then) with
 * `{ readMs, parseMs, painted }` — `painted` resolves with the time to the
 * first page on screen — or with null when a newer load took over meanwhile.
 * Rejects when the PDF cannot be shown; the viewer says why by itself.
 */
// A PDF that came as bytes (a shared session: the host's PDF). Kept so the
// viewer can reload it like a file (pane rebuilt, worker restarted).
V.memPdf = null; // { path, bytes }
const readPdf = (path) => (V.memPdf && V.memPdf.path === path ? Promise.resolve(V.memPdf.bytes.slice()) : readPdfFile(path));

/** Show a PDF held in memory (a collaborator's view of the host's PDF).
 *  `name` is only what the viewer calls it. */
export function loadPdfBytes(bytes, name = 'documento.pdf') {
  V.memPdf = { path: `pyx-session://${name}`, bytes };
  return loadPdf(V.memPdf.path);
}

export async function loadPdf(path) {
  const seq = ++V.loadSeq;
  const t0 = performance.now();
  try {
    V.currentPath = path;
    // No pane to show it in (the viewer is hidden): it is loaded when one
    // appears (setPreviewContainer) — parsing it now would be for nothing.
    if (!V.container) return null;
    let bytes = await readPdf(path);
    const readMs = performance.now() - t0;
    if (seq !== V.loadSeq) return null; // a newer PDF is already on its way
    setPreviewFile(baseName(path));
    const tParse = performance.now();
    let doc;
    try {
      doc = await parseOnce(bytes);
    } catch (e) {
      if (seq !== V.loadSeq) return null;
      // Once more, with a worker that is known to be alive (see dropWorker).
      // The bytes went to the old one: read them again.
      console.warn('[Pyx] el lector de PDF falló; se reinicia y se reintenta:', e);
      dropWorker();
      bytes = await readPdf(path);
      if (seq !== V.loadSeq) return null;
      doc = await parseOnce(bytes);
    }
    const parseMs = performance.now() - tParse;
    if (seq !== V.loadSeq) { retire(doc); return null; }
    let paintedAt = null;
    const painted = new Promise((resolve) => {
      const done = () => { if (V.onFirstPaint === done) V.onFirstPaint = null; resolve(performance.now() - t0); };
      V.onFirstPaint = done;
      paintedAt = done;
    });
    await layoutDoc(doc);
    if (seq !== V.loadSeq) return null;
    setLoadError('');
    // Nothing to paint (an empty window): do not leave the caller waiting.
    renderVisible().then(() => paintedAt());
    return { readMs, parseMs, painted };
  } catch (e) {
    if (seq !== V.loadSeq) return null; // a failure nobody is waiting for any more
    // Never a silent blank pane: the viewer shows WHY the PDF didn't load.
    setLoadError(t(`No se pudo cargar el PDF: ${String((e && e.message) || e)}`, `Could not load the PDF: ${String((e && e.message) || e)}`));
    throw e;
  }
}
export function getPdfPath() { return V.currentPath; }

/** Page `n` of the PDF on screen as a PNG (base64, no prefix), at `scale`
 *  (1 = 72 dpi): what an AI assistant looks at to check the result. */
export async function renderPageImage(n, scale = 2) {
  const doc = V.pdfDoc;
  if (!doc || n < 1 || n > doc.numPages) return null;
  const page = await doc.getPage(n);
  const vp = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(vp.width);
  canvas.height = Math.ceil(vp.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  return canvas.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
}

/** Empty the viewer: the document on screen has no PDF of its own yet (a
 *  new file, or another project's), and showing the previous one only
 *  confused — its text is not this document's. */
export function clearPdf() {
  V.loadSeq++;
  V.renderSeq++;
  cancelRenders();
  cancelTextIndex();
  if (V.pdfDoc) { retire(V.pdfDoc); stashClear(); }
  V.pdfDoc = null;
  V.currentPath = null;
  V.loadedPath = null;
  V.baseW = []; V.baseH = []; V.tops = [0]; V.lefts = [];
  if (V.sizer) { V.sizer.replaceChildren(); V.sizer.style.height = '0px'; }
  mounted.clear();
  setNumPages(0);
  setCurrentPage(1);
  setHasPdf(false);
  setPreviewFile('');
  setLoadError('');
  setPdfVersion(pdfVersion() + 1);
}

/** Lay `doc` out in the pane: the document just parsed, or — after the pane
 *  was rebuilt — the one already loaded. */
async function layoutDoc(doc) {
  if (!V.container) return;
  const seq = V.loadSeq;
  cancelTextIndex();          // new document → drop the search index
  // Stop painting the old version: every page rasterized from here on would
  // be thrown away.
  V.renderSeq++;
  cancelRenders();
  // Replace and release whatever is CURRENT now.
  const prev = V.pdfDoc;
  V.pdfDoc = doc;
  if (prev && prev !== doc) {
    retire(prev);
    stashClear(); // its rasters are of the version just replaced
  }

  const n = doc.numPages;
  setNumPages(n);
  setHasPdf(true);
  setPdfVersion(pdfVersion() + 1);

  // Size every page from page 1 — parsing all N pages up front would itself
  // take minutes on a huge document. Each page corrects its own size when it
  // first renders (see renderPage), so mixed-format documents self-heal.
  let p1;
  try {
    p1 = await alive(doc, doc.getPage(1));
  } catch (e) {
    if (seq !== V.loadSeq || doc !== V.pdfDoc) return; // a newer load owns the viewer now
    throw e;
  }
  if (seq !== V.loadSeq || doc !== V.pdfDoc) return; // a newer load owns the viewer now
  const vp = p1.getViewport({ scale: 1 });
  // A recompile of the same document keeps the sizes already learnt for its
  // pages (an A3 plan stays an A3 plan): starting again from page 1's size
  // made the layout shrink and then grow back as each page was re-measured,
  // which moved the whole PDF on screen after every compile.
  const recompile = V.currentPath === V.loadedPath && V.baseW.length;
  const oldW = V.baseW, oldH = V.baseH;
  V.baseW = Array.from({ length: n }, (_, i) => (recompile && i < oldW.length && i > 0 ? oldW[i] : vp.width));
  V.baseH = Array.from({ length: n }, (_, i) => (recompile && i < oldH.length && i > 0 ? oldH[i] : vp.height));
  setAnnotDoc(V.currentPath); // load this PDF's saved annotations

  // A RECOMPILE of the document you're reading must not jump the view — but
  // OPENING a different document must start at page one. Keying off the path
  // (not the page count) gets both right. Read NOW, not before the parse: the
  // reader may have scrolled while the new version was loading, and putting
  // them back where they had been was a jump of its own.
  const sameDoc = V.currentPath === V.loadedPath && V.sizer && V.sizer.parentElement === V.container;
  const keepTop = sameDoc ? V.container.scrollTop : 0;
  // Horizontally, where the view is relative to the CENTRE of the pages: the
  // pages' width may change with the new version, and a raw scrollLeft would
  // then point somewhere else.
  const keepFromCentre = sameDoc ? V.container.scrollLeft + V.container.clientWidth / 2 - V.innerW / 2 : null;

  V.renderSeq++;
  cancelRenders();
  if (!V.sizer || V.sizer.parentElement !== V.container) {
    V.sizer = document.createElement('div');
    V.sizer.className = 'pdf-sizer';
    V.container.replaceChildren(V.sizer);
    mounted.clear();
  } else if (!sameDoc) {
    // A DIFFERENT document: its predecessor's pages must not linger on screen.
    V.sizer.replaceChildren();
    mounted.clear();
  } else {
    // NO blank flash on recompiles — including the ones that add or remove a
    // page, which is exactly what typing a paragraph does. The old viewer
    // emptied itself whenever the page count changed. Every raster on screen
    // now stays until its page's new one is ready (renderPage swaps them
    // atomically); only pages past the new end of the document go.
    for (const [i, wrap] of mounted) {
      if (i >= n) { wrap.remove(); mounted.delete(i); } else wrap.dataset.rscale = '';
    }
  }

  // Establish a VALID geometry before any fit math runs — applyFit asks which
  // page is on screen, and that answer comes from `tops`.
  V.tops = new Array(n + 1).fill(0);
  recomputeGeometry();
  applyFit();
  recomputeGeometry();
  // Second fit pass: laying the pages out may have shown a scrollbar, which
  // changes the available size — re-fit so the page lands exactly.
  if (getFitMode() !== 'none') { applyFit(); recomputeGeometry(); }

  // Set the scroll position LAST, once the geometry is final: a new document
  // opens at the top, a recompile stays where you were reading.
  V.container.scrollTop = keepTop;
  if (keepFromCentre == null) centerHorizontally();
  else V.container.scrollLeft = Math.max(0, V.innerW / 2 + keepFromCentre - V.container.clientWidth / 2);
  V.loadedPath = V.currentPath;
  setCurrentPage(currentVisiblePage());
  renderVisible();
}

// Robust fit: TWO passes. The first fit may add or remove a scrollbar, which
// changes the available width/height; the second reads the corrected client
// size, so the page lands EXACTLY in the fit axis with no leftover scrollbar.
function fitToView() {
  if (getFitMode() === 'none') return;
  applyFit(); recomputeGeometry();
  applyFit(); recomputeGeometry();
  syncWindow();
}

/** The pane changed size: fit again and stay on the same spot of the same
 *  page (a new scale moves every page; the old scrollTop pointed elsewhere). */
function refitKeepingPlace() {
  if (!V.container || !pageCount()) return;
  const anchor = topAnchor();
  fitToView();
  restoreTopAnchor(anchor);
  centerHorizontally();
  syncWindow();
  renderVisible();
}

/* ---------- controls ---------- */
export function setZoom(s) {
  setFitMode('none');
  syncFitClass();
  setScale(clampScale(s));
  recomputeGeometry();
  renderVisible();
}
export function zoomBy(factor) {
  if (V.container) {
    const r = V.container.getBoundingClientRect();
    zoomAtPoint(factor, r.left + r.width / 2, r.top + r.height / 2);
  } else {
    setZoom(getScale() * factor);
  }
}
export function setFit(mode) {
  if (!V.container) { setFitMode(mode); return; }
  const page = currentVisiblePage();
  const anchor = topAnchor();
  setFitMode(mode);
  fitToView();
  centerHorizontally();
  // Fit to height shows the page you were on, whole and centred; fit to
  // width keeps you on the same line of the same page.
  if (mode === 'height' || mode === 'page') showWholePage(page - 1);
  else restoreTopAnchor(anchor);
  syncWindow();
  renderVisible();
}


  


