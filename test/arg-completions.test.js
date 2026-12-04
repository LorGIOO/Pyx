// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { labelsIn, opensList, listCompletions } from '../js/editor/arg-completions.js';

describe('lists for command arguments', () => {
  it('labels come with what they label', () => {
    const text = '\\section{Perfil de la playa}\\label{sec:perfil}\n\\begin{figure}\\includegraphics{x}\\caption{Perfil de \\textbf{regeneración}}\\label{fig:perfil-regeneracion}\\end{figure}\n\\begin{equation}E=mc^2\\label{eq:e}\\end{equation}';
    const l = labelsIn(text, 'cap.tex');
    expect(l.map((x) => [x.key, x.kind, x.what])).toEqual([
      ['sec:perfil', 'sección', 'Perfil de la playa'],
      ['fig:perfil-regeneracion', 'figura', 'Perfil de regeneración'],
      ['eq:e', 'ecuación', 'E=mc^2'],
    ]);
  });
  it('which openings open a list by themselves', () => {
    for (const s of ['\\ref{', '\\input{', '\\includegraphics[width=5cm]{', '\\hoja[', '\\hoja{../datos/', '\\begin{', '\\usepackage{', '\\celda[hoja=']) expect(opensList(s), s).toBe(true);
    for (const s of ['\\textbf{', 'texto {', '\\celda{']) expect(opensList(s), s).toBe(false);
  });
  it('packages after a comma, colours of the document first', () => {
    const ctx = { pos: 100 };
    expect(listCompletions(ctx, '\\usepackage{amsmath, sii', '').from).toBe(97);
    const c = listCompletions(ctx, '\\textcolor{az', '\\definecolor{azulull}{RGB}{0,80,160}');
    expect(c.options[0].label).toBe('azulull');
  });
});
