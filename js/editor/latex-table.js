// TeXstudio-style table manipulation for the cursor's tabular/array: add or
// delete rows and columns (keeping the column spec in sync), toggle \hline.
// Operates on the innermost tabular-like environment around the caret.

const TABLE_ENVS = ['tabular', 'tabularx', 'tabulary', 'tabular*', 'array', 'longtable', 'xltabular', 'supertabular',
  'tabu', 'longtabu', 'tblr', 'longtblr', 'talltblr', 'NiceTabular', 'NiceArray', 'NiceTabularX',
  'matrix', 'pmatrix', 'bmatrix', 'vmatrix', 'Bmatrix', 'Vmatrix', 'smallmatrix', 'cases', 'aligned', 'align', 'align*'];

/** Top-level pieces of `text`, split where `isSep(text, i)` returns the
 *  separator's length: never inside braces or after a backslash. Returns
 *  { parts, seps } with the separators as written (so \\[2pt] survives). */
function splitTop(text, isSep) {
  const parts = [];
  const seps = [];
  let depth = 0, from = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') {
      const n = depth === 0 ? isSep(text, i) : 0;
      if (n) { parts.push(text.slice(from, i)); seps.push(text.slice(i, i + n)); i += n - 1; from = i + 1; continue; }
      i++; // an escaped character: \& \{ \\…
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') depth = Math.max(0, depth - 1);
    else if (depth === 0) {
      const n = isSep(text, i);
      if (n) { parts.push(text.slice(from, i)); seps.push(text.slice(i, i + n)); i += n - 1; from = i + 1; }
    }
  }
  parts.push(text.slice(from));
  return { parts, seps };
}
// rows end at \\ (with an optional [length]) or \tabularnewline
const rowSep = (t, i) => {
  if (t.startsWith('\\\\', i)) { const m = /^\\\\\*?(?:\s*\[[^\]]*\])?/.exec(t.slice(i)); return m[0].length; }
  if (t.startsWith('\\tabularnewline', i) && !/[A-Za-z]/.test(t[i + 15] || '')) return 15;
  return 0;
};
const cellSep = (t, i) => (t[i] === '&' ? 1 : 0);
const join = ({ parts, seps }, sepDefault) => parts.map((p, k) => p + (k < parts.length - 1 ? (seps[k] ?? sepDefault) : '')).join('');

function splitCells(row) { return splitTop(row, cellSep).parts; }

/** Does a brace group look like a column specification (|l|P{1}{3}|S[…]|)? */
function isSpec(str) {
  let t = String(str);
  let prev;
  do { prev = t; t = t.replace(/\{[^{}]*\}/g, ''); } while (t !== prev); // drop {…} arguments
  t = t.replace(/\[[^\]]*\]/g, '').replace(/\\[A-Za-z@]+/g, '');
  return /^[\s|A-Za-z!@<>*:.0-9-]*$/.test(t) && /[A-Za-z]/.test(t) && !/^\s*[0-9.]/.test(t);
}

// Locate the innermost table environment containing `pos`: a known one, or
// any environment whose body has cells (& … \\) — \begin{tablagris}{…}.
function findTable(text, pos) {
  const begin = /\\begin\{([A-Za-z@]+\*?)\}/g;
  let m, best = null;
  while ((m = begin.exec(text))) {
    if (m.index > pos) break;
    const name = m[1];
    if (['document', 'table', 'figure', 'center', 'itemize', 'enumerate', 'description', 'equation', 'minipage'].includes(name.replace('*', ''))) continue;
    // its \end, counting nested ones of the same name
    const esc = name.replace('*', '\\*');
    const endRe = new RegExp(`\\\\(begin|end)\\{${esc}\\}`, 'g');
    endRe.lastIndex = m.index;
    let depth = 0, endIdx = -1, em;
    while ((em = endRe.exec(text))) {
      if (em[1] === 'begin') depth++;
      else if (--depth === 0) { endIdx = em.index; break; }
    }
    if (endIdx < 0 || pos < m.index || pos > endIdx) continue;
    // its arguments: [pos] and brace groups; the column spec is the last
    // group that looks like one (a width such as {\textwidth} is skipped)
    let i = m.index + m[0].length;
    const skipWs = () => { while (i < text.length && /[ \t]/.test(text[i])) i++; };
    let spec = null;
    for (let guard = 0; guard < 4; guard++) {
      skipWs();
      if (text[i] === '[') { const c = text.indexOf(']', i); if (c < 0) break; i = c + 1; continue; }
      if (text[i] !== '{') break;
      let d = 0, s0 = i;
      for (; i < text.length; i++) { if (text[i] === '\\') { i++; continue; } if (text[i] === '{') d++; else if (text[i] === '}' && --d === 0) { i++; break; } }
      const inner = [s0 + 1, i - 1];
      if (isSpec(text.slice(inner[0], inner[1]))) spec = inner;
    }
    const known = TABLE_ENVS.includes(name);
    const bodyText = text.slice(i, endIdx);
    if (!known && !(spec && /&|\\\\/.test(bodyText))) continue;
    best = {
      envFrom: m.index, envTo: endIdx, name: name.replace('*', ''),
      specFrom: spec ? spec[0] : -1, specTo: spec ? spec[1] : -1,
      bodyFrom: i, bodyTo: endIdx,
    };
  }
  return best;
}

