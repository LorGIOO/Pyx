/* LaTeX source → the document model (ooxml.js), read like TeX reads it.
 *
 * The text comes from the files LaTeX itself compiled (Pyx's .build.tex
 * copies, with every \py{} and \celda{} already replaced by its value); the
 * numbers from LaTeX's .aux/.toc; the looks from the compiled PDF
 * (measure.js). This file is the core: groups, fonts, paragraphs and the
 * command loop. The pieces live beside it:
 *   blocks-*.js  headings, lists, floats, tables, display maths, references… */
import { Src } from './reader.js';
import { Macros } from './macros.js';
import { SYMBOLS, isAccent, accent, ligatures, today } from './symbols.js';
import { lengthPt } from './units.js';

// LaTeX's \tiny … \Huge for the 10, 11 and 12 pt classes.
const SIZES = {
  10: { tiny: 5, scriptsize: 7, footnotesize: 8, small: 9, normalsize: 10, large: 12, Large: 14.4, LARGE: 17.28, huge: 20.74, Huge: 24.88 },
  11: { tiny: 6, scriptsize: 8, footnotesize: 9, small: 10, normalsize: 10.95, large: 12, Large: 14.4, LARGE: 17.28, huge: 20.74, Huge: 24.88 },
  12: { tiny: 6, scriptsize: 8, footnotesize: 10, small: 10.95, normalsize: 12, large: 14.4, Large: 17.28, LARGE: 20.74, huge: 24.88, Huge: 24.88 },
};

// \baselineskip of each size in the standard classes
const SKIPS = [[5, 6], [6, 7], [7, 8], [8, 9.5], [9, 11], [10, 12], [10.95, 13.6], [12, 14.5], [14.4, 18], [17.28, 22], [20.74, 25], [24.88, 30]];

// Declarations: \bfseries … — what they change in the current group.
const DECL = {
  __proto__: null,
  bfseries: { b: true }, mdseries: { b: false }, itshape: { i: true }, slshape: { i: true }, upshape: { i: false, sc: false },
  scshape: { sc: true }, ttfamily: { tt: true, sf: false }, sffamily: { sf: true, tt: false }, rmfamily: { sf: false, tt: false },
  normalfont: { b: false, i: false, sc: false, sf: false, tt: false },
  bf: { b: true, i: false }, it: { i: true, b: false }, sl: { i: true }, sc: { sc: true }, tt: { tt: true }, sf: { sf: true }, rm: { sf: false, tt: false },
  centering: { align: 'center' }, raggedright: { align: 'left' }, raggedleft: { align: 'right' }, justifying: { align: 'both' },
  boldmath: {}, unboldmath: {},
};

// \textbf{…} and friends: the change applied to their argument.
const WRAP = {
  __proto__: null,
  textbf: { b: true }, textmd: { b: false }, textit: { i: true }, textsl: { i: true }, textup: { i: false, sc: false },
  textsc: { sc: true }, texttt: { tt: true }, textsf: { sf: true }, textrm: { sf: false, tt: false },
  textnormal: { b: false, i: false, sc: false, sf: false, tt: false }, underline: { u: true }, uline: { u: true },
  uuline: { u: 'double' }, uwave: { u: 'wave' }, sout: { s: true }, st: { s: true }, xout: { s: true }, hl: { hl: 'FFFF00' },
  textsuperscript: { va: 'superscript' }, textsubscript: { va: 'subscript' }, mbox: {}, hbox: {}, text: {}, textnormal_: {},
  fbox: { border: true }, framebox: { border: true }, MakeUppercase: { caps: true }, uppercase: { caps: true },
  MakeLowercase: {}, lowercase: {}, NoCaseChange: {}, emph: null, textemph: null, foreignlanguage: null, textls: {},
};

