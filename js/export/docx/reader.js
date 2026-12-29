/* Reading TeX source the way TeX does, one token at a time, with the
 * document's macros expanded in place (spliced into the text). */

/** A name, to be matched literally inside a RegExp. */
export const rx = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export class Src {
  /** Skip a TeX number (or a length with its unit and plus/minus parts); returns it in pt. */
  skipNumber(dimen = false) {
    const re = dimen
      ? /^\s*=?\s*([-+]?\s*(?:\d+(?:[.,]\d*)?|[.,]\d+))\s*(pt|bp|mm|cm|in|em|ex|sp|pc|dd|cc|mu|fil+|\\[A-Za-z]+)?(?:\s*plus\s*[-+]?[\d.]+\s*(?:fil+|[a-z]{2})?)?(?:\s*minus\s*[-+]?[\d.]+\s*(?:fil+|[a-z]{2})?)?/
      : /^\s*=?\s*([-+]?\s*\d+)/;
    const m = re.exec(this.s.slice(this.i, this.i + 120));
    if (!m) return 0;
    this.i += m[0].length;
    const v = parseFloat(String(m[1]).replace(/\s/g, '').replace(',', '.')) || 0;
    const k = { pt: 1, bp: 1, mm: 2.845, cm: 28.45, in: 72.27, em: 10, ex: 4.3, pc: 12, dd: 1.07, cc: 12.8, mu: 0.55, sp: 1 / 65536 }[m[2]] ?? 1;
    return v * k;
  }

  constructor(s, file = '', depth = 0) {
    this.s = s;
    this.i = 0;
    this.file = file;
    this.depth = depth;
    this.expansions = 0;
    this.limit = Math.max(4e6, s.length * 40);
  }
  /** May `text` still be spliced in? False once the source has grown far past
   *  anything a real document reaches (a macro feeding itself). */
  grow(text) {
    return this.expansions < 200000 && this.s.length - this.i + text.length < this.limit;
  }
  get done() { return this.i >= this.s.length; }
  peek(k = 0) { return this.s[this.i + k]; }
  /** Replace s[i, end) by `text` and continue reading at the replacement. */
  splice(end, text) {
    this.s = text + this.s.slice(end);
    this.i = 0;
    this.expansions++;
  }
  /** After a control word TeX skips spaces (and one line end, not a blank line). */
  skipAfterWord() {
    while (this.i < this.s.length && (this.s[this.i] === ' ' || this.s[this.i] === '\t')) this.i++;
    if (this.s[this.i] === '\n') {
      let j = this.i + 1;
      while (j < this.s.length && (this.s[j] === ' ' || this.s[j] === '\t')) j++;
      if (this.s[j] !== '\n') this.i = j;
    }
  }
  /** Spaces, line ends and comments — but stop before a blank line when `keepPar`. */
  skipWs(keepPar = false) {
    for (;;) {
      const c = this.s[this.i];
      if (c === ' ' || c === '\t' || c === '\r') { this.i++; continue; }
      if (c === '\n') {
        if (keepPar && /^\n[ \t\r]*\n/.test(this.s.slice(this.i, this.i + 40))) return;
        this.i++;
        continue;
      }
      if (c === '%') { while (this.i < this.s.length && this.s[this.i] !== '\n') this.i++; continue; }
      return;
    }
  }
  /** `\name` at i → name ('' when not a command). Leaves i after it. */
  readCs() {
    if (this.s[this.i] !== '\\') return '';
    const m = /^\\([A-Za-z@]+|.)/s.exec(this.s.slice(this.i, this.i + 80));
    if (!m) { this.i++; return ''; }
    this.i += m[0].length;
    if (/^[A-Za-z@]/.test(m[1])) this.skipAfterWord();
    return m[1];
  }
  /** Index just past the group that starts at i ('{'). */
  groupEnd(i = this.i) {
    let depth = 0;
    for (let k = i; k < this.s.length; k++) {
      const c = this.s[k];
      if (c === '\\') { k++; continue; }
      if (c === '%') { while (k < this.s.length && this.s[k] !== '\n') k++; continue; }
      if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth === 0) return k + 1; }
    }
    return this.s.length;
  }
  /** A mandatory argument: a group's content, a control sequence, or a char. */
  readArg() {
    this.skipWs(true);
    const c = this.s[this.i];
    if (c === undefined) return '';
    if (c === '{') {
      const e = this.groupEnd();
      const v = this.s.slice(this.i + 1, e - 1);
      this.i = e;
      return v;
    }
    if (c === '\\') {
      const m = /^\\([A-Za-z@]+|.)/s.exec(this.s.slice(this.i, this.i + 80));
      this.i += m ? m[0].length : 1;
      return m ? m[0] : '';
    }
    this.i++;
    return c;
  }
  /** An optional [argument] (with nested braces), or null. */
  readOpt(open = '[', close = ']') {
    const save = this.i;
    this.skipWs(true);
    if (this.s[this.i] !== open) { this.i = save; return null; }
    let depth = 0;
    for (let k = this.i + 1; k < this.s.length; k++) {
      const c = this.s[k];
      if (c === '\\') { k++; continue; }
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === close && depth === 0) {
        const v = this.s.slice(this.i + 1, k);
        this.i = k + 1;
        return v;
      }
    }
    this.i = save;
    return null;
  }
  readStar() {
    if (this.s[this.i] === '*') { this.i++; this.skipAfterWord(); return true; }
    return false;
  }
  /** Is the next thing (after spaces) a '{'? */
  nextIsGroup() {
    let k = this.i;
    while (k < this.s.length && /[ \t\r\n]/.test(this.s[k])) k++;
    return this.s[k] === '{';
  }
  /** The text up to the matching \end{name} (nested ones counted). Leaves i after it. */
  readEnv(name) {
    const re = new RegExp(`\\\\(begin|end)\\s*\\{${rx(name)}\\}`, 'g');
    re.lastIndex = this.i;
    let depth = 1, m;
    while ((m = re.exec(this.s))) {
      // inside a comment?
      const ls = this.s.lastIndexOf('\n', m.index) + 1;
      if (/(^|[^\\])%/.test(this.s.slice(ls, m.index))) continue;
      depth += m[1] === 'begin' ? 1 : -1;
      if (depth === 0) {
        const body = this.s.slice(this.i, m.index);
        this.i = m.index + m[0].length;
        return body;
      }
    }
    const body = this.s.slice(this.i);
    this.i = this.s.length;
    return body;
  }
  /** Text up to `stop` (a string), skipping braces; i after `stop`. */
  readUntil(stop) {
    let depth = 0;
    for (let k = this.i; k < this.s.length; k++) {
      const c = this.s[k];
      if (c === '\\' && !this.s.startsWith(stop, k)) { k++; continue; }
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (depth === 0 && this.s.startsWith(stop, k)) {
        const v = this.s.slice(this.i, k);
        this.i = k + stop.length;
        return v;
      }
    }
    const v = this.s.slice(this.i);
    this.i = this.s.length;
    return v;
  }
}

