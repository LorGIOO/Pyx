/* Small helpers to read TeX text: balanced groups and command arguments. */

/** At s[i] === '{': index just past the matching '}' (or s.length). */
export function skipGroup(s, i) {
  let depth = 0;
  for (; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') { i++; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return i + 1; }
  }
  return s.length;
}

const isSpace = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r';

/** Read `n` mandatory brace groups starting at i (spaces between allowed).
 *  Returns { args, end } or null when one is missing. */
export function readGroups(s, i, n) {
  const args = [];
  for (let k = 0; k < n; k++) {
    while (i < s.length && isSpace(s[i])) i++;
    if (s[i] !== '{') return null;
    const e = skipGroup(s, i);
    args.push(s.slice(i + 1, e - 1));
    i = e;
  }
  return { args, end: i };
}

/** Every `\name{…}{…}…` occurrence (n groups) in s. */
export function* commandsIn(s, name, n) {
  const re = new RegExp(`\\\\${name}(?![A-Za-z@])`, 'g');
  let m;
  while ((m = re.exec(s))) {
    const r = readGroups(s, m.index + m[0].length, n);
    if (r) { yield r.args; re.lastIndex = r.end; }
  }
}

/** Split s at top-level occurrences of `sep` (a string), ignoring braces. */
export function splitTop(s, sep) {
  const out = [];
  let depth = 0, start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') {
      if (sep === '\\\\' && s[i + 1] === '\\' && depth === 0) { out.push(s.slice(start, i)); i++; start = i + 1; continue; }
      i++; continue;
    }
    if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (depth === 0 && sep !== '\\\\' && s.startsWith(sep, i)) { out.push(s.slice(start, i)); start = i + sep.length; i += sep.length - 1; }
  }
  out.push(s.slice(start));
  return out;
}

/** The text of a group without its outer braces, if it is one. */
export const unbrace = (s) => {
  const t = s.trim();
  return t.startsWith('{') && skipGroup(t, 0) === t.length ? t.slice(1, -1) : t;
};

/** The pages= option of \includepdf, braces and all: "{1,3-5}" → "1,3-5" (default 1). */
export function pdfPagesSpec(opts) {
  const m = /(?:^|,)\s*pages\s*=\s*(?:\{([^}]*)\}|([^,\]]*))/.exec(opts || '');
  return ((m && (m[1] ?? m[2])) || '1').replace(/\s+/g, '');
}

/** What a picture is filed under: the folder it is named from (import) and its name. */
export const imageKey = (file, base = '') => `${base}|${String(file).replace(/\\/g, '/').replace(/"/g, '').trim().replace(/^\.\//, '')}`.toLowerCase();
