/* The document's design, measured on its own PDF (pdf-probe.js lines).
 *
 * Page and text block, body font and size, line pitch, paragraph indent and
 * spacing, page-number position, and the look of every element the converter
 * asks about (a heading, a caption, the title…), found by its text. */

const squash = (s) => String(s).normalize('NFKC').replace(/\s+/g, '').toLowerCase();
const round = (v, q = 0.5) => Math.round(v / q) * q;

function mode(values, q = 0.5) {
  const by = new Map();
  for (const v of values) { const k = round(v, q); by.set(k, (by.get(k) || 0) + 1); }
  let best = null, n = -1;
  for (const [k, c] of by) if (c > n || (c === n && k < best)) { best = k; n = c; }
  return best;
}
const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

export class PdfIndex {
  constructor(probe) {
    this.pages = probe.pages;
    this.lines = probe.pages.flatMap((p) => p.lines);
    // a contents line: dot leaders up to a page number
    this.lines.forEach((l, i) => { l.i = i; l.key = squash(l.text); l.leader = /(?:\.\s?){4,}\s*[\divxlcIVXLC]+\s*$/.test(l.text); });
    this.cursor = 0;
    this.measureBody();
  }

  measureBody() {
    const chars = new Map();
    for (const l of this.lines) for (const it of l.items) {
      if (it.font.bold || it.font.italic || it.font.mono || /Math/.test(it.font.family)) continue;
      const k = `${it.font.family}|${it.size}`;
      chars.set(k, (chars.get(k) || 0) + it.str.length);
    }
    const top = [...chars].sort((a, b) => b[1] - a[1])[0];
    const [family, size] = top ? [top[0].split('|')[0], +top[0].split('|')[1]] : ['Latin Modern Roman', 10];
    this.body = { family, size };
    const isBody = (l) => Math.abs(l.size - size) < 0.3 && l.items.some((i) => i.font.family === family);
    this.isBody = isBody;
    const body = this.lines.filter(isBody);
    const long = body.filter((l) => l.text.length > 50);
    const left = mode(long.map((l) => l.x0), 0.5) ?? 72;
    const right = mode(long.map((l) => l.x1), 0.5) ?? (this.pages[0]?.w || 595) - 72;
    // line pitch: consecutive body lines of one paragraph
    const gaps = [];
    for (let i = 1; i < this.lines.length; i++) {
      const a = this.lines[i - 1], b = this.lines[i];
      if (a.page === b.page && isBody(a) && isBody(b)) {
        const g = b.y - a.y;
        if (g > size * 0.9 && g < size * 1.8) gaps.push(g);
      }
    }
    const pitch = mode(gaps, 0.05) ?? size * 1.2;
    // paragraph starts: a body line after a body line that ended short (the end of a paragraph)
    const starts = [];
    for (let i = 1; i < this.lines.length; i++) {
      const a = this.lines[i - 1], b = this.lines[i];
      if (a.page !== b.page || !isBody(a) || !isBody(b)) continue;
      if (a.x1 > right - 15 || b.x1 < right - 2) continue; // a must end short, b must be a full line
      if (Math.abs(a.x0 - left) > 40) continue; // not inside a list or a quote
      if (b.y - a.y > pitch * 2.2) continue; // a float, a heading or a display in between
      starts.push({ a, b, d: b.x0 - left, gap: b.y - a.y });
    }
    // paragraph indent: most paragraph starts sit a little right of the margin
    const ind = starts.filter((x) => x.d > 3 && x.d < 40).map((x) => x.d);
    const flush = starts.filter((x) => Math.abs(x.d) <= 1).length;
    const indent = ind.length >= Math.max(1, flush) ? mode(ind, 0.5) : 0;
    // space between paragraphs: what the gap at a paragraph start adds to the line pitch
    const extra = starts.filter((x) => (indent ? Math.abs(x.d - indent) < 1.5 : Math.abs(x.d) <= 1)).map((x) => Math.max(0, x.gap - pitch));
    const parskip = extra.length >= 3 || (indent && extra.length) ? Math.max(0, median(extra)) : 0;
    // top and bottom of the text block, on pages with a full body
    const firsts = [], lasts = [];
    for (const p of this.pages) {
      const bl = p.lines.filter(isBody);
      if (bl.length < 5) continue;
      firsts.push(bl[0].y);
      lasts.push(bl[bl.length - 1].y);
    }
    const w = this.pages[0]?.w || 595.28, h = this.pages[0]?.h || 841.89;
    const firstBase = mode(firsts, 1) ?? 72 + size;
    const lastBase = lasts.length ? [...lasts].sort((a, b) => a - b)[Math.floor(lasts.length * 0.9)] : h - 72;
    this.geometry = {
      w, h, left, right, textWidth: right - left,
      top: Math.max(18, firstBase - pitch * 0.8),
      bottom: Math.max(18, h - lastBase - pitch * 0.25),
    };
    this.para = { pitch, indent, parskip };
    this.pageNumber = this.findPageNumbers();
    this.twoColumn = this.detectColumns(long);
  }

