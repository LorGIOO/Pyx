// @vitest-environment jsdom
// The tools of an assistant (js/mcp/tools.js) on the real editor, called the
// way models really call them: with mistakes.
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';

const disk = vi.hoisted(() => new Map());
vi.mock('../js/core/platform.js', async (orig) => ({
  ...(await orig()),
  pathExists: async (p) => disk.has(p),
  readTextFile: async (p) => { if (!disk.has(p)) throw new Error('no existe'); return disk.get(p); },
  readBinaryFile: async (p) => new TextEncoder().encode(disk.get(p)),
  messageDialog: async () => { throw new Error('una IA no abre ventanas a la persona'); },
}));

let state, setup, callTool;
const DOC = '\\section{Uno}\n\nEl muro mide 3 m.   \nY pesa 5 kN.\n\n%#python\nF = 3\n%#end\nEl muro mide 3 m.\n';
const doc = () => setup.getDocContent(1);
const say = async (name, args, who) => (await callTool(name, args, who))[0].text;
const edit = (old_text, new_text, more) => say('edit_document', { old_text, new_text, ...more }, 'Claude');

beforeAll(async () => {
  if (!Range.prototype.getClientRects) Range.prototype.getClientRects = () => [];
  ({ state } = await import('../js/core/state.js'));
  setup = await import('../js/editor/setup.js');
  ({ callTool } = await import('../js/mcp/tools.js'));
  setup.mountPane(1, document.body.appendChild(document.createElement('div')));
});
beforeEach(() => {
  setup.disposeDoc(1);
  state.documents.splice(0, state.documents.length, { id: 1, fileName: 'a.tex', path: '/p/a.tex', modified: false });
  state.activeIndex = 0;
  setup.registerDoc(1, DOC);
  disk.clear();
  disk.set('/p/a.tex', DOC);
});

describe('edit_document', () => {
  it('finds a sentence the document breaks into lines, and not across paragraphs', async () => {
    setup.disposeDoc(1);
    setup.registerDoc(1, 'Cumple. Queda por\n  comprobar la flecha.\n\nFin.\n');
    await edit('Queda por comprobar la flecha.', 'La flecha es admisible.');
    expect(doc()).toBe('Cumple. La flecha es admisible.\n\nFin.\n');
    await expect(edit('admisible. Fin.', 'x')).rejects.toThrow(/no aparece/);
  });

  it('changes the exact text, and marks it with who did it', async () => {
    expect(await edit('Y pesa 5 kN.', 'Y pesa 6 kN.')).toContain('    3  El muro mide 3 m.   \n    4  Y pesa 6 kN.\n    5  ');
    expect(doc()).toBe(DOC.replace('5 kN', '6 kN'));
    expect(setup.aiStateOf(1).marks).toMatchObject([{ name: 'Claude', del: 'Y pesa 5 kN.' }]);
    setup.revertAi(1);
    expect(doc()).toBe(DOC);
  });
  it('two assistants at once: each change carries its own name', async () => {
    await Promise.all([callTool('edit_document', { old_text: 'pesa', new_text: 'PESA' }, 'Claude'), callTool('edit_document', { old_text: 'F = 3', new_text: 'F = 4' }, 'Codex')]);
    expect(setup.aiStateOf(1).marks.map((m) => m.name)).toEqual(['Claude', 'Codex']);
  });
  it('forgives what models copy badly: spaces at the end, line numbers, Windows line ends', async () => {
    await edit('mide 3 m.\nY pesa 5 kN.', 'x').catch(() => {});
    await edit('El muro mide 3 m.\r\nY pesa 5 kN.', 'A\r\nB');
    expect(doc()).toContain('\n\nA\nB\n\n%#python');
    await edit('    7  F = 3\n    8  %#end', '    7  F = 9\n    8  %#end');
    expect(doc()).toContain('%#python\nF = 9\n%#end');
  });
  it('forgives blank lines left out and line breaks written as \\n, but not LaTeX that looks like one', async () => {
    await edit('\\section{Uno}\nEl muro mide 3 m.\\n', '\\section{Uno}\\nEl dique, con $\\nu$.');
    expect(doc()).toMatch(/^\\section\{Uno\}\nEl dique, con \$\\nu\$\.\nY pesa/);
  });
  it('LaTeX that lost its bar in the JSON gets it back', async () => {
    await edit('Y pesa 5 kN.', '\begin{center}\textbf{5} $\frac{1}{2}$ \ref{a}\newpage\n\tab');
    expect(doc()).toContain('\\begin{center}\\textbf{5} $\\frac{1}{2}$ \\ref{a}\\newpage');
    expect(doc()).toContain('\n\tab');
  });
  it('does not let \\py{} into a cell', async () => {
    await expect(edit('F = 3', 'F = \\py{F}')).rejects.toThrow(/no va dentro/);
    await edit('F = 3', "F = 3\ns = r'\\py{F}'"); // a text about it is fine
  });
  it('says what is wrong instead of guessing', async () => {
    await expect(edit('mide 3 m', 'x')).rejects.toThrow(/2 veces/);
    await expect(edit('no está', 'x')).rejects.toThrow(/no aparece/);
    await expect(edit('Y pesa 5 kN.\nInventado', 'x')).rejects.toThrow(/está en la 4/);
    await expect(edit('', 'x')).rejects.toThrow(/vacío/);
    await expect(edit('pesa', 'pesa')).rejects.toThrow(/iguales/);
    await expect(say('edit_document', { old_text: 'a' })).rejects.toThrow(/falta «new_text»/);
    await expect(edit('a', 'b', { path: '/p/no.tex' })).rejects.toThrow(/No existe/);
    await expect(edit('a', 'b', { path: '/p/datos.xlsx' })).rejects.toThrow(/read_excel/);
    expect(doc()).toBe(DOC);
  });
  it('replace_all, also written as text; and deleting', async () => {
    await edit('El muro', 'La losa', { replace_all: 'true' });
    expect(doc().match(/La losa/g)).toHaveLength(2);
    await edit('Y pesa 5 kN.\n', '');
    expect(doc()).not.toContain('pesa');
  });
});

