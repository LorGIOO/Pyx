/* LaTeX project → .docx. The entry point.
 *
 *   exportDocx({ io, work, root, stem, project, searchDirs }) → { bytes, warnings, redo }
 *
 * `work` is the folder LaTeX compiled in (Pyx's working directory), `root` the
 * compiled root file relative to it (`<name>.build.tex`, every \py{} already
 * replaced by its value), `stem` the job name (`<stem>.pdf`, `.aux`, `.toc`…),
 * `project` the user's folder. `io` reaches the disk and the PDF renderer:
 *   readText(path) → string|null          readBinary(path) → Uint8Array|null
 *   pdf: { doc, OPS } | null               (a pdf.js document and its OPS)
 *   gunzip(bytes) → string                 (for the .synctex.gz)
 *   renderRegion(page, {x0,y0,x1,y1}) → { bytes, w, h } | null   (PNG, points; trimmed)
 *   renderPdfFile(path, page = 1, dpi) → { bytes, w, h, pages } | null (a page of a PDF file)
 * Everything is read first; the conversion itself is synchronous. */
import { Converter } from './convert.js';
import './h-text.js';
import './h-structure.js';
import './h-math.js';
import './h-lists.js';
import './h-floats.js';
import './h-images.js';
import './h-tables.js';
import './h-tblr.js';
import { plainSlides, slidesOn } from './h-beamer.js';
import './h-refs.js';
import './h-verbatim.js';
import { CROP_ENVS } from './h-floats.js';
import { parseBiblatexBbl } from './h-refs.js';
import { COVER } from './h-structure.js';
import { parseAux, parseContents } from './aux-file.js';
import { PdfIndex } from './measure.js';
import { probePdf } from './pdf-probe.js';
import { Macros } from './macros.js';
import { Colors } from './colors.js';
import { defaultNames, wordLang } from './symbols.js';
import { buildStyles } from './styles.js';
import { buildDocx } from './ooxml.js';
import { parseSynctex, regionFor, pageBoxes, tableGrids } from './synctex.js';
import { stripComments, Src } from './reader.js';
import { readGroups, commandsIn, pdfPagesSpec, imageKey } from './tex-util.js';

/* ---------- paths ---------- */
const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/\.(?=\/)/g, '').replace(/^\.\//, '');
const dirOf = (p) => { const s = norm(p); const i = s.lastIndexOf('/'); return i < 0 ? '' : s.slice(0, i); };
const isAbs = (p) => /^([A-Za-z]:)?\//.test(norm(p));
function join(a, b) {
  b = norm(b);
  if (!a || isAbs(b)) return b;
  const parts = `${norm(a).replace(/\/+$/, '')}/${b}`.split('/');
  const out = [];
  for (const s of parts) {
    if (s === '..' && out.length && out[out.length - 1] !== '..' && !/^[A-Za-z]:$/.test(out[out.length - 1])) out.pop();
    else if (s !== '.') out.push(s);
  }
  return out.join('/');
}
const unique = (a) => [...new Set(a.filter((x) => x != null).map(norm))];

/* ---------- the preamble ---------- */
/** \cmd[opt]{arg} occurrences in the (comment-free) text. */
function commands(text, name) {
  const out = [];
  const re = new RegExp(`\\\\${name}\\*?\\s*(\\[[^\\]]*\\])?\\s*\\{`, 'g');
  let m;
  while ((m = re.exec(text))) {
    const r = readGroups(text, m.index + m[0].length - 1, 1);
    if (!r) continue;
    out.push({ opt: m[1] ? m[1].slice(1, -1) : '', arg: r.args[0], at: m.index, end: r.end });
  }
  return out;
}

/** Every `\input`, `\import`… of a (comment-free) text: { name, moves, root, at, end }.
 *  `moves`: what the file puts in is looked for in its own folder (import,
 *  subfiles); `root`: named from the document's folder, not from here. */
function* inputsOf(t) {
  const re = /\\(input|include|subfile|subfileinclude|InputIfFileExists|IfFileExists|verbatiminput|VerbatimInput|lstinputlisting|inputminted)\*?\s*(?:\[[^\]]*\]\s*)?\{([^{}]*)\}(?:\s*\{([^{}]*)\})?|\\(sub)?(?:import|(?:input|include)from)\*?\s*\{([^{}]*)\}\s*\{([^{}]*)\}|\\input\s+(?:"([^"]+)"|([^\s{}\\%]+))/g;
  for (const m of t.matchAll(re)) {
    const at = m.index;
    if (m[6] !== undefined) yield { name: `${m[5].trim().replace(/\/?$/, '/')}${m[6].trim()}`, moves: true, root: !m[4], at, end: at + m[0].length };
    else if (m[1]) yield { name: (m[1] === 'inputminted' ? m[3] || '' : m[2]).trim(), moves: /^subfile/.test(m[1]), at, end: m[1] === 'input' ? at + m[0].indexOf('}') + 1 : at + m[0].length, plain: m[1] === 'input' };
    else yield { name: m[7] || m[8], at, end: at + m[0].length, plain: true };
  }
}

/** The class and packages a set of texts loads, class files included. */
function readPreamble(texts) {
  const doc = { cls: 'article', opts: '', pkgs: new Map() };
  const pkgs = doc.pkgs;
  const add = (names, opt) => { for (const n of names.split(',').map((s) => s.trim()).filter(Boolean)) pkgs.set(n, [pkgs.get(n), opt].filter(Boolean).join(',')); };
  for (const t of texts) {
    // (a class built on another: the last one loaded is the standard one)
    for (const c of [...commands(t, 'documentclass'), ...commands(t, 'LoadClass'), ...commands(t, 'LoadClassWithOptions')]) { doc.cls = c.arg.trim(); doc.opts = [doc.opts, c.opt].filter(Boolean).join(','); }
    for (const n of ['usepackage', 'RequirePackage', 'RequirePackageWithOptions']) for (const c of commands(t, n)) add(c.arg, c.opt);
    for (const m of t.matchAll(/\PassOptionsToPackage\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g)) add(m[2], m[1]);
  }
  return doc;
}

function languageOf(doc, t, auxLang) {
  if (auxLang) return auxLang;
  const poly = /\\setmainlanguage\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/.exec(t);
  if (poly) return poly[1].trim();
  const opts = [doc.pkgs.get('babel') || '', doc.opts].join(',').split(',').map((s) => s.trim()).filter((s) => /^[a-zA-Z]+$/.test(s));
  const langs = opts.filter((s) => s in LANGS);
  return langs.length ? langs[langs.length - 1] : 'english';
}
const LANGS = Object.fromEntries('spanish mexican english american USenglish british UKenglish french german ngerman italian portuguese brazilian catalan galician basque dutch polish russian swedish'.split(' ').map((k) => [k, 1]));

