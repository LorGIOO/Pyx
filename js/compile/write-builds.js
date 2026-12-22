// The build copies: what the engine really compiles. One processed .build.tex
// per file that needs it, in the project's working directory, and the maps
// that lead a line of a copy back to its line in the source.
import { writeTextFile, fileStamps, buildDirFor, createDir } from '../core/platform.js';
import { relativeTo } from '../core/paths.js';
import { hashString } from '../core/hash.js';
import { t } from '../core/i18n.js';
import { resolveSheets, requestKey } from './sheets.js';
import { setBuildMaps, persistBuildMaps } from './build-maps.js';
import {
  resolvePyMapped, neutralizeCells, dirOf, joinPath, stemOf, baseName, BUILD_SUFFIX,
  injectPreamble, findPyxLeaks, defusePyxLeaks, buildToSrcLine,
} from './latex-bridge.js';
import { INPUT_SRC } from './gather.js';
import { lastBuildWritten } from './show-pdf.js';

/**
 * @param sheets  readProjectSheets()'s answer
 * @param shim    the guards injected in the root's preamble (safetyPreamble)
 * @param compat  one line of TeX put in front of the root document
 * @param mine    false once the watchdog has abandoned this compile
 * @returns null when abandoned, else { outDir, buildPath, wroteAny, problems }
 */
