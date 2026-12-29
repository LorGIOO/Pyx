// Table editing on the LaTeX source: rows, columns, alignment and the text of a
// cell. The ribbon acts on the table under the caret, the PDF viewer on the
// cell that was clicked (viewer-table.js); both go through the operations here.
//
// Every operation is a pure function (text, table, cell) → { changes, row, col }
// that touches only the characters it has to, or null when it does not apply.

const MATH_ENVS = ['array', 'matrix', 'pmatrix', 'bmatrix', 'vmatrix', 'Bmatrix', 'Vmatrix', 'smallmatrix', 'cases',
  'aligned', 'align', 'NiceArray'];
const TABLE_ENVS = new Set(['tabular', 'tabularx', 'tabulary', 'longtable', 'xltabular', 'supertabular',
  'tabu', 'longtabu', 'tblr', 'longtblr', 'talltblr', 'NiceTabular', 'NiceTabularX', ...MATH_ENVS]);
const NOT_TABLES = new Set(['document', 'table', 'figure', 'center', 'itemize', 'enumerate', 'description', 'equation', 'minipage']);
const VERBATIM = new Set(['verbatim', 'Verbatim', 'lstlisting', 'minted', 'comment']);
export const isMathTable = (table) => MATH_ENVS.includes(table.name);

/* ---------------- reading ---------------- */

/** End of the comment that starts at `i` (its line break not included). */
const commentEnd = (t, i) => { const n = t.indexOf('\n', i); return n < 0 ? t.length : n; };

/** End of the balanced {…} or […] that opens at `i`. */
function groupEnd(t, i) {
  const close = t[i] === '{' ? '}' : ']';
  let d = 0;
  for (let j = i; j < t.length; j++) {
    if (t[j] === '\\') j++;
    else if (t[j] === '{') d++;
    else if (t[j] === '}') d--;
    if (d <= 0 && t[j] === close && j > i) return j + 1;
  }
  return t.length;
}

/** Top-level pieces of `text`, split where `isSep(text, i)` returns the
 *  separator's length: never inside braces, a nested environment or a comment.
 *  Returns { parts, seps } with the separators as written (\\[2pt] survives). */
function splitTop(text, isSep) {
  const parts = [];
  const seps = [];
  let depth = 0, from = 0;
  for (let i = 0; i < text.length; i++) {
    const n = depth === 0 ? isSep(text, i) : 0;
    if (n) { parts.push(text.slice(from, i)); seps.push(text.slice(i, i + n)); i += n - 1; from = i + 1; continue; }
    const c = text[i];
    if (c === '\\') {
      if (text.startsWith('\\begin{', i)) depth++;
      else if (text.startsWith('\\end{', i)) depth = Math.max(0, depth - 1);
      else { i++; continue; } // an escaped character: \& \{ \\…
      i = text.indexOf('}', i);
      if (i < 0) break;
    } else if (c === '%') i = commentEnd(text, i);
    else if (c === '{') depth++;
    else if (c === '}') depth = Math.max(0, depth - 1);
  }
  parts.push(text.slice(from));
  return { parts, seps };
}
// rows end at \\ (with an optional [length]) or \tabularnewline
const rowSep = (t, i) => {
  if (t.startsWith('\\\\', i)) { const m = /^\\\\\*?(?:\s*\[[^\]]*\])?/.exec(t.slice(i, i + 80)); return m[0].length; }
  if (t.startsWith('\\tabularnewline', i) && !/[A-Za-z]/.test(t[i + 15] || '')) return 15;
  return 0;
};
const cellSep = (t, i) => (t[i] === '&' ? 1 : 0);
const splitCells = (row) => splitTop(row, cellSep).parts;

/** Does a brace group look like a column specification (|l|P{1}{3}|S[…]|)? */
function isSpec(str) {
  let t = String(str);
  if (/\*\s*\{\s*\d+\s*\}\s*\{/.test(t)) return true; // *{3}{c|}
  let prev;
  do { prev = t; t = t.replace(/\{[^{}]*\}/g, ''); } while (t !== prev); // drop {…} arguments
  t = t.replace(/\[[^\]]*\]/g, '').replace(/\\[A-Za-z@]+/g, '');
  return /^[\s|A-Za-z!@<>*:.0-9-]*$/.test(t) && /[A-Za-z]/.test(t) && !/^\s*[0-9.]/.test(t);
}

/** Every table of the text, in document order: a known environment, or any
 *  whose body has cells (& … \\) — \begin{tablagris}{…}. */
