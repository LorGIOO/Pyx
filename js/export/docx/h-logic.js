/* TeX that decides, counts and repeats: conditionals (\ifnum, \ifdraft,
 * \ifthenelse, etoolbox's tests), counters, \foreach, and lengths of the
 * document's own. Only what LaTeX would have printed goes on. */
import { Converter, handle, STRUCTURAL } from './convert.js';
import { evalArith } from './h-text.js';

/** Where the conditional whose test ends at src.i splits: { branches, end }
 *  (\or and \else at its own level; branches of nested ones left whole). */
function branchesOf(src, isIf) {
  const re = /\\([A-Za-z@]+)/g;
  re.lastIndex = src.i;
  const parts = [], marks = [];
  let depth = 0, from = src.i;
  for (let m; (m = re.exec(src.s));) {
    if (src.s[m.index - 1] === '\\' && src.s[m.index - 2] !== '\\') continue;
    const n = m[1];
    if (n === 'fi') {
      if (depth) { depth--; continue; }
      parts.push(src.s.slice(from, m.index));
      return { parts, marks, end: re.lastIndex };
    }
    if (isIf(n)) depth++;
    else if (!depth && (n === 'else' || n === 'or')) { parts.push(src.s.slice(from, m.index)); marks.push(n); from = re.lastIndex; }
  }
  return null; // (no \fi: a piece of code read on its own)
}

const PRIMITIVE = new Set('if ifcat ifx ifcase ifnum ifodd ifdim ifvoid ifhbox ifvbox ifhmode ifvmode ifmmode ifinner ifeof iftrue iffalse ifdefined ifcsname'.split(' '));
// what the engine and the class answer (iftex, ifpdf, the kernel's own switches)
const ENGINE = { ifPDFTeX: 'pdf', ifpdftex: 'pdf', ifXeTeX: 'xe', ifxetex: 'xe', ifLuaTeX: 'lua', ifluatex: 'lua' };

