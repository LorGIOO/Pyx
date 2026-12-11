import { createSignal, Show, For, onCleanup } from 'solid-js';
import { t as tr } from '../../core/i18n.js';
import { activeDoc } from '../../core/state.js';
import { saveWordDialog } from '../../core/platform.js';
import { registerDialog, closeDialogs } from '../stores/dialogStore.js';
import { general, setGeneral } from '../stores/settingsStore.js';
import { chatConfig, chatName } from '../../ai/chat-store.js';

// «Guardar como Word» with a window of its own: what it will do, the optional
// AI help, then each step with a progress bar and a Cancel button — the app
// stays usable meanwhile — and at the end what was saved and any notes.

const [open, setOpen] = createSignal(false);
const [phase, setPhase] = createSignal('ask'); // ask | run | done | error
const [label, setLabel] = createSignal('');
const [frac, setFrac] = createSignal(0);
const [notes, setNotes] = createSignal([]);
const [error, setError] = createSignal('');
const [target, setTarget] = createSignal('');
const [saved, setSaved] = createSignal([]);
let controller = null;
let preset = null;

registerDialog(open, () => close());

function close() {
  if (phase() === 'run') return; // Cancel first
  setOpen(false);
}

/** Open the window; `path` when the name was already chosen (Guardar como → .docx). */
export function openWordExport(path = null) {
  const doc = activeDoc();
  if (!doc || doc.kind) return;
  if (phase() === 'run' && open()) return;
  closeDialogs();
  preset = path;
  setPhase('ask');
  setNotes([]);
  setSaved([]);
  setError('');
  setFrac(0);
  setOpen(true);
}

const aiReady = () => { const c = chatConfig(); return !!(c.base && c.model); };

async function start() {
  const doc = activeDoc();
  if (!doc) return;
  let path = preset;
  if (!path) {
    const name = (doc.fileName || 'documento').replace(/\.[^.]*$/, '') + '.docx';
    path = await saveWordDialog(name);
    if (!path) return;
    if (!/\.docx$/i.test(path)) path += '.docx';
  }
  setTarget(path);
  setPhase('run');
  setLabel(tr('preparando…', 'getting ready…'));
  setFrac(0);
  controller = new AbortController();
  try {
    const { exportActiveToWord } = await import('../../export/word.js');
    const res = await exportActiveToWord(path, {
      signal: controller.signal,
      ai: !!general.wordAi && aiReady(),
      includedPdfs: general.wordPdfs === 'omit' ? 'omit' : 'image',
      pdfDpi: Number(general.wordPdfDpi) || 300,
      figureDpi: Number(general.wordFigDpi) || 600,
      split: !!general.wordSplit,
      onStep: (l, f) => { setLabel(l); if (f != null) setFrac(Math.max(frac(), Math.min(1, f))); },
    });
    setNotes((res && res.warnings) || []);
    setSaved((res && res.saved) || []);
    setFrac(1);
    setPhase('done');
  } catch (e) {
    if (e && e.cancelled) { setPhase('ask'); setOpen(false); return; }
    setError(String((e && e.message) || e));
    setPhase('error');
  } finally {
    controller = null;
  }
}