/* ---------- reading the tree ---------- */
/** The running header as Word's: its lines as text (with the look they had),
 *  aligned as on the page, and the pictures beside them (a logo, a rule) cut
 *  from the PDF and placed where they stood. */
async function runningHeader(pdf, conv, io) {
  // lines the document's text already accounts for (a «Chapter 1» label high on its page) are not a header
  const known = new Set(Object.values(conv.measured).flat().map((m) => m && m.line).filter(Boolean));
  const h = pdf.runningHeader(known);
  if (!h) return null;
  const g = pdf.geometry;
  const mid = (g.left + g.right) / 2;
  const body = { family: conv.bodyFamily, size: conv.bodySize };
  const paras = h.lines.map((l) => {
    const st = pdf.styleAt({ line: l, at: 0 });
    const f = {};
    if (st.family && st.family !== body.family) f.font = st.family;
    if (st.size) f.size = st.size;
    if (st.bold) f.b = true;
    if (st.italic) f.i = true;
    if (st.color && !/^#?0{6}$/i.test(st.color)) f.color = st.color;
    const c = (l.x0 + l.x1) / 2;
    const jc = Math.abs(c - mid) < 10 ? 'center' : Math.abs(l.x1 - g.right) < 6 && l.x0 > mid - 20 ? 'right' : 'left';
    const p = { jc, runs: [{ t: 'text', text: l.text, f }] };
    if (jc === 'left' && l.x0 - g.left > 3) p.tabs = [{ val: 'left', pos: l.x0 - g.left }], p.runs.unshift({ t: 'tab' });
    return p;
  });
  // what is drawn beside the text: cut from the page (empty pieces come back null)
  const images = [];
  if (io.renderRegion) {
    const xs0 = Math.min(...h.lines.map((l) => l.x0)), xs1 = Math.max(...h.lines.map((l) => l.x1));
    const top = 0, bottom = Math.max(h.y1 + 4, g.top - 4);
    const parts = [{ x0: 0, y0: top, x1: xs0 - 3, y1: bottom }, { x0: xs1 + 3, y0: top, x1: g.w, y1: bottom }].filter((r) => r.x1 - r.x0 > 12);
    for (const r of parts) {
      const c = await io.renderRegion(h.page, r).catch(() => null);
      if (!c || !c.bytes) continue;
      const m = conv.addMedia(c.bytes, 'png');
      images.push({ t: 'img', rid: m.rid, cx: c.w, cy: c.h, x: c.x ?? r.x0, y: c.y ?? r.y0, page: true, id: conv.imgId++, name: 'cabecera' });
    }
  }
  const first = h.lines[0];
  return { paras, images, dist: Math.max(6, first.y - first.size), firstEmpty: !h.firstPage };
}

/** pdfpages' pages= option ("-", "1,3-5", "{}" blank) → page numbers. */
const ROMAN = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 };
function fromRoman(r) {
  let n = 0;
  const s = String(r).toLowerCase();
  for (let k = 0; k < s.length; k++) { const a = ROMAN[s[k]], b = ROMAN[s[k + 1]] || 0; n += a < b ? -a : a; }
  return n;
}

/** Where the PDF's page numbering changes, as Word sections: the pages before
 *  the first number (cover, contents) without one, and each run of numbers
 *  (i, ii… then 1, 2…, or a restart at 1) from its own first page.
 *  → [{ at: block index, numbered, roman, start }] (the first at 0) or null */
export function pageSections(pdf, pn, body, geom) {
  if (!pdf || !pn || !pn.pages) return null;
  const nums = Object.entries(pn.pages).map(([p, t]) => ({ page: +p, roman: /^[ivxlcdm]+$/i.test(t), val: /^\d+$/.test(t) ? +t : fromRoman(t) })).sort((a, b) => a.page - b.page);
  if (!nums.length) return null;
  // runs of numbers that follow on from each other (unnumbered pages in between allowed)
  const runs = [];
  for (const n of nums) {
    const r = runs[runs.length - 1];
    if (r && r.roman === n.roman && n.val - r.lastVal === n.page - r.lastPage) { r.lastVal = n.val; r.lastPage = n.page; continue; }
    runs.push({ page: n.page, roman: n.roman, start: n.val - 0, lastVal: n.val, lastPage: n.page });
  }
  const secs = [];
  const firstRun = runs[0];
  // the run's numbers count from its first page: a run whose first number is
  // seen later (a chapter opening without one) starts that many pages before
  for (const r of runs) r.start = r.lastVal - (r.lastPage - r.page);
  if (firstRun.page > 1) secs.push({ page: 1, numbered: false });
  else if (runs.length === 1 && firstRun.start === 1 && !firstRun.roman) return null;
  for (const r of runs) secs.push({ page: r.page, numbered: true, roman: r.roman, start: r.start });
  // a run that starts where the previous one's pages would have reached is the same section
  if (secs.length < 2) return null;
  // each section's first page → the first block of the Word document showing its text
  const sq = (t) => String(t).normalize('NFKC').replace(/\s+/g, '').toLowerCase();
  const plain = body.map((b) => sq(b.t === 'p' ? (b.runs || []).map((r) => (r.t === 'text' ? r.text : r.t === 'math' ? String(r.xml).replace(/<[^>]+>/g, '') : r.t === 'link' && r.runs ? r.runs.map((x) => x.text || '').join('') : '')).join('') : b.t === 'table' ? JSON.stringify(b).replace(/"(?:[^"\\]|\\.)*":/g, '').replace(/[^\p{L}\p{N}.,]/gu, '') : ''));
  const isToc = (b) => b.t === 'p' && /^TOC\d/.test(b.style || '');
  let from = 0;
  const out = [];
  for (const sec of secs) {
    if (sec.page === 1) { out.push({ ...sec, at: 0 }); continue; }
    let at = -1;
    for (let pg = sec.page; pg <= Math.min(sec.page + 2, pdf.pages.length) && at < 0; pg++) {
      const page = pdf.pages[pg - 1];
      const lines = (page ? page.lines : []).filter((l) => l.y > geom.top - 4 && l.y < geom.h - geom.bottom + 2 && !/^\s*([0-9]+|[ivxlcdm]+)\s*$/i.test(l.text) && sq(l.text).length >= 4);
      for (const l of lines.slice(0, 4)) {
        const key = sq(l.text).slice(0, 16);
        for (let k = from; k < body.length; k++) if (!isToc(body[k]) && plain[k].includes(key)) { at = k; break; }
        if (at >= 0) break;
      }
    }
    if (at <= from && out.length) continue;
    if (at < 0) continue;
    // start at the page break that opens it, when there is one just before
    out.push({ ...sec, at });
    from = at + 1;
  }
  return out.length > 1 ? out : null;
}

export function pageList(spec, n) {
  const out = [];
  for (const part of String(spec || '1').split(',')) {
    const p = part.trim();
    if (!p || p === '{}') continue;
    const m = /^(\d*)\s*-\s*(\d*)$/.exec(p);
    if (m) { const a = m[1] ? +m[1] : 1, b = m[2] ? +m[2] : n; for (let k = a; k <= Math.min(b, n); k++) out.push(k); }
    else if (/^\d+$/.test(p) && +p <= n) out.push(+p);
    else if (p === 'last') out.push(n);
  }
  return out.slice(0, 200);
}

/** Image natural size in points from the file header (PNG / JPEG / GIF / BMP). */
export function imageSize(b) {
  if (!b || b.length < 24) return null;
  const u32 = (i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
  const u16 = (i) => (b[i] << 8) | b[i + 1];
  if (b[0] === 0x89 && b[1] === 0x50) {
    const w = u32(16), h = u32(20);
    let dpiX = 72, dpiY = 72;
    // pHYs: pixels per metre
    for (let i = 8; i + 12 < b.length;) {
      const len = u32(i), type = String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7]);
      if (type === 'pHYs' && b[i + 16] === 1) { dpiX = u32(i + 8) * 0.0254 || 72; dpiY = u32(i + 12) * 0.0254 || 72; break; }
      if (type === 'IDAT' || type === 'IEND') break;
      i += 12 + len;
    }
    return { w: (w * 72) / dpiX, h: (h * 72) / dpiY, ext: 'png' };
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    let dpiX = 72, dpiY = 72;
    for (let i = 2; i + 9 < b.length;) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      const len = u16(i + 2);
      if (m === 0xe0 && b[i + 4] === 0x4a && b[i + 5] === 0x46) {
        const unit = b[i + 11], dx = u16(i + 12), dy = u16(i + 14);
        if (unit === 1 && dx > 1) { dpiX = dx; dpiY = dy || dx; } else if (unit === 2 && dx > 1) { dpiX = dx * 2.54; dpiY = (dy || dx) * 2.54; }
      }
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        const h = u16(i + 5), w = u16(i + 7);
        return { w: (w * 72) / dpiX, h: (h * 72) / dpiY, ext: 'jpeg' };
      }
      i += 2 + len;
    }
    return null;
  }
  if (b[0] === 0x47 && b[1] === 0x49) return { w: b[6] | (b[7] << 8), h: b[8] | (b[9] << 8), ext: 'gif' };
  if (b[0] === 0x42 && b[1] === 0x4d) return { w: (b[18] | (b[19] << 8)) * 0.75, h: Math.abs((b[22] | (b[23] << 8)) << 16 >> 16) * 0.75, ext: 'bmp' };
  return null;
}

