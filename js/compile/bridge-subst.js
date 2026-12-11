// Substitution that knows which source line each output line came from.
import { createVerbatimTracker, findPyExprs, findPyIfExprs, pyifKey, resolvePyIf, escapePyStar } from './latex-bridge.js';

/* ---- substitution that knows which source line each output line is ------
 *
 * A \py{} whose value has several lines — a table from tabletex(), a whole
 * figure from figtex(), any multi-line string — and a \pyif{} written over
 * several lines both change HOW MANY LINES the build copy has. The build↔source
 * map used to stop at the cells (neutralizeCells): everything below such a
 * \py{} was off by the lines it added, so a Ctrl+click in the PDF opened the
 * source a few lines away from the word clicked — further off with every table
 * above it — and the errors of the log pointed at the wrong lines too. */
const newlines = (str) => {
  let n = 0;
  for (let k = str.indexOf('\n'); k !== -1; k = str.indexOf('\n', k + 1)) n++;
  return n;
};

/** Replace `pieces` ([{ start, end, value, skip }], in order) in `text`.
 *  `origin[i]` is the source line of `text`'s line i (null: line i + 1).
 *  Returns { text, lines, shifted }: `lines[i]` is the source line of output
 *  line i; `shifted` says whether any piece changed the number of lines.
 *  A piece's own lines map into the lines it replaced (`skip` = how many
 *  lines into the piece its kept text begins), never past its last one, so
 *  the map stays monotonic. */
function spliceMapped(text, origin, pieces) {
  const at = (i) => (origin ? origin[Math.min(i, origin.length - 1)] : i + 1);
  const lines = [at(0)];
  let out = '';
  let cursor = 0;
  let line = 0; // 0-based line of `text` being read
  let shifted = false;
  const plain = (seg) => {
    out += seg;
    for (let k = seg.indexOf('\n'); k !== -1; k = seg.indexOf('\n', k + 1)) lines.push(at(++line));
  };
  for (const p of pieces) {
    plain(text.slice(cursor, p.start));
    const nIn = newlines(text.slice(p.start, p.end));
    const nOut = newlines(p.value);
    out += p.value;
    for (let j = 1; j <= nOut; j++) lines.push(at(line + Math.min((p.skip || 0) + j, nIn)));
    line += nIn;
    // The line left open carries what follows the piece on its last line.
    if (nOut > 0) lines[lines.length - 1] = at(line);
    if (nIn !== nOut) shifted = true;
    cursor = p.end;
  }
  plain(text.slice(cursor));
  return { text: out, lines, shifted };
}

/**
 * `resolvePyText(resolvePyIf(text))` — the same text, exactly — plus the line
 * map of the result: `lines[i]` = source line (1-based) of build line i, or
 * null when the build is still line-for-line the source. `origin` is the map
 * the text already carries (neutralizeCells' srcLines), or null.
 */
export function resolvePyMapped(text, valueMap, origin = null) {
  let cur = text;
  let map = origin;
  const ifs = findPyIfExprs(cur);
  if (ifs.length) {
    const r = spliceMapped(cur, map, ifs.map((e) => {
      const v = valueMap[pyifKey(e.cond)];
      const yes = !!(v && v.ok && v.value === 'True');
      const from = yes ? e.thenAt : e.elseAt;
      return {
        start: e.start,
        end: e.end,
        value: resolvePyIf(yes ? e.thenText : e.elseText, valueMap, 1),
        skip: from != null ? newlines(cur.slice(e.start, from)) : 0,
      };
    }));
    cur = r.text;
    if (r.shifted || map) map = r.lines;
  }
  const exprs = findPyExprs(cur);
  if (exprs.length) {
    const r = spliceMapped(cur, map, exprs.map((e) => {
      const v = valueMap[e.expr];
      return { start: e.start, end: e.end, value: v && v.ok ? v.value : '' };
    }));
    cur = r.text;
    if (r.shifted || map) map = r.lines;
  }
  return { text: escapePyStar(cur), lines: map };
}

/**
 * Prepare the %#python … %#end blocks for the LaTeX engine.
 *
 * The build copy is CLEAN, PORTABLE LaTeX — it must compile in TeXstudio (or
 * any editor) with no Python at all:
 *
 * - A normal cell disappears entirely from the build: no markers, no
 *   commented-out code. Its values reach the document only through \py{...},
 *   which the compiler substitutes with the computed results.
 * - A handcalcs cell (one using %%render / %%tex) is REPLACED in place by the
 *   LaTeX that handcalcs produced — readable, multi-line (blank lines dropped:
 *   a paragraph break inside display math is a TeX error). `renders` maps a
 *   cell's STABLE key (its `id=`, or its ordinal) to that LaTeX.
 *
 * Deleting lines shifts every line number below a cell, so this returns
 * `{ text, srcLines }`: srcLines[i] is the 1-based SOURCE line that produced
 * build line i+1 (for a handcalcs render, every render line maps to the cell's
 * %#python header). SyncTeX (both directions) and the log parser translate
 * through this map — without it, jumps and error lines land off by the size of
 * every cell above them. `srcLines` is null when nothing changed (identity).
 */
export function neutralizeCells(text, renders = {}) {
  // Early out: a file with no cell markers comes back byte-for-byte identical.
  if (text.indexOf('%#python') < 0) return { text, srcLines: null };
  const hasRenders = renders && Object.keys(renders).length > 0;
  const lines = text.split(/\r?\n/);
  const out = [];
  const srcLines = [];
  const inVerb = createVerbatimTracker();
  let cellIndex = -1;
  let i = 0;
  while (i < lines.length) {
    // Inside minted/verbatim the markers are DISPLAYED code, not a cell:
    // pass the line through untouched (the engine typesets it as-is).
    if (inVerb(lines[i])) {
      out.push(lines[i]);
      srcLines.push(i + 1);
      i++;
      continue;
    }
    if (lines[i].trim().startsWith('%#python')) {
      const open = i;
      cellIndex++;
      // Renders are filed under the cell's STABLE key — its `id=`, or its
      // ordinal for a legacy cell. Keying by the cell's CODE (as this used to)
      // meant two cells with the same body shared one rendered block.
      const idm = /\bid\s*=\s*([A-Za-z0-9_-]{1,32})/.exec(lines[i]);
      const key = idm ? idm[1] : '#' + cellIndex;
      const code = [];
      let j = i + 1;
      while (j < lines.length && !lines[j].trim().startsWith('%#end')) { code.push(lines[j]); j++; }
      const latex = hasRenders ? renders[key] : undefined;
      if (latex != null) {
        // Handcalcs cell: its typeset LaTeX takes the cell's place. Every
        // emitted line maps back to the cell's header line.
        for (const ln of latex.split(/\r?\n/)) {
          if (!ln.trim()) continue; // no paragraph breaks inside display math
          out.push(ln);
          srcLines.push(open + 1);
        }
      }
      // Normal cell: nothing is emitted — the build has no trace of it.
      i = j < lines.length ? j + 1 : j;
    } else {
      out.push(lines[i]);
      srcLines.push(i + 1);
      i++;
    }
  }
  return { text: out.join('\n'), srcLines };
}
