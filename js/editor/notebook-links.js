// Linked notebooks: their values, not their code, and a notebook's remembered answer.
import { state } from '../core/state.js';
import { kernelExec, isTauri, fileStamps } from '../core/platform.js';
import { analyzePython } from './py-deps.js';
import { notebookCodeHash, notebookDefs, linkInfo } from './notebooks.js';
import { hashString } from '../core/hash.js';
import { dirOf } from '../core/paths.js';
import { t as tr } from '../core/i18n.js';
import { K } from './kernel-state.js';
import { kernelIdle } from './kernel-complete.js';
import { withKernelLock, ns, nsRecord, nsFail, nsDrop, nsMarkStale, nsReads, execKey, markScope, scopeCurrent, ensureKernel } from './cell-runner.js';

/* ---------------- linked notebooks: their values, not their code ----------------
   See kernel.py `_nb_fetch`. For each \pynotebook the document takes the
   variables it uses from the notebook's live Jupyter kernel, or from the
   snapshot of the last ones (valid while the notebook's code — and, for a
   snapshot of Pyx's own run, its data files — are the same). Only when
   neither exists do the notebook's cells run here, and then the snapshot is
   taken from that run, so they do not run again next time. */
async function notebookLink(op, payload) {
  if (!isTauri()) return { source: null, reason: tr('requiere la app de escritorio', 'needs the desktop app') };
  await ensureKernel();
  return kernelExec({ id: K.reqId++, nblink: op, ...payload });
}

/** Every one of these entries ran in this namespace, with this exact code. */
export function nsHasRun(entries) {
  if (!entries.length) return false;
  const { ran, known } = ns.state();
  if (!known) return false;
  return entries.every((e) => {
    const r = ran.get(e.key);
    return !!r && r.hash === e.cell.codeHash && !r.stale;
  });
}

/**
 * How a linked notebook takes part in a run.
 * @param {string} nbPath
 * @param {object[]} cells   its code cells (notebooks.js loadNotebook)
 * @param {Set<string>|null} needed  names the document reads (null: unknown)
 * @param {string} cwd
 * @param {{fresh?: boolean, own?: Set<string>}} [opts]
 *   fresh — the namespace is about to be emptied (what ran here does not count);
 *   own — names the document defines itself (never reported as missing).
 * @returns {Promise<{mode:'link'|'run'|'none', entries:object[], names?:string[],
 *   extras?:string[], codeHash:string, source?:string, from?:string, label?:string,
 *   when?:number, missing?:string[], errors?:object, ms?:number, reason?:string,
 *   ranHere?:boolean}>}
 *   link — one entry that puts the values in the namespace; run — its cells;
 *   none — the document uses none of its variables (nothing runs).
 *
 * Where the values come from, best first: the notebook's LIVE Jupyter kernel
 * (what the user sees there); what already ran in this session; the snapshot
 * of the last values while the code is the same; and only when there is none
 * of these, its cells run here — once: their values are then saved.
 */
