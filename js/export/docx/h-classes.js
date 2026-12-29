/* What some classes and packages bring of their own: letters (letter,
 * scrlttr2), exams (exam), CVs (moderncv), papers with several authors
 * (authblk, elsarticle, amsart), memoir's and epigraph's quotes, drop caps,
 * tabbing. What they print by themselves (a sender's address, a CV's head)
 * is read from the PDF, line by line. */
import { Converter, handle } from './convert.js';
import { env } from './h-text.js';

const squash = (s) => String(s).normalize('NFKC').replace(/\s+/g, '').toLowerCase();

Object.assign(Converter.prototype, {
  /** Lines of the PDF as they stand: a paragraph each, with its letters. */
  fromPdf(lines) {
    const pdf = this.pdf;
    this.endPar();
    const { left, right } = pdf.edges(lines[0]), mid = (left + right) / 2;
    // two blocks side by side (a name and an address): a cell each
    const sides = [lines.filter((l) => l.x0 < mid), lines.filter((l) => l.x0 >= mid)];
    const ys = sides.map((s) => [Math.min(...s.map((l) => l.y)), Math.max(...s.map((l) => l.y))]);
    if (sides[0].length && sides[1].length > 1 && ys[0][0] < ys[1][1] && ys[1][0] < ys[0][1]) {
      const top = Math.min(ys[0][0], ys[1][0]), x = Math.min(...sides[1].map((l) => l.x0)) - 20;
      const cell = (s, x0, x1) => {
        const blocks = [];
        this.cont.push({ blocks, kind: 'cell', parStyle: 'Normal', width: x1 - x0 });
        try { this.pdfRows(s, x0, x1, top); } finally { this.cont.pop(); }
        return { blocks };
      };
      this.addBlock({ t: 'table', rows: [{ cells: [cell(sides[0], left, x), cell(sides[1], x, right)] }], cols: [x - left, right - x], ind: 0 });
    } else this.pdfRows(lines, left, right);
    pdf.cursor = Math.max(pdf.cursor, ...lines.map((l) => l.i + 1));
    this.pending.noIndent = true;
  },

  pdfRows(lines, left, right, top = null) {
    const rows = [];
    for (const l of [...lines].sort((a, b) => a.y - b.y || a.x0 - b.x0)) {
      const last = rows.at(-1);
      const raised = last && Math.abs(last[0].size - l.size) > 1.5 && l.y - last[0].y < Math.max(l.size, last[0].size) * 0.6;
      if (last && (Math.abs(last[0].y - l.y) < 2 || raised)) { last.push(l); last.sort((a, b) => b.size - a.size); } else rows.push([l]);
    }
    // (lines that end together and start apart are set to the right)
    const ends = rows.map((q) => Math.max(...q.map((x) => x.x1))), flush = rows.length > 1 && ends.every((e) => Math.abs(e - ends[0]) < 1.5) && new Set(rows.map((q) => Math.round(q[0].x0 / 3))).size > 1;
    let y = top;
    for (const row of rows) {
      const l = row[0], x0 = Math.min(...row.map((x) => x.x0)), x1 = Math.max(...row.map((x) => x.x1)), L = Math.max(l.size * 1.2, top == null ? this.para.pitch : 0);
      const jc = Math.abs(x0 + x1 - left - right) < 6 && x0 > left + 8 ? 'center' : flush || (Math.abs(x1 - right) < 2 && x0 > left + 6) ? 'right' : 'left';
      const p = this.openPar();
      p.at = l;
      p.pPr.jc = jc;
      p.pPr.ind = { left: jc === 'left' ? Math.max(0, x0 - left) : 0, firstLine: 0, ...(flush && right - x1 > 1 ? { right: right - x1 } : {}) };
      p.pPr.spacing = { line: L, rule: 'exact', ...(top == null ? {} : { before: Math.max(0, l.y - y - L * 0.8), after: 0 }) };
      y = l.y + L * 0.2;
      let prev = null;
      for (const it of row.flatMap((x) => x.items).sort((a, b) => a.x - b.x)) {
        const gap = prev ? it.x - prev.x - prev.w : 0;
        if (gap > it.size * 2.5) { (p.pPr.tabs ||= []).push({ val: 'left', pos: it.x - left }); p.runs.push({ t: 'tab' }); }
        const text = (gap > it.size * 0.15 && gap <= it.size * 2.5 ? ' ' : '') + (/Awesome|Icons?\b|Marvosym|Bbding/i.test(it.font.family) ? '' : it.str); // (icons: no letter of any other font)
        prev = it;
        if (!text) continue;
        const f = l.size - it.size > 1 && l.y - it.y > 1 ? { va: 'superscript' } : {};
        if (it.font.family !== this.bodyFamily) f.font = it.font.family;
        if (Math.abs((f.va ? l.size : it.size) - this.bodySize) > 0.2) f.size = f.va ? l.size : it.size;
        if (it.font.bold) f.b = true;
        if (it.font.italic) f.i = true;
        if (it.font.smallCaps) f.sc = true;
        if (it.fill && it.fill !== '#000000') f.color = it.fill;
        p.runs.push({ t: 'text', text, f });
      }
      this.endPar();
    }
  },

  /** The PDF's lines from the reading cursor up to the one that says `text`. */
  linesBefore(text) {
    const pdf = this.pdf, hit = pdf && pdf.find(text, { move: false });
    if (!hit || hit.line.i < pdf.cursor) return [];
    return pdf.lines.slice(pdf.cursor, hit.line.i).filter((l) => l.page === hit.line.page && !pdf.isHeader(l));
  },

  /** The authors, affiliations… under the title, when the source gives them
   *  in pieces the class puts together: the PDF's lines that say them. */
  authorLines(title) {
    const pdf = this.pdf, m = this.docMeta;
    if (!pdf || !title || (m.authors || []).length + (m.affils || []).length < 2) return [];
    const said = squash([...m.authors, ...(m.affils || [])].map((a) => this.plain(a)).join(' '));
    const out = [];
    let miss = 0;
    for (let i = title.i + 1; i < pdf.lines.length && miss < 2; i++) {
      const l = pdf.lines[i], words = l.text.toLowerCase().match(/\p{L}{4,}/gu) || [];
      if (l.page !== title.page) break;
      if (words.length ? words.some((w) => said.includes(w)) : l.key.length < 6) { out.push(l); miss = 0; } else { miss++; if (words.length > 3) break; }
    }
    if (/^ams/.test(this.doc.cls)) return out.slice(0, 2).filter((l) => l.y - title.y < 60 && /\p{L}{3}/u.test(l.text));
    while (out.length && !/\p{L}{3}/u.test(out.at(-1).text)) out.pop();
    return out;
  },

  /** What the AMS classes print at the foot of the first page (date, subjects,
   *  key words, thanks): a note with no mark. */
  titleFeet() {
    const m = this.docMeta, pdf = this.pdf, title = this.measured.title?.at(-1)?.line;
    if (!/^ams/.test(this.doc.cls) || !pdf || !title) return false;
    const said = squash((m.feet || []).map((x) => this.plain(x)).join(' '));
    const lines = pdf.pages[title.page - 1].lines.filter((l) => l.size < this.bodySize - 0.5 && l.y > title.y + 100 && !pdf.isHeader(l) && (/^(Date|\d{4} Mathematics Subj|Key words)/.test(l.text) || (l.key.length > 5 && said.includes(l.key))));
    const at = this.container.blocks.findLast((b) => b.t === 'p');
    if (!lines.length || !at) return true;
    this.par = at;
    this.footnote(() => { const { left, right } = pdf.edges(lines[0]); this.pdfRows(lines, left, right, lines[0].y - 9); }, true);
    this.par = null;
    return true;
  },
  /** …and the authors' addresses, after the last line. */
  lastLines() {
    if (!/^ams/.test(this.doc.cls) || !this.docMeta.affils || !this.pdf || !this.titled) return;
    const said = this.docMeta.affils.map((a) => squash(this.plain(a))), all = this.pdf.lines;
    const lines = all.slice(-20).filter((l) => !this.pdf.isHeader(l) && l.page === all.at(-1).page && l.key.length > 5 && said.some((s) => s.includes(l.key) || l.key.includes(s)));
    if (lines.length) this.fromPdf(lines);
  },
});

