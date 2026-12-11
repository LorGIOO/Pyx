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
// Map.prototype.getOrInsertComputed) that macOS's and Linux's WebKit lack.
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import rendererUrl from 'pdfjs-dist/legacy/build/pdf.renderer.min.mjs?url';
import { readPdfFile, openExternal, synctexEdit, pathExists, emitToWindow } from '../core/platform.js';
import { collabHooks } from '../collab/hooks.js';
import { baseName } from '../core/paths.js';
import { buildPathToSource, sourceOfBuild } from '../compile/build-maps.js';
import { loupeGeometry } from './loupe-geometry.js';
import { destroyPdf } from './pdf-release.js';
import { ensureDarkFilter } from './dark-filter.js';

ensureDarkFilter();
import { setAnnotDoc, buildAnnotLayer, markupFromSelection } from './annotate.js';
import { general } from '../solid/stores/settingsStore.js';
import {
  getScale, setScale, getFitMode, setFitMode,
  setNumPages, setCurrentPage, setPreviewFile, setHasPdf, tool, setLastArea, pdfVersion, setPdfVersion,
  setLoadError, setSearchProgress, annotTool, invert,
} from '../solid/stores/previewStore.js';
import { createRoot, createEffect, on } from 'solid-js';
import { t } from '../core/i18n.js';
import { V } from './viewer-state.js';
import { openLoupe, closeLoupe, drawLoupe, setLoupeZoom } from './viewer-loupe.js';
import { cancelTextIndex, pdfSearch, pdfFindNext } from './viewer-search.js';
import { attachEvents } from './viewer-events.js';
import { rerender, pdfOutline, goToOutline, zoomAtPoint, goToPage, goFirst, goLast, goPrev, goNext, pdfPointFromClient, clientFromPdfPoint, visiblePage, pdfContainer, currentVisiblePage, scheduleVisible } from './viewer-nav.js';
import { restoreTopAnchor, buildLinkLayer, buildTextLayer, flashWordOnPage, showPdfLocation, revealPdfLocation, wordAtPoint, synctexJump, synctexResolve } from './viewer-synctex.js';
export { flashWordOnPage, showPdfLocation, revealPdfLocation, wordAtPoint, synctexJump, synctexResolve } from './viewer-synctex.js';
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
const GONE = new Error('PDF sustituido');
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

/* ---------- page geometry (the whole layout model) ----------
   baseW/baseH are per-page sizes at scale 1 (PDF points). `tops` is a prefix
   sum of the laid-out page heights at the CURRENT scale, with one extra entry
   holding the total height. Nothing here is ever measured from the DOM. */
V.baseW = [];            // per page, scale-1 width
V.baseH = [];            // per page, scale-1 height
V.tops = [0];            // tops[i] = y of page i; tops[n] = total height
V.innerW = 0;            // sizer width at the current scale
V.padTop = 0; V.padX = 0; V.padY = 0;

export const mounted = new Map(); // page index -> wrap element (ONLY the visible ones)

V.renderSeq = 0;         // bumped to cancel in-flight page renders
V.renderLoop = null;     // the running render loop (one at a time)
V.renderAgain = false;   // a pass was requested while one was running
const activeTasks = new Map(); // page index -> its PDF.js RenderTask in flight
const LANES = 3;           // pages rasterized at once (see renderPass)
function cancelRenders() {
  for (const t of activeTasks.values()) t.cancel();
  activeTasks.clear();
}

/* Stop rasterizing what the reader has scrolled past.
 *
 * A pass used to finish every page it had started, visible or not: scroll
 * through a report with a few heavy plots and the three lanes were busy with
 * pages already behind you while the one in front of you waited, blank. Now a
 * page that leaves the window loses its render at once (syncWindow), and when
 * a page ON SCREEN is waiting for a lane, the renders of the off-screen buffer
 * give theirs up. They are asked for again once the view is still. */
function cancelOffscreenRenders() {
  if (!activeTasks.size || !V.container || !pageCount()) return;
  const y = V.container.scrollTop - V.padTop;
  const first = indexAtY(y);
  const last = indexAtY(y + V.container.clientHeight);
  const s = String(getScale());
  let waiting = false;
  for (let i = first; i <= last; i++) {
    const wrap = mounted.get(i);
    if (wrap && wrap.dataset.rscale !== s && !activeTasks.has(i)) { waiting = true; break; }
  }
  if (!waiting) return;
  for (const [i, t] of activeTasks) {
    if (i < first || i > last) t.cancel();
  }
}

