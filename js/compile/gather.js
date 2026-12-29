// Gathering a multi-file project: the \\input tree in document order, its Python cells
// and linked notebooks, and the prewarm of the engine.
import { state, activeDoc } from '../core/state.js';
import { getDocContent } from '../editor/setup.js';
import { pathExists, fileStamps } from '../core/platform.js';
import { normalizePath, samePath } from '../core/paths.js';
import { markerId } from '../editor/cell-parse.js';
import { prewarmModules } from '../editor/cell-runner.js';
import { resolveLinkPath, loadNotebook, LINK_CMD_SRC, hasLinkCmd } from '../editor/notebooks.js';
import { importsOf } from './py-imports.js';
import { hashString, settled } from '../core/hash.js';
import { findPyExprs, dirOf, joinPath, findPyIfExprs, collectPyIfConds, createVerbatimTracker, scanVerbatimUse, stripTexComment } from './latex-bridge.js';
import { saveWithEncoding, markSavedIfUnchanged } from '../solid/stores/docStore.js';
import { isPltx, readSourceFile, resolveRootPath } from './roots.js';

// A cell may inject LaTeX into the document ONLY when it declares one of the
// handcalcs cell magics on its own line (HANDCALCS_MAGIC, cell-runner.js).
// Anything else stays in the editor: the PDF only changes when the user says so.


/* ---- multi-file gather / run / build (document order, depth ≤ 3) ---- */
export const INPUT_SRC = '\\\\(input|include)\\s*\\{([^}]+)\\}';

const NOTEBOOK_RE = new RegExp(LINK_CMD_SRC, 'g'); // \pynotebook{…} / \pyfile{…}

const isPyxPath = (p) => !/\.tex$/i.test(p); // per-FILE rule: .tex = pure LaTeX…

// …UNLESS it actually contains Python cells: a .tex with %#python cells is
// processed (cells run, \py{} resolved) just like a .pltx, so cells can be
// dropped into an existing LaTeX file.

/* ---- disk cache for \input'ed children -------------------------------------
   The tree is walked on EVERY compile, including the live ones a typing pause
   triggers. Re-reading every chapter of a hundred-file project from disk each
   time meant hundreds of IPC round-trips per keystroke pause. We keep the text
   we already read and re-read a file only when its {mtime, size} stamp moved.
   Files that are open in the editor never come from here — their live buffer is
   the truth. */
const diskCache = new Map(); // path -> { mtime, size, settled, content }

export async function readChildrenCached(paths) {
  const out = new Map();
  out.failed = new Map(); // path -> why it could not be read
  if (!paths.length) return out;
  let stamps = [];
  const asked = Date.now();
  try {
    stamps = await fileStamps(paths);
  } catch (_) {
    stamps = paths.map(() => ({ mtime: -1, size: -1 })); // fall back to reading
  }
  await Promise.all(paths.map(async (p, i) => {
    const st = stamps[i] || { mtime: -1, size: -1 };
    const hit = diskCache.get(p);
    if (hit && hit.settled && st.mtime >= 0 && hit.mtime === st.mtime && hit.size === st.size) {
      out.set(p, hit.content);
      return;
    }
    try {
      const content = await readSourceFile(p);
      diskCache.set(p, { mtime: st.mtime, size: st.size, settled: settled(st, asked), content });
      out.set(p, content);
    } catch (e) {
      // Unreadable (a damaged .pltx…): the caller shows it in the PDF and
      // lists the reason, instead of dropping the chapter without a word.
      out.failed.set(p, String((e && e.message) || e));
    }
  }));
  return out;
}

/* Where an \input's text resolves to on disk.
 *
 * "cap/uno" and the folder it sits in do not change between compiles, but
 * answering it costs a pathExists round-trip per candidate extension. A
 * hundred-chapter project paid all of them, in series, on EVERY compile —
 * including the ones a typing pause fires. Hits are kept for the session;
 * misses are not, so a chapter written after the last compile is still found. */
const childPathCache = new Map();

