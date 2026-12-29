// Build hardening: nothing internal (cell markers, Pyx macros, temporary paths) reaches the page.
import { VERBATIM_ENVS, protectedRanges, inRanges } from './latex-bridge.js';

/* ---------------- build hardening: nothing internal reaches the page ------
   The PDF is the deliverable. It must show RESULTS — never how they were
   obtained, and never a trace of something having gone wrong. Two things can
   spill onto a page, and both are silent:

   1. A verbatim environment THE DOCUMENT NEVER DEFINED. Pyx treats
      `lstlisting`, `minted`, … as literal code (correctly — the author is
      showing code, not running it), but if the preamble forgot
      \usepackage{listings} the engine has no such environment: it recovers by
      typesetting the block as ordinary text. `[style=pyxtex]` prints as-is,
      `\py{round(A,4)}` prints "round(A, 4)", and `\pyif{c}{a}{b}` dumps all
      three branches into the page — exactly the internals the user must never
      see.

   2. A \py{} / \pyif{} Pyx could not resolve — a failed expression, or a
      malformed call (a missing brace) the parser could not read. Undefined in
      TeX, the braces get typeset as text.

   `safetyPreamble` closes both. It defines every verbatim environment the
   project actually opens and every lstlisting style it names, and it defines
   \py / \py* / \pyif as macros that swallow their arguments and print
   nothing. Whatever went wrong is reported IN THE APP; the page stays clean.

   Everything is guarded (\@ifundefined / \providecommand), so a document that
   already loads its packages is left exactly as it was. */

// How to make a verbatim environment exist when the document never loaded the
// package providing it. `minted` is deliberately NOT auto-loaded: it needs
// shell-escape plus an external highlighter, and a missing highlighter fails
// harder than plain type. A verbatim box is all Pyx needs it to be.
const VERBATIM_PROVIDER = {
  lstlisting: '\\usepackage{listings}',
  minted: '\\usepackage{fancyvrb}'
    + '\\newenvironment{minted}[2][]{\\VerbatimEnvironment\\begin{Verbatim}}{\\end{Verbatim}}',
  Verbatim: '\\usepackage{fancyvrb}',
  BVerbatim: '\\usepackage{fancyvrb}',
  LVerbatim: '\\usepackage{fancyvrb}',
  alltt: '\\usepackage{alltt}',
  comment: '\\usepackage{comment}',
  // `verbatim` and `filecontents` are part of LaTeX2e itself.
};

// Stand-in for an lstlisting style the project names but never defines.
const STYLE_FALLBACK = 'basicstyle=\\ttfamily\\small,breaklines=true,'
  + 'columns=fullflexible,showstringspaces=false,keepspaces=true';

const reBeginOpt = /\\begin\s*\{([A-Za-z]+)\*?\}[ \t]*(?:\[([^\]]*)\])?/g;

const reStyleOpt = /(?:^|,)\s*style\s*=\s*([A-Za-z@][A-Za-z@0-9]*)/;

/** Record the verbatim environments (and lstlisting styles) one line opens.
 *  Called from the compiler's single per-file walk — the guards must cost no
 *  extra pass over a project that can be tens of megabytes. */
/** A LaTeX line without its comment. The comment starts at the first `%` that
 *  is not escaped — `\%` is a percent sign, `\\%` is a line break followed by
 *  a comment. `% \input{capitulo}` is a chapter the author switched OFF: the
 *  compiler must not gather it, run its cells or report it missing. */
export function stripTexComment(line) {
  const at = texCommentStart(line);
  return at < 0 ? line : line.slice(0, at);
}

/**
 * Where a LaTeX comment starts on this line, or -1.
 *
 * A `%` starts one unless it is escaped (`\%`) or it is inside the argument of
 * `\py{…}` / the condition of `\pyif{…}`: that is PYTHON, where `%` is an
 * operator or a format (`\py{n % 97}`, `float_format="%.6f"`). Every layer —
 * the compiler, the editor's coloring, the linter — must agree on this, or a
 * `\py{}` with a `%` is evaluated by one and cut in half by another.
 */
