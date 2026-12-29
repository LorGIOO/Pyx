/* What the compiled PDF looks like, line by line: text, font, size, colour
 * and position. The exporter measures the document's real design from this
 * (margins, line pitch, indents, the look of every heading and caption…), so
 * no fixed template is involved: whatever class, package or hand-made style
 * produced the PDF, Word gets the same measurements.
 *
 * Works on a pdf.js document opened with `fontExtraProperties: true` (the
 * fonts' real names). Pure apart from pdf.js: runs in the app and in Node. */

const norm = (s) => s.normalize('NFKC').replace(/\s+/g, '');

/** Colour and own width (in ems, kerning included) of each character of the
 *  page, in content-stream order. */
function colourStream(ops, OPS) {
  const chars = [];
  let fill = '#000000';
  let lastPaint = null; // the colour of the last filled shape (a box behind light text)
  const stack = [];
  const FILLS = new Set([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke].filter((x) => x != null));
  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i], a = ops.argsArray[i];
    if (FILLS.has(fn) && !isLight(fill)) lastPaint = fill;
    else if (fn === OPS.constructPath && Array.isArray(a) && FILLS.has(a[0]) && !isLight(fill)) lastPaint = fill;
    if (fn === OPS.save) stack.push(fill);
    else if (fn === OPS.restore) fill = stack.pop() ?? fill;
    else if (fn === OPS.setFillRGBColor) fill = typeof a[0] === 'string' ? a[0] : rgbHex(a);
    else if (fn === OPS.setFillGray) fill = rgbHex([a[0] * 255, a[0] * 255, a[0] * 255]);
    else if (fn === OPS.setFillCMYKColor) {
      const [c, m, y, k] = a;
      fill = rgbHex([255 * (1 - c) * (1 - k), 255 * (1 - m) * (1 - k), 255 * (1 - y) * (1 - k)]);
    } else if (fn === OPS.showText || fn === OPS.showSpacedText || fn === OPS.nextLineShowText || fn === OPS.nextLineSetSpacingShowText) {
      const glyphs = a[a.length - 1];
      if (!Array.isArray(glyphs)) continue;
      for (const g of glyphs) {
        if (typeof g === 'number' && Math.abs(g) < 120 && chars.length) chars.at(-1).w -= g / 1000;
        if (!g || typeof g !== 'object' || !g.unicode) continue;
        const u = norm(g.unicode);
        for (const ch of u) chars.push({ ch, fill, bg: isLight(fill) ? lastPaint : null, w: (g.width || 0) / 1000 / u.length });
      }
    }
  }
  return chars;
}

/** What the page draws besides text, in points from its top left corner:
 *  rules (thin lines) and `art` (pictures and shapes; `fill` for a plain box). */
function shapesOf(ops, OPS, [vx, , , vy1]) {
  const rules = [], art = [];
  let m = [1, 0, 0, 1, 0, 0], fill = '#000000', stroke = '#000000', lw = 1;
  const stack = [];
  const mul = (a, b) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
  const box = (x0, y0, x1, y1) => {
    const xs = [], ys = [];
    for (const [x, y] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]) { xs.push(m[0] * x + m[2] * y + m[4]); ys.push(m[1] * x + m[3] * y + m[5]); }
    return { x0: Math.min(...xs) - vx, x1: Math.max(...xs) - vx, y0: vy1 - Math.max(...ys), y1: vy1 - Math.min(...ys) };
  };
  const STROKES = new Set([OPS.stroke, OPS.closeStroke]), FILLS = new Set([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke]);
  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i], a = ops.argsArray[i];
    if (fn === OPS.save || fn === OPS.paintFormXObjectBegin) { stack.push([m, fill, stroke, lw]); if (fn !== OPS.save && a[0]) m = mul(m, a[0]); }
    else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) { if (stack.length) [m, fill, stroke, lw] = stack.pop(); }
    else if (fn === OPS.transform) m = mul(m, a);
    else if (fn === OPS.setLineWidth) lw = a[0];
    else if (fn === OPS.setFillRGBColor) fill = typeof a[0] === 'string' ? a[0] : rgbHex(a);
    else if (fn === OPS.setStrokeRGBColor) stroke = typeof a[0] === 'string' ? a[0] : rgbHex(a);
    else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject || fn === OPS.paintImageMaskXObject) art.push(box(0, 0, 1, 1));
    else if (fn === OPS.constructPath && a[2] && (STROKES.has(a[0]) || FILLS.has(a[0]))) {
      const line = STROKES.has(a[0]), r = box(a[2][0], a[2][1], a[2][2], a[2][3]);
      const w = line ? lw * Math.hypot(m[0], m[1]) : 0;
      if (r.y1 - r.y0 < 2.5 && r.x1 - r.x0 > 8) {
        const y = (r.y0 + r.y1) / 2, h = Math.max(line ? w : 0, r.y1 - r.y0);
        rules.push({ ...r, y0: y - h / 2, y1: y + h / 2, color: line ? stroke : fill });
      } else if (Number.isFinite(r.x0 + r.y0)) art.push(line ? r : { ...r, fill });
    }
  }
  return { rules, art };
}

