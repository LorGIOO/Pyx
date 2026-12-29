/* Running headers and footers, and the sections they need.
 *
 * What every page of the PDF prints over and under its text is read as what
 * it is: the page's number (PAGE), how many there are (NUMPAGES), the chapter
 * or section it is in (STYLEREF, so Word follows the text when it moves), a
 * fixed text, a rule, a logo. Pages that print the same share one header; a
 * section starts where the PDF changes them or its numbering, and only at a
 * page break the document asks for. */
import { blocksText } from './h-tables.js';
import { rx } from './reader.js';

const squash = (s) => String(s).normalize('NFKC').replace(/\s+/g, '').toLowerCase();
const ROMAN = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 };
export const fromRoman = (r) => [...r.toLowerCase()].reduce((n, c, k, a) => n + (ROMAN[c] < (ROMAN[a[k + 1]] || 0) ? -1 : 1) * ROMAN[c], 0);
const LONE_ROMAN = /^m{0,3}(cm|cd|d?c{0,3})(xc|xl|l?x{0,3})(ix|iv|v?i{0,3})$/i;
const top = (values) => { const by = new Map(); for (const v of values) by.set(v, (by.get(v) || 0) + 1); return [...by].sort((a, b) => b[1] - a[1])[0] || [null, 0]; };

/** A line in its pieces: text far apart is a left, a centred and a right one. */
function pieces(l) {
  const out = [];
  let cur = null;
  for (const it of l.items) {
    const last = cur && cur.at(-1);
    if (!last || it.x - last.x - last.w > Math.max(14, l.size * 1.6)) out.push(cur = []);
    cur.push(it);
  }
  return out.map((items) => ({ items, x0: items[0].x, x1: Math.max(...items.map((i) => i.x + i.w)) }));
}

/** The text of a piece with where each of its fonts and colours starts. */
function spans(items) {
  const out = [];
  let prev = null;
  for (const it of items) {
    const f = { font: it.font.family, size: it.size, b: it.font.bold, i: it.font.italic, sc: it.font.smallCaps || undefined, color: it.fill };
    const gap = prev && it.x - prev.x - prev.w > Math.min(it.size, prev.size) * 0.15 && !/\s$/.test(out.at(-1).text) ? ' ' : '';
    if (out.length && Object.keys(f).every((k) => f[k] === out.at(-1).f[k])) out.at(-1).text += gap + it.str;
    else { if (gap) out.at(-1).text += gap; out.push({ text: it.str, f }); }
    prev = it;
  }
  return out;
}

