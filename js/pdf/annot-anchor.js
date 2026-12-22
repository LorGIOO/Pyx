// Where a passage is on a page of the PDF, found in its text layer: what keeps
// a highlight, and the comment on it, with its words after a recompile.
import { mergeLineRects } from './annot-geom.js';

/** A client rectangle on a page (`pr`, its own) of `w`×`h` points: [x, y, w, h]. */
export function toPoints(r, pr, { w, h }) {
  const kx = w / pr.width, ky = h / pr.height;
  return [(r.left - pr.left) * kx, (r.top - pr.top) * ky, r.width * kx, r.height * ky];
}

// Line breaks and the hyphens they bring change from one compile to the next.
const SKIP = /[\s\-\u00ad\u2010]/;
const squash = (s) => String(s || '').split('').filter((c) => !SKIP.test(c)).join('');

const texts = new WeakMap(); // text layer -> { text, at }
/** The page's text without those, and the node and offset of each character. */
function textOf(layer) {
  let t = texts.get(layer);
  if (t) return t;
  t = { text: '', at: [] };
  const walk = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    for (let i = 0; i < node.data.length; i++) {
      if (SKIP.test(node.data[i])) continue;
      t.text += node.data[i];
      t.at.push([node, i]);
    }
  }
  texts.set(layer, t);
  return t;
}

/** Find the words of `mark` on the page drawn in `content` (`size` points):
 *  { rects, pre }, or null. Of several places, the one that follows the same
 *  words (`mark.pre`), then the nearest to where the mark was — or, coming
 *  from another page (`dir` 1: from the one before), the nearest to it. */
export function findText(content, mark, size, dir = 0) {
  const layer = content && content.querySelector('.pdf-textlayer');
  const want = squash(mark.txt);
  if (!layer || want.length < 2) return null;
  const { text, at } = textOf(layer);
  const box = content.getBoundingClientRect();
  if (!box.width || !box.height) return null;
  const [mx, my] = mark.rects[0];
  const y0 = dir > 0 ? 0 : dir < 0 ? size.h : my;
  let best = null;
  for (let i = text.indexOf(want); i >= 0; i = text.indexOf(want, i + 1)) {
    const [from, to] = [at[i], at[i + want.length - 1]];
    // The search's marks split and rejoin the text nodes: look at it afresh.
    if (!from[0].isConnected || !to[0].isConnected || from[1] >= from[0].length || to[1] >= to[0].length) {
      texts.delete(layer);
      return findText(content, mark, size, dir);
    }
    const range = document.createRange();
    range.setStart(...from);
    range.setEnd(to[0], to[1] + 1);
    const [x, y] = toPoints(range.getClientRects()[0] || box, box, size);
    const pre = text.slice(Math.max(0, i - 24), i);
    const far = Math.hypot(x - mx, y - y0) + (mark.pre != null && pre !== mark.pre ? 1e6 : 0);
    if (!best || far < best.far) best = { far, range, pre };
  }
  if (!best) return null;
  const rects = mergeLineRects([...best.range.getClientRects()].map((r) => toPoints(r, box, size)));
  return rects.length ? { rects, pre: best.pre } : null;
}
