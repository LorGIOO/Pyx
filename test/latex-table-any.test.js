// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { EditorState, EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { tableAddRow, tableAddColumn, tableDeleteRow, tableDeleteColumn, findTables, tableRows, cellText } from '../js/editor/latex-table.js';

const T = `\\begin{tablagris}{|l|P{1}{3}|P{1}{3}|}
\\toprule
 & {\\cabeceratabla{P1}} & {\\cabeceratabla{P2}} \\\\
\\midrule
$M_z$ & \\celda{D64:E64} \\\\[2pt]
Folk & muy bien & bien \\\\
\\bottomrule
\\end{tablagris}`;
const at = (s) => T.indexOf(s);
function run(fn, pos) {
  const view = new EditorView({ state: EditorState.create({ doc: T, selection: EditorSelection.cursor(pos) }), parent: document.body });
  expect(fn(view)).toBe(true);
  return view.state.doc.toString();
}

describe('table buttons in any table environment', () => {
  it('add a row after the current one, as many cells as the table has, keeping \\\\[2pt]', () => {
    const out = run((v) => tableAddRow(v), at('muy bien'));
    expect(out).toContain('Folk & muy bien & bien \\\\\n&  &  \\\\\n\\bottomrule');
    expect(out).toContain('\\celda{D64:E64} \\\\[2pt]');
  });
  it('add and delete a column with custom column types', () => {
    const out = run((v) => tableAddColumn(v), at('muy bien'));
    expect(out.split('\n')[0]).toBe('\\begin{tablagris}{|l|P{1}{3}|c|P{1}{3}|}');
    expect(out).toContain('Folk & muy bien &  & bien \\\\');
    const del = run((v) => tableDeleteColumn(v), at('bien \\\\'));
    expect(del.split('\n')[0]).toBe('\\begin{tablagris}{|l|P{1}{3}|}');
    expect(del).toContain('Folk & muy bien \\\\');
  });
  it('delete the current row and only it', () => {
    const out = run((v) => tableDeleteRow(v), at('muy bien'));
    expect(out).not.toContain('Folk');
    expect(out).toContain('\\celda{D64:E64} \\\\[2pt]\n\\bottomrule');
  });
});

it('a first cell written in braces is not part of the \\hline before it', () => {
  const t = '\\begin{tabular}{ll}\n\\hline\n{\\bfseries Total} & 3 \\\\\n\\cmidrule(lr){1-2}\n[z] & 4 \\\\\n\\end{tabular}';
  const table = findTables(t)[0], rows = tableRows(t, table);
  expect([0, 1].map((row) => cellText(t, rows, { row, col: 0 }))).toEqual(['{\\bfseries Total}', '[z]']);
});
