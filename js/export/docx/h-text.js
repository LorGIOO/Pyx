/* Text-level commands: breaks, spacing, colours, links, footnotes, files
 * read with \input, and the \begin/\end dispatch. */
import { Converter, handle } from './convert.js';
import { Macros } from './macros.js';
import { Src } from './reader.js';
import { siUnit, siNum } from './units.js';

Converter.prototype.envs = Object.create(null);
/** Register environments: { name: function(src, name, body?) } — src is
 *  positioned after \begin{name}; the handler reads its arguments and body. */
export const env = (map) => Object.assign(Converter.prototype.envs, map);

/** What draws in a TikZ picture (its nodes are only text). */
export const TIKZ_DRAWS = /\\(?:draw|fill|filldraw|shade|shadedraw|pattern|pic|clip|foreach)(?![A-Za-z])/;

const DEFINERS = ['newcommand', 'renewcommand', 'providecommand', 'DeclareRobustCommand', 'newenvironment', 'renewenvironment',
  'def', 'gdef', 'edef', 'xdef', 'let', 'DeclareMathOperator', 'NewDocumentCommand', 'RenewDocumentCommand', 'ProvideDocumentCommand',
  'DeclareDocumentCommand', 'newunicodechar', 'DeclareUnicodeCharacter', 'NewDocumentEnvironment', 'RenewDocumentEnvironment'];

const vskip = { bigskip: 12, medskip: 6, smallskip: 3 };

/** \fpeval / \numexpr-style arithmetic, once macros are expanded (null when not plain arithmetic). */
export function evalArith(text) {
  const e = String(text).replace(/\\(?:numexpr|dimexpr|relax)\b/g, '').replace(/\bpi\b/g, String(Math.PI)).replace(/\s+/g, '');
  if (!e || !/^[-+*/().\d]+$/.test(e) || !/\d/.test(e)) return null;
  try {
    const v = Function(`"use strict";return (${e});`)();
    return Number.isFinite(v) ? v : null;
  } catch (_) { return null; }
}

