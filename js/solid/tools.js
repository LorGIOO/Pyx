// What every tool of Pyx does. keysStore.js is the list (name, group,
// shortcut); this is the other half. The ribbon, the viewer's toolbar, the
// command palette and the keyboard all run a tool through runAction(id), so a
// tool behaves the same wherever it is called from.
import { nextDiagnostic, previousDiagnostic, openLintPanel } from '@codemirror/lint';
import { state } from '../core/state.js';
import { t } from '../core/i18n.js';
import { openExternal } from '../core/platform.js';
import * as cmd from '../editor/commands.js';
import { runCellAtCursor, runCellAndAdvance } from '../editor/cells.js';
import { restartKernel, interruptKernel } from '../editor/cell-runner.js';
import { addCursorVertically } from '../editor/column-select.js';
import { historyBack, historyForward } from '../editor/cursor-history.js';
import { toggleBookmarkAtCursor, nextBookmark, prevBookmark } from '../editor/bookmarks.js';
import { runMacroIndex } from '../editor/macros.js';
import * as snippets from '../data/latex-snippets.js';
import { compileActive, cancelCompile } from '../compile/compiler.js';
import * as pdf from '../pdf/preview.js';
import { toggleInstrument } from '../pdf/rulers-core.js';
import { markupFromSelection, hideComments } from '../pdf/annotate.js';
import * as docs from './stores/docStore.js';
import { openProjectFolder } from './stores/projectStore.js';
import * as viewer from './stores/previewStore.js';
import { gv, setGeneral, setShowConfig } from './stores/settingsStore.js';
import { closeDialogs } from './stores/dialogStore.js';
import { KEY_ACTIONS, registerKeyHandlers, setPaletteOpen, snippetId } from './stores/keysStore.js';
import { openNewDoc } from './components/NewDocDialog.jsx';
import { openCompare } from './components/CompareDialog.jsx';
import { openTableWizard, openFigureWizard } from './components/Wizards.jsx';
import { openInsertFile } from './components/InsertFileDialog.jsx';
import { openAiDialog } from './components/AiDialog.jsx';
import { exportPdfCopy, detachViewer, openPdfOutside, toggleOutline } from './components/PreviewPane.jsx';
import { setFilePage, filePage } from './stores/ribbonStore.js';

/* ---------- helpers: each returns a handler ---------- */
const toggle = (key) => () => { state[key] = !state[key]; };
const panel = (id) => () => { state.sidePanelHidden = false; state.sidePanelTab = state.sidePanelTab === id ? null : id; };
// On the editor of the active document (the shortcut passes its own view).
const onView = (fn) => (view = cmd.activeView()) => (view ? fn(view) : false);
const wrap = (before, after) => () => cmd.wrap(before, after);
const tab = (step) => () => {
  const n = state.documents.length;
  if (n) docs.switchTo((state.activeIndex + step + n) % n);
};
// With the connector off (Configuración → General) its tools do nothing.
const ai = (fn) => () => (gv('aiConnector') === false ? false : fn());
const aiCmd = (name, ...args) => ai(() => { import('../ai/marks-commands.js').then((m) => m[name](...args)); });
// The viewer's tools need a PDF on screen.
const onPdf = (fn) => () => (viewer.hasPdf() ? fn() : false);
const annotate = (tool) => onPdf(() => {
  viewer.setAnnotBarOpen(true);
  viewer.setAnnotTool(viewer.annotTool() === tool ? '' : tool);
  markupFromSelection(); // text selected beforehand is marked at once
});
const instrument = (kind) => onPdf(() => { viewer.setAnnotBarOpen(true); toggleInstrument(kind); });

