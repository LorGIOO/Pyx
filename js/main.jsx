import { render } from 'solid-js/web';
import { initConfigFile, flushConfigFile } from './core/config-file.js';
import { onMount, createRoot, createEffect } from 'solid-js';
import { lang, t } from './core/i18n.js';
import { initTheme, applyRemoteTheme } from './solid/stores/themeStore.js';
import { installSelectPopup } from './solid/components/select-popup.js';
import App from './solid/App.jsx';
import PreviewPane from './solid/components/PreviewPane.jsx';
import { state } from './core/state.js';
import {
  detectEnv, isTauri, openExternal, onAppEvent, focusSelf, invoke,
  onCloseRequested, destroyWindow, askDialog, pathExists, setUiLang,
} from './core/platform.js';
import { setChangeHandler, getViewOfDoc } from './editor/setup.js';
import {
  openDocument, saveActive, closeActive, splitActivePane, openFromOs, resolveUnsaved,
  autosaveAll,
} from './solid/stores/docStore.js';
import { compileActive, cancelCompile, scheduleLiveCompile, reloadLastPdf } from './compile/compiler.js';
import { loadPdf, pdfSearch } from './pdf/preview.js';
import { openFind, openReplace, runAll, gotoLineCol, forwardSearch, buildLineToSource } from './editor/commands.js';
import { openPath } from './solid/stores/docStore.js';
import { projectFolder } from './solid/stores/projectStore.js';
import { openNewDoc } from './solid/components/NewDocDialog.jsx';
import { closeDialogs } from './solid/stores/dialogStore.js';
import { lastArea, setPdfSearchOpen, setAuxOpen } from './solid/stores/previewStore.js';
import { ensureKernel, restartKernel } from './editor/cell-runner.js';
import { startLinkWatch } from './editor/link-watch.js';
import {
  initSettings, general, gv, setGeneral, setSession, getSession, setSessionActive, getSessionActive, setSessionFolder,
} from './solid/stores/settingsStore.js';
import {
  registerKeyHandlers, comboFromEvent, comboOf, findAction, runAction,
} from './solid/stores/keysStore.js';

// QA builds only (`VITE_PYX_QA=1 vite build`): the end-to-end suite reads the
// app's state instead of scraping it from the screen. A normal build replaces
// the condition with `undefined` and drops this line entirely.
if (import.meta.env.VITE_PYX_QA) {
  // getViewOfDoc / pdfSearch: the suite types into the editor and reads back
  // what the VIEWER holds — "compiled" is only true when the PDF shows it.
  window.__pyxQA = { state, compileActive, saveActive, openPath, runAction, getViewOfDoc, pdfSearch };
}

// No web-style right-click menu anywhere (removes "Inspeccionar elemento", etc.).
window.addEventListener('contextmenu', (e) => e.preventDefault());

// Links produced by Python (or anywhere in the UI) open in the system browser,
// never inside the app. And NO link navigates the app's own window: a
// relative `href="informe.html"` or a `file:///…` in an output used to replace
// the editor (and the unsaved text in it) with that page.
window.addEventListener('click', (e) => {
  const a = e.target.closest && e.target.closest('a[href]');
  if (!a) return;
  const href = (a.getAttribute('href') || '').trim();
  if (href.startsWith('#')) return; // in-page anchor: harmless
  e.preventDefault();
  if (/^(https?:\/\/|mailto:)/i.test(href)) openExternal(href);
}, true);

// Apply any saved syntax-highlight customizations.
initSettings();
// Configuración → General → «Ancho de las pestañas».
document.documentElement.style.setProperty('--doc-tab-w', `${+gv('tabWidth') || 132}px`);

// The auxiliary viewer window is created with an init script that defines
// __PYX_VIEWER__ (a query string would be percent-encoded by WebviewUrl::App).
const viewerBoot = typeof window.__PYX_VIEWER__ === 'object' ? window.__PYX_VIEWER__ : null;