// Commands whose arguments only configure something: read and dropped.
const CONFIG = /set$|setup|style$|^set|font$|^add|length|counter|format|spacing|^declare|^define|options?$|^hyph|^enlarge|^mark|head$|foot$|^fancy|keys$|path$|library|^pdf|^hyper(?!ref|link|target)|^include(?:only)|^bibliographystyle$|^nocite$|^index$|^glossary$|^usetikz|^tikzset|^pgf|^lst(?!inline)|^caption(?:setup|ofx?)$|^geometry$|^newgeometry$|^restoregeometry$|^pagestyle$|^thispagestyle$|^pagenumbering$|^numberwithin$|^counterwithin|^counterwithout|^renewrobustcmd|^titleformat|^titlespacing|^titlecontents|^KOMA|^Redeclare|^setkoma|^addtokoma|^sisetup|^setlist|^newlist|^setcitestyle|^addbibresource|^ExecuteBibliographyOptions|^AtBeginDocument|^AtEndDocument|^AtBeginEnvironment|^apptocmd|^pretocmd|^patchcmd|^newcounter|^newlength|^newif|^newtoks|^newsavebox|^savebox|^sbox|^colorlet|^graphicspath|^DeclareGraphicsExtensions|^selectlanguage|^hyphenation|^linespread|^setstretch|^raggedbottom|^flushbottom|^frenchspacing|^nonfrenchspacing|^sloppy|^fussy|^allowdisplaybreaks|^makeatletter|^makeatother|^ignorespaces|^unskip|^null|^relax|^protect|^leavevmode|^strut|^vphantom|^bigstrut|^FloatBarrier|^suppressfloats|^balance|^nopagebreak|^nolinebreak|^samepage|^noindentafter|^bibliographystyle|^ifthenelse|^setboolean|^provideboolean|^newboolean|^stepcounter|^refstepcounter|^value$|^the[a-z]|^arabic$|^roman$|^Roman$|^alph$|^Alph$|^fnsymbol$|^phantomsection$|^label$|^tableofcontents$/;

export class Converter {
  constructor(env) {
    Object.assign(this, env);
    // env: io, aux, contents{toc,lof,lot}, bbl, pdf, doc{cls, opts, pkgs}, names, lang, macros, colors, geom, faces, bodySize
    this.body = [];
    this.cont = [{ blocks: this.body, kind: 'body', width: this.columns ? this.columns.width : this.geom.textWidth }];
    this.par = null;
    this.fmt = [{}];
    this.floor = 1;
    this.notes = [];
    this.media = [];
    this.links = [];
    this.warnings = [];
    this.bmId = 1;
    this.labelNames = new Map();
    this.anchor = null;
    this.samples = {};
    this.pending = { before: null, pageBreak: false, noIndent: true };
    this.sizes = SIZES[[10, 11, 12].reduce((a, b) => (Math.abs(b - this.bodySize) < Math.abs(a - this.bodySize) ? b : a))];
    this.docMeta = { title: '', author: '', date: null, thanks: [] };
    this.imgId = 1;
    this.marks = []; // every heading, for the running headers (bands.js)
    this.depth = 0;
    this.counters = new Map(); // the document's own: name → { n, within }
    this.lengths = {};
  }

  /* ---------- groups and fonts ---------- */
  get top() { return this.fmt[this.fmt.length - 1]; }
  pushGroup(change) { this.fmt.push({ ...this.top, ...(change || {}) }); }
  /** A stray '}' in a piece of text cannot close a group opened outside it. */
  popGroup() { if (this.fmt.length > this.floor) this.fmt.pop(); }
  /** Run fn inside a group, whatever it leaves open. */
  grouped(fn, change) {
    const n = this.fmt.length;
    this.pushGroup(change);
    try { return fn(); } finally { this.fmt.length = n; }
  }
  /** Convert a piece of TeX (an argument) in the current state. */
  run(text, change = null, file = this.file) {
    if (!text) return;
    this.depth++;
    if (this.depth > 60) { this.depth--; return; }
    try { this.grouped(() => this.exec(new Src(text, file)), change); } finally { this.depth--; }
  }

