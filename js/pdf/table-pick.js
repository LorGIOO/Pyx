// A click on a table of the PDF: which cell it is, and the state of the bar that
// edits it (table-bar.jsx). The source is edited by editor/viewer-table.js, in
// this window or — from the detached viewer — in the main one.
import { createSignal } from 'solid-js';
import { emitToWindow, onAppEvent, synctexTable } from '../core/platform.js';
import { collabHooks } from '../collab/hooks.js';
import { gv } from '../solid/stores/settingsStore.js';
import { tool, annotTool } from '../solid/stores/previewStore.js';
import { V } from './viewer-state.js';
import { pdfPointFromClient } from './viewer-nav.js';
import { mounted, ensureLayers } from './viewer-render.js';

/** The cell being edited: what viewer-table.js answers, plus `page` and the
 *  `grid` of where its cells are printed. null = no bar. */
export const [tableCell, setTableCell] = createSignal(null);
export const closeTable = () => setTableCell(null);

/* ---- the other window ---- */
const pending = new Map();
let calls = 0;
export function tableCall(cmd, arg) {
  if (!window.__PYX_VIEWER__) return import('../editor/viewer-table.js').then((m) => m.tableCommand(cmd, arg)).catch(() => null);
  if (!calls) onAppEvent('table:reply', ({ id, view }) => { if (pending.has(id)) { pending.get(id)(view); pending.delete(id); } });
  const id = ++calls;
  return new Promise((resolve) => { pending.set(id, resolve); emitToWindow('main', 'table:call', { id, cmd, arg }); });
}

/** The words printed in a row, from the text layer. */
function wordsIn(page, row) {
  const wrap = mounted.get(page - 1);
  const layer = wrap && wrap.querySelector('.pdf-textlayer');
  if (!layer) return [];
  const box = wrap.getBoundingClientRect();
  const k = box.width / V.baseW[page - 1];
  const last = row.cells[row.cells.length - 1];
  const x0 = row.cells[0][0], x1 = last[0] + last[1];
  let text = '';
  for (const s of layer.querySelectorAll('span')) {
    const r = s.getBoundingClientRect();
    const x = ((r.left + r.right) / 2 - box.left) / k, y = ((r.top + r.bottom) / 2 - box.top) / k;
    if (x >= x0 && x <= x1 && y >= row.top && y <= row.bottom) text += ` ${s.textContent}`;
  }
  return text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
}

async function pickAt(pt, keep = false) {
  const remote = !!(V.memPdf && V.memPdf.path === V.currentPath);
  if (remote && !collabHooks.synctexTable) return null;
  const hits = await (remote ? collabHooks.synctexTable(pt.pg, pt.x, pt.y) : synctexTable(V.currentPath, pt.pg, pt.x, pt.y));
  if (!hits || !hits.length) return null;
  await ensureLayers(pt.pg);
  for (const h of hits) h.words = wordsIn(pt.pg, h.rows[h.row]);
  const view = await tableCall('pick', { hits, remote, keep });
  return view && { ...view, page: pt.pg, pdf: V.currentPath, refresh: keep, pt };
}

/** After a compile: where the cells of the table are now. */
export async function refreshTable() {
  if (tableCell() && tableCell().pdf !== V.currentPath) { closeTable(); return; }
  const spot = await tableCall('spot');
  let view = null;
  // …or, when that is not in it (a table shrunk by \resizebox), where it was.
  for (const pt of [spot && spot.page && { pg: spot.page, x: spot.x + 1, y: spot.y - 1 }, (tableCell() || {}).pt]) {
    if (pt && !view) view = await pickAt(pt, true).catch(() => null);
  }
  if (view && tableCell()) setTableCell(view);
}

export function attachTablePick(el) {
  let down = null, timer = 0, lastUp = 0;
  el.addEventListener('pointerdown', (e) => {
    clearTimeout(timer);
    down = e.button === 0 && !e.ctrlKey && !e.shiftKey && !e.altKey && tool() === 'select' && !annotTool()
      && gv('tableEdit') !== false && performance.now() - lastUp > 400 ? { x: e.clientX, y: e.clientY } : null;
  });
  el.addEventListener('pointerup', (e) => {
    const at = down;
    down = null;
    if (e.button === 0) lastUp = performance.now();
    if (!at || Math.hypot(e.clientX - at.x, e.clientY - at.y) > 4) return;
    const pt = V.currentPath && pdfPointFromClient(e.clientX, e.clientY);
    // Neither click of a double one (the loupe), nor one on a link.
    if (!pt || (e.target.closest && e.target.closest('.pdf-link'))) { closeTable(); return; }
    timer = setTimeout(async () => setTableCell(await pickAt(pt).catch(() => null)), 260);
  });
}