/* ---------- letters ---------- */
const plainEnv = (name, args = 0) => function (src) { for (let k = 0; k < args; k++) src.readArg(); const body = src.readEnv(name); this.run(body); this.endPar(); };
env({
  letter(src) {
    src.readOpt();
    const to = src.readArg(), body = src.readEnv('letter');
    this.endPar();
    this.letterTo = to;
    if (this.letters) this.pending.pageBreak = true;
    this.letters = (this.letters || 0) + 1;
    this.run(body);
    this.endPar();
  },
  '@twocolumnfalse': plainEnv('@twocolumnfalse'),
  frontmatter: plainEnv('frontmatter'),
  tabbing(src) {
    const body = src.readEnv('tabbing');
    this.endPar();
    const stops = [];
    for (const row of body.split(/\\\\(?:\[[^\]]*\])?/)) {
      const cells = row.split(/\\[=>]/).map((c) => c.trim());
      const at = (k) => { const h = this.pdf && this.plain(cells[k]).length > 0 && this.pdf.find(cells.map((c) => this.plain(c)).slice(k).join(''), { move: false, from: this.pdf.cursor }); return h ? this.pdf.xAt(h) : null; };
      const set = row.match(/\\[=>]/g) || [];
      set.forEach((s, k) => { if (s === '\\=') stops[k] = at(k + 1) ?? (stops[k - 1] || 0) + (this.plain(cells[k]).length + 1) * this.bodySize * 0.5; });
      if (/\\kill/.test(row) || !row.trim()) continue;
      const p = this.openPar();
      p.pPr.ind = { left: 0, firstLine: 0 };
      p.pPr.tabs = stops.map((pos) => ({ val: 'left', pos }));
      cells.forEach((c, k) => { if (k) p.runs.push({ t: 'tab' }); this.run(c); });
      this.endPar();
    }
  },
});
const line = (tex) => function (src) { this.endPar(); this.pending.noIndent = true; this.openPar(); this.run(tex.replace('#1', src.readArg())); this.endPar(); };
handle({
  signature(src) { this.letterFrom = { ...this.letterFrom, name: src.readArg() }; },
  opening(src) {
    const hello = src.readArg();
    this.endPar();
    const head = this.linesBefore(this.plain(hello));
    if (head.length) this.fromPdf(head);
    else if (this.letterTo) { this.run(this.letterTo); this.endPar(); }
    this.pending.noIndent = true;
    this.openPar();
    this.run(hello);
    this.endPar();
  },
  closing(src) {
    const bye = src.readArg(), pdf = this.pdf, who = this.letterFrom?.name || '';
    this.endPar();
    const hit = pdf && pdf.find(this.plain(bye), { move: false });
    const names = who.split(/\\\\/).map((s) => squash(this.plain(s))).filter(Boolean);
    if (hit) this.fromPdf([hit.line, ...pdf.lines.slice(hit.line.i + 1, hit.line.i + 4 + names.length).filter((l) => names.some((n) => l.key.includes(n)))]);
    else { this.openPar(); this.run(`${bye}\\\\[3em]${who}`); this.endPar(); }
  },
  ps: line('#1'),
  ...Object.fromEntries(['cc', 'encl'].map((n) => [n, function (src) {
    const list = src.readArg(), pdf = this.pdf, first = this.plain(list.split(/\\\\/)[0]);
    this.endPar();
    const hit = pdf && pdf.find(first, { move: false });
    const more = list.split(/\\\\/).slice(1).map((s) => squash(this.plain(s)));
    if (hit) this.fromPdf([hit.line, ...pdf.lines.slice(hit.line.i + 1, hit.line.i + 1 + more.length).filter((l) => more.some((m) => l.key.includes(m)))]);
    else { this.openPar(); this.run(`${n}: ${list}`); this.endPar(); }
  }])),
});

