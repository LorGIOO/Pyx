// The Excel half of a compile: \hoja / \celda read from their workbooks.
import { state } from '../core/state.js';
import { getViewOfDoc } from '../editor/setup.js';
import { writeTextFile, readTextFile, pltxRead, pltxWrite, sheetValues, sheetTrack } from '../core/platform.js';
import { samePath } from '../core/paths.js';
import { t } from '../core/i18n.js';
import { setSheetWatch } from '../editor/link-watch.js';
import { sheetRequests, requestKey, documentLocale, setLocaleHint } from './sheets.js';
import { rewriteFile } from './sheet-anchors.js';
import { dirOf, joinPath, baseName } from './latex-bridge.js';
import { isPltx } from './roots.js';

/** The value of every \celda of the project, what `resolveSheets` needs to
 *  put them in the text, and what to tell the user. */
export async function readProjectSheets(files, rootPath) {
  let problems = '';
  /* \hoja / \celda: read every cell the project places, one call per
   * workbook and sheet, before the copies are written. A chapter with no
   * \hoja of its own before its cells uses the main document's first one. */
  const sheetVals = new Map();
  // decimal comma and names of errors: the main document's language
  const sheetLocale = documentLocale(files.get(rootPath)?.content || '');
  setLocaleHint(sheetLocale);
  const root = files.get(rootPath)?.usesSheets ? sheetRequests(files.get(rootPath).content) : null;
  const rootSheetLink = root && (root.reqs[0]?.link || root.last);
  if (![...files.values()].some((f) => f.usesSheets)) setSheetWatch([]);
  else {
    const base = dirOf(rootPath);
    const absOf = (p) => (/^([a-zA-Z]:[\\/]|[\\/])/.test(p) ? p : joinPath(base, p));
    const groups = new Map();
    const occurrences = []; // every \celda of the project: { path, r, key, g }
    for (const [path, f] of files) {
      if (!f.usesSheets) continue;
      for (const r of sheetRequests(f.content, path === rootPath ? null : rootSheetLink).reqs) {
        const key = requestKey(r, base);
        if (!r.link || !r.link.path) {
          sheetVals.set(key, { ok: false, error: t('falta un \\hoja{libro.xlsx} antes, que diga de qué libro', 'a \\hoja{workbook.xlsx} is missing before it, to say which workbook') });
          continue;
        }
        const g = `${absOf(r.link.path)}\u0000${r.link.sheet || ''}`;
        if (!groups.has(g)) groups.set(g, new Map());
        groups.get(g).set(key, r);
        occurrences.push({ path, r, key, g });
      }
    }
    // Anchors: rows or columns inserted / deleted in Excel since the last
    // compile. This compile reads each cell where it went, and the files
    // are rewritten to say so (sheet-anchors.js).
    const moved = new Map(); // key -> address now
    await Promise.all([...groups].map(async ([g, reqMap]) => {
      const [file, sheet] = g.split('\u0000');
      const list = [...reqMap.entries()];
      let tr = null;
      try { tr = await sheetTrack(base, file, sheet || null, list.map(([, r]) => r.ref), false); } catch (_) { return; }
      list.forEach(([key, r], i) => {
        const m = tr && tr[i];
        if (m && m.moved) moved.set(key, m.moved);
        else if (m && m.error) problems += `\n[${baseName(file)}] \\celda{${r.ref}}: ${m.error}`;
      });
    }));
    // from here on these workbooks are watched: saved from Excel, the
    // document follows its cells without waiting for another compile
    setSheetWatch([...groups.keys()].map((g) => g.split('\u0000')[0]));
    const anchorFailed = new Set(); // groups whose files could not be rewritten
    if (moved.size) {
      const byPath = new Map();
      for (const o of occurrences) {
        const to = moved.get(o.key);
        if (!to) continue;
        if (!byPath.has(o.path)) byPath.set(o.path, []);
        byPath.get(o.path).push({ start: o.r.cmd.start, to, g: o.g, from: o.r.ref });
      }
      for (const [path, edits] of byPath) {
        const od = state.documents.find((d) => !d.kind && samePath(d.path, path));
        const ok = await rewriteFile(path, edits, {
          content: files.get(path).content,
          view: od ? getViewOfDoc(od.id) : null,
          isPltx: isPltx(path), pltxRead, pltxWrite, readTextFile, writeTextFile,
        });
        if (!ok) { for (const e of edits) anchorFailed.add(e.g); continue; }
        const seen = new Set();
        for (const e of edits) {
          if (seen.has(e.from)) continue;
          seen.add(e.from);
          problems += `\n[${baseName(path)}] ${t(`\\celda{${e.from}} → \\celda{${e.to}}: la celda se movió en Excel (filas o columnas insertadas o eliminadas) y Pyx la ha seguido.`, `\\celda{${e.from}} → \\celda{${e.to}}: the cell moved in Excel (rows or columns inserted or deleted) and Pyx followed it.`)}`;
        }
      }
    }
    await Promise.all([...groups].map(async ([g, reqMap]) => {
      const [file, sheet] = g.split('\u0000');
      const list = [...reqMap.entries()];
      try {
        const res = await sheetValues(file, sheet || null, list.map(([key, r]) => moved.get(key) || r.ref));
        // a new look at the sheet, now that the documents say where its cells are
        if (!anchorFailed.has(g)) Promise.resolve().then(() => sheetTrack(base, file, sheet || null, list.map(([key, r]) => moved.get(key) || r.ref), true)).catch(() => {});
        list.forEach(([key, r], i) => {
          const v = res[i] || {};
          sheetVals.set(key, v.ok ? { ok: true, grid: v.grid, formats: v.formats, error: v.error || '' } : { ok: false, error: v.error });
        });
      } catch (err) {
        for (const [key] of list) sheetVals.set(key, { ok: false, error: String(err && err.message || err) });
      }
    }));
  }
  return { sheetVals, sheetLocale, rootSheetLink, problems };
}
