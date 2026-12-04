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
const alive = (doc, p) => Promise.race([p, goneOf(doc).promise]);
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
let pdfWorker = null;
const sharedWorker = () => (pdfWorker ??= new pdfjsLib.PDFWorker({ name: 'pyx-pdf' }));

/* …but not at any price. One worker for everything also means one way for
 * everything to stop: a worker that died (out of memory) or is stuck on a page
 * never answers again, and every later getDocument() just queued behind it —
 * the compile said "done" and no PDF ever loaded until Pyx was restarted. A
 * load that fails or does not answer in time throws the worker away and tries
 * once more with a new one. */
function dropWorker() {
  const w = pdfWorker;
  pdfWorker = null;
  if (w) { try { w.destroy(); } catch (_) { /* already gone */ } }
}

/* Pages are rasterized in PDF.js's renderer worker (see the top of the file).
 * If that worker fails — a WebView without what it needs, a driver that gives
 * up — rendering goes back to the main thread for the rest of the session:
 * slower, but a page on screen instead of a blank one. */
let workerRendering = true;
let renderFailures = 0;

const PARSE_MS = 20000; // plus a second per megabyte

/** Parse a PDF; never waits for ever. `bytes` is handed over to the worker
 *  (not copied), so it is unusable afterwards. */
function parseOnce(bytes) {
  const size = bytes.byteLength || 0;
  const task = pdfjsLib.getDocument({
    data: bytes,
    worker: sharedWorker(),
    disableWorkerRendering: !workerRendering,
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

let container = null;      // the scrolling element
let sizer = null;          // single child; its height IS the document height
let pdfDoc = null;
let currentPath = null;
let loadedPath = null;     // path of the document currently laid out (see openDoc)

/* ---------- page geometry (the whole layout model) ----------
   baseW/baseH are per-page sizes at scale 1 (PDF points). `tops` is a prefix
   sum of the laid-out page heights at the CURRENT scale, with one extra entry
   holding the total height. Nothing here is ever measured from the DOM. */
let baseW = [];            // per page, scale-1 width
let baseH = [];            // per page, scale-1 height
let tops = [0];            // tops[i] = y of page i; tops[n] = total height
let innerW = 0;            // sizer width at the current scale
let padTop = 0, padX = 0, padY = 0;

const mounted = new Map(); // page index -> wrap element (ONLY the visible ones)

let renderSeq = 0;         // bumped to cancel in-flight page renders
let renderLoop = null;     // the running render loop (one at a time)
let renderAgain = false;   // a pass was requested while one was running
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
  if (!activeTasks.size || !container || !pageCount()) return;
  const y = container.scrollTop - padTop;
  const first = indexAtY(y);
  const last = indexAtY(y + container.clientHeight);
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
let stashPx = 0;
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
  stashPx += px;
  for (const [k, v] of stash) {
    if (stashPx <= STASH_PX) break;
    stash.delete(k);
    stashPx -= v.px;
    freeRaster(v.content);
  }
}
/** Forget an entry. `free`: its raster is not going back on screen. */
function stashDrop(key, free = false) {
  const v = stash.get(key);
  if (!v) return;
  stash.delete(key);
  stashPx -= v.px;
  if (free) freeRaster(v.content);
}
function stashClear() {
  for (const v of stash.values()) freeRaster(v.content);
  stash.clear();
  stashPx = 0;
}
let scrollRaf = 0;
let resizeObs = null;
let lastWidth = 0;
let lastHeight = 0;
let resizeTimer = null;

const GAP = 14;            // vertical space between pages — must match the CSS
const BUFFER = 0.8;        // viewport-heights rendered beyond the view
const KEEP = 2;            // extra mounted pages kept each side (scroll slack)

function dpr() { return Math.max(1, window.devicePixelRatio || 1); }
// Pages always re-rasterize at the EXACT current scale × density, so the page is
// effectively vector-sharp at every zoom. Manual zoom is capped at 400%.
function clampScale(s) { return Math.max(0.1, Math.min(4, +s.toFixed(3))); }

const pageCount = () => baseW.length;
const pageWpx = (i) => Math.floor(baseW[i] * getScale());
const pageHpx = (i) => Math.floor(baseH[i] * getScale());
const totalH = () => tops[pageCount()] || 0;

function readPadding() {
  if (!container) return;
  const cs = getComputedStyle(container);
  padTop = parseFloat(cs.paddingTop) || 0;
  padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
  padY = padTop + (parseFloat(cs.paddingBottom) || 0);
}

let usualW = 0, usualH = 0;
let lefts = [];            // per page: left edge in the sizer (null = by width)
/** Continuous, one page at a time, or two side by side (Configuración → Visor). */
const pdfLayout = () => (general.pdfLayout === 'single' || general.pdfLayout === 'spread' ? general.pdfLayout : 'continuous');
/** A page of the usual height, wider than the usual page (grown to the right). */
function isGrown(i, w) {
  return usualW > 0 && w > usualW + 1 && Math.abs(pageHpx(i) - usualH) <= 1.5;
}
/** Left edge of page `i` in the sizer. */
function pageLeft(i, w) {
  if (lefts[i] != null) return lefts[i];
  return Math.round((innerW - (isGrown(i, w) ? usualW : w)) / 2);
}

/** Recompute every page's position from the page sizes and the current scale.
 *  O(n) in cheap arithmetic (no DOM touched), so it's fine on every zoom tick:
 *  7 000 pages is a few thousand additions — microseconds. */
function recomputeGeometry() {
  const n = pageCount();
  if (!n || !container || !sizer) return;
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
  usualW = Number.isFinite(bw) ? bw : 0;
  usualH = bh || 0;
  let reach = 0; // how far an aligned wide page goes past the usual one
  for (let i = 0; i < n; i++) {
    const w = pageWpx(i);
    if (isGrown(i, w)) reach = Math.max(reach, w - usualW);
    else if (w > maxW) maxW = w;
  }
  maxW = Math.max(maxW, usualW + 2 * reach);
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
  const availW = Math.max(0, container.clientWidth - padX);
  const prevW = innerW;
  innerW = Math.max(maxW, availW);

  tops = new Array(n + 1);
  lefts = new Array(n);
  let y = 0;
  if (mode === 'spread') {
    const mid = innerW / 2;
    for (let i = 0; i < n; i += 2) {
      const h = Math.max(pageHpx(i), i + 1 < n ? pageHpx(i + 1) : 0);
      tops[i] = y;
      lefts[i] = Math.round(i + 1 < n ? mid - GAP / 2 - pageWpx(i) : mid - pageWpx(i) / 2);
      if (i + 1 < n) { tops[i + 1] = y; lefts[i + 1] = Math.round(mid + GAP / 2); }
      y += h + GAP;
    }
  } else {
    // One page at a time: each page gets the whole height of the viewer, so
    // the next one is never in sight (and scrolling snaps page to page).
    // one page at a time: a whole viewer of empty space after each page,
    // so however far out the zoom goes the next one is never in sight
    const view = mode === 'single' ? container.clientHeight : 0;
    for (let i = 0; i < n; i++) {
      tops[i] = y;
      lefts[i] = null;
      y += mode === 'single' ? Math.max(pageHpx(i), view) + view : pageHpx(i) + GAP;
    }
  }
  tops[n] = Math.max(0, y - GAP); // no trailing gap
  container.classList.toggle('pdf-single', mode === 'single');

  sizer.style.width = innerW + 'px';
  sizer.style.height = tops[n] + 'px';
  // Pages are centred in the sizer. When it widens or narrows — a page
  // further on turned out to be an A3 plan, a recompile changed which pages
  // exist — every page would slide sideways by half the difference, and the
  // one being read jumped right. The view moves with them instead, so what
  // is on screen stays put. (Zoom and fit set their own position after this.)
  if (prevW > 0 && innerW !== prevW) container.scrollLeft += (innerW - prevW) / 2;
}

/** Index of the last page whose top is at or above `y` (document coords, i.e.
 *  excluding the container's top padding). Bisect — this is the hot path. */
function indexAtY(y) {
  const n = pageCount();
  if (!n) return -1;
  if (y <= 0) return 0;
  let lo = 0, hi = n - 1, ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (tops[mid] <= y) { ans = mid; lo = mid + 1; }
    else hi = mid - 1;
  }
  return ans;
}

/** [first, last] page indices to keep mounted, from the scroll position. */
function visibleRange() {
  const n = pageCount();
  if (!n || !container) return [0, -1];
  const view = container.clientHeight;
  const y = container.scrollTop - padTop;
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
  wrap.style.top = tops[i] + 'px';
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
function syncWindow() {
  if (!sizer || !pageCount()) return [0, -1];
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
    sizer.appendChild(wrap);
  }
  for (const [i, el] of mounted) placeWrap(i, el);
  return [lo, hi];
}

export function setPreviewContainer(el) {
  // The preview pane unmounts/remounts (maximize viewer, hide/show preview,
  // closing the detached window). The mounted page nodes belong to the OLD
  // container's DOM, so on a NEW element they must be dropped.
  if (container !== el) {
    mounted.clear();
    sizer = null;
  }
  container = el;
  if (resizeObs) resizeObs.disconnect();
  if (!el) {
    // The pane went away (viewer hidden): nothing to paint into. The document
    // stays loaded; what was being rasterized is dropped.
    renderSeq++;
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
  lastWidth = el.offsetWidth;
  lastHeight = el.offsetHeight;
  resizeObs = new ResizeObserver(() => {
    const w = container.offsetWidth, h = container.offsetHeight;
    const dw = Math.abs(w - lastWidth) >= 2, dh = Math.abs(h - lastHeight) >= 2;
    if (!dw && !dh) return;
    lastWidth = w;
    lastHeight = h;
    const mode = getFitMode();
    if (mode === 'none' || (!dw && mode === 'width')) { recomputeGeometry(); scheduleVisible(); return; }
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(refitKeepingPlace, 120);
  });
  resizeObs.observe(el, { box: 'border-box' });
  // The document outlives the pane: lay it out again in the new element. One
  // that was asked for while there was no pane to show it in is loaded now.
  if (pdfDoc && loadedPath === currentPath) layoutDoc(pdfDoc);
  else if (currentPath) loadPdf(currentPath).catch(() => {});
}

/* Loads overlap whenever compiles finish close together, and the older one
 * must never win. Reading the file and parsing it are both awaits: without a
 * guard, the PDF that finished parsing LAST was the one left on screen — often
 * the previous version, which looked exactly like "my change did not compile".
 * Every load takes a number; anything that resolves after a newer load started
 * is discarded. */
let loadSeq = 0;

// What the last load cost, for the compile's "Tiempos de Pyx": reading the
// file, parsing it, and until the first page was on screen.
let onFirstPaint = null;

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
let memPdf = null; // { path, bytes }
const readPdf = (path) => (memPdf && memPdf.path === path ? Promise.resolve(memPdf.bytes.slice()) : readPdfFile(path));

/** Show a PDF held in memory (a collaborator's view of the host's PDF).
 *  `name` is only what the viewer calls it. */
export function loadPdfBytes(bytes, name = 'documento.pdf') {
  memPdf = { path: `pyx-session://${name}`, bytes };
  return loadPdf(memPdf.path);
}

export async function loadPdf(path) {
  const seq = ++loadSeq;
  const t0 = performance.now();
  try {
    currentPath = path;
    // No pane to show it in (the viewer is hidden): it is loaded when one
    // appears (setPreviewContainer) — parsing it now would be for nothing.
    if (!container) return null;
    let bytes = await readPdf(path);
    const readMs = performance.now() - t0;
    if (seq !== loadSeq) return null; // a newer PDF is already on its way
    setPreviewFile(baseName(path));
    const tParse = performance.now();
    let doc;
    try {
      doc = await parseOnce(bytes);
    } catch (e) {
      if (seq !== loadSeq) return null;
      // Once more, with a worker that is known to be alive (see dropWorker).
      // The bytes went to the old one: read them again.
      console.warn('[Pyx] el lector de PDF falló; se reinicia y se reintenta:', e);
      dropWorker();
      bytes = await readPdf(path);
      if (seq !== loadSeq) return null;
      doc = await parseOnce(bytes);
    }
    const parseMs = performance.now() - tParse;
    if (seq !== loadSeq) { retire(doc); return null; }
    let paintedAt = null;
    const painted = new Promise((resolve) => {
      const done = () => { if (onFirstPaint === done) onFirstPaint = null; resolve(performance.now() - t0); };
      onFirstPaint = done;
      paintedAt = done;
    });
    await layoutDoc(doc);
    if (seq !== loadSeq) return null;
    setLoadError('');
    // Nothing to paint (an empty window): do not leave the caller waiting.
    renderVisible().then(() => paintedAt());
    return { readMs, parseMs, painted };
  } catch (e) {
    if (seq !== loadSeq) return null; // a failure nobody is waiting for any more
    // Never a silent blank pane: the viewer shows WHY the PDF didn't load.
    setLoadError(t(`No se pudo cargar el PDF: ${String((e && e.message) || e)}`, `Could not load the PDF: ${String((e && e.message) || e)}`));
    throw e;
  }
}
export function getPdfPath() { return currentPath; }

/** Page `n` of a PDF given as bytes (not the one on screen) as a data URL:
 *  a graph's faithful preview (graph/GraphView.jsx). */
export async function renderPdfBytes(bytes, n = 1, scale = 2) {
  const task = pdfjsLib.getDocument({ data: bytes, worker: sharedWorker() });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(n);
    const vp = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    return canvas.toDataURL('image/png');
  } finally { doc.destroy(); }
}

/** Page `n` of the PDF on screen as a PNG (base64, no prefix), at `scale`
 *  (1 = 72 dpi): what an AI assistant looks at to check the result. */
export async function renderPageImage(n, scale = 2) {
  const doc = pdfDoc;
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
  loadSeq++;
  renderSeq++;
  cancelRenders();
  cancelTextIndex();
  if (pdfDoc) { retire(pdfDoc); stashClear(); }
  pdfDoc = null;
  currentPath = null;
  loadedPath = null;
  baseW = []; baseH = []; tops = [0]; lefts = [];
  if (sizer) { sizer.replaceChildren(); sizer.style.height = '0px'; }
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
  if (!container) return;
  const seq = loadSeq;
  cancelTextIndex();          // new document → drop the search index
  // Stop painting the old version: every page rasterized from here on would
  // be thrown away.
  renderSeq++;
  cancelRenders();
  // Replace and release whatever is CURRENT now.
  const prev = pdfDoc;
  pdfDoc = doc;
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
    if (seq !== loadSeq || doc !== pdfDoc) return; // a newer load owns the viewer now
    throw e;
  }
  if (seq !== loadSeq || doc !== pdfDoc) return; // a newer load owns the viewer now
  const vp = p1.getViewport({ scale: 1 });
  // A recompile of the same document keeps the sizes already learnt for its
  // pages (an A3 plan stays an A3 plan): starting again from page 1's size
  // made the layout shrink and then grow back as each page was re-measured,
  // which moved the whole PDF on screen after every compile.
  const recompile = currentPath === loadedPath && baseW.length;
  const oldW = baseW, oldH = baseH;
  baseW = Array.from({ length: n }, (_, i) => (recompile && i < oldW.length && i > 0 ? oldW[i] : vp.width));
  baseH = Array.from({ length: n }, (_, i) => (recompile && i < oldH.length && i > 0 ? oldH[i] : vp.height));
  setAnnotDoc(currentPath); // load this PDF's saved annotations

  // A RECOMPILE of the document you're reading must not jump the view — but
  // OPENING a different document must start at page one. Keying off the path
  // (not the page count) gets both right. Read NOW, not before the parse: the
  // reader may have scrolled while the new version was loading, and putting
  // them back where they had been was a jump of its own.
  const sameDoc = currentPath === loadedPath && sizer && sizer.parentElement === container;
  const keepTop = sameDoc ? container.scrollTop : 0;
  // Horizontally, where the view is relative to the CENTRE of the pages: the
  // pages' width may change with the new version, and a raw scrollLeft would
  // then point somewhere else.
  const keepFromCentre = sameDoc ? container.scrollLeft + container.clientWidth / 2 - innerW / 2 : null;

  renderSeq++;
  cancelRenders();
  if (!sizer || sizer.parentElement !== container) {
    sizer = document.createElement('div');
    sizer.className = 'pdf-sizer';
    container.replaceChildren(sizer);
    mounted.clear();
  } else if (!sameDoc) {
    // A DIFFERENT document: its predecessor's pages must not linger on screen.
    sizer.replaceChildren();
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
  tops = new Array(n + 1).fill(0);
  recomputeGeometry();
  applyFit();
  recomputeGeometry();
  // Second fit pass: laying the pages out may have shown a scrollbar, which
  // changes the available size — re-fit so the page lands exactly.
  if (getFitMode() !== 'none') { applyFit(); recomputeGeometry(); }

  // Set the scroll position LAST, once the geometry is final: a new document
  // opens at the top, a recompile stays where you were reading.
  container.scrollTop = keepTop;
  if (keepFromCentre == null) centerHorizontally();
  else container.scrollLeft = Math.max(0, innerW / 2 + keepFromCentre - container.clientWidth / 2);
  loadedPath = currentPath;
  setCurrentPage(currentVisiblePage());
  renderVisible();
}

function applyFit() {
  const mode = getFitMode();
  if (mode === 'none' || !pageCount() || !container) return;
  // Measure the REAL available area: client size minus the actual padding
  // (clientWidth already excludes the scrollbar).
  const availW = Math.max(100, container.clientWidth - padX - 2);
  const availH = Math.max(100, container.clientHeight - padY - 2);
  // Fit against the page under the cursor, so fitting inside a mixed-size
  // document uses the page you're actually looking at.
  const i = Math.max(0, Math.min(pageCount() - 1, currentVisiblePage() - 1));
  let s = getScale();
  // A page grown for margin notes fits like the usual page.
  let w = isGrown(i, pageWpx(i)) && s ? usualW / s : baseW[i];
  const h = baseH[i];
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
function centerHorizontally() {
  if (!container) return;
  container.scrollLeft = Math.max(0, (innerW + padX - container.clientWidth) / 2);
}

/** "Ajustar al alto": the page on screen, whole and centred in the view. */
function showWholePage(i) {
  if (!container || i < 0 || i >= pageCount()) return;
  const free = container.clientHeight - pageHpx(i);
  container.scrollTop = Math.max(0, padTop + tops[i] - Math.max(0, free / 2));
}

/** The pane changed size: fit again and stay on the same spot of the same
 *  page (a new scale moves every page; the old scrollTop pointed elsewhere). */
function refitKeepingPlace() {
  if (!container || !pageCount()) return;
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
function renderVisible() {
  if (!pdfDoc || !pageCount()) return Promise.resolve();
  if (renderLoop) {
    renderAgain = true;
    // The pass in flight is working on the view as it WAS: drop what left it.
    syncWindow();
    cancelOffscreenRenders();
    return renderLoop;
  }
  renderLoop = (async () => {
    try {
      do { renderAgain = false; await renderPass(); } while (renderAgain);
    } finally {
      renderLoop = null;
    }
    setCurrentPage(currentVisiblePage());
    // Everything in view is painted: the rest of the document, meanwhile.
    schedulePrefetch();
  })();
  return renderLoop;
}

async function renderPass() {
  const seq = renderSeq;
  const doc = pdfDoc;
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
    while (k < order.length && seq === renderSeq && !renderAgain) {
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
let layerTimer = 0;
let layerRun = 0;          // bumped to abandon a run in progress
let lastScrollAt = 0;
const idle = (fn) => (typeof requestIdleCallback === 'function'
  ? requestIdleCallback(fn, { timeout: 120 })
  : setTimeout(fn, 16));

function scheduleLayers() {
  clearTimeout(layerTimer);
  layerRun++;
  layerTimer = setTimeout(buildVisibleLayers, LAYER_SETTLE_MS);
}

function buildVisibleLayers() {
  if (!container || !pdfDoc || !pageCount()) return;
  // Still moving: wait for it to stop.
  const since = performance.now() - lastScrollAt;
  if (since < LAYER_SETTLE_MS) { layerTimer = setTimeout(buildVisibleLayers, LAYER_SETTLE_MS - since + 8); return; }
  const run = ++layerRun;
  const y = container.scrollTop - padTop;
  const first = indexAtY(y);
  const last = indexAtY(y + container.clientHeight);
  let i = first;
  const step = async () => {
    if (run !== layerRun) return;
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
async function ensureLayers(pageN) {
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
  const y = container.scrollTop - padTop;
  const first = Math.min(hi, Math.max(lo, indexAtY(y)));
  const last = Math.min(hi, Math.max(first, indexAtY(y + container.clientHeight)));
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
    else { try { buildAnnotLayer(n, content, baseW[n - 1], baseH[n - 1]); } catch (_) {} }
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
let prefetchTimer = 0;
let prefetching = false;
function schedulePrefetch() {
  clearTimeout(prefetchTimer);
  prefetchTimer = setTimeout(prefetch, 300);
}
async function prefetch() {
  // Not while drawing: it can re-lay-out the document (a page of another
  // size) or replace a page's layers in the middle of a stroke.
  if (annotTool()) return;
  if (prefetching || renderLoop || !pdfDoc || !container || !pageCount()) return;
  const seq = renderSeq;
  const doc = pdfDoc;
  const s = getScale();
  const key = String(s);
  // Rasters of another zoom are of no use any more, and would hold the room.
  for (const k of [...stash.keys()]) if (!k.endsWith(`@${key}`)) stashDrop(k, true);
  const n = pageCount();
  const [lo, hi] = visibleRange();
  const still = () => seq === renderSeq && !renderLoop && !renderAgain && pdfDoc === doc && getScale() === s && !annotTool();
  prefetching = true;
  try {
    for (let d = 1; d < n; d++) {
      // Below before above: the direction a document is read in.
      for (const i of [hi + d, lo - d]) {
        if (i < 0 || i >= n || mounted.has(i) || stash.has(`${i}@${key}`)) continue;
        if (!still()) return;
        const density = dpr();
        if (stashPx + pageWpx(i) * pageHpx(i) * density * density > STASH_PX) return; // no room: stop guessing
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
        if (Math.abs(realW - baseW[i]) > 0.5 || Math.abs(realH - baseH[i]) > 0.5) {
          const anchor = topAnchor();
          baseW[i] = realW;
          baseH[i] = realH;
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
            try { buildAnnotLayer(i + 1, content, baseW[i], baseH[i]); } catch (_) {}
            freeRaster(old);
            wrap.dataset.rscale = key;
            scheduleLayers();
          } else canvas.width = 0;
        } else {
          const px = canvas.width * canvas.height;
          stash.set(`${i}@${key}`, { content, px });
          stashPx += px;
        }
        // Let the page breathe between two rasters.
        await new Promise((r) => setTimeout(r, 0));
      }
    }
  } finally {
    prefetching = false;
  }
}

async function renderPage(doc, n, wrap, s, seq) {
  let page;
  try {
    page = await alive(doc, doc.getPage(n));
  } catch (_) {
    return; // that PDF was replaced meanwhile
  }
  if (seq !== renderSeq || !mounted.has(n - 1)) return; // scrolled away meanwhile
  const vp = page.getViewport({ scale: s });

  // First sight of this page's REAL size: if it isn't what we assumed from page
  // 1, correct the model and re-lay-out. Keep the reading position anchored so
  // the correction never yanks the view.
  const realW = vp.width / s, realH = vp.height / s;
  if (Math.abs(realW - baseW[n - 1]) > 0.5 || Math.abs(realH - baseH[n - 1]) > 0.5) {
    const anchor = topAnchor();
    baseW[n - 1] = realW;
    baseH[n - 1] = realH;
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
    renderFailures = 0;
  } catch (e) {
    task.cancel();
    canvas.width = 0; // nothing will ever show this bitmap
    // Cancelled (the page scrolled away, a newer PDF) is the normal case. A
    // render that FAILED while the renderer worker was in use, twice in a
    // row: stop using it and load the document again on the main thread.
    const cancelled = e === GONE || (e && e.name === 'RenderingCancelledException');
    if (!cancelled && workerRendering && seq === renderSeq && ++renderFailures >= 2) {
      console.warn('[Pyx] el dibujo de páginas en segundo plano falló; se dibuja en el hilo principal:', e);
      workerRendering = false;
      renderFailures = 0;
      if (currentPath) loadPdf(currentPath).catch(() => {});
    }
    return;
  } finally {
    if (activeTasks.get(n - 1) === task) activeTasks.delete(n - 1);
  }
  if (seq !== renderSeq || !mounted.has(n - 1)) { canvas.width = 0; return; }

  const content = pageContent(doc, page, vp, canvas, n);
  // The raster this one replaces (the previous version of the page, or the
  // same page at another zoom) is released at once, not when the collector
  // gets to it.
  const old = wrap.firstChild;
  wrap.replaceChildren(content);
  // The annotations with the new raster at once: while zooming (or drawing)
  // they never blink out waiting for the text layer.
  try { buildAnnotLayer(n, content, baseW[n - 1], baseH[n - 1]); } catch (_) {}
  freeRaster(old);
  wrap.dataset.rscale = String(s);
  if (onFirstPaint) onFirstPaint();
}

/* ---------- scroll anchoring (used when geometry shifts under us) ---------- */
function topAnchor() {
  if (!container || !pageCount()) return null;
  const y = container.scrollTop - padTop;
  const i = indexAtY(y);
  const h = pageHpx(i) || 1;
  return { i, frac: (y - tops[i]) / h };
}
function restoreTopAnchor(a) {
  if (!a || !container || a.i >= pageCount()) return;
  container.scrollTop = padTop + tops[a.i] + a.frac * pageHpx(a.i);
}

/* ---------- clickable PDF links (TOC, \ref, \url — like TeXstudio) ---------- */
async function buildLinkLayer(page, vp, content) {
  const annots = await page.getAnnotations();
  const links = annots.filter((a) => a.subtype === 'Link' && (a.url || a.dest));
  if (!links.length) return;
  const layer = document.createElement('div');
  layer.className = 'pdf-linklayer';
  for (const a of links) {
    // Two convertToViewportPoint calls (stable across PDF.js versions) instead
    // of the deprecated convertToViewportRectangle.
    const p1 = vp.convertToViewportPoint(a.rect[0], a.rect[1]);
    const p2 = vp.convertToViewportPoint(a.rect[2], a.rect[3]);
    const x1 = Math.min(p1[0], p2[0]), y1 = Math.min(p1[1], p2[1]);
    const x2 = Math.max(p1[0], p2[0]), y2 = Math.max(p1[1], p2[1]);
    const el = document.createElement('a');
    el.className = 'pdf-link';
    el.style.left = x1 + 'px';
    el.style.top = y1 + 'px';
    el.style.width = (x2 - x1) + 'px';
    el.style.height = (y2 - y1) + 'px';
    if (a.url) el.title = a.url;
    el.addEventListener('click', (e) => {
      if (e.ctrlKey) return; // Ctrl+click = SyncTeX jump to source, not the link
      e.preventDefault();
      e.stopPropagation();
      // Only web and mail links leave the app. A PDF can come from anyone
      // (a plan brought in with \includepdf, a document opened to read), and
      // a link in it is handed to the system's shell: nothing but http(s)
      // and mailto is opened — never a file path or another scheme.
      if (a.url) { if (/^(https?:\/\/|mailto:)/i.test(String(a.url).trim())) openExternal(String(a.url).trim()); }
      else goToDest(a.dest);
    });
    layer.appendChild(el);
  }
  content.appendChild(layer);
}

// Navigate to an internal destination (page + vertical position).
async function goToDest(dest) {
  const doc = pdfDoc;
  if (!doc) return;
  try {
    const d = typeof dest === 'string' ? await alive(doc, doc.getDestination(dest)) : dest;
    if (!d || d[0] == null) return;
    // d[0] is usually a page Ref ({num, gen}); some producers (xdvipdfmx, the
    // xelatex backend) emit a plain 0-based page NUMBER instead. The official
    // PDF.js viewer handles both — so do we, or TOC clicks die silently.
    const idx = typeof d[0] === 'number' ? d[0] : await alive(doc, doc.getPageIndex(d[0]));
    if (idx < 0 || idx >= pageCount()) return;
    let top = tops[idx];
    const kind = d[1] && d[1].name;
    // y is in PDF units measured from the BOTTOM of the page.
    const yPdf = kind === 'XYZ' ? d[3] : (kind === 'FitH' || kind === 'FitBH') ? d[2] : null;
    if (yPdf != null) {
      // Use the DESTINATION page's own height (documents can mix A4/A3,
      // portrait/landscape) — another page's height lands wrong.
      const pageH = baseH[idx];
      if (pageH) top += Math.max(0, 1 - yPdf / pageH) * pageHpx(idx) - 8;
    }
    container.scrollTop = Math.max(0, padTop + top);
    setCurrentPage(idx + 1);
    scheduleVisible();
  } catch (_) { /* malformed destination */ }
}

/* ---------- SyncTeX forward search: scroll to a source line's PDF spot ------ */

/* ---- exact-word flash in the PDF ----
   Both search directions mark the EXACT word, not the line: a Ctrl+click in
   the editor highlights the clicked word here, and a Ctrl+click on the PDF
   highlights it here too (while the editor selects it on its side).

   The highlight is an OVERLAY rectangle measured with a DOM Range over the
   text-layer node: `Range.getBoundingClientRect()` reports the word's real
   rendered box, including the span's scaleX correction — the same geometry
   native text selection paints. Wrapping the word in a nested <span> instead
   does NOT work: the text layer is laid out in a fallback font and then
   scaled, so an inline mark's own metrics land visibly off the glyphs. */

/** Highlight `word` on page `pageN` near vertical offset `yPx` (page-local
 *  CSS px), for a moment. The text layer builds asynchronously after the
 *  canvas, so this retries briefly. Returns true when the word was found. */
async function flashWordOnPage(pageN, yPx, word) {
  if (!word) return false;
  for (let tries = 0; tries < 12; tries++) {
    await ensureLayers(pageN); // not waiting for the view to come to rest
    const wrap = mounted.get(pageN - 1);
    const layer = wrap && wrap.querySelector('.pdf-textlayer');
    if (layer && layer.childElementCount) {
      // The span vertically closest to the SyncTeX position that has the word.
      // Measured, not read from the style: PDF.js writes positions as
      // percentages of the page.
      const top0 = wrap.getBoundingClientRect().top;
      let best = null, bestD = Infinity;
      for (const s of layer.children) {
        if (s.tagName !== 'SPAN') continue;
        if (s.textContent.toLowerCase().indexOf(word.toLowerCase()) < 0) continue;
        if (!s.firstChild || s.firstChild.nodeType !== 3) continue;
        const d = Math.abs(s.getBoundingClientRect().top - top0 - yPx);
        if (d < bestD) { bestD = d; best = s; }
      }
      if (!best) return false;
      try {
        const node = best.firstChild;
        const i = best.textContent.toLowerCase().indexOf(word.toLowerCase());
        const range = document.createRange();
        range.setStart(node, i);
        range.setEnd(node, i + word.length);
        const r = range.getBoundingClientRect();
        if (!r.width) return false;
        const w = wrap.getBoundingClientRect();
        container.querySelectorAll('.pdf-word-flash').forEach((m) => m.remove());
        const mark = document.createElement('div');
        mark.className = 'pdf-word-flash';
        mark.style.left = r.left - w.left - 2 + 'px';
        mark.style.top = r.top - w.top - 1 + 'px';
        mark.style.width = r.width + 4 + 'px';
        mark.style.height = r.height + 2 + 'px';
        wrap.appendChild(mark);
        setTimeout(() => mark.remove(), 2000);
        return true;
      } catch (_) { return false; }
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  return false;
}

// `page` is 1-based; x/y are PDF points from the page's TOP-LEFT corner (the
// synctex CLI convention). Scrolls there and marks the EXACT `word` when given
// (TeXstudio-style word precision); the line marker is the fallback.
export async function showPdfLocation(page, x, y, word) {
  if (!pdfDoc || page < 1 || page > pageCount()) return;
  const idx = page - 1;
  const pageH = baseH[idx] || 1;
  const frac = Math.max(0, Math.min(1, y / pageH));
  const yPx = frac * pageHpx(idx);
  container.scrollTop = Math.max(0, padTop + tops[idx] + yPx - container.clientHeight * 0.4);
  setCurrentPage(page);
  // Mount + render the target page NOW, then mark the word (or flash the line).
  await renderVisible();
  if (await flashWordOnPage(page, yPx, word)) return;
  const wrap = mounted.get(idx);
  if (!wrap) return;
  const flash = document.createElement('div');
  flash.className = 'pdf-fwd-flash';
  flash.style.top = Math.max(0, yPx - 9) + 'px';
  wrap.appendChild(flash);
  setTimeout(() => flash.remove(), 1400);
}

/** Bring a PDF spot into view only if it is not already on screen — no
 *  flash, no jump when you can already see it. What "the PDF follows what
 *  you write" uses after a background compile (TeXpresso-style live view). */
export function revealPdfLocation(page, y) {
  if (!pdfDoc || !container || page < 1 || page > pageCount()) return false;
  const idx = page - 1;
  const pageH = baseH[idx] || 1;
  const yDoc = padTop + tops[idx] + Math.max(0, Math.min(1, y / pageH)) * pageHpx(idx);
  const top = container.scrollTop, bottom = top + container.clientHeight;
  const margin = Math.min(80, container.clientHeight * 0.15);
  if (yDoc >= top + margin && yDoc <= bottom - margin) return false;
  container.scrollTop = Math.max(0, yDoc - container.clientHeight * 0.4);
  setCurrentPage(page);
  scheduleVisible();
  return true;
}

/* ---------- SyncTeX inverse search: Ctrl+click → exact source word ---------- */
// The word under a point in the text layer (so the jump can land on the EXACT
// clicked word, not just the line — SyncTeX's column is unreliable).
function wordAtPoint(clientX, clientY) {
  try {
    let node = null, offset = 0;
    if (document.caretRangeFromPoint) {
      const r = document.caretRangeFromPoint(clientX, clientY);
      if (r) { node = r.startContainer; offset = r.startOffset; }
    } else if (document.caretPositionFromPoint) {
      const p = document.caretPositionFromPoint(clientX, clientY);
      if (p) { node = p.offsetNode; offset = p.offset; }
    }
    if (!node || node.nodeType !== 3) return '';
    const text = node.textContent || '';
    const isW = (c) => c && /[\p{L}\p{N}]/u.test(c);
    let i = Math.min(offset, text.length - 1);
    if (i < 0) return '';
    if (!isW(text[i]) && i > 0 && isW(text[i - 1])) i--;
    if (!isW(text[i])) return '';
    let a = i, b = i + 1;
    while (a > 0 && isW(text[a - 1])) a--;
    while (b < text.length && isW(text[b])) b++;
    return text.slice(a, b);
  } catch (_) { return ''; }
}

async function synctexJump(pageNo, xPt, yPt, word) {
  if (!currentPath) return;
  // A collaborator's PDF is the host's: the host looks the spot up.
  if (memPdf && memPdf.path === currentPath && collabHooks.synctexEdit) {
    try { await collabHooks.synctexEdit(pageNo, xPt, yPt, word); } catch (_) { /* no record there */ }
    return;
  }
  try {
    const hit = await synctexResolve(currentPath, pageNo, xPt, yPt);
    const { column, wasBuild } = hit;
    let { path: p, line } = hit;
    // The detached viewer window has no editor (and no compile state): ask the
    // MAIN window to open the source at this spot — it translates build lines.
    if (typeof window !== 'undefined' && window.__PYX_VIEWER__) {
      emitToWindow('main', 'synctex:open', { path: p, line, column, word, buildLine: wasBuild });
      return;
    }
    // The viewer maximized (or zen mode): the editor comes back, to show
    // the spot that was Ctrl+clicked.
    const { state: appState } = await import('../core/state.js');
    if (appState.viewerMaximized) appState.viewerMaximized = false;
    if (appState.zenMode && !appState.previewVisible) appState.previewVisible = true;
    const cmds = await import('../editor/commands.js');
    if (wasBuild) line = cmds.buildLineToSource(p, line);
    const docStore = await import('../solid/stores/docStore.js');
    await docStore.openPath(p);
    cmds.gotoLineCol(line, column, word);
  } catch (_) { /* synctex not available or no record at that point */ }
}

/** PDF spot → { path, line, column, wasBuild } of the SOURCE file (the build
 *  copy mapped back to the real file; `line` is still a build line when
 *  wasBuild). Also what the host answers a collaborator's Ctrl+click with. */
export async function synctexResolve(pdfPath, pageNo, xPt, yPt) {
  const hit = await synctexEdit(pdfPath, pageNo, xPt, yPt);
  // Keep the separators synctex reported. Rewriting them to backslashes made
  // inverse search a Windows-only feature: on macOS and Linux the resulting
  // path never existed, so Ctrl+click in the PDF silently did nothing.
  let p = String(hit.input || '');
  // The engine compiles the .build.tex copies, which live in the project's
  // WORKING DIRECTORY, outside the project. Map the reported path back to the
  // real source file. The build is CLEAN LaTeX (cells removed), so its line
  // numbers shift below every cell: the caller translates through the
  // compiler's map.
  const wasBuild = /\.build\.tex$/i.test(p);
  if (wasBuild) {
    // The compiler's own record of which source each build copy came from
    // (by its full relative path: two chapters called "intro" in different
    // folders cannot be confused). Guessing from the name is the fallback.
    const exact = sourceOfBuild(p);
    if (exact) {
      p = exact;
    } else {
      const back = buildPathToSource(p);
      const stem = back ? `${back.dir}/${back.stem}` : p.replace(/\.build\.tex$/i, '');
      for (const cand of [stem + '.pltx', stem + '.tex']) {
        if (await pathExists(cand)) { p = cand; break; }
      }
    }
  }
  return { path: p, line: hit.line || 1, column: typeof hit.column === 'number' ? hit.column : -1, wasBuild };
}

/* The selectable text over each page: PDF.js's own TextLayer.
 *
 * It replaced a hand-built layer that positioned one span per text run and
 * then read every span's width back from the DOM to stretch it — a forced
 * layout per page — and that dropped the line breaks: copying a paragraph
 * from the PDF pasted its lines glued together. PDF.js measures with a
 * canvas (no reflow), places each run with the font's real ascent, handles
 * rotated text, and puts a <br> at every end of line. */
async function buildTextLayer(page, vp, content) {
  const layer = document.createElement('div');
  layer.className = 'pdf-textlayer';
  // PDF.js sizes the layer and its runs as multiples of this variable (the
  // rules that use it are in layout.css, .pdf-textlayer).
  layer.style.setProperty('--total-scale-factor', String(vp.scale));
  content.appendChild(layer);
  await new pdfjsLib.TextLayer({
    textContentSource: page.streamTextContent(),
    container: layer,
    viewport: vp,
  }).render();
}

/* ---------- controls ---------- */
export function setZoom(s) {
  setFitMode('none');
  setScale(clampScale(s));
  recomputeGeometry();
  renderVisible();
}
export function zoomBy(factor) {
  if (container) {
    const r = container.getBoundingClientRect();
    zoomAtPoint(factor, r.left + r.width / 2, r.top + r.height / 2);
  } else {
    setZoom(getScale() * factor);
  }
}
export function setFit(mode) {
  if (!container) { setFitMode(mode); return; }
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
export function rerender() { recomputeGeometry(); renderVisible(); }

/* ---------- bookmarks (the PDF's outline) ---------- */
/** The PDF's bookmarks as a tree: [{title, dest, items}] ([] if it has none —
 *  a LaTeX PDF has them when the document loads hyperref). */
/* Where a destination lands: { idx, y } — the 0-based page and the distance
 * from its top in PDF points (null: the top of the page). null when it cannot
 * be resolved in THIS document. Named destinations (hyperref's
 * "section.2.1"), page references and plain page numbers (xdvipdfmx, the
 * xelatex backend) are all handled. */
async function resolveDest(doc, dest) {
  let d = dest;
  if (typeof d === 'string') d = await alive(doc, doc.getDestination(d));
  if (!Array.isArray(d) || d[0] == null) return null;
  let idx;
  if (typeof d[0] === 'number') idx = d[0];
  else idx = await alive(doc, doc.getPageIndex(d[0]));
  if (!(idx >= 0 && idx < doc.numPages)) return null;
  const name = d[1] && d[1].name;
  // XYZ / FitH / FitBH / FitR give the top in PDF units, from the BOTTOM.
  const top = name === 'XYZ' ? d[3] : (name === 'FitH' || name === 'FitBH') ? d[2] : name === 'FitR' ? d[5] : null;
  return { idx, top: typeof top === 'number' ? top : null };
}

/** The PDF's own outline (hyperref's bookmarks), as a tree of
 *  { title, page, dest, at, items }: `at` is the resolved destination, so a
 *  click is arithmetic and cannot fail; `page` is 1-based (0: unresolved).
 *  Empty when the PDF has none.
 *
 *  Resolved against the document that is loaded NOW. The panel used to keep
 *  the outline of the first version it saw: after a recompile its
 *  destinations still pointed at objects of the PDF that had been replaced,
 *  and a click went to another page — or nowhere, silently. */
export async function pdfOutline() {
  const doc = pdfDoc;
  if (!doc) return [];
  let raw;
  try { raw = await alive(doc, doc.getOutline()); } catch (_) { return []; }
  const conv = async (items) => Promise.all((items || []).map(async (it) => {
    let at = null;
    try { at = it.dest ? await resolveDest(doc, it.dest) : null; } catch (_) { at = null; }
    return {
      title: String(it.title || '').trim(), dest: it.dest, at,
      page: at ? at.idx + 1 : 0, items: await conv(it.items),
    };
  }));
  try { return await conv(raw); } catch (_) { return []; }
}

/** Scroll to a bookmark: its destination a little below the top of the
 *  viewer. Takes an outline item (resolved) or a raw destination. */
export async function goToOutline(item) {
  const doc = pdfDoc;
  if (!doc || !container) return false;
  // `at` is plain numbers (page index, height), so one resolved a moment
  // before a recompile is still a page of the document; only an item that
  // never resolved is tried again, against the PDF on screen.
  let at = item && item.at;
  if (!at) {
    try { at = await resolveDest(doc, item && item.dest !== undefined ? item.dest : item); } catch (_) { at = null; }
  }
  if (!at || at.idx >= pageCount()) return false;
  const idx = at.idx;
  const pageH = baseH[idx] || 1;
  const y = at.top == null ? 0 : Math.max(0, Math.min(pageH, pageH - at.top));
  const yDoc = padTop + tops[idx] + (y / pageH) * pageHpx(idx);
  container.scrollTop = Math.max(0, yDoc - 24);
  setCurrentPage(idx + 1);
  scheduleVisible();
  return true;
}
export function hasPdf() { return !!pdfDoc; }

// Anchor = which page is under the cursor + the fractional position inside it.
// Scale-independent, so zoom lands exactly under the mouse. Pure arithmetic:
// the old version scanned every page's offsetTop to find the one under the
// pointer, which on a big document forced a full layout on every wheel notch.
function buildAnchor(clientX, clientY) {
  if (!container || !pageCount()) return null;
  const rect = container.getBoundingClientRect();
  const offX = clientX - rect.left, offY = clientY - rect.top;
  const contentY = container.scrollTop + offY - padTop;
  const contentX = container.scrollLeft + offX;
  const i = indexAtY(contentY);
  if (i < 0) return null;
  const w = pageWpx(i), h = pageHpx(i);
  const left = pageLeft(i, w);
  return {
    i,
    fx: w ? (contentX - left) / w : 0,
    fy: h ? (contentY - tops[i]) / h : 0,
    offX,
    offY,
  };
}
function applyAnchor(a) {
  if (!a || a.i >= pageCount()) return;
  const w = pageWpx(a.i), h = pageHpx(a.i);
  const left = pageLeft(a.i, w);
  container.scrollLeft = left + a.fx * w - a.offX;
  container.scrollTop = padTop + tops[a.i] + a.fy * h - a.offY;
}

// Zoom keeping the point under the cursor fixed. The relayout + scroll fix are
// synchronous (the stretched raster shows instantly); the crisp re-render runs
// once the wheel settles, so rapid zooming never queues wasted renders.
let settleTimer = null;
function zoomAtPoint(factor, clientX, clientY) {
  if (!container) return;
  const old = getScale();
  const next = clampScale(old * factor);
  if (next === old) return;
  const anchor = buildAnchor(clientX, clientY);
  setFitMode('none');
  setScale(next);
  recomputeGeometry();
  syncWindow();
  if (anchor) applyAnchor(anchor);
  clearTimeout(settleTimer);
  // Re-rasterize quickly so the brief GPU-stretched (soft) frame is barely seen
  // and the page is sharp again almost immediately.
  settleTimer = setTimeout(() => renderVisible(), 70);
}

export function goToPage(n, fromBelow = false) {
  const i = Math.max(0, Math.min(pageCount() - 1, n - 1));
  if (!container || i < 0) return;
  if (pdfLayout() === 'single') {
    // the page alone in the viewer: centred when it fits, else its top (or
    // its bottom, coming back from the next page)
    const h = pageHpx(i), view = container.clientHeight;
    const top = padTop + tops[i];
    container.scrollTop = Math.max(0, h <= view ? top - (view - h) / 2 : fromBelow ? top + h - view + 8 : top - 8);
    setCurrentPage(i + 1);
    scheduleVisible();
    return;
  }
  container.scrollTop = Math.max(0, padTop + tops[i] - 8);
  setCurrentPage(i + 1);
  scheduleVisible();
}
export function goFirst() { goToPage(1); }
export function goLast() { if (pdfDoc) goToPage(pageCount()); }
const step = () => (pdfLayout() === 'spread' ? 2 : 1);
export function goPrev() { goToPage(Math.max(1, currentVisiblePage() - step())); }
export function goNext() { goToPage(Math.min(pageCount() || 1, currentVisiblePage() + step())); }

/** The page occupying the middle of the viewport. Bisect, not a scan. */
/* ---------- shared sessions: where a mouse is on the PDF ----------
   In PDF points of a page, so it lands on the same spot of the same page in
   every window, whatever its zoom, size or scroll. */

/** Client point → { pg, x, y } (PDF points, top-left origin), or null. */
export function pdfPointFromClient(cx, cy) {
  for (const [i, wrap] of mounted) {
    const r = wrap.getBoundingClientRect();
    if (cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom && r.width && r.height) {
      return { pg: i + 1, x: ((cx - r.left) / r.width) * baseW[i], y: ((cy - r.top) / r.height) * baseH[i] };
    }
  }
  return null;
}

/** { pg, x, y } → where it is on screen: { x, y, box } with `box` the
 *  viewer's visible rectangle, or { off: 'up'|'down', box } when that page is
 *  scrolled out of view, or null when there is no such page. */
export function clientFromPdfPoint(pg, x, y) {
  const i = pg - 1;
  if (!container || !baseW[i]) return null;
  const box = container.getBoundingClientRect();
  const wrap = mounted.get(i);
  if (wrap) {
    const r = wrap.getBoundingClientRect();
    if (r.width && r.height) return { x: r.left + (x / baseW[i]) * r.width, y: r.top + (y / baseH[i]) * r.height, box };
  }
  return { off: i + 1 < currentVisiblePage() ? 'up' : 'down', box };
}

export function visiblePage() { return currentVisiblePage(); }

/** The viewer's scrolling element (for presence: was the mouse over it?). */
export function pdfContainer() { return container; }

function currentVisiblePage() {
  if (!container || !pageCount()) return 1;
  const mid = container.scrollTop + container.clientHeight / 2 - padTop;
  const i = indexAtY(mid);
  // two side by side: the left page of the pair is «the» page
  return (pdfLayout() === 'spread' ? i - (i % 2) : i) + 1;
}

function scheduleVisible() {
  lastScrollAt = performance.now();
  if (scrollRaf) return;
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0;
    renderVisible();
    setCurrentPage(currentVisiblePage());
  });
}

/* ---------- events ---------- */
let lastFlip = 0; // one page at a time: when the wheel last turned the page
function attachEvents(el) {
  if (!el || el.__pyxEvents) return; // per-element guard (panes remount)
  el.__pyxEvents = true;

  // Interacting with the PDF makes it the search target (Ctrl+F).
  el.addEventListener('pointerdown', () => setLastArea('pdf'), { capture: true, passive: true });
  // The page being dragged (right / middle button, or the hand tool).
  let panning = false, sx = 0, sy = 0, sl = 0, st = 0;
  el.addEventListener('wheel', () => setLastArea('pdf'), { capture: true, passive: true });

  el.addEventListener('scroll', scheduleVisible, { passive: true });

  // Wheel handling:
  //  - Ctrl+wheel / pinch gesture (trackpads report pinch as ctrl+wheel) and
  //    right-button-held + wheel → zoom toward the cursor. The factor follows
  //    the delta magnitude, so trackpad pinch feels smooth and continuous.
  //  - Plain wheel / two-finger pan → the BROWSER scrolls. This handler used to
  //    cancel every wheel event and move `scrollTop` by hand, which took
  //    scrolling off the compositor and put it on the main thread: whenever
  //    that thread was busy — building a text layer, the editor re-highlighting,
  //    a linter — the PDF scrolled in jerks. Left alone, a scroll that has
  //    started keeps going at full frame rate whatever the main thread is doing.
  //    (The 1:1, no-glide feel the manual scrolling was written for now comes
  //    from the WebView itself: smooth scrolling is switched off in
  //    tauri.conf.json.)
  el.addEventListener('wheel', (e) => {
    // While the loupe is up the wheel belongs to IT: that is how you dial the
    // magnification in on the detail you are inspecting, instead of being stuck
    // with one factor. The page must not scroll or zoom underneath.
    if (loupe) {
      e.preventDefault();
      e.stopPropagation();
      setLoupeZoom(loupeZoom * Math.exp(-e.deltaY * (e.deltaMode === 0 ? 0.0015 : 0.05)));
      return;
    }
    const rightHeld = (e.buttons & 2) === 2;
    if (e.ctrlKey || rightHeld) {
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * (e.deltaMode === 0 ? 0.0022 : 0.05));
      zoomAtPoint(factor, e.clientX, e.clientY);
      // The right button that zooms is also the one that drags the page: the
      // drag starts again from HERE. It kept the scroll position of the
      // moment the button went down, so the first move after zooming in
      // jumped back to it — at the new size, pages earlier in the document.
      if (panning) { sx = e.clientX; sy = e.clientY; sl = el.scrollLeft; st = el.scrollTop; }
      return;
    }
    // One page at a time: the wheel turns the page — or, on a page taller
    // than the viewer (zoomed in), goes down it first and turns at its end.
    if (pdfLayout() === 'single' && pageCount() && !e.shiftKey) {
      e.preventDefault();
      const i = currentVisiblePage() - 1;
      const top = padTop + tops[i], bottom = top + pageHpx(i);
      const view = el.clientHeight;
      const step = e.deltaMode === 1 ? e.deltaY * 32 : e.deltaMode === 2 ? e.deltaY * view : e.deltaY;
      const now = performance.now();
      if (e.deltaY > 0) {
        if (el.scrollTop + view < bottom - 2) el.scrollTop = Math.min(el.scrollTop + step, bottom - view + 8);
        else if (now - lastFlip > 260 && i + 1 < pageCount()) { lastFlip = now; goToPage(i + 2); }
      } else if (e.deltaY < 0) {
        if (el.scrollTop > top - 8 + 2 && pageHpx(i) > view) el.scrollTop = Math.max(el.scrollTop + step, top - 8);
        else if (now - lastFlip > 260 && i > 0) { lastFlip = now; goToPage(i, true); }
      }
    }
  }, { passive: false });
  // One page at a time has no scrollbar to move with the keyboard: AvPág /
  // RePág and ← → turn the page, Inicio / Fin go to the first / last one.
  if (el.tabIndex < 0) el.tabIndex = 0;
  el.addEventListener('keydown', (e) => {
    if (pdfLayout() !== 'single' || !pageCount() || e.ctrlKey || e.altKey || e.metaKey) return;
    const i = currentVisiblePage();
    const to = { PageDown: i + 1, ArrowRight: i + 1, PageUp: i - 1, ArrowLeft: i - 1, Home: 1, End: pageCount() }[e.key];
    if (!to) return;
    e.preventDefault();
    if (to >= 1 && to <= pageCount() && to !== i) goToPage(to, to < i);
  });
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  el.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });

  // Touchscreen pinch zoom: track two touch pointers and zoom at their
  // midpoint (touch-action CSS lets the gestures reach us instead of the
  // browser's page zoom). Touchpad pinch arrives as ctrl+wheel (handled above).
  const touchPts = new Map();
  let pinchDist = 0;
  el.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch') {
      touchPts.set(e.pointerId, [e.clientX, e.clientY]);
      pinchDist = 0;
    }
  }, { capture: true });
  el.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'touch' || !touchPts.has(e.pointerId)) return;
    touchPts.set(e.pointerId, [e.clientX, e.clientY]);
    if (touchPts.size === 2) {
      const [a, b] = [...touchPts.values()];
      const dist = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (pinchDist) zoomAtPoint(dist / pinchDist, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
      pinchDist = dist;
    }
  }, { capture: true });
  const endTouch = (e) => { touchPts.delete(e.pointerId); pinchDist = 0; };
  el.addEventListener('pointerup', endTouch, { capture: true });
  el.addEventListener('pointercancel', endTouch, { capture: true });

  // Pan (hand tool / middle button) and the loupe (magnifier tool or
  // double-click), held; release hides the loupe.
  let lastDownT = 0, lastDownX = 0, lastDownY = 0, loupeUsedAt = 0;
  el.addEventListener('pointerdown', (e) => {
    // Ctrl+click → SyncTeX inverse search: open the source at this exact spot.
    if (e.button === 0 && e.ctrlKey) {
      const pageEl = e.target.closest && e.target.closest('.pdf-page');
      if (pageEl) {
        e.preventDefault();
        const r = pageEl.getBoundingClientRect();
        const word = wordAtPoint(e.clientX, e.clientY); // exact clicked word
        const idx = parseInt(pageEl.dataset.page, 10) - 1;
        // Mark the clicked word HERE too (the editor selects it on its side),
        // so both panes show exactly what was clicked — never just the line.
        if (word) flashWordOnPage(idx + 1, e.clientY - r.top, word);
        // Page size at scale 1 = PDF points (synctex units, top-left origin).
        synctexJump(
          idx + 1,
          ((e.clientX - r.left) / r.width) * baseW[idx],
          ((e.clientY - r.top) / r.height) * baseH[idx],
          word
        );
        return;
      }
    }
    // Which button drags the page is the user's choice (Configuración → Visor
    // PDF → Ratón, also under Atajos de teclado): both, only the right one or
    // only the middle one (the wheel).
    // While drawing, a pen's barrel button and Windows' press-and-hold arrive
    // as a right click: they must not turn a stroke into a pan.
    const drawing = !!annotTool() && e.pointerType !== 'mouse';
    const mode = general.pdfPanButton || 'right';
    const panButton = (e.button === 1 && mode !== 'right-only') || (e.button === 2 && mode !== 'middle');
    const wantPan = (!drawing && panButton) || (tool() === 'pan' && e.button === 0);
    if (wantPan) {
      e.preventDefault();
      panning = true;
      sx = e.clientX; sy = e.clientY; sl = el.scrollLeft; st = el.scrollTop;
      el.classList.add('panning');
      try { el.setPointerCapture(e.pointerId); } catch (_) {}
      return;
    }
    if (e.button !== 0) return;
    const now = performance.now();
    const isDbl = now - lastDownT < 400
      && Math.abs(e.clientX - lastDownX) < 6 && Math.abs(e.clientY - lastDownY) < 6;
    lastDownT = now; lastDownX = e.clientX; lastDownY = e.clientY;
    const onPage = e.target.closest && e.target.closest('.pdf-page');
    if (onPage && (tool() === 'magnify' || isDbl)) {
      e.preventDefault();
      loupeUsedAt = now;
      try { window.getSelection().removeAllRanges(); } catch (_) {}
      openLoupe();
      drawLoupe(e);
      try { el.setPointerCapture(e.pointerId); } catch (_) {}
    }
  });
  el.addEventListener('dblclick', (e) => {
    if (performance.now() - loupeUsedAt < 600) {
      e.preventDefault();
      try { window.getSelection().removeAllRanges(); } catch (_) {}
    }
  });
  el.addEventListener('pointermove', (e) => {
    if (panning) {
      el.scrollLeft = sl - (e.clientX - sx);
      el.scrollTop = st - (e.clientY - sy);
    } else if (loupe) {
      drawLoupe(e);
    }
  });
  const endInteract = (e) => {
    if (panning) { panning = false; el.classList.remove('panning'); }
    if (loupe) closeLoupe();
    try { el.releasePointerCapture(e.pointerId); } catch (_) {}
  };
  el.addEventListener('pointerup', endInteract);
  el.addEventListener('pointercancel', endInteract);

  // PDF → code selection sync (toggle in Configuración): selecting text in the
  // PDF selects the same word/phrase in the editor source (via SyncTeX + text).
  el.addEventListener('mouseup', () => {
    setTimeout(() => {
      // With highlight / underline / strike-through active, a selection
      // becomes that mark instead of being synced to the source.
      if (markupFromSelection()) return;
      if (general.selSyncPdfToCode) syncSelectionToCode();
    }, 0); // let the selection finalize
  });
}