export async function resolveNotebook(nbPath, cells, needed, cwd, { fresh = false, own = null } = {}) {
  const q = linkQuery(nbPath, cells, needed, cwd);
  const { entries, names } = q;
  const ranHere = !fresh && nsHasRun(entries);
  const base = { entries, codeHash: q.codeHash, names, asked: names, extras: q.extras, ranHere };
  if (!names) return { mode: 'run', ...base, reason: tr('no se puede saber qué variables usa el documento', 'cannot tell which variables the document uses') };
  if (!names.length) return { mode: 'none', ...base, entries: [] };
  const t0 = performance.now();
  const r = await fetchLink(nbPath, q, fresh);
  const ms = performance.now() - t0;
  if (!r || !r.source) {
    if (ranHere) return { mode: 'run', ...base, ms, reason: tr('ya ejecutado en esta sesión', 'already run in this session') };
    const why = (r && (r.reason || r.error)) || '';
    if (fresh) return { mode: 'run', ...base, ms, reason: why };
    // Its code (or a data file) changed and Jupyter is not there: put back
    // everything Pyx's last run of it left, with the cells it came from, so
    // the dependency graph runs ONLY what changed — not the whole notebook.
    //
    // Only into a namespace where none of its cells ran: what this session
    // holds of them is newer than the snapshot, and the graph follows it.
    const { ran } = ns.state();
    if (entries.some((e) => ran.has(e.key))) {
      return { mode: 'run', ...base, ms, resumed: true, reason: `${why}; solo se ejecuta lo que falta` };
    }
    const restored = await restoreNotebook(nbPath, entries, cwd);
    if (restored) {
      return { mode: 'run', ...base, ms: performance.now() - t0, restored, reason: `${why}; solo se ejecuta lo que ha cambiado` };
    }
    return { mode: 'run', ...base, ms, reason: why };
  }
  // Its cells already ran here and Jupyter has nothing newer to offer: the
  // namespace holds their values already, nothing to load.
  if (ranHere && r.source !== 'jupyter') return { mode: 'run', ...base, ms, reason: tr('ya ejecutado en esta sesión', 'already run in this session') };
  const got = r.names || {};
  const { avail, token } = linkToken(r, names);
  const modules = new Map();
  for (const n of avail) if (String(got[n]).startsWith('module:')) modules.set(n, String(got[n]).slice(7));
  const cell = {
    code: '', codeHash: token, id: 'valores', index: 0, nth: 0, headerLn: 0, notebook: nbPath, dir: dirOf(nbPath),
  };
  return {
    mode: 'link',
    ...base,
    entries: [{ key: execKey(nbPath, null, cell), cell, notebook: true, link: { names: avail, when: r.when }, info: linkInfo(avail, modules) }],
    names: avail, source: r.source, from: r.from, label: r.label, when: r.when,
    missing: (r.missing || []).filter((n) => names.includes(n) && !(own && own.has(n))),
    errors: r.errors || {}, ms,
    // Taken from Jupyter with other code than the file has now (edited since,
    // not run there): the values may be behind the code — said in the log.
    codeChanged: !!r.codeChanged,
  };
}

/* ---------------- a notebook's answer, remembered ("0 ms") ----------------
   Asking where a notebook's values come from is a round trip to the Python
   kernel, which in turn looks for Jupyter. Its answer names the files and
   folders it depends on (`watch`: the snapshot's meta.json, Jupyter's runtime
   folders, the data files the snapshot read) and says whether it stands while
   none of them changes (`cacheable` — never while a Jupyter kernel serves the
   notebook, is busy or is still starting: those change without touching any
   file). An unchanged notebook is then answered from here: one stat call, no
   kernel request at all.

   The stamps kept with an answer are taken BEFORE asking, or are provably
   older than the question: a change that lands while the kernel answers makes
   the next call ask again — never the other way round. */
const linkCache = new Map(); // notebook path -> { key, r, watch, stamps, sig, live }

/* Which snapshot the namespace's values of a notebook are the ones of:
   notebook path -> { when, codeHash }, and the run records (exec-state) of its
   cells that snapshot holds. What ran since is what the next save writes. */
const held = new Map();
const savedRuns = new WeakSet();
const hold = (nbPath, when, codeHash, keys = []) => {
  held.set(nbPath, { when, codeHash, epoch: ns.epoch });
  const { ran } = ns.state();
  for (const k of keys) if (ran.has(k)) savedRuns.add(ran.get(k));
};
const heldOf = (nbPath) => { const h = held.get(nbPath); return h && h.epoch === ns.epoch ? h : null; };

async function rawStamps(paths) {
  try {
    const s = await fileStamps(paths);
    return Array.isArray(s) && s.length === paths.length ? s : null;
  } catch (_) {
    return null; // no desktop: nothing is remembered
  }
}

const stampText = (s) => `${s.mtime}:${s.size}`;

async function stampsOf(paths) {
  const s = await rawStamps(paths);
  return s ? s.map(stampText) : null;
}

const sameList = (a, b) => !!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]);

