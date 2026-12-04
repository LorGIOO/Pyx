// Lists for what goes INSIDE a command's argument, as VS Code offers them:
//
//   \input{…} \includegraphics{…} \hoja{…} \includepdf{…} \pynotebook{…}…
//       the folders and files there are, from the main document's folder,
//       one folder at a time (`../999. Recursos/` opens that folder), only
//       the kinds of file the command takes;
//   \hoja[…]{libro.xlsx}  \celda[hoja=…]  the sheets of the workbook;
//   \ref{…} \eqref{…} \cref{…}…  every \label of the project — also of the
//       chapters that are not open — with what it labels (the caption or
//       the title) and its kind (figura, tabla, ecuación, sección);
//   \usepackage{…}  \documentclass{…}  \textcolor{…} \color{…}…  the usual
//       packages, classes and colours (and the ones the document defines).

import { readDir, sheetNames, readSources, isTauri } from '../core/platform.js';
import { joinPath, dirOf } from '../core/paths.js';
import { state as appState } from '../core/state.js';
import { t } from '../core/i18n.js';

/* ---------------- files and folders ---------------- */

// command -> extensions it takes (null: any file)
const FILE_CMDS = {
  input: ['tex', 'pltx', 'tikz'], include: ['tex', 'pltx'], subfile: ['tex', 'pltx'], import: ['tex', 'pltx'],
  includegraphics: ['png', 'jpg', 'jpeg', 'pdf', 'eps', 'svg', 'gif', 'bmp', 'tikz'],
  includepdf: ['pdf'], includesvg: ['svg'],
  bibliography: ['bib'], addbibresource: ['bib'],
  lstinputlisting: null, inputminted: null, verbatiminput: null,
  hoja: ['xlsx', 'xlsm', 'csv', 'tsv', 'txt'], sheet: ['xlsx', 'xlsm', 'csv', 'tsv', 'txt'],
  pynotebook: ['ipynb'], pyfile: ['py'],
};
const FILE_RE = new RegExp(`\\\\(${Object.keys(FILE_CMDS).join('|')})\\*?\\s*(?:\\[[^\\]]*\\])?\\s*(?:\\{[^}]*\\}\\s*)?\\{([^{}]*)$`);
// \inputminted{lang}{file}: the file is the second argument; the regex above
// takes the last open brace, which is that one.

const dirCache = new Map(); // folder -> { at, items }
async function listDir(dir) {
  const hit = dirCache.get(dir);
  if (hit && Date.now() - hit.at < 4000) return hit.items;
  let items = [];
  try { items = await readDir(dir); } catch (_) { items = []; }
  dirCache.set(dir, { at: Date.now(), items });
  return items;
}

/** The completion for a path being typed in `before` (the line up to the
 *  cursor), or null. `base`: the main document's folder. */
export async function pathCompletions(context, before, base) {
  const m = FILE_RE.exec(before);
  if (!m || !base || !isTauri()) return null;
  const exts = FILE_CMDS[m[1]];
  const typed = m[2];
  const cut = Math.max(typed.lastIndexOf('/'), typed.lastIndexOf('\\'));
  const folderPart = cut >= 0 ? typed.slice(0, cut + 1) : '';
  const abs = /^([a-zA-Z]:[\\/]|\/|\\\\)/.test(folderPart);
  const dir = folderPart ? (abs ? folderPart : joinPath(base, folderPart)) : base;
  const items = await listDir(dir);
  const options = [];
  if (!folderPart || folderPart.endsWith('/')) options.push({ label: '../', type: 'folder', detail: t('carpeta de arriba', 'parent folder'), boost: -50, apply: retrigger('../') });
  for (const it of items) {
    if (it.name.startsWith('.')) continue;
    if (it.is_dir) {
      options.push({ label: it.name + '/', type: 'folder', detail: t('carpeta', 'folder'), boost: 5, apply: retrigger(it.name + '/') });
      continue;
    }
    const ext = (it.name.split('.').pop() || '').toLowerCase();
    if (exts && !exts.includes(ext)) continue;
    // \input{cap} works without .tex, as LaTeX writes it; the rest keep it
    options.push({ label: it.name, type: 'file', detail: ext.toUpperCase() });
  }
  return { from: context.pos - (typed.length - folderPart.length), options, validFor: /^[^/\\{}]*$/ };
}

// A folder picked: its name goes in and the list opens again inside it.
function retrigger(insert) {
  return (view, c, from, to) => {
    view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, userEvent: 'input.complete' });
    import('@codemirror/autocomplete').then((m) => setTimeout(() => m.startCompletion(view), 0));
  };
}

/* ---------------- sheets of a workbook ---------------- */

const HOJA_OPT_RE = /\\(?:hoja|sheet)\s*\[([^\]]*)$/;
const CELDA_OPT_RE = /\\(?:celda|cell|celdaif|cellif)\s*\[(?:[^\]]*,)?\s*(?:hoja\s*=|sheet\s*=)?\s*([^\],=]*)$/;

