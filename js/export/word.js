/* «Guardar como → Word»: the active document as a .docx.
 *
 * The exporter (./docx) reads what the last compile left in the working
 * directory — the .build.tex with every \py{} already replaced, the .aux,
 * .toc, .synctex.gz — and the PDF itself, which says how everything looks.
 * So: compile first (only if something changed), then convert, then write.
 * Nothing here depends on a template or a document class. */
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import '../pdf/preview.js'; // sets pdf.js's worker, as the viewer uses it
import { destroyPdf } from '../pdf/pdf-release.js';
import { state, activeDoc } from '../core/state.js';
import { readTextFile, readBinaryFile, writeBinaryFile, writeTextFile, pathExists, messageDialog, compileLatex } from '../core/platform.js';
import { joinPath } from '../core/paths.js';
import { workingDir, rootBuildFile, projectRoot } from '../compile/build-maps.js';
import { t } from '../core/i18n.js';

const baseName = (p) => String(p || '').split(/[\\/]/).pop();
const dirName = (p) => String(p || '').replace(/[\\/][^\\/]*$/, '');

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
    // the document's drawings compiled apart (preview package): a PDF with one
    // tight page per drawing, rendered at the resolution asked for
    compileFigures: async (src, job) => {
      const { lastBuildInfo } = await import('../compile/compiler.js');
      const b = lastBuildInfo();
      if (!b) return null;
      const dir = dirName(b.buildPath);
      const texPath = joinPath(dir, `${job}.build.tex`);
      await writeTextFile(texPath, src);
      // its references read from the document's own .aux
      try {
        const aux = await readTextFile(joinPath(dir, `${b.stem}.aux`));
        if (aux) await writeTextFile(joinPath(dir, `${job}.aux`), aux);
      } catch (_) { /* no .aux: the drawings rarely need one */ }
      const res = await compileLatex(texPath, b.cwd, b.engine, 1, job, b.searchDirs, false, false, false, 0, true);
      const pdfPath = (res && res.pdf_path) || joinPath(dir, `${job}.pdf`);
      if (!(await pathExists(pdfPath))) return null;
      const d = await openPdf(await readBinaryFile(pdfPath));
      return {
        count: d.numPages,
        size: async (p) => { const v = (await d.getPage(p)).getViewport({ scale: 1 }); return { w: v.width, h: v.height }; },
        // what it prints (to check it is the PDF's own drawing, same data)
        close: () => destroyPdf(d),
        text: async (p) => (await (await d.getPage(p)).getTextContent()).items.map((i) => i.str).join(' '),
        render: async (p, dpi) => {
          const v = (await d.getPage(p)).getViewport({ scale: 1 });
          return renderPart(d, p, { x0: 0, y0: 0, x1: v.width, y1: v.height }, { trim: true, dpi });
        },
      };
    },
    // a font Pyx ships (the maths typeface the .docx carries)
    fontBytes: async (name) => {
      const { resolveResource } = await import('@tauri-apps/api/path');
      return io.readBinary(await resolveResource(`fonts/${name}`));
    },
    renderRegion: (page, r, o = {}) => renderPart(pdfDoc, page, r, { trim: o.trim !== false && !r.whole, dpi: o.dpi || (r.whole ? 150 : 200) }),
    // an image that is itself a PDF (a plot, a drawing): its first page
    renderPdfFile: async (path, page = 1, dpi = 200) => {
      const bytes = await io.readBinary(path);
      if (!bytes) return null;
      const d = await openPdf(bytes);
      try {
        if (page > d.numPages) return null;
        const pg = await d.getPage(page);
        const v = pg.getViewport({ scale: 1 });
        const r = await renderPart(d, page, { x0: 0, y0: 0, x1: v.width, y1: v.height }, { trim: false, dpi });
        return r && { ...r, pages: d.numPages };
      } finally { destroyPdf(d); }
    },
  };
  return io;
}

/** Export the active document to `target` (.docx). Answers true when written.
 *  opts: { onStep(label, fraction), signal (AbortSignal), ai (use the AI help) }.
 *  Without onStep the status bar shows the steps and the warnings come as a
 *  message (the menu's quick path). */