function syncSelectionToCode() {
  if (!general.selSyncPdfToCode) return;
  const selObj = window.getSelection();
  if (!selObj || selObj.isCollapsed || !selObj.rangeCount) return;
  const text = selObj.toString().replace(/\s+/g, ' ').trim();
  if (!text || text.length > 120) return;
  const range = selObj.getRangeAt(0);
  let startEl = range.startContainer;
  if (startEl.nodeType === 3) startEl = startEl.parentElement;
  const pageEl = startEl && startEl.closest ? startEl.closest('.pdf-page') : null;
  if (!pageEl) return;
  const rect = range.getBoundingClientRect();
  const r = pageEl.getBoundingClientRect();
  if (!rect.width && !rect.height) return;
  const idx = parseInt(pageEl.dataset.page, 10) - 1;
  synctexJump(
    idx + 1,
    ((rect.left - r.left) / r.width) * baseW[idx],
    ((rect.top - r.top) / r.height) * baseH[idx],
    text
  );
}

/* ---------- PDF text search (focus-aware Ctrl+F target) ----------
   Extracting a page's text means parsing it, so indexing a 7 000-page report is
   minutes of work. The old code did it in ONE synchronous-ish loop before
   returning any result: the app froze solid, with no progress and no way out.

   Now the index is built in chunks that yield to the event loop, it reports
   progress, it can be cancelled (a new search or a new document), and it is
   kept between searches. */
