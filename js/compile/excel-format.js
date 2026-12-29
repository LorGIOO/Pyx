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

/** x (≥ 0) with `d` decimals rounded as Excel does — on its decimal digits
 *  (15 significant), half away from zero: 1.005 → 1.01 (toFixed says 1.00). */
export function fixed(x, d) {
  const [m, e = '0'] = String(+x.toPrecision(15)).split('e');
  const r = Math.round(+`${m}e${+e + d}`);
  const back = +`${r}e${-d}`;
  return Number.isFinite(back) ? back.toFixed(d) : x.toFixed(d);
}

/** Excel serial day → parts (the 1900 system; Excel's phantom 29-02-1900 kept). */
function dateParts(serial, decimals) {
  // seconds, rounded to the decimals shown: 59.99 s is the next minute
  const unit = 10 ** decimals;
  const ticks = Math.round(+(serial * 86400 * unit).toPrecision(15));
  const all = Math.floor(ticks / unit);
  const days = Math.floor(all / 86400);
  const secs = all - days * 86400;
  const d = new Date(Date.UTC(1899, 11, 30) + (days + (days < 60 ? 1 : 0)) * 86400000);
  return {
    y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate(), wd: d.getUTCDay(),
    h: Math.floor(secs / 3600), mi: Math.floor((secs % 3600) / 60), s: secs % 60,
    frac: ticks - all * unit, totalH: days * 24 + Math.floor(secs / 3600),
    totalM: days * 1440 + Math.floor(secs / 60), totalS: days * 86400 + secs,
  };
}

function formatDate(v, toks, en) {
  const p = dateParts(v, Math.max(0, ...toks.map((t) => (/\.(0+)/.exec(t.code || '') || ['', ''])[1].length)));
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
      else if (/^\.0+$/.test(lx)) out += '.' + pad(p.frac, lx.length - 1);
      else out += x;
    }
  }
  return out;
}

/** 1.5 with «# ?/?» → «1 1/2»; the denominator fixed («# ?/8») or the best one
 *  of so many digits. */
function fraction(x, [, int, , den]) {
  let n = int ? Math.floor(x) : 0;
  const rest = x - n;
  let num = 0, d = +den || 1;
  if (+den) num = Math.round(rest * d);
  else {
    let err = Infinity;
    for (let k = 1; k < 10 ** Math.min(den.length, 4); k++) {
      const e = Math.abs(rest - Math.round(rest * k) / k);
      if (e < err - 1e-12) { err = e; d = k; num = Math.round(rest * k); }
    }
  }
  if (int && num === d) { n++; num = 0; }
  if (int && !num) return String(n);
  return (n ? `${n} ` : '') + `${num}/${d}`;
}

/** The digits of a whole number spread over several groups of placeholders,
 *  from the right: 5551234567 with «(000) 000-0000» → (555) 123-4567. */
