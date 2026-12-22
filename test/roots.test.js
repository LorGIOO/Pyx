// Which root a file of a project compiles, and whose PDF stays on screen
// while it is in front (compile/roots.js).
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';

const fs = new Map();
vi.mock('../js/core/platform.js', () => ({
  readDir: async (dir) => [...fs.keys()].filter((p) => p.slice(0, p.lastIndexOf('/')) === dir)
    .map((path) => ({ path, name: path.split('/').pop(), is_dir: false })),
  pathExists: async (p) => fs.has(p),
  fileStamps: async (ps) => ps.map((p) => ({ mtime: 1, size: (fs.get(p) || '').length })),
  readSources: async (ps) => ps.map((p) => fs.get(p) ?? null),
  readTextFile: async (p) => { if (!fs.has(p)) throw new Error('no existe'); return fs.get(p); },
  pltxRead: async () => ({ is_zip: false }),
  openFolderDialog: vi.fn(),
}));
vi.mock('../js/editor/setup.js', () => ({ getDocContent: (id) => open.get(id) }));
const open = new Map();

const { resolveRootPath, viewerRootPath, usedNames } = await import('../js/compile/roots.js');
const { C } = await import('../js/compile/compile-state.js');
const { state } = await import('../js/core/state.js');

let id = 0;
const doc = (path) => ({ id: ++id, path });
const root = (path) => resolveRootPath(doc(path), fs.get(path));
const viewer = (path) => viewerRootPath(doc(path), fs.get(path));

const MAIN = '/p/1. Main/_Preámbulo.pltx';
beforeEach(() => {
  fs.clear(); open.clear(); C.project = null; state.documents = [];
  fs.set(MAIN, '\\documentclass{article}\n\\usepackage[a,\nb]{memoria}\n\\addbibresource{../refs/refs.bib}\n\\begin{document}\\input{../caps/uno}\\includegraphics[width=1cm]{../figs/plano.pdf}\\end{document}');
  fs.set('/p/1. Main/memoria.sty', '% \\documentclass{x}\n\\RequirePackage{xcolor, colores}');
  fs.set('/p/1. Main/colores.sty', '\\definecolor{a}{rgb}{1,0,0}');
  fs.set('/p/1. Main/suelto.sty', '% nadie lo usa');
  fs.set('/p/caps/uno.tex', 'Texto \\input{../figs/viga.tikz}');
  fs.set('/p/figs/viga.tikz', '\\begin{tikzpicture}\\end{tikzpicture}');
  fs.set('/p/figs/plano.tex', '\\documentclass{standalone}\\begin{document}x\\end{document}');
  fs.set('/p/refs/refs.bib', '@book{a}');
  fs.set('/otro/informe.tex', '\\documentclass{article}\\begin{document}y\\end{document}');
  fs.set('/otro/notas.tex', 'suelto');
});
const project = () => { C.project = { root: MAIN, files: [MAIN, '/p/caps/uno.tex'] }; };

describe('la raíz de un archivo del proyecto', () => {
  it('encuentra el documento que usa un .sty, también a través de otro .sty', async () => {
    expect(await root('/p/1. Main/memoria.sty')).toBe(MAIN);
    expect(await root('/p/1. Main/colores.sty')).toBe(MAIN);
  });

  it('con el proyecto en pantalla, llega a las carpetas hermanas', async () => {
    project();
    expect(await root('/p/refs/refs.bib')).toBe(MAIN);
    expect(await root('/p/figs/viga.tikz')).toBe(MAIN);
    expect(await root('/p/1. Main/suelto.sty')).toBe(MAIN);
  });

  it('una línea comentada no cuenta, ni un nombre que solo se parece', () => {
    expect([...usedNames('% \\input{uno}\n10\\% \\input{caps/dos.tex}\\subimport{a/}{tres}')]).toEqual(['dos.tex', 'tres']);
  });

  it('lee el editor, no el disco, cuando el documento está abierto', async () => {
    fs.set('/q/main.tex', '\\documentclass{article}');
    fs.set('/q/estilo.sty', '');
    state.documents = [{ id: 900, path: '/q/main.tex' }];
    open.set(900, '\\documentclass{article}\\usepackage{estilo}');
    expect(await root('/q/estilo.sty')).toBe('/q/main.tex');
  });
});

describe('el PDF que se queda en el visor', () => {
  it('sigue con los archivos del proyecto, aunque tengan su propio \\documentclass', async () => {
    project();
    for (const p of ['/p/1. Main/memoria.sty', '/p/refs/refs.bib', '/p/figs/viga.tikz', '/p/figs/plano.tex', '/p/caps/uno.tex']) {
      expect(await viewer(p), p).toBe(MAIN);
    }
    // …pero compilar el dibujo compila el dibujo.
    expect(await root('/p/figs/plano.tex')).toBe('/p/figs/plano.tex');
  });

  it('cambia al pasar a otro proyecto o a otro documento de la misma carpeta', async () => {
    project();
    fs.set('/p/1. Main/otra.tex', '\\documentclass{article}');
    for (const p of ['/otro/informe.tex', '/otro/notas.tex', '/p/1. Main/otra.tex']) expect(await viewer(p), p).toBe(p);
  });
});