/* Rasters of pages that scrolled out of the window, kept so scrolling back
 * shows them at once instead of rasterizing them again (a heavy page costs a
 * second or more). Keyed by page and scale, bounded by pixels, and dropped
 * whenever a new PDF is opened: they are of the version that was on screen. */
const stash = new Map();   // `${i}@${scale}` -> content element (oldest first)
V.stashPx = 0;
// How many pixels to keep: ~190 MB of RGBA on a desktop, less where the
// machine has less to give. On an 8 GB laptop the full budget, on top of the
// pages on screen, was enough GPU memory pressure for the WebView to start
// dropping frames — the opposite of what a cache is for.
const STASH_PX = (() => {
  const gb = (typeof navigator !== 'undefined' && navigator.deviceMemory) || 8;
  return gb <= 4 ? 12e6 : gb < 8 ? 24e6 : 48e6;
})();
/** Give a raster's memory back NOW. A canvas dropped from the DOM keeps its
 *  backing store until the garbage collector gets to it — which, for a few
 *  hundred megabytes of bitmaps, can be long after they were needed back. */
function freeRaster(content) {
  const canvas = content && content.querySelector && content.querySelector('canvas');
  if (canvas) { canvas.width = 0; canvas.height = 0; }
}
function stashPut(i, wrap) {
  const content = wrap.firstChild;
  const canvas = content && content.querySelector && content.querySelector('canvas');
  // A page still waiting for its text layer keeps that pending job on its
  // content (content.pyxLayers): it is built once the page is back on screen.
  if (!canvas || !wrap.dataset.rscale) return;
  const key = `${i}@${wrap.dataset.rscale}`;
  stashDrop(key, true);
  const px = canvas.width * canvas.height;
  stash.set(key, { content, px });
  V.stashPx += px;
  for (const [k, v] of stash) {
    if (V.stashPx <= STASH_PX) break;
    stash.delete(k);
    V.stashPx -= v.px;
    freeRaster(v.content);
  }
}
/** Forget an entry. `free`: its raster is not going back on screen. */
function stashDrop(key, free = false) {
  const v = stash.get(key);
  if (!v) return;
  stash.delete(key);
  V.stashPx -= v.px;
  if (free) freeRaster(v.content);
}
function stashClear() {
  for (const v of stash.values()) freeRaster(v.content);
  stash.clear();
  V.stashPx = 0;
}
V.scrollRaf = 0;
V.resizeObs = null;
V.lastWidth = 0;
V.lastHeight = 0;
V.resizeTimer = null;

const GAP = 14;            // vertical space between pages — must match the CSS
const BUFFER = 0.8;        // viewport-heights rendered beyond the view
const KEEP = 2;            // extra mounted pages kept each side (scroll slack)

export function dpr() { return Math.max(1, window.devicePixelRatio || 1); }
// Pages always re-rasterize at the EXACT current scale × density, so the page is
// effectively vector-sharp at every zoom. Manual zoom is capped at 400%.
export function clampScale(s) { return Math.max(0.1, Math.min(4, +s.toFixed(3))); }

export const pageCount = () => V.baseW.length;
export const pageWpx = (i) => Math.floor(V.baseW[i] * getScale());
export const pageHpx = (i) => Math.floor(V.baseH[i] * getScale());
const totalH = () => V.tops[pageCount()] || 0;

function readPadding() {
  if (!V.container) return;
  const cs = getComputedStyle(V.container);
  V.padTop = parseFloat(cs.paddingTop) || 0;
  V.padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
  V.padY = V.padTop + (parseFloat(cs.paddingBottom) || 0);
}

V.usualW = 0; V.usualH = 0;
V.lefts = [];            // per page: left edge in the sizer (null = by width)
/** Continuous, one page at a time, or two side by side (Configuración → Visor). */
export const pdfLayout = () => (general.pdfLayout === 'single' || general.pdfLayout === 'spread' ? general.pdfLayout : 'continuous');
/** A page of the usual height, wider than the usual page (grown to the right). */
function isGrown(i, w) {
  return V.usualW > 0 && w > V.usualW + 1 && Math.abs(pageHpx(i) - V.usualH) <= 1.5;
}
/** Left edge of page `i` in the sizer. */
export function pageLeft(i, w) {
  if (V.lefts[i] != null) return V.lefts[i];
  return Math.round((V.innerW - (isGrown(i, w) ? V.usualW : w)) / 2);
}

