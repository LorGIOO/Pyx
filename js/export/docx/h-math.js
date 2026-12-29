/* Maths: inline formulas and displayed equations, as Word equations. */
import { Converter, handle } from './convert.js';
import { env } from './h-text.js';
import { CROP_ENVS } from './h-floats.js';
import { latexToOmml } from './math.js';
import { splitRows, splitCells } from './reader.js';
import { esc } from './xml.js';
import { siUnit } from './units.js';
import { physics } from './physics.js';
import { mathMiss } from './review-check.js';

const SUPS = { '⁻': '-', '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9' };
const LEAD_OP = /^\s*(=|<|>|\+|-|\\(?:[lg]eq?|leqslant|geqslant|approx|equiv|sim|simeq|cong|neq?|to|rightarrow|Rightarrow|Longrightarrow|iff|cdot|times|pm|mp|propto|in|subset|subseteq|coloneqq|defeq)\b)/;

const DISPLAY = ['equation', 'equation*', 'displaymath', 'align', 'align*', 'alignat', 'alignat*', 'flalign', 'flalign*', 'gather', 'gather*', 'multline', 'multline*', 'eqnarray', 'eqnarray*', 'dmath', 'dmath*'];

handle({
  '('(src) { const body = src.readUntil('\\)'); this.inlineMath(body); },
  '['(src) { const body = src.readUntil('\\]'); this.display('displaymath', body); },
});

env({
  ...Object.fromEntries(DISPLAY.map((n) => [n, function (src, name) {
    if (/^alignat/.test(name)) src.readArg();
    const body = src.readEnv(name);
    this.display(name, body);
  }])),
  math(src) { this.inlineMath(src.readEnv('math')); },
  subequations(src) { this.run(src.readEnv('subequations')); },
});