export function readBands(pdf, conv, styles) {
  const g = pdf.geometry, N = pdf.pages.length;
  const known = new Set(Object.values(conv.measured).flat().map((m) => m && m.line).filter(Boolean));
  const bodyText = squash(blocksText(conv.body));
  // 1. what each page has over and under its text
  const pages = pdf.pages.map((p, k) => {
    const n = k + 1, side = pdf.sides({ page: n }, g.left, g.right), mid = (side.left + side.right) / 2;
    if (p.turned) return { n, turned: true, segs: [], art: [], rules: [] };
    const zone = (y0, y1) => (y1 < g.top - 2 ? 'header' : y0 > p.h - g.bottom + 3 ? 'footer' : null);
    const segs = [];
    const inBand = p.lines.filter((l) => !known.has(l) && zone(l.y, l.y)).sort((a, b) => a.y - b.y), whole = [];
    // (raised and lowered letters, as in LaTeX's logo, belong to their line)
    for (const l of inBand) {
      const near = whole.find((o) => Math.abs(o.y - l.y) < Math.max(o.size, l.size) * 0.35);
      if (!near) { whole.push({ ...l }); continue; }
      const main = l.text.length > near.text.length ? l : near;
      Object.assign(near, { y: main.y, size: main.size, text: main.text, items: [...near.items, ...l.items].sort((a, b) => a.x - b.x) });
    }
    for (const l of whole) {
      const band = zone(l.y, l.y);
      for (const s of pieces(l)) {
        const c = (s.x0 + s.x1) / 2;
        const jc = s.x0 < side.left + 4 ? 'left' : Math.abs(c - mid) < 8 ? 'center' : s.x1 > side.right - 4 && s.x0 > side.left + 20 ? 'right' : s.x0 < side.left + 4 ? 'left' : c > mid ? 'right' : 'left';
        segs.push({ band, page: n, y: l.y, size: l.size, jc, x0: s.x0 - side.left, x1: s.x1 - side.right, spans: spans(s.items), text: spans(s.items).map((x) => x.text).join('') });
      }
    }
    const shape = (r) => ({ ...r, band: zone(r.y0, r.y1) });
    return {
      n, side, segs, blank: !p.lines.length,
      rules: (p.rules || []).map(shape).filter((r) => r.band && r.x1 - r.x0 > (side.right - side.left) * 0.4),
      art: (p.art || []).map(shape).filter((r) => r.band && r.y1 - r.y0 > 3 && r.x1 - r.x0 > 3),
    };
  });

  // 2. the page's own number: the one that grows with the pages
  const cands = [];
  for (const s of pages.flatMap((p) => p.segs)) {
    const lone = s.text.trim();
    if (LONE_ROMAN.test(lone) && lone) cands.push({ s, at: s.text.indexOf(lone), len: lone.length, roman: lone === lone.toUpperCase() ? 'upperRoman' : 'lowerRoman', val: fromRoman(lone) });
    else for (const m of s.text.matchAll(/(?<![\p{L}\d.,])\d{1,4}(?![\p{L}\d]|[.,]\d)/gu)) cands.push({ s, at: m.index, len: m[0].length, roman: null, val: +m[0], lone: m[0] === lone });
  }
  const key = (c) => `${c.roman}|${c.val - c.s.page}`;
  const support = new Map();
  for (const c of cands) support.set(key(c), new Set([...(support.get(key(c)) || []), c.s.page]));
  const number = new Map(); // page → its number
  for (const p of pages) {
    const mine = cands.filter((c) => c.s.page === p.n && (support.get(key(c)).size > 1 || ((c.lone || c.roman) && (N < 3 || c.val === p.n || c.val === 1)) || (N < 3 && c.val === p.n)));
    mine.sort((a, b) => support.get(key(b)).size - support.get(key(a)).size || a.s.band.localeCompare(b.s.band) || a.at - b.at);
    if (mine[0]) number.set(p.n, mine[0]);
  }
  for (const p of pages) for (const s of p.segs) {
    s.fields = [];
    const c = number.get(p.n);
    if (c && c.s === s) s.fields.push({ at: c.at, len: c.len, instr: 'PAGE' });
    const of = /(?:\bde|\bof|\bsur|\bvon|\bdi|\/)\s*(\d+)/i.exec(s.text);
    if (of && +of[1] === N && s.fields.length) s.fields.push({ at: of.index + of[0].length - of[1].length, len: of[1].length, instr: 'NUMPAGES' });
    s.slot = `${s.band}|${s.jc}|${Math.round(s.y / 3)}`;
    s.text1 = [...s.fields].reverse().reduce((t, f) => `${t.slice(0, f.at)}\u0001${t.slice(f.at + f.len)}`, s.text);
  }

  // 3. pieces that change from page to page: the chapter or section each is in
  const marks = (conv.marks || []).filter((m) => m.page);
  const used = new Map();
  const bySlot = new Map();
  for (const s of pages.flatMap((p) => p.segs)) { if (!bySlot.has(s.slot)) bySlot.set(s.slot, []); bySlot.get(s.slot).push(s); }
  for (const list of bySlot.values()) {
    // (a book's even and odd pages carry different marks in the same place)
    for (const segs of [list.filter((s) => s.page % 2), list.filter((s) => !(s.page % 2))].every((x) => x.length > 1) ? [list, list.filter((s) => s.page % 2), list.filter((s) => !(s.page % 2))] : [list]) {
      const texts = segs.filter((s) => s.text1.replace(/\u0001/g, '').trim() && !s.mark);
      // (a short document says it once: over a rule, and with nothing but the title)
      const lone = texts.length === 1 && segs.length === 1 && pages[texts[0].page - 1].rules.some((r) => r.band === texts[0].band);
      if (!lone && (texts.length < 2 || new Set(texts.map((s) => squash(s.text1))).size < 2)) continue;
      let best = null;
      for (const level of new Set(marks.map((m) => m.level))) for (const last of [true, false]) {
        const ms = marks.filter((m) => m.level === level);
        const hits = texts.map((s) => {
          const here = ms.filter((m) => m.page === s.page);
          const m = (last ? here.at(-1) : here[0]) || ms.filter((x) => x.page < s.page).at(-1);
          const t = m && squash(m.title), all = squash(s.text1.replace(/\u0001/g, ' '));
          const at = t ? all.indexOf(t) : -1;
          if (at < 0) return null;
          if (lone && at + t.length < all.length) return null;
          const pre = all.slice(0, at);
          // («1. Title» where the heading says «Capítulo 1»: only its number is quoted)
          const full = squash(m.prefix).replace(/[.:)]$/, ''), bare = m.num && full !== squash(m.num) && !pre.includes(full) && pre.startsWith(squash(m.num)), num = bare ? squash(m.num) : full;
          // («Capítulo 1. Title» where the heading itself only says «1»)
          const [, lead, after] = (num && new RegExp(`^(\\p{L}{3,})?${rx(num)}(?![\\p{L}\\d])(.*)$`, 'u').exec(pre)) || [];
          return { s, m, bare: bare && after !== undefined, withNum: after !== undefined, lead: lead || '', sep: after ?? pre };
        }).filter(Boolean);
        if (hits.length >= texts.length * 0.6 && hits.length > (best?.hits.length || 0)) best = { level, last, hits };
      }
      if (!best) continue;
      const withNum = best.hits.some((h) => h.withNum);
      const sep = withNum ? top(best.hits.filter((h) => h.withNum).map((h) => h.sep))[0] : '';
      const upper = best.hits.every((h) => { const t = h.s.text1; return t === t.toUpperCase(); }) && best.hits.some((h) => h.m.title !== h.m.title.toUpperCase());
      const apart = best.hits.some((h) => h.withNum && (h.lead || !h.m.whole));
      used.set(best.level, { num: withNum || used.get(best.level)?.num, apart: apart || used.get(best.level)?.apart, bare: best.hits.some((h) => h.bare) || used.get(best.level)?.bare });
      for (const s of texts) s.mark = { level: best.level, last: best.last, withNum, apart, sep, upper, lead: best.hits.find((h) => h.s === s)?.lead || '' };
    }
  }

  // 4. each page's header and footer, and the ones that are the same
  const variants = [];
  const variantOf = (p, band) => {
    const segs = p.segs.filter((s) => s.band === band).filter((s) => {
      if (s.fields.length || s.mark || (N < 3 && p.segs.some((x) => x !== s && x.y === s.y && x.band === band && (x.fields.length || !bodyText.includes(squash(x.text1)))))) return true;
      const same = bySlot.get(s.slot).filter((x) => x.text1 === s.text1).length;
      // (the text of a cover, or of a page that runs over, is the document's own)
      return bodyText.includes(squash(s.text1)) ? same > Math.max(2, N * 0.3) : same > 1 || N < 3;
    });
    const rules = p.rules.filter((r) => r.band === band), art = p.art.filter((r) => r.band === band);
    const drawn = (r) => pages.filter((q) => q.art.some((a) => Math.abs(a.x0 - r.x0) < 2 && Math.abs(a.y0 - r.y0) < 2 && Math.abs(a.x1 - r.x1) < 2)).length > (N > 2 ? 1 : 0);
    const pics = art.filter(drawn);
    if (!segs.length && !pics.length) return -1;
    const sig = JSON.stringify([band, segs.map((s) => [s.slot, s.mark ? [s.mark.level, s.mark.withNum, s.mark.lead] : s.text1]), rules.map((r) => Math.round(r.y0 / 2)), pics.map((r) => [Math.round(r.x0 / 3), Math.round(r.y0 / 3)])]);
    let i = variants.findIndex((v) => v.sig === sig);
    if (i < 0) { i = variants.length; variants.push({ sig, band, page: p.n, h: pdf.pages[p.n - 1].h, segs, rules, pics, side: p.side }); }
    return i;
  };
  for (const p of pages) { p.header = variantOf(p, 'header'); p.footer = variantOf(p, 'footer'); }

  return { variants, sections: sectionsAt(pdf, conv, styles, pages, number), used };
}

