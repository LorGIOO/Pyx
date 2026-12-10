// Word-style proofing for the LaTeX prose: Hunspell spell-checking (red wavy
// underline + right-click suggestions, the same dictionary family Word/
// LibreOffice/Firefox use) and a lightweight local grammar pass (blue wavy
// underline, e.g. repeated words) — fully offline, Spanish (es).
//
// Only PROSE is checked: LaTeX command names, command arguments that aren't
// text (\ref, \label, \cite, \includegraphics…), math ($…$, \[…\], equation/
// align…), comments, verbatim and Python cells are masked out so they never
// produce false errors.

import { ViewPlugin, Decoration } from '@codemirror/view';
import { RangeSetBuilder, StateEffect } from '@codemirror/state';
import { parseCells } from './cells.js';
import { general, setGeneral } from '../solid/stores/settingsStore.js';
import { lang } from '../core/i18n.js';
import Nspell from 'nspell';
import { suggestWords } from './spell-suggest.js';
import { docIdOf } from './doc-id.js';
import { state as appState } from '../core/state.js';
import { grammarHits } from './grammar.js';
import { DICT_FILE, parseDictionary, serializeDictionary, mergeBaseRules, compileRules } from './user-dictionary.js';
import { createSignal } from 'solid-js';
import { WORD, isAcronym, maskLine, notAWord, codeCommandsOf } from './spell-mask.js';

// The document's own code commands (\newcommand{\pyxcmd}[1]{\texttt{#1}}),
// worked out once per version of the text.
const codeCmdCache = new WeakMap();
function codeCmds(state) {
  const doc = state.doc;
  if (codeCmdCache.has(doc)) return codeCmdCache.get(doc);
  const head = doc.sliceString(0, Math.min(doc.length, 300000));
  const re = /\\(?:re|provide)?newcommand|\\NewDocumentCommand/.test(head) ? codeCommandsOf(head) : null;
  codeCmdCache.set(doc, re);
  return re;
}

