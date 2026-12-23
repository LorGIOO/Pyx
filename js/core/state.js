// Central reactive state, shared between the SolidJS UI and the editor layer.
// Uses createMutable so any component reading a field re-renders on change.
import { createMutable } from 'solid-js/store';

export const state = createMutable({
  // Open documents. Each: { id, fileName, path, modified, engine, kind?, payload? }
  // kind: undefined|'tex' = editable LaTeX; 'image'|'html'|'history' = viewer tabs
  // (cell outputs opened as documents, VSCode-style).
  documents: [],
  activeIndex: -1,

  // Editor split panes (VSCode-style). Each pane shows one open document and
  // hosts its own editor view; several panes may show the same document.
  // A `detached` pane is a tab taken out to a window of its own (detachStore).
  panes: [{ id: 1, docId: null }],
  activePaneId: 1,
  mainPaneId: 1, // the pane of the main window that was last in use

  // UI
  // 'light' | 'dark' | 'custom' (the custom one paints over its base theme,
  // which is what <html data-theme> holds then)
  theme: (() => { try { const v = localStorage.getItem('calc-theme'); if (v === 'custom') return 'custom'; } catch (_) { /* ignore */ } return document.documentElement.dataset.theme || 'light'; })(),
  previewVisible: true,
  logVisible: false,
  terminalVisible: false, // in-app terminal (pip install, etc.)
  sidePanelTab: null, // null | 'structure' | 'toc' | 'symbols' | 'files' | 'history'
  sidePanelHidden: false, // hide the whole side panel (strip included)
  ribbonHidden: false,    // hide the ribbon (Ctrl+F1, as in Office)
  viewerMaximized: false, // show only the PDF viewer (hide the editor)
  zenMode: false, // zen: only tabs + editor + viewer (Esc exits)
  hideOutputs: false, // collapse cell outputs (calcs still run + compile)
  cellsCollapsed: false, // all cells folded to a thin cap (code + output)
  editorRatio: 0.5, // editor pane fraction of the content width

  // Toolchain / runtime
  env: { python: null, latex: null, engines: [] },
  // Libraries the open document imports that its Python lacks (status bar).
  missingModules: [],
  mcpActivity: '', // what a connected AI is doing right now (mcp/tools.js)
  exportStatus: '', // «Exportando a Word…»: the step the Word export is on (export/word.js)
  kernelStatus: 'idle', // idle | starting | ready | busy | error
  // What «Buscar actualizaciones» is doing / found ('' before it is used).
  updateStatus: '',
  // True when a soft interrupt has not taken hold: the stop button then offers
  // the forced kill instead of repeating a word that plainly did nothing.
  kernelForceHint: false,
  // True when the PDF on screen was built from a DIFFERENT document than the
  // one being edited. The viewer says so rather than going blank: an old PDF
  // is still worth looking at, as long as you know whose it is.
  pdfForeign: false,
  compiling: false,
  compileQueued: false, // a compile was asked for mid-compile and runs right after
  compilePhase: null,  // 'prep' | 'python' | 'latex' | 'pdf' while compiling (status bar)
  compileFresh: false, // the compile in flight is a "Recompilar desde cero"
  liveCompile: true, // TeXstudio-style: background compile shortly after typing stops
  lastLog: '',
  lastCompileOk: null, // null | true | 'warn' (PDF built, with errors in a cell or in LaTeX) | false (no PDF)
  compileMs: 0,        // how long the last compile took, end to end
  liveSuspended: false, // kept for older UI code; live compile no longer suspends itself
  // Every compile request gets a number; the viewer shows the PDF of the
  // highest one that produced a PDF. Lets the UI tell "the PDF on screen is
  // from compile N" from "compile N+1 is still loading".
  compileGen: 0,
  // A typing pause has armed the background compile and it has not fired yet.
  livePending: false,
  // The engine is done and the viewer is loading the PDF it wrote. The compile
  // itself is over by then (state.compiling is false): the next one may start.
  pdfLoading: false,
  // Why the last compile did NOT end with a new PDF on screen, in words the
  // user can act on ('' when it did). Never empty after a compile without PDF.
  compileReason: '',
  lastPdfPath: null,    // PDF written by the last successful compile
  update: null,
  updateReady: null,       // version downloaded + verified, installed on close (core/updates.js)
  updateDownloading: false,         // a newer release found on GitHub (core/updates.js)
  updateBusy: false,    // downloading / starting its installer
  // The build↔source line maps do NOT live here: they are large arrays of
  // integers that nothing renders, and a reactive store would wrap every one
  // of those integers in a proxy trap. See compile/build-maps.js.

  // Editor cursor info for the status bar
  cursor: { line: 1, col: 1 },
});

export function activeDoc() {
  return state.documents[state.activeIndex] || null;
}
