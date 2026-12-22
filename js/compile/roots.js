// Which document is compiled: the root (master) of the one being edited.
import { state, activeDoc } from '../core/state.js';
import { getDocContent } from '../editor/setup.js';
import { readTextFile, readDir, pathExists, pltxRead, fileStamps, readSources } from '../core/platform.js';
import { samePath, normalizePath, relativeTo } from '../core/paths.js';
import { projectFolder } from '../solid/stores/projectStore.js';
import { notebookRefs } from '../editor/notebooks.js';
import { dirOf, joinPath, stemOf, baseName } from './latex-bridge.js';
import { C } from './compile-state.js';

/* ---- master/root documents (TeXstudio-style) ----
   Compiling a file of a project (a chapter, its .sty, its .bib, a drawing in
   .tex) compiles the ROOT that uses it: `% !TEX root = ../main.tex` wins;
   otherwise the project on screen, the open documents and then the file's
   folder + parent folder are searched for the \documentclass file that pulls
   it in, directly or through other files. Cached briefly so live compiles
   don't rescan disk. */
const rootCache = new Map(); // docId -> { path, at, project }

const SOURCE_EXT = /\.(tex|pltx|sty|cls|bib|tikz)$/i;
const DOC_CLASS = /\\documentclass/;

/** Can this file be a document of its own (compiled by itself)? */
export const isDocumentPath = (p) => /\.(tex|pltx|ltx)$/i.test(p || '');
const isRootText = (path, text) => isDocumentPath(path) && DOC_CLASS.test(text);

// The commands that bring another file of the project in. \import and
// \subimport carry the folder first and the name second.
const USE_CMD = /\\(?:input|include|subfile|includestandalone|includegraphics|usepackage|RequirePackage|documentclass|LoadClass|bibliography|addbibresource|(?:sub)?import\s*\{[^}]*\})\*?\s*(?:\[[^\]]*\]\s*)*\{([^}]+)\}/g;

/** The names of the files `text` uses, as LaTeX writes them (lower case, no
 *  folder; the extension only when it is written). */
export function usedNames(text) {
  const names = new Set();
  for (const m of text.replace(/(^|[^\\])%.*/gm, '$1').matchAll(USE_CMD)) {
    for (const raw of m[1].split(',')) names.add(baseName(raw.trim().replace(/"/g, '')).toLowerCase());
  }
  return names;
}

function uses(names, path) {
  const stem = stemOf(path).toLowerCase();
  return names.has(stem) || names.has(baseName(path).toLowerCase())
    // A drawing that is its own document goes in as the PDF it makes.
    || (/\.tex$/i.test(path) && names.has(`${stem}.pdf`));
}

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

// What each file on disk uses, re-read only when its stamp moves. Only the
// names are kept, never the texts.
const usesCache = new Map(); // path -> { mtime, size, names, root }

/** What each of `paths` uses: from the editor when it is open there. */
async function readUses(paths) {
  const out = new Map(); // path -> { names, root }
  const entry = (p, text) => ({ names: usedNames(text), root: isRootText(p, text) });
  const disk = [];
  for (const p of paths) {
    const open = state.documents.find((d) => !d.kind && samePath(d.path, p));
    if (open) out.set(p, entry(p, getDocContent(open.id)));
    else { out.set(p, null); disk.push(p); } // keeps the order of `paths`
  }
  const stamps = await fileStamps(disk).catch(() => []);
  const stale = disk.filter((p, i) => {
    const hit = usesCache.get(p), st = stamps[i];
    if (hit && st && st.mtime >= 0 && hit.mtime === st.mtime && hit.size === st.size) { out.set(p, hit); return false; }
    return true;
  });
  // One round trip; readSourceFile only for what that could not read.
  const texts = stale.length ? await readSources(stale).catch(() => []) : [];
  await Promise.all(stale.map(async (p, i) => {
    const text = texts[i] ?? await readSourceFile(p).catch(() => null);
    if (text == null) { out.delete(p); return; }
    const e = { ...entry(p, text), ...(stamps[disk.indexOf(p)] || {}) };
    usesCache.set(p, e);
    out.set(p, e);
  }));
  return out;
}

/** The root among `paths` that uses `path`, through as many files as it takes. */
async function rootUsing(path, paths) {
  const files = await readUses(paths.filter((p) => !samePath(p, path)));
  const reached = [path];
  for (const target of reached) { // grows while it is walked
    for (const [p, f] of files) {
      if (reached.includes(p) || !uses(f.names, target)) continue;
      if (f.root) return p;
      reached.push(p);
    }
  }
  return null;
}

/** Is `path` inside the folder of `project` ({ root, files })? The folder open
 *  in the explorer when the project is in it, else the root's own. */
function inProjectFolder(project, path) {
  const open = projectFolder();
  const folder = open && relativeTo(open, project.root) != null ? open : dirOf(project.root);
  return relativeTo(folder, normalizePath(path)) != null;
}

export async function resolveRootPath(doc, content) {
  if (!doc.path || isRootText(doc.path, content)) return doc.path;
  const project = C.project;
  const hit = rootCache.get(doc.id);
  if (hit && hit.project === project?.root && Date.now() - hit.at < 20000) return hit.path;
  let root = doc.path;
  const dir = dirOf(doc.path);
  const magic = /^\s*%\s*!TEX\s+root\s*=\s*(.+?)\s*$/im.exec(content);
  if (magic) {
    // Keep forward slashes as-is: Windows accepts them in paths, and
    // converting to backslashes would break Linux.
    const rel = magic[1];
    const p = /^([a-zA-Z]:[\\/]|\/)/.test(rel) ? rel : joinPath(dir, rel);
    if (await pathExists(p)) root = p;
  } else {
    // The project on screen first: a style shared by two reports belongs to
    // the one being worked on.
    const near = [...(project ? project.files : []),
      ...state.documents.filter((d) => !d.kind && d.path).map((d) => d.path)];
    let found = await rootUsing(doc.path, [...new Set(near)]);
    if (!found) {
      const parent = dirOf(dir);
      const lists = await Promise.all([...new Set([dir, parent])].filter(Boolean).map((d) => readDir(d).catch(() => [])));
      const beside = lists.flat()
        .filter((en) => !en.is_dir && SOURCE_EXT.test(en.name) && !/\.bib$|\.build\.tex$/i.test(en.name))
        .map((en) => en.path);
      found = await rootUsing(doc.path, [...new Set([...near, ...beside])]);
    }
    // A .sty or .bib nothing names yet is still of the project it sits in.
    if (!found && project && !isDocumentPath(doc.path) && inProjectFolder(project, doc.path)) found = project.root;
    if (found) root = found;
  }
  rootCache.set(doc.id, { path: root, at: Date.now(), project: project?.root });
  return root;
}

/** The root whose PDF the viewer shows while `doc` is in front. The project on
 *  screen stays for every file of it — also a loose text of its folder, or a
 *  drawing with its own \documentclass — and changes only with the project. */
export async function viewerRootPath(doc, content, project = C.project) {
  const root = await resolveRootPath(doc, content);
  if (!project || !samePath(root, doc.path) || samePath(root, project.root)) return root;
  const part = isRootText(doc.path, content)
    ? await rootUsing(doc.path, project.files)
    : inProjectFolder(project, doc.path);
  return part ? project.root : root;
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
