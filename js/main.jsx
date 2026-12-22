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
  onCloseRequested, destroyWindow, askDialog, pathExists, setUiLang, emitToWindow,
} from './core/platform.js';
import { setChangeHandler, getViewOfDoc } from './editor/setup.js';
import { saveActive, openFromOs, resolveUnsaved, autosaveAll } from './solid/stores/docStore.js';
import { compileActive, scheduleLiveCompile, reloadLastPdf } from './compile/compiler.js';
import { loadPdf, pdfSearch } from './pdf/preview.js';
import { gotoLineCol, buildLineToSource } from './editor/commands.js';
import { openPath } from './solid/stores/docStore.js';
import { onPaneWindow } from './solid/stores/detachStore.js';
import { projectFolder } from './solid/stores/projectStore.js';
import { closeDialogs } from './solid/stores/dialogStore.js';
import { setPdfSearchOpen, setAuxOpen } from './solid/stores/previewStore.js';
import { ensureKernel } from './editor/cell-runner.js';
import { startLinkWatch } from './editor/link-watch.js';
import {
  initSettings, general, gv, setGeneral, setSession, getSession, setSessionActive, getSessionActive, setSessionFolder,
} from './solid/stores/settingsStore.js';
import { comboFromEvent, findAction, runAction } from './solid/stores/keysStore.js';
import './solid/tools.js';

// QA builds only (`VITE_PYX_QA=1 vite build`): the end-to-end suite reads the
// app's state instead of scraping it from the screen. A normal build replaces
// the condition with `undefined` and drops this line entirely.
if (import.meta.env.VITE_PYX_QA) {
  // getViewOfDoc / pdfSearch: the suite types into the editor and reads back
  // what the VIEWER holds — "compiled" is only true when the PDF shows it.
  window.__pyxQA = { state, compileActive, saveActive, openPath, runAction, getViewOfDoc, pdfSearch };
}

// Links produced by Python (or anywhere in the UI) open in the system browser,
// never inside the app. And NO link navigates the app's own window: a
// relative `href="informe.html"` or a `file:///…` in an output used to replace
// the editor (and the unsaved text in it) with that page.
function onLinkClick(e) {
  const a = e.target.closest && e.target.closest('a[href]');
  if (!a) return;
  const href = (a.getAttribute('href') || '').trim();
  if (href.startsWith('#')) return; // in-page anchor: harmless
  e.preventDefault();
  if (/^(https?:\/\/|mailto:)/i.test(href)) openExternal(href);
}

/** What makes a window an app and not a web page: this one and every tab's
 *  own window (no web right-click menu, no "Inspeccionar elemento"). */
function guardWindow(win) {
  win.addEventListener('contextmenu', (e) => e.preventDefault());
  win.addEventListener('click', onLinkClick, true);
}
guardWindow(window);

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
    // The detached viewer answers to the search and to the viewer's own tools.
    window.addEventListener('keydown', (e) => {
      const action = findAction(comboFromEvent(e));
      if (!action) return;
      if (action.id === 'edit.find') setPdfSearchOpen(true);
      else if (action.group !== 'Visor' || !runAction(action.id)) return;
      e.preventDefault();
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
  // The table bar of the detached viewer: the documents are here.
  onAppEvent('table:call', async ({ id, cmd, arg }) => {
    const { tableCommand } = await import('./editor/viewer-table.js');
    emitToWindow('pdf-viewer', 'table:reply', { id, view: await tableCommand(cmd, arg).catch(() => null) });
  });

  // The AI connector's server, if it was left on (Inicio → Conectar IA), and
  // whether the AI's marks were shown.
  import('./ai/connector.js').then((m) => m.startAtLaunch()).catch(() => {});
  import('./ai/marks-commands.js').then((m) => m.restoreAiMarks()).catch(() => {});
  window.addEventListener('keydown', (e) => {
    // Escape closes what is on top: a dialog first (Configuración, Nuevo
    // documento, the assistants), then zen mode.
    if (e.key === 'Escape' && closeDialogs()) return;
    if (e.key === 'Escape' && state.zenMode) { state.zenMode = false; return; }
    const combo = comboFromEvent(e);
    if (!combo) return;
    // Those that act on the text are the editor's own (dynamic-keys.js).
    const action = findAction(combo);
    if (action && !action.editor && runAction(action.id)) e.preventDefault();
  });

  // Ctrl+wheel / touchpad pinch must zoom the PDF (or do nothing), never the
  // whole interface (WebView2's page zoom would scale every panel).
  const onWheel = (e) => {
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
  };
  window.addEventListener('wheel', onWheel, { passive: false, capture: true });
  onPaneWindow((win) => {
    guardWindow(win);
    win.addEventListener('wheel', onWheel, { passive: false, capture: true });
  });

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
      try { await openPath(p, { remember: false }); } catch (_) { /* unreadable — skip it */ }
    }
    // …and the tab that was in front comes back to the front.
    const act = getSessionActive();
    const i = act ? state.documents.findIndex((d) => d.path === act) : -1;
    if (i >= 0) { const { switchTo } = await import('./solid/stores/docStore.js'); switchTo(i); }
  }

  // Settings mirrored to config.json; restored from it when the WebView's
  // storage came back empty (then a reload, so every store reads them).
  const restored = initConfigFile().catch(() => false);
  restored.then((again) => { if (again) location.reload(); });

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
    restored.then(async (again) => {
      if (again) return; // the file is handed over once: to the window that stays
      const paths = await invoke('take_pending_open');
      if (Array.isArray(paths) && paths.length) await openFromOs(paths);
      // Nothing was double-clicked: honor "restaurar la sesión al abrir".
      else if (gv('restoreSession') === true) await restoreSession();
    }).catch(() => {});
  }
}
