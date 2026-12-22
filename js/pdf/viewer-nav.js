// Moving through the PDF: its bookmarks (outline), pages, and where a mouse is in it
// (shared sessions).
import { getScale, setScale, setFitMode, setCurrentPage } from '../solid/stores/previewStore.js';
import { V } from './viewer-state.js';
import { alive } from './preview.js';
import { clampScale, pageCount, pageWpx, pageHpx, pdfLayout, pageLeft, recomputeGeometry, indexAtY, syncFitClass } from './viewer-layout.js';
import { mounted, syncWindow, renderVisible } from './viewer-render.js';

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
  const doc = V.pdfDoc;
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
  const doc = V.pdfDoc;
  if (!doc || !V.container) return false;
  // `at` is plain numbers (page index, height), so one resolved a moment
  // before a recompile is still a page of the document; only an item that
  // never resolved is tried again, against the PDF on screen.
  let at = item && item.at;
  if (!at) {
    try { at = await resolveDest(doc, item && item.dest !== undefined ? item.dest : item); } catch (_) { at = null; }
  }
  if (!at || at.idx >= pageCount()) return false;
  const idx = at.idx;
  const pageH = V.baseH[idx] || 1;
  const y = at.top == null ? 0 : Math.max(0, Math.min(pageH, pageH - at.top));
  const yDoc = V.padTop + V.tops[idx] + (y / pageH) * pageHpx(idx);
  V.container.scrollTop = Math.max(0, yDoc - 24);
  setCurrentPage(idx + 1);
  scheduleVisible();
  return true;
}

// Anchor = which page is under the cursor + the fractional position inside it.
// Scale-independent, so zoom lands exactly under the mouse. Pure arithmetic:
// the old version scanned every page's offsetTop to find the one under the
// pointer, which on a big document forced a full layout on every wheel notch.
function buildAnchor(clientX, clientY) {
  if (!V.container || !pageCount()) return null;
  const rect = V.container.getBoundingClientRect();
  const offX = clientX - rect.left, offY = clientY - rect.top;
  const contentY = V.container.scrollTop + offY - V.padTop;
  const contentX = V.container.scrollLeft + offX;
  const i = indexAtY(contentY);
  if (i < 0) return null;
  const w = pageWpx(i), h = pageHpx(i);
  const left = pageLeft(i, w);
  return {
    i,
    fx: w ? (contentX - left) / w : 0,
    fy: h ? (contentY - V.tops[i]) / h : 0,
    offX,
    offY,
  };
}

function applyAnchor(a) {
  if (!a || a.i >= pageCount()) return;
  const w = pageWpx(a.i), h = pageHpx(a.i);
  const left = pageLeft(a.i, w);
  V.container.scrollLeft = left + a.fx * w - a.offX;
  V.container.scrollTop = V.padTop + V.tops[a.i] + a.fy * h - a.offY;
}

// Zoom keeping the point under the cursor fixed. The relayout + scroll fix are
// synchronous (the stretched raster shows instantly); the crisp re-render runs
// once the wheel settles, so rapid zooming never queues wasted renders.
V.settleTimer = null;

export function zoomAtPoint(factor, clientX, clientY) {
  if (!V.container) return;
  const old = getScale();
  const next = clampScale(old * factor);
  if (next === old) return;
  const anchor = buildAnchor(clientX, clientY);
  setFitMode('none');
  syncFitClass();
  setScale(next);
  recomputeGeometry();
  syncWindow();
  if (anchor) applyAnchor(anchor);
  clearTimeout(V.settleTimer);
  // Re-rasterize quickly so the brief GPU-stretched (soft) frame is barely seen
  // and the page is sharp again almost immediately.
  V.settleTimer = setTimeout(() => renderVisible(), 70);
}

export function goToPage(n, fromBelow = false) {
  const i = Math.max(0, Math.min(pageCount() - 1, n - 1));
  if (!V.container || i < 0) return;
  if (pdfLayout() === 'single') {
    // the page alone in the viewer: centred when it fits, else its top (or
    // its bottom, coming back from the next page)
    const h = pageHpx(i), view = V.container.clientHeight;
    const top = V.padTop + V.tops[i];
    V.container.scrollTop = Math.max(0, h <= view ? top - (view - h) / 2 : fromBelow ? top + h - view + 8 : top - 8);
    setCurrentPage(i + 1);
    scheduleVisible();
    return;
  }
  V.container.scrollTop = Math.max(0, V.padTop + V.tops[i] - 8);
  setCurrentPage(i + 1);
  scheduleVisible();
}

export function goFirst() { goToPage(1); }

export function goLast() { if (V.pdfDoc) goToPage(pageCount()); }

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
      return { pg: i + 1, x: ((cx - r.left) / r.width) * V.baseW[i], y: ((cy - r.top) / r.height) * V.baseH[i] };
    }
  }
  return null;
}

/** { pg, x, y } → where it is on screen: { x, y, box } with `box` the
 *  viewer's visible rectangle, or { off: 'up'|'down', box } when that page is
 *  scrolled out of view, or null when there is no such page. */
export function clientFromPdfPoint(pg, x, y) {
  const i = pg - 1;
  if (!V.container || !V.baseW[i]) return null;
  const box = V.container.getBoundingClientRect();
  const wrap = mounted.get(i);
  if (wrap) {
    const r = wrap.getBoundingClientRect();
    if (r.width && r.height) return { x: r.left + (x / V.baseW[i]) * r.width, y: r.top + (y / V.baseH[i]) * r.height, box };
  }
  return { off: i + 1 < currentVisiblePage() ? 'up' : 'down', box };
}

export function visiblePage() { return currentVisiblePage(); }

/** The viewer's scrolling element (for presence: was the mouse over it?). */
export function pdfContainer() { return V.container; }

export function currentVisiblePage() {
  if (!V.container || !pageCount()) return 1;
  const mid = V.container.scrollTop + V.container.clientHeight / 2 - V.padTop;
  const i = indexAtY(mid);
  // two side by side: the left page of the pair is «the» page
  return (pdfLayout() === 'spread' ? i - (i % 2) : i) + 1;
}

export function scheduleVisible() {
  V.lastScrollAt = performance.now();
  if (V.scrollRaf) return;
  V.scrollRaf = requestAnimationFrame(() => {
    V.scrollRaf = 0;
    renderVisible();
    setCurrentPage(currentVisiblePage());
  });
}
