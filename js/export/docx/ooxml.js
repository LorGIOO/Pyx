/* The document model → the parts of a .docx (WordprocessingML).
 *
 * Model (built by convert.js):
 *   block  { t:'p', style, pPr, runs } | { t:'table', … } | { t:'raw', xml }
 *   run    { t:'text', text, f } | { t:'math', xml } | { t:'tab' } | { t:'br' }
 *          | { t:'page' } | { t:'note', id } | { t:'bm', name, id, end }
 *          | { t:'field', instr, runs, f } | { t:'link', anchor|rid, runs }
 *          | { t:'img', rid, cx, cy, id, name } | { t:'raw', xml }
 * Lengths in the model are POINTS; this file converts them (twips = pt·20,
 * half-points = pt·2, EMU = pt·12700). */
import { esc } from './xml.js';
import { zipFiles } from './zip.js';

const tw = (pt) => Math.round(pt * 20);
const hp = (pt) => Math.max(2, Math.round(pt * 2));
const hex = (c) => String(c || '000000').replace('#', '').toUpperCase();

const NS = 'xmlns:wpc="http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:w10="urn:schemas-microsoft-com:office:word" xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" xmlns:wpg="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" mc:Ignorable="w14"';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/* ---------- simple maths as text ---------- */
const MATH_TEXT_FONT = 'Cambria Math';
/** OMML made only of runs, sub/superscripts and brackets → Word text runs in
 *  the maths' look (letters in italics, digits and \mathrm upright, real sub-
 *  and superscripts). Anything richer (fractions, roots, matrices) → null, and
 *  it stays a Word equation. */
export function ommlAsRuns(xml, f = {}, upright = false) {
  let s = String(xml || '').replace(/^\s*<m:oMath>|<\/m:oMath>\s*$/g, '');
  const out = [];
  const unesc = (t) => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  let other = false; // (more than numbers and upright letters)
  const run = (text, roman, va) => {
    // Word's maths: Latin and Greek letters in italics unless upright (\mathrm, \text, operators)
    for (const part of String(text).split(/([A-Za-z\u0370-\u03FF]+)/)) {
      if (!part) continue;
      const it = !roman && /^[A-Za-z\u0370-\u03FF]/.test(part);
      if (it || !/^[\p{L}\d\s.,%°·/()+−–\u00d7-]*$/u.test(part)) other = true;
      out.push(textRun(part, { ...(f || {}), ...(upright ? {} : { font: MATH_TEXT_FONT, i: it }), ...(va ? { va } : {}) }));
    }
  };
  // one level: m:r … m:r, or a script whose parts are only runs
  const runsOf = (frag, va) => {
    let rest = frag.trim();
    while (rest) {
      const m = /^<m:r>(?:<m:rPr>([\s\S]*?)<\/m:rPr>)?(?:<w:rPr>[\s\S]*?<\/w:rPr>)?<m:t[^>]*>([\s\S]*?)<\/m:t><\/m:r>/.exec(rest);
      if (!m) return false;
      run(unesc(m[2]), /m:sty m:val="p"|<m:nor\/>/.test(m[1] || ''), va);
      rest = rest.slice(m[0].length).trim();
    }
    return true;
  };
  const part = (tag, body) => { const m = new RegExp(`<m:${tag}>([\\s\\S]*?)<\\/m:${tag}>`).exec(body); return m ? m[1] : null; };
  while ((s = s.trim())) {
    let m;
    if ((m = /^<m:r>[\s\S]*?<\/m:r>/.exec(s))) { if (!runsOf(m[0])) return null; }
    else if ((m = /^<m:(sSub|sSup|sSubSup)>([\s\S]*?)<\/m:\1>/.exec(s))) {
      const body = m[2].replace(/^<m:s\w+Pr>[\s\S]*?<\/m:s\w+Pr>/, '');
      const e = part('e', body), sub = part('sub', body), sup = part('sup', body);
      if (e == null || /<m:(?!r>|rPr>|t[ >]|sty|nor)/.test(e + (sub || '') + (sup || ''))) return null;
      if (!runsOf(e)) return null;
      if (sub != null && !runsOf(sub, 'subscript')) return null;
      if (sup != null && !runsOf(sup, 'superscript')) return null;
    } else if ((m = /^<m:d>([\s\S]*?)<\/m:d>/.exec(s))) {
      const pr = /<m:dPr>([\s\S]*?)<\/m:dPr>/.exec(m[1]);
      const beg = pr && /<m:begChr m:val="([^"]*)"/.exec(pr[1]), end = pr && /<m:endChr m:val="([^"]*)"/.exec(pr[1]);
      const inner = m[1].replace(/<m:dPr>[\s\S]*?<\/m:dPr>/, '');
      const es = [...inner.matchAll(/<m:e>([\s\S]*?)<\/m:e>/g)];
      if (es.length !== 1 || /<m:(?!r>|rPr>|t[ >]|sty|nor)/.test(es[0][1])) return null;
      run(beg ? unesc(beg[1]) : '(', true);
      if (!runsOf(es[0][1])) return null;
      run(end ? unesc(end[1]) : ')', true);
    } else return null;
    s = s.slice(m[0].length);
  }
  return out.length && !(upright && other) ? out.join('') : null;
}

