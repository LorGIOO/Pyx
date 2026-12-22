import { createSignal, Show } from 'solid-js';
import { t } from '../../core/i18n.js';
import { newDocument } from '../stores/docStore.js';
import { registerDialog, closeDialogs } from '../stores/dialogStore.js';
import { useDialogDrag } from './useDialogDrag.js';

// "New document" chooser (Windows-style modal, movable, stays open on outside
// click — like the Configuración dialog). Offers a Pyx document (.pltx, with
// Python cells) or a plain LaTeX document (.tex).

const [open, setOpen] = createSignal(false);
// Opening it closes any other dialog, and Escape closes it (dialogStore).
export const openNewDoc = () => { closeDialogs(); setOpen(true); };
registerDialog(open, () => setOpen(false));

// A new document starts EMPTY: no example text to delete first.
function create(kind) {
  if (kind === 'pltx') newDocument('', t('sin-título.pltx', 'untitled.pltx'));
  else newDocument('', t('sin-título.tex', 'untitled.tex'));
}

/** The two kinds of document, also in the File menu (Backstage.jsx). */
export function NewDocChoices(props) {
  const pick = (kind) => { props.onPick(); create(kind); };
  return (
    <div class="newdoc-body">
      <button class="newdoc-choice" onClick={() => pick('pltx')}>
        <span class="newdoc-ext">.pltx</span>
        <span class="newdoc-title">{t('Documento Pyx', 'Pyx document')}</span>
        <span class="newdoc-desc">{t('LaTeX con celdas de Python y \\py{}. Se guarda como contenedor.', 'LaTeX with Python cells and \\py{}. Saved as a container.')}</span>
      </button>
      <button class="newdoc-choice" onClick={() => pick('tex')}>
        <span class="newdoc-ext">.tex</span>
        <span class="newdoc-title">{t('Documento LaTeX', 'LaTeX document')}</span>
        <span class="newdoc-desc">{t('LaTeX puro, texto plano compatible con cualquier editor.', 'Pure LaTeX, plain text compatible with any editor.')}</span>
      </button>
    </div>
  );
}

export default function NewDocDialog() {
  const drag = useDialogDrag();
  return (
    <Show when={open()}>
      <div class="cfg-overlay">
        <div class="cfg-modal newdoc-modal" style={drag.style()}>
          <div class="cfg-titlebar" onPointerDown={drag.start}>
            <span>{t('Nuevo documento', 'New document')}</span>
            <button class="cfg-close" title={t('Cerrar', 'Close')} onClick={() => setOpen(false)}>✕</button>
          </div>
          <NewDocChoices onPick={() => setOpen(false)} />
        </div>
      </div>
    </Show>
  );
}
