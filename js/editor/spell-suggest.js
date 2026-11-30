// Spelling suggestions that put the right word first.
//
// nspell (Hunspell in JS) only looks one edit away and ranks its finds in the
// order it generated them: «tambien» offered «cambien» before «también»,
// «mustra» offered «custra» before «muestra», and «erocion» (two slips: a
// missing accent and c for s) offered nothing useful at all. Here:
//
//  · the candidates are nspell's own plus every word one edit away, every
//    accent variant (up to three accents: «caracteristica» → «característica»)
//    and the common Spanish confusions (c/s/z, b/v, ll/y, g/j, a missing or
//    extra h, qu/k), also combined with one more edit — all checked against
//    the same dictionary the underline uses;
//  · they are ranked by a weighted distance in which an accent costs almost
//    nothing, a confusion of sounds little, a swap of neighbouring letters or
//    a neighbouring key less than any other typo.

const ACCENTS = { a: 'á', e: 'é', i: 'í', o: 'ó', u: 'úü', n: 'ñ', á: 'a', é: 'e', í: 'i', ó: 'o', ú: 'u', ü: 'u', ñ: 'n' };
const BASE = (c) => ({ á: 'a', é: 'e', í: 'i', ó: 'o', ú: 'u', ü: 'u', à: 'a', è: 'e', ò: 'o' }[c] || c);
// sounds alike (Spanish): cheap to confuse
const SOUND = [['c', 's'], ['z', 's'], ['c', 'z'], ['b', 'v'], ['g', 'j'], ['y', 'i'], ['k', 'c'], ['x', 's']];
const SOUND_SET = new Set(SOUND.flatMap(([a, b]) => [a + b, b + a]));
const SOUND_SEQ = [['ll', 'y'], ['qu', 'k'], ['qu', 'c'], ['cc', 'c'], ['x', 'cc'], ['h', '']];
const KEYS = ['qwertyuiop', 'asdfghjklñ', 'zxcvbnm'];
const near = (() => {
  const pos = {};
  KEYS.forEach((row, r) => [...row].forEach((c, i) => { pos[c] = [r, i]; }));
  return (a, b) => {
    const p = pos[BASE(a)], q = pos[BASE(b)];
    return !!p && !!q && Math.abs(p[0] - q[0]) <= 1 && Math.abs(p[1] - q[1]) <= 1;
  };
})();

function subCost(a, b) {
  if (a === b) return 0;
  if (BASE(a) === BASE(b)) return 0.15;          // an accent
  if ((a === 'n' && b === 'ñ') || (a === 'ñ' && b === 'n')) return 0.2;
  if (SOUND_SET.has(BASE(a) + BASE(b))) return 0.45;
  if (near(a, b)) return 0.7;
  return 1;
}
const indelCost = (c) => (c === 'h' ? 0.4 : 0.9);

/** Weighted Damerau–Levenshtein distance between two lowercase words. */
export function distance(a, b) {
  const n = a.length, m = b.length;
  const d = Array.from({ length: n + 1 }, () => new Float32Array(m + 1));
  for (let i = 1; i <= n; i++) d[i][0] = d[i - 1][0] + indelCost(a[i - 1]);
  for (let j = 1; j <= m; j++) d[0][j] = d[0][j - 1] + indelCost(b[j - 1]);
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      let v = Math.min(
        d[i - 1][j] + indelCost(a[i - 1]),
        d[i][j - 1] + indelCost(b[j - 1]),
        d[i - 1][j - 1] + subCost(a[i - 1], b[j - 1]),
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2][j - 2] + 0.5);
      d[i][j] = v;
    }
  }
  return d[n][m];
}

const ALPHA = 'abcdefghijklmnñopqrstuvwxyzáéíóúü';

function edits1(w, alpha = ALPHA) {
  const out = new Set();
  for (let i = 0; i <= w.length; i++) {
    const a = w.slice(0, i), b = w.slice(i);
    if (b) out.add(a + b.slice(1));
    if (b.length > 1) out.add(a + b[1] + b[0] + b.slice(2));
    for (const c of alpha) {
      if (b) out.add(a + c + b.slice(1));
      out.add(a + c + b);
    }
  }
  out.delete(w);
  return out;
}

/** Every way of fixing accents (up to `max` of them) and Spanish sound slips. */
function variants(w, max = 3) {
  let set = new Set([w]);
  // accents
  const spots = [...w].map((c, i) => (ACCENTS[c] ? i : -1)).filter((i) => i >= 0);
  for (let k = 0; k < max; k++) {
    const next = new Set(set);
    for (const v of set) for (const i of spots) for (const c of ACCENTS[w[i]]) next.add(v.slice(0, i) + c + v.slice(i + 1));
    if (next.size > 4000) break;
    set = next;
  }
  // sounds: single letters and short sequences, each place
  const out = new Set(set);
  for (const v of set) {
    for (let i = 0; i < v.length; i++) {
      for (const [x, y] of SOUND) {
        if (BASE(v[i]) === x) out.add(v.slice(0, i) + y + v.slice(i + 1));
        if (BASE(v[i]) === y) out.add(v.slice(0, i) + x + v.slice(i + 1));
      }
      for (const [x, y] of SOUND_SEQ) {
        if (x && v.startsWith(x, i)) out.add(v.slice(0, i) + y + v.slice(i + x.length));
        if (y && v.startsWith(y, i)) out.add(v.slice(0, i) + x + v.slice(i + y.length));
      }
    }
    out.add('h' + v); // «aber» → «haber»
  }
  out.delete(w);
  return out;
}

function sameCase(model, w) {
  if (model.length > 1 && model === model.toUpperCase()) return w.toUpperCase();
  if (model[0] !== model[0].toLowerCase()) return w[0].toUpperCase() + w.slice(1);
  return w;
}

/**
 * The best suggestions for `word`: `correct(w)` is the dictionary check (the
 * same one that underlines), `base` nspell's own list.
 */
export function suggestWords(word, correct, base = [], { limit = 8, budgetMs = 120 } = {}) {
  if (!word) return [];
  const t0 = Date.now();
  const lower = word.toLowerCase();
  const found = new Map(); // lowercase -> shown
  const ok = (w) => { try { return correct(w); } catch (_) { return false; } };
  const add = (w) => {
    const k = w.toLowerCase();
    if (k === lower || found.has(k)) return;
    if (ok(w) || ok(sameCase(word, w))) found.set(k, w);
  };
  base.forEach(add);
  const vs = variants(lower);
  vs.forEach(add);
  const e1 = edits1(lower);
  e1.forEach(add);
  // a slip AND a sound or accent: «erocion» → «erosión»
  for (const v of vs) {
    if (Date.now() - t0 > budgetMs) break;
    if (distance(lower, v) > 0.5) continue;
    for (const e of edits1(v)) add(e);
  }
  // two plain slips, for short words when nothing better came up
  if (found.size < 3 && lower.length <= 9) {
    for (const e of e1) {
      if (Date.now() - t0 > budgetMs) break;
      for (const f of edits1(e)) add(f);
    }
  }
  const order = new Map(base.map((w, i) => [w.toLowerCase(), i]));
  return [...found.entries()]
    .map(([k, w]) => ({ w: sameCase(word, w), d: distance(lower, k) + (order.has(k) ? -0.05 : 0) + Math.abs(k.length - lower.length) * 0.02 }))
    .sort((a, b) => a.d - b.d)
    .slice(0, limit)
    .map((x) => x.w);
}