/** Recompute every page's position from the page sizes and the current scale.
 *  O(n) in cheap arithmetic (no DOM touched), so it's fine on every zoom tick:
 *  7 000 pages is a few thousand additions — microseconds. */
export function recomputeGeometry() {
  const n = pageCount();
  if (!n || !V.container || !V.sizer) return;
  let maxW = 0;
  // The document's usual page (the most common size). A page of the same
  // height made wider — the margin notes of todonotes, which widen only the
  // pages that carry one — keeps its left edge where the usual page has it
  // and grows to the right, instead of being centred on its own and
  // shifting the page sideways. Any other size (an A3 plan) is centred.
  // The usual page: the NARROWEST page of the most common height. (Not the
  // most common size: in a document full of notes most pages are the wide
  // ones, and the narrow ones were then centred on them.)
  const count = new Map();
  for (let i = 0; i < n; i++) {
    const hk = Math.round(pageHpx(i));
    count.set(hk, (count.get(hk) || 0) + 1);
  }
  let bh = 0, bestN = 0;
  for (const [k, c] of count) if (c > bestN) { bh = k; bestN = c; }
  let bw = Infinity;
  for (let i = 0; i < n; i++) if (Math.abs(Math.round(pageHpx(i)) - bh) <= 1) bw = Math.min(bw, pageWpx(i));
  V.usualW = Number.isFinite(bw) ? bw : 0;
  V.usualH = bh || 0;
  let reach = 0; // how far an aligned wide page goes past the usual one
  for (let i = 0; i < n; i++) {
    const w = pageWpx(i);
    if (isGrown(i, w)) reach = Math.max(reach, w - V.usualW);
    else if (w > maxW) maxW = w;
  }
  maxW = Math.max(maxW, V.usualW + 2 * reach);
  const mode = pdfLayout();
  // Two pages side by side: the first on the left, the next on the right,
  // the third under the first… Each pair meets at the middle.
  if (mode === 'spread') {
    maxW = 0;
    for (let i = 0; i < n; i += 2) {
      const a = pageWpx(i), b = i + 1 < n ? pageWpx(i + 1) : 0;
      maxW = Math.max(maxW, 2 * Math.max(a, b) + GAP);
    }
  }
  // The sizer is at least as wide as the viewport, so narrow pages centre and
  // wide ones stay fully scrollable to their left edge.
  const availW = Math.max(0, V.container.clientWidth - V.padX);
  const prevW = V.innerW;
  V.innerW = Math.max(maxW, availW);

  V.tops = new Array(n + 1);
  V.lefts = new Array(n);
  let y = 0;
  if (mode === 'spread') {
    const mid = V.innerW / 2;
    for (let i = 0; i < n; i += 2) {
      const h = Math.max(pageHpx(i), i + 1 < n ? pageHpx(i + 1) : 0);
      V.tops[i] = y;
      V.lefts[i] = Math.round(i + 1 < n ? mid - GAP / 2 - pageWpx(i) : mid - pageWpx(i) / 2);
      if (i + 1 < n) { V.tops[i + 1] = y; V.lefts[i + 1] = Math.round(mid + GAP / 2); }
      y += h + GAP;
    }
  } else {
    // One page at a time: each page gets the whole height of the viewer, so
    // the next one is never in sight (and scrolling snaps page to page).
    // one page at a time: a whole viewer of empty space after each page,
    // so however far out the zoom goes the next one is never in sight
    const view = mode === 'single' ? V.container.clientHeight : 0;
    for (let i = 0; i < n; i++) {
      V.tops[i] = y;
      V.lefts[i] = null;
      y += mode === 'single' ? Math.max(pageHpx(i), view) + view : pageHpx(i) + GAP;
    }
  }
  V.tops[n] = Math.max(0, y - GAP); // no trailing gap
  V.container.classList.toggle('pdf-single', mode === 'single');

  V.sizer.style.width = V.innerW + 'px';
  V.sizer.style.height = V.tops[n] + 'px';
  // Pages are centred in the sizer. When it widens or narrows — a page
  // further on turned out to be an A3 plan, a recompile changed which pages
  // exist — every page would slide sideways by half the difference, and the
  // one being read jumped right. The view moves with them instead, so what
  // is on screen stays put. (Zoom and fit set their own position after this.)
  if (prevW > 0 && V.innerW !== prevW) V.container.scrollLeft += (V.innerW - prevW) / 2;
}

