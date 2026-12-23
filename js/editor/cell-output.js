// The output widget of a Python cell: it replaces the %#end line and shows what the cell printed, drew or returned.
import { EditorView, WidgetType } from '@codemirror/view';
import { openExternal } from '../core/platform.js';
import { docIdOf } from './doc-id.js';
import { broadcastCellRefresh } from './setup.js';
import { deleteOutput } from './cell-outputs.js';
import { createRichFrame, sanitizeFragment, needsIsolation, guardLinks, stripPandasStyle } from './rich-frame.js';
import { renderMath } from './math-render.js';
import { ansiFragment } from './ansi.js';
import { icons as MI } from '../solid/components/ribbon/icons.js';
import { t as tr } from '../core/i18n.js';
import { openImageTab, openHtmlTab, toggleCollapse, toggleOutCollapse, outputText, copyText, I, barToggles, iconBtn, cellMenu, expandBtn, appendLongText } from './cells.js';

/* ---------- output widget (replaces the %#end line, hiding it) ---------- */
function fmtMs(ms) {
  if (ms == null) return '';
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`;
}

// One rich MIME display entry (from the kernel router) → DOM.
//
// Three routes, in order of preference:
//   * image  → <img> from a data: URI (no markup involved at all)
//   * latex  → KaTeX, rendered locally by the app (offline, no scripts)
//   * html   → sanitized inline when it is static; a SANDBOXED frame when it
//              needs to run scripts (plotly, bokeh, widgets)
function renderDisplay(d, body, view) {
  // SVG goes in as an IMAGE, as JupyterLab does: inlined into the app's DOM
  // its <style> (matplotlib writes `*{stroke-linejoin: round}`) restyled the
  // whole editor, and an image cannot run anything either.
  if (d.kind === 'svg' && typeof d.data === 'string') {
    let b64 = '';
    try { b64 = btoa(unescape(encodeURIComponent(d.data))); } catch (_) { b64 = ''; }
    if (b64) d = { kind: 'image', data: b64, mime: 'image/svg+xml' };
  }
  if (d.kind === 'image') {
    // PNG, JPEG, GIF or SVG: the kernel says which (older outputs: PNG).
    const mime = /^image\/(png|jpeg|gif|svg\+xml|webp)$/.test(d.mime || '') ? d.mime : 'image/png';
    const src = `data:${mime};base64,` + d.data;
    const fig = document.createElement('div');
    fig.className = 'out-fig';
    fig.appendChild(expandBtn(tr('Abrir en otra pestaña', 'Open in another tab'), () => openImageTab(src)));
    const img = document.createElement('img');
    img.onload = () => view.requestMeasure();
    img.src = src;
    fig.appendChild(img);
    body.appendChild(fig);
    return;
  }
  // handcalcs / display math: rendered by the bundled KaTeX, no network.
  if (d.kind === 'latex') {
    const holder = document.createElement('div');
    holder.className = 'out-rich-holder';
    holder.appendChild(renderMath(d.data));
    body.appendChild(holder);
    view.requestMeasure();
    return;
  }
  const holder = document.createElement('div');
  holder.className = 'out-rich-holder';
  // A DataFrame without pandas' alignment-only <style> renders inline, with
  // the app's table look (rich-frame.js explains why it went to a frame).
  const html = d.kind === 'html' ? stripPandasStyle(d.data) : d.data;
  holder.appendChild(expandBtn(tr('Abrir en otra pestaña', 'Open in another tab'), () => openHtmlTab(html)));
  if (d.kind === 'html' && needsIsolation(html)) {
    holder.appendChild(createRichFrame(html, () => view.requestMeasure()));
  } else {
    // Static rich output (SVG, pandas tables, media markup): inline, themed,
    // and stripped of anything executable before it touches the app's DOM.
    const rich = document.createElement('div');
    rich.className = 'out-rich';
    rich.appendChild(sanitizeFragment(html));
    guardLinks(rich, (url) => openExternal(url).catch(() => {}));
    holder.appendChild(rich);
  }
  body.appendChild(holder);
}

// Map cell-relative line numbers inside an error message to DOCUMENT lines
// ("unterminated string literal (detected at line 65)" → the real editor line).
function mapMsgLines(msg, headerLine) {
  return String(msg || '').replace(/\b(line|línea)\s+(\d+)/gi,
    (a, w, n) => `${w} ${headerLine + +n}`);
}

function jumpToLine(view, docLine) {
  const n = Math.min(docLine, view.state.doc.lines);
  const line = view.state.doc.line(n);
  view.dispatch({
    selection: { anchor: line.from },
    effects: EditorView.scrollIntoView(line.from, { y: 'center' }),
  });
  view.focus();
}

// Jupyter/VSCode-style COLORED traceback: each part gets its own color —
// location (clickable link to the exact document line), function names, the
// offending source line, the green ^ caret and the bold error type.
function renderTraceback(err, headerLine, body, view) {
  const wrap = document.createElement('div');
  wrap.className = 'out-tb';
  const addLoc = (relLine, name, cur) => {
    const row = document.createElement('div');
    const loc = document.createElement('span');
    loc.className = 'tb-loc';
    loc.textContent = cur ? tr('Celda', 'Cell') : tr('Otra celda', 'Another cell');
    row.appendChild(loc);
    row.appendChild(document.createTextNode(', '));
    const ln = document.createElement('span');
    ln.className = 'tb-line' + (cur ? ' clickable' : '');
    ln.textContent = `${tr('línea', 'line')} ${cur ? headerLine + relLine : relLine}`;
    if (cur) {
      ln.title = tr(`Ir a la línea ${headerLine + relLine}`, `Go to line ${headerLine + relLine}`);
      ln.onmousedown = (e) => e.preventDefault();
      ln.onclick = () => jumpToLine(view, headerLine + relLine);
    }
    row.appendChild(ln);
    if (name) {
      row.appendChild(document.createTextNode(tr(', en ', ', in ')));
      const fn = document.createElement('span');
      fn.className = 'tb-func';
      fn.textContent = name + '()';
      row.appendChild(fn);
    }
    wrap.appendChild(row);
  };
  const addCode = (code) => {
    const c = document.createElement('div');
    c.className = 'tb-code';
    c.textContent = '    ' + code;
    wrap.appendChild(c);
  };
  if (Array.isArray(err.frames) && err.frames.length) {
    const h = document.createElement('div');
    h.className = 'tb-head';
    h.textContent = tr('Traceback (llamada más reciente al final):', 'Traceback (most recent call last):');
    wrap.appendChild(h);
    for (const f of err.frames) {
      addLoc(f.line, f.name, f.cur);
      if (f.code) addCode(f.code);
    }
  }
  if (err.syntax) {
    addLoc(err.syntax.line, null, err.syntax.cur !== false);
    if (err.syntax.code) {
      addCode(err.syntax.code);
      if (err.syntax.col > 0) {
        const c = document.createElement('div');
        c.className = 'tb-caret';
        c.textContent = '    ' + ' '.repeat(Math.max(0, err.syntax.col - 1)) + '^';
        wrap.appendChild(c);
      }
    }
  }
  const last = document.createElement('div');
  const ty = document.createElement('span');
  ty.className = 'tb-type';
  ty.textContent = err.type;
  last.appendChild(ty);
  const m = document.createElement('span');
  m.className = 'tb-msg';
  m.textContent = ': ' + mapMsgLines(err.msg, headerLine);
  last.appendChild(m);
  wrap.appendChild(last);
  if (err.module) {
    // A library that is not installed: one click installs it.
    const b = document.createElement('button');
    b.className = 'tb-install';
    b.textContent = tr(`Instalar ${err.module}…`, `Install ${err.module}…`);
    b.title = tr('Instalar el paquete en el Python que usa Pyx', 'Install the package in the Python Pyx uses');
    b.onmousedown = (e) => e.preventDefault();
    b.onclick = () => import('../solid/components/SetupDialog.jsx').then((mod) => mod.offerPackage(err.module));
    wrap.appendChild(b);
  }
  body.appendChild(wrap);
}

export class CellOutput extends WidgetType {
  constructor(key, output, active, hidden, outCollapsed, headerLine, stale) {
    super();
    this.key = key; this.output = output; this.active = active;
    this.hidden = hidden; this.outCollapsed = outCollapsed;
    this.headerLine = headerLine; this.stale = stale;
  }
  eq(o) {
    return o.key === this.key && o.output === this.output && o.active === this.active
      && o.hidden === this.hidden && o.outCollapsed === this.outCollapsed
      && o.headerLine === this.headerLine && o.stale === this.stale;
  }
  // Slim clickable strip shown when THIS output is minimized. Every output
  // type funnels through here — an output that can't collapse is a bug.
  fillCollapsedStrip(view, wrap, out) {
    wrap.classList.add('out-collapsed');
    const row = document.createElement('div');
    row.className = 'cell-out-row';
    barToggles(row, () => view.dispatch({ effects: toggleOutCollapse.of(this.key) }));
    const gutter = document.createElement('div');
    gutter.className = 'cell-out-gutter';
    gutter.appendChild(iconBtn('collapse', I.chevronRight, 'Expandir salida',
      () => view.dispatch({ effects: toggleOutCollapse.of(this.key) })));
    row.appendChild(gutter);
    const body = document.createElement('div');
    body.className = 'cell-out-body slim';
    body.textContent = `··· ${tr('salida oculta', 'output hidden')}${out.ms != null ? ` (${fmtMs(out.ms)})` : ''}`;
    body.onmousedown = (e) => e.preventDefault();
    body.onclick = () => view.dispatch({ effects: toggleOutCollapse.of(this.key) });
    row.appendChild(body);
    wrap.appendChild(row);
  }
  // The gutter under the run button: VSCode shows the execution order at the
  // BOTTOM of the gutter, beside the last line of the cell.
  makeGutter(view, out) {
    const gutter = document.createElement('div');
    gutter.className = 'cell-out-gutter';
    const cnt = document.createElement('div');
    cnt.className = 'out-count';
    cnt.textContent = out.running ? '[*]' : out.count ? `[${out.count}]` : '[ ]';
    cnt.title = out.count ? tr(`Ejecución nº ${out.count}`, `Run #${out.count}`) : tr('Sin ejecutar', 'Not run');
    gutter.appendChild(cnt);
    // VSCode puts a "…" beside the output with the actions that belong to the
    // RESULT rather than to the cell.
    const more = iconBtn('outmore', I.more, tr('Acciones de la salida…', 'Output actions…'), (e) => cellMenu(e, [
      { label: tr('Copiar la salida de esta celda', 'Copy this cell\'s output'), icon: MI.copy, onClick: () => copyText(outputText(out)) },
      { label: tr('Borrar la salida de esta celda', 'Clear this cell\'s output'), icon: MI.clear, onClick: () => { deleteOutput(docIdOf(view.state), this.key); broadcastCellRefresh(); } },
      { separator: true },
      {
        label: this.outCollapsed ? tr('Expandir la salida', 'Expand the output') : tr('Minimizar la salida', 'Minimize the output'),
        icon: this.outCollapsed ? MI.expandAll : MI.collapseAll,
        onClick: () => view.dispatch({ effects: toggleOutCollapse.of(this.key) }),
      },
    ]));
    gutter.appendChild(more);
    return gutter;
  }

  /** The 22px status bar that closes the code box: state, time, language. */
  makeStatusBar(view, out) {
    const bar = document.createElement('div');
    bar.className = 'cell-statusbar';
    // Its bar is the bottom of the CODE's bar: it folds the code.
    barToggles(bar, () => view.dispatch({ effects: toggleCollapse.of(this.key) }));

    // The state is an ICON, not a text glyph: ✓ and ✗ pulled in whatever the
    // system font felt like drawing, at a weight and baseline that matched
    // nothing else on screen.
    const state = document.createElement('span');
    state.className = 'cell-st';
    const setState = (cls, icon, label) => {
      state.classList.add(cls);
      state.innerHTML = icon;
      if (label) state.appendChild(document.createTextNode(' ' + label));
    };
    if (out.running) setState('running', MI.refresh, tr('Ejecutando…', 'Running…'));
    else if (this.stale) setState('stale', MI.refresh, tr('desactualizado', 'stale'));
    else if (out.ok === true) setState('ok', MI.pass, '');
    else if (out.ok === false) setState('err', MI.error, 'error');
    bar.appendChild(state);

    if (out.ms != null) {
      const t = document.createElement('span');
      t.className = 'cell-st time';
      t.title = tr('Tiempo de ejecución de la celda', 'Cell run time');
      t.textContent = fmtMs(out.ms);
      bar.appendChild(t);
    }

    const spacer = document.createElement('span');
    spacer.className = 'cell-st-spacer';
    bar.appendChild(spacer);

    const lang = document.createElement('span');
    lang.className = 'cell-st lang';
    lang.textContent = 'Python';
    bar.appendChild(lang);
    return bar;
  }

  toDOM(view) {
    const out = this.output || {};
    const wrap = document.createElement('div');
    wrap.contentEditable = 'false';

    // handcalcs (%%render / %%tex) cells: the calculation IS visible here
    // (KaTeX display) and, when a LaTeX document exists, it ALSO compiles into
    // the PDF in place of the cell.
    if (out.render && !this.hidden) {
      wrap.className = 'cell-out render-note' + (this.active ? ' active' : '')
        + (this.stale ? ' stale' : '');
      if (this.outCollapsed) {
        this.fillCollapsedStrip(view, wrap, out);
        return wrap;
      }
      const b = document.createElement('div'); b.className = 'cell-out-body';
      if (Array.isArray(out.displays)) for (const d of out.displays) renderDisplay(d, b, view);
      wrap.appendChild(this.makeStatusBar(view, out));
      const row = document.createElement('div');
      row.className = 'cell-out-row';
      barToggles(row, () => view.dispatch({ effects: toggleOutCollapse.of(this.key) }));
      row.appendChild(this.makeGutter(view, out));
      row.appendChild(b);
      wrap.appendChild(row);
      return wrap;
    }

    const hasContent = out.stdout || out.stderr || out.error ||
      (out.result != null && out.result !== '') ||
      (Array.isArray(out.displays) && out.displays.length) ||
      (Array.isArray(out.images) && out.images.length);
    const has = !this.hidden && hasContent;
    wrap.className = 'cell-out' + (has ? '' : ' empty') + (this.active ? ' active' : '')
      + (this.stale ? ' stale' : '');
    // The status bar closes the code box whether or not the cell printed
    // anything — like VSCode's, it is part of the cell, not of the output.
    wrap.appendChild(this.makeStatusBar(view, out));
    if (!has) return wrap;

    // Output minimized (independent of the code collapse): slim clickable strip.
    if (this.outCollapsed) {
      this.fillCollapsedStrip(view, wrap, out);
      return wrap;
    }

    const row = document.createElement('div');
    row.className = 'cell-out-row';
    // The output's own bar folds the OUTPUT, independently of the code.
    barToggles(row, () => view.dispatch({ effects: toggleOutCollapse.of(this.key) }));
    row.appendChild(this.makeGutter(view, out));

    const body = document.createElement('div');
    body.className = 'cell-out-body';
    // Printed text and rich displays IN THE ORDER the cell produced them:
    // print('A'); display(df); print('B') shows A, the table, B — as Jupyter
    // does. The kernel stamps each display with its position in stdout (`at`);
    // one without a stamp (older outputs, handcalcs) goes after the text.
    // Terminal colours and `\r` progress lines are rendered, not dumped raw.
    const stdout = out.stdout || '';
    const displays = Array.isArray(out.displays) ? out.displays : [];
    let pos = 0;
    const flushText = (to) => {
      if (to > pos) appendLongText(body, stdout.slice(pos, to), view);
      pos = Math.max(pos, to);
    };
    for (const d of displays) {
      flushText(typeof d.at === 'number' ? Math.min(Math.max(d.at, 0), stdout.length) : stdout.length);
      renderDisplay(d, body, view);
    }
    flushText(stdout.length);
    // VSCode-style error header: type + EXACT document line, click to jump.
    if (out.error && out.error.line != null && this.headerLine) {
      const docLine = this.headerLine + out.error.line;
      const chip = document.createElement('div');
      chip.className = 'out-errline';
      chip.textContent = `✗ ${out.error.type} — ${tr('línea', 'line')} ${docLine}: ${mapMsgLines(out.error.msg, this.headerLine)}`;
      chip.title = tr(`Ir a la línea ${docLine}`, `Go to line ${docLine}`);
      chip.onmousedown = (e) => e.preventDefault();
      chip.onclick = () => jumpToLine(view, docLine);
      body.appendChild(chip);
    }
    // Colored, clickable traceback from the structured error; stderr then only
    // carries what the USER printed to it.
    if (out.error && ((out.error.frames && out.error.frames.length) || out.error.syntax || !out.error.line)) {
      renderTraceback(out.error, this.headerLine || 0, body, view);
    }
    if (out.stderr) { const e = document.createElement('span'); e.className = 'out-err'; e.appendChild(ansiFragment(out.stderr)); body.appendChild(e); }
    if (out.result != null && out.result !== '') {
      const r = document.createElement('span'); r.className = 'out-result'; r.textContent = out.result; body.appendChild(r);
    }
    // Auto-captured matplotlib figures.
    if (Array.isArray(out.images)) for (const b64 of out.images) renderDisplay({ kind: 'image', data: b64 }, body, view);
    // A restored result whose figures were left out of the container to keep
    // the document light: say so rather than showing a silent gap.
    if (out.trimmed) {
      const note = document.createElement('div');
      note.className = 'out-note';
      note.textContent = tr('(figuras no guardadas en el documento — vuelve a ejecutar la celda para verlas)', '(figures not saved in the document — run the cell again to see them)');
      body.appendChild(note);
    }

    row.appendChild(body);
    wrap.appendChild(row);
    return wrap;
  }
  ignoreEvent() { return true; }
}