/* ---------- run properties ---------- */
export function rPr(f = {}) {
  if (!f) return '';
  const p = [];
  if (f.style) p.push(`<w:rStyle w:val="${esc(f.style)}"/>`);
  if (f.font) p.push(`<w:rFonts w:ascii="${esc(f.font)}" w:hAnsi="${esc(f.font)}" w:cs="${esc(f.font)}" w:eastAsia="${esc(f.font)}"/>`);
  if (f.b !== undefined) p.push(f.b ? '<w:b/><w:bCs/>' : '<w:b w:val="0"/><w:bCs w:val="0"/>');
  if (f.i !== undefined) p.push(f.i ? '<w:i/><w:iCs/>' : '<w:i w:val="0"/><w:iCs w:val="0"/>');
  if (f.caps) p.push('<w:caps/>');
  if (f.sc !== undefined) p.push(f.sc ? '<w:smallCaps/>' : '<w:smallCaps w:val="0"/>');
  if (f.s) p.push('<w:strike/>');
  if (f.vanish) p.push('<w:vanish/>');
  if (f.color) p.push(`<w:color w:val="${hex(f.color)}"/>`);
  if (f.spacing) p.push(`<w:spacing w:val="${tw(f.spacing)}"/>`);
  if (f.w && f.w !== 100) p.push(`<w:w w:val="${f.w}"/>`);
  if (f.size) p.push(`<w:sz w:val="${hp(f.size)}"/><w:szCs w:val="${hp(f.size)}"/>`);
  if (f.highlight) p.push(`<w:shd w:val="clear" w:color="auto" w:fill="${hex(f.highlight)}"/>`);
  if (f.u) p.push(`<w:u w:val="${f.u === true ? 'single' : f.u}"/>`);
  if (f.va) p.push(`<w:vertAlign w:val="${f.va}"/>`);
  if (f.border) {
    // a frame, or (with the fill's colour) the room a painted box leaves around its text
    const b = f.border === true ? {} : f.border;
    p.push(`<w:bdr w:val="single" w:sz="${b.sz || 4}" w:space="${b.space ?? 1}" w:color="${b.color ? hex(b.color) : '000000'}"/>`);
  }
  return p.length ? `<w:rPr>${p.join('')}</w:rPr>` : '';
}

/* ---------- paragraph properties ---------- */
function border(side, b) {
  if (!b) return '';
  return `<w:${side} w:val="${b.val || 'single'}" w:sz="${Math.max(2, Math.round((b.width || 0.4) * 8))}" w:space="${Math.round(b.space ?? 1)}" w:color="${hex(b.color)}"/>`;
}

export function pPr(style, p = {}, runsXml = '') {
  const x = [];
  if (style) x.push(`<w:pStyle w:val="${esc(style)}"/>`);
  if (p.keepNext) x.push('<w:keepNext/>');
  if (p.keepLines) x.push('<w:keepLines/>');
  if (p.pageBreakBefore) x.push('<w:pageBreakBefore/>');
  else if (p.pageBreakBefore === false && p.sectStart) x.push('<w:pageBreakBefore w:val="0"/>');
  if (p.frame) x.push(`<w:framePr w:dropCap="drop" w:lines="${p.frame}" w:wrap="around" w:vAnchor="text" w:hAnchor="text"/>`);
  if (p.numPr) x.push(`<w:numPr><w:ilvl w:val="${p.numPr.ilvl}"/><w:numId w:val="${p.numPr.numId}"/></w:numPr>`);
  if (p.border) x.push(`<w:pBdr>${['top', 'left', 'bottom', 'right'].map((s) => border(s, p.border[s])).join('')}</w:pBdr>`);
  if (p.shd) x.push(`<w:shd w:val="clear" w:color="auto" w:fill="${hex(p.shd)}"/>`);
  if (p.tabs && p.tabs.length) x.push(`<w:tabs>${p.tabs.map((t) => `<w:tab w:val="${t.val}"${t.leader ? ` w:leader="${t.leader}"` : ''} w:pos="${tw(t.pos)}"/>`).join('')}</w:tabs>`);
  if (p.spacing) {
    const s = p.spacing;
    const a = [];
    if (s.before != null) a.push(`w:before="${tw(Math.max(0, s.before))}"`);
    if (s.after != null) a.push(`w:after="${tw(Math.max(0, s.after))}"`);
    if (s.line != null) a.push(`w:line="${tw(s.line)}" w:lineRule="${s.rule || 'atLeast'}"`);
    if (s.auto != null) a.push(`w:line="${Math.round(s.auto * 240)}" w:lineRule="auto"`);
    if (a.length) x.push(`<w:spacing ${a.join(' ')}/>`);
  }
  if (p.ind) {
    const i = p.ind;
    const a = [];
    if (i.left != null) a.push(`w:left="${tw(i.left)}"`);
    if (i.right != null) a.push(`w:right="${tw(i.right)}"`);
    if (i.firstLine != null) a.push(`w:firstLine="${tw(i.firstLine)}"`);
    if (i.hanging != null) a.push(`${i.hanging < 0 ? `w:firstLine="${tw(-i.hanging)}` : `w:hanging="${tw(i.hanging)}`}"`);
    if (a.length) x.push(`<w:ind ${a.join(' ')}/>`);
  }
  if (p.jc) x.push(`<w:jc w:val="${p.jc}"/>`);
  if (p.outline != null) x.push(`<w:outlineLvl w:val="${p.outline}"/>`);
  if (p.rPr) x.push(p.rPr);
  if (p.sectPr) x.push(p.sectPr);
  return x.length ? `<w:pPr>${x.join('')}</w:pPr>` : '';
}

/* ---------- runs ---------- */
const textRun = (text, f) => {
  // a thin space (\\, or the one before a unit): half a fixed space, since
  // many fonts lack the character and Word would borrow one from another font
  if (/[\u2009\u202f]/.test(text)) return String(text).split(/([\u2009\u202f]+)/).filter(Boolean).map((s) => (/^[\u2009\u202f]/.test(s) ? textRun('\u00a0'.repeat(s.length), { ...f, w: 50 }) : textRun(s, f))).join('');
  // tabs and line breaks inside text become their own elements
  const parts = String(text).split(/(\t|\n)/);
  return `<w:r>${rPr(f)}${parts.map((s) => (s === '\t' ? '<w:tab/>' : s === '\n' ? '<w:br/>' : s ? `<w:t xml:space="preserve">${esc(s)}</w:t>` : '')).join('')}</w:r>`;
};

