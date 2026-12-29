/* The document's own commands and environments: read from the preamble (and
 * local .sty/.cls files) and expanded wherever they are used, so whatever the
 * author defined comes out as LaTeX printed it. */
import { Src } from './reader.js';

export class Macros {
  constructor() {
    this.cmds = new Map(); // name → { n, def (default of #1 or null), body }
    this.envs = new Map(); // name → { n, def, begin, end }
    this.lets = new Map(); // \let\a\b → a → b
    this.chars = new Map(); // \newunicodechar{⚠}{\textbf{!}}, when what it prints is text
    this.flags = new Map(); // \newif\ifdraft, \newtoggle{draft} → true or false
  }

  /** Read one definition at src (src.i just after the command name). */
  define(kind, src, star = false) {
    if (kind === 'newunicodechar' || kind === 'DeclareUnicodeCharacter') {
      const a = src.readArg().trim(), body = src.readArg();
      const c = kind === 'newunicodechar' ? a : String.fromCodePoint(parseInt(a, 16) || 0);
      if (!/ensuremath|\$|\\char|symbol/.test(body) && [...c].length === 1 && !/[\p{L}\p{N}\s]/u.test(c)) this.chars.set(c, body);
      return;
    }
    if (kind === 'newcommand' || kind === 'renewcommand' || kind === 'providecommand' || kind === 'DeclareRobustCommand') {
      src.readStar();
      const nameRaw = src.readArg().trim();
      const name = nameRaw.replace(/^\\/, '');
      const n = parseInt(src.readOpt() || '0', 10) || 0;
      const def = src.readOpt();
      const body = src.readArg();
      if (kind === 'providecommand' && this.cmds.has(name)) return;
      if (name) this.cmds.set(name, { n, def, body });
      return;
    }
    if (kind === 'newenvironment' || kind === 'renewenvironment') {
      src.readStar();
      const name = src.readArg().trim();
      const n = parseInt(src.readOpt() || '0', 10) || 0;
      const def = src.readOpt();
      const begin = src.readArg();
      const end = src.readArg();
      this.envs.set(name, { n, def, begin, end });
      return;
    }
    if (kind === 'def' || kind === 'gdef' || kind === 'edef' || kind === 'xdef') {
      const m = /^\\([A-Za-z@]+|.)/.exec(src.s.slice(src.i, src.i + 80));
      if (!m) return;
      src.i += m[0].length;
      // parameter text: #1#2… (delimited parameters are not supported: skipped)
      let params = '';
      while (src.i < src.s.length && src.s[src.i] !== '{') params += src.s[src.i++];
      const body = src.readArg();
      const n = (params.match(/#\d/g) || []).length;
      if (/[^#\d\s]/.test(params)) return; // delimited macro: leave it alone
      this.cmds.set(m[1], { n, def: null, body });
      return;
    }
    if (kind === 'let') {
      const a = /^\\([A-Za-z@]+|.)\s*=?\s*\\([A-Za-z@]+|.)/.exec(src.s.slice(src.i, src.i + 120));
      if (!a) return;
      src.i += a[0].length;
      if (this.cmds.has(a[2])) this.cmds.set(a[1], this.cmds.get(a[2]));
      else this.lets.set(a[1], a[2]);
      return;
    }
    if (kind === 'DeclareMathOperator') {
      const st = src.readStar();
      const name = src.readArg().trim().replace(/^\\/, '');
      const text = src.readArg();
      this.cmds.set(name, { n: 0, def: null, body: st ? `\\operatorname*{${text}}` : `\\operatorname{${text}}`, math: true });
      return;
    }
    if (kind === 'NewDocumentCommand' || kind === 'RenewDocumentCommand' || kind === 'ProvideDocumentCommand' || kind === 'DeclareDocumentCommand') {
      const name = src.readArg().trim().replace(/^\\/, '');
      const spec = src.readArg();
      const body = src.readArg();
      // m o O{…} s: count the arguments; the first optional one keeps its default
      const args = [...spec.matchAll(/([mosO])(\{[^}]*\})?/g)];
      const first = args[0];
      this.cmds.set(name, {
        n: args.length, body, xparse: args.map((a) => ({ t: a[1], def: a[2] ? a[2].slice(1, -1) : null })),
        def: first && (first[1] === 'o' || first[1] === 'O') ? (first[2] ? first[2].slice(1, -1) : '') : null,
      });
      return;
    }
    if (kind === 'NewDocumentEnvironment' || kind === 'RenewDocumentEnvironment') {
      const name = src.readArg().trim();
      const spec = src.readArg();
      const begin = src.readArg();
      const end = src.readArg();
      const args = [...spec.matchAll(/([mosO])(\{[^}]*\})?/g)];
      this.envs.set(name, { n: args.length, def: null, begin, end, xparse: args.map((a) => ({ t: a[1], def: a[2] ? a[2].slice(1, -1) : null })) });
    }
  }

  /** Read the arguments of a defined macro at src.i → [#1, #2, …]. */
  static readArgs(m, src) {
    const args = [];
    if (m.xparse) {
      for (const a of m.xparse) {
        if (a.t === 'm') args.push(src.readArg());
        else if (a.t === 's') args.push(src.readStar() ? '\\BooleanTrue' : '\\BooleanFalse');
        else { const o = src.readOpt(); args.push(o ?? (a.def ?? '-NoValue-')); }
      }
      return args;
    }
    let k = 0;
    if (m.def !== null && m.def !== undefined) { const o = src.readOpt(); args.push(o ?? m.def); k = 1; }
    for (; k < m.n; k++) args.push(src.readArg());
    return args;
  }

  /** A regexp for `\name` itself (not \namelonger). */
  static csRe(name, flags = '') {
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`\\\\${esc}${/^[A-Za-z@]+$/.test(name) ? '(?![A-Za-z@])' : ''}`, flags);
  }

  /** Does the definition mention the macro's own name? */
  static selfRef(name, def) {
    if (def.self === undefined) {
      const re = Macros.csRe(name);
      def.self = [def.body, def.begin, def.end].some((b) => b && re.test(b));
    }
    return def.self;
  }

  static dropSelf(name, body) { return body.replace(Macros.csRe(name, 'g'), ''); }

  static subst(body, args) {
    // (\itshape#1 with «Text»: the command ends where its argument starts)
    return body.replace(/##|(\\[A-Za-z@]+)?#(\d)/g, (all, cs, d) => {
      if (all === '##') return '#';
      const a = args[+d - 1] ?? '';
      return cs ? cs + (/^[A-Za-z@]/.test(a) ? ' ' : '') + a : a;
    });
  }

