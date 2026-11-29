// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { EditorState, EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { latexPairs } from '../js/editor/latex-pairs.js';

function editor(doc, from, to = from) {
  const view = new EditorView({ state: EditorState.create({ doc, selection: EditorSelection.single(from, to), extensions: [latexPairs] }), parent: document.body });
  const type = (s) => { for (const ch of s) {
    const sel = view.state.selection.main;
    const handled = view.state.facet(EditorView.inputHandler).some((h) => h(view, sel.from, sel.to, ch, () => view.state.update({ changes: { from: sel.from, to: sel.to, insert: ch } })));
    if (!handled) view.dispatch({ changes: { from: sel.from, to: sel.to, insert: ch }, selection: { anchor: sel.from + 1 } });
  } };
  const text = () => view.state.doc.toString();
  const cur = () => view.state.selection.main.head;
  return { view, type, text, cur };
}

describe('brackets that always close', () => {
  it('( [ { close before letters too, and the closer steps over', () => {
    const e = editor('abc', 0);
    e.type('(');
    expect(e.text()).toBe('()abc');
    e.type('x)');
    expect(e.text()).toBe('(x)abc');
    expect(e.cur()).toBe(3);
  });
  it('\\[ gives \\]', () => {
    const e = editor('', 0);
    e.type('\\[');
    expect(e.text()).toBe('\\[\\]');
    expect(e.cur()).toBe(2);
  });
  it('a selection is wrapped by ( or $', () => {
    const e = editor('a texto b', 2, 7);
    e.type('(');
    expect(e.text()).toBe('a (texto) b');
  });
  it('a selection goes inside the command when its brace closes', () => {
    const e = editor('el texto aquí', 3, 8);
    e.type('\\textbf{');
    expect(e.text()).toBe('el \\textbf{ aquí');
    e.type('}');
    expect(e.text()).toBe('el \\textbf{texto} aquí');
    const f = editor('x = y', 0, 5);
    f.type('\\text[o]{}');
    expect(f.text()).toBe('\\text[o]{x = y}');
  });
});