  /** Page numbers: a line near the bottom (or top) that is just the page's number. */
  findPageNumbers() {
    const hits = [];
    this.pages.forEach((p, idx) => {
      for (const l of p.lines) {
        if (!/^([0-9]+|[ivxlcdm]+)$/i.test(l.text)) continue;
        // not a footnote mark (small, raised)
        if (l.size < this.body.size * 0.7) continue;
        const atBottom = l.y > p.h * 0.85, atTop = l.y < p.h * 0.12;
        if (!atBottom && !atTop) continue;
        hits.push({ l, atBottom, page: idx + 1, num: l.text });
      }
    });
    if (hits.length < Math.max(1, this.pages.length * 0.3)) return null;
    const bottom = hits.filter((h) => h.atBottom).length >= hits.length / 2;
    // the number sits at the same height on every page
    const ys = hits.filter((h) => h.atBottom === bottom).map((h) => h.l.y);
    const yMode = mode(ys, 2);
    const use = hits.filter((h) => h.atBottom === bottom && Math.abs(h.l.y - yMode) < 3);
    if (!use.length) return null;
    const { left, right } = this.geometry;
    const mid = (left + right) / 2;
    const aligns = use.map((h) => {
      const c = (h.l.x0 + h.l.x1) / 2;
      if (Math.abs(c - mid) < 8) return 'center';
      return c > mid ? 'right' : 'left';
    });
    const align = mode(aligns.map((a) => ({ center: 0, left: 1, right: 2 }[a])), 1);
    const it = use[0].l.items[0];
    const roman = /^[ivxlcdm]+$/i.test(use[0].num);
    // outer alignment (book style): odd pages right, even left
    const outer = new Set(use.map((h) => `${h.page % 2}:${aligns[use.indexOf(h)]}`)).size === 2 && aligns.includes('left') && aligns.includes('right');
    return {
      bottom, align: outer ? 'outside' : ['center', 'left', 'right'][align],
      y: median(use.map((h) => h.l.y)), size: it.size, family: it.font.family, roman,
      firstPage: use.some((h) => h.page === 1),
      // what each page prints: page → "3" / "iv"
      pages: Object.fromEntries(use.map((h) => [h.page, h.num])),
    };
  }

  /** The running header: text above the text block that comes back, the same
   *  (numbers aside), on many pages. → { page, lines, y0, y1, firstPage } | null */
  runningHeader(exclude = new Set()) {
    const g = this.geometry;
    const by = new Map();
    for (const l of this.lines) {
      if (!(l.y < g.top - 2) || exclude.has(l) || /^\s*([0-9]+|[ivxlcdm]+)\s*$/i.test(l.text)) continue;
      const k = `${Math.round(l.y)}|${l.key.replace(/\d+/g, '#')}`;
      if (!by.has(k)) by.set(k, []);
      by.get(k).push(l);
    }
    const ranked = [...by.values()].map((ls) => ({ ls, pages: new Set(ls.map((l) => l.page)) })).sort((a, b) => b.pages.size - a.pages.size);
    const best = ranked[0];
    if (!best || best.pages.size < Math.max(2, this.pages.length * 0.3)) return null;
    // the header on a page that has it: all its lines up there, in order
    const page = mode([...best.pages], 0.5);
    const lines = this.pages[page - 1].lines.filter((l) => l.y < g.top - 2 && !/^\s*([0-9]+|[ivxlcdm]+)\s*$/i.test(l.text) && ranked.some((r) => r.pages.size >= best.pages.size * 0.6 && r.ls.includes(l)));
    if (!lines.length) return null;
    const y0 = Math.min(...lines.map((l) => l.y - l.size));
    const y1 = Math.max(...lines.map((l) => l.y + l.size * 0.3));
    return { page, lines, y0, y1, firstPage: best.pages.has(1) };
  }

  detectColumns(long) {
    const { left, right } = this.geometry;
    const half = (right - left) / 2;
    const narrow = this.lines.filter((l) => this.isBody(l) && l.x1 - l.x0 < half && l.x1 - l.x0 > half * 0.8);
    if (narrow.length < long.length || narrow.length < 20) return null;
    const rightCol = narrow.filter((l) => l.x0 > left + half);
    if (rightCol.length < narrow.length * 0.3) return null;
    const gap = mode(rightCol.map((l) => l.x0), 0.5) - (mode(narrow.filter((l) => l.x0 < left + half).map((l) => l.x1), 0.5));
    return { count: 2, gap: Math.max(6, gap || 20) };
  }

