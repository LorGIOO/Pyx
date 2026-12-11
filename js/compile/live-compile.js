// Live compile (TeXstudio-style): compile shortly after typing stops.
import { state, activeDoc } from '../core/state.js';
import { getDocContent, getViewOfDoc } from '../editor/setup.js';
import { parseCells, parseCellsText } from '../editor/cell-parse.js';
import { general } from '../solid/stores/settingsStore.js';
import { collabHooks } from '../collab/hooks.js';
import { C } from './compile-state.js';
import { compileActive } from './compiler.js';

export { prewarmActive } from './gather.js';

export { readSourceFile, resolveRootPath, rootLinkRefs, activeRootPath, activeRootDir } from './roots.js';

/* ---- live compile (TeXstudio-style) ----
   The editor schedules a background compile shortly after typing stops; the
   heavy work (xelatex, Python) runs OFF the UI thread (async Tauri commands),
   so writing never blocks. Unsaved documents are skipped — a save dialog must
   never pop up mid-keystroke.

   THE DELAY IS WHAT THE USER SET, and the compile it arms always fires.

   It used to be `max(setting, 3 × how long the last compile took)`, capped at
   two minutes, and above 40 s live compiling switched itself off. "How long
   the last compile took" was everything — the Python cells (the first compile
   of a session imports scipy and matplotlib: tens of seconds) and up to 20 s
   of waiting for the viewer. So after one slow first compile the next edit
   waited 45 s, or a minute and a half, before anything happened; past 40 s
   nothing ever happened again unless a manual compile came in under the
   limit. That is "it shows up minutes later, or never".

   What is left of the adaptation is only what protects a heavy document from
   compiling back to back: the wait is at least as long as the ENGINE took
   last time (LaTeX alone — never Python, never the viewer), and never more
   than ten seconds. Nothing suspends itself. And when the timer fires while a
   compile is running it does not arm itself again: compileActive folds the
   request into the one follow-up compile that starts when the current one
   ends, reading the text as it is then. */
C.liveTimer = null;

C.lastEngineMs = 0;

const LIVE_DELAY_MAX = 10_000;

/** How long to wait after typing stops before compiling in the background. */
export function liveDelay() {
  const base = Math.max(300, +general.liveDelay || 1000);
  return Math.max(base, Math.min(C.lastEngineMs, LIVE_DELAY_MAX));
}

/** Kept for callers of the old API: live compile no longer suspends itself. */
export function liveCompileSuspended() {
  return false;
}

/** Drop a background compile that was armed and has not fired. */
export function cancelLiveCompile() {
  clearTimeout(C.liveTimer);
  C.liveTimer = null;
  state.livePending = false;
}

// When the typing pause started being waited for. In a shared session the
// text can change without pause for minutes (several people writing): the
// timer is then not pushed back past a limit, so the PDF keeps coming.
C.livePendingSince = 0;

export function scheduleLiveCompile() {
  if (!state.liveCompile) { cancelLiveCompile(); return; }
  const target = collabHooks.compileTarget ? collabHooks.compileTarget() : null;
  const doc = target || activeDoc();
  if (!doc || doc.kind || !doc.path) return;
  if (target && C.liveTimer && C.livePendingSince
    && performance.now() - C.livePendingSince > Math.max(2500, liveDelay() * 2.5)) return;
  clearTimeout(C.liveTimer);
  if (!C.liveTimer) C.livePendingSince = performance.now();
  state.livePending = true; // the status LED shows "programada"
  C.liveTimer = setTimeout(() => {
    C.liveTimer = null;
    C.livePendingSince = 0;
    state.livePending = false;
    const d = (collabHooks.compileTarget && collabHooks.compileTarget()) || activeDoc();
    if (!d || d.kind || !d.path) return;
    // Python-only documents (cells, no LaTeX, no master) run cells ON DEMAND:
    // auto-running them on every typing pause could re-trigger long
    // computations. CHILD files of a master (text fragments) DO live compile —
    // compileActive resolves and builds their root document.
    //
    // The gate reads the OPEN EDITOR STATE when there is one: `getDocContent`
    // materializes the whole rope into a string and splits it into lines, and
    // this runs on every typing pause. `parseCells` is memoized on the rope, so
    // the common path now costs nothing.
    const view = getViewOfDoc(d.id);
    const cellCount = view
      ? parseCells(view.state).length
      : parseCellsText(getDocContent(d.id)).length;
    const isPyx = !(d.fileName || '').toLowerCase().endsWith('.tex') || cellCount > 0;
    if (isPyx && cellCount > 0) {
      // Only materialize the text when we actually have to answer "is there a
      // \documentclass or a % !TEX root in here?".
      const c = getDocContent(d.id);
      if (!/\\documentclass|\\begin\s*\{document\}/.test(c)
        && !/^\s*%\s*!TEX\s+root/im.test(c)) return;
    }
    // Compiling already? compileActive queues it — no second timer.
    compileActive(false);
  }, liveDelay());
}