/** \hoja[…]{libro.xlsx} and \celda[hoja=…]: the sheets of the workbook. */
export async function sheetCompletions(context, before, after, base, linkBefore) {
  let book = null;
  let m = HOJA_OPT_RE.exec(before);
  let typed;
  if (m) {
    typed = m[1];
    const b = /^[^\]]*\]\s*\{([^}]*)\}/.exec(after);
    book = b && b[1];
  } else if ((m = CELDA_OPT_RE.exec(before))) {
    typed = m[1];
    const opt = /\\(?:celda|cell|celdaif|cellif)\s*\[([^\]]*)$/.exec(before);
    const libro = opt && /(?:libro|book|archivo|file)\s*=\s*([^,\]]+)/.exec(opt[1] + after.split(']')[0]);
    book = libro ? libro[1].trim() : linkBefore && linkBefore.path;
  } else return null;
  if (!book || !base || !isTauri()) return null;
  const abs = /^([a-zA-Z]:[\\/]|\/|\\\\)/.test(book) ? book : joinPath(base, book);
  let names = [];
  try { names = await sheetNames(abs); } catch (_) { return null; }
  return {
    from: context.pos - typed.length,
    options: names.filter(Boolean).map((n) => ({ label: n, type: 'enum', detail: t('hoja de ', 'sheet of ') + book.split(/[\\/]/).pop() })),
    validFor: /^[^\],]*$/,
  };
}

/* ---------------- labels, with what they label ---------------- */

const KIND = [
  [/^fig/i, () => t('figura', 'figure')], [/^(tab|tbl)/i, () => t('tabla', 'table')],
  [/^(eq|ec)/i, () => t('ecuación', 'equation')], [/^(sec|subsec|cap|ch|chap|apx|anx)/i, () => t('sección', 'section')],
  [/^(lst|code)/i, () => t('código', 'listing')],
];
/** Every \label of `text` with the caption / title near it. Pure. */
export function labelsIn(text, file = '') {
  const out = [];
  const re = /\\label\s*\{([^}]+)\}/g;
  let m;
  while ((m = re.exec(text))) {
    const key = m[1].trim();
    // what it labels: inside a figure/table, its caption; right after a
    // heading, its title; in an equation, the equation
    const head = text.slice(Math.max(0, m.index - 1500), m.index);
    const tail = text.slice(m.index, m.index + 600);
    const lastBegin = [...head.matchAll(/\\begin\{([A-Za-z*]+)\}/g)].filter((x) => !new RegExp(`\\\\end\\{${x[1].replace('*', '\\*')}\\}`).test(head.slice(x.index))).pop();
    const lastSec = [...head.matchAll(/\\(?:chapter|section|subsection|subsubsection|paragraph)\*?(?:\[[^\]]*\])?\{((?:[^{}]|\{[^{}]*\})*)\}/g)].pop();
    const capRe = /\\caption\*?(?:\[[^\]]*\])?\{((?:[^{}]|\{[^{}]*\})*)\}/g;
    let what = '';
    if (lastBegin && /^(figure|table|wrapfigure|subfigure|sidewaysfigure|sidewaystable|longtable|lstlisting)\*?$/.test(lastBegin[1]) && (!lastSec || lastSec.index < lastBegin.index)) {
      const inside = head.slice(lastBegin.index) + tail.split(/\\end\{/)[0];
      const cap = [...inside.matchAll(capRe)].pop();
      what = cap ? cap[1] : '';
    } else if (lastBegin && /^(equation|align|gather|multline|eqnarray)\*?$/.test(lastBegin[1]) && (!lastSec || lastSec.index < lastBegin.index)) {
      what = head.slice(lastBegin.index + lastBegin[0].length).replace(/\\label\{[^}]*\}/g, '').trim().slice(0, 60);
    } else if (lastSec) what = lastSec[1];
    what = what.replace(/\\[a-zA-Z]+\*?/g, '').replace(/[{}$]/g, '').replace(/\s+/g, ' ').trim();
    const kind = (KIND.find(([r]) => r.test(key)) || [null, () => ''])[1]();
    out.push({ key, what, kind, file });
  }
  return out;
}

let projectLabels = { at: 0, root: '', list: [] };
/** Labels of the project files that are not open (\input / \include of the
 *  main document and its chapters), read in one batch, kept for 20 s. */
export async function closedProjectLabels(rootPath, rootText) {
  if (!rootPath || !isTauri()) return [];
  if (projectLabels.root === rootPath && Date.now() - projectLabels.at < 20000) return projectLabels.list;
  const dir = dirOf(rootPath);
  const seen = new Set();
  const list = [];
  let queue = [{ text: rootText, depth: 0 }];
  while (queue.length) {
    const next = [];
    const paths = [];
    for (const q of queue) {
      if (q.depth >= 3) continue;
      for (const m of q.text.matchAll(/\\(?:input|include|subfile)\s*\{([^}]+)\}/g)) {
        const raw = m[1].trim();
        for (const cand of /\.(tex|pltx)$/i.test(raw) ? [raw] : [raw + '.tex', raw + '.pltx']) {
          const p = joinPath(dir, cand);
          if (!seen.has(p.toLowerCase()) && !appState.documents.some((d) => d.path && d.path.toLowerCase() === p.toLowerCase())) { seen.add(p.toLowerCase()); paths.push({ p, depth: q.depth + 1 }); }
        }
      }
    }
    if (!paths.length) break;
    let texts = [];
    try { texts = await readSources(paths.map((x) => x.p)); } catch (_) { texts = []; }
    texts.forEach((txt, i) => {
      if (typeof txt !== 'string') return;
      list.push(...labelsIn(txt, paths[i].p.split(/[\\/]/).pop()));
      next.push({ text: txt, depth: paths[i].depth });
    });
    queue = next;
  }
  projectLabels = { at: Date.now(), root: rootPath, list };
  return list;
}