  /** The current font, as Word run properties. */
  runFmt() {
    const t = this.top;
    const f = {};
    if (t.b !== undefined) f.b = t.b;
    if (t.i !== undefined) f.i = t.i;
    if (t.sc !== undefined) f.sc = t.sc;
    if (t.caps) f.caps = true;
    if (t.tt) f.font = this.faces.mono;
    else if (t.sf) f.font = this.faces.sans;
    else if (t.font) f.font = t.font;
    if (t.size && Math.abs(t.size - (t.baseSize || this.bodySize)) > 0.2) {
      f.size = t.size;
      if (this.pdf && (f.font || this.bodyFamily) === 'Latin Modern Roman') f.w = this.pdf.stretchOf(t.size);
    }
    if (t.color) f.color = t.color;
    if (t.u) f.u = t.u;
    if (t.s) f.s = true;
    if (t.va) f.va = t.va;
    if (t.hl) f.highlight = t.hl;
    if (t.border) f.border = t.border;
    if (t.charStyle) f.style = t.charStyle;
    return f;
  }

  /** LaTeX's baselineskip for a font size (its size files), times the line stretch in force. */
  linePitch(size, stretch = this.top.stretch ?? this.docStretch) {
    let base = size * 1.2;
    for (const [s, skip] of SKIPS) if (Math.abs(s - size) < 0.15) base = skip;
    return base * stretch;
  }
  /** The stretch of the body text, as measured. */
  get docStretch() { this._docStretch ??= this.para.pitch / this.linePitch(this.bodySize, 1); return this._docStretch; }

  /* ---------- paragraphs ---------- */
  get container() { return this.cont[this.cont.length - 1]; }

  openPar(style = null) {
    const c = this.container;
    const t = this.top;
    const p = { t: 'p', style: style || c.parStyle || 'Normal', pPr: {}, runs: [] };
    // a global \justifying is the body's; titles keep the alignment measured for their style
    if (t.align && !(t.align === 'both' && p.style !== 'Normal' && p.style !== 'TableText')) p.pPr.jc = t.align;
    const ind = {};
    if (c.ind) { if (c.ind.left) ind.left = c.ind.left; if (c.ind.right) ind.right = c.ind.right; }
    if (c.item && c.item.pending) {
      p.pPr.numPr = c.item.numPr;
      if (c.item.ind) Object.assign(ind, c.item.ind);
      c.item.pending = false;
      ind.firstLine = undefined;
    } else if (c.item) {
      // a later paragraph of an item: aligned with its text, no indent (\listparindent)
      ind.left = c.item.textLeft;
      ind.firstLine = 0;
    } else if (p.style === 'Normal' && (this.pending.noIndent || (t.align && t.align !== 'both'))) ind.firstLine = 0;
    if (c.kind !== 'body' && c.kind !== 'note' && p.style === 'Normal') ind.firstLine = ind.firstLine ?? 0;
    if (p.style === 'Normal' && this.inBody && ind.firstLine === undefined && t.parIndent !== undefined && Math.abs(t.parIndent - this.para.indent) > 1) ind.firstLine = Math.max(0, t.parIndent);
    if (Object.values(ind).some((v) => v !== undefined)) p.pPr.ind = ind;
    // the air LaTeX leaves around a float, where the paragraph has none of its own
    if (this.pending.around && !/^(Heading|ChapterLabel|PartLabel|Title)/.test(p.style)) this.pending.before = Math.max(this.pending.before || 0, this.pending.around);
    this.pending.around = 0;
    if (this.pending.before != null) { p.pPr.spacing = { ...(p.pPr.spacing || {}), before: this.pending.before }; this.pending.before = null; }
    if (this.pending.pageBreak) { p.pPr.pageBreakBefore = true; this.pending.pageBreak = false; }
    this.pending.noIndent = false;
    c.blocks.push(p);
    this.par = p;
    return p;
  }

