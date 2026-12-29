/* Code (verbatim, listings, minted, fancyvrb) and theorem-like environments.
 * Code keeps the colours the PDF shows (syntax highlighting included). */
import { Converter } from './convert.js';
import { env } from './h-text.js';
import { rx } from './reader.js';

const squash = (s) => String(s).normalize('NFKC').replace(/\s+/g, '');

const CODE = ['verbatim', 'verbatim*', 'Verbatim', 'BVerbatim', 'LVerbatim', 'lstlisting', 'minted', 'pyglist', 'spverbatim', 'code', 'sourcecode', 'pycode', 'pyconsole', 'pyverbatim', 'tcblisting'];

env({
  ...Object.fromEntries(CODE.map((n) => [n, function (src, name) {
    // the body is raw text: read it before anything interprets it
    const re = new RegExp(`\\\\end\\s*\\{${rx(name)}\\}`);
    let rest = src.s.slice(src.i);
    let opt = null, lang = null;
    if (name !== 'verbatim' && name !== 'verbatim*') {
      const o = /^\s*\[([^\]\n]*)\]/.exec(rest);
      if (o) { opt = o[1]; rest = rest.slice(o[0].length); }
      if (name === 'minted') { const l = /^\s*\{([^}]*)\}/.exec(rest); if (l) { lang = l[1]; rest = rest.slice(l[0].length); } }
    }
    const m = re.exec(rest);
    const body = m ? rest.slice(0, m.index) : rest;
    src.s = m ? rest.slice(m.index + m[0].length) : '';
    src.i = 0;
    void lang;
    const caption = opt && /caption\s*=\s*\{?([^,}]*)\}?/.exec(opt);
    const label = opt && /label\s*=\s*\{?([^,}]*)\}?/.exec(opt);
    if (caption) { this.caption(caption[1], 'listing'); if (label) this.label(label[1].trim()); }
    this.codeBlock(body.replace(/^[ \t]*\n/, '').replace(/\n[ \t]*$/, ''), name === 'lstlisting' ? this.lstOptions(opt) : name === 'minted' ? (opt || '') : (opt || ''), name === 'lstlisting');
  }])),
  comment(src) { src.readEnv('comment'); },
  alltt(src) { const body = src.readEnv('alltt'); this.endPar(); this.grouped(() => { this.top.tt = true; this.run(body.replace(/\n/g, '\\newline ')); this.endPar(); }); },
});

