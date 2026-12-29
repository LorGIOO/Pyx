/* Lists: itemize, enumerate, description (and enumitem's variants). The
 * label of each list (•, 1., (a), i)…), its indents and spacing are read
 * from the PDF, so any customisation comes out as printed. */
import { Converter, handle } from './convert.js';
import { env } from './h-text.js';

const BULLETS = ['•', '–', '∗', '·'];
const ENUM = [['decimal', '%1.'], ['lowerLetter', '(%1)'], ['lowerRoman', '%1.'], ['upperLetter', '%1.']];

const romanVal = (s) => {
  const v = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 };
  let n = 0;
  const t = s.toLowerCase();
  for (let k = 0; k < t.length; k++) { const a = v[t[k]], b = v[t[k + 1]] || 0; n += a < b ? -a : a; }
  return n;
};

/** "3." → { fmt:'decimal', text:'%1.', start:3 }; "(b)" → lowerLetter … */
export function parseLabel(label) {
  const m = /^(\D*?)(\d+|[ivxlcdm]+|[IVXLCDM]+|[a-z]|[A-Z])(\D*)$/.exec(label.trim());
  if (!m) return null;
  const [, pre, core, post] = m;
  if (/\p{L}/u.test(post)) return null; // (a word: not a label)
  let fmt, start;
  if (/^\d+$/.test(core)) { fmt = 'decimal'; start = +core; }
  else if (/^[ivxlcdm]+$/.test(core) && (core.length > 1 || core === 'i')) { fmt = 'lowerRoman'; start = romanVal(core); }
  else if (/^[IVXLCDM]+$/.test(core) && (core.length > 1 || core === 'I')) { fmt = 'upperRoman'; start = romanVal(core); }
  else if (/^[a-z]$/.test(core)) { fmt = 'lowerLetter'; start = core.charCodeAt(0) - 96; }
  else { fmt = 'upperLetter'; start = core.charCodeAt(0) - 64; }
  return { fmt, text: `${pre}%1${post}`, start };
}

