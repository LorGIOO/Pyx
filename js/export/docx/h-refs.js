/* Cross-references and citations. Numbers are LaTeX's own (.aux); in Word
 * they are REF/PAGEREF fields to bookmarks, so they stay live links. */
import { Converter, handle } from './convert.js';
import { env } from './h-text.js';
import { blocksText } from './h-tables.js';
import { parseBbl } from './aux-file.js';
import { Src } from './reader.js';
import { bibCheck } from './review-check.js';

const AUTONAME = {
  es: { figure: 'Figura', table: 'Cuadro', equation: 'Ecuación', section: 'sección', subsection: 'sección', subsubsection: 'sección', chapter: 'capítulo', item: 'punto', appendix: 'Apéndice', page: 'página', part: 'Parte', theorem: 'Teorema', footnote: 'nota', lstlisting: 'Listado' },
  en: { figure: 'Figure', table: 'Table', equation: 'Equation', section: 'section', subsection: 'subsection', subsubsection: 'subsubsection', chapter: 'chapter', item: 'item', appendix: 'Appendix', page: 'page', part: 'Part', theorem: 'Theorem', footnote: 'footnote', lstlisting: 'Listing' },
};
const CREF = {
  es: { figure: 'figura', table: 'cuadro', equation: 'ecuación', section: 'sección', subsection: 'sección', subsubsection: 'sección', chapter: 'capítulo', item: 'punto', appendix: 'apéndice', page: 'página' },
  en: { figure: 'fig.', table: 'table', equation: 'eq.', section: 'section', subsection: 'section', subsubsection: 'section', chapter: 'chapter', item: 'item', appendix: 'appendix', page: 'page' },
};

handle({
  label(src) { this.label(src.readArg().trim()); },
  ref(src) { src.readStar(); this.ref(src.readArg().trim()); },
  pageref(src) { src.readStar(); this.ref(src.readArg().trim(), 'page'); },
  eqref(src) { const f = this.tagForm || { open: '(', close: ')' }; this.text(f.open); this.ref(src.readArg().trim()); this.text(f.close); },
  autoref(src) { src.readStar(); this.namedRef(src.readArg().trim(), AUTONAME); },
  cref(src) { src.readStar(); for (const [i, k] of src.readArg().split(',').entries()) { if (i) this.text(', '); this.namedRef(k.trim(), CREF, i > 0); } },
  Cref(src) { src.readStar(); for (const [i, k] of src.readArg().split(',').entries()) { if (i) this.text(', '); this.namedRef(k.trim(), CREF, i > 0, true); } },
  vref(src) { this.ref(src.readArg().trim()); },
  nameref(src) { src.readStar(); const k = src.readArg().trim(); const l = this.aux.labels.get(k); this.internalLink(this.nameFor(k), () => this.run(l ? l.title : '??')); },
  cpageref(src) { this.ref(src.readArg().trim(), 'page'); },
  labelcref(src) { this.ref(src.readArg().trim()); },
  // \crefname{table}{tabla}{tablas}: the name \cref prints
  crefname(src) { const t = src.readArg().trim(); const a = src.readArg(); src.readArg(); (this.crefNames ||= new Map()).set('c:' + t, this.plain(a)); if (!this.crefNames.has('C:' + t)) this.crefNames.set('C:' + t, this.plain(a).replace(/^./, (c) => c.toUpperCase())); },
  Crefname(src) { const t = src.readArg().trim(); const a = src.readArg(); src.readArg(); (this.crefNames ||= new Map()).set('C:' + t, this.plain(a)); },

  // citations
  cite(src, name) { this.cite(src, name); },
  ...Object.fromEntries(['citep', 'citet', 'citealp', 'citealt', 'citeauthor', 'citeyear', 'citeyearpar', 'Citep', 'Citet', 'parencite', 'textcite', 'autocite', 'footcite', 'smartcite', 'Cite', 'Parencite', 'Textcite', 'Autocite', 'supercite', 'citenum', 'fullcite', 'nocite'].map((n) => [n, function (src, name) { this.cite(src, name); }])),
  bibitem(src) { const o = src.readOpt(); const k = src.readArg().trim(); this.bibItem(k, o); },
  newblock() { this.text(' '); },
  bibliography(src) { src.readArg(); this.bibliographyFile(); },
  printbibliography(src) { src.readOpt(); this.biblatexList(); },
  bibliographystyle(src) { src.readArg(); },
});