/** 1-based line of offset `i` in `s`. */
const lineAt = (s, i) => { let n = 1; for (let k = 0; k < i; k++) if (s.charCodeAt(k) === 10) n++; return n; };

/** The crop envs (outermost only) and every \includegraphics, in order, with line ranges. */
/** Commands whose definition draws a picture LaTeX builds (\newcommand{\logo}{\begin{tikzpicture}…}):
 *  each use in the text is a piece to copy from the PDF. */
function cropMacros(texts) {
  const names = new Set();
  const envRe = new RegExp(`\\\\begin\\s*\\{(?:${CROP_ENVS.map((e) => e.replace('*', '\\*')).join('|')})\\}|\\\\tikz\\b(?!picture)`);
  for (const t of texts) {
    const s = stripComments(t.text);
    const re = /\\(?:(?:re)?newcommand|providecommand|DeclareRobustCommand|(?:New|Renew|Declare)DocumentCommand)\*?\s*\{?\s*\\([A-Za-z@]+)\s*\}?|\\[gex]?def\s*\\([A-Za-z@]+)/g;
    let m;
    while ((m = re.exec(s))) {
      const src = new Src(s.slice(m.index + m[0].length, m.index + m[0].length + 20000));
      if (m[2]) { while (!src.done && src.s[src.i] !== '{') src.i++; }
      else if (/DocumentCommand/.test(m[0])) src.readArg();
      else { src.readOpt(); src.readOpt(); }
      const body = src.readArg();
      // a picture of its own, not an inline \tikz key or button
      if (envRe.test(body) && /\\begin\s*\{/.test(body)) names.add(m[1] || m[2]);
    }
  }
  return names;
}

/** The drawing's text `b` said by the PDF's text `a`, counted on words and
 *  numbers in any order (an axis tick, a label, a value). A drawing with
 *  (almost) no text passes. */
export function sameText(a, b) {
  const bag = (t) => {
    const m = new Map();
    let n = 0;
    for (const w of String(t || '').toLowerCase().match(/\p{L}+|\p{N}+(?:[.,]\p{N}+)*/gu) || []) { m.set(w, (m.get(w) || 0) + 1); n++; }
    return { m, n };
  };
  const A = bag(a), B = bag(b);
  if (B.n < 3) return true;
  // nearly all the drawing prints is there (the region may also hold a caption),
  // and above all its values: the numbers with decimals are the data
  let common = 0, vals = 0, valsOk = 0;
  for (const [k, v] of B.m) {
    const c = Math.min(v, A.m.get(k) || 0);
    common += c;
    if (/\d[.,]\d/.test(k)) { vals += v; valsOk += c; }
  }
  return common / B.n >= 0.85 && (!vals || valsOk / vals >= 0.85);
}

const PREVIEW_ENVS = new Set(['tikzpicture', 'pgfpicture', 'circuitikz', 'tikzcd', 'forest', 'pspicture']);
const PREVIEW_RE = /\\begin\s*\{(tikzpicture|pgfpicture|circuitikz|tikzcd|forest|pspicture)\}/;

/** The document's drawings compiled on their own: its preamble, then the
 *  preview package that keeps only them, each on a page its own size. Pages
 *  are handed out to the drawings in the order they appear, checked by size. */
async function figurePages(io, rootText, bd, stem, dpi, shown = null) {
  if (!bd) return null;
  const envs = [...PREVIEW_ENVS].map((e) => `\\PreviewEnvironment{${e}}`).join('');
  const src = `${rootText.slice(0, bd.index)}\n\\makeatletter\\@ifpackageloaded{preview}{}{\\usepackage[active,tightpage]{preview}}\\makeatother${envs}\\setlength\\PreviewBorder{0.5pt}\n${rootText.slice(bd.index)}`;
  const doc = await io.compileFigures(src, `${stem}-pyxfig`);
  if (!doc || !doc.count) return null;
  const used = new Set();
  let next = 1;
  return {
    close() { if (doc.close) doc.close(); },
    async take(r) {
      const w = r.x1 - r.x0, h = r.y1 - r.y0;
      // the next unused page, if it has this drawing's shape; else the closest one
      let best = null, err = Infinity;
      for (let p = 1; p <= doc.count; p++) {
        if (used.has(p)) continue;
        const sz = await doc.size(p);
        const e = Math.abs(sz.w - w) / Math.max(w, 1) + Math.abs(sz.h - h) / Math.max(h, 1) + (p === next ? 0 : 0.15);
        if (e < err) { err = e; best = p; }
      }
      if (!best || err > 0.6) return null;
      // the same drawing, not one drawn from other data: its words and numbers
      // (axis ticks, labels, values) must be those the document's PDF shows there
      if (doc.text && shown) {
        const mine = shown(r);
        const theirs = await doc.text(best).catch(() => null);
        if (theirs != null && !sameText(mine, theirs)) return null;
      }
      used.add(best);
      next = best + 1;
      return doc.render(best, dpi);
    },
  };
}

function cropSpots(text, bodyLine = 1, macros = new Set()) {
  const t = stripComments(text);
  const spots = [];
  if (macros.size) {
    // uses of drawing commands, in the body (the definitions themselves are never typeset)
    const callRe = new RegExp(`\\\\(${[...macros].join('|')})(?![A-Za-z@])`, 'g');
    for (const m of t.matchAll(callRe)) {
      const l = lineAt(t, m.index);
      if (l >= bodyLine) spots.push({ kind: 'tikzpicture', from: l, to: l, at: m.index });
    }
  }
  const re = /\\begin\s*\{([A-Za-z*]+)\}|\\includegraphics\*?\s*(\[[^\]]*\])?\s*\{([^}]*)\}/g;
  const want = new Set([...CROP_ENVS, 'algorithm', 'titlepage']);
  let m, skipTo = -1;
  while ((m = re.exec(t))) {
    if (m.index < skipTo) continue;
    if (m[1]) {
      const name = m[1];
      if (!want.has(name)) continue;
      if (name === 'titlepage') {
        // only a drawn cover is copied from the PDF (a plain title page converts as text)
        const end = t.indexOf('\\end{titlepage}', m.index);
        if (end < 0 || !COVER.test(t.slice(m.index, end))) continue;
      }
      const endRe = new RegExp(`\\\\end\\s*\\{${name.replace('*', '\\*')}\\}`, 'g');
      // nested envs of the same name: count begins
      let depth = 1, k = m.index + m[0].length;
      const both = new RegExp(`\\\\(begin|end)\\s*\\{${name.replace('*', '\\*')}\\}`, 'g');
      both.lastIndex = k;
      let e;
      while (depth && (e = both.exec(t))) { depth += e[1] === 'begin' ? 1 : -1; k = e.index + e[0].length; }
      void endRe;
      if (lineAt(t, m.index) >= bodyLine) spots.push({ kind: name, from: lineAt(t, m.index), to: lineAt(t, k), at: m.index });
      // algorithm floats keep their caption: only the inside is cropped, and the inside is skipped
      skipTo = k;
    } else {
      const l = lineAt(t, m.index);
      spots.push({ kind: 'includegraphics', file: m[3].trim(), from: l, to: l, at: m.index });
    }
  }
  // a drawing command inside a copied environment is part of that copy
  const envs = spots.filter((p) => p.kind !== 'includegraphics' && p.to > p.from);
  return spots.filter((p) => !(p.kind === 'tikzpicture' && p.from === p.to && envs.some((e) => e !== p && e.from <= p.from && e.to >= p.to)))
    .sort((a, b) => a.at - b.at);
}

