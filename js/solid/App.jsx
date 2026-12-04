import { Show } from 'solid-js';
import { state } from '../core/state.js';
import TitleBar from './components/TitleBar.jsx';
import Ribbon from './components/ribbon/Ribbon.jsx';
import DocumentTabs from './components/DocumentTabs.jsx';
import EditorPane from './components/EditorPane.jsx';
import PreviewPane from './components/PreviewPane.jsx';
import SidePanel from './components/SidePanel.jsx';
import StatusBar from './components/StatusBar.jsx';
import ConfigDialog from './components/ConfigDialog.jsx';
import CommandPalette from './components/CommandPalette.jsx';
import ContextMenu from './components/ContextMenu.jsx';
import Wizards from './components/Wizards.jsx';
import InsertFileDialog from './components/InsertFileDialog.jsx';
import AppDialog from './components/AppDialog.jsx';
import CompareDialog from './components/CompareDialog.jsx';
import McpDialog from './components/McpDialog.jsx';
import GraphView from '../graph/GraphView.jsx';
import { activeGraphDoc, setTextSource } from '../graph/graph-doc.js';
import { getDocContent } from '../editor/setup.js';
setTextSource(getDocContent);
import NewDocDialog, { openNewDoc } from './components/NewDocDialog.jsx';
import SetupDialog from './components/SetupDialog.jsx';
import MacrosDialog from './components/MacrosDialog.jsx';
import CollabDialog, { CollabOverlay } from './components/CollabDialog.jsx';
import { FEATURES } from '../core/features.js';
import { t } from '../core/i18n.js';
import { openDocument } from './stores/docStore.js';
import { projectFolder, openProjectFolder } from './stores/projectStore.js';

export default function App() {
  // Drag the divider to resize editor vs. preview.
  const startDividerDrag = (e) => {
    e.preventDefault();
    const content = e.currentTarget.parentElement;
    const move = (ev) => {
      const rect = content.getBoundingClientRect();
      let r = (ev.clientX - rect.left) / rect.width;
      r = Math.min(0.85, Math.max(0.15, r));
      state.editorRatio = r;
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.style.userSelect = '';
    };
    document.body.style.userSelect = 'none';
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  return (
    <>
      {/* Zen mode: ONLY the file tabs + editor + viewer remain — even the
          title bar and ribbon disappear (Esc or Ctrl+Alt+Z exits).
          The bars are HIDDEN, never removed. Removing and re-inserting them
          made Solid move the tabs and the whole work area in the DOM, and an
          element that moves loses its scroll position: leaving zen mode left
          the PDF viewer grey and back on page 1, and the editor at the top. */}
      <div class="keep-mounted" classList={{ 'is-hidden': state.zenMode }}>
        <TitleBar />
        <div class="ribbon-container" classList={{ 'is-hidden': state.ribbonHidden }}>
          <Ribbon />
        </div>
      </div>
      <DocumentTabs />

      <div class="content">
        <Show
          when={state.documents.length > 0}
          fallback={<>
            {/* An open project folder keeps its explorer even with no document open. */}
            <Show when={projectFolder()}><SidePanel /></Show>
            <div class="placeholder">
              {/* The Pyx mark. Painted in currentColor so it follows the
                  theme, light and dark, instead of the fixed grey it ships
                  with as a standalone asset. */}
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 82 97" fill="none">
                <path d="M3.625 11.1508C5.42062 11.1508 6.75 12.3979 6.75 13.7914V82.8851C6.75 84.2786 5.42062 85.5258 3.625 85.5258C1.82938 85.5258 0.5 84.2786 0.5 82.8851V13.7914C0.5 12.3979 1.82938 11.1508 3.625 11.1508Z"
                  fill="currentColor" stroke="currentColor" />
                <path d="M67.2 16.9319C67.2 -1.9118 41.1 -1.9118 41.1 23.2132V73.4632C41.1 98.5882 15 98.5882 15 79.7444"
                  stroke="currentColor" stroke-width="7" stroke-linecap="round" />
                <path d="M80.0586 84.7689L58.5 95.2758V74.2621L80.0586 84.7689Z"
                  fill="currentColor" stroke="currentColor" />
              </svg>
              <h2>{t('No hay ningún documento abierto', 'No document open')}</h2>
              <p>{t('Crea un documento nuevo, abre un archivo .pltx o .tex, o abre la carpeta de tu proyecto.', 'Create a new document, open a .pltx or .tex file, or open your project folder.')}</p>
              <div class="hint-keys">
                <span><kbd>Ctrl</kbd> + <kbd>N</kbd> {t('nuevo', 'new')}</span>
                <span><kbd>Ctrl</kbd> + <kbd>O</kbd> {t('abrir', 'open')}</span>
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button class="ctl-btn primary" onClick={openNewDoc}>
                  {t('Nuevo documento', 'New document')}
                </button>
                <button class="ctl-btn" onClick={() => openDocument()}>
                  {t('Abrir', 'Open')}
                </button>
                <button class="ctl-btn" onClick={() => openProjectFolder()}>
                  {t('Abrir carpeta', 'Open folder')}
                </button>
              </div>
            </div>
          </>}
        >
          <Show when={!state.viewerMaximized}>
            <div class="keep-mounted" classList={{ 'is-hidden': state.sidePanelHidden || state.zenMode }}><SidePanel /></div>
            <div
              class="editor-pane"
              style={{ 'flex-grow': state.previewVisible ? state.editorRatio : 1, 'flex-basis': 0 }}
            >
              <EditorPane />
            </div>
          </Show>
          <Show when={state.previewVisible && !state.viewerMaximized}>
            <div class="pane-divider" onPointerDown={startDividerDrag} />
          </Show>
          <Show when={state.previewVisible || state.viewerMaximized}>
            <div class="preview-pane"
              style={{ 'flex-grow': state.viewerMaximized ? 1 : 1 - state.editorRatio, 'flex-basis': 0 }}>
              {/* A graph (.tikz) as the active tab: its workspace instead of the
                  PDF — which stays mounted (and keeps its page) underneath. */}
              <div class="keep-mounted" classList={{ 'is-hidden': !!activeGraphDoc() }}><PreviewPane /></div>
              <Show when={activeGraphDoc()}><GraphView /></Show>
            </div>
          </Show>
        </Show>
      </div>

      <div class="keep-mounted" classList={{ 'is-hidden': state.zenMode }}><StatusBar /></div>
      <ConfigDialog />
      <CommandPalette />
      <ContextMenu />
      <Wizards />
      <InsertFileDialog />
      <CompareDialog />
      <McpDialog />
      <AppDialog />
      <NewDocDialog />
      <SetupDialog />
      <MacrosDialog />
      <Show when={FEATURES.collab}>
        <CollabDialog />
        <CollabOverlay />
      </Show>
    </>
  );
}
