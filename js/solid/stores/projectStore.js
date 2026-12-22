// The open project FOLDER (VS Code's "Open Folder").
//
// With a folder open, the explorer shows that folder — the "carpeta madre"
// with every chapter, image and data file — whatever document is active.
// Without one it shows the folder of the active document, as before. The
// choice survives a restart, unless Pyx starts from scratch (Configuración →
// General → Sesión).
import { createSignal } from 'solid-js';
import { state } from '../../core/state.js';
import { openFolderDialog, pathExists } from '../../core/platform.js';
import { addRecent } from './recentStore.js';
import { getSessionFolder, setSessionFolder } from './settingsStore.js';

export const [projectFolder, setProjectFolderSignal] = createSignal(getSessionFolder());

function remember(dir) {
  setProjectFolderSignal(dir);
  setSessionFolder(dir);
}

/** Open `dir` (or ask for one) as the project, and show it in the explorer. */
export async function openProjectFolder(dir = null) {
  const folder = dir || await openFolderDialog(projectFolder() || undefined);
  if (!folder) return false;
  remember(folder);
  addRecent(folder, true);
  state.sidePanelTab = 'files';
  return true;
}

export function closeProjectFolder() { remember(null); }

// A folder that no longer exists (renamed, a USB drive that is gone) is
// forgotten instead of showing an empty explorer.
if (projectFolder()) {
  pathExists(projectFolder()).then((ok) => {
    if (!ok) remember(null);
    // Pyx reopens with the project's explorer showing, like VS Code.
    else if (!state.sidePanelTab) state.sidePanelTab = 'files';
  }).catch(() => {});
}