/** What a document asks a notebook for, and the cells it would run. */
function linkQuery(nbPath, cells, needed, cwd) {
  const entries = cells.map((cell) => ({ key: execKey(nbPath, null, cell), cell, notebook: true }));
  const codeHash = notebookCodeHash(cells);
  const defs = notebookDefs(cells);
  let names = null;
  if (needed) names = [...needed].filter((n) => !defs || defs.has(n)).sort();
  else if (defs) names = [...defs].sort();
  // The notebook's other values: kept in its snapshot when they are small, so
  // a \py{} added later is served too, with Jupyter closed.
  const extras = defs && names ? [...defs].filter((n) => !names.includes(n)).sort() : [];
  const required = defs && names ? names : [];
  return {
    entries, codeHash, names, extras, cwd,
    key: names ? [codeHash, names.join(','), extras.join(','), required.length, cwd || ''].join('|') : '',
    payload: () => ({
      notebook: nbPath, names, extra: extras, codeHash, required, cwd,
      // Its code: where a function's definition is found when its kernel
      // cannot give it (kernel.py _from_cells).
      cells: cells.map((c) => c.code),
    }),
  };
}

/** What a notebook's values ARE — the names the document uses and what their
 *  functions need (r.deps): a helper edited in Jupyter loads them again. */
function linkToken(r, names) {
  const got = r.names || {};
  const avail = names.filter((n) => Object.prototype.hasOwnProperty.call(got, n));
  return { avail, token: hashString([...avail, '|', ...(r.deps || [])].map((n) => `${n}:${got[n]}`).join('|')) };
}

/** The kernel's answer for a notebook (kernel.py _nb_fetch) — the remembered
 *  one while nothing it depends on has changed. `fresh` always asks. */
async function fetchLink(nbPath, q, fresh = false) {
  const hit = linkCache.get(nbPath);
  const pre = hit && hit.watch ? await stampsOf(hit.watch) : null;
  if (!fresh && hit && hit.r && hit.key === q.key && pre && sameList(pre, hit.stamps)) return hit.r;
  const asked = Date.now();
  let r = null;
  try {
    r = await notebookLink('fetch', q.payload());
  } catch (e) {
    r = { source: null, reason: String((e && e.message) || e) };
  }
  const watch = r && Array.isArray(r.watch) && r.watch.length ? r.watch : null;
  const entry = {
    key: q.key, r: null, watch, stamps: null,
    sig: r && r.source ? linkToken(r, q.names).token : null,
    live: !!(r && r.source === 'jupyter'),
  };
  if (watch && r.cacheable) {
    if (hit && pre && sameList(hit.watch, watch)) {
      entry.r = r;
      entry.stamps = pre;
    } else {
      // The list is new: these stamps are taken AFTER the answer, so they
      // vouch for it only if nothing was touched around the question (2 s:
      // more than any file system's time resolution).
      const post = await rawStamps(watch);
      if (post && post.every((s) => s.mtime < asked - 2000)) {
        entry.r = r;
        entry.stamps = post.map(stampText);
      }
    }
  }
  linkCache.set(nbPath, entry);
  return r;
}

/** Its remembered answer may no longer hold (a value file is gone, the
 *  interpreter changed): ask again next time. */
export function forgetLink(nbPath) {
  if (nbPath === undefined) linkCache.clear();
  else linkCache.delete(nbPath);
}

/** For the watcher (link-watch.js): what the last answer for this notebook
 *  depends on. `sig` — what its values were (null: it had none to give);
 *  `live` — they came from a running Jupyter kernel, which no file reflects. */
export function linkWatchInfo(nbPath) {
  const e = linkCache.get(nbPath);
  if (!e) return { known: false, watch: [], stamps: null, sig: null, live: false, cached: false };
  return { known: true, watch: e.watch || [], stamps: e.r ? e.stamps : null, sig: e.sig, live: e.live, cached: !!e.r };
}

/** Ask for a notebook's values AHEAD of the compile that will use them, with
 *  the kernel free: Jupyter copies what changed to disk now, and the answer is
 *  remembered. Nothing enters the namespace and the run ledger is untouched —
 *  the compile still decides what to load and which cells read it. Never
 *  starts a kernel and never queues behind a running cell or compile.
 *  @returns {Promise<{sig: string|null, live: boolean}|null>} null: not asked */
export function preloadNotebook(nbPath, cells, needed, cwd) {
  if (!kernelIdle()) return Promise.resolve(null);
  const q = linkQuery(nbPath, cells, needed, cwd);
  if (!q.names || !q.names.length) return Promise.resolve(null);
  return withKernelLock(async () => {
    if (!K.started || state.kernelStatus !== 'ready') return null;
    const r = await fetchLink(nbPath, q);
    return { sig: r && r.source ? linkToken(r, q.names).token : null, live: !!(r && r.source === 'jupyter') };
  });
}

