import { describe, it, expect } from 'vitest';
import { resolveSheets, sheetRequests } from '../js/compile/sheets.js';

const val = () => ({ ok: true, grid: [[7]], formats: [[null]] });

describe('\\cell de otro paquete', () => {
  it('sin libro, \\cell y \\cellif quedan como estaban', () => {
    const src = 'a \\cell{x y} b \\cellif{A1}{>1}{s}{n} c';
    const r = resolveSheets(src, null, val);
    expect(r.text).toBe(src);
    expect(r.problems).toEqual([]);
    expect(sheetRequests(src).reqs).toEqual([]);
  });
  it('con un libro en vigor, \\cell es de Pyx', () => {
    const r = resolveSheets('\\sheet{d.xlsx} \\cell{A1}', null, val);
    expect(r.text).toContain('7');
    expect(r.text).not.toContain('\\cell');
  });
  it('\\celda sin libro sigue avisando', () => {
    expect(resolveSheets('\\celda{A1}', null, () => ({ ok: false, error: 'falta' })).problems.length).toBe(1);
  });
});

describe('the document language decides the decimal mark', async () => {
  const { documentLocale } = await import('../js/compile/sheets.js');
  it('babel, polyglossia and class options', () => {
    expect(documentLocale('\\documentclass{article}\\usepackage[spanish]{babel}\\begin{document}')).toEqual({ comma: true, es: true });
    expect(documentLocale('\\documentclass[spanish]{article}\\usepackage{babel}\\begin{document}')).toEqual({ comma: true, es: true });
    expect(documentLocale('\\documentclass{article}\\usepackage[english,spanish]{babel}')).toEqual({ comma: true, es: true });
    expect(documentLocale('\\documentclass{article}\\usepackage[spanish,english]{babel}')).toEqual({ comma: false, es: false });
    expect(documentLocale('\\documentclass{article}\\usepackage{polyglossia}\\setdefaultlanguage{french}')).toEqual({ comma: true, es: false });
    expect(documentLocale('\\documentclass{article}\\begin{document}')).toEqual({ comma: false, es: false });
    expect(documentLocale('\\documentclass{article}%\\usepackage[spanish]{babel}\n\\begin{document}')).toEqual({ comma: false, es: false });
  });
});
