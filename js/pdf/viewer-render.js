// The pages on screen: which ones exist in the DOM, and rasterizing them —
// what the reader looks at first, the rest of the document while idle.
import { getScale, setCurrentPage, annotTool, invert } from '../solid/stores/previewStore.js';
import { V } from './viewer-state.js';
import { alive, GONE, loadPdf } from './preview.js';
import { buildAnnotLayer, reanchor } from './annotate.js';
import { imagesToKeep, imageOverlay } from './dark-filter.js';
import { currentVisiblePage } from './viewer-nav.js';
import { restoreTopAnchor, buildLinkLayer, buildTextLayer } from './viewer-synctex.js';
import {
  dpr, pageCount, pageWpx, pageHpx, pageLeft, recomputeGeometry, indexAtY, visibleRange, topAnchor,
} from './viewer-layout.js';

export const mounted = new Map(); // page index -> wrap element (ONLY the visible ones)

V.renderSeq = 0;         // bumped to cancel in-flight page renders
V.renderLoop = null;     // the running render loop (one at a time)
V.renderAgain = false;   // a pass was requested while one was running
const activeTasks = new Map(); // page index -> its PDF.js RenderTask in flight
const LANES = 3;           // pages rasterized at once (see renderPass)
export function cancelRenders() {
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
  for (const canvas of rasters(content)) { canvas.width = 0; canvas.height = 0; }
}
/** The canvases of a page: its raster and, at night, its images. */
const rasters = (content) => (content && content.querySelectorAll ? [...content.querySelectorAll('canvas')] : []);
const rasterPx = (content) => rasters(content).reduce((n, c) => n + c.width * c.height, 0);
function stashPut(i, wrap) {
  const content = wrap.firstChild;
  // A page still waiting for its text layer keeps that pending job on its
  // content (content.pyxLayers): it is built once the page is back on screen.
  const px = rasterPx(content);
  if (!px || !wrap.dataset.rscale) return;
  const key = `${i}@${wrap.dataset.rscale}`;
  stashDrop(key, true);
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
export function stashClear() {
  for (const v of stash.values()) freeRaster(v.content);
  stash.clear();
  V.stashPx = 0;
}

const KEEP = 2;            // extra mounted pages kept each side (scroll slack)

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
  V.layerRun++;
  V.layerTimer = setTimeout(buildVisibleLayers, LAYER_SETTLE_MS);
}

function buildVisibleLayers() {
  if (!V.container || !V.pdfDoc || !pageCount()) return;
  // Still moving: wait for it to stop.
  const since = performance.now() - V.lastScrollAt;
  if (since < LAYER_SETTLE_MS) { V.layerTimer = setTimeout(buildVisibleLayers, LAYER_SETTLE_MS - since + 8); return; }
  const run = ++V.layerRun;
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
function pageContent(doc, page, vp, { canvas, os }, n) {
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
  // Night mode darkens the raster; the images go on top as they are.
  const images = invert() ? imagesToKeep(canvas, page.imageCoordinates) : null;
  const over = images && imageOverlay(canvas, images, os);
  if (over) content.appendChild(over);
  content.pyxImages = images; // the loupe keeps them too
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
    reanchor(n);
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
        const task = page.render({ canvas, viewport: vp, transform: os !== 1 ? [os, 0, 0, os, 0, 0] : null, recordImages: invert() });
        try {
          await alive(doc, task.promise);
        } catch (_) {
          task.cancel();
          canvas.width = 0;
          return; // a new PDF, or a page that does not render: leave it to renderPage
        }
        if (!still()) { canvas.width = 0; return; }
        const content = pageContent(doc, page, vp, { canvas, os }, i + 1);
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
          const px = rasterPx(content);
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
  const task = page.render({ canvas, viewport: vp, transform: os !== 1 ? [os, 0, 0, os, 0, 0] : null, recordImages: invert() });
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
    if (!cancelled && V.workerRendering && seq === V.renderSeq && ++V.renderFailures >= 2) {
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

  const content = pageContent(doc, page, vp, { canvas, os }, n);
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
