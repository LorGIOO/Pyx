// The LaTeX <-> Python bridge.
//
// In the document you reference Python values with \py{EXPR}, where EXPR is any
// Python expression evaluated in the kernel namespace built by the cells:
//
//     \py{areacirculo}            -> 78.5398
//     \py{areacirculo*2 - 3/2}    -> 155.58
//     \py{f"{areacirculo:.2f}"}   -> 78.54
//
// At compile time Calc finds every \py{...}, evaluates them in the kernel, and
// writes a build copy of the document with the results substituted in, which is
// what actually gets compiled.

// Path helpers live in core/paths.js; re-exported so compile-side callers can
// keep importing everything bridge-related from here.
export { dirOf, baseName, stemOf, joinPath } from '../core/paths.js';
import { hashString } from '../core/hash.js';
import { commentTester, stripTexComment, groupEndOnLine } from './build-hardening.js';
export { resolvePyMapped, neutralizeCells } from './bridge-subst.js';
export { stripTexComment, texCommentStart, inTexComment, commentTester, scanVerbatimUse, safetyPreamble, injectPreamble, findPyxLeaks, defusePyxLeaks } from './build-hardening.js';

/* ---------------- verbatim awareness (minted, verbatim, \verb…) -----------
   Inside a verbatim environment the document is SHOWING code, not using it:
   `%#python` markers must not become cells and `\py{…}` must not be evaluated
   — everything stays plain text, exactly as TeXstudio treats verbatim. */
