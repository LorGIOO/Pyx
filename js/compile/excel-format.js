// A number as Excel SHOWS it, from the cell's number format: «9:59» and not
// 0.4159722, «1,500» with three decimals, «25 %», «01/03/2026»… A \celda
// without a format of its own is a reflection of what is seen in Excel.
//
// The format code is the one saved in the workbook (styles.xml; sheets.rs
// reads it): sections separated by «;» (positive;negative;zero;text), digit
// placeholders 0 # ?, «,» for thousands, «%», E+00, dates and times
// (d m y h s, AM/PM, [h] elapsed), "literal text", \x, _x (a space), [Red]
// and [$€-xx] (the currency symbol is kept).

const MONTHS_ES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS_ES = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const DAYS_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** Split at top-level «;» (not inside quotes or brackets). */
function sections(code) {
  const out = [];
  let cur = '';
  let q = false, br = false;
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    if (c === '\\' && !q) { cur += c + (code[i + 1] || ''); i++; continue; }
    if (c === '"') q = !q;
    else if (!q && c === '[') br = true;
    else if (!q && c === ']') br = false;
    if (c === ';' && !q && !br) { out.push(cur); cur = ''; continue; }
    cur += c;
  }
  out.push(cur);
  return out;
}

/** Tokens: { lit } for literal text, { code } for the format characters. */
function tokens(sec) {
  const out = [];
  let code = '';
  const flush = () => { if (code) { out.push({ code }); code = ''; } };
  for (let i = 0; i < sec.length; i++) {
    const c = sec[i];
    if (c === '"') {
      const j = sec.indexOf('"', i + 1);
      flush();
      out.push({ lit: sec.slice(i + 1, j < 0 ? sec.length : j) });
      i = j < 0 ? sec.length : j;
    } else if (c === '\\') {
      flush(); out.push({ lit: sec[i + 1] || '' }); i++;
    } else if (c === '_') {
      flush(); out.push({ lit: ' ' }); i++;
    } else if (c === '*') {
      i++; // fill character: nothing in LaTeX
    } else if (c === '[') {
      const j = sec.indexOf(']', i);
      const inner = sec.slice(i + 1, j < 0 ? sec.length : j);
      const cur = /^\$([^-\]]*)/.exec(inner);
      if (cur) { flush(); if (cur[1]) out.push({ lit: cur[1] }); }
      else if (/^h+$|^m+$|^s+$/i.test(inner)) code += `[${inner}]`; // elapsed time
      // colours and conditions are dropped
      i = j < 0 ? sec.length : j;
    } else code += c;
  }
  flush();
  return out;
}

const isDateCode = (s) => /[dmyhs]/i.test(s.replace(/E[+-]/gi, '').replace(/AM\/PM|A\/P/gi, 'h'));

function pad(n, w) { return String(n).padStart(w, '0'); }

/** Excel serial day → parts (the 1900 system; Excel's phantom 29-02-1900 kept). */
function dateParts(serial) {
  const days = Math.floor(serial);
  let frac = serial - days;
  // seconds of the day, rounded as Excel does
  let secs = Math.round(frac * 86400);
  const ms = Date.UTC(1899, 11, 30) + (days + (secs >= 86400 ? 1 : 0)) * 86400000;
  if (secs >= 86400) secs -= 86400;
  const d = new Date(ms);
  return {
    y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate(), wd: d.getUTCDay(),
    h: Math.floor(secs / 3600), mi: Math.floor((secs % 3600) / 60), s: secs % 60,
    frac: frac * 86400 - Math.floor(frac * 86400), totalH: days * 24 + Math.floor(secs / 3600),
    totalM: days * 1440 + Math.floor(secs / 60), totalS: days * 86400 + secs,
  };
}