/* What went wrong around a notebook without stopping anything: it used to be
   swallowed (`catch (_)`), and the only sign was a notebook that ran again or
   a value that was not the expected one. The compile lists them in its log. */
const linkProblems = [];

export function noteLinkProblem(msg) {
  if (linkProblems.length < 20 && !linkProblems.includes(msg)) linkProblems.push(msg);
}

export function takeLinkProblems() { return linkProblems.splice(0); }

export const errText = (e) => String((e && e.message) || e);

const nbName = (p) => String(p).split(/[\\/]/).pop();

const kindOf = (p) => (/\.py$/i.test(String(p)) ? 'archivo' : 'cuaderno');

/** One line for the log: where a linked notebook's values came from. */
export function notebookNote(nbPath, plan, ran) {
  const name = String(nbPath).split(/[\\/]/).pop();
  if (!plan) return '';
  if (plan.mode === 'none') return tr(`${name}: el documento no usa ninguna de sus variables (no se ha ejecutado)`, `${name}: the document uses none of its variables (not run)`);
  if (plan.mode === 'link') {
    const n = plan.names.length;
    const what = `${n} variable${n === 1 ? '' : 's'}`;
    const t = plan.ms != null ? tr(` en ${Math.round(plan.ms)} ms`, ` in ${Math.round(plan.ms)} ms`) : '';
    // The file was edited after these values were taken and nothing ran in
    // Jupyter since: they may be behind the code. Said, never guessed away.
    const behind = plan.codeChanged
      ? tr(`. Aviso: el ${kindOf(nbPath)} se ha editado después de tomar estos valores y en Jupyter no se ha ejecutado nada desde entonces; si cambiaste celdas, ejecútalas en Jupyter para actualizarlos`,
        `. Warning: the ${kindOf(nbPath)} was edited after these values were taken and nothing has run in Jupyter since; if you changed cells, run them in Jupyter to update them`)
      : '';
    if (plan.source === 'jupyter') return tr(`${name}: ${what} tomadas de Jupyter (${plan.label || 'kernel abierto'})${t}, sin ejecutar el ${kindOf(nbPath)}${behind}`, `${name}: ${what} taken from Jupyter (${plan.label || 'open kernel'})${t}, without running the ${kindOf(nbPath)}${behind}`);
    const when = plan.when ? tr(` del ${new Date(plan.when * 1000).toLocaleString()}`, ` of ${new Date(plan.when * 1000).toLocaleString()}`) : '';
    const of = plan.from === 'jupyter' ? tr(`de Jupyter${when}`, `from Jupyter${when}`) : tr(`de la última ejecución en Pyx${when}`, `from the last run in Pyx${when}`);
    return tr(`${name}: ${what} guardadas (${of})${t}, sin ejecutar el ${kindOf(nbPath)}${behind}`, `${name}: ${what} saved (${of})${t}, without running the ${kindOf(nbPath)}${behind}`);
  }
  if (plan.restored) {
    return tr(`${name}: ${plan.restored} celda${plan.restored === 1 ? '' : 's'} sin cambios recuperada${plan.restored === 1 ? '' : 's'} de la última ejecución; ${ran ? 'solo se ha ejecutado lo que cambió' : 'no ha hecho falta ejecutar nada'}`, `${name}: ${plan.restored} unchanged cell${plan.restored === 1 ? '' : 's'} restored from the last run; ${ran ? 'only what changed was run' : 'nothing needed to run'}`);
  }
  if (plan.resumed) {
    return tr(`${name}: lo recuperado de la última ejecución sigue cargado; ${ran ? 'solo se ha ejecutado lo que faltaba' : 'no ha hecho falta ejecutar nada'}`, `${name}: what was restored from the last run is still loaded; ${ran ? 'only what was missing was run' : 'nothing needed to run'}`);
  }
  if (!ran) return tr(`${name}: ya cargado en esta sesión, sin ejecutar nada`, `${name}: already loaded in this session, nothing run`);
  const why = plan.reason ? ` (${plan.reason})` : '';
  return tr(`${name}: ejecutado en Pyx${why}; sus valores quedan guardados y no se volverá a ejecutar mientras su código no cambie`, `${name}: run in Pyx${why}; its values are saved and it will not run again while its code does not change`);
}