export function texCommentStart(line) {
  if (line.indexOf('%') < 0) return -1;
  for (let i = 0; i < line.length; i++) {
    const c = line.charCodeAt(i);
    if (c === 92) { // backslash
      // \py{…} / \pyif{…}: jump over the Python argument.
      if (line.startsWith('py', i + 1)) {
        let k = i + 3;
        if (line.startsWith('if', k)) k += 2;
        if (line[k] === '{') {
          const close = groupEndOnLine(line, k);
          if (close > 0) { i = close; continue; }
        }
      }
      i++; // \% \\ \{ …: the next character is escaped
      continue;
    }
    if (c === 37) return i; // %
  }
  return -1;
}

export function groupEndOnLine(line, open) {
  let depth = 0;
  for (let j = open; j < line.length; j++) {
    const ch = line[j];
    if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return j;
  }
  return -1;
}

/** Is offset `at` of `text` inside a LaTeX comment (after an unescaped `%`
 *  on its line, outside any \py{…})? */
export function inTexComment(text, at) {
  const ls = text.lastIndexOf('\n', at - 1) + 1;
  const cs = texCommentStart(text.slice(ls, at));
  return cs >= 0;
}

/** inTexComment for many offsets of ONE text, in increasing order: each line
 *  is scanned once. Re-reading the line up to every offset was quadratic on a
 *  long line — a whole paragraph written on one line, with a \py{} or a
 *  \celda{} every few words, took seconds. */
export function commentTester(text) {
  let ls = -1, le = -1, cs = -1;
  return (at) => {
    if (at < ls || at > le) {
      ls = text.lastIndexOf('\n', at - 1) + 1;
      le = text.indexOf('\n', at);
      if (le < 0) le = text.length;
      cs = texCommentStart(text.slice(ls, le));
    }
    return cs >= 0 && ls + cs < at;
  };
}

export function scanVerbatimUse(line, out) {
  if (line.indexOf('\\begin') < 0) return;
  reBeginOpt.lastIndex = 0;
  let m;
  while ((m = reBeginOpt.exec(line))) {
    if (!VERBATIM_ENVS.has(m[1])) continue;
    out.envs.add(m[1]);
    // \begin{lstlisting}[style=NAME] — an undefined style errors out too.
    const s = m[2] && reStyleOpt.exec(m[2]);
    if (s) out.styles.add(s[1]);
  }
}

/**
 * The guard block for the ROOT build's preamble, or null when nothing needs
 * guarding.
 *
 * `envs` / `styles` are aggregated over the WHOLE project: a child's
 * \begin{lstlisting} needs `listings` loaded in the ROOT preamble.
 */
/* Anything the document links to that is not there — an image, a PDF, a
 * chapter, a code listing — must not stop the document. It is drawn as a
 * frame with its path, "No encontrado: …", so what is missing is obvious on
 * the page, and the log gets a WARNING (`File `x' not found`, with its line,
 * listed in «Problemas») instead of an error.
 *
 * What each one did before:
 *  - \includegraphics: under xelatex ONE missing image cost the whole PDF —
 *    TeX recovers, but xdvipdfmx, fed through a pipe, dies with "Image
 *    inclusion failed", and the viewer kept the previous PDF however many times
 *    you compiled. Without an extension it was an error and an empty space.
 *  - \input{…} and \lstinputlisting: the engine asks the terminal for another
 *    name, and with no terminal (nonstopmode) the WHOLE compile aborts.
 *  - \includepdf: an error, and the pages silently absent.
 *  - \include{…} and \verbatiminput: silently nothing at all.
 *
 * The hooks wrap the existing definitions and only act when the file is
 * missing, so a present file goes through exactly the code it always did —
 * including any package that patched it. They are installed right before
 * \begin{document}: only the BODY is covered (a missing file in the preamble
 * is still an error; there is nowhere to show it). Every hook is guarded, so a
 * document that does not load the package is untouched. */
