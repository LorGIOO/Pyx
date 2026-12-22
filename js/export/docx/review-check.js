/* The export's own check against the compiled PDF: for each formula, table
 * and bibliography entry, what Word shows is compared with what the PDF
 * prints (or, for formulas, with the LaTeX itself). The result is a list of
 * concrete faults per item; the AI review only sees the items with faults,
 * with the PDF's text as the reference, and its corrections are kept only
 * when they reduce them. */

/** Letters and digits only, in one comparable form. */
export const alnum = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');


/** What is wrong with a formula as Word shows it (`shown`, ommlText) next to
 *  its LaTeX (already expanded): nothing converted, LaTeX left visible,
 *  numbers or letters lost. */
export function mathMiss(tex, shown) {
  if (shown == null) return ['no se pudo convertir'];
  const out = [];
  if (/\\[A-Za-z]/.test(shown)) out.push('LaTeX visible en Word');
  const t = String(tex)
    .replace(/\{,\}/g, ',')
    .replace(/\\(?:label|tag|ref|eqref)\*?\s*\{[^}]*\}/g, '')
    .replace(/\\(?:begin|end)\s*\{[^}]*\}/g, '')
    .replace(/\\(?:color|textcolor|colorbox)\s*\{[^}]*\}/g, '')
    .replace(/\\(?:hspace|vspace|kern|mkern|hskip|rule|raisebox)\*?\s*\{[^}]*\}/g, '')
    .replace(/\\\\\s*\[[^\]]*\]/g, ' ')
    .replace(/\d*\.?\d+\s*(?:pt|em|ex|mm|cm|mu|in|bp|sp|dd|cc)\b/g, ' ')
    .replace(/\\[A-Za-z]+/g, ' ');
  const sh = String(shown);
  // the digits, counted (16.3 and 16,3 are the same number)
  const digits = (x) => { const m = new Map(); for (const c of String(x).match(/\d/g) || []) m.set(c, (m.get(c) || 0) + 1); return m; };
  const D = digits(sh);
  const lost = [...digits(t)].filter(([c, n]) => (D.get(c) || 0) < n).map(([c]) => c);
  if (lost.length) out.push(`faltan las cifras ${lost.join(' ')}`);
  // the letters, counted (a symbol written as a command is not counted)
  const bag = (s) => { const m = new Map(); for (const c of String(s).normalize('NFKC').match(/[A-Za-z]/g) || []) m.set(c, (m.get(c) || 0) + 1); return m; };
  const A = bag(t), B = bag(sh);
  const gone = [...A].filter(([c, n]) => (B.get(c) || 0) < n).map(([c]) => c);
  if (gone.length) out.push(`faltan las letras ${gone.slice(0, 8).join(' ')}`);
  return out;
}

/** The PDF lines around a hit: `before` lines up and `after` down, on its
 *  page and the next one. */
function around(pdf, line, before, after) {
  const L = pdf.lines;
  const a = Math.max(0, line.i - before), b = Math.min(L.length, line.i + after + 1);
  return L.slice(a, b).filter((l) => l.page === line.page || l.page === line.page + 1);
}

const numbersOf = (s) => (String(s).normalize('NFKC').match(/\d+(?:[.,]\d+)*/g) || []).map((n) => n.replace(/,/g, '.'));

/** The PDF lines a table is on, found by the text of its first and last rows:
 *  { text, span } (the lines around it; the table's own) or null. */
function tablePlace(pdf, grid, cells) {
  let hit = null;
  for (const r of grid.slice(0, 4)) {
    const parts = r.filter((c) => alnum(c).length);
    if (!parts.length || alnum(parts.join('')).length < 3) continue;
    hit = pdf.find(parts.join(' '), { move: false });
    if (hit) break;
    // a row the PDF prints with other spacing: its first cell alone
    if (alnum(parts[0]).length >= 4) { hit = pdf.find(parts[0], { move: false }); if (hit) break; }
  }
  if (!hit) return null;
  const end = hit.line.i + grid.length * 4;
  const lastRow = grid.slice().reverse().map((r) => r.filter((c) => alnum(c).length).join(' ')).find((t) => alnum(t).length >= 3);
  const last = lastRow && pdf.find(lastRow, { move: false, from: hit.line.i, accept: (h) => h.line.i >= hit.line.i && h.line.i <= end });
  let span = '';
  if (last && last.line.i >= hit.line.i && last.line.i <= end) {
    // the table's own lines: each shares a word with the Word cells (a running
    // header or a page number on a page the table runs over does not)
    const wordsOf = (t) => (t.normalize('NFKC').toLowerCase().match(/\p{L}{2,}\p{N}*|\d+(?:[.,]\d+)*/gu) || []).map((w) => w.replace(/,/g, '.'));
    const words = new Set(wordsOf(cells.join(' ')));
    span = pdf.lines.slice(hit.line.i, last.line.i + 1).filter((l) => !(pdf.isHeader && pdf.isHeader(l)) && wordsOf(l.text).some((w) => words.has(w))).map((l) => l.text).join(' ');
  }
  return { text: around(pdf, hit.line, 4, grid.length * 3 + 6).map((l) => l.text).join('\n'), span };
}