env({
  thebibliography(src) {
    const widest = src.readArg();
    const body = src.readEnv('thebibliography');
    this.bibList(body, widest);
  },
});

Object.assign(Converter.prototype, {
  /** The defined label closest to an undefined one: same prefix ("fig:"), most
   *  words in common, else the only one of that kind. */
  nearestLabel(key) {
    const pre = /^([^:]+):/.exec(key);
    const words = (k) => new Set(k.toLowerCase().split(/[^\p{L}\d]+/u).filter((w) => w.length > 1));
    const want = words(key.replace(/^[^:]+:/, ''));
    let best = null, score = 0;
    const same = [];
    for (const k of this.aux.labels.keys()) {
      if (pre ? !k.startsWith(`${pre[1]}:`) : /:/.test(k)) continue;
      same.push(k);
      const w = words(k.replace(/^[^:]+:/, ''));
      let n = 0;
      for (const x of want) if (w.has(x)) n++;
      if (n > score) { score = n; best = k; }
    }
    return best || (same.length === 1 ? same[0] : null);
  },

  /** \ref (kind 'num') / \pageref ('page'): a field with LaTeX's value cached. */
  ref(key, kind = 'num') {
    let l = this.aux.labels.get(key);
    if (!l) {
      // never "??" in Word: the label most like it (same kind: fig:, tab:,
      // eq:…); an unknown one is written as its own name, so nothing is lost
      const near = this.nearestLabel(key);
      if (near) {
        this.warn(`Referencia sin definir: ${key} — se ha enlazado a «${near}», la etiqueta más parecida.`);
        key = near;
        l = this.aux.labels.get(key);
      } else this.warn(`Referencia sin definir: ${key}`);
    }
    const val = l ? (kind === 'page' ? l.page : l.num) : key;
    const bm = this.nameFor(key);
    const runs = [{ t: 'text', text: val, f: this.runFmt() }];
    if (kind === 'sub') runs[0].text = val.replace(/^.*?\(?([a-z])\)?$/, '$1');
    // a subfigure's «2b»: its bookmark holds only the «b»
    const part = kind !== 'page' && kind !== 'sub' && (this.aux.labels.get(`sub@${key}`)?.num || '').replace(/[()]/g, '');
    if (part && val.length > part.length && val.endsWith(part)) { this.put({ t: 'link', anchor: bm, runs: [{ ...runs[0], text: val.slice(0, -part.length) }] }); runs[0].text = part; }
    this.put({ t: 'field', instr: `${kind === 'page' ? 'PAGEREF' : 'REF'} ${bm} \\h`, runs, f: this.linkFmt('link') });
  },
  namedRef(key, table, lower = false, cap = false) {
    const l = this.aux.labels.get(key);
    const type = l ? l.type : '';
    let lang = /^(spanish|es)/.test(this.lang) ? 'es' : 'en';
    // cleveref only speaks the language given to it or to the class, not babel's
    if (table === CREF && this.doc) lang = /spanish/.test(`${this.doc.pkgs.get('cleveref') || ''},${this.doc.opts || ''}`) ? 'es' : 'en';
    const own = table === CREF && this.crefNames && this.crefNames.get((cap ? 'C:' : 'c:') + type.replace(/^sub+section$/, 'section'));
    let name = own ?? ((table[lang] && table[lang][type]) || '');
    if (type.startsWith('chapter') && this.inAppendixLabel?.(key)) name = table[lang].appendix;
    if (name && cap) name = name[0].toUpperCase() + name.slice(1);
    void lower;
    if (name) this.text(`${name}\u00a0`);
    if (type === 'equation' && table === CREF) { const f = this.tagForm || { open: '(', close: ')' }; this.text(f.open); this.ref(key); this.text(f.close); return; }
    this.ref(key);
  },

  /** The bibliography's style: numbers [1], author–year, or labels [Knu84]. */
  citeMode() {
    if (this._citeMode) return this._citeMode;
    const p = this.doc.pkgs;
    let mode = 'numeric';
    if (p.has('biblatex')) {
      const o = p.get('biblatex') || '';
      const style = (/(?:^|,)\s*(?:cite)?style\s*=\s*([\w-]+)/.exec(o) || [])[1] || 'numeric';
      mode = /author|apa|chicago|mla|harvard|year|verbose/.test(style) ? 'authoryear' : /alphabetic/.test(style) ? 'alpha' : 'numeric';
    } else if (p.has('natbib')) {
      const o = p.get('natbib') || '';
      const anyYear = [...this.aux.cites.values()].some((c) => c.year && c.short);
      mode = /numbers|super/.test(o) || !anyYear ? 'numeric' : 'authoryear';
      this.citeSquare = /square/.test(o) || (mode === 'numeric' && !/round/.test(o));
    } else if (p.has('apacite') || p.has('harvard')) mode = 'authoryear';
    this.citeCompress = /compress/.test(p.get('natbib') || '') || p.has('cite') || /comp/.test(p.get('biblatex') || '');
    this._citeMode = mode;
    return mode;
  },

  citeInfo(key) {
    const c = this.aux.cites.get(key);
    if (c) return c;
    const b = this.biblatex && this.biblatex.get(key);
    if (b) return b;
    return null;
  },

  cite(src, name) {
    const o1 = src.readOpt();
    const o2 = src.readOpt();
    const keys = src.readArg().split(',').map((k) => k.trim()).filter(Boolean);
    if (name === 'nocite') return;
    const mode = this.citeMode();
    const pre = o2 !== null ? o1 : null;
    const post = o2 !== null ? o2 : o1;
    const textual = /^(citet|Citet|textcite|Textcite|citeauthor|citealt)$/.test(name);
    const authorOnly = /citeauthor/.test(name);
    const yearOnly = /citeyear/.test(name);
    const paren = /^(citep|Citep|parencite|Parencite|autocite|Autocite|citeyearpar)$/.test(name);
    if (name === 'footcite') { this.footnote(`\\cite{${keys.join(',')}}`); return; }
    const link = (key, text) => this.internalLink(`_Bib_${key}`.replace(/[^\w]/g, '_').slice(0, 40), () => this.text(text));
    if (mode === 'numeric' || mode === 'alpha' || name === 'citenum') {
      const nums = keys.map((k) => ({ k, n: (this.citeInfo(k) || {}).num || '?' }));
      if (textual) {
        nums.forEach((x, i) => {
          if (i) this.text(', ');
          const info = this.citeInfo(x.k) || {};
          if (info.short) this.text(`${info.short} `);
          this.text('['); link(x.k, x.n); this.text(']');
        });
        return;
      }
      const sup = /supercite/.test(name) || /super/.test(this.doc.pkgs.get('natbib') || '');
      const open = sup ? '' : '[', close = sup ? '' : ']';
      if (sup) this.top.va = 'superscript';
      this.text(open);
      if (pre) this.text(`${this.plain(pre)} `);
      let list = nums;
      if (this.citeCompress && nums.every((x) => /^\d+$/.test(x.n))) list = [...nums].sort((a, b) => a.n - b.n);
      for (let i = 0; i < list.length; i++) {
        if (i) this.text(', ');
        // a run of consecutive numbers: 1–3
        let j = i;
        if (this.citeCompress) while (j + 1 < list.length && +list[j + 1].n === +list[j].n + 1) j++;
        if (j - i >= 2) { link(list[i].k, list[i].n); this.text('–'); link(list[j].k, list[j].n); i = j; } else link(list[i].k, list[i].n);
      }
      if (post) this.text(`, ${this.plain(post)}`);
      this.text(close);
      if (sup) this.top.va = undefined;
      return;
    }
    // author–year
    const items = keys.map((k) => ({ k, c: this.citeInfo(k) || { short: k, year: '' } }));
    const sep = /^(spanish|es)/.test(this.lang) ? ', ' : ', ';
    if (authorOnly) { items.forEach((x, i) => { if (i) this.text('; '); link(x.k, x.c.short || x.k); }); return; }
    if (yearOnly) { if (name === 'citeyearpar') this.text('('); items.forEach((x, i) => { if (i) this.text('; '); link(x.k, x.c.year || ''); }); if (name === 'citeyearpar') this.text(')'); return; }
    if (textual) {
      items.forEach((x, i) => {
        if (i) this.text('; ');
        link(x.k, x.c.short || x.k);
        this.text(` (${i === 0 && pre ? `${this.plain(pre)} ` : ''}`);
        link(x.k, x.c.year || '');
        if (post && i === items.length - 1) this.text(`, ${this.plain(post)}`);
        this.text(')');
      });
      return;
    }
    const [o, c] = this.citeSquare && !paren ? ['[', ']'] : ['(', ')'];
    if (paren || name === 'cite' || name === 'autocite') this.text(o);
    if (pre) this.text(`${this.plain(pre)} `);
    items.forEach((x, i) => {
      if (i) this.text('; ');
      link(x.k, `${x.c.short || x.k}${sep}${x.c.year || ''}`);
    });
    if (post) this.text(`, ${this.plain(post)}`);
    if (paren || name === 'cite' || name === 'autocite') this.text(c);
  },

  /** \bibliography{…}: LaTeX reads the .bbl at this point. */
  bibliographyFile() {
    const bbl = this.bblText;
    if (!bbl) { this.warn('No hay .bbl: compila la bibliografía (BibTeX) antes de exportar.'); return; }
    this.exec(new Src(bbl, this.file));
  },

  bibList(body, widest) {
    this.endPar();
    const pdf = this.pdf;
    const kind = this.hasChapters ? 'chapter' : 'section';
    // its heading, as the PDF prints it
    const items = parseBbl(body);
    let title = this.hasChapters ? this.names.bib : this.names.ref;
    if (pdf && items.length) {
      const first = this.plain(items[0].body).slice(0, 40);
      const h = pdf.find(first, { move: false });
      if (h) {
        for (let k = h.line.i - 1; k >= Math.max(0, h.line.i - 3); k--) {
          const l = pdf.lines[k];
          if (l.text.length < 40 && l.size > pdf.body.size * 1.05) { title = l.text; break; }
        }
      }
    }
    if (title) this.run(`\\${kind}*{${title.replace(/[{}\\]/g, '')}}`);
    this.bibWidest = widest;
    const c = { blocks: this.container.blocks, kind: 'bib', parStyle: 'Bibliography', width: this.geom.textWidth };
    this.cont.push(c);
    // each entry, as reviewed (the optional AI review) when it was
    const entries = body.replace(/^[\s\S]*?(?=\\bibitem)/, '').split(/(?=\\bibitem\b)/);
    try {
      for (const it of entries) { this.endPar(); this.bibEntry(it, () => this.run(it), (t) => this.run(t)); }
      this.endPar();
    } finally { this.cont.pop(); }
  },

  bibItem(key, opt) {
    this.endPar();
    const mode = this.citeMode();
    const info = this.citeInfo(key) || {};
    const p = this.openPar('Bibliography');
    const id = this.bmId++;
    p.runs.push({ t: 'bm', id, name: `_Bib_${key}`.replace(/[^\w]/g, '_').slice(0, 40) }, { t: 'bm', id, end: true });
    if (mode === 'numeric' || mode === 'alpha') {
      const lab = opt !== null && opt !== undefined && mode === 'alpha' ? this.plain(opt) : info.num || (opt ? this.plain(opt) : '');
      const hang = this.bibHang || this.bodySize * 2.2;
      p.pPr.ind = { left: hang, hanging: hang };
      p.pPr.tabs = [{ val: 'left', pos: hang }];
      p.runs.push({ t: 'text', text: `[${lab}]`, f: {} }, { t: 'tab' });
    } else {
      p.pPr.ind = { left: this.bodySize * 1.5, hanging: this.bodySize * 1.5 };
    }
    if (this.pdf) {
      // the PDF's indent for the entries
      void 0;
    }
  },

  /** biblatex: the entries of the .bbl (its data format) written out plainly. */
  biblatexList() {
    this.endPar();
    const entries = this.biblatexEntries || [];
    if (!entries.length) { this.warn('No hay .bbl de biblatex: compila la bibliografía (Biber) antes de exportar.'); return; }
    const kind = this.hasChapters ? 'chapter' : 'section';
    this.run(`\\${kind}*{${this.hasChapters ? this.names.bib : this.names.ref}}`);
    const mode = this.citeMode();
    for (const e of entries) {
      const p = this.openPar('Bibliography');
      const id = this.bmId++;
      p.runs.push({ t: 'bm', id, name: `_Bib_${e.key}`.replace(/[^\w]/g, '_').slice(0, 40) }, { t: 'bm', id, end: true });
      if (mode !== 'authoryear') {
        const hang = this.bodySize * 2.5;
        p.pPr.ind = { left: hang, hanging: hang };
        p.pPr.tabs = [{ val: 'left', pos: hang }];
        p.runs.push({ t: 'text', text: `[${e.num}]`, f: {} }, { t: 'tab' });
      } else p.pPr.ind = { left: this.bodySize * 1.5, hanging: this.bodySize * 1.5 };
      this.bibEntry(e.tex, () => this.run(e.tex), (t) => this.run(t));
      this.endPar();
    }
  },

  /** One bibliography entry: its reviewed LaTeX if there is one, and what it
   *  reads as noted for the review. */
  bibEntry(tex, plainRun, runFixed) {
    const fixed = this.fixes && this.fixes.get(`b\u0000${tex}`);
    const n0 = this.container.blocks.length;
    const p0 = this.par;
    const r0 = p0 ? p0.runs.length : 0;
    if (fixed) runFixed(fixed); else plainRun();
    if (this.review && this.finalPass) {
      const now = this.container.blocks.slice(n0);
      const runs = p0 ? p0.runs.slice(r0) : [];
      const shown = blocksText([...now, { runs }, ...(this.par && this.par !== p0 ? [this.par] : [])]);
      const chk = bibCheck(this.pdf, shown);
      this.review.bib.push({ tex, shown, pdf: chk.pdf, miss: chk.miss });
    }
  },
});