registerKeyHandlers({
  'file.menu': () => { setFilePage(filePage() ? '' : 'home'); },
  'file.new': openNewDoc,
  'file.open': () => { docs.openDocument(); },
  'file.save': () => { docs.saveActive(); },
  'file.close': () => { docs.closeActive(); },
  'file.saveAs': () => { docs.saveActiveAs(); },
  'file.word': () => { docs.saveActiveAsWord(); },
  'file.pdf': () => { exportPdfCopy(); },
  'file.saveAll': () => {
    for (const d of state.documents) if (!d.kind && d.modified && d.path) docs.saveDocument(d, { interactive: false });
  },
  'file.openFolder': () => { openProjectFolder(); },
  'file.compare': openCompare,
  'file.settings': () => { setShowConfig(true); },
  'tabs.next': tab(1),
  'tabs.prev': tab(-1),

  'app.palette': () => { closeDialogs(); setPaletteOpen(true); },
  'edit.undo': cmd.doUndo,
  'edit.redo': cmd.doRedo,
  'edit.cut': () => cmd.clip('cut'),
  'edit.copy': () => cmd.clip('copy'),
  'edit.paste': () => { cmd.pasteClipboard(); },
  // In the PDF if that was the last thing touched; otherwise in the editor.
  'edit.find': () => {
    if (viewer.lastArea() === 'pdf' && state.previewVisible) viewer.setPdfSearchOpen(true);
    else cmd.openFind();
  },
  'edit.replace': cmd.openReplace,
  'edit.findProject': () => {
    // Already open: re-open it, so it takes the new selection and the focus.
    if (state.sidePanelTab === 'search') { state.sidePanelTab = null; setTimeout(() => { state.sidePanelTab = 'search'; }, 0); }
    else state.sidePanelTab = 'search';
  },
  'edit.comment': onView(cmd.toggleLineComment),
  'edit.moveUp': onView(cmd.moveCellOrLineUp),
  'edit.moveDown': onView(cmd.moveCellOrLineDown),
  'edit.cursorUp': onView((v) => addCursorVertically(v, -1)),
  'edit.cursorDown': onView((v) => addCursorVertically(v, 1)),
  'edit.back': () => { historyBack(); }, // handled even with nowhere to go: the WebView would navigate
  'edit.forward': () => { historyForward(); },
  'edit.bookmark': onView(toggleBookmarkAtCursor),
  'edit.bookmarkNext': onView(nextBookmark),
  'edit.bookmarkPrev': onView(prevBookmark),
  'edit.problemNext': onView(nextDiagnostic),
  'edit.problemPrev': onView(previousDiagnostic),
  'edit.problems': onView(openLintPanel),

  'format.bold': wrap('\\textbf{', '}'),
  'format.italic': wrap('\\textit{', '}'),
  'format.underline': wrap('\\underline{', '}'),
  'format.strike': wrap('\\sout{', '}'),
  'format.sub': wrap('\\textsubscript{', '}'),
  'format.sup': wrap('\\textsuperscript{', '}'),
  ...Object.fromEntries(['upper', 'lower', 'sentence', 'title', 'toggle'].map((m) => [`format.${m}`, () => cmd.changeCase(m)])),
  'format.env': () => { cmd.wrapInAskedEnvironment(); },

  'insert.table': openTableWizard,
  'insert.figure': () => { openFigureWizard(); },
  'insert.file': () => { openInsertFile(); },

  'table.addRow': cmd.tblAddRow,
  'table.addCol': cmd.tblAddCol,
  'table.delRow': cmd.tblDelRow,
  'table.delCol': cmd.tblDelCol,
  'table.hline': cmd.tblHline,
  'table.left': () => cmd.tblAlign('l'),
  'table.center': () => cmd.tblAlign('c'),
  'table.right': () => cmd.tblAlign('r'),
  'edit.formatTable': cmd.tblFormat,

  'math.inline': wrap('$', '$'),
  'math.paren': wrap('\\(', '\\)'),
  'math.display': wrap('\\[\n  ', '\n\\]'),
  'math.sub': wrap('_{', '}'),
  'math.sup': wrap('^{', '}'),
  'math.sqrt': wrap('\\sqrt{', '}'),
  'math.frac': () => cmd.insertSnippet('\\frac{}{}'),
  'math.dfrac': () => cmd.insertSnippet('\\dfrac{}{}'),
  'math.array': () => cmd.insertSnippet('\\begin{array}{cc}\n   & \\\\\n   & \n\\end{array}'),

  // False when the cursor is in no cell: Shift+Enter is then a line break.
  'calc.runCell': onView(runCellAtCursor),
  'calc.runAdvance': onView(runCellAndAdvance),
  'calc.newCell': cmd.insertCell,
  'calc.runAll': () => { cmd.runAll(); },
  'calc.restart': () => { restartKernel(); },
  'calc.interrupt': () => { interruptKernel(); },
  'calc.clear': cmd.clearOutputs,
  'calc.hide': cmd.toggleHideOutputs,
  'calc.collapse': cmd.toggleCollapseAll,
  ...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`macro.${i + 1}`, () => runMacroIndex(i)])),

  'compile.run': () => { compileActive(); },
  'compile.fresh': () => { compileActive(true, { fresh: true }); },
  'compile.stop': () => { cancelCompile(); },
  'compile.live': () => {
    state.liveCompile = !state.liveCompile;
    setGeneral({ liveCompile: state.liveCompile });
  },

  'view.forward': () => { cmd.forwardSearch(); },
  'view.zen': toggle('zenMode'),
  'view.preview': toggle('previewVisible'),
  'view.terminal': toggle('terminalVisible'),
  'view.log': toggle('logVisible'),
  'view.split': () => { docs.splitActivePane(); },
  'view.closePane': () => { docs.closePane(docs.mainPane().id); },
  'view.detach': () => { docs.toggleDetached(); },
  'view.sidebar': toggle('sidePanelHidden'),
  'view.ribbon': toggle('ribbonHidden'),
  'view.explorer': panel('files'),
  'view.structure': panel('structure'),
  'view.toc': panel('toc'),
  'view.symbols': panel('symbols'),
  'view.history': panel('history'),

  'view.pdfLayout': () => {
    const order = ['continuous', 'single', 'spread'];
    setGeneral({ pdfLayout: order[(order.indexOf(gv('pdfLayout') || 'continuous') + 1) % order.length] });
  },
  'view.pdfNight': () => { viewer.setInvert(!viewer.invert()); },
  'pdf.first': onPdf(pdf.goFirst),
  'pdf.prev': onPdf(pdf.goPrev),
  'pdf.next': onPdf(pdf.goNext),
  'pdf.last': onPdf(pdf.goLast),
  'pdf.zoomIn': onPdf(() => { pdf.zoomBy(1.1); }),
  'pdf.zoomOut': onPdf(() => { pdf.zoomBy(1 / 1.1); }),
  'pdf.zoom100': onPdf(() => { pdf.setZoom(1); }),
  // One tool, two positions (Google's PDF viewer): whole page, then width.
  'pdf.fit': onPdf(() => { pdf.setFit(viewer.fitMode() === 'height' ? 'width' : 'height'); }),
  'pdf.select': onPdf(() => { viewer.setTool('select'); }),
  'pdf.pan': onPdf(() => { viewer.setTool('pan'); }),
  'pdf.outline': onPdf(toggleOutline),
  'pdf.todo': () => {
    setGeneral({ todoNotes: gv('todoNotes') === 'hidden' ? 'wide' : 'hidden' });
    compileActive(true);
  },
  'pdf.max': toggle('viewerMaximized'),
  'pdf.detach': onPdf(detachViewer),
  'pdf.external': onPdf(openPdfOutside),
  'pdf.comments': onPdf(() => { viewer.setCommentsOpen(!viewer.commentsOpen()); }),
  'pdf.hideComments': onPdf(() => { hideComments(!viewer.commentsHidden()); }),
  'annot.bar': onPdf(() => {
    const open = !viewer.annotBarOpen();
    viewer.setAnnotBarOpen(open);
    viewer.setAnnotTool(open ? 'pen' : '');
  }),
  ...Object.fromEntries(['select', 'texthl', 'underline', 'strike', 'pen', 'highlight', 'line', 'arrow', 'rect', 'ellipse',
    'tbox', 'note', 'eraser', 'laser'].map((x) => [`annot.${x}`, annotate(x)])),
  ...Object.fromEntries(['ruler', 'setsquare', 'protractor'].map((x) => [`annot.${x}`, instrument(x)])),

  'tools.mcp': ai(() => { openAiDialog(); }),
  'ai.chat': ai(panel('ai')),
  'ai.locate': aiCmd('locateAi'),
  'ai.marks': aiCmd('toggleAiMarks'),
  'ai.next': aiCmd('nextAiChange', 1),
  'ai.prev': aiCmd('nextAiChange', -1),
  'ai.accept': aiCmd('acceptAllAi'),
  'ai.revert': aiCmd('revertAllAi'),
  'help.manual': () => { openExternal(t('https://lorgioo.github.io/Pyx-web/manual/', 'https://lorgioo.github.io/Pyx-web/en/manual/')); },
});

