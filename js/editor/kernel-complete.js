// Kernel warm-up, and Python completion and signatures (jedi).
import { state } from '../core/state.js';
import { kernelExec, kernelReset, kernelInterrupt, isTauri } from '../core/platform.js';
import { t as tr } from '../core/i18n.js';
import { K } from './kernel-state.js';
import { kernelSequenceActive, withKernelLock, nsReset, nsInvalidate, forgetProcess, ensureKernel, clearForceHint } from './cell-runner.js';

/* ---------------- warm-up ----------------
   Import the libraries a document uses as soon as it is opened, instead of
   inside its first compile (kernel.py `_prewarm`: installed modules only,
   namespace untouched). `warmed` remembers what this kernel process already
   holds, so switching tabs does not ask twice; it is forgotten whenever the
   process is replaced. */
export const warmed = new Set();

/* ---------------- completion and signatures (jedi) ----------------
   Read-only questions about the live namespace. They never start a kernel,
   never wait behind a running cell (the answer would come too late to be of
   any use) and never flip the status indicator. null = no answer: the editor
   falls back to what it knows statically. */
export function kernelIdle() {
  return isTauri() && K.started && state.kernelStatus === 'ready' && !kernelSequenceActive();
}

/** The variables a linked notebook or script offers right now ({name: type}):
 *  its live Jupyter kernel's, else its snapshot's — for \py{} completion.
 *  Never waits behind a running cell; cached for a few seconds. */
const linkedCache = new Map(); // path -> { t, names }

export async function linkedNames(nbPath) {
  const hit = linkedCache.get(nbPath);
  if (hit && Date.now() - hit.t < 5000) return hit.names;
  if (!kernelIdle()) return hit ? hit.names : {};
  let names = {};
  try {
    const r = await kernelExec({ id: K.reqId++, nblink: 'names', notebook: nbPath });
    names = (r && r.names) || {};
  } catch (_) { /* static names only */ }
  linkedCache.set(nbPath, { t: Date.now(), names });
  return names;
}

export async function kernelComplete(code, line, col, cwd) {
  if (!kernelIdle()) return null;
  try {
    const r = await kernelExec({ id: K.reqId++, complete: code, line, col, cwd });
    return r && Array.isArray(r.items) ? r : null;
  } catch (_) {
    return null;
  }
}

export async function kernelInspect(code, line, col, cwd) {
  if (!kernelIdle()) return null;
  try {
    const r = await kernelExec({ id: K.reqId++, inspect: code, line, col, cwd });
    return r && r.inspect && (r.inspect.signature || r.inspect.doc) ? r.inspect : null;
  } catch (_) {
    return null;
  }
}

// Top-level modules a document imports that the interpreter does not have
// (the status bar offers to install them). Forgotten when the process changes.
export const missing = new Set();

const missingModules = () => [...missing];

/** Run a user macro in the kernel (its own namespace). */
export async function kernelMacro(code, { selection, document, line, cwd } = {}) {
  if (!isTauri()) return { error: tr('Las macros necesitan la app de escritorio.', 'Macros need the desktop app.') };
  await ensureKernel();
  return withKernelLock(() => kernelExec({ id: K.reqId++, macro: code, selection, document, line, cwd }));
}

export async function prewarmModules(names, cwd) {
  if (!isTauri()) return;
  const todo = [...new Set(names)].filter((n) => n && !warmed.has(n));
  if (!todo.length) return;
  todo.forEach((n) => warmed.add(n));
  try {
    await ensureKernel();
    // Under the lock: a compile that starts meanwhile simply waits, and finds
    // the imports done.
    const r = await withKernelLock(() => kernelExec({ id: K.reqId++, prewarm: todo, cwd }));
    const res = (r && r.prewarm) || {};
    for (const [mod, v] of Object.entries(res)) {
      const top = mod.split('.')[0];
      if (v === 'no instalado en Python') missing.add(top); else if (v === true) missing.delete(top);
    }
    state.missingModules = [...missing];
  } catch (_) {
    todo.forEach((n) => warmed.delete(n)); // try again next time
  }
}

export async function restartKernel() {
  if (!isTauri()) return;
  // A restart is mostly used for ONE thing: getting out of a cell that is not
  // going to finish. Going through the lock alone made it unable to do that —
  // it queued behind the very sequence it was meant to end, so `while True:`
  // left the button inert for as long as the loop ran.
  //
  // So: if anything holds or is waiting on the lock, kill the process FIRST.
  // The in-flight request then fails at once (interrupt_hard closes the
  // kernel's stdin), its sequence unwinds, the lock frees, and the reset below
  // runs immediately afterwards — still through the lock, so a restart still
  // cannot land between a compile's imports and the cells that use them.
  clearForceHint();
  if (kernelSequenceActive()) {
    K.interrupting = true;
    K.lastInterruptAt = Date.now();
    try { await kernelInterrupt(true); } catch (_) { /* best effort */ }
    K.started = false; forgetProcess();
    nsInvalidate();
  }
  return withKernelLock(async () => {
    state.kernelStatus = 'starting';
    try {
      await kernelReset();
      K.started = true; forgetProcess();
      nsReset(undefined);
      state.kernelStatus = 'ready';
    } catch (e) {
      nsInvalidate();
      state.kernelStatus = 'error';
    }
  });
}
