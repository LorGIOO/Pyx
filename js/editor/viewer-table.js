// The table being edited from the PDF viewer, on the side of the documents.
//
// The viewer sends what TeX recorded at the point that was clicked (the rows
// and columns of the tables there, synctex.rs); here that becomes a cell of a
// table in the SOURCE, and every button of the bar (pdf/table-bar.jsx) an edit
// of that source. Commands and answers are plain data, because the viewer may
// be another window.
import { isolateHistory } from '@codemirror/commands';
import { ChangeSet } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { state } from '../core/state.js';
import { samePath } from '../core/paths.js';
import { collabHooks } from '../collab/hooks.js';
import { getDocText, getViewOfDoc, undoDoc, updateDoc } from './setup.js';
import { buildLineToSource, hasArrayPackage, synctexLocate } from './commands.js';
import { TABLE_OPS, cellAlign, cellOwner, cellText, findTables, isMathTable, tableColumns, tableRows } from './latex-table.js';

let cur = null; // { path, remote, from, name, row, col }

/** What SyncTeX found, in terms of the source: { path, … } with source lines. */
export async function toSource(hits) {
  const { sourceOfInput } = await import('../pdf/preview.js');
  return Promise.all(hits.map(async (h) => {
    const { path, wasBuild } = await sourceOfInput(h.input);
    return { ...h, path, rows: wasBuild ? h.rows.map((r) => ({ ...r, line: buildLineToSource(path, r.line) })) : h.rows };
  }));
}

const docOf = ({ path, remote }) => state.documents.find((d) => !d.kind
  && (remote ? d.remote && d.remote.path === path : samePath(d.path, path)));

async function textOf(where) {
  const doc = docOf(where) || (where.remote && await collabHooks.tableDoc(where.path));
  if (doc) return String(getDocText(doc.id) || '');
  if (where.remote) return '';
  return (await import('../compile/roots.js')).readSourceFile(where.path);
}

/* ---------------- which cell of the source is that one of the PDF ---------------- */

const tokens = (s) => new Set(String(s).normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []);
/** How many of the words printed in the row are in a row of the source. */
const score = (text, row, words) => { const t = tokens(text.slice(row.from, row.to)); return words.filter((w) => t.has(w)).length; };

const lineAt = (text) => {
  const starts = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  return (pos) => {
    let lo = 0, hi = starts.length;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (starts[mid] <= pos) lo = mid; else hi = mid; }
    return lo + 1;
  };
};

/** The line TeX was at when the first cell of a row ended: that of its &. A
 *  row of one cell ends at its \\, after which LaTeX looks for a [ — in the
 *  next line, if this one has nothing more. */
function endLine(text, row, line) {
  if (row.cells.length > 1) return line(row.cells[0].to);
  if (/\]$/.test(text.slice(row.to, row.sepTo))) return line(row.sepTo - 1);
  const skip = /^(?:[ \t]|%[^\n]*)*(?:\n[ \t]*(?:%[^\n]*\n[ \t]*)*)?/.exec(text.slice(row.sepTo, row.sepTo + 2000))[0].length;
  return line(row.sepTo + skip);
}

/** Row `g` of the PDF's table → index in `rows`, or -1. */
function sourceRow(text, table, rows, lines, hit, g, words) {
  // Same number of rows: the same row — whatever the lines say (tabularx reads
  // its whole body before typesetting it). A table that breaks across pages
  // repeats its header, so there only the lines count.
  if (!/^(?:long|xl|super)|longtblr/.test(table.name) && hit.rows.length === rows.length) return g;
  const line = hit.rows[g].line;
  const here = rows.map((_, k) => k).filter((k) => lines[k] === line);
  const same = hit.rows.map((_, k) => k).filter((k) => hit.rows[k].line === line);
  const byLine = here.length === 1 ? here[0] : here.length === same.length ? here[same.indexOf(g)] : -1;
  if (!words.length || (byLine >= 0 && score(text, rows[byLine], words))) return byLine;
  // The text decides when the lines do not: the PDF is older than the code,
  // or everything was read at once.
  const by = rows.map((r) => score(text, r, words));
  const best = Math.max(...by);
  return best && by.indexOf(best) === by.lastIndexOf(best) ? by.indexOf(best) : byLine;
}