export function runsXml(runs, ctx) {
  let out = '';
  for (const r of runs) {
    switch (r.t) {
      case 'text': out += textRun(r.text, r.f); break;
      case 'math': {
        // in a table cell, simple maths (numbers, letters, scripts, units) is
        // written as text in the maths' typeface: Word shows it everywhere,
        // where an equation in a cell can come out blank
        // (a number with its unit is text anywhere, in the text's own letters)
        const t = ommlAsRuns(r.xml, r.f, true) ?? (ctx && ctx.inCell ? ommlAsRuns(r.xml, r.f) : null);
        out += t ?? r.xml;
        break;
      }
      case 'tab': out += `<w:r>${rPr(r.f)}<w:tab/></w:r>`; break;
      case 'br': out += r.page ? '<w:r><w:br w:type="page"/></w:r>' : '<w:r><w:br/></w:r>'; break;
      case 'page': out += '<w:r><w:br w:type="page"/></w:r>'; break;
      case 'col': out += '<w:r><w:br w:type="column"/></w:r>'; break;
      case 'note': out += `<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference${r.bare ? ' w:customMarkFollows="1"' : ''} w:id="${r.id}"/>${r.bare ? '<w:t></w:t>' : ''}</w:r>`; break;
      case 'bm': if (r.end ? !r.of || r.of.name : r.name) out += r.end ? `<w:bookmarkEnd w:id="${r.id}"/>` : `<w:bookmarkStart w:id="${r.id}" w:name="${esc(r.name)}"/>`; break;
      case 'field':
        out += `<w:r>${rPr(r.f)}<w:fldChar w:fldCharType="begin"${r.dirty ? ' w:dirty="true"' : ''}/></w:r><w:r>${rPr(r.f)}<w:instrText xml:space="preserve"> ${esc(r.instr)} </w:instrText></w:r><w:r>${rPr(r.f)}<w:fldChar w:fldCharType="separate"/></w:r>${runsXml(r.runs || [], ctx)}<w:r>${rPr(r.f)}<w:fldChar w:fldCharType="end"/></w:r>`;
        break;
      case 'link':
        out += r.anchor
          ? `<w:hyperlink w:anchor="${esc(r.anchor)}" w:history="1">${runsXml(r.runs, ctx)}</w:hyperlink>`
          : `<w:hyperlink r:id="${r.rid}" w:history="1">${runsXml(r.runs, ctx)}</w:hyperlink>`;
        break;
      case 'img': out += `<w:r>${drawing(r)}</w:r>`; break;
      case 'raw': out += r.xml; break;
      default: break;
    }
  }
  return out;
}

function drawing(r) {
  const cx = Math.round(r.cx * 12700), cy = Math.round(r.cy * 12700);
  // a picture fixed on the page, behind the text (a cover drawn over the whole page)
  const open = r.page
    ? `<wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="0" behindDoc="1" locked="1" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>${Math.round((r.x || 0) * 12700)}</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>${Math.round((r.y || 0) * 12700)}</wp:posOffset></wp:positionV><wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/>`
    : `<wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>`;
  return `<w:drawing>${open}<wp:docPr id="${r.id}" name="${esc(r.name)}" descr="${esc(r.descr || r.name)}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${r.id}" name="${esc(r.name)}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${r.rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic>${r.page ? '</wp:anchor>' : '</wp:inline>'}</w:drawing>`;
}

/* ---------- blocks ---------- */
/** A paragraph in an exactly spaced style that holds something taller than
 *  a line of text (maths, an image, a larger letter) gets «at least» back,
 *  as LaTeX opens the line for it: Word would clip it otherwise. */
function tallLine(b, runs, ctx) {
  const p = b.pPr || {};
  const own = p.spacing && p.spacing.line != null;
  const line = own ? p.spacing.rule === 'exact' && p.spacing.line > 4 && p.spacing.line : ctx && ctx.exact && ctx.exact[b.style || 'Normal'];
  if (!line) return p;
  const big = line * 0.95;
  // (plain letters with an index fit in the line, as they do in LaTeX's)
  const tall = /<m:(oMathPara|f|nary|rad|m|eqArr|limLow|limUpp|groupChr|borderBox)>|<w:drawing|<w:object|<w:pict/.test(runs) || [...runs.matchAll(/<w:sz w:val="(\d+)"/g)].some((m) => m[1] / 2 > big);
  return tall ? { ...p, spacing: { ...(p.spacing || {}), line, rule: 'atLeast' } } : p;
}

export function blocksXml(blocks, ctx) {
  let out = '', prev = null;
  for (const b of blocks) {
    // (Word joins two tables with nothing between them)
    if (b.t === 'table' && prev && prev.t === 'table') out += `<w:p>${pPr('Normal', { spacing: { before: 0, after: 0, line: 1, rule: 'exact' } })}</w:p>`;
    prev = b;
    if (b.t === 'p') {
      let runs = runsXml(b.runs || [], ctx);
      // a paragraph that holds only maths is a DISPLAY equation to Word, which
      // then ignores the paragraph's alignment: say it on the equation itself
      const rs = (b.runs || []).filter((r) => !(r.t === 'text' && !String(r.text).trim()));
      if (rs.length && rs.every((r) => r.t === 'math') && (b.pPr || {}).jc) {
        if (ctx && ctx.inCell) {
          // in a table cell the maths is inline, as $…$ is in LaTeX (Word does
          // not show a display equation there): an invisible character keeps
          // it in the line, so the cell's own alignment applies
          if (!rs.every((r) => ommlAsRuns(r.xml) != null)) runs += '<w:r><w:t xml:space="preserve">\u200B</w:t></w:r>';
        } else {
          const jc = { right: 'right', center: 'center' }[b.pPr.jc] || 'left';
          runs = `<m:oMathPara><m:oMathParaPr><m:jc m:val="${jc}"/></m:oMathParaPr>${rs.map((r) => r.xml).join('')}</m:oMathPara>`;
        }
      }
      out += `<w:p>${pPr(b.style, tallLine(b, runs, ctx))}${runs}</w:p>`;
    } else if (b.t === 'table') out += tableXml(b, ctx);
    else if (b.t === 'raw') out += b.xml;
  }
  return out;
}

