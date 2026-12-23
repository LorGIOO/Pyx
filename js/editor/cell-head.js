// The head of a Python cell (it replaces the hidden %#python line) and its icons.
import { WidgetType } from '@codemirror/view';
import { docIdOf } from './doc-id.js';
import { cellKey } from './cell-parse.js';
import { interruptKernel } from './cell-runner.js';
import { broadcastCellRefresh } from './setup.js';
import { deleteOutput } from './cell-outputs.js';
import { ansiFragment } from './ansi.js';
import { icons as MI } from '../solid/components/ribbon/icons.js';
import { t as tr } from '../core/i18n.js';
import { toggleCollapse, runCellByKey, deleteCellByKey, runCellsAbove, runCellsBelow, splitCellByKey, insertCellNear, cellText, hasOutput, outputText, copyText } from './cells.js';

/* ---------- icons ----------
   Drawn to match the codicons VSCode uses on a notebook cell: a 16×16 box,
   1.2px strokes, no fills except the play/stop glyphs. The point is that they
   read as part of the same family as the rest of the editor rather than as
   web iconography. */
export const I = {
  compile: '<svg viewBox="0 0 16 16"><path d="M4 2.5v11l9-5.5z"/></svg>',
  trash: '<svg viewBox="0 0 16 16"><path d="M3 4h10M6 4V2.7h4V4M5 4l.7 9h4.6L11 4z" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>',
  chevronDown: '<svg viewBox="0 0 16 16"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>',
  chevronRight: '<svg viewBox="0 0 16 16"><path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>',
  expand: '<svg viewBox="0 0 16 16"><path d="M2.5 6V2.5H6M14 6V2.5h-3.5M2.5 10v3.5H6M14 10v3.5h-3.5" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>',
  stop: '<svg viewBox="0 0 16 16"><rect x="4" y="4" width="8" height="8" rx="1" fill="currentColor"/></svg>',
  clearOut: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.2" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M4.5 11.5l7-7" stroke="currentColor" stroke-width="1.2"/></svg>',
  // codicon "run-above": the bar is what you run, the triangle is where from.
  runAbove: '<svg viewBox="0 0 16 16"><path d="M2.5 3.5h11" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M6 6.5v7l6-3.5z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>',
  // codicon "run-below"
  runBelow: '<svg viewBox="0 0 16 16"><path d="M2.5 12.5h11" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M6 2.5v7l6-3.5z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>',
  // codicon "split-vertical": one box becomes two.
  split: '<svg viewBox="0 0 16 16"><rect x="2.5" y="2.5" width="11" height="11" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M2.5 8h11" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>',
  // codicon "ellipsis"
  more: '<svg viewBox="0 0 16 16"><circle cx="4" cy="8" r="1.1" fill="currentColor"/><circle cx="8" cy="8" r="1.1" fill="currentColor"/><circle cx="12" cy="8" r="1.1" fill="currentColor"/></svg>',
};

/* The blue bar down the side of a cell folds it — JupyterLab's "collapser".
 *
 * The bar is drawn as a ::before on several elements (the head, every code
 * line, the status bar, the output row), and a pseudo-element cannot carry a
 * listener of its own: its clicks land on the element that owns it. So the
 * click is hit-tested against where the bar actually is, read from the
 * computed style rather than duplicated here. The zone is a few pixels wider
 * than the 3px stroke: aiming at a hairline is what made it feel broken. */
const BAR_SLACK = 5;

export function onFocusBar(el, e) {
  if (!el || typeof getComputedStyle !== 'function') return false;
  const left = parseFloat(getComputedStyle(el, '::before').left);
  if (!Number.isFinite(left)) return false;
  const r = el.getBoundingClientRect();
  const x = r.left + el.clientLeft + left;
  return e.clientX >= x - BAR_SLACK && e.clientX <= x + 3 + BAR_SLACK;
}

/** Make the bar on `el` toggle something when clicked. */
export function barToggles(el, toggle) {
  el.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || !onFocusBar(el, e)) return;
    e.preventDefault(); // the caret stays where it was
    e.stopPropagation();
    toggle();
  });
  return el;
}

export function iconBtn(cls, svg, title, onClick) {
  const b = document.createElement('button');
  b.className = 'cell-ico ' + cls;
  b.innerHTML = svg;
  b.title = title;
  b.onmousedown = (e) => e.preventDefault();
  // The event travels through: a "…" button needs it to place its menu.
  b.onclick = (e) => { e.stopPropagation(); onClick(e); };
  return b;
}

/** The app-wide VSCode-style menu, loaded on demand (this module must not
 *  pull the Solid component tree in statically — the compiler imports it). */
