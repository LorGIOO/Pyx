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

/** An AI failure in words a person understands (the server's own message kept). */
function aiErrorText(e) {
  const m = String((e && e.message) || e || '');
  if (/timeout|timed out|tiempo/i.test(m)) return t('no respondió a tiempo', 'it did not answer in time');
  if (/^40[13]\b/.test(m)) return t(`la clave o el acceso no son válidos (${m.slice(0, 120)})`, `the key or access is not valid (${m.slice(0, 120)})`);
  if (/^404\b/.test(m)) return t(`el modelo o la dirección no existen (${m.slice(0, 120)})`, `the model or address does not exist (${m.slice(0, 120)})`);
  if (/^429\b/.test(m)) return t('el proveedor limitó las peticiones; prueba más tarde', 'the provider is rate-limiting; try later');
  if (/connect|refused|network|fetch|ECONN|dns/i.test(m)) return t(`no se pudo conectar con el modelo (${m.slice(0, 120)})`, `could not reach the model (${m.slice(0, 120)})`);
  return m.slice(0, 200) || t('error desconocido', 'unknown error');
}

const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

/** Ask the chosen model once, without tools; its whole answer. */
async function askModel(system, user, signal) {
  const { chatConfig } = await import('../ai/chat-store.js');
  const c = chatConfig();
  if (!c.base || !c.model) return '';
  const { runTurn } = await import('../ai/chat.js');
  let text = '';
  const messages = [{ role: 'system', content: system }, { role: 'user', content: user }];
  await runTurn({ base: c.base, model: c.model, apiKey: c.key || '', messages, name: 'Word', signal, tools: false, cb: { onText: (x) => { text = x; } } });
  // a server that answered all at once leaves it only in the history
  if (!text) { const last = messages.filter((m) => m.role === 'assistant').pop(); text = (last && last.content) || ''; }
  return text;
}

/** The optional AI review: each formula, table and bibliography entry with
 *  what Word will show for it; the model answers corrected LaTeX only where
 *  the Word version is wrong. The answer is a map the converter reads (a
 *  correction it cannot convert is ignored and the original stays). */
