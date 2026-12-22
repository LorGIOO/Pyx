/* tabularray (tblr, longtblr, talltblr, booktabs): its key-value tables,
 * rewritten as the classic tabular the table converter reads. */
import { Converter } from './convert.js';
import { env } from './h-text.js';
import { splitRows, splitCells, Src, dropComments } from './reader.js';
import { splitTop, unbrace } from './tex-util.js';

/** "a={x,y}, hlines, row{1}={…}" → [{ key, sel:[…], val }] */
function options(text) {
  return splitTop(dropComments(text), ',').map((part) => {
    const m = /^\s*([a-z]+)\s*((?:\{[^}]*\})*)\s*(?:=\s*([\s\S]*))?$/.exec(part);
    return m && { key: m[1], sel: [...m[2].matchAll(/\{([^}]*)\}/g)].map((x) => x[1]), val: m[3] === undefined ? null : unbrace(m[3]).trim() };
  }).filter(Boolean);
}

/** Does index `i` (1-based, of `n`) belong to a selector: "1", "2-4", "odd", "even", "Z", "-"… */
function selected(sel, i, n) {
  const num = (s) => { const t = s.trim(); const m = /^([U-Z])$/.exec(t); return m ? n - ('Z'.charCodeAt(0) - t.charCodeAt(0)) : +t; };
  return sel == null || splitTop(sel, ',').some((s) => {
    const t = s.trim();
    if (t === '-' || t === '') return true;
    if (/^odd|^even/.test(t)) return i % 2 === (t.startsWith('odd') ? 1 : 0) && i >= +(/\d+/.exec(t)?.[0] ?? 1);
    const [a, b] = t.split('-');
    return b === undefined ? num(a) === i : i >= num(a) && i <= num(b);
  });
}

