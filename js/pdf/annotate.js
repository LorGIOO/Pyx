// PDF review layer: the markup a corrector needs, like a desktop PDF viewer's
// comment tools — highlight, underline and strike-through ON THE WORDS YOU
// SELECT, a smoothed pen and a marker, lines and arrows (straight, curved or
// elbowed), rectangles and ellipses, text boxes and comment notes written in
// place, an eraser (whole marks, or only the part it touches), a laser
// pointer that fades by itself, a select tool that moves, RESIZES and
// reshapes a mark by its handles, undo/redo, and the list of corrections.
//
// Coordinates are PDF POINTS of each page (its own size at scale 1, origin at
// the top-left), so every mark scales with zoom and survives the page being
// re-rasterized. Each page draws an <svg> overlay (rebuilt on every render);
// the data lives in `store`, persisted per PDF path in localStorage. The
// shapes themselves are described in annot-geom.js (pure, unit-tested), which
// the PDF export reads too.

import {
  getScale, annotTool, annotColor, annotWidth, annotLineKind, annotHeads, annotDash, annotRound, annotEraser, annotFont,
  setAnnotColor, setAnnotWidth, setAnnotLineKind, setAnnotHeads, setAnnotDash, setAnnotRound, setAnnotFont,
  setAnnotSel, commentsHidden, setCommentsHidden, commentFocus, setCommentFocus, bumpAnnots,
} from '../solid/stores/previewStore.js';
import {
  r2, markPaths, bbox, hitTest, moveMark, handlesOf, applyHandle, snapAngle, eraseAt, headsOf, mergeLineRects,
  tboxHeight, NOTE_FONT, onNoteIcon,
  isComment, noteBox, noteHeader,
} from './annot-geom.js';
import { collab } from '../solid/stores/collabStore.js';
import { t } from '../core/i18n.js';
import { STROKE_TOOLS, tipSize, showBrush, hideBrush, showGauge, strokePx } from './annot-pointer.js';
import { findText, toPoints } from './annot-anchor.js';
import { instruments, rulerSnapStart, rulerStroke, rulerReading, lineText, formatLength } from './rulers-core.js';

export { mergeLineRects, smoothPath, hitTest, bbox } from './annot-geom.js';

const SVGNS = 'http://www.w3.org/2000/svg';
/** Tools that act on a text selection instead of drawing. (A comment can also
 *  go on a bare spot of the page: see markupFromSelection.) */
export const TEXT_TOOLS = new Set(['texthl', 'underline', 'strike', 'note']);

let store = {};            // pageNumber -> [annotation]
let docKey = null;         // localStorage key for the current PDF
const sizes = new Map();   // pageNumber -> { w, h } in points
const layers = new Map();  // pageNumber -> live <svg> (the marks, and the events)
// pageNumber -> <svg> UNDER it where highlights MULTIPLY with the page, like
// ink on paper: the words under a highlight stay black and crisp. Everything
// else is drawn normally (a comment box must hide what it covers).
const inks = new Map();
const isInk = (a) => a.t === 'highlight' || (a.t === 'mark' && a.k === 'hl');
let selected = null;       // { n, a }: the mark picked with the select tool
let editing = null;        // the text box being typed in (not drawn meanwhile)
let savedAs = '{}';        // the store as last read or written: another window may change it
let writing = false;       // a comment or a text box is open on the page
let undoStack = [];
let redoStack = [];

const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

/** Point a PDF at the layer: load its saved annotations (or none). A
 *  recompile of the one on screen keeps what is in memory, with its undo and
 *  the comment being written. */
export function setAnnotDoc(path) {
  const key = path ? 'pyx-annot:' + path : null;
  let saved = null;
  try { saved = key && localStorage.getItem(key); } catch (_) { /* private mode */ }
  layers.clear();
  inks.clear();
  sizes.clear();
  if (key === docKey && (writing || (saved || '{}') === savedAs)) return;
  docKey = key;
  savedAs = saved || '{}';
  try { store = JSON.parse(saved || '{}') || {}; } catch (_) { store = {}; }
  // Comments are told apart by their id; those of earlier versions had none.
  const old = Object.values(store).flat().filter((a) => a.t === 'note' && !a.id);
  for (const a of old) a.id = newId();
  if (old.length) persist();
  setSelected(null);
  setCommentFocus('');
  undoStack = [];
  redoStack = [];
  bumpAnnots();
}

function persist() {
  bumpAnnots();
  if (!docKey) return;
  try {
    savedAs = JSON.stringify(store);
    if (savedAs !== '{}') localStorage.setItem(docKey, savedAs);
    else localStorage.removeItem(docKey);
  } catch (_) { /* quota / private mode */ }
}

/** Are there marks on this PDF? (The viewer asks before exporting.) */
export const hasAnnotations = () => Object.values(store).some((arr) => arr && arr.length);
/** A copy of every mark, by page, with each page's size as the viewer knows
 *  it: what the PDF export draws. */
export function annotationData() {
  return {
    marks: JSON.parse(JSON.stringify(store)),
    sizes: Object.fromEntries([...sizes].map(([n, s]) => [n, { ...s }])),
  };
}

