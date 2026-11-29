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
    expect(resolveSheets('\\celda{A1:C1}', { path: 'x.xlsx' }, valueOf).text).toBe('1234.50 & 0.25 & 12.5');
    expect(resolveSheets('\\celda[excel]{A1:C1}', { path: 'x.xlsx' }, valueOf).text).toBe('1,234.50 & 25\\% & 12.5 kN');
  });
});