function spread(x, toks) {
  let digits = fixed(x, 0);
  let left = toks.reduce((n, t) => n + (t.code || '').replace(/[^0#?]/g, '').length, 0);
  let out = '';
  for (const t of [...toks].reverse()) {
    if (t.lit != null) { out = t.lit + out; continue; }
    for (const c of [...t.code].reverse()) {
      if (!/[0#?]/.test(c)) { out = c + out; continue; }
      const take = --left ? digits.slice(-1) : digits;
      digits = left ? digits.slice(0, -1) : '';
      out = (take || (c === '0' ? '0' : '')) + out;
    }
  }
  return out;
}

const SCI_RE = /E([+-])(0+)/i;

/** `v` (≥ 0) in a section that is not a date. */
function formatNumberCode(v, toks, { comma }) {
  const all = toks.map((t) => t.code || '').join('');
  const pct = (all.match(/%/g) || []).length;
  let x = +(v * 100 ** pct).toPrecision(15);
  const dot = comma ? '{,}' : '.';
  const grp = comma ? '.' : '{,}'; // a comma in braces: no space after it in $…$
  const sci = SCI_RE.exec(all);
  const numPart = all.replace(SCI_RE, '');
  const frac = !sci && /([#0?]+ +)?([#0?]+)\/([#0?]+|\d+)/.exec(all);
  let run = /[0#?.,]+(?:E[+-]0+)?/i;
  let body;
  if (/general/i.test(all)) {
    run = /general/i;
    body = general(x, comma);
  } else if (frac) {
    run = /[#0?][#0? ]*\/[#0?\d]+/;
    body = fraction(x, frac);
  } else {
    // the placeholders of the number; commas after the last one scale by a
    // thousand each, before or after the decimals
    const scale = (numPart.match(/[0#?](,+)(?![0#?,])/) || ['', ''])[1].length;
    if (scale) x /= 1000 ** scale;
    const intPat = (numPart.split('.')[0] || '').replace(/[^0#?,]/g, '');
    const decPat = ((numPart.split('.')[1] || '').match(/^[0#?]*/) || [''])[0];
    const minInt = (intPat.match(/0/g) || []).length;
    if (!sci && !numPart.includes('.') && !/,/.test(intPat) && (numPart.match(/[0#?]+/g) || []).length + toks.length > 2 && /[0#?][^0#?]+[0#?]/.test(toks.map((t) => t.code ?? '\u0001').join(''))) return spread(x, toks);
    let tail = '';
    if (sci) {
      // «##0.0E+0»: exponents that are multiples of the whole digits asked for
      const step = Math.max(1, intPat.replace(/,/g, '').length);
      let e = x ? Math.floor(Math.floor(Math.log10(x) + 1e-12) / step) * step : 0;
      let m = +(x / 10 ** e).toPrecision(15);
      if (+fixed(m, decPat.length) >= 10 ** step) { e += step; m = +(x / 10 ** e).toPrecision(15); }
      x = m;
      tail = `E${e < 0 ? '-' : sci[1] === '+' ? '+' : ''}${pad(Math.abs(e), sci[2].length)}`;
    }
    const minDec = (decPat.match(/0/g) || []).length;
    const maxDec = decPat.length;
    let [i, d = ''] = fixed(x, maxDec).split('.');
    if (d.length > minDec) d = d.replace(new RegExp(`0{1,${d.length - minDec}}$`), '');
    if (i === '0' && minInt === 0) i = '';
    i = i.padStart(minInt, '0');
    if (/[0#?],[0#?]/.test(intPat)) i = i.replace(/\B(?=(\d{3})+(?!\d))/g, grp);
    body = i + (d ? dot + d : '') + tail;
  }
  // put the number where its placeholders are, keeping the literals
  let out = '';
  let placed = false;
  for (const t of toks) {
    if (t.lit != null) { out += t.lit; continue; }
    const m = run.exec(t.code);
    if (!m || placed) { out += t.code.replace(/[0#?,]/g, ''); continue; }
    out += t.code.slice(0, m.index) + body + t.code.slice(m.index + m[0].length);
    placed = true;
  }
  return out;
}

/** A «General» number as Excel shows it: at most 11 characters, so ten
 *  significant digits, no float noise; scientific beyond that. */
export function general(v, comma = false) {
  const a = Math.abs(v);
  const intLen = Math.max(1, Math.floor(a).toString().length);
  let s = fixed(a, a < 1e-4 ? 12 : Math.max(0, 10 - intLen));
  if (s.includes('.')) s = s.replace(/\.?0+$/, '');
  if (a !== 0 && (a >= 1e11 || (a < 1e-4 && (s.length > 11 || !/[1-9]/.test(s))))) {
    const [m, e] = a.toExponential(5).split('e');
    s = `${m.replace(/\.?0+$/, '')}E${e[0]}${pad(e.slice(1), 2)}`;
  }
  if (v < 0 && /[1-9]/.test(s)) s = '-' + s;
  return comma ? s.replace('.', '{,}') : s;
}

/** The section of `code` that applies to `v`, and the number it shows (without
 *  its sign when the section already says it is negative). */
function pick(v, code) {
  const secs = sections(code);
  const conds = secs.map((s) => /\[\s*(<=|>=|<>|<|>|=)\s*(-?[\d.]+(?:E[+-]?\d+)?)\s*\]/i.exec(s));
  if (conds.some(Boolean)) {
    const holds = ([, op, n]) => (op === '<' ? v < +n : op === '>' ? v > +n : op === '<=' ? v <= +n : op === '>=' ? v >= +n : op === '=' ? v === +n : v !== +n);
    let i = secs.slice(0, 3).findIndex((_, k) => (conds[k] ? holds(conds[k]) : k === secs.length - 1 || k === 2 || (k === 1 && v < 0)));
    if (i < 0) i = secs.length - 1;
    return [secs[i], v];
  }
  if (v < 0 && secs.length > 1) return [secs[1], -v];
  if (v === 0 && secs.length > 2) return [secs[2], v];
  return [secs[0], v];
}

const ESC = { '&': '\\&', '%': '\\%', $: '\\$', '#': '\\#', _: '\\_', '{': '\\{', '}': '\\}', '~': '\\textasciitilde{}', '^': '\\textasciicircum{}', '\\': '\\textbackslash{}' };
const esc = (s) => String(s).replace(/[&%$#_~^\\]/g, (c) => ESC[c]);

/**
 * `v` (a number) as Excel shows it with format `code`, as LaTeX; null when the
 * format is «General» or cannot be read (the caller writes the plain number).
 * `comma`: decimal comma (the document's language).
 */
export function excelFormat(v, code, { comma = false, en = false } = {}) {
  if (typeof v !== 'number' || !Number.isFinite(v) || !code || /^general$/i.test(code.trim())) return null;
  try {
    const [sec, x] = pick(v, code);
    if (/^@$/.test(sec.trim())) return null;
    const toks = tokens(sec);
    const codeOnly = toks.map((t) => t.code || '').join('');
    let out;
    if (isDateCode(codeOnly) && !/[0#?]/.test(codeOnly.replace(/\.0+/g, ''))) {
      // Excel has no dates before 1900 (it fills the cell with ####)
      if (x < 0 && !/\[[hms]+\]/i.test(codeOnly)) return null;
      out = formatDate(Math.abs(x), toks, en);
    }
    else out = formatNumberCode(Math.abs(x), toks, { comma });
    // a negative number in the positive section keeps its minus sign
    if (x < 0) out = '-' + out;
    // decimal comma already written as {,}: escape the rest, keep that
    return out.split('{,}').map(esc).join('{,}');
  } catch (_) {
    return null;
  }
}