const isLight = (hex) => {
  const v = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex || '');
  return !!v && (0.299 * parseInt(v[1], 16) + 0.587 * parseInt(v[2], 16) + 0.114 * parseInt(v[3], 16)) / 255 > 0.85;
};
const rgbHex = (a) => '#' + a.slice(0, 3).map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');

/** A font's PostScript name → { family, bold, italic, smallCaps, mono }. */
export function fontFace(psName) {
  const raw = String(psName || '').replace(/^[A-Z]{6}\+/, '');
  const n = raw.toLowerCase();
  const bold = /bold|black|heavy|semibold|demi|-medi|\bbd\b|-bd|cmbx|cmb\d|cmssbx|bx\d|^sf(bx|bi|sx|xc|rb|xi)\d|^ec(bx|bi|sx|xc)\d/.test(n);
  const italic = /italic|medital|regital|oblique|slant|-it\b|-it$|\bit\d|cmti|cmsl|cmmi|cmbxti|cmssi|ital|^sf(ti|sl|bi|it|si|st|so|xi)\d|^ec(ti|sl|bi|it|si|st)\d/.test(n) || /(?:-|^)(?:bold)?it(?:alic)?$/i.test(raw);
  const smallCaps = /caps|cmcsc|-sc\b|smallcap|^sf(cc|xc)\d|^ec(cc|xc)\d/.test(n);
  const mono = /mono|cmtt|courier|cursor|typewriter|consol|menlo|inconsolata|dejavusansmono|sourcecodepro|^sf(tt|it|st|tc)\d|^ec(tt|it|st|tc)\d/.test(n);
  return { family: familyOf(raw), bold, italic, smallCaps, mono, raw };
}