export function cellMenu(e, items) {
  import('../solid/components/ContextMenu.jsx')
    .then((m) => m.showContextMenu(e, items))
    .catch(() => {});
}

// Small "open in its own tab" button shown on figures and rich output.
export function expandBtn(title, onClick) {
  const b = document.createElement('button');
  b.className = 'cell-expand';
  b.innerHTML = I.expand;
  b.title = title;
  b.onmousedown = (e) => e.preventDefault();
  b.onclick = (e) => { e.stopPropagation(); onClick(); };
  return b;
}

/* ---------- cell head (replaces the %#python line, hiding it) ----------
   This is the TOP of the cell box plus the run gutter beside it. The gutter
   lives outside the box (negative offsets), exactly like VSCode's: the play
   button at the top of it, the focus bar down its left edge. */
export class CellToolbar extends WidgetType {
  constructor(cell, output, collapsed, active, stale) {
    super();
    this.cell = cell;
    this.key = cellKey(cell);
    this.output = output;
    this.collapsed = collapsed;
    this.active = active;
    this.stale = stale;
  }
  eq(o) {
    return o.key === this.key && o.output === this.output && o.collapsed === this.collapsed
      && o.active === this.active && o.stale === this.stale && o.cell.code === this.cell.code;
  }
  toDOM(view) {
    const out = this.output || {};
    const bar = document.createElement('div');
    bar.className = 'cell-head' + (this.collapsed ? ' collapsed' : '') + (this.active ? ' active' : '');
    bar.contentEditable = 'false';

    // The focus bar and the run button sit in the gutter, left of the box.
    const focus = document.createElement('span');
    focus.className = 'cell-focus';
    focus.title = this.collapsed ? tr('Expandir la celda', 'Expand the cell') : tr('Contraer la celda', 'Collapse the cell');
    focus.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      view.dispatch({ effects: toggleCollapse.of(this.key) });
    });
    bar.appendChild(focus);

    // Play while idle, stop while running — the button swaps in place.
    const run = out.running
      ? iconBtn('run stop', I.stop, tr('Interrumpir la ejecución — púlsalo otra vez si la celda no responde', 'Interrupt the run — press it again if the cell does not respond'), () => interruptKernel())
      : iconBtn('run', I.compile, tr('Ejecutar la celda (Mayús+Intro)', 'Run the cell (Shift+Enter)'), () => runCellByKey(view, this.key));
    run.classList.add('cell-gutter-btn');
    bar.appendChild(run);

    // The fold chevron sits in the gutter next to the run button, outside the
    // box — where VSCode puts it.
    const fold = iconBtn('collapse', this.collapsed ? I.chevronRight : I.chevronDown,
      this.collapsed ? 'Expandir' : 'Contraer',
      () => view.dispatch({ effects: toggleCollapse.of(this.key) }));
    fold.classList.add('cell-gutter-fold');
    bar.appendChild(fold);

    const left = document.createElement('div');
    left.className = 'cell-head-left';

    if (this.collapsed) {
      const preview = document.createElement('span');
      preview.className = 'cell-preview';
      const first = (this.cell.code.split('\n').find((l) => l.trim()) || '').trim();
      const n = this.cell.code.split('\n').length;
      preview.textContent = first ? `${first}  ⋯ (${n} ${tr('líneas', 'lines')})` : `(${n} ${tr('líneas', 'lines')})`;
      left.appendChild(preview);
    } else if (this.stale) {
      // The code changed after this result was produced. In a calculation
      // report that distinction is the whole point — never let an outdated
      // number pass for a current one.
      const status = document.createElement('span');
      status.className = 'cell-status stale';
      if (this.stale === 'upstream') {
        // Its own code is unchanged, but something it depends on is not.
        status.textContent = tr('⟳ desactualizada: depende de una celda modificada', '⟳ stale: it depends on a modified cell');
        status.title = tr('Una celda de la que depende ha cambiado. Ejecuta esa celda (Mayús+Intro) y Pyx volverá a ejecutar esta automáticamente, o compila.',
          'A cell it depends on has changed. Run that cell (Shift+Enter) and Pyx will run this one again automatically, or compile.');
      } else {
        status.textContent = tr('⟳ resultado desactualizado', '⟳ stale result');
        status.title = tr('La celda ha cambiado desde la última ejecución. Vuelve a ejecutarla.', 'The cell has changed since the last run. Run it again.');
      }
      left.appendChild(status);
    }
    bar.appendChild(left);

    // The cell toolbar, in VSCode's order and with VSCode's meanings. It stays
    // hidden until the cell is the active one — a cell at rest shows code.
    const right = document.createElement('div');
    right.className = 'cell-actions';
    right.appendChild(iconBtn('above', I.runAbove, tr('Ejecutar las celdas anteriores', 'Run the cells above'),
      () => runCellsAbove(view, this.key)));
    right.appendChild(iconBtn('below', I.runBelow, tr('Ejecutar esta celda y las siguientes', 'Run this cell and the ones below'),
      () => runCellsBelow(view, this.key)));
    right.appendChild(iconBtn('split', I.split, tr('Dividir la celda por el cursor', 'Split the cell at the cursor'),
      () => splitCellByKey(view, this.key)));
    right.appendChild(iconBtn('more', I.more, tr('Más acciones…', 'More actions…'), (e) => cellMenu(e, [
      { label: tr('Cortar celda', 'Cut cell'), icon: MI.cut, shortcut: 'X', onClick: () => { copyText(cellText(view, this.key)); deleteCellByKey(view, this.key); } },
      { label: tr('Copiar celda', 'Copy cell'), icon: MI.copy, shortcut: 'C', onClick: () => copyText(cellText(view, this.key)) },
      { separator: true },
      { label: tr('Insertar celda arriba', 'Insert cell above'), icon: MI.arrowUp, onClick: () => insertCellNear(view, this.key, 'above') },
      { label: tr('Insertar celda abajo', 'Insert cell below'), icon: MI.arrowDown, onClick: () => insertCellNear(view, this.key, 'below') },
      { separator: true },
      { label: tr('Dividir la celda por el cursor', 'Split the cell at the cursor'), icon: MI.splitCell, onClick: () => splitCellByKey(view, this.key) },
      { label: this.collapsed ? tr('Expandir la celda', 'Expand the cell') : tr('Contraer la celda', 'Collapse the cell'), icon: this.collapsed ? MI.expandAll : MI.collapseAll, onClick: () => view.dispatch({ effects: toggleCollapse.of(this.key) }) },
      { separator: true },
      { label: tr('Borrar la salida de esta celda', 'Clear this cell\'s output'), icon: MI.clear, disabled: !hasOutput(out), onClick: () => { deleteOutput(docIdOf(view.state), this.key); broadcastCellRefresh(); } },
      { label: tr('Copiar la salida de esta celda', 'Copy this cell\'s output'), icon: MI.copy, disabled: !hasOutput(out), onClick: () => copyText(outputText(out)) },
      { separator: true },
      { label: tr('Eliminar celda', 'Delete cell'), icon: MI.trash, danger: true, onClick: () => deleteCellByKey(view, this.key) },
    ])));
    right.appendChild(iconBtn('danger', I.trash, tr('Eliminar celda', 'Delete cell'), () => deleteCellByKey(view, this.key)));
    bar.appendChild(right);

    return bar;
  }
  ignoreEvent() { return true; }
}