export const VERBATIM_ENVS = new Set([
  'verbatim', 'Verbatim', 'BVerbatim', 'LVerbatim', 'lstlisting', 'minted',
  'alltt', 'comment', 'filecontents',
]);
const reBeginVerb = /\\begin\s*\{([A-Za-z]+)\*?\}/;
const reEndVerb = /\\end\s*\{([A-Za-z]+)\*?\}/g;
const reInlineVerb = /\\(?:verb\*?|lstinline(?:\[[^\]]*\])?|mintinline(?:\[[^\]]*\])?\{[^}]*\})([^A-Za-z\s*[{]).*?\1/g;

/** Where `\end{env}` closes on this line (after `from`), or -1. */
function closesAt(line, env, from = 0) {
  if (line.indexOf('\\end', from) < 0) return -1;
  reEndVerb.lastIndex = from;
  let m;
  while ((m = reEndVerb.exec(line))) if (m[1] === env) return reEndVerb.lastIndex;
  return -1;
}

/** Line-by-line tracker: call with each line IN ORDER; returns true while the
 * line belongs to a verbatim environment (\begin and \end lines included).
 * Once inside, only the matching \end{env} closes it (verbatim semantics).
 * `.span` is then the part of the line that is code: a \py{} before the
 * \begin or after the \end is text of the document. */
export function createVerbatimTracker() {
  let env = null;
  const track = (line) => {
    if (env) {
      const end = closesAt(line, env);
      track.span = [0, end < 0 ? line.length : end];
      if (end >= 0) env = null;
      return true;
    }
    if (line.indexOf('\\begin') < 0) return false;
    // Named in a comment («% use \begin{minted}») or in \verb|…|, it opens
    // nothing; opened and closed on one line, it ends there.
    const live = stripTexComment(line.replace(reInlineVerb, (s) => ' '.repeat(s.length)));
    const b = live.match(reBeginVerb);
    if (!b || !VERBATIM_ENVS.has(b[1])) return false;
    const end = closesAt(line, b[1], b.index);
    track.span = [b.index, end < 0 ? line.length : end];
    if (end < 0) env = b[1];
    return true;
  };
  return track;
}

/* ---------------- protected ranges (memoized, bisected) -------------------
   PERFORMANCE CONTRACT — read before changing anything here.

   `protectedRanges` is a full linear scan of the document, and almost every
   other function in this module needs it. It used to be recomputed from
   scratch on every single call — and `findPyExprs`, `findPyIfExprs`,
   `collectPyIfConds`, `resolvePyText` and `escapePyStar` each call it, with
   `resolvePyIf` calling it up to twenty more times in its fixpoint loop. A
   single compile therefore rescanned every file of the project dozens of
   times.

   Worse, membership was tested with `ranges.some(...)` — a LINEAR walk — once
   per `\py{}` occurrence, so a document with many verbatim blocks and many
   `\py{}` calls degraded to O(occurrences × ranges): quadratic.

   Two fixes: memoize the scan (a small LRU keyed by the text, which the caller
   is holding anyway), and bisect the ranges instead of scanning them. The
   ranges are produced in document order and are disjoint by construction, so a
   bisect is exact. */

const rangeCache = new Map(); // fingerprint -> ranges (insertion-ordered LRU)
const RANGE_CACHE_MAX = 24;   // a project's worth of open files, bounded

/** Character ranges of text that must NOT be interpreted: lines inside
 * verbatim environments plus inline \verb|…| / \verb*|…| spans.
 * Returned sorted by start and non-overlapping. */
export function protectedRanges(text) {
  // Keyed by a FINGERPRINT of the text, not the text itself: using whole
  // documents as Map keys retained a dozen complete copies of the project in
  // memory. The length is mixed in, so a hash collision would also have to
  // match the exact size to matter.
  const key = text.length + ':' + hashString(text);
  const hit = rangeCache.get(key);
  if (hit) return hit;

  const ranges = [];
  const inVerb = createVerbatimTracker();
  let pos = 0;
  // Python cells (`%#python … %#end`, the same rule as cell-parse.js): their
  // lines are CODE, not text of the document. A `\py{x}` in a comment or a
  // string of a cell (`s = r"\py{x}"`) was evaluated as if it were in the
  // text, and an empty one stopped the compile with a SyntaxError.
  let cellFrom = -1;
  for (const line of text.split('\n')) {
    const end = pos + line.length;
    if (cellFrom >= 0) {
      if (line.trim().startsWith('%#end')) { ranges.push([cellFrom, end]); cellFrom = -1; }
      pos = end + 1;
      continue;
    }
    const verb = inVerb(line);
    if (!verb && line.indexOf('%#') >= 0 && line.trim().startsWith('%#python')) {
      cellFrom = pos;
    } else if (verb) {
      ranges.push([pos + inVerb.span[0], pos + inVerb.span[1]]);
    } else if (/\\(?:verb|lstinline|mintinline)/.test(line)) { // cheap reject for the common line
      const re = /\\(?:verb\*?|lstinline(?:\[[^\]]*\])?|mintinline(?:\[[^\]]*\])?\{[^}]*\})([^A-Za-z\s*])/g;
      let m;
      while ((m = re.exec(line))) {
        let stop = m[1] === '{' ? groupEndOnLine(line, re.lastIndex - 1) : line.indexOf(m[1], re.lastIndex);
        stop = stop < 0 ? line.length : stop + 1;
        ranges.push([pos + m.index, pos + stop]);
        re.lastIndex = stop;
      }
    }
    pos = end + 1;
  }

  if (rangeCache.size >= RANGE_CACHE_MAX) {
    rangeCache.delete(rangeCache.keys().next().value); // evict oldest
  }
  rangeCache.set(key, ranges);
  return ranges;
}

/** Is offset `i` inside a protected range? Bisect — the ranges are sorted and
 *  disjoint, and this is called once per candidate occurrence. */
export function inRanges(ranges, i) {
  let lo = 0, hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = ranges[mid];
    if (i < r[0]) hi = mid - 1;
    else if (i >= r[1]) lo = mid + 1;
    else return true;
  }
  return false;
}

/**
 * Find every \py{...} occurrence, matching balanced braces so f-strings like
 * \py{f"{x:.2f}"} work. Returns [{start, end, expr}] with [start,end) covering
 * the whole \py{...} token. Occurrences inside verbatim contexts (minted,
 * verbatim, \verb…) are literal text and are NOT returned.
 */
