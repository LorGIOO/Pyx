/* The SyncTeX index (`.synctex(.gz)`), read for one purpose: the area of the
 * PDF that a range of source lines produced — to crop what Word cannot draw
 * (a TikZ picture, an algorithm) from the compiled PDF. Same format rules as
 * src-tauri/src/synctex.rs. */

const SP_PER_BP = 65781.76;

export function parseSynctex(text) {
  const inputs = new Map();
  const recs = [];
  let unit = 1, mag = 1000, xo = 0, yo = 0, page = 0, content = false;
  for (const line of text.split('\n')) {
    if (!content) {
      if (line.startsWith('Input:')) { const [n, ...p] = line.slice(6).split(':'); inputs.set(+n, p.join(':')); }
      else if (line.startsWith('Unit:')) unit = +line.slice(5) || 1;
      else if (line.startsWith('Magnification:')) mag = +line.slice(14) || 1000;
      else if (line.startsWith('X Offset:')) xo = +line.slice(9) || 0;
      else if (line.startsWith('Y Offset:')) yo = +line.slice(9) || 0;
      else if (line.startsWith('Content:')) content = true;
      continue;
    }
    const k = line[0];
    if (k === '{') { page = parseInt(line.slice(1), 10) || page + 1; continue; }
    if (k === 'I' && line.startsWith('Input:')) { const [n, ...p] = line.slice(6).split(':'); inputs.set(+n, p.join(':')); continue; }
    if (!'([hvxgk$'.includes(k) || !k) continue;
    const m = /^.(\d+),(\d+)(?:,\d+)?:(-?\d+),(-?\d+)(?::(-?\d+)(?:,(-?\d+),(-?\d+))?)?/.exec(line);
    if (!m) continue;
    const s = (unit * mag) / 1000 / SP_PER_BP;
    recs.push({
      kind: k, page, tag: +m[1], line: +m[2], h: (+m[3] + xo) * s, v: (+m[4] + yo) * s,
      w: (+(m[5] || 0)) * s, ht: (+(m[6] || 0)) * s, dp: (+(m[7] || 0)) * s,
    });
  }
  return { inputs, recs };
}

const norm = (p) => String(p).replace(/\\/g, '/').replace(/\/\.\//g, '/').replace(/^\.\//, '');
const base = (p) => norm(p).split('/').pop().toLowerCase();

/** The area (page, x0, y0, x1, y1 in PDF points from the top-left) of the
 *  boxes made by lines [from, to] of `file`; null if none. */
export function regionFor(index, file, from, to) {
  const want = norm(file);
  let tags = [...index.inputs].filter(([, p]) => norm(p) === want || norm(p).endsWith(`/${want}`) || want.endsWith(`/${norm(p).replace(/^.*\//, '')}`) && base(p) === base(want)).map(([t]) => t);
  if (!tags.length) tags = [...index.inputs].filter(([, p]) => base(p) === base(want)).map(([t]) => t);
  if (!tags.length) return null;
  const set = new Set(tags);
  const mine = index.recs.filter((r) => set.has(r.tag) && r.line >= from && r.line <= to && r.page > 0 && (r.kind === '(' || r.kind === 'h' || r.kind === 'v' || r.kind === 'x' || r.kind === 'g' || r.kind === 'k' || r.kind === '$'));
  if (!mine.length) return null;
  // the page most of them are on
  const byPage = new Map();
  for (const r of mine) byPage.set(r.page, (byPage.get(r.page) || 0) + 1);
  const page = [...byPage].sort((a, b) => b[1] - a[1])[0][0];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of mine) {
    if (r.page !== page) continue;
    const boxW = r.kind === '(' || r.kind === 'h' || r.kind === 'v' ? r.w : 0;
    if (boxW > 2000 || r.ht + r.dp > 2000) continue;
    x0 = Math.min(x0, r.h);
    x1 = Math.max(x1, r.h + Math.max(0, boxW));
    y0 = Math.min(y0, r.v - r.ht);
    y1 = Math.max(y1, r.v + r.dp);
  }
  if (!Number.isFinite(x0) || x1 - x0 < 2 || y1 - y0 < 2) return null;
  return { page, x0, y0, x1, y1 };
}