export async function resolveChildPath(rootDir, raw) {
  // Forward slashes work on every OS (Windows included) — converting them to
  // backslashes broke \input resolution on Linux.
  const rel = raw.trim();
  const key = `${rootDir}\n${rel}`; // no path contains a newline
  const hit = childPathCache.get(key);
  if (hit) return hit;
  // Normalized: `\\input{./cap.pltx}` must name the same file the editor has
  // open, or the compile reads the saved copy instead of the screen.
  const base = normalizePath(/^([a-zA-Z]:[\\/]|\/)/.test(rel) ? rel : joinPath(rootDir, rel));
  const cands = /\.[a-z0-9]+$/i.test(base) ? [base] : [base + '.tex', base + '.pltx'];
  // Both candidates at once, but `.tex` still wins: Promise.all preserves order.
  const found = (await Promise.all(
    cands.map(async (c) => (await pathExists(c) ? c : null)))).find(Boolean) || null;
  if (found) childPathCache.set(key, found);
  return found;
}

/**
 * Analyze a file ONCE per compile.
 *
 * Every scan here is a full pass over the file's text, and the old code
 * re-derived them over and over: `pyxLike` (parseCellsText), `anyCells`
 * (again), the cell signature (again), `pyValExprs` (findPyExprs), `condExprs`
 * (collectPyIfConds), then `calcNeeds` redid parseCellsText + findPyExprs +
 * findPyIfExprs, and finally `runTree` re-split the file line by line to
 * execute the cells. Seven-plus passes per file, on a compile that fires every
 * time typing pauses.
 *
 * Now each file is walked once, here, and everything downstream reads these
 * fields.
 *
 * `events` is the file's cells and \input calls in DOCUMENT ORDER — the order
 * the runner must follow, since a child's cells run at its \input position.
 */