const BT = '`'; // TeX's opening quote, which a template literal cannot hold

const MISSING_FILE_GUARDS = [
  String.raw`\providecommand\Pyx@missing[1]{\@latex@warning{File ${BT}#1' not found}\leavevmode\fbox{\normalfont\ttfamily\small No encontrado: \detokenize{#1}}}`,
  String.raw`\providecommand\Pyx@badpdf[1]{\@latex@warning{Pyx: PDF ilegible o incompleto: #1}\leavevmode\fbox{\normalfont\ttfamily\small PDF ilegible o incompleto: \detokenize{#1}}}`,
  // Is this PDF one the engine can actually read? A file that EXISTS is not
  // enough. A plan being written by AutoCAD, a truncated download, an empty
  // file, one locked by the program that writes it: xelatex's pdfpages then
  // counts 0 pages and `pages=-` loops forever (a compile that never ends,
  // reproduced), and pdflatex stops with a fatal error. Checked here, in TeX,
  // so it covers every file of the project — plain .tex chapters included:
  //   - a real size and the `%PDF-` header;
  //   - XeTeX: the engine's own page count (> 0);
  //   - pdfTeX/LuaTeX: the `%%EOF` trailer in the last kilobyte.
  // Names not ending in .pdf (a PNG through \includepdf) are left alone.
  // `:Nx`, not `:Ne`: Tectonic ships the LaTeX of 2022, which has no `:Ne`.
  [
    String.raw`\ExplSyntaxOn`,
    String.raw`\cs_if_exist:NF \Pyx@ifpdfok { \cs_new_protected:Npn \Pyx@ifpdfok #1#2#3 { \group_begin: \str_set:Nx \l_tmpa_str {#1} \bool_set_true:N \l_tmpa_bool`,
    String.raw`\str_if_eq:eeT { \str_lowercase:f { \str_range:Nnn \l_tmpa_str {-4} {-1} } } { .pdf } { \tl_set:Nx \l_tmpa_tl { \file_size:n { \l_tmpa_str } } \bool_set_false:N \l_tmpa_bool`,
    String.raw`\tl_if_blank:VF \l_tmpa_tl { \int_compare:nNnT { \l_tmpa_tl } > { 64 } { \str_if_eq:eeT { \file_hex_dump:nnn { \l_tmpa_str } {1} {5} } { 255044462D } {`,
    String.raw`\sys_if_engine_xetex:TF { \int_compare:nNnT { \XeTeXpdfpagecount " \l_tmpa_str " \scan_stop: } > { 0 } { \bool_set_true:N \l_tmpa_bool } }`,
    String.raw`{ \exp_args:Ne \str_if_in:nnT { \file_hex_dump:nnn { \l_tmpa_str } { \int_max:nn {1} { \l_tmpa_tl - 1023 } } { \l_tmpa_tl } } { 2525454F46 } { \bool_set_true:N \l_tmpa_bool } } } } } }`,
    String.raw`\bool_if:NTF \l_tmpa_bool { \group_end: #2 } { \group_end: #3 } } }`,
    String.raw`\ExplSyntaxOff`,
  ].join('\n'),
  // \input{…}
  String.raw`\@ifundefined{Pyx@iinput}{\let\Pyx@iinput\@iinput\def\@iinput#1{\IfFileExists{#1}{\Pyx@iinput{#1}}{\Pyx@missing{#1}}}}{}`,
  // \include{…} (its argument is space-delimited: `\@include name `)
  String.raw`\@ifundefined{Pyx@include}{\let\Pyx@include\@include\def\@include#1 {\IfFileExists{#1.tex}{\Pyx@include#1 }{\clearpage\Pyx@missing{#1.tex}\clearpage}}}{}`,
  // \includegraphics. graphicx commits to a file in \Gin@setfile, searching
  // the \graphicspath folders, so the \IfFileExists there looks exactly where
  // \includegraphics looked. The frame is graphicx's own draft box, at the
  // size the image was asked to have (4:3 for the proportions). A name with
  // no extension fails earlier, with an error: that one is caught too.
  String.raw`\@ifundefined{Gin@setfile}{}{\@ifundefined{Pyx@Gin@setfile}{\let\Pyx@Gin@setfile\Gin@setfile\def\Pyx@Gin@missing#1#2#3{\Gin@drafttrue\Gin@bboxtrue\def\Gin@llx{0}\def\Gin@lly{0}\def\Gin@urx{400}\def\Gin@ury{300}\Pyx@Gin@setfile{#1}{#2}{No encontrado: #3}}\def\Pyx@Gin@bad#1#2#3{\@latex@warning{Pyx: PDF ilegible o incompleto: #3}\Gin@drafttrue\Gin@bboxtrue\def\Gin@llx{0}\def\Gin@lly{0}\def\Gin@urx{400}\def\Gin@ury{300}\Pyx@Gin@setfile{#1}{#2}{PDF ilegible o incompleto: #3}}\def\Gin@setfile#1#2#3{\IfFileExists{#3}{\Pyx@ifpdfok{#3}{\Pyx@Gin@setfile{#1}{#2}{#3}}{\Pyx@Gin@bad{#1}{#2}{#3}}}{\Pyx@Gin@missing{#1}{#2}{#3}}}\let\Pyx@Ginclude@graphics\Ginclude@graphics\def\Ginclude@graphics#1{\begingroup\def\Pyx@nf{File ${BT}#1' not found}\let\Pyx@err\@latex@error\def\@latex@error##1##2{\def\Pyx@m{##1}\ifx\Pyx@m\Pyx@nf\@latex@warning{File ${BT}#1' not found}\Pyx@Gin@missing{eps}{}{#1}\else\Pyx@err{##1}{##2}\fi}\Pyx@Ginclude@graphics{#1}\endgroup}}{}}`,
  // \includepdf (pdfpages): ONE page with the path where its pages would be.
  // Decided up front with pdfpages' own lookup (\AM@findfile@i: the name, the
  // name + .pdf, the \graphicspath folders), because once \includepdf starts
  // on a file that is not there it keeps expanding page ranges against a page
  // count that never got set, one error after another. \NewCommandCopy, not
  // \let: \includepdf takes an optional argument.
  // …and with the file found, the same PDF check as \includegraphics: an
  // unreadable one gets the page with the reason instead of the endless loop.
  String.raw`\@ifundefined{includepdf}{}{\@ifundefined{NewCommandCopy}{}{\@ifundefined{Pyx@includepdf}{\NewCommandCopy\Pyx@includepdf\includepdf\renewcommand\includepdf[2][]{\begingroup\AM@findfile@i{#2}{pdf}\ifx\AM@currentdocname\relax\gdef\Pyx@pdfstate{m}\else\Pyx@ifpdfok{\AM@currentdocname}{\gdef\Pyx@pdfstate{o}}{\gdef\Pyx@pdfstate{b}}\fi\endgroup\if o\Pyx@pdfstate\expandafter\@firstoftwo\else\expandafter\@secondoftwo\fi{\Pyx@includepdf[#1]{#2}}{\clearpage\null\vfill\begin{center}\if m\Pyx@pdfstate\Pyx@missing{#2}\else\Pyx@badpdf{#2}\fi\end{center}\vfill\clearpage}}}{}}}`,
  // \lstinputlisting (listings). Its missing-file branch then runs
  // \lst@doendpe outside the group that defined it — never noticed, because
  // that branch used to end the compile first.
  String.raw`\@ifundefined{lst@MissingFileError}{}{\def\lst@MissingFileError#1#2{\Pyx@missing{#1.#2}\@ifundefined{lst@doendpe}{\global\let\lst@doendpe\@empty}{}}}`,
  // \verbatiminput (verbatim): its caller opened a group the hook must close.
  String.raw`\@ifundefined{verbatim@input}{}{\@ifundefined{Pyx@verbatim@input}{\let\Pyx@verbatim@input\verbatim@input\def\verbatim@input#1#2{\IfFileExists{#2}{\Pyx@verbatim@input{#1}{#2}}{\endgroup\Pyx@missing{#2}}}}{}}`,
];

