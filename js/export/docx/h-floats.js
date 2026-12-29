/* Floats and boxes: figure/table, captions, images, minipages and
 * subfigures, centring, quotes, framed boxes, theorems — and the pictures
 * Word cannot draw (TikZ…), taken from the compiled PDF. */
import { Converter, handle } from './convert.js';
import { env } from './h-text.js';

// Drawn by LaTeX, not representable as Word content: cropped from the PDF.
export const CROP_ENVS = ['tikzpicture', 'pgfpicture', 'circuitikz', 'tikzcd', 'forest', 'pspicture', 'picture', 'axis', 'algorithmic', 'algorithm2e', 'chemfig', 'xy', 'feynman', 'feynmandiagram', 'mermaid', 'dot2texi', 'asy', 'gnuplot', 'qtree', 'dependency', 'tcbraster'];

const squash = (s) => String(s).normalize('NFKC').replace(/\s+/g, '').toLowerCase();

handle({
  includegraphics(src) {
    src.readStar();
    const opt = src.readOpt() || '';
    src.readOpt();
    const file = src.readArg().trim();
    this.image(file, opt);
  },
  includesvg(src) { const opt = src.readOpt() || ''; this.image(src.readArg().trim(), opt); },
  caption(src) {
    src.readStar();
    const short = src.readOpt();
    const text = src.readArg();
    void short;
    this.caption(text, null, !!this.inSub);
  },
  captionof(src) { src.readStar(); const type = src.readArg().trim(); src.readOpt(); const text = src.readArg(); this.caption(text, type); },
  subcaption(src) { src.readOpt(); this.caption(src.readArg(), null, true); },
  subcaptionbox(src) { src.readOpt(); const cap = src.readArg(); src.readOpt(); src.readOpt(); const body = src.readArg(); this.miniBox(null, () => { this.run(body); this.caption(cap, null, true); }); },
  subfloat(src) { const cap = src.readOpt(); src.readOpt(); const body = src.readArg(); this.miniBox(null, () => { this.run(body); if (cap) this.caption(cap, null, true); }); },
  subref(src) { this.ref(src.readArg().trim(), 'sub'); },
  qed() { this.text('□'); },
  qedsymbol() { this.text('□'); },
});

const FLOATS = { figure: 'figure', 'figure*': 'figure', table: 'table', 'table*': 'table', wrapfigure: 'figure', wraptable: 'table', sidewaysfigure: 'figure', sidewaystable: 'table', SCfigure: 'figure', SCtable: 'table', subfigure: 'sub', subtable: 'sub', listing: 'listing', algorithm: 'algorithm', floatrow: 'figure' };