  /** The line where `text` starts (its first 30 characters), searched from the
   *  reading cursor first so repeated texts match in order. */
  find(text, { move = true, from = null, toc = false, accept = null } = {}) {
    const key = squash(text).slice(0, 30);
    if (key.length < 2) return null;
    const start = from ?? this.cursor;
    const scan = (a, b, test) => {
      for (let i = a; i < b; i++) {
        const l = this.lines[i];
        // the text itself, not its entry in a contents list
        if (!toc && l.leader) continue;
        const at = l.key.indexOf(key);
        // or the start runs over into the next line
        if (at >= 0) { const h = { line: l, at, key }; if (!test || test(h)) return h; continue; }
        if (key.length > 8 && i + 1 < this.lines.length) {
          const two = l.key + this.lines[i + 1].key;
          const at2 = two.indexOf(key);
          if (at2 >= 0 && at2 < l.key.length) { const h = { line: l, at: at2, key }; if (!test || test(h)) return h; }
        }
      }
      return null;
    };
    // `accept` tells the right line from a look-alike (a heading's title that is
    // also a word of a caption printed before it); without one, the first match
    const hit = (accept && (scan(start, this.lines.length, accept) || scan(0, start, accept)))
      || scan(start, this.lines.length) || scan(0, start);
    if (hit && move) this.cursor = hit.line.i + 1;
    return hit;
  }

  /** The text of the line in front of `text` on its line ("Figura 3:", "2.1"). */
  prefixOf(hit) {
    if (!hit) return '';
    const line = hit.line;
    // walk the original text until `at` squashed characters have passed
    let n = 0, i = 0;
    const t = line.text.normalize('NFKC');
    while (i < t.length && n < hit.at) { if (!/\s/.test(t[i])) n++; i++; }
    return t.slice(0, i).trim();
  }

  /** Look of the line found for `text`: font, size, colour, alignment and spacing. */
  styleAt(hit) {
    if (!hit) return null;
    const l = hit.line;
    // the item where the text starts carries its face
    let n = 0, item = l.items[0];
    for (const it of l.items) { const k = squash(it.str).length; if (n + k > hit.at) { item = it; break; } n += k; }
    const { left, right } = this.geometry;
    const mid = (left + right) / 2, c = (l.x0 + l.x1) / 2;
    let align = 'left';
    if (Math.abs(c - mid) < 4 && l.x0 > left + 4) align = 'center';
    else if (Math.abs(l.x1 - right) < 2 && l.x0 > left + 30) align = 'right';
    else if (Math.abs(l.x1 - right) < 2 && Math.abs(l.x0 - left) < 2) align = 'both';
    const prev = this.lines[l.i - 1], next = this.lines[l.i + 1];
    const before = prev && prev.page === l.page ? l.y - prev.y : null;
    const after = next && next.page === l.page ? next.y - l.y : null;
    const atTop = !prev || prev.page !== l.page || this.isHeader(prev);
    return {
      family: item.font.family, size: item.size, bold: item.font.bold, italic: item.font.italic,
      smallCaps: item.font.smallCaps, mono: item.font.mono, color: item.fill, bg: item.bg || null,
      align, x0: l.x0 - left, before, after, atTop, page: l.page, y: l.y, line: l,
      upper: /\p{L}/u.test(l.text) && l.text === l.text.toUpperCase(),
    };
  }

  isHeader(l) {
    const p = this.pages[l.page - 1];
    return l.y < (this.geometry.top + this.para.pitch * 0.2) - 2 || (p && l.y > p.h - this.geometry.bottom + 4);
  }

  /** Most common math font (for Word's equations). */
  mathFamily() {
    const by = new Map();
    for (const l of this.lines) for (const it of l.items) if (/Math|STIX.*Math|XITS ?Math|Cambria Math/i.test(it.font.family)) by.set(it.font.family, (by.get(it.font.family) || 0) + it.str.length);
    const top = [...by].sort((a, b) => b[1] - a[1])[0];
    return top ? top[0] : null;
  }
}

/** Combine the looks measured for several samples of one role. */
export function combineStyles(list) {
  const s = list.filter(Boolean);
  if (!s.length) return null;
  const pick = (k) => {
    const by = new Map();
    for (const x of s) by.set(x[k], (by.get(x[k]) || 0) + 1);
    return [...by].sort((a, b) => b[1] - a[1])[0][0];
  };
  return {
    family: pick('family'), size: pick('size'), bold: pick('bold'), italic: pick('italic'), smallCaps: pick('smallCaps'),
    mono: pick('mono'), color: pick('color'), bg: pick('bg'), align: pick('align'), upper: pick('upper'),
    before: median(s.filter((x) => !x.atTop && x.before != null).map((x) => x.before)),
    after: median(s.filter((x) => x.after != null).map((x) => x.after)),
    atTop: s.filter((x) => x.atTop).length > s.length / 2,
    x0: median(s.map((x) => x.x0)),
  };
}

/** x (from the left margin) where the text found by `hit` starts on its line. */
PdfIndex.prototype.xAt = function xAt(hit) {
  if (!hit) return null;
  let n = 0;
  for (const it of hit.line.items) {
    const k = squash(it.str).length;
    if (n + k > hit.at) {
      // inside this item: proportional position
      const frac = k ? (hit.at - n) / k : 0;
      return it.x + it.w * frac - this.geometry.left;
    }
    n += k;
  }
  return hit.line.x0 - this.geometry.left;
};