  endPar() {
    const p = this.par;
    if (!p) return;
    this.par = null;
    // \vspace inside a paragraph acts after it
    if (this.pending.vAfterPar) { this.pending.before = (this.pending.before || 0) + this.pending.vAfterPar; this.pending.vAfterPar = 0; }
    this.parSpacing(p);
    // trailing spaces go
    for (let k = p.runs.length - 1; k >= 0; k--) {
      const r = p.runs[k];
      if (r.t !== 'text') break;
      r.text = r.text.replace(/[ \t]+$/, '');
      if (r.text) break;
      p.runs.splice(k, 1);
    }
    if (!p.runs.length && !p.keep) {
      const blocks = this.container.blocks;
      const i = blocks.lastIndexOf(p);
      if (i >= 0) blocks.splice(i, 1);
      // a list item that only held a nested list keeps its number on the next paragraph
      if (p.pPr.numPr && this.container.item) this.container.item.pending = true;
      if (p.pPr.pageBreakBefore) this.pending.pageBreak = true;
      if (p.pPr.spacing && p.pPr.spacing.before != null) this.pending.before = p.pPr.spacing.before;
    }
  }

  /** The line spacing in force where a paragraph ends (TeX's rule): written on
   *  it when the source changed the size or the stretch there. */
  parSpacing(p) {
    if (!this.inBody || !/^(Normal|ListParagraph|Quote)$/.test(p.style) || p.pPr.spacing?.line != null) return;
    const t = this.top;
    if (t.parSkip !== undefined && Math.abs(t.parSkip - this.para.parskip) > 1) p.pPr.spacing = { after: Math.max(0, t.parSkip), ...(p.pPr.spacing || {}) };
    if (t.stretch === undefined && !t.size) return;
    const line = this.linePitch(t.size || this.bodySize);
    if (Math.abs(line - this.para.pitch) > 0.4) p.pPr.spacing = { ...(p.pPr.spacing || {}), line, rule: 'exact' };
  }

  /** Can the page setup change here? (not inside a cell or a box) */
  get sectionable() { return this.inBody && this.cont.every((x, i) => !i || x.kind === 'list'); }

  /** A piece on its own page setup: across both columns (`cols: null`), in
   *  columns of its own, or on a landscape page. */
  section(change, fn) {
    this.endPar();
    const c = this.container;
    const same = 'landscape' in change ? this.turned : (change.cols?.count || 1) === (this.columns?.count || 1);
    if (!this.sectionable || same) { fn(); this.endPar(); return; }
    const { width } = c, columns = this.columns, back = 'landscape' in change ? { landscape: false, cols: columns || null } : { cols: columns || null };
    if (change.landscape) { this.turned = true; this.columns = null; c.width = this.geom.textHeight; } else { this.columns = change.cols; c.width = change.cols ? change.cols.width : this.geom.textWidth; }
    c.blocks.push({ t: 'sect', ...(change.landscape ? { cols: null } : {}), ...change });
    try { fn(); this.endPar(); } finally {
      this.turned = false; this.columns = columns; c.width = width;
      c.blocks.push({ t: 'sect', ...back });
      if (change.landscape) this.pending.pageBreak = false;
    }
  }

  /** Add a finished block (table, equation…) to the current container. */
  addBlock(b) { this.endPar(); this.container.blocks.push(b); return b; }

  text(s) {
    if (!s) return;
    if (!this.par) {
      if (!s.replace(/[ \t\n]/g, '')) return;
      this.openPar();
      s = s.replace(/^[ \t\n]+/, '');
    }
    const runs = this.par.runs;
    const last = runs[runs.length - 1], f = this.runFmt();
    // (the blank a framed word ends with is the frame's own)
    if (s[0] === ' ' && (!last || (last.t === 'text' && /[ \u00a0\u2003\n]$/.test(last.text) && !(last.f?.border && !f.border)) || last.t === 'br')) s = s.replace(/^ +/, '');
    if (!s) return;
    if (last && last.t === 'text' && sameFmt(last.f, f)) last.text += s;
    else runs.push({ t: 'text', text: s, f });
  }