export function findPyExprs(text) {
  const out = [];
  const needle = '\\py{';
  // Early out BEFORE the protected-ranges scan: most files in a big project are
  // plain LaTeX prose with no \py{} at all, and scanning them was the single
  // biggest cost of a multi-file compile.
  if (text.indexOf(needle) < 0) return out;
  const skip = protectedRanges(text);
  const inComment = commentTester(text);
  let i = 0;
  while (i < text.length) {
    const at = text.indexOf(needle, i);
    if (at === -1) break;
    // Shown code (verbatim) and commented-out text (`% \py{x}`) are not
    // evaluated: the engine would not print them either.
    if (inRanges(skip, at) || inComment(at)) { i = at + needle.length; continue; }
    let depth = 1;
    let j = at + needle.length;
    while (j < text.length && depth > 0) {
      const c = text[j];
      if (c === '{') depth++;
      else if (c === '}') depth--;
      if (depth === 0) break;
      j++;
    }
    // Unbalanced: this ONE is broken (a typo in the braces). Skip past it and
    // keep looking — stopping here left every later \py{} in the file
    // unresolved, and the engine then ran off the end of the document trying
    // to read an argument that never closed ("Emergency stop", no PDF at all).
    if (depth !== 0) { i = at + needle.length; continue; }
    out.push({ start: at, end: j + 1, expr: text.slice(at + needle.length, j) });
    i = j + 1;
  }
  return out;
}

/** Read a balanced {…} group whose opening brace is at `openIdx`. Returns
 * {inner, end} (end = index just past the matching `}`) or null if unbalanced. */
function readGroup(text, openIdx) {
  let depth = 1;
  let j = openIdx + 1;
  while (j < text.length && depth > 0) {
    const c = text[j];
    if (c === '{') depth++;
    else if (c === '}') depth--;
    if (depth === 0) break;
    j++;
  }
  if (depth !== 0) return null;
  return { inner: text.slice(openIdx + 1, j), end: j + 1 };
}

/**
 * Find every \pyif{cond}{then}{else} — document text that adapts to a calc
 * result. Returns [{start, end, cond, thenText, elseText}] with balanced braces
 * so the branches can hold \py{…}, \textcolor{…}{…}, whole paragraphs, etc.
 *
 * The `{else}` group is OPTIONAL: `\pyif{cond}{then}` shows `then` or nothing.
 * Besides being useful on its own, it is what keeps a mistyped three-branch
 * call off the page. Left unparsed, `\pyif{c}{a}\textcolor{green}{Ok}` (one
 * brace short) would reach the engine, which grabs `\textcolor` as the third
 * argument and prints the leftovers — "greenOk" — right into the PDF.
 */
export function findPyIfExprs(text) {
  const out = [];
  const needle = '\\pyif{';
  if (text.indexOf(needle) < 0) return out; // early out (see findPyExprs)
  const skip = protectedRanges(text);
  const inComment = commentTester(text);
  let i = 0;
  while (i < text.length) {
    const at = text.indexOf(needle, i);
    if (at === -1) break;
    if (inRanges(skip, at) || inComment(at)) { i = at + needle.length; continue; }
    // One with its braces wrong is skipped alone: the ones after it still count.
    const g1 = readGroup(text, at + needle.length - 1); // -1 → points at the first '{'
    const g2 = g1 && text[g1.end] === '{' ? readGroup(text, g1.end) : null;
    const g3 = g2 && text[g2.end] === '{' ? readGroup(text, g2.end) : null;
    if (!g2 || (text[g2.end] === '{' && !g3)) { i = at + needle.length; continue; }
    out.push({
      start: at,
      end: g3 ? g3.end : g2.end,
      cond: g1.inner,
      thenText: g2.inner,
      elseText: g3 ? g3.inner : '',
      // Where each branch's text begins (for the build↔source line map).
      thenAt: g1.end + 1,
      elseAt: g3 ? g2.end + 1 : null,
    });
    i = g3 ? g3.end : g2.end;
  }
  return out;
}

// The kernel evaluates a \pyif condition as bool(cond) → "True"/"False".
export function pyifKey(cond) { return 'bool(' + cond + ')'; }

