// VSCode/Jupyter-style Python cells embedded in a .tex document.
//
// A cell is the region between `%#python` and `%#end`. Both markers are LaTeX
// comments, so the file stays valid LaTeX — but Pyx HIDES the markers entirely
// (they are replaced by the cell's toolbar and output blocks) so the editor
// looks exactly like a VSCode notebook cell. Typing the markers creates a cell;
// the cell is removed with its trash button (or by deleting the lines).
//
// CELL IDENTITY — read before changing anything here.
//
// The opening marker carries a stable identifier: `%#python id=a1b2c3d4`. It
// is what a result is filed under, and it is what makes the notebook model
// hold together:
//
//   * Editing a cell while it runs no longer loses the result (the key does
//     not depend on the code).
//   * Two cells with identical code are two cells, not one.
//   * Results can be stored in the .pltx and restored on open, matched back to
//     the exact cell that produced them.
//   * A result whose cell has changed since it ran is marked STALE instead of
//     silently passing for current — in an engineering document, a number that
//     no longer matches its formula is the most expensive kind of bug.
//
// Ids are written automatically the first time a cell runs, so existing
// documents migrate by being used. Until then a cell falls back to its ordinal.

import { StateField, StateEffect } from '@codemirror/state';
import { EditorView, Decoration, WidgetType, ViewPlugin } from '@codemirror/view';
import { classifyPythonCached } from './py-highlight.js';
import { state as appState } from '../core/state.js';
import { dirOf, baseName } from '../core/paths.js';
import {
  notebookRefs, resolveLinkPath, loadNotebook, documentReads, documentDefs,
} from './notebooks.js';
import { findPyExprs, collectPyIfConds } from '../compile/latex-bridge.js';
import { randomId } from '../core/hash.js';
import { openExternal } from '../core/platform.js';
import { docIdOf } from './doc-id.js';
import {
  CELL_OPEN, CELL_CLOSE, cellKey, parseCells, cellAtLine,
} from './cell-parse.js';
import {
  runCellCode, withKernelLock, interruptKernel, recordRender, takeRestartReason,
  nsRecord, nsFail, nsMarkStale, nsDrop, nsIsStale, nsPlan, nsImmutable, execKey, programOf, forgetNames,
  ensureStarNames, resolveNotebook, runLinkEntry, saveNotebookValues, nsHasRun,
} from './cell-runner.js';
import { analyzePython } from './py-deps.js';
import { executePlan, downstreamOf } from './dep-plan.js';
import { general } from '../solid/stores/settingsStore.js';
import { broadcastCellRefresh } from './setup.js';
import { getOutput, setOutput, deleteOutput, clearDoc, gcDoc } from './cell-outputs.js';
import { createRichFrame, sanitizeFragment, needsIsolation, guardLinks, stripPandasStyle } from './rich-frame.js';
import { renderMath } from './math-render.js';
import { ansiFragment, ansiRuns } from './ansi.js';
// The shared icon set, for the cell's context menus (`MI` = menu icons).
import { icons as MI } from '../solid/components/ribbon/icons.js';

// Python cells work in any text document (.pltx, .tex or unsaved): you can drop
// cells into a .tex too — on save it is offered as .pltx (handled in docStore).
export function pyxActive() {
  const d = appState.documents[appState.activeIndex];
  return !!d && !d.kind;
}

// Cell outputs open as document TABS (VSCode-style), not auxiliary windows.
export function openImageTab(src) {
  import('../solid/stores/docStore.js').then((m) => m.openImageTab(src));
}
export function openHtmlTab(html) {
  import('../solid/stores/docStore.js').then((m) => m.openHtmlTab(html));
}

// The cell parser is a separate, DOM-free module (cell-parse.js) so the
// compiler, the document store and the tests can use it without pulling the
// editor in. Re-exported here because everything cell-shaped is imported from
// this module.
export {
  parseCells, cellAtLine,
} from './cell-parse.js';
import { t as tr } from '../core/i18n.js';
import { CellOutput } from './cell-output.js';
import { onFocusBar, CellToolbar, I, barToggles, iconBtn, cellMenu, expandBtn, appendLongText } from './cell-head.js';
import { docPath, runCellByKey, deleteCellByKey, runCellsAbove, runCellsBelow, splitCellByKey, insertCellNear, cellText, hasOutput, outputText, copyText, runCellAtCursor, runCellAndAdvance, execCellFor, runAllCells, selectCellOrAll, clearCellOutputs, insertCellTemplate } from './cell-actions.js';
export { runCellByKey, deleteCellByKey, runCellsAbove, runCellsBelow, splitCellByKey, insertCellNear, cellText, hasOutput, outputText, copyText, runCellAtCursor, runCellAndAdvance, execCellFor, runAllCells, selectCellOrAll, clearCellOutputs, insertCellTemplate } from './cell-actions.js';
export { I, barToggles, iconBtn, cellMenu, expandBtn, appendLongText } from './cell-head.js';