/** The sections: where the numbering or what is over and under the text
 *  changes, at the block that opens that page. */
function sectionsAt(pdf, conv, styles, pages, number) {
  const N = pages.length, body = conv.body;
  const breaks = new Set(styles.list.filter((s) => s.p?.pageBreakBefore).map((s) => s.id));
  const val = (n) => { const c = number.get(n); return c ? { val: c.val, roman: c.roman } : null; };
  // the page each block that starts one is on
  const opens = new Map();
  let from = 0;
  body.forEach((b, i) => {
    if (i && b.t === 'p' && !b.blank && (b.pPr?.pageBreakBefore ?? breaks.has(b.style))) {
      const text = body.slice(i, i + 4).map((x) => blocksText([x]).trim()).find((t) => (t.match(/\p{L}/gu) || []).length > 2);
      const hit = b.at ? { line: b.at } : text && pdf.find(text, { move: false, from, toc: /^TOC/.test(b.style || '') });
      if (hit && hit.line.i >= from) { from = hit.line.i; if (!opens.has(hit.line.page)) opens.set(hit.line.page, i); }
    }
  });
  const sig = (p) => (p ? `${p.header}|${p.footer}` : null);
  const secs = [{ page: 1, at: 0 }];
  let run = val(1);
  let runPage = 1;
  for (let n = 2; n <= N; n++) {
    const p = pages[n - 1], v = val(n);
    const jump = !!v && (!run || v.roman !== run.roman || v.val - run.val !== n - runPage) && !(n === 2 && !run && v.val === 2 && !v.roman);
    if (v) { run = v; runPage = n; }
    let at = opens.get(n);
    if (at === undefined && jump) {
      // (a break this side does not know of: the first block that page shows)
      const lines = pdf.pages[n - 1].lines.filter((l) => !pdf.isHeader(l) && squash(l.text).length > 3).slice(0, 3);
      const k = body.findIndex((b, i) => i > secs.at(-1).at && !/^TOC\d/.test(b.style || '') && lines.some((l) => squash(blocksText([b])).startsWith(squash(l.text).slice(0, 16))));
      if (k > 0) at = k;
    }
    if (at === undefined || at <= secs.at(-1).at || p.turned) continue;
    const prev = secs.at(-1), here = sig(p);
    const looks = here !== sig(pages[n - 2]) || (pages[n] && !pages[n].turned && here !== sig(pages[n]));
    if (!jump && (!looks || (n === prev.page + 1 && here === sig(pages[n])))) continue;
    secs.push({ page: n, at, jump });
  }
  secs.forEach((s, k) => {
    const end = secs[k + 1] ? secs[k + 1].page - 1 : N;
    const mine = pages.slice(s.page - 1, end).filter((p) => !p.turned && !p.blank);
    const first = mine[0], rest = mine.slice(1);
    const pick = (band, list) => (list.length ? +top(list.map((p) => p[band]))[0] : null);
    for (const band of ['header', 'footer']) {
      const all = pick(band, rest) ?? (first ? first[band] : -1);
      const odd = pick(band, rest.filter((p) => p.n % 2)), even = pick(band, rest.filter((p) => !(p.n % 2)));
      const two = conv.geom.mirror && odd !== null && even !== null && odd !== even;
      s[band] = { all: two ? odd : all, even: two ? even : all, first: first && first.n === s.page ? first[band] : all };
    }
    const numbered = mine.find((p) => number.has(p.n));
    const v = numbered && val(numbered.n);
    if (v) { s.roman = v.roman; if (k ? s.jump : v.val !== numbered.n) s.start = Math.max(0, v.val - (numbered.n - s.page)); }
  });
  return secs;
}