export function findTables(text) {
  const out = [];
  const stack = [];
  const re = /%|\\(begin|end)\{([A-Za-z@]+)\*?\}|\\[^A-Za-z]/g;
  let m;
  while ((m = re.exec(text))) {
    const verb = stack.length && VERBATIM.has(stack[stack.length - 1].name);
    if (m[0] === '%') { if (!verb) re.lastIndex = commentEnd(text, m.index); continue; }
    if (!m[1]) continue;
    const name = m[2];
    if (m[1] === 'begin') { if (!verb) stack.push({ name, from: m.index, args: m.index + m[0].length }); continue; }
    let k = stack.length - 1;
    while (k >= 0 && stack[k].name !== name) k--;
    if (k < 0) continue;
    const env = stack[k];
    stack.length = k;
    if (NOT_TABLES.has(name) || VERBATIM.has(name)) continue;
    // its arguments: [pos] and brace groups; the column spec is the last
    // group that looks like one (a width such as {\textwidth} is skipped)
    let i = env.args;
    let spec = null;
    for (let guard = 0; guard < 4; guard++) {
      while (/[ \t]/.test(text[i])) i++;
      if (text[i] !== '[' && text[i] !== '{') break;
      const end = groupEnd(text, i);
      const inner = text.slice(i + 1, end - 1);
      // tabularray: \begin{tblr}{colspec={lcr}, hlines}
      const key = /\bcolspec\s*=\s*\{/.exec(inner);
      if (key) { const at = i + 1 + key.index + key[0].length; spec = [at, groupEnd(text, at - 1) - 1]; }
      else if (text[i] === '{' && isSpec(inner)) spec = [i + 1, end - 1];
      i = end;
    }
    if (i > m.index) continue;
    if (!TABLE_ENVS.has(name) && !(spec && /&|\\\\/.test(text.slice(i, m.index)))) continue;
    out.push({
      envFrom: env.from, envTo: m.index, name,
      specFrom: spec ? spec[0] : -1, specTo: spec ? spec[1] : -1,
      bodyFrom: i, bodyTo: m.index,
    });
  }
  return out.sort((a, b) => a.envFrom - b.envFrom);
}

/** The innermost table around `pos`. */
const findTable = (text, pos) => findTables(text).filter((t) => t.envFrom <= pos && pos <= t.envTo).pop() || null;

// What may stand before the cells of a row without being part of them: rules,
// comments, the head and foot marks of a longtable. (\rowcolor belongs to the
// row, so it goes with it, but it is not text of its first cell.)
// The {…} after \hline is the first cell ({\bfseries Total}), not its argument.
const LEAD = new RegExp(String.raw`^(?:\s+|%[^\n]*|\\(?:hline|Hline|toprule|midrule|bottomrule|endfirsthead|endhead|endfoot|endlastfoot`
  + String.raw`|addlinespace|morecmidrules)(?![A-Za-z@])(?:\[[^\]]*\])?`
  + String.raw`|\\specialrule(?:\s*\{[^{}]*\}){3}`
  + String.raw`|\\(?:cline|cmidrule|hhline|noalign|arrayrulecolor)(?![A-Za-z@])(?:\s*\[[^\]]*\])?(?:\s*\([^)]*\))?\s*(?:\{[^{}]*\})?)`);
const ROW_PREFIX = /^(?:\s*\\(?:rowcolor|rowfont|SetRow)(?:\s*\[[^\]]*\])*(?:\s*\{[^{}]*\})?(?:\s*\[[^\]]*\])*)+\s*/;
function skipLead(seg) {
  let i = 0;
  for (let m; (m = LEAD.exec(seg.slice(i))); ) i += m[0].length;
  return i;
}
/** Length of `s` without the blanks and comments at its end. */
function contentLen(s) {
  let end = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '%') { i = commentEnd(s, i); continue; }
    if (s[i] === '\\') i++;
    if (!/\s/.test(s[i])) end = Math.min(i + 1, s.length);
  }
  return end;
}

/** `\multicolumn{n}{spec}{text}` and `\multirow{n}{width}{text}` filling
 *  text[from, to): { kind, args: [[from, to] of each argument's inside] }. */