let pageTexts = null;        // per-page plain text, cached per document
let indexing = null;         // in-flight indexing promise
let indexAbort = false;
let findState = { query: '', flat: [], idx: -1 }; // flat = page number per match

function cancelTextIndex() {
  indexAbort = true;
  indexing = null;
  pageTexts = null;
  setSearchProgress(0);
}

const nextFrame = () => new Promise((r) => setTimeout(r, 0));

async function ensurePageTexts() {
  if (pageTexts) return pageTexts;
  if (indexing) return indexing;
  if (!pdfDoc) return null;

  indexAbort = false;
  const doc = pdfDoc;
  const total = doc.numPages;
  indexing = (async () => {
    const texts = new Array(total);
    for (let n = 1; n <= total; n++) {
      if (indexAbort || doc !== pdfDoc) return null;
      let page, tc;
      try {
        page = await alive(doc, doc.getPage(n));
        tc = await alive(doc, page.getTextContent());
      } catch (_) {
        return null; // that PDF was replaced meanwhile
      }
      texts[n - 1] = tc.items.map((i) => i.str).join(' ');
      // Release the page's parsed data — holding 7 000 of them is hundreds of
      // MB. A page that is currently ON SCREEN is exempt: cleanup() drops the
      // operator list the in-flight render is reading from.
      if (!mounted.has(n - 1)) page.cleanup();
      // Yield every few pages so the UI keeps painting and stays interactive.
      if (n % 25 === 0) {
        setSearchProgress(n / total);
        await nextFrame();
      }
    }
    setSearchProgress(1);
    pageTexts = texts;
    indexing = null;
    return texts;
  })();
  return indexing;
}

