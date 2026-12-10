// CodeMirror 6 setup + the multi-pane editor host (VSCode-style splits).
//
// Each pane owns one EditorView. Per-document EditorStates live in `docStates`
// when no pane shows them. When two panes show the SAME document, each pane
// has its own forked state (independent cursor/scroll, like VSCode) and edits
// are forwarded between the views as annotated transactions so the text never
// diverges.

import { EditorState, Compartment, Transaction } from '@codemirror/state';
import { showMinimap } from '@replit/codemirror-minimap';
import {
  EditorView,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightWhitespace,
  highlightTrailingWhitespace,
  drawSelection,
  dropCursor,
  keymap,
  rectangularSelection,
  crosshairCursor,
} from '@codemirror/view';
import { valueHover } from './value-hover.js';
import { addCursorVertically } from './column-select.js';
import {
  StreamLanguage,
  indentOnInput,
  indentUnit,
  bracketMatching,
  codeFolding,
  foldGutter,
  foldKeymap,
} from '@codemirror/language';
import { stex } from '@codemirror/legacy-modes/mode/stex';
import {
  defaultKeymap, history, historyKeymap, indentWithTab, insertNewline,
} from '@codemirror/commands';
import { search, searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { closeBrackets, closeBracketsKeymap, autocompletion } from '@codemirror/autocomplete';

import { state as appState } from '../core/state.js';
import { docIdFacet, syncAnnotation, remoteAnnotation } from './doc-id.js';
import { collabHooks } from '../collab/hooks.js';
import { remoteCarets } from '../collab/carets.js';
import { aiMarks, aiAnnotation, aiEdit, aiCaret, aiClear, isAiDocEffect, aiInfo, revertChanges } from './ai-marks.js';
import { cellsExtension, selectCellOrAll, refreshCells } from './cells.js';
import {
  toggleLineComment, formatRange, smartEnter, smartTab, moveCellOrLineUp, moveCellOrLineDown,
} from './commands.js';
import { bookmarks, toggleBookmarkAtCursor, nextBookmark, prevBookmark } from './bookmarks.js';
import { calcCompletions, pyBraceTrigger, learnPicks } from './autocomplete.js';
import { pyGhost } from './py-ghost.js';
import { latexPairs } from './latex-pairs.js';
import { symbolRender } from './symbol-render.js';
import { cellGhost } from './cell-ghost.js';
import { pyLint } from './py-lint.js';
import { latexLint } from './latex-lint-ext.js';
import { latexExtras } from './latex-extras.js';
import { pySignatures } from './py-signature.js';
import { parseCells as parseCellsFor, cellAtLine } from './cell-parse.js';
import { pasteTables } from './paste-table.js';
import { cursorHistory, historyBack, historyForward } from './cursor-history.js';
import { runMacroIndex } from './macros.js';
import { lintKeymap, previousDiagnostic } from '@codemirror/lint';
import { latexHighlight } from './latex-highlight.js';
import { indentGuides } from './indent-guides.js';
import { pyxSearchPanel } from './search-panel.js';
import { dynamicKeys } from './dynamic-keys.js';
import { pathLinks } from './link-paths.js';
import { latexFold } from './latex-fold.js';
import { hoverPolicy } from './hover-policy.js';
import { lintHover } from './lint-hover.js';
import { spellCheck, spellRefresh } from './spellcheck.js';
import { setDocSnap, scheduleDerived } from '../solid/stores/structureStore.js';
import { gv } from '../solid/stores/settingsStore.js';

// (syncAnnotation — doc-id.js — marks transactions that were forwarded from a
// sibling pane, which prevents loops.)

/** Wrap the selection (or leave the caret inside) — outside Python cells. */
function latexWrap(view, before, after) {
  const sel = view.state.selection.main;
  const ln = view.state.doc.lineAt(sel.head).number;
  if (cellAtLine(parseCellsFor(view.state), ln)) return false;
  const rng = formatRange(view.state);
  const text = view.state.sliceDoc(rng.from, rng.to);
  view.dispatch({
    changes: { from: rng.from, to: rng.to, insert: before + text + after },
    selection: { anchor: rng.from + before.length, head: rng.from + before.length + text.length },
  });
  return true;
}

/* ---------- minimap (VSCode-style), toggleable from Configuración ---------- */
const minimapCompartment = new Compartment();
const mkMinimap = () => showMinimap.compute([], () => ({
  create: () => ({ dom: document.createElement('div') }),
  displayText: 'blocks',
  showOverlay: 'always',
}));
const minimapExt = () => minimapCompartment.of(gv('minimap') === true ? mkMinimap() : []);

/** Turn the minimap on/off LIVE in every pane and every stored doc state. */
export function setMinimapEnabled(on) {
  const eff = minimapCompartment.reconfigure(on ? mkMinimap() : []);
  for (const vw of paneViews.values()) {
    try { vw.dispatch({ effects: eff }); } catch (_) {}
  }
  for (const [id, st] of docStates) {
    try { docStates.set(id, st.update({ effects: eff }).state); } catch (_) {}
  }
}

/* ---------- editor options (Configuración → Editor / Autocompletado) ----------
 *
 * Everything the user can switch on or off that is BEHAVIOUR rather than
 * appearance lives in one compartment, so changing a checkbox reconfigures
 * every open pane AND every stored document state at once — no reload, no lost
 * cursor, no lost undo history. Appearance (font, spacing, rulers, cursor
 * width) goes through CSS instead: see settingsStore.applyGeneral.
 */
const optsCompartment = new Compartment();

/* Completion source honoring "distinguir mayúsculas y minúsculas".
 *
 * CodeMirror filters candidates case-insensitively and has no switch for it, so
 * the strict mode is applied HERE: the options that do not share the typed
 * prefix exactly are dropped, and `validFor` is removed so every extra
 * keystroke re-queries instead of reusing the loose client-side filter.
 * The leading backslash of a LaTeX command is ignored on both sides. */
async function completionSource(context) {
  const res = await calcCompletions(context);
  if (!res || !res.options || gv('completionCaseSensitive') !== true) return res;
  const typed = context.state.sliceDoc(res.from, context.pos).replace(/^\\/, '');
  if (!typed) return res;
  const options = res.options.filter(
    (o) => String(o.label || '').replace(/^\\/, '').startsWith(typed),
  );
  return { ...res, options, validFor: undefined };
}

const clampInt = (v, def, lo, hi) => {
  const n = Math.round(+v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def;
};

/** The live extension set for every option in Configuración → Editor. */
function editorOptions() {
  const tabSize = clampInt(gv('tabSize'), 4, 1, 16);
  const ext = [
    EditorState.tabSize.of(tabSize),
    // What Tab and auto-indent actually insert.
    indentUnit.of(gv('indentWithSpaces') === false ? '\t' : ' '.repeat(tabSize)),
  ];
  if (gv('autoIndent') !== false) ext.push(indentOnInput());
  if (gv('lineWrap') !== false) ext.push(EditorView.lineWrapping);
  if (gv('indentGuidesOn') !== false) ext.push(indentGuides);
  if (gv('activeLine') !== false) ext.push(highlightActiveLine(), highlightActiveLineGutter());
  if (gv('matchBrackets') !== false) ext.push(bracketMatching());
  // ( [ { always close (and \[ \]), a selection goes inside a bracket or
  // a command; CodeMirror's own closeBrackets still does the quotes.
  if (gv('closeBrackets') !== false) ext.push(latexPairs, closeBrackets());
  if (gv('selectionMatches') !== false) ext.push(highlightSelectionMatches());
  if (gv('showWhitespace') === true) ext.push(highlightWhitespace());
  if (gv('showTrailingWs') === true) ext.push(highlightTrailingWhitespace());
  // Live "ghost" values shown after each \py{…} (Mathcad/MATLAB-style). It
  // lives here so switching it off in Configuración drops the decorations at
  // once: the plugin recomputes only on edits, never on a plain settings read.
  if (gv('pyGhost') !== false) ext.push(pyGhost, cellGhost);
  // \textordfeminine as «ª», and «Mis símbolos» from an SVG as their drawing.
  if (gv('renderSymbols') !== false) ext.push(symbolRender);
  // "Zoom con Ctrl + rueda" is NOT an editor extension: main.jsx swallows every
  // Ctrl+wheel in the capture phase (WebView2 would otherwise zoom the whole
  // interface), and CodeMirror ignores any event already defaultPrevented. The
  // zoom therefore lives next to that listener.
  // TeXstudio's "Cursor Surrounding Lines": never let the caret touch the edge.
  const margin = clampInt(gv('cursorMargin'), 0, 0, 30);
  if (margin > 0) {
    ext.push(EditorView.scrollMargins.of((view) => {
      const h = view.defaultLineHeight * margin;
      return { top: h, bottom: h };
    }));
  }
  if (gv('completion') !== false) {
    ext.push(autocompletion({
      override: [completionSource],
      activateOnTyping: gv('completionOnTyping') !== false,
      selectOnOpen: gv('completionSelectFirst') !== false,
      icons: gv('completionIcons') !== false,
    }));
  }
  return ext;
}

/** Re-apply Configuración → Editor to every pane and every stored document. */
export function applyEditorSettings() {
  const eff = optsCompartment.reconfigure(editorOptions());
  for (const vw of paneViews.values()) {
    try { vw.dispatch({ effects: eff }); } catch (_) {}
  }
  for (const [id, st] of docStates) {
    try { docStates.set(id, st.update({ effects: eff }).state); } catch (_) {}
  }
}

// Debounced mirror of the active document → drives the side panel, breadcrumbs
// and word count.
//
// We publish CodeMirror's immutable `Text` (a rope), never a string: the old
// code called `doc.toString()` on every keystroke, so a 30 MB project allocated
// and threw away 30 MB per character typed. Holding the rope is O(1); the
// consumers stream it line by line.
let docTextTimer = null;
function pushDocText(doc, docId) {
  clearTimeout(docTextTimer);
  docTextTimer = setTimeout(() => {
    // 200 ms is long enough to change tabs in. The timer then published the
    // PREVIOUS document's text over the one just shown, and the structure
    // panel, the breadcrumbs and the word count described a document that
    // was no longer on screen until the next edit.
    const shown = paneDocs.get(appState.activePaneId);
    if (shown !== undefined && shown !== docId) return;
    publishDoc(doc);
  }, 200);
}

function publishDoc(doc) {
  setDocSnap(doc);
  scheduleDerived(doc);
}


// Called on every document edit (wired by main.jsx to the live compiler —
// injected to avoid a static import cycle: compiler imports this module).
let changeHandler = null;
export function setChangeHandler(fn) {
  changeHandler = fn;
}
// Anyone else who needs to know that a document's text changed (the AI's
// marks follow the user's edits): fn(docId, transactions).
const docListeners = new Set();
export function onDocChanged(fn) { docListeners.add(fn); return () => docListeners.delete(fn); }

/* ---------- panes ---------- */
const paneViews = new Map(); // paneId -> EditorView
// Font size / family / line height changed (Configuración or Ctrl+wheel):
// measure every editor again now, so the gutters follow at once.
if (typeof window !== 'undefined') {
  window.addEventListener('pyx:editor-metrics', () => {
    for (const vw of paneViews.values()) { try { vw.requestMeasure(); } catch (_) {} }
  });
}
const paneDocs = new Map();  // paneId -> docId whose state the view holds
const docStates = new Map(); // docId -> EditorState (canonical when unmounted)

function viewsOfDoc(docId, exceptPane = null) {
  const out = [];
  for (const [pid, vw] of paneViews) {
    if (pid !== exceptPane && paneDocs.get(pid) === docId) out.push(vw);
  }
  return out;
}

// Mark the matching document modified, keep the status-bar cursor fresh, and
// forward edits to sibling panes showing the same document.
function makeUpdateListener(docId) {
  return EditorView.updateListener.of((u) => {
    if (u.docChanged) {
      const doc = appState.documents.find((d) => d.id === docId);
      if (doc && !doc.modified && (!collabHooks.modified || collabHooks.modified(docId))) doc.modified = true;
      pushDocText(u.state.doc, docId);

      const fromSync = u.transactions.some((tr) => tr.annotation(syncAnnotation));
      // Shared session: what was typed HERE goes out to the others. Echoes
      // from a sibling pane and edits that came in from the others do not.
      if (!fromSync && collabHooks.local) {
        for (const tr of u.transactions) {
          if (tr.docChanged && !tr.annotation(remoteAnnotation)) collabHooks.local(docId, tr.changes, tr.startState.doc);
        }
      }
      if (!fromSync && changeHandler) changeHandler();
      if (!fromSync) for (const fn of docListeners) { try { fn(docId, u.transactions); } catch (_) { /* a listener's own problem */ } }
      if (!fromSync) {
        // Which pane produced this update?
        let srcPane = null;
        for (const [pid, vw] of paneViews) if (vw === u.view) { srcPane = pid; break; }
        for (const vw of viewsOfDoc(docId, srcPane)) {
          for (const tr of u.transactions) {
            if (!tr.docChanged) continue;
            // Another person's (or the AI's) edit stays out of the sibling's
            // undo history too; the AI's marks go with it.
            const annotations = tr.annotation(remoteAnnotation) || tr.annotation(aiAnnotation)
              ? [syncAnnotation.of(true), Transaction.addToHistory.of(false)]
              : syncAnnotation.of(true);
            vw.dispatch({ changes: tr.changes, annotations, effects: tr.effects.filter(isAiDocEffect), filter: false });
          }
        }
      }
    }
    if (!u.docChanged) {
      // The AI's caret moved or its marks were accepted: the same in the
      // sibling panes showing this document.
      const effs = u.transactions.filter((tr) => !tr.annotation(syncAnnotation)).flatMap((tr) => tr.effects.filter(isAiDocEffect));
      if (effs.length) {
        let srcPane = null;
        for (const [pid, vw] of paneViews) if (vw === u.view) { srcPane = pid; break; }
        for (const vw of viewsOfDoc(docId, srcPane)) vw.dispatch({ effects: effs, annotations: syncAnnotation.of(true) });
      }
    }
    if ((u.selectionSet || u.docChanged) && collabHooks.selection) collabHooks.selection(docId, u.view);
    if (u.selectionSet || u.docChanged) {
      const head = u.state.selection.main.head;
      const line = u.state.doc.lineAt(head);
      appState.cursor = { line: line.number, col: head - line.from + 1 };
    }
  });
}

export function createDocState(docId, content) {
  return EditorState.create({
    doc: content ?? '',
    extensions: [
      // Which document this state belongs to. Cell results are shared across
      // PANES but must never be shared across DOCUMENTS, so the output store
      // namespaces by this.
      docIdFacet.of(docId),
      // Bookmark gutter sits LEFT of the line numbers (TeXstudio layout).
      bookmarks,
      lineNumbers(),
      history(),
      drawSelection(),
      dropCursor(),
      EditorState.allowMultipleSelections.of(true),
      // Column selection, as in VS Code: drag with the wheel (middle button)
      // pressed, or with Mayús+Alt; the cursor turns into a cross with Alt.
      // Copy and paste keep the columns (one line per cursor).
      rectangularSelection({ eventFilter: (e) => e.button === 1 || (e.altKey && e.shiftKey) || (e.altKey && !e.ctrlKey && e.button === 0) }),
      crosshairCursor({ key: 'Alt' }),
      // What a \celda or a \py{} prints, on hover.
      valueHover,
      // When hover boxes may open (not while typing, away from the line being
      // written) and the box of an underlined problem (hover-policy.js).
      hoverPolicy,
      lintHover,
      search({ top: true, createPanel: pyxSearchPanel }),
      StreamLanguage.define(stex),
      // Everything the user can switch in Configuración → Editor /
      // Autocompletado: tabulación, indentación, ajuste de línea, guías,
      // línea activa, paréntesis, espacios en blanco, zoom con la rueda…
      optsCompartment.of(editorOptions()),
      // VSCode-style minimap (Configuración → Editor → Minimapa).
      minimapExt(),
      latexHighlight,
      // TeXstudio-style folding: \begin/\end blocks and sections fold from the
      // gutter (hidden via Configuración → Editor → Plegado).
      codeFolding(),
      latexFold,
      foldGutter({ openText: '▾', closedText: '▸' }),
      // Word-style proofing: red spell underline + blue grammar underline.
      spellCheck,
      cellsExtension,
      // Live Python syntax squiggles in cells (VSCode-style, exact line/col).
      pyLint,
      // Live LaTeX structure checks (texlab-style): braces, environments,
      // labels and references, unclosed $ — before any compile.
      latexLint(docId),
      // TeXstudio's editor features, Pyx-style: math preview on hover (with
      // live \py{} values), Ctrl+click \ref → \label, \begin/\end rename.
      latexExtras,
      // Python cells: signatures while typing a call, docs on hover (jedi).
      pySignatures,
      // A table copied from Excel or a web page pastes as a tabular; any other
      // paste is cleaned of what should not travel (paste-table.js).
      pasteTables,
      // \py{ opens the list of variables there are (cells, notebooks, .py).
      pyBraceTrigger,
      learnPicks,
      // Alt+← / Alt+→: back and forward through the places you jumped from.
      cursorHistory,
      // Cell shortcuts (run / run+advance / new cell) and save are DYNAMIC:
      // they read the user's bindings from Configuración → Atajos live.
      dynamicKeys,
      pathLinks,
      makeUpdateListener(docId),
      // Shared session: refuse at the keyboard an edit this person may not
      // make (the host checks again, and that check is the one that counts).
      EditorState.transactionFilter.of((tr) => {
        if (!tr.docChanged || !collabHooks.filter || tr.annotation(remoteAnnotation) || tr.annotation(syncAnnotation)) return tr;
        return collabHooks.filter(docId, tr) ? tr : [];
      }),
      // The other people's carets and selections, with their names.
      remoteCarets,
      // The AI's caret and what it changed (ai-marks.js).
      aiMarks,
      // "Desplazamiento suave" is CSS scroll-behavior, and CodeMirror moves
      // the scroll itself while the mouse selects (it follows the pointer and
      // corrects for line heights it has just measured). Animated, those
      // corrections overshoot and the view shook up and down: plain scrolling
      // while a button is held.
      EditorView.domEventHandlers({
        mousedown(e, view) {
          const sc = view.scrollDOM;
          sc.style.scrollBehavior = 'auto';
          const up = () => { sc.style.scrollBehavior = ''; window.removeEventListener('mouseup', up, true); };
          window.addEventListener('mouseup', up, true);
          return false;
        },
      }),
      keymap.of([
        { key: 'Mod-a', run: selectCellOrAll },
        { key: 'Ctrl-t', run: toggleLineComment, preventDefault: true },
        { key: 'Enter', run: smartEnter },
        // "Indentación automática" off → Enter starts the new line at column 1.
        // Sits between smartEnter (\begin…\end, \item) and defaultKeymap's
        // insertNewlineAndIndent, and reads the setting live, so it needs no
        // reconfiguration of its own.
        { key: 'Enter', run: (view) => (gv('autoIndent') === false ? insertNewline(view) : false) },
        // Jupyter-style cell reorder (whole cell moves; plain lines otherwise).
        { key: 'Alt-ArrowUp', run: moveCellOrLineUp, preventDefault: true },
        { key: 'Alt-ArrowDown', run: moveCellOrLineDown, preventDefault: true },
        // TeXstudio's formatting shortcuts (in LaTeX; inside a cell they are Python's).
        { key: 'Mod-b', run: (v) => latexWrap(v, '\\textbf{', '}'), preventDefault: true },
        { key: 'Mod-i', run: (v) => latexWrap(v, '\\textit{', '}'), preventDefault: true },
        // Alt+Shift+1…9: the user's Python macros.
        ...Array.from({ length: 9 }, (_, i) => ({ key: `Alt-Shift-${i + 1}`, run: () => runMacroIndex(i), preventDefault: true })),
        // VS Code: a cursor more on the line above / below (Ctrl+Alt+↑/↓).
        { key: 'Ctrl-Alt-ArrowUp', run: (v) => addCursorVertically(v, -1), preventDefault: true },
        { key: 'Ctrl-Alt-ArrowDown', run: (v) => addCursorVertically(v, 1), preventDefault: true },
        { key: 'Alt-ArrowLeft', run: historyBack, preventDefault: true },
        { key: 'Alt-ArrowRight', run: historyForward, preventDefault: true },
        // TeXstudio-style bookmarks.
        { key: 'Ctrl-F2', run: toggleBookmarkAtCursor, preventDefault: true },
        { key: 'F2', run: nextBookmark, preventDefault: true },
        { key: 'Shift-F2', run: prevBookmark, preventDefault: true },
        ...closeBracketsKeymap,
        // F8 / Shift+F8: next / previous problem (live checks and the last
        // compile's errors alike); Ctrl+Shift+M: the list of them.
        ...lintKeymap,
        { key: 'Shift-F8', run: previousDiagnostic },
        ...defaultKeymap,
        ...searchKeymap,
        ...historyKeymap,
        ...foldKeymap,
        // Tab in a \begin name steps into the body (latex-env.js); else indent.
        { key: 'Tab', run: smartTab },
        indentWithTab,
      ]),
    ],
  });
}

/* ---------- pane lifecycle ---------- */
export function mountPane(paneId, parent) {
  const view = new EditorView({ parent });
  paneViews.set(paneId, view);
  if (typeof window !== 'undefined') window.__calcView = view; // debug handle
  return view;
}

export function unmountPane(paneId) {
  persistPaneDoc(paneId);
  const view = paneViews.get(paneId);
  if (view) view.destroy();
  paneViews.delete(paneId);
  paneDocs.delete(paneId);
  // The debug handle must not keep a destroyed view (and, through its state,
  // a whole document) alive: point it at a live pane, or at nothing.
  if (typeof window !== 'undefined' && window.__calcView === view) {
    window.__calcView = paneViews.values().next().value || null;
  }
}

// Save the pane's editor state back to docStates when it's the last view of
// that document (otherwise a sibling pane keeps the live copy).
function persistPaneDoc(paneId) {
  const docId = paneDocs.get(paneId);
  const view = paneViews.get(paneId);
  if (docId == null || !view) return;
  if (viewsOfDoc(docId, paneId).length === 0 && docStates.has(docId)) {
    docStates.set(docId, view.state);
  }
}

/** Show a (text) document in a pane. Forks the state if a sibling pane already
 * shows it, so each pane gets an independent cursor over the same text. */
export function showDocInPane(paneId, docId) {
  const view = paneViews.get(paneId);
  if (!view) return;
  if (paneDocs.get(paneId) === docId) return;
  persistPaneDoc(paneId);
  paneDocs.set(paneId, docId);

  const siblings = viewsOfDoc(docId, paneId);
  let st;
  if (siblings.length) {
    st = createDocState(docId, siblings[0].state.doc);
  } else {
    st = docStates.get(docId) || createDocState(docId, '');
  }
  view.setState(st);
  // A publish still pending is about the document this pane just left.
  clearTimeout(docTextTimer);
  publishDoc(view.state.doc);
  if (paneId === appState.activePaneId) requestAnimationFrame(() => view.focus());
}

export function getView() {
  return paneViews.get(appState.activePaneId) || paneViews.values().next().value || null;
}

/** The editor view that currently holds a given document, if any pane shows it.
 * The compiler must use THIS (not the focused pane, which may show another
 * document or a viewer tab). */
export function getViewOfDoc(docId) {
  for (const [pid, did] of paneDocs) {
    if (did === docId) return paneViews.get(pid) || null;
  }
  return null;
}

/** Run `fn` on every open editor view (all panes). */
export function forEachEditorView(fn) {
  for (const vw of paneViews.values()) {
    try { fn(vw); } catch (_) { /* a destroyed view */ }
  }
}

/** Dispatch a cells-refresh to every pane so shared outputs repaint everywhere. */
/* Cell decorations are rebuilt at most once per frame. Every executed cell
   asks twice (running, then its result), and each rebuild walks every cell
   of every pane: a 300-cell document run in full spent ~2.4 s of the UI
   thread on rebuilds nobody could see, between cells, delaying the next one.
   Requests made before the frame is drawn now share one rebuild. The timer
   covers a window that draws no frames (minimized). */
let refreshQueued = false;
let refreshTimer = 0;
function flushCellRefresh() {
  if (!refreshQueued) return;
  refreshQueued = false;
  clearTimeout(refreshTimer);
  for (const vw of paneViews.values()) {
    try { vw.dispatch({ effects: refreshCells.of(null) }); } catch (_) {}
  }
}
export function broadcastCellRefresh() {
  if (refreshQueued) return;
  refreshQueued = true;
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(flushCellRefresh);
  refreshTimer = setTimeout(flushCellRefresh, 50);
}

/** Re-run spell/grammar checking in every pane (after a setting change). */
export function broadcastSpellRefresh() {
  for (const vw of paneViews.values()) {
    try { vw.dispatch({ effects: spellRefresh.of(null) }); } catch (_) {}
  }
}

/* ---------- documents ---------- */
export function registerDoc(id, content) {
  docStates.set(id, createDocState(id, content));
}

export function getDocContent(id) {
  for (const [pid, vw] of paneViews) {
    if (paneDocs.get(pid) === id) return vw.state.doc.toString();
  }
  const st = docStates.get(id);
  return st ? st.doc.toString() : '';
}

/** The document's text as CodeMirror's immutable `Text`, or null. O(1), and
 *  the SAME object for as long as the text is unchanged — so callers can key
 *  a cache on it instead of building a document-sized string to compare. */
export function getDocText(id) {
  for (const [pid, vw] of paneViews) {
    if (paneDocs.get(pid) === id) return vw.state.doc;
  }
  const st = docStates.get(id);
  return st ? st.doc : null;
}

/** Apply changes to a document WHEREVER its text lives. In a pane it is an
 *  ordinary transaction (undoable, mirrored to sibling panes). A document
 *  open in a background tab has no view, only its stored state: callers that
 *  needed a view used to give up there and change the file on DISK instead,
 *  so the tab kept the old text and the next Ctrl+S reverted the file. */
export function applyDocChanges(id, changes) {
  const view = getViewOfDoc(id);
  if (view) {
    view.dispatch({ changes });
    return true;
  }
  const st = docStates.get(id);
  if (!st) return false;
  // Through a transaction, so the change is in this state's undo history too.
  const tr = st.update({ changes });
  docStates.set(id, tr.state);
  // No view, no update listener: do by hand what it would have done.
  if (tr.docChanged && collabHooks.local) collabHooks.local(id, tr.changes, st.doc);
  const doc = appState.documents.find((d) => d.id === id);
  if (doc && !doc.modified && (!collabHooks.modified || collabHooks.modified(id))) doc.modified = true;
  return true;
}

/** Bring ANOTHER PERSON's edit into a document (shared session), wherever its
 *  text lives. Never undoable from here, never sent back out, never refused
 *  by the local permission filter. Returns false if the document is gone. */
export function applyRemoteChanges(id, changes) {
  const spec = {
    changes,
    annotations: [remoteAnnotation.of(true), Transaction.addToHistory.of(false)],
    filter: false,
  };
  const view = getViewOfDoc(id);
  if (view) {
    view.dispatch(spec);
    return true;
  }
  const st = docStates.get(id);
  if (!st) return false;
  docStates.set(id, st.update(spec).state);
  const doc = appState.documents.find((d) => d.id === id);
  if (doc && !doc.modified && (!collabHooks.modified || collabHooks.modified(id))) doc.modified = true;
  if (changeHandler) changeHandler();
  return true;
}

/* ---------- the AI's edits (ai-marks.js) ---------- */

// A transaction on a document wherever its text lives (a pane or the stored
// state of a background tab).
function updateDoc(id, spec) {
  const view = getViewOfDoc(id);
  if (view) { view.dispatch(spec); return true; }
  const st = docStates.get(id);
  if (!st) return false;
  const tr = st.update(spec);
  docStates.set(id, tr.state);
  if (tr.docChanged) {
    if (collabHooks.local) collabHooks.local(id, tr.changes, st.doc);
    const doc = appState.documents.find((d) => d.id === id);
    if (doc && !doc.modified && (!collabHooks.modified || collabHooks.modified(id))) doc.modified = true;
    pushDocText(tr.state.doc, id);
    if (changeHandler) changeHandler();
    for (const fn of docListeners) { try { fn(id, [tr]); } catch (_) { /* a listener's own problem */ } }
  }
  return true;
}

/** An AI's edit: seen at once, with its caret and marks, out of the
 *  person's undo history (they accept or revert it instead). It goes to a
 *  shared session like anything typed here. info = {name, color}. */
export function applyAiChanges(id, changes, info) {
  return updateDoc(id, {
    changes,
    effects: aiEdit.of({ info }),
    annotations: [aiAnnotation.of(true), Transaction.addToHistory.of(false), Transaction.userEvent.of('input.ai')],
    filter: false,
  });
}
/** Put the AI's caret somewhere (what it is reading or about to change). */
export function moveAiCaret(id, pos, info) { return updateDoc(id, { effects: aiCaret.of({ pos, info }) }); }

function stateOf(id) {
  const view = getViewOfDoc(id);
  return view ? view.state : docStates.get(id) || null;
}
/** The marks and caret of a document ({marks, caret}). */
export function aiStateOf(id) {
  const st = stateOf(id);
  return st ? aiInfo(st) : { marks: [], caret: null };
}
/** Accept marks (they just go): `ids` or all of them. */
export function acceptAi(id, ids = null) {
  return updateDoc(id, { effects: aiClear.of(ids ? { ids, caret: false } : { caret: false }) });
}
/** Revert marks: their old text comes back (undoable with Ctrl+Z). */
export function revertAi(id, ids = null) {
  const st = stateOf(id);
  if (!st) return false;
  const marks = aiInfo(st).marks.filter((m) => !ids || ids.includes(m.id));
  if (!marks.length) return false;
  return updateDoc(id, {
    changes: revertChanges(marks),
    effects: aiClear.of({ ids: marks.map((m) => m.id), caret: false }),
    userEvent: 'input.ai-revert',
  });
}
/** Forget the AI in a document: marks and caret. */
export function clearAi(id) { return updateDoc(id, { effects: aiClear.of({ caret: true }) }); }

export function disposeDoc(id) {
  docStates.delete(id);
  for (const [pid, did] of [...paneDocs]) {
    if (did === id) paneDocs.delete(pid);
  }
}
