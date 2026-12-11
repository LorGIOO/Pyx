/* Tables: tabular and its relatives, as native Word tables. Rules, column
 * alignment and widths, spans, colours: everything the source says. */
import { Converter } from './convert.js';
import { env } from './h-text.js';
import { Src, splitRows, splitCells } from './reader.js';
import { tableCheck, alnum } from './review-check.js';

const RULES = { hline: 0.4, toprule: 0.8, midrule: 0.5, bottomrule: 0.8, cline: 0.4, cmidrule: 0.5, specialrule: 0.8, hhline: 0.4, Xhline: 0.8, firsthline: 0.4, lasthline: 0.4 };

/** "l|c|p{3cm}" → [{ align, width, X, left, right, pre }] (vertical rules as counts). */
export function parseSpec(spec, conv) {
  const cols = [];
  const src = new Src(String(spec || ''));
  let pendingLeft = 0, pre = '';
  while (!src.done) {
    const c = src.s[src.i];
    if (/\s/.test(c)) { src.i++; continue; }
    src.i++;
    if (c === '|') { if (cols.length) cols[cols.length - 1].right++; else pendingLeft++; continue; }
    if (c === '@' || c === '!') { src.readArg(); continue; }
    if (c === '>') { pre += src.readArg(); continue; }
    if (c === '<') { src.readArg(); continue; }
    if (c === '*') {
      const n = parseInt(src.readArg(), 10) || 1;
      const inner = src.readArg();
      src.s = inner.repeat(n) + src.s.slice(src.i);
      src.i = 0;
      continue;
    }
    const col = { align: 'left', width: null, X: false, left: pendingLeft, right: 0, pre };
    pendingLeft = 0; pre = '';
    if (c === 'c' || c === 'C') col.align = 'center';
    else if (c === 'r' || c === 'R') col.align = 'right';
    else if (c === 'l' || c === 'L' || c === 'J') col.align = 'left';
    else if (c === 'p' || c === 'm' || c === 'b') { col.width = conv ? conv.len(src.readArg()) : null; col.align = 'both'; col.v = c === 'm' ? 'center' : c === 'b' ? 'bottom' : 'top'; }
    else if (c === 'X') { col.X = true; col.align = /\\centering/.test(col.pre) ? 'center' : /\\raggedleft/.test(col.pre) ? 'right' : 'both'; }
    else if (c === 'S') { if (src.s[src.i] === '[') src.readOpt(); col.align = 'center'; col.S = true; }
    else if (c === 'D') { src.readArg(); src.readArg(); src.readArg(); col.align = 'center'; }
    else if (c === 'Q' || c === 'X') { src.readOpt(); }
    else continue;
    if (/\\centering/.test(col.pre)) col.align = 'center';
    else if (/\\raggedleft/.test(col.pre)) col.align = 'right';
    else if (/\\raggedright/.test(col.pre)) col.align = 'left';
    cols.push(col);
  }
  if (pendingLeft && cols.length) cols[cols.length - 1].right += pendingLeft;
  return cols;
}

const TABULARS = ['tabular', 'tabular*', 'tabularx', 'tabulary', 'longtable', 'longtable*', 'xltabular', 'supertabular', 'array', 'tabu', 'longtabu', 'tblr', 'longtblr', 'NiceTabular'];

