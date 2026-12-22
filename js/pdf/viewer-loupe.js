// The circular magnifier (double-click, or the magnifier tool) of the PDF viewer.
import { loupeGeometry } from './loupe-geometry.js';
import { ensureDarkFilter, traceImages } from './dark-filter.js';
import { general } from '../solid/stores/settingsStore.js';
import { getScale, getFitMode, invert } from '../solid/stores/previewStore.js';
import { createRoot, createEffect, on } from 'solid-js';
import { V } from './viewer-state.js';
import { alive, loadPdf, goToPage, currentVisiblePage } from './preview.js';
import { dpr, pageCount, recomputeGeometry, applyFit, centerHorizontally } from './viewer-layout.js';
import { renderVisible } from './viewer-render.js';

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
V.loupe = null;

V.loupeCtx = null;

V.loupeLabel = null;

V.loupeImages = null;    // night mode: the images, over the darkened loupe

const LSIZE = 200;

const LZOOM_MIN = 1.5, LZOOM_MAX = 16, LZOOM_DEFAULT = 3;

const TILE_PAD = 1.8;      // tile side, in loupe diameters

V.loupeZoom = LZOOM_DEFAULT;

V.tile = null;           // { page, scale, zoom, left, top, w, h, canvas, dens }

V.tileBusy = false;      // one PDF.js render at a time

V.tileWanted = null;     // last request while a render was in flight

V.lastLoupeEvent = null; // to repaint in place when the zoom changes

/** Change the magnification (wheel over the loupe). The tile is rendered for a
 *  specific Z, so it has to be thrown away and asked for again. */
export function setLoupeZoom(z) {
  const next = Math.max(LZOOM_MIN, Math.min(LZOOM_MAX, +z.toFixed(2)));
  if (next === V.loupeZoom) return;
  V.loupeZoom = next;
  if (V.loupeLabel) V.loupeLabel.textContent = `${V.loupeZoom.toFixed(1)}×`;
  if (V.lastLoupeEvent) drawLoupe(V.lastLoupeEvent);
}

export function openLoupe() {
  if (V.loupe) return;
  V.loupe = document.createElement('canvas');
  // Backing = CSS size × device ratio. The magnification lives in how much
  // PAGE goes into this canvas, never in how big the canvas is.
  V.loupe.width = Math.round(LSIZE * dpr());
  V.loupe.height = Math.round(LSIZE * dpr());
  V.loupe.style.width = LSIZE + 'px';
  V.loupe.style.height = LSIZE + 'px';
  // Night mode: the loupe darkens the paper like the pages (it was white).
  V.loupe.className = invert() ? 'pdf-loupe pdf-loupe-dark' : 'pdf-loupe';
  document.body.appendChild(V.loupe);
  if (invert()) {
    ensureDarkFilter();
    // Same size and place, on top and unfiltered: the images of the page.
    V.loupeImages = V.loupe.cloneNode();
    V.loupeImages.className = 'pdf-loupe pdf-loupe-images';
    document.body.appendChild(V.loupeImages);
  }
  V.loupeCtx = V.loupe.getContext('2d', { alpha: false });

  V.loupeLabel = document.createElement('div');
  V.loupeLabel.className = 'pdf-loupe-zoom';
  V.loupeLabel.textContent = `${V.loupeZoom.toFixed(1)}×`;
  document.body.appendChild(V.loupeLabel);
}

export function closeLoupe() {
  if (V.loupe) V.loupe.remove();
  if (V.loupeLabel) V.loupeLabel.remove();
  if (V.loupeImages) V.loupeImages.remove();
  V.loupeImages = null;
  V.loupe = null; V.loupeCtx = null; V.loupeLabel = null;
  V.tile = null; V.tileWanted = null; V.lastLoupeEvent = null;
}

/** Rasterize a region of `pageN` (page-local CSS px) at the loupe's resolution. */
async function renderTile(pageN, left, top, side, zoom) {
  const doc = V.pdfDoc;
  if (!doc) return;
  V.tileBusy = true;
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
    V.tile = { page: pageN, scale: s, zoom, left, top, w: side, h: side, canvas, dens };
  } catch (_) {
    // A cancelled or failed render just leaves the previous tile in place.
  } finally {
    V.tileBusy = false;
    const next = V.tileWanted;
    V.tileWanted = null;
    if (next && V.loupe) {
      renderTile(next.pageN, next.left, next.top, next.side, next.zoom).then(paintLoupe);
    }
  }
}

