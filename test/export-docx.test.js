import { describe, it, expect } from 'vitest';
import { inflateRawSync } from 'node:zlib';
import { exportDocx, imageSize } from '../js/export/docx/index.js';
import { parseSynctex, regionFor } from '../js/export/docx/synctex.js';
import { splitRows } from '../js/export/docx/reader.js';
import { Macros } from '../js/export/docx/macros.js';
import { Src } from '../js/export/docx/reader.js';
import { tableCheck } from '../js/export/docx/review-check.js';
import { physics } from '../js/export/docx/physics.js';
import { latexToOmml } from '../js/export/docx/math.js';
import { joinAccents } from '../js/export/docx/pdf-probe.js';
import { parseContents } from '../js/export/docx/aux-file.js';
import { improveWithAi, parseDefinitions, parseFixes } from '../js/export/word-ai.js';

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

/** Export a project given as { path: text } (its root, /w/doc.tex), without a PDF. */
async function project(files, options = {}) {
  const io = { readText: async (p) => files[p] ?? null, readBinary: async () => null };
  const r = await exportDocx({ io, work: '/w', root: 'doc.tex', stem: 'doc', project: '/w', options });
  const xml = unzip(r.bytes, 'word/document.xml');
  const text = [...xml.matchAll(/<w:t[ >][^<]*<\/w:t>|<w:t>[^<]*<\/w:t>/g)].map((m) => m[0].replace(/<[^>]+>/g, '')).join('');
  return { r, xml, text };
}
const article = (body, pre = '') => ({ '/w/doc.tex': `\\documentclass{article}\n${pre}\n\\begin{document}\n${body}\n\\end{document}\n` });

describe('exportador a Word: tablas', () => {
  it('tabularray: spans, reglas y opciones de las celdas', async () => {
    const { r, xml, text } = await project(article(String.raw`\begin{tblr}{colspec={lcr},hlines,row{1}={font=\bfseries}}
\SetCell[c=2]{c} Título & & Z \\
a & b & c \\
\end{tblr}`, '\\usepackage{tabularray}'));
    expect(r.unknown).toEqual([]);
    expect(xml).toContain('<w:gridSpan w:val="2"/>');
    expect(text).toContain('Título');
    expect(text).not.toMatch(/SetCell|colspec/);
  });

  it('dos tablas seguidas no se funden en una', async () => {
    const one = '\\begin{tabular}{ll}a & b\\\\\\end{tabular}';
    const { xml } = await project(article(`${one}\n\n${one}`));
    expect(xml.match(/<w:tbl>/g)).toHaveLength(2);
    expect(xml).not.toMatch(/<\/w:tbl>\s*<w:tbl>/);
  });
});

