// The documents and project folders opened lately, for the File menu. With
// «Empezar de cero» (Configuración → General → Sesión) nothing is written down.
import { createSignal } from 'solid-js';
import { samePath } from '../../core/paths.js';
import { gv, RECENT_KEY } from './settingsStore.js';

const MAX = 40;
const load = () => {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY));
    return Array.isArray(list) ? list.filter((r) => r && typeof r.path === 'string') : [];
  } catch (_) { return []; }
};

/** [{ path, folder, at }], the latest first. */
export const [recent, setRecent] = createSignal(load());

function save(list) {
  setRecent(list.slice(0, MAX));
  if (gv('restoreSession') === false) return;
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(recent())); } catch (_) { /* no storage */ }
}
export const forgetRecent = (path) => save(recent().filter((r) => !samePath(r.path, path)));
export function addRecent(path, folder = false) {
  if (!folder && !/\.(pltx|tex)$/i.test(path)) return; // the styles and data of a project are not documents
  save([{ path, folder, at: Date.now() }, ...recent().filter((r) => !samePath(r.path, path))]);
}
