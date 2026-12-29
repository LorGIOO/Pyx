/* Tables: tabular and its relatives, as native Word tables. Rules, column
 * alignment and widths, spans, colours: everything the source says. */
import { Converter, handle } from './convert.js';
import { env } from './h-text.js';
import { Macros } from './macros.js';
import { Src, splitRows, splitCells, dropComments } from './reader.js';
import { tableCheck, alnum } from './review-check.js';

const RULES = { hline: 0.4, toprule: 0.8, midrule: 0.5, bottomrule: 0.8, cline: 0.4, cmidrule: 0.5, specialrule: 0.8, hhline: 0.4, Xhline: 0.8, Xcline: 0.8, pyxhline: 0.4, firsthline: 0.4, lasthline: 0.4, hdashline: 0.4, cdashline: 0.4 };
const SEP = 6; // \tabcolsep

/** "l|c|p{3cm}" → [{ align, width, flex, left, right, pre, post, padL, padR, shd, v }].
 *  `left`/`right`: the rules on that side { n, w } or 0. The document's own
 *  column types (\newcolumntype) are read as what they stand for. */
export function parseSpec(spec, conv) {
  const cols = [];
  const src = new Src(String(spec || ''));
  let left = 0, pre = '', padL = null, room = 400;
  const last = () => cols[cols.length - 1];
  const rule = (w) => {
    if (!last()) left = { n: (left ? left.n : 0) + 1, w: w || left.w };
    else last().right = { n: (last().right ? last().right.n : 0) + 1, w: w || last().right.w };
  };
  while (!src.done) {
    const c = src.s[src.i++];
    if (/\s/.test(c)) continue;
    const own = conv && conv.colTypes && conv.colTypes.get(c);
    if (own && room-- > 0) { src.splice(src.i, Macros.subst(own.body, Macros.readArgs(own, src))); src.i = 0; continue; }
    if (c === '|') { rule(); continue; }
    if (c === 'V') { rule(conv ? conv.len(`${src.readArg()}pt`) : 0.8); continue; }
    if (c === '@' || c === '!') {
      const a = src.readArg();
      const vr = /\\vrule\s*(?:width\s*([\d.]+\s*[a-z]{2}))?/.exec(a);
      if (vr) { rule(vr[1] && conv ? conv.len(vr[1]) : 0.4); continue; }
      const text = a.replace(/\\(?:extracolsep|hspace\*?)\s*\{[^}]*\}|\\[,;:! ]|\s/g, '');
      const gap = !text && c === '@' && conv && /\\hspace\*?\s*\{([^}]*)\}/.exec(a);
      if (c === '@') { if (last()) last().padR = 0; padL = gap ? Math.max(0, conv.len(gap[1]) || 0) : 0; }
      // what is printed between two columns (r@{,}l): part of the cell before
      if (text) { if (last()) last().post += a; else pre += a; }
      continue;
    }
    if (c === '>') { pre = `${src.readArg()}${pre}`; continue; }
    if (c === '<') { const a = src.readArg(); if (last()) last().post = a + last().post; continue; }
    if (c === '*') {
      const n = parseInt(src.readArg(), 10) || 1;
      const inner = src.readArg();
      src.splice(src.i, inner.repeat(Math.min(n, 200)));
      continue;
    }
    if (!/[A-Za-z]/.test(c)) { if (c === '{') src.i = src.groupEnd(src.i - 1); continue; }
    const col = { align: 'left', width: null, flex: 0, left, right: 0, pre, post: '', padL, padR: null, shd: null };
    left = 0; pre = ''; padL = null;
    const width = () => (conv ? conv.len(src.readArg()) : (src.readArg(), null));
    if (/[cCP]/.test(c) && !(c !== 'c' && src.nextIsGroup())) col.align = 'center';
    else if (/[rR]/.test(c) && !(c === 'R' && src.nextIsGroup())) col.align = 'right';
    else if (/[lLJ]/.test(c) && !(c !== 'l' && src.nextIsGroup())) col.align = 'left';
    else if (c === 'X') { if (src.s[src.i] === '[') src.readOpt(); col.flex = 1; col.align = 'both'; }
    else if (c === 'w' || c === 'W') { col.align = { c: 'center', r: 'right' }[src.readArg().trim()] || 'left'; col.width = width(); }
    else if (c === 'S' || c === 's') { if (src.s[src.i] === '[') src.readOpt(); col.align = 'center'; col.S = c === 'S'; }
    else if (c === 'D') { src.readArg(); src.readArg(); src.readArg(); col.align = 'center'; col.S = true; }
    // p, m, b — and any letter of a package Pyx does not know that takes a width
    else if (src.nextIsGroup()) { col.width = width(); col.align = { C: 'center', R: 'right', L: 'left', P: 'center' }[c] || 'both'; col.v = c === 'm' || c === 'M' ? 'center' : c === 'b' ? 'bottom' : 'top'; }
    else if (src.s[src.i] === '[') src.readOpt();
    const fl = /\\pyxflex\s*\{([\d.-]+)\}|\\hsize\s*=\s*([\d.]+)\\hsize/.exec(col.pre);
    if (fl) { col.pre = col.pre.replace(fl[0], ''); if (col.flex) col.flex = Math.abs(+(fl[1] || fl[2])) || 1; }
    const shd = /\\columncolor\s*(\[[^\]]*\])?\s*\{([^}]*)\}(?:\[[^\]]*\]){0,2}/.exec(col.pre);
    if (shd) { col.pre = col.pre.replace(shd[0], ''); if (conv) col.shd = conv.colorOf(shd[2], shd[1] && shd[1].slice(1, -1)); }
    if (/\\centering|\\Centering/.test(col.pre)) col.align = 'center';
    else if (/\\raggedleft|\\RaggedLeft/.test(col.pre)) col.align = 'right';
    else if (/\\raggedright|\\RaggedRight/.test(col.pre)) col.align = 'left';
    cols.push(col);
  }
  if (left && last()) last().right = { n: (last().right ? last().right.n : 0) + left.n, w: left.w };
  return cols;
}