/** Index of the last page whose top is at or above `y` (document coords, i.e.
 *  excluding the container's top padding). Bisect — this is the hot path. */
export function indexAtY(y) {
  const n = pageCount();
  if (!n) return -1;
  if (y <= 0) return 0;
  let lo = 0, hi = n - 1, ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (V.tops[mid] <= y) { ans = mid; lo = mid + 1; }
    else hi = mid - 1;
  }
  return ans;
}

/** [first, last] page indices to keep mounted, from the scroll position. */
function visibleRange() {
  const n = pageCount();
  if (!n || !V.container) return [0, -1];
  const view = V.container.clientHeight;
  const y = V.container.scrollTop - V.padTop;
  const first = indexAtY(y - view * BUFFER);
  const last = indexAtY(y + view * (1 + BUFFER));
  const f = pdfLayout() === 'spread' ? first - (first % 2) : first;
  return [Math.max(0, f), Math.min(n - 1, Math.max(first, last) + (pdfLayout() === 'spread' ? 1 : 0))];
}

/* ---------- DOM windowing ---------- */
function makeWrap(i) {
  const wrap = document.createElement('div');
  wrap.className = 'pdf-page';
  wrap.dataset.page = String(i + 1);
  wrap.dataset.rscale = '';
  return wrap;
}

/** Place a mounted page at its computed slot. */
function placeWrap(i, wrap) {
  const w = pageWpx(i), h = pageHpx(i);
  wrap.style.left = pageLeft(i, w) + 'px';
  wrap.style.top = V.tops[i] + 'px';
  wrap.style.width = w + 'px';
  wrap.style.height = h + 'px';
  // GPU-stretch the raster we already have to the new size (instant, never
  // blank); renderVisible then re-rasterizes it crisply at the exact scale.
  const content = wrap.firstChild;
  const rs = parseFloat(wrap.dataset.rscale || '0');
  if (content && rs) {
    const s = getScale();
    content.style.transformOrigin = '0 0';
    content.style.transform = rs === s ? '' : `scale(${s / rs})`;
  }
}

/** Mount the pages in the window, drop the ones that left it, and reposition
 *  what stays. O(visible), never O(document). */
export function syncWindow() {
  if (!V.sizer || !pageCount()) return [0, -1];
  const [lo, hi] = visibleRange();
  for (const [i, el] of mounted) {
    if (i < lo - KEEP || i > hi + KEEP) {
      // Nobody is going to look at the raster it was still painting.
      const task = activeTasks.get(i);
      if (task) task.cancel();
      stashPut(i, el);
      el.remove();
      mounted.delete(i);
    }
  }
  const s = String(getScale());
  for (let i = lo; i <= hi; i++) {
    if (mounted.has(i)) continue;
    const wrap = makeWrap(i);
    const hit = stash.get(`${i}@${s}`);
    if (hit) {
      // Painted before at this very scale: shown at once, no rasterizing.
      stashDrop(`${i}@${s}`);
      wrap.appendChild(hit.content);
      wrap.dataset.rscale = s;
    }
    mounted.set(i, wrap);
    V.sizer.appendChild(wrap);
  }
  for (const [i, el] of mounted) placeWrap(i, el);
  return [lo, hi];
}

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
    V.renderSeqeq++;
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
  const seq = ++V.loadSeqeq;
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
  V.loadSeqeq++;
  V.renderSeqeq++;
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
  V.renderSeqeq++;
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

  V.renderSeqeq++;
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

/** Fitted to the width (or the height), the page goes right to the edge:
 *  the grey frame around it stays only when zoomed by hand. */
export function syncFitClass() {
  if (!V.container) return;
  const mode = getFitMode();
  const w = mode === 'width', h = mode === 'height';
  if (V.container.classList.contains('fit-width') === w && V.container.classList.contains('fit-height') === h) return;
  V.container.classList.toggle('fit-width', w);
  V.container.classList.toggle('fit-height', h);
  readPadding();
}