  /** A non-text run (math, a field, an image…) into the current paragraph. */
  put(run) {
    if (!this.par) this.openPar();
    this.par.runs.push(run);
    return run;
  }

  /* ---------- the loop ---------- */
  exec(src) {
    const prevFile = this.file, prevFloor = this.floor;
    this.floor = this.fmt.length;
    if (src.file) this.file = src.file;
    try {
      while (!src.done) {
        const c = src.s[src.i];
        if (c === '\\') { this.command(src); continue; }
        if (c === '{') { src.i++; this.pushGroup(); continue; }
        if (c === '}') { src.i++; this.popGroup(); continue; }
        if (c === '%') {
          while (src.i < src.s.length && src.s[src.i] !== '\n') src.i++;
          // the comment eats the line end and the next line's indentation
          if (src.s[src.i] === '\n') { src.i++; while (src.s[src.i] === ' ' || src.s[src.i] === '\t') src.i++; }
          continue;
        }
        if (c === '$') { this.inlineOrDisplayDollar(src); continue; }
        if (c === '\n') {
          const m = /^\n[ \t\r]*\n[\s]*/.exec(src.s.slice(src.i, src.i + 200));
          if (m) {
            src.i += m[0].length;
            if (this.par?.runIn && this.par.runs.length <= this.par.runIn) continue; // (\paragraph{Title} and its text)
            this.endPar();
            // a blank line after a display: the next paragraph is a new one, indented
            if (this.pending.afterDisplay) { this.pending.noIndent = false; this.pending.afterDisplay = false; }
          } else { src.i++; this.text(' '); }
          continue;
        }
        if (c === '&' || c === '#') { src.i++; continue; }
        if (c === '^' || c === '_') { src.i++; const a = src.readArg(); this.run(a, { va: c === '^' ? 'superscript' : 'subscript' }); continue; }
        // plain text up to the next special character
        let j = src.i + 1;
        while (j < src.s.length && !'\\{}%$\n&#^_'.includes(src.s[j])) j++;
        let chunk = src.s.slice(src.i, j).replace(/[ \t\r]+/g, ' ');
        src.i = j;
        if (this.top.verbatim) { this.text(chunk); continue; }
        chunk = ligatures(chunk, { spanishQuotes: this.spanishQuotes });
        const own = this.macros.chars;
        if (own.size && [...chunk].some((x) => own.has(x))) { for (const x of chunk) { if (own.has(x)) this.run(own.get(x)); else this.text(x); } continue; }
        this.text(chunk);
      }
    } finally {
      this.file = prevFile;
      this.floor = prevFloor;
    }
  }

