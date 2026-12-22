// The fewest changes that turn `a` into `b`, by whole lines (the marks then
// show what really changed, not «everything»). Each line keeps its \n, so
// the pieces join back exactly. (`split` = other pieces than lines.)
const linesOf = (t) => t.match(/[^\n]*\n|[^\n]+$/g) || [];
export function diffChanges(a, b, split = linesOf) {
  if (a === b) return [];
  const A = split(a), B = split(b);
  let p = 0;
  while (p < A.length && p < B.length && A[p] === B[p]) p++;
  let q = 0;
  while (q < A.length - p && q < B.length - p && A[A.length - 1 - q] === B[B.length - 1 - q]) q++;
  const As = A.slice(p, A.length - q), Bs = B.slice(p, B.length - q);
  let start = 0;
  for (let k = 0; k < p; k++) start += A[k].length;
  const n = As.length, m = Bs.length;
  if (n * m > 4e6) {
    return [{ from: start, to: start + As.join('').length, insert: Bs.join('') }];
  }
  // longest common subsequence of the lines in between
  const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = As[i] === Bs[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = [];
  let i = 0, j = 0, pos = start, hunk = null;
  const flush = () => { if (hunk) { out.push(hunk); hunk = null; } };
  while (i < n || j < m) {
    if (i < n && j < m && As[i] === Bs[j]) { flush(); pos += As[i].length; i++; j++; continue; }
    if (!hunk) hunk = { from: pos, to: pos, insert: '' };
    if (j < m && (i >= n || L[i][j + 1] >= L[i + 1][j])) { hunk.insert += Bs[j]; j++; }
    else { pos += As[i].length; hunk.to = pos; i++; }
  }
  flush();
  return out;
}

const wordsOf = (t) => t.match(/[\p{L}\p{N}_]+|\s+|[^]/gu) || [];

/** Before / after side by side: rows { a, b, changed } where a side is
 *  { n: line number, parts: [{ text, hot }] } or null, and { gap: n } for n
 *  unchanged lines left out (`around` of them stay beside each change). */
export function diffRows(a, b, around = 3) {
  const rows = [];
  const same = (lines, na, nb) => lines.forEach((l, i) => {
    const parts = [{ text: l }];
    rows.push({ a: { n: na + i, parts }, b: { n: nb + i, parts } });
  });
  const cut = (t) => linesOf(t).map((l) => l.replace(/\n$/, ''));
  let pos = 0, na = 1, nb = 1;
  const keep = (text, first, last) => {
    const lines = cut(text), head = first ? 0 : around, tail = last ? 0 : around;
    const hide = lines.length - head - tail;
    if (hide < 2) same(lines, na, nb);
    else {
      same(lines.slice(0, head), na, nb);
      rows.push({ gap: hide });
      same(lines.slice(head + hide), na + head + hide, nb + head + hide);
    }
    na += lines.length; nb += lines.length;
  };
  for (const h of diffChanges(a, b)) {
    keep(a.slice(pos, h.from), pos === 0, false);
    const del = cut(a.slice(h.from, h.to)), add = cut(h.insert);
    for (let i = 0; i < Math.max(del.length, add.length); i++) {
      const [x, y] = [del[i], add[i]];
      const [px, py] = x != null && y != null ? hotParts(x, y) : [[{ text: x }], [{ text: y }]];
      rows.push({
        changed: true,
        a: x == null ? null : { n: na++, parts: px },
        b: y == null ? null : { n: nb++, parts: py },
      });
    }
    pos = h.to;
  }
  if (rows.length) keep(a.slice(pos), false, true);
  return rows;
}

/** The words that differ between two versions of a line, marked in each. */
function hotParts(x, y) {
  const px = [], py = [];
  let i = 0;
  const put = (list, text, hot) => { if (text) list.push({ text, hot }); };
  for (const h of diffChanges(x, y, wordsOf)) {
    put(px, x.slice(i, h.from)); put(py, x.slice(i, h.from));
    put(px, x.slice(h.from, h.to), true); put(py, h.insert, true);
    i = h.to;
  }
  put(px, x.slice(i)); put(py, x.slice(i));
  return [px, py];
}