/* ---------- several authors ---------- */
const meta = (key) => function (src) { while (src.readOpt() !== null); (this.docMeta[key] ||= []).push(src.readArg()); };
handle({
  author(src) {
    while (src.readOpt() !== null);
    const a = src.readArg(), m = this.docMeta;
    (m.authors ||= []).push(a);
    m.author = m.authors.map((x) => x.trim()).join(' \\and ');
  },
  ...Object.fromEntries(['affil', 'affiliation', 'address', 'institute', 'institution', 'email', 'ead', 'orcid', 'curraddr'].map((n) => [n, meta('affils')])),
  keywords(src) { const a = src.readArg(); if (/^ams/.test(this.doc.cls)) (this.docMeta.feet ||= []).push(`\\textit{Key words and phrases.} ${a}`); else this.abstract(a, 'Keywords: '); },
  subjclass(src) { const y = src.readOpt() || '2020', a = src.readArg(); (this.docMeta.feet ||= []).push(`\\textit{${y} Mathematics Subject Classification.} ${a}`); },
});

/* ---------- exams ---------- */
const LIST = { questions: 'enumerate', parts: 'enumerate', subparts: 'enumerate', subsubparts: 'enumerate', choices: 'enumerate', checkboxes: 'itemize' };
env({
  ...Object.fromEntries(Object.entries(LIST).map(([n, kind]) => [n, function (src) {
    src.readOpt();
    const body = src.readEnv(n), old = this.examIn;
    this.examIn = n;
    try { this.list(kind, { choices: 'label=\\Alph*.', parts: 'label=(\\alph*)', subparts: 'label=\\roman*.' }[n] || null, body); } finally { this.examIn = old; }
  }])),
  ...Object.fromEntries(['oneparchoices', 'oneparcheckboxes'].map((n) => [n, function (src) {
    let k = 0;
    const box = n === 'oneparchoices' ? null : '○';
    this.run(src.readEnv(n).replace(/\\(?:Correct)?[Cc]hoice(?![A-Za-z])\s*/g, () => `\\quad ${box || `${String.fromCharCode(65 + k++)}.`} `));
  }])),
  ...Object.fromEntries(['solution', 'solutionorbox', 'solutionorlines', 'solutionordottedlines'].map((n) => [n, function (src) {
    const room = src.readOpt(), body = src.readEnv(n);
    this.endPar();
    if (this.examAnswers) this.framed(`\\textbf{Solution:} ${body}`, '', 'fbox', { stroke: '000000' });
    else if (room) this.pending.before = (this.pending.before || 0) + (this.len(room) || 0);
  }])),
});
const question = function (src) {
  const pts = src.readOpt();
  // («(3 puntos)», as the class writes it: the PDF says where)
  if (pts) {
    const name = this.pointName ?? (+pts === 1 ? ' point' : ' points');
    const shown = `${pts}${this.plain(name)}`, [a, b] = this.pdf && !this.pdf.find(`(${shown})`, { move: false }) && this.pdf.find(`[${shown}]`, { move: false }) ? ['[', ']'] : ['(', ')'];
    src.splice(src.i, `${a === '[' ? '{}' : ''}${a}${pts}${name}${b} `);
  }
  this.handlers.item.call(this, src);
};
const count = (conv, n) => (new RegExp(`\\\\(?:gdef|xdef)\\s*\\\\exam@${n}\\s*\\{([^}]*)\\}`).exec(conv.auxText || '') || [])[1];
const part = Converter.prototype.handlers.part;
handle({
  question, titledquestion(src) { const t = src.readArg(); src.splice(src.i, `\\textbf{${t}} `); question.call(this, src); },
  part(src) { if (this.examIn) question.call(this, src); else part.call(this, src); },
  subpart: question, subsubpart: question, choice: question, CorrectChoice: question, correctchoice: question,
  pointname(src) { this.pointName = src.readArg(); },
  printanswers() { this.examAnswers = true; }, noprintanswers() { this.examAnswers = false; },
  numquestions() { this.text(count(this, 'numquestions') || ''); }, numpoints() { this.text(count(this, 'numpoints') || ''); },
  ...Object.fromEntries(['hqword', 'hpword', 'hsword', 'htword', 'vqword', 'vpword', 'vsword', 'vtword'].map((n) => [n, function (src) { (this.examWords ||= {})[n] = src.readArg(); }])),
  gradetable(src) {
    const v = /v/.test(src.readOpt() || 'v'), by = src.readOpt() || 'questions', w = (k, d) => this.examWords?.[`${v ? 'v' : 'h'}${k}word`] ?? d;
    if (!/questions/.test(by)) return;
    const pts = [...(this.auxText || '').matchAll(/\\gdef\s*\\pointsofq@[ivxlcdm]+\s*\{([^}]*)\}/g)].map((m) => m[1]);
    const c = v ? '' : ':';
    const rows = [[w('q', `Question${c}`), ...pts.map((_, i) => i + 1), w('t', `Total${c && ''}${v ? ':' : ''}`)], [w('p', `Points${c}`), ...pts, count(this, 'numpoints') || ''], [w('s', `Score${c}`), ...pts.map(() => ''), '']];
    const table = v ? rows[0].map((_, i) => rows.map((r) => r[i])) : rows;
    this.run(`\\begin{tabular}{|${(v ? 'c' : 'l') + '|c'.repeat(table[0].length - 1)}|}\\hline ${table.map((r) => r.join('&')).join('\\\\\\hline ')}\\\\\\hline\\end{tabular}`);
  },
  fillin(src) {
    const a = src.readOpt(), w = this.len(src.readOpt() || '1in') || 72;
    if (this.examAnswers && a) this.run(a, { u: true });
    else { if (!this.par) this.openPar(); this.par.runs.push({ t: 'text', text: '\u00a0'.repeat(Math.max(1, Math.round(w / (this.bodySize * 0.333)))), f: { ...this.runFmt(), u: true } }); }
  },
  ...Object.fromEntries(['fillwithlines', 'fillwithdottedlines'].map((n) => [n, function (src) {
    const h = this.len(src.readArg()) || 72;
    for (let y = 0; y < h - 8; y += 18) { this.endPar(); this.openPar(); this.par.keep = true; (n === 'fillwithlines' ? this.handlers.hrulefill : this.handlers.dotfill).call(this); }
    this.endPar();
  }])),
  makeemptybox(src) {
    const h = this.len(src.readArg()) || 100, W = (this.container.width || this.geom.textWidth), s = { color: '000000', width: 0.4 };
    this.gap(this.para.pitch / 2);
    this.addBlock({ t: 'table', rows: [{ height: h, cells: [{ blocks: [{ t: 'p', style: 'Normal', pPr: { ind: { left: 0, firstLine: 0 } }, runs: [] }], borders: { top: s, bottom: s, left: s, right: s } }] }], cols: [W], ind: this.container.ind?.left || 0 });
  },
});

