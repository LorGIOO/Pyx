import { describe, it, expect } from 'vitest';
import { excelFormat as f } from '../js/compile/excel-format.js';
import { resolveSheets } from '../js/compile/sheets.js';

describe('the number as Excel shows it', () => {
  it('times, decimals, percentages, thousands and dates', () => {
    expect(f(0.415972222, 'h:mm')).toBe('9:59');
    expect(f(1.5, '0.000')).toBe('1.500');
    expect(f(1.5, '0.000', { comma: true })).toBe('1{,}500');
    expect(f(0.25, '0%')).toBe('25\\%');
    expect(f(1234567.891, '#,##0.00')).toBe('1,234,567.89');
    expect(f(46082, 'dd/mm/yyyy')).toBe('01/03/2026');
    expect(f(1.25, '[h]:mm:ss')).toBe('30:00:00');
    expect(f(-5, '#,##0;(#,##0)')).toBe('(5)');
    expect(f(12.5, '#,##0.00 "kN"')).toBe('12.50 kN');
    expect(f(7, 'General')).toBeNull();
  });
  it('a \\celda without a format of its own shows it; with one, its own wins', () => {
    const valueOf = () => ({ ok: true, grid: [[0.415972222]], formats: [['h:mm']] });
    expect(resolveSheets('\\celda{A1}', { path: 'x.xlsx' }, valueOf).text).toBe('9:59');
    expect(resolveSheets('\\celda[.2f]{A1}', { path: 'x.xlsx' }, valueOf).text).toBe('0.42');
  });
  it('by default a number stays a number (\\num, pgfplots); [excel] shows everything', () => {
    const valueOf = () => ({ ok: true, grid: [[1234.5, 0.25, 12.5]], formats: [['#,##0.00', '0%', '0.0 "kN"']] });
    expect(resolveSheets('\\celda{A1:C1}', { path: 'x.xlsx' }, valueOf).text).toBe('1234.5 & 0.25 & 12.5');
    expect(resolveSheets('\\celda[excel]{A1:C1}', { path: 'x.xlsx' }, valueOf).text).toBe('1,234.50 & 25\\% & 12.5 kN');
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
  it('errors are shown, texts go between braces, numbers stay raw', () => {
    const r = (s) => resolveSheets(s, { path: 'x.xlsx' }, valueOf).text;
    expect(r('\\celda{E6}')).toBe('{\\#¡REF!}');
    expect(r('\\celda{E5}')).toBe('{bien}');
    const fmt = () => ({ ok: true, grid: [[0.0878, 20180, 0.415972222]], formats: [['0.00000', '0', 'h:mm']] });
    expect(resolveSheets('\\celda{A1:C1}', { path: 'x.xlsx' }, fmt).text).toBe('0.0878 & 20180 & 9:59');
  });
});