/** A finding's kind, without the words it quotes: «Palabra repetida». */
const ruleKey = (h) => h.rule || String(h.message).split(/[:«(]/)[0].trim();
/** Kinds of grammar finding switched off from the right-click menu. */
function grammarOff() { return new Set(dict.off); }

import { esFormation } from './spell-es.js';

// Dispatched to force a re-scan (dictionary finished loading, or a setting
// changed). Carries no data.
export const spellRefresh = StateEffect.define();

/* ---------------- dictionary (lazy, per language) ----------------
   The dictionary follows the proofing language (Configuración → Editor), which
   defaults to the UI language. It used to be hard-wired to Spanish, so an
   English document had every single word underlined.

   A language whose dictionary is not installed simply turns spell-checking off
   for that language instead of failing: drop `public/dict/<lang>.aff` and
   `.dic` in and it starts working, no code change. */
const spellers = new Map();  // lang -> Nspell | null
const building = new Map();  // lang -> Promise

export function spellLang() {
  return general.spellLang || (lang() === 'en' ? 'en' : 'es');
}
let speller = null;          // the active language's speller, or null

/** `dict/<code>.extra.txt` — a hand-maintained technical word list layered on
 *  top of the Hunspell dictionary. No general dictionary carries `flector`,
 *  `hiperestático`, `rebar` or `subgrade`, and an engineering document is full
 *  of them: without this, a calculation report comes out with half a page
 *  underlined and the checker stops being read at all. Optional — a language
 *  without one just gets the plain dictionary. */
function loadExtra(code) {
  return fetch(`dict/${code}.extra.txt`)
    .then((r) => (r.ok ? r.text() : ''))
    .catch(() => '');
}

function loadDict(code) {
  if (spellers.has(code)) return Promise.resolve(spellers.get(code));
  if (!building.has(code)) {
    building.set(code, Promise.all([
      fetch(`dict/${code}.aff`).then((r) => (r.ok ? r.text() : Promise.reject(r.status))),
      fetch(`dict/${code}.dic`).then((r) => (r.ok ? r.text() : Promise.reject(r.status))),
      loadExtra(code),
    ])
      .then(([aff, dic, extra]) => {
        const s = Nspell(aff, dic);
        const words = extra.split('\n')
          .map((l) => l.trim())
          .filter((l) => l && !l.startsWith('#'));
        // One at a time: a malformed line must not cost us the whole list.
        for (const w of words) {
          try { s.add(w); } catch (_) { /* skip that word */ }
        }
        spellers.set(code, s);
        return s;
      })
      .catch(() => { spellers.set(code, null); return null; }));
  }
  return building.get(code);
}

function buildSpeller() {
  const code = spellLang();
  if (spellers.has(code)) {
    speller = spellers.get(code);
    return Promise.resolve(speller);
  }
  return loadDict(code).then((s) => {
    // A late-arriving dictionary must not clobber a language the user switched
    // away from meanwhile.
    if (spellLang() === code) { speller = s; cache.clear(); }
    return s;
  });
}

/** Switch proofing language: swap the active dictionary and drop the word
 *  cache (a word correct in one language rarely is in the other).
 *
 *  Resolves once the new dictionary is loaded, so the caller can repaint THEN
 *  — repainting immediately would just re-underline everything with the old
 *  dictionary still in place. */
export function setSpellLang(code) {
  setGeneral({ spellLang: code });
  speller = spellers.get(code) || null;
  cache.clear();
  return buildSpeller();
}

/* ---------------- the dictionary file ----------------
   ONE file, diccionario.txt, in Pyx's settings folder next to config.json
   (user-dictionary.js has the format): the words added with «Añadir al
   diccionario», the grammar rules (Pyx's own, written there so the user can
   change them, plus the user's) and the warnings switched off. It survives
   updates, can be copied to another computer and edited by hand; Pyx reads it
   again whenever its window comes back to the front. The copy in the browser
   storage is only the fallback while the file is read. */
const dict = (() => {
  let d;
  try { d = parseDictionary(localStorage.getItem('pyx-dict') || ''); } catch (_) { d = parseDictionary(''); }
  // the old storage of words only
  try { for (const w of JSON.parse(localStorage.getItem('pyx-userdict') || '[]')) if (!d.words.includes(w)) d.words.push(w); } catch (_) {}
  return d;
})();
const userWords = new Set(dict.words);
const [dictVersion, setDictVersion] = createSignal(0);
const compiled = {};
function rulesFor(code) {
  return (compiled[code] ??= dict.hadRules ? compileRules(dict[code] || []) : null);
}
function dictChanged() {
  userWords.clear();
  for (const w of dict.words) userWords.add(w);
  for (const k of Object.keys(compiled)) delete compiled[k];
  cache.clear();
  setDictVersion(dictVersion() + 1);
}
let dictFileRead = false;
async function loadUserDictFile() {
  try {
    const { readUserFile } = await import('../core/userfiles.js');
    const text = await readUserFile(DICT_FILE);
    const first = !dictFileRead;
    let dirty = false;
    if (text != null) {
      const fromFile = parseDictionary(text);
      // the file is the reference: what was removed there goes — except, the
      // first time, words kept only in the browser, which move to the file
      if (first) for (const w of dict.words) if (!fromFile.words.includes(w)) { fromFile.words.push(w); dirty = true; }
      Object.assign(dict, fromFile);
    } else dirty = true;
    // «No volver a marcar» used to be kept in config.json: it moves here
    if (first && Array.isArray(general.grammarOff) && general.grammarOff.length) {
      for (const k of general.grammarOff) if (!dict.off.includes(k)) dict.off.push(k);
      setGeneral({ grammarOff: [] });
      dirty = true;
    }
    if (mergeBaseRules(dict)) dirty = true;
    dictFileRead = true;
    dictChanged();
    if (dirty) saveDict();
    // repaint the underlines with what the file says now
    import('./setup.js').then((m) => m.broadcastSpellRefresh()).catch(() => {});
  } catch (_) { /* outside the app: browser storage only */ }
}
function saveDict() {
  const text = serializeDictionary(dict);
  try { localStorage.setItem('pyx-dict', text); } catch (_) {}
  import('../core/userfiles.js').then(({ writeUserFile }) => writeUserFile(DICT_FILE, text)).catch(() => {});
}
export function addToUserDict(word) {
  if (!word) return;
  if (!dict.words.includes(word)) dict.words.push(word);
  userWords.add(word);
  cache.delete(word);
  saveDict();
}
/** Read the file again now (it was just saved from Pyx's own editor). */
export function reloadDictionary() { return loadUserDictFile(); }
/** How many kinds of warning are switched off (reactive). */
export function silencedCount() { dictVersion(); return dict.off.length; }
/** «Volver a marcarlo»: every switched-off warning comes back. */
export function clearSilenced() {
  dict.off = [];
  dictChanged();
  saveDict();
}
/** The dictionary file's absolute path ('' outside the desktop app). */
export async function dictionaryPath() {
  const { userDir } = await import('../core/userfiles.js');
  const dir = await userDir();
  return dir ? `${dir.replace(/[\\/]+$/, '')}${dir.includes('\\') ? '\\' : '/'}${DICT_FILE}` : '';
}
if (typeof window !== 'undefined') {
  setTimeout(() => { loadUserDictFile(); }, 1500);
  // edited in another program: read again when Pyx comes back to the front
  window.addEventListener('focus', () => { if (dictFileRead) loadUserDictFile(); });
}

// word -> correct? Bounded: a long editing session over a big document would
// otherwise keep one entry per distinct word form seen, forever.
const cache = new Map();
const WORD_CACHE_MAX = 20000;
function isCorrect(word) {
  if (userWords.has(word) || userWords.has(word.toLowerCase())) return true;
  if (cache.has(word)) return cache.get(word);
  let ok = true;
  try { ok = speller ? speller.correct(word) : true; } catch (_) { ok = true; }
  // Spanish builds correct words the dictionary does not list one by one:
  // «definirlo», «pégalas», «recalcular», «gráficamente» (spell-es.js).
  if (!ok && speller && spellLang() === 'es') {
    try { ok = esFormation(word, (w) => speller.correct(w)); } catch (_) { ok = false; }
  }
  if (cache.size >= WORD_CACHE_MAX) cache.clear();
  cache.set(word, ok);
  return ok;
}
function spellSuggest(word) {
  if (!speller || !word) return [];
  let base = [];
  try { base = speller.suggest(word); } catch (_) { /* none */ }
  // ranked so the right word comes first, accents and sounds included
  try { return suggestWords(word, isCorrect, base); } catch (_) { return base.slice(0, 8); }
}

/* ---------------- masking out non-prose ----------------
   The rules themselves live in `spell-mask.js`: pure string work, no editor,
   so they can be tested directly. */

/* ---------------- multi-line skip ranges (memoized per doc) ----------------
   Regions the checker must ignore: Python cells, math environments and display
   math. Computed once per document version and bisected afterwards.

   This used to materialize the whole document (`doc.toString()`) and run two
   global regexes over it on every keystroke — tens of megabytes allocated per
   character on a big project, which is exactly what made large files unusable.
   It now streams the rope line by line with a small state machine: one linear
   pass, nothing allocated beyond a line, and no arbitrary size cap. */
const MATH_ENVS = new Set(['equation', 'align', 'gather', 'multline', 'displaymath',
  'eqnarray', 'math', 'flalign', 'alignat', 'verbatim', 'lstlisting', 'minted']);
const BEGIN_RE = /\\begin\s*\{([A-Za-z]+)\*?\}/;
const END_ALL = /\\end\s*\{([A-Za-z]+)\*?\}/g;

const skipCache = new WeakMap();
function skipRanges(state) {
  const doc = state.doc;
  const hit = skipCache.get(doc);
  if (hit) return hit;

  const ranges = [];
  for (const c of parseCells(state)) {
    ranges.push([doc.line(c.headerLine).from, doc.line(c.endLine).to]);
  }
  // The preamble is configuration, not prose: package options, colour names,
  // style keys (\newtcolorbox{…}{colback=…}) were underlined by the dozen.
  {
    const head = doc.sliceString(0, Math.min(doc.length, 200000));
    const begin = head.search(/\\begin\s*\{document\}/);
    if (begin > 0 && /\\documentclass/.test(head.slice(0, begin))) ranges.push([0, doc.lineAt(begin).to]);
  }

  // Single streaming pass for math environments and \[ … \] display math.
  let pos = 0;              // absolute offset of the current line's start
  let env = null;           // open math environment name, if any
  let envStart = 0;
  let dispStart = -1;       // offset of an open \[ that hasn't closed yet
  for (const text of doc.iterLines()) {
    const end = pos + text.length;
    // Cheap reject: none of these constructs can occur without a backslash.
    if (text.indexOf('\\') >= 0) {
      let i = 0; // scan cursor within this line
      while (i <= text.length) {
        if (env) {
          // THIS environment's \end, wherever it is on the line. Only the
          // first \end used to be looked at, so `\end{aligned}\end{equation}`
          // (a nested environment closing on the same line) never closed
          // the equation: everything from there to the end of the document
          // counted as math and was not spell-checked at all.
          END_ALL.lastIndex = i;
          let m;
          while ((m = END_ALL.exec(text)) && m[1] !== env) { /* another environment's \end */ }
          if (!m) break;                   // still inside the environment
          ranges.push([envStart, pos + m.index + m[0].length]);
          env = null;
          i = m.index + m[0].length;
          continue;
        }
        if (dispStart >= 0) {
          const close = text.indexOf('\\]', i);
          if (close < 0) break;            // display math continues on the next line
          ranges.push([dispStart, pos + close + 2]);
          dispStart = -1;
          i = close + 2;
          continue;
        }
        const rest = text.slice(i);
        const b = BEGIN_RE.exec(rest);
        const open = rest.indexOf('\\[');
        // Whichever construct opens first on this line wins.
        const bAt = b && MATH_ENVS.has(b[1]) ? b.index : -1;
        if (bAt < 0 && open < 0) break;
        if (bAt >= 0 && (open < 0 || bAt < open)) {
          env = b[1];
          envStart = pos + i + bAt;
          i += bAt + b[0].length;
        } else {
          dispStart = pos + i + open;
          i += open + 2;
        }
      }
    }
    pos = end + 1; // +1 for the line break
  }
  // Unterminated constructs run to the end of the document.
  if (env) ranges.push([envStart, doc.length]);
  if (dispStart >= 0) ranges.push([dispStart, doc.length]);

  // Merge overlaps: `inSkip` bisects, which is only correct on a set of
  // DISJOINT ranges. Cell bodies and math regions can overlap (a cell that
  // prints LaTeX, say), and an overlap made the bisect miss real hits.
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  skipCache.set(doc, merged);
  return merged;
}
function inSkip(ranges, pos) {
  let lo = 0, hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1, r = ranges[mid];
    if (pos < r[0]) hi = mid - 1;
    else if (pos > r[1]) lo = mid + 1;
    else return true;
  }
  return false;
}

