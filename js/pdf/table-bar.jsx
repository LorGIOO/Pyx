// The bar of the table being edited from the PDF: the text of the cell and, as
// in Word, rows, columns and alignment. It floats over or under the table, and
// the cell is marked on the page.
import { createEffect, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js';
import { t as tr } from '../core/i18n.js';
import { icons as ICO } from '../solid/components/ribbon/icons.js';
import { pdfVersion, scale } from '../solid/stores/previewStore.js';
import { clientFromPdfPoint, pdfContainer } from './viewer-nav.js';
import { closeTable, refreshTable, setTableCell, tableCall, tableCell } from './table-pick.js';

const svg = (d) => `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const BUTTONS = [
  ['rowAbove', svg('<rect x="1.5" y="8.5" width="13" height="5.5" rx="1"/><path d="M8 8.5V14M8 1.5v4.6M5.7 3.8h4.6"/>'), () => tr('Insertar una fila encima', 'Insert a row above')],
  ['rowBelow', svg('<rect x="1.5" y="2" width="13" height="5.5" rx="1"/><path d="M8 2v5.5M8 9.9v4.6M5.7 12.2h4.6"/>'), () => tr('Insertar una fila debajo', 'Insert a row below')],
  ['colLeft', svg('<rect x="8.5" y="1.5" width="5.5" height="13" rx="1"/><path d="M8.5 8H14M1.5 8h4.6M3.8 5.7v4.6"/>'), () => tr('Insertar una columna a la izquierda', 'Insert a column to the left')],
  ['colRight', svg('<rect x="2" y="1.5" width="5.5" height="13" rx="1"/><path d="M2 8h5.5M9.9 8h4.6M12.2 5.7v4.6"/>'), () => tr('Insertar una columna a la derecha', 'Insert a column to the right')],
  null,
  ['delRow', ICO.tblDelRow, () => tr('Eliminar la fila', 'Delete the row'), (v) => !v.canDelRow],
  ['delCol', ICO.tblDelCol, () => tr('Eliminar la columna', 'Delete the column'), (v) => !v.canDelCol],
  null,
  ['align', ICO.alignLeft, () => tr('Alinear a la izquierda', 'Align left'), (v) => v.align === null, 'l'],
  ['align', ICO.alignCenter, () => tr('Centrar', 'Centre'), (v) => v.align === null, 'c'],
  ['align', ICO.alignRight, () => tr('Alinear a la derecha', 'Align right'), (v) => v.align === null, 'r'],
  null,
  ['hline', ICO.tblHline, () => tr('Poner o quitar la línea sobre la fila', 'Add or remove the line above the row')],
];

export function TableBar() {
  onCleanup(closeTable);
  return <Show when={!!tableCell()}><Bar /></Show>;
}

function Bar() {
  let bar, input;
  const v = () => tableCell() || {};
  const [place, setPlace] = createSignal(null); // { left, top, mark } in the viewer's body
  const [bad, setBad] = createSignal(false);
  let shown = ''; // the text the code has for this cell
  let box = null;  // the printed table: { page, x0, x1, y0, y1 }

  const layout = () => {
    const g = v().grid;
    const rows = g ? Object.values(g) : [];
    if (rows.length) {
      const c = rows[0].cells, last = c[c.length - 1];
      box = { page: v().page, x0: c[0][0], x1: last[0] + last[1], y0: Math.min(...rows.map((r) => r.top)), y1: Math.max(...rows.map((r) => r.bottom)) };
    }
    const a = box && clientFromPdfPoint(box.page, box.x0, box.y0);
    const b = box && clientFromPdfPoint(box.page, box.x1, box.y1);
    if (!a || !b || a.off || b.off || !bar) { setPlace(null); return; }
    const body = bar.offsetParent.getBoundingClientRect();
    const view = a.box, w = bar.offsetWidth, h = bar.offsetHeight;
    // Over the table; under it when there is no room; else at the edge of the
    // viewer nearest the cell's end of the table.
    let top = a.y - h - 8;
    if (top < view.top + 4) top = b.y + 8 + h < view.bottom ? b.y + 8 : view.top + 4;
    top = Math.min(top, view.bottom - h - 4);
    const left = Math.max(view.left + 4, Math.min((a.x + b.x - w) / 2, view.right - w - 18));
    let mark = null;
    const row = g && g[v().row], from = row && row.cells[v().col], to = row && row.cells[Math.min(v().col + v().span, row.cells.length) - 1];
    if (from && to) {
      const end = g[v().row + v().down - 1] || row;
      const p = clientFromPdfPoint(v().page, from[0], row.top), q = clientFromPdfPoint(v().page, to[0] + to[1], end.bottom);
      const y0 = Math.max(p.y, view.top), y1 = Math.min(q.y, view.bottom);
      const x0 = Math.max(p.x, view.left), x1 = Math.min(q.x, view.right);
      if (y1 > y0 && x1 > x0) mark = { left: `${x0 - body.left}px`, top: `${y0 - body.top}px`, width: `${x1 - x0}px`, height: `${y1 - y0}px` };
    }
    setPlace({ left: `${left - body.left}px`, top: `${top - body.top}px`, mark });
  };
  let raf = 0;
  const soon = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(layout); };
  const grow = () => { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight + 2, 120)}px`; };

  createEffect(on(tableCell, (c) => {
    if (!c) return;
    // What is being typed stays when only the PDF changed.
    if (!c.refresh || input.value === shown) { input.value = c.text; grow(); }
    shown = c.text;
    if (!c.refresh) input.focus({ preventScroll: true });
    soon();
  }));
  createEffect(on(scale, soon, { defer: true }));
  // Each compile moves the cells: find them again in the new PDF.
  createEffect(on(pdfVersion, () => { refreshTable(); }, { defer: true }));

  /** Run a command and show its answer. The cells keep their place on the page
   *  until the compile, unless there are more or fewer of them. */
  const call = async (cmd, arg) => {
    const c = await tableCall(cmd, arg);
    if (!c) { closeTable(); return false; }
    setBad(!!c.refused);
    const kept = tableCell() || {};
    const same = !c.edited || c.edited === 'text' || c.edited === 'align' || c.edited === 'hline';
    if (!c.refused) setTableCell({ ...c, page: kept.page, pdf: kept.pdf, pt: kept.pt, grid: same ? kept.grid : null });
    return !c.refused;
  };
  const commit = async () => input.value === shown || call('op', { name: 'text', args: [input.value] });
  const run = async (cmd, arg) => {
    if (await commit() && await call(cmd, arg)) { input.focus({ preventScroll: true }); input.select(); }
  };
  const close = () => { closeTable(); const c = pdfContainer(); if (c) c.focus({ preventScroll: true }); };

  const onKey = (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    if (e.key === 'Tab') { e.preventDefault(); run('go', { step: e.shiftKey ? -1 : 1 }); return; }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); run('go', {}); return; }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !input.value.includes('\n')) {
      e.preventDefault();
      run('go', { row: e.key === 'ArrowDown' ? v().down || 1 : -1 });
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && input.value === shown) { e.preventDefault(); run('undo'); }
  };
  // A click elsewhere: what was typed is written; outside the PDF, the bar goes.
  const onDown = async (e) => {
    if (bar.contains(e.target)) return;
    const pdf = pdfContainer();
    const written = input.value === shown || await tableCall('op', { name: 'text', args: [input.value] });
    if (pdf && pdf.contains(e.target)) return;
    if (written && written.refused) setBad(true); else closeTable();
  };

  onMount(() => {
    document.addEventListener('pointerdown', onDown, true);
    window.addEventListener('scroll', soon, { passive: true, capture: true });
    window.addEventListener('resize', soon);
  });
  onCleanup(() => {
    cancelAnimationFrame(raf);
    document.removeEventListener('pointerdown', onDown, true);
    window.removeEventListener('scroll', soon, { capture: true });
    window.removeEventListener('resize', soon);
  });

  return (
    <>
      <Show when={place() && place().mark}><div class="pdf-table-mark" style={place().mark}></div></Show>
      <div class="pdf-table-bar" ref={bar} role="toolbar" aria-label={tr('Editar la tabla', 'Edit the table')}
        // Not `visibility`: a hidden box cannot take the keyboard, and what is
        // typed would go on to the code.
        style={{ left: place() ? place().left : '0', top: place() ? place().top : '0', opacity: place() ? 1 : 0, 'pointer-events': place() ? 'auto' : 'none' }}>
        <div class="ptb-row">
          <For each={BUTTONS}>
            {(b) => (b
              ? <button class={`pv-btn${b[4] && v().align === b[4] ? ' active' : ''}`} title={b[2]()} innerHTML={b[1]}
                  disabled={!!(b[3] && b[3](v()))} onClick={() => run('op', { name: b[0], args: b[4] ? [b[4]] : [] })}></button>
              : <div class="pv-sep"></div>)}
          </For>
          <span class="pv-spacer"></span>
          <button class="pv-btn" title={tr('Deshacer (Ctrl+Z)', 'Undo (Ctrl+Z)')} innerHTML={ICO.undo} onClick={() => run('undo')}></button>
          <button class="pv-btn" title={tr('Cerrar (Esc)', 'Close (Esc)')} innerHTML={ICO.close} onClick={close}></button>
        </div>
        <textarea ref={input} rows="1" spellcheck={false} class={bad() ? 'bad' : ''}
          aria-label={tr('Texto de la celda', 'Text of the cell')}
          placeholder={tr('Celda vacía: escribe y pulsa Tab o Intro', 'Empty cell: type and press Tab or Enter')}
          onInput={() => { setBad(false); grow(); soon(); }} onKeyDown={onKey}></textarea>
        <Show when={bad()}>
          <div class="ptb-bad">{tr('No se puede escribir así: falta cerrar una llave, un $ o un entorno, hay un \\\\ suelto, o no tienes permiso para editar.', 'It cannot be written like this: a brace, a $ or an environment is not closed, there is a stray \\\\, or you may not edit.')}</div>
        </Show>
      </div>
    </>
  );
}