function multiAt(text, from, to) {
  const m = /^\\multi(column|row)\*?(?![A-Za-z])/.exec(text.slice(from, from + 16));
  if (!m) return null;
  const args = [];
  let i = from + m[0].length;
  while (i < to && args.length < 3) {
    if (/\s/.test(text[i])) { i++; continue; }
    const end = '[{'.includes(text[i]) ? groupEnd(text, i) : i + 1; // \multirow2*{…}
    if (text[i] !== '[') args.push('{'.includes(text[i]) ? [i + 1, end - 1] : [i, end]);
    i = end;
  }
  return args.length === 3 ? { kind: m[1], args, n: parseInt(text.slice(...args[0]), 10) || 1, end: i } : null;
}

/** The rows of a table as typeset, with positions in `text`:
 *  { lead, from, to, sepTo, open, caption, cells: [{ from, to, a, b, col, span, multi, down }] }.
 *  [from, to) are the row's cells, `lead` what precedes them, `sepTo` where its
 *  \\ ends (`open`: it has none); [a, b) is a cell without its blanks. */
export function tableRows(text, table) {
  const { parts, seps } = splitTop(text.slice(table.bodyFrom, table.bodyTo), rowSep);
  const rows = [];
  let at = table.bodyFrom;
  parts.forEach((seg, k) => {
    const open = k === seps.length;
    const skip = skipLead(seg);
    const start = at;
    let from = at + skip;
    const to = open ? at + contentLen(seg) : at + seg.length;
    at += seg.length + (seps[k] || '').length;
    if (open && to <= from) return; // only rules after the last \\
    const caption = /^\\caption(?![A-Za-z])/.test(seg.slice(skip));
    const prefix = ROW_PREFIX.exec(text.slice(from, to));
    const first = from + (prefix ? prefix[0].length : 0);
    let c = first, col = 0;
    const cells = splitCells(text.slice(first, to)).map((raw) => {
      const cFrom = c, cTo = c + raw.length;
      c = cTo + 1;
      const lead = /^\s*/.exec(raw)[0].length;
      const len = contentLen(raw);
      const a = len ? cFrom + lead : cFrom, b = cFrom + len;
      const cell = { from: cFrom, to: cTo, a, b, col, span: 1, down: 1, multi: null };
      const outer = multiAt(text, a, b);
      const inner = outer && outer.kind === 'column' ? multiAt(text, outer.args[2][0], outer.args[2][1]) : null;
      for (const m of [outer, inner]) {
        if (m && m.kind === 'column') { cell.span = Math.max(1, m.n); cell.multi = m; }
        if (m && m.kind === 'row') { cell.down = Math.max(1, m.n); cell.down1 = m; }
      }
      col += cell.span;
      return cell;
    });
    rows.push({ lead: text.slice(start, from), from, first, to, sepTo: at, open, caption, cells });
  });
  return rows;
}

const cellAt = (row, col) => row.cells.find((c) => col >= c.col && col < c.col + c.span) || null;

/** Columns of a table: what its rows use, or its spec if that has more. */
export function tableColumns(text, table, rows = tableRows(text, table)) {
  const used = Math.max(1, ...rows.filter((r) => !r.caption).map((r) => r.cells.reduce((n, c) => n + c.span, 0)));
  return { used, all: Math.max(used, table.specFrom < 0 ? 0 : parseSpec(specOf(text, table)).length) };
}

/** The cell that shows at (row, col): an empty one under a \multirow is that
 *  \multirow, a column under a \multicolumn is its first one. */
export function cellOwner(rows, row, col) {
  const c = rows[row] && cellAt(rows[row], col);
  if (c && c.a === c.b) {
    for (let r = row - 1; r >= 0; r--) {
      const up = cellAt(rows[r], col);
      if (up && up.down > row - r) return { row: r, col: up.col };
    }
  }
  return { row, col: c ? c.col : col };
}

/** Where the TEXT of a cell is: inside its \multicolumn / \multirow. */
function innerRange(text, cell) {
  let { a, b } = cell;
  for (let m; (m = multiAt(text, a, b)) && m.end === b; ) [a, b] = m.args[2];
  return [a, b];
}
export function cellText(text, rows, { row, col }) {
  const c = rows[row] && cellAt(rows[row], col);
  return c ? text.slice(...innerRange(text, c)) : '';
}

/* ---------------- the column specification ---------------- */