/* ---------------- the word at a position (for the context menu) ---------------- */
export function spellInfoAt(view, pos) {
  if (general.spellCheck === false || !speller || isCodeFile(view.state)) return null;
  const line = view.state.doc.lineAt(pos);
  if (inSkip(skipRanges(view.state), pos)) return null;
  const masked = maskLine(line.text, codeCmds(view.state));
  WORD.lastIndex = 0;
  let m;
  while ((m = WORD.exec(masked))) {
    const from = line.from + m.index, to = from + m[0].length;
    if (pos < from || pos > to) continue;
    const w = m[0];
    if (w.length < 2 || isAcronym(w) || notAWord(line.text, m.index, m.index + w.length) || isCorrect(w)) return null;
    return { word: w, from, to, suggestions: spellSuggest(w) };
  }
  return null;
}

/* ---------------- decorations ---------------- */
const SPELL = Decoration.mark({ class: 'cm-spell-bad' });

// Files of LaTeX code, not prose: a graph (.tikz), a package, a class, a
// bibliography. Nothing in them is underlined.
function isCodeFile(state) {
  try {
    const id = docIdOf(state);
    const d = appState.documents.find((x) => x.id === id);
    return !!d && /\.(tikz|pgf|sty|cls|bib|bst|dtx|cfg|def)$/i.test(d.fileName || d.path || '');
  } catch (_) { return false; }
}

