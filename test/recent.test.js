// @vitest-environment jsdom
// The File menu's list of recent documents and folders.
import { beforeEach, expect, it, vi } from 'vitest';

let R, S;
beforeEach(async () => {
  localStorage.clear();
  vi.resetModules();
  S = await import('../js/solid/stores/settingsStore.js');
  R = await import('../js/solid/stores/recentStore.js');
});
const paths = () => R.recent().map((r) => r.path);

it('keeps each document once, the latest first, and leaves out styles and data', () => {
  R.addRecent('C:\\p\\a.pltx');
  R.addRecent('C:\\p\\b.tex');
  R.addRecent('C:\\p\\memoria.sty');
  R.addRecent('C:\\p', true);
  R.addRecent('C:/p/a.pltx');
  expect(paths()).toEqual(['C:/p/a.pltx', 'C:\\p', 'C:\\p\\b.tex']);
  R.forgetRecent('C:\\p\\a.pltx');
  expect(paths()).toEqual(['C:\\p', 'C:\\p\\b.tex']);
});

it('writes nothing down when Pyx starts from scratch', () => {
  R.addRecent('/p/a.tex');
  expect(localStorage.getItem(S.RECENT_KEY)).toContain('a.tex');
  S.setGeneral({ restoreSession: false });
  S.forgetSession();
  R.addRecent('/p/b.tex');
  expect(localStorage.getItem(S.RECENT_KEY)).toBe(null);
});

it('survives a damaged list', async () => {
  localStorage.setItem(S.RECENT_KEY, '{"x":');
  vi.resetModules();
  expect((await import('../js/solid/stores/recentStore.js')).recent()).toEqual([]);
});