describe('exportador a Word: cualquier estructura de archivos', () => {
  it('capítulos en carpetas, con su propio paquete, su clase y sus órdenes', async () => {
    const { r, text } = await project({
      '/w/doc.tex': '\\documentclass{estilo/mia}\n\\usepackage{estilo/ordenes}\n\\begin{document}\n\\include{partes/uno}\n\\subfile{partes/dos}\n\\end{document}\n',
      '/w/estilo/mia.cls': '\\LoadClass{report}\n\\newcommand{\\empresa}{Obras del Sur}\n',
      '/w/estilo/ordenes.sty': '\\newcommand{\\dato}[1]{\\textbf{#1}}\n',
      '/w/partes/uno.tex': '\\chapter{Primero}\nDe \\empresa: \\dato{siete}.\n\\input{partes/detalle}\n',
      '/w/partes/detalle.tex': 'El detalle.\n',
      '/w/partes/dos.tex': '\\documentclass[../doc]{subfiles}\n\\begin{document}\nSubarchivo.\n\\end{document}\n',
    });
    expect(r.unknown).toEqual([]);
    for (const s of ['Primero', 'De Obras del Sur: siete.', 'El detalle.', 'Subarchivo.']) expect(text).toContain(s);
  });

  it('una orden pegada a la palabra que produce otra no se la come', async () => {
    const { r, text } = await project(article('\\destaca{Esto}', '\\newcommand{\\destaca}[1]{{\\itshape#1}}'));
    expect(r.unknown).toEqual([]);
    expect(text).toContain('Esto');
  });

  it('páginas apaisadas y texto en columnas son secciones de Word', async () => {
    const { xml } = await project(article('Uno.\n\\begin{landscape}\nAncho.\n\\end{landscape}\n\\begin{multicols}{3}\nTres.\n\\end{multicols}\nFin.', '\\usepackage{pdflscape,multicol}'));
    expect(xml).toContain('w:orient="landscape"');
    expect(xml).toMatch(/<w:cols [^>]*w:num="3"/);
  });

  it('una presentación beamer: títulos y contenido, sin órdenes a la vista', async () => {
    const { r, text } = await project({ '/w/doc.tex': '\\documentclass{beamer}\n\\begin{document}\n\\begin{frame}{Plan}\n\\begin{itemize}\\item<1-> uno \\pause \\item dos\\end{itemize}\n\\end{frame}\n\\end{document}\n' });
    expect(r.unknown).toEqual([]);
    expect(text).toMatch(/Plan.*uno.*dos/);
    expect(text).not.toMatch(/<1-|&lt;1-/);
  });
});

describe('exportador a Word: comprobación con el PDF', () => {
  const pdf = (text) => ({ textIn: () => text, find: () => null, lines: [] });
  const region = { page: 1, x0: 0, y0: 0, x1: 1, y1: 1 };
  it('da por buena una tabla que el PDF parte de otra forma, y ve la que está mal', () => {
    const grid = [['Presióna', 'Valor'], ['P1', '12,5']];
    expect(tableCheck(pdf('Presión a Valor P1 12 ,5'), grid, true, region).miss).toEqual([]);
    expect(tableCheck(pdf('Presión a Valor P1 13,5'), grid, true, region).miss.length).toBeGreaterThan(0);
  });
});

