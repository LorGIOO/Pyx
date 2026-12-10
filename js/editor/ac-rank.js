// Ranking of completions: what you are most likely to want comes first.
//
// Three things move an option up the list, the way VS Code's IntelliSense
// learns: how common it is in general (a prior: `print` before `property`,
// \section before \sectionmark), how much THIS project already uses it, and
// what you yourself picked before (remembered between sessions). CodeMirror
// sorts by match quality + `boost`, so all of it ends up as a boost.

import { EditorView } from '@codemirror/view';
import { pickedCompletion } from '@codemirror/autocomplete';

const KEY = 'pyx.ac.picks';
let picks = null; // label -> { n, t }

function load() {
  if (picks) return picks;
  picks = new Map();
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}');
    for (const [k, v] of Object.entries(raw)) if (v && v.n) picks.set(k, v);
  } catch (_) { /* private window: learn for this session only */ }
  return picks;
}
let saveTimer = 0;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      // Keep the 600 most recent: the list must not grow for ever.
      const top = [...load()].sort((a, b) => b[1].t - a[1].t).slice(0, 600);
      localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(top)));
    } catch (_) { /* storage full or blocked */ }
  }, 800);
}

/** Remember that `label` was chosen (scope: 'py' or 'tex'). */
export function recordPick(scope, label) {
  if (!label) return;
  const k = scope + ':' + label;
  const m = load();
  const v = m.get(k) || { n: 0, t: 0 };
  v.n = Math.min(v.n + 1, 1000);
  v.t = Date.now();
  m.set(k, v);
  pickStamp++;
  save();
}

/** Boost earned by having picked it before: up to +22, fading over weeks. */
export function learnedBoost(scope, label) {
  const v = load().get(scope + ':' + label);
  if (!v) return 0;
  const days = (Date.now() - v.t) / 864e5;
  const fade = days < 7 ? 1 : days < 30 ? 0.7 : 0.4;
  return Math.min(22, Math.round(Math.log2(1 + v.n) * 7 * fade));
}

/** Boost from use in the project: up to +18. */
export const usageBoost = (n) => (n > 0 ? Math.min(18, Math.round(Math.log2(1 + n) * 5)) : 0);

export const clampBoost = (b) => Math.max(-99, Math.min(99, Math.round(b)));

/** Records every accepted completion. `scopeOf(state, pos)` says 'py' or 'tex'. */
export function pickRecorder(scopeOf) {
  return EditorView.updateListener.of((u) => {
    for (const tr of u.transactions) {
      const c = tr.annotation(pickedCompletion);
      if (!c) continue;
      try { recordPick(scopeOf(u.startState, u.startState.selection.main.head), c.label); } catch (_) {}
    }
  });
}

/* ---------- LaTeX ---------- */

// How common a command is in LaTeX documents in general (rough frequencies
// from real documents): the bigger, the earlier.
const TEX_PRIOR = {
  '\\begin{ }': 30, '\\section': 28, '\\subsection': 26, '\\textbf': 26, '\\label': 25, '\\ref': 25,
  '\\item': 25, '\\end': 24, '\\begin': 24, '\\emph': 22, '\\frac': 24, '\\cite': 20, '\\textit': 20,
  '\\includegraphics': 20, '\\caption': 20, '\\centering': 19, '\\subsubsection': 18, '\\footnote': 16,
  '\\hline': 18, '\\py': 22, '\\pyif': 12, '\\celda': 16, '\\hoja': 12, '\\usepackage': 16, '\\eqref': 15,
  '\\left': 14, '\\right': 14, '\\cdot': 14, '\\sqrt': 14, '\\sum': 12, '\\int': 10, '\\alpha': 10,
  '\\beta': 9, '\\Delta': 10, '\\sigma': 10, '\\mathrm': 14, '\\text': 16, '\\quad': 10, '\\times': 12,
  '\\vspace': 12, '\\hspace': 10, '\\newpage': 12, '\\clearpage': 10, '\\paragraph': 10, '\\chapter': 14,
  '\\textsc': 6, '\\underline': 8, '\\url': 10, '\\href': 10, '\\input': 12, '\\include': 8,
  '\\documentclass': 10, '\\title': 10, '\\author': 10, '\\date': 8, '\\maketitle': 10, '\\tableofcontents': 8,
  '\\begin{itemize}': 18, '\\begin{enumerate}': 14, '\\begin{figure}': 16, '\\begin{table}': 14,
  '\\begin{equation}': 16, '\\begin{align}': 12, '\\begin{tabular}': 14, '\\begin{center}': 8,
  '\\pynotebook': 6, '\\pyfile': 6, '\\todo': 8, '\\si': 10, '\\SI': 10, '\\num': 8, '\\unit': 8,
  '\\qty': 8, '\\midrule': 10, '\\toprule': 9, '\\bottomrule': 9, '\\multicolumn': 8, '\\textwidth': 10,
  '\\linewidth': 10, '\\small': 8, '\\footnotesize': 7, '\\large': 7, '\\Large': 6, '\\noindent': 9,
};

const TEX_CMD = /\\([A-Za-z@]+\*?)/g;
const TEX_ENV = /\\begin\{([A-Za-z*]+)\}/g;
let texUse = { text: null, cmds: new Map() };
function texUsage(text) {
  if (texUse.text === text) return texUse.cmds;
  const m = new Map();
  let x;
  TEX_CMD.lastIndex = 0;
  while ((x = TEX_CMD.exec(text))) { const k = '\\' + x[1]; m.set(k, (m.get(k) || 0) + 1); }
  TEX_ENV.lastIndex = 0;
  while ((x = TEX_ENV.exec(text))) { const k = `\\begin{${x[1]}}`; m.set(k, (m.get(k) || 0) + 1); }
  texUse = { text, cmds: m };
  return m;
}

let texRanked = { opts: null, text: null, stamp: 0, out: null };
let pickStamp = 0;
export const bumpPicks = () => { pickStamp++; };

/** The LaTeX options with their boosts for THIS project and this person. */
export function rankLatex(opts, text) {
  if (texRanked.opts === opts && texRanked.text === text && texRanked.stamp === pickStamp) return texRanked.out;
  const use = texUsage(text || '');
  const out = opts.map((o) => {
    const extra = (TEX_PRIOR[o.label] || 0) * 0.6 + usageBoost(use.get(o.label) || 0) + learnedBoost('tex', o.label);
    return extra ? { ...o, boost: clampBoost((o.boost || 0) + extra) } : o;
  });
  texRanked = { opts, text, stamp: pickStamp, out };
  return out;
}