Object.assign(Converter.prototype, {
  inlineOrDisplayDollar(src) {
    if (src.s[src.i + 1] === '$') {
      src.i += 2;
      const e = src.s.indexOf('$$', src.i);
      const body = src.s.slice(src.i, e < 0 ? undefined : e);
      src.i = e < 0 ? src.s.length : e + 2;
      this.display('displaymath', body);
      return;
    }
    src.i++;
    let k = src.i;
    while (k < src.s.length && !(src.s[k] === '$' && src.s[k - 1] !== '\\')) k++;
    const body = src.s.slice(src.i, k);
    src.i = k + 1;
    this.inlineMath(body);
  },
  inlineMathCommand(src) {
    // a \DeclareMathOperator-style macro used in text
    const name = src.readCs();
    this.inlineMath(`\\${name}`);
  },

  /** LaTeX maths → OMML, with the document's macros; null if impossible. */
  omml(tex, display = false) {
    // a reviewed version of this formula (the optional AI review), if any
    const fixed = this.fixes && this.fixes.get(`m\u0000${tex}`);
    const x = this.ommlOf(fixed || tex, display);
    if (this.review && this.finalPass) {
      const shown = x ? ommlText(x) : null;
      let miss;
      try { miss = mathMiss(this.mathPrep(tex), shown); } catch { miss = []; }
      this.review.math.push({ tex: String(tex), shown, display, miss });
    }
    if (fixed && !x) return this.ommlOf(tex, display);
    return x;
  },
  ommlOf(tex, display) {
    let t = this.mathPrep(tex);
    for (let k = 0; k < 6; k++) {
      try { return latexToOmml(t, { display }); } catch (e) {
        const m = /Undefined control sequence: (\\[A-Za-z@]+)/.exec(String(e && e.message));
        if (m) { t = t.split(m[1]).join(''); continue; }
        const env = /No such environment: ([A-Za-z*]+)/.exec(String(e && e.message));
        if (env) { t = t.replace(new RegExp(`\\\\(begin|end)\\{${env[1].replace('*', '\\*')}\\}(\\{[^}]*\\})?`, 'g'), ''); continue; }
        return null;
      }
    }
    return null;
  },

  mathPrep(tex) {
    let t = this.mathConditionals(this.macros.expandAll(this.mathConditionals(String(tex))));
    if (['physics', 'physics2', 'braket', 'diffcoeff', 'derivative'].some((p) => this.doc.pkgs.has(p))) t = physics(t);
    if (this.mathDecimal === ',') t = t.replace(/(\d)\.(\d)/g, '$1{,}$2');
    t = t
      .replace(/\\label\s*\{[^}]*\}/g, '').replace(/\\(nonumber|notag|allowbreak|nobreak|displaybreak(\[\d\])?|qedhere)\b/g, '')
      .replace(/\\tag\*?\s*\{[^}]*\}/g, '')
      .replace(/\\ensuremath\s*/g, '')
      .replace(/\\(SI|qty)\s*(\[[^\]]*\])?\s*\{([^}]*)\}\s*(\[[^\]]*\])?\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g, (m, c, o, n, o2, u) => `${n}\\,\\mathrm{${this.unitTex(u)}}`)
      .replace(/\\(si|unit)\s*(\[[^\]]*\])?\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g, (m, c, o, u) => `\\mathrm{${this.unitTex(u)}}`)
      .replace(/\\num\s*(\[[^\]]*\])?\s*\{([^}]*)\}/g, '$2')
      .replace(/\\bm\b/g, '\\boldsymbol').replace(/\\mathbbm\b/g, '\\mathbb').replace(/\\textup\b/g, '\\textrm')
      .replace(/\\(?:py|celda)\s*\{([^}]*)\}/g, '$1')
      .replace(/\\(dfrac|tfrac)/g, '\\frac')
      .replace(/\\intertext\s*\{[^}]*\}/g, '');
    return t;
  },
  unitText(u) { return siUnit(u, this.si); },
  unitTex(u) {
    // a siunitx unit for KaTeX: kN\,m^{-1}
    return this.unitText(u)
      .replace(/[⁻⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, (m) => `^{${[...m].map((c) => SUPS[c]).join('')}}`)
      .replace(/[\u2009 ]+/g, '\\,').replace(/·/g, '\\cdot ').replace(/µ/g, '\\mu ').replace(/Ω/g, '\\Omega ').replace(/°/g, '^{\\circ}').replace(/%/g, '\\%');
  },

  inlineMath(tex) {
    const labels = [...String(tex).matchAll(/\\label\s*\{([^}]*)\}/g)].map((m) => m[1]);
    const x = this.omml(tex, false);
    if (x) {
      this.put({ t: 'math', xml: x, f: this.runFmt() });
      if (this.par) this.par.hasMath = true;
    } else {
      this.warn('Una fórmula en línea no se pudo convertir: queda como texto.');
      this.run(this.plain(tex), { i: true });
    }
    for (const l of labels) this.label(l);
  },

  /** The equation numbers the PDF shows, in order: "(1)", "[2.3]", "(4a)"…
   *  Also remembers where that line starts on the page (this.tagLine). */
  tagText(inner) { const f = this.tagForm || { open: '(', close: ')' }; return `${f.open}${inner}${f.close}`; },
  nextTag(labelKeys) {
    const tags = this.eqTags || [];
    const lines = this.eqLines || [];
    const at = this.eqTagAt || 0;
    this.tagLine = null;
    for (const key of labelKeys) {
      const n = this.aux.labels.get(key)?.num;
      if (n) {
        const want = this.tagText(n);
        for (let k = at; k < Math.min(tags.length, at + 12); k++) {
          if (tags[k] === want) { this.eqTagAt = k + 1; this.tagLine = lines[k] || null; return want; }
        }
        return want;
      }
    }
    if (tags[at]) { this.eqTagAt = at + 1; this.tagLine = lines[at] || null; return tags[at]; }
    this.eqCounter = (this.eqCounter || 0) + 1;
    return this.tagText(this.eqCounter);
  },

  display(name, body) {
    // a diagram in a display: a picture, as anywhere else
    const drawn = new RegExp(`\\\\begin\\{(?:${CROP_ENVS.join('|')})\\}`).test(body);
    if (drawn) { this.aligned(body, 'center'); this.pending.noIndent = true; return; }
    const starred = /\*$/.test(name) || name === 'displaymath';
    const multi = /^(align|alignat|flalign|gather|eqnarray|multline)/.test(name);
    // rows, their labels and whether each one is numbered
    let rows = multi ? splitRows(body).filter((r) => r.trim() !== '' || false) : [body];
    if (!rows.length) rows = [''];
    const meta = rows.map((r) => {
      const labels = [...r.matchAll(/\\label\s*\{([^}]*)\}/g)].map((m) => m[1]);
      const tag = /\\tag\*?\s*\{([^}]*)\}/.exec(r);
      const off = /\\(nonumber|notag)\b/.test(r);
      return { tex: r, labels, tag: tag ? (/\\tag\*/.test(r) ? this.plain(tag[1]) : this.tagText(this.plain(tag[1]))) : null, numbered: (!starred && !off) || !!tag };
    });
    // multline and a single equation: one number for the whole display
    const single = !multi || /^multline/.test(name);
    if (single && multi) {
      const any = meta.find((m) => m.numbered);
      const labels = meta.flatMap((m) => m.labels);
      meta.splice(0, meta.length, { tex: body, labels, tag: meta.find((m) => m.tag)?.tag || null, numbered: !!any || meta.some((m) => m.tag), rows: rows.length });
    }
    if (!single && !/^multline/.test(name) && /^(equation|dmath)/.test(name)) void 0;
    this.endPar();
    const wrapRows = (texs) => {
      if (/^gather|^multline/.test(name)) return `\\begin{gathered}${texs.join('\\\\')}\\end{gathered}`;
      if (/^eqnarray/.test(name)) return `\\begin{array}{rcl}${texs.join('\\\\')}\\end{array}`;
      if (/^(align|alignat|flalign)/.test(name)) return `\\begin{aligned}${texs.join('\\\\')}\\end{aligned}`;
      return texs.join('\\\\');
    };
    const numbered = meta.some((m) => m.numbered);
    if (!numbered) {
      const tex = single ? (multi ? wrapRows(rows) : body) : wrapRows(rows);
      this.equationPara(tex);
      return;
    }
    if (single) {
      const m = meta[0];
      const tag = m.tag || this.nextTag(m.labels);
      const tex = multi ? wrapRows(rows) : body;
      this.equationTable([[{ tex, jc: 'center' }]], [tag], [m.labels]);
      return;
    }
    // align & co. with numbers: one table row per line, each line ONE
    // equation (not split at &); the lines start where the PDF starts them, so
    // their = signs stay one under the other
    const lineTex = (t) => splitCells(t).map((c, i, a) => (i % 2 === 1 && i < a.length - 1 ? `${c}\\quad ` : c)).join('');
    const tags = [], xs = [];
    for (const m of meta) {
      tags.push(m.numbered ? m.tag || this.nextTag(m.labels) : '');
      xs.push(m.numbered && !m.tag && this.tagLine ? this.tagLine.x0 : null);
    }
    const known = xs.filter((x) => x != null);
    const lead = known.length ? Math.min(...known) : null;
    const cells = meta.map((m, r) => [{ tex: lineTex(m.tex), jc: lead == null ? 'center' : 'left', x: xs[r] ?? lead }]);
    this.equationTable(cells, tags, meta.map((m) => m.labels));
  },

  /** An unnumbered display: a centred Word equation. */
  equationPara(tex) {
    const x = this.omml(tex, true);
    const p = this.openPar('Equation');
    if (x) p.runs.push({ t: 'raw', xml: `<m:oMathPara><m:oMathParaPr><m:jc m:val="center"/></m:oMathParaPr>${x}</m:oMathPara>` });
    else this.displayFallback(tex, p);
    this.endPar();
    this.pending.noIndent = true;
    this.pending.afterDisplay = true;
  },

  displayFallback(tex, p) {
    const crop = this.takeCrop && this.takeCrop('math');
    if (crop) { p.runs.push(crop); return; }
    this.warn('Una ecuación no se pudo convertir: queda como texto.');
    p.runs.push({ t: 'text', text: this.plain(tex), f: { i: true } });
  },

  /** Numbered displays: a borderless table, the number at the right margin. */
  equationTable(rows, tags, labels) {
    const W = this.container.width || this.geom.textWidth;
    const ncell = Math.max(...rows.map((r) => r.length));
    const side = Math.min(W * 0.12, 60);
    // each column as wide as its longest piece (roughly: what it prints), so a
    // long right-hand side is not squeezed onto two lines next to a short left one
    const ink = (t) => this.plain(String(t || '').replace(/\\(?:frac|dfrac|tfrac)/g, '').replace(/[_^]/g, '')).replace(/\s/g, '').length + 2;
    const weight = Array.from({ length: ncell }, (_, k) => Math.max(1, ...rows.map((r) => (r[k] ? ink(r[k].tex) : 1))));
    const total = weight.reduce((a, b) => a + b, 0);
    const free = W - 2 * side;
    const widths = weight.map((w) => Math.max(free * 0.15, (free * w) / total));
    const scale = free / widths.reduce((a, b) => a + b, 0);
    const mids = widths.map((w) => w * scale);
    const tableRows = rows.map((cells, r) => {
      const out = [{ blocks: [{ t: 'p', style: 'Equation', pPr: {}, runs: [] }] }];
      for (let k = 0; k < ncell; k++) {
        const c = cells[k];
        const p = { t: 'p', style: 'Equation', pPr: { jc: c ? c.jc : 'left' }, runs: [] };
        // a line that starts where the PDF starts it (x from the text's left edge)
        if (c && c.x != null && c.jc === 'left') p.pPr.ind = { left: Math.max(0, c.x - side) };
        if (c && c.tex.trim()) {
          let x = this.omml(c.tex, true);
          // a cell that starts with "=" (after &): an empty base first, as {}= in TeX
          if (x && k > 0 && LEAD_OP.test(c.tex)) x = x.replace('<m:oMath>', '<m:oMath><m:r><m:t>\u200B</m:t></m:r>');
          if (x) p.runs.push({ t: 'raw', xml: `<m:oMathPara><m:oMathParaPr><m:jc m:val="${c.jc === 'center' ? 'center' : c.jc}"/></m:oMathParaPr>${x}</m:oMathPara>` });
          else this.displayFallback(c.tex, p);
        }
        out.push({ blocks: [p] });
      }
      const num = { t: 'p', style: 'Equation', pPr: { jc: 'right' }, runs: [] };
      const tag = tags[r];
      if (tag) {
        const a = this.anchorStart('equation');
        // the brackets stay outside the bookmark: a reference shows just the number
        const m = /^([(\[{⟨<]?)(.*?)([)\]}⟩>]?)$/.exec(tag);
        if (m && m[1] && m[3]) num.runs.push({ t: 'text', text: m[1], f: {} }, a.start, { t: 'text', text: m[2], f: {} }, a.end, { t: 'text', text: m[3], f: {} });
        else num.runs.push(a.start, { t: 'text', text: tag, f: {} }, a.end);
        a.runs = num.runs;
        for (const l of labels[r] || []) { this.anchor = a; this.label(l); }
        this.anchor = null;
      }
      if (this.tagsLeft) return { cells: [{ blocks: [{ ...num, pPr: { jc: 'left' } }] }, ...out.slice(1), out[0]] };
      out.push({ blocks: [num] });
      return { cells: out };
    });
    this.addBlock({ t: 'table', rows: tableRows, cols: [side, ...mids, side], equation: true, padding: 0 });
    this.pending.noIndent = true;
    this.pending.afterDisplay = true;
  },
});