describe('exportador a Word: ayuda de la IA', () => {
  it('lee las definiciones enteras, una a una, solo las pedidas', () => {
    const answer = '<think>\\newcommand{\\foo}{mal}</think>Claro:\n```latex\n\\newcommand{\\foo}[1]\n{\\textbf{#1}\n}\n\\newcommand{\\otra}{x}\n\\newcommand{\\bucle}{\\bucle}\n\\newenvironment{caja}{\\par}{\\par}\n\\newcommand{\\rota}{\\textbf{a\n```';
    expect(parseDefinitions(answer, new Set(['foo', 'bucle', 'rota', 'env:caja']))).toEqual([
      '\\renewcommand{\\foo}[1]{\\textbf{#1}\n}', '\\renewenvironment{caja}{\\par}{\\par}',
    ]);
  });

  it('lee las correcciones aunque vengan con adornos', () => {
    const items = [{ id: 'T1', key: 't', kind: 'T', body: 'x' }, { id: 'M2', key: 'm', kind: 'M', body: 'y' }];
    expect(parseFixes('## **T1**\n```latex\n\\begin{tabular}{l@{}r}\na & b \\\\\n\\end{tabular}\n```\n### M2\n$$\\frac{1}{2}$$\n### M9\nz', items))
      .toEqual({ t: 'a & b \\\\', m: '\\frac{1}{2}' });
  });

  const doc = () => project(article('Con \\raro{esto} y \\nada.'), { review: true });
  it('aplica lo que propone y lo comprueba', async () => {
    const { r } = await doc();
    expect(r.unknown.map((u) => u.name).sort()).toEqual(['nada', 'raro']);
    const out = await improveWithAi(r, { ask: async () => '\\newcommand{\\raro}[1]{\\textit{#1}}\n\\newcommand{\\nada}{}' });
    expect(out.unknown).toEqual([]);
    expect(unzip(out.bytes, 'word/document.xml')).toMatch(/<w:i\/>.*?esto/);
  });

  it('si falla o contesta vacío, queda la conversión y un aviso', async () => {
    const { r } = await doc();
    for (const ask of [async () => { throw new Error('401: no key'); }, async () => '']) {
      const out = await improveWithAi(r, { ask });
      expect(out.bytes).toBe(r.bytes);
      expect(out.warnings.join(' ')).toMatch(/La IA no pudo terminar/);
    }
  });

  it('se queda solo con las correcciones que mejoran, y las comprueba', async () => {
    const made = (fixes = {}) => ({
      bytes: fixes, unknown: [], warnings: [],
      review: { math: ['a', 'b'].map((tex) => ({ tex, shown: tex, miss: fixes[`m\u0000${tex}`] === 'bien' ? [] : ['no coincide'] })), tables: [], bib: [] },
      redo: async (o) => made(o.fixes),
    });
    const out = await improveWithAi(made(), { ask: async (_, q) => (/### M1[^\n]*\nLaTeX:\n\s+a/.test(q) ? '### M1\nbien\n### M2\nmal' : '### M1\nmal') });
    expect(out.bytes).toEqual({ 'm\u0000a': 'bien' });
    expect(out.warnings.join(' ')).toContain('corrigió 1 de 2');
  });

  it('se puede cancelar mientras pregunta', async () => {
    const { r } = await doc();
    const c = new AbortController();
    await expect(improveWithAi(r, { signal: c.signal, ask: async () => { c.abort(); return ''; } })).rejects.toMatchObject({ cancelled: true });
  });
});

describe('exportador a Word: clases y paquetes con órdenes propias', () => {
  it('una carta, un examen y un currículum no pierden texto', async () => {
    const doc = (cls, body, pre = '') => ({ '/w/doc.tex': `\\documentclass{${cls}}\n${pre}\n\\begin{document}\n${body}\n\\end{document}\n` });
    const carta = await project(doc('letter', '\\begin{letter}{Ayuntamiento}\\opening{Estimados:}Va el informe.\\closing{Atentamente,}\\cc{Archivo}\\end{letter}', '\\signature{Ana Ruiz}'));
    for (const t of ['Ayuntamiento', 'Estimados:', 'Va el informe.', 'Atentamente,', 'Ana Ruiz', 'Archivo']) expect(carta.text).toContain(t);
    const examen = await project(doc('exam', '\\begin{questions}\\question[2] Fuerza\\begin{choices}\\choice Julio\\CorrectChoice Newton\\end{choices}\\question Peso\\begin{parts}\\part[1] Masa\\end{parts}\\end{questions}', '\\pointname{ puntos}'));
    expect(examen.text).toContain('(2 puntos) Fuerza');
    expect(examen.text).toContain('(1 puntos) Masa');
    expect(examen.text).toMatch(/Julio.*Newton/);
    const cv = await project(doc('moderncv', '\\makecvtitle\\section{Trabajo}\\cventry{2015}{Jefa}{Lorem}{Tenerife}{}{Obras.}\\cvitem{Idioma}{Inglés}', '\\name{Ana}{Ruiz}'));
    for (const t of ['Ana Ruiz', '2015', 'Jefa', 'Lorem, Tenerife', 'Obras.', 'Inglés']) expect(cv.text).toContain(t);
    for (const x of [carta, examen, cv]) expect(x.r.unknown).toEqual([]);
  });

  it('las abreviaturas de physics se escriben enteras', () => {
    expect(physics('\\norm{T}+\\abs{x}')).toBe('\\left\\lVert T\\right\\rVert +\\left|x\\right|');
    expect(physics('\\dv[2]{y}{x}')).toBe('\\frac{\\mathrm{d}^{2}y}{\\mathrm{d}x^{2}}');
    expect(physics('\\qty(a)\\qty{5}{m}')).toBe('\\left(a\\right)\\qty{5}{m}');
  });

  it('el texto dentro de una fórmula cumple el esquema de Word', () => {
    expect(latexToOmml('x\\text{ si }y')).toMatch(/<m:rPr><m:nor\/><\/m:rPr>/);
    expect(latexToOmml('\\xrightarrow[n]{}')).not.toMatch(/<m:lim><\/m:lim>/);
  });

  it('una figura con texto alrededor sigue teniéndolo', async () => {
    const { xml } = await project(article('\\begin{wrapfigure}{r}{5cm}Dibujo\\caption{Uno}\\end{wrapfigure}\nTexto que rodea.', '\\usepackage{wrapfig}'));
    expect(xml).toMatch(/<w:tblpPr[^>]*w:tblpXSpec="right"/);
  });
});

describe('exportador a Word: lo que se lee del PDF y del .aux', () => {
  it('los acentos sueltos de un documento sin T1 vuelven a su letra', () => {
    const it2 = (str, x, w) => ({ str, x, y: 10, w, size: 10, ems: null });
    const items = [it2('Direcci´', 0, 40), it2('on', 34, 10), it2('Espa˜na', 60, 40), it2('´', 110, 5), it2('ı', 111, 3)];
    joinAccents(items);
    expect(items.map((i) => i.str)).toEqual(['Direcci', 'ón', 'España', 'í']);
  });

  it('un índice con la página en una orden de babel', () => {
    const [e] = parseContents('\\contentsline {section}{\\numberline {1}Uno}{\\es@scroman {iii}}{}');
    expect(e.num).toBe('1');
    expect(e.page).toBe('iii');
  });
});

describe('exportador a Word: documentos rotos', () => {
  it('una orden redefinida con su copia guardada no lo cuelga', async () => {
    const { text } = await project(article('\\textbf{Hola}', '\\let\\viejo\\textbf\\renewcommand{\\textbf}[1]{\\viejo{#1}!}'));
    expect(text).toContain('Hola!');
  });

  it('vacío, a medias o cortado en cualquier sitio: sale un .docx', async () => {
    const full = '\\section{Uno}\\begin{itemize}\\item a $x^2$\\item[b] c\\end{itemize}\\begin{table}\\caption{T}\\begin{tabular}{|l|p{2cm}|}a&b\\\\\\hline\\multicolumn{2}{c}{z}\\end{tabular}\\end{table}\\begin{align}a&=b\\\\c&=\\frac{1}{2}\\end{align}\\footnote{n}\\verb|x|';
    const cuts = ['', '\\', '{', '}}}', '$', '\\begin{', ...Array.from({ length: 40 }, (_, i) => full.slice(0, (i * 7) % full.length)), ...Array.from({ length: 40 }, (_, i) => full.slice((i * 11) % full.length))];
    for (const c of cuts) {
      const { xml } = await project(article(c));
      expect(xml, c).toMatch(/<\/w:document>$/);
    }
  }, 60000); // 86 documents: more than the default 5 s on a slow machine

  it('un texto estropeado no rompe la exportación: entornos con signos raros, llaves de más, figure* en una celda', async () => {
    const open = (body, cls = 'article') => exportDocx({
      io: { readText: async (p) => (p === '/w/d.tex' ? `\\documentclass[twocolumn]{${cls}}\\begin{document}${body}\\end{document}` : null), readBinary: async () => null },
      work: '/w', root: 'd.tex', stem: 'd', project: '/w', options: {},
    });
    for (const body of [
      '\\begin{en[umerate}a\\end{en[umerate}', '\\begin{(}x\\end{(}',
      '\\textbf{a}} b} \\begin{tabular}{|l|l|}a}} & b\\\\ \\hline c & d\\end{tabular} final',
      '\\begin{tabular}{l}\\begin{figure*}x\\end{figure*}\\end{tabular}', '\\constructor \\toString{b}\\begin{constructor}c\\end{constructor}',
    ]) {
      const xml = unzip((await open(body)).bytes, 'word/document.xml');
      expect(xml, body).toContain('</w:document>');
      expect(xml).not.toMatch(/undefined|NaN|gridCol w:w="-/);
    }
  });
});