function countIn(text, q) {
  let n = 0, i = 0;
  const t = text.toLowerCase(), k = q.toLowerCase();
  while ((i = t.indexOf(k, i)) >= 0) { n++; i += k.length; }
  return n;
}

/** Run a (case-insensitive) search over the whole PDF; returns total matches.
 *  Indexing happens off the UI thread's critical path (see ensurePageTexts). */
export async function pdfSearch(query) {
  findState = { query: query || '', flat: [], idx: -1 };
  clearFindHighlights();
  if (!query) { setSearchProgress(0); return 0; }
  const texts = await ensurePageTexts();
  if (!texts || findState.query !== query) return 0; // cancelled or superseded
  for (let p = 0; p < texts.length; p++) {
    const c = countIn(texts[p], query);
    for (let k = 0; k < c; k++) findState.flat.push(p + 1);
  }
  setSearchProgress(0);
  return findState.flat.length;
}

/** Jump to the next/previous match; highlights it in the page's text layer. */
export function pdfFindNext(dir = 1) {
  const f = findState;
  if (!f.flat.length) return { idx: -1, total: 0 };
  f.idx = (f.idx + dir + f.flat.length) % f.flat.length;
  const pageN = f.flat[f.idx];
  goToPage(pageN);
  // Highlight once the page has actually rendered its text layer.
  renderVisible().then(() => ensureLayers(pageN)).then(() => setTimeout(() => highlightMatches(pageN, f.query), 120));
  return { idx: f.idx, total: f.flat.length };
}

