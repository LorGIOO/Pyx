// Which document is compiled: the root (master) of the one being edited.
import { state, activeDoc } from '../core/state.js';
import { getDocContent } from '../editor/setup.js';
import { readTextFile, readDir, pathExists, pltxRead, fileStamps, readSources } from '../core/platform.js';
import { samePath } from '../core/paths.js';
import { notebookRefs } from '../editor/notebooks.js';
import { dirOf, joinPath, stemOf } from './latex-bridge.js';

/* ---- master/root documents (TeXstudio-style) ----
   Compiling a CHILD file (a chapter \input'ed by a main) compiles its ROOT:
   `% !TEX root = ../main.tex` wins; otherwise the open documents and then the
   child's folder + parent folder are searched for a \documentclass file that
   \input/\includes it. Cached briefly so live compiles don't rescan disk. */
const rootCache = new Map(); // docId -> { path, at }

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const isPltx = (p) => /\.pltx$/i.test(p || ''); // ZIP container — never write raw

// Read a source file from DISK for compiling. A container .pltx must go
// through pltx_read (its zip bytes are not text); legacy/plain files read
// as text. Every disk read in this module uses this — never readTextFile.
export async function readSourceFile(path) {
  if (isPltx(path)) {
    // Only the document source (read_sources): the container's saved results
    // — megabytes of figures — and its build artifacts are not inflated just
    // to compile a chapter.
    const [src] = await readSources([path]).catch(() => [null]);
    if (src != null) return src;
    // A zip is read as a zip or not at all. A damaged one used to fall
    // through to a TEXT read, and the engine was handed binary garbage. Only
    // a legacy plain-text .pltx (is_zip false) is read as text; pltx_read
    // itself fails, with the reason, for a damaged zip or one without source.
    const r = await pltxRead(path);
    if (r && r.is_zip) return r.source;
  }
  return readTextFile(path);
}

// Folder scans for the root document, by document: what the folders held
// (`sig`: every candidate's path, mtime and size) and what was found.
const scanCache = new Map(); // doc path -> { sig, found }

export async function resolveRootPath(doc, content) {
  if (!doc.path || /\\documentclass/.test(content)) return doc.path;
  const hit = rootCache.get(doc.id);
  if (hit && Date.now() - hit.at < 20000) return hit.path;
  let root = doc.path;
  const dir = dirOf(doc.path);
  const magic = /^\s*%\s*!TEX\s+root\s*=\s*(.+?)\s*$/im.exec(content);
  if (magic) {
    // Keep forward slashes as-is: Windows accepts them in paths, and
    // converting to backslashes would break Linux/macOS.
    const rel = magic[1];
    const p = /^([a-zA-Z]:[\\/]|\/)/.test(rel) ? rel : joinPath(dir, rel);
    if (await pathExists(p)) root = p;
  } else {
    const needle = new RegExp(
      '\\\\(?:input|include)\\s*\\{[^}]*' + escRe(stemOf(doc.path)) + '[^}]*\\}');
    let found = null;
    for (const d of state.documents) {
      if (d.kind || !d.path || d.path === doc.path) continue;
      const c = getDocContent(d.id);
      if (/\\documentclass/.test(c) && needle.test(c)) { found = d.path; break; }
    }
    if (!found) {
      // The child's folder, then the one above. A document with no root at
      // all — a Python-only notebook, above all — used to READ every .tex
      // and .pltx there (whole containers, saved results included) on every
      // Mayús+Intro once the 20 s cache expired. Now the folders' listing and
      // stamps decide: unchanged folders cost two cheap calls and no reads,
      // and a change re-reads only the sources, in one round trip.
      const parent = dirOf(dir);
      const scans = parent && parent !== dir ? [dir, parent] : [dir];
      const lists = await Promise.all(scans.map((d) => readDir(d).catch(() => [])));
      const cands = [];
      for (const entries of lists) {
        for (const en of entries) {
          if (en.is_dir || !/\.(tex|pltx)$/i.test(en.name) || /\.build\.tex$/i.test(en.name)) continue;
          if (samePath(en.path, doc.path)) continue;
          cands.push(en.path);
        }
      }
      let stamps = [];
      try { stamps = await fileStamps(cands); } catch (_) { stamps = []; }
      const sig = stemOf(doc.path) + '\n' + cands.map((p, i) => {
        const s = stamps[i] || {};
        return `${p}|${s.mtime}|${s.size}`;
      }).join('\n');
      const hit = scanCache.get(doc.path);
      if (hit && hit.sig === sig && stamps.length === cands.length) {
        found = hit.found;
      } else {
        let texts = [];
        try { texts = await readSources(cands); } catch (_) { texts = []; }
        for (let i = 0; i < cands.length && !found; i++) {
          let c = texts[i];
          if (c == null) { try { c = await readSourceFile(cands[i]); } catch (_) { continue; } }
          if (/\\documentclass/.test(c) && needle.test(c)) found = cands[i];
        }
        scanCache.set(doc.path, { sig, found });
      }
    }
    if (found) root = found;
  }
  rootCache.set(doc.id, { path: root, at: Date.now() });
  return root;
}

/** Directory of the ACTIVE document's root (master) document.
 *
 * Every kernel execution runs with THIS as its cwd — also manual Shift+Enter
 * runs from an \input'ed chapter. It keeps the whole project on one working
 * directory, so `figure()` writes into the single project-level `xref` folder
 * instead of sprouting a copy next to every child file, and relative paths in
 * cells behave identically no matter which file the cell lives in. */
/** The \pynotebook / \pyfile commands of the ROOT document, when the file at
 *  `path` is one of its chapters ([] when it is its own root). Mayús+Intro in
 *  a chapter resolves them exactly as a compile does. */
const rootLinkCache = new Map(); // root path -> { mtime, size, refs }

export async function rootLinkRefs(path) {
  const doc = state.documents.find((d) => !d.kind && d.path && samePath(d.path, path));
  if (!doc) return [];
  const rootPath = await resolveRootPath(doc, getDocContent(doc.id));
  if (!rootPath || samePath(rootPath, doc.path)) return [];
  const open = state.documents.find((d) => !d.kind && samePath(d.path, rootPath));
  if (open) return notebookRefs(getDocContent(open.id));
  const [st] = await fileStamps([rootPath]);
  const hit = rootLinkCache.get(rootPath);
  if (hit && st && hit.mtime === st.mtime && hit.size === st.size) return hit.refs;
  const refs = notebookRefs(await readSourceFile(rootPath));
  if (st) rootLinkCache.set(rootPath, { mtime: st.mtime, size: st.size, refs });
  return refs;
}

/** The active document's main document (itself when it is the main one). */
export async function activeRootPath() {
  const doc = activeDoc();
  if (!doc || doc.kind || !doc.path) return undefined;
  try { return await resolveRootPath(doc, getDocContent(doc.id)); } catch (_) { return doc.path; }
}

export async function activeRootDir() {
  const doc = activeDoc();
  if (!doc || doc.kind || !doc.path) return undefined;
  try {
    const root = await resolveRootPath(doc, getDocContent(doc.id));
    return dirOf(root);
  } catch (_) {
    return dirOf(doc.path);
  }
}
