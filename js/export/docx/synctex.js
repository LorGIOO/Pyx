/* The SyncTeX index (`.synctex(.gz)`): the boxes TeX itself made. Read for the
 * area of the PDF that a range of source lines produced (to crop what Word
 * cannot draw), for the page's text block and columns, and for the exact
 * column widths and row heights of every table. Same format rules as
 * src-tauri/src/synctex.rs. */

const SP_PER_BP = 65781.76;

export function parseSynctex(text) {
  const inputs = new Map();
  const recs = [];
  const boxes = []; // [ and ( with their children, one tree per page
  let open = [];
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
    if (k === '{') { page = parseInt(line.slice(1), 10) || page + 1; open = []; continue; }
    if (k === ']' || k === ')') { open.pop(); continue; }
    if (k === 'I' && line.startsWith('Input:')) { const [n, ...p] = line.slice(6).split(':'); inputs.set(+n, p.join(':')); continue; }
    if (!'([hvxgk$'.includes(k) || !k) continue;
    const m = /^.(\d+),(\d+)(?:,\d+)?:(-?\d+),(-?\d+)(?::(-?\d+)(?:,(-?\d+),(-?\d+))?)?/.exec(line);
    if (!m) { if (k === '[' || k === '(') open.push(null); continue; }
    const s = (unit * mag) / 1000 / SP_PER_BP;
    const rec = {
      kind: k, page, tag: +m[1], line: +m[2], h: (+m[3] + xo) * s, v: (+m[4] + yo) * s,
      w: (+(m[5] || 0)) * s, ht: (+(m[6] || 0)) * s, dp: (+(m[7] || 0)) * s,
    };
    recs.push(rec);
    if (k !== '[' && k !== '(') continue;
    rec.kids = [];
    const up = open[open.length - 1];
    if (up) up.kids.push(rec); else if (!open.length) boxes.push(rec);
    open.push(rec);
  }
  return { inputs, recs, boxes };
}

const near = (a, b, tol = 1) => Math.abs(a - b) <= tol;
function* walk(b) { yield b; for (const k of b.kids) yield* walk(k); }

/** The text block of the pages and, when the text runs in two columns, the
 *  columns of each page: { left, top, width, height, columns: Map(page → [{x0,x1,y0,y1}]),
 *  lefts: Map(page → left), inner: the left of the odd pages } | null */
export function pageBoxes(syn, pageW, pageH) {
  const by = new Map();
  for (const root of syn.boxes) {
    for (const b of walk(root)) {
      const h = b.ht + b.dp;
      if (b === root || b.kind !== '[' || h < pageH * 0.35 || b.w < pageW * 0.3 || b.w > pageW) continue;
      const k = [b.h, b.v - b.ht, b.w].map((x) => Math.round(x)).join();
      if (!by.has(k)) by.set(k, { left: b.h, top: b.v - b.ht, width: b.w, height: h, pages: new Set() });
      by.get(k).pages.add(b.page);
    }
  }
  const all = [...by.values()];
  const most = Math.max(0, ...all.map((b) => b.pages.size));
  // the page's body, not the block with the header and footer around it: the smallest that most pages have
  const blocks = all.filter((b) => b.pages.size >= Math.max(1, most * 0.5)).sort((a, b) => a.width * a.height - b.width * b.height);
  const wide = Math.max(0, ...blocks.map((b) => b.width));
  const block = blocks.find((b) => b.width > wide * 0.8);
  if (!block) return null;
  // two-sided: the block's left edge on each page
  const lefts = new Map();
  for (const b of all) if (near(b.width, block.width) && near(b.top, block.top)) for (const p of b.pages) lefts.set(p, b.left);
  const columns = new Map();
  for (const b of all) {
    if (b.width > block.width * 0.49 || b.left < block.left - 2) continue;
    for (const p of b.pages) {
      if (!columns.has(p)) columns.set(p, []);
      columns.get(p).push({ x0: b.left, x1: b.left + b.width, y0: b.top, y1: b.top + b.height });
    }
  }
  for (const [p, cs] of columns) {
    // two, side by side; an empty second column takes the width of the first
    const xs = cs.filter((c, i) => cs.findIndex((d) => near(d.x0, c.x0, 2)) === i).sort((a, b) => a.x0 - b.x0);
    if (xs.length === 2) columns.set(p, xs); else columns.delete(p);
  }
  return { left: block.left, top: block.top, width: block.width, height: block.height, columns, lefts, inner: lefts.get([...lefts.keys()].find((p) => p % 2) ?? -1) ?? block.left };
}

/** Every table TeX set: { page, x, y0, y1, w, cols: [widths], rows: [{ ht, dp }] }.
 *  An alignment is a run of boxes of one width, each filled edge to edge by
 *  its cells. */
export function tableGrids(syn) {
  const out = [];
  const cellsOf = (row) => {
    if (row.kind !== '(' || row.ht + row.dp < 3 || row.w < 10) return null;
    let cells = row.kids.filter((k) => k.kind === '(' && k.w > 0.6 && near(k.v, row.v, 0.5));
    // tabularray draws its vertical rules in a box over the whole row
    if (cells.length > 1) cells = cells.filter((k) => !near(k.w, row.w, 1.5));
    if (!cells.length) return null;
    let x = cells[0].h;
    for (const c of cells) { if (!near(c.h, x, 2.5)) return null; x = c.h + c.w; }
    // edge to edge, or (longtable) centred in the line with glue on both sides
    return cells.length > 1 || near(x - cells[0].h, row.w, 2.5) ? cells : null;
  };
  const close = (run) => {
    if (!run) return;
    const edges = [];
    for (const cs of run.cells) for (const c of cs) if (!edges.some((e) => near(e, c.h, 1.2))) edges.push(c.h);
    edges.sort((a, b) => a - b);
    if (edges.length < 2 && run.rows.length < 2) return;
    const right = run.x + run.w;
    out.push({
      page: run.page, x: run.x, w: run.w, rows: run.rows,
      y0: run.rows[0].v - run.rows[0].ht, y1: run.rows.at(-1).v + run.rows.at(-1).dp,
      cols: edges.map((e, i) => (i + 1 < edges.length ? edges[i + 1] : right) - (i ? e : run.x)),
    });
  };
  for (const root of syn.boxes) {
    for (const b of walk(root)) {
      if (b.kind !== '[') continue;
      let run = null;
      for (const k of b.kids) {
        const cells = cellsOf(k);
        if (!cells) { if (k.ht + k.dp >= 3) { close(run); run = null; } continue; }
        const x = cells[0].h, w = cells.at(-1).h + cells.at(-1).w - x;
        if (!run || !near(run.w, w) || !near(run.x, x)) { close(run); run = { page: k.page, x, w, rows: [], cells: [] }; }
        run.rows.push({ v: k.v, ht: k.ht, dp: k.dp });
        run.cells.push(cells);
      }
      close(run);
    }
  }
  return out;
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