export async function exportActiveToWord(target, opts = {}) {
  const doc = activeDoc();
  if (!doc || doc.kind || !target) return false;
  const { signal = null, ai = false } = opts;
  const quiet = !!opts.onStep;
  const say = (label, frac) => {
    state.exportStatus = `Word: ${label}`;
    if (opts.onStep) opts.onStep(label, frac);
  };
  const stop = () => { if (signal && signal.aborted) { const e = new Error('cancelled'); e.cancelled = true; throw e; } };
  let pdfDoc = null, improving = false;
  try {
    say(t('compilando…', 'compiling…'), 0.01);
    const { compiledPdf } = await import('../compile/compiler.js');
    const { pdf: pdfPath, failed } = await compiledPdf(signal);
    stop();
    const work = workingDir() || dirName(pdfPath);
    const root = rootBuildFile();
    if (!pdfPath || !root) {
      const msg = t('No hay PDF de este documento: corrige los errores de compilación y vuelve a intentarlo.', 'This document has no PDF: fix the compile errors and try again.')
        + (failed ? `\n\n${failed}` : '');
      if (quiet) throw new Error(msg);
      await messageDialog(msg, { kind: 'error', title: 'Word' });
      return false;
    }
    say(t('leyendo el PDF…', 'reading the PDF…'), 0.05);
    pdfDoc = await openPdf(await readBinaryFile(pdfPath));
    const { exportDocx } = await import('./docx/index.js');
    const steps = {
      'Leyendo el proyecto…': t('leyendo el proyecto…', 'reading the project…'),
      'Midiendo el PDF…': t('midiendo el PDF (letras, tamaños, colores)…', 'measuring the PDF (fonts, sizes, colours)…'),
      'Leyendo las imágenes…': t('leyendo las imágenes…', 'reading the images…'),
      'Recortando figuras del PDF…': t('preparando las figuras…', 'preparing the figures…'),
      'Compilando las figuras TikZ…': t('compilando las figuras TikZ a alta resolución…', 'compiling the TikZ figures at high resolution…'),
      'Convirtiendo…': t('convirtiendo el texto, las tablas y las fórmulas…', 'converting text, tables and formulas…'),
      'Generando el .docx…': t('generando el .docx…', 'writing the .docx…'),
    };
    let res = await exportDocx({
      io: appIo(pdfDoc), work, root,
      stem: baseName(pdfPath).replace(/\.pdf$/i, ''),
      project: projectRoot() || dirName(doc.path || pdfPath),
      searchDirs: doc.path ? [dirName(doc.path)] : [],
      signal,
      figureDpi: opts.figureDpi || 600,
      options: { includedPdfs: opts.includedPdfs || 'image', pdfDpi: opts.pdfDpi || 300, split: !!opts.split, review: ai },
      onProgress: (m, f) => { if (!improving) say(steps[m] || m, 0.06 + (ai ? 0.55 : 0.9) * (f ?? 0)); },
    });
    if (ai) {
      improving = true;
      const { improveWithAi, askModel } = await import('./word-ai.js');
      res = await improveWithAi(res, { ask: askModel, signal, say });
    }
    stop();
    say(t('guardando…', 'saving…'), 0.97);
    const saved = [];
    if (res.files && res.files.length > 1) {
      // one .docx per part, next to the name chosen: «Informe - capitulo1.docx»
      const base = target.replace(/\.docx$/i, '');
      for (const f of res.files) {
        const p = f.main ? target : `${base} - ${f.name}.docx`;
        await writeBinaryFile(p, f.bytes);
        saved.push(p);
      }
    } else {
      await writeBinaryFile(target, res.bytes);
      saved.push(target);
    }
    state.exportStatus = '';
    const warn = [...new Set(res.warnings || [])];
    if (failed) warn.unshift(t(`El documento no compila ahora (${failed}): el aspecto se ha medido en el último PDF que salió bien. Corrígelo y vuelve a exportar.`, `The document does not compile now (${failed}): the look was measured on the last good PDF. Fix it and export again.`));
    if (quiet) return { ok: true, warnings: warn, unknown: res.unknown || [], saved };
    if (warn.length) {
      await messageDialog(`${t('Guardado en Word con avisos:', 'Saved as Word, with notes:')}\n\n• ${warn.slice(0, 8).join('\n• ')}${warn.length > 8 ? '\n…' : ''}`,
        { kind: 'warning', title: 'Word' });
    }
    return true;
  } catch (e) {
    if (quiet) throw e;
    if (e && e.cancelled) return false;
    console.error(e);
    await messageDialog(`${t('No se pudo exportar a Word', 'Could not export to Word')}: ${e && e.message ? e.message : e}`, { kind: 'error', title: 'Word' });
    return false;
  } finally {
    state.exportStatus = '';
    destroyPdf(pdfDoc);
  }
}
