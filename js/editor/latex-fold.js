// Code folding for LaTeX (TeXstudio's "Plegado"): \begin{env}…\end{env}
// blocks and \section/\subsection/… regions fold from the gutter. The fold
// gutter can be hidden from Configuración (CSS), the service stays cheap.

import { foldService } from '@codemirror/language';

const SECTION_RANK = {
  part: 0, chapter: 1, section: 2, subsection: 3, subsubsection: 4, paragraph: 5,
};
const HEADING = /^\s*\\(part|chapter|section|subsection|subsubsection|paragraph)\*?\s*[{[]/;
const SCAN_CAP = 4000; // lines — bounded so huge docs stay responsive

export const latexFold = foldService.of((state, lineStart) => {
  const doc = state.doc;
  const line = doc.lineAt(lineStart);

  // \begin{env} … matching \end{env} (same name, nesting-aware).
  const env = /\\begin\{([^}*]+)\*?\}/.exec(line.text);
  if (env) {
    const name = env[1];
    const count = (text, cmd) => {
      if (text.indexOf(cmd) < 0) return 0;
      return text.split(`${cmd}{${name}}`).length + text.split(`${cmd}{${name}*}`).length - 2;
    };
    let depth = 0;
    let ln = line.number;
    let pos = line.from;
    for (const text of doc.iterLines(ln, Math.min(doc.lines, ln + SCAN_CAP) + 1)) {
      const opens = count(text, '\\begin');
      const closes = count(text, '\\end');
      depth += opens - closes;
      if (depth <= 0 && ln > line.number) return { from: line.to, to: pos - 1 };
      if (depth <= 0 && closes > 0 && opens > 0) return null; // one-liner
      ln++;
      pos += text.length + 1;
    }
    return null;
  }

  // \section{…} folds until the next heading of equal or higher rank.
  const sec = HEADING.exec(line.text);
  if (sec) {
    const rank = SECTION_RANK[sec[1]];
    let end = line.to;
    if (line.number < doc.lines) {
      for (const text of doc.iterLines(line.number + 1, Math.min(doc.lines, line.number + SCAN_CAP) + 1)) {
        if (text.indexOf('\\') >= 0) {
          const next = HEADING.exec(text);
          if ((next && SECTION_RANK[next[1]] <= rank) || text.includes('\\end{document}')) break;
        }
        end += text.length + 1;
      }
    }
    if (end > line.to) return { from: line.to, to: end };
  }
  return null;
});
