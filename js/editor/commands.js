// Editor-facing actions used by the ribbon. Centralizes access to the current
// CodeMirror view so tab components stay declarative.

import { undo, redo, moveLineUp, moveLineDown } from '@codemirror/commands';
import { openSearch } from './search-panel.js';
import { collabHooks } from '../collab/hooks.js';
import { EditorView } from '@codemirror/view';
import { state } from '../core/state.js';
import { t } from '../core/i18n.js';
import { promptDialog } from '../core/platform.js';
import { getView as paneView, getViewOfDoc } from './setup.js';
import { docIdOf } from './doc-id.js';
import { insertCellTemplate, runAllCells, clearCellOutputs, runCellAtCursor, setOutputsHidden, collapseAllCells, parseCells } from './cells.js';
import {
  tableAddRow, tableAddColumn, tableDeleteRow, tableDeleteColumn, tableToggleHline, tableAlign, tableAlignAll,
  tableSetColumnAlign, insertTable,
} from './latex-table.js';
import { buildToSrcLine, srcToBuildLine, findPyExprs, findPyIfExprs } from '../compile/latex-bridge.js';
import { lineMapFor, sourceToBuildPath } from '../compile/build-maps.js';
import { envEnter, envTab } from './latex-env.js';
import { cleanPaste, freshCellIds } from './paste-table.js';
import { cellAtLine } from './cell-parse.js';

/* The editor the ribbon acts on: the one showing the ACTIVE document.
 *
 * A pane keeps its editor while it displays a viewer tab (an image, an HTML
 * output) — hidden underneath, still holding the last text document it
 * showed. Taking "the active pane's view" as it came meant that, with a
 * figure in front, «Insertar tabla», «Pegar» or «Deshacer» edited that hidden
 * document: changes the user could not see, in a file they were not looking
 * at. With a viewer in front there is no editor to act on. */
export function activeView() {
  const d = state.documents[state.activeIndex];
  if (!d || d.kind) return null;
  const v = paneView();
  if (v && docIdOf(v.state) === d.id) return v;
  return getViewOfDoc(d.id);
}

const withView = (fn) => () => {
  const v = activeView();
  if (v) {
    fn(v);
    v.focus();
  }
};

export const doUndo = withView((v) => undo(v));
export const doRedo = withView((v) => redo(v));
export const openFind = () => {
  const v = activeView();
  if (v) openSearch(v);
};
/** "Reemplazar" (Ctrl+R): the search panel with its replace row; the selected
 *  word, if any, is what gets searched (search-panel.js). */
export const openReplace = () => {
  const v = activeView();
  if (v) openSearch(v, { replace: true });
};
export const clip = (action) => {
  const v = activeView();
  if (v) {
    v.focus();
    try { document.execCommand(action); } catch (_) { /* ignore */ }
  }
};

export const insertCell = withView((v) => insertCellTemplate(v));

// Paste via the async clipboard API (execCommand('paste') is blocked in
// Chromium); falls back to execCommand for older environments.
export async function pasteClipboard() {
  const v = activeView();
  if (!v) return;
  try {
    // Read by Pyx itself where it can (Windows): the WebView's own clipboard
    // API makes Edge ask «allow this site to see the clipboard?» every time.
    let copied = null;
    try {
      const { invoke, isTauri } = await import('../core/platform.js');
      if (isTauri()) copied = await invoke('clipboard_read_text');
    } catch (_) { copied = null; }
    if (copied == null) copied = await navigator.clipboard.readText();
    if (copied) {
      const sel = v.state.selection.main;
      // Cleaned as a Ctrl+V paste is (paste-table.js).
      const cells = parseCells(v.state);
      const python = !!cellAtLine(cells, v.state.doc.lineAt(sel.from).number);
      const text = python ? cleanPaste(copied, { python })
        : freshCellIds(cleanPaste(copied), cells.map((c) => c.id).filter(Boolean));
      v.dispatch({
        changes: { from: sel.from, to: sel.to, insert: text },
        selection: { anchor: sel.from + text.length },
      });
    }
  } catch (_) {
    try { document.execCommand('paste'); } catch (_2) { /* ignore */ }
  }
  v.focus();
}

