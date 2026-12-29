/* The shorthands of physics, braket, diffcoeff and derivative in a formula,
 * written out: \dv[2]{y}{x}, \norm{v}, \qty(…), \braket{a}{b}, \mqty(…)… */
import { Src } from './reader.js';

const ONE = {
  norm: ['\\left\\lVert ', '\\right\\rVert '], abs: ['\\left|', '\\right|'], order: ['\\mathcal{O}\\left(', '\\right)'],
  bra: ['\\left\\langle ', '\\right|'], ket: ['\\left|', '\\right\\rangle '], vb: ['\\mathbf{', '}'], va: ['\\vec{\\mathbf{', '}}'], vu: ['\\hat{\\mathbf{', '}}'],
  qq: ['\\quad\\text{', '}\\quad '], Set: ['\\left\\{', '\\right\\}'], pmqty: ['\\begin{pmatrix}', '\\end{pmatrix}'], bmqty: ['\\begin{bmatrix}', '\\end{bmatrix}'], vmqty: ['\\begin{vmatrix}', '\\end{vmatrix}'],
};
const NONE = {
  laplacian: '\\nabla^2 ', grad: '\\nabla ', div: '\\nabla\\cdot ', curl: '\\nabla\\times ', cross: '\\times ', vdot: '\\cdot ', qc: ',\\quad ', cp: '\\times ', dotproduct: '\\cdot ', crossproduct: '\\times ',
  ...Object.fromEntries(['tr', 'Tr', 'rank', 'erf', 'Res'].map((n) => [n, `\\operatorname{${n}}`])), qif: '\\quad\\text{if}\\quad ', qand: '\\quad\\text{and}\\quad ', qor: '\\quad\\text{or}\\quad ',
};
const D = { dv: '\\mathrm{d}', odv: '\\mathrm{d}', derivative: '\\mathrm{d}', diff: '\\mathrm{d}', pdv: '\\partial ', diffp: '\\partial ', partialderivative: '\\partial ', fdv: '\\delta ' };
const PAIR = { '(': ')', '[': ']', '|': '|', '{': '}' }, SHAPE = { '(': 'pmatrix', '[': 'bmatrix', '|': 'vmatrix', '{': 'matrix' };

export function physics(tex) {
  const src = new Src(tex);
  let out = '';
  const arg = () => physics(src.readArg());
  // what an opening ( [ | or { holds, up to its own closing one
  const until = () => {
    src.skipWs(true);
    const open = src.s[src.i], close = PAIR[open];
    if (!close) return null;
    if (open === '{') return [open, arg()];
    let depth = 0, k = src.i + 1;
    for (; k < src.s.length; k++) {
      const c = src.s[k];
      if (c === '\\') { k++; continue; }
      if (c === '{') { k = src.groupEnd(k) - 1; continue; }
      if (c === close && !depth) break;
      if (c === open) depth++; else if (c === close) depth--;
    }
    if (k >= src.s.length) return null;
    const body = src.s.slice(src.i + 1, k);
    src.i = k + 1;
    return [open, physics(body)];
  };
  while (!src.done) {
    const m = /^\\([A-Za-z]+)\*?(?![A-Za-z])/.exec(src.s.slice(src.i, src.i + 40)), n = m && m[1];
    if (!m) { if (src.s[src.i] === '\\') out += src.s[src.i++]; out += src.s[src.i++] ?? ''; continue; }
    src.i += m[0].length;
    const own = (o) => Object.hasOwn(o, n);
    if (own(ONE)) out += ONE[n][0] + arg() + ONE[n][1];
    else if (own(NONE)) out += NONE[n];
    else if (own(D)) {
      const pow = src.readOpt(), d = D[n], a = arg(), b = src.nextIsGroup() ? arg() : null, c = b !== null && d === '\\partial ' && src.nextIsGroup() ? arg() : null, p = pow ? `^{${pow}}` : '';
      out += b === null ? `\\frac{${d}${p}}{${d}${a}${p}}` : c !== null ? `\\frac{\\partial^2 ${a}}{\\partial ${b}\\,\\partial ${c}}` : `\\frac{${d}${p}${a}}{${d}${b}${p}}`;
    } else if (n === 'dd' || n === 'differential') {
      const pow = src.readOpt();
      out += `\\,\\mathrm{d}${pow ? `^{${pow}}` : ''}`;
      if (/[({]/.test(src.s[src.i] || '')) { const u = until(); if (u) out += u[0] === '(' ? `(${u[1]})` : u[1]; }
    } else if (/^(qty|quantity|mqty|matrixquantity|eval|evaluated)$/.test(n)) {
      const u = until();
      if (!u) continue;
      const [o, body] = u;
      if (n[0] === 'm') out += `\\begin{${SHAPE[o]}}${body}\\end{${SHAPE[o]}}`;
      else if (n[0] === 'e') out += `\\left.${body}\\right|`;
      else if (o === '{' && /[[{]/.test(src.s[src.i] || '')) out += `${m[0]}{${body}}`; // (siunitx's \qty{5}{m})
      else out += o === '{' ? `\\left\\{${body}\\right\\}` : `\\left${o}${body}\\right${PAIR[o]}`;
    } else if (/^(comm|commutator|acomm|anticommutator|pb|poissonbracket)$/.test(n)) { const a = arg(), b = arg(), s = n[0] === 'c' ? '[]' : null; out += s ? `\\left[${a},${b}\\right]` : `\\left\\{${a},${b}\\right\\}`; }
    else if (/^(braket|Braket|ip|innerproduct)$/.test(n)) { const a = arg(); out += src.nextIsGroup() ? `\\left\\langle ${a}\\middle|${arg()}\\right\\rangle ` : `\\left\\langle ${a}\\right\\rangle `; }
    else if (/^(ketbra|dyad|op|outerproduct)$/.test(n)) { const a = arg(); out += `\\left|${a}\\right\\rangle\\left\\langle ${src.nextIsGroup() ? arg() : a}\\right|`; }
    else if (/^(ev|expval|expectationvalue)$/.test(n)) { const a = arg(), b = src.nextIsGroup() ? arg() : null; out += b === null ? `\\left\\langle ${a}\\right\\rangle ` : `\\left\\langle ${b}\\middle|${a}\\middle|${b}\\right\\rangle `; }
    else if (/^(mel|matrixel|matrixelement)$/.test(n)) out += `\\left\\langle ${arg()}\\middle|${arg()}\\middle|${arg()}\\right\\rangle `;
    else out += m[0];
  }
  return out;
}
