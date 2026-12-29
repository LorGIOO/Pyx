/* Where each block sits on the page, as the PDF has it: floats go where LaTeX
 * put them, and the space between one block and the next is the one measured
 * (its style's, unless this place has another). */
import { blocksText } from './h-tables.js';

const ORNAMENT = (b) => b.t === 'p' && b.pPr?.border && !b.runs.length; // a rule on its own

/** Floats in the PDF's order: after the last block that starts before them. */
function moveFloats(conv, find) {
  const body = conv.body, edges = new Set((conv.parts || []).flatMap((p) => [p.from, p.to]));
  let from = 0;
  const at = body.map((b) => { if (b.float) return null; const h = find(b, from); if (h) from = h.line.i; return h ? h.line.i : null; });
  const order = body.map((b, i) => ({ b, i, at: at[i] }));
  for (const id of new Set(body.map((b) => b.float).filter(Boolean))) {
    const group = order.filter((o) => o.b.float === id);
    const cap = group.map((o) => (/Caption$/.test(o.b.style || '') ? conv.pdf.find(blocksText([o.b]), { move: false }) : null)).find(Boolean);
    const first = order.indexOf(group[0]);
    if (!cap || group.some((o, k) => order[first + k] !== o)) continue;
    // (what the float's first line is: its table's, or the caption's own)
    const r = group.map((o) => o.b.region).find((x) => x && x.page === cap.line.page && x.y0 < cap.line.y);
    const lines = r ? conv.pdf.lines.filter((l) => l.page === r.page && l.y >= r.y0 && l.y <= r.y1 && l.x0 >= r.x0 - 2) : [];
    const mine = Math.min(cap.line.i, ...lines.map((l) => l.i));
    // walk away from where the source has it, never out of its section or file
    let to = first;
    const wall = (o) => o.b.t === 'sect' || edges.has(o.i);
    const after = first + group.length;
    for (let k = after; k < order.length && !order[k].b.pPr?.pageBreakBefore && !wall(order[k]); k++) {
      if (order[k].b.float || order[k].at === null) continue;
      if (order[k].at >= mine) break;
      to = k + 1;
    }
    if (to === first) for (let k = first - 1; k > 0; k--) {
      if (wall(order[k + 1]) || order[k].b.t === 'sect') break;
      if (order[k].b.float || order[k].at === null) continue;
      if (order[k].at < mine) break;
      to = k;
    }
    if (to === first) continue;
    order.splice(first, group.length);
    order.splice(to > first ? to - group.length : to, 0, ...group);
  }
  order.forEach((o, i) => { body[i] = o.b; });
}

/** Lines ended by \\ in letters of several sizes (a hand-made title), or with
 *  room asked after them, as a paragraph each: every one at its own height. */
function splitLines(body, pitch, parts) {
  for (let i = 0; i < body.length; i++) {
    const b = body[i];
    if (b.t !== 'p' || !(b.style === 'Normal' ? /center|left|right/.test(b.pPr?.jc || '') : /^(Title|Subtitle|Author|Date)$/.test(b.style)) || !b.runs.some((r) => r.t === 'br' && !r.page) || b.pPr.numPr) continue;
    const lines = [[]];
    for (const r of b.runs) { if (r.t === 'br' && !r.page) lines.push([]); else lines.at(-1).push(r); }
    const sizes = lines.map((l) => Math.max(0, ...l.map((r) => r.f?.size || 0)));
    if (new Set(sizes).size < 2 && !b.runs.some((r) => r.room)) continue;
    const { before, after, line, rule, ...sp } = b.pPr.spacing || {};
    const out = lines.map((runs, k) => ({ ...b, ...(k && b.style === 'Title' ? { style: 'Subtitle' } : {}), runs, pPr: { ...b.pPr, ...(k ? { pageBreakBefore: undefined } : {}), spacing: { ...sp, before: k ? 0 : before ?? 0, after: k < lines.length - 1 ? 0 : after ?? 0, line: sizes[k] ? Math.max(sizes[k] * 1.2, Math.min(pitch, sizes[k] * 1.36)) : line ?? pitch, rule: 'exact' } } })).filter((p, k) => p.runs.length || !k);
    body.splice(i, 1, ...out);
    for (const p of parts) for (const k of ['from', 'to']) if (p[k] > i) p[k] += out.length - 1;
    i += out.length - 1;
  }
}