const roman = (n) => [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']].reduce((s, [v, r]) => { while (n >= v) { s += r; n -= v; } return s; }, '');
const FORMS = {
  arabic: String, roman, Roman: (n) => roman(n).toUpperCase(),
  alph: (n) => String.fromCharCode(96 + n), Alph: (n) => String.fromCharCode(64 + n),
  fnsymbol: (n) => ['', '*', '†', '‡', '§', '¶', '‖', '**', '††', '‡‡'][n] || String(n),
};
const HEADS = ['part', 'chapter', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph'];

Object.assign(Converter.prototype, {
  /** Is this the name of a TeX conditional (one a \fi closes)? */
  isIf(name) { return PRIMITIVE.has(name) || name in ENGINE || name === 'ifpdf' || /^if@(twoside|twocolumn|titlepage|openright|mainmatter|compatibility)$/.test(name) || this.macros.flags.has(name.slice(2)) && name.startsWith('if'); },

  /** A conditional at src.i (its name just read): only the branch taken stays. */
  conditional(src, name) {
    const which = this.testIf(src, name);
    const b = branchesOf(src, (n) => this.isIf(n));
    if (!b) return;
    let take = '';
    if (name === 'ifcase') { const e = b.marks.indexOf('else'), n = e < 0 ? b.parts.length : e + 1; take = which >= 0 && which < n ? b.parts[which] : e >= 0 ? b.parts[e + 1] : ''; }
    else take = which ? b.parts[0] : b.parts.slice(1).join('');
    src.splice(b.end, take.replace(/^[ \t]*\n?/, (m) => (m.includes('\n') ? '' : m)));
  },

  testIf(src, name) {
    const num = () => {
      const m = /^\s*((?:[-+\s]|\d+|\\value\s*\{[^}]*\}|\\(?:c@)?[A-Za-z@]+(?:\s*\{[^}]*\})?)+?)(?=\s*[<>=]|\s|\\relax|$|\\(?!value))/.exec(src.s.slice(src.i, src.i + 200));
      if (!m) return NaN;
      src.i += m[0].length;
      if (src.s.startsWith('\\relax', src.i)) src.i += 6;
      return this.count(m[1]);
    };
    const cs = () => { src.skipWs(true); return src.readArg(); };
    switch (name) {
      case 'iftrue': case 'ifpdf': case 'if@mainmatter': case 'if@openright': return true;
      case 'ifhmode': return !!this.par;
      case 'ifvmode': return !this.par;
      case 'ifinner': return this.cont.length > 1;
      case 'ifdefined': { const n = cs().replace(/^\\/, ''); return this.macros.cmds.has(n) || this.macros.lets.has(n) || n in this.handlers; }
      case 'ifcsname': { const e = src.s.indexOf('\\endcsname', src.i); const n = src.s.slice(src.i, e).trim(); src.i = e < 0 ? src.i : e + 10; return this.macros.cmds.has(n) || n in this.handlers; }
      case 'ifodd': return Math.abs(num() % 2) === 1;
      case 'ifcase': return num();
      case 'ifnum': case 'ifdim': {
        const dim = () => {
          const m = /^\s*([-+]?\s*[\d.]*\s*(?:[a-z]{2}|\\[A-Za-z@]+)|[\d.]+)/.exec(src.s.slice(src.i, src.i + 80));
          if (!m) return NaN;
          src.i += m[0].length;
          return this.len(this.macros.expandAll(m[1])) ?? parseFloat(m[1]);
        };
        const get = name === 'ifnum' ? num : dim;
        const a = get();
        const op = /^\s*([<>=])/.exec(src.s.slice(src.i, src.i + 10));
        if (!op) return false;
        src.i += op[0].length;
        const b = get();
        return op[1] === '<' ? a < b : op[1] === '>' ? a > b : a === b;
      }
      case 'if': case 'ifcat': case 'ifx': {
        const val = (t) => { const n = t.replace(/^\\/, ''); return t[0] !== '\\' ? t : this.macros.cmds.has(n) ? `=${this.macros.cmds.get(n).body}` : /^(@empty|empty)$/.test(n) ? '=' : n in this.handlers ? t : /^(relax|undefined|@undefined)$/.test(n) || name === 'ifx' ? 'undef' : t; };
        // (\if\relax\detokenize{#1}\relax and \ifx\relax#1\relax: is the argument empty?)
        const e = /^\s*\\relax\s*\\detokenize\s*\{/.exec(src.s.slice(src.i, src.i + 40));
        if (e) { src.i += e[0].length - 1; const a = src.readArg(); const r = /^\s*\\relax/.exec(src.s.slice(src.i)); if (r) src.i += r[0].length; return !a.trim(); }
        return val(cs()) === val(cs());
      }
      case 'if@twoside': return !!this.geom.mirror;
      case 'if@twocolumn': return !!this.columns;
      case 'if@titlepage': return !!this.hasChapters;
      default:
        if (name in ENGINE) return ENGINE[name] === (this.doc.pkgs.has('fontspec') || this.doc.pkgs.has('polyglossia') ? (this.doc.pkgs.has('luacode') ? 'lua' : 'xe') : 'pdf');
        if (/^if(void|hbox|vbox|eof|mmode|false)/.test(name)) return false;
        return !!this.macros.flags.get(name.slice(2));
    }
  },

  /** Conditionals inside a formula (where \ifmmode holds), settled. */
  mathConditionals(tex) {
    if (!/\\if/.test(tex)) return tex;
    const re = /\\(if[A-Za-z@]*)/g;
    let t = tex;
    for (let k = 0, m; k < 200 && (m = re.exec(t));) {
      if (!this.isIf(m[1])) continue;
      const src = new this.Src(t.slice(m.index + m[0].length));
      src.skipAfterWord();
      if (m[1] === 'ifmmode') { const b = branchesOf(src, (n) => this.isIf(n)); if (b) src.splice(b.end, b.parts[0]); } else this.conditional(src, m[1]);
      t = t.slice(0, m.index) + src.s.slice(src.i);
      re.lastIndex = m.index;
      k++;
    }
    return t;
  },

  /* ---------- counters ---------- */
  /** A TeX integer expression → its number (NaN when it is not one). */
  count(expr) {
    let e = this.macros.expandAll(String(expr)).replace(/\\value\s*\{([^}]*)\}|\\c@([A-Za-z]+)/g, (m, a, b) => this.counterOf((a || b).trim()));
    e = e.replace(/\\(?:the|number|relax|numexpr)\b\s*/g, '').replace(/\\([A-Za-z@]+)/g, (m, n) => (this.counters.has(n) ? this.counters.get(n).n : m));
    return evalArith(e) ?? NaN;
  },
  /** A counter's number now: the document's own, or the one LaTeX keeps. */
  counterOf(name) {
    const c = this.counters.get(name);
    if (c) return c.n;
    if (HEADS.includes(name)) return parseInt(String(this.headings.filter((h) => h.kind === name && h.num).at(-1)?.num || '0').split('.').pop(), 10) || 0;
    if (name === 'equation') return this.eqCounter || this.eqTagAt || 0;
    if (name === 'page') return 1;
    return (this.capCount && this.capCount[name]) || 0;
  },
  setCounter(name, n) { if (Number.isFinite(n)) this.counters.set(name, { ...(this.counters.get(name) || {}), n }); },
  /** \stepcounter: one more, and the counters it holds start again. */
  stepCounter(name) {
    this.setCounter(name, this.counterOf(name) + 1);
    this.resetCounters(name);
  },
  resetCounters(parent) { for (const [k, c] of this.counters) if (c.within === parent) { c.n = 0; this.resetCounters(k); } },
  /** \thefoo. */
  theCounter(name) {
    const c = this.counters.get(name);
    if (c) { if (c.within) { this.theCounter(c.within); this.text('.'); } this.text(String(c.n)); return true; }
    if (HEADS.includes(name)) { const h = this.headings.filter((x) => x.kind === name && x.num).at(-1); if (h) this.text(h.num); return true; }
    if (name === 'page') { this.put({ t: 'field', instr: 'PAGE', runs: [{ t: 'text', text: '1', f: this.runFmt() }], f: this.runFmt() }); return true; }
    if (/^(figure|table|equation|footnote)$/.test(name)) { this.text(String(this.counterOf(name))); return true; }
    return false;
  },
});

