/* «Guardar como → Word»: the active document as a .docx.
 *
 * The exporter (./docx) reads what the last compile left in the working
 * directory — the .build.tex with every \py{} already replaced, the .aux,
 * .toc, .synctex.gz — and the PDF itself, which says how everything looks.
 * So: compile first (only if something changed), then convert, then write.
 * Nothing here depends on a template or a document class. */
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import '../pdf/preview.js'; // sets pdf.js's worker, as the viewer uses it
import { state, activeDoc } from '../core/state.js';
import { readTextFile, readBinaryFile, writeBinaryFile, pathExists, messageDialog } from '../core/platform.js';
import { workingDir, rootBuildFile, projectRoot } from '../compile/build-maps.js';
import { t } from '../core/i18n.js';

const baseName = (p) => String(p || '').split(/[\\/]/).pop();
const dirName = (p) => String(p || '').replace(/[\\/][^\\/]*$/, '');

/** Wait for a compile (this one or one already running) to end. */
async function compiled() {
  const { compileActive } = await import('../compile/compiler.js');
  await compileActive(false);
  for (let k = 0; state.compiling && k < 1200; k++) await new Promise((r) => setTimeout(r, 250));
}

/** A canvas → PNG bytes. */
async function pngOf(canvas) {
  const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}

/** The non-white box of a canvas (a TikZ picture's own extent). */
function inkBox(ctx, w, h) {
  const d = ctx.getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (d[i] < 245 || d[i + 1] < 245 || d[i + 2] < 245) {
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
  }
  return x1 < 0 ? null : { x0, y0, x1: x1 + 1, y1: y1 + 1 };
}

/** Draw part of a PDF page (points, top-left origin) as a PNG. */
async function renderPart(doc, pageNo, r, { trim = true, dpi = 200 } = {}) {
  const page = await doc.getPage(pageNo);
  const s = dpi / 72;
  const pad = trim ? 2 : 0;
  const W = Math.max(1, Math.ceil((r.x1 - r.x0 + 2 * pad) * s));
  const H = Math.max(1, Math.ceil((r.y1 - r.y0 + 2 * pad) * s));
  const vp = page.getViewport({ scale: s, offsetX: -(r.x0 - pad) * s, offsetY: -(r.y0 - pad) * s });
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: trim });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, W, H);
  await page.render({ canvasContext: ctx, canvas, viewport: vp, background: 'white' }).promise;
  let out = canvas;
  let ox = r.x0 - pad, oy = r.y0 - pad;
  if (trim) {
    const b = inkBox(ctx, W, H);
    if (!b) return null;
    const m = Math.round(2 * s);
    const bx0 = Math.max(0, b.x0 - m), by0 = Math.max(0, b.y0 - m);
    const bw = Math.min(W, b.x1 + m) - bx0, bh = Math.min(H, b.y1 + m) - by0;
    out = document.createElement('canvas');
    out.width = bw; out.height = bh;
    out.getContext('2d').drawImage(canvas, bx0, by0, bw, bh, 0, 0, bw, bh);
    ox += bx0 / s; oy += by0 / s;
  }
  // where the piece sits on the page (points), after trimming
  return { bytes: await pngOf(out), w: out.width / s, h: out.height / s, x: ox, y: oy };
}

export const openPdf = (bytes) => pdfjsLib.getDocument({ data: bytes, isEvalSupported: false, fontExtraProperties: true }).promise;

async function gunzip(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).text();
}

/** The adapter the exporter reads the disk and the PDF through. */
export function appIo(pdfDoc) {
  const io = {
    readText: async (p) => ((await pathExists(p)) ? readTextFile(p) : null),
    readBinary: async (p) => ((await pathExists(p)) ? readBinaryFile(p) : null),
    pdf: pdfDoc ? { doc: pdfDoc, OPS: pdfjsLib.OPS } : null,
    gunzip,
    renderRegion: (page, r, o = {}) => renderPart(pdfDoc, page, r, { trim: o.trim !== false && !r.whole, dpi: r.whole ? 150 : 200 }),
    // an image that is itself a PDF (a plot, a drawing): its first page
    renderPdfFile: async (path, page = 1) => {
      const bytes = await io.readBinary(path);
      if (!bytes) return null;
      const d = await openPdf(bytes);
      try {
        if (page > d.numPages) return null;
        const pg = await d.getPage(page);
        const v = pg.getViewport({ scale: 1 });
        const r = await renderPart(d, page, { x0: 0, y0: 0, x1: v.width, y1: v.height }, { trim: false, dpi: 200 });
        return r && { ...r, pages: d.numPages };
      } finally { d.destroy(); }
    },
  };
  return io;
}

/** Export the active document to `target` (.docx). Answers true when written. */
export async function exportActiveToWord(target) {
  const doc = activeDoc();
  if (!doc || doc.kind || !target) return false;
  let pdfDoc = null;
  try {
    state.exportStatus = t('Word: compilando…', 'Word: compiling…');
    await compiled();
    const pdfPath = state.lastPdfPath;
    const work = workingDir() || dirName(pdfPath);
    const root = rootBuildFile();
    if (!pdfPath || !root || !(await pathExists(pdfPath))) {
      await messageDialog(t('No hay PDF de este documento: corrige los errores de compilación y vuelve a intentarlo.',
        'This document has no PDF: fix the compile errors and try again.'), { kind: 'error', title: 'Word' });
      return false;
    }
    state.exportStatus = t('Word: leyendo el PDF…', 'Word: reading the PDF…');
    pdfDoc = await openPdf(await readBinaryFile(pdfPath));
    const { exportDocx } = await import('./docx/index.js');
    const steps = {
      'Leyendo el proyecto…': t('Word: leyendo el proyecto…', 'Word: reading the project…'),
      'Leyendo las imágenes…': t('Word: imágenes…', 'Word: images…'),
      'Recortando figuras del PDF…': t('Word: figuras…', 'Word: figures…'),
      'Convirtiendo…': t('Word: convirtiendo…', 'Word: converting…'),
      'Generando el .docx…': t('Word: guardando…', 'Word: saving…'),
    };
    const res = await exportDocx({
      io: appIo(pdfDoc), work, root,
      stem: baseName(pdfPath).replace(/\.pdf$/i, ''),
      project: projectRoot() || dirName(doc.path || pdfPath),
      searchDirs: doc.path ? [dirName(doc.path)] : [],
      onProgress: (m) => { state.exportStatus = steps[m] || `Word: ${m}`; },
    });
    await writeBinaryFile(target, res.bytes);
    state.exportStatus = '';
    const warn = [...new Set(res.warnings || [])];
    if (warn.length) {
      await messageDialog(`${t('Guardado en Word con avisos:', 'Saved as Word, with notes:')}\n\n• ${warn.slice(0, 8).join('\n• ')}${warn.length > 8 ? '\n…' : ''}`,
        { kind: 'warning', title: 'Word' });
    }
    return true;
  } catch (e) {
    console.error(e);
    await messageDialog(`${t('No se pudo exportar a Word', 'Could not export to Word')}: ${e && e.message ? e.message : e}`, { kind: 'error', title: 'Word' });
    return false;
  } finally {
    state.exportStatus = '';
    if (pdfDoc) pdfDoc.destroy();
  }
}
