import { Show } from 'solid-js';
import RibbonGroup from '../RibbonGroup.jsx';
import RibbonButton from '../RibbonButton.jsx';
import RibbonDropdown from '../RibbonDropdown.jsx';
import { icons } from '../icons.js';
import { state } from '../../../../core/state.js';
import { general } from '../../../stores/settingsStore.js';
import { t } from '../../../../core/i18n.js';
import { promptDialog } from '../../../../core/platform.js';
import {
  openFind, clip, wrap, changeCase, wrapInEnvironment,
  tblAddRow, tblAddCol, tblDelRow, tblDelCol, tblHline, tblAlign, tblFormat,
} from '../../../../editor/commands.js';
import { compileActive, cancelCompile } from '../../../../compile/compiler.js';
import { saveActiveAsWord } from '../../../stores/docStore.js';
import { rerender } from '../../../../pdf/preview.js';
import { comboOf } from '../../../stores/keysStore.js';
import { openTableWizard, openFigureWizard } from '../../Wizards.jsx';
import { openInsertFile } from '../../InsertFileDialog.jsx';
import {
  STRUCTURE, FONT_SIZES, LABELS, ALIGN, LISTS, runSnippet,
} from '../../../../data/latex-snippets.js';

// "Aa" change-case menu (Word-style). Factory so labels follow the language.
const CASE_OPTIONS = () => [
  { label: t('MAYÚSCULAS', 'UPPERCASE'), sym: 'AA', hint: 'UPPER', mode: 'upper' },
  { label: t('minúsculas', 'lowercase'), sym: 'aa', hint: 'lower', mode: 'lower' },
  { label: t('Tipo oración (solo la inicial)', 'Sentence case (first letter only)'), sym: 'Ab', hint: 'Sentence', mode: 'sentence' },
  { label: t('Cada Palabra En Mayúscula', 'Capitalize Each Word'), sym: 'Tt', hint: 'Title', mode: 'title' },
  { label: t('aLTERNAR mAYÚS/minús', 'tOGGLE cASE'), sym: 'aA', hint: 'tOGGLE', mode: 'toggle' },
];

// Column-alignment menu (TeXstudio's "align column" — sets the spec to l/c/r).
const COL_ALIGN = () => [
  { label: t('Izquierda', 'Left'), badge: 'l', a: 'l' },
  { label: t('Centrada', 'Center'), badge: 'c', a: 'c' },
  { label: t('Derecha', 'Right'), badge: 'r', a: 'r' },
];

// "Wrap selection in environment" (TeXstudio's surround-with). The selection
// becomes the environment body; with no selection an empty one is inserted.
const WRAP_ENVS = () => [
  { label: 'equation', sym: '=', env: 'equation' },
  { label: 'align', sym: '⫶', env: 'align' },
  { label: 'center', sym: '↔', env: 'center' },
  { label: 'figure', sym: '🖼', env: 'figure' },
  { label: 'table', sym: '▦', env: 'table' },
  { label: 'itemize', sym: '•', env: 'itemize' },
  { label: 'enumerate', sym: '1.', env: 'enumerate' },
  { label: 'minipage', sym: '◫', env: 'minipage' },
  { label: 'verbatim', sym: '𝚝', env: 'verbatim' },
  { label: t('Otro…', 'Other…'), sym: '…', env: '__ask__' },
];
const onWrapEnv = async (it) => {
  let env = it.env;
  if (env === '__ask__') {
    env = ((await promptDialog(t('Nombre del entorno (por ejemplo, theorem o tcolorbox):', 'Environment name (for instance theorem or tcolorbox):'),
      { title: t('Envolver en un entorno', 'Wrap in an environment'), placeholder: 'theorem', okLabel: t('Envolver', 'Wrap') })) || '').trim();
  }
  if (env) wrapInEnvironment(env);
};