export { esc };

/** What an OMML formula reads as, in one line (for the review): fractions
 *  as frac(a)/(b), scripts as ^( ) and _( ), brackets as Word draws them. */
export function ommlText(xml) {
  const ent = (x) => x.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  let out = '';
  const ds = [];
  for (const m of String(xml).matchAll(/<(\/?)m:(\w+)([^>]*?)(\/?)>|([^<]+)/g)) {
    if (m[5] != null) continue;
    const [, close, tag, attrs] = m;
    const val = (/m:val="([^"]*)"/.exec(attrs) || [])[1];
    if (!close) {
      if (tag === 't') { const end = String(xml).indexOf('</m:t>', m.index); out += ent(String(xml).slice(m.index + m[0].length, end)); }
      else if (tag === 'd') ds.push({ open: '(', close: ')', shown: false });
      else if (tag === 'begChr' && ds.length) ds.at(-1).open = val ?? '';
      else if (tag === 'endChr' && ds.length) ds.at(-1).close = val ?? '';
      else if (tag === 'e' && ds.length && !ds.at(-1).shown) { out += ds.at(-1).open; ds.at(-1).shown = true; }
      else if (tag === 'f') out += ' frac(';
      else if (tag === 'rad') out += ' sqrt(';
      else if (tag === 'sup') out += '^(';
      else if (tag === 'sub') out += '_(';
    } else if (tag === 'd') { const d = ds.pop(); if (d) out += d.close; }
    else if (tag === 'num') out += ')/(';
    else if (tag === 'f' || tag === 'rad' || tag === 'sup' || tag === 'sub') out += ')';
  }
  return out.replace(/\s+/g, ' ').trim();
}
