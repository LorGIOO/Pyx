/* TeX lengths → points, and siunitx numbers and units → text. */

const UNIT_PT = { pt: 1, bp: 72.27 / 72, mm: 72.27 / 25.4, cm: 72.27 / 2.54, in: 72.27, pc: 12, dd: 1238 / 1157, cc: 14856 / 1157, sp: 1 / 65536, px: 72.27 / 96 };

/** A TeX length ("0.5\textwidth", "3cm", "2em", "\linewidth-2\fboxsep") → points (TeX pt ≈ PostScript pt). */
export function lengthPt(expr, env = {}) {
  const s = String(expr || '').replace(/\s+(?:plus|minus)\b.*$/, '').replace(/\\(?:dimexpr|glueexpr|relax|real)(?![A-Za-z])/g, '').replace(/[\s{}]+/g, '');
  if (!s) return null;
  // one signed number, unit or register at a time, with calc's * and /
  let sum = 0, rest = s;
  for (let first = true; rest; first = false) {
    const m = /^([-+]*)([\d.,]*)(\\[A-Za-z@]+|[a-z]{2})?((?:[*/][\d.,]+)*)/.exec(rest);
    if (!m || !m[0] || (!first && !m[1])) return null;
    let f = m[2] ? parseFloat(m[2].replace(',', '.')) : 1;
    if (!Number.isFinite(f)) return null;
    if ((m[1].match(/-/g) || []).length % 2) f = -f;
    const unit = m[3], tail = m[4];
    // (2*\baselineskip: the number first)
    if (!unit) {
      const n = /^\*(\\[A-Za-z@]+|[\d.]+[a-z]{2})/.exec(rest.slice(m[0].length - tail.length));
      if (!n) return null;
      const v = lengthPt(n[1], env);
      if (v == null) return null;
      sum += f * v;
      rest = rest.slice(m[0].length - tail.length + n[0].length);
      continue;
    }
    const v = unitPt(unit, env);
    if (v == null) return null;
    let t = f * v;
    for (const [, op, k] of tail.matchAll(/([*/])([\d.,]+)/g)) { const n = parseFloat(k.replace(',', '.')); t = op === '*' ? t * n : t / n; }
    sum += t;
    rest = rest.slice(m[0].length);
  }
  return sum;
}
function unitPt(u, env) {
  if (u[0] === '\\') return env[u.slice(1)] ?? null;
  if (u === 'em') return env.em || 10;
  if (u === 'ex') return (env.em || 10) * 0.43;
  return UNIT_PT[u] ? (UNIT_PT[u] * 72) / 72.27 : null;
}

const PREFIX = {
  quecto: 'q', ronto: 'r', yocto: 'y', zepto: 'z', atto: 'a', femto: 'f', pico: 'p', nano: 'n', micro: 'µ', milli: 'm', centi: 'c', deci: 'd',
  deca: 'da', deka: 'da', hecto: 'h', kilo: 'k', mega: 'M', giga: 'G', tera: 'T', peta: 'P', exa: 'E', zetta: 'Z', yotta: 'Y',
};
const UNIT = {
  metre: 'm', meter: 'm', gram: 'g', second: 's', ampere: 'A', kelvin: 'K', mole: 'mol', candela: 'cd', newton: 'N', pascal: 'Pa',
  joule: 'J', watt: 'W', volt: 'V', ohm: 'Ω', hertz: 'Hz', coulomb: 'C', farad: 'F', henry: 'H', siemens: 'S', tesla: 'T', weber: 'Wb',
  lumen: 'lm', lux: 'lx', becquerel: 'Bq', gray: 'Gy', sievert: 'Sv', katal: 'kat', radian: 'rad', steradian: 'sr', litre: 'L', liter: 'L',
  tonne: 't', minute: 'min', hour: 'h', day: 'd', degree: '°', arcminute: '′', arcsecond: '″', degreeCelsius: '°C', celsius: '°C', percent: '%',
  bar: 'bar', electronvolt: 'eV', bel: 'B', decibel: 'dB', neper: 'Np', hectare: 'ha', angstrom: 'Å', astronomicalunit: 'au', dalton: 'Da',
  kilogram: 'kg', byte: 'B', bit: 'bit', mmHg: 'mmHg', knot: 'kn', nauticalmile: 'M',
  // abbreviations
  km: 'km', m: 'm', cm: 'cm', mm: 'mm', um: 'µm', nm: 'nm', kg: 'kg', g: 'g', mg: 'mg', s: 's', ms: 'ms', us: 'µs', ns: 'ns',
  kN: 'kN', N: 'N', MN: 'MN', Pa: 'Pa', kPa: 'kPa', MPa: 'MPa', GPa: 'GPa', J: 'J', kJ: 'kJ', W: 'W', kW: 'kW', MW: 'MW',
  V: 'V', kV: 'kV', mV: 'mV', A: 'A', mA: 'mA', Hz: 'Hz', kHz: 'kHz', MHz: 'MHz', GHz: 'GHz', K: 'K', L: 'L', mL: 'mL', ml: 'ml', h: 'h', min: 'min', t: 't',
};