// Walk the columns of a spec like |l|p{2cm}r|P{1}{3}S[…]|, calling
// cb(n, i, end) per column: [i, end) covers the letter and its {…}/[…]
// arguments. >{…} <{…} @{…} !{…} and | are not columns. ONE scanner —
// insert/remove/align all count columns identically.
function scanSpec(spec, cb) {
  let count = -1;
  const skipGroups = (j) => {
    while (j < spec.length && (spec[j] === '{' || spec[j] === '[')) {
      const open = spec[j], close = open === '{' ? '}' : ']';
      let d = 0;
      for (; j < spec.length; j++) {
        if (spec[j] === open) d++;
        else if (spec[j] === close && --d === 0) { j++; break; }
      }
    }
    return j;
  };
  for (let i = 0; i < spec.length; i++) {
    const ch = spec[i];
    if ('<>@!'.includes(ch)) { i = skipGroups(i + 1) - 1; continue; }
    if (ch === '*') { i = skipGroups(i + 1) - 1; continue; } // *{n}{…}: left alone
    if (!/[A-Za-z]/.test(ch)) continue;
    count++;
    const end = skipGroups(i + 1);
    if (cb(count, i, end) === true) return;
    i = end - 1;
  }
}

// Which row/col the caret is in, plus the parsed rows of the body.
function locate(table, text, pos) {
  const body = text.slice(table.bodyFrom, table.bodyTo);
  const rel = Math.max(0, pos - table.bodyFrom);
  const split = splitTop(body, rowSep);
  const rows = split.parts;
  let acc = 0, rowIdx = rows.length - 1;
  for (let r = 0; r < rows.length; r++) {
    const end = acc + rows[r].length + (split.seps[r] || '').length;
    if (rel <= acc + rows[r].length || rel < end) { rowIdx = r; break; }
    acc = end;
  }
  const within = Math.max(0, rel - acc);
  const cells = splitTop(rows[rowIdx] || '', cellSep);
  let cacc = 0, colIdx = cells.parts.length - 1;
  for (let c = 0; c < cells.parts.length; c++) {
    if (within <= cacc + cells.parts[c].length) { colIdx = c; break; }
    cacc += cells.parts[c].length + 1;
  }
  return { body, rows, seps: split.seps, rowIdx, colIdx };
}

// Is this row segment a real data row (has cells) vs just \hline/whitespace?
function isDataRow(seg) {
  return splitCells(seg).some((c) => c.replace(/\\(hline|toprule|midrule|bottomrule|cline\{[^}]*\}|cmidrule(\([^)]*\))?\{[^}]*\}|addlinespace(\[[^\]]*\])?)|%[^\n]*|\s/g, '') !== '');
}

function rebuild(view, table, newBody, newSpec) {
  const changes = [{ from: table.bodyFrom, to: table.bodyTo, insert: newBody }];
  if (newSpec != null && table.specFrom >= 0) {
    changes.push({ from: table.specFrom, to: table.specTo, insert: newSpec });
  }
  view.dispatch({ changes });
  view.focus();
}

function withTable(view, fn) {
  const text = view.state.doc.toString();
  const pos = view.state.selection.main.head;
  const table = findTable(text, pos);
  if (!table) return false;
  fn(view, table, text, pos);
  return true;
}

/** Cells in a data row near `rowIdx` (the current row may be a rule line). */
function columnsNear(rows, rowIdx, specCols) {
  for (const r of [rowIdx, rowIdx - 1, rowIdx + 1, ...rows.keys()]) {
    if (rows[r] != null && isDataRow(rows[r])) return Math.max(1, splitCells(rows[r]).length);
  }
  return Math.max(1, specCols || 1);
}
function specColumns(table, text) {
  if (table.specFrom < 0) return 0;
  let n = 0;
  scanSpec(text.slice(table.specFrom, table.specTo), () => { n++; });
  return n;
}

/* ---------------- operations ---------------- */
export function tableAddRow(view, above = false) {
  return withTable(view, (v, table, text, pos) => {
    const { rows, seps, rowIdx } = locate(table, text, pos);
    const cols = columnsNear(rows, rowIdx, specColumns(table, text));
    const empty = '\n  ' + Array(cols).fill('').join(' & ') + ' ';
    const insAt = above ? rowIdx : rowIdx + 1;
    rows.splice(insAt, 0, empty);
    seps.splice(insAt, 0, '\\\\');
    rebuild(v, table, join({ parts: rows, seps }, '\\\\'));
  });
}