export const refreshCells = StateEffect.define();
export const toggleCollapse = StateEffect.define();    // collapse the cell's CODE
export const toggleOutCollapse = StateEffect.define(); // collapse the cell's OUTPUT
// Collapse/expand EVERY cell at once (value: boolean). NOT the same as hiding
// outputs — the cells just fold to a thin cap and can be reopened individually.
const setAllCollapse = StateEffect.define();
const setAllOutCollapse = StateEffect.define();

function makeToggleSet(effect, allEffect) {
  return StateField.define({
    create: () => new Set(),
    update(value, tr) {
      let s = value;
      for (const e of tr.effects) {
        if (e.is(effect)) {
          s = new Set(s);
          if (s.has(e.value)) s.delete(e.value);
          else s.add(e.value);
        } else if (allEffect && e.is(allEffect)) {
          s = e.value ? new Set(parseCells(tr.state).map(cellKey)) : new Set();
        }
      }
      return s;
    },
  });
}
const collapsedCells = makeToggleSet(toggleCollapse, setAllCollapse);
const collapsedOutputs = makeToggleSet(toggleOutCollapse, setAllOutCollapse);

// Fold (or unfold) every cell's CODE and OUTPUT in one shot.
export function collapseAllCells(view, collapsed) {
  if (!pyxActive()) return;
  view.dispatch({ effects: [setAllCollapse.of(collapsed), setAllOutCollapse.of(collapsed)] });
}

// When on, cell outputs collapse to a thin cap so the document takes less
// space — calculations still run and still compile into the PDF.
const setHideOutputs = StateEffect.define();
const hideOutputsState = StateField.define({
  create: () => !!appState.hideOutputs, // keep the toggle consistent across documents
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setHideOutputs)) value = e.value;
    return value;
  },
});
export function setOutputsHidden(view, hidden) {
  view.dispatch({ effects: setHideOutputs.of(hidden) });
}

/* ---------- helpers ---------- */
export async function activeCwd() {
  const d = appState.documents[appState.activeIndex];
  const local = dirOf(d?.path);
  if (!d || !d.path) return local;
  // The kernel must run from the PROJECT ROOT's folder, not this file's:
  // otherwise a cell run from an \input'ed chapter saves its figures into a
  // second image folder next to the chapter (the duplicated-folders bug) and
  // relative paths behave differently between manual runs and compiles.
  // Dynamic import — compiler.js statically imports this module.
  try {
    const m = await import('../compile/compiler.js');
    return (await m.activeRootDir()) || local;
  } catch (_) {
    return local;
  }
}

/**
 * Give every cell in the document a stable id, in ONE transaction.
 *
 * Called before any execution. Assigning ids one at a time inside the run loop
 * would invalidate the cell positions mid-iteration; doing it up front keeps
 * the run over a single, consistent snapshot.
 */
export function ensureCellIds(view) {
  const cells = parseCells(view.state);
  const changes = [];
  const seen = new Set();
  for (const c of cells) {
    const header = view.state.doc.line(c.headerLine);
    if (c.id && !seen.has(c.id)) { seen.add(c.id); continue; }
    if (c.id) {
      // A copy of another cell (pasted, duplicated line): two cells sharing an
      // id share one output. The later one gets its own.
      const m = /\bid\s*=\s*([A-Za-z0-9_-]{1,32})/.exec(header.text);
      if (m) {
        let fresh = randomId();
        while (seen.has(fresh)) fresh = randomId();
        seen.add(fresh);
        const from = header.from + m.index + m[0].length - m[1].length;
        changes.push({ from, to: from + m[1].length, insert: fresh });
      }
      continue;
    }
    const at = header.from + header.text.indexOf(CELL_OPEN) + CELL_OPEN.length;
    changes.push({ from: at, insert: ` id=${randomId()}` });
  }
  if (changes.length) view.dispatch({ changes, annotations: [] });
  return parseCells(view.state);
}


