/* The Word style sheet, from what the PDF showed (measure.js) and what the
 * converter met (conv.measured): every style carries the font, size, weight,
 * colour, alignment and spacing its LaTeX counterpart had on paper. Nothing
 * is a fixed template: a style with no sample falls back to the body text,
 * or to LaTeX's standard look scaled to the body size. */
import { combineStyles } from './measure.js';

const LEVEL = { part: -1, chapter: 0, section: 1, subsection: 2, subsubsection: 3, paragraph: 4, subparagraph: 5 };
// LaTeX's standard heading sizes relative to \normalsize (article/report/book)
const STD_SIZE = { part: 2.07, chapter: 2.07, section: 1.44, subsection: 1.2, subsubsection: 1, paragraph: 1, subparagraph: 1 };

/** Run properties from a measured look (only what differs from `base`). */
function fontOf(m, base) {
  const f = {};
  if (!m) return f;
  if (m.family && m.family !== base.family) f.font = m.family;
  if (m.size && Math.abs(m.size - base.size) > 0.2) f.size = m.size;
  if ((m.family || base.family) === 'Latin Modern Roman' && base.stretch) f.w = base.stretch(m.size || base.size);
  f.b = !!m.bold;
  f.i = !!m.italic;
  if (m.smallCaps) f.sc = true;
  if (m.upper) f.caps = true;
  if (m.color && !/^#?0{6}$/i.test(m.color)) f.color = m.color;
  // light text on a painted box (a white number on a coloured square): the box as shading
  if (m.bg) { f.highlight = m.bg; f.border = { color: m.bg, sz: 24, space: 0 }; }
  return f;
}

/** A contents level's layout as the PDF set it: where the number and the
 *  title start, and the page number at the right margin (with dots or not). */
function tocLayout(st, lay) {
  if (!lay) return;
  st.p.ind = { left: lay.titleX, hanging: Math.max(0, lay.titleX - lay.numX), firstLine: undefined };
  st.p.tabs = [{ val: 'left', pos: lay.titleX }, { val: 'right', pos: lay.right, leader: lay.dots ? 'dot' : undefined }];
}

/** Space before/after from baseline distances (pt). */
function spacingOf(m, pitch, size, parskip = 0) {
  const s = {};
  if (!m) return s;
  const h = Math.max(pitch, (size || pitch / 1.2) * 1.2);
  // a gap far larger than a heading's is a float or a page top above it, not spacing
  if (m.before != null && m.before < h * 5) s.before = Math.max(0, Math.round((m.before - pitch * 0.2 - h * 0.8 - parskip) * 2) / 2);
  else if (m.atTop && m.topGap > 3 && m.topGap < 300) s.before = Math.round(m.topGap * 2) / 2;
  if (m.after != null && m.after < pitch * 5) s.after = Math.max(0, Math.round((m.after - h * 0.2 - pitch * 0.8) * 2) / 2);
  return s;
}

/** Every paragraph style states its typeface and size outright (what it
 *  inherits, resolved): Word's «Modify Style» then shows the real values,
 *  not a blank that means «whatever the defaults say». */
function explicitFonts(list, body) {
  const by = new Map(list.map((s) => [s.id, s]));
  const get = (s, k, seen = 0) => (s.f && s.f[k] != null ? s.f[k] : s.basedOn && by.has(s.basedOn) && seen < 9 ? get(by.get(s.basedOn), k, seen + 1) : undefined);
  const out = list.map((s) => (s.type && s.type !== 'paragraph' ? null : { font: get(s, 'font') || body.family, size: get(s, 'size') || body.size }));
  list.forEach((s, i) => { if (out[i]) s.f = { ...s.f, ...out[i] }; });
}

/** Text styles keep LaTeX's line pitch EXACTLY. «At least» lets Word fall
 *  back on the font's own line height, and many TeX fonts carry a tall one
 *  (Latin Modern: 1.42 em, so 15.6 pt lines for an 11 pt body that LaTeX
 *  sets at 13.6). A paragraph holding maths, an image or a larger letter is
 *  switched back to «at least» where it is written (ooxml.js), so nothing
 *  is ever clipped. Returns {styleId: line} for every style that ends up
 *  exact, its own or inherited. */
const EXACT = /^(Normal|Heading\d|ChapterLabel|PartLabel|Title|Subtitle|Author|Date|AbstractTitle|TOCHeading|FootnoteText|Bibliography|Abstract|Caption|TableCaption|SubCaption|TOC\d|TableofFigures|TableText|Code)$/;
function exactLines(list) {
  for (const s of list) {
    const sp = s.p && s.p.spacing;
    if (EXACT.test(s.id) && sp && sp.line && sp.line >= (s.f.size || 0) * 0.95) sp.rule = 'exact';
  }
  const by = new Map(list.map((s) => [s.id, s]));
  const line = (s, n = 0) => (s.p && s.p.spacing && s.p.spacing.line != null ? (s.p.spacing.rule === 'exact' ? s.p.spacing.line : null) : s.basedOn && by.has(s.basedOn) && n < 9 ? line(by.get(s.basedOn), n + 1) : null);
  const out = {};
  for (const s of list) if (!s.type || s.type === 'paragraph') { const l = line(s); if (l) out[s.id] = l; }
  return out;
}

export function buildStyles(conv, pdf) {
  const body = { family: conv.bodyFamily, size: conv.bodySize, stretch: pdf ? (size) => pdf.stretchOf(size) : null };
  const pitch = conv.para.pitch;
  const M = (k) => combineStyles(conv.measured[k] || []);
  const list = [];
  const add = (id, name, o = {}) => list.push({ id, name, basedOn: o.basedOn ?? (id === 'Normal' ? undefined : 'Normal'), next: o.next, f: o.f || {}, p: o.p || {}, type: o.type, ui: o.ui, def: o.def, q: o.q, custom: o.custom });
  const look = (m, extra = {}) => {
    const f = fontOf(m, body);
    const size = m?.size || body.size;
    const sp = spacingOf(m, pitch, size, conv.para.parskip || 0);
    const p = { spacing: { ...sp, line: Math.max(pitch, size * 1.2), rule: 'atLeast' }, ind: { left: 0, firstLine: 0 } };
    if (m?.align && m.align !== 'both') p.jc = m.align === 'right' ? 'right' : m.align === 'center' ? 'center' : 'left';
    else p.jc = 'left';
    if (m && m.x0 > 3 && m.align === 'left') p.ind.left = Math.round(m.x0 * 2) / 2;
    return { f: { ...f, ...(extra.f || {}) }, p: { ...p, ...(extra.p || {}) } };
  };

  // Normal: the body text
  add('Normal', 'Normal', {
    def: true, ui: 0, f: conv.bodyFamily === 'Latin Modern Roman' && pdf ? { w: pdf.stretchOf(conv.bodySize) } : {},
    p: { jc: 'both', spacing: { after: conv.para.parskip || 0, line: pitch, rule: 'atLeast' }, ind: { firstLine: conv.para.indent || 0 } },
  });

  // headings, in the levels this document uses
  const kinds = Object.keys(LEVEL).filter((k) => conv.usedHeadings.has(k));
  for (const kind of kinds) {
    const lvl = conv.wordLevel(kind);
    const m = M(`h:${kind}`) || { family: body.family, size: Math.round(body.size * STD_SIZE[kind] * 10) / 10, bold: LEVEL[kind] < 4, before: pitch * 2.5, after: pitch * 1.5 };
    const st = look(m, { p: { keepNext: true, keepLines: true, outline: lvl - 1 } });
    if (kind === 'paragraph' || kind === 'subparagraph') st.p.spacing.after = 0;
    // chapters start a page; with a «Chapter 1» line above, that line breaks the page
    const opens = (kind === 'chapter' || kind === 'part') && (m.atTop || m.opens || !conv.measured[`h:${kind}`]);
    const label = kind === 'part' ? 'partLabel' : 'chapterLabel';
    if (opens && !conv.measured[label]) st.p.pageBreakBefore = true;
    if (opens && conv.measured[label]) (conv.labelBreak ||= {})[label] = true;
    // two kinds on one level (a \part in an article lands on Heading1 with
    // \section): one style per id, the kind that truly sits there wins
    const at = list.findIndex((x) => x.id === `Heading${lvl}`);
    if (at >= 0) { if (lvl === LEVEL[kind] - (conv.hasParts ? -1 : conv.hasChapters ? 0 : 1) + 1) list.splice(at, 1); else continue; }
    add(`Heading${lvl}`, `heading ${lvl}`, { ...st, next: 'Normal', ui: 9 });
  }
  // the levels this document does not use, too: Word's Styles pane then holds
  // every heading, ready for whoever goes on writing in Word
  for (let lvl = 1; lvl <= 6; lvl++) {
    if (list.some((x) => x.id === `Heading${lvl}`)) continue;
    const kind = Object.keys(LEVEL).find((k) => conv.wordLevel(k) === lvl && LEVEL[k] >= 0) || 'subparagraph';
    const m = M(`h:${kind}`) || { family: body.family, size: Math.round(body.size * STD_SIZE[kind] * 10) / 10, bold: LEVEL[kind] < 4, before: pitch * 2.5, after: pitch * 1.5 };
    const st = look(m, { p: { keepNext: true, keepLines: true, outline: lvl - 1 } });
    if (LEVEL[kind] >= 4) st.p.spacing.after = 0;
    add(`Heading${lvl}`, `heading ${lvl}`, { ...st, next: 'Normal', ui: 9 });
  }
  // in level order, as Word lists them
  const hs = list.filter((x) => /^Heading\d$/.test(x.id)).sort((a, b) => a.id.localeCompare(b.id));
  list.splice(1, list.length - 1, ...hs, ...list.slice(1).filter((x) => !/^Heading\d$/.test(x.id)));
  for (const [k, id, name] of [['chapterLabel', 'ChapterLabel', 'Chapter Label'], ['partLabel', 'PartLabel', 'Part Label']]) {
    if (conv.measured[k]) add(id, name, { ...look(M(k), { p: { keepNext: true, pageBreakBefore: !!conv.labelBreak?.[k] } }), custom: true, next: 'Normal' });
  }

  // title block
  const big = (k, size, extra) => look(M(k) || { family: body.family, size, align: 'center' }, extra);
  add('Title', 'Title', { ...big('title', body.size * 1.728), next: 'Normal', ui: 10 });
  add('Subtitle', 'Subtitle', { ...big('subtitle', body.size * 1.2), next: 'Normal', ui: 11 });
  add('Author', 'Author', { ...big('author', body.size * 1.2), custom: true });
  add('Date', 'Date', { ...big('date', body.size * 1.2) });
  const abs = M('abstract');
  const absSt = look(abs || { family: body.family, size: body.size * 0.9, align: 'both' });
  absSt.p.jc = abs?.align === 'both' || !abs ? 'both' : absSt.p.jc;
  if (abs && abs.x0 > 3) { absSt.p.ind = { left: abs.x0, right: abs.x0, firstLine: conv.para.indent || 0 }; }
  add('Abstract', 'Abstract', { ...absSt, custom: true });
  add('AbstractTitle', 'Abstract Title', { ...look(M('abstractTitle') || { family: body.family, size: body.size * 0.9, bold: true, align: 'center' }, { p: { keepNext: true } }), custom: true });

  // captions (Word's own names, so its "Insert Caption" and lists find them)
  const cap = M('caption');
  const capSt = look(cap || { family: body.family, size: body.size, align: 'center' });
  capSt.f.b = false; capSt.f.i = false; // the label carries its own face
  // above a caption sits the figure: LaTeX's \abovecaptionskip (10 pt), not a measured line gap
  capSt.p.spacing.before = Math.min(capSt.p.spacing.before ?? 10, 10);
  capSt.p.spacing.after = Math.min(capSt.p.spacing.after ?? pitch / 2, pitch);
  add('Caption', 'caption', { ...capSt, ui: 35 });
  const tcap = M('tcaption');
  const tcapSt = tcap ? look(tcap) : JSON.parse(JSON.stringify(capSt));
  tcapSt.f.b = false; tcapSt.f.i = false;
  tcapSt.p.keepNext = true;
  tcapSt.p.spacing.before = Math.min(tcapSt.p.spacing.before ?? pitch / 2, pitch);
  tcapSt.p.spacing.after = Math.min(tcapSt.p.spacing.after ?? 4, 10);
  add('TableCaption', 'Table Caption', { ...tcapSt, basedOn: 'Caption', custom: true });
  add('SubCaption', 'Subcaption', { ...look(M('subcaption') || { family: body.family, size: body.size * 0.9, align: 'center' }), basedOn: 'Caption', custom: true });
  add('Figure', 'Figure', { p: { jc: 'center', keepNext: true, spacing: { before: pitch / 2, after: pitch / 4 }, ind: { firstLine: 0 } }, custom: true });

  // notes
  // \footnotesize of the class (9 pt under an 11 pt body), scaled to the body
  const fz = conv.sizes && conv.sizes.footnotesize ? conv.sizes.footnotesize * body.size / conv.sizes.normalsize : body.size * 0.8;
  const fsize = conv.styles?.footnote?.size || Math.round(fz * 10) / 10;
  add('FootnoteText', 'footnote text', { f: { size: fsize }, p: { jc: 'both', spacing: { line: fsize * 1.2, rule: 'atLeast', after: 0 }, ind: { firstLine: 0 } }, ui: 99 });
  list.push({ id: 'FootnoteReference', name: 'footnote reference', type: 'character', f: { va: 'superscript' }, ui: 99 });

  // contents lists
  const ct = M('contentsTitle');
  add('TOCHeading', 'TOC Heading', { ...look(ct || M('h:chapter') || M('h:section') || { size: body.size * 1.44, bold: true }, { p: { keepNext: true, pageBreakBefore: !!(ct && ct.atTop) } }), next: 'Normal', ui: 39 });
  for (let lvl = 1; lvl <= 6; lvl++) {
    const m = M(`toctoc${lvl}`);
    const st = look(m || { family: body.family, size: body.size, bold: lvl === 1 && conv.hasChapters });
    st.p.spacing = { before: m?.before != null ? Math.max(0, st.p.spacing.before + (conv.para.parskip || 0)) : lvl === 1 ? pitch / 2 : 0, after: 0, line: pitch, rule: 'atLeast' };
    if (!m || !(m.x0 > 3)) st.p.ind = { left: (lvl - 1) * (conv.para.indent || 15) };
    tocLayout(st, (conv.tocLayout || {})[`TOC${lvl}`]);
    add(`TOC${lvl}`, `toc ${lvl}`, { ...st, next: 'Normal', ui: 39 });
  }
  const tof = M('toclof1') || M('toclot1');
  const tofSt = look(tof || { family: body.family, size: body.size });
  tofSt.p.spacing = { before: 0, after: 0, line: pitch, rule: 'atLeast' };
  tocLayout(tofSt, (conv.tocLayout || {}).TableofFigures);
  add('TableofFigures', 'table of figures', { ...tofSt, next: 'Normal', ui: 99 });

  // bibliography, code, quotes, tables, maths, lists
  add('Bibliography', 'Bibliography', { p: { jc: 'both', spacing: { after: conv.para.parskip || pitch / 4, line: pitch, rule: 'atLeast' }, ind: { firstLine: 0 } }, ui: 37 });
  const mc = M('code');
  const codeSize = mc?.size || body.size * 0.9;
  const mid = [...(conv.codeSpace || [])].sort((a, b) => a - b)[(conv.codeSpace?.length || 0) >> 1], codeSpace = Math.abs(mid) > 0.1 && Math.abs(mid) < 2 ? { spacing: mid } : {};
  const codeLine = [...(conv.codePitch || [])].sort((a, b) => a - b)[(conv.codePitch?.length || 0) >> 1];
  add('Code', 'Code', { f: { font: mc?.family || conv.faces.mono, size: codeSize, ...codeSpace }, p: { jc: 'left', spacing: { before: 0, after: 0, line: codeLine || codeSize * 1.2, rule: 'atLeast' }, ind: { firstLine: 0 } }, custom: true });
  add('Quote', 'Quote', { p: { jc: 'both', spacing: { before: pitch / 2, after: pitch / 2 }, ind: { left: 25, right: 25, firstLine: 0 } }, ui: 29 });
  add('TableText', 'Table Text', { p: { jc: 'left', spacing: { before: 0, after: 0, line: conv.linePitch(body.size, 1), rule: 'atLeast' }, ind: { firstLine: 0 } }, custom: true });
  add('Equation', 'Equation', { p: { jc: 'center', spacing: { before: pitch / 2, after: pitch / 2 }, ind: { firstLine: 0 } }, custom: true });
  add('ListParagraph', 'List Paragraph', { p: { jc: 'both', spacing: { after: 0 }, ind: { firstLine: 0 } }, ui: 34 });
  add('Footer', 'footer', { p: { jc: 'center', ind: { firstLine: 0 } }, ui: 99 });
  add('Header', 'header', { p: { jc: 'left', ind: { firstLine: 0 }, spacing: { before: 0, after: 0 } }, ui: 99 });
  // what a header's STYLEREF fields read (bands.js)
  for (const level of new Set((conv.marks || []).map((m) => m.level))) for (const [id, name] of [['MarkTitle', 'Section Title'], ['MarkNumber', 'Section Number']]) list.push({ id: `${id}${level}`, name: `${name} ${level}`, type: 'character', f: {}, ui: 99, custom: true });
  list.push({ id: 'Hyperlink', name: 'Hyperlink', type: 'character', f: {}, ui: 99 });
  list.push({ id: 'Strong', name: 'Strong', type: 'character', f: { b: true }, ui: 22 });
  list.push({ id: 'Emphasis', name: 'Emphasis', type: 'character', f: { i: true }, ui: 20 });
  explicitFonts(list, body);
  return { body, lang: conv.wordLang, list, exact: exactLines(list) };
}