/** Every \pyif condition in the text, INCLUDING those nested inside branches. */
export function collectPyIfConds(text) {
  const conds = [];
  for (const e of findPyIfExprs(text)) {
    conds.push(e.cond);
    conds.push(...collectPyIfConds(e.thenText));
    conds.push(...collectPyIfConds(e.elseText));
  }
  return conds;
}

/**
 * Replace each \pyif{cond}{then}{else} with the branch its condition selects.
 *
 * A selected branch can itself contain a \pyif, so we resolve THAT BRANCH
 * directly (it is a short string) instead of re-scanning the whole document.
 * The old code ran a fixpoint loop over the entire text — up to twenty full
 * rescans of every file, on every compile, to resolve nesting that is almost
 * never deeper than two.
 */
export function resolvePyIf(text, valueMap, depth = 0) {
  if (depth > 20) return text; // pathological nesting guard
  const ifs = findPyIfExprs(text);
  if (!ifs.length) return text;
  let out = '';
  let cursor = 0;
  for (const e of ifs) {
    out += text.slice(cursor, e.start);
    const v = valueMap[pyifKey(e.cond)];
    const branch = v && v.ok && v.value === 'True' ? e.thenText : e.elseText;
    out += resolvePyIf(branch, valueMap, depth + 1);
    cursor = e.end;
  }
  out += text.slice(cursor);
  return out;
}

/**
 * \py*{expr} — the ESCAPED form: shows the literal text "\py{expr}" in the
 * document instead of evaluating it (like \% shows a %). At build time it
 * becomes \texttt{\detokenize{\py{expr}}}, which typesets verbatim-safe.
 * Inside verbatim contexts it is left untouched (already literal there).
 */
export function escapePyStar(text) {
  const needle = '\\py*{';
  if (!text.includes(needle)) return text;
  const skip = protectedRanges(text);
  const inComment = commentTester(text);
  let out = '';
  let cursor = 0;
  let i = 0;
  while (i < text.length) {
    const at = text.indexOf(needle, i);
    if (at === -1) break;
    if (inRanges(skip, at) || inComment(at)) { i = at + needle.length; continue; }
    const g = readGroup(text, at + needle.length - 1);
    if (!g) { i = at + needle.length; continue; }
    out += text.slice(cursor, at) + '\\texttt{\\detokenize{\\py{' + g.inner + '}}}';
    cursor = g.end;
    i = g.end;
  }
  out += text.slice(cursor);
  return out;
}

/** Replace each \py{expr} with its evaluated value from `valueMap`, and each
 * escaped \py*{expr} with typeset-able literal text.
 *
 * An expression that FAILED contributes nothing — not a placeholder. The PDF
 * is the deliverable and it must never carry a trace of the incident; the
 * failure is reported in the app (compileActive lists every failed \py{} and
 * \pyif{} in the log panel), which is where the user can act on it. */
export function resolvePyText(text, valueMap) {
  const exprs = findPyExprs(text);
  let out = text;
  if (exprs.length) {
    out = '';
    let cursor = 0;
    for (const e of exprs) {
      out += text.slice(cursor, e.start);
      const v = valueMap[e.expr];
      out += v && v.ok ? v.value : '';
      cursor = e.end;
    }
    out += text.slice(cursor);
  }
  return escapePyStar(out);
}


/* ---------------- build ↔ source line translation ----------------
   `srcLines` from neutralizeCells is ascending, so both directions bisect. */

/** Source line for a 1-based build line (identity when there is no map). */
export function buildToSrcLine(map, buildLine) {
  if (!map || !map.length) return buildLine;
  return map[Math.max(0, Math.min(map.length - 1, buildLine - 1))];
}

/** First 1-based build line at or after a source line (nearest below when the
 *  source line sits inside a deleted cell at the end of the file). */
export function srcToBuildLine(map, srcLine) {
  if (!map || !map.length) return srcLine;
  let lo = 0, hi = map.length - 1, ans = map.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (map[mid] >= srcLine) { ans = mid; hi = mid - 1; }
    else lo = mid + 1;
  }
  return ans + 1;
}

export const BUILD_SUFFIX = '.build.tex';