/** The notebook's last full run back in the namespace, its cells in the
 *  ledger: returns how many cells need not run again (0/null: nothing to
 *  restore).
 *
 *  Values come back ONE BY ONE, as the snapshot holds them: `m = lst` comes
 *  back as two lists. A cell with such a name — or one that keeps something
 *  from call to call — is recorded as pending, and the graph runs it, and what
 *  modifies the same object, again. And a cell deleted since is recorded too:
 *  that is how the graph takes its names, and what it did to others', away. */
async function restoreNotebook(nbPath, entries, cwd) {
  if (!ns.known) return null; // the next run starts from a reset anyway
  let r;
  try {
    r = await notebookLink('restore', { notebook: nbPath, cwd });
  } catch (e) {
    noteLinkProblem(tr(`${nbName(nbPath)}: no se pudo recuperar su última ejecución (${errText(e)}); se ejecuta entero`, `${nbName(nbPath)}: its last run could not be restored (${errText(e)}); it runs in full`));
    return null;
  }
  if (!r || !r.ok || !Array.isArray(r.ledger)) return null;
  const lost = Object.entries(r.errors || {});
  if (lost.length) {
    noteLinkProblem(`${nbName(nbPath)}: no se pudieron recuperar ${lost.slice(0, 5).map(([n, e]) => `${n} (${e})`).join('; ')}; las celdas que los definen se ejecutan de nuevo`);
  }
  const loaded = new Set(r.loaded || []);
  const apart = new Set(r.apart || []);
  const values = new Set((r.loaded || []).filter((n) => !(r.modules || []).includes(n)));
  // Its values as loaded this session, from this same snapshot, are these.
  const { ran } = ns.state();
  const h = heldOf(nbPath);
  if (h && h.when === r.when) nsDrop([...ran.keys()].filter((k) => k.startsWith(`${nbPath}::`)));
  // Another cell that gave one of these names its value: it no longer holds it.
  nsMarkStale([...ran].filter(([k, c]) => !k.startsWith(`${nbPath}::`) && [...c.D].some((d) => values.has(d))).map(([k]) => k));
  const current = new Map(entries.map((e) => [e.key, e.cell.codeHash]));
  let kept = 0;
  for (const c of r.ledger) {
    const D = new Set(c.defs || []);
    if (current.has(c.key) && [...D].some((d) => !loaded.has(d) || apart.has(d))) { nsFail(c.key, D); continue; }
    nsRecord(c.key, c.hash, cwd, c.reads || [], D);
    if (current.get(c.key) === c.hash) kept++;
  }
  ns.place(r.ledger.map((c) => c.key));
  ns.setFacts(r);
  hold(nbPath, r.when, r.codeHash, r.ledger.map((c) => c.key));
  return kept || null;
}

/** Run the entry that stands for a notebook's values: put them in the
 *  namespace (fresh objects) and record it like any cell. */
export async function runLinkEntry(entry, cwd, meta = {}) {
  const key = meta.key || entry.key;
  let res;
  try {
    res = await notebookLink('apply', { notebook: entry.cell.notebook, names: entry.link.names, key, cwd });
  } catch (e) {
    res = { ok: false, error: String((e && e.message) || e) };
  }
  if (res && res.ok) {
    nsRecord(key, entry.cell.codeHash, cwd, [], meta.D);
    hold(entry.cell.notebook, entry.link.when, null);
    markScope(key); // the apply kept what it gave each name (kernel _SCOPES)
    const bad = Object.entries(res.errors || {});
    // What the functions it took USE and could not be brought along: without
    // this line, calling them ends in a NameError nobody can explain.
    const dep = Object.entries(res.depErrors || {});
    const lines = [];
    if (bad.length) lines.push(`${tr('No se pudieron cargar del cuaderno', 'Could not load from the notebook')}: ${bad.map(([n, e]) => `${n} (${e})`).join('; ')}`);
    if (dep.length) lines.push(`${tr('No se pudo traer lo que usan sus funciones', 'Could not bring what its functions use')}: ${dep.map(([n, e]) => `${n} (${e})`).join('; ')}`);
    // A value file may be gone or unreadable: the remembered answer says
    // otherwise, so the next compile asks again.
    if (lines.length) forgetLink(entry.cell.notebook);
    return {
      ok: true,
      unchanged: res.unchanged || [],
      stderr: lines.length ? `${lines.join('. ')}${res.hint ? `. ${res.hint}` : ''}` : '',
      loadErrors: res.errors || {},
    };
  }
  forgetLink(entry.cell.notebook);
  nsFail(key, meta.D);
  const msg = (res && res.error) || tr('sin respuesta del kernel', 'no answer from the kernel');
  return { ok: false, stdout: '', stderr: msg, error: { type: 'Error', msg: `${tr('no se pudieron cargar los valores del cuaderno', 'the notebook values could not be loaded')}: ${msg}` } };
}

