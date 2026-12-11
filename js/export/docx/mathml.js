/* A tiny XML reader for the MathML KaTeX writes (no DOM needed, so the same
 * code runs in the app and in Node tests). */

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
  return ENT[e] ?? m;
});

/** Parse XML text into { tag, attrs, children } nodes; text nodes are strings. */
export function parseXml(src) {
  const root = { tag: '#root', attrs: {}, children: [] };
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<\/([\w:.-]+)\s*>|<([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  let m;
  while ((m = re.exec(src))) {
    const top = stack[stack.length - 1];
    if (m[1]) {
      // close: pop to the matching tag (tolerant of stray ones)
      for (let i = stack.length - 1; i > 0; i--) if (stack[i].tag === m[1]) { stack.length = i; break; }
    } else if (m[2]) {
      const attrs = {};
      for (const a of m[3].matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]] = decode(a[2] ?? a[3]);
      const node = { tag: m[2], attrs, children: [] };
      top.children.push(node);
      if (!m[4]) stack.push(node);
    } else if (m[5] !== undefined && !m[0].startsWith('<!--')) {
      top.children.push(decode(m[5]));
    }
  }
  return root;
}

export const elems = (n) => n.children.filter((c) => typeof c !== 'string');
export const textOf = (n) => (typeof n === 'string' ? n : n.children.map(textOf).join(''));

export function find(n, tag) {
  if (typeof n === 'string') return null;
  if (n.tag === tag) return n;
  for (const c of n.children) { const r = find(c, tag); if (r) return r; }
  return null;
}