export const selectAll = withView((v) =>
  v.dispatch({ selection: { anchor: 0, head: v.state.doc.length } }));
export const runCurrentCell = withView((v) => runCellAtCursor(v));
export const runAll = () => {
  const v = activeView();
  if (v) runAllCells(v);
};
export const clearOutputs = withView((v) => clearCellOutputs(v));
export const toggleHideOutputs = () => {
  const v = activeView();
  if (!v) return;
  state.hideOutputs = !state.hideOutputs;
  setOutputsHidden(v, state.hideOutputs);
  v.focus();
};

// Fold/unfold every cell (code + output) at once — distinct from "hide
// outputs": cells stay, just collapsed to a thin cap, reopenable one by one.
export const toggleCollapseAll = () => {
  const v = activeView();
  if (!v) return;
  state.cellsCollapsed = !state.cellsCollapsed;
  collapseAllCells(v, state.cellsCollapsed);
  v.focus();
};

// Move the cursor to a 1-based line and scroll it into view (TOC jump). Just
// places the caret — no token selection (that's only for SyncTeX clicks).
export function gotoLine(lineNo) {
  const v = activeView();
  if (!v) return;
  const n = Math.max(1, Math.min(lineNo, v.state.doc.lines));
  const line = v.state.doc.line(n);
  v.dispatch({ selection: { anchor: line.from }, scrollIntoView: true });
  v.focus();
}

// The token (a \command, a \py{…} or a plain word) covering column `col` in a
// line, so SyncTeX lands on the EXACT word/cell — highlighted, not just the line.
function tokenAt(text, col) {
  const cmd = /\\[a-zA-Z@]+\*?(?:\{[^{}]*\})?/g;
  let m;
  while ((m = cmd.exec(text))) {
    if (col >= m.index && col <= m.index + m[0].length) return [m.index, m.index + m[0].length];
  }
  const word = /[\p{L}\p{M}\p{N}]+/gu;
  while ((m = word.exec(text))) {
    if (col >= m.index && col <= m.index + m[0].length) return [m.index, m.index + m[0].length];
  }
  return null;
}
// Find `word` in a line, picking the occurrence nearest to `nearCol`. Used so a
// PDF Ctrl+click lands on the EXACT word that was clicked — SyncTeX's column is
// unreliable, but the clicked word's text is not.
function findWordInLine(text, word, nearCol) {
  const occ = [];
  let i = text.indexOf(word);
  while (i >= 0) { occ.push(i); i = text.indexOf(word, i + 1); }
  if (!occ.length) {
    const lt = text.toLowerCase(), lw = word.toLowerCase();
    let j = lt.indexOf(lw);
    while (j >= 0) { occ.push(j); j = lt.indexOf(lw, j + 1); }
  }
  if (!occ.length) return null;
  let best = occ[0], bd = Math.abs(occ[0] - nearCol);
  for (const o of occ) { const d = Math.abs(o - nearCol); if (d < bd) { bd = d; best = o; } }
  return [best, best + word.length];
}