/** The spec with its *{n}{…} written out: one letter per column. */
function specOf(text, table) {
  let s = text.slice(table.specFrom, table.specTo);
  for (let guard = 0; guard < 20; guard++) {
    const m = /\*\s*\{\s*(\d+)\s*\}\s*(?=\{)/.exec(s);
    if (!m) break;
    const at = m.index + m[0].length, end = groupEnd(s, at);
    s = s.slice(0, m.index) + s.slice(at + 1, end - 1).repeat(Math.min(100, +m[1])) + s.slice(end);
  }
  return s;
}

/** The columns of a spec like |l|>{\bf}p{2cm}r|S[…]|: { i, end } is the letter
 *  and its arguments, { from, to } also its >{…} and <{…}. */
function parseSpec(spec) {
  const cols = [];
  let from = -1;
  const groups = (j) => { while (spec[j] === '{' || spec[j] === '[') j = groupEnd(spec, j); return j; };
  for (let i = 0; i < spec.length;) {
    const ch = spec[i];
    if (ch === '>') { if (from < 0) from = i; i = groups(i + 1); }
    else if (ch === '<') { i = groups(i + 1); if (cols.length) cols[cols.length - 1].to = i; }
    else if (ch === '@' || ch === '!') i = groups(i + 1);
    else if (/[A-Za-z]/.test(ch)) {
      const end = groups(i + 1);
      cols.push({ from: from < 0 ? i : from, i, end, to: end });
      from = -1;
      i = end;
    } else i++;
  }
  return cols;
}

/** A new centred column at position `col`, between vertical lines if its
 *  neighbour is. */
function insertSpecColumn(spec, col) {
  const cols = parseSpec(spec);
  if (!cols.length) return spec + 'c';
  const near = cols[Math.min(Math.max(col - 1, 0), cols.length - 1)];
  const bar = spec[near.from - 1] === '|' && spec[near.to] === '|' ? '|' : '';
  return col > 0 ? `${spec.slice(0, near.to)}${bar}c${spec.slice(near.to)}` : `${spec.slice(0, near.from)}c${bar}${spec.slice(near.from)}`;
}
function removeSpecColumn(spec, col) {
  const c = parseSpec(spec)[col];
  if (!c) return spec;
  // |l|X|r| without X is |l|r|, not |l||r|
  return spec.slice(0, c.from) + spec.slice(spec[c.from - 1] === '|' && spec[c.to] === '|' ? c.to + 1 : c.to);
}

const ALIGN_CMD = { l: '\\raggedright', c: '\\centering', r: '\\raggedleft' };
const ALIGN_RE = /\\(raggedright|centering|raggedleft)(?![A-Za-z])(?:\s*\\arraybackslash(?![A-Za-z]))?/;
const isTblr = (table) => /tblr$/.test(table.name);

/** Alignment of a column: 'l' | 'c' | 'r', '' when it is none of them (justified). */
function specAlign(spec, col, table) {
  const c = parseSpec(spec)[col];
  if (!c) return '';
  if (/^[lcr]$/.test(spec[c.i])) return spec[c.i];
  if (isTblr(table)) return (/^.\[(?:[^\]]*,)?\s*([lcr])\s*(?:,|\])/.exec(spec.slice(c.i, c.end)) || [])[1] || '';
  const m = ALIGN_RE.exec(spec.slice(c.from, c.i));
  return m ? { raggedright: 'l', centering: 'c', raggedleft: 'r' }[m[1]] : '';
}

/** Align a column. One with a width (p{3cm}, X, P{1}{3}) keeps it, through
 *  >{\centering\arraybackslash} — which needs the array package: without it
 *  (`hasArray` false) the column becomes a plain l/c/r. */