/** biblatex .bbl → entries { key, num, short, year, tex } in printed order. */
export function parseBiblatexBbl(text) {
  const out = [];
  const re = /\\entry\{([^}]*)\}\{([^}]*)\}\{[^}]*\}(?:\{[^}]*\})?([\s\S]*?)\\endentry/g;
  let m, n = 0;
  while ((m = re.exec(text))) {
    const [, key, type, body] = m;
    const field = (f) => { const r = new RegExp(`\\\\field\\{${f}\\}\\{((?:[^{}]|\\{[^{}]*\\})*)\\}`).exec(body); return r ? r[1] : ''; };
    const names = (role) => {
      const r = new RegExp(`\\\\name\\{${role}\\}\\{\\d+\\}\\{[^}]*\\}\\{([\\s\\S]*?)\\n\\s{6}\\}`).exec(body);
      if (!r) return [];
      return [...r[1].matchAll(/family=\{([^}]*)\}[\s\S]*?(?:given=\{([^}]*)\}|$)/g)].map((x) => ({ family: x[1], given: x[2] || '' }));
    };
    const authors = names('author').length ? names('author') : names('editor');
    const year = field('year') || field('labelyear') || (field('date') || '').slice(0, 4);
    const title = field('title');
    const journal = field('journaltitle') || field('booktitle') || field('publisher');
    const short = authors.length > 2 ? `${authors[0].family} et al.` : authors.map((a) => a.family).join(authors.length === 2 ? ' y ' : '');
    const list = authors.map((a) => `${a.family}${a.given ? `, ${a.given}` : ''}`).join('; ');
    const vol = field('volume'), num = field('number'), pages = (/\\field\{pages\}\{([^}]*)\}/.exec(body) || [])[1];
    const pubs = (/\\list\{publisher\}\{\d+\}\{%?\s*\{([^}]*)\}/.exec(body) || [])[1];
    const tex = `${list}${list ? '. ' : ''}${year ? `(${year}). ` : ''}${type === 'article' || type === 'inproceedings' || type === 'incollection' ? `«${title}». \\emph{${journal}}` : `\\emph{${title}}`}${vol ? `, ${vol}` : ''}${num ? `(${num})` : ''}${pages ? `, ${pages.replace(/\\bibrangedash\s*/g, '–')}` : ''}${pubs ? `. ${pubs}` : ''}.`;
    n++;
    out.push({ key, num: field('labelnumber') || String(n), short: short || key, year, tex, alpha: field('labelalpha') });
  }
  return out;
}

export { AUTONAME, CREF };