export function gotoLineCol(lineNo, col, word) {
  const v = activeView();
  if (!v) return;
  const n = Math.max(1, Math.min(lineNo, v.state.doc.lines));
  const line = v.state.doc.line(n);

  // Most reliable: if the exact word clicked in the PDF is known, find THAT word
  // in the source line (nearest the SyncTeX column) and select it precisely.
  if (word && word.length >= 1) {
    const near = typeof col === 'number' && col > 0 ? col : 0;
    let hit = findWordInLine(line.text, word, near);
    // A multi-word PDF selection may not match verbatim (LaTeX markup); fall
    // back to its first word so the jump still lands on the right token.
    if (!hit) {
      const fw = (word.match(/[\p{L}\p{N}]+/u) || [])[0];
      if (fw && fw !== word) hit = findWordInLine(line.text, fw, near);
    }
    if (hit) {
      v.dispatch({
        selection: { anchor: line.from + hit[0], head: line.from + hit[1] },
        effects: EditorView.scrollIntoView(line.from + hit[0], { y: 'center' }),
      });
      v.focus();
      return;
    }
  }

  let colOff;
  if (typeof col === 'number' && col > 0) {
    colOff = Math.min(col, line.length);
  } else {
    const py = line.text.indexOf('\\py{');
    colOff = py >= 0 ? py : Math.max(0, line.text.search(/\S/));
  }
  // Select the exact token under that column (word, command or \py{…}); fall
  // back to just placing the caret when between tokens.
  const tok = tokenAt(line.text, colOff);
  const sel = tok
    ? { anchor: line.from + tok[0], head: line.from + tok[1] }
    : { anchor: line.from + colOff };
  v.dispatch({
    selection: sel,
    effects: EditorView.scrollIntoView(line.from + colOff, { y: 'center' }),
  });
  v.focus();
}

// Ctrl+T: comment / uncomment the selected lines. Uses `#` inside Python cells
// and `%` for LaTeX (decided per line). Toggles: if every non-blank line in the
// range is already commented, it uncomments; otherwise it comments.
export function toggleLineComment(view) {
  const v = view || activeView();
  if (!v) return true;
  const { state } = v;
  const sel = state.selection.main;
  const fromLine = state.doc.lineAt(sel.from).number;
  const toLine = state.doc.lineAt(sel.to).number;
  const cells = parseCells(state);
  const ccFor = (ln) => (cells.some((c) => ln > c.headerLine && ln < c.endLine) ? '#' : '%');

  // A selection INSIDE one line (a word, a phrase) comments only that, not the
  // whole line. LaTeX has no inline comment — `%` runs to the end of the line —
  // so what follows the selection moves to the next line: the `%` also eats
  // that line break, and the page reads exactly as before minus the selection.
  // Pressing Ctrl+T again on `%palabra` uncomments it.
  if (!sel.empty && fromLine === toLine && state.selection.ranges.length === 1) {
    const line = state.doc.line(fromLine);
    const cc = ccFor(fromLine);
    const before = state.doc.sliceString(line.from, sel.from);
    const after = state.doc.sliceString(sel.to, line.to);
    const picked = state.doc.sliceString(sel.from, sel.to);
    if (before.trim() || after.trim()) {
      const m = picked.match(new RegExp('^\\s*' + cc + ' ?'));
      if (m && cc === '%' && !/\\$/.test(before)) {
        v.dispatch({ changes: { from: sel.from, to: sel.from + m[0].length, insert: picked.match(/^\s*/)[0] }, userEvent: 'comment' });
        v.focus();
        return true;
      }
      // In Python a line break mid-statement is not harmless: there, a
      // selection with code after it still comments the whole line.
      if (cc === '%' || !after.trim()) {
        const changes = [{ from: sel.from, insert: cc }];
        if (after.trim()) changes.push({ from: sel.to, insert: '\n' });
        v.dispatch({
          changes,
          selection: { anchor: sel.from, head: sel.to + 1 },
          userEvent: 'comment',
        });
        v.focus();
        return true;
      }
    }
  }

  const rows = [];
  let anyContent = false, allCommented = true;
  for (let ln = fromLine; ln <= toLine; ln++) {
    const line = state.doc.line(ln);
    const cc = ccFor(ln);
    rows.push({ line, cc });
    if (line.text.trim()) {
      anyContent = true;
      if (!line.text.replace(/^\s*/, '').startsWith(cc)) allCommented = false;
    }
  }
  const uncomment = anyContent && allCommented;
  const changes = [];
  for (const { line, cc } of rows) {
    if (uncomment) {
      const m = line.text.match(new RegExp('^(\\s*)' + cc + ' ?'));
      if (m) changes.push({ from: line.from, to: line.from + m[0].length, insert: m[1] });
    } else {
      const indent = (line.text.match(/^\s*/) || [''])[0];
      changes.push({ from: line.from + indent.length, insert: cc + ' ' });
    }
  }
  if (changes.length) v.dispatch({ changes });
  v.focus();
  return true;
}

