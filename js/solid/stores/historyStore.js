// «Historial»: what changed, in which file, when and by whom. The versions
// are kept by the desktop side (src-tauri/src/history.rs) on every write; here
// they become one timeline, and a version is put back into its own file only.
// In someone else's shared session the history is the host's, asked to them.

import { createSignal } from 'solid-js';
import { state, activeDoc } from '../../core/state.js';
import { lang, t } from '../../core/i18n.js';
import { baseName, dirOf, relativeTo, samePath } from '../../core/paths.js';
import {
  historyList, historyText, historyNote, pathExists, createDir, pltxWrite, writeTextFile, askDialog, messageDialog,
} from '../../core/platform.js';
import { collabHooks } from '../../collab/hooks.js';
import { diffChanges } from '../../ai/diff.js';
import { getDocContent, applyDocChanges } from '../../editor/setup.js';
import { openPath, saveDocument, openViewerTab } from './docStore.js';
import { projectFolder } from './projectStore.js';

const [files, setFiles] = createSignal([]);   // [{ path, versions }]
const [root, setRoot] = createSignal(null);
const [loading, setLoading] = createSignal(false);
/** The one file the timeline shows (null: all of them). */
export const [onlyFile, setOnlyFile] = createSignal(null);
export { files as historyFiles, loading as historyLoading };

/** The project: the open folder, or else the common folder of the document
 *  and everything it pulls in (a preamble often sits in a sibling folder). */
async function findRoot() {
  if (projectFolder()) return projectFolder();
  const doc = activeDoc();
  if (!doc || doc.kind || !doc.path || (root() && relativeTo(root(), doc.path) !== null)) return root();
  const { detectShareRoot } = await import('../../collab/app.js');
  return detectShareRoot(doc).catch(() => dirOf(doc.path));
}

let seq = 0;
/** Read the history again; `look` = also what other programs changed. */
export async function loadHistory(look = true) {
  const mine = ++seq;
  setLoading(true);
  let list = [];
  let dir = null;
  try {
    if (collabHooks.history) list = await collabHooks.history('list');
    else {
      dir = await findRoot();
      if (dir) list = await historyList(dir, look);
    }
  } catch (e) { console.warn('[Pyx] historial:', e); }
  if (mine !== seq) return; // a newer read is on its way
  setRoot(dir);
  setFiles(list);
  setLoading(false);
}

/** Show the panel, for one file or for the whole project. */
export function openHistory(path = null) {
  setOnlyFile(path);
  state.sidePanelHidden = false;
  if (state.sidePanelTab === 'history') loadHistory();
  state.sidePanelTab = 'history';
}

/** A moment, in the interface's language (not the system's). */
export const dateText = (ms, opts = { dateStyle: 'medium', timeStyle: 'medium' }) => new Intl.DateTimeFormat(lang(), opts).format(ms);

export const historyLabel = (path) => (root() && relativeTo(root(), path)) || path;

/** Every change, newest first: { path, v (the version), i (its place) }. A
 *  file's first version is no change; it is listed when only that file is. */
export function timeline(list = files(), only = onlyFile()) {
  const out = [];
  for (const f of list) {
    if (only && !samePath(f.path, only)) continue;
    f.versions.forEach((v, i) => {
      if (v.kind !== 'base' || (only && v.add)) out.push({ path: f.path, v, i });
    });
  }
  return out.sort((a, b) => b.v.t - a.v.t);
}

export const versionText = (path, id) => (collabHooks.history ? collabHooks.history('text', { path, id }) : historyText(path, id));

/** What a version changed: the before / after tab (one, reused). */
export function showChange(path, id) {
  openViewerTab('history', t(`Cambios: ${baseName(path)}`, `Changes: ${baseName(path)}`), { path, id }, true);
}

const openDocOf = (path) => state.documents.find((d) => !d.kind && (d.remote ? d.remote.path === path : samePath(d.path, path)));

/** Put one file — and no other — back as it was in version `v`. What it says
 *  now stays in the history, so this can be undone the same way. */
export async function restoreVersion(path, v) {
  const name = baseName(path);
  const when = dateText(v.t);
  const title = t('Volver a esta versión', 'Go back to this version');
  try {
    const text = await versionText(path, v.id);
    if (text == null) throw new Error(t('Esa versión ya no se conserva.', 'That version is no longer kept.'));
    if (!(await askDialog(
      t(`¿Dejar «${name}» como estaba el ${when}?\n\nSolo cambia este archivo. Lo que dice ahora también queda en el historial.`,
        `Put “${name}” back as it was on ${when}?\n\nOnly this file changes. What it says now stays in the history too.`),
      { title, okLabel: t('Volver', 'Go back') },
    ))) return false;

    if (!collabHooks.history && !openDocOf(path) && !(await pathExists(path))) {
      await createDir(dirOf(path));
      await historyNote(path, { restored: v.t });
      await (/\.pltx$/i.test(path) ? pltxWrite(path, text) : writeTextFile(path, text));
      await openPath(path);
    } else {
      await (collabHooks.history ? collabHooks.history('open', { path }) : openPath(path));
      const doc = openDocOf(path);
      if (!doc) return false;
      // Unsaved text goes into the history before it is replaced.
      if (!doc.remote && doc.modified && !(await saveDocument(doc, { trim: false }))) return false;
      const changes = diffChanges(getDocContent(doc.id), text);
      if (!changes.length) {
        await messageDialog(t(`«${name}» ya está así.`, `“${name}” already is like that.`), { title });
        return false;
      }
      if (!doc.remote) await historyNote(path, { restored: v.t });
      applyDocChanges(doc.id, changes);
      await saveDocument(doc, { compile: true, trim: false });
    }
    await loadHistory(false);
    return true;
  } catch (e) {
    await messageDialog(String((e && e.message) || e), { title, kind: 'error' });
    return false;
  }
}