/* ---------- history ---------- */
function snapshot() {
  undoStack.push(JSON.stringify(store));
  if (undoStack.length > 200) undoStack.shift();
  redoStack = [];
}
function restore(from, to) {
  if (!from.length) return;
  to.push(JSON.stringify(store));
  store = JSON.parse(from.pop());
  setSelected(null);
  persist();
  redrawAll();
}
export const undo = () => restore(undoStack, redoStack);
export const redo = () => restore(redoStack, undoStack);

/** Remove every mark of page `n`. True when there was something to remove. */
export function clearPage(n) {
  if (!store[n] || !store[n].length) return false;
  snapshot();
  delete store[n];
  if (selected && selected.n === n) setSelected(null);
  persist();
  redraw(n);
  return true;
}
/** Remove every mark of the document (one undo step brings them back). */
export function clearAll() {
  if (!hasAnnotations()) return false;
  snapshot();
  store = {};
  setSelected(null);
  persist();
  redrawAll();
  return true;
}
/** Pages that carry marks, in order. */
export const annotatedPages = () => Object.keys(store).filter((n) => store[n] && store[n].length).map(Number).sort((a, b) => a - b);

function removeMark(n, a) {
  const arr = store[n];
  if (!arr) return;
  const i = arr.indexOf(a);
  if (i >= 0) arr.splice(i, 1);
  if (!arr.length) delete store[n];
}

/* ---------- the selected mark and the bar that edits it ---------- */

/** Pick a mark (or none). The bar then shows THAT mark's colour, width and
 *  shape options, and changing them changes the mark (applyStyle). */
function setSelected(sel) {
  const prev = selected;
  selected = sel;
  setAnnotSel(sel ? sel.a.t : '');
  if (sel) {
    const a = sel.a;
    if (a.c) setAnnotColor(a.c);
    if (a.t === 'highlight') setAnnotWidth(r2(a.w / 5));
    else if (typeof a.w === 'number' && a.t !== 'mark') setAnnotWidth(a.w);
    if (a.t === 'line' || a.t === 'arrow') {
      setAnnotLineKind(a.kind || 'straight');
      if (a.t === 'arrow') setAnnotHeads(headsOf(a));
    }
    if ('dash' in a || ['line', 'arrow', 'rect', 'ellipse', 'pen'].includes(a.t)) setAnnotDash(!!a.dash);
    if (a.t === 'rect') setAnnotRound(!!a.round);
    if (a.t === 'tbox') setAnnotFont(a.s);
  }
  if (prev && (!sel || prev.n !== sel.n)) redraw(prev.n);
}

/** Change the selected mark: { c, w, kind, heads, dash, round, s }. Each key
 *  applies only where it means something. No selection: nothing happens (the
 *  bar's value is then just the next mark's). */
export function applyStyle(patch) {
  if (!selected) return false;
  const { n, a } = selected;
  // Worked out on a copy, so the undo snapshot is taken only when something
  // really changes — and holds the mark as it was.
  const next = JSON.parse(JSON.stringify(a));
  if (patch.c) next.c = patch.c;
  if (patch.w != null && typeof next.w === 'number' && next.t !== 'mark') next.w = next.t === 'highlight' ? patch.w * 5 : patch.w;
  if (patch.kind && (next.t === 'line' || next.t === 'arrow')) setLineKind(next, patch.kind);
  if (patch.heads && next.t === 'arrow') next.heads = patch.heads;
  if (patch.dash != null && ['line', 'arrow', 'rect', 'ellipse', 'pen'].includes(next.t)) {
    if (patch.dash) next.dash = true; else delete next.dash;
  }
  if (patch.round != null && next.t === 'rect') { if (patch.round) next.round = true; else delete next.round; }
  if (patch.s != null && next.t === 'tbox') next.s = patch.s;
  if (JSON.stringify(next) === JSON.stringify(a)) return false;
  snapshot();
  Object.keys(a).forEach((k) => delete a[k]);
  Object.assign(a, next);
  persist();
  redraw(n);
  return true;
}

/** Make a line straight, curved or elbowed, keeping its two ends. */
function setLineKind(a, kind) {
  delete a.mx; delete a.my; delete a.el;
  if (kind === 'curve') {
    // A gentle bend to start from: its middle a sixth of the length off the
    // chord. The middle handle shapes it from there.
    const dx = a.x1 - a.x0, dy = a.y1 - a.y0;
    a.kind = 'curve';
    a.mx = r2((a.x0 + a.x1) / 2 + dy * 0.18);
    a.my = r2((a.y0 + a.y1) / 2 - dx * 0.18);
  } else if (kind === 'elbow') {
    a.kind = 'elbow';
    a.el = Math.abs(a.x1 - a.x0) >= Math.abs(a.y1 - a.y0) ? 'h' : 'v';
  } else delete a.kind;
}

/* ---------- rendering ---------- */
function el(tag, attrs, parent) {
  const e = document.createElementNS(SVGNS, tag);
  for (const k in attrs) if (attrs[k] != null) e.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(e);
  return e;
}

