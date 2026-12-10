// What an AI connected to Pyx changed in a document, and where it is working:
// its caret (a coloured bar with its name, like the other people of a shared
// session) and, for each change, the new text highlighted and the text it
// removed shown struck out. The person keeps typing meanwhile: everything
// here lives in the document's own state, so it follows their edits.
//
// The AI's edits do not go into the person's undo history (Ctrl+Z undoes
// only what they typed). Instead each change can be accepted (the mark goes)
// or reverted (its old text comes back), one by one or all at once.

import { StateField, StateEffect, Annotation } from '@codemirror/state';
import { EditorView, Decoration, WidgetType, ViewPlugin } from '@codemirror/view';
import { createSignal } from 'solid-js';

/** Marks a transaction that brings an AI's edit in. */
export const aiAnnotation = Annotation.define();
/** {changes (already in the transaction), info:{name,color}} → new marks. */
export const aiEdit = StateEffect.define();
/** Move the AI's caret without changing text: {pos, info}. */
export const aiCaret = StateEffect.define();
/** Drop marks: {ids?: number[]} (all when absent), {caret: true} drops it too. */
export const aiClear = StateEffect.define();
/** Repaint (the global «show the marks» switch changed). */
export const aiRefresh = StateEffect.define();

/** Effects that belong to the DOCUMENT (sibling panes showing it get them too). */
export const isAiDocEffect = (e) => e.is(aiEdit) || e.is(aiCaret) || e.is(aiClear);

// Show the highlights (the caret is always shown: it is how you find the AI).
const [marksShown, setMarksShownSignal] = createSignal(true);
export { marksShown };

// Every change, from every document, that is still marked (for the status
// bar and the commands): bumps when marks come or go.
const [aiTick, setAiTick] = createSignal(0);
export { aiTick };
let lastBump = 0;
function bump() {
  const now = Date.now();
  if (now - lastBump < 50) { queueMicrotask(() => setAiTick((n) => n + 1)); return; }
  lastBump = now;
  setAiTick((n) => n + 1);
}

let nextId = 1;
const COLORS = [
  [/claude/i, '#d97757'],
  [/chatgpt|codex|openai|gpt/i, '#10a37f'],
  [/gemini/i, '#4285f4'],
  [/cursor/i, '#7c5cff'],
  [/copilot|vs ?code/i, '#6e40c9'],
  [/windsurf/i, '#0ea5a4'],
  [/ollama|lm ?studio|jan|llama|local|gpt4all|kobold|msty|vllm|anything/i, '#c2410c'],
];
/** The colour an AI is drawn in (by its name). */
export function aiColor(name) {
  for (const [re, c] of COLORS) if (re.test(name || '')) return c;
  return '#8b5cf6';
}

/* ---------------- turning an edit into marks ---------------- */

// The marks after an AI edit. `marks` are in the OLD document's positions;
// `cs` is the edit; `old` the old text. A change touching an earlier mark
// merges with it, and the merged mark remembers the text from BEFORE both,
// so «revert» always gives back what the person had.
export function marksAfterEdit(marks, cs, old, info, at) {
  const out = [];
  const used = new Set();
  const regions = [];
  cs.iterChanges((fA, tA) => {
    let from = fA, to = tA;
    const touch = [];
    for (const m of marks) {
      if (used.has(m) || m.to < from || m.from > to) continue;
      touch.push(m);
    }
    for (const m of touch) { used.add(m); from = Math.min(from, m.from); to = Math.max(to, m.to); }
    touch.sort((a, b) => a.from - b.from);
    let orig = '', pos = from;
    for (const m of touch) { orig += old.sliceString(pos, m.from) + m.del; pos = m.to; }
    orig += old.sliceString(pos, to);
    regions.push({ from, to, orig });
  });
  // two changes of one edit inside one region: join them
  regions.sort((a, b) => a.from - b.from);
  const joined = [];
  for (const r of regions) {
    const last = joined[joined.length - 1];
    if (last && r.from <= last.to) {
      if (r.to > last.to) { last.orig += r.orig.slice(Math.max(0, last.to - r.from)); last.to = r.to; }
    } else joined.push({ ...r });
  }
  for (const m of marks) {
    if (used.has(m)) continue;
    const from = cs.mapPos(m.from, 1), to = Math.max(from, cs.mapPos(m.to, -1));
    out.push({ ...m, from, to });
  }
  const doc = cs.apply(old);
  for (const r of joined) {
    const from = cs.mapPos(r.from, -1), to = Math.max(from, cs.mapPos(r.to, 1));
    if (doc.sliceString(from, to) === r.orig) continue; // the AI put back what was there
    out.push({ id: nextId++, from, to, del: r.orig, name: info.name, color: info.color, at });
  }
  return out.sort((a, b) => a.from - b.from || a.to - b.to);
}

