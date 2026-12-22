// @vitest-environment jsdom
// «Historial»: the before / after of a change, the timeline, and putting ONE
// file back without touching the others or losing what it says now. (What is
// recorded, and when, is tested in src-tauri/src/history.rs.)
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { diffRows } from '../js/ai/diff.js';

const h = vi.hoisted(() => ({ disk: new Map(), texts: new Map(), versions: new Map(), log: [], yes: true }));
vi.mock('../js/core/platform.js', () => ({
  historyList: async () => [], historyText: async (p, id) => h.versions.get(`${p}#${id}`) ?? null,
  historyNote: async (p, n) => { h.log.push(['note', p, n.restored]); },
  pathExists: async (p) => h.disk.has(p), createDir: async () => {},
  writeTextFile: async (p, s) => { h.disk.set(p, s); }, pltxWrite: async (p, s) => { h.disk.set(p, s); },
  askDialog: async () => h.yes, messageDialog: async (m) => { h.log.push(['message', m]); },
}));
vi.mock('../js/editor/setup.js', () => ({
  getDocContent: (id) => h.texts.get(id),
  applyDocChanges: (id, ch) => {
    let s = h.texts.get(id);
    for (const c of [...ch].reverse()) s = s.slice(0, c.from) + c.insert + s.slice(c.to);
    h.texts.set(id, s);
  },
}));
vi.mock('../js/solid/stores/docStore.js', async () => {
  const { state } = await import('../js/core/state.js');
  return {
    openPath: async (path) => {
      if (state.documents.some((d) => d.path === path)) return;
      const id = state.documents.length + 1;
      h.texts.set(id, h.disk.get(path));
      state.documents.push({ id, path, fileName: path, modified: false });
    },
    saveDocument: async (d) => { h.disk.set(d.path, h.texts.get(d.id)); h.log.push(['save', d.path, h.texts.get(d.id)]); return true; },
    openViewerTab: () => {},
  };
});
vi.mock('../js/solid/stores/projectStore.js', () => ({ projectFolder: () => '/p' }));

const { restoreVersion, timeline } = await import('../js/solid/stores/historyStore.js');
const { state } = await import('../js/core/state.js');

beforeEach(() => {
  h.disk.clear(); h.texts.clear(); h.versions.clear(); h.log.length = 0; h.yes = true;
  state.documents.splice(0);
  h.disk.set('/p/a.sty', 'uno\nDOS\n').set('/p/b.tex', 'b\n');
  h.versions.set('/p/a.sty#1', 'uno\ndos\n');
});
const text = (c) => (c ? c.parts.map((p) => p.text).join('') : null);
const both = (rows) => rows.map((r) => (r.gap ? r.gap : [text(r.a), text(r.b), !!r.changed]));

describe('before / after', () => {
  it('sets the changed lines side by side and marks the words that differ', () => {
    const rows = diffRows('a\nla carga es 3 kN\nz\n', 'a\nla carga es 5 kN\nz\n');
    expect(both(rows)).toEqual([['a', 'a', false], ['la carga es 3 kN', 'la carga es 5 kN', true], ['z', 'z', false]]);
    expect(rows[1].a.parts.filter((p) => p.hot).map((p) => p.text)).toEqual(['3']);
    expect(rows[1].b.parts.filter((p) => p.hot).map((p) => p.text)).toEqual(['5']);
  });
  it('folds what did not change and keeps both line numbers right', () => {
    const lines = Array.from({ length: 40 }, (_, i) => `l${i + 1}`);
    const b = [...lines]; b.splice(9, 0, 'nueva'); b.splice(31, 1);
    const rows = diffRows(lines.join('\n'), b.join('\n'));
    expect(rows.filter((r) => r.gap).length).toBe(3);
    for (const r of rows) {
      if (r.a) expect(text(r.a)).toBe(lines[r.a.n - 1]);
      if (r.b) expect(text(r.b)).toBe(b[r.b.n - 1]);
    }
    const shown = rows.reduce((n, r) => n + (r.gap || (r.a ? 1 : 0)), 0);
    expect(shown).toBe(40);
  });
  it('handles empty files, equal texts and a missing last newline', () => {
    expect(diffRows('x\n', 'x\n')).toEqual([]);
    expect(both(diffRows('', 'x\ny'))).toEqual([[null, 'x', true], [null, 'y', true]]);
    expect(both(diffRows('x\n', ''))).toEqual([['x', null, true]]);
  });
});

describe('the timeline', () => {
  const v = (id, t, kind, add = 1) => ({ id, t, kind, add, by: [] });
  const list = [{ path: '/p/a.sty', versions: [v(0, 1, 'base'), v(1, 5, 'save')] }, { path: '/p/b.tex', versions: [v(0, 2, 'base', 0), v(1, 9, 'save')] }];
  it('mixes every file, newest first, without the first versions', () => {
    expect(timeline(list, null).map((c) => c.path)).toEqual(['/p/b.tex', '/p/a.sty']);
  });
  it('shows one file with its first version, unless that was an empty new file', () => {
    expect(timeline(list, '/p/a.sty').map((c) => c.v.id)).toEqual([1, 0]);
    expect(timeline(list, '/p/b.tex').map((c) => c.v.id)).toEqual([1]);
  });
});

describe('going back', () => {
  const old = { id: 1, t: 77 };
  it('changes only the chosen file', async () => {
    expect(await restoreVersion('/p/a.sty', old)).toBe(true);
    expect(h.disk.get('/p/a.sty')).toBe('uno\ndos\n');
    expect(h.disk.get('/p/b.tex')).toBe('b\n');
    expect(h.log.map((l) => l[0])).toEqual(['note', 'save']);
  });
  it('saves the unsaved text first, so it is in the history too', async () => {
    state.documents.push({ id: 5, path: '/p/a.sty', fileName: 'a.sty', modified: true });
    h.texts.set(5, 'sin guardar\n');
    await restoreVersion('/p/a.sty', old);
    expect(h.log).toEqual([['save', '/p/a.sty', 'sin guardar\n'], ['note', '/p/a.sty', 77], ['save', '/p/a.sty', 'uno\ndos\n']]);
  });
  it('brings a deleted file back', async () => {
    h.disk.delete('/p/a.sty');
    expect(await restoreVersion('/p/a.sty', old)).toBe(true);
    expect(h.disk.get('/p/a.sty')).toBe('uno\ndos\n');
  });
  it('does nothing when the person says no, or the version is gone', async () => {
    h.yes = false;
    expect(await restoreVersion('/p/a.sty', old)).toBe(false);
    expect(await restoreVersion('/p/a.sty', { id: 9, t: 1 })).toBe(false);
    expect(h.disk.get('/p/a.sty')).toBe('uno\nDOS\n');
  });
});