/** Draw a mark: its highlight (`ink`), or everything else of it. */
function renderAnnot(a, ink) {
  const g = el('g', {});
  if (a.id && a.id === commentFocus()) g.classList.add('annot-focus');
  for (const p of markPaths(a)) {
    if (p.ink !== ink) continue;
    el('path', {
      d: p.d,
      fill: p.fill || 'none',
      'fill-opacity': p.fill && p.op !== 1 ? p.op : null,
      stroke: p.stroke || 'none',
      'stroke-width': p.stroke ? p.w : null,
      'stroke-opacity': p.stroke && p.op !== 1 ? p.op : null,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'stroke-dasharray': p.dash ? p.dash.join(' ') : null,
    }, g);
  }
  if (isComment(a) && !ink) {
    g.classList.add('annot-note');
    // The icon is a button: a click folds the comment down to it, another
    // brings the text back — also while just reading, with no tool in hand
    // (the layer itself lets the pointer through then; the icon does not).
    // Folded, the text shows while the pointer is on the icon.
    const icon = g.lastChild;
    icon.setAttribute('class', `annot-note-icon${a.closed ? ' closed' : ''}`);
    icon.addEventListener('click', (e) => {
      if (annotTool()) return; // with a tool active the layer's own handlers decide
      e.stopPropagation();
      focusComment(a.id);
      toggleNote(a);
    });
    if (a.str) {
      const [x, y, w, h] = noteBox(a);
      const fo = el('foreignObject', { x, y, width: w, height: h, class: a.closed ? 'closed' : null }, g);
      const box = document.createElement('div');
      box.className = 'annot-note-box';
      box.style.setProperty('--note', a.c);
      box.style.fontSize = NOTE_FONT + 'px';
      const line = (cls, text) => { const d = document.createElement('div'); d.className = cls; d.textContent = text; box.appendChild(d); };
      line('annot-note-head', noteHeader(a) || t('Comentario', 'Comment'));
      line('annot-note-text', a.str);
      for (const r of a.re || []) line('annot-note-reply', r.str);
      fo.appendChild(box);
    }
  } else if (a.t === 'tbox') {
    if (a !== editing) {
      const fo = el('foreignObject', { x: a.x, y: a.y, width: a.bw, height: tboxHeight(a) + a.s, overflow: 'visible' }, g);
      const box = document.createElement('div');
      box.className = 'annot-tbox';
      box.style.fontSize = a.s + 'px';
      box.style.color = a.c;
      box.textContent = a.str;
      fo.appendChild(box);
    }
  } else if (a.t === 'text') { // notes of earlier versions: plain text on the page
    const t = el('text', { x: a.x, y: a.y, fill: a.c, 'font-size': a.s, 'font-family': 'Segoe UI, system-ui, sans-serif' }, g);
    t.textContent = a.str;
  }
  return g;
}

/** Screen pixels per PDF point on this layer (1 when it is not laid out). */
function pxPerPt(svg, W) {
  const w = svg.getBoundingClientRect().width;
  return w > 0 && W > 0 ? w / W : 1;
}
const HANDLE_PX = 8;

/** The marks of a page that are on show (comments can be hidden). */
const visible = (n) => (store[n] || []).filter((a) => !commentsHidden() || !isComment(a));

function redraw(n, svg) {
  svg = svg || layers.get(n);
  if (!svg) return;
  const all = visible(n);
  const ink = inks.get(n);
  if (ink) ink.replaceChildren(...all.filter(isInk).map((a) => renderAnnot(a, true)));
  svg.replaceChildren(...all.filter((a) => !isInk(a) || isComment(a)).map((a) => renderAnnot(a, false)));
  // The cards' height was an estimate: with the real one, still on the page.
  for (const fo of svg.querySelectorAll('.annot-note foreignObject')) {
    const h = fo.firstChild.offsetHeight;
    if (h > +fo.getAttribute('height')) fo.setAttribute('height', h);
    fo.setAttribute('y', Math.max(4, Math.min(+fo.getAttribute('y'), sizeOf(n).h - h - 4)));
  }
  if (selected && selected.n === n && all.includes(selected.a)) {
    const a = selected.a;
    const k = pxPerPt(svg, sizeOf(n).w);
    const isLine = a.t === 'line' || a.t === 'arrow';
    if (!isLine) {
      const [x0, y0, x1, y1] = bbox(a);
      const m = 3 / k;
      el('rect', {
        x: x0 - m, y: y0 - m, width: x1 - x0 + 2 * m, height: y1 - y0 + 2 * m,
        class: 'annot-selection', 'vector-effect': 'non-scaling-stroke',
      }, svg);
    }
    // The handles keep their size on screen at every zoom.
    const s = HANDLE_PX / k;
    for (const h of handlesOf(a)) {
      el(h.id === 'mid' ? 'circle' : 'rect', h.id === 'mid'
        ? { cx: h.x, cy: h.y, r: s / 2, class: 'annot-handle annot-handle-mid', 'vector-effect': 'non-scaling-stroke' }
        : { x: h.x - s / 2, y: h.y - s / 2, width: s, height: s, class: `annot-handle annot-h-${h.id}`, 'vector-effect': 'non-scaling-stroke' },
      svg);
    }
  }
}
function redrawAll() { for (const n of layers.keys()) redraw(n); }
const sizeOf = (n) => sizes.get(n) || sizes.values().next().value || { w: 612, h: 792 };