/** A cell's own side margins, where they are not the table's (@{}). */
function cellMargins(c, pad) {
  const side = (k, v) => (v != null && Math.abs(v - pad) > 0.1 ? `<w:${k} w:w="${tw(v)}" w:type="dxa"/>` : '');
  const x = side('left', c.padL) + side('right', c.padR);
  return x ? `<w:tcMar>${x}</w:tcMar>` : '';
}

function cellBorders(bd = {}, diag = null) {
  const sides = ['top', 'left', 'bottom', 'right'].map((k) => (bd && bd[k] ? border(k, { ...bd[k], space: 0 }) : bd && bd[k] === null ? `<w:${k} w:val="nil"/>` : '')).join('');
  const s = sides + (diag ? border(diag, { space: 0 }) : '');
  return s ? `<w:tcBorders>${s}</w:tcBorders>` : '';
}

/** Characters a cell shows (for its natural width). */
function cellChars(b) {
  if (!b || b.t !== 'p') return 0;
  let n = 0;
  for (const r of b.runs || []) {
    if (r.t === 'text') n += r.text.length * (r.f && r.f.size ? r.f.size / 10 : 1);
    else if (r.t === 'math' || r.t === 'raw') n += String(r.xml).replace(/<[^>]+>/g, '').length * 1.1;
    else if (r.t === 'field' || r.t === 'link') n += (r.runs || []).reduce((s, x) => s + (x.text ? x.text.length : 2), 0);
    else if (r.t === 'img') n += r.cx / 5;
  }
  return n;
}

/** Column widths: the ones known, the rest as wide as their widest cell (as
 *  LaTeX makes l, c, r), the flexible ones (X) sharing what is left; never
 *  wider than the text. */
function columnWidths(t, ncols, ctx) {
  const max = t.max || ctx.textWidth || 450;
  const given = t.cols && t.cols.length === ncols ? t.cols : Array(ncols).fill(null);
  let widths = given;
  if (given.some((w) => !w)) {
    const pad = t.padding ?? 6;
    const em = (ctx.bodySize || 10) * (t.scale || 1) * 0.6;
    const nat = Array(ncols).fill(0);
    for (const r of t.rows) {
      let col = 0;
      for (const c of r.cells) {
        if ((c.span || 1) === 1 && !c.turn) nat[col] = Math.max(nat[col], ...(c.blocks || []).map((b) => cellChars(b) * em));
        col += c.span || 1;
      }
    }
    const flex = t.flex || [];
    widths = nat.map((n, i) => given[i] || (flex[i] ? 0 : Math.max(n + 2 * pad + 2, 18)));
    const parts = flex.reduce((a, x) => a + (x || 0), 0);
    const left = (t.total || max) - widths.reduce((a, x) => a + x, 0);
    if (parts) widths = widths.map((w, i) => w || Math.max(30, (left * flex[i]) / parts));
    else if (t.total && left > 0) widths = widths.map((w) => w + left / ncols);
  } else if (t.exact && t.auto) {
    // TeX's widths fit its text to the hair: a little room for Word's own
    // letter spacing, where the page has it
    const extra = t.auto.map((x, i) => (x ? 1.5 + widths[i] * 0.02 : 0));
    const free = max - widths.reduce((a, w) => a + w, 0), want = extra.reduce((a, x) => a + x, 0);
    if (free > 0 && want) widths = widths.map((w, i) => w + extra[i] * Math.min(1, free / want));
  }
  const sum = widths.reduce((a, w) => a + w, 0);
  return sum > max * 1.02 ? widths.map((w) => (w * max) / sum) : widths;
}

