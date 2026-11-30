// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { EditorState, EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { latexPairs } from '../js/editor/latex-pairs.js';
// jsdom cannot measure text: CodeMirror's measuring pass needs these
Range.prototype.getClientRects = () => [];
Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 });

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

describe('a command picked from the list wraps the selection (TeXstudio)', () => {
  it('\\textbf from the completion list keeps the text inside', async () => {
    const { selectionSnippet } = await import('../js/editor/autocomplete.js');
    const e = editor('el texto aquí', 3, 8);
    e.type('\\textb');
    selectionSnippet('\\textbf{${1:texto}}')(e.view, null, 3, 9);
    expect(e.text()).toBe('el \\textbf{texto} aquí');
    expect(e.cur()).toBe(3 + '\\textbf{texto'.length);
  });
  it('\\textcolor: into the text argument, the colour still to fill', async () => {
    const { selectionSnippet } = await import('../js/editor/autocomplete.js');
    const e = editor('una frase', 4, 9);
    e.type('\\textc');
    selectionSnippet('\\textcolor{${1:color}}{${2:texto}}')(e.view, null, 4, 10);
    expect(e.text()).toBe('una \\textcolor{color}{frase}');
  });
  it('with no selection, the plain snippet', async () => {
    const { selectionSnippet } = await import('../js/editor/autocomplete.js');
    const e = editor('x ', 2);
    e.type('\\emp');
    selectionSnippet('\\emph{${1:texto}}')(e.view, null, 2, 6);
    expect(e.text()).toBe('x \\emph{texto}');
  });
});