function buildDecos(view) {
  const spell = general.spellCheck !== false && speller;
  const grammar = general.grammarCheck !== false;
  if (!spell && !grammar) return Decoration.none;
  if (isCodeFile(view.state)) return Decoration.none;

  const skips = skipRanges(view.state);
  const cc = codeCmds(view.state);
  const marks = []; // {from,to,deco}
  for (const { from: vFrom, to: vTo } of view.visibleRanges) {
    let ln = view.state.doc.lineAt(vFrom).number;
    const lastLn = view.state.doc.lineAt(vTo).number;
    for (; ln <= lastLn; ln++) {
      const line = view.state.doc.line(ln);
      if (!line.text || inSkip(skips, line.from)) continue;
      const masked = maskLine(line.text, cc);

      if (spell) {
        WORD.lastIndex = 0;
        let m;
        while ((m = WORD.exec(masked))) {
          const w = m[0];
          if (w.length < 2 || isAcronym(w) || /\d/.test(w)) continue;
          if (notAWord(line.text, m.index, m.index + w.length)) continue;
          const from = line.from + m.index;
          if (inSkip(skips, from)) continue;
          if (!isCorrect(w)) marks.push({ from, to: from + w.length, deco: SPELL });
        }
      }
      if (grammar) {
        // grammar.js: repeated words, punctuation spacing, capitals, «a el»…
        // — blue, Word-style, the reason on hover.
        for (const h of grammarHits(masked, spellLang(), rulesFor(spellLang()))) {
          // A hit that touches what the mask blanked (a command, its
          // arguments, math) is about the blanks, not the text: \cell{E4} or
          // $x$ became spaces, and «too many spaces» underlined them in blue.
          const a = Math.max(0, h.from - 1), z = Math.min(line.text.length, h.to + 1);
          if (line.text.slice(a, z) !== masked.slice(a, z)) continue;
          if (grammarOff().has(ruleKey(h))) continue;
          const from = line.from + h.from;
          if (inSkip(skips, from)) continue;
          // Blue for punctuation and spacing, green for wording (grammar.js `kind`).
          marks.push({ from, to: line.from + h.to, deco: Decoration.mark({ class: h.kind === 'style' ? 'cm-style-bad' : 'cm-grammar-bad' }) });
        }
      }
    }
  }
  marks.sort((a, b) => a.from - b.from || a.to - b.to);
  const b = new RangeSetBuilder();
  for (const mk of marks) b.add(mk.from, mk.to, mk.deco);
  return b.finish();
}