// Known TeX font families → the family name Word knows them by.
const FAMILIES = [
  [/^LMRoman.*Caps|^LMRomanCaps/i, 'Latin Modern Roman'],
  [/^LMRomanDunh/i, 'Latin Modern Roman'],
  [/^LMRomanSlant/i, 'Latin Modern Roman'],
  [/^LMRoman|^LMRomanDemi|^lmr/i, 'Latin Modern Roman'],
  [/^LMSansQuot/i, 'Latin Modern Sans'],
  [/^LMSans|^lmss/i, 'Latin Modern Sans'],
  [/^LMMonoProp|^LMMonoLtCond|^LMMono|^lmtt/i, 'Latin Modern Mono'],
  [/^LMMath|^LatinModernMath/i, 'Latin Modern Math'],
  // Computer Modern and CM-Super/EC (T1): the same design as Latin Modern
  [/^CMU ?Serif/i, 'CMU Serif'],
  [/^CMU ?Sans/i, 'CMU Sans Serif'],
  [/^CMU ?Typewriter/i, 'CMU Typewriter Text'],
  [/^(CMSS|CMSSI|CMSSBX|CMSSDC|CMSSQ|CMSSQI|SFSS|SFSX|SFSI|SFSO|ECSS|ECSX|ECSI)\d/i, 'Latin Modern Sans'],
  [/^(CMTT|CMITT|CMSLTT|CMTCSC|SFTT|SFIT|SFST|SFTC|ECTT|ECIT|ECST|ECTC)\d/i, 'Latin Modern Mono'],
  [/^(CMR|CMBX|CMTI|CMSL|CMCSC|CMB|CMBXTI|CMBXSL|CMDUNH|CMFIB|CMU|SFRM|SFBX|SFTI|SFSL|SFCC|SFBI|SFXC|SFRB|SFXI|SFSO|SFUI|SFUS|ECRM|ECBX|ECTI|ECSL|ECCC|ECBI|ECXC)\d/i, 'Latin Modern Roman'],
  // TeX's maths fonts: Computer Modern's (and New CM's) are Latin Modern Math's design
  [/^CM(MI|SY|EX|BSY|MIB)\d|^NewCMMath|^NewComputerModernMath|^LMMathItalic|^LMMathSymbols|^LMMathExtension/i, 'Latin Modern Math'],
  [/^STIXTwoMath|^STIX2Math/i, 'STIX Two Math'],
  [/^STIXMath/i, 'STIX Math'],
  [/^XITSMath/i, 'XITS Math'],
  [/^LibertinusMath/i, 'Libertinus Math'],
  [/^Asana-?Math/i, 'Asana Math'],
  [/^TeXGyre(Termes|Pagella|Bonum|Schola|DejaVu)Math|^texgyre(termes|pagella|bonum|schola)-math/i, null],
  [/^CambriaMath|^Cambria-?Math/i, 'Cambria Math'],
  [/^TeXGyreTermes|^texgyretermes/i, 'TeX Gyre Termes'],
  [/^TeXGyrePagella/i, 'TeX Gyre Pagella'],
  [/^TeXGyreHeros/i, 'TeX Gyre Heros'],
  [/^TeXGyreBonum/i, 'TeX Gyre Bonum'],
  [/^TeXGyreSchola/i, 'TeX Gyre Schola'],
  [/^TeXGyreCursor/i, 'TeX Gyre Cursor'],
  [/^TeXGyreAdventor/i, 'TeX Gyre Adventor'],
  [/^TeXGyreChorus/i, 'TeX Gyre Chorus'],
  [/^NimbusRomNo9L|^NimbusRoman|^Times|^ptmr|^utm/i, 'Times New Roman'],
  [/^NimbusSan|^Helvetica|^Arial|^phvr|^uhv/i, 'Arial'],
  [/^NimbusMon|^Courier|^pcrr|^ucr/i, 'Courier New'],
  [/^URWPalladio|^Palatino|^pplr|^Palladio/i, 'Palatino Linotype'],
  [/^URWBookman|^Bookman|^pbkl/i, 'Bookman Old Style'],
  [/^CenturySchL|^NewCenturySchlbk|^pncr/i, 'Century Schoolbook'],
  [/^Libertine|^LinLibertine/i, 'Linux Libertine O'],
  [/^Biolinum|^LinBiolinum/i, 'Linux Biolinum O'],
  [/^STIXTwoText|^STIX2Text/i, 'STIX Two Text'],
  [/^XITS(?!Math)/i, 'XITS'],
  [/^Charter|^XCharter|^bchr/i, 'XCharter'],
  [/^SourceSerif/i, 'Source Serif Pro'],
  [/^SourceSans/i, 'Source Sans Pro'],
  [/^EBGaramond/i, 'EB Garamond'],
  [/^DejaVuSerif/i, 'DejaVu Serif'],
  [/^DejaVuSansMono/i, 'DejaVu Sans Mono'],
  [/^DejaVuSans/i, 'DejaVu Sans'],
];

/** Family name of a PostScript font name: a known TeX family, else the name
 *  without its weight/style suffix, split into words («CalibriLight» stays,
 *  «Calibri-Bold» → «Calibri», «SourceSans3» → «Source Sans 3»). */