/** What Word writes for each variant: paragraphs with fields, tabs and rules
 *  at the heights the PDF has them. */
export async function bandParts(bands, conv, pdf, io, styles) {
  const body = { family: conv.bodyFamily, size: conv.bodySize };
  const g = pdf.geometry, W = g.right - g.left;
  for (const m of conv.marks || []) {
    const u = bands.used.get(m.level);
    if (!u) continue;
    // STYLEREF reads a character style: the title, with its number when the
    // header has it too («Chapter 3», on a line of its own, apart)
    for (const r of u.num ? m.runs : m.titleRuns) if (r.t === 'text') r.f = { ...r.f, style: `MarkTitle${m.level}` };
    if (!u.num || !u.apart) continue;
    if (m.numRuns.length) for (const r of m.numRuns.filter((x) => !u.bare || squash(x.text) === squash(m.num))) r.f = { ...r.f, style: `MarkNumber${m.level}` };
    else m.p.runs.unshift({ t: 'text', text: '\u2060', f: { style: `MarkNumber${m.level}` } });
  }
  // (the header's and the footer's own look, as their Word styles)
  for (const [band, id] of [['header', 'Header'], ['footer', 'Footer']]) {
    const [f] = top(bands.variants.filter((v) => v.band === band).flatMap((v) => v.segs.map((s) => JSON.stringify(fmt(s.spans[0].f, body)))));
    const st = styles.list.find((x) => x.id === id);
    if (f && st) st.f = { font: body.family, ...JSON.parse(f) };
  }
  for (const v of bands.variants) {
    const lines = [];
    for (const s of [...v.segs].sort((a, b) => a.y - b.y)) { const l = lines.at(-1); if (l && Math.abs(l.y - s.y) < 3) { l.segs.push(s); l.size = Math.max(l.size, s.size); } else lines.push({ y: s.y, size: s.size, segs: [s] }); }
    v.paras = [];
    let below = null; // the bottom of the line before
    const rulesUp = v.rules.filter((r) => !lines.length || r.y0 < lines[0].y - lines[0].size * 0.6);
    const rule = (r, gap) => ({ width: Math.max(0.25, r.y1 - r.y0), color: r.color, space: Math.max(0, Math.min(31, gap)) });
    for (const l of lines) {
      let L = l.size * 1.2;
      const room = below == null ? Infinity : l.y + L * 0.2 - below;
      const before = below == null ? 0 : Math.max(0, room - L);
      L = Math.min(L, room);
      const next = lines[lines.indexOf(l) + 1];
      const under = v.rules.find((r) => r.y0 > l.y - 1 && (!next || r.y0 < next.y - next.size * 0.7));
      const over = l === lines[0] && rulesUp.at(-1);
      const runs = [], tabs = [];
      const ind = { left: Math.min(0, ...l.segs.map((s) => s.x0)), right: Math.min(0, ...l.segs.map((s) => -s.x1)) };
      const segs = l.segs.sort((a, b) => a.x0 - b.x0);
      const jc = segs.length === 1 ? segs[0].jc : 'left';
      segs.forEach((s, k) => {
        if (segs.length > 1 || (jc === 'left' && s.x0 > 4) || (jc === 'right' && s.x1 < -4)) {
          const pos = s.jc === 'right' ? W + s.x1 : s.jc === 'center' ? W / 2 : s.x0;
          if (s.jc !== 'left' || s.x0 > 4) { tabs.push({ val: s.jc, pos }); runs.push({ t: 'tab' }); }
        }
       
        runs.push(...segRuns(s, body));
      });
      const p = { jc: tabs.length ? 'left' : jc, tabs, ind: ind.left < -2 || ind.right < -2 ? ind : undefined, spacing: { before, after: 0, line: L, rule: 'exact' }, runs };
      const shade = v.pics.find((r) => r.fill && r.x1 - r.x0 > W * 0.6 && r.y0 < l.y - l.size * 0.5 && r.y1 > l.y);
      if (shade) { p.shd = shade.fill; shade.done = true; }
      p.border = { ...(over ? { top: rule(over, l.y - L * 0.8 - over.y1) } : {}), ...(under ? { bottom: rule(under, under.y0 - l.y - L * 0.2) } : {}) };
      v.paras.push(p);
      below = l.y + L * 0.2;
    }
    // the drawings (a logo, a coloured bar), cut from the page where they stood
    v.images = [];
    const boxes = [];
    for (const r of v.pics.filter((x) => !x.done)) {
      const near = boxes.find((b) => r.x0 < b.x1 + 6 && r.x1 > b.x0 - 6 && r.y0 < b.y1 + 6 && r.y1 > b.y0 - 6);
      if (near) Object.assign(near, { x0: Math.min(near.x0, r.x0), y0: Math.min(near.y0, r.y0), x1: Math.max(near.x1, r.x1), y1: Math.max(near.y1, r.y1) });
      else boxes.push({ x0: r.x0, y0: r.y0, x1: r.x1, y1: r.y1 });
    }
    for (const r of io.renderRegion ? boxes : []) {
      const c = await Promise.resolve(io.renderRegion(v.page, r)).catch(() => null);
      if (!c || !c.bytes) continue;
      const m = conv.addMedia(c.bytes, 'png');
      v.images.push({ t: 'img', rid: m.rid, cx: c.w, cy: c.h, x: c.x ?? r.x0, y: c.y ?? r.y0, page: true, id: conv.imgId++, name: v.band });
    }
    const a = lines[0], z = lines.at(-1);
    v.dist = !a ? 20 : v.band === 'header' ? Math.max(6, a.y - Math.min(a.size * 1.2) * 0.8) : Math.max(6, v.h - z.y - z.size * 0.24);
  }
}