describe('the others', () => {
  it('read_document: any range answers something', async () => {
    expect(await say('read_document', { from_line: '3', to_line: 4 })).toBe('    3  El muro mide 3 m.   \n    4  Y pesa 5 kN.');
    expect(await say('read_document', { from_line: 500 })).toMatch(/^ +\d+ {2}$/);
    expect(await say('read_document', { from_line: 4, to_line: 1 })).toContain('pesa');
    await expect(say('read_document', { from_line: 'tres' })).rejects.toThrow(/número/);
  });
  it('write_document marks only what changes, whatever its line ends', async () => {
    await callTool('write_document', { path: '/p/a.tex', text: DOC.replace('5 kN', '7 kN').replace(/\n/g, '\r\n') }, 'IA');
    expect(doc()).toBe(DOC.replace('5 kN', '7 kN'));
    expect(setup.aiStateOf(1).marks).toHaveLength(1);
    await expect(say('write_document', { path: '/p/x.xlsx', text: 'a' })).rejects.toThrow(/no es un archivo de texto/);
  });
  it('save_document never says «saved» when it was not', async () => {
    // a .tex with cells has to become a .pltx: only the person can say where
    await expect(say('save_document')).rejects.toThrow(/No se ha guardado/);
  });
  it('pyx_context: the selection, the cell and the section', async () => {
    const v = setup.getViewOfDoc(1);
    if (v) v.dispatch({ selection: { anchor: DOC.indexOf('F = 3'), head: DOC.indexOf('F = 3') + 5 } });
    const ctx = JSON.parse(await say('pyx_context'));
    expect(ctx.active.path).toBe('/p/a.tex');
    if (v) expect(ctx).toMatchObject({ selection: { fromLine: 7, text: 'F = 3' }, section: { title: 'Uno' }, cell: { index: 1 } });
  });
  it('without a document nor a project, reasons and not crashes', async () => {
    state.documents.splice(0, state.documents.length);
    for (const [name, args] of [['read_document'], ['edit_document', { old_text: 'a', new_text: 'b' }], ['save_document'], ['compile'], ['list_cells'], ['point_at', { line: 1 }], ['list_files', {}]]) {
      await expect(callTool(name, args), name).rejects.toThrow(/documento activo|proyecto abierto/);
    }
    expect(JSON.parse(await say('pyx_context')).active).toBeUndefined();
    expect(await say('get_problems')).toMatch(/Sin errores/);
    expect(await say('get_log')).toMatch(/No hay registro/);
  });
});