/* ---------- comments: a note on the page, or a mark on text that carries one ---------- */
/** Every comment of the document, [{ n, a }], in reading order. */
export function comments() {
  const top = (a) => (a.rects ? a.rects[0][1] : a.y);
  return annotatedPages().flatMap((n) => store[n].filter((a) => isComment(a) && a.str)
    .sort((a, b) => top(a) - top(b)).map((a) => ({ n, a })));
}
/** Change a comment: `patch` onto it (undefined takes a key away). */
export function editComment(id, patch) {
  for (const { n, a } of comments()) {
    if (a.id !== id) continue;
    snapshot();
    for (const [k, v] of Object.entries(patch)) { if (v === undefined) delete a[k]; else a[k] = v; }
    persist();
    redraw(n);
  }
}
export function deleteComment(id) {
  const hit = comments().find((c) => c.a.id === id);
  if (!hit) return;
  snapshot();
  removeMark(hit.n, hit.a);
  if (selected && selected.a === hit.a) setSelected(null);
  persist();
  redraw(hit.n);
}
/** What a comment written now is signed with. */
export const signature = () => (collab.name ? { at: Date.now(), by: collab.name } : { at: Date.now() });
/** Point at a comment, on the page and in the panel. */
export function focusComment(id) {
  if (commentFocus() === id) return;
  setCommentFocus(id);
  redrawAll();
}
export function hideComments(hide) {
  setCommentsHidden(hide);
  if (hide && selected && isComment(selected.a)) setSelected(null);
  redrawAll();
}
/** Tell a comment how big its page is: its card stays inside. */
function sizeNote(a, w, h) { a.pw = w; a.ph = h; }
/** Fold a comment down to its icon, or show its text again. */
function toggleNote(a) {
  if (a.str) editComment(a.id, { closed: a.closed ? undefined : true });
}
/** Every comment of the document at once: fold them all while any is open,
 *  otherwise open them all. Returns 'closed' | 'open' | null (no comments). */
export function toggleAllNotes() {
  const notes = comments().map((c) => c.a);
  if (!notes.length) return null;
  const close = notes.some((a) => !a.closed);
  snapshot();
  for (const a of notes) { if (close) a.closed = true; else delete a.closed; }
  persist();
  redrawAll();
  return close ? 'closed' : 'open';
}

/* ---------- comments and text boxes, written in place ---------- */
let justWritten = false;
function editText(n, a, content, isNew) {
  const { w, h } = sizeOf(n);
  const svg = layers.get(n);
  const ta = document.createElement('textarea');
  const isBox = a.t === 'tbox';
  // Writing in a folded comment unfolds it: its text is what is being edited.
  if (a.closed) { delete a.closed; redraw(n); }
  ta.className = isBox ? 'annot-tbox-editor' : 'annot-note-editor';
  ta.value = a.str || '';
  ta.placeholder = isBox ? t('Texto… (Ctrl+Intro termina, Esc cancela)', 'Text… (Ctrl+Enter finishes, Esc cancels)') : t('Comentario… (Ctrl+Intro para terminar, Esc cancela)', 'Comment… (Ctrl+Enter to finish, Esc cancels)');
  if (isBox) {
    // The editor sits exactly where the text will be, at its real size.
    const k = svg ? pxPerPt(svg, w) : 1;
    ta.style.left = `${(a.x / w) * 100}%`;
    ta.style.top = `${(a.y / h) * 100}%`;
    ta.style.width = `${(a.bw / w) * 100}%`;
    ta.style.fontSize = `${a.s * k}px`;
    ta.style.color = a.c;
    ta.rows = Math.max(1, String(a.str || '').split('\n').length);
    editing = a;
    redraw(n);
  } else {
    const [x, y] = noteBox(a);
    ta.style.left = `min(${(x / w) * 100}%, calc(100% - 236px))`;
    ta.style.top = `${(y / h) * 100}%`;
    ta.style.setProperty('--note', a.c);
  }
  content.appendChild(ta);
  writing = true;
  const grow = () => {
    ta.style.height = 'auto';
    ta.style.height = ta.scrollHeight + 'px';
    // A comment that grows at the foot of the page goes up, not out of it.
    if (!isBox) ta.style.top = `${Math.max(2, Math.min(ta.offsetTop, content.clientHeight - ta.offsetHeight - 4))}px`;
  };
  ta.addEventListener('input', grow);
  let done = false;
  // keep = commit what was typed (an emptied one goes); otherwise cancel.
  // The snapshot taken before editing is dropped when nothing changed.
  const finish = (keep) => {
    if (done) return;
    done = true;
    const str = ta.value.replace(/\s+$/, '');
    ta.remove();
    editing = null;
    writing = false;
    const changed = keep && str !== (a.str || '');
    if (keep && str) {
      a.str = str;
      if (!isBox) Object.assign(a, a.at ? {} : signature(), a.id ? {} : { id: newId() });
      if (isNew && !isBox) a.closed = true; // out of the way: only its icon, and the text on hover
    } else if (a.t === 'mark' && !isNew) {
      if (keep) for (const key of ['str', 're', 'done', 'closed', 'at', 'by', 'id']) delete a[key]; // the highlight stays
    } else if (isNew || keep) removeMark(n, a);
    if (!changed && !(keep && !str && !isNew)) undoStack.pop();
    if (selected && selected.a === a && !(store[n] || []).includes(a)) setSelected(null);
    persist();
    redraw(n);
    if (!isBox && a.str) focusComment(a.id);
  };
  ta.addEventListener('keydown', (e) => {
    e.stopPropagation(); // the editor's and the app's shortcuts stay out of it
    if (e.key === 'Escape') finish(false);
    else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) finish(true);
  });
  ta.addEventListener('pointerdown', (e) => e.stopPropagation());
  ta.addEventListener('blur', () => {
    if (done) return;
    finish(true);
    // The click that ended it is not one more comment.
    justWritten = true;
    setTimeout(() => { justWritten = false; }, 400);
  });
  // preventScroll: the browser would otherwise scroll the viewer to bring
  // the editor fully into view — the page jumping under the click.
  requestAnimationFrame(() => { ta.focus({ preventScroll: true }); grow(); });
}