const branch = (test) => function (src) { const yes = test.call(this, src); const a = src.readArg(), b = src.readArg(); src.splice(src.i, `{}${yes ? a : b}`.slice(2)); };
const textOf = (conv, t) => conv.macros.expandAll(t).trim();

handle({
  fi() {}, else(src) { const b = branchesOf(src, (n) => this.isIf(n)); if (b) src.i = b.end; }, or(src) { this.handlers.else.call(this, src); },
  newif(src) { const n = src.readArg().trim().replace(/^\\if/, ''); if (n) this.macros.flags.set(n, false); },

  // ifthen, etoolbox
  ifthenelse: branch(function (src) {
    const holds = (t) => {
      t = t.trim();
      for (const [re, all] of [[/\\or(?![A-Za-z])|\\OR(?![A-Za-z])/, false], [/\\and(?![A-Za-z])|\\AND(?![A-Za-z])/, true]]) {
        const ps = t.split(re);
        if (ps.length > 1) return all ? ps.every(holds) : ps.some(holds);
      }
      const no = /^\\(?:not|NOT)(?![A-Za-z])/.exec(t);
      if (no) return !holds(t.slice(no[0].length));
      const s = new this.Src(t), cs = s.readCs();
      if (cs === '(') return holds(t.replace(/^\\\(|\\\)$/g, ''));
      if (cs === 'equal') return textOf(this, s.readArg()) === textOf(this, s.readArg());
      if (cs === 'isodd') return Math.abs(this.count(s.readArg()) % 2) === 1;
      if (cs === 'boolean') return !!this.macros.flags.get(s.readArg().trim());
      if (cs === 'isundefined') return !this.macros.cmds.has(s.readArg().trim().replace(/^\\/, ''));
      if (cs === 'lengthtest') t = s.readArg();
      const m = /^([\s\S]*?)([<>=])([\s\S]*)$/.exec(t);
      if (!m) return false;
      const v = (x) => (cs === 'lengthtest' ? this.len(textOf(this, x)) : this.count(x));
      const a = v(m[1]), b = v(m[3]);
      return m[2] === '<' ? a < b : m[2] === '>' ? a > b : a === b;
    };
    return holds(src.readArg());
  }),
  ifstrempty: branch((src) => !src.readArg()), ifblank: branch((src) => !src.readArg().trim()), notblank: branch((src) => !!src.readArg().trim()),
  ifstrequal: branch((src) => src.readArg() === src.readArg()),
  ifdefempty: branch(function (src) { return !textOf(this, src.readArg()); }), ifdefvoid: branch(function (src) { return !textOf(this, src.readArg()).replace(/^\\\w+$/, ''); }),
  ifdef: branch(function (src) { return this.macros.cmds.has(src.readArg().trim().replace(/^\\/, '')); }), ifundef: branch(function (src) { return !this.macros.cmds.has(src.readArg().trim().replace(/^\\/, '')); }),
  ifcsdef: branch(function (src) { return this.macros.cmds.has(src.readArg().trim()); }), '@ifundefined': branch(function (src) { const n = src.readArg().trim(); return !this.macros.cmds.has(n) && !(n in this.handlers); }),
  ...Object.fromEntries(['ifbool', 'iftoggle'].map((n) => [n, branch(function (src) { return !!this.macros.flags.get(src.readArg().trim()); })])),
  ...Object.fromEntries(['notbool', 'nottoggle'].map((n) => [n, branch(function (src) { return !this.macros.flags.get(src.readArg().trim()); })])),
  ...Object.fromEntries(['newbool', 'providebool', 'newtoggle', 'providetoggle', 'newboolean', 'provideboolean'].map((n) => [n, function (src) { this.macros.flags.set(src.readArg().trim(), false); }])),
  ...Object.fromEntries(['booltrue', 'toggletrue'].map((n) => [n, function (src) { this.macros.flags.set(src.readArg().trim(), true); }])),
  ...Object.fromEntries(['boolfalse', 'togglefalse'].map((n) => [n, function (src) { this.macros.flags.set(src.readArg().trim(), false); }])),
  ...Object.fromEntries(['setbool', 'settoggle', 'setboolean'].map((n) => [n, function (src) { const k = src.readArg().trim(); this.macros.flags.set(k, src.readArg().trim() === 'true'); }])),

  newcounter(src) { const n = src.readArg().trim(), within = src.readOpt(); this.counters.set(n, { n: 0, within: within && within.trim() }); },
  setcounter(src) { const n = src.readArg().trim(); this.setCounter(n, this.count(src.readArg())); },
  addtocounter(src) { const n = src.readArg().trim(); this.setCounter(n, this.counterOf(n) + this.count(src.readArg())); },
  stepcounter(src) { this.stepCounter(src.readArg().trim()); },
  refstepcounter(src) { this.stepCounter(src.readArg().trim()); this.anchor = null; },
  value(src) { this.text(String(this.counterOf(src.readArg().trim()))); },
  number(src) { const at = src.i; const m = /^\s*(\\value\s*\{[^}]*\}|\\[A-Za-z@]+|\d+)/.exec(src.s.slice(at, at + 80)); if (!m) return; src.i += m[0].length; const v = this.count(m[1]); if (Number.isFinite(v)) this.text(String(v)); },
  ...Object.fromEntries(Object.entries(FORMS).map(([n, f]) => [n, function (src) { this.text(f(this.counterOf(src.readArg().trim()))); }])),

  // \foreach \x in {1,...,5} {…}, \foreach \x/\y in {a/1,b/2} {…}
  foreach(src) {
    const m = /^\s*((?:\\[A-Za-z@]+\s*\/?\s*)+)(\[[^\]]*\])?\s*in\s*/.exec(src.s.slice(src.i, src.i + 300));
    if (!m) return;
    src.i += m[0].length;
    const names = [...m[1].matchAll(/\\([A-Za-z@]+)/g)].map((x) => x[1]);
    let list = src.readArg();
    if (/^\\/.test(list)) list = this.macros.expandAll(list);
    const body = src.readArg(), count = /count\s*=\s*\\([A-Za-z@]+)/.exec(m[2] || '');
    const items = [];
    let depth = 0, cur = '';
    for (const ch of `${list},`) { if (ch === '{') depth++; if (ch === '}') depth--; if (ch === ',' && !depth) { items.push(cur.trim()); cur = ''; } else cur += ch; }
    const all = [];
    items.forEach((it, i) => {
      if (it !== '...') { all.push(it); return; }
      const a = all.at(-1), b = items[i + 1], step = all.length > 1 ? a - all.at(-2) || 1 : 1;
      if (Number.isFinite(+a) && Number.isFinite(+b)) for (let v = +a + step, k = 0; (step > 0 ? v < +b - 1e-9 : v > +b + 1e-9) && k < 2000; v += step, k++) all.push(String(+v.toFixed(6)));
      else if (/^[A-Za-z]$/.test(a) && /^[A-Za-z]$/.test(b)) for (let c = a.charCodeAt(0) + 1; c < b.charCodeAt(0); c++) all.push(String.fromCharCode(c));
    });
    let out = '';
    all.forEach((it, i) => {
      const vals = names.length > 1 ? it.split('/') : [it];
      const defs = names.map((n, k) => `\\def\\${n}{${vals[k] ?? vals.at(-1)}}`).join('') + (count ? `\\def\\${count[1]}{${i + 1}}` : '');
      out += `{${defs}${body}}`;
    });
    if (src.grow(out)) src.splice(src.i, out);
  },

  newlength(src) { const n = src.readArg().trim().replace(/^\\/, ''); this.lengths[n] = 0; },
  settowidth(src) { const n = src.readArg().trim().replace(/^\\/, ''); this.lengths[n] = this.plain(src.readArg()).length * (this.top.size || this.bodySize) * 0.5; },

  // boxes kept for later
  ...Object.fromEntries(['newsavebox', 'newbox'].map((n) => [n, function (src) { src.readArg(); }])),
  ...Object.fromEntries(['sbox', 'savebox'].map((n) => [n, function (src) { const k = src.readArg().trim().replace(/^\\/, ''); src.readOpt(); src.readOpt(); (this.boxes ||= new Map()).set(k, src.readArg()); }])),
  usebox(src) { const b = this.boxes && this.boxes.get(src.readArg().trim().replace(/^\\/, '')); if (b) this.run(b); },
});
for (const n of ['newif', 'newcounter', 'setcounter', 'stepcounter']) STRUCTURAL.delete(n);