/* ---------- the entries of the ribbon's menus ---------- */
// Each one is a tool too. Those used most have a shortcut from the start.
const MENU_KEYS = {
  '\\chapter': 'Ctrl+0', '\\section': 'Ctrl+1', '\\subsection': 'Ctrl+2', '\\subsubsection': 'Ctrl+3', '\\paragraph': 'Ctrl+4',
  '\\label': 'Alt+T', '\\ref': 'Alt+K', '\\cite': 'Alt+C', '\\footnote': 'Alt+N',
  flushleft: 'Alt+Shift+Q', center: 'Alt+Shift+C', flushright: 'Alt+Shift+R',
  itemize: 'Alt+Shift+V', enumerate: 'Alt+Shift+N',
  equation: 'Alt+Shift+E', align: 'Alt+Shift+A',
};
const MENUS = [
  [snippets.STRUCTURE, () => t('Sección', 'Section')],
  [snippets.LABELS, () => t('Etiqueta', 'Label')],
  [snippets.FONT_SIZES, () => t('Tamaño', 'Size')],
  [snippets.ALIGN, () => t('Alinear', 'Align')],
  [snippets.LISTS, () => t('Lista', 'List')],
  [snippets.MATH_ENVIRONMENTS, () => t('Ecuación', 'Equation')],
  [snippets.MATH_THEOREMS, () => t('Definición', 'Definition')],
  [snippets.MATH_FUNCTIONS, () => t('Función', 'Function')],
  [snippets.MATH_FONTS, () => t('Estilo matemático', 'Math style')],
  [snippets.MATH_STACK, () => t('Operador', 'Operator')],
  [snippets.MATH_OVERUNDER, () => t('Apilado', 'Stacked')],
  [snippets.MATH_ACCENTS, () => t('Acento', 'Accent')],
  [snippets.LEFT_DELIMS, () => t('Delimitador izquierdo', 'Left delimiter')],
  [snippets.RIGHT_DELIMS, () => t('Delimitador derecho', 'Right delimiter')],
  [snippets.HSPACES, () => t('Espacio ↔', 'Space ↔')],
  [snippets.VSPACES, () => t('Espacio ↕', 'Space ↕')],
];
const seen = new Set();
for (const [menu, name] of MENUS) {
  menu().forEach((item, i) => {
    const id = snippetId(item);
    if (seen.has(id)) return;
    seen.add(id);
    KEY_ACTIONS.push({
      id, group: 'LaTeX', editor: true, tex: true,
      text: () => { const it = menu()[i]; return `${name()}: ${it.label}${it.hint && it.hint !== it.label ? `  ${it.hint}` : ''}`; },
      def: MENU_KEYS[item.hint] || MENU_KEYS[item.label] || '',
    });
    registerKeyHandlers({ [id]: () => snippets.runSnippet(item) });
  });
}