/* ---------- text markup from the selection ---------- */
/** With highlight / underline / strike-through active, turn the text the user
 *  just selected into that mark (one per page it spans); with the comment
 *  tool, highlight it and write the comment on it. `click`: the mouse event
 *  of a plain click, which leaves a comment on that spot instead. True if it
 *  made something. */
export function markupFromSelection(click) {
  const tool = annotTool();
  if (!TEXT_TOOLS.has(tool)) return false;
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return !!click && tool === 'note' && noteAt(click);
  const range = sel.getRangeAt(0);
  const pages = [...document.querySelectorAll('.pdf-page')].map((p) => ({ p, r: p.getBoundingClientRect() }));
  const byPage = new Map();
  for (const r of range.getClientRects()) {
    if (r.width < 1 || r.height < 1) continue;
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const hit = pages.find(({ r: pr }) => cx >= pr.left && cx <= pr.right && cy >= pr.top && cy <= pr.bottom);
    if (!hit) continue;
    const n = +hit.p.dataset.page;
    if (!byPage.has(n)) byPage.set(n, []);
    byPage.get(n).push(toPoints(r, hit.r, sizeOf(n)));
  }
  if (!byPage.size) return false;
  snapshot();
  const txt = sel.toString().replace(/\s+/g, ' ').trim().slice(0, 600);
  const k = tool === 'underline' ? 'ul' : tool === 'strike' ? 'st' : 'hl';
  let first = null;
  for (const [n, rects] of byPage) {
    const a = { t: 'mark', k, c: annotColor(), rects: mergeLineRects(rects), txt };
    // What comes just before it tells it from the same words elsewhere.
    const found = findText(contentOf(n), a, sizeOf(n));
    if (found) a.pre = found.pre;
    (store[n] || (store[n] = [])).push(a);
    first = first || { n, a };
    redraw(n);
  }
  persist();
  try { sel.removeAllRanges(); } catch (_) { /* nothing selected any more */ }
  if (tool === 'note') {
    const { n, a } = first;
    a.str = '';
    startComment(n, a);
  }
  return true;
}
/** The page's box on screen: raster, text and marks (null: not mounted). */
const contentOf = (n) => { const svg = layers.get(n); return svg && svg.parentNode; };

function startComment(n, a) {
  if (commentsHidden()) hideComments(false);
  sizeNote(a, sizeOf(n).w, sizeOf(n).h);
  redraw(n);
  editText(n, a, contentOf(n), true);
}
/** The comment tool clicked at a spot: edit the comment there, or a new one. */
function noteAt(e) {
  const page = e.target.closest && e.target.closest('.pdf-page');
  if (!page || justWritten || writing) return false;
  const n = +page.dataset.page;
  if (!contentOf(n)) return false;
  const { w, h } = sizeOf(n);
  const [x, y] = toPoints({ left: e.clientX, top: e.clientY, width: 0, height: 0 }, page.getBoundingClientRect(), { w, h }).map(r2);
  const hit = topHit(n, x, y, 2);
  snapshot();
  if (hit && isComment(hit)) { editText(n, hit, contentOf(n), false); return true; }
  // The whole icon on the page, also in a corner.
  const inside = (v, max) => r2(Math.max(9, Math.min(max - 9, v)));
  const a = { t: 'note', c: annotColor(), x: inside(x, w), y: inside(y, h), str: '' };
  (store[n] || (store[n] = [])).push(a);
  startComment(n, a);
  return true;
}

/* ---------- marks on text follow it after a recompile ---------- */
const lost = new WeakSet(); // marks whose words are not on their page any more
/** The text of page `n` is on screen: take each mark made on text to where
 *  its words are now, on this page or on the one next to it. */
