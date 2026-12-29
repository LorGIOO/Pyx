/* LaTeX math → Word's own equations (OMML), editable in Word.
 *
 * KaTeX (already in the app) turns the LaTeX — with the document's own
 * macros — into MathML; this file maps MathML onto OMML. The mapping follows
 * the one pandoc's texmath uses (nary for big operators, m:d for growing
 * delimiters, eqArr for aligned rows, m:m for matrices, groupChr for braces). */
import katex from 'katex';
import { parseXml, elems, textOf, find } from './mathml.js';
import { esc } from './xml.js';

const NARY = new Set(['∑', '∏', '∐', '∫', '∬', '∭', '∮', '∯', '∰', '⋃', '⋂', '⨁', '⨂', '⨀', '⨄', '⋁', '⋀']);
const RELATION = /^[=<>≤≥≠≈≡∼≃≅∝∈∉⊂⊃⊆⊇→←↔⇒⇐⇔+−\-±∓,;:]$/;
const FUNC_APPLY = '⁡';
const OPEN = { '(': ')', '[': ']', '{': '}', '⟨': '⟩', '|': '|', '‖': '‖' };
const INVISIBLE = /^[\s\u00a0\u2000-\u200f\u2028-\u202f\u205f-\u2064\ufeff]*$/;
/** Spacing only: \, \! \; \quad (an mspace, or KaTeX's mtext of a nbsp and an invisible separator). */
const isBlank = (n) => typeof n === 'string' ? !n.trim() : (n.tag === 'mspace' || ((n.tag === 'mtext' || n.tag === 'mo') && INVISIBLE.test(textOf(n))));
const VARIANT = {
  bold: ['b', null], italic: ['i', null], 'bold-italic': ['bi', null], normal: ['p', null],
  'double-struck': ['p', 'double-struck'], script: ['p', 'script'], 'bold-script': ['b', 'script'],
  fraktur: ['p', 'fraktur'], 'bold-fraktur': ['b', 'fraktur'], 'sans-serif': ['p', 'sans-serif'],
  'bold-sans-serif': ['b', 'sans-serif'], 'sans-serif-italic': ['i', 'sans-serif'], monospace: ['p', 'monospace'],
};

/** A run of math text. sty: p(lain) b i bi; scr: script family; nor: normal text. */
function run(text, { sty = null, scr = null, nor = false } = {}) {
  if (!text) return '';
  // (a normal text takes no style of formula: its bold and italic are the letter's own)
  if (nor) return `<m:r><m:rPr><m:nor/></m:rPr>${/^(b|i|bi)$/.test(sty || '') ? `<w:rPr>${/b/.test(sty) ? '<w:b/>' : ''}${/i/.test(sty) ? '<w:i/>' : ''}</w:rPr>` : ''}<m:t xml:space="preserve">${esc(text)}</m:t></m:r>`;
  const pr = [scr ? `<m:scr m:val="${scr}"/>` : '', sty ? `<m:sty m:val="${sty}"/>` : ''].join('');
  return `<m:r>${pr ? `<m:rPr>${pr}</m:rPr>` : ''}<m:t xml:space="preserve">${esc(text)}</m:t></m:r>`;
}

const wrap = (tag, inner) => `<m:${tag}>${inner}</m:${tag}>`;
const e = (inner) => wrap('e', inner || run('​'));