function tableXml(t, ctx) {
  const ncols = Math.max(1, ...t.rows.map((r) => r.cells.reduce((n, c) => n + (c.span || 1), 0)));
  const widths = columnWidths(t, ncols, ctx).map((w) => Math.max(w || 0, 0.5));
  const tblW = `<w:tblW w:w="${widths.reduce((s, w) => s + tw(w), 0)}" w:type="dxa"/>`;
  const grid = `<w:tblGrid>${Array.from({ length: ncols }, (_, i) => `<w:gridCol w:w="${tw(widths[i])}"/>`).join('')}</w:tblGrid>`;
  const borders = t.borders === 'grid'
    ? '<w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="000000"/><w:left w:val="single" w:sz="4" w:space="0" w:color="000000"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="000000"/><w:right w:val="single" w:sz="4" w:space="0" w:color="000000"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="000000"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="000000"/></w:tblBorders>'
    : '<w:tblBorders><w:top w:val="nil"/><w:left w:val="nil"/><w:bottom w:val="nil"/><w:right w:val="nil"/><w:insideH w:val="nil"/><w:insideV w:val="nil"/></w:tblBorders>';
  const pad = t.padding ?? 3;
  let out = `<w:tbl><w:tblPr><w:tblStyle w:val="LaTeXTable"/>${t.wrap ? `<w:tblpPr w:leftFromText="${t.wrap === 'right' ? 200 : 0}" w:rightFromText="${t.wrap === 'right' ? 0 : 200}" w:vertAnchor="text" w:horzAnchor="margin" w:tblpXSpec="${t.wrap}" w:tblpY="60"/>` : ''}${tblW}${t.jc && !t.wrap ? `<w:jc w:val="${t.jc}"/>` : ''}${t.ind ? `<w:tblInd w:w="${tw(t.ind)}" w:type="dxa"/>` : ''}${borders}<w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="${tw(pad)}" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="${tw(pad)}" w:type="dxa"/></w:tblCellMar><w:tblLook w:val="0000" w:firstRow="0" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="1" w:noVBand="1"/></w:tblPr>${grid}`;
  t.rows.forEach((row, ri) => {
    // a table kept on one page: every row holds on to the next (and the last
    // to its caption below, when there is one)
    const hold = t.keep && (ri < t.rows.length - 1 || t.keepLast);
    out += `<w:tr><w:trPr><w:cantSplit/>${row.height ? `<w:trHeight w:val="${tw(row.height)}"/>` : ''}${row.header ? '<w:tblHeader/>' : ''}</w:trPr>`;
    let col = 0;
    for (const c of row.cells) {
      const span = c.span || 1;
      const w = widths.slice(col, col + span).reduce((s, x) => s + x, 0);
      col += span;
      const tcPr = `<w:tcPr><w:tcW w:w="${tw(w)}" w:type="dxa"/>${span > 1 ? `<w:gridSpan w:val="${span}"/>` : ''}${c.vmerge ? `<w:vMerge${c.vmerge === 'restart' ? ' w:val="restart"' : ''}/>` : ''}${cellBorders(c.borders, c.diag)}${c.shd ? `<w:shd w:val="clear" w:color="auto" w:fill="${hex(c.shd)}"/>` : ''}${cellMargins(c, pad)}${c.turn ? '<w:textDirection w:val="btLr"/>' : ''}<w:vAlign w:val="${c.vAlign || 'center'}"/></w:tcPr>`;
      let bs = c.blocks && c.blocks.length ? c.blocks : [{ t: 'p', style: 'TableText', runs: [] }];
      // Word needs a paragraph at the end of every cell (after a table inside it)
      if (bs.at(-1).t !== 'p') bs = [...bs, { t: 'p', style: 'TableText', pPr: { spacing: { before: 0, after: 0, line: 1, rule: 'exact' } }, runs: [] }];
      if (hold) bs = bs.map((b) => (b.t === 'p' ? { ...b, pPr: { ...(b.pPr || {}), keepNext: true } } : b));
      const inner = blocksXml(bs, { ...ctx, inCell: true, textWidth: Math.max(20, w - (c.padL ?? pad) - (c.padR ?? pad)) });
      out += `<w:tc>${tcPr}${inner}</w:tc>`;
    }
    out += '</w:tr>';
  });
  return out + '</w:tbl>';
}

/* ---------- styles ---------- */
function styleXml(id, name, { type = 'paragraph', basedOn, next, pPr: pp = '', rPr: rp = '', qFormat = true, link, ui = 99, def = false, custom = false } = {}) {
  return `<w:style w:type="${type}" w:styleId="${id}"${def ? ' w:default="1"' : ''}${custom ? ' w:customStyle="1"' : ''}><w:name w:val="${esc(name)}"/>${basedOn ? `<w:basedOn w:val="${basedOn}"/>` : ''}${next ? `<w:next w:val="${next}"/>` : ''}${link ? `<w:link w:val="${link}"/>` : ''}<w:uiPriority w:val="${ui}"/>${qFormat ? '<w:qFormat/>' : ''}${pp}${rp}</w:style>`;
}

/** styles.xml from measured looks. `S` is the style sheet built by index.js. */
export function stylesXml(S) {
  const body = S.body;
  const lang = S.lang || 'es-ES';
  let out = `${HEAD}<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${esc(body.family)}" w:hAnsi="${esc(body.family)}" w:cs="${esc(body.family)}" w:eastAsia="${esc(body.family)}"/><w:kern w:val="2"/><w:sz w:val="${hp(body.size)}"/><w:szCs w:val="${hp(body.size)}"/><w:lang w:val="${lang}" w:eastAsia="${lang}" w:bidi="ar-SA"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>`;
  for (const st of S.list) {
    const f = st.f || {};
    const pp = pPr(null, st.p || {});
    out += styleXml(st.id, st.name, { type: st.type || 'paragraph', basedOn: st.basedOn, next: st.next, pPr: pp, rPr: rPr(f), qFormat: st.q !== false, ui: st.ui ?? 99, def: st.def, custom: st.custom });
  }
  // table style used by every table (no borders of its own: cells carry them)
  out += '<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>';
  out += '<w:style w:type="table" w:customStyle="1" w:styleId="LaTeXTable"><w:name w:val="LaTeX Table"/><w:basedOn w:val="TableNormal"/><w:uiPriority w:val="99"/><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr><w:tblPr/></w:style>';
  return out + '</w:styles>';
}

/* ---------- numbering (lists) ---------- */
export function numberingXml(abstracts, nums) {
  let out = `${HEAD}<w:numbering ${NS}>`;
  for (const a of abstracts) {
    out += `<w:abstractNum w:abstractNumId="${a.id}"><w:multiLevelType w:val="multilevel"/>`;
    a.levels.forEach((l, i) => {
      out += `<w:lvl w:ilvl="${i}"><w:start w:val="${l.start || 1}"/><w:numFmt w:val="${l.fmt}"/><w:lvlText w:val="${esc(l.text)}"/><w:lvlJc w:val="${l.jc || 'right'}"/><w:pPr><w:tabs><w:tab w:val="num" w:pos="${tw(l.left)}"/></w:tabs><w:ind w:left="${tw(l.left)}" ${l.hanging < 0 ? `w:firstLine="${tw(-l.hanging)}` : `w:hanging="${tw(l.hanging)}`}"/></w:pPr>${l.font || l.f ? rPr({ font: l.font, ...(l.f || {}) }) : ''}</w:lvl>`;
    });
    out += '</w:abstractNum>';
  }
  for (const n of nums) {
    out += `<w:num w:numId="${n.id}"><w:abstractNumId w:val="${n.abstract}"/>${n.restart ? `<w:lvlOverride w:ilvl="${n.level || 0}"><w:startOverride w:val="${n.start || 1}"/></w:lvlOverride>` : ''}</w:num>`;
  }
  return out + '</w:numbering>';
}