/** The notebooks whose cells had to run here: keep the values of those that
 *  are complete and whose snapshot is behind, so they do not run again (they
 *  are loaded next time). Called BEFORE a cell of the document runs — it may
 *  modify the notebook's objects, and the snapshot must hold what the notebook
 *  gave — and at the end. Holding the kernel lock.
 *  @param {Map<string, object>} plans  notebook path -> what resolveNotebook returned
 *  @returns {Promise<string[]>} the ones saved */
export async function saveRanNotebooks(plans, cwd) {
  const out = [];
  let learned = false;
  for (const [nbPath, plan] of plans) {
    if (plan.mode !== 'run' || !nsHasRun(plan.entries)) continue;
    const { ran } = ns.state();
    const h = heldOf(nbPath);
    if (h && h.codeHash === plan.codeHash && plan.entries.every((e) => savedRuns.has(ran.get(e.key)))) continue;
    if (!learned) { ns.learn(); learned = true; }
    const saved = await saveNotebookValues(nbPath, plan, cwd);
    if (saved && saved.saved) out.push(nbPath);
  }
  return out;
}

/** After the notebook's cells ran here: keep their values as its snapshot,
 *  so they are not run again (plan: what resolveNotebook returned). */
export async function saveNotebookValues(nbPath, plan, cwd) {
  if (!plan || !plan.entries || !plan.entries.length) return null;
  const reads = nsReads(plan.entries.map((e) => e.key)).map((r) => [r.path, r.mtime, r.size]);
  // A FULL snapshot when the notebook can be followed: every name its cells
  // define, and the ledger of those cells (what each defined and read). After
  // an edit — even in a later session — the kernel puts it all back and only
  // the changed cells run (resolveNotebook → kernel.py _nb_restore).
  const names = new Set(plan.names || []);
  let ledger;
  const fresh = new Set(); // what the cells that ran since the last snapshot define or modify
  if (notebookDefs(plan.entries.map((e) => e.cell))) {
    const { ran } = ns.state();
    ledger = [];
    for (const n of plan.extras || []) names.add(n); // all of them, whatever their size
    for (const e of plan.entries) {
      const r = ran.get(e.key);
      if (!r || r.stale || r.hash !== e.cell.codeHash) continue;
      const defs = [...new Set([...analyzePython(e.cell.code).defs, ...(r.D || [])])];
      for (const d of defs) names.add(d);
      if (!savedRuns.has(r)) for (const d of defs) fresh.add(d);
      ledger.push({ key: e.key, hash: r.hash, defs, reads: r.reads || [] });
    }
  }
  if (!names.size) return null;
  try {
    const res = await notebookLink('save', {
      notebook: nbPath, names: [...names], extra: ledger ? [] : (plan.extras || []), codeHash: plan.codeHash, reads, cwd,
      // What each of its cells gave its names when it ran (captureScope):
      // the file's own values, not what a later file left in their place.
      scopes: plan.entries.map((e) => e.key).filter(scopeCurrent),
      cells: plan.entries.map((e) => e.cell.code),
      ledger,
      // Only that is pickled again: the rest is in the snapshot of `since`.
      fresh: [...fresh],
      since: (heldOf(nbPath) || {}).when,
    });
    if (res && res.saved) hold(nbPath, res.when, plan.codeHash, plan.entries.map((e) => e.key));
    if (res && res.error) noteLinkProblem(`${nbName(nbPath)}: no se pudieron guardar sus valores (${res.error})`);
    return res;
  } catch (e) {
    noteLinkProblem(`${nbName(nbPath)}: no se pudieron guardar sus valores (${errText(e)})`);
    return null;
  }
}
