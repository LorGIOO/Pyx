/* Document structure: headings, title block, abstract, contents lists. */
import { Converter, handle } from './convert.js';
import { env } from './h-text.js';
import { fromRoman } from './bands.js';

export const COVER = /overlay|remember picture|AddToShipout|eso-pic|pagecolor|textblock|current page|\\put\s*\(|wallpaper|background/;
const LEVEL = { part: -1, chapter: 0, section: 1, subsection: 2, subsubsection: 3, paragraph: 4, subparagraph: 5 };
const squash = (s) => String(s).normalize('NFKC').replace(/\s+/g, '').toLowerCase();

handle({
  ...Object.fromEntries(Object.keys(LEVEL).map((k) => [k, function (src) { this.heading(src, k); }])),
  addchap(src) { src.readOpt(); this.heading(src, 'chapter', true); },
  addsec(src) { src.readOpt(); this.heading(src, 'section', true); },
  addpart(src) { src.readOpt(); this.heading(src, 'part', true); },
  minisec(src) { const t = src.readArg(); this.endPar(); this.openPar(); this.run(t, { b: true }); this.endPar(); this.pending.noIndent = true; },
  appendix() { this.inAppendix = true; },
  frontmatter() {}, mainmatter() {}, backmatter() {},
  title(src) { src.readOpt(); this.docMeta.title = src.readArg(); },
  subtitle(src) { this.docMeta.subtitle = src.readArg(); },
  author(src) { src.readOpt(); this.docMeta.author = src.readArg(); },
  date(src) { this.docMeta.date = src.readArg(); },
  and() { this.text('  '); },
  maketitle() { this.section({ cols: null }, () => this.makeTitle()); },
  twocolumn(src) { const head = src.readOpt(); if (head) this.section({ cols: null }, () => this.run(head)); },
  onecolumn() {},
  IEEEauthorblockN(src) { this.run(src.readArg()); this.put({ t: 'br' }); },
  IEEEauthorblockA(src) { this.run(src.readArg()); },
  IEEEauthorrefmark(src) { this.run(src.readArg(), { va: 'superscript' }); },
  ...Object.fromEntries(['IEEEPARstart', 'lettrine'].map((n) => [n, function (src) { src.readOpt(); const a = src.readArg(), b = src.readArg(); this.run(`${a}${b}`); }])),
  IEEEmembership(src) { this.run(src.readArg()); },
  tableofcontents() { this.contentsList('toc'); },
  // LaTeX's own list-writer, under any extension (\@starttoc{tocA})
  '@starttoc'(src) {
    const ext = this.plain(this.macros.expandAll(src.readArg())).trim();
    if (this.contents[ext]?.length) this.contentsList(ext);
  },
  listoffigures() { this.contentsList('lof'); },
  listoftables() { this.contentsList('lot'); },
});

env({
  abstract(src) { this.abstract(src.readEnv('abstract')); },
  IEEEkeywords(src) { this.abstract(src.readEnv('IEEEkeywords'), 'Index Terms—'); },
  keyword(src) { this.abstract(src.readEnv('keyword'), 'Keywords: '); },
  titlepage(src) {
    const body = src.readEnv('titlepage');
    this.endPar();
    // a cover drawn over the page (TikZ overlay, eso-pic…): the PDF page itself, behind the text
    const cover = COVER.test(body) && this.takeCrop('titlepage');
    if (cover) {
      const p = this.openPar();
      p.keep = true;
      p.pPr.spacing = { before: 0, after: 0, line: 1, rule: 'exact' };
      p.runs.push({ ...cover, page: true, x: 0, y: 0, cx: this.geom.w, cy: this.geom.h });
      this.endPar();
      this.pending.pageBreak = true;
      return;
    }
    this.section({ cols: null }, () => { this.run(body); this.endPar(); });
    this.pending.pageBreak = true;
  },
});

Object.assign(Converter.prototype, {
  /** Word heading level (1…) of a LaTeX sectioning command. */
  wordLevel(kind) {
    const top = this.hasParts ? -1 : this.hasChapters ? 0 : 1;
    return Math.max(1, LEVEL[kind] - top + 1);
  },

  /** The .toc entry of this heading (consumed in order). */
  tocEntry(kind, title) {
    const q = this.contents.toc;
    const key = squash(title).slice(0, 24);
    for (let k = this.tocAt || 0; k < Math.min(q.length, (this.tocAt || 0) + 8); k++) {
      // (memoir lists an appendix as such: it is a chapter)
      if ((q[k].level === 'appendix' ? 'chapter' : q[k].level) === kind && (squash(this.plain(q[k].title)).startsWith(key) || key.startsWith(squash(this.plain(q[k].title)).slice(0, 24)))) {
        this.tocAt = k + 1;
        return { ...q[k], index: k };
      }
    }
    return null;
  },

  /** \paragraph: a title that opens the line its text goes on in. */
  runInTitle(kind, title, num, star) {
    const pdf = this.pdf, plain = this.plain(title);
    if (!plain) return false;
    const hit = pdf && pdf.find(plain, { move: false, accept: (h) => !pdf.isHeader(h.line) && squash(pdf.prefixOf(h)).replace(/[.:)]$/, '') === squash(num).replace(/[.:)]$/, '') });
    if (hit && hit.line.key.length <= hit.at + squash(plain).length + 1) return false;
    if (hit) pdf.cursor = hit.line.i + 1;
    this.pending.noIndent = true;
    const p = this.openPar();
    const it = hit && hit.line.items[0], f = it ? { b: it.font.bold, i: it.font.italic, ...(it.font.smallCaps ? { sc: true } : {}), ...(it.fill && it.fill !== '#000000' ? { color: it.fill } : {}) } : { b: true };
    const anchor = this.anchorStart('heading'), n = p.runs.length;
    if (num) { this.numberRuns(num, num, anchor, p.runs); for (const r of p.runs.slice(n)) if (r.t === 'text') r.f = f; this.text('\u2002'); } else p.runs.push(anchor.start);
    this.run(title, f);
    if (!num) p.runs.push(anchor.end);
    anchor.runs = p.runs;
    p.runs.push({ t: 'text', text: '\u2003', f: {} });
    p.runIn = p.runs.length;
    this.headings.push({ kind, num, title: plain, star });
    if (!star) this.resetCounters(kind);
    this.anchor = anchor;
    return true;
  },

  heading(src, kind, forceStar = false) {
    const star = src.readStar() || forceStar;
    const short = src.readOpt();
    const title = src.readArg();
    void short;
    this.endPar();
    const plainTitle = this.plain(title);
    this.contentsGap(plainTitle);
    const entry = this.tocEntry(kind, plainTitle);
    const num = entry && !star ? entry.num : '';
    if (/paragraph$/.test(kind) && this.runInTitle(kind, title, num, star)) return;
    const lvl = this.wordLevel(kind);
    const style = `Heading${lvl}`;
    // how the PDF shows it
    const pdf = this.pdf;
    // the heading's own line: only its number (or nothing) before the title,
    // and the title runs to the end of the line when it is short
    const headingLike = (h) => {
      const pre = squash(pdf.prefixOf(h));
      const p = pre.replace(/[.:)]$/, ''), n = squash(num).replace(/[.:]$/, '');
      // («II.» for II, «A.» for II-A; any plain number where the .toc says none)
      if (pre && !(n ? n.endsWith(p) || p.endsWith(n) || (/^[ivxlc]+$/.test(p) && fromRoman(p) === +n.split('.').at(-1)) : !star && /^(?:[a-z]?\d+(?:[.-]\d+)*|[ivxlc]+|[a-z])$/.test(p))) return false;
      if (pdf.isHeader(h.line)) return false; // (the running header says it too)
      return h.key.length >= 30 || h.line.key.length - h.at - h.key.length <= 1;
    };
    // (what the line says beside the title is little: more, and it is a sentence)
    const own = (h, t) => (h && h.line.key.length - squash(t).length < 14 ? h : null);
    const look = (t) => (pdf && squash(t).length > 1 ? own(pdf.find(t, { move: false, accept: headingLike }), t) : null);
    // (a logo's letters stand on several heights: the words before it)
    const hit = look(plainTitle) || look(plainTitle.split(/\S*TeX/)[0]);
    if (hit) pdf.cursor = hit.line.i + 1;
    let prefix = hit ? pdf.prefixOf(hit) : '';
    let prefixLine = '', label = null;
    const labelStyle = kind === 'part' ? 'partLabel' : 'chapterLabel';
    if (hit && !prefix && !star) {
      const prev = pdf.lines[hit.line.i - 1];
      if (prev && prev.page === hit.line.page && hit.line.y - prev.y < hit.line.size * 4 && prev.text.length < 40 && (num ? squash(prev.text).includes(squash(num)) : /^(chapter|part)$/.test(kind))) {
        prefixLine = prev.text;
        label = { ...pdf.styleAt({ line: prev, at: 0 }), after: null, line: prev };
        (this.measured[labelStyle] ||= []).push(label);
      }
    }
    if (!hit && num) prefix = kind === 'chapter' || kind === 'part' ? '' : num;
    if (!hit && num && (kind === 'chapter' || kind === 'part')) prefixLine = `${kind === 'part' ? this.names.part : this.inAppendix ? this.names.appendix : this.names.chapter} ${num}`;
    if (hit) (this.measured[`h:${kind}`] ||= []).push({ ...pdf.styleAt(hit), ...(label ? { opens: label.atTop } : {}), titleX: prefix ? pdf.xAt(hit) : null });
    this.usedHeadings.add(kind);

    // the anchor a \label right after the heading names: the number
    const anchor = this.anchorStart('heading');
    const mark = { level: lvl, page: hit?.line.page, prefix: prefixLine || prefix, num, title: plainTitle, numRuns: [] };
    if (prefixLine) {
      const p = this.openPar(kind === 'part' ? 'PartLabel' : 'ChapterLabel');
      p.pPr.keepNext = true;
      if (label) p.at = label.line;
      if (this.pending.pageBreak) { p.pPr.pageBreakBefore = true; this.pending.pageBreak = false; }
      // a number on a painted box: room on both sides, as the box has
      // (a joiner first, so the space is not dropped at the start of the line)
      const boxed = label?.bg;
      if (boxed) p.runs.push({ t: 'text', text: '\u200d\u2007', f: {} });
      this.numberRuns(prefixLine, num, anchor, p.runs);
      // (a huge number, out in the margin)
      const big = label && num && label.line.items.find((i) => squash(i.str) === squash(num) && i.size > label.line.size * 1.3);
      if (big) {
        for (const r of p.runs) if (r.t === 'text' && squash(r.text) === squash(num)) r.f = { ...r.f, size: big.size, ...(big.fill && big.fill !== '#000000' ? { color: big.fill } : {}) };
        const out = label.line.x1 - pdf.edges(label.line).right;
        p.pPr.spacing = { ...p.pPr.spacing, line: big.size * 1.2, rule: 'exact' };
        if (out > 1) p.pPr.ind = { ...p.pPr.ind, right: -out - 2 };
      }
      mark.numRuns = p.runs.filter((r) => r.t === 'text' && /\S/.test(r.text) && r.text !== '\u200d\u2007');
      if (boxed) p.runs.push({ t: 'text', text: '\u2007', f: {} });
      this.endPar();
    }
    const p = this.openPar(style);
    p.pPr.keepNext = true;
    if (hit) p.at = hit.line;
    // a title LaTeX lets run past the margin stays on its line
    const past = hit ? hit.line.x1 - pdf.edges(hit.line).right : 0;
    if (past > 0.5 && past < 60) p.pPr.ind = { right: -past - 3 };
    // a title of several lines: their own distance
    const second = hit && squash(plainTitle).length > hit.line.key.length - hit.at + 2 && pdf.lines[hit.line.i + 1];
    const step = second && second.page === hit.line.page && Math.abs(second.size - hit.line.size) < 0.3 ? second.y - hit.line.y : 0;
    if (step > hit?.line.size * 0.9 && step < hit.line.size * 2.5) p.pPr.spacing = { ...(p.pPr.spacing || {}), line: step, rule: 'exact' };
    // an unnumbered chapter (no «Chapter n» line) starts its page itself
    if ((kind === 'chapter' || kind === 'part') && !prefixLine && (!hit || this.measured[`h:${kind}`]?.at(-1)?.atTop)) p.pPr.pageBreakBefore = true;
    if (this.pending.pageBreak) { p.pPr.pageBreakBefore = true; this.pending.pageBreak = false; }
    if (entry) {
      const id = this.bmId++;
      p.runs.push({ t: 'bm', id, name: `_Toc${String(entry.index).padStart(6, '0')}` });
      p.tocEnd = { t: 'bm', id, end: true };
    }
    if (prefix) {
      this.numberRuns(prefix, num, anchor, p.runs);
      mark.numRuns = p.runs.filter((r) => r.t === 'text');
      const face = hit && this.prefixFace(hit);
      if (face) for (const r of mark.numRuns) r.f = { ...r.f, ...face };
      const { titleX: x, size: sz, align } = this.measured[`h:${kind}`]?.at(-1) || {};
      // one space as wide as the PDF's (no tab: a title is one text, for the
      // contents, the headers and whoever looks for it in Word)
      const gap = hit ? pdf.gapBefore(hit) : null;
      p.runs.push({ t: 'text', text: gap ? ' ' : '\u2002', f: gap > sz * 0.36 ? { spacing: Math.round((gap - sz * 0.33) * 20) / 20 } : {} });
      // the lines after the first under the title, as LaTeX hangs them
      const under = hit && pdf.lines[hit.line.i + 1];
      if (under && align !== 'center' && x > 0 && under.page === hit.line.page && Math.abs(under.size - sz) < 0.3 && Math.abs(under.x0 - pdf.edges(under).left - x) < 2) p.pPr.ind = { left: x, hanging: x - (hit.line.x0 - pdf.edges(hit.line).left) };
    } else if (!prefixLine) {
      // no number shown: the label names the title itself
      p.runs.push(anchor.start);
      anchor.wrapTitle = true;
    }
    const n = this.fmt.length;
    this.fmt.push({ b: undefined, i: undefined, size: undefined, color: undefined, align: undefined, baseSize: this.headingSize?.(kind) });
    const before = p.runs.length;
    try { this.exec(new (this.Src)(title, this.file)); } finally { this.fmt.length = n; }
    if (this.par !== p) this.par = p;
    // (a number on the title's own line goes with it)
    mark.runs = p.runs.slice(mark.numRuns.length && !prefixLine ? 0 : before);
    mark.whole = !prefixLine;
    mark.titleRuns = p.runs.slice(before);
    mark.p = p;
    this.marks.push(mark);
    if (anchor.wrapTitle) p.runs.push(anchor.end);
    if (p.tocEnd) p.runs.push(p.tocEnd);
    if (!prefixLine) anchor.runs = p.runs;
    this.endPar();
    // (a \part of a book has its page to itself)
    if (kind === 'part' && this.hasChapters) this.pending.pageBreak = true;
    this.headings.push({ kind, num, title: plainTitle, star });
    if (!star) this.resetCounters(kind);
    // is the text under a heading indented here? (seen on the first pass)
    const under = hit && pdf.lines[hit.line.i + 1];
    if (under && under.page === hit.line.page && pdf.isBody(under) && under.x1 > pdf.edges(under).right - 3 && pdf.para.indent) (this.indentVotes ||= []).push(Math.abs(under.x0 - pdf.edges(under).left - pdf.para.indent) < 1.5);
    this.pending.noIndent = !this.indentAfterHeading;
    // a following \label names this heading
    this.anchor = anchor;
  },

  /** Text that contains a number ("Capítulo 1", "2.1."): the number inside
   *  the anchor's bookmark, so a cross-reference shows just "2.1". */
  numberRuns(text, num, anchor, runs) {
    const at = num ? text.lastIndexOf(num) : -1;
    if (at < 0) { runs.push(anchor.start, { t: 'text', text, f: {} }, anchor.end); return; }
    if (at > 0) runs.push({ t: 'text', text: text.slice(0, at), f: {} });
    runs.push(anchor.start, { t: 'text', text: num, f: {} }, anchor.end);
    const rest = text.slice(at + num.length);
    if (rest) runs.push({ t: 'text', text: rest, f: {} });
    anchor.runs = runs;
  },

  makeTitle() {
    this.endPar();
    const m = this.docMeta;
    const pdf = this.pdf;
    let last = null;
    const measure = (role, tex) => {
      if (!pdf || !tex) return;
      const hit = pdf.find(this.plain(tex.split(/\\\\|\\and/)[0]));
      if (hit && role !== 'title') last = hit.line;
      if (hit) (this.measured[role] ||= []).push({ ...pdf.styleAt(hit), yTop: hit.line.y });
    };
    if (m.title) {
      measure('title', m.title);
      this.openPar('Title');
      this.run(m.title);
      this.endPar();
    }
    if (m.subtitle) { measure('subtitle', m.subtitle); this.openPar('Subtitle'); this.run(m.subtitle); this.endPar(); }
    const block = this.authorLines(this.measured.title?.at(-1)?.line);
    if (block.length) this.fromPdf(block);
    else if (m.author) {
      measure('author', m.author);
      const authors = m.author.split(/\\and\b/);
      if (authors.length > 1 && authors.some((a) => /\\\\/.test(a))) {
        // several authors with affiliations: side by side, as LaTeX sets them
        const w = this.geom.textWidth / authors.length;
        const row = { cells: authors.map((a) => ({ blocks: this.blocksOf(a, 'Author'), vAlign: 'top' })) };
        this.addBlock({ t: 'table', rows: [row], cols: authors.map(() => w), jc: 'center' });
      } else {
        this.openPar('Author');
        authors.forEach((a, i) => { if (i) this.text('   '); this.run(a.trim()); });
        this.endPar();
      }
    }
    const date = m.date === null ? '\\today' : m.date;
    if (this.titleFeet()) { /* (the AMS classes print the date there) */ } else if (date && (date === '\\today' || this.plain(date) !== '')) {
      measure('date', date === '\\today' ? null : date);
      if (date === '\\today' && pdf) {
        // the date LaTeX printed (not today's), if the class prints one: a line of the title block
        const a = last || this.measured.title?.at(-1)?.line;
        const next = a && pdf.lines.slice(a.i + 1, a.i + 9).find((l) => l.page === a.page && l.text.length < 40 && /\d{4}/.test(l.text) && /\p{L}{3}|\d[-/.]\d/u.test(l.text));
        if (next) {
          (this.measured.date ||= []).push({ ...pdf.styleAt({ line: next, at: 0 }), yTop: next.y });
          this.openPar('Date');
          this.text(next.text);
          this.endPar();
        }
      } else {
        this.openPar('Date');
        this.run(date);
        this.endPar();
      }
    }
    this.pending.noIndent = true;
    this.titled = true;
    if (this.heldAbstract) { this.abstract(...this.heldAbstract); this.heldAbstract = null; }
    // a title page of its own (report, book, KOMA, the titlepage option)
    if (this.titlePageAlone()) this.pending.pageBreak = true;
  },

  titlePageAlone() {
    const o = this.doc.opts || '';
    if (/notitlepage/.test(o)) return false;
    if (/(^|,)\s*titlepage/.test(o)) return true;
    const pdf = this.pdf;
    const t = pdf && this.measured.title?.at(-1);
    if (t && t.line) {
      // nothing but the title block on its page
      const page = pdf.pages[t.line.page - 1];
      const after = page.lines.filter((l) => l.y > t.line.y + 1 && !pdf.isHeader(l));
      return after.length <= 4 && pdf.pages.length > 1;
    }
    return /report|book|scrreprt|scrbook|memoir|thesis/i.test(this.doc.cls || '');
  },

  /** The blocks a piece of TeX makes, in a container of its own. */
  blocksOf(tex, parStyle = 'Normal', extra = {}) {
    const blocks = [];
    const savedPar = this.par, savedPending = this.pending;
    this.par = null;
    this.pending = { before: null, pageBreak: false, noIndent: true };
    this.cont.push({ blocks, kind: 'cell', parStyle, width: extra.width || this.geom.textWidth, ...extra });
    const n = this.fmt.length;
    this.fmt.push({ ...this.top, ...(extra.fmt || {}) });
    try {
      this.lineBreakHook = null;
      this.exec(new (this.Src)(tex, this.file));
      this.endPar();
    } finally {
      this.fmt.length = n;
      this.cont.pop();
      this.par = savedPar;
      this.pending = savedPending;
    }
    return blocks;
  },

  /** An abstract, or keywords: its title on a line of its own, or running in (`lead`). */
  abstract(body, lead = '') {
    this.endPar();
    // (the AMS classes print it under the title, wherever it was written)
    if (/^ams/.test(this.doc.cls) && !this.titled && this.pdf) { this.heldAbstract = [body, lead]; return; }
    const pdf = this.pdf;
    const first = this.plain(body).slice(0, 40);
    const hit = pdf ? pdf.find(first, { move: false }) : null;
    let title = lead ? '' : this.names.abstract;
    let ind = { left: this.bodySize * 2.5, right: this.bodySize * 2.5 };
    if (hit) {
      const st = pdf.styleAt(hit);
      (this.measured.abstract ||= []).push(st);
      if (lead) st.after = null;
      const prev = pdf.lines[hit.line.i - 1];
      const { left: x0, right: x1 } = pdf.edges(hit.line);
      const pre = pdf.prefixOf(hit);
      if (pre) { lead = pre; title = ''; } else if (lead) lead = '';
      else if (prev && prev.page === hit.line.page && prev.text.length < 40 && !/\d/.test(prev.text) && hit.line.y - prev.y < 60) {
        title = prev.text;
        (this.measured.abstractTitle ||= []).push(pdf.styleAt({ line: prev, at: 0 }));
      } else title = '';
      // its lines' edges
      const lines = pdf.lines.slice(hit.line.i, hit.line.i + 4).filter((l) => l.page === hit.line.page && l.col === hit.line.col);
      const left = Math.min(...lines.map((l) => l.x0)) - x0 - (lines.length < 2 && pdf.para.indent && hit.line.x0 - x0 > pdf.para.indent ? pdf.para.indent : 0);
      const right = lines.length < 2 ? left : x1 - Math.max(...lines.map((l) => l.x1));
      st.x0 = Math.max(0, left);
      if (left > 2 || right > 2) ind = { left: Math.max(0, Math.round(left)), right: Math.max(0, Math.round(right)) };
      else ind = null;
      pdf.find(first);
    }
    if (title) { this.openPar('AbstractTitle'); this.text(title); this.endPar(); }
    this.cont.push({ blocks: this.container.blocks, kind: 'abstract', parStyle: 'Abstract', ind, width: (this.container.width || this.geom.textWidth) - (ind ? ind.left + ind.right : 0) });
    try {
      if (lead) {
        const f = hit ? hit.line.items[0].font : { italic: true, bold: true };
        const p = this.openPar();
        const up = hit && pdf.lines[hit.line.i - 1];
        if (up && up.page === hit.line.page) p.pPr.spacing = { before: Math.max(0, Math.min(60, hit.line.y - up.y - hit.line.size * 1.2)) };
        this.text(/[—–]$/.test(lead) ? lead : `${lead.trim()} `);
        this.par.runs.at(-1).f = { b: f.bold, i: f.italic, sc: f.smallCaps || undefined };
      }
      this.run(body);
      this.endPar();
    } finally { this.cont.pop(); }
    this.pending.noIndent = true;
  },

  /** A contents list the PDF shows before this heading that the source did
   *  not produce here (a class that prints it from its own code): put it in. */
  contentsGap(title) {
    const pdf = this.pdf;
    if (!pdf || this.inContentsGap) return;
    const hit = pdf.find(title, { move: false });
    if (!hit || hit.line.i <= pdf.cursor) return;
    const lead = pdf.lines.slice(pdf.cursor, hit.line.i).filter((l) => l.leader && !l.used);
    if (lead.length < 2) return;
    const firstKey = lead[0].key;
    const keys = Object.keys(this.contents).filter((k) => this.contents[k]?.length);
    // the list whose first entry is the first line shown; a named list before the merged one
    keys.sort((a, b) => (a === 'toc') - (b === 'toc'));
    const ext = keys.find((k) => { const t = squash(this.plain(this.contents[k][0].title)).slice(0, 12); return t.length > 2 && firstKey.includes(t); });
    if (!ext) return;
    this.inContentsGap = true;
    try { this.contentsList(ext); } finally { this.inContentsGap = false; }
    // the text after it starts a new page in the PDF
    const last = lead[lead.length - 1];
    if (hit.line.page > last.page) this.pending.pageBreak = true;
  },

  /** \tableofcontents, \listoffigures, \listoftables: Word fields, filled
   *  with LaTeX's own entries and pages (they look the same until updated). */
  contentsList(which) {
    this.endPar();
    const entries = this.contents[which] || [];
    const pdf = this.pdf;
    const kind = /^lof/.test(which) ? 'lof' : /^lot/.test(which) ? 'lot' : 'toc';
    const nameKey = { toc: 'contents', lof: 'lof', lot: 'lot' }[kind];
    let title = this.names[nameKey];
    let titleLine = null;
    // an entry of the list, not a sentence with the same words: it ends in its page
    const row = (e) => (h) => [0, 1, 2, 3, -1].some((k) => {
      const l = pdf.lines[h.line.i + k], n = squash(e.page);
      if (!l || l.page !== h.line.page || l.y - h.line.y > h.line.size * 3) return false;
      return (l.leader && k >= 0) || (n && (l.key === n || (l.key.endsWith(n) && (k ? k > 0 : l.key.length > h.at + h.key.length))));
    });
    const seek = (t, e, from = null) => { const h = pdf.find(t, { move: false, from, toc: true, accept: row(e) }); return h && row(e)(h) ? h : null; };
    // the list's title: the line before its first entry in the PDF
    if (pdf && entries.length) {
      const h = seek(this.plain(entries[0].title), entries[0]);
      if (h) {
        for (let k = h.line.i - 1; k >= Math.max(0, h.line.i - 4); k--) {
          const l = pdf.lines[k];
          if (l.text.length < 50 && !/\d$/.test(l.text)) { title = l.text; titleLine = l; break; }
        }
      }
    }
    if (titleLine) (this.measured.contentsTitle ||= []).push(pdf.styleAt({ line: titleLine, at: 0 }));
    if (!entries.length && !titleLine) return;
    const tp = this.openPar('TOCHeading');
    if (this.pending.pageBreak) { tp.pPr.pageBreakBefore = true; this.pending.pageBreak = false; }
    this.text(title);
    if (titleLine) tp.at = titleLine;
    if (titleLine) this.marks.push({ level: 1, page: titleLine.page, prefix: '', title, numRuns: [], runs: [...tp.runs], titleRuns: [...tp.runs], whole: true, p: tp });
    this.endPar();
    const levels = [...new Set(entries.map((e) => e.level))].sort((a, b) => (LEVEL[a] ?? 9) - (LEVEL[b] ?? 9));
    const paras = [];
    let from = titleLine ? titleLine.i : null;
    // the levels LaTeX printed (deeper than tocdepth, it leaves them out)
    const shown = new Set(entries.filter((e) => { const h = titleLine && seek(this.plain(e.title), e, titleLine.i); return h && h.line.page <= titleLine.page + 12; }).map((e) => e.level));
    entries.forEach((e, k) => {
      const plainT = this.plain(e.title);
      let hit = null;
      if (pdf) {
        hit = seek(plainT, e, from ?? 0);
        // (a logo's letters stand on several heights: the words before it)
        if (!hit && /TeX/.test(plainT)) { const lead = plainT.split(/\S*TeX/)[0]; if (squash(lead).length > 3) hit = pdf.find(lead, { move: false, from: from ?? 0, toc: true }); }
        // a title with maths ($h_{in}$) may print differently: its text up to the formula
        if (!hit && /\$|\\\(/.test(e.title)) {
          const lead = this.plain(e.title.split(/\$|\\\(/)[0]).trim();
          if (lead.replace(/\s/g, '').length >= 6) hit = pdf.find(lead, { move: false, from: from ?? 0, toc: true });
        }
        // an entry LaTeX did not print (deeper than tocdepth) is left out
        if (!hit || (titleLine && (hit.line.page > titleLine.page + 12 || hit.line.i < titleLine.i))) { if (titleLine && !shown.has(e.level)) return; hit = null; }
        if (hit) { from = hit.line.i + 1; hit.line.used = true; }
      }
      const lvl = kind === 'toc' ? levels.indexOf(e.level) + 1 : 1;
      const style = kind === 'toc' ? `TOC${Math.min(lvl, 6)}` : 'TableofFigures';
      const p = { t: 'p', style, pPr: {}, runs: [] };
      const prefix = hit ? pdf.prefixOf(hit) : e.num;
      const numX = hit ? hit.line.x0 - pdf.edges(hit.line).left : (lvl - 1) * 15;
      let titleX = hit && prefix ? pdf.xAt(hit) : numX + (e.num ? 23 : 0);
      // Word moves text that overruns a tab stop to the next one: leave room for the number
      const sz = hit ? hit.line.size : this.bodySize;
      if (prefix) titleX = Math.max(titleX, numX + prefix.length * sz * 0.56 + sz * 0.25);
      if (hit) (this.measured[`toc${kind}${lvl}`] ||= []).push({ ...pdf.styleAt(hit), ...(paras.length ? {} : { before: null }) });
      const dots = hit ? /(\. ?){3,}/.test(hit.line.text + (pdf.lines[hit.line.i + 1]?.text || '')) : true;
      // the layout lives in the level's Word style (TOC 1, TOC 2…), so the list
      // looks the same after Word updates it (F9): the widest entry decides
      const lay = (this.tocLayout ||= {})[style] ||= { numX, titleX, dots };
      lay.titleX = Math.max(lay.titleX, titleX);
      lay.numX = Math.min(lay.numX, numX);
      lay.dots = lay.dots || dots;
      lay.right = this.geom.textWidth;
      (this.tocLevelKinds ||= {})[style] = e.level;
      const ti = this.contents.toc.indexOf(e);
      const target = ti >= 0 ? `_Toc${String(ti).padStart(6, '0')}` : `_${kind === 'lof' ? 'Fig' : 'Tab'}${k + 1}`;
      // the entry's runs, converted from its LaTeX title
      const runs = [];
      if (prefix) { runs.push({ t: 'text', text: prefix, f: {} }); runs.push({ t: 'tab' }); }
      this.par = p;
      const n = this.fmt.length;
      this.fmt.push({});
      try { this.exec(new (this.Src)(e.title.replace(/\\ignorespaces\s*/g, ''), this.file)); } finally { this.fmt.length = n; this.par = null; }
      runs.push(...p.runs);
      runs.push({ t: 'tab' }, { t: 'text', text: e.page, f: {} });
      p.runs = [{ t: 'link', anchor: target, runs }];
      paras.push(p);
    });
    if (!paras.length) return;
    // Word rebuilds the list from the headings — and from the captions, when the
    // LaTeX list mixed them in (a table's entry stays at its own level)
    const heads = levels.filter((l) => (LEVEL[l] ?? 9) < 9);
    const capLv = levels.map((l, i) => (l === 'table' ? `Table Caption,${i + 1}` : l === 'figure' ? `caption,${i + 1}` : null)).filter(Boolean);
    const instr = kind === 'toc'
      ? `TOC \\o "1-${Math.max(1, Math.min(heads.length, 9))}" \\h \\z \\u${capLv.length ? ` \\t "${capLv.join(';')}"` : ''}`
      : `TOC \\h \\z \\t "${kind === 'lof' ? 'caption' : 'Table Caption'},1"`;
    paras[0].runs.unshift({ t: 'raw', xml: `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${instr.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>` });
    paras[paras.length - 1].runs.push({ t: 'raw', xml: '<w:r><w:fldChar w:fldCharType="end"/></w:r>' });
    for (const p of paras) this.container.blocks.push(p);
    if (pdf && from != null) pdf.cursor = Math.max(pdf.cursor, from);
    this.pending.noIndent = true;
  },
});