export function safetyPreamble({ envs, styles, usesPy, usesGraphics, usesRender, usesSheets = false, floatBarrier = false, todoWide = false, todoMargin = false, extra = '' }) {
  const guards = [];
  const seen = new Set();
  // A \py{} can expand to an \includegraphics — `figtex()` in the kernel
  // returns a whole figure float — so the package may be needed by text that
  // does not exist until substitution time. The guard is a no-op when the
  // preamble already loads it.
  if (usesGraphics || usesPy) {
    guards.push('\\@ifundefined{includegraphics}{\\usepackage{graphicx}}{}');
  }
  // A %%render cell types its result as handcalcs writes it: an `aligned`
  // environment, which is amsmath's. In a document that never loaded amsmath
  // the engine met an undefined environment and the errors cascaded down the
  // page — from a cell the user only asked to be typeset.
  if (usesRender) {
    guards.push('\\@ifundefined{aligned}{\\usepackage{amsmath}}{}');
  }
  for (const env of envs) {
    const provider = VERBATIM_PROVIDER[env];
    if (!provider || seen.has(provider)) continue;
    seen.add(provider);
    guards.push(`\\@ifundefined{${env}}{${provider}}{}`);
  }
  if (envs.has('lstlisting')) {
    for (const s of styles) {
      guards.push(
        `\\@ifundefined{lst@style@${s}}{\\lstdefinestyle{${s}}{${STYLE_FALLBACK}}}{}`);
    }
  }
  if (usesPy) {
    // A \py{}/\pyif{} that survived resolution prints NOTHING instead of
    // spilling its arguments. \py* is handled too (\@ifstar).
    guards.push('\\providecommand\\Pyx@eat@i[1]{}');
    guards.push('\\providecommand\\py{\\@ifstar\\Pyx@eat@i\\Pyx@eat@i}');
    guards.push('\\providecommand\\pyif[3]{}');
    // \pynotebook{…} / \pyfile{…} link a Jupyter notebook or a Python script
    // (its values are already in Python): the command itself prints nothing.
    guards.push('\\providecommand\\pynotebook[1]{}');
    guards.push('\\providecommand\\pyfile[1]{}');
  }
  if (usesSheets) {
    // \hoja[sheet]{book} links a workbook (it prints nothing); a \celda that
    // could not be read prints nothing either (Pyx reports why).
    guards.push('\\providecommand\\hoja[2][]{}');
    guards.push('\\providecommand\\celda[2][]{}');
    guards.push('\\providecommand\\sheet[2][]{}');
    guards.push('\\providecommand\\cell[2][]{}');
    guards.push('\\providecommand\\celdaif[4][]{}');
    guards.push('\\providecommand\\cellif[4][]{}');
  }
  if (floatBarrier) {
    // Figures and tables stay in the section they were written in. LaTeX
    // defers a float that does not fit — and one stuck in the queue holds
    // back every float after it — so a figure can come out AFTER the heading
    // of the next section (measured: with plain LaTeX the figure of one
    // section landed a page behind the next section's title). placeins'
    // \FloatBarrier before every sectioning command places what is pending
    // first. Skipped silently where the package is missing, and never loaded
    // twice; its own [section] option covers \section, the hook below adds
    // \subsection and \subsubsection (the recipe of placeins' manual).
    // Not in beamer (frames place nothing by themselves) nor in a class
    // without \section (letter): placeins' [section] option would redefine
    // a command that is not there.
    guards.push('\\@ifclassloaded{beamer}{}{\\@ifundefined{section}{}{'
      + '\\IfFileExists{placeins.sty}{\\@ifpackageloaded{placeins}{}{\\usepackage[section]{placeins}}'
      + '\\AtBeginDocument{\\@ifundefined{@fb@secFB}{}{'
      + '\\@ifundefined{subsection}{}{\\let\\Pyx@subsection\\subsection\\renewcommand\\subsection{\\@fb@secFB\\Pyx@subsection}}'
      + '\\@ifundefined{subsubsection}{}{\\let\\Pyx@subsubsection\\subsubsection\\renewcommand\\subsubsection{\\@fb@secFB\\Pyx@subsubsection}}'
      + '}}}{}}}');
  }
  // Pages with margin notes (todonotes) listed in the .aux by an earlier run:
  // defined always, so an .aux written with the notes shown never stops a
  // run with them hidden.
  guards.push('\\providecommand\\Pyx@notepage[1]{}');
  // todonotes' own names in Spanish («Por hacer» instead of «Todo list»).
  guards.push('\\@ifpackageloaded{todonotes}{\\AtBeginDocument{\\edef\\Pyx@es{\\detokenize{spanish}}\\edef\\Pyx@l{\\expandafter\\detokenize\\expandafter{\\languagename}}\\ifx\\Pyx@l\\Pyx@es'
    + '\\ifdefined\\@todonotes@SetTodoListName\\@todonotes@SetTodoListName{Por hacer}\\@todonotes@SetMissingFigureText{Figura}'
    + '\\@todonotes@SetMissingFigureUp{Falta}\\@todonotes@SetMissingFigureDown{figura}\\fi\\fi}}{}');
  if (todoMargin) {
    // Notes kept inside the page (Configuración → Visor PDF → «Notas \todo»:
    // en el margen): nothing grows; a note that would run past the edge of
    // the paper is made as narrow as the margin allows (in a two-sided
    // document, the narrower of the outer margins, where notes go).
    guards.push('\\@ifpackageloaded{todonotes}{\\@ifpackagewith{todonotes}{disable}{}{'
      + '\\AddToHook{begindocument/end}{'
      + '\\dimen@=\\dimexpr\\paperwidth-1in-\\hoffset-\\oddsidemargin-\\textwidth\\relax'
      + '\\if@twoside\\dimen@ii=\\dimexpr1in+\\hoffset+\\evensidemargin\\relax\\ifdim\\dimen@ii<\\dimen@\\dimen@=\\dimen@ii\\fi\\fi'
      + '\\dimen@ii=\\dimexpr\\dimen@-2\\marginparsep\\relax\\ifdim\\dimen@ii<1cm\\dimen@ii=1cm\\fi'
      + '\\ifdim\\marginparwidth>\\dimen@ii\\global\\marginparwidth=\\dimen@ii\\fi}}}{}');
  }
  if (todoWide) {
    // todonotes' \todo{…} in the margin. The PAPER does not change — not its
    // size, nor the margins, the text, the header or the footer (geometry
    // computes the layout at \begin{document} from \paperwidth: widening the
    // paper had moved and recentred everything). Only the pages that carry a
    // margin note (not inline notes, not \missingfigure) are made wider in the
    // PDF, on the right, by just what the note needs; a dotted line marks
    // where the real page ends. The page of a note is known in the same run
    // (an e-TeX mark next to the note, read when the page is shipped) and,
    // for notes inside floats or boxes where a mark cannot travel, from the
    // .aux of the previous run. Nothing happens when the document hides its
    // notes ([disable]) or when they are hidden from Pyx's viewer.
    guards.push('\\@ifpackageloaded{todonotes}{\\@ifpackagewith{todonotes}{disable}{}{'
      + '\\newdimen\\Pyx@pagew\\newdimen\\Pyx@extra\\newcount\\Pyx@noten\\newmarks\\Pyx@notes'
      // the page's position in the PDF, not its printed number: a cover or a
      // front matter numbered apart has «page 1» too, and was widened with it
      + '\\ifdefined\\ReadonlyShipoutCounter\\def\\Pyx@abspage{\\the\\ReadonlyShipoutCounter}\\else\\def\\Pyx@abspage{\\the\\c@page}\\fi'
      + '\\@mparswitchfalse\\normalmarginpar'
      + '\\gdef\\Pyx@notepages{,}\\gdef\\Pyx@notepage#1{\\xdef\\Pyx@notepages{\\Pyx@notepages#1,}}'
      + '\\let\\Pyx@dmn\\@todonotes@drawMarginNoteWithLine'
      + '\\def\\@todonotes@drawMarginNoteWithLine{\\global\\advance\\Pyx@noten\\@ne'
      + '\\ifvmode\\marks\\Pyx@notes{\\the\\Pyx@noten}\\else\\vadjust{\\marks\\Pyx@notes{\\the\\Pyx@noten}}\\fi'
      + '\\protected@write\\@auxout{}{\\string\\Pyx@notepage{\\Pyx@abspage}}\\Pyx@dmn}'
      // the last note mark of this page differs from the last of the
      // previous page (\\topmarks is not reliable inside LaTeX's output)
      + '\\gdef\\Pyx@lastbot{}'
      + '\\def\\Pyx@ifnotepage{\\edef\\Pyx@b{\\botmarks\\Pyx@notes}\\ifx\\Pyx@b\\Pyx@lastbot\\expandafter\\Pyx@inaux'
      + '\\else\\global\\let\\Pyx@lastbot\\Pyx@b\\expandafter\\@firstoftwo\\fi}'
      + '\\def\\Pyx@inaux{\\edef\\Pyx@c{,\\Pyx@abspage,}\\@expandtwoargs\\in@{\\Pyx@c}{\\Pyx@notepages}'
      + '\\ifin@\\expandafter\\@firstoftwo\\else\\expandafter\\@secondoftwo\\fi}'
      + '\\def\\Pyx@setpw#1{\\ifdefined\\pdfpagewidth\\global\\pdfpagewidth=#1\\fi\\ifdefined\\pagewidth\\global\\pagewidth=#1\\fi}'
      + '\\AddToHook{begindocument/end}{\\global\\Pyx@pagew=\\paperwidth'
      // the right margin: of odd pages, or the narrower of odd and even ones
      + '\\dimen@=\\dimexpr\\paperwidth-1in-\\hoffset-\\oddsidemargin-\\textwidth\\relax'
      + '\\if@twoside\\dimen@ii=\\dimexpr\\paperwidth-1in-\\hoffset-\\evensidemargin-\\textwidth\\relax'
      + '\\ifdim\\dimen@ii<\\dimen@\\dimen@=\\dimen@ii\\fi\\fi'
      // the document's notes already fit in its margin: nothing to widen
      + '\\ifdim\\dimexpr\\marginparsep+\\marginparwidth+0.3cm\\relax>\\dimen@'
      // otherwise notes 4–5 cm wide (todonotes draws them as wide as
      // \\marginparwidth) and the page grows by what they need
      + '\\dimen@ii=\\marginparwidth\\ifdim\\dimen@ii<4cm\\dimen@ii=4cm\\fi\\ifdim\\dimen@ii>5cm\\dimen@ii=5cm\\fi'
      + '\\global\\marginparwidth=\\dimen@ii'
      + '\\global\\Pyx@extra=\\dimexpr\\marginparsep+\\dimen@ii+0.8cm-\\dimen@\\relax'
      + '\\ifdim\\Pyx@extra<\\z@\\global\\Pyx@extra=\\z@\\fi\\else\\global\\Pyx@extra=\\z@\\fi}'
      + '\\AddToHook{shipout/background}{\\ifdim\\Pyx@extra>\\z@\\Pyx@ifnotepage'
      + '{\\Pyx@setpw{\\dimexpr\\Pyx@pagew+\\Pyx@extra\\relax}\\put(\\Pyx@pagew,0){\\color{gray}'
      + '\\multiput(0,0)(0,-6pt){400}{\\rule[-3pt]{0.4pt}{3pt}}}}'
      + '{\\Pyx@setpw{\\Pyx@pagew}}\\fi}'
      + '}}{}');
  }
  // LAST: the hooks wrap whatever the guards above may have just loaded
  // (graphicx, listings).
  guards.push(...MISSING_FILE_GUARDS);

  return [
    '% ---- Pyx: garantías de compilación (generado automáticamente) ----',
    '\\makeatletter',
    ...guards,
    '\\makeatother',
    '% ---- fin de las garantías de Pyx ----',
    ...(extra ? [extra] : []),
  ].join('\n');
}

