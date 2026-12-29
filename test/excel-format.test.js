import { describe, it, expect } from 'vitest';
import { excelFormat as f, general } from '../js/compile/excel-format.js';
import { resolveSheets } from '../js/compile/sheets.js';

describe('the number as Excel shows it', () => {
  it('times, decimals, percentages, thousands and dates', () => {
    expect(f(0.415972222, 'h:mm')).toBe('9:59');
    expect(f(1.5, '0.000')).toBe('1.500');
    expect(f(1.5, '0.000', { comma: true })).toBe('1{,}500');
    expect(f(0.25, '0%')).toBe('25\\%');
    expect(f(1234567.891, '#,##0.00')).toBe('1{,}234{,}567.89');
    expect(f(1234567.891, '#,##0.00', { comma: true })).toBe('1.234.567{,}89');
    expect(f(46082, 'dd/mm/yyyy')).toBe('01/03/2026');
    expect(f(1.25, '[h]:mm:ss')).toBe('30:00:00');
    expect(f(-5, '#,##0;(#,##0)')).toBe('(5)');
    expect(f(12.5, '#,##0.00 "kN"')).toBe('12.50 kN');
    expect(f(7, 'General')).toBeNull();
  });
  it('a \\celda is what Excel shows: its decimals, thousands, % and units', () => {
    const valueOf = () => ({ ok: true, grid: [[1234.5, 0.25, 12.5, 0.415972222]], formats: [['#,##0.00', '0%', '0.0 "kN"', 'h:mm']] });
    expect(resolveSheets('\\celda{A1:D1}', { path: 'x.xlsx' }, valueOf).text).toBe('1{,}234.50 & 25\\% & 12.5 kN & 9:59');
    expect(resolveSheets('\\celda{A1:D1}', { path: 'x.xlsx' }, valueOf, { comma: true }).text).toBe('1.234{,}50 & 25\\% & 12{,}5 kN & 9:59');
    // «More decimals» in Excel: one more in the PDF
    const d = (code) => () => ({ ok: true, grid: [[0.087801]], formats: [[code]] });
    expect(resolveSheets('\\celda{A1}', { path: 'x.xlsx' }, d('0.000')).text).toBe('0.088');
    expect(resolveSheets('\\celda{A1}', { path: 'x.xlsx' }, d('0.0000')).text).toBe('0.0878');
  });
});

describe('\\celda in 2.4.1', () => {
  const book = { 'E4': 0.5, 'E5': 'bien', 'E6': '#¡REF!', 'E7': '' };
  const valueOf = (q) => ({ ok: true, grid: [[book[q.ref] ?? null]], formats: [[null]] });
  it('English names: \\sheet, \\cell, \\cellif', () => {
    expect(resolveSheets('\\sheet{x.xlsx}\\cell{E4} \\cellif{E4}{>0.35}{high}{low}', null, valueOf).text).toBe('\\relax{}0.5 high');
  });
  it('\\celdaif tests numbers, texts and empty cells; branches may hold \\celda', () => {
    const r = (s) => resolveSheets(s, { path: 'x.xlsx' }, valueOf).text;
    expect(r('\\celdaif{E4}{<=0.5}{sí}{no}')).toBe('sí');
    expect(r('\\celdaif{E5}{bien}{OK (\\celda{E4})}{mal}')).toBe('OK (0.5)');
    expect(r('\\celdaif{E5}{<>bien}{x}')).toBe('');
    expect(r('\\celdaif{E7}{vacía}{—}{lleno}')).toBe('—');
  });
  it('errors and empty cells write nothing and are reported; texts between braces; General as Excel', () => {
    const r = (s, l) => resolveSheets(s, { path: 'x.xlsx' }, valueOf, l).text;
    expect(r('\\celda{E6}')).toBe('');
    expect(r('\\celda{E7}')).toBe('');
    const w = resolveSheets('\\celda{E6} \\celda{E7}', { path: 'x.xlsx' }, valueOf, { es: true }).problems.map((p) => p.message);
    expect(w[0]).toMatch(/#¡REF! en E6/);
    expect(w[1]).toMatch(/celda vacía \(E7\)/);
    expect(r('\\celda{E5}')).toBe('{bien}');
    const gen = () => ({ ok: true, grid: [[0.1 + 0.2, Math.PI, 123456.789012, 2.5e12, 20180]], formats: [[null, null, null, null, null]] });
    expect(resolveSheets('\\celda{A1:E1}', { path: 'x.xlsx' }, gen).text).toBe('0.3 & 3.141592654 & 123456.789 & 2.5E+12 & 20180');
  });
});

describe('rounding as Excel', () => {
  it('half away from zero on the decimal digits', async () => {
    const { fixed } = await import('../js/compile/excel-format.js');
    expect(fixed(1.005, 2)).toBe('1.01');
    expect(fixed(2.675, 2)).toBe('2.68');
    expect(fixed(0.087801, 4)).toBe('0.0878');
    expect(fixed(1e-12, 3)).toBe('0.000');
    expect(f(1.005, '0.00')).toBe('1.01');
  });
});

it('fractions, conditions, scales, codes and elapsed times', () => {
  for (const [v, code, shown] of [
    [1.5, '# ?/?', '1 1/2'], [0.5, '# ?/?', '1/2'], [2, '# ?/?', '2'], [0.25, '# ?/8', '2/8'], [3.14159265, '# ??/??', '3 14/99'],
    [100, 'General" m"', '100 m'], [1234, '#,##0.0,', '1.2'], [12345.678, '##0.0E+0', '12.3E+3'], [999.96, '##0.0E+0', '1.0E+3'],
    [5551234567, '(000) 000-0000', '(555) 123-4567'], [7, '00-00', '00-07'],
    [150, '[>100]0.0;0.00', '150.0'], [15, '[>100]0.0;0.00', '15.00'], [0, '0.0;-0.0;', ''],
    [59.99999 / 86400, 'mm:ss.0', '01:00.0'], [-0.001, '[h]:mm', '-0:01'], [-1, 'dd/mm/yyyy', null], [1, 'dd/mm/yyyy', '01/01/1900'],
    [1.005, '0%', '101\\%'],
  ]) expect([v, code, f(v, code)]).toEqual([v, code, shown]);
});

it('a small «General» number keeps its digits', () => {
  expect([1.23456e-5, 1.5e-9, 0.00001, 0.000123456789, 1 / 3, -2.5, 123456789012, 0].map((v) => general(v)))
    .toEqual(['1.23456E-05', '1.5E-09', '0.00001', '0.000123457', '0.333333333', '-2.5', '1.23457E+11', '0']);
});
