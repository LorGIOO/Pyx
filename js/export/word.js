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

/** The optional AI help: what the conversion did not understand, sent to the
 *  model the person chose (local or a provider) to get simpler LaTeX
 *  equivalents. Only definitions come back, and the converter reads them like
 *  any others: an answer it cannot use changes nothing. */
export async function aiOverrides(unknown, { signal, onText } = {}) {
  if (!unknown || !unknown.length) return '';
  const { chatConfig } = await import('../ai/chat-store.js');
  const c = chatConfig();
  if (!c.base || !c.model) return '';
  const { runTurn } = await import('../ai/chat.js');
  const list = unknown.slice(0, 25).map((u) => `- ${u.env ? `entorno ${u.name}` : `\\${u.name}`} (${u.count}×)\n  uso: ${u.sample}${u.def ? `\n  definición: ${u.def.slice(0, 300)}` : ''}`).join('\n');
  const messages = [
    { role: 'system', content: 'Eres un experto en LaTeX. Un conversor de LaTeX a Word no conoce algunas órdenes. Para cada una escribe una definición equivalente que use solo LaTeX estándar (\\textbf, \\textit, \\textcolor, \\colorbox, \\fbox, \\section, \\par, tabular, itemize…), que produzca el mismo texto visible y un aspecto parecido. Para órdenes que no muestran nada, defínelas vacías con sus argumentos. Responde SOLO con un bloque ```latex con \\providecommand / \\renewcommand / \\newenvironment, sin explicaciones.' },
    { role: 'user', content: `Órdenes y entornos desconocidos:\n${list}` },
  ];
  let text = '';
  await runTurn({ base: c.base, model: c.model, apiKey: c.key || '', messages, name: 'Word', signal, tools: false, cb: { onText: (t) => { text = t; if (onText) onText(t); } } });
  const m = /```(?:latex|tex)?\s*([\s\S]*?)```/.exec(text);
  const body = (m ? m[1] : text).trim();
  // only definitions: anything else in the answer is dropped
  const defs = [];
  const src = body.split('\n');
  let cur = '', depth = 0;
  for (const line of src) {
    if (!cur && !/^\s*\\(newcommand|renewcommand|providecommand|newenvironment|renewenvironment|def|NewDocumentCommand|RenewDocumentCommand)\b/.test(line)) continue;
    cur += `${line}\n`;
    for (const ch of line.replace(/\\[{}]/g, '')) { if (ch === '{') depth++; else if (ch === '}') depth--; }
    if (depth <= 0) { defs.push(cur.replace(/\\newcommand\b/g, '\\providecommand').replace(/\\(re)?newenvironment\b/g, '\\newenvironment')); cur = ''; depth = 0; }
  }
  // \providecommand would not replace a package's: these are unknown, so define them outright
  return defs.join('').replace(/\\providecommand/g, '\\renewcommand');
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
  let pdfDoc = null;
  try {
    say(t('compilando…', 'compiling…'), 0.01);
    await compiled();
    stop();
    const pdfPath = state.lastPdfPath;
    const work = workingDir() || dirName(pdfPath);
    const root = rootBuildFile();
    if (!pdfPath || !root || !(await pathExists(pdfPath))) {
      const msg = t('No hay PDF de este documento: corrige los errores de compilación y vuelve a intentarlo.', 'This document has no PDF: fix the compile errors and try again.');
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
      'Recortando figuras del PDF…': t('recortando figuras del PDF…', 'cutting figures from the PDF…'),
      'Convirtiendo…': t('convirtiendo el texto, las tablas y las fórmulas…', 'converting text, tables and formulas…'),
      'Generando el .docx…': t('generando el .docx…', 'writing the .docx…'),
    };
    const run = (overrides, from, span) => exportDocx({
      io: appIo(pdfDoc), work, root,
      stem: baseName(pdfPath).replace(/\.pdf$/i, ''),
      project: projectRoot() || dirName(doc.path || pdfPath),
      searchDirs: doc.path ? [dirName(doc.path)] : [],
      signal, overrides,
      onProgress: (m, f) => say(steps[m] || m, from + span * (f ?? 0)),
    });
    let res = await run('', 0.06, ai ? 0.6 : 0.9);
    if (ai && res.unknown && res.unknown.length) {
      stop();
      say(t(`consultando a la IA (${res.unknown.length} órdenes desconocidas)…`, `asking the AI (${res.unknown.length} unknown commands)…`), 0.68);
      let defs = '';
      try { defs = await aiOverrides(res.unknown, { signal }); } catch (e) {
        if (signal && signal.aborted) throw Object.assign(new Error('cancelled'), { cancelled: true });
        res.warnings = [...(res.warnings || []), `${t('La IA no respondió', 'The AI did not answer')}: ${e && e.message ? e.message : e}`];
      }
      if (defs) {
        const again = await run(defs, 0.75, 0.2).catch((e) => { if (e && e.cancelled) throw e; return null; });
        if (again) {
          const helped = res.unknown.length - (again.unknown || []).length;
          res = { ...again, warnings: [...(again.warnings || []), t(`La IA ayudó con ${Math.max(0, helped)} de ${res.unknown.length} órdenes.`, `The AI helped with ${Math.max(0, helped)} of ${res.unknown.length} commands.`)] };
        }
      }
    }
    stop();
    say(t('guardando…', 'saving…'), 0.97);
    await writeBinaryFile(target, res.bytes);
    state.exportStatus = '';
    const warn = [...new Set(res.warnings || [])];
    if (quiet) return { ok: true, warnings: warn, unknown: res.unknown || [] };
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
    if (pdfDoc) pdfDoc.destroy();
  }
}