// How long typing has to pause before the text is checked again.
const RECHECK_MS = 150;

export const spellCheck = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.view = view;
      this.decorations = buildDecos(view);
      if ((general.spellCheck !== false) && !speller) {
        // Build the dictionary lazily; repaint once it's ready. A language with
        // no dictionary installed resolves to null and simply stays quiet.
        buildSpeller().then((s) => {
          if (s && !this.disposed) this.view.dispatch({ effects: spellRefresh.of(null) });
        });
      }
    }
    update(u) {
      const refresh = u.transactions.some((t) => t.effects.some((e) => e.is(spellRefresh)));
      if (refresh || (u.viewportChanged && !u.docChanged)) {
        // A re-check that was asked for, or new lines scrolled into view
        // (the document is the same one: its skip ranges are cached).
        clearTimeout(this.timer);
        this.timer = 0;
        this.decorations = buildDecos(u.view);
        return;
      }
      if (u.docChanged) {
        /* Typing. Re-checking here meant, on EVERY key press, one more pass
           over the whole document (the skip ranges are per document version,
           and every key makes a new version) plus the visible lines again —
           about 15 ms a key on a 5 MB project, on the thread the key has to
           be drawn on. The underlines instead move with their text now, and
           one re-check runs when typing pauses. (It also stops a word from
           flashing red while it is still being typed.) */
        this.decorations = this.decorations.map(u.changes);
        clearTimeout(this.timer);
        this.timer = setTimeout(() => {
          this.timer = 0;
          if (!this.disposed) this.view.dispatch({ effects: spellRefresh.of(null) });
        }, RECHECK_MS);
      }
    }
    destroy() {
      this.disposed = true;
      clearTimeout(this.timer);
    }
  },
  { decorations: (v) => v.decorations }
);

/** The grammar or style finding under `pos` (the blue / green underline):
 *  { from, to, message, fix, kind } or null. */
export function grammarInfoAt(view, pos) {
  if (general.grammarCheck === false || isCodeFile(view.state)) return null;
  const line = view.state.doc.lineAt(pos);
  if (inSkip(skipRanges(view.state), pos)) return null;
  const masked = maskLine(line.text, codeCmds(view.state));
  for (const h of grammarHits(masked, spellLang(), rulesFor(spellLang()))) {
    const a = Math.max(0, h.from - 1), z = Math.min(line.text.length, h.to + 1);
    if (line.text.slice(a, z) !== masked.slice(a, z)) continue;
    if (grammarOff().has(ruleKey(h))) continue;
    const from = line.from + h.from, to = line.from + h.to;
    if (pos >= from && pos <= to) return { ...h, from, to };
  }
  return null;
}

/** «No volver a marcar»: that kind of finding is not underlined any more. */
export function silenceGrammar(h) {
  const key = ruleKey(h);
  if (!dict.off.includes(key)) dict.off.push(key);
  dictChanged();
  saveDict();
}
