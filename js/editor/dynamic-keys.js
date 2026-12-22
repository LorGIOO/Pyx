// The app's shortcuts while the editor has the keyboard. They are looked up in
// keysStore.js on every keypress, so a change in Configuración → Atajos works
// at once, and they run ahead of CodeMirror's own keys: a combination the user
// gives to a tool does that and nothing else.

import { Prec } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { comboFromEvent, findAction, runAction } from '../solid/stores/keysStore.js';
import { parseCells, cellAtLine } from './cell-parse.js';

const inCell = (view) => cellAtLine(parseCells(view.state), view.state.doc.lineAt(view.state.selection.main.head).number);

export const dynamicKeys = Prec.highest(
  EditorView.domEventHandlers({
    keydown(e, view) {
      const combo = comboFromEvent(e);
      const action = findAction(combo);
      if (!action || (action.native && combo === action.def)) return false;
      // LaTeX has no place in Python code. False from the tool: not here
      // (Shift+Enter outside a cell is a line break).
      if ((action.tex && inCell(view)) || !runAction(action.id, action.editor ? view : undefined)) return false;
      e.preventDefault();
      // The window listener (main.jsx) must not run it a second time.
      e.stopPropagation();
      return true;
    },
  })
);