  command(src) {
    const at = src.i;
    let name = src.readCs();
    if (!name) return;
    if (name.startsWith('if') && this.isIf(name)) { this.conditional(src, name); return; }
    // the document's own definitions win, except over the commands that carry
    // the document's structure (headings, contents, references, citations,
    // captions, notes, sizes…): a class or package that re-implements those in
    // TeX code only changes their look, and the look is read from the PDF.
    let def = STRUCTURAL.has(name) || this.sizes[name] !== undefined ? null : this.macros.cmds.get(name);
    if (!def && !STRUCTURAL.has(name) && this.macros.lets.has(name)) {
      const alias = this.macros.lets.get(name);
      // (\let\old\textbf: LaTeX's own, whatever \textbf is redefined as later)
      const native = this.handlers[alias] || DECL[alias] || alias in WRAP || this.sizes[alias] !== undefined;
      if (native) name = alias; else def = this.macros.cmds.get(alias);
      if (!def && !native) { src.splice(src.i, `\\${alias}${/^[A-Za-z]/.test(alias) ? ' ' : ''}`); return; }
    }
    // A definition that names itself (\renewcommand\normalsize{\@setfontsize\normalsize…})
    // only uses its own name as data for a primitive: expanding it again would
    // never end. When Pyx knows the command natively, that wins; otherwise the
    // body is expanded once with its own name taken out.
    const self = def && !def.math && Macros.selfRef(name, def);
    if (self && (this.handlers[name] || DECL[name] || this.sizes[name] !== undefined || name in WRAP)) def = null;
    if (def && !def.math) {
      const args = Macros.readArgs(def, src);
      let body = Macros.subst(def.body, args);
      if (self) body = Macros.dropSelf(name, body);
      if (!src.grow(body)) { this.warn(`La macro \\${name} se expande sin fin: se corta.`); src.i = src.s.length; return; }
      // (what the body ends with does not join the text that follows)
      src.splice(src.i, /\\[A-Za-z@]+$/.test(body) && /^[A-Za-z@]/.test(src.s[src.i] || '') ? `${body} ` : body);
      return;
    }
    if (def && def.math) { src.i = at; this.inlineMathCommand(src); return; }
    const h = this.handlers[name];
    if (h) { h.call(this, src, name); return; }
    if (DECL[name]) { Object.assign(this.top, DECL[name]); if (DECL[name].align && this.par && this.par.runs.length === 0) this.par.pPr.jc = DECL[name].align; return; }
    if (name in WRAP && WRAP[name]) {
      if (name === 'framebox' || name === 'makebox') { src.readOpt(); src.readOpt(); }
      const a = src.readArg();
      if (name === 'MakeUppercase' || name === 'uppercase') { this.run(a, { caps: true }); return; }
      if (name === 'MakeLowercase' || name === 'lowercase') { this.text(this.plain(a).toLowerCase()); return; }
      this.run(a, WRAP[name]);
      return;
    }
    if (this.sizes[name] !== undefined) { this.top.size = this.sizes[name] * (this.bodySize / this.sizes.normalsize); return; }
    if (isAccent(name)) {
      const base = src.readArg();
      this.text(accent(name, base.replace(/^\{|\}$/g, '')));
      return;
    }
    if (Object.prototype.hasOwnProperty.call(SYMBOLS, name)) {
      if (name === 'today') { this.text(today(this.lang)); return; }
      const s = SYMBOLS[name];
      if (s !== null) this.text(s);
      if (/^[A-Za-z]/.test(name) && src.s[src.i] === '{' && src.s[src.i + 1] === '}') src.i += 2; // \LaTeX{}
      return;
    }
    if (name.startsWith('the') && this.theCounter(name.slice(3))) return;
    const flag = /^(.+?)(true|false)$/.exec(name);
    if (flag && this.macros.flags.has(flag[1])) { this.macros.flags.set(flag[1], flag[2] === 'true'); return; }
    this.unknown(src, name);
  }

  /** A command Pyx does not know: configuration is dropped, anything else
   *  prints its last mandatory argument (a wrapper such as \foo{text}). */
  unknown(src, name) {
    if (CONFIG.test(name)) {
      src.readStar();
      while (src.readOpt() !== null);
      // read the arguments that follow right away (no blank line in between)
      let k = 0;
      while (k < 6 && src.nextIsGroup()) { src.readArg(); k++; while (src.readOpt() !== null); }
      return;
    }
    // remembered: the optional AI help is asked about these
    if (this.finalPass && this.inBody && /^[A-Za-z]+$/.test(name) && !TEX_PRIMITIVE.test(name)) {
      const u = (this.unknownCmds ||= new Map());
      if (!u.has(name)) u.set(name, { count: 0, sample: src.s.slice(Math.max(0, src.i - name.length - 1), src.i + 100) });
      u.get(name).count++;
    }
    src.readStar();
    while (src.readOpt() !== null);
    if (!src.nextIsGroup()) return;
    const args = [];
    while (args.length < 4 && src.nextIsGroup()) args.push(src.readArg());
    this.run(args[args.length - 1]);
  }

