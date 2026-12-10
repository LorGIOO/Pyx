// The fewest changes that turn `a` into `b`, by whole lines (the marks then
// show what really changed, not «everything»). Each line keeps its \n, so
// the pieces join back exactly.
const linesOf = (t) => t.match(/[^\n]*\n|[^\n]+$/g) || [];
export function diffChanges(a, b) {
  if (a === b) return [];
  const A = linesOf(a), B = linesOf(b);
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