env({
  ...Object.fromEntries(Object.keys(FLOATS).map((n) => [n, function (src, name) {
    const kind = FLOATS[name];
    if (kind === 'sub') {
      src.readOpt();
      const w = src.readArg();
      const body = src.readEnv(name);
      this.miniBox(this.len(w), () => { this.inSub = true; try { this.run(body); this.endPar(); } finally { this.inSub = false; } }, true);
      return;
    }
    if (/^sideways/.test(name) && !this.turned && this.sectionable) { this.section({ landscape: true }, () => this.envs[name.replace('sideways', '')].call(this, src, name)); return; }
    if (name.endsWith('*') && this.columns && this.sectionable) { this.section({ cols: null }, () => this.envs[name.slice(0, -1)].call(this, src, name)); return; }
    let side = null, wide = 0;
    if (/^wrap/.test(name)) { src.readOpt(); side = /[ro]/i.test(src.readArg()) ? 'right' : 'left'; src.readOpt(); wide = this.len(src.readArg()) || 0; } else src.readOpt();
    const body = src.readEnv(name);
    if (wide > 20 && this.cont.length === 1) { this.wrapped(kind, side, wide, body); return; }
    if (kind === 'algorithm' && this.crops) {
      // an algorithm is drawn by its package: the whole float, cropped
      const crop = this.takeCrop('algorithm');
      if (crop) { this.endPar(); const p = this.openPar('Figure'); p.pPr.jc = 'center'; p.runs.push(crop); this.endPar(); return; }
    }
    this.float(kind, body);
  }])),
  center(src) { this.aligned(src.readEnv('center'), 'center'); },
  flushleft(src) { this.aligned(src.readEnv('flushleft'), 'left'); },
  flushright(src) { this.aligned(src.readEnv('flushright'), 'right'); },
  minipage(src) {
    src.readOpt(); src.readOpt(); src.readOpt();
    const w = src.readArg();
    const body = src.readEnv('minipage');
    this.miniBox(this.len(w), () => this.run(body), true);
  },
  // boxes that only scale or turn what they hold: the content
  ...Object.fromEntries(['adjustbox', 'turn', 'rotate'].map((n) => [n, function (src, name) {
    src.readArg();
    this.run(src.readEnv(name));
  }])),
  ...Object.fromEntries(['landscape', 'sidewayspage'].map((n) => [n, function (src, name) { const body = src.readEnv(name); this.section({ landscape: true }, () => this.run(body)); }])),
  ...Object.fromEntries(['multicols', 'multicols*'].map((n) => [n, function (src, name) {
    const count = Math.max(1, Math.min(6, parseInt(src.readArg(), 10) || 2));
    const head = src.readOpt();
    const body = src.readEnv(name);
    if (head) this.run(head);
    const gap = this.top.columnSep || 10, W = this.container.width || this.geom.textWidth;
    this.section({ cols: count > 1 ? { count, gap, width: (W - gap * (count - 1)) / count } : null }, () => this.run(body));
  }])),
  quote(src) { this.indented(src.readEnv('quote'), 'Quote'); },
  quotation(src) { this.indented(src.readEnv('quotation'), 'Quote', true); },
  verse(src) { this.indented(src.readEnv('verse'), 'Quote'); },
  adjustwidth(src) { const l = this.len(src.readArg()) || 0; const r = this.len(src.readArg()) || 0; this.indented(src.readEnv('adjustwidth'), null, false, { left: l, right: r }); },
  ...Object.fromEntries(['framed', 'mdframed', 'tcolorbox', 'shaded', 'leftbar', 'snugshade', 'fbox'].map((n) => [n, function (src, name) {
    const opt = src.readOpt() || '';
    const body = src.readEnv(name);
    this.framed(body, opt, name);
  }])),
  proof(src) {
    const opt = src.readOpt();
    const body = src.readEnv('proof');
    this.endPar();
    this.pending.noIndent = true;
    this.openPar();
    this.run(opt || this.names.proof, { i: true });
    this.text('. ');
    this.run(body);
    if (!/\\qed/.test(body)) {
      if (!this.par) this.openPar();
      this.handlers.hfill.call(this);
      this.text('□');
    }
    this.endPar();
  },
  ...Object.fromEntries(CROP_ENVS.map((n) => [n, function (src, name) {
    src.readOpt();
    src.readEnv(name);
    const crop = this.takeCrop(name);
    if (crop) this.put(crop);
    else this.warn(`Un entorno ${name} no se pudo copiar del PDF (falta el índice SyncTeX).`);
  }])),
});