const inCellLine = (state, ln) => parseCells(state).some((c) => ln >= c.headerLine && ln <= c.endLine);

// Smart Enter (TeXstudio-style), LaTeX only (never in cells):
//  - on a \begin line, latex-env.js: into the body, with the \end added only
//    when the environment has none yet (`\begin{document}` is left alone — a
//    stray `\end{document}` mid-file breaks the compile);
//  - at the end of an `\item` line, continue with a new `\item`.
// Returns false (so the editor's normal Enter runs) outside those cases.
export function smartEnter(view) {
  const { state } = view;
  if (state.selection.ranges.length !== 1) return false;
  const sel = state.selection.main;
  if (!sel.empty) return false;
  const line = state.doc.lineAt(sel.head);
  if (inCellLine(state, line.number)) return false;
  if (envEnter(view)) return true;
  if (sel.head !== line.to) return false; // \item: only at the end of the line
  const mItem = line.text.match(/^(\s*)\\item\b/);
  if (mItem) {
    const insert = `\n${mItem[1]}\\item `;
    view.dispatch({
      changes: { from: sel.head, insert },
      selection: { anchor: sel.head + insert.length },
      scrollIntoView: true,
    });
    return true;
  }
  return false;
}

// Tab with the cursor in a \begin name: into the body, like Enter (the old
// snippet's Tab did that). Anywhere else Tab keeps its usual job.
export function smartTab(view) {
  const { state } = view;
  if (state.selection.ranges.length !== 1) return false;
  if (inCellLine(state, state.doc.lineAt(state.selection.main.head).number)) return false;
  return envTab(view);
}

export function insertSnippet(text) {
  const v = activeView();
  if (!v) return;
  const sel = v.state.selection.main;
  const selected = sel.empty ? '' : v.state.sliceDoc(sel.from, sel.to);

  // TeXstudio behaviour: with text selected, the selection drops INTO the
  // snippet's first empty {} group instead of being thrown away — selecting
  // "x+1" and clicking Fracción gives \frac{x+1}{} with the caret in the
  // second group, ready to type the denominator.
  const slot = text.indexOf('{}');
  if (selected && slot >= 0) {
    const inserted = text.slice(0, slot + 1) + selected + text.slice(slot + 1);
    // Caret lands in the NEXT empty {} when the snippet has more groups to
    // fill; otherwise right after the snippet.
    const nextSlot = inserted.indexOf('{}', slot + 1 + selected.length);
    const anchor = sel.from + (nextSlot >= 0 ? nextSlot + 1 : inserted.length);
    v.dispatch({
      changes: { from: sel.from, to: sel.to, insert: inserted },
      selection: { anchor },
    });
    v.focus();
    return;
  }

  v.dispatch({
    changes: { from: sel.from, to: sel.to, insert: text },
    selection: { anchor: sel.from + text.length },
  });
  v.focus();
}

