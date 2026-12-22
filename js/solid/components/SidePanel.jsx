import { createMemo, createSignal, onMount, onCleanup, For, Show } from 'solid-js';
import { general, setGeneral } from '../stores/settingsStore.js';
import { state, activeDoc } from '../../core/state.js';
import { t as tr } from '../../core/i18n.js';
import { toc, todos, changes, includes, crumbPath } from '../stores/structureStore.js';
import { gotoLine, forwardSearch } from '../../editor/commands.js';
import SymbolPanel from './SymbolPanel.jsx';
import { openPath } from '../stores/docStore.js';
import { dirOf, joinPath } from '../../core/paths.js';
import FileTree from './FileTree.jsx';
import { projectFolder, openProjectFolder } from '../stores/projectStore.js';
import ProjectSearch from './ProjectSearch.jsx';
import HistoryPanel from './HistoryPanel.jsx';
import CollabPanel from './CollabPanel.jsx';
import { FEATURES } from '../../core/features.js';
import AiChat from './AiChat.jsx';
import { aiEnabled } from '../../ai/connector.js';

// Side-strip icons, same hand as the ribbon (16x16, 1.2px strokes). The
// codicon each one is modelled on is named in the comment.
const S = 'viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"';
const I = {
  // codicon: list-tree — the file and the documents it pulls in
  structure: `<svg ${S}><path d="M2 3.2h12"/><path d="M3.6 4.8v6.4"/><path d="M3.6 7.4h2.4M6.4 7.4H14M3.6 11.2h2.4M6.4 11.2H14"/></svg>`,
  // codicon: list-unordered
  toc: `<svg ${S}><path d="M5.4 3.4h9M5.4 8h9M5.4 12.6h9"/><path d="M2.5 3.4h.01M2.5 8h.01M2.5 12.6h.01" stroke-width="2"/></svg>`,
  // codicon: symbol-operator
  symbols: `<svg ${S}><path d="M11.6 3.6V2.5H4.5L8.2 8l-3.7 5.5h7.1v-1.1"/></svg>`,
  // codicon: files
  files: `<svg ${S}><path d="M5.5 1.5h4L12.5 4.5v8a1 1 0 0 1-1 1H5.5a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1z"/><path d="M9.5 1.5v3h3"/><path d="M2.5 4.2v9.3a1 1 0 0 0 1 1H10"/></svg>`,
  // codicon: search
  search: `<svg ${S}><circle cx="6.8" cy="6.8" r="4.3"/><path d="m10 10 4 4"/></svg>`,
  // codicon: history
  history: `<svg ${S}><path d="M2.6 8a5.6 5.6 0 1 0 1.8-4.1L2.5 5.6"/><path d="M2.5 2.6v3h3M8.2 5v3.3l2.3 1.4"/></svg>`,
  // codicon: live-share
  collab: `<svg ${S}><circle cx="6" cy="5.5" r="2.4"/><path d="M1.8 13.5c.5-2.4 2.2-3.8 4.2-3.8s3.7 1.4 4.2 3.8"/><circle cx="11.6" cy="6.2" r="1.9"/><path d="M11 9.8c1.7.1 2.9 1.3 3.3 3.2"/></svg>`,
  // codicon: sparkle — the AI chat
  ai: `<svg ${S}><path d="M8 1.8l1.3 3.4 3.4 1.3-3.4 1.3L8 11.2 6.7 7.8 3.3 6.5l3.4-1.3z"/><path d="M12.6 10.4l.6 1.5 1.5.6-1.5.6-.6 1.5-.6-1.5-1.5-.6 1.5-.6z"/></svg>`,
};
// Order: Explorer, Structure, TOC, Search (then Symbols and the shared session).
// `label` is a function so it follows the UI language live.
const TABS = [
  { id: 'files', label: () => tr('Explorador', 'Explorer'), icon: I.files },
  { id: 'structure', label: () => tr('Estructura', 'Structure'), icon: I.structure },
  { id: 'toc', label: () => tr('Índice (TOC)', 'Outline (TOC)'), icon: I.toc },
  { id: 'search', label: () => tr('Buscar en el proyecto', 'Search the project'), icon: I.search },
  { id: 'history', label: () => tr('Historial de cambios', 'History of changes'), icon: I.history },
  { id: 'symbols', label: () => tr('Símbolos', 'Symbols'), icon: I.symbols },
  { id: 'collab', label: () => tr('Sesión compartida', 'Shared session'), icon: I.collab },
  { id: 'ai', label: () => tr('Chat con IA', 'AI chat'), icon: I.ai },
].filter((t) => t.id !== 'collab' || FEATURES.collab);
// The AI chat only while the connector is on (Configuración → General).
const tabs = () => TABS.filter((t) => t.id !== 'ai' || aiEnabled());
const KIND_SHORT = {
  part: 'P', chapter: 'C', section: 'S', subsection: 'ss',
  subsubsection: 'sss', paragraph: '¶', subparagraph: '¶¶',
};

