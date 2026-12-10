import { describe, it, expect } from 'vitest';
import { EditorState, Transaction } from '@codemirror/state';
import { aiMarks, aiField, aiEdit, aiClear, aiAnnotation, revertChanges } from '../js/editor/ai-marks.js';
import { diffChanges } from '../js/ai/diff.js';

const info = { name: 'Claude', color: '#d97757' };
const mk = (doc) => EditorState.create({ doc, extensions: [aiMarks] });
const ai = (st, changes) => st.update({ changes, effects: aiEdit.of({ info }), annotations: [aiAnnotation.of(true), Transaction.addToHistory.of(false)] }).state;
const apply = (a, ch) => { let s = a; for (const c of [...ch].sort((x, y) => y.from - x.from)) s = s.slice(0, c.from) + c.insert + s.slice(c.to); return s; };

describe('AI marks', () => {
  it('marks an insertion and puts the caret after it', () => {
    const st = ai(mk('hola mundo'), { from: 5, to: 10, insert: 'Pyx' });
    const { marks, caret } = st.field(aiField);
    expect(st.doc.toString()).toBe('hola Pyx');
    expect(marks).toHaveLength(1);
    expect(marks[0]).toMatchObject({ from: 5, to: 8, del: 'mundo', name: 'Claude' });
    expect(caret.pos).toBe(8);
  });
  it('follows the person typing before the mark', () => {
    let st = ai(mk('abc def'), { from: 4, to: 7, insert: 'XYZ' });
    st = st.update({ changes: { from: 0, insert: '>> ' } }).state;
    const m = st.field(aiField).marks[0];
    expect(st.doc.sliceString(m.from, m.to)).toBe('XYZ');
  });
  it('merges a second AI change touching the first and reverts to the original', () => {
    let st = ai(mk('uno dos tres'), { from: 4, to: 7, insert: 'DOS' });
    st = ai(st, { from: 4, to: 7, insert: 'dos y medio' });
    const ms = st.field(aiField).marks;
    expect(ms).toHaveLength(1);
    expect(ms[0].del).toBe('dos');
    st = st.update({ changes: revertChanges(ms), effects: aiClear.of({ ids: ms.map((m) => m.id) }) }).state;
    expect(st.doc.toString()).toBe('uno dos tres');
    expect(st.field(aiField).marks).toHaveLength(0);
  });
  it('drops a mark when the AI puts the same text back', () => {
    let st = ai(mk('aaa'), { from: 0, to: 3, insert: 'bbb' });
    st = ai(st, { from: 0, to: 3, insert: 'aaa' });
    expect(st.field(aiField).marks).toHaveLength(0);
  });
  it('deletion leaves an empty mark with the old text', () => {
    const st = ai(mk('a\nb\nc\n'), { from: 2, to: 4, insert: '' });
    expect(st.field(aiField).marks[0]).toMatchObject({ from: 2, to: 2, del: 'b\n' });
  });
});

describe('diffChanges', () => {
  const cases = [
    ['a\nb\nc\n', 'a\nB\nc\n'],
    ['a\nb\nc', 'a\nb\nc\nd'],
    ['x\ny\nz\n', 'w\nx\nz\nq\n'],
    ['', 'nuevo\n'],
    ['todo\n', ''],
    ['l1\nl2\nl3\nl4\nl5\n', 'l1\nX\nl3\nl4\nY\nl5\n'],
    ['sin salto', 'sin salto al final'],
  ];
  for (const [a, b] of cases) {
    it(JSON.stringify([a, b]), () => {
      const ch = diffChanges(a, b);
      expect(apply(a, ch)).toBe(b);
    });
  }
  it('only the lines that change', () => {
    const ch = diffChanges('l1\nl2\nl3\nl4\nl5\n', 'l1\nX\nl3\nl4\nY\nl5\n');
    expect(ch).toHaveLength(2);
  });
});