/* ---- change case (Word-style "Aa") ---- */
function selectionRange(v) {
  const sel = v.state.selection.main;
  if (!sel.empty) return { from: sel.from, to: sel.to };
  // No selection → the word under the caret.
  const line = v.state.doc.lineAt(sel.head);
  const col = sel.head - line.from;
  const re = /[\p{L}\p{M}\p{N}]+/gu;
  let m;
  while ((m = re.exec(line.text))) {
    if (col >= m.index && col <= m.index + m[0].length) {
      return { from: line.from + m.index, to: line.from + m.index + m[0].length };
    }
  }
  return null;
}
export function changeCase(mode) {
  const v = activeView();
  if (!v) return;
  const r = selectionRange(v);
  if (!r) return;
  const text = v.state.sliceDoc(r.from, r.to);
  let out = text;
  if (mode === 'lower') out = text.toLocaleLowerCase();
  else if (mode === 'upper') out = text.toLocaleUpperCase();
  // Sentence: lowercase, then capitalize the FIRST letter (skipping any leading
  // spaces/quotes/punctuation) — "solo la inicial".
  else if (mode === 'sentence') out = text.toLocaleLowerCase().replace(/\p{L}/u, (c) => c.toLocaleUpperCase());
  // Title: capitalize the first letter of EVERY word (the `g` flag was missing,
  // so only the first word was being capitalized).
  else if (mode === 'title') out = text.toLocaleLowerCase().replace(/[\p{L}\p{M}\p{N}]+/gu, (w) => w.charAt(0).toLocaleUpperCase() + w.slice(1));
  else if (mode === 'toggle') out = [...text].map((c) => c === c.toLocaleLowerCase() ? c.toLocaleUpperCase() : c.toLocaleLowerCase()).join('');
  v.dispatch({ changes: { from: r.from, to: r.to, insert: out }, selection: { anchor: r.from, head: r.from + out.length } });
  v.focus();
}

/* ---- table editing (TeXstudio-style) ---- */
// Add row/column fall back to inserting a fresh table when the caret isn't in
// one; delete/hline are no-ops outside a table.
export const tblAddRow = () => { const v = activeView(); if (v && !tableAddRow(v)) insertTable(v); };
export const tblAddCol = () => { const v = activeView(); if (v && !tableAddColumn(v)) insertTable(v); };
export const tblDelRow = () => { const v = activeView(); if (v) tableDeleteRow(v); };
export const tblDelCol = () => { const v = activeView(); if (v) tableDeleteColumn(v); };
export const tblHline = () => { const v = activeView(); if (v) tableToggleHline(v); };
// Line the & of the table up in the code (the one at the cursor, or all of
// them when the cursor is in none) — VS Code's Format, Mayús+Alt+F.
export const tblFormat = () => { const v = activeView(); if (v && !tableAlign(v)) tableAlignAll(v); };
// Align the current column's text left/center/right (l/c/r) — TeXstudio's
// "align column" tool; adjusts only the column spec.
export const tblAlign = (align) => { const v = activeView(); if (v) tableSetColumnAlign(v, align, { hasArray: hasArrayPackage(v.state.doc.toString()) }); };
/** Is the array package loaded (>{…} in a column spec needs it)? The last
 *  compile's log says so, or the document itself. */
export const hasArrayPackage = (text) => /\barray\.sty\b/.test(state.lastLog)
  || /\\usepackage[^\n]*\b(?:array|tabularx|tabulary|longtable|colortbl|siunitx|nicematrix)\b/.test(text);

/* ---- SyncTeX forward search: cursor line → PDF position (TeXstudio) ---- */

/** Source line for a line reported against a document's .build.tex. */
export function buildLineToSource(realPath, line) {
  return buildToSrcLine(lineMapFor(realPath), line);
}

// Tries the doc's .build.tex name first (what the engine actually read for
// processed files) — translating the source line to its build line — then the
// raw path (unprocessed .tex children compile as-is, lines match).
// `lineNo` (optional) overrides the cursor line — Ctrl+click passes the
// clicked line so the jump matches the mouse, not the previous caret.
// `word` (optional) is the exact word under the click/caret: the PDF then
// highlights THAT word at the target, not just the line.
export async function forwardSearch(lineNo, word) {
  const v = activeView();
  const d = state.documents[state.activeIndex];
  // A collaborator's document: the host has the PDF's SyncTeX index.
  if (v && d && d.remote && collabHooks.synctexView) {
    const line = typeof lineNo === 'number' && lineNo > 0
      ? Math.min(lineNo, v.state.doc.lines)
      : v.state.doc.lineAt(v.state.selection.main.head).number;
    try {
      const loc = await collabHooks.synctexView(d, line);
      if (loc && loc.page) {
        state.previewVisible = true;
        const prev = await import('../pdf/preview.js');
        await prev.showPdfLocation(loc.page, loc.x, loc.y, word);
      }
    } catch (_) { /* no record there */ }
    return;
  }
  if (!v || !d || d.kind || !d.path || !state.lastPdfPath) return;
  const line = typeof lineNo === 'number' && lineNo > 0
    ? Math.min(lineNo, v.state.doc.lines)
    : v.state.doc.lineAt(v.state.selection.main.head).number;
  const loc = await synctexLocate(d.path, line);
  if (loc) {
    state.previewVisible = true;
    const prev = await import('../pdf/preview.js');
    await prev.showPdfLocation(loc.page, loc.x, loc.y, word);
  }
}