const fmt = (f, body) => ({
  font: f.font || body.family, size: f.size, b: !!f.b, i: !!f.i, ...(f.sc ? { sc: true } : {}), color: f.color || '000000',
});

function segRuns(s, body) {
  const field = (instr, shown, f) => ({ t: 'field', instr, f, runs: [{ t: 'text', text: shown, f }] });
  const out = [];
  if (s.mark) {
    // (the page's number, when it shares the piece, stays on its side)
    const m = s.mark, f = { ...fmt(s.spans.find((x) => /\p{L}/u.test(x.text))?.f || s.spans[0].f, body), ...(m.upper ? { caps: true } : {}) };
    const all = s.text1.replace(/\u0001/g, ' ').trim(), lead = all.slice(0, m.lead.length), t = all.slice(lead.length).trim(), sw = m.last ? ' \\l' : '';
    const num = m.apart ? ((lead ? /^\S+/ : /^\S*\d\S*|^\p{L}+\s\S+/u).exec(t) || [''])[0].replace(/[.:]$/, '') : '';
    if (lead) out.push({ t: 'text', text: `${lead} `, f });
    if (m.apart) out.push(field(`STYLEREF "Section Number ${m.level}"${sw}`, num, f), { t: 'text', text: `${m.sep} `, f });
    out.push(field(`STYLEREF "Section Title ${m.level}"${sw}`, t.slice(num.length).replace(/^[\s.:–—-]+/, ''), f));
    const page = s.fields.find((x) => x.instr === 'PAGE');
    if (page) { const n = field('PAGE', s.text.slice(page.at, page.at + page.len), f), gap = { t: 'text', text: '  ', f }; if (page.at < 2) out.unshift(n, gap); else out.push(gap, n); }
    return out;
  }
  let at = 0;
  for (const x of s.spans) {
    let text = x.text;
    const f = fmt(x.f, body);
    for (const d of s.fields.filter((d) => d.at >= at && d.at < at + x.text.length).sort((a, b) => a.at - b.at)) {
      const k = d.at - (at + x.text.length - text.length);
      if (k > 0) out.push({ t: 'text', text: text.slice(0, k), f });
      out.push(field(d.instr, text.slice(k, k + d.len), f));
      text = text.slice(k + d.len);
    }
    if (text) out.push({ t: 'text', text, f });
    at += x.text.length;
  }
  return out;
}