/* ---------------- the state ---------------- */

const EMPTY = { marks: [], caret: null };

export const aiField = StateField.define({
  create: () => EMPTY,
  update(v, tr) {
    let { marks, caret } = v;
    let changed = false;
    const edit = tr.effects.find((e) => e.is(aiEdit));
    if (tr.docChanged) {
      if (edit) {
        marks = marksAfterEdit(marks, tr.changes, tr.startState.doc, edit.value.info, Date.now());
      } else if (marks.length) {
        marks = marks.map((m) => {
          const from = tr.changes.mapPos(m.from, 1);
          return { ...m, from, to: Math.max(from, tr.changes.mapPos(m.to, -1)) };
        });
      }
      if (caret) caret = { ...caret, pos: tr.changes.mapPos(caret.pos, 1) };
      changed = true;
    }
    if (edit) {
      // the caret goes to the end of the AI's last change
      let end = null;
      tr.changes.iterChanges((fA, tA, fB, tB) => { end = tB; });
      if (end != null) caret = { pos: end, name: edit.value.info.name, color: edit.value.info.color, at: Date.now() };
      changed = true;
    }
    for (const e of tr.effects) {
      if (e.is(aiCaret)) {
        caret = { pos: Math.min(e.value.pos, tr.state.doc.length), name: e.value.info.name, color: e.value.info.color, at: Date.now() };
        changed = true;
      } else if (e.is(aiClear)) {
        const { ids, caret: dropCaret } = e.value || {};
        marks = ids ? marks.filter((m) => !ids.includes(m.id)) : [];
        // all the marks: the caret goes too, unless told otherwise
        if (dropCaret === true || (!ids && dropCaret !== false)) caret = null;
        changed = true;
      }
    }
    if (!changed) return v;
    if (marks !== v.marks) bump();
    return { marks, caret };
  },
});

/* ---------------- drawing ---------------- */

class CaretWidget extends WidgetType {
  constructor(name, color, at) { super(); this.name = name; this.color = color; this.at = at; }
  eq(o) { return o.name === this.name && o.color === this.color && o.at === this.at; }
  toDOM() {
    const el = document.createElement('span');
    el.className = 'pyx-aicaret';
    el.style.setProperty('--c', this.color);
    const flag = document.createElement('span');
    flag.className = 'pyx-aicaret-flag';
    flag.textContent = `✦ ${this.name}`;
    el.appendChild(flag);
    return el;
  }
  ignoreEvent() { return true; }
}

class DeletedWidget extends WidgetType {
  constructor(text, color, id) { super(); this.text = text; this.color = color; this.id = id; }
  eq(o) { return o.text === this.text && o.color === this.color && o.id === this.id; }
  toDOM() {
    const el = document.createElement('span');
    el.className = 'pyx-aidel';
    el.style.setProperty('--c', this.color);
    const t = this.text.length > 160 ? `${this.text.slice(0, 150)}…` : this.text;
    el.textContent = t.replace(/\n/g, '⏎');
    el.title = this.text.length > 400 ? `${this.text.slice(0, 400)}…` : this.text;
    return el;
  }
  ignoreEvent() { return true; }
}