/* ---------- the package ---------- */
function footnotesXml(notes, ctx) {
  let out = `${HEAD}<w:footnotes ${NS}><w:footnote w:type="separator" w:id="-1"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>`;
  for (const n of notes) {
    const blocks = n.blocks.length ? n.blocks : [{ t: 'p', style: 'FootnoteText', runs: [] }];
    // the mark goes at the start of the first paragraph
    const first = blocks[0];
    const mark = { t: 'raw', xml: '<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteRef/></w:r><w:r><w:t xml:space="preserve"> </w:t></w:r>' };
    const withMark = [{ ...first, style: first.style || 'FootnoteText', runs: [...(n.bare ? [] : [mark]), ...(first.runs || [])] }, ...blocks.slice(1)];
    out += `<w:footnote w:id="${n.id}">${blocksXml(withMark, ctx)}</w:footnote>`;
  }
  return out + '</w:footnotes>';
}

/** A running header or footer (bands.js): its lines, its rules, its pictures. */
function bandXml(v, ctx) {
  const tag = v && v.band === 'footer' ? 'ftr' : 'hdr', style = tag === 'ftr' ? 'Footer' : 'Header';
  const paras = v && v.paras.length ? v.paras : [{ runs: [] }];
  return paras.map((p, k) => { const runs = k ? p.runs : [...(v?.images || []), ...p.runs]; return `<w:p>${pPr(style, { jc: p.jc || 'left', tabs: p.tabs, ind: p.ind, spacing: p.spacing, border: p.border && (p.border.top || p.border.bottom) ? p.border : null, shd: p.shd })}${runsXml(runs, ctx)}</w:p>`; }).join('');
}

/** The document in sections: a new one where the PDF's page numbering changes
 *  (doc.sections) and at every { t:'sect' } block the converter left: a
 *  landscape page, text in one column or two. */
function sectionsOf(doc) {
  const turned = (g) => ({ ...g, w: g.h, h: g.w, left: g.top, right: g.h - g.bottom, top: g.w - g.right, bottom: g.left });
  const again = (b) => ({ ...b, first: b.all }), goesOn = (n) => ({ ...n, start: undefined, header: again(n.header), footer: again(n.footer) });
  const numbered = new Map((doc.whole === false ? doc.bands?.sections.slice(0, 1) : doc.bands?.sections || [])?.map((s) => [s.at, s]) || []);
  const out = [];
  let state = { num: numbered.get(0) || null, landscape: false, cols: doc.columns || null };
  let cur = null;
  const open = (continuous) => {
    // (nothing between two changes: one section)
    if (cur && !cur.blocks.length) { out.pop(); continuous = continuous && cur.continuous; }
    cur = { blocks: [], continuous, sec: state.num, geom: state.landscape ? turned(doc.geometry) : doc.geometry, cols: state.cols, first: !out.length };
    out.push(cur);
  };
  open(false);
  doc.body.forEach((b, i) => {
    const n = i > 0 && numbered.get(i);
    if (n) state = { ...state, num: n };
    else if (b.oddPage && state.num) state = { ...state, num: goesOn(state.num) };
    if (n || b.oddPage) { open(false); cur.odd = !!b.oddPage && out.length > 1; }
    if (b.t === 'sect') {
      const next = { ...state, landscape: b.landscape ?? state.landscape, cols: b.cols === undefined ? state.cols : b.cols };
      const page = next.landscape !== state.landscape;
      if (!page && (next.cols?.count || 1) === (state.cols?.count || 1)) return;
      // the numbers go on from the section before
      state = { ...next, num: next.num && !cur.blocks.length ? next.num : next.num && goesOn(next.num) };
      // (one that opens a page starts it, and leaves the columns before it as they fill)
      open(!page && !doc.body[i + 1]?.pPr?.pageBreakBefore);
      return;
    }
    cur.blocks.push(b);
  });
  if (out.length > 1 && !cur.blocks.length) out.pop();
  return out;
}

/** A section's page setup; `sec`: its headers and footers, and how its pages
 *  are numbered ({ header, footer: { all, even, first }, roman, start }). */
function sectPr({ geom: g, cols: twoCols, sec, continuous, odd }, ctx) {
  let ref = '', titlePg = false;
  const dist = { header: Math.min(g.top * 0.5, 36), footer: Math.min(g.bottom * 0.5, 36) };
  if (sec) {
    titlePg = sec.header.first !== sec.header.all || sec.footer.first !== sec.footer.all;
    for (const band of ['header', 'footer']) {
      const b = sec[band], id = (i) => ctx.partId(band, i);
      ref += `<w:${band}Reference w:type="default" r:id="${id(b.all)}"/>${ctx.evenOdd ? `<w:${band}Reference w:type="even" r:id="${id(b.even)}"/>` : ''}${titlePg ? `<w:${band}Reference w:type="first" r:id="${id(b.first)}"/>` : ''}`;
      const v = ctx.variants[b.all] || ctx.variants[b.first];
      if (v) dist[band] = v.dist;
    }
  }
  const pg = sec && (sec.roman || sec.start !== undefined) ? `<w:pgNumType${sec.roman ? ` w:fmt="${sec.roman}"` : ''}${sec.start !== undefined ? ` w:start="${sec.start}"` : ''}/>` : '';
  const cols = twoCols ? `<w:cols w:num="${twoCols.count}" w:space="${tw(twoCols.gap)}"/>` : '<w:cols w:space="720"/>';
  return `<w:sectPr>${ref}${continuous || odd ? `<w:type w:val="${odd ? 'oddPage' : 'continuous'}"/>` : ''}<w:pgSz w:w="${tw(g.w)}" w:h="${tw(g.h)}"${g.w > g.h ? ' w:orient="landscape"' : ''}/><w:pgMar w:top="${tw(g.top)}" w:right="${tw(g.w - g.right)}" w:bottom="${tw(g.bottom)}" w:left="${tw(g.left)}" w:header="${tw(dist.header)}" w:footer="${tw(dist.footer)}" w:gutter="0"/>${pg}${cols}${titlePg ? '<w:titlePg/>' : ''}<w:docGrid w:linePitch="360"/></w:sectPr>`;
}