function clearFindHighlights() {
  if (!container) return;
  // Unwrap: flatten any text-layer span that holds match marks back to plain text.
  container.querySelectorAll('.pdf-textlayer span').forEach((s) => {
    if (s.querySelector('.pdf-find')) s.textContent = s.textContent;
  });
}

// Highlight ONLY the matched substring(s) inside each text span — not the whole
// line/sentence the span contains. The match is wrapped in an inline
// <span class="pdf-find"> that flows within the (scaleX-transformed) parent, so
// the highlight covers exactly the searched word.
function highlightMatches(pageN, query) {
  clearFindHighlights();
  const wrap = mounted.get(pageN - 1);
  if (!wrap || !query) return;
  const k = query.toLowerCase();
  let first = null;
  wrap.querySelectorAll('.pdf-textlayer span').forEach((s) => {
    const txt = s.textContent;
    const low = txt.toLowerCase();
    let i = low.indexOf(k);
    if (i < 0) return;
    const frag = document.createDocumentFragment();
    let pos = 0;
    while (i >= 0) {
      if (i > pos) frag.appendChild(document.createTextNode(txt.slice(pos, i)));
      const mark = document.createElement('span');
      mark.className = 'pdf-find';
      mark.textContent = txt.slice(i, i + k.length);
      frag.appendChild(mark);
      if (!first) first = mark;
      pos = i + k.length;
      i = low.indexOf(k, pos);
    }
    if (pos < txt.length) frag.appendChild(document.createTextNode(txt.slice(pos)));
    s.textContent = '';
    s.appendChild(frag);
  });
  if (first) {
    first.classList.add('pdf-find-current');
    first.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
}

/* ---------- circular magnifier loupe (double-click or magnifier tool) ----------
   THE ARITHMETIC, because getting it wrong is silent: the loupe either fails to
   magnify or shows a blurry upscale, and both look like "it just does that".

   Let Z be the magnification and D the device pixel ratio. Three quantities
   have to agree:

     · The loupe is LSIZE CSS px wide, so its backing canvas is LSIZE·D device
       px. NOT LSIZE·D·Z — that was the bug that made it not magnify at all:
       an oversized backing meant reading an LSIZE·D·Z-wide slab of page and
       painting it into an equally wide canvas, i.e. exactly 1:1.
     · Magnifying by Z means showing LSIZE/Z CSS px of page inside those
       LSIZE CSS px of screen.
     · To fill LSIZE·D device px from LSIZE/Z CSS px of page, the page has to be
       rasterized at Z·D device px per CSS px — so the tile is rendered at
       `scale · Z · D` and copied into the loupe 1:1, never resampled.

   That is what keeps it sharp: the pixels come from PDF.js at the magnified
   resolution, they are not a blown-up copy of what is already on screen.

   Cost is constant in Z. The tile is LSIZE/Z·PAD CSS px wide at Z·D density,
   i.e. LSIZE·PAD·D pixels whatever the zoom, so 12× costs the same as 2×. */
let loupe = null, loupeCtx = null, loupeLabel = null;
const LSIZE = 200;
const LZOOM_MIN = 1.5, LZOOM_MAX = 16, LZOOM_DEFAULT = 3;
const TILE_PAD = 1.8;      // tile side, in loupe diameters
let loupeZoom = LZOOM_DEFAULT;
let tile = null;           // { page, scale, zoom, left, top, w, h, canvas, dens }
let tileBusy = false;      // one PDF.js render at a time
let tileWanted = null;     // last request while a render was in flight
let lastLoupeEvent = null; // to repaint in place when the zoom changes


/** Change the magnification (wheel over the loupe). The tile is rendered for a
 *  specific Z, so it has to be thrown away and asked for again. */
export function setLoupeZoom(z) {
  const next = Math.max(LZOOM_MIN, Math.min(LZOOM_MAX, +z.toFixed(2)));
  if (next === loupeZoom) return;
  loupeZoom = next;
  if (loupeLabel) loupeLabel.textContent = `${loupeZoom.toFixed(1)}×`;
  if (lastLoupeEvent) drawLoupe(lastLoupeEvent);
}

function openLoupe() {
  if (loupe) return;
  loupe = document.createElement('canvas');
  // Backing = CSS size × device ratio. The magnification lives in how much
  // PAGE goes into this canvas, never in how big the canvas is.
  loupe.width = Math.round(LSIZE * dpr());
  loupe.height = Math.round(LSIZE * dpr());
  loupe.style.width = LSIZE + 'px';
  loupe.style.height = LSIZE + 'px';
  // Night mode: the loupe darkens the paper like the pages (it was white).
  loupe.className = invert() ? 'pdf-loupe pdf-loupe-dark' : 'pdf-loupe';
  if (invert()) ensureDarkFilter();
  document.body.appendChild(loupe);
  loupeCtx = loupe.getContext('2d', { alpha: false });

  loupeLabel = document.createElement('div');
  loupeLabel.className = 'pdf-loupe-zoom';
  loupeLabel.textContent = `${loupeZoom.toFixed(1)}×`;
  document.body.appendChild(loupeLabel);
}
function closeLoupe() {
  if (loupe) loupe.remove();
  if (loupeLabel) loupeLabel.remove();
  loupe = null; loupeCtx = null; loupeLabel = null;
  tile = null; tileWanted = null; lastLoupeEvent = null;
}

/** Rasterize a region of `pageN` (page-local CSS px) at the loupe's resolution. */
async function renderTile(pageN, left, top, side, zoom) {
  const doc = pdfDoc;
  if (!doc) return;
  tileBusy = true;
  try {
    const page = await alive(doc, doc.getPage(pageN));
    const s = getScale();
    const dens = loupeGeometry({ lsize: LSIZE, dpr: dpr(), zoom }).density;
    const vp = page.getViewport({ scale: s * dens });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(side * dens));
    canvas.height = canvas.width;
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    // Shift the page so the requested region lands at the canvas origin.
    await alive(doc, page.render({
      canvasContext: ctx,
      viewport: vp,
      transform: [1, 0, 0, 1, -left * dens, -top * dens],
    }).promise);
    tile = { page: pageN, scale: s, zoom, left, top, w: side, h: side, canvas, dens };
  } catch (_) {
    // A cancelled or failed render just leaves the previous tile in place.
  } finally {
    tileBusy = false;
    const next = tileWanted;
    tileWanted = null;
    if (next && loupe) {
      renderTile(next.pageN, next.left, next.top, next.side, next.zoom).then(paintLoupe);
    }
  }
}