/* ---------- Python syntax highlighting inside cells ----------
   The token palette itself lives in py-highlight.js, which parses the cell
   with the real Python grammar so calls, properties, types, parameters and
   constants can be told apart the way VSCode tells them apart. Here we only
   decide WHAT to tokenize: the cells that intersect the viewport. In a heavy
   document that turns per-keystroke work from O(all cells) into O(visible),
   and a cell is always tokenized whole, so partial visibility still colors
   correctly. */
function buildPythonDeco(view) {
  try {
    return buildPythonDecoUnsafe(view);
  } catch (_) {
    return Decoration.none; // never let the syntax overlay break the editor
  }
}

function buildPythonDecoUnsafe(view) {
  const state = view.state;
  const ranges = [];
  for (const cell of parseCells(state)) {
    const cellFrom = state.doc.line(cell.headerLine).from;
    const cellTo = state.doc.line(cell.endLine).to;
    const visible = view.visibleRanges.some((r) => r.to >= cellFrom && r.from <= cellTo);
    if (!visible) continue;
    if (cell.endLine - 1 < cell.headerLine + 1) continue;
    const from = state.doc.line(cell.headerLine + 1).from;
    const to = state.doc.line(cell.endLine - 1).to;
    const code = state.doc.sliceString(from, to);
    for (const m of classifyPythonCached(code)) {
      ranges.push(Decoration.mark({ class: m.cls }).range(from + m.from, from + m.to));
    }
  }
  return Decoration.set(ranges, true);
}
const pythonHighlight = ViewPlugin.fromClass(
  class {
    constructor(view) { this.decorations = buildPythonDeco(view); }
    update(u) {
      if (u.docChanged || u.viewportChanged) this.decorations = buildPythonDeco(u.view);
    }
  },
  { decorations: (v) => v.decorations }
);

/* ---------- output garbage collection ----------
   Outputs outlive the edit that produced them on purpose (you can rewrite a
   cell and still read what it printed), but a deleted cell's result is dead
   weight — and with figures attached, expensive dead weight. A debounced
   sweep drops everything whose cell no longer exists. */
const cellGc = ViewPlugin.fromClass(class {
  constructor(view) { this.view = view; this.timer = 0; }
  update(u) {
    if (!u.docChanged) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      const st = this.view.state;
      gcDoc(docIdOf(st), new Set(parseCells(st).map(cellKey)));
    }, 4000);
  }
  destroy() { clearTimeout(this.timer); }
});

/* ---------- main decorations: hide markers, show toolbar/code/output ---------- */
// Which cell (if any) currently contains the cursor — gets the blue active bar.
function activeCellKey(state) {
  const ln = state.doc.lineAt(state.selection.main.head).number;
  const c = cellAtLine(parseCells(state), ln);
  return c ? cellKey(c) : null;
}

function buildDecorations(state) {
  try {
    return buildDecorationsUnsafe(state);
  } catch (_) {
    // A decoration set must NEVER throw out of a state-field update: CodeMirror
    // applies it inside EditorState.update, so an exception there corrupts the
    // whole transaction and can take the editor (and the app) down.
    return Decoration.none;
  }
}

/** Cells whose own code is unchanged but that depend on one that changed
 *  (or that the last run left outdated): the cascade marimo shows. */
function upstreamStale(cells, docId) {
  const out = new Set();
  if (!cells.length) return out;
  const changed = new Set();
  const path = docPath(docId);
  cells.forEach((c, i) => {
    const o = getOutput(docId, cellKey(c));
    if (o && !o.running && o.codeHash && o.codeHash !== c.codeHash) changed.add(i);
    // (A cell whose last run failed shows its error; it is not "outdated".)
    else if (o && !o.running && o.ok !== false && nsIsStale(execKey(path, docId, c))) out.add(i);
  });
  if (changed.size) {
    for (const i of downstreamOf(cells.map((c) => analyzePython(c.code)), changed, nsImmutable())) out.add(i);
  }
  return out;
}

