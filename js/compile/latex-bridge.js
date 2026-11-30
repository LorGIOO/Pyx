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

/* ---------------- verbatim awareness (minted, verbatim, \verb…) -----------
   Inside a verbatim environment the document is SHOWING code, not using it:
   `%#python` markers must not become cells and `\py{…}` must not be evaluated
   — everything stays plain text, exactly as TeXstudio treats verbatim. */
const VERBATIM_ENVS = new Set([
  'verbatim', 'Verbatim', 'BVerbatim', 'LVerbatim', 'lstlisting', 'minted',
  'alltt', 'comment', 'filecontents',
]);
const reBeginVerb = /\\begin\s*\{([A-Za-z]+)\*?\}/;
const reEndVerb = /\\end\s*\{([A-Za-z]+)\*?\}/;

/** Line-by-line tracker: call with each line IN ORDER; returns true while the
 * line belongs to a verbatim environment (\begin and \end lines included).
 * Once inside, only the matching \end{env} closes it (verbatim semantics). */
export function createVerbatimTracker() {
  let env = null;
  return (line) => {
    if (env) {
      const m = line.match(reEndVerb);
      if (m && m[1] === env) env = null;
      return true;
    }
    const b = line.match(reBeginVerb);
    if (b && VERBATIM_ENVS.has(b[1])) { env = b[1]; return true; }
    return false;
  };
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
      ranges.push([pos, end]);
    } else if (line.indexOf('\\verb') >= 0) { // cheap reject for the common line
      const re = /\\verb\*?([^A-Za-z\s])/g;
      let m;
      while ((m = re.exec(line))) {
        const close = line.indexOf(m[1], re.lastIndex);
        const stop = close === -1 ? line.length : close + 1;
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
function inRanges(ranges, i) {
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
    const g1 = readGroup(text, at + needle.length - 1); // -1 → points at the first '{'
    if (!g1) break;
    if (text[g1.end] !== '{') { i = at + needle.length; continue; }
    const g2 = readGroup(text, g1.end);
    if (!g2) break;
    const g3 = text[g2.end] === '{' ? readGroup(text, g2.end) : null;
    if (text[g2.end] === '{' && !g3) break; // opened but never closed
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
function escapePyStar(text) {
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
    if (!g) break;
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

/* ---------------- build hardening: nothing internal reaches the page ------
   The PDF is the deliverable. It must show RESULTS — never how they were
   obtained, and never a trace of something having gone wrong. Two things can
   spill onto a page, and both are silent:

   1. A verbatim environment THE DOCUMENT NEVER DEFINED. Pyx treats
      `lstlisting`, `minted`, … as literal code (correctly — the author is
      showing code, not running it), but if the preamble forgot
      \usepackage{listings} the engine has no such environment: it recovers by
      typesetting the block as ordinary text. `[style=pyxtex]` prints as-is,
      `\py{round(A,4)}` prints "round(A, 4)", and `\pyif{c}{a}{b}` dumps all
      three branches into the page — exactly the internals the user must never
      see.

   2. A \py{} / \pyif{} Pyx could not resolve — a failed expression, or a
      malformed call (a missing brace) the parser could not read. Undefined in
      TeX, the braces get typeset as text.

   `safetyPreamble` closes both. It defines every verbatim environment the
   project actually opens and every lstlisting style it names, and it defines
   \py / \py* / \pyif as macros that swallow their arguments and print
   nothing. Whatever went wrong is reported IN THE APP; the page stays clean.

   Everything is guarded (\@ifundefined / \providecommand), so a document that
   already loads its packages is left exactly as it was. */

// How to make a verbatim environment exist when the document never loaded the
// package providing it. `minted` is deliberately NOT auto-loaded: it needs
// shell-escape plus an external highlighter, and a missing highlighter fails
// harder than plain type. A verbatim box is all Pyx needs it to be.
const VERBATIM_PROVIDER = {
  lstlisting: '\\usepackage{listings}',
  minted: '\\usepackage{fancyvrb}'
    + '\\newenvironment{minted}[2][]{\\VerbatimEnvironment\\begin{Verbatim}}{\\end{Verbatim}}',
  Verbatim: '\\usepackage{fancyvrb}',
  BVerbatim: '\\usepackage{fancyvrb}',
  LVerbatim: '\\usepackage{fancyvrb}',
  alltt: '\\usepackage{alltt}',
  comment: '\\usepackage{comment}',
  // `verbatim` and `filecontents` are part of LaTeX2e itself.
};

// Stand-in for an lstlisting style the project names but never defines.
const STYLE_FALLBACK = 'basicstyle=\\ttfamily\\small,breaklines=true,'
  + 'columns=fullflexible,showstringspaces=false,keepspaces=true';

const reBeginOpt = /\\begin\s*\{([A-Za-z]+)\*?\}[ \t]*(?:\[([^\]]*)\])?/g;
const reStyleOpt = /(?:^|,)\s*style\s*=\s*([A-Za-z@][A-Za-z@0-9]*)/;

/** Record the verbatim environments (and lstlisting styles) one line opens.
 *  Called from the compiler's single per-file walk — the guards must cost no
 *  extra pass over a project that can be tens of megabytes. */
/** A LaTeX line without its comment. The comment starts at the first `%` that
 *  is not escaped — `\%` is a percent sign, `\\%` is a line break followed by
 *  a comment. `% \input{capitulo}` is a chapter the author switched OFF: the
 *  compiler must not gather it, run its cells or report it missing. */
export function stripTexComment(line) {
  const at = texCommentStart(line);
  return at < 0 ? line : line.slice(0, at);
}

/**
 * Where a LaTeX comment starts on this line, or -1.
 *
 * A `%` starts one unless it is escaped (`\%`) or it is inside the argument of
 * `\py{…}` / the condition of `\pyif{…}`: that is PYTHON, where `%` is an
 * operator or a format (`\py{n % 97}`, `float_format="%.6f"`). Every layer —
 * the compiler, the editor's coloring, the linter — must agree on this, or a
 * `\py{}` with a `%` is evaluated by one and cut in half by another.
 */
export function texCommentStart(line) {
  if (line.indexOf('%') < 0) return -1;
  for (let i = 0; i < line.length; i++) {
    const c = line.charCodeAt(i);
    if (c === 92) { // backslash
      // \py{…} / \pyif{…}: jump over the Python argument.
      if (line.startsWith('py', i + 1)) {
        let k = i + 3;
        if (line.startsWith('if', k)) k += 2;
        if (line[k] === '{') {
          const close = groupEndOnLine(line, k);
          if (close > 0) { i = close; continue; }
        }
      }
      i++; // \% \\ \{ …: the next character is escaped
      continue;
    }
    if (c === 37) return i; // %
  }
  return -1;
}

function groupEndOnLine(line, open) {
  let depth = 0;
  for (let j = open; j < line.length; j++) {
    const ch = line[j];
    if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return j;
  }
  return -1;
}

/** Is offset `at` of `text` inside a LaTeX comment (after an unescaped `%`
 *  on its line, outside any \py{…})? */
export function inTexComment(text, at) {
  const ls = text.lastIndexOf('\n', at - 1) + 1;
  const cs = texCommentStart(text.slice(ls, at));
  return cs >= 0;
}

/** inTexComment for many offsets of ONE text, in increasing order: each line
 *  is scanned once. Re-reading the line up to every offset was quadratic on a
 *  long line — a whole paragraph written on one line, with a \py{} or a
 *  \celda{} every few words, took seconds. */
export function commentTester(text) {
  let ls = -1, le = -1, cs = -1;
  return (at) => {
    if (at < ls || at > le) {
      ls = text.lastIndexOf('\n', at - 1) + 1;
      le = text.indexOf('\n', at);
      if (le < 0) le = text.length;
      cs = texCommentStart(text.slice(ls, le));
    }
    return cs >= 0 && ls + cs < at;
  };
}

export function scanVerbatimUse(line, out) {
  if (line.indexOf('\\begin') < 0) return;
  reBeginOpt.lastIndex = 0;
  let m;
  while ((m = reBeginOpt.exec(line))) {
    if (!VERBATIM_ENVS.has(m[1])) continue;
    out.envs.add(m[1]);
    // \begin{lstlisting}[style=NAME] — an undefined style errors out too.
    const s = m[2] && reStyleOpt.exec(m[2]);
    if (s) out.styles.add(s[1]);
  }
}

/**
 * The guard block for the ROOT build's preamble, or null when nothing needs
 * guarding.
 *
 * `envs` / `styles` are aggregated over the WHOLE project: a child's
 * \begin{lstlisting} needs `listings` loaded in the ROOT preamble.
 */
/* Anything the document links to that is not there — an image, a PDF, a
 * chapter, a code listing — must not stop the document. It is drawn as a
 * frame with its path, "No encontrado: …", so what is missing is obvious on
 * the page, and the log gets a WARNING (`File `x' not found`, with its line,
 * listed in «Problemas») instead of an error.
 *
 * What each one did before:
 *  - \includegraphics: under xelatex ONE missing image cost the whole PDF —
 *    TeX recovers, but xdvipdfmx, fed through a pipe, dies with "Image
 *    inclusion failed", and the viewer kept the previous PDF however many times
 *    you compiled. Without an extension it was an error and an empty space.
 *  - \input{…} and \lstinputlisting: the engine asks the terminal for another
 *    name, and with no terminal (nonstopmode) the WHOLE compile aborts.
 *  - \includepdf: an error, and the pages silently absent.
 *  - \include{…} and \verbatiminput: silently nothing at all.
 *
 * The hooks wrap the existing definitions and only act when the file is
 * missing, so a present file goes through exactly the code it always did —
 * including any package that patched it. They are installed right before
 * \begin{document}: only the BODY is covered (a missing file in the preamble
 * is still an error; there is nowhere to show it). Every hook is guarded, so a
 * document that does not load the package is untouched. */
const BT = '`'; // TeX's opening quote, which a template literal cannot hold
const MISSING_FILE_GUARDS = [
  String.raw`\providecommand\Pyx@missing[1]{\@latex@warning{File ${BT}#1' not found}\leavevmode\fbox{\normalfont\ttfamily\small No encontrado: \detokenize{#1}}}`,
  String.raw`\providecommand\Pyx@badpdf[1]{\@latex@warning{Pyx: PDF ilegible o incompleto: #1}\leavevmode\fbox{\normalfont\ttfamily\small PDF ilegible o incompleto: \detokenize{#1}}}`,
  // Is this PDF one the engine can actually read? A file that EXISTS is not
  // enough. A plan being written by AutoCAD, a truncated download, an empty
  // file, one locked by the program that writes it: xelatex's pdfpages then
  // counts 0 pages and `pages=-` loops forever (a compile that never ends,
  // reproduced), and pdflatex stops with a fatal error. Checked here, in TeX,
  // so it covers every file of the project — plain .tex chapters included:
  //   - a real size and the `%PDF-` header;
  //   - XeTeX: the engine's own page count (> 0);
  //   - pdfTeX/LuaTeX: the `%%EOF` trailer in the last kilobyte.
  // Names not ending in .pdf (a PNG through \includepdf) are left alone.
  [
    String.raw`\ExplSyntaxOn`,
    String.raw`\cs_if_exist:NF \Pyx@ifpdfok { \cs_new_protected:Npn \Pyx@ifpdfok #1#2#3 { \group_begin: \str_set:Ne \l_tmpa_str {#1} \bool_set_true:N \l_tmpa_bool`,
    String.raw`\str_if_eq:eeT { \str_lowercase:f { \str_range:Nnn \l_tmpa_str {-4} {-1} } } { .pdf } { \tl_set:Ne \l_tmpa_tl { \file_size:n { \l_tmpa_str } } \bool_set_false:N \l_tmpa_bool`,
    String.raw`\tl_if_blank:VF \l_tmpa_tl { \int_compare:nNnT { \l_tmpa_tl } > { 64 } { \str_if_eq:eeT { \file_hex_dump:nnn { \l_tmpa_str } {1} {5} } { 255044462D } {`,
    String.raw`\sys_if_engine_xetex:TF { \int_compare:nNnT { \XeTeXpdfpagecount " \l_tmpa_str " \scan_stop: } > { 0 } { \bool_set_true:N \l_tmpa_bool } }`,
    String.raw`{ \exp_args:Ne \str_if_in:nnT { \file_hex_dump:nnn { \l_tmpa_str } { \int_max:nn {1} { \l_tmpa_tl - 1023 } } { \l_tmpa_tl } } { 2525454F46 } { \bool_set_true:N \l_tmpa_bool } } } } } }`,
    String.raw`\bool_if:NTF \l_tmpa_bool { \group_end: #2 } { \group_end: #3 } } }`,
    String.raw`\ExplSyntaxOff`,
  ].join('\n'),
  // \input{…}
  String.raw`\@ifundefined{Pyx@iinput}{\let\Pyx@iinput\@iinput\def\@iinput#1{\IfFileExists{#1}{\Pyx@iinput{#1}}{\Pyx@missing{#1}}}}{}`,
  // \include{…} (its argument is space-delimited: `\@include name `)
  String.raw`\@ifundefined{Pyx@include}{\let\Pyx@include\@include\def\@include#1 {\IfFileExists{#1.tex}{\Pyx@include#1 }{\clearpage\Pyx@missing{#1.tex}\clearpage}}}{}`,
  // \includegraphics. graphicx commits to a file in \Gin@setfile, searching
  // the \graphicspath folders, so the \IfFileExists there looks exactly where
  // \includegraphics looked. The frame is graphicx's own draft box, at the
  // size the image was asked to have (4:3 for the proportions). A name with
  // no extension fails earlier, with an error: that one is caught too.
  String.raw`\@ifundefined{Gin@setfile}{}{\@ifundefined{Pyx@Gin@setfile}{\let\Pyx@Gin@setfile\Gin@setfile\def\Pyx@Gin@missing#1#2#3{\Gin@drafttrue\Gin@bboxtrue\def\Gin@llx{0}\def\Gin@lly{0}\def\Gin@urx{400}\def\Gin@ury{300}\Pyx@Gin@setfile{#1}{#2}{No encontrado: #3}}\def\Pyx@Gin@bad#1#2#3{\@latex@warning{Pyx: PDF ilegible o incompleto: #3}\Gin@drafttrue\Gin@bboxtrue\def\Gin@llx{0}\def\Gin@lly{0}\def\Gin@urx{400}\def\Gin@ury{300}\Pyx@Gin@setfile{#1}{#2}{PDF ilegible o incompleto: #3}}\def\Gin@setfile#1#2#3{\IfFileExists{#3}{\Pyx@ifpdfok{#3}{\Pyx@Gin@setfile{#1}{#2}{#3}}{\Pyx@Gin@bad{#1}{#2}{#3}}}{\Pyx@Gin@missing{#1}{#2}{#3}}}\let\Pyx@Ginclude@graphics\Ginclude@graphics\def\Ginclude@graphics#1{\begingroup\def\Pyx@nf{File ${BT}#1' not found}\let\Pyx@err\@latex@error\def\@latex@error##1##2{\def\Pyx@m{##1}\ifx\Pyx@m\Pyx@nf\@latex@warning{File ${BT}#1' not found}\Pyx@Gin@missing{eps}{}{#1}\else\Pyx@err{##1}{##2}\fi}\Pyx@Ginclude@graphics{#1}\endgroup}}{}}`,
  // \includepdf (pdfpages): ONE page with the path where its pages would be.
  // Decided up front with pdfpages' own lookup (\AM@findfile@i: the name, the
  // name + .pdf, the \graphicspath folders), because once \includepdf starts
  // on a file that is not there it keeps expanding page ranges against a page
  // count that never got set, one error after another. \NewCommandCopy, not
  // \let: \includepdf takes an optional argument.
  // …and with the file found, the same PDF check as \includegraphics: an
  // unreadable one gets the page with the reason instead of the endless loop.
  String.raw`\@ifundefined{includepdf}{}{\@ifundefined{NewCommandCopy}{}{\@ifundefined{Pyx@includepdf}{\NewCommandCopy\Pyx@includepdf\includepdf\renewcommand\includepdf[2][]{\begingroup\AM@findfile@i{#2}{pdf}\ifx\AM@currentdocname\relax\gdef\Pyx@pdfstate{m}\else\Pyx@ifpdfok{\AM@currentdocname}{\gdef\Pyx@pdfstate{o}}{\gdef\Pyx@pdfstate{b}}\fi\endgroup\if o\Pyx@pdfstate\expandafter\@firstoftwo\else\expandafter\@secondoftwo\fi{\Pyx@includepdf[#1]{#2}}{\clearpage\null\vfill\begin{center}\if m\Pyx@pdfstate\Pyx@missing{#2}\else\Pyx@badpdf{#2}\fi\end{center}\vfill\clearpage}}}{}}}`,
  // \lstinputlisting (listings). Its missing-file branch then runs
  // \lst@doendpe outside the group that defined it — never noticed, because
  // that branch used to end the compile first.
  String.raw`\@ifundefined{lst@MissingFileError}{}{\def\lst@MissingFileError#1#2{\Pyx@missing{#1.#2}\@ifundefined{lst@doendpe}{\global\let\lst@doendpe\@empty}{}}}`,
  // \verbatiminput (verbatim): its caller opened a group the hook must close.
  String.raw`\@ifundefined{verbatim@input}{}{\@ifundefined{Pyx@verbatim@input}{\let\Pyx@verbatim@input\verbatim@input\def\verbatim@input#1#2{\IfFileExists{#2}{\Pyx@verbatim@input{#1}{#2}}{\endgroup\Pyx@missing{#2}}}}{}}`,
];

export function safetyPreamble({ envs, styles, usesPy, usesGraphics, usesRender, usesSheets = false, floatBarrier = false, todoWide = false, todoMargin = false, extra = '' }) {
  const guards = [];
  const seen = new Set();
  // A \py{} can expand to an \includegraphics — `figtex()` in the kernel
  // returns a whole figure float — so the package may be needed by text that
  // does not exist until substitution time. The guard is a no-op when the
  // preamble already loads it.
  if (usesGraphics || usesPy) {
    guards.push('\\@ifundefined{includegraphics}{\\usepackage{graphicx}}{}');
  }
  // A %%render cell types its result as handcalcs writes it: an `aligned`
  // environment, which is amsmath's. In a document that never loaded amsmath
  // the engine met an undefined environment and the errors cascaded down the
  // page — from a cell the user only asked to be typeset.
  if (usesRender) {
    guards.push('\\@ifundefined{aligned}{\\usepackage{amsmath}}{}');
  }
  for (const env of envs) {
    const provider = VERBATIM_PROVIDER[env];
    if (!provider || seen.has(provider)) continue;
    seen.add(provider);
    guards.push(`\\@ifundefined{${env}}{${provider}}{}`);
  }
  if (envs.has('lstlisting')) {
    for (const s of styles) {
      guards.push(
        `\\@ifundefined{lst@style@${s}}{\\lstdefinestyle{${s}}{${STYLE_FALLBACK}}}{}`);
    }
  }
  if (usesPy) {
    // A \py{}/\pyif{} that survived resolution prints NOTHING instead of
    // spilling its arguments. \py* is handled too (\@ifstar).
    guards.push('\\providecommand\\Pyx@eat@i[1]{}');
    guards.push('\\providecommand\\py{\\@ifstar\\Pyx@eat@i\\Pyx@eat@i}');
    guards.push('\\providecommand\\pyif[3]{}');
    // \pynotebook{…} / \pyfile{…} link a Jupyter notebook or a Python script
    // (its values are already in Python): the command itself prints nothing.
    guards.push('\\providecommand\\pynotebook[1]{}');
    guards.push('\\providecommand\\pyfile[1]{}');
  }
  if (usesSheets) {
    // \hoja[sheet]{book} links a workbook (it prints nothing); a \celda that
    // could not be read prints nothing either (Pyx reports why).
    guards.push('\\providecommand\\hoja[2][]{}');
    guards.push('\\providecommand\\celda[2][]{}');
    guards.push('\\providecommand\\sheet[2][]{}');
    guards.push('\\providecommand\\cell[2][]{}');
    guards.push('\\providecommand\\celdaif[4][]{}');
    guards.push('\\providecommand\\cellif[4][]{}');
    // An error (#REF!…) or an empty cell, in orange where there is colour
    // (xcolor or color loaded by the document) — plain otherwise. In an \mbox,
    // so it is text inside $…$ as well.
    guards.push('\\providecommand\\PyxMark[1]{\\mbox{\\ifdefined\\textcolor\\textcolor[rgb]{0.93,0.42,0.0}{#1}\\else #1\\fi}}');
  }
  if (floatBarrier) {
    // Figures and tables stay in the section they were written in. LaTeX
    // defers a float that does not fit — and one stuck in the queue holds
    // back every float after it — so a figure can come out AFTER the heading
    // of the next section (measured: with plain LaTeX the figure of one
    // section landed a page behind the next section's title). placeins'
    // \FloatBarrier before every sectioning command places what is pending
    // first. Skipped silently where the package is missing, and never loaded
    // twice; its own [section] option covers \section, the hook below adds
    // \subsection and \subsubsection (the recipe of placeins' manual).
    // Not in beamer (frames place nothing by themselves) nor in a class
    // without \section (letter): placeins' [section] option would redefine
    // a command that is not there.
    guards.push('\\@ifclassloaded{beamer}{}{\\@ifundefined{section}{}{'
      + '\\IfFileExists{placeins.sty}{\\@ifpackageloaded{placeins}{}{\\usepackage[section]{placeins}}'
      + '\\AtBeginDocument{\\@ifundefined{@fb@secFB}{}{'
      + '\\@ifundefined{subsection}{}{\\let\\Pyx@subsection\\subsection\\renewcommand\\subsection{\\@fb@secFB\\Pyx@subsection}}'
      + '\\@ifundefined{subsubsection}{}{\\let\\Pyx@subsubsection\\subsubsection\\renewcommand\\subsubsection{\\@fb@secFB\\Pyx@subsubsection}}'
      + '}}}{}}}');
  }
  // Pages with margin notes (todonotes) listed in the .aux by an earlier run:
  // defined always, so an .aux written with the notes shown never stops a
  // run with them hidden.
  guards.push('\\providecommand\\Pyx@notepage[1]{}');
  // todonotes' own names in Spanish («Por hacer» instead of «Todo list»).
  guards.push('\\@ifpackageloaded{todonotes}{\\AtBeginDocument{\\edef\\Pyx@es{\\detokenize{spanish}}\\edef\\Pyx@l{\\expandafter\\detokenize\\expandafter{\\languagename}}\\ifx\\Pyx@l\\Pyx@es'
    + '\\ifdefined\\@todonotes@SetTodoListName\\@todonotes@SetTodoListName{Por hacer}\\@todonotes@SetMissingFigureText{Figura}'
    + '\\@todonotes@SetMissingFigureUp{Falta}\\@todonotes@SetMissingFigureDown{figura}\\fi\\fi}}{}');
  if (todoMargin) {
    // Notes kept inside the page (Configuración → Visor PDF → «Notas \todo»:
    // en el margen): nothing grows; a note that would run past the edge of
    // the paper is made as narrow as the margin allows (in a two-sided
    // document, the narrower of the outer margins, where notes go).
    guards.push('\\@ifpackageloaded{todonotes}{\\@ifpackagewith{todonotes}{disable}{}{'
      + '\\AddToHook{begindocument/end}{'
      + '\\dimen@=\\dimexpr\\paperwidth-1in-\\hoffset-\\oddsidemargin-\\textwidth\\relax'
      + '\\if@twoside\\dimen@ii=\\dimexpr1in+\\hoffset+\\evensidemargin\\relax\\ifdim\\dimen@ii<\\dimen@\\dimen@=\\dimen@ii\\fi\\fi'
      + '\\dimen@ii=\\dimexpr\\dimen@-2\\marginparsep\\relax\\ifdim\\dimen@ii<1cm\\dimen@ii=1cm\\fi'
      + '\\ifdim\\marginparwidth>\\dimen@ii\\global\\marginparwidth=\\dimen@ii\\fi}}}{}');
  }
  if (todoWide) {
    // todonotes' \todo{…} in the margin. The PAPER does not change — not its
    // size, nor the margins, the text, the header or the footer (geometry
    // computes the layout at \begin{document} from \paperwidth: widening the
    // paper had moved and recentred everything). Only the pages that carry a
    // margin note (not inline notes, not \missingfigure) are made wider in the
    // PDF, on the right, by just what the note needs; a dotted line marks
    // where the real page ends. The page of a note is known in the same run
    // (an e-TeX mark next to the note, read when the page is shipped) and,
    // for notes inside floats or boxes where a mark cannot travel, from the
    // .aux of the previous run. Nothing happens when the document hides its
    // notes ([disable]) or when they are hidden from Pyx's viewer.
    guards.push('\\@ifpackageloaded{todonotes}{\\@ifpackagewith{todonotes}{disable}{}{'
      + '\\newdimen\\Pyx@pagew\\newdimen\\Pyx@extra\\newcount\\Pyx@noten\\newmarks\\Pyx@notes'
      // the page's position in the PDF, not its printed number: a cover or a
      // front matter numbered apart has «page 1» too, and was widened with it
      + '\\ifdefined\\ReadonlyShipoutCounter\\def\\Pyx@abspage{\\the\\ReadonlyShipoutCounter}\\else\\def\\Pyx@abspage{\\the\\c@page}\\fi'
      + '\\@mparswitchfalse\\normalmarginpar'
      + '\\gdef\\Pyx@notepages{,}\\gdef\\Pyx@notepage#1{\\xdef\\Pyx@notepages{\\Pyx@notepages#1,}}'
      + '\\let\\Pyx@dmn\\@todonotes@drawMarginNoteWithLine'
      + '\\def\\@todonotes@drawMarginNoteWithLine{\\global\\advance\\Pyx@noten\\@ne'
      + '\\ifvmode\\marks\\Pyx@notes{\\the\\Pyx@noten}\\else\\vadjust{\\marks\\Pyx@notes{\\the\\Pyx@noten}}\\fi'
      + '\\protected@write\\@auxout{}{\\string\\Pyx@notepage{\\Pyx@abspage}}\\Pyx@dmn}'
      // the last note mark of this page differs from the last of the
      // previous page (\\topmarks is not reliable inside LaTeX's output)
      + '\\gdef\\Pyx@lastbot{}'
      + '\\def\\Pyx@ifnotepage{\\edef\\Pyx@b{\\botmarks\\Pyx@notes}\\ifx\\Pyx@b\\Pyx@lastbot\\expandafter\\Pyx@inaux'
      + '\\else\\global\\let\\Pyx@lastbot\\Pyx@b\\expandafter\\@firstoftwo\\fi}'
      + '\\def\\Pyx@inaux{\\edef\\Pyx@c{,\\Pyx@abspage,}\\@expandtwoargs\\in@{\\Pyx@c}{\\Pyx@notepages}'
      + '\\ifin@\\expandafter\\@firstoftwo\\else\\expandafter\\@secondoftwo\\fi}'
      + '\\def\\Pyx@setpw#1{\\ifdefined\\pdfpagewidth\\global\\pdfpagewidth=#1\\fi\\ifdefined\\pagewidth\\global\\pagewidth=#1\\fi}'
      + '\\AddToHook{begindocument/end}{\\global\\Pyx@pagew=\\paperwidth'
      // the right margin: of odd pages, or the narrower of odd and even ones
      + '\\dimen@=\\dimexpr\\paperwidth-1in-\\hoffset-\\oddsidemargin-\\textwidth\\relax'
      + '\\if@twoside\\dimen@ii=\\dimexpr\\paperwidth-1in-\\hoffset-\\evensidemargin-\\textwidth\\relax'
      + '\\ifdim\\dimen@ii<\\dimen@\\dimen@=\\dimen@ii\\fi\\fi'
      // the document's notes already fit in its margin: nothing to widen
      + '\\ifdim\\dimexpr\\marginparsep+\\marginparwidth+0.3cm\\relax>\\dimen@'
      // otherwise notes 4–5 cm wide (todonotes draws them as wide as
      // \\marginparwidth) and the page grows by what they need
      + '\\dimen@ii=\\marginparwidth\\ifdim\\dimen@ii<4cm\\dimen@ii=4cm\\fi\\ifdim\\dimen@ii>5cm\\dimen@ii=5cm\\fi'
      + '\\global\\marginparwidth=\\dimen@ii'
      + '\\global\\Pyx@extra=\\dimexpr\\marginparsep+\\dimen@ii+0.8cm-\\dimen@\\relax'
      + '\\ifdim\\Pyx@extra<\\z@\\global\\Pyx@extra=\\z@\\fi\\else\\global\\Pyx@extra=\\z@\\fi}'
      + '\\AddToHook{shipout/background}{\\ifdim\\Pyx@extra>\\z@\\Pyx@ifnotepage'
      + '{\\Pyx@setpw{\\dimexpr\\Pyx@pagew+\\Pyx@extra\\relax}\\put(\\Pyx@pagew,0){\\color{gray}'
      + '\\multiput(0,0)(0,-6pt){400}{\\rule[-3pt]{0.4pt}{3pt}}}}'
      + '{\\Pyx@setpw{\\Pyx@pagew}}\\fi}'
      + '}}{}');
  }
  // LAST: the hooks wrap whatever the guards above may have just loaded
  // (graphicx, listings).
  guards.push(...MISSING_FILE_GUARDS);

  return [
    '% ---- Pyx: garantías de compilación (generado automáticamente) ----',
    '\\makeatletter',
    ...guards,
    '\\makeatother',
    '% ---- fin de las garantías de Pyx ----',
    ...(extra ? [extra] : []),
  ].join('\n');
}

/**
 * Insert `block` immediately before \begin{document}.
 *
 * Returns `{ text, atIndex, count, buildLine }` — `atIndex` is the 0-based
 * build-line index where the block starts and `count` how many lines it adds,
 * so the caller can keep the build↔source map exact (SyncTeX and the log
 * parser both read it). Returns null when the file has no \begin{document}
 * (an \input'ed fragment: it has no preamble of its own).
 */
export function injectPreamble(text, block) {
  const m = /\\begin\s*\{document\}/.exec(text);
  if (!m) return null;
  const head = text.slice(0, m.index);
  const lineStart = head.lastIndexOf('\n') + 1;
  let buildLine = 1;
  for (let i = 0; i < lineStart; i++) if (text.charCodeAt(i) === 10) buildLine++;
  return {
    text: text.slice(0, lineStart) + block + '\n' + text.slice(lineStart),
    atIndex: buildLine - 1,
    count: block.split('\n').length,
    buildLine,
  };
}

/**
 * Pyx tokens still present in the FINAL build text, outside verbatim: a \py{}
 * whose braces don't balance, or a \pyif{}{}{} the parser could not read (a
 * missing brace is the usual cause). Returns [{ line, token }] with 1-based
 * BUILD lines, for the caller to translate and report in the app.
 */
export function findPyxLeaks(text) {
  const out = [];
  if (text.indexOf('\\py') < 0) return out;
  const skip = protectedRanges(text);
  const inComment = commentTester(text);
  const re = /\\py(if|\*)?\s*\{/g;
  let m, line = 1, scanned = 0;
  while ((m = re.exec(text))) {
    while (scanned < m.index) { if (text.charCodeAt(scanned) === 10) line++; scanned++; }
    // Commented-out text (`% \py{x}`) never reaches the page: not a leak.
    if (inRanges(skip, m.index) || inComment(m.index)) continue;
    // \py*{…} was rewritten to \texttt{\detokenize{\py{…}}}: literal by
    // construction, not a leak.
    if (text.slice(m.index - 12, m.index) === '\\detokenize{') continue;
    // Does its group close? An unbalanced one is the dangerous kind: the
    // preamble's guard eats an argument that never ends and takes the whole
    // document down ("File ended while scanning use of…", no PDF).
    let depth = 1;
    let j = m.index + m[0].length;
    for (; j < text.length && depth > 0; j++) {
      if (text[j] === '{') depth++;
      else if (text[j] === '}') depth--;
    }
    out.push({
      line,
      token: m[1] === 'if' ? '\\pyif' : '\\py',
      at: m.index,
      len: m[0].length - 1,
      balanced: depth === 0,
    });
  }
  return out;
}

/**
 * Defuse those leaks: drop the `\py` / `\pyif` command itself and leave the
 * braces as an ordinary group.
 *
 * The preamble's guard defines `\py` as "eat one argument", which is right for
 * a token whose braces balance — and fatal for one whose braces don't: TeX
 * scans to the end of the document looking for the closing brace and stops
 * with "File ended while scanning use of…". Removing the command keeps the
 * document compiling and the user's own text on the page, where the report in
 * «Problemas» (same line) tells them to check the braces.
 *
 * `leaks` comes from findPyxLeaks over this exact text.
 */
export function defusePyxLeaks(text, leaks) {
  if (!leaks || !leaks.length) return text;
  let out = '';
  let from = 0;
  for (const lk of leaks) {
    if (lk.at == null) continue;
    out += text.slice(from, lk.at) + text.slice(lk.at + lk.len, lk.at + lk.len + 1); // keep the `{`
    from = lk.at + lk.len + 1;
  }
  return out + text.slice(from);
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
