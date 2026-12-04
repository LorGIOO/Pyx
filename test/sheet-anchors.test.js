import { describe, it, expect } from 'vitest';
import { applyAnchorEdits, rewriteFile } from '../js/compile/sheet-anchors.js';

describe('a \\celda that follows its cell', () => {
  const text = 'a \\celda{E44} b \\cell[hoja=Datos]{Datos!$B$4:C4} c \\celdaif{E44}{>1}{x}{y}';
  it('rewrites only the address, keeping options and the rest', () => {
    const s1 = text.indexOf('\\celda{'), s2 = text.indexOf('\\cell['), s3 = text.indexOf('\\celdaif');
    const r = applyAnchorEdits(text, [{ start: s1, to: 'F44' }, { start: s2, to: 'Datos!$C$5:D5' }, { start: s3, to: 'F44' }]);
    expect(r.text).toBe('a \\celda{F44} b \\cell[hoja=Datos]{Datos!$C$5:D5} c \\celdaif{F44}{>1}{x}{y}');
  });
  it('a closed .tex is rewritten only if it still says what the compile read', async () => {
    let disk = 'x \\celda{E4}';
    const io = { content: 'x \\celda{E4}', view: null, isPltx: false, readTextFile: async () => disk, writeTextFile: async (_, t) => { disk = t; } };
    expect(await rewriteFile('a.tex', [{ start: 2, to: 'E5' }], io)).toBe(true);
    expect(disk).toBe('x \\celda{E5}');
    expect(await rewriteFile('a.tex', [{ start: 2, to: 'E6' }], io)).toBe(false); // the disk moved on
  });
});