/** Draw the current tile into the loupe, centred on the cursor position. */
V.loupeAt = null; // { pageN, x, y, w, h, images } page-local CSS px

function paintLoupe() {
  if (!V.loupe || !V.loupeAt) return;
  const B = V.loupe.width;
  V.loupeCtx.save();
  V.loupeCtx.beginPath();
  V.loupeCtx.arc(B / 2, B / 2, B / 2 - 1, 0, Math.PI * 2);
  V.loupeCtx.clip();
  V.loupeCtx.fillStyle = '#fff';
  V.loupeCtx.fillRect(0, 0, B, B);
  const t = V.tile;
  if (t && t.page === V.loupeAt.pageN && t.scale === getScale() && t.zoom === V.loupeZoom) {
    // B tile px cover B/dens = LSIZE/Z CSS px of page, painted across the whole
    // loupe: magnified by Z, and 1:1 in pixels so nothing is resampled.
    const sx = (V.loupeAt.x - t.left) * t.dens - B / 2;
    const sy = (V.loupeAt.y - t.top) * t.dens - B / 2;
    V.loupeCtx.drawImage(t.canvas, sx, sy, B, B, 0, 0, B, B);
    if (V.loupeImages) {
      const ctx = V.loupeImages.getContext('2d');
      ctx.clearRect(0, 0, B, B);
      if (V.loupeAt.images) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(B / 2, B / 2, B / 2 - 1, 0, Math.PI * 2);
        ctx.clip();
        const { x, y, w, h, images } = V.loupeAt;
        traceImages(ctx, images, w * t.dens, h * t.dens, B / 2 - x * t.dens, B / 2 - y * t.dens);
        ctx.clip();
        ctx.drawImage(t.canvas, sx, sy, B, B, 0, 0, B, B);
        ctx.restore();
      }
    }
  }
  V.loupeCtx.restore();
}

export function drawLoupe(e) {
  if (!V.loupe) return;
  V.lastLoupeEvent = { clientX: e.clientX, clientY: e.clientY };
  for (const el of [V.loupe, V.loupeImages]) {
    if (!el) continue;
    el.style.left = e.clientX - LSIZE / 2 + 'px';
    el.style.top = e.clientY - LSIZE / 2 + 'px';
  }
  if (V.loupeLabel) {
    V.loupeLabel.style.left = e.clientX - LSIZE / 2 + 'px';
    V.loupeLabel.style.top = e.clientY + LSIZE / 2 + 6 + 'px';
  }
  const el = document.elementFromPoint(e.clientX, e.clientY);
  const pageEl = el && el.closest ? el.closest('.pdf-page') : null;
  if (!pageEl) {
    V.loupeAt = null;
    V.loupeCtx.fillStyle = '#fff';
    V.loupeCtx.fillRect(0, 0, V.loupe.width, V.loupe.height);
    return;
  }
  const r = pageEl.getBoundingClientRect();
  const pageN = parseInt(pageEl.dataset.page, 10);
  V.loupeAt = {
    pageN, x: e.clientX - r.left, y: e.clientY - r.top, w: r.width, h: r.height,
    images: pageEl.firstChild && pageEl.firstChild.pyxImages,
  };

  // Does the cursor still sit comfortably inside the cached tile?
  const geo = loupeGeometry({ lsize: LSIZE, dpr: dpr(), zoom: V.loupeZoom, pad: TILE_PAD });
  const need = geo.pageCss;              // page CSS px the loupe shows
  const side = geo.tileCss;
  const t = V.tile;
  const inside = t && t.page === pageN && t.scale === getScale() && t.zoom === V.loupeZoom
    && V.loupeAt.x - need / 2 >= t.left && V.loupeAt.x + need / 2 <= t.left + t.w
    && V.loupeAt.y - need / 2 >= t.top && V.loupeAt.y + need / 2 <= t.top + t.h;
  if (!inside) {
    const req = {
      pageN,
      left: Math.max(0, V.loupeAt.x - side / 2),
      top: Math.max(0, V.loupeAt.y - side / 2),
      side,
      zoom: V.loupeZoom,
    };
    if (V.tileBusy) V.tileWanted = req;
    else renderTile(req.pageN, req.left, req.top, req.side, req.zoom).then(paintLoupe);
  }
  paintLoupe();
}

// Continuous, one page or two pages: laid out again where the reader is.
createRoot(() => createEffect(on(() => general.pdfLayout, () => {
  if (!V.container || !pageCount()) return;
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
  if (V.currentPath) loadPdf(V.currentPath).catch(() => {});
}, { defer: true })));