Object.assign(Converter.prototype, {
  /** \begin{wrapfigure}: a one-cell table the text runs around, as Word does it. */
  wrapped(kind, side, width, body) {
    this.endPar();
    const blocks = [], kinds = this.floatKind, pending = this.pending;
    this.pending = { before: null, pageBreak: false, noIndent: true };
    this.floatKind = kind;
    this.cont.push({ blocks, kind: 'cell', parStyle: 'Normal', width });
    try { this.grouped(() => { this.run(body); this.endPar(); }); } finally { this.cont.pop(); this.floatKind = kinds; this.pending = pending; }
    this.container.blocks.push({ t: 'table', wrap: side, rows: [{ cells: [{ blocks }] }], cols: [width], padding: 0 });
  },

  /** \begin{figure} … : its content in source order, the caption where it is. */
  float(kind, body) {
    this.endPar();
    const saved = this.floatKind;
    this.floatKind = kind;
    this.floatFirst = this.container.blocks.length;
    // (LaTeX's \intextsep around it)
    if (this.floatFirst) this.pending.around = 12;
    // (setspace sets floats in single spacing)
    try { this.grouped(() => { if (this.doc.pkgs.has('setspace')) this.top.stretch = 1; this.run(body); this.endPar(); }); } finally { this.floatKind = saved; }
    // keep the float together: every paragraph but the last keeps with the next
    const blocks = this.container.blocks;
    // (a table too: LaTeX never splits a float table across pages)
    for (let k = this.floatFirst; k < blocks.length; k++) {
      const b = blocks[k], last = k === blocks.length - 1;
      if (b.t === 'p' && !last) b.pPr.keepNext = true;
      if (b.t === 'table') {
        b.rows.forEach((r, i) => {
          if (last && i === b.rows.length - 1) return;
          for (const c of r.cells) for (const cb of c.blocks || []) if (cb.t === 'p') (cb.pPr ||= {}).keepNext = true;
        });
      }
    }
    if (this.cont.length === 1) { this.floatId = (this.floatId || 0) + 1; for (const b of blocks.slice(this.floatFirst)) b.float = this.floatId; }
    this.pending.noIndent = false;
    this.pending.around = 12;
  },

  /** The number LaTeX gave this caption (from the .aux, through its \label). */
  capNumber() { return this.nextCapNumber || null; },

  /** The caption form of a kind read anywhere in the PDF: a line that starts
   *  with the class's word or any word followed by a number and ":" / "." whose
   *  rest is a caption of the .lof/.lot. */
  pdfCapForm(ck) {
    const pdf = this.pdf;
    if (!pdf) return null;
    this.capFormPdf ||= {};
    if (ck in this.capFormPdf) return this.capFormPdf[ck];
    const all = Object.values(this.contents || {}).flat();
    const entries = all.filter((e) => e && e.level === ck).map((e) => this.plain(e.title || '').replace(/\s+/g, '').toLowerCase().slice(0, 14)).filter(Boolean);
    let found = null;
    for (const l of pdf.lines) {
      const m = /^(\S+(?:\s\S+)?\s)(\d+(?:[.\-–]\d+)*)([:.—–-]\s?)(.*)$/.exec(l.text);
      if (!m) continue;
      const rest = m[4].replace(/\s+/g, '').toLowerCase();
      if (entries.some((e) => rest.startsWith(e))) { found = { before: m[1], after: m[3].endsWith(' ') ? m[3] : `${m[3]} ` }; break; }
    }
    this.capFormPdf[ck] = found;
    return found;
  },

  /** A caption: the label ("Figura 3:", "Table 2.1.") as the PDF prints it. */
  caption(text, type = null, sub = false) {
    this.endPar();
    const kind = type || this.floatKind || 'figure';
    const isTable = /^table|^tab/.test(kind);
    const pdf = this.pdf;
    const plainText = this.plain(text);
    // the caption's own line: a label ("Figura 2.1:", "(a)") or nothing before
    // the text, not a paragraph that happens to use the same words
    const capLike = (h) => {
      const pre = pdf.prefixOf(h);
      return !pre || (pre.length <= 40 && /(?:[A-Z]?\d+(?:[.\-–]\d+)*[a-z]?|\([a-z]\)|\b[A-Z]\b|\b[IVXLC]+)\s*[:.—–-]?\s*$/.test(pre));
    };
    const hit = pdf && plainText ? pdf.find(plainText, { accept: capLike }) : null;
    let prefix = hit ? pdf.prefixOf(hit) : '';
    // a narrow caption (threeparttable, minipage) or some classes (IEEE) put its label on the line above
    let above = false;
    if (hit && !prefix && !sub && hit.at === 0) {
      const prev = pdf.lines[hit.line.i - 1];
      if (prev && prev.page === hit.line.page && prev.text.length < 30 && /^\D{0,20}(?:[A-Z]?\d+(?:[.\-–]\d+)*[a-z]?|\s[IVXLC]+)\s*[:.—–-]?\s*$/.test(prev.text.trim())) {
        prefix = prev.text.trim();
        above = !/[:.—–-]$/.test(prefix) && Math.abs(prev.x0 + prev.x1 - hit.line.x0 - hit.line.x1) < 12;
      }
    }
    // (inside a box of its own, its place on the page says nothing of the style)
    const look = hit && pdf.styleAt(hit);
    if (look && (sub || this.container.kind === 'cell' || (look.align === 'left' && look.x0 > 30))) Object.assign(look, { align: hit.line.key.length + 3 < squash(plainText).length ? 'both' : 'center', x0: 0 });
    if (hit) (this.measured[sub ? 'subcaption' : isTable ? 'tcaption' : 'caption'] ||= []).push(look);
    // the label's form as the PDF writes it ("Tabla 2: ", "Fig. 2.1 — "), learnt
    // from the captions found there; the class's default only as a last resort
    const ck = isTable ? 'table' : 'figure';
    this.capForm ||= {};
    if (hit && prefix && !sub) {
      const m = /^(.*?)([A-Z]?\d+(?:[.\-–]\d+)*[a-z]?)(\D*)$/.exec(prefix);
      if (m) this.capForm[ck] = { before: m[1], after: m[3] };
    }
    if (!hit && !sub) {
      const n = this.capNumber(kind) || (this.capCount[ck] || 0) + 1;
      const f = this.capForm[ck] || this.pdfCapForm(ck);
      prefix = f ? `${f.before}${n}${f.after}` : `${isTable ? this.names.table : this.names.figure} ${n}: `;
    }
    if (!sub) this.capCount[isTable ? 'table' : 'figure'] = (this.capCount[isTable ? 'table' : 'figure'] || 0) + 1;
    const p = this.openPar(sub ? 'SubCaption' : isTable ? 'TableCaption' : 'Caption');
    p.pPr.keepNext = isTable;
    // a caption under a table: the table's last row holds on to it
    { const bs = this.container.blocks; const prev = bs[bs.indexOf(p) - 1]; if (prev && prev.t === 'table' && prev.keep) prev.keepLast = true; }
    // bookmarks: the list of figures/tables points here, a \label names the number
    if (!sub) {
      const id = this.bmId++;
      const k = this.capCount[isTable ? 'table' : 'figure'];
      p.runs.push({ t: 'bm', id, name: `_${isTable ? 'Tab' : 'Fig'}${k}` });
      p.lofEnd = { t: 'bm', id, end: true };
    }
    const anchor = this.anchorStart(sub ? 'sub' : isTable ? 'table' : 'figure');
    if (prefix) {
      // the number inside the prefix: "Figura 1.3:" → bookmark around "1.3",
      // "(a)" → around "a"
      const ms = [...prefix.matchAll(/\(([a-z])\)|([A-Z]?\d+(?:[.\-–]\d+)*[a-z]?|\b[A-Z](?:\.\d+)*\b|\b[IVXLC]+$)/g)];
      const m = ms[ms.length - 1];
      if (m) {
        const core = m[1] || m[2];
        const at = m.index + (m[1] ? 1 : 0);
        if (at > 0) p.runs.push({ t: 'text', text: prefix.slice(0, at), f: {} });
        p.runs.push(anchor.start, { t: 'text', text: core, f: {} }, anchor.end);
        const rest = prefix.slice(at + core.length);
        if (above) p.runs.push({ t: 'br' });
        else p.runs.push({ t: 'text', text: rest + (/\s$/.test(rest) ? '' : ' '), f: {} });
      } else p.runs.push({ t: 'text', text: `${prefix} `, f: {} });
      // the prefix may be in another font (bold "Figura 1:")
      if (above) { for (const r of p.runs) if (r.t === 'text') r.f = { ...r.f, sc: false }; } else if (hit) {
        const st = this.prefixFace(hit);
        if (st) for (const r of p.runs) if (r.t === 'text') r.f = { ...r.f, ...st };
      }
    }
    anchor.runs = p.runs;
    this.run(text);
    if (this.par !== p) this.par = p;
    if (p.lofEnd) p.runs.push(p.lofEnd);
    this.endPar();
    this.anchor = anchor;
  },

  /** Bold/italic of the caption's label when it differs from the caption text. */
  prefixFace(hit) {
    const l = hit.line;
    const first = l.items[0];
    let n = 0, body = first;
    for (const it of l.items) { const k = squash(it.str).length; if (n + k > hit.at) { body = it; break; } n += k; }
    if (!first || first === body) return null;
    const f = {};
    if (first.font.bold !== body.font.bold) f.b = first.font.bold;
    if (first.font.italic !== body.font.italic) f.i = first.font.italic;
    if (first.font.smallCaps !== body.font.smallCaps) f.sc = first.font.smallCaps;
    if (first.fill !== body.fill) f.color = first.fill || '000000';
    if (first.font.family !== body.font.family) f.font = first.font.family;
    if (Math.abs(first.size - body.size) > 0.4) f.size = first.size;
    return Object.keys(f).length ? f : null;
  },

  aligned(body, align) {
    this.endPar();
    this.grouped(() => { this.top.align = align; this.run(body); this.endPar(); });
    this.pending.noIndent = true;
  },

  indented(body, style, indentFirst = false, ind = null) {
    this.endPar();
    const em = this.bodySize;
    const i = ind || { left: 2.5 * em, right: 2.5 * em };
    const c = { blocks: this.container.blocks, kind: 'quote', parStyle: style || this.container.parStyle || 'Normal', ind: i, width: (this.container.width || this.geom.textWidth) - i.left - i.right };
    this.cont.push(c);
    const saved = this.pending.noIndent;
    try { this.pending.noIndent = !indentFirst; this.run(body); this.endPar(); } finally { this.cont.pop(); }
    void saved;
    this.pending.noIndent = true;
  },

  /** A framed box: a one-cell table with the box's border and background. */
  framed(body, opt, name, box = null) {
    this.endPar();
    const o = (k) => { const m = new RegExp(`(?:^|,)\\s*${k}\\s*=\\s*(\\{(?:[^{}]|\\{[^{}]*\\})*\\}|[^,\\]]+)`).exec(opt); return m ? m[1].trim().replace(/^\\{([\\s\\S]*)\\}$/, '$1') : null; };
    const col = o('colback') || o('backgroundcolor');
    const frame = o('colframe') || o('linecolor');
    const title = o('title') || o('frametitle');
    const shd = box ? box.fill : col ? this.colorOf(col) : name === 'shaded' || name === 'snugshade' ? 'E6E6E6' : (name === 'tcolorbox' ? 'F2F2F2' : null);
    const bc = box ? box.stroke || '000000' : frame ? this.colorOf(frame) : name === 'tcolorbox' ? '404040' : '000000';
    const full = this.container.width || this.geom.textWidth;
    const sep = box ? this.len('\\fboxsep') : 0;
    const W = box?.width ? Math.min(full, box.width + 2 * sep + 0.8) : full;
    // rule widths: boxrule for all sides, leftrule… for one (tcolorbox); linewidth (mdframed)
    const base = box ? (box.stroke ? this.len('\\fboxrule') : 0) : this.len(o('boxrule') || o('linewidth') || (name === 'tcolorbox' ? '0.5mm' : '0.4pt'));
    const side = (k) => { const v = o(`${k}rule`); const w = v != null ? this.len(v) : base; return w > 0.05 ? { color: bc, width: w } : null; };
    const b = name === 'leftbar' ? { left: { width: 2, color: bc } } : name === 'shaded' || name === 'snugshade' ? {} : { top: side('top'), bottom: side('bottom'), left: side('left'), right: side('right') };
    // the room inside: each package's own
    const tcb = name === 'tcolorbox';
    const L = (keys, dflt) => { for (const k of keys) { const v = o(k) != null ? this.len(o(k)) : null; if (v != null) return v + (tcb ? 2.85 : 0); } return dflt; };
    const pad = L(['left', 'innerleftmargin'], box ? sep : tcb ? 14.2 : 9), padR = L(['right', 'innerrightmargin'], box ? sep : tcb ? 14.2 : 9);
    const over = L(['top', 'innertopmargin'], box ? sep : tcb ? 8.5 : 6), under = L(['bottom', 'innerbottommargin'], box ? sep : tcb ? 8.5 : 6);
    const width = W - pad - padR;
    const cell = (blocks, shade, borders, t, u) => {
      const ps = blocks.filter((x) => x.t === 'p');
      if (ps.length) {
        ps[0].pPr.spacing = { ...(ps[0].pPr.spacing || {}), before: (ps[0].pPr.spacing?.before || 0) + t };
        ps.at(-1).pPr.spacing = { ...(ps.at(-1).pPr.spacing || {}), after: u };
      }
      return { cells: [{ blocks, borders, shd: shade, vAlign: 'top', padL: pad, padR }] };
    };
    const strip = title && (tcb || o('colbacktitle') || o('frametitlebackgroundcolor'));
    const tfmt = { b: tcb ? /bfseries|\\bf\b/.test(o('fonttitle') || '') : true };
    const tc = o('coltitle');
    if (tc) tfmt.color = this.colorOf(tc); else if (strip && tcb) tfmt.color = 'FFFFFF';
    const rows = [];
    let inner;
    if (title && /attach title to upper/.test(opt)) {
      // the title runs in, at the start of the first paragraph
      inner = this.blocksOf(`{${tc ? `\\color{${tc}}` : ''}${o('fonttitle') || '\\bfseries'} ${title}}\\quad ${body}`, 'Normal', { width });
    } else {
      inner = this.blocksOf(body, 'Normal', { width });
      const head = title ? this.blocksOf(title, 'Normal', { width, fmt: tfmt }) : [];
      if (strip) rows.push(cell(head, this.colorOf(o('colbacktitle') || o('frametitlebackgroundcolor') || '') || bc, { ...b, bottom: undefined }, 3, 3));
      else inner.unshift(...head);
    }
    rows.push(cell(inner, shd, strip ? { ...b, top: undefined } : b, over, under));
    const skip = (k) => { const v = o(k) != null ? this.len(o(k)) : null; return v ?? this.para.pitch / 2; };
    this.gap(skip('before skip'));
    this.addBlock({ t: 'table', rows, cols: [W], jc: W < full - 2 && this.top.align === 'center' ? 'center' : undefined, padding: pad, keep: inner.length < 30 });
    this.pending.noIndent = true;
    this.pending.afterDisplay = true; // (a blank line starts a new, indented one)
    this.pending.before = skip('after skip');
  },

  /** Space over a block that has none of its own (a table): a thin paragraph. */
  gap(v) {
    const bs = this.container.blocks, prev = bs.at(-1);
    const h = (this.pending.before || 0) + v;
    this.endPar();
    this.pending.before = null;
    if (!prev || h < 1) return;
    if (prev.t === 'p') prev.pPr.spacing = { ...(prev.pPr.spacing || {}), after: Math.max(prev.pPr.spacing?.after ?? (prev.style === 'Normal' ? this.para.parskip : 0), h) };
    else bs.push({ t: 'p', style: 'Normal', pPr: { spacing: { before: 0, after: 0, line: h, rule: 'exact' } }, runs: [] });
  },

  /** A minipage / subfigure: side by side with its neighbours (a borderless
   *  table row), unless text separates them. */
  miniBox(width, fill, sideBySide = true) {
    const W = this.container.width || this.geom.textWidth;
    const w = width || W;
    const blocks = [];
    const savedPar = this.par, savedPending = this.pending, align = this.top.align;
    this.par = null;
    this.pending = { before: null, pageBreak: false, noIndent: true };
    this.cont.push({ blocks, kind: 'cell', parStyle: 'Normal', width: w });
    const n = this.fmt.length;
    this.fmt.push({ ...this.top });
    try { fill(); this.endPar(); } finally { this.fmt.length = n; this.cont.pop(); this.par = savedPar; this.pending = savedPending; }
    // an \hfill or \quad between two boxes is the gap of the row, not text
    if (this.par && this.lastMini && this.par.runs.every((r) => r.t === 'tab' || (r.t === 'text' && !r.text.replace(/[\s\u00a0\u2000-\u200b]/g, '')))) {
      const bl = this.container.blocks;
      const i = bl.lastIndexOf(this.par);
      if (i >= 0 && bl[i - 1] === this.lastMini) { bl.splice(i, 1); this.par = null; this.lastMini.spread = true; }
    }
    // reuse the row of the minipage just before, if nothing came in between
    const prev = this.container.blocks[this.container.blocks.length - 1];
    const cell = { blocks, vAlign: 'top' };
    if (sideBySide && prev && prev.t === 'table' && prev.mini && !this.par && this.lastMini === prev) {
      prev.rows[0].cells.push(cell);
      prev.cols.push(w);
      // \hfill between the boxes: they share the whole line, as on paper
      if (prev.spread) { const sum = prev.cols.reduce((a, b) => a + b, 0); if (sum < W) prev.cols = prev.cols.map((c) => (c * W) / sum); }
    } else if (w >= W - 1) {
      // as wide as the text: nothing goes beside it, its lines just stay together
      this.endPar();
      blocks.slice(0, -1).forEach((b) => { if (b.t === 'p') b.pPr.keepNext = true; });
      this.container.blocks.push(...blocks);
      return;
    } else {
      this.endPar();
      const t = { t: 'table', mini: true, rows: [{ cells: [cell] }], cols: [w], jc: align === 'center' ? 'center' : undefined, padding: 2 };
      this.container.blocks.push(t);
      this.lastMini = t;
      return;
    }
    this.lastMini = prev;
  },
});