export function applyFit() {
  syncFitClass();
  const mode = getFitMode();
  if (mode === 'none' || !pageCount() || !V.container) return;
  // Measure the REAL available area: client size minus the actual padding
  // (clientWidth already excludes the scrollbar).
  const availW = Math.max(100, V.container.clientWidth - V.padX - 2);
  const availH = Math.max(100, V.container.clientHeight - V.padY - 2);
  // Fit against the page under the cursor, so fitting inside a mixed-size
  // document uses the page you're actually looking at.
  const i = Math.max(0, Math.min(pageCount() - 1, currentVisiblePage() - 1));
  let s = getScale();
  // A page grown for margin notes fits like the usual page.
  let w = isGrown(i, pageWpx(i)) && s ? V.usualW / s : V.baseW[i];
  const h = V.baseH[i];
  // Two pages side by side: the pair fits, not one page.
  let room = availW;
  if (pdfLayout() === 'spread') { w *= 2; room = availW - GAP; }
  if (mode === 'width') s = room / w;
  else if (mode === 'height') s = availH / h;
  else if (mode === 'page') s = Math.min(room / w, availH / h);
  else if (mode === 'text') s = room / (w * 0.74);
  setScale(clampScale(s));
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

/** Centre the pages horizontally, from the layout model — never from
 *  scrollWidth, which a page still being re-rasterized can inflate. */
export function centerHorizontally() {
  if (!V.container) return;
  V.container.scrollLeft = Math.max(0, (V.innerW + V.padX - V.container.clientWidth) / 2);
}

/** "Ajustar al alto": the page on screen, whole and centred in the view. */
function showWholePage(i) {
  if (!V.container || i < 0 || i >= pageCount()) return;
  const free = V.container.clientHeight - pageHpx(i);
  V.container.scrollTop = Math.max(0, V.padTop + V.tops[i] - Math.max(0, free / 2));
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

/* Rendering: the pages you can see FIRST, then the scroll buffer; canvases
 * FIRST, then the text, link and annotation layers.
 *
 * Three things made a long or freshly recompiled document slow to appear:
 *  - the window starts 0.8 screens ABOVE the view and was walked top-down, so
 *    reading page 50 rasterized page 49 — which you cannot see — first;
 *  - every page built its selectable text layer and its links before the next
 *    page even started rasterizing;
 *  - a pass started on every scroll frame while the previous one was still
 *    awaiting, so the same page could be rasterized twice at once.
 *
 * Now ONE loop runs at a time. A request made while it runs folds into a
 * single follow-up pass that starts from the view as it is by then, and the
 * promise every caller gets resolves only when that is done too. */
export function renderVisible() {
  if (!V.pdfDoc || !pageCount()) return Promise.resolve();
  if (V.renderLoop) {
    V.renderAgain = true;
    // The pass in flight is working on the view as it WAS: drop what left it.
    syncWindow();
    cancelOffscreenRenders();
    return V.renderLoop;
  }
  V.renderLoop = (async () => {
    try {
      do { V.renderAgain = false; await renderPass(); } while (V.renderAgain);
    } finally {
      V.renderLoop = null;
    }
    setCurrentPage(currentVisiblePage());
    // Everything in view is painted: the rest of the document, meanwhile.
    schedulePrefetch();
  })();
  return V.renderLoop;
}

async function renderPass() {
  const seq = V.renderSeq;
  const doc = V.pdfDoc;
  const s = getScale();
  const [lo, hi] = syncWindow();
  if (hi < lo) return;
  const order = renderOrder(lo, hi);
  // LANES pages at a time, nearest the reader first: a heavy page (seconds)
  // no longer holds back the light ones queued behind it. When the view moves
  // or a new PDF arrives no lane takes another page — the pass ends and the
  // next one starts from where the reader is NOW.
  let k = 0;
  const lane = async () => {
    while (k < order.length && seq === V.renderSeq && !V.renderAgain) {
      const i = order[k++];
      const wrap = mounted.get(i);
      if (!wrap || wrap.dataset.rscale === String(s)) continue;
      await renderPage(doc, i + 1, wrap, s, seq);
    }
  };
  await Promise.all(Array.from({ length: LANES }, lane));
  // The canvases are what the reader is waiting for. What makes a page
  // selectable and clickable comes after, and only for a view that is still.
  scheduleLayers();
}

/* The text, link and annotation layers — built when the view is STILL, for
 * the pages ON SCREEN, one page per idle slice.
 *
 * They used to be built for every page of the window (0.8 screens of buffer
 * above and below included) as soon as its canvas was painted, in the middle
 * of a scroll. PDF.js's TextLayer creates a DOM node per run of text: on a
 * dense page that is thousands of nodes and a few tens of milliseconds of
 * main thread — per page, for pages nobody was looking at, while the reader
 * was trying to scroll. That, and not the rasterizing (which is in a worker),
 * was what made a 20-page document stutter.
 *
 * A page keeps its pending job on its content element (`pyxLayers`), so one
 * that scrolls away and back, or waits in the buffer, gets its layers the
 * first time the view comes to rest on it. */
const LAYER_SETTLE_MS = 120;
V.layerTimer = 0;
V.layerRun = 0;          // bumped to abandon a run in progress
V.lastScrollAt = 0;
const idle = (fn) => (typeof requestIdleCallback === 'function'
  ? requestIdleCallback(fn, { timeout: 120 })
  : setTimeout(fn, 16));

function scheduleLayers() {
  clearTimeout(V.layerTimer);
  V.layerRunun++;
  V.layerTimer = setTimeout(buildVisibleLayers, LAYER_SETTLE_MS);
}

function buildVisibleLayers() {
  if (!V.container || !V.pdfDoc || !pageCount()) return;
  // Still moving: wait for it to stop.
  const since = performance.now() - V.lastScrollAt;
  if (since < LAYER_SETTLE_MS) { V.layerTimer = setTimeout(buildVisibleLayers, LAYER_SETTLE_MS - since + 8); return; }
  const run = ++V.layerRunun;
  const y = V.container.scrollTop - V.padTop;
  const first = indexAtY(y);
  const last = indexAtY(y + V.container.clientHeight);
  let i = first;
  const step = async () => {
    if (run !== V.layerRun) return;
    for (; i <= last; i++) {
      const wrap = mounted.get(i);
      const content = wrap && wrap.firstChild;
      const layers = content && content.pyxLayers;
      if (!layers) continue;
      content.pyxLayers = null;
      try { await layers(); } catch (_) { /* that PDF was replaced */ }
      i++;
      idle(step); // one page per slice: input and painting go first
      return;
    }
  };
  idle(step);
}

/** Build a page's layers NOW (something is about to look for its text). */
export async function ensureLayers(pageN) {
  const wrap = mounted.get(pageN - 1);
  const content = wrap && wrap.firstChild;
  const layers = content && content.pyxLayers;
  if (!layers) return;
  content.pyxLayers = null;
  try { await layers(); } catch (_) { /* that PDF was replaced */ }
}

/** The window's pages, nearest the reader first: those on screen top to
 *  bottom, then outward — below before above, the direction you read in. */
function renderOrder(lo, hi) {
  const y = V.container.scrollTop - V.padTop;
  const first = Math.min(hi, Math.max(lo, indexAtY(y)));
  const last = Math.min(hi, Math.max(first, indexAtY(y + V.container.clientHeight)));
  const order = [];
  for (let i = first; i <= last; i++) order.push(i);
  for (let d = 1; first - d >= lo || last + d <= hi; d++) {
    if (last + d <= hi) order.push(last + d);
    if (first - d >= lo) order.push(first - d);
  }
  order.visible = [first, last];
  return order;
}

/** The canvas a page is rasterized into, at EXACTLY the device resolution
 *  (see renderPage), and the density it was made for. */
function pageCanvas(vp) {
  let os = dpr();
  const cap = 12288;
  if (vp.width * os > cap || vp.height * os > cap) os = Math.min(cap / vp.width, cap / vp.height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(vp.width * os);
  canvas.height = Math.round(vp.height * os);
  // Integer backing ↔ device pixels: the CSS size derives from the backing so
  // the mapping stays exactly 1:1 and the browser never resamples the raster.
  canvas.style.width = canvas.width / os + 'px';
  canvas.style.height = canvas.height / os + 'px';
  return { canvas, os };
}

/** A painted page as it goes on screen: the canvas in its content box, with
 *  the job that later makes it selectable and clickable. */
function pageContent(doc, page, vp, canvas, n) {
  // Canvas + text layer live in one content div so the zoom relayout can
  // GPU-stretch them together while the crisp re-render is in flight.
  const content = document.createElement('div');
  content.className = 'pdf-page-content';
  // The box is exactly its raster. Left to fill the page wrapper, it grew
  // with the wrapper on every zoom and the provisional GPU stretch
  // (placeWrap) then scaled it AGAIN: a page waiting in the scroll buffer was
  // 1.7× too wide, the viewer gained a horizontal scrollbar and "fit" centred
  // on that phantom width — the page slid off to one side (leaving zen mode
  // or switching from "alto" back to "ancho").
  content.style.width = canvas.style.width;
  content.style.height = canvas.style.height;
  content.appendChild(canvas);
  // What makes the page selectable and clickable is built once every canvas
  // in the window is painted (see renderPass) — and only if this raster is
  // still the one on screen by then.
  content.pyxLayers = async () => {
    if (!content.isConnected) return;
    try { await alive(doc, buildTextLayer(page, vp, content)); } catch (_) {}
    try { await alive(doc, buildLinkLayer(page, vp, content)); } catch (_) {}
    // Each page's OWN size: a landscape page in a portrait report has its
    // marks where they were drawn, not stretched to page 1's shape. The
    // marks went in with the raster (renderPage): here they only go back on
    // top of the text layer, so drawing keeps working.
    const ann = content.querySelectorAll(':scope > .pdf-annotlayer');
    if (ann.length) content.append(...ann);
    else { try { buildAnnotLayer(n, content, V.baseW[n - 1], V.baseH[n - 1]); } catch (_) {} }
  };
  return content;
}

/* Read-ahead: the rest of the document, painted while nobody is waiting.
 *
 * Only the pages in (and just around) the view are rasterized on demand, so
 * every page reached by scrolling started blank and filled in a moment later
 * — a second or more for a page with a dense plot. A native viewer shows the
 * page at once because it already has it. So, when the view has been still
 * for a moment and everything on screen is painted, the other pages are
 * rasterized one at a time, nearest first, and kept in the stash: scrolling
 * to them then costs nothing. A report of twenty pages is fully in memory a
 * few seconds after it opens or recompiles.
 *
 * It never competes with the reader: one page at a time, it stops the
 * instant the view moves or a new PDF arrives, and it only fills the stash's
 * free room — it never evicts a raster to make space for a guess. */
V.prefetchTimer = 0;
V.prefetching = false;
function schedulePrefetch() {
  clearTimeout(V.prefetchTimer);
  V.prefetchTimer = setTimeout(prefetch, 300);
}
async function prefetch() {
  // Not while drawing: it can re-lay-out the document (a page of another
  // size) or replace a page's layers in the middle of a stroke.
  if (annotTool()) return;
  if (V.prefetching || V.renderLoop || !V.pdfDoc || !V.container || !pageCount()) return;
  const seq = V.renderSeq;
  const doc = V.pdfDoc;
  const s = getScale();
  const key = String(s);
  // Rasters of another zoom are of no use any more, and would hold the room.
  for (const k of [...stash.keys()]) if (!k.endsWith(`@${key}`)) stashDrop(k, true);
  const n = pageCount();
  const [lo, hi] = visibleRange();
  const still = () => seq === V.renderSeq && !V.renderLoop && !V.renderAgain && V.pdfDoc === doc && getScale() === s && !annotTool();
  V.prefetching = true;
  try {
    for (let d = 1; d < n; d++) {
      // Below before above: the direction a document is read in.
      for (const i of [hi + d, lo - d]) {
        if (i < 0 || i >= n || mounted.has(i) || stash.has(`${i}@${key}`)) continue;
        if (!still()) return;
        const density = dpr();
        if (V.stashPx + pageWpx(i) * pageHpx(i) * density * density > STASH_PX) return; // no room: stop guessing
        let page;
        try { page = await alive(doc, doc.getPage(i + 1)); } catch (_) { return; }
        if (!still()) return;
        const vp = page.getViewport({ scale: s });
        // A page of another size than assumed (an A3 plan in an A4 report):
        // the layout learns its real size now, with the reading position
        // anchored so nothing moves on screen — exactly what renderPage does
        // when such a page is first shown. These are often the heaviest
        // pages of a report, the ones most worth having ready.
        const realW = vp.width / s, realH = vp.height / s;
        if (Math.abs(realW - V.baseW[i]) > 0.5 || Math.abs(realH - V.baseH[i]) > 0.5) {
          const anchor = topAnchor();
          V.baseW[i] = realW;
          V.baseH[i] = realH;
          recomputeGeometry();
          restoreTopAnchor(anchor);
          for (const [j, el] of mounted) placeWrap(j, el);
        }
        const { canvas, os } = pageCanvas(vp);
        const task = page.render({ canvas, viewport: vp, transform: os !== 1 ? [os, 0, 0, os, 0, 0] : null });
        try {
          await alive(doc, task.promise);
        } catch (_) {
          task.cancel();
          canvas.width = 0;
          return; // a new PDF, or a page that does not render: leave it to renderPage
        }
        if (!still()) { canvas.width = 0; return; }
        const content = pageContent(doc, page, vp, canvas, i + 1);
        const wrap = mounted.get(i);
        if (wrap) {
          // It scrolled into the window while it was being painted.
          if (wrap.dataset.rscale !== key) {
            const old = wrap.firstChild;
            wrap.replaceChildren(content);
            try { buildAnnotLayer(i + 1, content, V.baseW[i], V.baseH[i]); } catch (_) {}
            freeRaster(old);
            wrap.dataset.rscale = key;
            scheduleLayers();
          } else canvas.width = 0;
        } else {
          const px = canvas.width * canvas.height;
          stash.set(`${i}@${key}`, { content, px });
          V.stashPx += px;
        }
        // Let the page breathe between two rasters.
        await new Promise((r) => setTimeout(r, 0));
      }
    }
  } finally {
    V.prefetching = false;
  }
}

async function renderPage(doc, n, wrap, s, seq) {
  let page;
  try {
    page = await alive(doc, doc.getPage(n));
  } catch (_) {
    return; // that PDF was replaced meanwhile
  }
  if (seq !== V.renderSeq || !mounted.has(n - 1)) return; // scrolled away meanwhile
  const vp = page.getViewport({ scale: s });

  // First sight of this page's REAL size: if it isn't what we assumed from page
  // 1, correct the model and re-lay-out. Keep the reading position anchored so
  // the correction never yanks the view.
  const realW = vp.width / s, realH = vp.height / s;
  if (Math.abs(realW - V.baseW[n - 1]) > 0.5 || Math.abs(realH - V.baseH[n - 1]) > 0.5) {
    const anchor = topAnchor();
    V.baseW[n - 1] = realW;
    V.baseH[n - 1] = realH;
    recomputeGeometry();
    restoreTopAnchor(anchor);
    for (const [i, el] of mounted) placeWrap(i, el);
  }

  // Rasterize at EXACTLY the device resolution (1 canvas pixel = 1 screen
  // pixel). Supersampling forced the browser to MINIFY the canvas, and bilinear
  // minification skips texels — hairlines (0.4–0.5pt header/footer rules) landed
  // between samples and faded out. Device-exact rendering keeps every rule crisp
  // (TeXstudio behaviour); zoom sharpness is unaffected because pages
  // re-rasterize at the exact scale after every zoom.
  const { canvas, os } = pageCanvas(vp);

  // `canvas`, not a context: that is what lets PDF.js rasterize in its worker
  // (it paints the finished bitmap into this canvas).
  const task = page.render({ canvas, viewport: vp, transform: os !== 1 ? [os, 0, 0, os, 0, 0] : null });
  activeTasks.set(n - 1, task);
  try {
    await alive(doc, task.promise);
    V.renderFailures = 0;
  } catch (e) {
    task.cancel();
    canvas.width = 0; // nothing will ever show this bitmap
    // Cancelled (the page scrolled away, a newer PDF) is the normal case. A
    // render that FAILED while the renderer worker was in use, twice in a
    // row: stop using it and load the document again on the main thread.
    const cancelled = e === GONE || (e && e.name === 'RenderingCancelledException');
    if (!cancelled && V.workerRendering && seq === V.renderSeq && ++V.renderFailureses >= 2) {
      console.warn('[Pyx] el dibujo de páginas en segundo plano falló; se dibuja en el hilo principal:', e);
      V.workerRendering = false;
      V.renderFailures = 0;
      if (V.currentPath) loadPdf(V.currentPath).catch(() => {});
    }
    return;
  } finally {
    if (activeTasks.get(n - 1) === task) activeTasks.delete(n - 1);
  }
  if (seq !== V.renderSeq || !mounted.has(n - 1)) { canvas.width = 0; return; }

  const content = pageContent(doc, page, vp, canvas, n);
  // The raster this one replaces (the previous version of the page, or the
  // same page at another zoom) is released at once, not when the collector
  // gets to it.
  const old = wrap.firstChild;
  wrap.replaceChildren(content);
  // The annotations with the new raster at once: while zooming (or drawing)
  // they never blink out waiting for the text layer.
  try { buildAnnotLayer(n, content, V.baseW[n - 1], V.baseH[n - 1]); } catch (_) {}
  freeRaster(old);
  wrap.dataset.rscale = String(s);
  if (V.onFirstPaint) V.onFirstPaint();
}

/* ---------- scroll anchoring (used when geometry shifts under us) ---------- */
function topAnchor() {
  if (!V.container || !pageCount()) return null;
  const y = V.container.scrollTop - V.padTop;
  const i = indexAtY(y);
  const h = pageHpx(i) || 1;
  return { i, frac: (y - V.tops[i]) / h };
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


  