/** Draw the current tile into the loupe, centred on the cursor position. */
let loupeAt = null; // { pageN, x, y } page-local CSS px
function paintLoupe() {
  if (!loupe || !loupeAt) return;
  const B = loupe.width;
  loupeCtx.save();
  loupeCtx.beginPath();
  loupeCtx.arc(B / 2, B / 2, B / 2 - 1, 0, Math.PI * 2);
  loupeCtx.clip();
  loupeCtx.fillStyle = '#fff';
  loupeCtx.fillRect(0, 0, B, B);
  const t = tile;
  if (t && t.page === loupeAt.pageN && t.scale === getScale() && t.zoom === loupeZoom) {
    // B tile px cover B/dens = LSIZE/Z CSS px of page, painted across the whole
    // loupe: magnified by Z, and 1:1 in pixels so nothing is resampled.
    const sx = (loupeAt.x - t.left) * t.dens - B / 2;
    const sy = (loupeAt.y - t.top) * t.dens - B / 2;
    loupeCtx.drawImage(t.canvas, sx, sy, B, B, 0, 0, B, B);
  }
  loupeCtx.restore();
}

function drawLoupe(e) {
  if (!loupe) return;
  lastLoupeEvent = { clientX: e.clientX, clientY: e.clientY };
  loupe.style.left = e.clientX - LSIZE / 2 + 'px';
  loupe.style.top = e.clientY - LSIZE / 2 + 'px';
  if (loupeLabel) {
    loupeLabel.style.left = e.clientX - LSIZE / 2 + 'px';
    loupeLabel.style.top = e.clientY + LSIZE / 2 + 6 + 'px';
  }
  const el = document.elementFromPoint(e.clientX, e.clientY);
  const pageEl = el && el.closest ? el.closest('.pdf-page') : null;
  if (!pageEl) {
    loupeAt = null;
    loupeCtx.fillStyle = '#fff';
    loupeCtx.fillRect(0, 0, loupe.width, loupe.height);
    return;
  }
  const r = pageEl.getBoundingClientRect();
  const pageN = parseInt(pageEl.dataset.page, 10);
  loupeAt = { pageN, x: e.clientX - r.left, y: e.clientY - r.top };

  // Does the cursor still sit comfortably inside the cached tile?
  const geo = loupeGeometry({ lsize: LSIZE, dpr: dpr(), zoom: loupeZoom, pad: TILE_PAD });
  const need = geo.pageCss;              // page CSS px the loupe shows
  const side = geo.tileCss;
  const t = tile;
  const inside = t && t.page === pageN && t.scale === getScale() && t.zoom === loupeZoom
    && loupeAt.x - need / 2 >= t.left && loupeAt.x + need / 2 <= t.left + t.w
    && loupeAt.y - need / 2 >= t.top && loupeAt.y + need / 2 <= t.top + t.h;
  if (!inside) {
    const req = {
      pageN,
      left: Math.max(0, loupeAt.x - side / 2),
      top: Math.max(0, loupeAt.y - side / 2),
      side,
      zoom: loupeZoom,
    };
    if (tileBusy) tileWanted = req;
    else renderTile(req.pageN, req.left, req.top, req.side, req.zoom).then(paintLoupe);
  }
  paintLoupe();
}

// Continuous, one page or two pages: laid out again where the reader is.
createRoot(() => createEffect(on(() => general.pdfLayout, () => {
  if (!container || !pageCount()) return;
  const pg = currentVisiblePage();
  if (getFitMode() !== 'none') applyFit();
  recomputeGeometry();
  if (getFitMode() !== 'none') { applyFit(); recomputeGeometry(); }
  goToPage(pg);
  centerHorizontally();
  renderVisible();
}, { defer: true })));

// Night mode on or off: the PDF is loaded again (see disableFontFace above).
createRoot(() => createEffect(on(invert, () => {
  if (currentPath) loadPdf(currentPath).catch(() => {});
}, { defer: true })));