// The order in which the groups give way on a narrow window (ribbonLayout.js):
// what is reached for least goes first. Compiling is the one thing that must
// stay a single click away at any width, so its group only ever loses its
// labels — it is never folded into a popover.
export const HOME_LAYOUT = {
  steps: [
    ['structure', 'medium'],
    ['table', 'collapsed'],
    ['insert', 'medium'],
    ['clipboard', 'medium'],
    ['structure', 'collapsed'],
    ['insert', 'collapsed'],
    ['paragraph', 'collapsed'],
    ['compile', 'medium'],
    ['clipboard', 'collapsed'],
    ['format', 'collapsed'],
    ['compile', 'small'],
  ],
  pinned: ['compile'],
};

export default function HomeTab() {
  const hasDoc = () => state.documents.length > 0;
  // NOT disabled while compiling. A press during a compile — very often the
  // live one that stopping to type just fired — is queued and served the
  // moment that run ends, with the text as it is then (compiler.js `queued`).
  // A greyed-out button there looked exactly like "compile does nothing".
  const busy = () => !hasDoc();
  const showPreview = () => { state.previewVisible = true; rerender(); };

  return (
    <>
      <RibbonGroup id="clipboard" icon={icons.paste} label={t('Portapapeles', 'Clipboard')}>
        <RibbonButton icon={icons.paste} label={t('Pegar', 'Paste')} onClick={() => clip('paste')} />
        <div class="ribbon-btn-stack">
          <RibbonButton size="small" icon={icons.cut} label={t('Cortar', 'Cut')} onClick={() => clip('cut')} />
          <RibbonButton size="small" icon={icons.copy} label={t('Copiar', 'Copy')} onClick={() => clip('copy')} />
          <RibbonButton size="small" icon={icons.find} label={t('Buscar', 'Find')} onClick={openFind} />
        </div>
      </RibbonGroup>

      <RibbonGroup id="compile" icon={icons.compile} label={t('Compilación', 'Compile')}>
        <RibbonButton icon={icons.compile} disabled={busy()} busy={state.compiling}
          label={state.compiling
            ? (state.compileQueued ? t('En cola…', 'Queued…') : t('Compilando…', 'Compiling…'))
            : t('Compilar y ver', 'Compile & view')}
          title={state.compiling
            ? (state.compileQueued
              ? t('Se volverá a compilar, con lo último que hayas escrito, en cuanto termine la compilación actual.',
                'Will compile again, with your latest text, as soon as the current compile ends.')
              : t('Compilando Python y LaTeX… Pulsa otra vez para recompilar al terminar con lo último que escribas.',
                'Compiling Python and LaTeX… Press again to recompile with your latest text when it ends.'))
            : `${t('Compilar Python y LaTeX y ver el PDF', 'Compile Python and LaTeX and view the PDF')}${comboOf('compile.run') ? ` (${comboOf('compile.run')})` : ''} · ${t('también al guardar', 'also on save')} (${comboOf('file.save') || 'Ctrl+S'})`}
          onClick={() => compileActive(true)} />
        {/* TeXstudio's four: build & view, stop, view PDF, view log. "Desde
            cero" lives on its shortcut and "Al escribir" in Configuración. */}
        <div class="ribbon-btn-stack">
          <RibbonButton size="small" icon={icons.stop} label={t('Detener', 'Stop')} disabled={!state.compiling}
            title={`${t('Detener la compilación en curso (la celda Python o el motor LaTeX). El PDF anterior se conserva.',
              'Stop the compile in progress (the Python cell or the LaTeX engine). The previous PDF is kept.')}${comboOf('compile.stop') ? ` (${comboOf('compile.stop')})` : ''}`}
            onClick={() => cancelCompile()} />
          <RibbonButton size="small" icon={icons.preview} label={t('Ver PDF', 'View PDF')} disabled={!hasDoc()} onClick={showPreview} />
          <RibbonButton size="small" icon={icons.log} label={t('Registro', 'Log')} active={state.logVisible}
            title={`${t('Registro de la compilación (errores, avisos y tiempos). Recompilar desde cero', 'Compile log (errors, warnings and timings). Recompile from scratch')}: ${comboOf('compile.fresh') || 'Ctrl+Alt+Shift+B'}`}
            onClick={() => (state.logVisible = !state.logVisible)} />
        </div>
        <RibbonButton icon={icons.word} label={state.exportStatus ? t('Exportando…', 'Exporting…') : 'Word'} disabled={!hasDoc() || !!state.exportStatus}
          busy={!!state.exportStatus}
          title={t('Guardar como Word (.docx): el documento compilado, con su formato, índices, fórmulas, tablas y referencias', 'Save as Word (.docx): the compiled document, with its formatting, contents, equations, tables and references')}
          onClick={() => saveActiveAsWord()} />
      </RibbonGroup>

      <RibbonGroup id="format" icon={icons.bold} label={t('Formato', 'Format')}>
        <div class="ribbon-btn-stack">
          <div class="ribbon-btn-row">
            <RibbonButton icon={icons.bold} title={t('Negrita', 'Bold') + '  \\textbf{…}'} onClick={() => wrap('\\textbf{', '}')} />
            <RibbonButton icon={icons.italic} title={t('Cursiva', 'Italic') + '  \\emph{…}'} onClick={() => wrap('\\emph{', '}')} />
            <RibbonButton icon={icons.underline} title={t('Subrayado', 'Underline') + '  \\underline{…}'} onClick={() => wrap('\\underline{', '}')} />
            <RibbonButton icon={icons.strike} title={t('Tachado', 'Strikethrough') + '  \\sout{…} (ulem)'} onClick={() => wrap('\\sout{', '}')} />
          </div>
          <div class="ribbon-btn-row">
            <RibbonButton icon={icons.sub} title={t('Subíndice', 'Subscript') + '  \\textsubscript{…}'} onClick={() => wrap('\\textsubscript{', '}')} />
            <RibbonButton icon={icons.sup} title={t('Superíndice', 'Superscript') + '  \\textsuperscript{…}'} onClick={() => wrap('\\textsuperscript{', '}')} />
            <RibbonDropdown compact label="Aa" title={t('Cambiar mayúsculas/minúsculas', 'Change case')} items={CASE_OPTIONS()} onPick={(it) => changeCase(it.mode)} />
          </div>
        </div>
      </RibbonGroup>

      <RibbonGroup id="paragraph" icon={icons.alignLeft} label={t('Párrafo', 'Paragraph')}>
        <div class="ribbon-btn-stack">
          <div class="ribbon-btn-row">
            <RibbonButton icon={icons.alignLeft} title={t('Alinear a la izquierda', 'Align left')} onClick={() => runSnippet(ALIGN()[0])} />
            <RibbonButton icon={icons.alignCenter} title={t('Centrar', 'Center')} onClick={() => runSnippet(ALIGN()[1])} />
            <RibbonButton icon={icons.alignRight} title={t('Alinear a la derecha', 'Align right')} onClick={() => runSnippet(ALIGN()[2])} />
          </div>
          <div class="ribbon-btn-row">
            <RibbonButton icon={icons.bullets} title={t('Lista de viñetas', 'Bulleted list')} onClick={() => runSnippet(LISTS()[0])} />
            <RibbonButton icon={icons.numbered} title={t('Lista numerada', 'Numbered list')} onClick={() => runSnippet(LISTS()[1])} />
            <RibbonDropdown compact label={t('Listas', 'Lists')} title={t('Listas y elementos', 'Lists and items')} items={LISTS()} onPick={runSnippet} />
            <RibbonDropdown compact label={t('Entorno', 'Environ.')}
              title={t('Envolver la selección en un entorno \\begin…\\end', 'Wrap the selection in a \\begin…\\end environment')}
              items={WRAP_ENVS()} onPick={onWrapEnv} />
          </div>
        </div>
      </RibbonGroup>

      <RibbonGroup id="insert" icon={icons.image} medium="rows" label={t('Insertar', 'Insert')}>
        {/* Both insert into the open document: with none, the assistant had
            nowhere to put its LaTeX and stayed on screen doing nothing. */}
        <RibbonButton icon={icons.table} label={t('Tabla', 'Table')} disabled={!hasDoc()} title={t('Asistente de tabla', 'Table wizard')} onClick={openTableWizard} />
        <RibbonButton icon={icons.image} label={t('Imagen', 'Image')} disabled={!hasDoc()} title={t('Insertar imagen / figura', 'Insert image / figure')} onClick={() => openFigureWizard()} />
        <RibbonButton icon={icons.attach} label={t('Archivo', 'File')} disabled={!hasDoc()}
          title={t('Insertar archivo: Excel, CSV, Jupyter, Python, PDF, imagen, LaTeX… (también puedes arrastrarlo al editor)', 'Insert file: Excel, CSV, Jupyter, Python, PDF, image, LaTeX… (you can also drag it onto the editor)')}
          onClick={() => openInsertFile()} />
      </RibbonGroup>

      <RibbonGroup id="table" icon={icons.table} label={t('Tabla', 'Table')}>
        <div class="ribbon-btn-stack">
          <div class="ribbon-btn-row">
            <RibbonButton icon={icons.tblAddRow} title={t('Añadir fila', 'Add row')} onClick={tblAddRow} />
            <RibbonButton icon={icons.tblAddCol} title={t('Añadir columna', 'Add column')} onClick={tblAddCol} />
            <RibbonButton icon={icons.tblHline} title={t('Línea horizontal', 'Horizontal line') + ' (\\hline)'} onClick={tblHline} />
            <RibbonButton icon={icons.tblFormat} title={t('Alinear la tabla en el código: cada & bajo el de arriba (Mayús+Alt+F)', 'Line the table up in the code: each & under the one above (Shift+Alt+F)')} onClick={tblFormat} />
          </div>
          <div class="ribbon-btn-row">
            <RibbonButton icon={icons.tblDelRow} title={t('Eliminar fila', 'Delete row')} onClick={tblDelRow} />
            <RibbonButton icon={icons.tblDelCol} title={t('Eliminar columna', 'Delete column')} onClick={tblDelCol} />
            <RibbonButton icon={icons.tblAlign} title={t('Alinear columna (elige l/c/r en el menú de al lado)', 'Align column (choose l/c/r in the adjacent menu)')} onClick={() => tblAlign('c')} />
          </div>
        </div>
        <div class="ribbon-dd-row">
          <RibbonDropdown compact label={t('Alinear', 'Align')} title={t('Alinear la columna actual (izquierda/centro/derecha)', 'Align the current column (left/center/right)')}
            items={COL_ALIGN()} onPick={(it) => tblAlign(it.a)} />
        </div>
      </RibbonGroup>

      <Show when={general.aiConnector !== false}>
        <RibbonGroup id="ai" icon={icons.ai} label={t('IA', 'AI')}>
          <RibbonButton icon={icons.ai} label={t('Conectar IA', 'Connect AI')}
            title={t('Elige Claude, ChatGPT (Codex) o un modelo local y pulsa un botón: Pyx se configura y lo abre. La IA edita tus documentos a la vez que tú, con su cursor a la vista (Ctrl+Alt+M)', 'Pick Claude, ChatGPT (Codex) or a local model and press one button: Pyx sets itself up and opens it. The AI edits your documents while you do, with its cursor in sight (Ctrl+Alt+M)')}
            onClick={() => import('../../AiDialog.jsx').then((m) => m.openAiDialog())} />
          <RibbonButton icon={icons.chat} label={t('Chat', 'Chat')}
            title={t('Chat con un modelo local (Ollama, LM Studio, Jan…) dentro de Pyx (Ctrl+Alt+A)', 'Chat with a local model (Ollama, LM Studio, Jan…) inside Pyx (Ctrl+Alt+A)')}
            onClick={() => { state.sidePanelHidden = false; state.sidePanelTab = state.sidePanelTab === 'ai' ? null : 'ai'; }} />
        </RibbonGroup>
      </Show>

      <RibbonGroup id="structure" icon={icons.section} label={t('Estructura', 'Structure')}>
        <div class="ribbon-dd-stack">
          <RibbonDropdown caption={t('Sección', 'Section')} title={t('Estructura del documento', 'Document structure')} items={STRUCTURE()} onPick={runSnippet} />
          <RibbonDropdown caption={t('Etiqueta', 'Label')} title={t('Etiquetas y referencias', 'Labels and references')} items={LABELS()} onPick={runSnippet} />
          <RibbonDropdown caption={t('Tamaño', 'Size')} title={t('Tamaño de letra', 'Font size')} items={FONT_SIZES()} onPick={runSnippet} />
        </div>
      </RibbonGroup>
    </>
  );
}
