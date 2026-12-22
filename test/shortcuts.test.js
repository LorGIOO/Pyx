// @vitest-environment jsdom
// The tools and their shortcuts: every one does something, no two share a
// combination, and rebinding one works while the editor has the keyboard.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';

vi.mock('pdfjs-dist', () => ({ GlobalWorkerOptions: {}, version: '0' }));

let K, dynamicKeys;
beforeAll(async () => {
  await import('../js/solid/tools.js');
  K = await import('../js/solid/stores/keysStore.js');
  ({ dynamicKeys } = await import('../js/editor/dynamic-keys.js'));
});
afterEach(() => K.resetAllCombos());

const key = (k, mods = {}) => new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...mods });

describe('the list of tools', () => {
  it('gives every tool something to do, and every handler a place in the list', () => {
    expect(K.KEY_ACTIONS.map((a) => a.id).sort()).toEqual(Object.keys(K.HANDLERS).sort());
  });
  it('has no repeated id or default shortcut, and a name for each tool', () => {
    const ids = K.KEY_ACTIONS.map((a) => a.id);
    expect(ids.filter((x, i) => ids.indexOf(x) !== i)).toEqual([]);
    const defs = K.KEY_ACTIONS.map((a) => a.def).filter(Boolean);
    expect(defs.filter((x, i) => defs.indexOf(x) !== i)).toEqual([]);
    expect(K.KEY_ACTIONS.filter((a) => !K.actionLabel(a) || K.actionLabel(a).includes('undefined'))).toEqual([]);
  });
  it('finds a tool by its name without accents, or by its shortcut', () => {
    expect(K.searchActions('seccion').some((a) => a.def === 'Ctrl+1')).toBe(true);
    expect(K.searchActions('ctrl+b').map((a) => a.id)).toContain('format.bold');
  });
});

describe('reading a key', () => {
  it('never takes a key that writes or moves the cursor', () => {
    for (const k of ['a', 'Ñ', ' ', 'Enter', 'Tab', 'ArrowUp', 'Delete', 'Dead']) expect(K.comboFromEvent(key(k))).toBe(null);
    expect(K.comboFromEvent(key('A', { shiftKey: true }))).toBe(null);
    expect(K.comboFromEvent(key('@', { ctrlKey: true, altKey: true }))).toBe(null); // AltGr
    expect(K.comboFromEvent(key('1', { altKey: true, code: 'Numpad1' }))).toBe(null); // Alt code
  });
  it('reads the digit under Alt+Shift, function keys and Shift+Enter', () => {
    expect(K.comboFromEvent(key('!', { altKey: true, shiftKey: true, code: 'Digit1' }))).toBe('Alt+Shift+1');
    expect(K.comboFromEvent(key('F2'))).toBe('F2');
    expect(K.comboFromEvent(key('Enter', { shiftKey: true }))).toBe('Shift+Enter');
  });
});

describe('rebinding', () => {
  it('moves the combination from the tool that had it', () => {
    expect(K.setCombo('format.strike', 'Ctrl+B').map((a) => a.id)).toEqual(['format.bold']);
    expect(K.findAction('Ctrl+B').id).toBe('format.strike');
    expect(K.comboOf('format.bold')).toBe('');
  });
  it('lets a choice of the user win over a default of a newer version', () => {
    const section = K.findAction('Ctrl+1').id;
    K.setCombo('view.zen', 'Ctrl+1');
    K.resetCombo(section); // as if that default had just arrived
    expect(K.findAction('Ctrl+1').id).toBe('view.zen');
  });
});

describe('in the editor', () => {
  const press = (doc, at, event) => {
    const seen = vi.fn();
    const real = { ...K.HANDLERS };
    for (const id of Object.keys(real)) K.HANDLERS[id] = () => { seen(id); };
    const host = document.body.appendChild(document.createElement('div'));
    const view = new EditorView({ parent: host, state: EditorState.create({ doc, selection: { anchor: at }, extensions: [dynamicKeys] }) });
    const outside = vi.fn();
    window.addEventListener('keydown', outside);
    view.contentDOM.dispatchEvent(event);
    window.removeEventListener('keydown', outside);
    view.destroy();
    host.remove();
    Object.assign(K.HANDLERS, real);
    return { ran: seen.mock.calls.map((c) => c[0]), reachedWindow: outside.mock.calls.length > 0 };
  };
  it('runs the tool once, at the live combination', () => {
    K.setCombo('format.bold', 'Alt+F');
    expect(press('hola', 2, key('f', { altKey: true }))).toEqual({ ran: ['format.bold'], reachedWindow: false });
    expect(press('hola', 2, key('b', { ctrlKey: true })).ran).toEqual([]);
  });
  it('writes no LaTeX inside a Python cell', () => {
    const doc = '%#python\nx = 1\n%#end\n';
    expect(press(doc, 11, key('b', { ctrlKey: true })).ran).toEqual([]);
    expect(press(doc, 11, key('t', { ctrlKey: true })).ran).toEqual(['edit.comment']);
  });
  it('leaves copy and paste to the browser on their own shortcut', () => {
    expect(press('hola', 2, key('v', { ctrlKey: true })).ran).toEqual([]);
    K.setCombo('edit.paste', 'F9');
    expect(press('hola', 2, key('F9')).ran).toEqual(['edit.paste']);
  });
});
