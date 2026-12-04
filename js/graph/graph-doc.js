// A graph is a document like any other: a `.tikz` tab whose text is the
// file (pgfplots + the %#pyx model). While it is the active tab, the viewer
// on the right is the graph's workspace (GraphView.jsx) instead of the PDF;
// both edit the same text — a change in the workspace rewrites the file in
// the editor (one Undo step), and a change typed in the editor (the model's
// JSON, or the pgfplots of the «código propio» block) reaches the workspace.

import { createSignal } from 'solid-js';
import { state } from '../core/state.js';
import { newModel, writeGraphFile, readGraphFile, isGraphText } from './graph-model.js';
import { graphStyle } from './graph-styles.js';

/** Is `doc` a Pyx graph (a .tikz with the model inside)? */
export function isGraphDoc(doc) {
  if (!doc || doc.kind) return false;
  if (doc.graph) return true;
  if (!/\.tikz$/i.test(doc.fileName || doc.path || '')) return false;
  try {
      return isGraphText(textOf(doc));
  } catch (_) { return false; }
}

let getText = null;
function textOf(doc) {
  if (!getText) return '';
  return getText(doc.id) || '';
}
/** setup.js's getDocContent, given here to avoid an import cycle. */
export function setTextSource(fn) { getText = fn; }

/** The active tab, if it is a graph. */
export const activeGraphDoc = () => {
  const d = state.documents[state.activeIndex];
  return isGraphDoc(d) ? d : null;
};

/** A new graph tab («Gráfico» in Inicio, Ctrl+Alt+G). */
export async function newGraphDocument() {
  const ds = await import('../solid/stores/docStore.js');
  const st = await graphStyle();
  const n = state.documents.filter((d) => /^grafico(-\d+)?\.tikz$/.test(d.fileName || '')).length;
  const name = n ? `grafico-${n + 1}` : 'grafico';
  const m = newModel();
  const text = writeGraphFile(m, null, st, { name });
  ds.newDocument(text, `${name}.tikz`, null, null, { activate: true });
  const d = state.documents[state.activeIndex];
  if (d) d.graph = true;
  state.previewVisible = true;
}

// The image of each graph document, decoded once (base64 → ImageBitmap).
const images = new Map(); // doc id -> { b64, bitmap }
export async function imageOf(docId, b64) {
  if (!b64) { images.delete(docId); return null; }
  const hit = images.get(docId);
  if (hit && hit.b64 === b64) return hit.bitmap;
  const mime = b64.startsWith('/9j/') ? 'image/jpeg' : 'image/png';
  const blob = await (await fetch(`data:${mime};base64,${b64}`)).blob();
  const bitmap = await createImageBitmap(blob);
  images.set(docId, { b64, bitmap });
  return bitmap;
}

/** The model and image of a graph document, from its text. */
export function readDoc(doc) {
  return readGraphFile(textOf(doc));
}

// A change the workspace wrote is not read back as a change from the editor.
export const [ownWrite, setOwnWrite] = createSignal(0);

/** Write the model (and image) into the document's text, through its editor. */
export async function writeDoc(doc, model, image, { own = true } = {}) {
  const { getViewOfDoc } = await import('../editor/setup.js');
  const st = await graphStyle(model.style || 'base');
  const text = writeGraphFile(model, image, st, { name: (doc.fileName || 'grafico').replace(/\.tikz$/i, '') });
  const view = getViewOfDoc(doc.id);
  if (!view) return false;
  const cur = view.state.doc.toString();
  if (cur === text) return true;
  // only the part that changed: the editor keeps its scroll and one Undo step
  let a = 0;
  while (a < cur.length && a < text.length && cur[a] === text[a]) a++;
  let b = 0;
  while (b < cur.length - a && b < text.length - a && cur[cur.length - 1 - b] === text[text.length - 1 - b]) b++;
  if (own) setOwnWrite(ownWrite() + 1);
  view.dispatch({ changes: { from: a, to: cur.length - b, insert: text.slice(a, text.length - b) }, userEvent: 'input.graph' });
  return true;
}
