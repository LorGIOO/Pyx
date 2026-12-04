// VS Code's «add cursor above / below» (Ctrl+Alt+↑/↓): one cursor more on
// the next line, at the same column (or the line's end, if shorter). With
// the middle-button drag of setup.js, the way to edit a table column at once.
import { EditorSelection } from '@codemirror/state';

export function addCursorVertically(view, dir) {
  const { state } = view;
  const ranges = state.selection.ranges;
  const edge = dir < 0 ? ranges.reduce((a, r) => (r.head < a.head ? r : a)) : ranges.reduce((a, r) => (r.head > a.head ? r : a));
  const line = state.doc.lineAt(edge.head);
  const target = line.number + dir;
  if (target < 1 || target > state.doc.lines) return true;
  const col = edge.head - line.from;
  const next = state.doc.line(target);
  const pos = next.from + Math.min(col, next.length);
  view.dispatch({
    selection: EditorSelection.create([...ranges, EditorSelection.cursor(pos)], ranges.length),
    scrollIntoView: true,
  });
  return true;
}