function buildDecorationsUnsafe(state) {
  const cells = parseCells(state);
  const docId = docIdOf(state);
  const outdated = upstreamStale(cells, docId);
  const collapsed = state.field(collapsedCells);
  const outCollapsed = state.field(collapsedOutputs);
  const hidden = state.field(hideOutputsState);
  const active = activeCellKey(state);
  const doc = state.doc;
  const ranges = [];

  for (const cell of cells) {
    const key = cellKey(cell);
    const output = getOutput(docId, key);
    // A result produced by DIFFERENT code than the cell currently holds.
    const ownStale = !!(output && !output.running && output.codeHash
      && output.codeHash !== cell.codeHash);
    const stale = ownStale ? true
      : (output && !output.running && outdated.has(cell.index) ? 'upstream' : false);
    const isCollapsed = collapsed.has(key);
    const isActive = key === active;
    const header = doc.line(cell.headerLine);
    const end = doc.line(cell.endLine);
    const afterEnd = cell.endLine < doc.lines ? doc.line(cell.endLine + 1).from : end.to;

    // Toolbar replaces the %#python line's TEXT (inline replace that stays
    // within the marker line) so the first code line keeps its own decoration
    // and sits flush inside the cell. When collapsed it spans the code lines too.
    const hasCode = cell.endLine - 1 >= cell.headerLine + 1;
    const toolbarTo = isCollapsed && hasCode ? doc.line(cell.endLine - 1).to : header.to;
    // Collapse the marker lines' empty text height so the widget defines the row.
    ranges.push(Decoration.line({ class: 'cm-cell-shell' }).range(header.from));
    ranges.push(Decoration.line({ class: 'cm-cell-shell' }).range(end.from));
    ranges.push(
      Decoration.replace({ widget: new CellToolbar(cell, output, isCollapsed, isActive, stale) })
        .range(header.from, toolbarTo)
    );

    // Code lines (only when expanded) get the cell background.
    if (!isCollapsed) {
      for (let ln = cell.headerLine + 1; ln <= cell.endLine - 1; ln++) {
        const line = doc.line(ln);
        ranges.push(Decoration.line({ class: isActive ? 'cm-cell-code active' : 'cm-cell-code' }).range(line.from));
      }
    }

    // Output replaces the %#end line's text (inline), hiding the marker.
    ranges.push(
      Decoration.replace({
        widget: new CellOutput(key, output, isActive, hidden,
          outCollapsed.has(key), cell.headerLine, stale),
      }).range(end.from, end.to)
    );
  }
  return Decoration.set(ranges, true);
}

// The "which cell is active" tracker used to be a MODULE-level variable, so
// two panes showing the same document fought over it: moving the caret in one
// left the other's highlight stale. It belongs to the field's own value.
const cellDecorations = StateField.define({
  create: (state) => ({ deco: buildDecorations(state), active: activeCellKey(state) }),
  update(value, tr) {
    const fx = tr.effects.some((e) => e.is(refreshCells)
      || e.is(toggleCollapse) || e.is(toggleOutCollapse) || e.is(setHideOutputs)
      || e.is(setAllCollapse) || e.is(setAllOutCollapse));
    let active = value.active;
    let activeChanged = false;
    if (tr.selection || tr.docChanged) {
      const a = activeCellKey(tr.state);
      if (a !== active) { active = a; activeChanged = true; }
    }
    if (tr.docChanged || fx || activeChanged) {
      return { deco: buildDecorations(tr.state), active };
    }
    return { deco: value.deco.map(tr.changes), active };
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
});

// A click on the bar beside the CODE lines (a ::before of each line) folds
// the cell. Handled at the editor, because those lines are CodeMirror's.
const codeBarClicks = EditorView.domEventHandlers({
  mousedown(e, view) {
    if (e.button !== 0) return false;
    const line = e.target && e.target.closest ? e.target.closest('.cm-cell-code') : null;
    if (!line || !onFocusBar(line, e)) return false;
    let pos;
    try { pos = view.posAtDOM(line); } catch (_) { return false; }
    const cell = cellAtLine(parseCells(view.state), view.state.doc.lineAt(pos).number);
    if (!cell) return false;
    e.preventDefault();
    view.dispatch({ effects: toggleCollapse.of(cellKey(cell)) });
    return true;
  },
});

export const cellsExtension = [
  collapsedCells, collapsedOutputs, hideOutputsState, cellDecorations,
  pythonHighlight, cellGc, codeBarClicks,
];