function build(state) {
  const { marks, caret } = state.field(aiField);
  const len = state.doc.length;
  const deco = [];
  if (marksShown()) {
    const lines = new Map();
    for (const m of marks) {
      if (m.from > len) continue;
      const to = Math.min(m.to, len);
      if (to > m.from) deco.push(Decoration.mark({ class: 'pyx-aiins', attributes: { style: `--c:${m.color}`, title: `${m.name}` } }).range(m.from, to));
      if (m.del) deco.push(Decoration.widget({ widget: new DeletedWidget(m.del, m.color, m.id), side: -1 }).range(m.from));
      const a = state.doc.lineAt(m.from).number, b = state.doc.lineAt(to).number;
      for (let n = a; n <= b && n < a + 400; n++) lines.set(n, m.color);
    }
    for (const [n, color] of lines) {
      deco.push(Decoration.line({ class: 'pyx-ailine', attributes: { style: `--c:${color}` } }).range(state.doc.line(n).from));
    }
  }
  if (caret && caret.pos <= len) {
    deco.push(Decoration.widget({ widget: new CaretWidget(caret.name, caret.color, caret.at), side: 1 }).range(caret.pos));
  }
  return Decoration.set(deco, true);
}

const aiDecorations = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = build(view.state); }
  update(u) {
    if (u.docChanged || u.startState.field(aiField) !== u.state.field(aiField) || u.transactions.some((t) => t.effects.some((e) => e.is(aiRefresh)))) {
      this.decorations = build(u.state);
    }
  }
}, { decorations: (v) => v.decorations });

export const aiMarks = [
  aiField,
  aiDecorations,
  EditorView.baseTheme({
    '.pyx-aiins': { backgroundColor: 'color-mix(in srgb, var(--c) 18%, transparent)', borderBottom: '1px dashed color-mix(in srgb, var(--c) 70%, transparent)' },
    '.pyx-aidel': {
      textDecoration: 'line-through',
      color: 'color-mix(in srgb, var(--c) 75%, currentColor)',
      backgroundColor: 'color-mix(in srgb, #e5484d 10%, transparent)',
      opacity: '0.75',
      padding: '0 1px',
      borderRadius: '2px',
      whiteSpace: 'pre-wrap',
    },
    '.pyx-ailine': { boxShadow: 'inset 3px 0 0 var(--c)' },
    '.pyx-aicaret': {
      position: 'relative',
      borderLeft: '2px solid var(--c)',
      marginLeft: '-1px',
      marginRight: '-1px',
      animation: 'pyx-aicaret-blink 1.1s steps(1) infinite',
    },
    '.pyx-aicaret-flag': {
      position: 'absolute',
      top: '-1.3em',
      left: '-2px',
      padding: '0 5px',
      fontSize: '10.5px',
      lineHeight: '1.35em',
      fontFamily: 'system-ui, sans-serif',
      fontWeight: '600',
      whiteSpace: 'nowrap',
      color: '#fff',
      background: 'var(--c)',
      borderRadius: '3px 3px 3px 0',
      pointerEvents: 'none',
      zIndex: '6',
      userSelect: 'none',
      boxShadow: '0 1px 3px rgba(0,0,0,.25)',
    },
    '@keyframes pyx-aicaret-blink': { '0%, 70%': { borderLeftColor: 'var(--c)' }, '71%, 100%': { borderLeftColor: 'color-mix(in srgb, var(--c) 35%, transparent)' } },
  }),
];

/* ---------------- what the commands need ---------------- */

/** The marks and caret of a state. */
export function aiInfo(state) {
  try { return state.field(aiField); } catch (_) { return EMPTY; }
}

/** Show or hide the highlights everywhere (the caret stays). */
export function setMarksShown(on, forEachView) {
  setMarksShownSignal(!!on);
  if (forEachView) forEachView((v) => { try { v.dispatch({ effects: aiRefresh.of(null) }); } catch (_) { /* gone */ } });
}

/** Changes that put back the old text of these marks (an ordinary, undoable edit). */
export function revertChanges(marks) {
  return marks.map((m) => ({ from: m.from, to: m.to, insert: m.del }));
}

