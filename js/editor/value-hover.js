// What a \celda or a \py{} will print, shown while the mouse rests on it —
// the same values the grey note beside it gives, but whole: a range as a
// table, a formula rendered, an empty cell or an error said in orange. (In a
// formula the math preview of latex-extras.js shows them in place.)

import { hoverTooltip } from '@codemirror/view';
import katex from 'katex';
import { findPyExprs } from '../compile/latex-bridge.js';
import { formatCell, XlNum, isCellError, errorName, cellTest } from '../compile/sheets.js';
import { ghostValue } from './py-ghost.js';
import { cellPreviewAt } from './cell-ghost.js';
import { mathAt } from './latex-extras.js';
import { gv } from '../solid/stores/settingsStore.js';
import { t } from '../core/i18n.js';

/** LaTeX of a value made readable as plain text. */
export function readable(tex) {
  return String(tex)
    .replace(/\\ensuremath\{([\s\S]*)\}/g, '$1')
    .replace(/\\ifmmode\s*([\s\S]*?)\\else[\s\S]*?\\fi/g, '$1')
    .replace(/\\times/g, '×').replace(/\\,/g, ' ').replace(/\{,\}/g, ',')
    .replace(/\\%/g, '%').replace(/\\([&$#_{}])/g, '$1')
    .replace(/\\textbackslash\{\}/g, '\\')
    .replace(/\^\{([^{}]*)\}/g, '^$1')
    .replace(/\\[a-zA-Z]+\{([^{}]*)\}/g, '$1')
    .replace(/(^|[^\\])[{}]/g, '$1')
    .trim();
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function cellDom(p) {
  const dom = el('div', 'cm-value-hover');
  const head = el('div', 'cm-value-head', `${p.kind === 'celdaif' ? '\\celdaif' : '\\celda'}{${p.ref}}`
    + (p.link && p.link.path ? ` · ${p.link.path.split(/[\\/]/).pop()}${p.o.sheet || p.link.sheet ? ` › ${p.o.sheet || p.link.sheet}` : ''}` : ''));
  dom.appendChild(head);
  if (p.error) { dom.appendChild(el('div', 'cm-value-bad', p.error)); return dom; }
  const v = p.v;
  if (!v) { dom.appendChild(el('div', 'cm-value-note', t('Leyendo el libro…', 'Reading the workbook…'))); return dom; }
  if (!v.ok) { dom.appendChild(el('div', 'cm-value-bad', v.error || t('sin valor', 'no value'))); return dom; }
  if (v.moved) dom.appendChild(el('div', 'cm-value-note', t(`La celda está ahora en ${v.moved} (filas o columnas movidas en Excel): se corrige al compilar.`, `The cell is now at ${v.moved} (rows or columns moved in Excel): fixed on compile.`)));
  const grid = v.grid || [];
  if (p.kind === 'celdaif') {
    const x = grid[0] && grid[0][0];
    dom.appendChild(el('div', 'cm-value-one', `${x ?? '∅'}  ${p.test}  →  ${cellTest(x, p.test) ? t('sí', 'yes') : t('no', 'no')}`));
    return dom;
  }
  const show = (x, i, j) => {
    if (x == null || x === '') return { text: t('vacía', 'empty'), bad: true };
    if (isCellError(x)) return { text: errorName(x, p.o.es), bad: true };
    const code = v.formats && v.formats[i] && v.formats[i][j];
    return { text: readable(formatCell(code && typeof x === 'number' ? new XlNum(x, code) : x, p.o)), bad: false };
  };
  let g = grid;
  if (p.o.transpose && g.length) g = g[0].map((_, j) => g.map((row) => row[j]));
  if (g.length === 1 && g[0].length === 1) {
    const s = show(g[0][0], 0, 0);
    dom.appendChild(el('div', s.bad ? 'cm-value-one cm-value-bad' : 'cm-value-one', s.text));
  } else {
    const table = el('table', 'cm-value-table');
    g.slice(0, 40).forEach((row, i) => {
      const tr = el('tr');
      row.slice(0, 20).forEach((x, j) => {
        const s = show(x, i, j);
        tr.appendChild(el('td', s.bad ? 'cm-value-bad' : '', s.text));
      });
      table.appendChild(tr);
    });
    dom.appendChild(table);
    if (g.length > 40 || (g[0] && g[0].length > 20)) dom.appendChild(el('div', 'cm-value-note', t('(se muestra una parte)', '(part of it shown)')));
  }
  if ((g || []).some((row) => row.some((x) => x == null || x === '' || isCellError(x)))) {
    dom.appendChild(el('div', 'cm-value-note', t('Lo vacío o con error no se escribe en el PDF.', 'What is empty or an error is not written in the PDF.')));
  }
  return dom;
}

function pyDom(expr, value) {
  const dom = el('div', 'cm-value-hover');
  dom.appendChild(el('div', 'cm-value-head', `\\py{${expr.length > 60 ? expr.slice(0, 58) + '…' : expr}}`));
  if (value == null) { dom.appendChild(el('div', 'cm-value-note', t('Sin valor todavía: ejecuta las celdas o compila.', 'No value yet: run the cells or compile.'))); return dom; }
  const v = String(value);
  if (/\\begin\{(tabular|table|figure)/.test(v)) {
    // a whole table or figure: its LaTeX, as it goes into the document
    const pre = el('pre', 'cm-value-pre', v.length > 1500 ? v.slice(0, 1500) + '…' : v);
    dom.appendChild(pre);
    return dom;
  }
  const body = el('div', 'cm-value-one');
  if (/[\\^_]|\{,\}/.test(v)) {
    try {
      body.innerHTML = katex.renderToString(v.replace(/^\\ensuremath\{([\s\S]*)\}$/, '$1').replace(/\\ifmmode\s*([\s\S]*?)\\else[\s\S]*?\\fi/g, '$1'), { throwOnError: false, strict: false, trust: false, output: 'html' });
    } catch (_) { body.textContent = readable(v); }
  } else body.textContent = v;
  dom.appendChild(body);
  return dom;
}

export const valueHover = hoverTooltip((view, pos) => {
  if (gv('valueHover') === false) return null;
  const text = view.state.doc.toString();
  // inside a formula the math preview shows the values in place
  if (gv('mathHover') !== false && mathAt(text, pos)) return null;
  const c = cellPreviewAt(view, pos);
  if (c) return { pos: c.from, end: c.to, above: true, create: () => ({ dom: cellDom(c) }) };
  const line = view.state.doc.lineAt(pos);
  for (const e of findPyExprs(line.text)) {
    if (line.from + e.start <= pos && pos <= line.from + e.end) {
      const value = ghostValue(e.expr);
      return { pos: line.from + e.start, end: line.from + e.end, above: true, create: () => ({ dom: pyDom(e.expr, value) }) };
    }
  }
  return null;
}, { hoverTime: 350 });