function convertChildren(list, ctx) {
  let out = '';
  for (let i = 0; i < list.length; i++) {
    const n = list[i];
    if (typeof n === 'string') { if (n.trim()) out += run(n, { sty: 'p' }); continue; }
    // \left( … \right): an m:d that grows with its content
    // big operators with limits take what follows as their body
    const base = (n.tag === 'munderover' || n.tag === 'msubsup' || n.tag === 'munder' || n.tag === 'mover' || n.tag === 'msub' || n.tag === 'msup') ? elems(n)[0] : null;
    if (base && base.tag === 'mo' && NARY.has(textOf(base).trim())) {
      const kids = elems(n);
      const chr = textOf(base).trim();
      const limLoc = n.tag.startsWith('mun') || n.tag === 'mover' ? 'undOvr' : 'subSup';
      let sub = '', sup = '';
      if (n.tag === 'munderover' || n.tag === 'msubsup') { sub = conv(kids[1], ctx); sup = conv(kids[2], ctx); }
      else if (n.tag === 'munder' || n.tag === 'msub') sub = conv(kids[1], ctx);
      else sup = conv(kids[1], ctx);
      // body: following siblings up to a relation/sign at this level
      let j = i + 1, body = '';
      for (; j < list.length; j++) {
        const s = list[j];
        if (typeof s !== 'string' && s.tag === 'mo' && RELATION.test(textOf(s).trim())) break;
        body += conv(s, ctx);
      }
      i = j - 1;
      out += `<m:nary><m:naryPr><m:chr m:val="${esc(chr)}"/><m:limLoc m:val="${limLoc}"/>${sub ? '' : '<m:subHide m:val="1"/>'}${sup ? '' : '<m:supHide m:val="1"/>'}</m:naryPr><m:sub>${sub}</m:sub><m:sup>${sup}</m:sup>${e(body)}</m:nary>`;
      continue;
    }
    // sin x, lim_{…} x: a function applied to the next element
    const next = list[i + 1];
    if (next && typeof next !== 'string' && next.tag === 'mo' && textOf(next) === FUNC_APPLY) {
      // the argument: skip thin/negative spaces (\exp\!\left[…]), then one
      // element — or, for a plain bracket, everything up to its partner
      let j = i + 2;
      while (j < list.length && isBlank(list[j])) j++;
      let arg = '';
      const a = list[j];
      if (a && typeof a !== 'string' && a.tag === 'mo' && OPEN[textOf(a).trim()]) {
        const open = textOf(a).trim(), close = OPEN[open];
        let depth = 0, k = j;
        for (; k < list.length; k++) {
          const s = list[k];
          const tt = typeof s !== 'string' && s.tag === 'mo' ? textOf(s).trim() : '';
          if (tt === open) depth++;
          else if (tt === close && --depth === 0) break;
        }
        if (k < list.length) {
          arg = `<m:d><m:dPr><m:begChr m:val="${esc(open)}"/><m:endChr m:val="${esc(close)}"/><m:grow m:val="0"/></m:dPr>${e(convertChildren(list.slice(j + 1, k), ctx))}</m:d>`;
          j = k;
        } else arg = conv(a, ctx);
      } else if (a) arg = conv(a, ctx);
      out += `<m:func><m:fName>${conv(n, ctx, true)}</m:fName>${e(arg)}</m:func>`;
      i = a ? j : i + 1;
      continue;
    }
    out += conv(n, ctx);
  }
  return out;
}