handle({
  // font selection by hand: the size is kept, the rest is the PDF's business
  fontsize(src) {
    const a = this.macros.expandAll(src.readArg());
    src.readArg();
    const v = evalArith(a.replace(/pt\s*$/, ''));
    const pt = v ?? this.len(a);
    if (pt > 2 && pt < 200) this.top.size = pt;
  },
  selectfont() {},
  // xparse's tests on an argument (bodies of \NewDocumentCommand)
  IfNoValueTF(src) { const v = src.readArg().trim(); const a = src.readArg(); const b = src.readArg(); src.splice(src.i, v === '-NoValue-' ? a : b); },
  IfValueTF(src) { const v = src.readArg().trim(); const a = src.readArg(); const b = src.readArg(); src.splice(src.i, v !== '-NoValue-' ? a : b); },
  IfNoValueT(src) { const v = src.readArg().trim(); const a = src.readArg(); if (v === '-NoValue-') src.splice(src.i, a); },
  IfValueT(src) { const v = src.readArg().trim(); const a = src.readArg(); if (v !== '-NoValue-') src.splice(src.i, a); },
  IfBooleanTF(src) { const v = src.readArg().trim(); const a = src.readArg(); const b = src.readArg(); src.splice(src.i, v === '\\BooleanTrue' ? a : b); },
  IfBooleanT(src) { const v = src.readArg().trim(); const a = src.readArg(); if (v === '\\BooleanTrue') src.splice(src.i, a); },
  // pgfplotstable: a table of data read into a macro (shown only by a plot)
  pgfplotstableread(src) {
    src.readOpt();
    src.readArg();
    src.readOpt();
    const cs = src.readArg().trim().replace(/^\\/, '');
    if (cs) this.macros.cmds.set(cs, { n: 0, def: null, body: '' });
  },
  // tcolorbox's inline box: its content
  tcbox(src) { src.readOpt(); this.run(src.readArg()); },
  // the text for the page, not the one for the PDF bookmarks
  texorpdfstring(src) { const a = src.readArg(); src.readArg(); this.run(a); },
  usefont(src) { for (let k = 0; k < 4; k++) src.readArg(); },
  fontfamily(src) { src.readArg(); }, fontseries(src) { src.readArg(); }, fontshape(src) { src.readArg(); }, fontencoding(src) { src.readArg(); },
  fpeval(src) {
    const a = src.readArg();
    const v = evalArith(this.plain(this.macros.expandAll(a)));
    if (v !== null) this.text(String(Math.round(v * 1e6) / 1e6).replace('.', this.si.decimal));
  },
  inteval(src) { const v = evalArith(this.plain(this.macros.expandAll(src.readArg()))); if (v !== null) this.text(String(Math.trunc(v))); },
  // colours of table cells and rules met outside a table row: nothing to print
  cellcolor(src) { src.readOpt(); src.readArg(); },
  rowcolor(src) { src.readOpt(); src.readArg(); },
  arrayrulecolor(src) { const model = src.readOpt(); this.top.ruleColor = this.colorOf(src.readArg(), model); },
  // lengths that change how things look; the rest are layout the PDF already shows
  setlength(src) {
    const name = src.readArg().trim().replace(/^\\/, '');
    this.setLen(name, this.len(this.macros.expandAll(src.readArg()).replace(/\s+(?:plus|minus)\b.*$/, '')));
  },
  addtolength(src) {
    const name = src.readArg().trim().replace(/^\\/, '');
    const v = this.len(this.macros.expandAll(src.readArg()));
    const now = { ...this.lengths, tabcolsep: this.top.colSep ?? 6, extrarowheight: this.top.extraRowHeight || 0, parskip: this.top.parSkip ?? this.para.parskip, parindent: this.top.parIndent ?? this.para.indent }[name];
    if (now != null && v != null) this.setLen(name, now + v);
  },
  // line spacing, scoped like any other declaration
  linespread(src) { this.setStretch(src.readArg()); },
  setstretch(src) { this.setStretch(src.readArg()); },
  singlespacing(src) { src.readOpt(); this.setStretch(1); },
  onehalfspacing() { this.setStretch(this.ptSize([1.25, 1.213, 1.241])); },
  doublespacing() { this.setStretch(this.ptSize([1.667, 1.618, 1.655])); },
  // listings settings: kept for the code blocks
  lstset(src) { (this.lstGlobal ||= []).push(src.readArg()); },
  lstdefinestyle(src) { const n = src.readArg().trim(); (this.lstStyles ||= {})[n] = src.readArg(); },

  // \tikz…; inline: the text of its nodes, with their fill and frame (a key, a button)
  tikz(src) {
    src.readOpt();
    let code;
    if (src.nextIsGroup()) code = src.readArg();
    else { const j = src.s.indexOf(';', src.i); code = src.s.slice(src.i, j < 0 ? src.s.length : j); src.i = j < 0 ? src.s.length : j + 1; }
    const drawn = TIKZ_DRAWS.test(code) && this.takeCrop('tikz');
    if (drawn) { this.put(drawn); return; }
    const re = /\\node\s*(\[[^\]]*\])?\s*(?:\([^)]*\))?\s*(?:at\s*\([^)]*\))?\s*\{/g;
    let m;
    while ((m = re.exec(code))) {
      const start = m.index + m[0].length - 1;
      const sub = new (this.Src)(code.slice(start), this.file);
      const text = sub.readArg();
      const opt = m[1] || '';
      const fill = /(?:^|[,\[])\s*fill\s*=\s*([^,\]]+)/.exec(opt);
      const draw = /(?:^|[,\[])\s*draw\b(?:\s*=\s*([^,\]]+))?/.exec(opt);
      const change = {};
      if (fill) change.hl = this.colorOf(fill[1].trim());
      if (draw) change.border = { color: (draw[1] && this.colorOf(draw[1].trim())) || '000000' };
      if (/sffamily/.test(opt)) change.sf = true;
      if (/ttfamily/.test(opt)) change.tt = true;
      if (/bfseries/.test(opt)) change.b = true;
      const tc = /(?:^|[,\[])\s*text\s*=\s*([^,\]]+)/.exec(opt);
      if (tc) change.color = this.colorOf(tc[1].trim());
      const sz = /\\(tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge)\b/.exec(opt);
      if (sz && this.sizes[sz[1]]) change.size = this.sizes[sz[1]] * ((this.top.size || this.bodySize) / this.sizes.normalsize);
      this.run(`\\,${text.replace(/\\strut\s*/g, '')}\\,`, change);
    }
  },

  // tcolorbox / mdframed environments defined by the document
  newtcolorbox(src) { this.boxEnv(src, 'tcolorbox'); },
  renewtcolorbox(src) { this.boxEnv(src, 'tcolorbox'); },
  newmdenv(src) { const opt = src.readOpt() || ''; const name = src.readArg().trim(); this.macros.envs.set(name, { n: 0, def: null, begin: `\\begin{mdframed}[${opt}]`, end: '\\end{mdframed}' }); },
  newtheoremstyle(src) { for (let k = 0; k < 9 && src.nextIsGroup(); k++) src.readArg(); },

  // expl3 programming (\ExplSyntaxOn … \ExplSyntaxOff): code, nothing to typeset
  ExplSyntaxOn(src) { const j = src.s.indexOf('\\ExplSyntaxOff', src.i); src.i = j < 0 ? src.s.length : j + '\\ExplSyntaxOff'.length; },
  ExplSyntaxOff() {},
  makeatletter() {}, makeatother() {},

  // TeX primitives with a number or a length after them (\penalty0, \kern2pt…)
  penalty(src) { src.skipNumber(); },
  kern(src) { const d = src.skipNumber(true); if (d > 3) this.text(' '); },
  hskip(src) { const d = src.skipNumber(true); if (d > 3) this.text(' '); },
  vskip(src) { src.skipNumber(true); },
  mskip(src) { src.skipNumber(true); },
  mkern(src) { src.skipNumber(true); },
  hspace_(src) { src.skipNumber(true); },
  interlinepenalty(src) { src.skipNumber(); }, clubpenalty(src) { src.skipNumber(); }, widowpenalty(src) { src.skipNumber(); },
  tolerance(src) { src.skipNumber(); }, emergencystretch(src) { src.skipNumber(true); }, hbadness(src) { src.skipNumber(); }, vbadness(src) { src.skipNumber(); },
  baselineskip(src) { src.skipNumber(true); }, arraystretch(src) { src.skipNumber(); },
  ...Object.fromEntries(['parindent', 'parskip', 'tabcolsep', 'extrarowheight'].map((n) => [n, function (src) { const at = src.i; const v = src.skipNumber(true); if (src.i > at) this.setLen(n, v); }])),

  ...Object.fromEntries(DEFINERS.map((d) => [d, function (src, name) {
    this.macros.define(name, src);
    // two numbers kept as commands: they are spacing, and end with their group
    for (const [cs, key] of [['arraystretch', 'arrayStretch'], ['baselinestretch', 'stretch']]) {
      const def = this.macros.cmds.get(cs);
      if (!def) continue;
      this.macros.cmds.delete(cs);
      const v = parseFloat(def.body);
      if (v > 0.3 && v < 6) this.top[key] = v;
    }
  }])),
  newtheorem(src) {
    const st = src.readStar();
    const name = src.readArg().trim();
    const shared = src.readOpt();
    const title = src.readArg();
    src.readOpt();
    void shared;
    this.theorems.set(name, { title, numbered: !st, style: this.thStyle || 'plain' });
  },
  theoremstyle(src) { this.thStyle = src.readArg().trim(); },
  declaretheorem(src) {
    const opt = src.readOpt() || '';
    const name = src.readArg().trim();
    const o = Object.fromEntries(opt.split(',').map((x) => x.split('=').map((y) => y.trim())));
    this.theorems.set(name, { title: o.name || o.title || name[0].toUpperCase() + name.slice(1), numbered: o.numbered !== 'no', style: o.style || this.thStyle || 'plain' });
  },
  definecolor(src) { src.readOpt(); const n = src.readArg().trim(); const model = src.readArg(); const spec = src.readArg(); this.colors.define(n, model, spec); },
  colorlet(src) { src.readOpt(); const n = src.readArg().trim(); const e = src.readArg(); const c = this.colors.rgb(e); if (c) this.colors.named.set(n, c); },

  begin(src) {
    const name = src.readArg().trim();
    if (this.theorems.has(name)) { this.theorem(src, name); return; }
    const user = this.macros.envs.get(name);
    if (user && !this.envs[name]) {
      const args = Macros.readArgs(user, src);
      const body = src.readEnv(name);
      const begin = Macros.subst(user.begin, args);
      const text = `{${begin}${/\\[A-Za-z@]+$/.test(begin) && /^[A-Za-z@]/.test(body) ? ' ' : ''}${body}${Macros.subst(user.end, args)}}`;
      if (!src.grow(text)) { this.warn(`El entorno ${name} se expande sin fin: se corta.`); return; }
      src.splice(src.i, text);
      return;
    }
    const h = this.envs[name];
    if (h) { h.call(this, src, name); return; }
    // a declaration used as an environment: \begin{small} … \end{small}
    const body = src.readEnv(name);
    if (this.handlers[name] || this.sizes[name] !== undefined) { this.run(`\\${name} ${body}`); return; }
    if (/^(otherlanguage\*?|hyphenrules|selectlanguage)$/.test(name)) { src.readOpt(); }
    // unknown: its content, in a group (and remembered, for the optional AI help)
    if (this.finalPass) { const u = (this.unknownEnvs ||= new Map()); u.set(name, (u.get(name) || 0) + 1); }
    this.run(body.replace(/^\s*\[[^\]]*\]/, ''));
  },
  end(src) { src.readArg(); },

  par() { this.endPar(); if (this.pending.afterDisplay) { this.pending.noIndent = false; this.pending.afterDisplay = false; } },
  endgraf() { this.endPar(); },
  '\\'(src) {
    src.readStar();
    const len = src.readOpt();
    if (this.lineBreakHook) { this.lineBreakHook(len); return; }
    const gap = len ? this.len(len) : 0;
    if (gap > 2 && this.par && this.par.style === 'Normal' && !this.par.pPr.numPr) {
      // «\\[1cm]»: Word's line break carries no space, a new paragraph does
      this.endPar();
      this.pending.before = (this.pending.before || 0) + gap;
      this.pending.noIndent = true;
      return;
    }
    if (this.par) this.put({ t: 'br' });
  },
  newline() { if (this.par) this.put({ t: 'br' }); },
  // stacked lines in one cell or box: makecell, thead, shortstack, Centerstack
  ...Object.fromEntries(['makecell', 'thead', 'makehead', 'shortstack', 'Centerstack', 'Longstack', 'Shortstack'].map((n) => [n, function (src) {
    src.readStar(); src.readOpt();
    const body = src.readArg();
    const hook = this.lineBreakHook;
    this.lineBreakHook = null;
    if (!this.par) this.openPar();
    for (const [i, part] of body.split(/\\\\(?:\[[^\]]*\])?/).entries()) { if (i) this.put({ t: 'br' }); this.run(part); }
    this.lineBreakHook = hook;
  }])),
  linebreak(src) { src.readOpt(); if (this.par) this.put({ t: 'br' }); },
  noindent() { if (this.par && !this.par.runs.length) { this.par.pPr.ind = { ...(this.par.pPr.ind || {}), firstLine: 0 }; } else this.pending.noIndent = true; },
  indent() { if (!this.par) { this.openPar(); this.par.pPr.ind = { ...(this.par.pPr.ind || {}), firstLine: this.para.indent || this.bodySize * 1.5 }; } },
  newpage() { this.pageEnd(); },
  clearpage() { this.pageEnd(); },
  cleardoublepage() { this.pageEnd(); },
  pagebreak(src) { src.readOpt(); this.pageEnd(); },
  // invisible matter that still fills a page: \newpage\null\newpage is a blank page
  null() { if (!this.par) this.ghostInk = true; },
  mbox(src) { const a = src.readArg(); if (!a.trim()) { if (!this.par) this.ghostInk = true; return; } this.run(a, {}); },
  hbox(src) { const a = src.readArg(); if (!a.trim()) { if (!this.par) this.ghostInk = true; return; } this.run(a, {}); },
  columnbreak() { this.put({ t: 'col' }); },
  vspace(src) {
    src.readStar();
    const v = this.len(src.readArg());
    if (v == null) return;
    if (this.par && this.par.runs.length) { this.pending.vAfterPar = (this.pending.vAfterPar || 0) + v; return; }
    this.pending.before = (this.pending.before || 0) + Math.max(0, v);
  },
  vskip(src) { const m = /^\s*(-?[\d.]+\s*[a-z]{2}|\\[A-Za-z]+)/.exec(src.s.slice(src.i)); if (m) { src.i += m[0].length; this.pending.before = (this.pending.before || 0) + Math.max(0, this.len(m[1].replace(/\s/g, '')) || 0); } },
  ...Object.fromEntries(Object.entries(vskip).map(([k, v]) => [k, function () { this.endPar(); this.pending.before = (this.pending.before || 0) + v; }])),
  vfill() { this.endPar(); this.pending.before = (this.pending.before || 0) + 24; },
  vfil() { this.endPar(); this.pending.before = (this.pending.before || 0) + 24; },
  addvspace(src) { const v = this.len(src.readArg()); this.endPar(); if (v) this.pending.before = Math.max(this.pending.before || 0, v); },
  hspace(src) {
    src.readStar();
    const a = src.readArg();
    if (/fill|stretch/.test(a)) { this.hfill(); return; }
    const v = this.len(a);
    if (v == null || v <= 0) return;
    const em = this.top.size || this.bodySize;
    this.text(' '.repeat(Math.floor(v / em)) + (v % em > em * 0.4 ? ' ' : v % em > em * 0.15 ? ' ' : ''));
  },
  hskip(src) { const m = /^\s*(-?[\d.]+\s*[a-z]{2})/.exec(src.s.slice(src.i)); if (m) { src.i += m[0].length; } },
  hfill() {
    // what follows goes to the right edge: a right tab
    if (!this.par) this.openPar();
    const w = this.container.width || this.geom.textWidth;
    this.par.pPr.tabs = [...(this.par.pPr.tabs || []), { val: 'right', pos: w - (this.par.pPr.ind?.left || 0) }];
    this.put({ t: 'tab' });
  },
  hfil() { this.handlers.hfill.call(this); },
  dotfill() {
    if (!this.par) this.openPar();
    const w = this.container.width || this.geom.textWidth;
    this.par.pPr.tabs = [...(this.par.pPr.tabs || []), { val: 'right', pos: w, leader: 'dot' }];
    this.put({ t: 'tab' });
  },
  hrulefill() {
    if (!this.par) this.openPar();
    const w = this.container.width || this.geom.textWidth;
    this.par.pPr.tabs = [...(this.par.pPr.tabs || []), { val: 'right', pos: w, leader: 'underscore' }];
    this.put({ t: 'tab' });
  },
  rule(src) {
    src.readOpt();
    const w = this.len(src.readArg()) || 0;
    const h = this.len(src.readArg()) || 0.4;
    if (w >= (this.container.width || this.geom.textWidth) * 0.5 && h < 6) {
      // a horizontal rule across the text: a paragraph border
      this.endPar();
      const p = this.openPar();
      p.keep = true;
      p.pPr.border = { bottom: { width: h, space: 1, color: this.top.color } };
      p.pPr.spacing = { ...(p.pPr.spacing || {}), line: 1, rule: 'exact' };
      this.endPar();
    }
  },
  hrule() { this.handlers.rule.call(this, new Src('{\\linewidth}{0.4pt}')); },

  emph(src) { const a = src.readArg(); this.run(a, { i: !this.effItalic() }); },
  em() { this.top.i = !this.effItalic(); },
  textcolor(src) { const model = src.readOpt(); const c = src.readArg(); const a = src.readArg(); this.run(a, { color: this.colorOf(c, model) }); },
  color(src) { const model = src.readOpt(); const c = src.readArg(); this.top.color = this.colorOf(c, model); },
  colorbox(src) { const model = src.readOpt(), c = this.colorOf(src.readArg(), model); this.boxed(src.readArg(), { fill: c }); },
  fcolorbox(src) { const model = src.readOpt(), stroke = this.colorOf(src.readArg(), model), c = this.colorOf(src.readArg(), src.readOpt() ?? model); this.boxed(src.readArg(), { fill: c, stroke }); },
  fbox(src) { this.boxed(src.readArg(), { stroke: '000000' }); },
  framebox(src) { src.readOpt(); src.readOpt(); this.boxed(src.readArg(), { stroke: '000000' }); },
  foreignlanguage(src) { src.readOpt(); src.readArg(); this.run(src.readArg()); },
  textls(src) { src.readOpt(); this.run(src.readArg()); },
  makebox(src) { src.readOpt(); src.readOpt(); this.run(src.readArg()); },
  raisebox(src) { src.readArg(); src.readOpt(); src.readOpt(); this.run(src.readArg()); },
  parbox(src) { src.readOpt(); src.readOpt(); src.readOpt(); src.readArg(); this.run(src.readArg()); },
  rotatebox(src) { src.readOpt(); src.readArg(); this.run(src.readArg()); },
  reflectbox(src) { this.run(src.readArg()); },
  phantom(src) { const a = src.readArg(); this.text(' '.repeat(Math.max(1, Math.round(this.plain(a).length / 2)))); },
  hphantom(src) { this.handlers.phantom.call(this, src); },
  ding(src) { const n = +src.readArg(); this.text({ 51: '✓', 52: '✔', 55: '✗', 56: '✘', 72: '★', 108: '●', 110: '■', 115: '▲', 117: '◆', 182: '❶', 192: '①', 202: '➊', 212: '→', 220: '➜', 228: '➤', 232: '➨' }[n] || '•'); },
  char(src) { const m = /^\s*(?:"([0-9A-Fa-f]+)|'([0-7]+)|`\\?(.)|(\d+))/.exec(src.s.slice(src.i)); if (m) { src.i += m[0].length; const code = m[1] ? parseInt(m[1], 16) : m[2] ? parseInt(m[2], 8) : m[3] ? m[3].codePointAt(0) : +m[4]; this.text(String.fromCodePoint(code)); } },
  symbol(src) { const a = src.readArg(); const m = /^\s*(?:"([0-9A-Fa-f]+)|(\d+))/.exec(a); if (m) this.text(String.fromCodePoint(m[1] ? parseInt(m[1], 16) : +m[2])); },
  textquotedbl() { this.text('"'); },
  enquote(src) { src.readStar(); const a = src.readArg(); const es = /^(spanish|es)/.test(this.lang); this.text(es ? '«' : '“'); this.run(a); this.text(es ? '»' : '”'); },
  // a space, unless punctuation follows (or the text ends)
  xspace(src) { if (src.s[src.i] && !/[\s.,;:!?/'’)\]}{~\\-]/.test(src.s[src.i])) this.text(' '); },
  // maths' own letters written outside a formula
  ...Object.fromEntries(['mathrm', 'mathbf', 'mathit', 'mathsf', 'mathtt', 'mathcal', 'mathbb', 'mathfrak', 'boldsymbol', 'bm'].map((n) => [n, function (src) { this.inlineMath(`\\${n}{${src.readArg()}}`); }])),
  ensuremath(src) { const a = src.readArg(); this.inlineMath(a); },
  textrm(src) { this.run(src.readArg(), { sf: false, tt: false }); },

  // siunitx
  SI(src) { src.readOpt(); const n = src.readArg(); src.readOpt(); const u = src.readArg(); this.text(`${siNum(n, this.si)} ${siUnit(u, this.si)}`); },
  qty(src) { this.handlers.SI.call(this, src); },
  si(src) { src.readOpt(); this.text(siUnit(src.readArg(), this.si)); },
  unit(src) { this.handlers.si.call(this, src); },
  num(src) { src.readOpt(); this.text(siNum(src.readArg(), this.si)); },
  ang(src) { src.readOpt(); const a = src.readArg().split(';'); this.text(a.map((v, i) => (v ? siNum(v, this.si) + ['°', '′', '″'][i] : '')).join('')); },
  SIrange(src) { src.readOpt(); const a = src.readArg(); const b = src.readArg(); const u = siUnit(src.readArg(), this.si); this.text(`${siNum(a, this.si)} ${u} – ${siNum(b, this.si)} ${u}`); },
  qtyrange(src) { this.handlers.SIrange.call(this, src); },
  numrange(src) { src.readOpt(); const a = src.readArg(); const b = src.readArg(); this.text(`${siNum(a, this.si)} – ${siNum(b, this.si)}`); },
  numlist(src) { src.readOpt(); this.text(src.readArg().split(';').map((x) => siNum(x, this.si)).join(', ')); },
  sisetup(src) {
    const o = src.readArg();
    const dm = /output-decimal-marker\s*=\s*(?:\{([^}]*)\}|([^,\s}]+))/.exec(o);
    if (dm) this.si.decimal = (dm[1] ?? dm[2]).trim() || '.';
    if (/locale\s*=\s*(DE|FR|ES)/i.test(o)) this.si.decimal = ',';
    if (/per-mode\s*=\s*(symbol|fraction)/.test(o)) this.si.perMode = 'symbol';
  },

  // links
  url(src) { const u = readVerbArg(src); this.link(u, () => this.run(u.replace(/([#%&_~$^{}])/g, '\\$1'), { tt: true, ...this.linkFmt('url') }), true); },
  nolinkurl(src) { const u = readVerbArg(src); this.run(u.replace(/([#%&_~$^{}])/g, '\\$1'), { tt: true }); },
  href(src) { const u = readVerbArg(src); const t = src.readArg(); this.link(u, () => this.run(t, this.linkFmt('url'))); },
  hyperref(src) {
    const lab = src.readOpt();
    if (lab === null) { src.readArg(); src.readArg(); src.readArg(); this.run(src.readArg()); return; }
    const t = src.readArg();
    this.internalLink(this.nameFor(lab.trim()), () => this.run(t, this.linkFmt('link')));
  },
  hyperlink(src) { const target = src.readArg(); const t = src.readArg(); this.internalLink(`_Tgt_${target.replace(/\W+/g, '_')}`.slice(0, 40), () => this.run(t, this.linkFmt('link'))); },
  hypertarget(src) { const target = src.readArg(); const t = src.readArg(); const id = this.bmId++; this.put({ t: 'bm', id, name: `_Tgt_${target.replace(/\W+/g, '_')}`.slice(0, 40) }); this.run(t); this.put({ t: 'bm', id, end: true }); },

  // footnotes
  footnote(src) {
    src.readOpt();
    const body = src.readArg();
    this.footnote(body);
  },
  thanks(src) { const body = src.readArg(); if (this.inBody) this.footnote(body); else (this.docMeta.feet ||= []).push(body); },
  footnotemark(src) { src.readOpt(); },
  footnotetext(src) { src.readOpt(); this.footnote(src.readArg()); },

  // files
  input(src) {
    // \input{file}, or TeX's own form: \input file
    const bare = src.nextIsGroup() ? null : /^\s*("[^"]+"|[^\s\\{}%]+)/.exec(src.s.slice(src.i, src.i + 300));
    if (bare) src.i += bare[0].length;
    this.includeFile((bare ? bare[1].replace(/"/g, '') : src.readArg()).trim());
  },
  includeonly(src) { this.only = new Set(src.readArg().split(',').map((s) => s.trim())); },
  include(src) {
    const f = src.readArg().trim();
    this.endPar();
    this.pending.pageBreak = true;
    if (!this.only || this.only.has(f)) this.includeFile(f);
    this.endPar();
    this.pending.pageBreak = true;
  },
  subfile(src) { this.includeFile(src.readArg().trim(), true); },
  subfileinclude(src) { this.endPar(); this.pending.pageBreak = true; this.includeFile(src.readArg().trim(), true); },
  ...Object.fromEntries(['import', 'subimport', 'inputfrom', 'subinputfrom', 'includefrom', 'subincludefrom'].map((n) => [n, function (src, name) {
    src.readStar();
    const dir = src.readArg().trim(), f = src.readArg().trim();
    if (/^(sub)?include/.test(name)) { this.endPar(); this.pending.pageBreak = true; }
    this.includeFile(`${dir.replace(/\/?$/, '/')}${f}`, true, !name.startsWith('sub'));
  }])),
  InputIfFileExists(src) { const f = src.readArg().trim(); const yes = src.readArg(), no = src.readArg(); if (this.resolveInput(f, this.inputBase)) { this.run(yes); this.includeFile(f); } else this.run(no); },
  IfFileExists(src) { const f = src.readArg().trim(); const yes = src.readArg(), no = src.readArg(); src.splice(src.i, this.resolveInput(f, this.inputBase) || this.images?.get(this.imageKey(f))?.bytes ? yes : no); },
  // files shown as code
  ...Object.fromEntries(['verbatiminput', 'VerbatimInput', 'lstinputlisting', 'inputminted'].map((n) => [n, function (src, name) {
    src.readStar();
    const opt = src.readOpt() || '';
    if (name === 'inputminted') src.readArg();
    const f = src.readArg().trim();
    const hit = this.resolveInput(f, this.inputBase);
    const cap = /caption\s*=\s*\{?([^,}]*)\}?/.exec(opt);
    if (cap) this.caption(cap[1], 'listing');
    if (hit) this.codeBlock(codeLines(hit.text, opt), name === 'lstinputlisting' ? this.lstOptions(opt) : opt, name === 'lstinputlisting');
    else this.warn(`No se pudo leer «${f}».`);
  }])),

  // \verb|…|
  verb(src) {
    src.readStar();
    const d = src.s[src.i];
    const e = src.s.indexOf(d, src.i + 1);
    const v = e < 0 ? '' : src.s.slice(src.i + 1, e);
    src.i = e < 0 ? src.s.length : e + 1;
    this.grouped(() => { Object.assign(this.top, { tt: true, verbatim: true }); this.text(v); });
  },
  lstinline(src) { src.readOpt(); this.handlers.verb.call(this, src); },
  mintinline(src) { src.readOpt(); src.readArg(); this.handlers.verb.call(this, src); },
  texttt(src) { this.run(src.readArg(), { tt: true }); },
});

/** \url{…} / \href{…}: the argument as written (no TeX processing). */
function readVerbArg(src) {
  src.skipWs(true);
  if (src.s[src.i] !== '{') return src.readArg();
  const e = src.groupEnd();
  const v = src.s.slice(src.i + 1, e - 1);
  src.i = e;
  return v.replace(/\\([#%&_~$^{}])/g, '$1');
}

/** The lines a listing asks for (firstline=, lastline=). */
function codeLines(text, opt) {
  const n = (k) => +(new RegExp(`${k}\\s*=\\s*\\{?(\\d+)`).exec(opt)?.[1] || 0);
  return text.replace(/\r/g, '').replace(/\n+$/, '').split('\n').slice(Math.max(0, n('firstline') - 1), n('lastline') || undefined).join('\n');
}

// setspace's environments, and \begin{spacing}{1.3}
env({
  ...Object.fromEntries([['singlespace', 'singlespacing'], ['singlespace*', 'singlespacing'], ['onehalfspace', 'onehalfspacing'], ['doublespace', 'doublespacing']].map(([n, cs]) => [n, function (src, name) {
    const body = src.readEnv(name);
    this.endPar();
    this.grouped(() => { this.handlers[cs].call(this, new Src('')); this.run(body); this.endPar(); });
  }])),
  spacing(src) {
    const v = src.readArg();
    const body = src.readEnv('spacing');
    this.endPar();
    this.grouped(() => { this.setStretch(v); this.run(body); this.endPar(); });
  },
});

Object.assign(Converter.prototype, {
  /** \setlength of a length that shows. */
  setLen(name, v) {
    if (v != null && name in this.lengths) { this.lengths[name] = v; return; }
    if (v == null || !(v > -200 && v < 400)) return;
    const key = { tabcolsep: 'colSep', extrarowheight: 'extraRowHeight', parskip: 'parSkip', parindent: 'parIndent' }[name];
    if (key) this.top[key] = v;
    else if (name === 'arrayrulewidth' && v > 0 && v < 5) this.top.ruleWidth = v;
  },
  setStretch(v) { v = parseFloat(this.macros.expandAll(String(v))); if (v > 0.3 && v < 6) this.top.stretch = v; },
  ptSize(by) { return by[this.bodySize < 10.5 ? 0 : this.bodySize < 11.5 ? 1 : 2]; },

  boxEnv(src) {
    src.readOpt();
    const name = src.readArg().trim();
    const n = parseInt(src.readOpt() || '0', 10) || 0;
    const def = src.readOpt();
    const opts = src.readArg();
    this.macros.envs.set(name, { n, def, begin: `\\begin{tcolorbox}[${opts}]`, end: '\\end{tcolorbox}' });
  },
  /** \fbox, \colorbox, \fcolorbox: a frame and a background, around a word or
   *  around a paragraph (\parbox, minipage, a table). */
  boxed(body, { fill = null, stroke = null }) {
    const m = /^\s*(?:\\parbox\s*(?:\[[^\]]*\]\s*){0,3}|\\begin\s*\{(?:minipage|varwidth)\}\s*(?:\[[^\]]*\]\s*){0,3})(?=\{)/.exec(body);
    if (!m && !/\\begin\s*\{(?!math|tikzpicture)|\\includegraphics/.test(body)) { this.run(body, { ...(fill ? { hl: fill } : {}), ...(stroke ? { border: { color: stroke } } : {}) }); return; }
    let width = null;
    if (m) {
      const s = new this.Src(body.slice(m[0].length));
      width = this.len(this.macros.expandAll(s.readArg()));
      body = /parbox/.test(m[0]) ? s.readArg() : s.s.slice(s.i).replace(/\\end\s*\{(?:minipage|varwidth)\}\s*$/, '');
    }
    this.framed(body, '', 'fbox', { fill, stroke, width });
  },
  effItalic() {
    for (let k = this.fmt.length - 1; k >= 0; k--) if (this.fmt[k].i !== undefined) return this.fmt[k].i;
    return !!this.styleItalic;
  },
  colorOf(expr, model) {
    const h = model ? this.colors.hex(null, model, expr) : this.colors.hex(expr);
    return h || undefined;
  },
  linkFmt(kind) {
    const c = this.linkColors && this.linkColors[kind];
    return c ? { color: c } : {};
  },
  link(url, fill, isUrl = false) {
    void isUrl;
    const rid = `rIdL${this.links.length + 1}`;
    this.links.push({ rid, url: /^[a-z]+:/i.test(url) ? url : `http://${url}` });
    const runs = this.collectRuns(fill);
    this.put({ t: 'link', rid, runs });
  },
  internalLink(anchor, fill) {
    const runs = this.collectRuns(fill);
    this.put({ t: 'link', anchor, runs });
  },
  /** Run fill() and take the runs it added to the current paragraph. */
  collectRuns(fill) {
    if (!this.par) this.openPar();
    const p = this.par;
    const n = p.runs.length;
    fill();
    if (this.par !== p) return [];
    return p.runs.splice(n);
  },
  /** (a bare one has no mark; its text may be the PDF's own lines) */
  footnote(body, bare = false) {
    const id = this.notes.length + 1;
    const note = { id, blocks: [], bare };
    this.notes.push(note);
    this.put({ t: 'note', id, bare });
    const savedPar = this.par, savedPending = this.pending, savedAnchor = this.anchor;
    this.par = null;
    this.pending = { before: null, pageBreak: false, noIndent: true };
    this.cont.push({ blocks: note.blocks, kind: 'note', parStyle: 'FootnoteText', width: this.geom.textWidth });
    const n = this.fmt.length;
    this.fmt.push({ baseSize: this.styles?.footnote?.size });
    try { if (typeof body === 'function') body(); else this.exec(new Src(body, this.file)); this.endPar(); } finally {
      this.fmt.length = n;
      this.cont.pop();
      this.par = savedPar;
      this.pending = savedPending;
      this.anchor = savedAnchor;
    }
    if (this.samples) (this.samples.footnote ||= []).push(typeof body === 'function' ? '' : this.plain(body));
  },
  /** \newpage and kin: the next block starts a page. A page that holds only
   *  invisible matter (\null, \mbox{}) stays as a blank page, as in LaTeX. */
  pageEnd() {
    this.endPar();
    if (this.pending.pageBreak && this.ghostInk && this.cont.length === 1) {
      // its own page break, as a character: Word and LibreOffice both keep it
      const blocks = this.container.blocks;
      const prev = blocks.filter((b) => b.t !== 'p' || b.runs.length).at(-1);
      const ended = prev && prev.t === 'p' && prev.runs.at(-1)?.t === 'br' && prev.runs.at(-1).page;
      if (ended) this.pending.pageBreak = false;
      const p = this.openPar('Normal');
      p.keep = true;
      p.runs.push({ t: 'br', page: true });
      this.endPar();
      this.par = null;
      this.ghostInk = false;
      this.pending.pageBreak = false;
      return;
    }
    this.ghostInk = false;
    this.pending.pageBreak = true;
  },

  /** Read `name` as \input does. `moves`: the files it names in turn are
   *  looked for beside it (import, subfiles); `fromRoot`: from the main folder. */
  includeFile(name, moves = false, fromRoot = false) {
    let text = this.resolveInput(name, fromRoot ? '' : this.inputBase);
    if (text == null) { this.warn(`No se pudo leer \\input{${name}}`); return; }
    // a file that compiles on its own (subfiles, standalone): only its body
    const b = /\\begin\s*\{document\}/.exec(text.text);
    if (b && /\\documentclass/.test(text.text.slice(0, b.index))) {
      const e = text.text.search(/\\end\s*\{document\}/);
      text = { ...text, text: text.text.slice(b.index + b[0].length, e > b.index ? e : undefined) };
    }
    // a file the body puts in at its top level is a part of its own (the
    // window can save each part as its own .docx)
    const top = this.inBody && this.cont.length === 1 && !this.inPart;
    const base = this.inputBase;
    if (moves) this.inputBase = text.dir;
    if (!top) { try { this.exec(new Src(text.text, text.path)); } finally { this.inputBase = base; } return; }
    this.endPar();
    const part = { name, path: text.path, from: this.body.length, to: null };
    this.inPart = true;
    try { this.exec(new Src(text.text, text.path)); this.endPar(); } finally { this.inPart = false; this.inputBase = base; }
    part.to = this.body.length;
    if (part.to > part.from) (this.parts ||= []).push(part);
  },
});