function Dialog() {
  const t0 = Date.now();
  const [now, setNow] = createSignal(Date.now());
  const tick = setInterval(() => setNow(Date.now()), 500);
  onCleanup(() => clearInterval(tick));
  const secs = () => Math.round((now() - t0) / 1000);
  const fileName = () => String(target() || '').split(/[\\/]/).pop();

  return (
    <div class="cfg-overlay">
      <div class="cfg-modal wz-modal word-modal">
        <div class="cfg-titlebar">
          <span>{tr('Guardar como Word', 'Save as Word')}</span>
          <button class="cfg-close" title={tr('Cerrar', 'Close')} disabled={phase() === 'run'} onClick={close}>✕</button>
        </div>
        <div class="wz-body">
          <Show when={phase() === 'ask'}>
            <p class="wz-hint">{tr(
              'Pyx compila el documento si hace falta y lo convierte en un .docx editable: títulos con estilos de Word, tablas, fórmulas de Word, referencias e índices como campos, imágenes, y el aspecto (letra, tamaños, colores, márgenes, encabezado) medido en el PDF. El documento de LaTeX no cambia.',
              'Pyx compiles the document if needed and turns it into an editable .docx: headings with Word styles, tables, Word equations, references and contents as fields, images, and the look (font, sizes, colours, margins, header) measured on the PDF. The LaTeX document does not change.')}</p>
            <div class="wz-row">
              <span class="wz-label">{tr('Documento', 'Document')}</span>
              <span class="compare-file">{activeDoc()?.fileName || '—'}</span>
            </div>
            <div class="wz-row">
              <span class="wz-label">{tr('PDF incluidos', 'Included PDFs')}</span>
              <select value={general.wordPdfs === 'omit' ? 'omit' : 'image'} onChange={(e) => setGeneral({ wordPdfs: e.target.value })}>
                <option value="image">{tr('como imagen', 'as an image')}</option>
                <option value="omit">{tr('no incluirlos', 'leave them out')}</option>
              </select>
              <select value={String(Number(general.wordPdfDpi) || 300)} disabled={general.wordPdfs === 'omit'} onChange={(e) => setGeneral({ wordPdfDpi: Number(e.target.value) })}>
                <option value="150">150 ppp</option>
                <option value="300">300 ppp</option>
                <option value="600">600 ppp</option>
              </select>
              <span class="wz-hint">{tr('páginas puestas con \\includepdf (una portada, un anexo): cada página como imagen a esa resolución', 'pages put in with \\includepdf (a cover, an annex): each page as an image at that resolution')}</span>
            </div>
            <div class="wz-row">
              <span class="wz-label">{tr('Figuras TikZ', 'TikZ figures')}</span>
              <select value={String(Number(general.wordFigDpi) || 600)} onChange={(e) => setGeneral({ wordFigDpi: Number(e.target.value) })}>
                <option value="300">300 ppp</option>
                <option value="600">600 ppp</option>
                <option value="1200">1200 ppp</option>
              </select>
              <span class="wz-hint">{tr('se compilan aparte, enteras, y se comprueba que muestran los mismos datos que el PDF', 'compiled apart, whole, and checked to show the same data as the PDF')}</span>
            </div>
            <div class="wz-row">
              <span class="wz-label">{tr('Archivos', 'Files')}</span>
              <select value={general.wordSplit ? 'split' : 'one'} onChange={(e) => setGeneral({ wordSplit: e.target.value === 'split' })}>
                <option value="one">{tr('un solo documento', 'a single document')}</option>
                <option value="split">{tr('un .docx por archivo', 'one .docx per file')}</option>
              </select>
              <span class="wz-hint">{tr('si el documento reúne varios .tex/.pltx con \\input o \\include: todo junto, o cada uno en su propio Word («nombre - archivo.docx»)', 'when the document gathers several .tex/.pltx with \\input or \\include: all together, or each in its own Word file («name - file.docx»)')}</span>
            </div>
            <div class="wz-row">
              <span class="wz-label">{tr('Ayuda de IA', 'AI help')}</span>
              <input type="checkbox" checked={!!general.wordAi && aiReady()} disabled={!aiReady()} onChange={(e) => setGeneral({ wordAi: e.target.checked })} />
              <span class="wz-hint">{aiReady()
                ? tr(`opcional: Pyx compara cada fórmula, tabla y entrada de bibliografía con el PDF compilado; ${chatName()} corrige lo que no coincide (hasta dos rondas, y solo se queda lo que Word muestra mejor) y propone equivalentes para las órdenes que el conversor no conoce`, `optional: Pyx compares each formula, table and bibliography entry with the compiled PDF; ${chatName()} fixes what does not match (up to two rounds, keeping only what Word then shows better) and suggests equivalents for the commands the converter does not know`)
                : tr('opcional: elige un modelo en el chat de IA (local o de un proveedor) para activarla', 'optional: choose a model in the AI chat (local or a provider) to turn it on')}</span>
            </div>
          </Show>
          <Show when={phase() !== 'ask'}>
            <div class="word-progress">
              <div class="word-step">
                <Show when={phase() === 'run'}><span class="word-spinner" /></Show>
                <Show when={phase() === 'done'}><span class="word-ok">✓</span></Show>
                <Show when={phase() === 'error'}><span class="word-err">✕</span></Show>
                <span>{phase() === 'run' ? label() : phase() === 'done' ? (saved().length > 1 ? tr(`Guardados ${saved().length} archivos`, `Saved ${saved().length} files`) : tr(`Guardado: ${fileName()}`, `Saved: ${fileName()}`)) : tr('No se pudo exportar', 'Could not export')}</span>
              </div>
              <div class="word-bar"><div class="word-bar-fill" classList={{ error: phase() === 'error' }} style={{ width: `${Math.round(frac() * 100)}%` }} /></div>
              <div class="wz-hint">{phase() === 'run' ? tr(`${Math.round(frac() * 100)} % · ${secs()} s · puedes seguir trabajando`, `${Math.round(frac() * 100)} % · ${secs()} s · you can keep working`) : (saved().length > 1 ? saved().join('\n') : target())}</div>
              <Show when={phase() === 'error'}><p class="wz-hint wz-edited">{error()}</p></Show>
              <Show when={phase() === 'done' && notes().length}>
                <div class="word-notes">
                  <div class="wz-label">{tr('Avisos', 'Notes')}</div>
                  <ul><For each={notes().slice(0, 12)}>{(n) => <li>{n}</li>}</For></ul>
                </div>
              </Show>
            </div>
          </Show>
        </div>
        <div class="cfg-footer">
          <Show when={phase() === 'ask'}>
            <button onClick={close}>{tr('Cancelar', 'Cancel')}</button>
            <button class="primary" onClick={start}>{preset ? tr('Exportar', 'Export') : tr('Exportar…', 'Export…')}</button>
          </Show>
          <Show when={phase() === 'run'}>
            <button onClick={() => controller && controller.abort()}>{tr('Cancelar', 'Cancel')}</button>
          </Show>
          <Show when={phase() === 'done' || phase() === 'error'}>
            <button class="primary" onClick={() => setOpen(false)}>{tr('Cerrar', 'Close')}</button>
          </Show>
        </div>
      </div>
    </div>
  );
}

export default function WordExportDialog() {
  return <Show when={open()}><Dialog /></Show>;
}