  /** Expand every macro in a piece of math (for KaTeX), as far as it goes. */
  expandAll(text, limit = 2000, only = null) {
    const src = new Src(text);
    let out = '';
    let n = 0;
    while (!src.done && n < limit) {
      const c = src.s[src.i];
      if (c !== '\\') { out += c; src.i++; continue; }
      const start = src.i;
      const m = /^\\([A-Za-z@]+|.)/s.exec(src.s.slice(src.i, src.i + 80));
      const name = m ? m[1] : '';
      let def = this.cmds.get(name) || (this.lets.has(name) ? this.cmds.get(this.lets.get(name)) : null);
      if (def && only && !only(def, name)) def = null;
      if (!def && only) { out += m ? m[0] : '\\'; src.i += m ? m[0].length : 1; continue; }
      if (!def) {
        const alias = this.lets.get(name);
        out += alias && /^[A-Za-z]/.test(alias) ? `\\${alias}` : (m ? m[0] : '\\');
        src.i += m ? m[0].length : 1;
        continue;
      }
      src.i += m[0].length;
      if (/^[A-Za-z@]/.test(name)) { while (src.s[src.i] === ' ') src.i++; }
      const args = Macros.readArgs(def, src);
      const rep = Macros.subst(def.body, args);
      // keep a space after a word-macro so \R x does not become \mathbb{R}x
      // (nor \toprule\row → \toprule1 into another command)
      if (/\\[A-Za-z@]+$/.test(out) && /^[A-Za-z@]/.test(rep)) out += ' ';
      src.splice(src.i, rep + (/[A-Za-z]$/.test(rep) ? ' ' : ''));
      n++;
      void start;
    }
    return out + src.s.slice(src.i);
  }

  /** Expand only the macros that carry table structure (\\\\ or &), so rows
   *  and cells split where LaTeX splits them. */
  expandStructure(text) {
    // rows, cells, and what styles them (\cellcolor, \multicolumn, rules) hidden in macros
    const re = /\\\\|&|\\(?:cellcolor|rowcolor|multicolumn|multirow|hline|cline|toprule|midrule|bottomrule|cmidrule)(?![A-Za-z])/;
    // and the rules themselves when the document redefined them (\renewcommand{\toprule}{})
    const rule = /^(hline|toprule|midrule|bottomrule|cline|cmidrule)$/;
    const want = (d, name) => re.test(d.body) || rule.test(name);
    if (![...this.cmds].some(([n, d]) => want(d, n))) return text;
    return this.expandAll(text, 4000, want);
  }
}
