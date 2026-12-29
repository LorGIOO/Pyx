/* What LaTeX itself wrote about the document: label numbers and pages,
 * citation labels, the language, and the contents lists. The exporter takes
 * every number from here, so Word shows exactly the numbers of the PDF. */
import { commandsIn, readGroups, unbrace } from './tex-util.js';

/** Parse a .aux (with its \@input children already concatenated). */
export function parseAux(text) {
  const labels = new Map();
  for (const [key, val] of commandsIn(text, 'newlabel', 2)) {
    // {{num}{page}{title}{anchor}{}} (hyperref) or {{num}{page}}
    const r = readGroups(val, 0, 5) || readGroups(val, 0, 2);
    if (!r) continue;
    const [num, page, title = '', anchor = ''] = r.args;
    labels.set(key, { num: cleanNum(num), page: cleanNum(page), title, anchor, type: anchor.split('.')[0] || '' });
  }
  const cites = new Map();
  for (const [key, val] of commandsIn(text, 'bibcite', 2)) {
    // numeric: {1} ; natbib: {{1}{2020}{{Smith}}{{Smith et al.}}}
    const r = readGroups(val, 0, 4);
    if (r) cites.set(key, { num: r.args[0], year: r.args[1], short: unbrace(r.args[2]), long: unbrace(r.args[3]) });
    else cites.set(key, { num: val.trim() });
  }
  let language = '';
  for (const [lang] of commandsIn(text, 'babel@aux', 2)) language = lang;
  for (const [lang] of commandsIn(text, 'selectlanguage', 1)) language ||= lang.replace(/^\*/, '');
  return { labels, cites, language, biblatex: /\\abx@aux/.test(text) };
}

// "{1.2}" / "\relax" / "1.2" — numbers as printed.
const cleanNum = (s) => unbrace(String(s)).replace(/\\relax\s*/g, '').trim();

/** Parse a .toc/.lof/.lot into entries { level, num, title, page, anchor }. */
export function parseContents(text) {
  const out = [];
  for (const args of commandsIn(text, 'contentsline', 3)) {
    const [level, body, page] = args;
    let num = '', title = body;
    const m = /\\(?:chapter|part|section)?numberline\s*/.exec(body);
    if (m) {
      const r = readGroups(body, m.index + m[0].length, 1);
      if (r) { num = r.args[0].replace(/\\(?:mbox|hbox|relax|protect)\s*|[{}]/g, '').trim(); title = body.slice(0, m.index) + body.slice(r.end); }
    }
    out.push({ level, num, title: title.trim(), page: page.replace(/\\[A-Za-z@]+\s*|[{}]/g, '').trim() }); // (babel's \es@scroman {iii})
  }
  return out;
}

/** Entries of a thebibliography .bbl: [{ key, label, body }] (LaTeX bodies). */
export function parseBbl(text) {
  const out = [];
  const re = /\\bibitem\s*(\[[^\]]*\])?\s*\{([^}]*)\}/g;
  const hits = [...text.matchAll(re)];
  hits.forEach((m, i) => {
    const end = i + 1 < hits.length ? hits[i + 1].index : text.search(/\\end\{thebibliography\}/);
    out.push({
      key: m[2].trim(),
      label: m[1] ? m[1].slice(1, -1) : '',
      body: text.slice(m.index + m[0].length, end < 0 ? undefined : end).trim(),
    });
  });
  return out;
}