/** Source line → { page, x, y } in the last PDF, or null. Also what the host
 *  answers a collaborator's forward search with. */
export async function synctexLocate(docPath, line) {
  if (!state.lastPdfPath) return null;
  const { synctexView } = await import('../core/platform.js');
  // The engine compiled the copy that lives in the project's working
  // directory, not a file next to the document.
  const buildTex = sourceToBuildPath(docPath) || docPath.replace(/\.(tex|pltx)$/i, '') + '.build.tex';
  const map = lineMapFor(docPath);
  for (const tex of [buildTex, docPath]) {
    try {
      const qLine = tex === buildTex ? srcToBuildLine(map, line) : line;
      const loc = await synctexView(tex, qLine, state.lastPdfPath);
      if (loc && loc.page) return { page: loc.page, x: loc.x, y: loc.y };
    } catch (_) { /* try the next candidate */ }
  }
  return null;
}

/** After a background compile: show in the PDF the place being edited, if
 *  it is not already visible (TeXpresso's live view, in Word's spirit — you
 *  see what you write). Silent: no flash, no viewer opened, and never while
 *  the PDF is the thing being looked at (the last interaction was there). */
export async function followCursorInPdf() {
  const v = activeView();
  const d = state.documents[state.activeIndex];
  if (!v || !d || d.kind || !d.path || !state.lastPdfPath || !state.previewVisible) return;
  const line = v.state.doc.lineAt(v.state.selection.main.head).number;
  const { synctexView } = await import('../core/platform.js');
  const buildTex = sourceToBuildPath(d.path) || d.path.replace(/\.(tex|pltx)$/i, '') + '.build.tex';
  try {
    const loc = await synctexView(buildTex, srcToBuildLine(lineMapFor(d.path), line), state.lastPdfPath);
    if (loc && loc.page) {
      const prev = await import('../pdf/preview.js');
      prev.revealPdfLocation(loc.page, loc.y);
    }
  } catch (_) { /* a line SyncTeX does not know (preamble, a cell): stay put */ }
}

/* ---- move cell / line (Alt+↑ / Alt+↓, Jupyter/VSCode-style) ---- */
// Inside a cell the WHOLE cell block moves one line per press (hold to glide);
// outside, the regular line move runs. Returns true at document edges so the
// default line-move can never split a cell apart.
function moveCell(view, dir) {
  const st = view.state;
  const sel = st.selection.main;
  const ln = st.doc.lineAt(sel.head).number;
  const cell = parseCells(st).find((c) => ln >= c.headerLine && ln <= c.endLine);
  if (!cell) return false;
  const first = st.doc.line(cell.headerLine);
  const last = st.doc.line(cell.endLine);
  const block = st.sliceDoc(first.from, last.to);
  if (dir < 0) {
    if (cell.headerLine <= 1) return true;
    const prev = st.doc.line(cell.headerLine - 1);
    view.dispatch({
      changes: { from: prev.from, to: last.to, insert: block + '\n' + prev.text },
      selection: { anchor: sel.head - (prev.length + 1) },
      scrollIntoView: true,
    });
  } else {
    if (cell.endLine >= st.doc.lines) return true;
    const next = st.doc.line(cell.endLine + 1);
    view.dispatch({
      changes: { from: first.from, to: next.to, insert: next.text + '\n' + block },
      selection: { anchor: sel.head + (next.length + 1) },
      scrollIntoView: true,
    });
  }
  return true;
}
export const moveCellOrLineUp = (view) => moveCell(view, -1) || moveLineUp(view);
export const moveCellOrLineDown = (view) => moveCell(view, 1) || moveLineDown(view);