/* ---------- export ---------- */
export async function exportDocx({ io, work, root, stem, project, searchDirs = [], onProgress = () => {}, signal = null, figureDpi = 600, options = {} }) {
  // each step: say where it is (and how far, 0–1), let the window breathe, stop when cancelled
  const step = async (msg, frac) => {
    if (signal && signal.aborted) { const e = new Error('cancelled'); e.cancelled = true; throw e; }
    if (msg) onProgress(msg, frac);
    await new Promise((r) => setTimeout(r, 0));
  };
  const seen = new Map(); // each path is read once, found or not
  const read = (p) => { if (!seen.has(p)) seen.set(p, Promise.resolve().then(() => io.readText(p)).catch(() => null)); return seen.get(p); };
  const readBin = async (p) => { try { return await io.readBinary(p); } catch (_) { return null; } };
  const rootPath = join(work, root);
  let rootText = await read(rootPath);
  if (rootText == null) throw new Error('No se encontró el documento compilado. Compila antes de exportar.');
  stem ||= norm(root).split('/').pop().replace(/(\.build)?\.(tex|pltx)$/i, '');
  const out = (ext) => join(work, `${stem}.${ext}`);
  await step('Leyendo el proyecto…', 0.03);

  // preamble / body
  // \begin{document} outside a comment, found in the text itself (offsets must match)
  const notCommented = (txt, re) => {
    for (const m of txt.matchAll(re)) {
      const ls = txt.lastIndexOf('\n', m.index) + 1;
      if (!/(^|[^\\])(\\\\)*%/.test(txt.slice(ls, m.index))) return m;
    }
    return null;
  };
  // every file of the tree, by the folder it is named from and its name
  const dirs = unique([work, project, ...searchDirs]);
  const findFile = async (name, base, from, exts) => {
    for (const b of unique([...(base ? [base] : []), ...dirs, dirOf(from)])) for (const e of exts) {
      const path = join(b, name + e);
      const text = await read(path);
      if (text != null) return { text, path };
    }
    return null;
  };
  const inputs = new Map(); // `base|name` → { text, path, base, dir } | null
  const texts = [];
  const addInput = async (raw, base, from, moves = false) => {
    const name = norm(raw).trim(), key = `${base}|${name}`;
    if (!name || /[#\\]/.test(name)) return null;
    if (inputs.has(key)) return inputs.get(key);
    const hit = await findFile(name, base, from, /\.[a-z]{1,5}$/i.test(name) ? ['', '.tex'] : ['.tex', '', '.build.tex', '.tikz']);
    const file = hit && { ...hit, base: moves ? dirOf(hit.path) : base, dir: dirOf(hit.path) };
    inputs.set(key, file);
    if (file) { texts.push(file); await scan(file); }
    return file;
  };
  const scan = async (t) => { for (const i of inputsOf(stripComments(t.text))) await addInput(i.name, i.root ? '' : t.base, t.path, i.moves); };
  // \begin{document} kept in a file of its own («inicio.tex»): the pieces joined
  for (let k = 0; k < 5 && !notCommented(rootText, /\\begin\s*\{document\}/g); k++) {
    let whole = '', at = 0;
    const t = stripComments(rootText);
    for (const i of inputsOf(t)) {
      const f = i.plain && await addInput(i.name, '', rootPath);
      if (f) { whole += t.slice(at, i.at) + f.text; at = i.end; }
    }
    if (!at) break;
    rootText = whole + t.slice(at);
  }
  texts.unshift({ text: rootText, path: rootPath, base: '' });
  await scan(texts[0]);

  const bd = notCommented(rootText, /\\begin\s*\{document\}/g);
  const preamble = bd ? rootText.slice(0, bd.index) : '';
  let body = bd ? rootText.slice(bd.index + bd[0].length) : rootText;
  const ed = notCommented(body, /\\end\s*\{document\}/g);
  if (ed) body = body.slice(0, ed.index);
  // the preamble with the files it puts in, and the document's own class and
  // packages (wherever they are, those they load first): macros defined there
  const flat = (text, base = '', depth = 0) => {
    const t = stripComments(text);
    let whole = '', at = 0;
    for (const i of depth < 8 ? inputsOf(t) : []) {
      const f = i.plain && inputs.get(`${base}|${norm(i.name)}`);
      if (f) { whole += t.slice(at, i.at) + flat(f.text, f.base, depth + 1); at = i.end; }
    }
    return whole + t.slice(at);
  };
  const preText = flat(preamble);
  const localDefs = [];
  const loadDefs = async (t, from) => {
    const { pkgs, cls } = readPreamble([t]);
    const own = /\\(documentclass|LoadClass)/.test(t) ? [[cls, '.cls']] : [];
    for (const [name, ext] of [...own, ...[...pkgs.keys()].map((n) => [n, '.sty'])]) {
      const hit = await findFile(name, '', from, [ext]);
      if (!hit || localDefs.some((d) => d.path === hit.path)) continue;
      const def = { ...hit, base: '', kind: ext };
      localDefs.push(def); // (its place while it loads: no loops)
      await scan(def);
      await loadDefs(flat(hit.text), hit.path);
      localDefs.push(localDefs.splice(localDefs.indexOf(def), 1)[0]);
    }
  };
  await loadDefs(preText, rootPath);
  const setup = [preText, ...[...localDefs].reverse().map((d) => flat(d.text))]; // the root first
  const setupText = setup.join('\n');
  const preLines = bd ? lineAt(rootText, bd.index + bd[0].length) - 1 : 0;

  // what LaTeX wrote
  let auxText = (await read(out('aux'))) || '';
  for (const m of [...auxText.matchAll(/\\@input\{([^}]*)\}/g)]) { const t = (await read(join(work, m[1]))) || ''; auxText = auxText.replace(m[0], () => t); }
  const aux = parseAux(auxText);
  const contents = {
    toc: parseContents((await read(out('toc'))) || ''),
    lof: parseContents((await read(out('lof'))) || ''),
    lot: parseContents((await read(out('lot'))) || ''),
  };
  const written = new Set(Object.keys(contents).filter((k) => contents[k].length));
  // contents lists of other names (\@starttoc{tocA}, minitoc, per-part indexes…):
  // the ones the sources name literally, and the usual lettered/numbered series
  {
    const exts = new Set([...setupText.matchAll(/\\@starttoc\{([A-Za-z0-9]+)\}/g)].map((m) => m[1]));
    for (const base of ['toc', 'lof', 'lot']) for (const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ123456789') exts.add(base + c);
    for (const ext of exts) {
      if (contents[ext]) continue;
      const t = await read(out(ext));
      if (t && /\\contentsline/.test(t)) contents[ext] = parseContents(t);
    }
    // a document without \tableofcontents: what LaTeX noted for it; else, the headings are numbered from the others, in order
    for (const [ext, body] of commandsIn(auxText, '@writefile', 2)) if (Object.hasOwn(contents, ext) && !written.has(ext)) contents[ext].push(...parseContents(body));
    if (!contents.toc.length) contents.toc = Object.keys(contents).filter((k) => /^toc./.test(k)).sort().flatMap((k) => contents[k]);
  }
  const bblText = (await read(out('bbl'))) || '';
  const biblatexEntries = /\\entry\{/.test(bblText) ? parseBiblatexBbl(bblText) : [];
  const biblatex = new Map(biblatexEntries.map((e) => [e.key, { num: e.num, year: e.year, short: e.short, long: e.short, alpha: e.alpha }]));

  const doc = readPreamble(setup);
  if (doc.cls === 'beamer') { for (const t of texts) t.text = plainSlides(t.text); body = plainSlides(body); }
  const lang = languageOf(doc, setupText, aux.language);

  // the index of the boxes TeX made
  let syn = null;
  const gz = await readBin(out('synctex.gz'));
  if (gz && io.gunzip) { try { syn = parseSynctex(await io.gunzip(gz)); } catch (_) { syn = null; } }
  if (!syn) { const plain = await read(out('synctex')); if (plain) syn = parseSynctex(plain); }

  // the PDF: the looks
  let pdf = null;
  if (io.pdf) {
    await step('Midiendo el PDF…', 0.08);
    try {
      const probe = await probePdf(io.pdf.doc, io.pdf.OPS, { onPage: (p, n) => step(p % 4 ? null : 'Midiendo el PDF…', 0.08 + 0.3 * (p / n)) });
      const pg = probe.pages.find((p) => !p.turned) || probe.pages[0];
      pdf = new PdfIndex(probe, syn && pg && doc.cls !== 'beamer' ? pageBoxes(syn, pg.w, pg.h) : null);
    } catch (e) { if (e && e.cancelled) throw e; pdf = null; }
  }

  // images
  await step('Leyendo las imágenes…', 0.4);
  const gdirsOf = (t) => commands(t, 'graphicspath').flatMap((c) => [...c.arg.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]));
  const allGdirs = unique([setupText, ...texts.map((t) => stripComments(t.text))].flatMap(gdirsOf));
  // where a picture named in a text is looked for: a chapter's own \graphicspath first
  const pictureDirs = (t) => unique([...(t.base ? [t.base] : []), ...dirs, dirOf(t.path), ...[...gdirsOf(stripComments(t.text || '')), ...allGdirs].flatMap((g) => unique([...(t.base ? [t.base] : []), ...dirs]).map((d) => join(d, g)))]);
  const images = new Map();
  const needCrop = new Set();
  const loadImage = async (raw, t) => {
    const file = raw.replace(/^"|"$/g, '').trim();
    const key = imageKey(raw, t.base);
    if (images.has(key) && (images.get(key).bytes || images.get(key).crop)) return;
    const bases = pictureDirs(t);
    const exts = /\.[a-z0-9]{2,4}$/i.test(file) ? [''] : ['.png', '.jpg', '.jpeg', '.pdf', '.eps', '.gif', '.bmp', ''];
    let info = null;
    outer: for (const b of bases) for (const e of exts) {
      const p = join(b, file + e);
      if (/\.(pdf|eps|ps|svg)$/i.test(p)) {
        const bytes = await readBin(p);
        if (!bytes) continue;
        let r = null;
        if (/\.pdf$/i.test(p) && io.renderPdfFile) { try { r = await io.renderPdfFile(p); } catch (_) { r = null; } }
        info = r ? { bytes: r.bytes, w: r.w, h: r.h, ext: 'png' } : { bytes: null, path: p };
        break outer;
      }
      const bytes = await readBin(p);
      if (!bytes) continue;
      const sz = imageSize(bytes);
      if (!sz) continue;
      info = { bytes, w: sz.w, h: sz.h, ext: sz.ext };
      break outer;
    }
    images.set(key, info || { bytes: null });
    if (!info || !info.bytes) needCrop.add(key);
  };
  for (const t of texts) {
    for (const m of stripComments(t.text).matchAll(/\\includegraphics\*?\s*(?:\[[^\]]*\])?\s*\{([^}#]*)\}/g)) await loadImage(m[1].trim(), t);
  }

  // whole PDF pages put in by \includepdf (pdfpages): rendered, page by page
  const pdfPages = new Map();
  const warnings = [];
  // (or left out, when the person chose so)
  const pdfDpi = options.pdfDpi || 300;
  if (io.renderPdfFile && options.includedPdfs !== 'omit') {
    for (const t of texts) {
      for (const m of stripComments(t.text).matchAll(/\\includepdf\s*(?:\[([^\]]*)\])?\s*\{([^}#]*)\}/g)) {
        const file = m[2].trim();
        const spec = pdfPagesSpec(m[1]);
        const key = `${imageKey(file, t.base)}#${spec}`;
        if (pdfPages.has(key)) continue;
        const bases = pictureDirs(t);
        let path = null;
        for (const b of bases) for (const e of /\.pdf$/i.test(file) ? [''] : ['.pdf', '']) { if (!path && await readBin(join(b, file + e))) path = join(b, file + e); }
        if (!path) { warnings.push(`No se encontró el PDF incluido «${file}».`); continue; }
        const first = await io.renderPdfFile(path, 1, pdfDpi).catch((e) => { warnings.push(`No se pudo leer «${file}»: ${e && e.message ? e.message : e}`); return null; });
        if (!first) continue;
        const n = first.pages || 1;
        const want = pageList(spec, n);
        const list = [];
        for (const pg of want) list.push(pg === 1 ? first : await io.renderPdfFile(path, pg, pdfDpi).catch(() => null));
        pdfPages.set(key, list.filter(Boolean));
      }
    }
  }

  // pieces cropped from the PDF (TikZ, algorithms, images Word cannot show)
  const crops = new Map();
  if (pdf && io.renderRegion) {
    if (syn) {
      await step('Recortando figuras del PDF…', 0.5);
      // TikZ & co.: compiled apart with the document's own preamble (preview
      // package: one tight page per drawing), never cut out of the PDF
      let figs = null;
      if (io.compileFigures && figureDpi > 0 && texts.some((t) => PREVIEW_RE.test(stripComments(t.text)))) {
        await step('Compilando las figuras TikZ…', 0.52);
        figs = await figurePages(io, rootText, bd, stem, figureDpi, pdf ? (r) => pdf.textIn(r) : null).catch(() => null);
      }
      const drawCmds = cropMacros([...localDefs, ...texts.map((t) => (t.path === rootPath ? { ...t, text: preamble } : t))]);
      for (const t of texts) {
        const bodyLine = t.path === rootPath ? preLines + 1 : /\.(sty|cls)$/i.test(t.path) ? Infinity : 1;
        for (const s of cropSpots(t.text, bodyLine, drawCmds)) {
          const key = `${t.path}\u0000${s.kind}`;
          if (!crops.has(key) && s.kind !== 'includegraphics') crops.set(key, []);
          const q = crops.get(key);
          const ikey = s.kind === 'includegraphics' ? imageKey(s.file, t.base) : null;
          // an image Word cannot show (EPS, a PDF with no renderer): the area it took in the PDF
          if (ikey && (!needCrop.has(ikey) || images.get(ikey)?.crop)) continue;
          let r = regionFor(syn, t.path, s.from, s.to);
          if (s.kind === 'titlepage') {
            // the whole page the cover is on
            const page = r ? r.page : 1;
            const pg = pdf.pages[page - 1];
            r = pg ? { page, x0: 0, y0: 0, x1: pg.w, y1: pg.h, whole: true } : null;
          }
          let png = null;
          await step(null);
          // a drawing (TikZ, pgfplots…) compiled on its own, at full resolution:
          // the page of the figures' document that matches it in size
          if (r && figs && PREVIEW_ENVS.has(s.kind)) png = await figs.take(r).catch(() => null);
          // else the PDF's own drawing (vector: as sharp at the figures' resolution)
          if (!png && r) { try { png = await io.renderRegion(r.page, r, { trim: !r.whole, ...(PREVIEW_ENVS.has(s.kind) && figureDpi > 0 ? { dpi: figureDpi } : {}) }); } catch (_) { png = null; } }
          const crop = png ? { bytes: png.bytes, w: png.w, h: png.h, name: s.file || s.kind } : null;
          if (ikey) { if (crop) images.set(ikey, { ...(images.get(ikey) || {}), crop }); continue; }
          q.push(crop || { bytes: null });
        }
      }
      if (figs && figs.close) figs.close();
    }
  }

  // (multicols makes its own sections)
  if (pdf && pdf.twoColumn && !/twocolumn/.test(doc.opts) && texts.some((t) => /\\begin\s*\{multicols/.test(stripComments(t.text)))) pdf.twoColumn = null;

  // equation numbers as the PDF prints them, at the right margin: "(1)", "[1]",
  // "{1}"… whatever the document set up (\tagform, mathtools, a class), and
  // where each numbered line starts (to keep an align's lines aligned)
  const eqTags = [];
  const eqLines = [];
  const TAG = /^([(\[{⟨<]?)([^\s()[\]{}⟨⟩<>]{1,12})([)\]}⟩>]?)$/;
  const isTag = (t) => { const m = TAG.exec(t); return m && m[1] && m[3] && '([{⟨<'.indexOf(m[1]) === ')]}⟩>'.indexOf(m[3]) ? m : null; };
  if (pdf) {
    for (const l of pdf.lines) {
      const whole = l.text.replace(/\s+/g, '');
      if (isTag(whole) && Math.abs(l.x1 - pdf.edges(l).right) < 3) { eqTags.push(whole); eqLines.push({ tag: whole, line: l, x0: null }); continue; }
      // a tag at the end of a line that also holds the formula
      const last = l.items[l.items.length - 1];
      const m = last && isTag(last.str.trim());
      if (m && Math.abs(last.x + last.w - pdf.edges(l).right) < 3 && l.items.length > 1) {
        const tag = last.str.trim();
        const ink = l.items.slice(0, -1).filter((it) => it.str.trim());
        eqTags.push(tag);
        eqLines.push({ tag, line: l, x0: ink.length ? Math.min(...ink.map((it) => it.x)) - pdf.edges(l).left : null });
      }
    }
  }
  const tagForm = (() => {
    const m = eqTags.length ? isTag(eqTags[0]) : null;
    return m ? { open: m[1], close: m[3] } : { open: '(', close: ')' };
  })();

  // fonts
  const opts = doc.opts.split(',').map((s) => s.trim());
  const sizeOpt = opts.map((o) => /^(\d+(?:\.\d+)?)pt$/.exec(o)).find(Boolean);
  const bodySize = pdf ? pdf.body.size : sizeOpt ? +sizeOpt[1] : 10;
  const bodyFamily = pdf ? pdf.body.family : 'Latin Modern Roman';
  const faceOf = (test, dflt) => {
    if (!pdf) return dflt;
    const by = new Map();
    for (const l of pdf.lines) for (const it of l.items) if (test(it.font)) by.set(it.font.family, (by.get(it.font.family) || 0) + it.str.length);
    const top = [...by].sort((a, b) => b[1] - a[1])[0];
    return top ? top[0] : dflt;
  };
  const isLM = /Latin Modern|CMU|Computer Modern/.test(bodyFamily);
  const faces = {
    mono: faceOf((f) => f.mono, isLM ? 'Latin Modern Mono' : 'Courier New'),
    sans: faceOf((f) => /Sans|Arial|Helvet|Heros|Biolinum|Adventor|Calibri|Source Sans|Fira Sans|Open Sans|Roboto/i.test(f.family) && !f.mono, isLM ? 'Latin Modern Sans' : 'Arial'),
  };

  const geom = pdf ? { ...pdf.geometry } : (() => {
    const w = /landscape/.test(doc.opts) ? 841.89 : 595.28, h = /landscape/.test(doc.opts) ? 595.28 : 841.89;
    const tw = bodySize >= 12 ? 390 : bodySize >= 11 ? 360 : 345;
    const left = (w - tw) / 2;
    return { w, h, left, right: left + tw, textWidth: tw, top: 100, bottom: 120 };
  })();
  geom.textHeight = geom.h - geom.top - geom.bottom;
  const para = pdf ? { ...pdf.para } : { pitch: bodySize * 1.2, indent: bodySize * 1.5, parskip: 0 };

  const hasChapters = /book|report|scrbook|scrreprt|memoir|thesis|tesis|scrbook/i.test(doc.cls) || texts.some((t) => /\\chapter\b/.test(stripComments(t.text)));
  const hasParts = /\\part\b/.test(stripComments(texts.map((t) => t.text).join('\n')));
  const colorlinks = /colorlinks\s*(=\s*true)?\s*[,}\]]/.test(setupText) || /colorlinks/.test(doc.pkgs.get('hyperref') || '');
  const hcol = (k, d) => { const m = new RegExp(`${k}\\s*=\\s*\\{?([\\w!.]+)`).exec(setupText); return m ? m[1] : d; };

  // the decimal mark the PDF shows for numbers written with a point in maths
  // (babel's Spanish, icomma, ncccomma… turn 2.5 into 2,5): read, not assumed
  let mathDecimal = '.';
  if (pdf) {
    const all = texts.map((t) => stripComments(t.text)).join('\n');
    const nums = [...new Set([...all.matchAll(/\$[^$]{0,80}?(\d+\.\d+)/g)].map((m) => m[1]))].slice(0, 60);
    const shown = pdf.lines.map((l) => l.text).join(' ');
    let comma = 0, dot = 0;
    for (const n of nums) { if (shown.includes(n.replace('.', ','))) comma++; else if (shown.includes(n)) dot++; }
    if (comma >= 2 && comma > dot * 2) mathDecimal = ',';
  }

  let indentUnder = /^(spanish|french)/.test(lang) || doc.pkgs.has('indentfirst');
  const missing = new Map(); // files named through a macro: found out while converting
  const convert = (finalPass, definitions, fixes) => {
    // each pass reads the PDF afresh: nothing it took in the last one is spent
    if (pdf) { pdf.cursor = 0; for (const l of pdf.lines) l.used = false; }
    const conv = new Converter({
      io, aux, contents, bbl: bblText, bblText, pdf, doc, lang,
      names: defaultNames(lang), macros: new Macros(), colors: new Colors(`${doc.pkgs.get('xcolor') || ''},${doc.opts}`),
      geom, faces, bodySize, bodyFamily, para,
      theorems: new Map(), thCount: {}, capCount: {}, si: { decimal: /^(spanish|french|german|ngerman|italian|portuguese|brazilian|catalan|galician|dutch|polish|russian)/.test(lang) ? ',' : '.', perMode: 'power' },
      linkColors: null, measured: {}, usedHeadings: new Set(), headings: [], numbering: { abstracts: [], nums: [] },
      columns: pdf && pdf.twoColumn, hasChapters, hasParts, indentAfterHeading: indentUnder,
      spanishQuotes: /^spanish/.test(lang) && !/es-noquoting/.test(doc.pkgs.get('babel') || ''),
      grids: syn ? tableGrids(syn) : null,
      images, crops, pdfPages, eqTags, eqLines, tagForm, biblatex, biblatexEntries,
      inputBase: '',
      resolveInput: (name, base = '') => {
        const key = `${base}|${norm(name).trim()}`;
        if (!inputs.has(key)) missing.set(key, { name, base });
        return inputs.get(key) || null;
      },
      file: rootPath, wordLang: wordLang(lang), mathDecimal, finalPass, omitPdfs: options.includedPdfs === 'omit',
      // the optional AI review: what it corrected, and what is noted for it
      fixes: fixes ? new Map(Object.entries(fixes)) : null, review: options.review ? { math: [], tables: [], bib: [] } : null,
    });
    if (doc.cls === 'beamer') slidesOn(conv);
    if (colorlinks) {
      conv.linkColors = { link: conv.colors.hex(hcol('linkcolor', 'red')), cite: conv.colors.hex(hcol('citecolor', 'green')), url: conv.colors.hex(hcol('urlcolor', 'magenta')) };
    }

    // package options that act like a setup command: \usepackage[output-decimal-marker={,}]{siunitx}
    if (doc.pkgs.get('siunitx')) conv.handlers.sisetup.call(conv, new conv.Src(`{${doc.pkgs.get('siunitx')}}`, rootPath));
    // the preamble and the local packages define macros, colours, theorems, the title
    const sink = { blocks: [], kind: 'preamble', width: geom.textWidth };
    conv.cont.push(sink);
    for (const d of localDefs) { try { conv.exec(new conv.Src(d.text, d.path)); } catch (e) { conv.warn(`No se pudo leer ${d.path}: ${e.message}`); } }
    try { conv.exec(new conv.Src(preamble, rootPath)); } catch (e) { conv.warn(`Preámbulo: ${e.message}`); }
    // definitions given from outside (the optional AI help): simpler equivalents that win, each on its own
    for (const d of definitions) { try { conv.exec(new conv.Src(d, rootPath)); } catch (_) { /* that one is left out */ } }
    conv.endPar();
    conv.cont.pop();
    conv.par = null;
    // no paragraph in the PDF shows them: what the source sets
    if (!para.known) {
      const { parIndent, parSkip } = conv.fmt[0], pkg = doc.pkgs.has('parskip');
      conv.para = { ...para, indent: parIndent ?? (pkg ? 0 : para.indent), parskip: parSkip ?? (pkg ? para.pitch / 2 : para.parskip) };
    }
    // (what the preamble set for the tables stays; the rest is measured)
    conv.fmt = [Object.fromEntries(['arrayStretch', 'colSep', 'extraRowHeight', 'rowSep', 'ruleWidth', 'ruleColor'].filter((k) => k in conv.fmt[0]).map((k) => [k, conv.fmt[0][k]]))];
    conv.pending = { before: null, pageBreak: false, noIndent: true };
    // babel's Spanish: «Índice general» in a class with chapters
    if (hasChapters && conv.names.contents === 'Índice') conv.names = { ...conv.names, contents: 'Índice general' };
    // \renewcommand{\figurename}{…} and friends
    const NAME = { figure: 'figurename', table: 'tablename', contents: 'contentsname', ref: 'refname', bib: 'bibname', lof: 'listfigurename', lot: 'listtablename', abstract: 'abstractname', chapter: 'chaptername', appendix: 'appendixname', part: 'partname', proof: 'proofname' };
    for (const [k, cs] of Object.entries(NAME)) {
      const d = conv.macros.cmds.get(cs);
      if (d && !d.nargs) conv.names[k] = conv.plain(d.body) || conv.names[k];
    }

    // the document: the body keeps its line numbers (for the crops)
    conv.inBody = true;
    conv.exec(new conv.Src('\n'.repeat(preLines) + body, rootPath));
    conv.endPar();
    if (finalPass) conv.place(conv.body);
    return conv;
  };
  /** The conversion itself, with everything read: it can be done again with
   *  other definitions or corrected pieces without reading anything twice. */
  const build = async ({ definitions = [], fixes = null } = {}) => {
    await step('Convirtiendo…', 0.65);
    let conv = convert(false, definitions, fixes);
    await step('Convirtiendo…', 0.75);
    for (let k = 0; k < 4 && missing.size; k++) {
      // files named by macros: read now, then convert again with them
      let found = false;
      for (const { name, base } of [...missing.values()]) if (await addInput(name, base, rootPath)) found = true;
      missing.clear();
      if (found) conv = convert(false, definitions, fixes);
    }
    if (conv.missingImages && conv.missingImages.size) {
      await step('Leyendo las imágenes…', 0.78);
      for (const { file, base, from } of conv.missingImages.values()) await loadImage(file, { base, path: from });
    }
    const votes = conv.indentVotes || [];
    if (votes.length) indentUnder = votes.filter(Boolean).length > votes.length / 2;
    await step('Convirtiendo…', 0.8);
    conv = convert(true, definitions, fixes);

    // the style sheet from what was measured, and the package
    await step('Generando el .docx…', 0.92);
    const pn = pdf && pdf.pageNumber;
    if (pn) conv.pageNumberFont = { font: pn.family !== bodyFamily ? pn.family : undefined, size: Math.abs(pn.size - bodySize) > 0.2 ? pn.size : undefined };
    const styles = buildStyles(conv, pdf);
    const footer = pn && pn.bottom ? {
      align: pn.align, roman: pn.roman, dist: Math.max(12, geom.h - pn.y - pn.size * 0.3), firstEmpty: !pn.firstPage,
    } : null;
    const header = pdf && doc.cls !== 'beamer' ? await runningHeader(pdf, conv, io).catch(() => null) : null;
    // the page numbering in parts, as the PDF prints it (no number on the cover
    // and contents, 1 where the text starts, i, ii… before it)
    const sections = footer ? pageSections(pdf, pn, conv.body, geom) : null;
    const fonts = unique([bodyFamily, faces.mono, faces.sans, ...styles.list.map((s) => s.f?.font).filter(Boolean)]);
    // the maths: Cambria Math, Word's own math font, which every Word has and
    // draws everywhere (an embedded math font is left blank by Word inside
    // tables and numbered equations). On request, Latin Modern Math (TeX's
    // look) travels inside the .docx instead.
    const pdfMath = pdf ? pdf.mathFamily() : null;
    let mathFont = options.mathFont === 'latex' ? (pdfMath || 'Latin Modern Math') : 'Cambria Math';
    const embedFonts = [];
    if (mathFont === 'Latin Modern Math' && io.fontBytes) {
      const b = await io.fontBytes('pyx-latin-modern-math.ttf').catch(() => null);
      if (b && b.length) { mathFont = 'Pyx Latin Modern Math'; embedFonts.push({ name: mathFont, bytes: b }); }
    }
    const pack = (body) => buildDocx({
      body, footnotes: conv.notes, media: conv.media, links: conv.links, styles,
      numbering: conv.numbering, geometry: geom, footer, header, columns: pdf && pdf.twoColumn, sections,
      settings: { lang: wordLang(lang), mathFont, decimal: conv.si.decimal, mirror: geom.mirror, autoHyphenation: true },
      meta: { title: conv.plain(conv.docMeta.title), author: conv.plain(conv.docMeta.author) }, fonts, embedFonts,
    });
    const bytes = pack(conv.body);
    // each file the document puts in (\input, \include) as its own .docx, and
    // what the main file itself shows (cover, contents…) as another
    let files = null;
    if (options.split && conv.parts && conv.parts.length) {
      const shows = (bs) => bs.some((b) => b.t !== 'p' || (b.runs && b.runs.some((r) => r.t !== 'br' && r.t !== 'bookmark')));
      files = [];
      let at = 0;
      const rest = [];
      for (const p of conv.parts) {
        rest.push(...conv.body.slice(at, p.from));
        at = p.to;
        const bs = conv.body.slice(p.from, p.to);
        if (!shows(bs)) continue;
        // the part starts its own document: no page break before its first block
        const first = bs[0];
        const head = first && first.t === 'p' && first.pPr && first.pPr.pageBreakBefore ? [{ ...first, pPr: { ...first.pPr, pageBreakBefore: false } }, ...bs.slice(1)] : bs;
        files.push({ name: norm(p.name).split('/').pop().replace(/(\.build)?\.(tex|pltx)$/i, ''), bytes: pack(head) });
      }
      rest.push(...conv.body.slice(at));
      if (shows(rest)) files.unshift({ name: stem, bytes: pack(rest), main: true });
      if (files.length < 2) files = null;
    }
    return { bytes, files, review: conv.review, warnings: [...warnings, ...conv.warnings], unknown: conv.unknownReport([...texts, ...localDefs]) };
  };
  return { ...(await build()), redo: build };
}