/** What is printed there is something else: a table turned with \rotatebox is
 *  recorded as if it were not. Only plain words can tell. */
const notHere = (text, row, words) => {
  const src = text.slice(row.from, row.to);
  return !!words && !src.includes('\\') && /\p{L}{2}/u.test(src) && !score(text, row, words);
};

/** The table and cell of the source a hit is, or null. */
export function locateCell(text, hit) {
  const words = hit.words || [];
  const at = hit.rows[hit.row].line;
  const n = hit.rows[hit.row].cells.length;
  const line = lineAt(text);
  // Around that line, the innermost first; or ending just before it: inside
  // \resizebox{…}{…}{…} TeX reads the table whole, up to the closing brace —
  // then its words must match, or it is just a neighbour of a table that
  // Python wrote.
  const near = findTables(text).filter((t) => !isMathTable(t) && line(t.envFrom) <= at && at <= line(t.envTo) + 6).reverse();
  const inside = (t) => at <= line(t.envTo);
  for (const table of [...near.filter(inside), ...near.filter((t) => !inside(t))]) {
    const rows = tableRows(text, table);
    if (!rows.length) continue;
    const cols = tableColumns(text, table, rows);
    if (n !== cols.used && n !== cols.all) continue;
    const lines = rows.map((r) => endLine(text, r, line));
    const row = sourceRow(text, table, rows, lines, hit, hit.row, words);
    if (row < 0 || rows[row].caption || (!inside(table) && !score(text, rows[row], words))) continue;
    if (notHere(text, rows[row], hit.words)) continue;
    const grid = {};
    hit.rows.forEach((r, g) => {
      const k = g === hit.row ? row : sourceRow(text, table, rows, lines, hit, g, []);
      if (k >= 0) grid[k] = { top: r.top, bottom: r.bottom, cells: r.cells };
    });
    return { table, rows, grid, ...cellOwner(rows, row, hit.col) };
  }
  return null;
}

/* ---------------- commands ---------------- */

/** The table being edited, found again in the text as it is now. */
function current(text) {
  const same = findTables(text).filter((t) => t.name === cur.name);
  if (!same.length) return null;
  const table = same.reduce((a, b) => (Math.abs(b.envFrom - cur.from) < Math.abs(a.envFrom - cur.from) ? b : a));
  const rows = tableRows(text, table);
  if (!rows.length) return null;
  const cols = tableColumns(text, table, rows).all;
  cur.from = table.envFrom;
  cur.row = Math.max(0, Math.min(cur.row, rows.length - 1));
  Object.assign(cur, cellOwner(rows, cur.row, Math.max(0, Math.min(cur.col, cols - 1))));
  return { text, table, rows, cols };
}

/** What the bar shows. */
function viewOf(t, extra = {}) {
  const { text, table, rows, cols } = t;
  const c = rows[cur.row].cells.find((x) => x.col === cur.col);
  return {
    row: cur.row, col: cur.col, span: c ? c.span : 1, down: c ? c.down : 1,
    rows: rows.length, cols, text: cellText(text, rows, cur), align: cellAlign(text, table, rows, cur),
    canDelRow: rows.filter((r) => !r.caption).length > 1, canDelCol: cols > 1, ...extra,
  };
}

let compileTimer = 0;
function compileSoon() {
  if (state.liveCompile) return; // the edit itself arms it
  clearTimeout(compileTimer);
  compileTimer = setTimeout(() => import('../compile/compiler.js').then((m) => m.compileActive(false)).catch(() => {}), 700);
}