/* ---------- CVs ---------- */
/** The two columns of a CV, as wide as the page has them. */
const row = (a, b) => function () {
  const pdf = this.pdf, W = this.container.width || this.geom.textWidth, key = squash(this.plain(a));
  if (!this.cvCols && pdf && key) {
    const h = pdf.find(this.plain(a).replace(/--/g, '–'), { move: false }), its = h && h.line.items, k = its ? its.findIndex((i, n) => its[n + 1] && its[n + 1].x - i.x - i.w > 4) : -1;
    if (k >= 0 && its[k + 1]) { const l = pdf.edges(h.line).left; this.cvCols = [its[k].x + its[k].w - l, its[k + 1].x - its[k].x - its[k].w]; }
  }
  const [w, gap] = this.cvCols || [0.175 * W, 0.025 * W], pt = (v) => `${v.toFixed(2)}pt`, col = (x, y) => `>{\\raggedleft\\arraybackslash}p{${pt(x)}}@{\\hspace{${pt(gap)}}}p{${pt(y)}}`;
  const four = Array.isArray(b), rest = W - w - gap, half = (rest - w) / 2;
  const body = four ? `{@{}${col(w, half - gap)}${col(w, half)}@{}}${[a, ...b].join('&')}` : `{@{}${col(w, rest)}@{}}${a}&${b}`;
  this.grouped(() => { const g = this.grids; this.grids = null; try { this.run(`\\noindent\\begin{tabular}${body}\\end{tabular}`); this.endPar(); } finally { this.grids = g; } });
};
const cv = (n, make) => function (src) { src.readOpt(); const a = []; for (let k = 0; k < n; k++) a.push(src.readArg().trim()); this.endPar(); make(...a).call(this); this.endPar(); };
const list = (...a) => a.filter(Boolean).join(', ');
handle({
  makecvtitle(src) {
    const pdf = this.pdf, m = this.docMeta, head = squash(this.plain((/\\section\*?\s*\{([^{}]*)\}/.exec(src.s.slice(src.i)) || [])[1] || ''));
    this.endPar();
    const first = pdf && head ? pdf.lines.findIndex((l) => l.key.includes(head)) : -1;
    if (first > 0) this.fromPdf(pdf.lines.slice(0, first).filter((l) => l.page === pdf.lines[first].page));
    else { this.run(`{\\Huge ${m.name || ''}}\\par ${m.title || ''}`); this.endPar(); }
  },
  name(src) { this.docMeta.name = `${src.readArg()} ${src.readArg()}`; },
  cventry: cv(6, (y, t, where, city, grade, text) => row(y, `${list(`\\textbf{${t}}`, where && `\\textsl{${where}}`, city, grade)}${text ? `\\newline{\\small ${text}}` : ''}`)),
  cvitem: cv(2, row), cvline: cv(2, row),
  cvitemwithcomment: cv(3, (h, t, c) => row(h, `${t}\\hfill{\\small\\itshape ${c}}`)),
  cvdoubleitem: cv(4, (a, b, c, d) => row(a, [b, c, d])),
  cvlistitem: cv(1, (t) => row('', `• ${t}`)), cvlistdoubleitem: cv(2, (a, b) => row('', `• ${a}\\hfill • ${b}`)),
});