/* ---- wrap selection in an environment (TeXstudio's "surround with…") ---- */
export function wrapInEnvironment(env) {
  const v = activeView();
  if (!v || !env) return;
  const st = v.state;
  const sel = st.selection.main;
  if (sel.empty) {
    // No selection → insert an empty environment with the caret inside.
    const line = st.doc.lineAt(sel.head);
    const indent = (line.text.match(/^[ \t]*/) || [''])[0];
    const head = `\\begin{${env}}\n${indent}  `;
    v.dispatch({
      changes: { from: sel.head, insert: `${head}\n${indent}\\end{${env}}` },
      selection: { anchor: sel.head + head.length },
      scrollIntoView: true,
    });
  } else {
    // Whole-line wrap: the selected lines become the environment body.
    const fromLine = st.doc.lineAt(sel.from);
    const toLine = st.doc.lineAt(sel.to);
    const indent = (fromLine.text.match(/^[ \t]*/) || [''])[0];
    const inner = st.sliceDoc(fromLine.from, toLine.to);
    const body = inner.split('\n').map((l) => (l.trim() ? '  ' + l : l)).join('\n');
    const text = `${indent}\\begin{${env}}\n${body}\n${indent}\\end{${env}}`;
    v.dispatch({
      changes: { from: fromLine.from, to: toLine.to, insert: text },
      selection: { anchor: fromLine.from, head: fromLine.from + text.length },
      scrollIntoView: true,
    });
  }
  v.focus();
}

/** The same, with an environment the user types. */
export async function wrapInAskedEnvironment() {
  const env = await promptDialog(t('Nombre del entorno (por ejemplo, theorem o tcolorbox):', 'Environment name (for instance theorem or tcolorbox):'),
    { title: t('Envolver en un entorno', 'Wrap in an environment'), placeholder: 'theorem', okLabel: t('Envolver', 'Wrap') });
  wrapInEnvironment((env || '').trim());
}

/**
 * The range a formatting command (bold, italic, colour, size…) applies to.
 *
 * A \py{…} is a value of the text like any word, so formatting it must wrap
 * the WHOLE command: with the caret inside `\py{x}` (or a selection that cuts
 * through one), Bold used to insert `\textbf{}` into the Python expression
 * and break it. The same for the condition of a \pyif; its two texts are
 * ordinary LaTeX and are formatted as such.
 */
export function formatRange(state, sel = state.selection.main) {
  let { from, to } = sel;
  const first = state.doc.lineAt(from), last = state.doc.lineAt(to);
  const base = first.from;
  const text = state.doc.sliceString(base, last.to);
  const spans = findPyExprs(text).map((e) => [e.start, e.end]);
  for (const e of findPyIfExprs(text)) spans.push([e.start, e.thenAt != null ? e.thenAt - 1 : e.end, e.end]);
  for (const [s0, inner, e0] of spans.map((x) => (x.length === 2 ? [x[0], x[1], x[1]] : x))) {
    const s = base + s0, cut = base + inner, e = base + e0;
    // caret or an end of the selection inside the command (\pyif: inside its condition)
    const inside = (p) => p > s && p < cut;
    if (inside(from) || inside(to) || (from === to && from === s)) {
      from = Math.min(from, s);
      to = Math.max(to, e);
    }
  }
  return { from, to };
}

export function wrap(before, after = '') {
  const v = activeView();
  if (!v) return;
  const sel = formatRange(v.state);
  const selected = v.state.sliceDoc(sel.from, sel.to);
  v.dispatch({
    changes: { from: sel.from, to: sel.to, insert: before + selected + after },
    selection: { anchor: sel.from + before.length, head: sel.from + before.length + selected.length },
  });
  v.focus();
}