export function reanchor(n) {
  const content = contentOf(n);
  if (!content) return;
  const onText = (m) => (store[m] || []).filter((a) => a.t === 'mark' && a.txt && a.txt.length < 600 && !a.free);
  const place = (a, from, to) => {
    const found = findText(contentOf(to), a, sizeOf(to), to - from);
    if (!found) return false;
    lost.delete(a);
    const same = from === to && found.rects.length === a.rects.length
      && found.rects.every((r, i) => r.every((v, j) => Math.abs(v - a.rects[i][j]) < 1.5));
    if (same) return true;
    a.rects = found.rects;
    if (from !== to) {
      removeMark(from, a);
      (store[to] || (store[to] = [])).push(a);
      redraw(from);
    }
    moved = true;
    return true;
  };
  let moved = false;
  for (const a of onText(n)) {
    if (!place(a, n, n) && !place(a, n, n + 1) && !place(a, n, n - 1)) lost.add(a);
  }
  for (const m of [n - 1, n + 1]) for (const a of onText(m)) if (lost.has(a)) place(a, m, n);
  if (moved) { persist(); redraw(n); redraw(n + 1); redraw(n - 1); }
}

/* ---------- the list of corrections ---------- */
const LABEL_ES = {
  hl: 'Resaltado', ul: 'Subrayado', st: 'Tachado', note: 'Comentario', text: 'Nota', tbox: 'Texto', pen: 'Trazo',
  highlight: 'Rotulador', line: 'Línea', arrow: 'Flecha', rect: 'Recuadro', ellipse: 'Elipse',
};
const LABEL_EN = {
  hl: 'Highlight', ul: 'Underline', st: 'Strike-out', note: 'Comment', text: 'Note', tbox: 'Text', pen: 'Stroke',
  highlight: 'Marker', line: 'Line', arrow: 'Arrow', rect: 'Rectangle', ellipse: 'Ellipse',
};
/** Every mark of the document as one line of text, page by page. */
export function correctionsText() {
  const lines = [];
  for (const n of annotatedPages()) {
    for (const a of store[n]) {
      const what = t(LABEL_ES, LABEL_EN)[a.t === 'mark' ? a.k : a.t] || a.t;
      const said = [a.str, ...(a.re || []).map((r) => r.str)].filter(Boolean).join(' / ').replace(/\s*\n\s*/g, ' / ');
      const body = [a.t === 'mark' && `«${a.txt || ''}»`, said].filter(Boolean).map((x) => `: ${x}`).join('');
      lines.push(`${t('Pág.', 'p.')} ${n} · ${what}${body}`);
    }
  }
  return lines.join('\n');
}

/* ---------- keyboard: Supr, Esc, arrows, Ctrl+Z / Ctrl+Y while reviewing ---------- */
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', (e) => {
    if (!annotTool()) return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    const mod = e.ctrlKey || e.metaKey;
    const nudge = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (mod && !e.shiftKey && e.key.toLowerCase() === 'z') { undo(); }
    else if (mod && (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))) { redo(); }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && selected) {
      snapshot();
      const n = selected.n;
      removeMark(n, selected.a);
      setSelected(null);
      persist();
      redraw(n);
    } else if (nudge && selected && !mod) {
      // The arrows move the selected mark a point at a time (Shift: ten).
      const step = e.shiftKey ? 10 : 1;
      snapshot();
      moveMark(selected.a, nudge[0] * step, nudge[1] * step);
      persist();
      redraw(selected.n);
    } else if (e.key === 'Escape' && selected) {
      const n = selected.n;
      setSelected(null);
      redraw(n);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }, true);
}

/* ---------- drawing ---------- */
function newAnnot(tool, x, y) {
  const c = annotColor(), w = annotWidth();
  if (tool === 'highlight') return { t: 'highlight', c, w: w * 5, pts: [x, y] };
  if (tool === 'pen') return annotDash() ? { t: 'pen', c, w, pts: [x, y], dash: true } : { t: 'pen', c, w, pts: [x, y] };
  const a = { t: tool, c, w, x0: x, y0: y, x1: x, y1: y };
  if (annotDash()) a.dash = true;
  if (tool === 'rect' && annotRound()) a.round = true;
  if (tool === 'arrow' && annotHeads() !== 'end') a.heads = annotHeads();
  return a;
}
function isEmpty(a) {
  if (a.pts) return false; // a click with the pen or the marker is a dot
  return Math.abs(a.x1 - a.x0) < 2 && Math.abs(a.y1 - a.y0) < 2;
}
function topHit(n, x, y, tol) {
  const arr = visible(n);
  for (let i = arr.length - 1; i >= 0; i--) if (hitTest(arr[i], x, y, tol)) return arr[i];
  return null;
}

/** Build (and wire) a page's annotation overlay; `w`×`h` is the page's size
 *  in points. Called every time the page is (re)rendered. */