function setSpecAlign(spec, col, align, table, hasArray) {
  const c = parseSpec(spec)[col];
  if (!c) return spec;
  const letter = spec.slice(c.i, c.end);
  const put = (s, from = c.i) => spec.slice(0, from) + s + spec.slice(c.end);
  if (isTblr(table)) {
    if (!/^[QX]/.test(letter)) return put(align);
    const opts = letter.slice(1).replace(/^\[|\]$/g, '').split(',').map((o) => o.trim()).filter((o) => o && !/^[lcrj]$/.test(o));
    return put(`${letter[0]}[${[...opts, align].join(',')}]`);
  }
  if (/^[wW]\{/.test(letter)) return put(letter.replace(/^(.)\{[^}]*\}/, `$1{${align}}`));
  const needsArray = /^[mbwWX]/.test(letter) || spec.includes('>{') || /tabularx|tabulary|xltabular|^Nice/.test(table.name);
  if (/^(?:[lcrsS]|D\{)/.test(letter) || !(hasArray || needsArray)) return put(align);
  const pre = spec.slice(c.from, c.i);
  const cmd = `${ALIGN_CMD[align]}\\arraybackslash`;
  if (ALIGN_RE.test(pre)) return put(pre.replace(ALIGN_RE, () => cmd) + letter, c.from);
  return put(`>{${cmd}}${letter}`);
}

const specChange = (text, table, next) => (next === text.slice(table.specFrom, table.specTo) ? []
  : [{ from: table.specFrom, to: table.specTo, insert: next }]);

/* ---------------- operations ---------------- */

const indentOf = (text, pos) => { const l = text.lastIndexOf('\n', pos - 1) + 1; const s = text.slice(l, pos); return /^[ \t]*$/.test(s) ? s : '  '; };
const setCount = (text, multi, n) => ({ from: multi.args[0][0], to: multi.args[0][1], insert: String(n) });

/** A new empty row above or below `row`, with the lines its neighbours have. */
function addRow(text, table, { row, col }, above) {
  const rows = tableRows(text, table);
  const cur = rows[row];
  if (!cur) return null;
  const cols = isTblr(table) ? tableColumns(text, table, rows).used
    : Math.max(1, (cur.caption ? tableColumns(text, table, rows).used : cur.cells.reduce((n, c) => n + c.span, 0)));
  const indent = indentOf(text, cur.from);
  const blank = `${Array(cols).fill('').join(' & ')} \\\\`.trimStart();
  const ruled = (r) => /\\(?:hline|cline)(?![A-Za-z])/.test(r.lead);
  // A grid: a line between every two rows.
  const inner = rows.slice(1).filter((r) => !r.caption);
  const grid = inner.length > 0 && inner.every(ruled) && (inner.length > 1 || ruled(rows[0]));
  const rule = `\n${indent}\\hline`;
  let next = above ? row : row + 1;
  // Below the header is under its line, not between the two.
  const below = rows[next];
  const pastRule = !above && below && !grid
    && (/\\end(?:first|last)?(?:head|foot)/.test(below.lead) || (/\\(?:hline|midrule|toprule|Hline)/.test(below.lead) && !rows.slice(0, row).some((r) => !r.caption)));
  const changes = [];
  if (above || pastRule) {
    changes.push({ from: rows[next].from, insert: `${blank}${grid ? rule : ''}\n${indent}` });
  } else {
    if (cur.open) changes.push({ from: cur.to, insert: `${/\s$/.test(text.slice(0, cur.to)) ? '' : ' '}\\\\${grid ? rule : ''}\n${indent}${blank}` });
    else {
      // after the comment that may follow the \\
      const at = cur.sepTo + /^[ \t]*(?:%[^\n]*)?/.exec(text.slice(cur.sepTo))[0].replace(/^[ \t]*$/, '').length;
      changes.push({ from: at, insert: `${grid ? rule : ''}\n${indent}${blank}` });
    }
  }
  // A \multirow that reaches past the new row grows with it.
  rows.forEach((r, k) => r.cells.forEach((c) => {
    if (c.down1 && k < next && k + c.down > next) changes.push(setCount(text, c.down1, c.down + 1));
  }));
  return { changes, row: next, col };
}

/** Delete [from, to), and the whole line when nothing else is on it (a blank
 *  line left inside a table is a paragraph, and breaks the \hline after it). */
function cutLine(text, from, to) {
  let a = from, b = to;
  while (/[ \t]/.test(text[a - 1] || '')) a--;
  while (/[ \t]/.test(text[b] || '')) b++;
  return text[a - 1] === '\n' && text[b] === '\n' ? { from: a, to: b + 1 } : { from, to };
}

function deleteRow(text, table, { row, col }) {
  const rows = tableRows(text, table);
  const cur = rows[row];
  if (!cur || rows.filter((r) => !r.caption).length < 2) return null;
  const below = rows[row + 1];
  // In a grid, one of its two lines goes too: \hline\hline would be left.
  const lineAfter = /^\s*\\hline(?![A-Za-z])/.exec(text.slice(cur.sepTo, table.bodyTo));
  const twoLines = !cur.open && lineAfter && /\\hline\s*$/.test(cur.lead) && (below || row > 0);
  const changes = [cutLine(text, cur.from, twoLines ? cur.sepTo + lineAfter[0].length : cur.open ? cur.to : cur.sepTo)];
  rows.slice(0, row).forEach((r, k) => r.cells.forEach((c) => {
    if (c.down1 && k + c.down > row) changes.push(setCount(text, c.down1, c.down - 1));
  }));
  // The \multirow that started here goes on from the next row.
  for (const c of cur.cells) {
    const heir = c.down > 1 && below && cellAt(below, c.col);
    if (heir && heir.a === heir.b) {
      const n = c.down1.args[0];
      const moved = text.slice(c.a, n[0]) + (c.down - 1) + text.slice(n[1], c.b);
      changes.push({ from: heir.from, to: heir.to, insert: ` ${moved} ` });
    }
  }
  return { changes, row: Math.min(row, rows.length - 2), col };
}

/** The column ranges of \cline{a-b} and \cmidrule(lr){a-b}, moved. */
function shiftRules(text, table, move) {
  const changes = [];
  const re = /\\(?:cline|cmidrule)(?:\s*\[[^\]]*\])?(?:\s*\([^)]*\))?\s*\{\s*(\d+)\s*-\s*(\d+)\s*\}/g;
  re.lastIndex = table.bodyFrom;
  for (let m; (m = re.exec(text)) && m.index < table.bodyTo; ) {
    const next = move(+m[1], +m[2]);
    const to = m.index + m[0].length;
    if (!next) changes.push(cutLine(text, m.index, to));
    else if (next[0] !== +m[1] || next[1] !== +m[2]) changes.push({ from: text.lastIndexOf('{', to), to, insert: `{${next[0]}-${next[1]}}` });
  }
  return changes;
}