export function familyOf(raw) {
  for (const [re, fam] of FAMILIES) {
    if (!re.test(raw)) continue;
    if (fam) return fam;
    const g = /gyre-?(\w+?)-?math/i.exec(raw);
    return g ? `TeX Gyre ${g[1][0].toUpperCase()}${g[1].slice(1).toLowerCase()} Math` : raw;
  }
  const base = raw.split(/[-,]/)[0]
    .replace(/(MT|PS|Std|Pro|LT)$/i, '')
    .replace(/(Bold|Italic|Regular|Oblique|Semibold|Light|Medium|Black)+$/i, '');
  // «TimesNewRomanPSMT» → «Times New Roman»
  return base.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Za-z])(\d)/g, '$1 $2').trim() || 'Times New Roman';
}

/**
 * Read every page: lines with their pieces.
 * @returns {{ pages: {w:number,h:number,lines:Line[]}[] }}
 * Line: { page, y (baseline from the top), top, x0, x1, text, size, items }
 * Item: { str, x, w, size, font (face), fill, ems (own width of each character) }
 */
export async function probePdf(doc, OPS, { maxPages = 400, onPage = null } = {}) {
  const pages = [];
  const n = Math.min(doc.numPages, maxPages);
  for (let p = 1; p <= n; p++) {
    if (onPage) await onPage(p, n);
    const page = await doc.getPage(p);
    const [x0, y0, x1, y1] = page.view;
    const w = x1 - x0, h = y1 - y0;
    const ops = await page.getOperatorList();
    const tc = await page.getTextContent();
    const fonts = new Map();
    const faceOf = (id) => {
      if (!fonts.has(id)) {
        let name = '';
        try { const f = page.commonObjs.get(id); name = f && (f.name || ''); } catch (_) { /* not loaded */ }
        fonts.set(id, fontFace(name || (tc.styles[id] && tc.styles[id].fontFamily) || ''));
      }
      return fonts.get(id);
    };
    const colours = colourStream(ops, OPS);
    let ci = 0;
    const items = [];
    for (const it of tc.items) {
      if (!it.str || !it.str.trim()) continue;
      const t = it.transform;
      const size = Math.hypot(t[2], t[3]);
      const key = norm(it.str);
      // align with the colour stream: find this text where it is expected
      let fill = '#000000', bg = null, ems = null;
      if (key) {
        let at = ci;
        const limit = Math.min(colours.length, ci + 400);
        while (at < limit && colours[at].ch !== key[0]) at++;
        if (at < limit) { fill = colours[at].fill; bg = colours[at].bg; ci = at + key.length; ems = colours.slice(at, ci).map((c) => c.w); }
      }
      items.push({
        str: it.str, x: t[4] - x0, y: y1 - t[5], w: it.width, size: Math.round(size * 100) / 100,
        font: faceOf(it.fontName), fill, bg, ems, rot: Math.abs(t[1]) > 0.01, up: t[1] > 0,
      });
    }
    joinAccents(items);
    // a landscape page inside a portrait document: its text runs sideways; read turned
    const side = items.filter((i) => i.rot);
    const turned = side.length > items.length * 0.6 && side.length > 1;
    if (turned) for (const i of side) [i.x, i.y] = i.up ? [h - i.y, i.x] : [i.y, w - i.x];
    pages.push({ ...(turned ? {} : shapesOf(ops, OPS, page.view)), w: turned ? h : w, h: turned ? w : h, turned, lines: toLines(turned ? side : items.filter((i) => !i.rot), p) });
    if (page.cleanup) page.cleanup();
  }
  return { pages };
}

// TeX's old fonts (OT1, no \usepackage[T1]{fontenc}) have no «ó»: the page
// draws an accent and a letter under it, and the PDF says «´o».
const ACCENT = { '´': '\u0301', '`': '\u0300', '¨': '\u0308', 'ˆ': '\u0302', '˜': '\u0303', 'ˇ': '\u030c', '˘': '\u0306', '¯': '\u0304', '˙': '\u0307', '˝': '\u030b', '˚': '\u030a' };
const accented = (acc, c) => { const s = ((({ ı: 'i', ȷ: 'j' })[c] || c) + ACCENT[acc]).normalize('NFC'); return s.length === 1 ? s : null; };