function conv(n, ctx, fname = false) {
  if (!n) return '';
  if (typeof n === 'string') return n.trim() ? run(n, { sty: 'p' }) : '';
  const k = elems(n);
  switch (n.tag) {
    case 'math': case 'semantics': case 'mstyle': case 'mpadded': case '#root':
      return convertChildren(n.children.filter((c) => typeof c === 'string' || c.tag !== 'annotation'), ctx);
    case 'mrow': {
      const first = k[0], last = k[k.length - 1];
      if (k.length >= 2 && first.tag === 'mo' && last.tag === 'mo' && first.attrs.fence === 'true' && last.attrs.fence === 'true') {
        const inner = k.slice(1, -1);
        // a separator \middle| splits the content
        const parts = [[]];
        for (const c of inner) {
          if (c.tag === 'mo' && c.attrs.fence === 'true') parts.push([]); else parts[parts.length - 1].push(c);
        }
        const sep = inner.find((c) => c.tag === 'mo' && c.attrs.fence === 'true');
        const bar = (s) => s.replace(/∣/g, '|').replace(/∥/g, '‖'), beg = bar(textOf(first)), end = bar(textOf(last));
        // binom: (mfrac linethickness=0) → the fraction keeps no bar
        return `<m:d><m:dPr><m:begChr m:val="${esc(beg)}"/>${sep ? `<m:sepChr m:val="${esc(textOf(sep))}"/>` : ''}<m:endChr m:val="${esc(end)}"/><m:grow m:val="1"/></m:dPr>${parts.map((p) => e(convertChildren(p, ctx))).join('')}</m:d>`;
      }
      return convertChildren(n.children, ctx);
    }
    case 'mi': {
      const t = textOf(n);
      const v = n.attrs.mathvariant;
      if (v && VARIANT[v]) { const [sty, scr] = VARIANT[v]; return run(t, { sty, scr }); }
      // one letter: italic (Word's default); a name (sin, log, d): upright
      return run(t, { sty: [...t].length > 1 ? 'p' : null });
    }
    case 'mn': return run(textOf(n), { sty: 'p' });
    case 'mo': {
      const t = textOf(n);
      if (t === FUNC_APPLY || t === '⁢' || t === '⁣') return '';
      return run(t, { sty: 'p' });
    }
    case 'mtext': {
      const t = textOf(n);
      // spacing written as text: a thin space (\,) stays thin, a negative or
      // zero-width one (\!, U+2063…) is nothing in Word — never a visible box
      if (INVISIBLE.test(t)) {
        const w = t.replace(/[\u200b-\u200f\u2028\u2029\u2060-\u2064\ufeff]/g, '');
        return w && !/\u2063/.test(t) ? run(w, { sty: 'p' }) : '';
      }
      return run(t, { nor: true, sty: 'p' });
    }
    case 'ms': return run(`"${textOf(n)}"`, { nor: true, sty: 'p' });
    case 'mspace': {
      const w = parseFloat(n.attrs.width || '0');
      if (w >= 1.5) return run('  ', { sty: 'p' });
      if (w >= 0.8) return run(' ', { sty: 'p' });
      if (w > 0.2) return run(' ', { sty: 'p' });
      return '';
    }
    case 'mfrac': {
      const noBar = /^0(px|em|pt)?$/.test(n.attrs.linethickness || '');
      return `<m:f>${noBar ? '<m:fPr><m:type m:val="noBar"/></m:fPr>' : ''}<m:num>${conv(k[0], ctx)}</m:num><m:den>${conv(k[1], ctx)}</m:den></m:f>`;
    }
    case 'msqrt': return `<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/>${e(convertChildren(n.children, ctx))}</m:rad>`;
    case 'mroot': return `<m:rad><m:deg>${conv(k[1], ctx)}</m:deg>${e(conv(k[0], ctx))}</m:rad>`;
    case 'msup': return `<m:sSup>${e(conv(k[0], ctx))}<m:sup>${conv(k[1], ctx)}</m:sup></m:sSup>`;
    case 'msub': return `<m:sSub>${e(conv(k[0], ctx))}<m:sub>${conv(k[1], ctx)}</m:sub></m:sSub>`;
    case 'msubsup': return `<m:sSubSup>${e(conv(k[0], ctx))}<m:sub>${conv(k[1], ctx)}</m:sub><m:sup>${conv(k[2], ctx)}</m:sup></m:sSubSup>`;
    case 'mmultiscripts': return `<m:sSubSup>${e(conv(k[0], ctx))}<m:sub>${conv(k[1], ctx)}</m:sub><m:sup>${conv(k[2], ctx)}</m:sup></m:sSubSup>`;
    case 'mover': case 'munder': {
      const over = n.tag === 'mover';
      const mark = k[1];
      const mt = mark && mark.tag === 'mo' ? textOf(mark).trim() : '';
      const body = conv(k[0], ctx);
      if (mark && !textOf(mark).replace(/[\s\u200b\u2061]/g, '')) return body; // (an empty one: Word would print a box)
      if (mt && /^[‾¯_―─]$/.test(mt)) return `<m:bar><m:barPr><m:pos m:val="${over ? 'top' : 'bot'}"/></m:barPr>${e(body)}</m:bar>`;
      if (mt && /^[⏞⏟⏜⏝⎴⎵]$/.test(mt)) return `<m:groupChr><m:groupChrPr><m:chr m:val="${mt}"/><m:pos m:val="${over ? 'top' : 'bot'}"/><m:vertJc m:val="${over ? 'bot' : 'top'}"/></m:groupChrPr>${e(body)}</m:groupChr>`;
      if (over && mt && (n.attrs.accent === 'true' || mt.length === 1) && /^[\^ˆ~˜˙¨ˊˋ˘ˇ→←⃗.´`]$/.test(mt)) {
        const chr = { '^': '̂', 'ˆ': '̂', '~': '̃', '˜': '̃', '˙': '̇', '.': '̇', '¨': '̈', 'ˊ': '́', '´': '́', 'ˋ': '̀', '`': '̀', '˘': '̆', 'ˇ': '̌', '→': '⃗', '⃗': '⃗', '←': '⃖' }[mt] || mt;
        return `<m:acc><m:accPr><m:chr m:val="${chr}"/></m:accPr>${e(body)}</m:acc>`;
      }
      if (mt && /^[→←↔⇒⇐⇔]$/.test(mt) && mark.attrs.stretchy === 'true') {
        return `<m:groupChr><m:groupChrPr><m:chr m:val="${mt}"/><m:pos m:val="${over ? 'top' : 'bot'}"/></m:groupChrPr>${e(body)}</m:groupChr>`;
      }
      return over
        ? `<m:limUpp>${e(body)}<m:lim>${conv(mark, ctx)}</m:lim></m:limUpp>`
        : `<m:limLow>${e(body)}<m:lim>${conv(mark, ctx)}</m:lim></m:limLow>`;
    }
    case 'munderover':
      for (const x of [1, 2]) if (!textOf(k[x]).replace(/[\s\u200b\u2061]/g, '')) return conv({ ...n, tag: x === 1 ? 'mover' : 'munder', children: [k[0], k[3 - x]] }, ctx);
      return `<m:limUpp>${e(`<m:limLow>${e(conv(k[0], ctx))}<m:lim>${conv(k[1], ctx)}</m:lim></m:limLow>`)}<m:lim>${conv(k[2], ctx)}</m:lim></m:limUpp>`;
    case 'menclose': {
      const notes = (n.attrs.notation || '').split(/\s+/);
      const body = convertChildren(n.children, ctx);
      if (notes.some((x) => /strike/.test(x))) {
        const fl = notes.includes('updiagonalstrike') ? '<m:strikeBLTR m:val="1"/>' : '';
        const bl = notes.includes('downdiagonalstrike') ? '<m:strikeTLBR m:val="1"/>' : '';
        const h = notes.includes('horizontalstrike') ? '<m:strikeH m:val="1"/>' : '';
        return `<m:borderBox><m:borderBoxPr><m:hideTop m:val="1"/><m:hideBot m:val="1"/><m:hideLeft m:val="1"/><m:hideRight m:val="1"/>${fl}${bl}${h}</m:borderBoxPr>${e(body)}</m:borderBox>`;
      }
      return `<m:borderBox>${e(body)}</m:borderBox>`;
    }
    case 'mphantom': return `<m:phant><m:phantPr><m:show m:val="0"/></m:phantPr>${e(convertChildren(n.children, ctx))}</m:phant>`;
    case 'mtable': return table(n, ctx);
    default: return convertChildren(n.children, ctx);
  }
}

/** Rows and cells of an mtable: [[cellNode]] */
const rowsOf = (n) => elems(n).filter((r) => r.tag === 'mtr' || r.tag === 'mlabeledtr').map((r) => elems(r).filter((c) => c.tag === 'mtd'));

function table(n, ctx) {
  const rows = rowsOf(n);
  const align = (n.attrs.columnalign || '').split(/\s+/);
  // aligned/align: right left right left… → Word's equation array with & points
  // a third column (handcalcs: a &= b &= c): right-aligned, a gap before it. In
  // Word every other & only spaces, so each row gets an even number of columns
  if (align.length === 3 && align.join() === 'right,left,right') {
    return `<m:eqArr>${rows.map((r) => e(`${conv(r[0], ctx)}${run('&')}${r[1] ? conv(r[1], ctx) : ''}${r[2] ? `${run('&')}${run('\u2003', { sty: 'p' })}${conv(r[2], ctx)}${run('&')}` : ''}`)).join('')}</m:eqArr>`;
  }
  const rl = align.length >= 2 && align.every((a, i) => a === (i % 2 ? 'left' : 'right'));
  if (rl || (rows.every((r) => r.length === 1) && rows.length > 1)) {
    return `<m:eqArr>${rows.map((r) => e(r.map((c) => conv(c, ctx)).join(run('&')))).join('')}</m:eqArr>`;
  }
  const cols = Math.max(1, ...rows.map((r) => r.length));
  const jc = (i) => ({ left: 'left', right: 'right' }[align[i] || align[align.length - 1]] || 'center');
  const mcs = Array.from({ length: cols }, (_, i) => `<m:mc><m:mcPr><m:count m:val="1"/><m:mcJc m:val="${jc(i)}"/></m:mcPr></m:mc>`).join('');
  return `<m:m><m:mPr><m:baseJc m:val="center"/><m:plcHide m:val="1"/><m:mcs>${mcs}</m:mcs></m:mPr>${rows.map((r) => `<m:mr>${Array.from({ length: cols }, (_, i) => e(r[i] ? conv(r[i], ctx) : '')).join('')}</m:mr>`).join('')}</m:m>`;
}

/** LaTeX (without $ delimiters) → MathML text via KaTeX. */
export function latexToMathml(tex, { display = false, macros = {} } = {}) {
  return katex.renderToString(tex, {
    output: 'mathml', displayMode: display, throwOnError: true, strict: 'ignore', trust: false,
    macros: { ...macros },
  });
}

/** LaTeX → an <m:oMath> (inline) element. Throws when KaTeX cannot read it. */
export function latexToOmml(tex, opts = {}) {
  const ml = latexToMathml(tex, opts);
  const math = find(parseXml(ml), 'math');
  return `<m:oMath>${mergeRuns(conv(math, {}) || run('​'))}</m:oMath>`;
}

/** Upright letters side by side (kN, max, sen) in one run: one word to Word. */
const UPRIGHT = /<m:r><m:rPr><m:sty m:val="p"\/><\/m:rPr><m:t xml:space="preserve">(\p{L}+)<\/m:t><\/m:r><m:r><m:rPr><m:sty m:val="p"\/><\/m:rPr><m:t xml:space="preserve">(\p{L}+)<\/m:t><\/m:r>/gu;
function mergeRuns(x) {
  let prev;
  do { prev = x; x = x.replace(UPRIGHT, '<m:r><m:rPr><m:sty m:val="p"/></m:rPr><m:t xml:space="preserve">$1$2</m:t></m:r>'); } while (x !== prev);
  return x;
}