/** A new empty column to the left or right of `col`. */
function addColumn(text, table, { row, col }, left) {
  const rows = tableRows(text, table);
  const here = rows[row] && cellAt(rows[row], col);
  const at = left ? (here ? here.col : col) : (here ? here.col + here.span : col + 1);
  const changes = shiftRules(text, table, (a, b) => [a > at ? a + 1 : a, b > at ? b + 1 : b]);
  for (const r of rows) {
    if (r.caption) continue;
    const wide = r.cells.find((c) => c.col < at && at < c.col + c.span);
    const c = r.cells.find((x) => x.col === at);
    const last = r.cells[r.cells.length - 1];
    if (wide) changes.push(setCount(text, wide.multi, wide.span + 1));
    else if (c) changes.push({ from: c.from, insert: c.from === r.first ? '& ' : '  &' });
    else if (last.col + last.span === at) changes.push({ from: last.to, insert: r.open ? ' & ' : /\s$/.test(text.slice(last.from, last.to)) ? '& ' : ' & ' });
  }
  if (table.specFrom >= 0) changes.push(...specChange(text, table, insertSpecColumn(specOf(text, table), at)));
  return { changes, row, col: at };
}

function deleteColumn(text, table, { row, col }) {
  const rows = tableRows(text, table);
  const { all } = tableColumns(text, table, rows);
  if (all < 2) return null;
  const changes = shiftRules(text, table, (a, b) => { const n = [a > col + 1 ? a - 1 : a, b > col ? b - 1 : b]; return n[0] > n[1] ? null : n; });
  for (const r of rows) {
    const c = r.caption ? null : cellAt(r, col);
    if (!c) continue;
    const k = r.cells.indexOf(c);
    if (c.span > 1) changes.push(setCount(text, c.multi, c.span - 1));
    else if (k < r.cells.length - 1) {
      const next = r.cells[k + 1];
      const to = k || next.a === next.b ? next.from : next.a;
      // \\ takes a [ or a * after it as its own argument
      changes.push({ from: c.from, to, insert: !k && /[[*]/.test(text[to]) ? '{}' : '' });
    } else if (k) {
      const prev = r.cells[k - 1];
      changes.push({ from: Math.max(prev.b, prev.from), to: Math.max(c.b, c.from) });
    } else changes.push({ from: c.a, to: c.b });
  }
  if (table.specFrom >= 0) changes.push(...specChange(text, table, removeSpecColumn(specOf(text, table), col)));
  return { changes, row, col: Math.min(col, all - 2) };
}

/** Add or remove the horizontal line above a row. */
function toggleHline(text, table, { row, col }) {
  const r = tableRows(text, table)[row];
  if (!r) return null;
  const m = /\s*\\hline(?![A-Za-z])/.exec(r.lead);
  const at = r.from - r.lead.length;
  const change = m ? { from: at + m.index, to: at + m.index + m[0].length } : { from: r.from, insert: `\\hline\n${indentOf(text, r.from)}` };
  return { changes: [change], row, col };
}

/** Align a column — or only the cell, when it spans several columns. */
function alignColumn(text, table, { row, col }, align, { hasArray = false } = {}) {
  const c = cellAt(tableRows(text, table)[row] || { cells: [] }, col);
  if (c && c.span > 1) {
    const [from, to] = c.multi.args[1];
    const spec = text.slice(from, to);
    return { changes: [{ from, to, insert: setSpecAlign(spec, 0, align, table, hasArray) }], row, col };
  }
  if (table.specFrom < 0) return null; // matrices have no column spec
  return { changes: specChange(text, table, setSpecAlign(specOf(text, table), col, align, table, hasArray)), row, col };
}

export function cellAlign(text, table, rows, { row, col }) {
  const c = rows[row] && cellAt(rows[row], col);
  if (c && c.span > 1) return specAlign(text.slice(...c.multi.args[1]), 0, table);
  return table.specFrom < 0 ? null : specAlign(specOf(text, table), col, table);
}

/** What was typed for a cell, made safe to be one: an & or a % is the
 *  character, not a separator or a comment. null when it cannot be a cell — a
 *  brace, a $ or an environment without its pair, a \\ that would end the row. */
export function cleanCell(value, { comments = false } = {}) {
  const v = String(value).replace(/\r/g, '').trim().replace(/\n\s*\n/g, '\n');
  let out = '', depth = 0, envs = 0, math = false;
  for (let i = 0; i < v.length; i++) {
    const c = v[i];
    if (c === '\\') {
      if (i === v.length - 1) return null;
      if (v[i + 1] === '\\' && !depth && !envs) return null;
      if (/^\\begin\s*\{/.test(v.slice(i, i + 12))) envs++;
      else if (/^\\end\s*\{/.test(v.slice(i, i + 12)) && --envs < 0) return null;
      if (/[()[\]]/.test(v[i + 1])) math = /[([]/.test(v[i + 1]);
      out += c + v[++i];
      continue;
    }
    if (c === '%' && comments) { const end = commentEnd(v, i); out += v.slice(i, end); i = end - 1; continue; }
    if (c === '{') depth++;
    else if (c === '}' && --depth < 0) return null;
    else if (c === '$') math = !math;
    const plain = (c === '&' && !envs) || c === '%' || (c === '#' && !depth) || (c === '_' && !math && !depth && !envs);
    out += plain ? `\\${c}` : c === '^' && !math && !depth && !envs ? '\\^{}' : c;
  }
  if (depth || envs || math) return null;
  return /(^|[^\\])%[^\n]*$/.test(out) ? `${out}\n` : out;
}

/** Replace the text of a cell. */
function setCell(text, table, { row, col }, value) {
  const r = tableRows(text, table)[row];
  if (!r || r.caption) return null;
  const c = cellAt(r, col);
  const old = c ? text.slice(...innerRange(text, c)) : '';
  if (String(value).trim() === old.trim()) return { changes: [], row, col };
  let v = cleanCell(value, { comments: /(^|[^\\])%/.test(old) });
  if (v === null) return null;
  // \\ takes a [ or a * after it as its own argument
  if (col === 0 && /^[[*]/.test(v)) v = `{}${v}`;
  if (!c) { // a row written with fewer cells than the table has
    const last = r.cells[r.cells.length - 1];
    const missing = col - (last.col + last.span) + 1;
    return { changes: v ? [{ from: last.b > last.from ? last.b : last.to, insert: ` ${'& '.repeat(missing)}${v}` }] : [], row, col };
  }
  if (c.a === c.b) return { changes: [{ from: c.from, to: r.open && c === r.cells[r.cells.length - 1] ? c.from : c.to, insert: `${c.from === r.first ? '' : ' '}${v}${v && !v.endsWith('\n') ? ' ' : ''}` }], row, col };
  const [from, to] = innerRange(text, c);
  return { changes: [{ from, to, insert: v }], row, col };
}

/** Every operation by name: what the viewer asks for. */
export const TABLE_OPS = {
  rowAbove: (t, tb, at) => addRow(t, tb, at, true),
  rowBelow: (t, tb, at) => addRow(t, tb, at, false),
  colLeft: (t, tb, at) => addColumn(t, tb, at, true),
  colRight: (t, tb, at) => addColumn(t, tb, at, false),
  delRow: deleteRow,
  delCol: deleteColumn,
  hline: toggleHline,
  align: alignColumn,
  text: setCell,
};

/* ---------------- the ribbon: the table under the caret ---------------- */

function cellAtPos(text, table, pos) {
  const rows = tableRows(text, table);
  let row = rows.findIndex((r) => pos <= r.sepTo);
  if (row < 0) row = rows.length - 1;
  // on the \\ or a line after it, the row it ends
  if (row > 0 && pos < rows[row].from && !text.slice(rows[row - 1].sepTo, pos).includes('\n')) row--;
  if (row < 0) return null;
  const c = rows[row].cells.find((x) => pos <= x.to) || rows[row].cells[rows[row].cells.length - 1];
  return { row, col: c.col };
}

function onCaret(view, op, ...args) {
  const text = view.state.doc.toString();
  const pos = view.state.selection.main.head;
  const table = findTable(text, pos);
  if (!table) return false;
  const at = cellAtPos(text, table, pos);
  const edit = at && op(text, table, at, ...args);
  if (edit && edit.changes.length) view.dispatch({ changes: edit.changes });
  view.focus();
  return true;
}
export const tableAddRow = (view, above = false) => onCaret(view, addRow, above);
export const tableAddColumn = (view) => onCaret(view, addColumn, false);
export const tableDeleteRow = (view) => onCaret(view, deleteRow);
export const tableDeleteColumn = (view) => onCaret(view, deleteColumn);
export const tableToggleHline = (view) => onCaret(view, toggleHline);
export const tableSetColumnAlign = (view, align, opts) => onCaret(view, alignColumn, align, opts);

// Insert a fresh table at the cursor (when none surrounds it).
export function insertTable(view, rows = 2, cols = 2) {
  const spec = '|' + Array(cols).fill('c').join('|') + '|';
  const line = Array(cols).fill(' ').join(' & ');
  const bodyRows = Array(rows).fill(`  ${line} \\\\`).join('\n  \\hline\n');
  const tex = `\\begin{tabular}{${spec}}\n  \\hline\n${bodyRows}\n  \\hline\n\\end{tabular}`;
  const sel = view.state.selection.main;
  view.dispatch({ changes: { from: sel.from, to: sel.to, insert: tex }, selection: { anchor: sel.from + tex.length } });
  view.focus();
}

/* ---------------- align the & of a table in the code ----------------
 * VS Code's «Format» for a LaTeX table: every & of every row under the one
 * above, so the columns read as columns in the editor. Only the code moves:
 * LaTeX ignores those spaces. Rule lines (\toprule, \hline…), comments and
 * rows written over several lines are left as they are. */
const width = (s) => [...s].length;

/** The body of a table with its single-line rows aligned. Pure, for tests. */
export function alignTableBody(body) {
  const split = splitTop(body, rowSep);
  const rows = split.parts.map((seg, i) => {
    // what comes before the row's cells on earlier lines: rules, comments
    const nl = seg.lastIndexOf('\n');
    const lead = nl >= 0 ? seg.slice(0, nl + 1) : '';
    const line = nl >= 0 ? seg.slice(nl + 1) : seg;
    const indent = /^[ \t]*/.exec(line)[0];
    const content = line.slice(indent.length);
    const cells = splitCells(content);
    const ok = i < split.seps.length && cells.length > 1 && !/\\multicolumn|%/.test(content) && !/\n/.test(content);
    return { seg, lead, indent, cells: cells.map((c) => c.trim()), ok };
  });
  const w = [];
  for (const r of rows) {
    if (!r.ok) continue;
    r.cells.forEach((c, k) => { if (k < r.cells.length - 1) w[k] = Math.max(w[k] || 0, width(c)); });
  }
  let out = '';
  rows.forEach((r, i) => {
    if (r.ok) {
      const line = r.cells.map((c, k) => (k < r.cells.length - 1 ? c + ' '.repeat(Math.max(0, (w[k] || 0) - width(c))) : c)).join(' & ');
      out += `${r.lead}${r.indent}${line} `;
    } else out += r.seg;
    if (i < split.seps.length) out += split.seps[i];
  });
  return out;
}

/** Align the table around the cursor (Mayús+Alt+F). */
export function tableAlign(view) {
  const text = view.state.doc.toString();
  const table = findTable(text, view.state.selection.main.head);
  if (!table) return false;
  alignBodies(view, text, [table]);
  return true;
}

/** Align every table of the document (an inner one goes with its outer one). */
export function tableAlignAll(view) {
  const text = view.state.doc.toString();
  let after = 0;
  return alignBodies(view, text, findTables(text).filter((t) => t.envFrom >= after && (after = t.bodyTo)));
}

function alignBodies(view, text, tables) {
  const changes = tables
    .map((t) => ({ from: t.bodyFrom, to: t.bodyTo, insert: alignTableBody(text.slice(t.bodyFrom, t.bodyTo)) }))
    .filter((c) => c.insert !== text.slice(c.from, c.to));
  if (changes.length) view.dispatch({ changes });
  return changes.length > 0;
}
