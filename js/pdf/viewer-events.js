// The PDF viewer's mouse, wheel and keyboard events.
import { markupFromSelection } from './annotate.js';
import { general } from '../solid/stores/settingsStore.js';
import { tool, setLastArea, annotTool } from '../solid/stores/previewStore.js';
import { V } from './viewer-state.js';
import { openLoupe, closeLoupe, drawLoupe, setLoupeZoom } from './viewer-loupe.js';
import { flashWordOnPage, wordAtPoint, synctexJump, zoomAtPoint, goToPage, currentVisiblePage, scheduleVisible } from './preview.js';
import { pageCount, pageHpx, pdfLayout } from './viewer-layout.js';
import { attachTablePick } from './table-pick.js';

/* ---------- events ---------- */
V.lastFlip = 0; // one page at a time: when the wheel last turned the page

export function attachEvents(el) {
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
    if (V.loupe) {
      e.preventDefault();
      e.stopPropagation();
      setLoupeZoom(V.loupeZoom * Math.exp(-e.deltaY * (e.deltaMode === 0 ? 0.0015 : 0.05)));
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
      const top = V.padTop + V.tops[i], bottom = top + pageHpx(i);
      const view = el.clientHeight;
      const step = e.deltaMode === 1 ? e.deltaY * 32 : e.deltaMode === 2 ? e.deltaY * view : e.deltaY;
      const now = performance.now();
      if (e.deltaY > 0) {
        if (el.scrollTop + view < bottom - 2) el.scrollTop = Math.min(el.scrollTop + step, bottom - view + 8);
        else if (now - V.lastFlip > 260 && i + 1 < pageCount()) { V.lastFlip = now; goToPage(i + 2); }
      } else if (e.deltaY < 0) {
        if (el.scrollTop > top - 8 + 2 && pageHpx(i) > view) el.scrollTop = Math.max(el.scrollTop + step, top - 8);
        else if (now - V.lastFlip > 260 && i > 0) { V.lastFlip = now; goToPage(i, true); }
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
          ((e.clientX - r.left) / r.width) * V.baseW[idx],
          ((e.clientY - r.top) / r.height) * V.baseH[idx],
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
    // (Annotating, a double click selects a word to mark, as anywhere.)
    const isDbl = !annotTool() && now - lastDownT < 400
      && Math.abs(e.clientX - lastDownX) < 6 && Math.abs(e.clientY - lastDownY) < 6;
    lastDownT = now; lastDownX = e.clientX; lastDownY = e.clientY;
    // (A comment's icon is a button: two quick clicks open it and fold it.)
    const onPage = e.target.closest && !e.target.closest('.annot-note-icon') && e.target.closest('.pdf-page');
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
    } else if (V.loupe) {
      drawLoupe(e);
    }
  });
  const endInteract = (e) => {
    if (panning) { panning = false; el.classList.remove('panning'); }
    if (V.loupe) closeLoupe();
    try { el.releasePointerCapture(e.pointerId); } catch (_) {}
  };
  el.addEventListener('pointerup', endInteract);
  el.addEventListener('pointercancel', endInteract);

  attachTablePick(el);

  // PDF → code selection sync (toggle in Configuración): selecting text in the
  // PDF selects the same word/phrase in the editor source (via SyncTeX + text).
  el.addEventListener('mouseup', (e) => {
    setTimeout(() => {
      // With highlight / underline / strike-through / comment active, a
      // selection becomes that mark instead of being synced to the source.
      const click = e.button === 0 && Math.hypot(e.clientX - lastDownX, e.clientY - lastDownY) < 5 ? e : null;
      if (markupFromSelection(click)) return;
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
    ((rect.left - r.left) / r.width) * V.baseW[idx],
    ((rect.top - r.top) / r.height) * V.baseH[idx],
    text
  );
}
