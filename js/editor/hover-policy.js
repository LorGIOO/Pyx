// When the editor's hover boxes may appear — the same rule for every one of
// them: the formula preview, the value of a \celda or \py{}, Python's help,
// and the explanation of an underlined error.
//
// They used to pop up on their own while writing or reading: the pointer
// parked over the text "hovers" whatever scrolls or reflows under it, and a
// box opened above the line being written covered it. Now a box:
//   - only answers a REAL movement of the mouse (one that actually moved it,
//     not the events the browser sends when the text moves underneath);
//   - never comes while you type (nor in the second and a half after a key);
//   - closes with any key, with a change of the text or of the cursor;
//   - opens on the side AWAY from the line you are writing on, so it never
//     covers it;
//   - waits for the mouse to rest (Configuración → Editor → «Carteles…»:
//     delay, only with Ctrl held, or never);
//   - is kept compact (styles/editor.css: .cm-tooltip-hover).

import { EditorView, hoverTooltip, closeHoverTooltips, activateHover, ViewPlugin } from '@codemirror/view';
import { gv } from '../solid/stores/settingsStore.js';

const TYPING_QUIET = 1500; // ms after the last key with no boxes
const MOVE_MIN = 3;        // px: less than this is not a movement

const st = {
  lastKey: 0,
  lastRealMove: 0,
  moved: false,            // has the mouse really moved since the last key?
  x: -1, y: -1,
  ctrl: false,
  buttons: 0,
};

export function hoverMode() {
  const m = gv('hoverMode');
  return m === 'ctrl' || m === 'off' ? m : 'auto';
}
export function hoverDelay() {
  const d = +gv('hoverDelay');
  return Number.isFinite(d) && d >= 100 ? Math.min(3000, d) : 700;
}

/** May a hover box open now (for the view)? */
export function hoverAllowed() {
  const mode = hoverMode();
  if (mode === 'off') return false;
  if (st.buttons) return false;
  if (mode === 'ctrl') return st.ctrl;
  if (Date.now() - st.lastKey < TYPING_QUIET) return false;
  return st.moved;
}

/** Which side the box goes: away from the line with the cursor. */
export function sideAwayFromCaret(view, pos) {
  const doc = view.state.doc;
  const caret = doc.lineAt(view.state.selection.main.head).number;
  const here = doc.lineAt(Math.min(pos, doc.length)).number;
  // the cursor below (or on) the hovered line → above; above it → below
  return caret >= here;
}

/** hoverTooltip with the rule above. `source` as CodeMirror's. */
export function politeHover(source, options = {}) {
  const gated = (view, pos, side) => {
    if (!hoverAllowed()) return null;
    const place = (t) => (t ? { ...t, above: sideAwayFromCaret(view, t.pos) } : t);
    const r = source(view, pos, side);
    const fix = (v) => (Array.isArray(v) ? v.map(place) : place(v));
    return r && typeof r.then === 'function' ? r.then((v) => (hoverAllowed() ? fix(v) : null)) : fix(r);
  };
  return hoverTooltip(gated, {
    ...options,
    hideOnChange: true,
    // read when each editor is created: a new delay applies to the next tab
    get hoverTime() { return hoverDelay(); },
  });
}

/* The global listeners: keys and the mouse, for every editor. */
const tracker = ViewPlugin.fromClass(class {
  constructor(view) {
    this.view = view;
    this.onKey = (e) => {
      if (e.key === 'Control' || e.key === 'Meta') {
        st.ctrl = true;
        // «Solo con Ctrl»: holding it shows the box under the mouse at once,
        // letting go of it hides it
        if (!e.repeat && hoverMode() === 'ctrl') {
          const r = view.contentDOM.getBoundingClientRect();
          if (st.x >= r.left && st.x <= r.right && st.y >= r.top && st.y <= r.bottom) {
            const pos = view.posAtCoords({ x: st.x, y: st.y });
            if (pos != null) activateHover(view, pos, 1, { until: (tr) => tr.docChanged || !!tr.selection });
          }
        }
        return;
      }
      if (e.key === 'Shift' || e.key === 'Alt' || e.key === 'AltGraph') return;
      st.lastKey = Date.now();
      st.moved = false;
      view.dispatch({ effects: closeHoverTooltips });
    };
    this.onKeyUp = (e) => {
      if (e.key !== 'Control' && e.key !== 'Meta') return;
      st.ctrl = false;
      if (hoverMode() === 'ctrl') view.dispatch({ effects: closeHoverTooltips });
    };
    this.onMove = (e) => {
      st.buttons = e.buttons;
      st.ctrl = e.ctrlKey || e.metaKey;
      if (Math.abs(e.clientX - st.x) + Math.abs(e.clientY - st.y) >= MOVE_MIN) {
        st.x = e.clientX; st.y = e.clientY;
        st.lastRealMove = Date.now();
        st.moved = true;
      }
    };
    this.onDown = (e) => { st.buttons = e.buttons || 1; };
    this.onUp = () => { st.buttons = 0; };
    this.onWheel = () => { st.moved = false; view.dispatch({ effects: closeHoverTooltips }); };
    view.dom.addEventListener('keydown', this.onKey, true);
    window.addEventListener('keyup', this.onKeyUp, true);
    view.dom.addEventListener('mousemove', this.onMove, true);
    view.dom.addEventListener('mousedown', this.onDown, true);
    window.addEventListener('mouseup', this.onUp, true);
    view.scrollDOM.addEventListener('wheel', this.onWheel, { passive: true });
  }
  destroy() {
    const { view } = this;
    view.dom.removeEventListener('keydown', this.onKey, true);
    window.removeEventListener('keyup', this.onKeyUp, true);
    view.dom.removeEventListener('mousemove', this.onMove, true);
    view.dom.removeEventListener('mousedown', this.onDown, true);
    window.removeEventListener('mouseup', this.onUp, true);
    view.scrollDOM.removeEventListener('wheel', this.onWheel);
  }
});

export const hoverPolicy = [
  tracker,
  EditorView.domEventHandlers({
    // leaving the editor (to the PDF, the ribbon…) is not hovering anything
    mouseleave: () => { st.moved = false; },
  }),
];

/** For the tests. */
export const _hoverState = st;