// Below this window width the open panel no longer fits BESIDE the editor:
// 38 + 264px taken from half a screen left the editor and the PDF a few
// hundred pixels each. It then floats over the editor instead (layout.css,
// same breakpoint) and gets out of the way by itself.
const NARROW = '(max-width: 1000px)';

export default function SidePanel() {
  const tab = () => state.sidePanelTab;
  const toggle = (id) => (state.sidePanelTab = state.sidePanelTab === id ? null : id);

  // toc / todos / includes are recomputed off the typing path by the store (one
  // scheduled pass), so the panel just reads them.
  // An open project folder wins; otherwise the active document's folder.
  const rootDir = createMemo(() => projectFolder() || dirOf(activeDoc()?.path));
  // The section that contains the CURSOR (TeXstudio highlights it in the tree).
  const activeLine = createMemo(() => {
    const path = crumbPath(toc(), state.cursor.line);
    return path.length ? path[path.length - 1].line : -1;
  });

  let wrapEl;
  onMount(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(NARROW);
    // What the window's narrowing closed, to put it back when it widens —
    // unless the user has opened or closed a tab in between.
    let parked = null;
    const onChange = () => {
      if (mq.matches) {
        if (state.sidePanelTab) { parked = state.sidePanelTab; state.sidePanelTab = null; }
      } else if (parked) {
        if (!state.sidePanelTab) state.sidePanelTab = parked;
        parked = null;
      }
    };
    // Floating, the panel covers part of the editor: a click anywhere else
    // means "I am done with it". (Clicks inside — a symbol, a TOC entry, a
    // search result — keep it open.) Capture phase: the editor swallows
    // mousedown.
    const onDown = (e) => {
      if (!mq.matches || !state.sidePanelTab) return;
      if (wrapEl && wrapEl.contains(e.target)) return;
      parked = null;
      state.sidePanelTab = null;
    };
    mq.addEventListener('change', onChange);
    document.addEventListener('mousedown', onDown, true);
    onCleanup(() => {
      mq.removeEventListener('change', onChange);
      document.removeEventListener('mousedown', onDown, true);
    });
  });

  // A note or a change: to its line in the code and, if the PDF is open,
  // to the same place in the PDF (SyncTeX).
  const goNote = (line) => { gotoLine(line); forwardSearch(line).catch?.(() => {}); };
  const NOTE_ICON = { todo: '✎', figure: '▭', note: '%', py: '#' };
  const noteTag = (td) => ({ todo: tr('Nota', 'Note'), figure: tr('Figura pendiente', 'Missing figure') }[td.kind]
    || ({ TODO: tr('Por hacer', 'To do'), FIXME: tr('Corregir', 'Fix'), NOTA: tr('Nota', 'Note'), NOTE: tr('Nota', 'Note') }[td.tag] || td.tag));

  const openInclude = (target) => {
    const base = dirOf(activeDoc()?.path);
    if (base) openPath(joinPath(base, target));
  };

  // The panel is as wide as you drag it (VS Code): the handle on its right
  // edge; double-click goes back to the usual width. Remembered.
  const DEFAULT_W = 264;
  const clampW = (w) => Math.max(180, Math.min(Math.round(window.innerWidth * 0.6), Math.round(w)));
  const [dragW, setDragW] = createSignal(0);
  const width = () => dragW() || clampW(+general.sidePanelWidth || DEFAULT_W);
  const startResize = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const x0 = e.clientX, w0 = width();
    document.body.classList.add('side-resizing');
    const move = (ev) => setDragW(clampW(w0 + ev.clientX - x0));
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      document.body.classList.remove('side-resizing');
      if (dragW()) setGeneral({ sidePanelWidth: dragW() });
      setDragW(0);
      window.dispatchEvent(new Event('resize'));
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  const resetWidth = () => { setGeneral({ sidePanelWidth: DEFAULT_W }); window.dispatchEvent(new Event('resize')); };

  return (
    <div class="side-wrap" ref={wrapEl}>
      <div class="side-strip">
        <For each={tabs()}>
          {(t) => (
            <button class={`side-ico${tab() === t.id ? ' active' : ''}`} title={t.label()} aria-label={t.label()}
              innerHTML={t.icon} onClick={() => toggle(t.id)} />
          )}
        </For>
      </div>

      <Show when={tab()}>
        <div class="side-body" style={{ width: width() + 'px' }}>
          <div class="side-resizer" title={tr('Arrastra para cambiar el ancho · doble clic: ancho normal', 'Drag to change the width · double-click: usual width')}
            onMouseDown={startResize} onDblClick={resetWidth} />
          <div class="side-title">{tabs().find((t) => t.id === tab())?.label()}</div>
          <div class="side-content">
            {/* TOC: sectioning tree, click to jump; the cursor's section is
                highlighted (TeXstudio-style); TODO/FIXME entries listed below. */}
            <Show when={FEATURES.collab && tab() === 'collab'}><CollabPanel /></Show>
            <Show when={tab() === 'ai' && aiEnabled()}><AiChat /></Show>
            <Show when={tab() === 'toc'}>
              <Show when={toc().length} fallback={<div class="side-empty">{tr('Sin secciones todavía.', 'No sections yet.')}</div>}>
                <For each={toc()}>
                  {(h) => (
                    <div class="toc-row" classList={{ active: h.line === activeLine() }}
                      style={{ 'padding-left': 6 + h.level * 12 + 'px' }}
                      onClick={() => gotoLine(h.line)} title={tr(`Línea ${h.line}`, `Line ${h.line}`)}>
                      <span class="toc-kind">{KIND_SHORT[h.kind]}{h.star ? '*' : ''}</span>
                      <span class="toc-title">{h.title}</span>
                    </div>
                  )}
                </For>
              </Show>
              <Show when={todos().length}>
                <div class="sym-cat-name toc-group">{tr('Por hacer', 'To do')} <span class="toc-count">{todos().length}</span></div>
                <For each={todos()}>
                  {(td) => (
                    <div class={`toc-row todo todo-${td.kind}`} onClick={() => goNote(td.line)}
                      title={tr(`Línea ${td.line} — clic para ir a la nota en el código y en el PDF`, `Line ${td.line} — click to go to the note in the code and in the PDF`)}>
                      <span class="toc-kind">{NOTE_ICON[td.kind] || '!'}</span>
                      <span class="toc-title">{td.text || noteTag(td)}</span>
                    </div>
                  )}
                </For>
              </Show>
              <Show when={changes().length}>
                <div class="sym-cat-name toc-group">{tr('Cambios', 'Changes')} <span class="toc-count">{changes().length}</span></div>
                <For each={changes()}>
                  {(ch) => (
                    <div class={`toc-row change change-${ch.type}`} onClick={() => goNote(ch.line)}
                      title={tr(`Línea ${ch.line} — clic para ir al cambio`, `Line ${ch.line} — click to go to the change`)}>
                      <span class="toc-kind">{ch.type === 'add' ? '+' : '−'}</span>
                      <span class="toc-title">{ch.text}</span>
                    </div>
                  )}
                </For>
              </Show>
            </Show>

            {/* Estructura: this file and the documents it pulls in */}
            <Show when={tab() === 'structure'}>
              <div class="struct-root">
                {/* `pyx-ico` is what gives an inline SVG a size: without it the
                    icon had no rule of its own and filled the whole panel. */}
                <span class="struct-root-ico pyx-ico" innerHTML={I.files}></span>
                <span class="struct-root-name">
                  {activeDoc()?.fileName || tr('sin documento', 'no document')}
                </span>
              </div>
              <Show when={includes().length}
                fallback={<div class="side-empty">{tr('No incluye otros archivos (\\input, \\include, \\subfile).', 'It does not include other files (\\input, \\include, \\subfile).')}</div>}>
                <For each={includes()}>
                  {(inc) => (
                    <div class="struct-row" onClick={() => openInclude(inc.target)} title={tr(`Abrir ${inc.target}`, `Open ${inc.target}`)}>
                      <span class="struct-cmd">\{inc.cmd}</span>
                      <span class="struct-target">{inc.target}</span>
                    </div>
                  )}
                </For>
              </Show>
            </Show>

            {/* Símbolos: drawn by KaTeX; «Mis símbolos» from symbols.json */}
            <Show when={tab() === 'symbols'}>
              <SymbolPanel />
            </Show>

            {/* Buscar en el proyecto (Ctrl+Mayús+F) */}
            <Show when={tab() === 'search'}>
              <ProjectSearch />
            </Show>

            <Show when={tab() === 'history'}><HistoryPanel /></Show>

            {/* Archivos: VSCode-style explorer of the document's folder */}
            <Show when={tab() === 'files'}>
              <Show when={rootDir()} fallback={
                <div class="side-empty-actions">
                  <p>{tr('No hay ninguna carpeta abierta. Abre la carpeta de tu proyecto para ver aquí todos sus archivos y carpetas.', 'No folder is open. Open your project folder to see all its files and folders here.')}</p>
                  <button onClick={() => openProjectFolder()}>{tr('Abrir carpeta', 'Open folder')}</button>
                </div>}>
                <FileTree root={rootDir()} />
              </Show>
            </Show>
          </div>
        </div>
      </Show>
    </div>
  );
}