export async function aiReview(review, { signal } = {}) {
  const items = [];
  const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);
  // formulas: the doubtful ones first (nothing shown, LaTeX left in the text), then display ones
  const seen = new Set();
  const maths = review.math.filter((m) => { if (seen.has(m.tex)) return false; seen.add(m.tex); return true; });
  const bad = (m) => !m.shown || /\\[A-Za-z]/.test(m.shown) || /[{}]/.test(m.shown);
  const pick = [...maths.filter(bad), ...maths.filter((m) => !bad(m) && m.display), ...maths.filter((m) => !bad(m) && !m.display && /\\(frac|sqrt|sum|int|left|begin|exp|ln|log|lim|overline|hat|vec|mathbb|operatorname)/.test(m.tex))].slice(0, 60);
  pick.forEach((m, k) => items.push({ id: `M${k + 1}`, key: `m\u0000${m.tex}`, text: `M${k + 1} fórmula${m.display ? ' destacada' : ''}\n  LaTeX: ${clip(m.tex, 600)}\n  Word: ${m.shown == null ? '(no se pudo convertir)' : clip(m.shown, 400)}` }));
  review.tables.slice(0, 15).forEach((tb, k) => {
    const grid = tb.grid ? tb.grid.map((r) => `| ${r.join(' | ')} |`).join('\n    ') : '(no se pudo convertir)';
    items.push({ id: `T${k + 1}`, key: `t\u0000${tb.body}`, text: `T${k + 1} tabla (columnas: ${tb.spec})\n  LaTeX:\n${clip(tb.body, 2500)}\n  Word (filas y celdas):\n    ${clip(grid, 2500)}` });
  });
  review.bib.slice(0, 50).forEach((b, k) => items.push({ id: `B${k + 1}`, key: `b\u0000${b.tex}`, text: `B${k + 1} bibliografía\n  LaTeX: ${clip(b.tex.trim(), 700)}\n  Word: ${clip(b.shown || '', 500)}` }));
  if (!items.length) return null;
  const system = 'Revisas la conversión de un documento LaTeX a Word. Para cada elemento ves su LaTeX y lo que Word mostrará (fórmulas en texto lineal; tablas como filas | celdas |). Busca SOLO errores reales: símbolos o partes que faltan o sobran, LaTeX crudo visible, funciones sin su argumento, fracciones o exponentes mal agrupados, filas o celdas descolocadas, columnas que no cuadran, referencias bibliográficas con caracteres escapados, campos repetidos o formato roto. Si un elemento está bien, no lo menciones. Para cada uno mal, da LaTeX corregido que produzca exactamente lo mismo que el original al compilarse, usando solo órdenes estándar (en fórmulas: el contenido sin $ ni \\[ ; en tablas: el cuerpo del tabular, sin \\begin ni \\end; en bibliografía: la entrada completa tal como empieza). No cambies el contenido ni los números. Responde SOLO con un bloque por elemento corregido, así (sin JSON ni explicaciones):\n### M1\n<LaTeX corregido>\n### T2\n<LaTeX corregido>\nSi todo está bien, responde OK.';
  const answer = await askModel(system, items.map((i) => i.text).join('\n\n'), signal);
  // «### M1» then the corrected LaTeX, up to the next block (fences dropped)
  const byId = new Map(items.map((i) => [i.id, i.key]));
  const out = {};
  const parts = String(answer || '').split(/^\s*#{2,}\s*([MTB]\d+)\s*:?\s*$/m);
  for (let k = 1; k + 1 < parts.length; k += 2) {
    const key = byId.get(parts[k]);
    const latex = parts[k + 1].replace(/^\s*```[a-z]*\s*\n?/i, '').replace(/\n?\s*```\s*$/, '').trim();
    if (key && latex && latex !== 'OK') out[key] = latex;
  }
  return Object.keys(out).length ? out : null;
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
      'Recortando figuras del PDF…': t('preparando las figuras…', 'preparing the figures…'),
      'Compilando las figuras TikZ…': t('compilando las figuras TikZ a alta resolución…', 'compiling the TikZ figures at high resolution…'),
      'Convirtiendo…': t('convirtiendo el texto, las tablas y las fórmulas…', 'converting text, tables and formulas…'),
      'Generando el .docx…': t('generando el .docx…', 'writing the .docx…'),
    };
    const run = (overrides, from, span, review = false, fixes = null) => exportDocx({
      io: appIo(pdfDoc), work, root,
      stem: baseName(pdfPath).replace(/\.pdf$/i, ''),
      project: projectRoot() || dirName(doc.path || pdfPath),
      searchDirs: doc.path ? [dirName(doc.path)] : [],
      signal, overrides, fixes,
      figureDpi: opts.figureDpi || 600,
      options: { includedPdfs: opts.includedPdfs || 'image', pdfDpi: opts.pdfDpi || 300, split: !!opts.split, review },
      onProgress: (m, f) => say(steps[m] || m, from + span * (f ?? 0)),
    });
    let res = await run('', 0.06, ai ? 0.55 : 0.9, ai);
    if (ai) {
      // the AI's two helps — neither stops the export: what fails is a note
      const aiNote = (what, e) => `${what}: ${aiErrorText(e)}`;
      let defs = '', fixes = null;
      if (res.unknown && res.unknown.length) {
        stop();
        say(t(`consultando a la IA (${res.unknown.length} órdenes desconocidas)…`, `asking the AI (${res.unknown.length} unknown commands)…`), 0.62);
        try { defs = await withTimeout(aiOverrides(res.unknown, { signal }), 180000); } catch (e) {
          if (signal && signal.aborted) throw Object.assign(new Error('cancelled'), { cancelled: true });
          res.warnings = [...(res.warnings || []), aiNote(t('La IA no pudo ayudar con las órdenes desconocidas', 'The AI could not help with the unknown commands'), e)];
        }
      }
      if (res.review) {
        stop();
        say(t('la IA revisa fórmulas, tablas y bibliografía…', 'the AI reviews formulas, tables and bibliography…'), 0.68);
        try { fixes = await withTimeout(aiReview(res.review, { signal }), 300000); } catch (e) {
          if (signal && signal.aborted) throw Object.assign(new Error('cancelled'), { cancelled: true });
          res.warnings = [...(res.warnings || []), aiNote(t('La IA no pudo revisar el documento', 'The AI could not review the document'), e)];
        }
      }
      const nFix = fixes ? Object.keys(fixes).length : 0;
      if (defs || nFix) {
        say(t('aplicando lo que propuso la IA…', 'applying what the AI suggested…'), 0.75);
        const again = await run(defs, 0.75, 0.2, false, fixes).catch((e) => { if (e && e.cancelled) throw e; return null; });
        if (again) {
          const notes = [];
          if (defs) { const helped = res.unknown.length - (again.unknown || []).length; notes.push(t(`La IA ayudó con ${Math.max(0, helped)} de ${res.unknown.length} órdenes.`, `The AI helped with ${Math.max(0, helped)} of ${res.unknown.length} commands.`)); }
          if (nFix) notes.push(t(`La IA corrigió ${nFix} elementos (fórmulas, tablas o bibliografía).`, `The AI corrected ${nFix} items (formulas, tables or bibliography).`));
          res = { ...again, warnings: [...(again.warnings || []), ...notes] };
        } else res.warnings = [...(res.warnings || []), t('Lo que propuso la IA no se pudo aplicar: se guarda la conversión sin ella.', 'What the AI suggested could not be applied: the conversion is saved without it.')];
      }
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