/**
 * Insert `block` immediately before \begin{document}.
 *
 * Returns `{ text, atIndex, count, buildLine }` — `atIndex` is the 0-based
 * build-line index where the block starts and `count` how many lines it adds,
 * so the caller can keep the build↔source map exact (SyncTeX and the log
 * parser both read it). Returns null when the file has no \begin{document}
 * (an \input'ed fragment: it has no preamble of its own).
 */
export function injectPreamble(text, block) {
  const m = /\\begin\s*\{document\}/.exec(text);
  if (!m) return null;
  const head = text.slice(0, m.index);
  const lineStart = head.lastIndexOf('\n') + 1;
  let buildLine = 1;
  for (let i = 0; i < lineStart; i++) if (text.charCodeAt(i) === 10) buildLine++;
  return {
    text: text.slice(0, lineStart) + block + '\n' + text.slice(lineStart),
    atIndex: buildLine - 1,
    count: block.split('\n').length,
    buildLine,
  };
}

/**
 * Pyx tokens still present in the FINAL build text, outside verbatim: a \py{}
 * whose braces don't balance, or a \pyif{}{}{} the parser could not read (a
 * missing brace is the usual cause). Returns [{ line, token }] with 1-based
 * BUILD lines, for the caller to translate and report in the app.
 */