/** A siunitx unit (\kilo\newton\per\metre\squared or "kN/m") → text, e.g. "kN m⁻¹". */
export function siUnit(src, { perMode = 'power' } = {}) {
  let s = String(src || '').trim();
  if (!/\\/.test(s)) return s.replace(/\^\{?(-?\d+)\}?/g, (m, n) => sup(n)).replace(/\*/g, '·').replace(/~/g, ' ');
  const parts = [];
  let prefix = '', per = false, pre = '';
  const re = /\\([A-Za-z]+)(?:\{([^}]*)\})?|([^\\\s]+)/g;
  let m;
  const push = (sym, pow = 1) => { parts.push({ sym: prefix + sym, pow: per ? -pow : pow }); prefix = ''; per = false; };
  while ((m = re.exec(s))) {
    if (m[3]) { if (m[3] === '/') per = true; else if (m[3] !== '.') push(m[3]); continue; }
    const n = m[1];
    if (n === 'per') { per = true; continue; }
    if (n === 'square') { pre = 2; continue; }
    if (n === 'cubic') { pre = 3; continue; }
    if (n === 'squared' || n === 'cubed' || n === 'tothe' || n === 'raiseto') {
      const p = n === 'squared' ? 2 : n === 'cubed' ? 3 : +m[2] || 1;
      const last = parts[parts.length - 1];
      if (last) last.pow = last.pow < 0 ? -p : p;
      continue;
    }
    if (PREFIX[n] !== undefined) { prefix += PREFIX[n]; continue; }
    if (UNIT[n] !== undefined) { push(UNIT[n], pre || 1); pre = ''; continue; }
    if (n === 'of') continue;
  }
  if (perMode === 'symbol' && parts.some((p) => p.pow < 0)) {
    const num = parts.filter((p) => p.pow > 0).map((p) => p.sym + (p.pow > 1 ? sup(p.pow) : '')).join('·') || '1';
    const den = parts.filter((p) => p.pow < 0).map((p) => p.sym + (p.pow < -1 ? sup(-p.pow) : '')).join('·');
    return `${num}/${den}`;
  }
  return parts.map((p) => p.sym + (p.pow !== 1 ? sup(p.pow) : '')).join(' ');
}

const SUP = { '-': '⁻', 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', '.': '·' };
export const sup = (n) => String(n).split('').map((c) => SUP[c] ?? c).join('');

/** A siunitx number: "12345.678e3" → "12 345,678 × 10³" (decimal marker as configured). */
export function siNum(src, { decimal = '.', group = true } = {}) {
  const s = String(src || '').trim().replace(/\s+/g, '').replace(/\\pm/g, '±');
  const m = /^([-+±]?)(\d*)(?:[.,](\d*))?(?:[eEdD]([-+]?\d+))?(.*)$/.exec(s);
  if (!m || (!m[2] && !m[3])) return s;
  let int = m[2] || '0';
  if (group && int.length > 4) int = int.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  let out = (m[1] === '-' ? '−' : m[1]) + int + (m[3] !== undefined && m[3] !== '' ? decimal + m[3] : '');
  if (m[4] !== undefined) out += ` × 10${sup(String(+m[4]))}`;
  return out + (m[5] || '');
}