async function edit(name, args) {
  let doc = docOf(cur);
  // The code that changes is on screen, like after a Ctrl+click.
  if (!cur.remote && (!doc || (!getViewOfDoc(doc.id) && state.documents[state.activeIndex] !== doc))) {
    await (await import('../solid/stores/docStore.js')).openPath(cur.path);
    doc = docOf(cur);
  }
  if (!doc) return null;
  const before = getDocText(doc.id);
  const t = current(String(before));
  if (!t) return null;
  const op = TABLE_OPS[name](t.text, t.table, cur, ...args);
  if (!op) return viewOf(t, { refused: true });
  if (!op.changes.length) return viewOf(t);
  const changes = ChangeSet.of(op.changes, before.length);
  const after = changes.apply(before);
  Object.assign(cur, { from: changes.mapPos(cur.from), row: op.row, col: op.col });
  const next = current(String(after));
  if (!next) return null;
  const cell = next.rows[cur.row].cells.find((c) => c.col === cur.col);
  const anchor = cell ? cell.a : next.rows[cur.row].from;
  updateDoc(doc.id, {
    changes, selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: 'nearest', yMargin: 60 }),
    annotations: isolateHistory.of('full'), userEvent: 'input',
  });
  // Refused: a shared document without permission to write in it.
  if (getDocText(doc.id).eq(before)) return viewOf(current(t.text), { refused: true });
  compileSoon();
  return viewOf(next, { edited: name });
}

const COMMANDS = {
  /** A click on the PDF. `keep`: only where the cells are now, after a compile. */
  async pick({ hits, remote, keep }) {
    for (const hit of remote ? hits : await toSource(hits)) {
      const where = { path: hit.path, remote };
      if (keep && (!cur || (remote ? cur.path !== hit.path : !samePath(cur.path, hit.path)))) continue;
      const text = await textOf(where);
      const found = locateCell(text, hit);
      if (!found) continue;
      const { table, row, col, grid } = found;
      if (keep) {
        const t = current(text);
        if (!t || t.table.envFrom !== table.envFrom) continue;
        return viewOf(t, { grid });
      }
      cur = { ...where, from: table.envFrom, name: table.name, row, col };
      return viewOf(current(text), { grid });
    }
    return null;
  },
  /** Where the current row is in the PDF of the last compile. */
  async spot() {
    if (!cur) return null;
    const text = await textOf(cur);
    const t = current(text);
    if (!t) return null;
    const line = endLine(text, t.rows[cur.row], lineAt(text));
    return cur.remote ? collabHooks.synctexView(docOf(cur), line) : synctexLocate(cur.path, line);
  },
  async go({ row = 0, col = 0, step = 0 }) {
    const t = cur && current(await textOf(cur));
    if (!t) return null;
    if (!step) { cur.row += row; cur.col += col; return viewOf(current(t.text)); }
    const all = t.rows.flatMap((r, k) => (r.caption ? [] : Array.from({ length: t.cols }, (_, c) => cellOwner(t.rows, k, c))
      .filter((o, c) => o.row === k && o.col === c)));
    const next = all.findIndex((o) => o.row === cur.row && o.col === cur.col) + step;
    if (next < 0) return viewOf(t);
    if (next >= all.length) { cur.col = 0; return edit('rowBelow', []); }
    Object.assign(cur, all[next]);
    return viewOf(t);
  },
  async op({ name, args = [] }) {
    if (!cur) return null;
    return edit(name, name === 'align' ? [args[0], { hasArray: hasArrayPackage(await textOf(cur)) }] : args);
  },
  async undo() {
    const doc = cur && docOf(cur);
    if (!doc) return null;
    const done = undoDoc(doc.id);
    if (done) compileSoon();
    const t = current(String(getDocText(doc.id)));
    return t && viewOf(t, done ? { edited: 'undo' } : {});
  },
};

// One at a time, in order: the text typed in a cell is written before the
// click that left it looks for another one.
let queue = Promise.resolve();
export function tableCommand(name, arg = {}) {
  const run = queue.then(() => COMMANDS[name](arg));
  queue = run.catch(() => {});
  return run;
}