if (viewerBoot) {
  // ---- auxiliary PDF-viewer window (the app's own viewer, detached) ----
  const pdfPath = viewerBoot.pdf ? decodeURIComponent(viewerBoot.pdf) : null;
  const ViewerWindow = () => {
    onMount(() => {
      if (pdfPath) loadPdf(pdfPath).catch(() => {});
      // The main window reuses this window for later PDFs (no close/reopen):
      // it emits viewer:load with the new percent-encoded path.
      onAppEvent('viewer:load', (p) => {
        if (p) loadPdf(decodeURIComponent(String(p))).catch(() => {});
      });
    });
    // The detached viewer has its own search (Ctrl+F opens the PDF search bar).
    window.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setPdfSearchOpen(true);
      }
    });
    // Follow the main window's theme when it changes while this window is open.
    onAppEvent('theme:set', (msg) => applyRemoteTheme(msg));
    return (
      <div class="preview-pane" style={{ height: '100vh' }}>
        <PreviewPane />
      </div>
    );
  };
  render(() => <ViewerWindow />, document.getElementById('app-root'));
} else {
  // ---- main application ----
  // Live compile (TeXstudio-style): every edit re-arms a short timer; when
  // typing pauses, the document compiles in the background without blocking.
  setChangeHandler(() => scheduleLiveCompile());
  if (general.liveCompile === false) state.liveCompile = false;
  // A linked notebook run in Jupyter, or a linked script saved from another
  // editor, is a change too — one nobody types here (link-watch.js).
  // a workbook saved from Excel: compile even without compile-while-typing,
  // so every \\celda says where its cell went (sheets/anchors.rs)
  startLinkWatch(() => scheduleLiveCompile(), () => { if (state.liveCompile) scheduleLiveCompile(); else compileActive(false); });
  // When the detached viewer window closes, bring the in-app pane back with
  // the latest PDF (compiles were updating the auxiliary window meanwhile).
  onAppEvent('viewer:closed', () => {
    setAuxOpen(false);
    state.previewVisible = true;
    // Defer to after the pane has remounted (its onMount sets the container);
    // then load fresh so the latest compiled PDF shows.
    requestAnimationFrame(() => reloadLastPdf());
  });

  /* Closing Pyx with unsaved documents asks first: Guardar / No guardar /
     Cancelar. Nothing listened for the close request before, so the title
     bar's X, Alt+F4 and the taskbar all closed the window at once and took
     every unsaved change with them.

     The request is ALWAYS refused here and the window is destroyed explicitly
     once the answer is in: the decision involves dialogs and file writes, and
     the window must not go away while one of them is still pending. */
  let closingApp = false;
  onCloseRequested(async (event) => {
    event.preventDefault();
    if (closingApp) return; // X pressed again while the question is up
    closingApp = true;
    try {
      let go;
      try {
        go = await resolveUnsaved({ title: t('Cerrar Pyx', 'Close Pyx') });
      } catch (_) {
        // The question itself failed. Never trap the user in a window that
        // cannot be closed — but still do not close silently.
        go = await askDialog(
          t('No se pudo comprobar si hay cambios sin guardar. ¿Cerrar Pyx de todas formas?', 'Could not check for unsaved changes. Close Pyx anyway?'),
          { title: t('Cerrar Pyx', 'Close Pyx'), okLabel: t('Cerrar', 'Close'), cancelLabel: t('Cancelar', 'Cancel') },
        ).catch(() => true);
      }
      if (go) {
        // The settings file is written NOW, not a second from now.
        await flushConfigFile().catch(() => {});
        // A downloaded, verified update installs on the way out.
        const { installOnExit } = await import('./core/updates.js');
        if (await installOnExit()) return;
        await destroyWindow();
      }
    } finally {
      closingApp = false;
    }
  });

  // Ctrl+click in the detached viewer → open that source file here, at the
  // exact line (SyncTeX), and bring the main window forward. The viewer has no
  // compile state, so build-file lines are translated HERE (the build copies
  // are clean LaTeX with the cells removed — lines shift below every cell).
  onAppEvent('synctex:open', async (payload) => {
    if (!payload || !payload.path) return;
    await openPath(payload.path);
    const line = payload.buildLine
      ? buildLineToSource(payload.path, payload.line || 1)
      : payload.line || 1;
    requestAnimationFrame(() => gotoLineCol(line, payload.column, payload.word));
    focusSelf();
  });

  // Every app action is rebindable (Configuración → Atajos). Cell actions are
  // dispatched from inside the editor (dynamic-keys.js); these are global.
  // The AI connector's server, if it was left on (Inicio → Conectar IA), and
  // whether the AI's marks were shown.
  import('./ai/connector.js').then((m) => m.startAtLaunch()).catch(() => {});
  import('./ai/marks-commands.js').then((m) => m.restoreAiMarks()).catch(() => {});
  // With the connector off (Configuración → General) its shortcuts do nothing.
  const ai = (fn) => () => (gv('aiConnector') === false ? false : fn());
  const aiCmd = (name, ...args) => import('./ai/marks-commands.js').then((m) => m[name](...args));

  registerKeyHandlers({
    'file.new': () => { openNewDoc(); },
    'file.open': () => { openDocument(); },
    'file.save': () => { saveActive(); },
    'file.close': () => { closeActive(); },
    'edit.replace': () => { openReplace(); },
    'edit.findProject': () => {
      // Already open: re-open it, so it takes the new selection and the focus.
      if (state.sidePanelTab === 'search') { state.sidePanelTab = null; setTimeout(() => { state.sidePanelTab = 'search'; }, 0); }
      else state.sidePanelTab = 'search';
    },
    'compile.run': () => { compileActive(); },
    'compile.fresh': () => { compileActive(true, { fresh: true }); },
    'compile.stop': () => { cancelCompile(); },
    'compile.live': () => {
      state.liveCompile = !state.liveCompile;
      setGeneral({ liveCompile: state.liveCompile });
    },
    'calc.runAll': () => { runAll(); },
    'calc.restart': () => { restartKernel(); },
    'view.forward': () => { forwardSearch(); },
    'view.zen': () => { state.zenMode = !state.zenMode; },
    'view.preview': () => { state.previewVisible = !state.previewVisible; },
    'view.terminal': () => { state.terminalVisible = !state.terminalVisible; },
    'view.log': () => { state.logVisible = !state.logVisible; },
    'view.split': () => { splitActivePane(); },
    // 2.6: a shortcut for everything (keysStore.js), and the palette for the rest
    'app.palette': () => { import('./solid/stores/keysStore.js').then((m) => m.setPaletteOpen(true)); },
    'file.saveAs': () => { import('./solid/stores/docStore.js').then((m) => m.saveActiveAs()); },
    'file.word': () => { import('./solid/stores/docStore.js').then((m) => m.saveActiveAsWord()); },
    'file.saveAll': () => {
      import('./solid/stores/docStore.js').then((m) => {
        for (const d of state.documents) if (!d.kind && d.modified && d.path) m.saveDocument(d, { interactive: false });
      });
    },
    'file.openFolder': () => { import('./solid/stores/projectStore.js').then((m) => m.openProjectFolder()); },
    'file.compare': () => { import('./solid/components/CompareDialog.jsx').then((m) => m.openCompare()); },
    'file.settings': () => { import('./solid/stores/settingsStore.js').then((m) => m.setShowConfig(true)); },
    'tabs.next': () => { if (state.documents.length) import('./solid/stores/docStore.js').then((m) => m.switchTo((state.activeIndex + 1) % state.documents.length)); },
    'tabs.prev': () => { if (state.documents.length) import('./solid/stores/docStore.js').then((m) => m.switchTo((state.activeIndex - 1 + state.documents.length) % state.documents.length)); },
    'edit.formatTable': () => { import('./editor/commands.js').then((m) => m.tblFormat()); },
    'insert.table': () => { import('./solid/components/Wizards.jsx').then((m) => m.openTableWizard()); },
    'insert.figure': () => { import('./solid/components/Wizards.jsx').then((m) => m.openFigureWizard()); },
    'insert.file': () => { import('./solid/components/InsertFileDialog.jsx').then((m) => m.openInsertFile()); },
    'calc.interrupt': () => { import('./editor/cell-runner.js').then((m) => m.interruptKernel()); },
    'view.sidebar': () => { state.sidePanelHidden = !state.sidePanelHidden; },
    'view.ribbon': () => { state.ribbonHidden = !state.ribbonHidden; },
    'view.explorer': () => { state.sidePanelHidden = false; state.sidePanelTab = state.sidePanelTab === 'files' ? null : 'files'; },
    'view.structure': () => { state.sidePanelHidden = false; state.sidePanelTab = state.sidePanelTab === 'structure' ? null : 'structure'; },
    'view.toc': () => { state.sidePanelHidden = false; state.sidePanelTab = state.sidePanelTab === 'toc' ? null : 'toc'; },
    'view.symbols': () => { state.sidePanelHidden = false; state.sidePanelTab = state.sidePanelTab === 'symbols' ? null : 'symbols'; },
    'view.pdfLayout': () => {
      const order = ['continuous', 'single', 'spread'];
      setGeneral({ pdfLayout: order[(order.indexOf(gv('pdfLayout') || 'continuous') + 1) % order.length] });
    },
    'view.pdfNight': () => { import('./solid/stores/previewStore.js').then((m) => m.setInvert(!m.invert())); },
    'tools.mcp': ai(() => { import('./solid/components/AiDialog.jsx').then((m) => m.openAiDialog()); }),
    'ai.chat': ai(() => { state.sidePanelHidden = false; state.sidePanelTab = state.sidePanelTab === 'ai' ? null : 'ai'; }),
    'ai.locate': ai(() => { aiCmd('locateAi'); }),
    'ai.marks': ai(() => { aiCmd('toggleAiMarks'); }),
    'ai.next': ai(() => { aiCmd('nextAiChange', 1); }),
    'ai.prev': ai(() => { aiCmd('nextAiChange', -1); }),
    'ai.accept': ai(() => { aiCmd('acceptAllAi'); }),
    'ai.revert': ai(() => { aiCmd('revertAllAi'); }),
    'help.manual': () => { openExternal(t('https://lorgioo.github.io/Pyx-web/manual/', 'https://lorgioo.github.io/Pyx-web/en/manual/')); },
  });

  window.addEventListener('keydown', (e) => {
    // Escape closes what is on top: a dialog first (Configuración, Nuevo
    // documento, the assistants), then zen mode.
    if (e.key === 'Escape' && closeDialogs()) return;
    if (e.key === 'Escape' && state.zenMode) { state.zenMode = false; return; }
    const combo = comboFromEvent(e);
    if (!combo) return;
    // Focus-aware search stays special: PDF if the viewer was the last
    // interaction; otherwise the editor (CodeMirror handles it itself when
    // focused — then the event arrives here already defaultPrevented).
    if (combo === comboOf('edit.find')) {
      if (lastArea() === 'pdf' && state.previewVisible) {
        e.preventDefault();
        setPdfSearchOpen(true);
      } else if (!e.defaultPrevented) {
        e.preventDefault();
        openFind();
      }
      return;
    }
    const id = findAction(combo);
    if (id && id !== 'edit.find' && runAction(id)) e.preventDefault();
  });

  // Ctrl+wheel / touchpad pinch must zoom the PDF (or do nothing), never the
  // whole interface (WebView2's page zoom would scale every panel).
  window.addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    // Over the editor it zooms the TEXT (Configuración → Editor → «Zoom con
    // Ctrl + rueda»). This has to live here rather than in a CodeMirror
    // handler: the listener above runs in the capture phase, and CodeMirror
    // drops any event that already had preventDefault() called on it.
    if (gv('wheelZoom') === false) return;
    const el = e.target;
    if (!el || !el.closest || !el.closest('.editor-host')) return;
    const cur = +gv('fontSize') || 13.5;
    const next = Math.min(40, Math.max(6, +(cur + (e.deltaY < 0 ? 0.5 : -0.5)).toFixed(1)));
    if (next !== cur) setGeneral({ fontSize: next });
  }, { passive: false, capture: true });

  // Documents the OS hands us: a double-clicked .pltx (the bundle registers
  // the file type), "Open with…", or a second launch while the app is already
  // running. Nothing listened for these before, so the file association opened
  // Pyx on an empty untitled document instead of the file that was clicked.
  onAppEvent('app:open-files', (paths) => {
    if (Array.isArray(paths) && paths.length) openFromOs(paths);
  });

  /* ---- autoguardado + sesión (Configuración → General) ----
     One slow timer does both jobs. It remembers which files are open (so
     "restaurar la sesión" can reopen them next launch) and, when autosave is
     on, saves every modified document that has a file once its interval has
     elapsed — silently: no dialog, no compile, no viewer (docStore.autosaveAll). */
  let lastAutosave = Date.now();
  setInterval(() => {
    try {
      if (gv('restoreSession')) {
        setSession(state.documents.filter((d) => !d.kind && d.path).map((d) => d.path));
        const act = state.documents[state.activeIndex];
        if (act && !act.kind && act.path) setSessionActive(act.path);
        setSessionFolder(projectFolder());
      }
    } catch (_) { /* storage full / unavailable */ }
    if (gv('autosave') !== true) { lastAutosave = Date.now(); return; }
    const every = Math.max(1, Math.min(60, Math.round(+gv('autosaveMin') || 5))) * 60_000;
    if (Date.now() - lastAutosave < every) return;
    lastAutosave = Date.now();
    autosaveAll().catch(() => {});
  }, 5000);

  /** Reopen the files of the last session, in order. */
  async function restoreSession() {
    for (const p of getSession()) {
      // Moved or deleted since: skipped quietly. openPath reports a file it
      // cannot open with a dialog — right for a file the user just asked
      // for, but a session of ten files on an unplugged drive greeted the
      // user with ten error dialogs before the window was usable.
      if (!(await pathExists(p))) continue;
      try { await openPath(p); } catch (_) { /* unreadable — skip it */ }
    }
    // …and the tab that was in front comes back to the front.
    const act = getSessionActive();
    const i = act ? state.documents.findIndex((d) => d.path === act) : -1;
    if (i >= 0) { const { switchTo } = await import('./solid/stores/docStore.js'); switchTo(i); }
  }

  // Settings mirrored to config.json; restored from it when the WebView's
  // storage came back empty (then a reload, so every store reads them).
  initConfigFile().then((restored) => { if (restored) location.reload(); }).catch(() => {});

  render(() => <App />, document.getElementById('app-root'));
  initTheme();
  installSelectPopup(); // every <select> opens Pyx's own list
  import('./editor/macros.js').then((m) => m.initMacrosFile()).catch(() => {});
  // Files dragged from the system onto the editor: their call goes in.
  import('./editor/file-drop.js').then((m) => m.installFileDrop({ openPath })).catch(() => {});
  // The Rust side writes some messages too (Excel cells…): same language.
  createRoot(() => createEffect(() => { setUiLang(lang()); }));

  // Probe the toolchain (Python + LaTeX) and warm up the kernel in the background.
  if (isTauri()) {
    detectEnv()
      .then((env) => {
        state.env = env;
        // Nothing to compute with or nothing to typeset with: offer to set it up.
        import('./solid/components/SetupDialog.jsx').then((m) => m.offerSetupIfMissing(env)).catch(() => {});
      })
      .catch(() => {});
    ensureKernel().catch(() => {});
    // A newer Pyx on GitHub? Asked once the window is up, off the start-up path.
    // Updates: checked at start-up and every two hours, downloaded in the
    // background, installed when Pyx closes (core/updates.js).
    import('./core/updates.js').then((m) => m.startAutoUpdate()).catch(() => {});
    // «Mis símbolos»: the editor draws them and the compiler defines the SVG ones.
    import('./solid/components/SymbolPanel.jsx').then((m) => m.loadMySymbols()).catch(() => {});
    // Anything the OS delivered before the listener above existed (a cold
    // start always beats the webview).
    //
    // Nothing is opened when the OS delivered nothing: the app starts on its
    // start page. A blank "sin-título" used to appear instead, which meant
    // every launch began by offering an unsaved document nobody had asked
    // for — and closing it was the first thing to do before opening the real
    // project.
    invoke('take_pending_open')
      .then((paths) => {
        if (Array.isArray(paths) && paths.length) return openFromOs(paths);
        // Nothing was double-clicked: honor "restaurar la sesión al abrir".
        return gv('restoreSession') === true ? restoreSession() : null;
      })
      .catch(() => {});
  }
}