/** Put the accents back on their letters. */
export function joinAccents(items) {
  for (let i = 0; i < items.length; i++) {
    const it = items[i], next = items[i + 1];
    const str = it.str.replace(/([´¨ˆ˜ˇ˘¯˙˝˚])([A-Za-zıȷ])/g, (m, a, c) => accented(a, c) || m).replace(/([cCsS])¸/g, (m, c) => `${c}\u0327`.normalize('NFC'));
    if (str !== it.str) { it.str = str; it.ems = null; }
    if (!next || next.rot !== it.rot || Math.abs(next.y - it.y) > it.size * 0.5) continue;
    const last = it.str.at(-1), over = next.x < it.x + it.w - 0.1;
    const whole = over && ACCENT[last] && accented(last, next.str[0]);
    if (whole) {
      next.str = whole + next.str.slice(1);
      it.str = it.str.slice(0, -1);
      it.w = Math.min(it.w, next.x - it.x);
      it.ems = it.ems && it.ems.slice(0, -1);
      if (!it.str) items.splice(i--, 1);
    } else if (over && next.str[0] === '¸' && /[cCsS]/.test(last)) {
      it.str = it.str.slice(0, -1) + `${last}\u0327`.normalize('NFC');
      next.str = next.str.slice(1);
      next.ems = next.ems && next.ems.slice(1);
      if (!next.str) items.splice(i + 1, 1);
    }
  }
}

/** Do two pieces stand on the same baseline? (their main letters do) */
const lined = (a, b, tol) => { const y = (l) => l.items.reduce((m, i) => (i.str.length * i.size > m.str.length * m.size ? i : m)).y; return Math.abs(y(a) - y(b)) <= tol; };

/** Group items into lines: same baseline (± a third of the size), left to right. */
function toLines(items, page) {
  const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
  const lines = [];
  for (const it of sorted) {
    const tol = Math.max(1.5, it.size * 0.35);
    // superscripts/subscripts sit within the line's own height
    let line = null;
    for (let k = lines.length - 1; k >= 0 && k >= lines.length - 4; k--) {
      const l = lines[k];
      if (Math.abs(l.y - it.y) <= tol && !(it.x > l.x1 + 60) && !(it.x + it.w < l.x0 - 60)) { line = l; break; }
    }
    if (!line) { line = { page, y: it.y, x0: it.x, x1: it.x + it.w, items: [] }; lines.push(line); }
    line.items.push(it);
    line.x0 = Math.min(line.x0, it.x);
    line.x1 = Math.max(line.x1, it.x + it.w);
  }
  // a raised letter (LaTeX's logo, a superscript) comes first and leaves its
  // line in pieces, too far apart until what is between them was read
  for (let i = 0; i < lines.length; i++) for (let k = i + 1; k < lines.length && k < i + 9; k++) {
    const a = lines[i], b = lines[k], size = Math.min(...a.items.map((x) => x.size), ...b.items.map((x) => x.size));
    if (!lined(a, b, Math.max(1.5, size * 0.35)) || b.x0 > a.x1 + 60 || b.x1 < a.x0 - 60) continue;
    a.items.push(...b.items);
    a.x0 = Math.min(a.x0, b.x0);
    a.x1 = Math.max(a.x1, b.x1);
    lines.splice(k, 1);
    k = i;
  }
  for (const l of lines) {
    l.items.sort((a, b) => a.x - b.x);
    // the main size: the one with the most characters
    const by = new Map();
    for (const it of l.items) by.set(it.size, (by.get(it.size) || 0) + it.str.length);
    l.size = [...by].sort((a, b) => b[1] - a[1])[0][0];
    // the baseline of the main-size text (not of a superscript)
    const main = l.items.find((i) => i.size === l.size);
    l.y = main.y;
    let text = '';
    let prev = null;
    for (const it of l.items) {
      if (prev && it.x - (prev.x + prev.w) > Math.min(it.size, prev.size) * 0.15 && !/\s$/.test(text)) text += ' ';
      text += it.str;
      prev = it;
    }
    l.text = text.replace(/\s+/g, ' ').trim();
    l.top = l.y - l.size * 0.75;
  }
  return lines.sort((a, b) => a.y - b.y || a.x0 - b.x0);
}
