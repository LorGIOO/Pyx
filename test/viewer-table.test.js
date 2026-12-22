// Editing a table from the PDF: the operations on its source, and which cell
// of the source is the one TeX recorded at the point that was clicked.
// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { ChangeSet, Text } from '@codemirror/state';
import { TABLE_OPS, cellText, cleanCell, findTables, tableColumns, tableRows } from '../js/editor/latex-table.js';
import { locateCell } from '../js/editor/viewer-table.js';

const op = (text, name, row, col, ...args) => {
  const r = TABLE_OPS[name](text, findTables(text)[0], { row, col }, ...args);
  return r && ChangeSet.of(r.changes, text.length).apply(textOf(text)).toString();
};
const textOf = (s) => Text.of(s.split('\n'));
const table = (spec, body) => `\\begin{tabular}{${spec}}\n${body}\n\\end{tabular}`;

const MERGED = table('|l|c|r|', String.raw`\hline
A & B & C \\ \cline{2-3}
\multicolumn{2}{|c|}{ancha} & x \\
\multirow{2}{*}{m} & 1 & 2 \\
 & 3 & 4 \\
\hline`);

describe('rows', () => {
  it('in a grid the new row brings its line; below the header goes under its rule', () => {
    const grid = table('|l|l|', '\\hline\na & b \\\\\n\\hline\nc & d \\\\\n\\hline');
    expect(op(grid, 'rowBelow', 1, 0)).toBe(table('|l|l|', '\\hline\na & b \\\\\n\\hline\nc & d \\\\\n\\hline\n&  \\\\\n\\hline'));
    expect(op(op(grid, 'rowBelow', 1, 0), 'delRow', 2, 0)).toBe(grid);
    const book = table('ll', '\\toprule\na & b \\\\\n\\midrule\nc & d \\\\\n\\bottomrule');
    expect(op(book, 'rowBelow', 0, 0)).toBe(table('ll', '\\toprule\na & b \\\\\n\\midrule\n&  \\\\\nc & d \\\\\n\\bottomrule'));
  });
  it('a last row without \\\\ gets one, before its comment', () => {
    expect(op(table('ll', 'a & b % nota'), 'rowBelow', 0, 0)).toBe(table('ll', 'a & b \\\\\n&  \\\\ % nota'));
  });
  it('a \\multirow grows, shrinks and moves to the next row', () => {
    expect(op(MERGED, 'rowBelow', 2, 1)).toContain('\\multirow{3}{*}{m} & 1 & 2 \\\\\n&  &  \\\\');
    expect(op(MERGED, 'delRow', 3, 1)).toContain('\\multirow{1}{*}{m} & 1 & 2 \\\\\n\\hline');
    expect(op(MERGED, 'delRow', 2, 1)).toContain('\\multirow{1}{*}{m} & 3 & 4 \\\\');
  });
  it('the only row stays', () => { expect(op(table('l', 'a'), 'delRow', 0, 0)).toBe(null); });
});

describe('columns', () => {
  it('through merged cells and partial rules', () => {
    const wide = op(MERGED, 'colRight', 0, 0);
    expect(wide).toContain('{|l|c|c|r|}');
    expect(wide).toContain('\\cline{3-4}');
    expect(wide).toContain('\\multicolumn{3}{|c|}{ancha} & x');
    const thin = op(MERGED, 'delCol', 0, 1);
    expect(thin).toContain('{|l|r|}');
    expect(thin).toContain('\\cline{2-2}');
    expect(thin).toContain('\\multicolumn{1}{|c|}{ancha} & x');
    expect(thin).toContain('\\multirow{2}{*}{m} & 2 \\\\');
  });
  it('take their >{…} and <{…} with them, and *{n}{…} is written out', () => {
    expect(op(table('l>{\\bfseries}p{2cm}<{!}r', 'a & b & c'), 'delCol', 0, 1)).toBe(table('lr', 'a & c'));
    expect(op(table('*{3}{c}', 'a & b & c'), 'delCol', 0, 0)).toBe(table('cc', 'b & c'));
  });
});