export function buildAnnotLayer(n, content, w, h) {
  if (w && h) sizes.set(n, { w, h });
  const { w: W, h: H } = sizeOf(n);
  for (const a of store[n] || []) if (isComment(a)) sizeNote(a, W, H);
  const ink = el('svg', { class: 'pdf-annotlayer pdf-annotink', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none' });
  const svg = el('svg', { class: 'pdf-annotlayer', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none' });
  // The laser's strokes live apart: they are never stored, and redrawing the
  // marks must not wipe one that is still fading.
  const laser = el('svg', { class: 'pdf-annotlayer pdf-annotlaser', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none' });
  layers.set(n, svg);
  inks.set(n, ink);
  redraw(n, svg);

  const toPage = (cx, cy) => {
    const r = svg.getBoundingClientRect();
    return [
      Math.max(0, Math.min(W, ((cx - r.left) / r.width) * W)),
      Math.max(0, Math.min(H, ((cy - r.top) / r.height) * H)),
    ];
  };
  const toPt = (e) => toPage(e.clientX, e.clientY);
  const scaleNow = () => pxPerPt(svg, W);
  let cur = null;      // the mark being drawn
  let edge = null;     // the edge of a ruler it follows (rulers-core.js)
  let bend = 0;        // Shift on a freehand stroke: how many of its numbers stay as drawn
  let drag = null;     // moving the selected mark, or one of its handles
  let erasing = null;  // { erased, x, y } during an eraser stroke
  let beam = null;     // { path, pts } while the laser is down
  let lastTap = null;  // { t, a }: a second press on the same note edits it
  const capture = (e) => { try { svg.setPointerCapture(e.pointerId); } catch (_) { /* gone */ } };

  const erase = (x, y) => {
    const r = tipSize('eraser') / 2;
    // Every step of the way from the last sample: a fast sweep must not jump
    // over a thin stroke.
    const from = erasing.x == null ? [x, y] : [erasing.x, erasing.y];
    const steps = Math.max(1, Math.ceil(Math.hypot(x - from[0], y - from[1]) / Math.max(0.5, r / 2)));
    for (let i = 1; i <= steps; i++) {
      const px = from[0] + (x - from[0]) * (i / steps), py = from[1] + (y - from[1]) * (i / steps);
      const next = eraseAt(visible(n), px, py, r, annotEraser() !== 'part');
      if (!next) continue;
      if (commentsHidden()) next.push(...(store[n] || []).filter(isComment)); // out of sight, out of reach
      if (next.length) store[n] = next; else delete store[n];
      erasing.erased = true;
    }
    erasing.x = x; erasing.y = y;
    if (selected && selected.n === n && !(store[n] || []).includes(selected.a)) setSelected(null);
    redraw(n, svg);
  };

  /** Take the mark being drawn to the pointer. */
  const trace = (e) => {
    const isLine = cur.t === 'line' || cur.t === 'arrow';
    let text = '';
    if (edge) {
      const stroke = rulerStroke(edge, e.clientX, e.clientY, e.shiftKey);
      const pts = stroke.pts.map((q) => toPage(...q).map(r2));
      const [a, b] = [pts[0], pts[pts.length - 1]];
      if (cur.pts) cur.pts = pts.flat();
      else { [cur.x0, cur.y0] = a; [cur.x1, cur.y1] = b; }
      // A straight line across the rim is a chord, not the arc.
      text = edge.c && isLine ? lineText((b[0] - a[0]) * getScale(), (b[1] - a[1]) * getScale()) : stroke.text;
    } else if (cur.pts) {
      const [x, y] = toPt(e);
      if (e.shiftKey) {
        // Shift: straight from where it was pressed, at any angle, and dead
        // level, upright or diagonal when it is nearly so.
        if (!bend) bend = cur.pts.length;
        const [px, py] = cur.pts.slice(bend - 2, bend);
        const [ex, ey] = snapAngle(px, py, x, y, 4);
        cur.pts.length = bend;
        if (Math.hypot(ex - px, ey - py) >= 0.5) cur.pts.push(r2(ex), r2(ey));
        text = lineText((ex - px) * getScale(), (ey - py) * getScale());
      } else {
        bend = 0;
        // Points closer than half a point add nothing but weight.
        const [px, py] = cur.pts.slice(-2);
        if (Math.hypot(x - px, y - py) >= 0.5) cur.pts.push(r2(x), r2(y));
        if (instruments().length) text = formatLength(strokePx(cur.pts));
      }
    } else {
      // Shift: a horizontal / vertical / 45° line, or a square / circle.
      let [ex, ey] = toPt(e);
      const dx = ex - cur.x0, dy = ey - cur.y0;
      if (e.shiftKey && isLine) [ex, ey] = snapAngle(cur.x0, cur.y0, ex, ey);
      else if (e.shiftKey) {
        const s = Math.max(Math.abs(dx), Math.abs(dy));
        ex = cur.x0 + Math.sign(dx || 1) * s; ey = cur.y0 + Math.sign(dy || 1) * s;
      }
      cur.x1 = r2(ex);
      cur.y1 = r2(ey);
      // The chosen variant follows the pointer while the line is drawn.
      if (isLine && annotLineKind() !== 'straight') setLineKind(cur, annotLineKind());
      if (isLine && (e.shiftKey || instruments().length)) text = lineText((ex - cur.x0) * getScale(), (ey - cur.y0) * getScale());
    }
    showGauge(e, text);
    redraw(n, svg);
  };

  svg.addEventListener('pointerdown', (e) => {
    const tool = annotTool();
    // A second finger is a pinch, not a stroke: the dot the first one left goes.
    if (cur && !e.isPrimary) {
      removeMark(n, cur);
      undoStack.pop();
      cur = null;
      redraw(n, svg);
    }
    if (!e.isPrimary) return;
    if (!tool || TEXT_TOOLS.has(tool) || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const [x, y] = toPt(e);
    const k = scaleNow();
    if (tool === 'laser') {
      const path = el('path', { class: 'annot-laser', 'stroke-width': 3.2 / k, d: `M${r2(x)} ${r2(y)} h0.01` }, laser);
      beam = { path, pts: [x, y] };
      capture(e);
      return;
    }
    if (tool === 'eraser') {
      snapshot();
      erasing = { erased: false, x: null, y: null };
      erase(x, y);
      capture(e);
      return;
    }
    if (tool === 'select') {
      // A handle of the selected mark first: it sits on top of everything.
      if (selected && selected.n === n) {
        const reach = (HANDLE_PX / 2 + 3) / k;
        const h = handlesOf(selected.a).find((hd) => Math.hypot(hd.x - x, hd.y - y) <= reach);
        if (h) {
          snapshot();
          drag = { handle: h.id, orig: JSON.parse(JSON.stringify(selected.a)), moved: false };
          capture(e);
          return;
        }
      }
      const a = topHit(n, x, y, 4 / k);
      setSelected(a ? { n, a } : null);
      redraw(n, svg);
      const again = a && lastTap && lastTap.a === a && e.timeStamp - lastTap.t < 450;
      lastTap = a ? { t: e.timeStamp, a } : null;
      if (a) {
        if (isComment(a)) focusComment(a.id);
        if (again && ['note', 'tbox', 'mark'].includes(a.t)) { snapshot(); editText(n, a, content, false); return; }
        snapshot();
        drag = { x, y, moved: false, icon: onNoteIcon(a, x, y) ? a : null };
        capture(e);
      }
      return;
    }
    if (tool === 'tbox') {
      const a = topHit(n, x, y, 3 / k);
      if (a && a.t === tool) { snapshot(); editText(n, a, content, false); return; }
      snapshot();
      // As wide as fits from the click to the right edge, up to 220 pt.
      const mark = { t: 'tbox', c: annotColor(), x, y, bw: r2(Math.max(40, Math.min(220, W - x - 6))), s: annotFont(), str: '' };
      (store[n] || (store[n] = [])).push(mark);
      redraw(n, svg);
      editText(n, mark, content, true);
      return;
    }
    snapshot();
    cur = newAnnot(tool, r2(x), r2(y));
    edge = STROKE_TOOLS.has(tool) ? rulerSnapStart(e.clientX, e.clientY) : null;
    bend = 0;
    (store[n] || (store[n] = [])).push(cur);
    capture(e);
    trace(e);
  });

  svg.addEventListener('pointermove', (e) => {
    showBrush(e, scaleNow());
    if (!cur && !drag && !erasing && !beam) {
      // Next to a scale: the line a cross mark would land on.
      if (instruments().length && STROKE_TOOLS.has(annotTool())) showGauge(e, rulerReading(e.clientX, e.clientY));
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const [x, y] = toPt(e);
    if (beam) {
      beam.pts.push(r2(x), r2(y));
      let d = `M${beam.pts[0]} ${beam.pts[1]}`;
      for (let i = 2; i + 1 < beam.pts.length; i += 2) d += ` L${beam.pts[i]} ${beam.pts[i + 1]}`;
      beam.path.setAttribute('d', d);
      return;
    }
    if (erasing) { erase(x, y); return; }
    if (drag) {
      if (!selected) { drag = null; return; }
      if (drag.handle) applyHandle(selected.a, drag.handle, x, y, drag.orig, e.shiftKey);
      else { moveMark(selected.a, x - drag.x, y - drag.y); drag.x = x; drag.y = y; }
      drag.moved = true;
      redraw(n, svg);
      return;
    }
    trace(e);
  });

  const end = (e) => {
    showGauge(e, '', 1200);
    if (beam) {
      // It stays long enough to be pointed at, then fades by itself.
      const path = beam.path;
      beam = null;
      setTimeout(() => path.classList.add('out'), 1700);
      setTimeout(() => path.remove(), 2600);
    } else if (erasing) {
      if (!erasing.erased) undoStack.pop();
      erasing = null;
      persist();
    } else if (drag) {
      const icon = !drag.moved && drag.icon;
      if (!drag.moved) undoStack.pop();
      drag = null;
      persist();
      // A plain click on a comment's icon folds / unfolds it.
      if (icon) toggleNote(icon);
    } else if (cur) {
      if (isEmpty(cur)) { removeMark(n, cur); undoStack.pop(); }
      cur = null;
      persist();
      redraw(n, svg);
    } else return;
    try { svg.releasePointerCapture(e.pointerId); } catch (_) { /* gone */ }
  };
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointercancel', end);
  svg.addEventListener('pointerleave', (e) => { hideBrush(); if (!cur) showGauge(e, ''); });

  content.append(ink, svg, laser);
  return svg;
}
