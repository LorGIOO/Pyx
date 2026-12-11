// Compile control: the queue, cancelling, the watchdog, and finishing a compile.
import { state } from '../core/state.js';
import { fileStamps, compileCancel } from '../core/platform.js';
import { interruptKernel, releaseKernelLock } from '../editor/cell-runner.js';
import { general } from '../solid/stores/settingsStore.js';
import { t } from '../core/i18n.js';
import { C } from './compile-state.js';
import { cancelLiveCompile, compileActive } from './compiler.js';

/* A compile asked for while another one runs.
 *
 * One compile at a time is still the rule — two would run cells twice and race
 * on the same .build.tex. But a request arriving mid-compile used to be DROPPED
 * (and the button was disabled): press "Compilar" a second after typing, while
 * the live compile that the pause fired was still running, and nothing
 * happened — that run had read the text from before your last edit, so the
 * PDF came back without it.
 *
 * Now the request waits. However many arrive, they fold into ONE follow-up
 * compile that starts the moment the current one ends and reads the text as it
 * is THEN — so the last thing on screen is always the last thing you wrote.
 * `true` = someone asked to see the viewer. */
C.queued = null;

C.queuedForce = false; // a queued request that was an explicit "Compilar"

C.queuedFresh = false; // …or a "Recompilar desde cero"

/* "Detener compilación".
 *
 * A compile is the cells, then the engine. Stopping it means stopping
 * whichever is running — the Python cell (a soft interrupt, as the cell's own
 * stop button does) or the LaTeX engine with the PDF driver it started — and
 * dropping the follow-up compile a queued request would have started. */
C.cancelRequested = false;

export async function cancelCompile() {
  cancelLiveCompile(); // one that is only armed: it must not fire after a stop
  if (!state.compiling) return;
  C.cancelRequested = true;
  C.queued = null;
  C.queuedForce = false;
  C.queuedFresh = false;
  state.compileQueued = false;
  try { await compileCancel(); } catch (_) { /* no engine running */ }
  if (state.kernelStatus === 'busy') {
    try { await interruptKernel(); } catch (_) { /* best effort */ }
  }
}

/* The compile's own watchdog.
 *
 * Every step of a compile that can take long has a limit where it runs — the
 * engine in latex.rs (a loop, a silent stall, a ceiling per pass), a request
 * to Python in kernel.rs — so none of them should be able to hold a compile
 * for ever. This is the net under all of them, for the one thing they cannot
 * see: a step on THIS side that never comes back (an IPC call that is never
 * answered, a promise chain that lost its end). Without it that meant
 * "Compilando…" until Pyx was restarted, with every later request queued
 * behind it.
 *
 * Each step that makes progress marks the time (`beat`). When a phase has
 * gone longer than its limit without one, the compile is abandoned: the
 * engine and the running cell are stopped, the slot is freed, the reason is
 * shown, and whatever was queued runs. The abandoned run is ignored if it
 * ever unwinds (`runSeq`).
 *
 * The limits are far above anything the steps' own watchdogs allow, so this
 * never fires on a compile that is merely slow. Running the user's cells has
 * none unless a time limit per cell is set: a long simulation is not a hang,
 * the status says Python is running, and "Detener" stops it. */
C.runSeq = 0;        // the compile that owns state.compiling

C.lastBeat = 0;

C.watchdog = null;

export const beat = () => { C.lastBeat = performance.now(); };

function phaseLimit(phase) {
  if (phase === 'prep') return 3 * 60_000;
  // Three passes of at most 20 min each, plus the tools between them.
  if (phase === 'latex') return 80 * 60_000;
  if (phase === 'python') {
    const perCell = +general.cellTimeout || 0;
    return perCell > 0 ? perCell * 1000 + 60_000 : 0;
  }
  return 0;
}

export function startWatchdog() {
  beat();
  clearInterval(C.watchdog);
  C.watchdog = setInterval(() => {
    if (!state.compiling) { clearInterval(C.watchdog); C.watchdog = null; return; }
    const limit = phaseLimit(state.compilePhase);
    if (!limit || !Number.isFinite(C.lastBeat) || performance.now() - C.lastBeat < limit) return;
    abandonCompile(state.compilePhase, limit);
  }, 5000);
}

function abandonCompile(phase, limit) {
  const what = phase === 'latex' ? t('el motor LaTeX', 'the LaTeX engine') : phase === 'python' ? 'Python' : t('la preparación', 'the preparation');
  const why = t(`La compilación se abandonó: ${what} llevaba más de ${Math.round(limit / 60000)} min sin avanzar. `
    + 'Vuelve a compilar; si se repite, usa «Recompilar desde cero».',
  `The compile was abandoned: ${what} had made no progress for more than ${Math.round(limit / 60000)} min. `
    + 'Compile again; if it happens again, use “Recompile from scratch”.');
  C.runSeq++; // the run in flight no longer owns anything
  clearInterval(C.watchdog);
  C.watchdog = null;
  compileCancel().catch(() => {});
  interruptKernel(true).catch(() => {});
  releaseKernelLock();
  state.lastLog = `===== Avisos de Pyx =====\n[Pyx] ${why}`;
  state.lastCompileOk = false;
  state.compileReason = why;
  C.lastReal = { ok: false, log: state.lastLog };
  finishCompile();
}

/* What the last engine run READ (its recorder list + graphics), with each
   file's {mtime, size} as it was then. A background compile may skip the
   engine only when every one of them is still that file: a plain .tex
   chapter, a .sty, a .bib or an image edited since would otherwise never reach
   the PDF — the build copies alone cannot see them. null = unknown, so the
   engine always runs. */
C.lastInputs = null;

export async function inputsUnchanged() {
  if (!C.lastInputs || !C.lastInputs.paths.length) return C.lastInputs !== null;
  try {
    const now = await fileStamps(C.lastInputs.paths);
    return now.every((st, i) => st && st.mtime === C.lastInputs.stamps[i].mtime
      && st.size === C.lastInputs.stamps[i].size);
  } catch (_) {
    return false;
  }
}

/** A document that needs a second pass from a clean start (references, a
 *  table of contents, lists, a bibliography, LastPage): its first pass then
 *  skips writing a PDF nobody will see. */
export const NEEDS_REFS = /\\(?:label|ref|pageref|eqref|autoref|cref|Cref|cite|tableofcontents|listof\w*|printbibliography|bibliography|newlistof|addcontentsline)\b|LastPage/;

/* The last compile that actually ran the engine: its status and its log. A
   compile that finds nothing to do reports THAT, instead of a bare "no
   changes" that wiped the Problems list and turned the status bar green over
   a document that still has errors. */
C.lastReal = { ok: null, log: '' };

C.lastRealGen = 0; // the request whose log `lastReal` holds

/** Free the compile slot and serve whatever was asked for meanwhile. */
export function finishCompile() {
  state.compiling = false;
  state.compilePhase = null;
  state.compileFresh = false;
  C.compilingRoot = null;
  // Serve whatever was asked for while this one ran (see `queued`).
  if (C.queued !== null && !C.cancelRequested) {
    const wantViewer = C.queued;
    const wantForce = C.queuedForce;
    const wantFresh = C.queuedFresh;
    C.queued = null;
    C.queuedForce = false;
    C.queuedFresh = false;
    state.compileQueued = false;
    // A queued "Compilar" still runs the engine (and a queued "desde cero"
    // stays one); a queued background compile may still skip the engine
    // when nothing it reads has changed.
    compileActive(wantViewer, { force: wantForce, fresh: wantFresh });
  }
  C.cancelRequested = false;
}