export function tableAddColumn(view) {
  return withTable(view, (v, table, text, pos) => {
    const { rows, seps, colIdx } = locate(table, text, pos);
    const out = rows.map((seg) => {
      if (!isDataRow(seg)) return seg;
      const cells = splitCells(seg);
      cells.splice(Math.min(colIdx + 1, cells.length), 0, '  ');
      return cells.join('&');
    });
    let spec = null;
    if (table.specFrom >= 0) {
      const s = text.slice(table.specFrom, table.specTo);
      spec = insertSpecColumn(s, colIdx);
    }
    rebuild(v, table, join({ parts: out, seps }, '\\\\'), spec);
  });
}

export function tableDeleteRow(view) {
  return withTable(view, (v, table, text, pos) => {
    const { rows, seps, rowIdx } = locate(table, text, pos);
    if (!isDataRow(rows[rowIdx])) return;
    // the row and the \\ that ends it (the last row: the one before it)
    const k = rowIdx < seps.length ? rowIdx : rowIdx - 1;
    rows.splice(rowIdx, 1);
    if (k >= 0) seps.splice(k, 1);
    rebuild(v, table, join({ parts: rows, seps }, '\\\\'));
  });
}

export function tableDeleteColumn(view) {
  return withTable(view, (v, table, text, pos) => {
    const { rows, seps, colIdx } = locate(table, text, pos);
    const out = rows.map((seg) => {
      if (!isDataRow(seg)) return seg;
      const cells = splitCells(seg);
      if (cells.length <= 1) return seg;
      cells.splice(Math.min(colIdx, cells.length - 1), 1);
      return cells.join('&');
    });
    let spec = null;
    if (table.specFrom >= 0) spec = removeSpecColumn(text.slice(table.specFrom, table.specTo), colIdx);
    rebuild(v, table, join({ parts: out, seps }, '\\\\'), spec);
  });
}

// Insert/remove a \hline at the start of the current row.
export function tableToggleHline(view) {
  return withTable(view, (v, table, text, pos) => {
    const { rows, seps, rowIdx } = locate(table, text, pos);
    const out = rows.slice();
    if (/\\hline/.test(out[rowIdx])) out[rowIdx] = out[rowIdx].replace(/\s*\\hline/, '');
    else out[rowIdx] = out[rowIdx].replace(/^(\s*)/, '$1\\hline\n');
    rebuild(v, table, join({ parts: out, seps }, '\\\\'));
  });
}

// Set the alignment (l/c/r) of the column under the caret — TeXstudio's
// "align column" tool. Edits ONLY the column spec, leaving the cells intact.
// A p/m/b{width} column becomes a plain l/c/r (its {width} is dropped).
export function tableSetColumnAlign(view, align) {
  return withTable(view, (v, table, text, pos) => {
    if (table.specFrom < 0) return; // matrices have no column spec
    const { colIdx } = locate(table, text, pos);
    const spec = setSpecColumnAlign(text.slice(table.specFrom, table.specTo), colIdx, align);
    v.dispatch({ changes: [{ from: table.specFrom, to: table.specTo, insert: spec }] });
    v.focus();
  });
}
function setSpecColumnAlign(spec, col, align) {
  let out = null;
  scanSpec(spec, (n, i, end) => {
    if (n === col) { out = spec.slice(0, i) + align + spec.slice(end); return true; }
  });
  return out ?? spec;
}

// --- column-spec editing (insert/remove the n-th column, width group included) ---
function insertSpecColumn(spec, afterCol) {
  let out = null;
  scanSpec(spec, (n, i, end) => {
    if (n === afterCol) { out = spec.slice(0, end) + 'c' + spec.slice(end); return true; }
  });
  return out ?? spec + 'c';
}
function removeSpecColumn(spec, col) {
  let out = null;
  scanSpec(spec, (n, i, end) => {
    if (n === col) {
      // |l|X|r| without X is |l|r|, not |l||r|
      const cut = spec[i - 1] === '|' && spec[end] === '|' ? end + 1 : end;
      out = spec.slice(0, i) + spec.slice(cut);
      return true;
    }
  });
  return out ?? spec;
}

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
  return withTable(view, (v, table, text) => {
    const body = text.slice(table.bodyFrom, table.bodyTo);
    const next = alignTableBody(body);
    if (next !== body) v.dispatch({ changes: { from: table.bodyFrom, to: table.bodyTo, insert: next } });
  });
}

/** Align every table of the document. */
export function tableAlignAll(view) {
  const text = view.state.doc.toString();
  const changes = [];
  const begin = /\\begin\{[A-Za-z@]+\*?\}/g;
  let m;
  let after = 0;
  while ((m = begin.exec(text))) {
    if (m.index < after) continue;
    const table = findTable(text, m.index + m[0].length + 1);
    if (!table || table.envFrom !== m.index) continue;
    const body = text.slice(table.bodyFrom, table.bodyTo);
    const next = alignTableBody(body);
    if (next !== body) changes.push({ from: table.bodyFrom, to: table.bodyTo, insert: next });
    after = table.bodyTo;
  }
  if (changes.length) view.dispatch({ changes });
  return changes.length > 0;
}