/** Remove comments, keeping line ends (and so line numbers). */
export const stripComments = (s) => s.replace(/(^|[^\\])((?:\\\\)*)%.*$/gm, '$1$2');

/** Remove comments as TeX does: the line end and the next line's indentation go too. */
export const dropComments = (s) => s.replace(/(^|[^\\])((?:\\\\)*)%.*(?:\n[ \t]*|$)/gm, (all, a, b) => a + b);

/** Split at top-level `sep` characters (& in a table row), braces and nested
 *  environments respected. */
export function splitCells(s, sep = '&') {
  const out = [];
  let depth = 0, env = 0, start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') {
      // \begin{…} / \end{…} only (not \endhead, \endfirsthead…)
      if (/^\\begin\s*\{/.test(s.slice(i, i + 12))) env++;
      else if (/^\\end\s*\{/.test(s.slice(i, i + 10)) && env > 0) env--;
      i++;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === sep && depth === 0 && env === 0) { out.push(s.slice(start, i)); start = i + 1; }
  }
  out.push(s.slice(start));
  return out;
}

/** Split at top-level `\\` (rows). `gaps`, when given, receives the extra
 *  space asked after each row: «\\[4pt]» → "4pt". */
export function splitRows(s, gaps = []) {
  const rows = [];
  let depth = 0, env = 0, start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') {
      if (s[i + 1] === '\\' && depth === 0 && env === 0) {
        rows.push(s.slice(start, i));
        let j = i + 2;
        if (s[j] === '*') j++;
        const m = /^\s*\[[^\]]*\]/.exec(s.slice(j));
        if (m) j += m[0].length;
        gaps.push(m ? m[0].trim().slice(1, -1) : null);
        start = j;
        i = j - 1;
        continue;
      }
      // \begin{…} / \end{…} only (not \endhead, \endfirsthead…)
      if (/^\\begin\s*\{/.test(s.slice(i, i + 12))) env++;
      else if (/^\\end\s*\{/.test(s.slice(i, i + 10)) && env > 0) env--;
      i++;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') depth--;
  }
  rows.push(s.slice(start));
  return rows;
}
