// The File menu, laid out like Word's: a page over the whole window with the
// commands down the left side and, on the right, what each one needs — recent
// documents, the document's details, the formats to export to.
import { createEffect, createSignal, For, on, onCleanup, Show } from 'solid-js';
import { state, activeDoc } from '../../core/state.js';
import { t, lang } from '../../core/i18n.js';
import { FEATURES } from '../../core/features.js';
import { baseName, dirOf } from '../../core/paths.js';
import { fileStamps, isTauri, messageDialog, pathExists, revealInExplorer } from '../../core/platform.js';
import { activeView } from '../../editor/commands.js';
import { parseCells } from '../../editor/cell-parse.js';
import { filePage, setFilePage } from '../stores/ribbonStore.js';
import { registerDialog, closeDialogs } from '../stores/dialogStore.js';
import { comboOf, runAction } from '../stores/keysStore.js';
import { recent, forgetRecent } from '../stores/recentStore.js';
import { openPath } from '../stores/docStore.js';
import { openProjectFolder, closeProjectFolder, projectFolder } from '../stores/projectStore.js';
import { openHistory } from '../stores/historyStore.js';
import { numPages, hasPdf } from '../stores/previewStore.js';
import { wordCount } from '../stores/structureStore.js';
import { openCollab } from './CollabDialog.jsx';
import { NewDocChoices } from './NewDocDialog.jsx';
import { icons } from './ribbon/icons.js';

const close = () => setFilePage('');
registerDialog(() => !!filePage(), close);
// The menu goes first: the command may open a window of its own.
const run = (fn) => { closeDialogs(); fn(); };
const textDoc = () => { const d = activeDoc(); return d && !d.kind ? d : null; };

// A row with `page` shows it; one with `cmd` or `run` acts and closes the menu.
const MENU = () => [
  { page: 'home', icon: icons.home, label: t('Inicio', 'Home') },
  { page: 'new', icon: icons.newDoc, label: t('Nuevo', 'New') },
  { page: 'open', icon: icons.open, label: t('Abrir', 'Open') },
  { sep: true },
  { page: 'info', icon: icons.info, label: t('Información', 'Info'), doc: true },
  { cmd: 'file.save', icon: icons.save, label: t('Guardar', 'Save'), doc: true },
  { cmd: 'file.saveAs', icon: icons.saveAs, label: t('Guardar como', 'Save as'), doc: true },
  { cmd: 'file.saveAll', icon: icons.save, label: t('Guardar todo', 'Save all'), doc: true },
  { page: 'export', icon: icons.pdf, label: t('Exportar', 'Export'), doc: true },
  ...(FEATURES.collab ? [{ run: () => openCollab(), icon: icons.chat, label: t('Compartir', 'Share'), doc: true }] : []),
  { cmd: 'file.close', icon: icons.close, label: t('Cerrar', 'Close'), off: () => !state.documents.length },
  { run: closeProjectFolder, icon: icons.folder, label: t('Cerrar carpeta', 'Close folder'), off: () => !projectFolder() },
  { sep: true, fill: true },
  { cmd: 'file.settings', icon: icons.gear, label: t('Configuración', 'Settings') },
  { cmd: 'help.manual', icon: icons.help, label: t('Manual de usuario', 'User manual') },
];

/** A big button: what it does and, under it, what for. */
const Tile = (props) => (
  <button class="bs-tile" disabled={props.disabled} onClick={() => run(props.run || (() => runAction(props.cmd)))}>
    <span class="bs-tile-icon" innerHTML={props.icon}></span>
    <span class="bs-tile-text"><b>{props.label}</b><span>{props.hint}</span></span>
    <Show when={props.cmd && comboOf(props.cmd)}><kbd class="palette-key">{comboOf(props.cmd)}</kbd></Show>
  </button>
);

/** Open a recent entry; one that is gone (moved, a drive unplugged) says so. */
async function openRecent(r) {
  if (isTauri() && !(await pathExists(r.path))) {
    forgetRecent(r.path);
    messageDialog(t(`«${baseName(r.path)}» ya no está en ${dirOf(r.path)}. Se ha quitado de la lista.`, `“${baseName(r.path)}” is no longer in ${dirOf(r.path)}. It was removed from the list.`));
    return;
  }
  run(() => (r.folder ? openProjectFolder(r.path) : openPath(r.path)));
}

