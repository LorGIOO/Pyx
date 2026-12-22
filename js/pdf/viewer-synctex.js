// Links in the PDF and SyncTeX in both directions: from a source line to its spot
// in the PDF, and Ctrl+click in the PDF to the exact source word.
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { openExternal, synctexEdit, pathExists, emitToWindow } from '../core/platform.js';
import { collabHooks } from '../collab/hooks.js';
import { buildPathToSource, sourceOfBuild } from '../compile/build-maps.js';
import { setCurrentPage } from '../solid/stores/previewStore.js';
import { V } from './viewer-state.js';
import { scheduleVisible } from './viewer-nav.js';
import { alive } from './preview.js';
import { pageCount, pageHpx } from './viewer-layout.js';
import { mounted, renderVisible, ensureLayers } from './viewer-render.js';

export function restoreTopAnchor(a) {
  if (!a || !V.container || a.i >= pageCount()) return;
  V.container.scrollTop = V.padTop + V.tops[a.i] + a.frac * pageHpx(a.i);
}

/* ---------- clickable PDF links (TOC, \ref, \url — like TeXstudio) ---------- */
export async function buildLinkLayer(page, vp, content) {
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
  const doc = V.pdfDoc;
  if (!doc) return;
  try {
    const d = typeof dest === 'string' ? await alive(doc, doc.getDestination(dest)) : dest;
    if (!d || d[0] == null) return;
    // d[0] is usually a page Ref ({num, gen}); some producers (xdvipdfmx, the
    // xelatex backend) emit a plain 0-based page NUMBER instead. The official
    // PDF.js viewer handles both — so do we, or TOC clicks die silently.
    const idx = typeof d[0] === 'number' ? d[0] : await alive(doc, doc.getPageIndex(d[0]));
    if (idx < 0 || idx >= pageCount()) return;
    let top = V.tops[idx];
    const kind = d[1] && d[1].name;
    // y is in PDF units measured from the BOTTOM of the page.
    const yPdf = kind === 'XYZ' ? d[3] : (kind === 'FitH' || kind === 'FitBH') ? d[2] : null;
    if (yPdf != null) {
      // Use the DESTINATION page's own height (documents can mix A4/A3,
      // portrait/landscape) — another page's height lands wrong.
      const pageH = V.baseH[idx];
      if (pageH) top += Math.max(0, 1 - yPdf / pageH) * pageHpx(idx) - 8;
    }
    V.container.scrollTop = Math.max(0, V.padTop + top);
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
export async function flashWordOnPage(pageN, yPx, word) {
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
        V.container.querySelectorAll('.pdf-word-flash').forEach((m) => m.remove());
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
  if (!V.pdfDoc || page < 1 || page > pageCount()) return;
  const idx = page - 1;
  const pageH = V.baseH[idx] || 1;
  const frac = Math.max(0, Math.min(1, y / pageH));
  const yPx = frac * pageHpx(idx);
  V.container.scrollTop = Math.max(0, V.padTop + V.tops[idx] + yPx - V.container.clientHeight * 0.4);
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
  if (!V.pdfDoc || !V.container || page < 1 || page > pageCount()) return false;
  const idx = page - 1;
  const pageH = V.baseH[idx] || 1;
  const yDoc = V.padTop + V.tops[idx] + Math.max(0, Math.min(1, y / pageH)) * pageHpx(idx);
  const top = V.container.scrollTop, bottom = top + V.container.clientHeight;
  const margin = Math.min(80, V.container.clientHeight * 0.15);
  if (yDoc >= top + margin && yDoc <= bottom - margin) return false;
  V.container.scrollTop = Math.max(0, yDoc - V.container.clientHeight * 0.4);
  setCurrentPage(page);
  scheduleVisible();
  return true;
}

/* ---------- SyncTeX inverse search: Ctrl+click → exact source word ---------- */
// The word under a point in the text layer (so the jump can land on the EXACT
// clicked word, not just the line — SyncTeX's column is unreliable).
export function wordAtPoint(clientX, clientY) {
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

export async function synctexJump(pageNo, xPt, yPt, word) {
  if (!V.currentPath) return;
  // A collaborator's PDF is the host's: the host looks the spot up.
  if (V.memPdf && V.memPdf.path === V.currentPath && collabHooks.synctexEdit) {
    try { await collabHooks.synctexEdit(pageNo, xPt, yPt, word); } catch (_) { /* no record there */ }
    return;
  }
  try {
    const hit = await synctexResolve(V.currentPath, pageNo, xPt, yPt);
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
  return { ...await sourceOfInput(hit.input), line: hit.line || 1, column: typeof hit.column === 'number' ? hit.column : -1 };
}

/** The source file (.pltx/.tex) of a path SyncTeX reported: { path, wasBuild }. */
export async function sourceOfInput(input) {
  // Keep the separators synctex reported. Rewriting them to backslashes made
  // inverse search a Windows-only feature: on Linux the resulting
  // path never existed, so Ctrl+click in the PDF silently did nothing.
  let p = String(input || '');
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
  return { path: p, wasBuild };
}

/* The selectable text over each page: PDF.js's own TextLayer.
 *
 * It replaced a hand-built layer that positioned one span per text run and
 * then read every span's width back from the DOM to stretch it — a forced
 * layout per page — and that dropped the line breaks: copying a paragraph
 * from the PDF pasted its lines glued together. PDF.js measures with a
 * canvas (no reflow), places each run with the font's real ascent, handles
 * rotated text, and puts a <br> at every end of line. */
export async function buildTextLayer(page, vp, content) {
  const layer = document.createElement('div');
  layer.className = 'pdf-textlayer';
  // PDF.js sizes the layer and its runs as multiples of this variable (the
  // rules that use it are in viewer.css, .pdf-textlayer).
  layer.style.setProperty('--total-scale-factor', String(vp.scale));
  content.appendChild(layer);
  await new pdfjsLib.TextLayer({
    textContentSource: page.streamTextContent(),
    container: layer,
    viewport: vp,
  }).render();
}
