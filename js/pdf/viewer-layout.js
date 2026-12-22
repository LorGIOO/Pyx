// Where every page of the PDF goes: the layout model and the fit modes.
// GEOMETRY IS ARITHMETIC, NEVER MEASURED (see the contract in preview.js).
import { general } from '../solid/stores/settingsStore.js';
import { getScale, setScale, getFitMode } from '../solid/stores/previewStore.js';
import { V } from './viewer-state.js';
import { currentVisiblePage } from './viewer-nav.js';

/* ---------- page geometry (the whole layout model) ----------
   baseW/baseH are per-page sizes at scale 1 (PDF points). `tops` is a prefix
   sum of the laid-out page heights at the CURRENT scale, with one extra entry
   holding the total height. Nothing here is ever measured from the DOM. */
V.baseW = [];            // per page, scale-1 width
V.baseH = [];            // per page, scale-1 height
V.tops = [0];            // tops[i] = y of page i; tops[n] = total height
V.innerW = 0;            // sizer width at the current scale
V.padTop = 0; V.padX = 0; V.padY = 0;

export const GAP = 14;            // vertical space between pages — must match the CSS
export const BUFFER = 0.8;        // viewport-heights rendered beyond the view

export function dpr() { return Math.max(1, window.devicePixelRatio || 1); }
// Pages always re-rasterize at the EXACT current scale × density, so the page is
// effectively vector-sharp at every zoom. Manual zoom is capped at 400%.
export function clampScale(s) { return Math.max(0.1, Math.min(4, +s.toFixed(3))); }

export const pageCount = () => V.baseW.length;
export const pageWpx = (i) => Math.floor(V.baseW[i] * getScale());
export const pageHpx = (i) => Math.floor(V.baseH[i] * getScale());

export function readPadding() {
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
export function visibleRange() {
  const n = pageCount();
  if (!n || !V.container) return [0, -1];
  const view = V.container.clientHeight;
  const y = V.container.scrollTop - V.padTop;
  const first = indexAtY(y - view * BUFFER);
  const last = indexAtY(y + view * (1 + BUFFER));
  const f = pdfLayout() === 'spread' ? first - (first % 2) : first;
  return [Math.max(0, f), Math.min(n - 1, Math.max(first, last) + (pdfLayout() === 'spread' ? 1 : 0))];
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

/** Centre the pages horizontally, from the layout model — never from
 *  scrollWidth, which a page still being re-rasterized can inflate. */
export function centerHorizontally() {
  if (!V.container) return;
  V.container.scrollLeft = Math.max(0, (V.innerW + V.padX - V.container.clientWidth) / 2);
}

/** "Ajustar al alto": the page on screen, whole and centred in the view. */
export function showWholePage(i) {
  if (!V.container || i < 0 || i >= pageCount()) return;
  const free = V.container.clientHeight - pageHpx(i);
  V.container.scrollTop = Math.max(0, V.padTop + V.tops[i] - Math.max(0, free / 2));
}

/* ---------- scroll anchoring (used when geometry shifts under us) ---------- */
export function topAnchor() {
  if (!V.container || !pageCount()) return null;
  const y = V.container.scrollTop - V.padTop;
  const i = indexAtY(y);
  const h = pageHpx(i) || 1;
  return { i, frac: (y - V.tops[i]) / h };
}