Object.assign(Converter.prototype, {
  /** A style ("bg=blue8,font=\bfseries,c") → { bg, fg, font, h, v }. */
  tblrStyle(text) {
    const st = {};
    for (const part of splitTop(text || '', ',')) {
      const m = /^\s*([a-z]+)\s*=\s*([\s\S]*?)\s*$/.exec(part);
      const k = m ? m[1] : '', v = m ? unbrace(m[2]) : part.trim();
      if (k === 'bg' || k === 'fg') st[k] = v;
      else if (k === 'font' || k === 'cmd') st.font = (st.font || '') + v;
      else if (k === 'preto') st.font = (st.font || '') + v;
      else if (k === 'halign') st.h = v;
      else if (k === 'valign') st.v = v;
      else if (k === 'mode') st.math = /math/.test(v);
      else if (!k && /^[lcrj]$/.test(v)) st.h = v;
      else if (!k && /^[mtbhf]$/.test(v)) st.v = v;
      else if (!k && v && this.colorOf(v)) st.bg = v;
    }
    return st;
  },

  tblr(inner, outer, body, name) {
    const opts = options(/=|hlines|vlines/.test(inner) ? inner : `colspec={${inner}}`);
    const last = (k) => opts.filter((o) => o.key === k && !o.sel.length).pop()?.val;
    const len = (k, dflt) => { const v = last(k); return v ? this.len(v) ?? dflt : dflt; };
    const booktabs = name === 'booktabs';
    // rows, with \SetRow and \SetCell read out
    const gaps = [];
    const raws = splitRows(dropComments(this.macros.expandStructure(body)), gaps);
    const rows = [];
    raws.forEach((raw, i) => {
      let t = raw.trim(), rules = '', style = '';
      for (let m; (m = /^\\(hline|toprule|midrule|bottomrule|cline|cmidrule|addlinespace|SetHline|SetHlines|SetVline|SetVlines|SetRow|SetRows|SetColumn|SetColumns)(?![A-Za-z])/.exec(t));) {
        const src = new Src(t.slice(m[0].length));
        let args = '';
        for (let o; (o = src.readOpt()) !== null;) args += `[${o}]`;
        if (m[1] === 'cmidrule') src.readOpt('(', ')');
        const group = [];
        while (src.nextIsGroup() && group.length < (/^Set[HV]/.test(m[1]) ? 2 : 1)) group.push(src.readArg());
        if (m[1] === 'SetRow') style += `,${group[0] || ''}`;
        else if (!/^Set/.test(m[1])) rules += `\\${m[1]}${/^c/.test(m[1]) ? '' : args}${group.map((g) => `{${g}}`).join('')} `;
        else if (/^SetHlines?$/.test(m[1])) rules += '\\hline ';
        t = src.s.slice(src.i).trim();
      }
      if (!t && i === raws.length - 1) { if (rows.length) rows.after = rules; return; }
      rows.push({ rules, style, gap: gaps[i], cells: splitCells(t).map((c) => c.trim()) });
    });
    const nrow = rows.length;
    // the columns: colspec, or as many as the widest row
    let spec = last('colspec') ?? 'l'.repeat(Math.max(1, ...rows.map((r) => r.cells.length)));
    // Q[c,2cm,m] and X[2,c] in the classic letters
    spec = spec.replace(/([QX])\s*(\[[^\]]*\])?/g, (all, letter, o) => {
      const parts = o ? o.slice(1, -1).split(',').map((x) => x.trim()) : [];
      const h = parts.map((x) => x.replace(/^halign\s*=\s*/, '')).find((x) => /^[lcrj]$/.test(x)) || 'j';
      const wd = parts.map((x) => x.replace(/^wd\s*=\s*/, '')).find((x) => this.len(x) > 5);
      const align = { c: '\\centering', r: '\\raggedleft', l: '\\raggedright', j: '' }[h];
      if (letter === 'X') return `>{\\pyxflex{${parts.find((x) => /^-?[\d.]+$/.test(x)) || 1}}${align}}X`;
      return wd ? `>{${align}}${parts.includes('m') ? 'm' : 'p'}{${wd}}` : h === 'j' ? 'l' : h;
    });
    if (opts.some((o) => o.key === 'vlines')) spec = `|${spec.replace(/\|/g, '').replace(/((?:>\{(?:[^{}]|\{[^{}]*\})*\})?(?:[lcrX]|[pmb]\{[^}]*\}))/g, '$1|')}`;
    const ncol = Math.max(1, ...rows.map((r) => r.cells.length));

    const spans = [];
    const lines = rows.map((r, ri) => {
      const row = ri + 1;
      const rowStyle = opts.filter((o) => (o.key === 'row' && selected(o.sel[0], row, nrow)) || o.key === 'rows' || o.key === 'cells').map((o) => o.val).join(',') + r.style;
      const cells = [];
      for (let ci = 0; ci < r.cells.length; ci++) {
        const col = ci + 1;
        let text = r.cells[ci], cellStyle = '', span = '';
        const set = /^\\SetCell(?![A-Za-z])/.exec(text);
        if (set) {
          const src = new Src(text.slice(set[0].length));
          span = src.readOpt() || '';
          cellStyle = src.readArg();
          text = src.s.slice(src.i).trim();
        }
        for (const o of opts) {
          if (o.key !== 'cell' || !selected(o.sel[0], row, nrow) || !selected(o.sel[1], col, ncol)) continue;
          // cell{r}{c} = {r=2,c=3}{style} or = {style}
          const two = /^\{([^{}]*)\}\s*\{([\s\S]*)\}$/.exec(o.val || '');
          if (two) { span ||= two[1]; cellStyle += `,${two[2]}`; } else if (/^\s*[rc]\s*=\s*\d/.test(o.val)) span ||= o.val; else cellStyle += `,${o.val}`;
        }
        const colStyle = opts.filter((o) => (o.key === 'column' && selected(o.sel[0], col, ncol)) || o.key === 'columns').map((o) => o.val).join(',');
        const st = { ...this.tblrStyle(colStyle), ...this.tblrStyle(rowStyle), ...this.tblrStyle(cellStyle) };
        const cs = +(/c\s*=\s*(\d+)/.exec(span)?.[1] || 1), rs = +(/r\s*=\s*(\d+)/.exec(span)?.[1] || 1);
        if (st.math && text) text = `$${text}$`;
        if (st.fg) text = `\\textcolor{${st.fg}}{${text}}`;
        if (st.font) text = `{${st.font} ${text}}`;
        if (rs > 1) { text = `\\multirow{${rs}}{*}{${text}}`; spans.push({ row, col, rs, cs }); }
        // the columns a cell above spans over are one cell here too
        const over = spans.find((s) => row > s.row && row < s.row + s.rs && s.col === col);
        const wide = over ? over.cs : cs;
        if (st.bg) text = `\\cellcolor{${st.bg}}${text}`;
        if (wide > 1 || st.h) text = `\\pyxcell{${wide}}{${{ l: 'l', r: 'r', c: 'c', j: 'l' }[st.h] || ''}}{${text}}`;
        cells.push(text);
        ci += wide - 1;
      }
      let rules = r.rules;
      for (const o of opts) if (o.key === 'hlines' || (o.key === 'hline' && selected(o.sel[0], row, nrow + 1))) { rules += /dash/.test(o.val || '') ? '\\hdashline ' : `\\pyxhline{${/([\d.]+\s*(?:pt|mm|cm|em))/.exec(o.val || '')?.[1] || '0.4pt'}} `; }
      return `${rules}${cells.join(' & ')}\\\\${r.gap ? `[${r.gap}]` : ''}`;
    });
    let end = rows.after || '';
    for (const o of opts) if (o.key === 'hlines' || (o.key === 'hline' && selected(o.sel[0], nrow + 1, nrow + 1))) end += `\\pyxhline{${/([\d.]+\s*(?:pt|mm|cm|em))/.exec(o.val || '')?.[1] || '0.4pt'}} `;
    const cap = /longtblr|talltblr/.test(name) && options(outer || '').find((o) => o.key === 'caption')?.val;
    const lab = options(outer || '').find((o) => o.key === 'label')?.val;
    const head = +(last('rowhead') || 0);
    this.grouped(() => {
      this.top.rowSep = len('rowsep', booktabs ? 0 : 2);
      const cs = last('colsep');
      if (cs) this.top.colSep = this.len(cs);
      const text = `${cap ? `\\caption{${cap}}${lab ? `\\label{${lab}}` : ''}\\\\` : ''}${lines.slice(0, head).join('\n')}${head ? '\\endhead ' : ''}${lines.slice(head).join('\n')}\n${end}`;
      const width = last('width');
      this.table(spec, text, /X/.test(spec) ? (width ? this.len(width) : this.container.width || this.geom.textWidth) : null, name);
    });
  },
});

env(Object.fromEntries(['tblr', 'longtblr', 'talltblr', 'booktabs', 'longtabs', 'talltabs'].map((n) => [n, function (src, name) {
  const outer = src.readOpt();
  const inner = src.readArg();
  this.tblr(inner, outer, src.readEnv(name), name);
}])));