export async function writeBuilds({ files, rootPath, cwd, valueMap, sheets, shim, compat, fresh, mine }) {
  const { sheetVals, sheetLocale, rootSheetLink } = sheets;
  let problems = '';

  // 3) Write a processed .build copy of every file that needs one (cells,
  //    \py{}, or a rewritten \input below it), point parents at their
  //    children's builds, and compile the ROOT build as <stem>.pdf.
  //    `needsBuild` came from the single per-file analysis; this only
  //    propagates it up the tree.
  const needs = new Map();
  const calcNeeds = (path) => {
    if (needs.has(path)) return needs.get(path);
    needs.set(path, false); // cycle guard
    const f = files.get(path);
    // A file whose \input points at an unreadable chapter needs its own
    // copy, with that \input replaced — the original would feed the engine
    // the damaged file.
    let n = f.needsBuild || !!(f.unreadable && f.unreadable.size);
    for (const child of f.raws.values()) if (calcNeeds(child)) n = true;
    needs.set(path, n);
    return n;
  };
  calcNeeds(rootPath);

  /* Where each file's processed copy goes.
   *
   * Inside the project's WORKING DIRECTORY, which lives outside the user's
   * folder (see src-tauri/src/workspace.rs), mirroring the project's own
   * layout so `\input{cap/uno}` keeps working — the engine finds it through
   * TEXINPUTS. A file that sits outside the project (a chapter reached with
   * `../shared/…`) gets a flattened, fingerprinted name instead. */
  const outDir = await buildDirFor(rootPath);
  const buildRel = new Map();
  for (const path of files.keys()) {
    const rel = relativeTo(cwd, path);
    const name = rel !== null && rel !== ''
      ? rel.replace(/\.(tex|pltx)$/i, '') + BUILD_SUFFIX
      : `_ext/${hashString(path.toLowerCase())}-${stemOf(path)}${BUILD_SUFFIX}`;
    buildRel.set(path, name);
  }

  const lineMaps = {};
  /* Did anything the engine reads actually change?
   *
   * The build text is the ONLY thing that can move the PDF: it already
   * carries the resolved \py{} values and the handcalcs blocks, so if every
   * build file is byte-identical to the one compiled last time, a new run
   * would reproduce the same PDF. On a background compile that means the
   * whole 2-3 second engine pass — and the PDF reload after it — can be
   * skipped outright. Typing prose, editing a comment or running a cell that
   * prints to the editor now costs nothing at all. */
  let wroteAny = false;
  const buildFileOf = (p) => joinPath(outDir, buildRel.get(p));
  const building = [...files.keys()].filter((p) => p === rootPath || needs.get(p));
  const onDisk = new Map(); // ONE round-trip for the whole project
  try {
    const st = await fileStamps(building.map(buildFileOf));
    building.forEach((p, i) => onDisk.set(buildFileOf(p), st[i]));
  } catch (_) { /* no stamps: everything is rewritten, which is always correct */ }
  const written = [];
  for (const [path, f] of files) {
    if (path !== rootPath && !needs.get(path)) continue;
    let processed = f.content;
    const buildFile = joinPath(outDir, buildRel.get(path));
    const mapKey = baseName(buildFile).toLowerCase();
    if (f.isPyx) {
      // The build is CLEAN LaTeX (cells removed, \py{} substituted): it
      // compiles standalone in TeXstudio. Removing lines shifts everything
      // below a cell, so keep the build↔source map for SyncTeX and the log.
      const neut = neutralizeCells(f.tagged || f.content, f.renders);
      // …and so does a \py{} whose value has several lines (a table, a
      // whole figure) or a \pyif{} written over several: the map follows
      // them too, or every Ctrl+click below one lands lines away.
      const res = resolvePyMapped(neut.text, valueMap, neut.srcLines);
      processed = res.text;
      if (res.lines) lineMaps[mapKey] = res.lines;
    }
    // \celda{…} → its value, in any file (it needs no Python).
    if (f.usesSheets) {
      const base = dirOf(rootPath);
      const r = resolveSheets(processed, path === rootPath ? null : rootSheetLink, (q) => sheetVals.get(requestKey(q, base)), sheetLocale);
      processed = r.text;
      for (const pr of r.problems) {
        const buildLine = processed.slice(0, pr.at).split('\n').length;
        problems += `\n[${baseName(path)} · ${t('línea', 'line')} ${buildToSrcLine(lineMaps[mapKey], buildLine)}] ${pr.message}`;
      }
    }
    /* A \py{} the build still carries.
     *
     * In a file Pyx processes it means the value could not be substituted —
     * an incident to report, silenced on the page by the preamble's guard.
     * In a plain .tex (no cells: pure LaTeX by the per-file rule) it is
     * simply not Pyx's to resolve, and the guard prints nothing, as before.
     *
     * Either way, one whose braces do NOT close has to go: the guard would
     * eat an argument that never ends and take the whole document with it
     * ("Emergency stop", no PDF). That check used to live inside the
     * processed-file branch, so a plain .tex with a broken \py{} still lost
     * its whole compile. */
    const leaks = findPyxLeaks(processed);
    for (const lk of leaks) {
      if (!f.isPyx && lk.balanced) continue; // not this file's business
      const src = buildToSrcLine(lineMaps[mapKey], lk.line);
      problems += `\n[${baseName(path)} · ${t('línea', 'line')} ${src}] ${lk.token} `
        + (lk.balanced
          ? t('sin resolver: no se imprimirá nada en el PDF.', 'unresolved: nothing will be printed in the PDF.')
          : t('con las llaves sin cerrar: se ignora el comando y se compila el resto.', 'with unclosed braces: the command is ignored and the rest is compiled.'));
    }
    processed = defusePyxLeaks(processed, leaks.filter((lk) => !lk.balanced));
    processed = processed.replace(new RegExp(INPUT_SRC, 'g'), (all, cmd, raw) => {
      if (f.unreadable && f.unreadable.has(raw)) {
        return `\\fbox{\\normalfont\\ttfamily\\small No se pudo leer: \\detokenize{${raw}}}`;
      }
      const child = f.raws.get(raw);
      if (!child || !needs.get(child)) return all;
      // Point at the child's copy by its path INSIDE the working directory.
      // It is relative, so the engine resolves it through TEXINPUTS.
      return `\\${cmd}{${buildRel.get(child)}}`;
    });
    // pdfTeX-only primitives made harmless for another engine: one line of
    // TeX in front of the first line, so no line number moves.
    if (compat && path === rootPath) processed = compat + processed;
    if (shim && path === rootPath) {
      const inj = injectPreamble(processed, shim);
      if (inj) {
        processed = inj.text;
        // The guards add lines: keep the build↔source map exact, or SyncTeX
        // and every reported error line drift by the size of the block.
        const map = lineMaps[mapKey];
        const src = map ? buildToSrcLine(map, inj.buildLine) : inj.buildLine;
        if (map) {
          map.splice(inj.atIndex, 0, ...new Array(inj.count).fill(src));
        } else {
          // No map yet (the build was line-for-line the source): the
          // identity now has a step at the guards, so make it explicit.
          const lines = processed.split('\n').length;
          const built = new Array(lines);
          for (let i = 0; i < inj.atIndex; i++) built[i] = i + 1;
          for (let i = 0; i < inj.count; i++) built[inj.atIndex + i] = src;
          for (let i = inj.atIndex + inj.count; i < lines; i++) built[i] = i + 1 - inj.count;
          lineMaps[mapKey] = built;
        }
      }
    }
    // Don't rewrite a build file whose content didn't change. On a big project
    // most chapters are untouched between compiles, and skipping their writes
    // keeps the engine's own dependency checks (and the disk) quiet.
    const stampNow = processed.length + ':' + hashString(processed);
    const rec = lastBuildWritten.get(buildFile);
    const disk = onDisk.get(buildFile);
    if (!fresh && rec && rec.fp === stampNow && disk && disk.mtime >= 0
      && disk.mtime === rec.mtime && disk.size === rec.size) continue;
    // The working directory mirrors the project's folders; create the branch
    // the first time a chapter in a subfolder is written.
    const parent = dirOf(buildFile);
    if (parent && parent !== outDir) await createDir(parent).catch(() => {});
    await writeTextFile(buildFile, processed);
    lastBuildWritten.set(buildFile, { fp: stampNow });
    written.push(buildFile);
    wroteAny = true;
  }
  // Record what we wrote AS IT NOW IS ON DISK, again in one round-trip. A
  // record without a stamp never matches, so a failure here only costs a
  // rewrite next time.
  if (written.length) {
    try {
      const st = await fileStamps(written);
      written.forEach((b, i) => Object.assign(lastBuildWritten.get(b), st[i]));
    } catch (_) { /* unstamped → rewritten next compile */ }
  }
  const buildPath = joinPath(outDir, buildRel.get(rootPath));
  if (!mine()) return null;

  // Published for forward/inverse SyncTeX and the log parser — keyed by the
  // build file's lowercase basename. These are plain data (arrays of tens of
  // thousands of integers) that nothing renders, so they live outside the
  // reactive store: behind a Proxy, every lookup paid a trap.
  const buildMapData = {
    lineMaps,
    project: cwd,
    work: outDir,
    root: baseName(buildPath),
    buildToReal: Object.fromEntries([...files.keys()].map((p) => [
      (baseName(p).replace(/\.(tex|pltx)$/i, '') + BUILD_SUFFIX).toLowerCase(), p,
    ])),
    known: new Set([...files.keys()].flatMap((p) => [
      baseName(p).toLowerCase(),
      (baseName(p).replace(/\.(tex|pltx)$/i, '') + BUILD_SUFFIX).toLowerCase(),
    ])),
    // build path (relative to the working directory) -> real source path:
    // what SyncTeX reports is matched by its FULL relative path, so two
    // chapters with the same name in different folders cannot be confused.
    files: Object.fromEntries([...files.keys()]
      .filter((p) => p === rootPath || needs.get(p))
      .map((p) => [buildRel.get(p), p])),
  };
  setBuildMaps(buildMapData);
  // …and on disk, next to the PDF: Ctrl+click works right after opening a
  // document, before this session has compiled it.
  persistBuildMaps(buildMapData).catch(() => {});
  return { outDir, buildPath, wroteAny, problems };
}