const TABULARS = ['tabular', 'tabular*', 'tabularx', 'tabulary', 'longtable', 'longtable*', 'xltabular', 'supertabular', 'xtabular', 'mpxtabular', 'array', 'tabu', 'longtabu', 'NiceTabular', 'NiceTabular*', 'NiceTabularX', 'tabulary*'];

env({
  ...Object.fromEntries(TABULARS.map((n) => [n, function (src, name) {
    let width = null;
    if (/\*$|x$|X$|^tabulary|^xltabular/.test(name) && name !== 'longtable*') width = this.len(this.macros.expandAll(src.readArg()));
    if (/^(tabu|longtabu)$/.test(name)) { const m = /^\s*(?:to|spread)\s*([^\s{]+)/.exec(src.s.slice(src.i)); if (m) { src.i += m[0].length; width = this.len(m[1]); } }
    src.readOpt();
    const spec = src.readArg();
    this.table(spec, src.readEnv(name), width, name);
  }])),
  threeparttable(src) { src.readOpt(); this.run(src.readEnv('threeparttable')); },
  tablenotes(src) { src.readOpt(); this.tableNotes(src.readEnv('tablenotes')); },
});

handle({
  newcolumntype(src) {
    const c = src.readArg().trim();
    const n = parseInt(src.readOpt() || '0', 10) || 0;
    const def = src.readOpt();
    (this.colTypes ||= new Map()).set(c, { n, def, body: src.readArg() });
  },
  tnote(src) { this.run(src.readArg(), { va: 'superscript' }); },
  arraybackslash() {},
  // \rowcolors{first row}{odd}{even}: held for the tables of this group
  rowcolors(src) {
    src.readStar(); src.readOpt();
    const from = parseInt(src.readArg(), 10) || 1;
    this.top.rowColors = { from, odd: this.colorOf(src.readArg()), even: this.colorOf(src.readArg()) };
  },
  hiderowcolors() { this.top.rowColors = null; },
  showrowcolors() {},
  // a table made to fit: its text shrinks with it
  resizebox(src) { src.readStar(); const w = src.readArg(); src.readArg(); this.run(src.readArg(), { fit: { to: this.len(w) } }); },
  scalebox(src) { const k = parseFloat(src.readArg()) || 1; src.readOpt(); this.run(src.readArg(), { fit: { by: k } }); },
  adjustbox(src) { const o = src.readArg(); this.run(src.readArg(), { fit: this.fitOf(o) }); },
});

/** The rows of a table's source: [{ raw, top, bottom, shade, before, after }]
 *  with the rules, colours and spaces written around them, the header's
 *  length, and the caption and label a longtable carries inside. */
function readRows(conv, body, name) {
  const gaps = [];
  const raws = splitRows(conv.macros.expandStructure(dropComments(body)).replace(/\\tabularnewline(?![A-Za-z])|\\cr(?:cr)?(?![A-Za-z])/g, '\\\\'), gaps);
  const parts = { body: [] };
  const res = { caption: null, label: null };
  const em = conv.top.size || conv.bodySize;
  const ruleW = conv.top.ruleWidth || null;
  let rows = parts.body;
  let top = [], shade = null, color = conv.top.ruleColor || null, before = 0;
  const at = () => rows[rows.length - 1];
  const space = (v) => { if (!top.length && at()) at().after += v; else before += v; };
  raws.forEach((raw, idx) => {
    let t = raw, moved = false;
    for (;;) {
      t = t.replace(/^\s+/, '');
      const m = /^\\([A-Za-z]+)\*?/.exec(t);
      if (!m) break;
      const cmd = m[1];
      const src = new Src(t.slice(m[0].length));
      const color1 = () => { const model = src.readOpt(); return conv.colorOf(src.readArg(), model); };
      if (cmd === 'arrayrulecolor') color = color1();
      else if (cmd in RULES) {
        let w = /^(hline|cline)$/.test(cmd) && ruleW ? ruleW : RULES[cmd];
        const add = (range, dbl) => top.push({ w, range, double: dbl, color, dashed: /dash/.test(cmd), booktabs: /rule$/.test(cmd) });
        if (cmd === 'cline' || cmd === 'cmidrule' || cmd === 'cdashline' || cmd === 'Xcline') {
          const o = src.readOpt(); if (o) w = conv.len(o) || w;
          src.readOpt('(', ')');
          const r = /(\d+)\s*-\s*(\d+)/.exec(src.readArg());
          if (cmd === 'Xcline') w = conv.len(src.readArg()) || w;
          if (r) add([+r[1] - 1, +r[2] - 1]);
        } else if (cmd === 'hhline') {
          // one mark per column: - a rule, = two, ~ none
          let col = 0;
          for (const c of src.readArg().replace(/>\{[^}]*\}|[|:#tb\s]/g, '')) { if (c === '-' || c === '=') add([col, col], c === '='); col++; }
        } else {
          if (cmd === 'specialrule') { w = conv.len(src.readArg()) || w; src.readArg(); src.readArg(); }
          else if (cmd === 'Xhline' || cmd === 'pyxhline') w = conv.len(src.readArg().replace(/\\arrayrulewidth/, '0.4pt')) || w;
          else { const o = src.readOpt(); if (o) w = conv.len(o) || w; }
          const had = top.find((p) => !p.range);
          if (had && cmd === 'hline') had.double = true; else if (!had) add(null);
        }
      } else if (cmd === 'rowcolor') { shade = color1(); while (src.readOpt() !== null); }
      else if (cmd === 'addlinespace') space(conv.len(src.readOpt() || '0.5em') ?? em / 2);
      else if (cmd === 'noalign') { const v = /\\(?:vskip|vspace\*?)\s*\{?([-\d.]+\s*[a-z]{2})/.exec(src.readArg()); if (v) space(Math.max(0, conv.len(v[1]) || 0)); }
      else if (cmd === 'rowcolors' || cmd === 'hiderowcolors') conv.handlers[cmd].call(conv, src);
      else if (/^(morecmidrules|showrowcolors|nopagebreak|pagebreak|newpage|strut)$/.test(cmd)) src.readOpt();
      else if (/^end(first|last)?(head|foot)$/.test(cmd)) {
        // longtable: what came before is the head (or foot) of a page
        if (rows.length && top.length) at().bottom = top;
        parts[cmd.slice(3)] = rows;
        if (!rows.length) parts[`${cmd.slice(3)}Rules`] = top;
        parts.body = rows = [];
        top = []; before = 0;
      } else if (cmd === 'caption') { src.readOpt(); const c = src.readArg(); res.caption ??= c; }
      else if (cmd === 'label') { const l = src.readArg(); res.label ??= l; }
      else break;
      t = src.s.slice(src.i);
      moved = true;
    }
    // rules or a caption alone make no row; an empty one between two \\ does
    if (!t.trim() && (moved || !rows.length || idx === raws.length - 1)) return;
    const gap = gaps[idx] ? conv.len(gaps[idx]) || 0 : 0;
    rows.push({ raw: t, top, bottom: [], shade, before, after: Math.max(0, gap), colors: conv.top.rowColors });
    top = []; shade = null; before = 0;
  });
  // one table in Word: the first head, the body and the last foot (the
  // «continues on the next page» lines are Word's repeated header instead)
  const head = parts.firsthead?.length ? parts.firsthead : parts.head || [];
  const foot = parts.lastfoot || parts.lastfootRules ? parts.lastfoot || [] : parts.foot || [];
  if (top.length && at()) at().bottom = top;
  const all = [...head, ...parts.body, ...foot];
  const close = parts.lastfootRules || (parts.lastfoot ? null : parts.footRules);
  if (close && all.length && !/tblr/.test(name || '')) all.at(-1).bottom = [...all.at(-1).bottom, ...close];
  return { rows: all, head: head.length, ...res };
}

/** `\rotatebox{90}{x}` and kin → [the text, turned?] */
function turned(text) {
  const m = /^\s*(?:\\rotatebox\s*(?:\[[^\]]*\])?\s*\{\s*90\s*\}|\\(?:rotcell|rothead|turnbox\s*\{90\}))\s*(?=\{)/.exec(text);
  if (m) { const s = new Src(text.slice(m[0].length)); const a = s.readArg(); if (!s.s.slice(s.i).trim()) return [a, true]; }
  const e = /^\s*\\begin\{(?:sideways|turn\}\{90)\}([\s\S]*)\\end\{(?:sideways|turn)\}\s*$/.exec(text);
  return e ? [e[1], true] : [text, false];
}

Object.assign(Converter.prototype, {
  table(specText, body, width, name) {
    this.endPar();
    const orig = body;
    const fixed = this.fixes && this.fixes.get(`t\u0000${body}`);
    if (fixed) body = fixed;
    const n0 = this.container.blocks.length;
    this.tableOf(specText, body, width, name);
    if (this.review && this.finalPass) {
      const tb = this.container.blocks.slice(n0).find((b) => b.t === 'table');
      const grid = tb ? tb.rows.map((r) => r.cells.filter((c) => c.vmerge !== 'continue').map((c) => blocksText(c.blocks))) : null;
      const chk = tableCheck(this.pdf, grid, alnum(orig.replace(/\\[A-Za-z]+/g, '')).length > 0, tb && tb.region);
      this.review.tables.push({ body: orig, spec: specText, grid, pdf: chk.pdf, miss: chk.miss });
    }
  },

  /** adjustbox's keys that change a table's size. */
  fitOf(keys) {
    const k = (n) => { const m = new RegExp(`(?:^|,)\\s*${n}\\s*=\\s*\\{?([^,{}]+)`).exec(keys); return m && m[1].trim(); };
    const w = k('width'), max = k('max width'), s = k('scale');
    return w ? { to: this.len(w) } : max ? { max: this.len(max) } : s ? { by: +s || 1 } : null;
  },

  /** The table's side on the PDF page: 'center' | 'right' | 'left' | undefined. */
  tableSide(rows) {
    const pdf = this.pdf;
    const votes = [];
    for (const r of rows.slice(0, 3)) {
      const parts = r.cells.map((c) => blocksText(c.blocks).trim()).filter((t) => t.length);
      if (!parts.length || parts.join('').replace(/\s/g, '').length < 3) continue;
      const hit = pdf.find(parts.join(' '), { move: false, accept: (h) => h.at <= 1 });
      if (!hit) continue;
      const l = hit.line, c = (l.x0 + l.x1) / 2;
      const { left, right } = pdf.edges(l);
      if (Math.abs(c - (left + right) / 2) < 12 && l.x0 > left + 8) votes.push('center');
      else if (Math.abs(l.x1 - right) < 4 && l.x0 > left + 30) votes.push('right');
      else if (Math.abs(l.x0 - left) < 30) votes.push('left');
    }
    if (!votes.length) return undefined;
    return ['center', 'right', 'left'].map((k) => [k, votes.filter((v) => v === k).length]).sort((a, b) => b[1] - a[1])[0][0];
  },

  /** The boxes TeX made for this table (synctex.js): the ones with as many
   *  columns whose place on the page prints the table's first cells. */
  takeGrid(ncol, nrow, raws) {
    if (!this.grids) return null;
    const used = (this.gridsUsed ||= new Set());
    const keys = raws.slice(0, 3).flatMap((r) => splitCells(r.raw)).map((c) => this.plain(c).normalize('NFKC').replace(/\s+/g, '').toLowerCase()).filter((k) => k.length > 1);
    let best = null, top = 0.45;
    for (const g of this.grids) {
      if (used.has(g) || g.cols.length !== ncol) continue;
      g.key ??= this.pdf.textIn({ page: g.page, x0: g.x, x1: g.x + g.w, y0: g.y0, y1: g.y1 }).normalize('NFKC').replace(/\s+/g, '').toLowerCase();
      const seen = keys.length ? keys.filter((k) => g.key.includes(k)).length / keys.length : 0;
      if (keys.length && !seen) continue;
      const score = seen + (g.rows.length === nrow ? 0.5 : 0);
      if (score > top) { best = g; top = score; }
    }
    if (best) used.add(best);
    return best;
  },

  tableOf(specText, body, width, name) {
    const spec = parseSpec(specText, this);
    const align = this.top.align;
    const read = this.grouped(() => readRows(this, body, name));
    const rows = read.rows;
    if (read.caption) this.caption(read.caption, 'table');
    if (read.label) this.label(read.label);
    if (!rows.length) return;

    // the columns: as many as the widest row, spans counted
    const spanOf = (t) => +(/^\s*\\(?:multicolumn|pyxcell)\s*\{(\d+)\}/.exec(t)?.[1] || 1);
    for (const r of rows) r.cells = splitCells(r.raw);
    const ncol = Math.min(63, Math.max(spec.length, ...rows.map((r) => r.cells.reduce((n, c) => n + spanOf(c), 0))));
    while (spec.length < ncol) spec.push({ align: 'left', width: null, flex: 0, left: 0, right: 0, pre: '', post: '', padL: null, padR: null });
    const W = this.container.width || this.geom.textWidth;
    const pad = this.top.colSep ?? SEP;
    const padL = (c) => spec[c].padL ?? pad, padR = (c) => spec[c].padR ?? (spec[c + 1]?.padL === 0 ? 0 : pad);

    // TeX's own boxes give the widths and the height of a line; without them
    // (no SyncTeX), what the source says
    const grid = this.takeGrid(ncol, rows.length, rows);
    const fit = this.top.fit;
    const stretch = this.top.arrayStretch || 1;
    let size = this.top.size || this.bodySize;
    let strut = grid ? (Math.min(...grid.rows.map((r) => r.ht)) - (this.top.extraRowHeight || 0) - (this.top.rowSep || 0)) / 0.7 : 0;
    let line = strut / stretch;
    // (a size some class or macro set is only known by the page)
    const shown = grid && !fit && this.pdf.sizeIn({ page: grid.page, x0: grid.x, x1: grid.x + grid.w, y0: grid.y0, y1: grid.y1 });
    const sized = shown && Math.abs(shown - size) > 0.4;
    if (sized) size = shown;
    if (!(line > size * 0.95 && line < size * 2.4)) { line = this.linePitch(size); strut = line * stretch; }
    let scale = 1;
    if (fit && grid) scale = fit.by || (fit.to ? fit.to / grid.w : fit.max && grid.w > fit.max ? fit.max / grid.w : 1);
    else if (fit && fit.by) scale = fit.by;
    if (!(scale > 0.2 && scale < 4)) scale = 1;
    if (Math.abs(scale - 1) > 0.02) { size *= scale; line *= scale; strut *= scale; } else scale = 1;
    const cols = grid
      ? grid.cols.map((w) => w * scale)
      : spec.map((c, i) => (c.width ? c.width + padL(i) + padR(i) : null));
    const over = strut * 0.7 - line * 0.8; // (Word sets a line's baseline at 0.8 of its height, a row's strut at 0.7)
    const room = Math.max(0, over) + ((this.top.extraRowHeight || 0) + (this.top.rowSep || 0)) * scale;
    const below = Math.max(0, strut * 0.3 - line * 0.2 + Math.min(0, over)) + (this.top.rowSep || 0) * scale;
    const numbers = this.numberColumns(spec, rows);

    // cells
    const out = [];
    const down = new Array(ncol).fill(0); // rows still covered by a \multirow
    const up = []; // \multirow{-n}: written in its last row
    rows.forEach((r, ri) => {
      const cells = [];
      const mid = r.cells.some((c, i) => spec[i]?.v === 'center' || /\\(?:makecell|thead|Centerstack)(?![A-Za-z])(?!\s*\[[^\]]*[tb])/.test(c));
      const next = rows[ri + 1];
      // booktabs' own space around its rules
      const air = (list, k) => (list && list.some((p) => p.booktabs) ? size * k : 0);
      // (a longtable's head ends in its own rule)
      const above = r.top.length || !ri || ri !== read.head ? r.top : rows[ri - 1].bottom, under = next && !r.bottom.length ? next.top : r.bottom;
      // an invisible rule that makes the row higher
      const tall = Math.max(0, ...[...r.raw.matchAll(/\\rule\s*(?:\[([^\]]*)\])?\s*\{\s*0(?:\.0*)?\s*[a-z]*\s*\}\s*\{([^}]*)\}/g)].map((m) => (this.len(m[2]) || 0) + (m[1] ? this.len(m[1]) || 0 : 0) - strut * 0.7));
      const before = room + r.before + tall + air(above, 0.28), after = below + r.after + air(under, 0.17);
      let col = 0;
      for (let k = 0; k < r.cells.length && col < ncol; k++) {
        let text = r.cells[k].trim();
        let span = 1, cspec = spec[col], shd = null, vm = null, diag = null, turn = false;
        const mc = /^\\(multicolumn|pyxcell)\s*(?=\{\d+\})/.exec(text);
        if (mc) {
          const s = new Src(text.slice(mc[0].length));
          span = Math.max(1, Math.min(+s.readArg(), ncol - col));
          const own = s.readArg();
          text = s.readArg().trim();
          const sp = parseSpec(own, this)[0];
          if (mc[1] === 'pyxcell') cspec = { ...cspec, align: sp ? sp.align : cspec.align, right: spec[col + span - 1].right };
          else if (sp) cspec = { ...sp, multi: true };
        }
        const cc = /\\cellcolor\s*(\[[^\]]*\])?\s*\{([^}]*)\}(?:\[[^\]]*\]){0,2}/.exec(text);
        if (cc) { shd = this.colorOf(cc[2], cc[1] ? cc[1].slice(1, -1) : null); text = text.replace(cc[0], '').trim(); }
        const mr = /^\\multirow(?:cell|thead)?\s*(?:\[[^\]]*\])?\s*\{\s*(-?\d+)\s*\}/.exec(text);
        if (mr) {
          const s = new Src(text.slice(mr[0].length));
          s.readOpt();
          if (!/^\\multirow(cell|thead)/.test(text)) s.readArg(); // width
          s.readOpt();
          text = s.readArg();
          const n = Math.min(Math.abs(+mr[1]), +mr[1] > 0 ? rows.length - ri : ri + 1);
          if (+mr[1] < 0 && n > 1) up.push({ ri, col, n });
          else if (n > 1) { vm = 'restart'; for (let j = col; j < col + span; j++) down[j] = n - 1; }
        } else if (down[col] > 0) {
          vm = 'continue';
          for (let j = col; j < col + span; j++) down[j]--;
        }
        const dg = /^\\(diagbox|backslashbox|slashbox)\s*(?:\[[^\]]*\])?\s*(?=\{)/.exec(text);
        // a one-column tabular only stacks lines
        text = text.replace(/^\\begin\s*\{tabular\}\s*(\[[^\]]*\])?\s*\{(?:@\{\}|\s)*([lcr])(?:@\{\}|\s)*\}([^&]*?)\\end\s*\{tabular\}$/, (all, o, a, b) => (/\\(?:hline|toprule|begin)/.test(b) ? all : `\\makecell[${a}]{${b}}`));
        [text, turn] = turned(text);
        const cellW = cols.slice(col, col + span).every((w) => w) ? cols.slice(col, col + span).reduce((s, w) => s + w, 0) : null;
        const al = /^\\makecell\s*\[([^\]]*)\]/.exec(text)?.[1].match(/[lr]/)?.[0];
        const jc = al ? { l: 'left', r: 'right' }[al] : cspec.align;
        const opt = { width: cellW ? Math.max(10, cellW - padL(col) - padR(col + span - 1)) : 200, fmt: { align: jc, fit: null, rowColors: null, colSep: undefined, rowSep: undefined, floatIn: true, ...(scale !== 1 || sized ? { size } : {}) } };
        const make = (tex, j = jc) => {
          const bs = tex.trim() ? this.blocksOf(tex, 'TableText', opt) : [];
          if (!bs.some((b) => b.t === 'p')) bs.push({ t: 'p', style: 'TableText', pPr: {}, runs: [] });
          for (const b of bs) {
            if (b.t !== 'p') continue;
            b.pPr.jc ||= j;
            if (b.pPr.ind) delete b.pPr.ind.firstLine;
            b.pPr.spacing = { ...(b.pPr.spacing || {}), before: b.pPr.spacing?.before || 0, after: 0, line, rule: 'exact' };
          }
          return bs;
        };
        let blocks;
        if (vm === 'continue') blocks = make('');
        else if (dg) {
          // two headings, one on each side of a diagonal
          const s = new Src(text.slice(dg[0].length));
          const a = s.readArg(), b = s.readArg();
          diag = dg[1] === 'slashbox' ? 'tr2bl' : 'tl2br';
          blocks = diag === 'tl2br' ? [...make(b, 'right'), ...make(a, 'left')] : [...make(a, 'left'), ...make(b, 'right')];
        } else {
          const num = !cspec.multi && numbers[col] && numbers[col](text);
          blocks = make(num || `${cspec.pre || ''} ${text}${cspec.post || ''}`);
        }
        const ps = blocks.filter((b) => b.t === 'p');
        ps[0].pPr.spacing.before += before;
        ps.at(-1).pPr.spacing.after += after;
        const rule = (list) => {
          const hit = (list || []).filter((p) => !p.range || (col <= p.range[1] && col + span - 1 >= p.range[0]));
          if (!hit.length) return undefined;
          return { width: Math.max(...hit.map((h) => h.w)), val: hit.some((h) => h.double) ? 'double' : hit.some((h) => h.dashed) ? 'dashed' : 'single', color: hit.find((h) => h.color)?.color };
        };
        const vrule = (v) => v && { width: v.w || this.top.ruleWidth || 0.4, val: v.n > 1 ? 'double' : 'single', color: this.top.ruleColor };
        const borders = { top: rule(r.top), bottom: rule(r.bottom) };
        borders.left = vrule(cspec.multi ? cspec.left : col === 0 && spec[0].left) || undefined;
        borders.right = vrule(cspec.multi ? cspec.right : spec[col + span - 1].right) || undefined;
        const rc = r.colors, n = ri + 1;
        shd ||= r.shade || (rc && n >= rc.from ? rc[n % 2 ? 'odd' : 'even'] : null) || cspec.shd || null;
        // text that TeX fitted on one line keeps to it in Word, whose letters are
        // not of exactly the same width: the margin on its free side gives way
        const last = col + span - 1, tight = grid && !diag && spec.slice(col, last + 1).every((c) => !c.width && !c.flex);
        const give = (v, on) => (tight && on ? v * 0.35 : v);
        cells.push({
          blocks, col, span, vmerge: vm, borders, shd, diag, turn,
          padL: give(padL(col), jc !== 'left'), padR: give(padR(last), jc !== 'right'),
          vAlign: vm || mid || turn ? 'center' : cspec.v || 'top',
        });
        col += span;
      }
      while (col < ncol) {
        const vm = down[col] > 0 ? 'continue' : null;
        if (vm) down[col]--;
        const borders = { top: r.top.some((p) => !p.range) ? { width: r.top[0].w } : undefined, bottom: r.bottom.some((p) => !p.range) ? { width: r.bottom[0].w } : undefined };
        cells.push({ blocks: [{ t: 'p', style: 'TableText', pPr: { spacing: { before, after, line, rule: 'exact' } }, runs: [] }], col, span: 1, vmerge: vm, borders, shd: r.shade });
        col++;
      }
      // turned text needs the row as high as it is long
      const turnedLen = Math.max(0, ...cells.filter((c) => c.turn && !c.vmerge).map((c) => blocksText(c.blocks).length * size * 0.52 + 6));
      out.push({ cells, header: ri < read.head, height: turnedLen || undefined });
    });
    // a \multirow written at the bottom goes up to the first row it covers
    for (const { ri, col, n } of up) {
      const cell = (k) => out[k].cells.find((c) => c.col === col);
      const first = cell(ri - n + 1), from = cell(ri);
      if (!first || !from) continue;
      [first.blocks, from.blocks] = [from.blocks, first.blocks];
      for (let k = ri - n + 1; k <= ri; k++) if (cell(k)) Object.assign(cell(k), { vmerge: k === ri - n + 1 ? 'restart' : 'continue', vAlign: 'center' });
    }

    // its place across the page
    let jc = align === 'center' ? 'center' : align === 'right' ? 'right' : undefined;
    let ind = 0;
    if (!jc && !this.turned && this.container.kind !== 'cell' && this.pdf) {
      // the source does not say (a macro, an environment of its own…): the page does
      if (grid && scale === 1) {
        const { left, right } = this.pdf.edges({ page: grid.page, x0: grid.x, x1: grid.x + grid.w, y: grid.y0 });
        if (Math.abs(grid.x + grid.w / 2 - (left + right) / 2) < 4) jc = grid.x > left + 4 ? 'center' : undefined;
        else if (Math.abs(grid.x + grid.w - right) < 4) jc = 'right';
        else ind = Math.max(0, Math.round(grid.x - left));
      } else jc = this.tableSide(out);
    } else if (/^longt|^xltab/.test(name || '')) jc = 'center';
    if (ind < 2) ind = this.container.ind?.left || 0;
    // a table that is not a long one stays on one page, as LaTeX keeps it
    const keep = !/^long|^xltabular|^x?supertabular|^xtabular|^mpx/.test(name || '') && out.length <= 30;
    const auto = spec.map((c) => !c.width && !c.flex);
    this.gap(this.pending.around || 0);
    this.pending.around = 0;
    this.addBlock({
      t: 'table', rows: out, cols, auto, exact: !!grid, flex: spec.map((c) => c.flex), total: width ? width * scale : null, max: Math.max(W, grid ? grid.w * scale : 0),
      region: grid && grid.rows.length >= rows.length ? { page: grid.page, x0: grid.x, x1: grid.x + grid.w, y0: grid.y0, y1: grid.y1, base: grid.rows[0].v } : null,
      jc, ind: jc ? 0 : ind, padding: pad, keep, line, scale: size / this.bodySize,
    });
    this.pending.noIndent = true;
    if (/^longt|^xltab/.test(name || '')) this.pending.around = 12; // \LTpost
  },

  /** Columns of numbers aligned on their decimal mark (siunitx S, dcolumn D):
   *  a function that pads each number with figure spaces to the same shape. */
  numberColumns(spec, rows) {
    const NUM = /^\s*([-+]?)(\d*)(?:[.,](\d*))?\s*$/;
    return spec.map((c, i) => {
      if (!c.S) return null;
      const got = rows.map((r) => NUM.exec(r.cells[i] || '')).filter((m) => m && (m[2] || m[3]));
      const int = Math.max(0, ...got.map((m) => m[1].length + m[2].length)), dec = Math.max(0, ...got.map((m) => (m[3] || '').length));
      return (text) => {
        const m = NUM.exec(text);
        if (!m || !(m[2] || m[3])) return /^\s*[-+]?[\d.,]+[eE][-+]?\d+\s*$/.test(text) ? `\\num{${text.trim()}}` : null;
        const fig = '\u2007', d = m[3] || '';
        return fig.repeat(int - m[1].length - m[2].length) + `\\num{${text.trim()}}` + (d || !dec ? '' : '\u2008') + fig.repeat(dec - d.length);
      };
    });
  },

  /** threeparttable's notes: small lines under the table, from its left edge. */
  tableNotes(body) {
    this.endPar();
    const bs = this.container.blocks;
    const tb = [...bs].reverse().find((b) => b.t === 'table');
    const W = this.container.width || this.geom.textWidth;
    const w = tb && tb.cols.every((c) => c) ? tb.cols.reduce((a, b) => a + b, 0) : W;
    const left = tb && tb.jc === 'center' ? Math.max(0, (W - w) / 2) : 0;
    this.grouped(() => {
      this.top.align = 'left';
      for (const [k, part] of body.split(/\\item(?![A-Za-z])/).entries()) {
        if (!k) { this.exec(new Src(part, this.file)); this.endPar(); continue; } // \small, \footnotesize…
        const src = new Src(part, this.file);
        const mark = src.readOpt();
        const p = this.openPar('TableText');
        p.pPr.ind = { left, right: left, firstLine: 0 };
        if (mark) { this.run(mark, { va: 'superscript' }); this.text(' '); }
        this.exec(src);
        this.endPar();
      }
    });
    if (tb && tb.keep) tb.keepLast = true;
  },
});

/** The text of some blocks (paragraphs, their runs, the maths read out). */
export function blocksText(bs) {
  const out = [];
  const walk = (x) => {
    if (!x) return;
    if (Array.isArray(x)) { x.forEach(walk); return; }
    if (x.t === 'p' && out.length) out.push(' ');
    if (x.t === 'text') out.push(x.text);
    // the maths read out, its parts apart (a fraction's numerator and denominator, a script)
    else if (x.t === 'math') out.push(String(x.xml).replace(/<\/m:(num|den|sub|sup|deg)>/g, ' ').replace(/<m:t[^>]*>([^<]*)<\/m:t>/g, '$1').replace(/<[^>]+>/g, ''));
    else if (x.t === 'tab' || x.t === 'br') out.push(' ');
    if (x.runs) walk(x.runs);
    if (x.t === 'table') x.rows.forEach((r) => r.cells.forEach((c) => walk(c.blocks)));
  };
  walk(bs);
  return out.join('').replace(/\s+/g, ' ').trim();
}