/* Printed text in an output, VS Code-style for the very long ones: a print
   loop over a 500 000-row table gives tens of thousands of lines, and laying
   them all out took the browser ~0.4 s and made the editor a 700 000 px
   scroll. Beyond TEXT_LINES_MAX lines only the head and the tail are drawn,
   with a button for the rest — nothing is lost, and the cell's "Copiar
   salida" still copies everything. */
const TEXT_LINES_MAX = 2000;

const TEXT_HEAD = 1200;

const TEXT_TAIL = 300;

export function appendLongText(body, text, view) {
  let lines = 0;
  for (let i = text.indexOf('\n'); i >= 0 && lines <= TEXT_LINES_MAX; i = text.indexOf('\n', i + 1)) lines++;
  if (lines <= TEXT_LINES_MAX) { body.appendChild(ansiFragment(text)); return; }
  const all = text.split('\n');
  const hidden = all.length - TEXT_HEAD - TEXT_TAIL;
  const head = ansiFragment(all.slice(0, TEXT_HEAD).join('\n') + '\n');
  const tail = ansiFragment(all.slice(all.length - TEXT_TAIL).join('\n'));
  const note = document.createElement('div');
  note.className = 'out-note out-more';
  const label = document.createElement('span');
  label.textContent = tr(`… ${hidden.toLocaleString('es-ES')} líneas más `, `… ${hidden.toLocaleString('en-US')} more lines `);
  const btn = document.createElement('button');
  btn.className = 'out-more-btn';
  btn.textContent = tr('Mostrarlas todas', 'Show them all');
  btn.onmousedown = (e) => e.preventDefault();
  btn.onclick = () => {
    const rest = ansiFragment(all.slice(TEXT_HEAD, all.length - TEXT_TAIL).join('\n') + '\n');
    note.replaceWith(rest);
    view.requestMeasure();
  };
  note.append(label, btn);
  body.append(head, note, tail);
}
