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

describe('exportador a Word: panel de estilos de Word', () => {
  const styleOf = (xml, id) => (xml.match(new RegExp(`<w:style [^>]*w:styleId="${id}"[^>]*>.*?</w:style>`)) || [''])[0];
  const run = async (tex) => {
    const files = { '/w/doc.tex': tex };
    const io = { readText: async (p) => files[p] ?? null, readBinary: async () => null };
    const r = await exportDocx({ io, work: '/w', root: 'doc.tex', stem: 'doc', project: '/w' });
    return unzip(r.bytes, 'word/styles.xml');
  };

  it('todos los títulos (1-6) y los estilos de texto están en el panel, con fuente y tamaño explícitos', async () => {
    const xml = await run(String.raw`\documentclass[11pt]{article}
\begin{document}
\section{Solo una sección}
Texto.
\end{document}`);
    for (const id of ['Normal', 'Heading1', 'Heading2', 'Heading3', 'Heading4', 'Heading5', 'Heading6', 'Title', 'Caption', 'FootnoteText', 'TOC1', 'Code', 'Quote', 'Strong', 'Emphasis', 'Bibliography']) {
      expect(styleOf(xml, id), id).toBeTruthy();
    }
    // un id, un estilo
    const ids = [...xml.matchAll(/w:styleId="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
    // los de párrafo dicen su letra y su tamaño (lo que muestra «Modificar estilo»)
    for (const id of ['Normal', 'Heading1', 'Heading6', 'Caption', 'Quote', 'TOC1']) {
      expect(styleOf(xml, id), id).toMatch(/<w:rFonts w:ascii="[^"]+"/);
      expect(styleOf(xml, id), id).toMatch(/<w:sz w:val="\d+"/);
    }
    // 11 pt de cuerpo: 22 medios puntos, y el interlineado al menos 1,2 veces la letra
    const normal = styleOf(xml, 'Normal');
    expect(normal).toContain('<w:sz w:val="22"/>');
    const line = +normal.match(/w:line="(\d+)"/)[1] / 20;
    expect(line).toBeGreaterThanOrEqual(11 * 1.2 - 0.1);
    // \section a 1,44 veces el cuerpo, como LaTeX
    expect(styleOf(xml, 'Heading1')).toMatch(/<w:sz w:val="3[12]"/);
    // los títulos van en orden en el panel
    expect(ids.indexOf('Heading1')).toBeLessThan(ids.indexOf('Heading2'));
  });

  it('el texto lleva el interlineado exacto de LaTeX y un párrafo con fórmula se abre (no se recorta)', async () => {
    const files = { '/w/doc.tex': String.raw`\documentclass[11pt]{article}
\begin{document}
Texto normal sin nada más.

Con una fracción $\frac{a}{b}$ dentro.
\end{document}` };
    const io = { readText: async (p) => files[p] ?? null, readBinary: async () => null };
    const r = await exportDocx({ io, work: '/w', root: 'doc.tex', stem: 'doc', project: '/w' });
    const st = unzip(r.bytes, 'word/styles.xml');
    expect(styleOf(st, 'Normal')).toMatch(/w:lineRule="exact"/);
    expect(styleOf(st, 'FootnoteText')).toContain('<w:sz w:val="18"/>'); // \footnotesize de 11 pt
    const paras = unzip(r.bytes, 'word/document.xml').match(/<w:p>.*?<\/w:p>/g);
    const plain = paras.find((p) => p.includes('Texto normal'));
    const withMath = paras.find((p) => p.includes('<m:oMath'));
    expect(plain).not.toContain('w:lineRule');
    expect(withMath).toContain('w:lineRule="atLeast"');
  });

  it('una \\part en un artículo no duplica Heading1', async () => {
    const xml = await run(String.raw`\documentclass{article}
\begin{document}
\part{Parte}
\section{Sección}
Texto.
\end{document}`);
    expect((xml.match(/w:styleId="Heading1"/g) || []).length).toBe(1);
  });
});

describe('exportador a Word: estilos hechos a mano (cualquier .sty)', () => {
  const run = async (tex, extra = {}) => {
    const files = { '/w/doc.tex': tex, ...extra };
    const io = { readText: async (p) => files[p] ?? null, readBinary: async () => null };
    const t0 = Date.now();
    const r = await exportDocx({ io, work: '/w', root: 'doc.tex', stem: 'doc', project: '/w' });
    return { xml: unzip(r.bytes, 'word/document.xml'), ms: Date.now() - t0, r };
  };

  it('una macro que se nombra a sí misma no se expande sin fin', async () => {
    const { xml, ms } = await run(String.raw`\documentclass{article}
\makeatletter
\renewcommand{\normalsize}{\@setfontsize\normalsize{10pt}{12pt}}
\newcommand{\raro}{\raro x}
\makeatother
\begin{document}
\normalsize Hola \raro{} fin.
\end{document}`);
    expect(ms).toBeLessThan(3000);
    expect(xml).toContain('Hola');
    expect(xml).toContain('fin.');
  });

  it('los títulos, índices y referencias redefinidos por el estilo siguen siendo títulos', async () => {
    const { xml } = await run(String.raw`\documentclass{article}
\renewcommand{\section}[1]{\par\textbf{\large #1}\par}
\renewcommand{\ref}[1]{\csname r@#1\endcsname}
\begin{document}
\section{Uno}\label{s:u}
Ver \ref{s:u}.
\end{document}`, { '/w/doc.aux': String.raw`\newlabel{s:u}{{1}{1}}` });
    expect(xml).toContain('Heading1');
    expect(xml).not.toContain('r@s:u');
  });

  it('\\fpeval y \\fontsize calculan en vez de imprimir la cuenta', async () => {
    const { xml } = await run(String.raw`\documentclass{article}
\newcommand{\tam}{10}
\begin{document}
{\fontsize{\tam}{\fpeval{1.2*\tam}pt}\selectfont Texto} y \fpeval{2*3+1}.
\end{document}`);
    expect(xml).not.toContain('1.2*');
    expect(xml).toMatch(/y 7\./);
  });

  it('una cabecera de tabla con \\cellcolor dentro de una macro colorea la celda', async () => {
    const { xml } = await run(String.raw`\documentclass{article}
\usepackage[table]{xcolor}
\definecolor{Gris}{HTML}{A6A6A6}
\newcommand{\cab}[1]{\cellcolor{Gris}\color{white}\bfseries #1}
\begin{document}
\begin{tabular}{ll}\cab{A} & \cab{B}\\ 1 & 2\\\end{tabular}
\end{document}`);
    expect(xml).toMatch(/<w:shd [^>]*w:fill="A6A6A6"/);
    expect(xml).not.toContain('>Gris<');
  });

  it('un índice escrito con otra extensión (\\@starttoc{tocA}) sale como índice', async () => {
    const { xml } = await run(String.raw`\documentclass{article}
\makeatletter
\newcommand{\miindice}{\@starttoc{tocA}}
\makeatother
\begin{document}
\miindice
\section{Primera}
\end{document}`, { '/w/doc.tocA': String.raw`\contentsline {section}{\numberline {1}Primera}{1}{section.1}%` });
    expect(xml).toMatch(/TOC \\o/);
    expect(xml).toContain('TOC1');
  });

  it('pages= de \\includepdf', async () => {
    const { pageList } = await import('../js/export/docx/index.js');
    expect(pageList('-', 3)).toEqual([1, 2, 3]);
    expect(pageList('1,3-', 4)).toEqual([1, 3, 4]);
    expect(pageList('2-3,last', 5)).toEqual([2, 3, 5]);
    expect(pageList(undefined, 2)).toEqual([1]);
    const { pdfPagesSpec } = await import('../js/export/docx/tex-util.js');
    expect(pdfPagesSpec('pages={1,3-5}, scale=1')).toBe('1,3-5');
    expect(pdfPagesSpec('pages=-')).toBe('-');
    expect(pdfPagesSpec('')).toBe('1');
  });

  it('siunitx con coma decimal entre llaves, columnas S, \\makecell y \\cref en inglés', async () => {
    const { xml } = await run(String.raw`\documentclass{article}
\usepackage[spanish]{babel}
\usepackage[output-decimal-marker={,}]{siunitx}
\usepackage{makecell,cleveref}
\begin{document}
\section{Uno}\label{s:uno}
Vale \SI{12.5}{\metre} y \num{1234.56}. Ver \cref{s:uno}.
\begin{tabular}{S c}
123.45 & \makecell{Dos\\líneas}\\
\end{tabular}
\end{document}`);
    const text = xml.replace(/<w:br\/>/g, '|').replace(/<[^>]+>/g, '');
    expect(text).toMatch(/12,5\s?m/u);
    expect(text).toContain('1234,56');
    expect(text).toContain('123,45');
    expect(text).toContain('Dos|líneas');
  });
});

describe('Word: figuras, fórmulas y revisión', () => {
  it('una figura con otros datos no se da por la del PDF', async () => {
    const { sameText } = await import('../js/export/docx/index.js');
    const pdf = 'h (m) 0 5 10 hin = 28,9 m hout = 1,6 m Perfil medido';
    expect(sameText(pdf, pdf)).toBe(true);
    expect(sameText(`${pdf} Figura 1: Perfil original`, pdf)).toBe(true);
    expect(sameText(pdf, 'h (m) 0 5 10 hin = 10,3 m hout = 15,7 m Perfil medido')).toBe(false);
    expect(sameText('', 'a')).toBe(true);
  });
  it('la fórmula se lee como la muestra Word', async () => {
    const { latexToOmml } = await import('../js/export/docx/math.js');
    const { ommlText } = await import('../js/export/docx/h-math.js');
    expect(ommlText(latexToOmml('\\exp\\!\\left[-\\frac{a}{b}\\right]'))).toBe('exp[− frac(a)/(b)]');
    expect(ommlText(latexToOmml('x^{2}'))).toBe('x^(2)');
  });
  it('el espacio fino se conserva y \\! no deja nada', async () => {
    const { latexToOmml } = await import('../js/export/docx/math.js');
    expect(latexToOmml('25\\,\\mathrm{kN}')).toMatch(/<m:t[^>]*>[  ]<\/m:t>/);
    expect(latexToOmml('\\exp\\!\\left(x\\right)')).toContain('m:func');
  });
});

describe('Word: comprobación con el PDF (la IA solo ve lo que falla)', () => {
  // un PDF de mentira: unas líneas y un find por texto
  const fakePdf = (texts) => {
    const lines = texts.map((text, i) => ({ text, i, page: 1 }));
    const sq = (s) => String(s).normalize('NFKC').replace(/\s+/g, '').toLowerCase();
    return { lines, find: (t) => { const k = sq(t).slice(0, 30); const l = lines.find((x) => sq(x.text).includes(k)); return l ? { line: l, at: 0 } : null; } };
  };
  it('una fórmula que pierde cifras o deja LaTeX a la vista tiene fallos; una bien, ninguno', async () => {
    const { mathMiss } = await import('../js/export/docx/review-check.js');
    expect(mathMiss('\\rho_w = 16{,}3', 'ρ_(w)=16,3')).toEqual([]);
    expect(mathMiss('a_{1}\\\\[2pt] b', 'a_(1) b')).toEqual([]);
    expect(mathMiss('x = 24{,}45', 'x=24')).toEqual(['faltan las cifras 4 5']);
    expect(mathMiss('x', null)).toEqual(['no se pudo convertir']);
    expect(mathMiss('\\foo{x}', '\\foo x')[0]).toBe('LaTeX visible en Word');
  });
  it('una tabla con celdas vacías o con valores que el PDF no tiene se marca', async () => {
    const { tableCheck } = await import('../js/export/docx/review-check.js');
    const pdf = fakePdf(['Texto antes', 'Muestra D50 (mm) ρs', 'Nativa 0,25 2650', 'Préstamo 0,31 2,65·10 3', 'Tabla 4: Arenas']);
    expect(tableCheck(pdf, [['Muestra', 'D50 (mm)', 'ρs'], ['Nativa', '0,25', '2650']], true).miss).toEqual([]);
    expect(tableCheck(pdf, [['Muestra', 'D50 (mm)', 'ρs'], ['Nativa', '0,52', '2650']], true).miss.length).toBe(1);
    expect(tableCheck(pdf, [['', ''], ['', '']], true).miss).toContain('todas las celdas salen vacías');
    expect(tableCheck(null, null, true).miss.length).toBe(1);
  });
  it('reúne los fallos por elemento con su clave de corrección', async () => {
    const { reviewFaults } = await import('../js/export/docx/review-check.js');
    const f = reviewFaults({ math: [{ tex: 'a', shown: 'a', miss: [] }, { tex: 'b', shown: null, miss: ['no se pudo convertir'] }], tables: [], bib: [] });
    expect([...f.values()].filter((x) => x.score > 0).map((x) => x.key)).toEqual(['m\u0000b']);
  });
  it('en una celda, la fórmula sencilla sale como texto con letra de fórmulas', async () => {
    const { latexToOmml } = await import('../js/export/docx/math.js');
    const { ommlAsRuns } = await import('../js/export/docx/ooxml.js');
    const runs = ommlAsRuns(latexToOmml('D_{50}'), {});
    expect(runs).toContain('Cambria Math');
    expect(runs).toContain('w:val="subscript"');
    expect(runs.replace(/<[^>]+>/g, '')).toBe('D50');
    expect(ommlAsRuns(latexToOmml('\\frac{1}{2}'), {})).toBeNull();
  });
});
