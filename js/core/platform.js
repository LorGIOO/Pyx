// Unified platform layer. Wraps Tauri APIs with graceful web fallbacks so the
// UI still loads in a plain browser (`npm run dev`), where desktop-only
// features (compile, kernel, file dialogs) report that they need the app.

import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import { getCurrentWindow, Window } from '@tauri-apps/api/window';
import { listen as tauriListen, emitTo as tauriEmitTo } from '@tauri-apps/api/event';
import * as dialog from '@tauri-apps/plugin-dialog';
import { t } from './i18n.js';

export function isTauri() {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function notDesktop(feature) {
  return Promise.reject(new Error(t(`${feature} requiere la app de escritorio (npm run tauri:dev).`, `${feature} needs the desktop app (npm run tauri:dev).`)));
}

/* A shared session as a GUEST runs none of the document's code on this
 * machine: the cells, the \py{} values and the LaTeX are other people's,
 * and the host's Pyx runs them. The guard (collab/app.js) refuses the
 * commands that would — the kernel, the engine — whatever part of the UI
 * asks for them. */
let invokeGuard = null;
export function setInvokeGuard(fn) { invokeGuard = fn; }

export async function invoke(cmd, args) {
  if (invokeGuard) {
    const why = invokeGuard(cmd);
    if (why) return Promise.reject(new Error(why));
  }
  if (!isTauri()) return notDesktop(cmd);
  return tauriInvoke(cmd, args);
}

/* ---------- Window controls ---------- */
// This window, or the one a detached tab lives in (stores/detachStore.js).
const windowOf = (label) => (label ? new Window(label, { skip: true }) : getCurrentWindow());
export async function minimizeWindow(label) {
  if (!isTauri()) return;
  try { await windowOf(label).minimize(); } catch (_) {}
}
export async function toggleMaximize(label) {
  if (!isTauri()) return;
  try { await windowOf(label).toggleMaximize(); } catch (_) {}
}
export async function isMaximized(label) {
  if (!isTauri()) return false;
  try { return await windowOf(label).isMaximized(); } catch (_) { return false; }
}
export async function closeWindow(label) {
  if (!isTauri()) return;
  try { await windowOf(label).close(); } catch (_) {}
}
/** Move a window with the pointer, from a mousedown on its title bar. */
export async function dragWindow(label) {
  if (!isTauri()) return;
  try { await windowOf(label).startDragging(); } catch (_) {}
}
// Bring a window to the foreground: this one (a Ctrl+click in the detached
// viewer opens a file in the main window's editor) or a detached tab's.
export async function focusSelf(label) {
  if (!isTauri()) return;
  try { const w = windowOf(label); await w.unminimize(); await w.setFocus(); } catch (_) {}
}
/** Intercept EVERY way of closing this window: the title bar's X (closeWindow
 *  above), Alt+F4, the taskbar, the system menu. The handler decides; the
 *  window only goes away through destroyWindow(). */
export function onCloseRequested(handler, label) {
  if (!isTauri()) return () => {};
  let un = () => {};
  windowOf(label).onCloseRequested(handler).then((f) => { un = f; }).catch(() => {});
  return () => un();
}
/** Close a window for real (no close-requested round trip). */
export async function destroyWindow(label) {
  if (!isTauri()) return;
  await windowOf(label).destroy();
}
export function setWindowTitle(title, label) {
  if (isTauri()) windowOf(label).setTitle(title).catch(() => {});
}
export function onWindowResized(cb, label) {
  if (!isTauri()) return () => {};
  let un = () => {};
  windowOf(label).onResized(cb).then((f) => { un = f; }).catch(() => {});
  return () => un();
}

/* ---------- Dialogs ---------- */
export async function openFileDialog() {
  if (!isTauri()) return null;
  return dialog.open({
    multiple: false,
    filters: [
      // `.sty` (and its siblings `.cls`/`.bib`) are project SOURCES that stay
      // in the user's folder — the only build-adjacent files Pyx never moves —
      // so they have to be openable and editable like any other source.
      { name: t('Documentos Pyx', 'Pyx documents'), extensions: ['pltx', 'tex', 'sty', 'cls', 'bib'] },
      { name: 'Pyx', extensions: ['pltx'] },
      { name: 'LaTeX', extensions: ['tex'] },
      { name: t('Paquetes y clases', 'Packages and classes'), extensions: ['sty', 'cls'] },
      { name: t('Bibliografía', 'Bibliography'), extensions: ['bib'] },
      { name: t('Texto', 'Text'), extensions: ['txt'] },
    ],
  });
}
/** Pick a folder (a shared session's «carpeta madre»). */
export async function openFolderDialog(defaultPath) {
  if (!isTauri()) return null;
  const r = await dialog.open({ directory: true, multiple: false, defaultPath: defaultPath || undefined });
  return typeof r === 'string' ? r : null;
}
export async function openExeDialog() {
  if (!isTauri()) return null;
  return dialog.open({
    multiple: false,
    filters: [
      { name: 'Python', extensions: ['exe'] },
      { name: t('Todos', 'All'), extensions: ['*'] },
    ],
  });
}
export async function openImageDialog() {
  if (!isTauri()) return null;
  return dialog.open({
    multiple: false,
    filters: [
      { name: t('Imágenes', 'Images'), extensions: ['png', 'jpg', 'jpeg', 'pdf', 'eps', 'svg'] },
      { name: t('Todos', 'All'), extensions: ['*'] },
    ],
  });
}
/** An .svg drawing (Mis símbolos → SVG…). */
export async function openSvgDialog() {
  if (!isTauri()) return null;
  return dialog.open({ multiple: false, filters: [{ name: 'SVG', extensions: ['svg'] }] });
}
/** «Insertar archivo»: any file a document can call (Excel, CSV, notebook,
 *  Python, PDF, image, LaTeX, bibliography). */
export async function openInsertableDialog() {
  if (!isTauri()) return null;
  return dialog.open({
    multiple: false,
    filters: [
      { name: 'Excel / CSV / Jupyter / Python / PDF / …', extensions: ['xlsx', 'xlsm', 'csv', 'ipynb', 'py', 'pdf', 'png', 'jpg', 'jpeg', 'svg', 'eps', 'gif', 'tex', 'pltx', 'bib'] },
      { name: '*', extensions: ['*'] },
    ],
  });
}
export async function saveFileDialog(defaultName, pltxOnly = false) {
  if (!isTauri()) return null;
  // Documents with Python cells are .pltx only — don't offer a .tex option.
  // Word is always offered: it is an export (the compiled document), the
  // source stays as it is.
  const word = { name: t('Documento de Word', 'Word document'), extensions: ['docx'] };
  const filters = pltxOnly
    ? [{ name: t('Documento Pyx', 'Pyx document'), extensions: ['pltx'] }, word]
    : [
        { name: t('Documento Pyx', 'Pyx document'), extensions: ['pltx'] },
        { name: 'LaTeX', extensions: ['tex'] },
        word,
      ];
  return dialog.save({ defaultPath: defaultName, filters });
}
/** A Pyx settings file (config.json) to save or to open. */
export async function saveJsonDialog(defaultName) {
  if (!isTauri()) return null;
  return dialog.save({ defaultPath: defaultName, filters: [{ name: t('Configuración de Pyx', 'Pyx settings'), extensions: ['json'] }] });
}
export async function openJsonDialog() {
  if (!isTauri()) return null;
  const r = await dialog.open({ multiple: false, filters: [{ name: t('Configuración de Pyx', 'Pyx settings'), extensions: ['json'] }] });
  return typeof r === 'string' ? r : null;
}
/* Messages and questions go through Pyx's own dialog (AppDialog.jsx), in the
 * app's style, once it is on screen; before that (the very first instants)
 * through the system's. */
const appDlg = () => import('../solid/components/AppDialog.jsx');
async function viaApp(o) {
  try {
    const m = await appDlg();
    if (m.appDialogReady()) return { ok: true, v: await m.showAppDialog(o) };
  } catch (_) { /* not available: the system's */ }
  return { ok: false };
}
const KIND = (k) => (k === 'error' ? 'error' : k === 'warning' ? 'warning' : 'info');

export async function messageDialog(message, opts = {}) {
  const r = await viaApp({ title: opts.title, message: String(message), kind: KIND(opts.kind), buttons: [{ id: 'ok', label: opts.okLabel || t('Aceptar', 'OK'), primary: true }], cancelId: 'ok' });
  if (r.ok) return undefined;
  if (!isTauri()) { alert(message); return undefined; }
  return dialog.message(message, opts);
}
/** Yes/no. Answers true only for the OK button: Escape or the X is «no». */
export async function askDialog(message, opts = {}) {
  const r = await viaApp({
    title: opts.title, message: String(message), kind: KIND(opts.kind || 'warning'),
    buttons: [{ id: 'no', label: opts.cancelLabel || t('Cancelar', 'Cancel') }, { id: 'yes', label: opts.okLabel || t('Aceptar', 'OK'), primary: true }],
    cancelId: 'no',
  });
  if (r.ok) return r.v === 'yes';
  if (!isTauri()) return window.confirm(message);
  return dialog.ask(message, { kind: 'warning', ...opts });
}
/** Three-way choice — «Guardar / No guardar / Cancelar». Answers
 *  'yes' | 'no' | 'cancel'; closing the dialog (Esc, its X) is 'cancel': the
 *  caller is about to close or replace unsaved work, so doubt must never read
 *  as consent. */
export async function choiceDialog(message, { title, kind = 'warning', yes = t('Sí', 'Yes'), no = t('No', 'No'), cancel = t('Cancelar', 'Cancel') } = {}) {
  const r = await viaApp({
    title, message: String(message), kind: KIND(kind),
    buttons: [{ id: 'cancel', label: cancel }, { id: 'no', label: no }, { id: 'yes', label: yes, primary: true }],
    cancelId: 'cancel',
  });
  if (r.ok) return r.v === 'yes' || r.v === 'no' ? r.v : 'cancel';
  if (!isTauri()) return window.confirm(message) ? 'yes' : 'cancel';
  // The plugin answers with the LABEL of a custom button (or the stock
  // 'Yes' / 'No' / 'Cancel' where the platform ignores custom texts).
  const res = await dialog.message(message, { title, kind, buttons: { yes, no, cancel } });
  if (res === yes || res === 'Yes') return 'yes';
  if (res === no || res === 'No') return 'no';
  return 'cancel';
}
/** A line of text (an environment's name…); null when cancelled. */
export async function promptDialog(message, { title, value = '', placeholder = '', okLabel } = {}) {
  const r = await viaApp({
    title: title || 'Pyx', message: String(message || ''), input: { value, placeholder },
    buttons: [{ id: 'cancel', label: t('Cancelar', 'Cancel') }, { id: 'ok', label: okLabel || t('Aceptar', 'OK'), primary: true }],
    cancelId: 'cancel',
  });
  if (r.ok) return r.v.id === 'ok' ? r.v.value : null;
  const v = window.prompt(message, value);
  return v == null ? null : v;
}

/* ---------- File system ----------
   Every file operation goes through Pyx's own Rust commands, never
   @tauri-apps/plugin-fs. The plugin only reaches the folders its scope lists
   (the user's home), and a project anywhere else — another drive, a USB stick,
   a network share — broke silently: `exists` answered "no" for every file
   there, so a document's \input'ed chapters were never found and the engine
   was handed a raw .pltx zip. */

/** Decode a text file the way the editor opens one: strict UTF-8 first (a BOM
 *  is dropped), then windows-1252, so a legacy .tex with accents saved as
 *  latin-1 reads correctly instead of turning every accent into "�". */
function decodeText(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (_) {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}
export async function readTextFile(path) {
  if (!isTauri()) return notDesktop('Leer archivo');
  return decodeText(await readBinaryFile(path));
}
export async function writeTextFile(path, content) {
  if (!isTauri()) return notDesktop('Guardar archivo');
  return tauriInvoke('write_text', { path, content });
}
export async function readBinaryFile(path) {
  if (!isTauri()) return notDesktop('Leer PDF');
  // Use the Rust command (no plugin-fs scope limit) so the PDF can be anywhere.
  //
  // The command answers with `tauri::ipc::Response`, i.e. RAW BYTES that arrive
  // as an ArrayBuffer. Returning a plain `Vec<u8>` — as it used to — makes
  // Tauri serialize the file as a JSON array of numbers: a 20 MB PDF became
  // ~70 MB of text to generate, transfer and parse, on every single compile.
  const bytes = await tauriInvoke('read_file_bytes', { path });
  if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes);
  if (bytes instanceof Uint8Array) return bytes;
  if (ArrayBuffer.isView(bytes)) return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return new Uint8Array(bytes);
}
/** The bytes of a PDF for the viewer. For a compiled PDF this is the copy made
 *  when its compile ended (Rust: read_pdf) — never the file the engine may be
 *  writing again right now. */
export async function readPdfFile(path) {
  if (!isTauri()) return notDesktop('Leer PDF');
  const bytes = await tauriInvoke('read_pdf', { path });
  if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes);
  if (bytes instanceof Uint8Array) return bytes;
  if (ArrayBuffer.isView(bytes)) return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return new Uint8Array(bytes);
}
export async function writeBinaryFile(path, bytes) {
  if (!isTauri()) return notDesktop('Guardar archivo');
  // Raw body (not a JSON array of numbers); the path rides in a header.
  return tauriInvoke('write_bytes', bytes, { headers: { path: encodeURIComponent(path) } });
}
export async function saveWordDialog(defaultName) {
  if (!isTauri()) return null;
  return dialog.save({ defaultPath: defaultName, filters: [{ name: t('Documento de Word', 'Word document'), extensions: ['docx'] }] });
}
export async function savePdfDialog(defaultName) {
  if (!isTauri()) return null;
  return dialog.save({
    defaultPath: defaultName,
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
}
export async function saveImageDialog(defaultName) {
  if (!isTauri()) return null;
  return dialog.save({
    defaultPath: defaultName,
    filters: [{ name: t('Imagen PNG', 'PNG image'), extensions: ['png'] }],
  });
}
export async function pathExists(path) {
  if (!isTauri()) return false;
  try { return await tauriInvoke('path_exists', { path }); } catch (_) { return false; }
}

/* ---------- Backend commands (Rust) ---------- */
export const detectEnv = () => invoke('detect_env');
// `path` is the root .build.tex INSIDE the working directory; `projectDir` is
// the folder the engine runs from, so relative paths in the source resolve as
// the author wrote them. `searchDirs` are the folders of the \input'ed files:
// an image beside a chapter resolves, behind anything beside the main file.
// `clean` = start from nothing: no .aux, lists or SyncTeX index from earlier runs.
// `warm` = let a paused engine (preamble already typeset) run this pass;
// `prewarm` = leave one paused for the next (latex.rs, "Warm engine").
// `gen` = the app's number for this request; it comes back in the result.
export const compileLatex = (path, projectDir, engine, passes = 1, jobname = null, searchDirs = [], clean = false, warm = true, prewarm = warm, gen = 0, fastPdf = true) =>
  invoke('compile_latex', { path, projectDir, engine, passes, jobname, searchDirs, clean, warm, prewarm, gen, fastPdf });
// Stop the LaTeX run in flight (engine + PDF driver).
export const compileCancel = () => invoke('compile_cancel');
// The project's working directory (created on demand). Everything the build
// produces lives there, outside the user's folder.
export const buildDirFor = (path) => invoke('build_dir', { path });
export const copyFile = (from, to) => invoke('copy_file', { from, to });
// SyncTeX inverse search: PDF position (points, top-left origin) → source+line.
export const synctexEdit = (pdf, page, x, y) => invoke('synctex_edit', { pdf, page, x, y });
// The table cells around a PDF position, innermost table first (synctex.rs).
export const synctexTable = (pdf, page, x, y) => invoke('synctex_table', { pdf, page, x, y });
// SyncTeX forward search: source file + 1-based line → PDF page/position.
export const synctexView = (tex, line, pdf) => invoke('synctex_view', { tex, line, pdf });
// .pltx container (ZIP): read → {is_zip, source, outputs}; write packs
// source + cell results + build artifacts. `restore` unpacks the saved working
// directory too — ONLY for opening a document: a compile-time read that
// restored put the last save's build files on top of the fresh ones.
export const pltxRead = (path, restore = false) => invoke('pltx_read', { path, restore });
export const pltxWrite = (path, source, outputs = null) =>
  invoke('pltx_write', { path, source, outputs });
// The history of changes (history.rs): every version of a project's files,
// one version's text, «look at this file now», and what the next save carries
// ({ by: who wrote it, restored: the moment it goes back to }).
export const historyList = (root, look) => invoke('history_list', { root, look });
export const historyText = (path, id) => invoke('history_text', { path, id });
export const historyLook = (path) => invoke('history_look', { path }).catch(() => {});
export const historyNote = (path, { by = null, restored = null }) => invoke('history_note', { path, by, restored }).catch(() => {});
// Installed font family names for the editor's font picker.
export const listFonts = () => invoke('list_fonts');
export const kernelStart = () => invoke('kernel_start');
// The response arrives as the kernel's own JSON text in raw bytes (Rust no
// longer parses and re-serializes it): one decode, one parse, here.
const frameDecoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8') : null;
export async function kernelExec(req) {
  const raw = await invoke('kernel_exec', { req });
  if (raw instanceof ArrayBuffer || ArrayBuffer.isView(raw)) return JSON.parse(frameDecoder.decode(raw));
  if (Array.isArray(raw)) return JSON.parse(frameDecoder.decode(new Uint8Array(raw)));
  if (typeof raw === 'string') return JSON.parse(raw);
  return raw;
}
export const kernelReset = () => invoke('kernel_reset');
// path = null → automatic interpreter detection.
export const kernelSetPython = (path) => invoke('kernel_set_python', { path: path || null });
// hard = false → Jupyter-style KeyboardInterrupt (the namespace survives);
// hard = true → kill the process (for a cell that never yields to Python).
export const kernelInterrupt = (hard = false) => invoke('kernel_interrupt', { hard });
export const listPythons = () => invoke('list_pythons');
// What Pyx sets up by itself (runtime.rs): its own Python (uv) and Tectonic.
export const installTectonic = () => invoke('install_tectonic');
export const setupPython = (packages = []) => invoke('setup_python', { packages });
export const installPackages = (python, packages) => invoke('install_packages', { python, packages });
export const revealInExplorer = (path) => invoke('reveal_in_explorer', { path });
export const openExternal = (path) => invoke('open_external', { path });
// A compiled PDF, in the system's PDF application: a copy of it, kept up to
// date after every compile (never the file the engine writes).
export const openPdfExternal = (path) => invoke('open_pdf_external', { path });
export const openViewerWindow = (path) => invoke('open_viewer_window', { path: encodeURIComponent(path) });
export const readDir = (path) => invoke('read_dir', { path });
// Cells of an Excel workbook or a CSV, for \hoja / \celda (sheets.rs).
export const sheetValues = (path, sheet, refs) => invoke('sheet_values', { path, sheet, refs });
// Where the cells went since the last look (rows/columns inserted in Excel).
export const sheetTrack = (project, path, sheet, refs, commit = false) => invoke('sheet_track', { project, path, sheet, refs, commit });
// The sheet names of a workbook, in order (a CSV has a single unnamed one).
export const sheetNames = (path) => invoke('sheet_names', { path });
// Ctrl+click on a \celda: the workbook in Excel, on that sheet and cell.
export const openExcelAt = (path, sheet, cell) => invoke('open_excel_at', { path, sheet: sheet || '', cell: cell || '' });
// Tell the Rust side the UI language (its messages reach the problems panel).
export const setUiLang = (lang) => (isTauri() ? invoke('set_ui_lang', { lang }).catch(() => {}) : Promise.resolve());
// Every source file under a folder, with its text (.pltx: its document source).
export const projectTexts = (root) => invoke('project_texts', { root });
// Batched {mtime, size} for several files — lets the compiler skip re-reading
// \input'ed chapters that haven't changed on disk.
export const fileStamps = (paths) => invoke('file_stamps', { paths });
// The document source of several files in one round trip (null = unreadable):
// a .pltx gives only its source.tex, never its results or build artifacts.
export const readSources = (paths) => invoke('read_sources', { paths });
// The code cells of a Jupyter notebook ([{id, source}]): only the code crosses
// to the window, never the notebook's saved outputs.
export const readNotebook = (path) => invoke('read_notebook', { path });
export const renamePath = (from, to) => invoke('rename_path', { from, to });
// removePath deletes for good; trashPath sends to the recycle bin (Windows
// only — it rejects elsewhere, and whenever the bin cannot take the item).
export const removePath = (path) => invoke('remove_path', { path });
export const trashPath = (path) => invoke('trash_path', { path });
export const createFile = (path) => invoke('create_file', { path });
export const createDir = (path) => invoke('create_dir', { path });

/* ---------- App events ---------- */
// Subscribe to a backend-emitted event. Returns a Promise<unlisten>.
export function onAppEvent(name, cb) {
  if (!isTauri()) return Promise.resolve(() => {});
  return tauriListen(name, (e) => cb(e.payload));
}
// Send an event to another window (e.g. the detached PDF viewer). No-op if the
// target window doesn't exist.
export function emitToWindow(label, name, payload) {
  if (!isTauri()) return Promise.resolve();
  return tauriEmitTo(label, name, payload).catch(() => {});
}

/* ---------- Terminal ---------- */
// `python` = the interpreter the kernel runs: `pip`/`python` typed in the
// terminal go to THAT one, so what is installed is what the cells import.
export const runCommand = (command, cwd, python = null) => invoke('run_command', { command, cwd, python });
// Kill the command in flight (and what it started). Its `terminal:done` follows.
export const stopCommand = () => invoke('terminal_stop');
// Subscribe to streamed terminal output. Returns a Promise<unlisten>.
export function onTerminalLine(cb) {
  if (!isTauri()) return Promise.resolve(() => {});
  return tauriListen('terminal:line', (e) => cb(e.payload));
}
export function onTerminalDone(cb) {
  if (!isTauri()) return Promise.resolve(() => {});
  return tauriListen('terminal:done', (e) => cb(e.payload));
}
