// A graph (.tikz) keeps its model and image as comment lines
// (`%#pyxgraph …`, `%#pyximage …`, see js/graph/graph-model.js): hundreds of
// lines of JSON and base64 nobody reads. They are shown as one line,
// «⋯ datos del gráfico (N líneas)», which opens with a click and closes again
// from the same place. Not a fold: the graph rewrites those lines at every
// change, and a fold would open each time; this is recomputed from the text.

import { StateField, StateEffect, RangeSetBuilder } from '@codemirror/state';
import { EditorView, Decoration, WidgetType } from '@codemirror/view';

const DATA = /^%#pyx(?:graph|image) /;
export const toggleGraphData = StateEffect.define();

/** The runs of data lines: [{from, to, lines}] (from/to: start of the first, end of the last). */
export function dataRuns(doc) {
  const out = [];
  let run = null;
  for (let n = 1; n <= doc.lines; n++) {
    const l = doc.line(n);
    if (DATA.test(l.text)) {
      if (run) { run.to = l.to; run.lines++; } else run = { from: l.from, to: l.to, lines: 1 };
    } else if (run) { out.push(run); run = null; }
  }
  if (run) out.push(run);
  return out;
}

class DataWidget extends WidgetType {
  constructor(lines, open) { super(); this.lines = lines; this.open = open; }
  eq(o) { return o.lines === this.lines && o.open === this.open; }
  toDOM(view) {
    const el = document.createElement('span');
    el.className = 'cm-graph-data' + (this.open ? ' is-open' : '');
    const es = !/^en/.test(document.documentElement.lang || 'es');
    el.textContent = this.open
      ? (es ? '▾ ocultar los datos del gráfico' : '▾ hide the graph data')
      : (es ? `⋯ datos del gráfico (${this.lines} líneas: modelo e imagen, los escribe Pyx)` : `⋯ graph data (${this.lines} lines: model and image, written by Pyx)`);
    el.title = es ? 'Clic para ver u ocultar' : 'Click to show or hide';
    el.addEventListener('mousedown', (e) => { e.preventDefault(); view.dispatch({ effects: toggleGraphData.of(null) }); });
    return el;
  }
  ignoreEvent() { return false; }
}

function build(doc, open) {
  const b = new RangeSetBuilder();
  for (const r of dataRuns(doc)) {
    if (open) b.add(r.from, r.from, Decoration.widget({ widget: new DataWidget(r.lines, true), side: -1, block: true }));
    else b.add(r.from, r.to, Decoration.replace({ widget: new DataWidget(r.lines, false), block: true }));
  }
  return b.finish();
}

const field = StateField.define({
  create: (st) => ({ open: false, deco: build(st.doc, false) }),
  update(v, tr) {
    let open = v.open;
    for (const e of tr.effects) if (e.is(toggleGraphData)) open = !open;
    if (open === v.open && !tr.docChanged) return v;
    // a document without graph data (nearly all) is not rescanned at every
    // keystroke: only the lines the change touched are looked at
    if (open === v.open && v.deco.size === 0) {
      let hit = false;
      tr.changes.iterChangedRanges((_a, _b, from, to) => {
        if (hit) return;
        const doc = tr.state.doc;
        for (let n = doc.lineAt(from).number, last = doc.lineAt(to).number; n <= last && !hit; n++) hit = DATA.test(doc.line(n).text);
      });
      if (!hit) return v;
    }
    return { open, deco: build(tr.state.doc, open) };
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
});

export const graphDataFold = [field, EditorView.baseTheme({
  '.cm-graph-data': {
    display: 'block', cursor: 'pointer', fontStyle: 'italic', opacity: '0.65', padding: '0 4px',
    borderLeft: '2px solid currentColor', margin: '1px 0',
  },
  '.cm-graph-data:hover': { opacity: '1' },
})];