  /** What the conversion did not understand, with where it is defined (if in
   *  the project) and one use: for the optional AI help. */
  unknownReport(texts = []) {
    const out = [];
    for (const [name, u] of this.unknownCmds || []) {
      let def = null;
      for (const t of texts) {
        const m = new RegExp(`\\\\(?:newcommand|renewcommand|providecommand|def|NewDocumentCommand|DeclareRobustCommand)\\*?\\s*\\{?\\\\${name}(?![A-Za-z])`).exec(t.text);
        if (m) { def = t.text.slice(m.index, m.index + 400); break; }
      }
      out.push({ name, count: u.count, sample: u.sample.replace(/\s+/g, ' ').trim(), def });
    }
    for (const [name, n] of this.unknownEnvs || []) out.push({ name, env: true, count: n, sample: `\\begin{${name}}`, def: null });
    return out.sort((a, b) => b.count - a.count).slice(0, 40);
  }

  /** The plain text of a piece of TeX (for bookmarks, search, metadata). */
  plain(tex) {
    let t = String(tex || '');
    if (t.includes('\\')) {
      t = this.macros.expandAll(t, 200)
        .replace(/\\texorpdfstring\s*\{((?:[^{}]|\{[^{}]*\})*)\}\s*\{(?:[^{}]|\{[^{}]*\})*\}/g, '$1')
        .replace(/\\(?:textcolor|color|colorbox|fontsize)\s*(?:\[[^\]]*\])?\s*\{[^{}]*\}/g, ' ')
        .replace(/\\([`'^"~=.]|[uvHcdbkr](?![A-Za-z]))\s*(?:\{(\\[ij]|\p{L})\}|(\\[ij](?![A-Za-z])|\p{L}))/gu, (all, n, a, b) => (isAccent(n) ? accent(n, a || b) : all))
        .replace(/\\(ker|det|sin|cos|tan|cot|sec|csc|log|ln|lg|exp|lim|sup|inf|min|max|dim|arg|gcd|Pr|deg|hom|arcsin|arccos|arctan|sinh|cosh|tanh|liminf|limsup)(?![A-Za-z@])\s*/g, '$1 ')
        .replace(/\\([A-Za-z]+)(?![A-Za-z@])\s*(?:\{\})?/g, (all, n) => (Object.prototype.hasOwnProperty.call(SYMBOLS, n) && n !== 'today' ? SYMBOLS[n] : all))
        .replace(/\\\\(\[[^\]]*\])?/g, ' ').replace(/\\([&%$#_{}])/g, '$1');
    }
    return t
      .replace(/\\(?:label|index|footnote|thanks)\s*\{[^{}]*\}/g, '')
      .replace(/\\[A-Za-z@]+\*?(\[[^\]]*\])?/g, ' ')
      .replace(/[{}$]/g, '')
      .replace(/~/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /** The leading plain words of a piece of TeX (up to its first formula), to find it in the PDF. */
  searchText(tex) {
    const t = String(tex || '').replace(/\\label\s*\{[^}]*\}/g, '');
    const cut = t.search(/\$|\\\(|\\\[|\\begin\s*\{(equation|align|gather|multline|itemize|enumerate|tabular)/);
    const lead = this.plain(cut >= 0 ? t.slice(0, cut) : t).slice(0, 40);
    return lead.replace(/\s/g, '').length >= 4 ? lead : this.plain(t).replace(/[\^_]/g, '').slice(0, 40);
  }

  warn(msg) { if (!this.warnings.includes(msg)) this.warnings.push(msg); }

  /** Lengths in this document. */
  len(expr) {
    const c = this.container;
    return lengthPt(expr, {
      textwidth: this.geom.textWidth, linewidth: c.width || this.geom.textWidth, columnwidth: c.width || this.geom.textWidth,
      hsize: c.width || this.geom.textWidth, textheight: this.geom.textHeight, paperwidth: this.geom.w, paperheight: this.geom.h,
      baselineskip: this.para.pitch, parindent: this.para.indent, em: this.top.size || this.bodySize, fill: 0, stretch: 0,
      parskip: this.para.parskip, normalbaselineskip: this.para.pitch, unitlength: 1, columnsep: 20,
      fboxsep: 3, fboxrule: 0.4, tabcolsep: this.top.colSep ?? 6, smallskipamount: 3, medskipamount: 6, bigskipamount: 12, ...this.lengths,
    });
  }

  /* ---------- labels and bookmarks ---------- */
  /** A Word bookmark name for a LaTeX label (≤ 40 characters, hidden). */
  nameFor(label) {
    if (!this.labelNames.has(label)) {
      let h = 0;
      for (const ch of label) h = (h * 31 + ch.codePointAt(0)) >>> 0;
      let name = `_Ref${String(h).padStart(10, '0')}`;
      while ([...this.labelNames.values()].includes(name)) name += 'x';
      this.labelNames.set(label, name);
    }
    return this.labelNames.get(label);
  }

  /** Start an anchor (what a following \label names): runs added between
   *  begin and end are inside the bookmark. */
  anchorStart(kind, extra = {}) {
    const id = this.bmId++;
    const start = { t: 'bm', id, name: null };
    const end = { t: 'bm', id, end: true, of: start }; // (nothing is written for an anchor nobody names)
    this.anchor = { kind, start, end, id, ...extra };
    return this.anchor;
  }
  /** \label: names the last anchor (or a bookmark right here). */
  label(key) {
    const name = this.nameFor(key);
    const a = this.anchor;
    if (a && !a.start.name) { a.start.name = name; return; }
    if (a && a.start.name && a.runs) {
      // a second label for the same thing: an overlapping bookmark
      const id = this.bmId++;
      const i = a.runs.indexOf(a.start);
      const j = a.runs.indexOf(a.end);
      if (i >= 0 && j >= 0) { a.runs.splice(j + 1, 0, { t: 'bm', id, end: true }); a.runs.splice(i, 0, { t: 'bm', id, name }); return; }
    }
    const id = this.bmId++;
    this.put({ t: 'bm', id, name });
    this.put({ t: 'bm', id, end: true });
  }
}

const sameFmt = (a, b) => {
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => a[k] === b[k]);
};

Converter.prototype.handlers = Object.create(null);

// TeX's own programming: not something to ask about
const TEX_PRIMITIVE = /^(if[a-z]*|fi|else|or|global|long|outer|expandafter|noexpand|csname|endcsname|relax|begingroup|endgroup|bgroup|egroup|edef|xdef|let|futurelet|afterassignment|aftergroup|advance|multiply|divide|count|dimen|skip|toks|the|number|romannumeral|string|meaning|uppercase|lowercase|loop|repeat|unless|detokenize|unexpanded|protected|usepackage|RequirePackage|documentclass|PassOptionsToPackage|ProvidesPackage|NeedsTeXFormat|DeclareOption|ProcessOptions|ExecuteOptions|IfFileExists|InputIfFileExists|AtEndOfPackage|newunicodechar|setmainfont|setsansfont|setmonofont|newfontfamily|setmathfont)$/;

export const STRUCTURAL = new Set(`part chapter section subsection subsubsection paragraph subparagraph addchap addsec addpart minisec
  appendix frontmatter mainmatter backmatter title subtitle author date maketitle tableofcontents listoffigures listoftables
  item includegraphics includesvg caption captionof subcaption subcaptionbox subfloat subref label ref pageref eqref autoref
  cref Cref vref nameref cpageref labelcref cite citep citet citealp citealt citeauthor citeyear citeyearpar Citep Citet
  parencite textcite autocite footcite smartcite Cite Parencite Textcite Autocite supercite citenum fullcite nocite bibitem
  bibliography printbibliography footnote footnotemark footnotetext thanks url href input include subfile import subimport
  par newline linebreak newpage clearpage cleardoublepage pagebreak`.split(/\s+/));
Converter.prototype.Src = Src;
/** Register handlers: { name: function(src, name) }. */
export const handle = (map) => Object.assign(Converter.prototype.handlers, map);
