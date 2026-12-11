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
import { reviewFaults } from './docx/review-check.js';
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

/** The AI review, «the export's eyes»: the items the code could not get
 *  right, each with what the compiled PDF prints (the reference), its LaTeX,
 *  what Word shows and the faults found. The model answers equivalent LaTeX
 *  for the ones it can fix; `tried` holds earlier attempts that did not work
 *  (key → { latex, shown }) so it does not repeat them. Answers { key: latex }
 *  or null. */
export async function aiReview(review, { signal, tried = {} } = {}) {
  const clip = (s, n) => { s = String(s ?? ''); return s.length > n ? `${s.slice(0, n)}…` : s; };
  const bad = [...reviewFaults(review).values()].filter((x) => x.score > 0);
  const pick = [...bad.filter((x) => x.kind === 'T').slice(0, 15), ...bad.filter((x) => x.kind === 'M').slice(0, 40), ...bad.filter((x) => x.kind === 'B').slice(0, 30)];
  if (!pick.length) return null;
  const n = { M: 0, T: 0, B: 0 };
  const items = pick.map((x) => {
    const id = `${x.kind}${++n[x.kind]}`;
    const what = x.kind === 'M' ? `fórmula${x.display ? ' destacada' : ''}` : x.kind === 'T' ? `tabla (columnas: ${x.spec})` : 'entrada de bibliografía';
    const word = x.kind === 'T'
      ? (x.grid ? x.grid.map((r) => `| ${r.join(' | ')} |`).join('\n    ') : '(no se pudo convertir)')
      : (x.shown == null ? '(no se pudo convertir)' : x.shown);
    const lines = [`### ${id} ${what}`];
    if (x.pdf) lines.push(`PDF (correcto):\n    ${clip(x.pdf, 1500).replace(/\n/g, '\n    ')}`);
    lines.push(`LaTeX:\n    ${clip(x.body, x.kind === 'T' ? 2500 : 700).trim().replace(/\n/g, '\n    ')}`);
    lines.push(`Word:\n    ${clip(word, 2000)}`);
    lines.push(`Fallos: ${x.miss.join('; ')}`);
    const prev = tried[x.key];
    if (prev) lines.push(`Ya se probó este LaTeX y no sirvió (Word mostró «${clip(prev.shown ?? '', 300)}»):\n    ${clip(prev.latex, 800)}`);
    return { id, key: x.key, text: lines.join('\n') };
  });
  const system = [
    'Eres los ojos de una exportación de LaTeX a Word. El PDF compilado es la referencia: Word debe mostrar lo mismo.',
    'Cada elemento trae lo que imprime el PDF (si se encontró), su LaTeX, lo que sale en Word y los fallos que vio el programa.',
    'Para cada elemento escribe un LaTeX equivalente, con órdenes estándar (amsmath, tabular, \\multicolumn, \\textbf…), que el conversor entienda y que dé lo que imprime el PDF.',
    'Reglas: no cambies textos, números ni unidades; quita las macros propias sustituyéndolas por lo que producen; fórmula = solo su contenido, sin $ ni \\[ ; tabla = solo el cuerpo del tabular, sin \\begin ni \\end, una fila por línea terminada en \\\\ ; bibliografía = la entrada completa tal como empieza.',
    'Responde SOLO así, un bloque por elemento que sepas corregir, sin explicaciones ni ```:',
    '### T1', '<LaTeX>', '### M3', '<LaTeX>',
    'Si no sabes corregir uno, no lo pongas.',
  ].join('\n');
  const answer = await askModel(system, items.map((i) => i.text).join('\n\n'), signal);
  // «### M1» then the corrected LaTeX, up to the next block (fences dropped)
  const byId = new Map(items.map((i) => [i.id, i.key]));
  const out = {};
  const parts = String(answer || '').split(/^\s*#{2,}\s*([MTB]\d+)\b[^\n]*$/m);
  for (let k = 1; k + 1 < parts.length; k += 2) {
    const key = byId.get(parts[k]);
    let latex = parts[k + 1].replace(/^\s*```[a-z]*\s*\n?/i, '').replace(/\n?\s*```\s*$/, '').trim();
    if (key && key.startsWith('m')) latex = latex.replace(/^\$+|\$+$/g, '').replace(/^\\\[|\\\]$/g, '').trim();
    if (key && latex && latex !== 'OK' && latex !== key.slice(2)) out[key] = latex;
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
      let defs = '';
      const unknown0 = (res.unknown || []).length;
      if (res.unknown && res.unknown.length) {
        stop();
        say(t(`consultando a la IA (${res.unknown.length} órdenes desconocidas)…`, `asking the AI (${res.unknown.length} unknown commands)…`), 0.62);
        try { defs = await withTimeout(aiOverrides(res.unknown, { signal }), 180000); } catch (e) {
          if (signal && signal.aborted) throw Object.assign(new Error('cancelled'), { cancelled: true });
          res.warnings = [...(res.warnings || []), aiNote(t('La IA no pudo ayudar con las órdenes desconocidas', 'The AI could not help with the unknown commands'), e)];
        }
      }
      // the review: the code checks each formula, table and bibliography entry
      // against the PDF; the AI sees only what is wrong, and each of its
      // corrections is checked again and kept only if Word then matches better
      let fixes = {}, kept = 0, rounds = 0, applied = null;
      const tried = {};
      let faults = reviewFaults(res.review);
      const wrong = () => [...faults.values()].filter((x) => x.score > 0);
      const nWrong0 = wrong().length;
      for (let round = 0; round < 2 && res.review && wrong().length; round++) {
        stop();
        say(t(`la IA revisa ${wrong().length} elementos que no coinciden con el PDF (ronda ${round + 1})…`, `the AI reviews ${wrong().length} items that do not match the PDF (round ${round + 1})…`), 0.66 + round * 0.1);
        let got = null;
        try { got = await withTimeout(aiReview(res.review, { signal, tried }), 300000); } catch (e) {
          if (signal && signal.aborted) throw Object.assign(new Error('cancelled'), { cancelled: true });
          res.warnings = [...(res.warnings || []), aiNote(t('La IA no pudo revisar el documento', 'The AI could not review the document'), e)];
          break;
        }
        if (!got) break;
        rounds++;
        const trial = { ...fixes, ...got };
        say(t('comprobando con el PDF lo que corrigió la IA…', 'checking the AI corrections against the PDF…'), 0.7 + round * 0.1);
        const again = await run(defs, 0.7 + round * 0.1, 0.08, true, trial).catch((e) => { if (e && e.cancelled) throw e; return null; });
        if (!again) break;
        const now = reviewFaults(again.review);
        // a correction stays only when its item has fewer faults than before
        const drop = [];
        for (const [key, latex] of Object.entries(got)) {
          const before = faults.get(key), after = now.get(key);
          if (!before || !after || after.score >= before.score) { drop.push(key); tried[key] = { latex, shown: after ? (after.shown ?? (after.grid || []).map((r) => r.join(' | ')).join(' / ')) : null }; }
        }
        for (const k of drop) delete trial[k];
        fixes = trial;
        kept = Object.keys(fixes).length;
        if (drop.length) {
          // the result without the corrections that did not help
          const clean = kept ? await run(defs, 0.7 + round * 0.1, 0.08, true, fixes).catch((e) => { if (e && e.cancelled) throw e; return null; }) : null;
          if (clean) { res = { ...clean, warnings: [...(clean.warnings || [])] }; faults = reviewFaults(clean.review); applied = fixes; }
          else if (!kept) { faults = reviewFaults(res.review); }
        } else { res = { ...again, warnings: [...(again.warnings || [])] }; faults = now; applied = fixes; }
      }
      const nFix = applied ? Object.keys(applied).length : 0;
      if (defs && !applied) {
        say(t('aplicando lo que propuso la IA…', 'applying what the AI suggested…'), 0.88);
        const again = await run(defs, 0.88, 0.08, true, null).catch((e) => { if (e && e.cancelled) throw e; return null; });
        if (again) { res = { ...again, warnings: [...(again.warnings || [])] }; faults = reviewFaults(again.review); }
        else res.warnings = [...(res.warnings || []), t('Lo que propuso la IA no se pudo aplicar: se guarda la conversión sin ella.', 'What the AI suggested could not be applied: the conversion is saved without it.')];
      }
      const notes = [];
      if (defs) { const helped = unknown0 - (res.unknown || []).length; notes.push(t(`La IA ayudó con ${Math.max(0, helped)} de ${unknown0} órdenes.`, `The AI helped with ${Math.max(0, helped)} of ${unknown0} commands.`)); }
      if (nWrong0 === 0) notes.push(t('Comprobado con el PDF: fórmulas, tablas y bibliografía coinciden.', 'Checked against the PDF: formulas, tables and bibliography match.'));
      else {
        if (rounds) notes.push(t(`La IA corrigió ${nFix} de ${nWrong0} elementos que no coincidían con el PDF (cada corrección comprobada).`, `The AI fixed ${nFix} of ${nWrong0} items that did not match the PDF (each fix checked).`));
        const left = wrong();
        if (left.length) {
          const name = (x) => (x.kind === 'M' ? t('fórmula', 'formula') : x.kind === 'T' ? t('tabla', 'table') : t('bibliografía', 'bibliography')) + ` «${String(x.body).replace(/\s+/g, ' ').trim().slice(0, 50)}»: ${x.miss[0]}`;
          notes.push(t(`Siguen sin coincidir con el PDF ${left.length}: `, `Still different from the PDF, ${left.length}: `) + left.slice(0, 4).map(name).join(' · ') + (left.length > 4 ? ' …' : ''));
        }
      }
      res.warnings = [...(res.warnings || []), ...notes];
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
