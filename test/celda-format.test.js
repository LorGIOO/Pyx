import { describe, it, expect } from 'vitest';
import { parseCellOptions, formatNumber, resolveSheets } from '../js/compile/sheets.js';

describe('\\celda: options', () => {
  it('only T, the sheet and the workbook; the old formats are recognised as retired', () => {
    expect(parseCellOptions('T')).toMatchObject({ transpose: true, retired: [], errors: [] });
    expect(parseCellOptions('hoja=Sedimentos, libro=otro.xlsx')).toMatchObject({ sheet: 'Sedimentos', book: 'otro.xlsx' });
    expect(parseCellOptions('datos.xlsx')).toMatchObject({ book: 'datos.xlsx' });
    expect(parseCellOptions('foo')).toMatchObject({ sheet: 'foo', errors: [] });
    expect(parseCellOptions('excel')).toMatchObject({ retired: [], errors: [], sheet: '' });
    for (const old of ['.3f', ',.2f', 'abs', 'coma', 'math', 'cmd=\\textbf', 'color=red', '{:.2f}\\,kN']) {
      const o = parseCellOptions(old);
      expect(o.retired, old).toEqual([old]);
      expect(o.sheet, old).toBe('');
    }
  });
});

describe('\\celda: numbers like Python format()', () => {
  it.each([
    [3.14159, '.3f', {}, '3.142'],
    [-1234567.891, ',.2f', {}, '-1{,}234{,}567.89'],
    [1234567.891, ',.2f', { comma: true }, '1\\,234\\,567{,}89'],
    [0.1234, '.1%', {}, '12.3\\%'],
    [12345.678, '.3e', {}, '{\\ifmmode 1.235\\times10^{4}\\else 1.235\\texttimes10\\textsuperscript{4}\\fi}'],
    [42.5, '+.0f', {}, '+43'],
    [3.14159, '.3', {}, '3.14'],
  ])('%s with %s', (v, spec, o, out) => {
    expect(formatNumber(v, spec, o)).toBe(out);
  });
});

describe('\\celda: LaTeX around it', () => {
  const row = { ok: true, grid: [[1.234, -2.5, 'a_b']] };
  const one = { ok: true, grid: [[-12.3456]] };
  const val = (r) => (r.ref === 'E4' ? one : row);
  it('a wrapper around a RANGE goes onto every cell', () => {
    expect(resolveSheets('\\hoja{a.xlsx} \\textbf{\\celda{E1:G1}}', null, val).text)
      .toBe('\\relax{} \\textbf{1.234} & \\textbf{-2.5} & \\textbf{{a\\_b}}');
    expect(resolveSheets('\\hoja{a.xlsx} $\\celda{E1:G1}$', null, val).text)
      .toBe('\\relax{} $1.234$ & $-2.5$ & ${a\\_b}$');
  });
  it('a single cell is plain text: $…$ makes it mathematics, nothing else changes', () => {
    expect(resolveSheets('\\hoja{a.xlsx} $\\celda{E4}$ y \\celda{E4}', null, val).text).toBe('\\relax{} $-12.3456$ y -12.3456');
    expect(resolveSheets('\\hoja{a.xlsx} \\celda{E4}', null, val, { comma: true }).text).toBe('\\relax{} -12{,}3456');
  });
  it('a retired format is ignored and said so', () => {
    const r = resolveSheets('\\hoja{a.xlsx} \\celda[.2f]{E4}', null, val);
    expect(r.text).toBe('\\relax{} -12.3456');
    expect(r.problems[0].message).toMatch(/ya no se usa|no longer used/);
  });
  it('an option that is a word names the sheet of that cell', () => {
    const seen = [];
    const r = resolveSheets('\\hoja{a.xlsx} \\celda[Sedimentos]{E4}', null, (q) => { seen.push(q.link); return val(q); });
    expect(r.text).toBe('\\relax{} -12.3456');
    expect(seen[0]).toEqual({ path: 'a.xlsx', sheet: 'Sedimentos' });
  });
});