export function analyzeFile(path, content) {
  const events = [];
  const cells = [];
  // Verbatim environments and lstlisting styles this file OPENS: the root
  // preamble must guarantee they exist, or the engine typesets the block as
  // prose and the code inside it lands on the page (see safetyPreamble).
  const verbUse = { envs: new Set(), styles: new Set() };
  // Markers inside verbatim environments (minted…) are DISPLAYED code, not
  // cells — the same rule parseCells and neutralizeCells apply.
  const inVerb = createVerbatimTracker();
  const inputRe = new RegExp(INPUT_SRC, 'g');
  let inCell = false, code = [], headerLn = 0, lineNo = 0;
  let cellIdx = -1, cellId = null, cellAt = 0;
  let notebooks = 0;
  // Offset of the current line in `content`: every event records where it
  // stands, so a \py{} can be placed between them (scopeExpressions).
  let pos = 0;
  let next = 0;

  for (const line of content.split(/\r?\n/)) {
    lineNo++;
    pos = next;
    next = pos + line.length + (content.charCodeAt(pos + line.length) === 13 ? 2 : 1);
    const verb = inCell ? false : inVerb(line);
    if (!inCell) {
      if (!verb && line.indexOf('%#') >= 0 && line.trim().startsWith('%#python')) {
        inCell = true; code = []; headerLn = lineNo; cellAt = pos;
        // Same SHAPE as the cells the editor's parser produces ({id, index}),
        // so `cellKey` resolves identically on both paths — the compiler files
        // a result under exactly the key the editor reads it back from.
        // neutralizeCells numbers id-less cells the same way, so the handcalcs
        // blocks land back in the right places.
        cellIdx++;
        cellId = markerId(line);
        continue;
      }
      if (line.indexOf('\\') >= 0) {
        const code = stripTexComment(line); // `% \input{…}` is switched off
        scanVerbatimUse(code, verbUse);
        // …and so is one SHOWN inside a verbatim block (documentation often
        // prints an example \input): it is text, not a chapter to compile.
        if (!verb) {
          inputRe.lastIndex = 0;
          let m;
          while ((m = inputRe.exec(code))) events.push({ kind: 'input', raw: m[2], at: pos + m.index });
          // \pynotebook{cuaderno.ipynb}: the notebook's code cells run HERE.
          if (hasLinkCmd(code)) {
            NOTEBOOK_RE.lastIndex = 0;
            while ((m = NOTEBOOK_RE.exec(code))) {
              const cmd = /^\\pyfile/.test(m[0]) ? 'pyfile' : 'pynotebook';
              const raw = m[1].trim();
              // `ref` tells \pyfile{datos} (datos.py) from \pynotebook{datos}.
              events.push({ kind: 'notebook', raw, cmd, ref: `${cmd}{${raw}}`, at: pos + m.index });
              notebooks++;
            }
          }
        }
      }
      continue;
    }
    if (line.indexOf('%#') >= 0 && line.trim().startsWith('%#end')) {
      inCell = false;
      const body = code.join('\n');
      const cell = {
        code: body, headerLn, id: cellId, index: cellIdx, codeHash: hashString(body),
      };
      cells.push(cell);
      events.push({ kind: 'cell', cell, at: cellAt });
      continue;
    }
    code.push(line);
  }

  // A cell whose %#end is missing swallows the rest of the file: it never
  // runs, and the build drops everything below it. Silent truncation is the
  // worst outcome of all — surface it as a problem the user can act on.
  const unterminated = inCell ? headerLn : 0;

  // .tex is pure LaTeX unless it actually carries Python cells (its own, or
  // a linked notebook's).
  const isPyx = isPyxPath(path) || cells.length > 0 || notebooks > 0;
  const pyExprs = isPyx ? findPyExprs(content) : [];
  const conds = isPyx ? collectPyIfConds(content) : [];
  const pyIfs = isPyx ? findPyIfExprs(content) : [];
  const hasPyIf = pyIfs.length > 0;
  return {
    events,
    cells,
    isPyx,
    pyExprs,
    pyIfs,
    conds,
    verbEnvs: verbUse.envs,
    verbStyles: verbUse.styles,
    unterminated,
    // \py / \pyif ANYWHERE, verbatim included: a shown \py{…} still needs the
    // macro to exist, in case the environment showing it fails to load.
    usesPy: content.indexOf('\\py') >= 0,
    usesGraphics: content.indexOf('\\includegraphics') >= 0,
    // \hoja / \celda: cells of an Excel workbook (compile/sheets.js).
    usesSheets: /\\(?:celda|hoja|cell|sheet)(?![A-Za-z@])/.test(content),
    // Does this file need a processed .build copy of its own?
    //
    // A .pltx ALWAYS does, cells or not. On disk it is a zip, and the engine
    // cannot read a zip: a plain-LaTeX chapter saved as .pltx used to get no
    // copy, so its parent's \input kept pointing at the container and the
    // chapter never compiled. A .pltx has to work anywhere a .tex does.
    // A \pynotebook needs the copy too: it is where the guard that makes the
    // command print nothing reaches the engine.
    needsBuild: isPltx(path) || notebooks > 0 || (isPyx && (cells.length > 0 || pyExprs.length > 0 || hasPyIf))
      || content.indexOf('\\celda') >= 0 || content.indexOf('\\hoja') >= 0,
  };
}

/* Warm the kernel up for the document on screen: import the libraries its
   cells use — across the whole \input tree, since a root often has no cells of
   its own and its chapters do — while the user is still reading, so the first
   compile does not spend most of its time importing scipy and matplotlib.
   Read-only (the tree is gathered with `save: false`: opening a tab must never
   write a file), and harmless if the tree cannot be read. */
export async function prewarmActive() {
  const doc = activeDoc();
  if (!doc || doc.kind || !doc.path) return;
  try {
    const content = getDocContent(doc.id);
    const rootPath = await resolveRootPath(doc, content).catch(() => doc.path);
    const open = state.documents.find((d) => !d.kind && samePath(d.path, rootPath));
    const rootContent = open
      ? getDocContent(open.id)
      : await readSourceFile(rootPath).catch(() => '');
    const files = await gatherTree(rootPath, rootContent, dirOf(rootPath), { save: false });
    const names = [];
    for (const f of files.values()) {
      for (const c of f.cells || []) names.push(...importsOf(c.code));
      for (const nb of (f.notebooks && f.notebooks.values()) || []) for (const c of nb.cells) names.push(...importsOf(c.code));
    }
    if (names.length) await prewarmModules(names, dirOf(rootPath));
  } catch (_) { /* warm-up is an optimisation: never an error */ }
}