export function settle(conv, pdf, styles) {
  const body = conv.body, g = pdf.geometry;
  splitLines(body, conv.para.pitch, conv.parts || []);
  const by = new Map(styles.list.map((s) => [s.id, s]));
  const of = (id, k, n = 0) => { const s = by.get(id || 'Normal'); return s?.p?.spacing?.[k] ?? (s?.basedOn && n < 9 ? of(s.basedOn, k, n + 1) : undefined); };
  const eff = (b, k) => b.pPr?.spacing?.[k] ?? of(b.style, k) ?? 0;
  const breaks = (b) => b.pPr?.pageBreakBefore ?? by.get(b.style || 'Normal')?.p?.pageBreakBefore;
  const texts = new Map();
  const textOf = (b) => { if (!texts.has(b)) texts.set(b, blocksText([b]).trim()); return texts.get(b); };
  const find = (b, from) => {
    if (b.at) return b.at.i >= from ? { line: b.at, at: 0, key: '' } : null;
    if (b.t !== 'p' || b.style === 'Equation') return null;
    const text = textOf(b);
    if (text.length < 2) return null;
    const look = (t) => pdf.find(t, { move: false, from, toc: /^T(OC\d|ableofF)/.test(b.style || '') });
    const h = look(text) || (text.length > 40 ? look(text.slice(0, 24)) : null);
    // (a short text found far away is another one)
    return h && h.at <= 4 && h.line.i >= from && (h.line.i - from < 60 || h.key.length > 14) ? h : null;
  };
  moveFloats(conv, find);

  /** The top and the bottom a table takes on the page: from the text of its
   *  first and last cells and the room Word leaves around it there. */
  const tableAt = (t) => {
    const ps = t.rows.flatMap((r) => r.cells.flatMap((c) => c.blocks)).filter((x) => x.t === 'p' && textOf(x).length > 1);
    const firstP = t.rows[0].cells[0]?.blocks.find((x) => x.t === 'p');
    const L = firstP ? eff(firstP, 'line') || conv.para.pitch : conv.para.pitch, before = firstP ? eff(firstP, 'before') : 0;
    const edge = (row, side) => Math.max(0, ...row.cells.map((c) => c.borders?.[side]?.width || 0));
    const r = t.region;
    if (r) {
      const flat = r.base - r.y0 < L * 1.6;
      return { page: r.page, top: flat ? r.base - L * 0.8 - before - edge(t.rows[0], 'top') : r.y0, bottom: r.y1 + (edge(t.rows.at(-1), 'bottom') ? eff(t.rows.at(-1).cells[0]?.blocks[0] || t, 'after') : 0), y: r.y1 };
    }
    const h = ps[0] && find(ps[0], from);
    if (!h) return null;
    const l = h.line;
    // pictures side by side: the top of the tallest one
    const pics = t.rows[0].cells.map((c) => c.blocks[0]?.runs?.find((r) => r.t === 'img')).filter(Boolean);
    const seen = pics.map((p) => (pdf.pages[l.page - 1].art || []).findLast((a) => a.y1 <= l.y && Math.abs(a.x1 - a.x0 - p.cx) < 4 && Math.abs(a.y1 - a.y0 - p.cy) < 4)).filter(Boolean);
    if (seen.length) {
      const z = find(ps.at(-1), from) || h;
      return { page: l.page, top: Math.min(...seen.map((a) => a.y0)), bottom: Math.max(z.line.page === l.page ? z.line.y + eff(ps.at(-1), 'line') * 0.2 + eff(ps.at(-1), 'after') : 0, ...seen.map((a) => a.y1)), y: Math.max(l.y, z.line.page === l.page ? z.line.y : 0) };
    }
    // a box drawn around it: its own edges
    const box = (pdf.pages[l.page - 1].art || []).filter((a) => a.x0 <= l.x0 && a.x1 >= l.x1 - 1 && a.y0 < l.y - l.size * 0.5 && a.y1 > l.y && a.y1 - a.y0 < g.h * 0.9).sort((a, c) => a.y1 - a.y0 - c.y1 + c.y0)[0];
    if (box && edge(t.rows[0], 'top') + (t.rows[0].cells[0]?.shd ? 1 : 0)) return { page: l.page, top: box.y0, bottom: box.y1, y: box.y1, box, first: l };
    const z = ps.length > 1 ? find(ps.at(-1), l.i) : h;
    if (!z || z.line.page !== l.page) return null;
    return { page: l.page, top: l.y - L * 0.8 - before, bottom: z.line.y + eff(ps.at(-1), 'line') * 0.2 + eff(ps.at(-1), 'after'), y: z.line.y };
  };

  // the rules drawn along the headings of a style: its paragraph borders
  const ruled = new Map(); // heading → the bottom of the rule under it
  const heads = new Map(); // style → its headings, with what is drawn by them
  body.forEach((b, i) => {
    if (!b.at || !by.has(b.style) || (body[i + 1] && ORNAMENT(body[i + 1])) || (i && ORNAMENT(body[i - 1]))) return;
    const l = b.at;
    const end = pdf.lines.filter((x) => x.page === l.page && x.i >= l.i && x.i < l.i + 4 && Math.abs(x.size - l.size) < 0.3 && x.y - l.y < l.size * 4).at(-1);
    const next = pdf.lines[end.i + 1], prev = pdf.lines[l.i - 1];
    const wide = (pdf.pages[l.page - 1].rules || []).filter((r) => r.x1 - r.x0 > g.textWidth * 0.4 && r.y1 - r.y0 < 6);
    const under = wide.find((r) => r.y0 > end.y && r.y0 < end.y + l.size * 1.8 && !(next?.page === l.page && next.y < r.y0));
    const over = wide.findLast((r) => r.y1 < l.y - l.size * 0.6 && r.y1 > l.y - l.size * 2.2 && !(prev?.page === l.page && (prev.y > r.y0 || pdf.isHeader(prev))));
    if (!heads.has(b.style)) heads.set(b.style, []);
    heads.get(b.style).push({ b, under, over, below: under && under.y0 - end.y, above: over && l.y - over.y1 });
  });
  for (const [id, list] of heads) {
    const st = by.get(id), L = eff({ style: id }, 'line');
    const rule = (r, gap) => ({ width: r.y1 - r.y0, color: r.color, space: Math.max(0, Math.min(31, gap)) });
    for (const [side, far] of [['under', 'below'], ['over', 'above']]) {
      const d = list.filter((h) => h[side]).map((h) => h[far]).sort((x, y) => x - y), mid = d[d.length >> 1];
      const same = list.filter((h) => h[side] && Math.abs(h[far] - mid) < 1.5);
      if (!same.length || same.length < list.length * 0.6) continue;
      const r = same[0][side];
      st.p.border = { ...st.p.border, ...(side === 'under' ? { bottom: rule(r, mid - L * 0.2) } : { top: rule(r, mid - L * 0.8) }) };
      if (side === 'over') continue;
      if (st.p.spacing?.after) st.p.spacing.after = Math.max(0, st.p.spacing.after - (r.y1 - r.y0 + mid - L * 0.2));
      for (const h of same) ruled.set(h.b, h.under.y1);
    }
  }

  /** Did LaTeX leave this page short (what came next did not fit)? */
  const short = (n) => {
    const p = pdf.pages[n - 1], end = p.h - g.bottom;
    if (p.turned) return false;
    const used = [...p.lines.map((l) => l.y), ...(p.art || []).map((r) => r.y1)].filter((y) => y > g.top + 2 && y < end + 6);
    return used.length > 0 && end - Math.max(...used) > conv.para.pitch * 3;
  };

  let from = 0;
  walk(body, null);

  /** Each block of a list (the document's, or a box's) after the one before. */
  function walk(list, start) {
  let filler = null;
  let last = start; // the block before: { b, page, bottom | first line }
  list.forEach((b, i) => {
    // (an empty line kept between two tables is as high as the room there)
    if (b.t === 'p' && !b.runs.length && b.pPr?.spacing?.rule === 'exact' && !b.pPr.border && last && list[i + 1]?.t === 'table') { filler = b; return; }
    const prev = last, room = filler;
    last = filler = null;
    if (b.t === 'sect') return;
    let here = null; // { page, top, bottom?, line? }
    const h = find(b, from);
    const image = b.t === 'p' && !h && b.runs.filter((r) => r.t === 'img').length === 1 && b.runs.every((r) => r.t === 'img' || (r.t === 'text' && !r.text.trim())) && b.runs.find((r) => r.t === 'img' && !r.page);
    const page = prev ? prev.page : 1, y = prev ? prev.y : 0;
    const drawn = (list, ok) => { for (const p of [page, page + 1]) { const r = (pdf.pages[p - 1]?.[list] || []).find((r) => (p > page || r.y0 >= y - 1) && ok(r)); if (r) return { ...r, page: p }; } return null; };
    if (h) {
      const L = eff(b, 'line') || conv.para.pitch;
      from = h.line.i + 1;
      here = { page: h.line.page, top: h.line.y - L * 0.8, L, line: h.line, y: h.line.y };
    } else if (b.t === 'table') {
      here = tableAt(b);
      if (!here) return;
      const cell = here.box && b.rows.length === 1 && b.rows[0].cells.length === 1 && b.rows[0].cells[0];
      if (cell) {
        // the text inside the box: from its top edge to its bottom one
        from = here.first.i;
        const end = walk(cell.blocks, { page: here.page, bottom: here.top, y: here.top });
        if (end?.line && end.page === here.page) {
          const z = pdf.lines.findLast((x) => x.page === here.page && x.y < here.bottom && x.i >= end.line.i && x.col === end.line.col);
          end.b.pPr.spacing = { ...end.b.pPr.spacing, after: Math.max(0, here.bottom - (z || end.line).y - end.L * 0.2) };
        }
      }
      const l = pdf.lines.findLast((x) => x.page === here.page && x.y <= here.bottom + 1 && x.y >= here.top);
      if (l) from = Math.max(from, l.i + 1);
    } else if (ORNAMENT(b)) {
      const r = drawn('rules', (x) => x.x1 - x.x0 > g.textWidth * 0.4);
      if (r) { here = { page: r.page, top: r.y0 - 2, bottom: r.y1, y: r.y1 + 0.1 }; b.pPr.border.bottom.color ??= r.color; }
    } else if (image) {
      const r = drawn('art', (x) => Math.abs(x.x1 - x.x0 - image.cx) < 4 && Math.abs(x.y1 - x.y0 - image.cy) < 4);
      if (r) here = { page: r.page, top: r.y0, bottom: r.y1 + (conv.bodySize || 10) * 0.25, y: r.y1 };
    }
    if (!here) return;
    last = { ...here, b };
    const set = (x, v) => { x.pPr.spacing = { ...(x.pPr.spacing || {}), ...v }; };
    if (!prev || prev.page !== here.page) {
      if (prev && list === body && here.page === prev.page + 1 && !breaks(b) && body[i - 1]?.t !== 'sect' && short(prev.page)) {
        const p = b.t === 'p' ? b : b.rows?.[0].cells[0]?.blocks.find((x) => x.t === 'p');
        if (p) p.pPr.pageBreakBefore = true;
        if (p === b) { fit(here.top - g.top, null); return; }
      }
      // the first on its page: only where the document breaks it does Word keep the space
      if (b.t !== 'p' || list !== body || (prev || i ? !breaks(b) && body[i - 1]?.t !== 'sect' : here.page !== 1)) return;
      if (!pdf.pages[here.page - 1]?.turned) fit(here.top - g.top, null);
      return;
    }
    let bottom = prev.bottom;
    if (bottom === undefined && ruled.has(prev.b)) bottom = ruled.get(prev.b);
    if (bottom === undefined) {
      // where the paragraph before ends: its last line
      const end = pdf.lines.findLast((l) => l.page === here.page && l.i >= prev.line.i && l.y < (here.line ? here.line.y - 1 : here.top + 2) && l.size > prev.line.size * 0.8 && (!here.line || l.i < here.line.i) && l.col === prev.line.col);
      if (!end) return;
      bottom = end.y + prev.L * 0.2;
    }
    if (room) { if (here.top - bottom < g.h * 0.8) room.pPr.spacing = { ...room.pPr.spacing, line: Math.max(1, here.top - bottom) }; return; }
    fit(here.top - bottom, prev.b);

    function fit(gap, a) {
      if (gap > g.h * 0.8) return;
      const after = a && a.t === 'p' ? eff(a, 'after') : 0;
      // (Word keeps the whole line inside the page's text, TeX only its baseline)
      if (here.line) gap -= Math.max(0, here.line.y + here.L * 0.2 + 6 - (g.h - g.bottom));
      if (b.t !== 'p') { if (a && a.t === 'p' && Math.abs(gap - after) > 1) set(a, { after: Math.max(0, gap) }); return; }
      const before = eff(b, 'before'), same = Math.abs(gap - after - before) <= 1;
      // Word takes the larger of two spaces that meet, or their sum, as the
      // document's compatibility says: only one of them is ever written
      if (after > 0.5 && (same ? before > 0.5 : gap - after > 0.5)) { set(a, { after: 0 }); set(b, { before: same ? after + before : gap }); return; }
      if (same) return;
      if (gap >= after) set(b, { before: gap - after });
      else { set(b, { before: 0 }); if (a?.t === 'p') set(a, { after: Math.max(0, gap) }); }
    }
  });
  return last;
  }
}
