import { describe, it, expect } from 'vitest';
import { inflateRawSync } from 'node:zlib';
import { exportDocx, imageSize } from '../js/export/docx/index.js';
import { parseSynctex, regionFor } from '../js/export/docx/synctex.js';
import { splitRows } from '../js/export/docx/reader.js';
import { Macros } from '../js/export/docx/macros.js';
import { Src } from '../js/export/docx/reader.js';

/** Read one file out of a .zip (stored or deflated entries). */
function unzip(bytes, name) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let i = 0;
  while (i + 30 < bytes.length && dv.getUint32(i, true) === 0x04034b50) {
    const method = dv.getUint16(i + 8, true);
    const size = dv.getUint32(i + 18, true);
    const nlen = dv.getUint16(i + 26, true), xlen = dv.getUint16(i + 28, true);
    const n = new TextDecoder().decode(bytes.subarray(i + 30, i + 30 + nlen));
    const start = i + 30 + nlen + xlen;
    const data = bytes.subarray(start, start + size);
    if (n === name) return new TextDecoder().decode(method === 8 ? inflateRawSync(data) : data);
    i = start + size;
  }
  return null;
}

describe('exportador a Word: piezas', () => {
  it('mide un PNG', () => {
    const png = new Uint8Array(33);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    png.set([0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], 8);
    png.set([0, 0, 0, 96, 0, 0, 0, 48], 16);
    const s = imageSize(png);
    expect(s.ext).toBe('png');
    expect(s.w).toBeCloseTo(96, 0); // sin pHYs, como LaTeX: 72 ppp (1 px = 1 pt)
    expect(s.h).toBeCloseTo(48, 0);
  });

  it('lee SyncTeX y da la zona de unas líneas', () => {
    const syn = ['SyncTeX Version:1', 'Input:1:/w/doc.tex', 'Output:pdf', 'Magnification:1000', 'Unit:1', 'X Offset:0', 'Y Offset:0', 'Content:',
      '{1', '[1,10:4736286,9472573:20000000,3000000,0', 'h1,10:4736286,9472573:20000000,3000000,0', 'h1,11:4736286,12472573:10000000,3000000,0', ']', '}1', ''].join('\n');
    const idx = parseSynctex(syn);
    const r = regionFor(idx, 'doc.tex', 10, 11);
    expect(r.page).toBe(1);
    expect(r.x1).toBeGreaterThan(r.x0);
    expect(r.y1).toBeGreaterThan(r.y0);
  });

  it('parte las filas aunque haya \\endhead', () => {
    const rows = splitRows('a & b\\\\\n\\midrule\n\\endhead\nc & d\\\\\ne & f\\\\');
    expect(rows.filter((r) => /&/.test(r))).toHaveLength(3);
  });

  it('expande en las tablas solo las macros con \\\\ o &', () => {
    const m = new Macros();
    m.define('newcommand', new Src('{\\grupo}[1]{\\multicolumn{2}{l}{#1}\\\\}'));
    m.define('newcommand', new Src('{\\kbd}[1]{\\fbox{#1}}'));
    const out = m.expandStructure('\\grupo{A}\n\\kbd{x} & y\\\\');
    expect(out).toContain('\\multicolumn{2}{l}{A}\\\\');
    expect(out).toContain('\\kbd{x}');
  });
});

describe('exportador a Word: documento completo sin PDF', () => {
  it('convierte secciones, listas, tablas, fórmulas y referencias', async () => {
    const tex = String.raw`\documentclass{article}
\usepackage[spanish]{babel}
\newcommand{\fila}[2]{#1 & #2\\}
\begin{document}
\section{Introducción}\label{sec:intro}
Texto con \textbf{negrita} y $E=mc^2$, ver la sección~\ref{sec:intro}.
\begin{itemize}\item uno \item dos\end{itemize}
\begin{table}[h]\centering
\begin{tabular}{lr}\hline \fila{a}{1} \fila{b}{2} \hline\end{tabular}
\caption{Datos}\label{tab:d}
\end{table}
\begin{equation}\int_0^1 x\,dx\label{eq:i}\end{equation}
\end{document}
`;
    const aux = String.raw`\newlabel{sec:intro}{{1}{1}}
\newlabel{tab:d}{{1}{1}}
\newlabel{eq:i}{{1}{1}}
`;
    const files = { '/w/doc.tex': tex, '/w/doc.aux': aux };
    const io = {
      readText: async (p) => files[p] ?? null,
      readBinary: async () => null,
    };
    const r = await exportDocx({ io, work: '/w', root: 'doc.tex', stem: 'doc', project: '/w' });
    const xml = unzip(r.bytes, 'word/document.xml');
    expect(xml).toBeTruthy();
    expect(xml).toContain('Introducción');
    expect(xml).toContain('<m:oMath');
    expect(xml).toContain('<w:tbl>');
    expect(xml).toContain('<w:numPr>');
    expect(xml).toMatch(/REF _Ref\d+/);
    // las dos filas de la macro \fila son dos filas de la tabla
    expect((xml.match(/<w:tr>/g) || []).length).toBeGreaterThanOrEqual(2);
    expect(unzip(r.bytes, 'word/styles.xml')).toContain('Heading1');
  });
});