const CT = {
  png: 'image/png', jpeg: 'image/jpeg', jpg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', bmp: 'image/bmp', tiff: 'image/tiff', emf: 'image/x-emf',
};

/**
 * Build the .docx bytes.
 * doc: { body, footnotes, media:[{name, bytes, ext, rid}], links:[{rid, url}], styles,
 *        numbering:{abstracts, nums}, geometry, footer, settings:{lang, mathFont}, meta:{title, author} }
 */
export function buildDocx(doc) {
  (doc.embedFonts || []).forEach((f, i) => { if (!f.key) f.key = `{${['8A3C1F20', '5B7D', '4E21', '9C6A', `0F1E2D3C4B${String(10 + i).padStart(2, '0')}`].join('-')}}`; });
  const ctx = { textWidth: doc.geometry.right - doc.geometry.left, variants: doc.bands?.variants || [], evenOdd: !!doc.bands?.sections.some((x) => x.header.all !== x.header.even || x.footer.all !== x.footer.even), partId: (band, i) => (i < 0 ? `rIdNo${band}` : `rIdBand${i}`), bodySize: doc.styles?.body?.size, exact: doc.styles?.exact };
  let body = '';
  const chunks = sectionsOf(doc);
  chunks.forEach((c, k) => {
    // the section starts its page by itself: no other break before its text
    const first = c.blocks[0];
    if (k > 0 && !c.continuous && first && first.t === 'p') c.blocks[0] = { ...first, pPr: { ...(first.pPr || {}), pageBreakBefore: false, sectStart: true } };
    if (k + 1 < chunks.length) {
      // on a paragraph of its own (1 pt high), so that refreshing a field
      // (the contents) never takes the section's end with it
      c.blocks.push({ t: 'p', style: 'Normal', pPr: { sectPr: sectPr(c, ctx), spacing: { before: 0, after: 0, line: 1, rule: 'exact' }, rPr: '<w:rPr><w:sz w:val="2"/><w:szCs w:val="2"/></w:rPr>' }, runs: [] });
    }
    body += blocksXml(c.blocks, { ...ctx, textWidth: c.geom.right - c.geom.left });
  });
  // every maths run in the document's maths font (text inside maths keeps the text font)
  const mf = doc.settings && doc.settings.mathFont;
  if (mf) {
    const wr = `<w:rPr><w:rFonts w:ascii="${esc(mf)}" w:hAnsi="${esc(mf)}"/></w:rPr>`;
    body = body.replace(/<m:r>(<m:rPr>(?:(?!<\/m:rPr>).)*<\/m:rPr>)?(?=<m:t)/g, (m, pr) => (pr && pr.includes('<m:nor/>') ? m : `<m:r>${pr || ''}${wr}`));
  }
  const document = `${HEAD}<w:document ${NS}><w:body>${body}${sectPr(chunks.at(-1), ctx)}</w:body></w:document>`;
  // headers and footers: one part for each different one, and an empty one of each
  const parts = !doc.bands ? [] : [...ctx.variants.map((v, i) => ({ id: `rIdBand${i}`, name: `${v.band}${i + 1}.xml`, band: v.band, v })), ...['header', 'footer'].map((band) => ({ id: `rIdNo${band}`, name: `${band}0.xml`, band, v: { band, paras: [] } }))];
  const rels = [
    '<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
    '<Relationship Id="rIdSettings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>',
    '<Relationship Id="rIdNumbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>',
    '<Relationship Id="rIdFootnotes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/>',
    '<Relationship Id="rIdFonts" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/fontTable" Target="fontTable.xml"/>',
    ...parts.map((x) => `<Relationship Id="${x.id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${x.band}" Target="${x.name}"/>`),
    ...doc.media.map((m) => `<Relationship Id="${m.rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${esc(m.name)}"/>`),
    ...doc.links.map((l) => `<Relationship Id="${l.rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${esc(l.url)}" TargetMode="External"/>`),
  ];
  const exts = [...new Set(doc.media.map((m) => m.ext))];
  const files = [
    { name: '[Content_Types].xml', data: `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${exts.map((e) => `<Default Extension="${e}" ContentType="${CT[e] || 'application/octet-stream'}"/>`).join('')}${(doc.embedFonts || []).length ? '<Default Extension="odttf" ContentType="application/vnd.openxmlformats-officedocument.obfuscatedFont"/>' : ''}<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/><Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/><Override PartName="/word/fontTable.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.fontTable+xml"/>${parts.map((x) => `<Override PartName="/word/${x.name}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${x.band}+xml"/>`).join('')}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>` },
    { name: '_rels/.rels', data: `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>` },
    { name: 'docProps/core.xml', data: `${HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(doc.meta.title || '')}</dc:title><dc:creator>${esc(doc.meta.author || '')}</dc:creator></cp:coreProperties>` },
    { name: 'docProps/app.xml', data: `${HEAD}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Pyx</Application></Properties>` },
    { name: 'word/document.xml', data: document },
    { name: 'word/_rels/document.xml.rels', data: `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>` },
    { name: 'word/styles.xml', data: stylesXml(doc.styles) },
    { name: 'word/settings.xml', data: settingsXml({ ...doc.settings, evenOdd: ctx.evenOdd, embed: !!(doc.embedFonts || []).length }) },
    { name: 'word/numbering.xml', data: numberingXml(doc.numbering.abstracts, doc.numbering.nums) },
    { name: 'word/footnotes.xml', data: footnotesXml(doc.footnotes, ctx) },
    { name: 'word/fontTable.xml', data: fontTableXml(doc.fonts || [], doc.embedFonts || []) },
  ];
  for (const x of parts) {
    const tag = x.band === 'footer' ? 'ftr' : 'hdr';
    files.push({ name: `word/${x.name}`, data: `${HEAD}<w:${tag} ${NS}>${bandXml(x.v, ctx)}</w:${tag}>` });
    // its pictures are its own relationships
    const pics = (x.v.images || []).map((r) => doc.media.find((m) => m.rid === r.rid)).filter(Boolean);
    if (pics.length) files.push({ name: `word/_rels/${x.name}.rels`, data: `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${pics.map((m) => `<Relationship Id="${m.rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${esc(m.name)}"/>`).join('')}</Relationships>` });
  }
  for (const m of doc.media) files.push({ name: `word/media/${m.name}`, data: m.bytes });
  const emb = doc.embedFonts || [];
  if (emb.length) {
    files.push({ name: 'word/_rels/fontTable.xml.rels', data: `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${emb.map((f, i) => `<Relationship Id="rIdFont${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/font" Target="fonts/font${i + 1}.odttf"/>`).join('')}</Relationships>` });
    emb.forEach((f, i) => files.push({ name: `word/fonts/font${i + 1}.odttf`, data: obfuscateFont(f.bytes, f.key) }));
  }
  // the fonts inside the file go by their own name
  const own = Object.fromEntries((doc.embedFonts || []).filter((f) => f.alt).map((f) => [f.alt, f.name]));
  if (Object.keys(own).length) for (const f of files) if (typeof f.data === 'string' && /^word\/(?!fontTable)/.test(f.name)) f.data = f.data.replace(/(w:(?:ascii|hAnsi|cs|eastAsia)=")([^"]+)(?=")/g, (all, a, n) => (own[n] ? a + own[n] : all));
  return zipFiles(files);
}

function settingsXml(s = {}) {
  return `${HEAD}<w:settings ${NS}><w:zoom w:percent="100"/>${s.embed ? '<w:embedTrueTypeFonts/>' : ''}${s.mirror ? '<w:mirrorMargins/>' : ''}<w:defaultTabStop w:val="720"/>${s.autoHyphenation ? '<w:autoHyphenation/>' : ''}${s.evenOdd ? '<w:evenAndOddHeaders/>' : ''}<w:characterSpacingControl w:val="doNotCompress"/><w:footnotePr><w:footnote w:id="-1"/><w:footnote w:id="0"/></w:footnotePr><w:compat><w:doNotExpandShiftReturn/><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat><m:mathPr><m:mathFont m:val="${esc(s.mathFont || 'Cambria Math')}"/><m:brkBin m:val="before"/><m:brkBinSub m:val="--"/><m:smallFrac m:val="0"/><m:dispDef/><m:lMargin m:val="0"/><m:rMargin m:val="0"/><m:defJc m:val="centerGroup"/><m:wrapIndent m:val="1440"/><m:intLim m:val="subSup"/><m:naryLim m:val="undOvr"/></m:mathPr><w:themeFontLang w:val="${s.lang || 'es-ES'}"/><w:decimalSymbol w:val="${s.decimal || ','}"/><w:listSeparator w:val=";"/></w:settings>`;
}

const GENERIC = (f) => (/mono|courier|typewriter|consol/i.test(f) ? ['modern', 'fixed'] : /sans|arial|helvet|heros|biolinum|adventor/i.test(f) ? ['swiss', 'variable'] : ['roman', 'variable']);
// TeX's versions of well-known faces, and the one with the same widths Word has
const SAME_AS = { 'TeX Gyre Termes': 'Times New Roman', 'TeX Gyre Heros': 'Arial', 'TeX Gyre Cursor': 'Courier New', 'TeX Gyre Pagella': 'Palatino Linotype', 'TeX Gyre Bonum': 'Bookman Old Style', 'TeX Gyre Schola': 'Century Schoolbook', 'TeX Gyre Adventor': 'Century Gothic', 'TeX Gyre Chorus': 'Monotype Corsiva' };
function fontTableXml(fonts, embed = []) {
  const names = [...new Set([...fonts.filter((f) => !embed.some((e) => e.alt === f)), ...embed.map((f) => f.name)])];
  return `${HEAD}<w:fonts ${NS}>${names.map((f) => {
    const [fam, pitch] = GENERIC(f);
    const em = ['regular', 'bold', 'italic', 'bold-italic'].map((face) => {
      const k = embed.findIndex((e) => e.name === f && (e.face || 'regular') === face);
      return k < 0 ? '' : `<w:embed${face.split('-').map((x) => x[0].toUpperCase() + x.slice(1)).join('')} r:id="rIdFont${k + 1}" w:fontKey="${embed[k].key}"/>`;
    }).join('');
    const alt = embed.find((e) => e.name === f)?.alt || SAME_AS[f];
    return `<w:font w:name="${esc(f)}">${alt ? `<w:altName w:val="${alt}"/>` : ''}<w:charset w:val="00"/><w:family w:val="${fam}"/><w:pitch w:val="${pitch}"/>${em}</w:font>`;
  }).join('')}</w:fonts>`;
}

/** A font as Word embeds it (ECMA-376 §17.8.1): the first 32 bytes XORed
 *  with the font key, a GUID read backwards. */
export function obfuscateFont(bytes, key) {
  const hexs = key.replace(/[{}-]/g, '');
  const g = Array.from({ length: 16 }, (_, i) => parseInt(hexs.slice(i * 2, i * 2 + 2), 16));
  const out = new Uint8Array(bytes);
  for (let i = 0; i < 32 && i < out.length; i++) out[i] ^= g[15 - (i % 16)];
  return out;
}
