// What the person does with the AI's marks (ai-marks.js): find where the AI
// is, show or hide what it changed, accept or revert it — in this document
// or in all of them. Used by the status bar, the palette, the shortcuts and
// the editor's right-click menu.
import { state } from '../core/state.js';
import { setGeneral, general } from '../solid/stores/settingsStore.js';
import { marksShown, setMarksShown } from '../editor/ai-marks.js';

const setup = () => import('../editor/setup.js');

/** Documents with AI marks or caret: [{doc, marks, caret}]. */
export async function aiDocs() {
  const s = await setup();
  const out = [];
  for (const d of state.documents) {
    if (d.kind) continue;
    const { marks, caret } = s.aiStateOf(d.id);
    if (marks.length || caret) out.push({ doc: d, marks, caret });
  }
  return out;
}

/** Same, synchronously, once setup.js is loaded (the status bar). */
let setupMod = null;
setup().then((m) => { setupMod = m; });
export function aiDocsNow() {
  if (!setupMod) return [];
  const out = [];
  for (const d of state.documents) {
    if (d.kind) continue;
    const { marks, caret } = setupMod.aiStateOf(d.id);
    if (marks.length || caret) out.push({ doc: d, marks, caret });
  }
  return out;
}

/** Go to where the AI is working (its tab, then its caret). */
export async function locateAi() {
  const list = await aiDocs();
  const withCaret = list.filter((x) => x.caret).sort((a, b) => b.caret.at - a.caret.at);
  const target = withCaret[0] || list[0];
  if (!target) return false;
  const idx = state.documents.indexOf(target.doc);
  const ds = await import('../solid/stores/docStore.js');
  if (idx >= 0 && idx !== state.activeIndex) ds.switchTo(idx);
  // the view exists once the tab is shown
  await new Promise((r) => setTimeout(r, 30));
  const s = await setup();
  const view = s.getViewOfDoc(target.doc.id);
  if (!view) return false;
  const pos = target.caret ? target.caret.pos : target.marks[0].from;
  const { EditorView } = await import('@codemirror/view');
  view.dispatch({ effects: EditorView.scrollIntoView(Math.min(pos, view.state.doc.length), { y: 'center' }) });
  return true;
}

/** Jump to the next (dir 1) or previous (-1) AI change in the active document. */
export async function nextAiChange(dir = 1) {
  const s = await setup();
  const d = state.documents[state.activeIndex];
  if (!d) return false;
  const view = s.getViewOfDoc(d.id);
  const { marks } = s.aiStateOf(d.id);
  if (!view || !marks.length) return false;
  const here = view.state.selection.main.head;
  const m = dir > 0 ? (marks.find((x) => x.from > here) || marks[0]) : ([...marks].reverse().find((x) => x.from < here) || marks[marks.length - 1]);
  const { EditorView } = await import('@codemirror/view');
  view.dispatch({ selection: { anchor: m.from, head: m.to }, effects: EditorView.scrollIntoView(m.from, { y: 'center' }) });
  view.focus();
  return true;
}

/** Show or hide the highlights (remembered). */
export async function toggleAiMarks(on = !marksShown()) {
  const s = await setup();
  setMarksShown(on, s.forEachEditorView);
  setGeneral({ aiMarksShown: !!on });
}
/** At start-up: the remembered switch. */
export function restoreAiMarks() {
  if (general.aiMarksShown === false) setMarksShown(false);
}

async function eachDoc(fn, all) {
  const s = await setup();
  const docs = all ? state.documents.filter((d) => !d.kind) : [state.documents[state.activeIndex]].filter(Boolean);
  let n = 0;
  for (const d of docs) if (fn(s, d.id)) n++;
  return n;
}
export const acceptAllAi = (all = true) => eachDoc((s, id) => s.acceptAi(id), all);
export const revertAllAi = (all = true) => eachDoc((s, id) => s.revertAi(id), all);
export const forgetAi = (all = true) => eachDoc((s, id) => s.clearAi(id), all);

/** The AI's mark under a position of a view (for the right-click menu). */
export function aiMarkAt(view, pos) {
  if (!setupMod || !view) return null;
  const docId = state.documents.find((d) => setupMod.getViewOfDoc(d.id) === view)?.id;
  if (docId == null) return null;
  const m = setupMod.aiStateOf(docId).marks.find((x) => x.from <= pos && pos <= Math.max(x.to, x.from + 1));
  return m ? { docId, mark: m } : null;
}
