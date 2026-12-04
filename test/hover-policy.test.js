// @vitest-environment jsdom
// When the editor's hover boxes may open (js/editor/hover-policy.js).
import { describe, it, expect, beforeEach } from 'vitest';
import { EditorState } from '@codemirror/state';
import { hoverAllowed, sideAwayFromCaret, _hoverState as st } from '../js/editor/hover-policy.js';
import { general } from '../js/solid/stores/settingsStore.js';

const view = (doc, head) => ({ state: EditorState.create({ doc, selection: { anchor: head } }) });

describe('carteles al pasar el ratón', () => {
  beforeEach(() => { general.hoverMode = 'auto'; Object.assign(st, { lastKey: 0, moved: true, ctrl: false, buttons: 0 }); });

  it('no salen mientras se escribe ni con el ratón quieto tras escribir', () => {
    expect(hoverAllowed()).toBe(true);
    st.lastKey = Date.now();
    expect(hoverAllowed()).toBe(false);      // just typed
    st.lastKey = Date.now() - 5000; st.moved = false;
    expect(hoverAllowed()).toBe(false);      // the text moved under a parked pointer
    st.moved = true;
    expect(hoverAllowed()).toBe(true);
    st.buttons = 1;
    expect(hoverAllowed()).toBe(false);      // selecting with the mouse
  });

  it('modos: solo con Ctrl, nunca', () => {
    general.hoverMode = 'ctrl';
    expect(hoverAllowed()).toBe(false);
    st.ctrl = true;
    expect(hoverAllowed()).toBe(true);
    general.hoverMode = 'off';
    expect(hoverAllowed()).toBe(false);
  });

  it('se abre hacia el lado contrario a la línea del cursor', () => {
    const doc = 'uno\ndos\ntres\ncuatro';
    expect(sideAwayFromCaret(view(doc, 14), 5)).toBe(true);   // cursor below → above
    expect(sideAwayFromCaret(view(doc, 1), 9)).toBe(false);   // cursor above → below
  });
});