export function findPyxLeaks(text) {
  const out = [];
  if (text.indexOf('\\py') < 0) return out;
  const skip = protectedRanges(text);
  const inComment = commentTester(text);
  const re = /\\py(if|\*)?\s*\{/g;
  let m, line = 1, scanned = 0;
  while ((m = re.exec(text))) {
    while (scanned < m.index) { if (text.charCodeAt(scanned) === 10) line++; scanned++; }
    // Commented-out text (`% \py{x}`) never reaches the page: not a leak.
    if (inRanges(skip, m.index) || inComment(m.index)) continue;
    // \py*{…} was rewritten to \texttt{\detokenize{\py{…}}}: literal by
    // construction, not a leak.
    if (text.slice(m.index - 12, m.index) === '\\detokenize{') continue;
    // Does its group close? An unbalanced one is the dangerous kind: the
    // preamble's guard eats an argument that never ends and takes the whole
    // document down ("File ended while scanning use of…", no PDF).
    let depth = 1;
    let j = m.index + m[0].length;
    for (; j < text.length && depth > 0; j++) {
      if (text[j] === '{') depth++;
      else if (text[j] === '}') depth--;
    }
    out.push({
      line,
      token: m[1] === 'if' ? '\\pyif' : '\\py',
      at: m.index,
      len: m[0].length - 1,
      balanced: depth === 0,
    });
  }
  return out;
}

/**
 * Defuse those leaks: drop the `\py` / `\pyif` command itself and leave the
 * braces as an ordinary group.
 *
 * The preamble's guard defines `\py` as "eat one argument", which is right for
 * a token whose braces balance — and fatal for one whose braces don't: TeX
 * scans to the end of the document looking for the closing brace and stops
 * with "File ended while scanning use of…". Removing the command keeps the
 * document compiling and the user's own text on the page, where the report in
 * «Problemas» (same line) tells them to check the braces.
 *
 * `leaks` comes from findPyxLeaks over this exact text.
 */
export function defusePyxLeaks(text, leaks) {
  if (!leaks || !leaks.length) return text;
  let out = '';
  let from = 0;
  for (const lk of leaks) {
    if (lk.at == null) continue;
    out += text.slice(from, lk.at) + text.slice(lk.at + lk.len, lk.at + lk.len + 1); // keep the `{`
    from = lk.at + lk.len + 1;
  }
  return out + text.slice(from);
}