function formatDate(v, toks, en) {
  const p = dateParts(v);
  const ampm = toks.some((t) => t.code && /AM\/PM|A\/P/i.test(t.code));
  const months = en ? MONTHS_EN : MONTHS_ES;
  const days = en ? DAYS_EN : DAYS_ES;
  let out = '';
  for (const t of toks) {
    if (t.lit != null) { out += t.lit; continue; }
    const s = t.code;
    const re = /\[h+\]|\[m+\]|\[s+\]|yyyy|yy|mmmmm|mmmm|mmm|mm|m|dddd|ddd|dd|d|hh|h|ss|s|AM\/PM|A\/P|\.0+|./gi;
    const parts = s.match(re) || [];
    for (let k = 0; k < parts.length; k++) {
      const x = parts[k];
      const lx = x.toLowerCase();
      // «m» is minutes right after an hour or right before seconds
      const prev = parts.slice(0, k).reverse().find((q) => /[a-z]/i.test(q));
      const next = parts.slice(k + 1).find((q) => /[a-z]/i.test(q));
      const minutes = /^m{1,2}$/.test(lx) && ((prev && /^h|^\[h/.test(prev.toLowerCase())) || (next && /^s/.test(next.toLowerCase())));
      if (/^\[h+\]$/.test(lx)) out += pad(p.totalH, lx.length - 2);
      else if (/^\[m+\]$/.test(lx)) out += pad(p.totalM, lx.length - 2);
      else if (/^\[s+\]$/.test(lx)) out += pad(p.totalS, lx.length - 2);
      else if (lx === 'yyyy') out += p.y;
      else if (lx === 'yy') out += pad(p.y % 100, 2);
      else if (minutes) out += lx === 'mm' ? pad(p.mi, 2) : p.mi;
      else if (lx === 'mmmmm') out += months[p.mo][0];
      else if (lx === 'mmmm') out += months[p.mo];
      else if (lx === 'mmm') out += months[p.mo].slice(0, 3);
      else if (lx === 'mm') out += pad(p.mo + 1, 2);
      else if (lx === 'm') out += p.mo + 1;
      else if (lx === 'dddd') out += days[p.wd];
      else if (lx === 'ddd') out += days[p.wd].slice(0, 3);
      else if (lx === 'dd') out += pad(p.d, 2);
      else if (lx === 'd') out += p.d;
      else if (lx === 'hh') out += pad(ampm ? ((p.h + 11) % 12) + 1 : p.h, 2);
      else if (lx === 'h') out += ampm ? ((p.h + 11) % 12) + 1 : p.h;
      else if (lx === 'ss') out += pad(p.s, 2);
      else if (lx === 's') out += p.s;
      else if (lx === 'am/pm') out += p.h < 12 ? 'AM' : 'PM';
      else if (lx === 'a/p') out += p.h < 12 ? 'A' : 'P';
      else if (/^\.0+$/.test(lx)) out += '.' + String(Math.round(p.frac * 10 ** (lx.length - 1))).padStart(lx.length - 1, '0');
      else out += x;
    }
  }
  return out;
}

function formatNumberCode(v, toks, { comma }) {
  const all = toks.map((t) => t.code || '').join('');
  const pct = (all.match(/%/g) || []).length;
  let x = v * 100 ** pct;
  const sci = /E[+-]/i.exec(all);
  const dot = comma ? '{,}' : '.';
  const grp = comma ? '.' : ',';
  // the placeholders of the first numeric run
  const numPart = all.replace(/E[+-]0+/i, '');
  const intPat = (numPart.split('.')[0] || '').replace(/[^0#?,]/g, '');
  const decPat = ((numPart.split('.')[1] || '').match(/^[0#?]*/) || [''])[0];
  const thousands = /[0#?],[0#?]/.test(intPat);
  // trailing commas scale by a thousand each
  const scale = (intPat.match(/,+$/) || [''])[0].length;
  if (scale) x /= 1000 ** scale;
  let body;
  if (sci) {
    const decs = decPat.length;
    const [m, e] = Math.abs(x).toExponential(decs).split('e');
    const ex = parseInt(e, 10);
    const ed = (all.slice(sci.index + 2).match(/^0+/) || ['00'])[0].length;
    body = m.replace('.', dot) + 'E' + (ex < 0 ? '-' : '+') + pad(Math.abs(ex), ed);
  } else {
    const minDec = (decPat.match(/0/g) || []).length;
    const maxDec = decPat.length;
    let s = Math.abs(x).toFixed(maxDec);
    let [i, d = ''] = s.split('.');
    if (d.length > minDec) d = d.replace(new RegExp(`0{1,${d.length - minDec}}$`), '');
    const minInt = (intPat.match(/0/g) || []).length;
    if (i === '0' && minInt === 0) i = '';
    i = i.padStart(minInt, '0');
    if (thousands) i = i.replace(/\B(?=(\d{3})+(?!\d))/g, grp);
    body = i + (d ? dot + d : (decPat.length && /[0?]/.test(decPat) ? dot : ''));
  }
  // put the number where its placeholders are, keeping the literals
  let out = '';
  let placed = false;
  for (const t of toks) {
    if (t.lit != null) { out += t.lit; continue; }
    const m = /[0#?.,]+(?:E[+-]0+)?/i.exec(t.code);
    if (!m || placed) { out += t.code.replace(/[0#?,]/g, ''); continue; }
    out += t.code.slice(0, m.index) + body + t.code.slice(m.index + m[0].length);
    placed = true;
  }
  if (!placed) out += body;
  return out;
}

const ESC = { '&': '\\&', '%': '\\%', $: '\\$', '#': '\\#', _: '\\_', '{': '\\{', '}': '\\}', '~': '\\textasciitilde{}', '^': '\\textasciicircum{}', '\\': '\\textbackslash{}' };
const esc = (s) => String(s).replace(/[&%$#_~^\\]/g, (c) => ESC[c]);

/**
 * `v` (a number) as Excel shows it with format `code`, as LaTeX; null when the
 * format is «General» or cannot be read (the caller writes the plain number).
 * `comma`: decimal comma (\celda's «coma», or the document's language).
 */
/**
 * `safe` (the default of a \celda without the «excel» option): only what
 * keeps the value a NUMBER — the decimals of the format, dates and times.
 * No thousands separators, no «%», no currency or text of the format: a
 * value placed inside \num{}, \SI{}, a pgfplots list or a calculation of
 * the document must stay a plain number (2.4.0 put «1,234» and «25\%» there
 * and broke them). \celda[excel]{…} shows everything, as Excel does.
 */
export function excelFormat(v, code, { comma = false, en = false, safe = false } = {}) {
  if (typeof v !== 'number' || !Number.isFinite(v) || !code || /^general$/i.test(code.trim())) return null;
  try {
    const secs = sections(code);
    let sec = secs[0];
    let x = v;
    if (v < 0 && secs.length > 1 && secs[1] !== '') { sec = secs[1]; x = -v; }
    else if (v === 0 && secs.length > 2 && secs[2] !== '') sec = secs[2];
    if (/^@$/.test(sec.trim())) return null;
    const toks = tokens(sec);
    const codeOnly = toks.map((t) => t.code || '').join('');
    let out;
    if (isDateCode(codeOnly) && !/[0#?]/.test(codeOnly.replace(/\.0+/g, ''))) out = formatDate(x, toks, en);
    else if (safe) {
      // the number with the format's decimals, and nothing else
      if (/%/.test(codeOnly) || /E[+-]/i.test(codeOnly)) return null;
      const dec = ((codeOnly.split('.')[1] || '').match(/^[0#?]*/) || [''])[0];
      const minDec = (dec.match(/0/g) || []).length;
      let t = Math.abs(v).toFixed(dec.length);
      if (dec.length > minDec) t = t.replace(new RegExp(`\\.?0{0,${dec.length - minDec}}$`), (m) => (m.startsWith('.') && minDec === 0 ? '' : m.replace(/0+$/, '')));
      t = t.replace(/\.$/, '');
      out = (v < 0 ? '-' : '') + (comma ? t.replace('.', '{,}') : t);
      return out;
    } else {
      out = formatNumberCode(x, toks, { comma });
      // a negative number in the positive section keeps its minus sign
      if (x < 0) out = '-' + out;
    }
    // decimal comma already written as {,}: escape the rest, keep that
    return out.split('{,}').map(esc).join('{,}');
  } catch (_) {
    return null;
  }
}