/* ---------- books ---------- */
handle({
  epigraph(src) {
    const text = src.readArg(), by = src.readArg(), W = this.container.width || this.geom.textWidth;
    this.endPar();
    const hit = this.pdf && this.pdf.find(this.plain(text), { move: false }), left = hit ? Math.max(0, hit.line.x0 - this.pdf.edges(hit.line).left) : W * 0.6;
    const f = hit && Math.abs(hit.line.size - this.bodySize) > 0.2 ? { size: hit.line.size } : { size: this.bodySize * 0.9 };
    const par = (tex, jc, border) => { const p = this.openPar(); p.pPr.ind = { left, firstLine: 0 }; p.pPr.jc = jc; p.pPr.spacing = { line: f.size * 1.2, rule: 'exact' }; if (border) p.pPr.border = { top: { width: 0.4, space: 2 } }; this.run(tex, f); this.endPar(); };
    par(text, 'both', false);
    if (by.trim()) par(by, 'right', true);
    this.pending.before = this.para.pitch;
  },
  vin() { this.text('\u2003\u2002'); },
  ...Object.fromEntries(['fancybreak', 'pfbreakdisplay'].map((n) => [n, function (src) { src.readStar(); const t = src.readArg(); this.endPar(); const p = this.openPar(); p.pPr.jc = 'center'; p.pPr.ind = { left: 0, firstLine: 0 }; this.run(t); this.endPar(); this.pending.noIndent = true; }])),
  lettrine(src) {
    const o = src.readOpt() || '', a = src.readArg(), b = src.readArg(), n = +(/lines\s*=\s*(\d+)/.exec(o)?.[1] || 2);
    this.endPar();
    const text = this.plain(a), pitch = this.para.pitch, hit = this.pdf && this.pdf.lines.find((l) => l.items.some((i) => i.str.trim() === text && i.size > this.bodySize * 1.6));
    const it = hit && hit.items.find((i) => i.str.trim() === text);
    // Word's own drop cap: a frame the text goes around
    const p = this.openPar();
    p.pPr = { frame: n, ind: { left: 0, firstLine: 0 }, spacing: { before: 0, after: 0, line: pitch * n, rule: 'exact' } };
    this.run(a, { size: it ? it.size : pitch * n * 0.95, ...(it?.fill && it.fill !== '#000000' ? { color: it.fill } : {}) });
    this.endPar();
    this.pending.noIndent = true;
    this.openPar();
    this.run(b, { sc: !/\S/.test(b) ? undefined : true });
  },
});
