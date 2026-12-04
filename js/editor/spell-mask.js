// Masking non-prose out of a LaTeX line, so the spell checker only ever sees
// text a human wrote for a human to read.
//
// This lives apart from `spellcheck.js` on purpose: it is pure string work with
// no CodeMirror, no DOM and no dictionary, which is what lets it be tested
// directly — and these rules are subtle enough that they need to be. The same
// split exists between `cells.js` and `cell-parse.js`, for the same reason.

import { texCommentStart } from '../compile/latex-bridge.js';

// Word = a run of letters (incl. accents); checked only when it has >= 2
// letters, isn't ALL-CAPS (acronym) and has no digits.
export const WORD = /\p{L}[\p{L}\p{M}]*/gu;
export const isAcronym = (w) => w === w.toUpperCase(); // SI, PDF, LOCALAPPDATA

// Commands whose {argument} is NOT prose (identifiers, keys, paths, code).
//
// Two rules keep this honest, and both were bugs once:
//  1. The alternation is first-match-wins, so a name that is a PREFIX of another
//     has to come after it: with `include` first, `\includegraphics{fig/viga}`
//     matched only `\include` and left "graphics" behind to be spell-checked —
//     a red squiggle under every figure of a real document.
//  2. The `(?![a-zA-Z])` after the group forces the command name to END there,
//     so an unlisted `\reflectbox{...}` can never be eaten as `\ref` plus
//     leftovers. Alternation backtracks into the longer branch when the
//     lookahead fails, so the two rules reinforce each other.
// One {argument}, with escaped braces and one level of nested ones:
// \texttt{\{\{colspec\}\}}, \py{d["a"]}, \py{f"{x:.2f}"}.
const ARG = '\\{(?:[^{}\\\\]|\\\\.|\\{(?:[^{}\\\\]|\\\\.|\\{[^{}]*\\})*\\})*\\}';
export const NOPROSE = new RegExp(
  '\\\\(?:' +
  'includegraphics|includepdf|include|input|' +
  'ref|eqref|pageref|autoref|nameref|cref|Cref|label|cite[a-zA-Z]*|' +
  'usepackage|documentclass|' +
  'bibliographystyle|bibliography|addbibresource|url|href|hyperref|' +
  'begin|end|pyfile|py|textcolor|definecolor|color|thispagestyle|pagestyle|' +
  'renewcommand|providecommand|newcommand|def|let|graphicspath|geometry|' +
  'setlength|setcounter|usetikzlibrary|lstinputlisting|lstset|verb|' +
  'hoja|celda|sheet|cell|celdaif|cellif|pynotebook|subfile|pyif|' +
  // code, paths and lengths: not prose either
  'texttt|lstinline|mintinline|path|nolinkurl|ttfamily|vspace|hspace|vskip|hskip|addlinespace|' +
  'includesvg|includestandalone|inputminted|tikzset|pgfplotsset|sisetup|captionsetup|hypersetup|' +
  'newenvironment|renewenvironment|newtcolorbox|tcbset|lstdefinestyle|lstdefinelanguage|titleformat|titlespacing|' +
  'resizebox|scalebox|rule|raisebox|makebox|framebox|parbox|columnwidth|linewidth|textwidth' +
  ')(?![a-zA-Z])\\*?\\s*(?:\\[[^\\]]*\\])?\\s*(?:' + ARG + ')?',
  'g',
);

// Replace a slice with spaces so character offsets stay aligned with the line.
function blank(s, re) {
  return s.replace(re, (m) => ' '.repeat(m.length));
}

// Mask one line's non-prose so the leftover is pure text at the same offsets.
// Every rule blanks in place — never shortens — because the caller maps the
// surviving words back onto the real document by their column.
export function maskLine(text, codeCmds = null) {
  let t = text;
  // the document's own commands that set code (defined with \texttt…)
  if (codeCmds) t = blank(t, codeCmds);
  // Comment: from an unescaped % to end of line — not a `%` inside \py{…},
  // which is Python (latex-bridge.js texCommentStart).
  const cm = texCommentStart(t);
  if (cm >= 0) t = t.slice(0, cm) + ' '.repeat(t.length - cm);
  t = blank(t, /\\\([^)]*?\\\)/g);         // inline math \(…\)
  t = blank(t, /\\verb\*?(.).*?\1/g);      // inline verbatim \verb|…|
  t = blank(t, /\$[^$]*\$/g);              // inline math $…$
  t = blank(t, /\{\s*-?[\d.,]+\s*(?:pt|cm|mm|in|em|ex|bp|sp|pc|dd|cc|mu)\s*\}/g); // a length {1.5cm}
  t = blank(t, /\\(?:begin|end)\s*\{[^}]*\}(?:\s*\[[^\]]*\])?(?:\s*\{[^{}]*\})*/g); // \begin{tabular}{lccc}
  t = blank(t, NOPROSE);                   // \ref{…}, \cite{…}, \py{…}, …
  t = blank(t, /\\[a-zA-Z@]+\*?/g);        // remaining command NAMES
  t = blank(t, /\[[^\[\]]*\]/g);           // optional args / options: [on] [draft] [key=val]
  t = blank(t, /\\[^a-zA-Z]/g);            // \%, \&, \\, \_ …
  return t;
}