env(Object.fromEntries(TABULARS.map((n) => [n, function (src, name) {
  let width = null;
  if (name === 'tabular*' || name === 'tabularx' || name === 'tabulary' || name === 'xltabular') width = this.len(src.readArg());
  if (/^(tabu|longtabu)$/.test(name)) { const m = /^\s*to\s*([^\s{]+)/.exec(src.s.slice(src.i)); if (m) { src.i += m[0].length; width = this.len(m[1]); } }
  if (/longtable|tblr/.test(name)) src.readOpt();
  src.readOpt();
  let spec = src.readArg();
  if (/tblr/.test(name)) { const m = /colspec\s*=\s*\{([^}]*)\}/.exec(spec); spec = m ? m[1].replace(/Q\[[^\]]*\]/g, 'l') : spec; }
  const body = src.readEnv(name);
  this.table(spec, body, width, name);
}])));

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
      const chk = tableCheck(this.pdf, grid, alnum(orig.replace(/\\[A-Za-z]+/g, '')).length > 0);
      this.review.tables.push({ body: orig, spec: specText, grid, pdf: chk.pdf, miss: chk.miss });
    }
  },
  /** The table's side on the PDF page: 'center' | 'right' | 'left' | undefined. */
  tableSide(rows) {
    const pdf = this.pdf;
    const { left, right } = pdf.geometry;
    const mid = (left + right) / 2;
    const votes = [];
    for (const r of rows.slice(0, 3)) {
      const parts = r.cells.map((c) => blocksText(c.blocks).trim()).filter((t) => t.length);
      if (!parts.length || parts.join('').replace(/\s/g, '').length < 3) continue;
      const hit = pdf.find(parts.join(' '), { move: false, accept: (h) => h.at <= 1 });
      if (!hit) continue;
      const l = hit.line, c = (l.x0 + l.x1) / 2;
      if (Math.abs(c - mid) < 12 && l.x0 > left + 8) votes.push('center');
      else if (Math.abs(l.x1 - right) < 4 && l.x0 > left + 30) votes.push('right');
      else if (Math.abs(l.x0 - left) < 30) votes.push('left');
    }
    if (!votes.length) return undefined;
    const best = ['center', 'right', 'left'].map((k) => [k, votes.filter((v) => v === k).length]).sort((a, b) => b[1] - a[1])[0];
    return best[1] ? best[0] : undefined;
  },

  tableOf(specText, body, width, name) {
    const spec = parseSpec(specText, this);
    const align = this.top.align;
    const rows = [];
    let pendingTop = [];
    let rowShade = null, header = null, captionTex = null, skipping = false;
    // the rules' colour and weight as the document set them (\arrayrulecolor, \arrayrulewidth)
    let ruleColor = this.top.ruleColor || null;
    const ruleW = this.top.ruleWidth || null;
    const vColor = ruleColor;
    const raws = splitRows(this.macros.expandStructure(body));
    raws.forEach((raw, idx) => {
      let t = raw;
      // the rules and commands in front of a row
      for (;;) {
        t = t.replace(/^(\s|%[^\n]*\n)+/, '');
        const m = /^\\([A-Za-z]+)\*?/.exec(t);
        if (!m) break;
        const cmd = m[1];
        const src = new Src(t.slice(m[0].length));
        if (cmd === 'arrayrulecolor') { const model = src.readOpt(); ruleColor = this.colorOf(src.readArg(), model); t = src.s.slice(src.i); continue; }
        if (cmd in RULES) {
          let range = null, w = cmd === 'hline' || cmd === 'cline' ? ruleW || RULES[cmd] : RULES[cmd];
          if (cmd === 'cline' || cmd === 'cmidrule') {
            if (cmd === 'cmidrule') { src.readOpt(); src.readOpt('(', ')'); }
            const r = /(\d+)\s*-\s*(\d+)/.exec(src.readArg());
            if (r) range = [+r[1] - 1, +r[2] - 1];
          } else if (cmd === 'specialrule') { w = this.len(src.readArg()) || 0.8; src.readArg(); src.readArg(); }
          else if (cmd === 'hhline') src.readArg();
          else { const o = src.readOpt(); if (o) w = this.len(o) || w; }
          const dup = pendingTop.find((p) => !p.range && !range);
          if (dup && cmd === 'hline') dup.double = true;
          else pendingTop.push({ w, range, booktabs: /rule$/.test(cmd), color: ruleColor });
          t = src.s.slice(src.i);
          continue;
        }
        if (cmd === 'rowcolor') { const model = src.readOpt(); rowShade = this.colorOf(src.readArg(), model); t = src.s.slice(src.i); continue; }
        if (cmd === 'addlinespace' || cmd === 'noalign' || cmd === 'rule') { src.readOpt(); if (cmd !== 'addlinespace') src.readArg(); t = src.s.slice(src.i); continue; }
        if (/^end(first)?head$|^end(last)?foot$/.test(cmd)) {
          if (cmd === 'endfirsthead') { header = rows.length; skipping = 'head'; }
          else if (cmd === 'endhead') { if (header === null) header = rows.length; else rows.splice(header); skipping = false; }
          else if (cmd === 'endfoot') { skipping = 'foot'; }
          else if (cmd === 'endlastfoot') { skipping = false; }
          t = src.s.slice(src.i);
          continue;
        }
        if (cmd === 'caption') { src.readOpt(); captionTex = src.readArg(); t = src.s.slice(src.i); continue; }
        if (cmd === 'label') { const l = src.readArg(); this.pendingTableLabel = l; t = src.s.slice(src.i); continue; }
        break;
      }
      void skipping;
      const last = idx === raws.length - 1;
      if (!t.trim()) {
        // rules after the last \\ close the table
        if (last && rows.length) rows[rows.length - 1].bottom = pendingTop;
        else if (!last && pendingTop.length && rows.length) rows[rows.length - 1].bottom = pendingTop;
        if (!last) pendingTop = [];
        return;
      }
      rows.push({ raw: t, top: pendingTop, shade: rowShade });
      pendingTop = [];
      rowShade = null;
    });
    if (pendingTop.length && rows.length) rows[rows.length - 1].bottom = [...(rows[rows.length - 1].bottom || []), ...pendingTop];
    if (captionTex) this.caption(captionTex, 'table');
    if (this.pendingTableLabel) { this.label(this.pendingTableLabel); this.pendingTableLabel = null; }

    // widths
    const ncol = Math.max(spec.length, ...rows.map((r) => splitCells(r.raw).length));
    while (spec.length < ncol) spec.push({ align: 'left', width: null, X: false, left: 0, right: 0, pre: '' });
    const pad = 6; // \tabcolsep
    const W = width || null;
    let cols = spec.map((c) => (c.width ? c.width + 2 * pad : null));
    if (spec.some((c) => c.X)) {
      const fixed = cols.reduce((s, w) => s + (w || 0), 0);
      const nX = spec.filter((c) => c.X).length;
      const each = Math.max(30, ((W || this.container.width || this.geom.textWidth) - fixed) / nX);
      cols = spec.map((c, i) => (c.X ? each : cols[i]));
    }
    const allKnown = cols.every((w) => w);

    // cells
    const out = [];
    const down = new Array(ncol).fill(0); // rows still covered by a \multirow
    for (const r of rows) {
      const cells = [];
      let col = 0;
      const raw = splitCells(r.raw);
      for (let k = 0; k < raw.length && col < ncol; k++) {
        let text = raw[k].trim();
        let span = 1, cspec = spec[col], vm = null, shd = r.shade;
        const mc = /^\\multicolumn\s*\{(\d+)\}/.exec(text);
        if (mc) {
          const s = new Src(text.slice(mc[0].length));
          const sp = parseSpec(s.readArg(), this)[0];
          span = Math.max(1, Math.min(+mc[1], ncol - col));
          text = s.readArg().trim();
          if (sp) cspec = { ...sp, left: sp.left, right: sp.right, multi: true };
        }
        const mr = /^\\multirow\s*(\[[^\]]*\])?\s*\{(-?\d+)\}/.exec(text);
        if (mr) {
          const s = new Src(text.slice(mr[0].length));
          s.readOpt();
          s.readArg(); // width
          s.readOpt();
          text = s.readArg();
          const n = Math.abs(+mr[2]);
          if (n > 1) { vm = 'restart'; for (let j = col; j < col + span; j++) down[j] = n - 1; }
        } else if (down[col] > 0) {
          vm = 'continue';
          for (let j = col; j < col + span; j++) down[j]--;
        }
        const cc = /\\cellcolor\s*(\[[^\]]*\])?\s*\{([^}]*)\}/.exec(text);
        if (cc) { shd = this.colorOf(cc[2], cc[1] ? cc[1].slice(1, -1) : null); text = text.replace(cc[0], ''); }
        // siunitx S column: a bare number is typeset as \num (decimal marker, grouping)
        if (cspec.S && /^\s*[-+]?\d*[.,]?\d+(?:[eE][-+]?\d+)?\s*$/.test(text)) text = `\\num{${text.trim()}}`;
        const cellW = allKnown ? cols.slice(col, col + span).reduce((s, w) => s + w, 0) : null;
        const blocks = vm === 'continue' ? [] : this.blocksOf((cspec.pre || '') + ' ' + text, 'TableText', { width: cellW ? cellW - 2 * pad : 200, fmt: { align: cspec.align === 'both' ? 'left' : cspec.align } });
        for (const b of blocks) if (b.t === 'p') { b.pPr.jc = b.pPr.jc || (cspec.align === 'both' ? 'left' : cspec.align); if (b.pPr.ind) delete b.pPr.ind.firstLine; }
        const borders = {};
        const rule = (list) => {
          const hit = (list || []).filter((p) => !p.range || (col <= p.range[1] && col + span - 1 >= p.range[0]));
          if (!hit.length) return undefined;
          const w = Math.max(...hit.map((h) => h.w));
          return { width: w, val: hit.some((h) => h.double) ? 'double' : 'single', color: hit.find((h) => h.color)?.color };
        };
        borders.top = rule(r.top);
        borders.bottom = rule(r.bottom);
        const leftN = cspec.multi ? cspec.left : (col === 0 ? spec[0].left : 0);
        const rightN = cspec.multi ? cspec.right : spec[col + span - 1].right;
        if (leftN) borders.left = { width: ruleW || 0.4, val: leftN > 1 ? 'double' : 'single', color: vColor };
        if (rightN) borders.right = { width: ruleW || 0.4, val: rightN > 1 ? 'double' : 'single', color: vColor };
        // booktabs leaves a little air around its rules
        if (r.top && r.top.some((p) => p.booktabs)) for (const b of blocks) if (b.t === 'p') { b.pPr.spacing = { ...(b.pPr.spacing || {}), before: 2.5 }; break; }
        if (r.bottom && r.bottom.some((p) => p.booktabs)) { const lb = blocks.filter((b) => b.t === 'p').pop(); if (lb) lb.pPr.spacing = { ...(lb.pPr.spacing || {}), after: 2 }; }
        cells.push({ blocks, span, vmerge: vm, borders, shd, vAlign: cspec.v || 'center' });
        col += span;
      }
      while (col < ncol) { cells.push({ blocks: [], span: 1, vmerge: down[col] > 0 ? 'continue' : null }); if (down[col] > 0) down[col]--; col++; }
      out.push({ cells, header: header !== null && out.length < header });
    }
    let jc = align === 'center' ? 'center' : align === 'right' ? 'right' : undefined;
    // where the PDF put it, when the source does not say (a macro, an
    // environment of the document's own, \hfill…): its first rows' lines
    if (!jc && this.pdf) jc = this.tableSide(out);
    // a table that is not a long one stays on one page, as LaTeX keeps it
    const keep = !/longtable|longtabu|longtblr|xltabular|supertabular/.test(name || '') && out.length <= 30;
    this.addBlock({ t: 'table', rows: out, cols: allKnown ? cols : null, widthPct: !allKnown && W ? (W / this.geom.textWidth) * 100 : null, jc: jc || (this.floatKind ? 'center' : undefined), padding: pad, keep });
    if (this.floatKind) { const bl = this.container.blocks; void bl; }
    this.pending.noIndent = true;
  },
});

/** The text of some blocks (paragraphs, their runs, the maths read out). */
export function blocksText(bs) {
  const out = [];
  const walk = (x) => {
    if (!x) return;
    if (Array.isArray(x)) { x.forEach(walk); return; }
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