describe('alignment', () => {
  const spec = (s, col, a, o) => op(`\\begin{tabular}{${s}}\na & b\n\\end{tabular}`, 'align', 0, col, a, o).split('\n')[0].slice(16, -1);
  it('a column with a width keeps it', () => {
    expect(spec('|l|c|', 1, 'r')).toBe('|l|r|');
    expect(spec('lp{3cm}', 1, 'c', { hasArray: true })).toBe('l>{\\centering\\arraybackslash}p{3cm}');
    expect(spec('l>{\\centering\\arraybackslash}p{3cm}', 1, 'r')).toBe('l>{\\raggedleft\\arraybackslash}p{3cm}');
    expect(spec('lp{3cm}', 1, 'c', { hasArray: false })).toBe('lc');
  });
  it('tabularray, and only the cell when it is merged', () => {
    expect(op('\\begin{tblr}{colspec={lX}, hlines}\na & b\n\\end{tblr}', 'align', 0, 1, 'r')).toContain('colspec={lX[r]}, hlines');
    expect(op(MERGED, 'align', 1, 0, 'r')).toContain('\\multicolumn{2}{|r|}{ancha}');
  });
});

describe('the text of a cell', () => {
  it('goes inside its \\multicolumn, and into rows written short', () => {
    expect(op(MERGED, 'text', 1, 1, 'nueva')).toContain('\\multicolumn{2}{|c|}{nueva}');
    expect(op(table('lll', 'a \\\\\nb & c & d'), 'text', 0, 2, 'z')).toContain('a & & z \\\\');
    expect(op(table('ll', 'a & b \\\\\nc & d'), 'text', 1, 0, '[1]')).toContain('{}[1] & d');
  });
  it('what would break the table is written as text, or refused', () => {
    expect(cleanCell('50 % & caso_1 #2')).toBe('50 \\% \\& caso\\_1 \\#2');
    expect(cleanCell('$a_1$ \\textbf{x} \\makecell{a\\\\b} \\ref{t_1}')).toBe('$a_1$ \\textbf{x} \\makecell{a\\\\b} \\ref{t_1}');
    for (const bad of ['{a', 'a}', '$x', 'a \\\\ b', '\\begin{x}', 'a\\']) expect(cleanCell(bad)).toBe(null);
  });
  it('commented tables, comments with & and nested tables are not cells', () => {
    const t = table('ll', '% \\begin{tabular}{l}\na & \\begin{tabular}{l}1 \\\\ 2\\end{tabular} \\\\ % x & y \\\\\nb & c');
    expect(findTables(t)).toHaveLength(2);
    expect(tableRows(t, findTables(t)[0])).toHaveLength(2);
    expect(tableColumns(t, findTables(t)[0])).toEqual({ used: 2, all: 2 });
  });
});

describe('a point of the PDF → a cell of the source', () => {
  const hit = (lines, row, col, n, words) => ({
    row, col, words, rows: lines.map((line, k) => ({ line, top: k * 12, bottom: k * 12 + 12, cells: Array.from({ length: n }, (_, c) => [c * 20, 20]) })),
  });
  const at = (text, h) => { const f = locateCell(text, h); return f && cellText(text, f.rows, f); };
  it('by position, whatever lines TeX gave (tabularx reads its body at once)', () => {
    const x = '\\begin{tabularx}{\\linewidth}{lX}\na & b \\\\\nc & d \\\\\n\\end{tabularx}';
    expect(at(x, hit([4, 4], 1, 1, 2))).toBe('d');
    expect(at(x, hit([4, 4], 1, 1, 3))).toBe(null); // another number of columns: not this table
  });
  it('a table over several pages goes by lines, and by its words when those are old', () => {
    const l = '\\begin{longtable}{ll}\nH & I \\\\\n\\endhead\na1 & b1 \\\\\na2 & b2 \\\\\na3 & b3 \\\\\n\\end{longtable}';
    expect(at(l, hit([2, 6], 1, 1, 2, ['a3', 'b3']))).toBe('b3');
    expect(at(l, hit([2, 5], 1, 1, 2, ['a3', 'b3']))).toBe('b3');
  });
  it('an empty cell under a \\multirow is that cell', () => {
    expect(at(MERGED, hit([3, 4, 5, 6], 3, 0, 3))).toBe('m');
  });
  it('a table Python wrote is not the one before it', () => {
    const t = `${table('ll', 'a & b \\\\\nc & d')}\n\n\\py{tabla}\n`;
    expect(at(t, hit([6, 6], 0, 0, 2, ['otro', 'texto']))).toBe(null);
    expect(at(t.replace('\n\n\\py{tabla}', '%\n}'), hit([5, 5], 0, 0, 2, ['a', 'b']))).toBe('a'); // \resizebox{…}{…}{
  });
});