// Not words of the language even where the mask leaves them:
//  · part of a file name, a path, an address or an identifier (glued by
//    . _ / \ = @ : or digits to more text): «preparar-pyx.png», «Pyx_2.5»;
//  · a unit right after a number: «12pt», «0,8 em», «25 kN»;
//  · the pseudo-Latin of «Lorem ipsum», the filler text of templates.
const GLUE = /[._/\\=@:#]/;
const UNITS = new Set('pt cm mm em ex bp pc dd sp km hm dam dm µm nm kg mg kN MN GN kNm Nm MPa GPa kPa Pa kW MW GW kWh MWh GWh Wh kV mA Hz kHz MHz ms min ml cl dl hl ha rad mrad lx mol dB px gon kWp MVA kVA rpm psi ksi lb ft'.split(' '));
const LOREM = new Set('lorem ipsum dolor sit amet consectetur consectetuer adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua enim ad minim veniam quis nostrud exercitation ullamco laboris nisi aliquip ex ea commodo consequat duis aute irure in reprehenderit voluptate velit esse cillum fugiat nulla pariatur excepteur sint occaecat cupidatat non proident sunt culpa qui officia deserunt mollit anim id est laborum nam liber tempor cum soluta nobis eleifend option congue nihil imperdiet doming quod mazim placerat facer possim assum vitae libero pharetra augue integer posuere erat ante venenatis dapibus aenean eu leo quam pellentesque ornare lacinia odio donec ullamcorper nulla non metus auctor fringilla cras mattis consectetur purus cursus mollis vivamus sagittis lacus vel aliquet egestas morbi risus porta ac maecenas faucibus interdum etiam porttitor ligula tortor mauris condimentum nibh fermentum massa justo duis mollis est non commodo luctus nisi erat curabitur blandit tempus nullam quis viverra praesent varius suspendisse potenti'.split(' '));
export function notAWord(line, from, to) {
  const w = line.slice(from, to);
  const prev = line[from - 1] || ' ', next = line[to] || ' ';
  if ((GLUE.test(prev) && /[\p{L}\p{N}]/u.test(line[from - 2] || '')) || (GLUE.test(next) && /[\p{L}\p{N}]/u.test(line[to + 1] || ''))) return true;
  if (/\d/.test(prev) || /\d/.test(next)) return true;
  if (UNITS.has(w)) return true; // a unit symbol: kN, MPa, MWh, mm…
  if (LOREM.has(w.toLowerCase())) return true;
  return false;
}

/** The document's own commands whose argument is code — defined (in the
 *  preamble or anywhere) with \texttt, \ttfamily, \verb, \lstinline,
 *  \path or \url in their body: «\newcommand{\pyxcmd}[1]{\texttt{…#1}}».
 *  A regex that blanks their argument, or null. */
export function codeCommandsOf(text) {
  const names = new Set();
  const re = /\\(?:re|provide)?newcommand\*?\s*\{?\\([A-Za-z@]+)\}?\s*(?:\[\d\])?(?:\[[^\]]*\])?\s*\{([^\n]*)/g;
  let m;
  while ((m = re.exec(text))) if (/\\(?:texttt|ttfamily|verb|lstinline|path|url|tt)\b/.test(m[2])) names.add(m[1]);
  const re2 = /\\NewDocumentCommand\s*\{?\\([A-Za-z@]+)\}?\s*\{[^}]*\}\s*\{([^\n]*)/g;
  while ((m = re2.exec(text))) if (/\\(?:texttt|ttfamily|verb|lstinline|path|url)\b/.test(m[2])) names.add(m[1]);
  if (!names.size) return null;
  return new RegExp(`\\\\(?:${[...names].join('|')})(?![a-zA-Z])\\*?\\s*(?:\\[[^\\]]*\\])?\\s*(?:${ARG})?`, 'g');
}