/** A table's Word cells (`grid`, rows of texts) checked on the PDF: the
 *  region where its first rows are printed, and the cells whose text is not
 *  there. { pdf: text | null, miss: [] }. */
export function tableCheck(pdf, grid, latexHasText, region = null) {
  const miss = [];
  const cells = grid ? grid.flat() : [];
  if (!grid) return { pdf: null, miss: ['la tabla no se pudo convertir'] };
  if (latexHasText && !cells.some((c) => alnum(c).length)) miss.push('todas las celdas salen vacías');
  if (!pdf) return { pdf: null, miss };
  // where TeX put the table, and where its rows are found (a table over several
  // pages, or turned, is only in the second): it is right when either agrees
  const own = region && pdf.textIn(region);
  const places = [own && { text: own, span: own }, tablePlace(pdf, grid, cells)].filter(Boolean);
  let best = null;
  for (const at of places) {
    if (best && !best.miss.length) break;
    const m = cellsMissing(at, cells);
    if (!best || m.length < best.miss.length) best = { pdf: at.text, miss: m };
  }
  if (!best) return { pdf: null, miss };
  return { pdf: best.pdf, miss: [...miss, ...best.miss].slice(0, 12) };
}

/** What a printed table ({ text, span }) and the Word cells do not share. */
function cellsMissing({ text, span }, cells) {
  const miss = [];
  if (span) {
    // a decimal-aligned column prints its whole and decimal parts apart
    const mine = new Set(numbersOf(cells.join(' ')).flatMap((n) => [n, ...n.split('.')]));
    const gone = [...new Set(numbersOf(span))].filter((n) => !mine.has(n));
    if (gone.length) miss.push(`el PDF tiene ${gone.slice(0, 6).join(', ')} y Word no`);
  }
  const key = alnum(text);
  // the numbers the PDF prints, whole (0,25 is not 0,52 nor 25)
  const nums = new Set(numbersOf(text));
  for (const c of cells) {
    const k = alnum(c);
    if (k.length < 2 || key.includes(k)) continue;
    // printed in pieces (a wrapped cell, a unit with a superscript, a subscript
    // on its own line): its words there, and every number exactly
    const cn = String(c).normalize('NFKC');
    const words = cn.toLowerCase().match(/\p{L}+/gu) || [];
    const ns = numbersOf(cn);
    const wordsOk = words.filter((w) => key.includes(w) || (w.length > 4 && key.includes(w.slice(0, -1)))).length >= words.length * 0.85;
    if (words.length + ns.length && wordsOk && ns.every((n) => nums.has(n))) continue;
    miss.push(`la celda «${c.slice(0, 40)}» no coincide con el PDF`);
  }
  return miss;
}

/** A bibliography entry as Word shows it, checked on the PDF. */
export function bibCheck(pdf, shown) {
  const s = String(shown || '').trim();
  if (!s) return { pdf: null, miss: ['la entrada sale vacía'] };
  if (/\\[A-Za-z]|[{}]/.test(s)) return { pdf: null, miss: ['LaTeX visible en Word'] };
  if (!pdf) return { pdf: null, miss: [] };
  const words = s.split(/\s+/);
  let hit = null;
  for (let k = 0; k < Math.min(words.length, 6) && !hit; k += 2) hit = pdf.find(words.slice(k, k + 5).join(' '), { move: false });
  if (!hit) return { pdf: null, miss: [] };
  const text = around(pdf, hit.line, 0, Math.ceil(s.length / 60) + 2).map((l) => l.text).join(' ');
  const key = alnum(text);
  const lost = words.filter((w) => alnum(w).length >= 3 && !key.includes(alnum(w)));
  return { pdf: text, miss: lost.length > 2 ? [`palabras que el PDF no tiene: ${lost.slice(0, 6).join(' ')}`] : [] };
}

/** The items the export's own check found wrong (formulas, tables and
 *  bibliography entries whose Word version does not match the PDF or the
 *  LaTeX), each with its key for the fixes map and a score (its faults). */
export function reviewFaults(review) {
  const out = new Map();
  const add = (key, kind, it, body) => {
    const miss = it.miss || [];
    const had = out.get(key);
    if (had) { if (miss.length > had.score) Object.assign(had, { score: miss.length, miss, shown: it.shown }); return; }
    out.set(key, { key, kind, body, shown: it.shown, grid: it.grid, spec: it.spec, pdf: it.pdf || null, miss, score: miss.length, display: it.display });
  };
  if (!review) return out;
  for (const m of review.math || []) add(`m\u0000${m.tex}`, 'M', m, m.tex);
  for (const tb of review.tables || []) add(`t\u0000${tb.body}`, 'T', tb, tb.body);
  for (const b of review.bib || []) add(`b\u0000${b.tex}`, 'B', b, b.tex);
  return out;
}
