// Brackets that always close, and a selection that goes inside a command.
//
//  · ( [ { close at once, whatever comes after: «(|)». Typing the closing
//    one right before the one Pyx put skips over it; Backspace between an
//    empty pair deletes both.
//  · \[ → \[|\]   \( → \(|\)   \{ → \{|\}
//  · With text selected, ( [ { $ wrap it: «(texto)».
//  · With text selected, start a command — «\textbf{» — and the text seems
//    to go; close the brace «}» and it comes back INSIDE the command:
//    \textbf{texto}. For any command, with or without [options].

import { EditorView, keymap } from '@codemirror/view';
import { EditorSelection, Prec, StateField, StateEffect } from '@codemirror/state';

const PAIRS = { '(': ')', '[': ']', '{': '}' };
const CLOSERS = new Set([')', ']', '}']);

// The text taken from a selection by a «\» typed over it, until the brace
// that closes the command: { at: where the «\» went, text }.
const setPending = StateEffect.define();
const pending = StateField.define({
  create: () => null,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setPending)) return e.value;
    if (!v) return v;
    if (tr.docChanged) v = { ...v, at: tr.changes.mapPos(v.at) };
    // the cursor left the command being typed: forget it
    const head = tr.state.selection.main.head;
    if (head < v.at) return null;
    const typed = tr.state.doc.sliceString(v.at, head);
    if (!/^\\[A-Za-z@]*\*?(?:\[[^\]\n]*\]?)*(?:\{[^{}\n]*)?$/.test(typed)) return null;
    return v;
  },
});

/** Is the character before `pos` an unescaped backslash? */
function backslashBefore(doc, pos) {
  let n = 0;
  for (let p = pos - 1; p >= 0 && doc.sliceString(p, p + 1) === '\\'; p--) n++;
  return n % 2 === 1;
}

function handleInput(view, from, to, text) {
  if (text.length !== 1 || view.composing) return false;
  const { state } = view;
  const sel = state.selection.main;
  if (state.selection.ranges.length > 1) return false;
  const doc = state.doc;

  // 1. «\» over a selection: remember the text, let the «\» replace it.
  if (text === '\\' && !sel.empty) {
    const taken = doc.sliceString(sel.from, sel.to);
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert: '\\' },
      selection: { anchor: sel.from + 1 },
      effects: setPending.of({ at: sel.from, text: taken }),
      userEvent: 'input.type',
    });
    return true;
  }
  const pend = state.field(pending, false);
  if (pend && sel.empty) {
    const typed = doc.sliceString(pend.at, sel.head);
    // «{» right after the command name (and its [options]): no auto-close,
    // the text comes with the «}».
    if (text === '{' && /^\\[A-Za-z@]+\*?(?:\[[^\]\n]*\])*$/.test(typed)) {
      view.dispatch({ changes: { from: sel.head, insert: '{' }, selection: { anchor: sel.head + 1 }, userEvent: 'input.type' });
      return true;
    }
    if (text === '}' && /^\\[A-Za-z@]+\*?(?:\[[^\]\n]*\])*\{[^{}\n]*$/.test(typed)) {
      const insert = pend.text + '}';
      view.dispatch({
        changes: { from: sel.head, insert },
        selection: { anchor: sel.head + insert.length },
        effects: setPending.of(null),
        userEvent: 'input.type',
      });
      return true;
    }
  }

  // 2. A selection and an opening bracket or $: wrap it.
  if (!sel.empty && (PAIRS[text] || text === '$')) {
    const close = text === '$' ? '$' : PAIRS[text];
    const inner = doc.sliceString(sel.from, sel.to);
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert: text + inner + close },
      selection: EditorSelection.range(sel.from + 1, sel.from + 1 + inner.length),
      userEvent: 'input.type',
    });
    return true;
  }
  if (!sel.empty) return false;

  // 3. A closing bracket before the same one: step over it.
  if (CLOSERS.has(text) && doc.sliceString(sel.head, sel.head + 1) === text) {
    view.dispatch({ selection: { anchor: sel.head + 1 }, userEvent: 'input.type' });
    return true;
  }

  // 4. An opening bracket: its pair, always. After «\»: \[ … \], \( … \).
  if (PAIRS[text]) {
    const close = backslashBefore(doc, sel.head) ? '\\' + PAIRS[text] : PAIRS[text];
    view.dispatch({
      changes: { from: sel.head, insert: text + close },
      selection: { anchor: sel.head + 1 },
      userEvent: 'input.type',
    });
    return true;
  }
  return false;
}

/** Backspace between an empty pair — () [] {} \[\] \(\) — deletes both. */
function deletePair(view) {
  const { state } = view;
  const sel = state.selection.main;
  if (!sel.empty || state.selection.ranges.length > 1) return false;
  const doc = state.doc;
  const prev = doc.sliceString(sel.head - 1, sel.head);
  if (!PAIRS[prev]) return false;
  const esc = backslashBefore(doc, sel.head - 1);
  const close = (esc ? '\\' : '') + PAIRS[prev];
  if (doc.sliceString(sel.head, sel.head + close.length) !== close) return false;
  const from = sel.head - 1 - (esc ? 1 : 0);
  view.dispatch({ changes: { from, to: sel.head + close.length }, selection: { anchor: from }, userEvent: 'delete.backward' });
  return true;
}

/** The text taken by a «\\» typed over a selection, for a command completed
 *  from the list (\\textb → \\textbf{…}) starting at `from`: handed over once,
 *  then forgotten. null when there is none. */
export function takePending(view, from) {
  const p = view.state.field(pending, false);
  if (!p || p.at !== from) return null;
  view.dispatch({ effects: setPending.of(null) });
  return p.text;
}

export const latexPairs = [
  pending,
  Prec.highest(EditorView.inputHandler.of(handleInput)),
  Prec.highest(keymap.of([{ key: 'Backspace', run: deletePair }])),
];
