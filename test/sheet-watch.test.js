// @vitest-environment jsdom
// The workbook watcher: a workbook saved from Excel asks for a compile (which
// re-anchors and rewrites every \celda), once per save, never at the first look.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const disk = new Map();
vi.mock('../js/core/platform.js', async (orig) => ({
  ...(await orig()),
  fileStamps: async (paths) => paths.map((p) => disk.get(p) || { mtime: 0, size: 0 }),
}));

const watch = await import('../js/editor/link-watch.js');
const { state } = await import('../js/core/state.js');

describe('vigilancia de libros de Excel (\\celda)', () => {
  let calls;
  beforeEach(() => {
    calls = 0;
    state.compiling = false;
    disk.set('/p/datos.xlsx', { mtime: 1, size: 100 });
    watch.startLinkWatch(() => {}, () => { calls++; });
    watch.stopLinkWatch?.();
    watch.setSheetWatch([]);
    watch.setSheetWatch(['/p/datos.xlsx']);
  });

  it('la primera mirada es la referencia: no compila', async () => {
    await watch.checkSheets();
    expect(calls).toBe(0);
    await watch.checkSheets();
    expect(calls).toBe(0);
  });

  it('guardar el libro desde Excel pide una compilación, una sola vez', async () => {
    await watch.checkSheets();
    disk.set('/p/datos.xlsx', { mtime: 2, size: 120 });
    await watch.checkSheets();
    expect(calls).toBe(1);
    await watch.checkSheets();
    expect(calls).toBe(1);
  });

  it('mientras compila no mira, y sin libros no hace nada', async () => {
    await watch.checkSheets();
    disk.set('/p/datos.xlsx', { mtime: 3, size: 120 });
    state.compiling = true;
    await watch.checkSheets();
    expect(calls).toBe(0);
    state.compiling = false;
    watch.setSheetWatch([]);
    await watch.checkSheets();
    expect(calls).toBe(0);
  });
});

describe('opción «Guardar el PDF junto al documento»', () => {
  it('existe en Configuración y viene apagada (el visor sigue igual)', async () => {
    const fs = await import('node:fs');
    expect(fs.readFileSync('js/solid/components/config-fields.jsx', 'utf8')).toMatch(/key: 'autoSavePdf', type: 'check'/);
    const src = fs.readFileSync('js/solid/stores/settingsStore.js', 'utf8');
    expect(src).toMatch(/autoSavePdf:\s*false/);
  });
});