/** Completion options for a label list. */
export function labelCompletionOptions(labels) {
  const seen = new Set();
  const out = [];
  for (const l of labels) {
    if (seen.has(l.key)) continue;
    seen.add(l.key);
    out.push({
      label: l.key,
      type: 'property',
      detail: [l.kind, l.file].filter(Boolean).join(' · '),
      info: l.what || undefined,
    });
  }
  return out;
}

/* ---------------- packages, classes, colours ---------------- */

export const PACKAGES = ('amsmath amssymb amsthm mathtools bm siunitx physics graphicx xcolor tikz pgfplots booktabs array tabularx longtable multirow makecell '
  + 'caption subcaption float placeins wrapfig geometry fancyhdr titlesec titletoc tocloft hyperref cleveref url babel polyglossia fontspec inputenc fontenc '
  + 'lmodern microtype csquotes biblatex natbib enumitem listings minted xparse etoolbox ifthen calc setspace parskip lipsum todonotes pdfpages '
  + 'standalone circuitikz chemfig mhchem tcolorbox mdframed framed appendix glossaries acronym nomencl imakeidx makeidx index '
  + 'colortbl xltabular tabu tabularray threeparttable diagbox rotating pdflscape lscape afterpage pgf pgfplotstable xfrac nicefrac cancel '
  + 'upgreek textcomp gensymb eurosym marvosym fontawesome5 svg epstopdf comment verbatim fancyvrb lineno soul ulem xurl bookmark hyperxmp').split(' ').sort();
export const CLASSES = ['article', 'report', 'book', 'memoir', 'scrartcl', 'scrreprt', 'scrbook', 'beamer', 'letter', 'standalone', 'extarticle', 'extreport', 'IEEEtran', 'elsarticle', 'revtex4-2', 'tikzposter', 'moderncv', 'amsart', 'amsbook'];
export const COLORS = ['black', 'white', 'red', 'green', 'blue', 'cyan', 'magenta', 'yellow', 'gray', 'darkgray', 'lightgray', 'brown', 'lime', 'olive', 'orange', 'pink', 'purple', 'teal', 'violet'];
const PKG_RE = /\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{([^{}]*)$/;
const CLASS_RE = /\\documentclass\s*(?:\[[^\]]*\])?\s*\{([^{}]*)$/;
const COLOR_RE = /\\(?:textcolor|color|colorbox|fcolorbox|pagecolor|rowcolor|cellcolor|columncolor)\s*(?:\[[^\]]*\])?\s*\{([^{}]*)$/;

export function listCompletions(context, before, text) {
  let m;
  if ((m = PKG_RE.exec(before))) {
    const frag = m[1].split(',').pop().trimStart();
    return { from: context.pos - frag.length, options: PACKAGES.map((p) => ({ label: p, type: 'namespace' })), validFor: /^[\w-]*$/ };
  }
  if ((m = CLASS_RE.exec(before))) return { from: context.pos - m[1].length, options: CLASSES.map((c) => ({ label: c, type: 'class' })), validFor: /^[\w-]*$/ };
  if ((m = COLOR_RE.exec(before))) {
    const own = [...String(text).matchAll(/\\(?:definecolor|colorlet)\s*\{([^}]+)\}/g)].map((x) => x[1]);
    const names = [...new Set([...own, ...COLORS])];
    return { from: context.pos - m[1].length, options: names.map((c, i) => ({ label: c, type: 'constant', boost: i < own.length ? 10 : 0, detail: i < own.length ? t('definido en el documento', 'defined in the document') : '' })), validFor: /^[\w!.-]*$/ };
  }
  return null;
}

/** Is the cursor just past an opening that should open a list by itself? */
export function opensList(before) {
  return /\\(?:ref|eqref|pageref|autoref|cref|Cref|vref|nameref|labelcref|cite|citep|citet|parencite|textcite|autocite|begin|end|usepackage|documentclass|textcolor|color|colorbox|rowcolor|cellcolor)\s*(?:\[[^\]]*\])?\{$/.test(before)
    || new RegExp(`\\\\(?:${Object.keys(FILE_CMDS).join('|')})\\*?\\s*(?:\\[[^\\]]*\\])?\\s*\\{(?:[^{}]*/)?$`).test(before)
    || /\\(?:hoja|sheet)\s*\[$/.test(before)
    || /\\(?:celda|cell|celdaif|cellif)\s*\[(?:[^\]]*,)?\s*(?:hoja|sheet)\s*=\s*$/.test(before);
}