Object.assign(Converter.prototype, {
  /** The listings options in force: \lstset, the styles it names, and the block's own. */
  lstOptions(own) {
    const all = [...(this.lstGlobal || []), own || ''].join(',');
    let out = '';
    for (const part of all.split(/,(?![^{]*\})/)) {
      const st = /^\s*style\s*=\s*\{?([^}]*)\}?\s*$/.exec(part);
      if (st && this.lstStyles && this.lstStyles[st[1].trim()]) out += `,${this.lstStyles[st[1].trim()]}`;
      else out += `,${part}`;
    }
    return out;
  },

  codeBlock(text, opt = '', outside = false) {
    this.endPar();
    const lines = text.replace(/\t/g, '    ').split('\n');
    const pdf = this.pdf;
    // background, frame and margins of the block (listings / fancyvrb options)
    const o = (k) => { const m = new RegExp(`(?:^|,)\\s*${k}\\s*=\\s*(\\{(?:[^{}]|\\{[^{}]*\\})*\\}|[^,]+)`).exec(opt); return m ? m[1].trim().replace(/^\\{([\\s\\S]*)\\}$/, '$1') : null; };
    const colorArg = (v) => (v ? this.colorOf(v.replace(/^\\color\s*/, '').replace(/^\{|\}$/g, '').trim()) : null);
    const bg = colorArg(o('backgroundcolor') || o('bgcolor'));
    const frame = o('frame');
    const ruleW = o('framerule') != null ? this.len(o('framerule')) : 0.4;
    const ruleC = colorArg(o('rulecolor')) || '000000';
    const sides = !frame || frame === 'none' || ruleW < 0.05 ? [] : frame === 'single' || frame === 'shadowbox' ? ['top', 'bottom', 'left', 'right'] : frame === 'lines' || frame === 'tb' || frame === 'bt' ? ['top', 'bottom'] : frame === 'leftline' ? ['left'] : frame === 'topline' ? ['top'] : frame === 'bottomline' ? ['bottom'] : /^[tblr]+$/i.test(frame) ? Object.entries({ t: 'top', b: 'bottom', l: 'left', r: 'right' }).filter(([k]) => frame.toLowerCase().includes(k)).map(([, v]) => v) : [];
    const sep = o('framesep') != null ? this.len(o('framesep')) : 3;
    const border = sides.length || bg ? Object.fromEntries(['top', 'bottom', 'left', 'right'].map((k) => [k, sides.includes(k) ? { color: ruleC, width: ruleW, space: sep } : bg ? { color: bg, width: 0.25, space: sep } : null]).filter(([, v]) => v)) : null;
    const xl = o('xleftmargin') ? this.len(o('xleftmargin')) : 0, xr = o('xrightmargin') ? this.len(o('xrightmargin')) : 0;
    const above = o('aboveskip') ? this.len(o('aboveskip')) : null;
    const inside = border && !outside ? sep : 0; // (listings draws its box around the text, the others the text in the box)
    lines.forEach((line, n) => {
      const p = this.openPar('Code');
      p.keep = true;
      if (bg) p.pPr.shd = bg;
      if (border) p.pPr.border = border;
      if (xl || xr || border) p.pPr.ind = { ...(p.pPr.ind || {}), left: xl + inside, right: xr + inside };
      if (n === 0 && above != null) p.pPr.spacing = { ...(p.pPr.spacing || {}), before: above + (border ? sep : 0) };
      const runs = pdf && line.trim() ? this.colorize(line) : null;
      // its number, in the margin or before the code
      if (runs?.number) {
        const { text, f, x } = runs.number, left = p.pPr.ind?.left || 0;
        p.pPr.ind = { ...(p.pPr.ind || {}), left, hanging: left - x };
        p.pPr.tabs = [{ val: 'left', pos: left }];
        p.runs.push({ t: 'text', text, f }, { t: 'tab' });
      }
      if (runs) p.runs.push(...runs);
      else if (line) p.runs.push({ t: 'text', text: line, f: {} });
      this.par = p;
      this.endPar();
    });
    // the block stays together when short
    const blocks = this.container.blocks;
    if (lines.length < 12) for (let k = blocks.length - lines.length; k < blocks.length - 1; k++) if (blocks[k] && blocks[k].t === 'p') blocks[k].pPr.keepNext = true;
    this.pending.noIndent = true;
  },

  /** A line of code with the colours and weights it has in the PDF. */
  colorize(line) {
    const pdf = this.pdf;
    const key = squash(line);
    if (key.length < 3) return null;
    const hit = pdf.find(line, { move: false });
    const num = hit && hit.at ? pdf.prefixOf(hit) : '';
    if (!hit || (hit.at && !/^\d{1,4}$/.test(num)) || hit.line.key.length - hit.at > key.length + 8) return null;
    pdf.cursor = Math.max(pdf.cursor, hit.line.i + 1);
    // the distance from one line of code to the next
    const prev = pdf.lines[hit.line.i - 1];
    if (prev && prev === this.lastCode && prev.page === hit.line.page) (this.codePitch ||= []).push(hit.line.y - prev.y);
    this.lastCode = hit.line;
    const { family, size } = pdf.styleAt(hit);
    (this.measured.code ||= []).push({ size, family, mono: true });
    // (listings sets each letter in a column wider than the letter)
    const its = hit.line.items.filter((it) => it.font.mono && it.ems?.length), a = its[0], z = its.at(-1);
    const own = a && a.ems[0] * a.size, n = z && line.lastIndexOf(z.str.trim()) - line.indexOf(a.str.trim());
    if (n > 5) (this.codeSpace ||= []).push((z.x - a.x) / n - own);
    // character → look, along the line's items
    const looks = [];
    for (const it of hit.line.items) if (!num || it !== hit.line.items[0]) for (const ch of squash(it.str)) looks.push({ ch, fill: it.fill, b: it.font.bold, i: it.font.italic });
    // (what follows a wide blank was read as a line of its own)
    for (let n = hit.line.i + 1; looks.length < key.length && pdf.lines[n]?.page === hit.line.page && Math.abs(pdf.lines[n].y - hit.line.y) < 1; n++) {
      for (const it of pdf.lines[n].items) for (const ch of squash(it.str)) looks.push({ ch, fill: it.fill, b: it.font.bold, i: it.font.italic });
    }
    const runs = [];
    const n0 = hit.line.items[0];
    if (num && squash(n0.str) === num) runs.number = { text: num, x: n0.x - pdf.edges(hit.line).left, f: { size: n0.size, ...(n0.fill !== '#000000' ? { color: n0.fill } : {}) } };
    let k = 0;
    let cur = null;
    for (const ch of line) {
      let look = cur;
      if (!/\s/.test(ch)) { look = looks[k] && looks[k].ch === ch.normalize('NFKC') ? looks[k] : cur; k++; }
      const f = {};
      if (look && look.fill && look.fill !== '#000000') f.color = look.fill;
      if (look && look.b) f.b = true;
      if (look && look.i) f.i = true;
      const last = runs[runs.length - 1];
      if (last && last.f.color === f.color && !!last.f.b === !!f.b && !!last.f.i === !!f.i) last.text += ch;
      else runs.push({ t: 'text', text: ch, f });
      cur = look;
    }
    return runs;
  },

  /** \begin{teorema}[name] … for a \newtheorem: the heading as printed. */
  theorem(src, name) {
    const th = this.theorems.get(name);
    const opt = src.readOpt();
    const body = src.readEnv(name);
    this.endPar();
    const pdf = this.pdf;
    const first = this.searchText(body);
    const hit = pdf && first ? pdf.find(first, { move: false }) : null;
    let head = hit ? pdf.prefixOf(hit) : '';
    let bodyItalic = th.style === 'plain';
    let headFmt = th.style === 'remark' ? { i: true } : { b: true };
    const faces = [];
    if (hit) {
      let n = 0, said = 0;
      for (const it of hit.line.items) { if (n >= hit.at && !/Math/.test(it.font.family) && /\p{L}{2}/u.test(it.str)) said += it.font.italic ? it.str.length : -it.str.length; n += it.str.replace(/\s/g, '').length; }
      bodyItalic = said ? said > 0 : th.style === 'plain';
      const h0 = hit.line.items[0];
      if (h0) headFmt = { b: h0.font.bold, i: h0.font.italic, sc: h0.font.smallCaps || undefined };
      // (its name in brackets may be in other letters than the number)
      for (const it of hit.line.items) for (const ch of it.str.replace(/\s/g, '')) if (faces.length < hit.at) faces.push({ ch, f: { b: it.font.bold, i: it.font.italic, sc: it.font.smallCaps || undefined } });
    }
    if (!head) {
      this.thCount[name] = (this.thCount[name] || 0) + 1;
      head = `${this.plain(th.title)}${th.numbered ? ` ${this.thCount[name]}` : ''}${opt ? ` (${this.plain(opt)})` : ''}.`;
    }
    const p = this.openPar();
    p.pPr.ind = { ...(p.pPr.ind || {}), firstLine: 0 };
    const a = this.anchorStart('theorem');
    const num = /(\d+(?:\.\d+)*)/.exec(head);
    const rest = (text, n) => {
      const out = [];
      for (const ch of `${text} `) {
        const f = /\s/.test(ch) ? out.at(-1)?.f || headFmt : faces[n++]?.f || headFmt;
        if (out.length && JSON.stringify(out.at(-1).f) === JSON.stringify(f)) out.at(-1).text += ch; else out.push({ t: 'text', text: ch, f });
      }
      return out;
    };
    if (num) {
      const at = head.indexOf(num[1]);
      p.runs.push({ t: 'text', text: head.slice(0, at), f: headFmt }, a.start, { t: 'text', text: num[1], f: headFmt }, a.end, ...rest(head.slice(at + num[1].length), head.slice(0, at + num[1].length).replace(/\s/g, '').length));
    } else p.runs.push({ t: 'text', text: `${head} `, f: headFmt });
    a.runs = p.runs;
    this.anchor = a;
    this.grouped(() => { this.top.i = bodyItalic; this.run(body); this.endPar(); });
    this.pending.noIndent = false;
  },
});
