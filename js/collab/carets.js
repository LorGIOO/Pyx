// The other people's carets and selections inside the editor, in their color
// with their name (shown while they type, and on hover). Positions are Yjs
// relative positions, so a caret stays on its character while text before it
// changes. Rebuilt only when someone moves or the text changes — never on
// mouse movement (pointers are a separate overlay, pointer-layer.js).

import { ViewPlugin, Decoration, EditorView } from '@codemirror/view';
import { StateEffect } from '@codemirror/state';
import { docIdOf } from '../editor/doc-id.js';
import { others, onSelectionChange } from './presence-store.js';
import { collabHooks } from './hooks.js';
import { NameCaret } from '../editor/caret-widget.js';

const caretsRefresh = StateEffect.define();

function build(view) {
  const docId = docIdOf(view.state);
  const path = collabHooks.boundPath?.(docId);
  if (!path) return Decoration.none;
  const len = view.state.doc.length;
  const marks = [];
  for (const p of others()) {
    const s = p.state;
    if (!s || s.f !== path || !s.s) continue;
    const a = collabHooks.indexFromRel(docId, s.s[0]);
    const h = collabHooks.indexFromRel(docId, s.s[1]);
    if (a == null || h == null || a > len || h > len) continue;
    const from = Math.min(a, h), to = Math.max(a, h);
    if (to > from) {
      marks.push(Decoration.mark({
        class: 'pyx-rsel',
        attributes: { style: `--c:${p.color}` },
      }).range(from, to));
    }
    marks.push(Decoration.widget({ widget: new NameCaret('pyx-rcaret', p.name, p.color, p.selAt || 0), side: h >= a ? 1 : -1 }).range(h));
  }
  return Decoration.set(marks, true);
}

export const remoteCarets = [
  ViewPlugin.fromClass(class {
    constructor(view) {
      this.view = view;
      this.decorations = build(view);
      this.off = onSelectionChange(() => {
        try { view.dispatch({ effects: caretsRefresh.of(null) }); } catch (_) { /* destroyed */ }
      });
    }
    update(u) {
      if (u.docChanged || u.transactions.some((t) => t.effects.some((e) => e.is(caretsRefresh)))) {
        this.decorations = build(u.view);
      }
    }
    destroy() { this.off(); }
  }, { decorations: (v) => v.decorations }),
  EditorView.baseTheme({
    '.pyx-rsel': { backgroundColor: 'color-mix(in srgb, var(--c) 22%, transparent)' },
    '.pyx-rcaret': {
      position: 'relative',
      borderLeft: '2px solid var(--c)',
      marginLeft: '-1px',
      marginRight: '-1px',
      pointerEvents: 'auto',
    },
    '.pyx-rcaret-flag': {
      position: 'absolute',
      top: '-1.25em',
      left: '-2px',
      padding: '0 4px',
      fontSize: '10.5px',
      lineHeight: '1.3em',
      fontFamily: 'system-ui, sans-serif',
      fontWeight: '600',
      whiteSpace: 'nowrap',
      color: '#fff',
      background: 'var(--c)',
      borderRadius: '3px 3px 3px 0',
      opacity: '0',
      animation: 'pyx-rcaret-flag 2.6s ease-out',
      pointerEvents: 'none',
      zIndex: '5',
      userSelect: 'none',
    },
    '.pyx-rcaret:hover .pyx-rcaret-flag': { opacity: '1', animation: 'none' },
    '@keyframes pyx-rcaret-flag': { '0%, 75%': { opacity: '1' }, '100%': { opacity: '0' } },
  }),
];