handle({
  item(src) {
    const opt = src.readOpt();
    const c = this.listCont();
    if (!c) { if (opt) this.run(opt); return; }
    this.endPar();
    const L = c.list;
    L.count++;
    // what the item says, to find it in the PDF
    const peek = this.plain(src.s.slice(src.i, src.i + 160).split(/\\(?:item|question|(?:sub)*part|(?:[Cc]orrect)?[Cc]hoice)\b|\\(?:begin|end)\s*\{/)[0].replace(/^([^$]{12,}?)(?:\$|\\[[(])[^]*$/, '$1')).slice(0, 40);
    // (a very short item: a line that says its label and nothing else)
    const alone = (h) => h && this.pdf.prefixOf(h) && this.pdf.prefixOf(h).length <= 4 && h.line.key.length === h.at + h.key.length;
    const near = this.pdf && peek.length > 1 && peek.length <= 3 ? this.pdf.find(peek, { move: false, accept: alone }) : null;
    const hit = alone(near) ? near : this.pdf && peek.length > 3 ? this.pdf.find(peek, { move: false, accept: (h) => this.pdf.prefixOf(h).length <= (L.kind === 'description' || opt ? 60 : 9) }) : null;
    if (hit) this.measureItem(L, hit);
    c.item = { pending: true, numPr: { numId: L.numId, ilvl: 0 }, ind: { left: L.textLeft, hanging: L.textLeft - L.labelLeft }, textLeft: L.textLeft };
    const p = this.openPar('ListParagraph');
    if (L.count > 1 && L.itemGap != null) p.pPr.spacing = { ...(p.pPr.spacing || {}), before: L.itemGap };
    if (L.count === 1 && L.topGap != null) p.pPr.spacing = { ...(p.pPr.spacing || {}), before: Math.max(L.topGap, p.pPr.spacing?.before || 0) };
    if (L.kind === 'description' || opt !== null) {
      // a label of its own: written out, no automatic number
      delete p.pPr.numPr;
      if (L.kind === 'description') {
        p.pPr.ind = { left: L.textLeft, hanging: L.textLeft - L.parentLeft };
        if (L.descGuess) (L.descPars ||= []).push(p);
        if (hit) { const it = hit.line.items[0]; L.face = { b: it.font.bold, ...(it.fill && it.fill !== '000000' ? { color: it.fill } : {}) }; }
        if (opt) { this.run(opt, L.face || { b: true }); this.text(' '); }
      } else {
        const x = hit && this.pdf.prefixOf(hit) ? hit.line.x0 - this.pdf.edges(hit.line).left : Math.max(0, L.labelLeft - (this.plain(opt || '').length || 1) * this.bodySize * 0.5);
        p.pPr.ind = { left: L.textLeft, hanging: Math.max(0, L.textLeft - x) };
        p.pPr.tabs = [{ val: 'left', pos: L.textLeft }];
        if (opt) this.run(opt);
        p.runs.push({ t: 'tab' });
      }
    }
  },
});

const LISTS = ['itemize', 'enumerate', 'description', 'compactitem', 'compactenum', 'compactdesc', 'itemize*', 'enumerate*', 'description*', 'inparaenum', 'asparaenum', 'asparaitem', 'list'];

env(Object.fromEntries(LISTS.map((n) => [n, function (src, name) {
  const kind = /enum/.test(name) ? 'enumerate' : /desc/.test(name) ? 'description' : name === 'list' ? 'custom' : 'itemize';
  let opt = src.readOpt();
  if (name === 'list') { opt = src.readArg(); src.readArg(); }
  const body = src.readEnv(name);
  this.list(kind, opt, body);
}])));

Object.assign(Converter.prototype, {
  listCont() {
    for (let k = this.cont.length - 1; k >= 0; k--) {
      if (this.cont[k].list) return this.cont[k];
      if (this.cont[k].kind === 'cell' || this.cont[k].kind === 'note') return null;
    }
    return null;
  },

  list(kind, opt, body) {
    this.endPar();
    const parent = this.listCont();
    const depth = this.cont.filter((c) => c.list).length;
    const em = this.bodySize;
    const parentLeft = parent ? parent.list.textLeft : (this.container.ind?.left || 0);
    const leftmargin = [2.5, 2.2, 1.87, 1.7][Math.min(depth, 3)] * em;
    const L = {
      kind, depth, count: 0, parentLeft,
      textLeft: parentLeft + leftmargin, labelLeft: parentLeft + leftmargin - 0.5 * em, // (labelLeft: where the label ends, all are set flush right)
      numId: null, fmt: null, measured: false,
    };
    // the format: the first item's label in the PDF decides (measureItem);
    // until then, LaTeX's default for this depth.
    const enumDepth = this.cont.filter((c) => c.list && c.list.kind === 'enumerate').length;
    const itemDepth = this.cont.filter((c) => c.list && c.list.kind === 'itemize').length;
    L.fmt = kind === 'enumerate'
      ? { fmt: ENUM[Math.min(enumDepth, 3)][0], text: ENUM[Math.min(enumDepth, 3)][1], start: 1 }
      : { fmt: 'bullet', text: BULLETS[Math.min(itemDepth, 3)], start: 1 };
    if (opt && kind === 'enumerate') {
      // enumitem: label=(\alph*) ; enumerate package: [(a)]
      const lab = /label\s*=\s*\{?([^,}]*)\}?/.exec(opt);
      const sample = lab ? lab[1].replace(/\\arabic\*/, '1').replace(/\\alph\*/, 'a').replace(/\\Alph\*/, 'A').replace(/\\roman\*/, 'i').replace(/\\Roman\*/, 'I') : !/=/.test(opt) ? opt.replace(/[1]/, '1') : null;
      const f = sample ? parseLabel(this.plain(sample)) : null;
      if (f) L.fmt = f;
      const st = /start\s*=\s*(\d+)/.exec(opt);
      if (st) L.fmt.start = +st[1];
    }
    L.numId = this.newList(L);
    const c = { blocks: this.container.blocks, kind: 'list', list: L, parStyle: 'ListParagraph', width: (this.container.width || this.geom.textWidth) - L.textLeft, ind: { left: L.textLeft } };
    this.cont.push(c);
    try { this.run(body); this.endPar(); } finally { this.cont.pop(); }
    if (L.bottomGap != null) this.pending.before = L.bottomGap;
    this.pending.noIndent = true;
  },

  /** A Word numbering for one list (its own, so every list keeps its looks). */
  newList(L) {
    const id = this.numbering.abstracts.length + 1;
    this.numbering.abstracts.push({ id, levels: [this.levelOf(L)], list: L });
    this.numbering.nums.push({ id, abstract: id });
    return id;
  },
  levelOf(L) {
    return {
      start: L.fmt.start || 1, fmt: L.fmt.fmt, text: L.fmt.text, jc: L.kind === 'enumerate' ? 'right' : 'right',
      left: L.textLeft, hanging: L.textLeft - L.labelLeft,
      font: L.fmt.fmt === 'bullet' ? L.fmt.font || this.bodyFamily : undefined, f: L.kind === 'description' ? undefined : L.face,
    };
  },

  /** Read the label and the indents of a list from one of its items in the PDF. */
  measureItem(L, hit) {
    const pdf = this.pdf;
    const line = hit.line;
    // inside a box or a cell, its indents count from the box's own text
    const g = { ...pdf.edges(line) }, box = this.cont.findLast((c) => c.kind === 'cell'), home = g.left;
    if (box) {
      const over = pdf.lines[line.i - 1];
      box.left ??= box.blocks.length && over && over.page === line.page && line.y - over.y < pdf.para.pitch * 3 && over.x0 < line.x0 + 1 ? over.x0 : home + (pdf.xAt(hit) || 0) - L.textLeft;
      g.left = box.left;
    }
    const x = (end) => { const v = pdf.xAt(hit, end); return v == null ? null : v + home - g.left; };
    const textX = x();
    const label = pdf.prefixOf(hit);
    const firstNow = !L.measured;
    if (!L.measured) {
      L.measured = true;
      if (L.kind === 'description') {
        // the label starts the line; the item's later lines show its indent
        // the next real line (not a lowered letter of a logo) on the same page
        let next = null;
        for (let k = 1; k <= 4; k++) {
          const n = pdf.lines[line.i + k];
          if (!n || n.page !== line.page) break;
          if ((n.text || '').trim().length < 3 || n.y - line.y < pdf.para.pitch * 0.6) continue;
          next = n;
          break;
        }
        const em = this.bodySize || 10;
        L.parentLeft = Math.max(0, Math.round((line.x0 - g.left) * 2) / 2);
        const nx = next ? next.x0 - g.left : null;
        if (next && next.y - line.y < pdf.para.pitch * 1.6 && nx > L.parentLeft + 1 && nx < L.parentLeft + 4 * em) L.textLeft = Math.round(nx * 2) / 2;
        else { L.textLeft = L.parentLeft + em * 1.5; L.descGuess = true; }
      } else if (textX != null && textX > 1) {
        L.textLeft = Math.round(textX * 2) / 2;
        if (label) L.labelLeft = Math.max(0, x(true));
        let n = 0, last = null, text = null;
        for (const it of line.items) { const k = it.str.replace(/\s/g, '').length; if (n + k > hit.at) { text = it; break; } n += k; if (k) last = it; }
        if (label && last && n === hit.at) {
          // its own letters: a coloured number, one in a painted circle
          const first = line.items[0], f = {};
          if (first.bg) f.color = first.bg; else if (first.fill !== text.fill && first.fill) f.color = first.fill;
          if (first.font.bold && L.kind === 'enumerate') f.b = true;
          if (first.font.italic && L.kind === 'enumerate') f.i = true;
          L.face = f;
        }
      }
      if (label && L.kind !== 'description') {
        const f = L.kind === 'enumerate' ? parseLabel(label) : null;
        if (f) L.fmt = { ...f, start: Math.max(1, f.start - L.count + 1) };
        else if (L.kind === 'itemize' && label.length <= 3) L.fmt = { fmt: 'bullet', text: label, start: 1 };
      }
      if (!label && L.kind === 'itemize') {
        // a drawn square, as babel's Spanish sets them
        const sq = (pdf.pages[line.page - 1].art || []).find((r) => r.fill && r.x1 <= line.x0 && r.x0 > line.x0 - line.size * 2 && r.y1 <= line.y + 1 && r.y0 > line.y - line.size
          && r.x1 - r.x0 < line.size * 0.6 && Math.abs(r.x1 - r.x0 - r.y1 + r.y0) < line.size * 0.1);
        if (sq) {
          L.fmt = { fmt: 'bullet', text: '▪', start: 1, font: 'Segoe UI Symbol' };
          L.labelLeft = Math.max(0, sq.x1 - g.left);
          if (sq.fill !== '#000000') L.face = { color: sq.fill };
        }
      }
      // space above the list
      const prev = pdf.lines[line.i - 1];
      if (prev && prev.page === line.page) L.topGap = Math.max(0, line.y - prev.y - pdf.para.pitch);
      const abs = this.numbering.abstracts.find((a) => a.list === L);
      if (abs) abs.levels = [this.levelOf(L)];
    } else if (L.kind === 'description' && L.descGuess) {
      // the first items were one line long: a later one shows the hanging indent
      const em = this.bodySize || 10;
      const n = pdf.lines[line.i + 1];
      const nx = n && n.page === line.page && (n.text || '').trim().length >= 3 ? n.x0 - g.left : null;
      if (nx != null && n.y - line.y < pdf.para.pitch * 1.6 && nx > L.parentLeft + 1 && nx < L.parentLeft + 4 * em) {
        L.textLeft = Math.round(nx * 2) / 2;
        L.descGuess = false;
        for (const q of L.descPars || []) q.pPr.ind = { left: L.textLeft, hanging: L.textLeft - L.parentLeft };
      }
    }
    // between items: the space over the first ones seen after plain text
    if (!firstNow) {
      const prev = pdf.lines[line.i - 1], before = this.container.blocks.at(-1);
      const v = prev && prev.page === line.page && prev.col === line.col && before?.t === 'p' ? line.y - prev.y - pdf.para.pitch : null;
      if (v != null && v < pdf.para.pitch * 4) L.itemGap = L.itemGap == null || v < L.itemGap - 1 ? Math.max(0, v) : L.itemGap;
    }
  },
});