// path -> { content, raws: Map(rawArg -> childPath), renders, ...analysis }.
// Saves any modified open child to disk on the way (compiling = saving what it
// uses) — unless `save` is false (the warm-up only looks).
export async function gatherTree(rootPath, rootContent, rootDir, { save = true } = {}) {
  const files = new Map();
  const walk = async (path, content, depth) => {
    const f = {
      content,
      raws: new Map(),
      renders: {}, // cell key -> handcalcs LaTeX
      ...analyzeFile(path, content), // ONE scan per file, per compile
    };
    files.set(path, f);
    // Linked Jupyter notebooks (\pynotebook): their code cells, re-read only
    // when the notebook changed on disk (notebooks.js).
    const nbRefs = new Map(); // ref -> its first event
    for (const e of f.events) if (e.kind === 'notebook' && !nbRefs.has(e.ref)) nbRefs.set(e.ref, e);
    if (nbRefs.size) {
      f.notebooks = new Map();
      // In document order (the Map keeps it), resolved in parallel.
      for (const ref of nbRefs.keys()) f.notebooks.set(ref, null);
      await Promise.all([...nbRefs.values()].map(async (ev) => {
        // The same resolver the editor uses (Mayús+Intro, Ctrl+clic,
        // autocompletado): root folder first, then this file's own.
        const p = await resolveLinkPath(rootDir, ev.raw, ev.cmd, dirOf(path));
        try {
          f.notebooks.set(ev.ref, { path: p, raw: ev.raw, cells: await loadNotebook(p) });
        } catch (e) {
          f.notebooks.set(ev.ref, { path: p, raw: ev.raw, cells: [], error: String((e && e.message) || e) });
        }
      }));
    }
    if (depth >= 3) return;

    // Resolve this file's \input targets first, then batch-read the ones that
    // aren't already open in the editor.
    // Resolve every \input of this file in ONE parallel batch. Doing it in the
    // matching loop meant a round-trip per chapter, in series, and that is the
    // cost that grows with the size of the project.
    // From the analysis, not a fresh regex over the text: that one also took
    // commented-out \input lines (running the cells of a chapter the author
    // had switched off) and \input text inside a Python cell's code.
    const raws = f.events.filter((e) => e.kind === 'input').map((e) => e.raw);
    if (!raws.length) return;
    const resolved = await Promise.all(raws.map((r) => resolveChildPath(rootDir, r)));

    const pending = [];
    const queued = new Set(); // a file \input twice must be read once
    raws.forEach((raw, i) => {
      const child = resolved[i];
      // Not found: left as written. The engine may still find a .tex on its
      // own search path, and when nothing is there the build's guards print
      // "No encontrado: <path>" in its place (latex-bridge.js).
      if (!child) return;
      f.raws.set(raw, child);
      if (files.has(child) || queued.has(child)) return;
      queued.add(child);
      pending.push(child);
    });
    if (!pending.length) return;

    const fromDisk = [];
    const live = new Map(); // path -> content taken from an open editor buffer
    for (const child of pending) {
      const open = state.documents.find((d) => !d.kind && samePath(d.path, child));
      if (!open) { fromDisk.push(child); continue; }
      const c = getDocContent(open.id);
      live.set(child, c);
      if (save && open.modified && !isPltx(child)) {
        // .pltx children are ZIP containers (packed on Save) — never overwrite
        // with raw text; the child's .build.tex is what actually compiles.
        await saveWithEncoding(child, c);
        // Not a bare `modified = false`: what was typed while the write was
        // in flight is not on disk (docStore.js).
        markSavedIfUnchanged(open, c);
        diskCache.delete(child); // we just changed it
      }
    }
    const disk = await readChildrenCached(fromDisk);

    for (const child of pending) {
      if (files.has(child)) continue; // a sibling branch got there first
      const c = live.has(child) ? live.get(child) : disk.get(child);
      if (c == null) {
        // Unreadable. It must leave the tree: every later step looks a
        // child up in `files`, and a missing entry crashed the compile with
        // "Cannot read properties of undefined". Its \input is replaced in
        // the build by a visible "No se pudo leer" (see the build loop).
        for (const [raw, p] of f.raws) {
          if (p === child) { f.raws.delete(raw); (f.unreadable ||= new Map()).set(raw, disk.failed.get(child) || ''); }
        }
        continue;
      }
      await walk(child, c, depth + 1);
    }
  };
  await walk(rootPath, rootContent, 0);
  return files;
}