function Recent(props) {
  const [query, setQuery] = createSignal('');
  const list = () => recent().filter((r) => r.path.toLowerCase().includes(query().trim().toLowerCase())).slice(0, props.max);
  const when = (at) => new Date(at).toLocaleString(lang(), { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <>
      <div class="bs-recent-head">
        <h2>{t('Recientes', 'Recent')}</h2>
        <Show when={recent().length}>
          <input class="cfg-select" type="text" spellcheck={false} value={query()} onInput={(e) => setQuery(e.target.value)}
            placeholder={t('Buscar por nombre o carpeta', 'Search by name or folder')} />
        </Show>
      </div>
      <For each={list()} fallback={<p class="bs-muted">{query() ? t('Nada coincide', 'Nothing matches') : t('Aquí aparecerán los documentos y carpetas que abras.', 'The documents and folders you open will show up here.')}</p>}>
        {(r) => (
          <div class="bs-recent">
            <button class="bs-recent-open" onClick={() => openRecent(r)}>
              <span class="bs-tile-icon" innerHTML={r.folder ? icons.folder : icons.file}></span>
              <span class="bs-tile-text"><b>{baseName(r.path)}</b><span>{dirOf(r.path)}</span></span>
              <span class="bs-muted">{when(r.at)}</span>
            </button>
            <button class="bs-recent-forget" title={t('Quitar de la lista', 'Remove from the list')} innerHTML={icons.close} onClick={() => forgetRecent(r.path)}></button>
          </div>
        )}
      </For>
    </>
  );
}

function Info() {
  const doc = textDoc;
  const [stamp, setStamp] = createSignal(null);
  createEffect(() => {
    const path = doc()?.path;
    setStamp(null);
    if (path && isTauri()) fileStamps([path]).then(([s]) => { if (s && s.size >= 0) setStamp(s); }).catch(() => {});
  });
  const text = () => activeView()?.state;
  const facts = () => [
    [t('Tamaño', 'Size'), stamp() && `${(stamp().size / 1024).toLocaleString(lang(), { maximumFractionDigits: 1 })} KB`],
    [t('Guardado', 'Saved'), stamp() && new Date(stamp().mtime).toLocaleString(lang(), { dateStyle: 'medium', timeStyle: 'short' })],
    [t('Palabras', 'Words'), wordCount().toLocaleString(lang())],
    [t('Líneas', 'Lines'), text()?.doc.lines.toLocaleString(lang())],
    [t('Celdas de Python', 'Python cells'), text() && String(parseCells(text()).length)],
    [t('Páginas del PDF', 'PDF pages'), hasPdf() && !state.pdfForeign && String(numPages())],
    [t('Motor LaTeX', 'LaTeX engine'), doc()?.lastEngine || doc()?.engine],
    [t('Carpeta del proyecto', 'Project folder'), projectFolder()],
  ].filter(([, v]) => v);
  return (
    <Show when={doc()}>
      <h1>{doc().fileName}</h1>
      <p class="bs-muted bs-path">{doc().path || t('Todavía no se ha guardado en ningún archivo.', 'Not saved to any file yet.')}</p>
      <div class="bs-columns">
        <div>
          <Tile icon={icons.compare} cmd="file.compare" label={t('Comparar versiones', 'Compare versions')}
            hint={t('Un documento con los cambios entre una versión anterior y la actual (como latexdiff)', 'A document with the changes between an older version and the current one (like latexdiff)')} />
          <Tile icon={icons.history} disabled={!doc().path} run={() => openHistory(doc().path)}
            label={t('Historial de cambios', 'History of changes')} hint={t('Todas sus versiones guardadas: qué cambió en cada una y volver a la que quieras', 'Every saved version: what changed in each one, and going back to any of them')} />
          <Tile icon={icons.folder} disabled={!doc().path} run={() => revealInExplorer(doc().path)}
            label={t('Abrir su carpeta', 'Open its folder')} hint={t('Muestra el archivo en el explorador del sistema', 'Shows the file in the system\'s explorer')} />
        </div>
        <dl class="bs-facts">
          <For each={facts()}>{([name, value]) => <><dt>{name}</dt><dd>{value}</dd></>}</For>
        </dl>
      </div>
    </Show>
  );
}

const greeting = () => {
  const h = new Date().getHours();
  if (h < 6 || h >= 21) return t('Buenas noches', 'Good evening');
  return h < 12 ? t('Buenos días', 'Good morning') : h < 14 ? t('Buenos días', 'Good afternoon') : t('Buenas tardes', 'Good afternoon');
};

const PAGES = {
  home: () => <><h1>{greeting()}</h1><NewDocChoices onPick={closeDialogs} /><Recent max={8} /></>,
  new: () => <><h1>{t('Nuevo', 'New')}</h1><NewDocChoices onPick={closeDialogs} /></>,
  open: () => (
    <>
      <h1>{t('Abrir', 'Open')}</h1>
      <Tile icon={icons.open} cmd="file.open" label={t('Examinar…', 'Browse…')} hint={t('Un documento .pltx o .tex, o cualquier archivo del proyecto', 'A .pltx or .tex document, or any file of the project')} />
      <Tile icon={icons.folder} cmd="file.openFolder" label={t('Abrir carpeta…', 'Open folder…')} hint={t('La carpeta de un proyecto, con todos sus archivos en el explorador', 'A project\'s folder, with all its files in the explorer')} />
      <Recent />
    </>
  ),
  info: Info,
  export: () => (
    <>
      <h1>{t('Exportar', 'Export')}</h1>
      <Tile icon={icons.pdf} cmd="file.pdf" label={t('PDF', 'PDF')} hint={t('Una copia del PDF compilado; si tiene anotaciones, con ellas o sin ellas', 'A copy of the compiled PDF; if it has annotations, with or without them')} />
      <Tile icon={icons.word} cmd="file.word" disabled={!!state.exportStatus} label="Word (.docx)"
        hint={state.exportStatus || t('El documento compilado, con su formato, índices, fórmulas, tablas y referencias', 'The compiled document, with its formatting, contents, equations, tables and references')} />
    </>
  ),
};

function Menu() {
  let nav;
  // What is underneath stays out of reach of Tab and of the keyboard.
  const under = document.querySelectorAll('.ribbon-container, .document-tabs, .content, .status-bar');
  under.forEach((el) => { el.inert = true; });
  queueMicrotask(() => nav.querySelector('.active')?.focus());
  onCleanup(() => {
    under.forEach((el) => { el.inert = false; });
    activeView()?.focus();
  });
  // A document that opens (or the tab that changes) is what the user wants to see.
  createEffect(on(() => activeDoc()?.id, close, { defer: true }));

  const disabled = (m) => (m.off ? m.off() : !!m.doc && !textDoc());
  const onKey = (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const items = [...nav.querySelectorAll('button:not(:disabled)')];
    items[(items.indexOf(document.activeElement) + step + items.length) % items.length].focus();
  };
  return (
    <div class="backstage" classList={{ zen: state.zenMode }} role="dialog" aria-label={t('Archivo', 'File')}>
      <nav class="bs-menu" ref={nav} onKeyDown={onKey}>
        <button class="bs-back" title={t('Volver al documento (Esc)', 'Back to the document (Esc)')} innerHTML={icons.back} onClick={close}></button>
        <For each={MENU()}>
          {(m) => (m.sep
            ? <div class="bs-sep" classList={{ fill: m.fill }}></div>
            : (
              <button class="bs-item" classList={{ active: m.page === filePage() }} disabled={disabled(m)}
                aria-current={m.page === filePage() ? 'page' : undefined}
                onClick={() => (m.page ? setFilePage(m.page) : run(m.run || (() => runAction(m.cmd))))}>
                <span innerHTML={m.icon}></span>{m.label}
              </button>
            ))}
        </For>
        <div class="bs-version">Pyx {__APP_VERSION__}</div>
      </nav>
      <main class="bs-page">{PAGES[filePage()]?.()}</main>
    </div>
  );
}

export default function Backstage() {
  return <Show when={filePage()}><Menu /></Show>;
}
