// The Settings dialog's options, as data: categories, and every plain option with its control.
import { gv, setGeneral, forgetSession } from '../stores/settingsStore.js';
import { broadcastSpellRefresh, setMinimapEnabled, applyEditorSettings } from '../../editor/setup.js';
import { spellLang, setSpellLang, silencedCount, clearSilenced } from '../../editor/spellcheck.js';
import { setFit, setZoom, setLoupeZoom } from '../../pdf/preview.js';
import { setInvert } from '../stores/previewStore.js';
import { state } from '../../core/state.js';
import { t as tr, lang, setLang } from '../../core/i18n.js';
import { openDictionaryFile } from './ConfigDialog.jsx';

// Which mouse button drags the PDF (Configuración → Visor PDF, and also under
// Atajos de teclado, where people look for it). 'right' is the original
// behaviour: right button AND wheel button.
export const PAN_OPTS = () => [
  ['right', tr('El botón derecho o la rueda (los dos)', 'The right button or the wheel (both)')],
  ['right-only', tr('Solo el botón derecho', 'Only the right button')],
  ['middle', tr('Solo la rueda (botón central)', 'Only the wheel (middle button)')],
];

export const CATEGORIES = () => [
  { id: 'general', label: 'General' },
  { id: 'editor', label: tr('Editor', 'Editor') },
  { id: 'complete', label: tr('Autocompletado', 'Completion') },
  { id: 'syntax', label: tr('Resaltado de sintaxis', 'Syntax highlighting') },
  { id: 'cells', label: tr('Celdas Python', 'Python cells') },
  { id: 'compile', label: tr('Compilación', 'Compilation') },
  { id: 'pdf', label: tr('Visor PDF', 'PDF viewer') },
  { id: 'lang', label: tr('Comprobación del lenguaje', 'Language checking') },
  { id: 'keys', label: tr('Atajos de teclado', 'Keyboard shortcuts') },
];

// Categories whose contents are hand-built (token table, shortcut table): they
// have no searchable option rows.
export const CUSTOM_CATS = ['syntax', 'keys'];

// Fallback list until the OS font enumeration resolves.
export const FALLBACK_FONTS = ['Cascadia Code', 'Consolas', 'Courier New', 'Fira Code', 'JetBrains Mono', 'Lucida Console'];

// File encodings (UTF-8 is the modern default and what xelatex expects). The
// values are stable identifiers, not translated.
const ENCODINGS = ['UTF-8', 'UTF-8 con BOM', 'ISO-8859-1 (Latin-1)', 'Windows-1252', 'US-ASCII'];

/* Every plain option, as data.
 *
 * Declaring the rows instead of writing them by hand is what makes the search
 * box at the top possible: one list to filter, and a hit can be shown with its
 * own control no matter which category it lives in.
 *
 *   cat    — category id (the left rail)
 *   sec    — [es, en] section heading inside the category
 *   key    — general-settings key (default get/set); omit with custom get/set
 *   type   — check | select | range | number | text | custom
 *   after  — extra work once the value changed (reconfigure CodeMirror, …)
 */
const EDIT = () => applyEditorSettings();

export const FIELDS = () => [
  /* ---------------- General ---------------- */
  {
    cat: 'general', sec: ['Actualizaciones automáticas', 'Automatic updates'], key: 'autoUpdate', type: 'check',
    label: 'Actualizar automáticamente', en: 'Update automatically',
    hint: ['Pyx busca versiones nuevas al arrancar y cada 30 minutos, las descarga y comprueba en segundo plano y las instala al cerrarse (o al pulsar «Reiniciar para actualizar» en la barra de estado).',
      'Pyx looks for new versions at start-up and every 30 minutes, downloads and verifies them in the background and installs them when it closes (or when you click «Restart to update» in the status bar).'],
  },
  {
    cat: 'general', sec: ['Actualizaciones automáticas', 'Automatic updates'], key: 'autoInstall', type: 'check',
    label: 'Instalarla sola en cuanto esté lista', en: 'Install it by itself as soon as it is ready',
    hint: ['Sin preguntar: cuando la versión nueva está descargada y comprobada, Pyx se cierra, la instala y vuelve a abrirse con las mismas pestañas. Solo lo hace con todo guardado, sin compilar ni ejecutar nada y tras un minuto sin escribir; si no, la instala al cerrar.',
      'Without asking: when the new version is downloaded and verified, Pyx closes, installs it and reopens with the same tabs. Only with everything saved, nothing compiling or running and after a minute without typing; otherwise it installs on close.'],
    after: () => import('../../core/updates.js').then((m) => m.selfInstallChanged()),
  },
  {
    cat: 'general', sec: ['Actualizaciones automáticas', 'Automatic updates'], key: 'updateChannel', type: 'select',
    label: 'Versiones que recibir', en: 'Versions to receive',
    opts: () => [
      ['auto', tr('Automático (de prueba si tienes una de prueba)', 'Automatic (test ones if you have a test one)')],
      ['stable', tr('Solo estables', 'Stable only')],
      ['beta', tr('También las de prueba', 'Test versions too')],
    ],
    hint: ['Las versiones de prueba (pre-lanzamientos) traen lo último antes de que sea estable.',
      'Test versions (pre-releases) bring the latest work before it is stable.'],
  },
  {
    cat: 'general', sec: ['Idioma', 'Language'], type: 'select',
    label: 'Idioma de la interfaz', en: 'Interface language',
    get: () => lang(), set: (v) => setLang(v),
    opts: [['es', 'Español'], ['en', 'English']],
  },
  {
    cat: 'general', sec: ['Tema', 'Theme'], type: 'custom', custom: 'theme',
    label: 'Tema de la aplicación', en: 'Application theme',
  },
  {
    cat: 'general', sec: ['Sesión', 'Session'], key: 'restoreSession', type: 'select',
    label: 'Al abrir Pyx', en: 'When Pyx opens',
    opts: [
      ['yes', tr('Continuar donde lo dejé', 'Continue where I left off')],
      ['no', tr('Empezar de cero', 'Start from scratch')],
    ],
    get: () => (gv('restoreSession') ? 'yes' : 'no'),
    set: (v) => { setGeneral({ restoreSession: v === 'yes' }); if (v === 'no') forgetSession(); },
    hint: ['Continuar vuelve a abrir la carpeta y los documentos de la última vez. Empezar de cero los olvida al cerrar: Pyx se abre siempre vacío. Un archivo abierto con doble clic se abre en los dos casos.',
      'Continue reopens the folder and the documents of the last time. Start from scratch forgets them on closing: Pyx always opens empty. A file opened with a double click opens either way.'],
  },
  {
    cat: 'general', sec: ['Sesión', 'Session'], key: 'autosave', type: 'check',
    label: 'Autoguardado del documento activo', en: 'Autosave the active document',
  },
  {
    cat: 'general', sec: ['Sesión', 'Session'], key: 'autosaveMin', type: 'range',
    label: 'Intervalo de autoguardado', en: 'Autosave interval',
    // Dead while autosave is off: the slider moved and the number changed, but
    // nothing was ever going to use it.
    when: () => gv('autosave') === true,
    min: 1, max: 30, step: 1, unit: (v) => `${v} min`,
    hint: ['Solo se guardan los documentos que ya tienen archivo en el disco: el autoguardado nunca abre el diálogo «Guardar como».',
      'Only documents that already have a file on disk are saved: autosave never opens a "Save as" dialog.'],
  },
  {
    cat: 'general', sec: ['Interfaz', 'Interface'], key: 'tabWidth', type: 'range',
    label: 'Ancho de las pestañas de los documentos', en: 'Width of the document tabs',
    min: 70, max: 260, step: 2, unit: (v) => `${v} px`,
    after: (v) => document.documentElement.style.setProperty('--doc-tab-w', `${+v || 132}px`),
    hint: ['El ancho de cada pestaña mientras caben todas; con muchos documentos abiertos se estrechan solas antes de que la barra empiece a desplazarse.',
      'The width of each tab while they all fit; with many documents open they narrow by themselves before the strip starts to scroll.'],
  },
  {
    cat: 'general', sec: ['Interfaz', 'Interface'], key: 'ledAlways', type: 'check',
    label: 'Mostrar siempre el indicador de compilación junto a las pestañas',
    en: 'Always show the compile indicator next to the tabs',
    hint: ['Un punto de color al final de las pestañas: gris sin compilar, azul intermitente compilando, amarillo ejecutando Python, verde correcto, ámbar con avisos, rojo con error. Un clic lleva al primer error (o abre el registro) y el clic derecho permite detener la compilación. En modo zen se muestra siempre, porque allí no hay cinta ni barra de estado.',
      'A coloured dot at the end of the tabs: grey not compiled, blinking blue compiling, yellow running Python, green fine, amber with warnings, red on error. A click goes to the first error (or opens the log) and a right-click can stop the compile. In zen mode it is always shown, since there is no ribbon or status bar there.'],
  },

  {
    cat: 'general', sec: ['Inteligencia artificial', 'Artificial intelligence'], key: 'aiConnector', type: 'check',
    label: 'Mostrar el conector de IA', en: 'Show the AI connector',
    after: (v) => import('../../ai/connector.js').then((m) => m.connectorChanged(v !== false)),
    hint: ['El grupo «IA» de Inicio (Conectar IA y Chat), el panel de chat, sus atajos y la palabra en la paleta de comandos. Desactivado, todo eso desaparece y el servidor que usan Claude, ChatGPT y las demás apps se apaga: ninguna IA puede entrar en Pyx.',
      'The «AI» group in Home (Connect AI and Chat), the chat panel, its shortcuts and its entries in the command palette. Off, all of that disappears and the server Claude, ChatGPT and the other apps use is switched off: no AI can get into Pyx.'],
  },

  /* ---------------- Editor ---------------- */
  // The font picker is a searchable list, not a plain control: the dialog
  // renders it itself (see `custom`), but it is declared here so it keeps its
  // place in the section and turns up in the option search like the rest.
  {
    cat: 'editor', sec: ['Tipografía', 'Typography'], type: 'custom', custom: 'font',
    label: 'Familia de tipo de letra', en: 'Font family',
  },
  {
    cat: 'editor', sec: ['Tipografía', 'Typography'], key: 'fontSize', type: 'range',
    label: 'Tamaño de fuente', en: 'Font size',
    min: 8, max: 28, step: 0.5, unit: (v) => `${v} px`,
  },
  {
    cat: 'editor', sec: ['Tipografía', 'Typography'], key: 'lineHeight', type: 'range',
    label: 'Interlineado', en: 'Line spacing',
    min: 1, max: 2.4, step: 0.05, unit: (v) => `${Math.round(v * 100)} %`,
  },
  {
    cat: 'editor', sec: ['Tipografía', 'Typography'], key: 'boldCursor', type: 'check',
    label: 'Cursor grueso', en: 'Bold cursor',
  },
  {
    cat: 'editor', sec: ['Presentación', 'Appearance'], key: 'lineNumbers', type: 'check',
    label: 'Números de línea', en: 'Line numbers',
  },
  {
    cat: 'editor', sec: ['Presentación', 'Appearance'], key: 'folding', type: 'check',
    label: 'Plegado de bloques (\\begin/\\end, secciones)', en: 'Block folding (\\begin/\\end, sections)',
  },
  {
    cat: 'editor', sec: ['Presentación', 'Appearance'], key: 'minimap', type: 'check',
    label: 'Minimapa (estilo VSCode)', en: 'Minimap (VSCode-style)',
    after: (v) => setMinimapEnabled(v),
  },
  {
    cat: 'editor', sec: ['Presentación', 'Appearance'], key: 'indentGuidesOn', type: 'check',
    label: 'Guías de indentación', en: 'Indent guides', after: EDIT,
  },
  {
    cat: 'editor', sec: ['Presentación', 'Appearance'], key: 'activeLine', type: 'check',
    label: 'Resaltar la línea actual', en: 'Highlight the current line', after: EDIT,
  },
  {
    cat: 'editor', sec: ['Presentación', 'Appearance'], key: 'selectionMatches', type: 'check',
    label: 'Resaltar las demás apariciones de lo seleccionado', en: 'Highlight other occurrences of the selection',
    after: EDIT,
  },
  {
    cat: 'editor', sec: ['Presentación', 'Appearance'], key: 'wrapColumn', type: 'range',
    label: 'Regla de margen en la columna', en: 'Margin ruler at column',
    min: 0, max: 200, step: 5,
    unit: (v) => (+v ? String(v) : tr('sin regla', 'off')), after: EDIT,
  },
  {
    cat: 'editor', sec: ['Carteles al pasar el ratón', 'Hover boxes'], key: 'hoverMode', type: 'select',
    label: 'Mostrar los carteles', en: 'Show the boxes',
    opts: () => [
      ['auto', tr('Al detener el ratón sobre el texto', 'When the mouse rests on the text')],
      ['ctrl', tr('Solo con Ctrl pulsado', 'Only with Ctrl held')],
      ['off', tr('Nunca', 'Never')],
    ],
    hint: ['Errores, fórmulas, valores de \\celda y \\py, ayuda de Python. Nunca salen mientras escribes, se cierran con cualquier tecla y se abren hacia el lado contrario a la línea en la que escribes.',
      'Problems, formulas, values of \\celda and \\py, Python help. They never come while you type, close with any key and open on the side away from the line you are writing.'],
  },
  {
    cat: 'editor', sec: ['Carteles al pasar el ratón', 'Hover boxes'], key: 'hoverDelay', type: 'range',
    label: 'Espera antes de mostrarlos', en: 'Wait before showing them',
    min: 200, max: 2000, step: 100, unit: (v) => `${v} ms`,
    hint: ['Cuánto tiempo debe quedarse quieto el ratón. Se aplica a las pestañas que abras después.', 'How long the mouse must rest. Applies to the tabs opened afterwards.'],
  },
  {
    cat: 'editor', sec: ['Ayudas de LaTeX', 'LaTeX helpers'], key: 'mathHover', type: 'check',
    label: 'Vista previa de la fórmula al pasar el ratón', en: 'Formula preview on hover',
    hint: ['Como en TeXstudio, pero con cada \\py{} ya sustituido por su valor: ves la fórmula tal como saldrá en el PDF.',
      'Like TeXstudio, but with every \\py{} already replaced by its value: you see the formula as it will print.'],
  },
  {
    cat: 'editor', sec: ['Ayudas de LaTeX', 'LaTeX helpers'], key: 'envRename', type: 'check',
    label: 'Al renombrar \\begin{…}, renombrar también su \\end{…}', en: 'Renaming \\begin{…} renames its \\end{…}',
  },
  {
    cat: 'editor', sec: ['Ayudas de LaTeX', 'LaTeX helpers'], key: 'logMarkers', type: 'check',
    label: 'Subrayar en el editor los errores de la última compilación', en: 'Underline the last compile\'s errors in the editor',
    hint: ['F8 / Mayús+F8 saltan al siguiente / anterior problema; Ctrl+Mayús+M abre la lista. Ctrl+clic en un \\ref{…} lleva a su \\label.',
      'F8 / Shift+F8 jump to the next / previous problem; Ctrl+Shift+M opens the list. Ctrl+click a \\ref{…} to go to its \\label.'],
  },
  {
    cat: 'editor', sec: ['Escritura', 'Typing'], key: 'tabSize', type: 'range',
    label: 'Ancho de tabulación', en: 'Tab width',
    min: 1, max: 12, step: 1, unit: (v) => tr(`${v} espacios`, `${v} spaces`), after: EDIT,
  },
  {
    cat: 'editor', sec: ['Escritura', 'Typing'], key: 'indentWithSpaces', type: 'check',
    label: 'Indentar con espacios (en vez de tabuladores)', en: 'Indent with spaces (instead of tabs)',
    after: EDIT,
  },
  {
    cat: 'editor', sec: ['Escritura', 'Typing'], key: 'autoIndent', type: 'check',
    label: 'Indentación automática', en: 'Automatic indentation', after: EDIT,
  },
  {
    cat: 'editor', sec: ['Escritura', 'Typing'], key: 'lineWrap', type: 'check',
    label: 'Ajuste de línea', en: 'Line wrapping', after: EDIT,
    hint: ['Sin ajuste, las líneas largas se salen a la derecha y el editor se desplaza en horizontal, como en TeXstudio.',
      'Without wrapping, long lines run off to the right and the editor scrolls horizontally, as in TeXstudio.'],
  },
  {
    cat: 'editor', sec: ['Escritura', 'Typing'], key: 'renderSymbols', type: 'check',
    label: 'Mostrar los comandos de símbolo como el símbolo (\\textordfeminine → ª)', en: 'Show symbol commands as the symbol (\\textordfeminine → ª)', after: EDIT,
    hint: ['El comando vuelve a verse en cuanto el cursor lo toca; el texto del documento no cambia. También dibuja tus símbolos creados desde un SVG.',
      'The command shows again as soon as the cursor touches it; the document\'s text does not change. It also draws your symbols made from an SVG.'],
  },
  {
    cat: 'editor', sec: ['Escritura', 'Typing'], key: 'matchBrackets', type: 'check',
    label: 'Emparejar paréntesis y llaves', en: 'Parentheses matching', after: EDIT,
  },
  {
    cat: 'editor', sec: ['Escritura', 'Typing'], key: 'closeBrackets', type: 'check',
    label: 'Cerrar paréntesis y llaves automáticamente', en: 'Parentheses completion', after: EDIT,
  },
  {
    cat: 'editor', sec: ['Espacios en blanco', 'Whitespace'], key: 'showWhitespace', type: 'check',
    label: 'Mostrar los espacios en blanco', en: 'Show whitespace', after: EDIT,
  },
  {
    cat: 'editor', sec: ['Espacios en blanco', 'Whitespace'], key: 'showTrailingWs', type: 'check',
    label: 'Marcar los espacios al final de la línea', en: 'Mark trailing whitespace', after: EDIT,
  },
  {
    cat: 'editor', sec: ['Espacios en blanco', 'Whitespace'], key: 'trimOnSave', type: 'check',
    label: 'Eliminar los espacios finales al guardar', en: 'Remove trailing whitespace on save',
  },
  {
    cat: 'editor', sec: ['Pegar tablas (Excel, Calc, web)', 'Pasting tables (Excel, Calc, web)'], key: 'pasteTableRules', type: 'select',
    label: 'Líneas de la tabla pegada', en: 'Rules of the pasted table',
    opts: () => [
      ['auto', tr('Automático (booktabs si el proyecto lo carga)', 'Automatic (booktabs if the project loads it)')],
      ['booktabs', 'booktabs (\\toprule, \\midrule, \\bottomrule)'],
      ['hline', '\\hline'],
      ['none', tr('Sin líneas', 'No rules')],
    ],
    hint: ['Copia celdas en Excel, LibreOffice Calc o Google Sheets (o una tabla de una web o de Word) y pégalas en el documento: Pyx reconoce filas y columnas y escribe el tabular, con los números alineados a la derecha, las celdas combinadas como \\multicolumn, las negritas como \\textbf y los caracteres especiales escapados. Ctrl+Z devuelve el texto tal como se copió. «Automático» mira el preámbulo del documento raíz; si booktabs se carga desde un .sty propio, elígelo aquí.',
      'Copy cells in Excel, LibreOffice Calc or Google Sheets (or a table from a web page or Word) and paste them into the document: Pyx recognises rows and columns and writes the tabular, with numbers right-aligned, merged cells as \\multicolumn, bold as \\textbf and special characters escaped. Ctrl+Z gives back the text as copied. "Automatic" looks at the root document\'s preamble; if booktabs is loaded from your own .sty, choose it here.'],
  },
  {
    cat: 'editor', sec: ['Pegar tablas (Excel, Calc, web)', 'Pasting tables (Excel, Calc, web)'], key: 'pasteTableFloat', type: 'check',
    label: 'Envolverla en un entorno table con \\caption y \\label', en: 'Wrap it in a table environment with \\caption and \\label',
    hint: ['El cursor queda dentro de \\caption{} para escribir el título. Desactivado, se pega solo el tabular.',
      'The caret is left inside \\caption{} for the title. Off, only the tabular is pasted.'],
  },
  {
    cat: 'editor', sec: ['Pegar imágenes', 'Pasting pictures'], key: 'pasteImageDir', type: 'text',
    label: 'Carpeta de las imágenes pegadas', en: 'Folder for pasted pictures', placeholder: 'imagenes',
    hint: ['Relativa a la carpeta del documento raíz (por ejemplo «imagenes» o «../999. Recursos/2. Imagenes»). La imagen se guarda ahí como captura-fecha-hora.png y se inserta su figura con la ruta relativa.',
      'Relative to the root document\'s folder (for example "imagenes" or "../999. Recursos/2. Imagenes"). The picture is saved there as captura-date-time.png and its figure is inserted with the relative path.'],
  },
  {
    cat: 'editor', sec: ['Desplazamiento', 'Scrolling'], key: 'cursorMargin', type: 'range',
    label: 'Líneas visibles por encima y por debajo del cursor', en: 'Cursor surrounding lines',
    min: 0, max: 20, step: 1, unit: (v) => (+v ? tr(`${v} líneas`, `${v} lines`) : '0'), after: EDIT,
  },
  {
    cat: 'editor', sec: ['Desplazamiento', 'Scrolling'], key: 'wheelZoom', type: 'check',
    label: 'Zoom con Ctrl + rueda del ratón', en: 'Ctrl + mouse wheel zoom',
  },
  {
    cat: 'editor', sec: ['Desplazamiento', 'Scrolling'], key: 'smoothScroll', type: 'check',
    label: 'Desplazamiento suave', en: 'Smooth scrolling',
  },

  /* ---------------- Autocompletado ---------------- */
  {
    cat: 'complete', sec: ['Autocompletado', 'Completion'], key: 'completion', type: 'check',
    label: 'Activar el autocompletado', en: 'Enable completion', after: EDIT,
    hint: ['Comandos LaTeX, entornos, etiquetas de \\ref, claves de \\cite y nombres de Python dentro de las celdas.',
      'LaTeX commands, environments, \\ref labels, \\cite keys and Python names inside the cells.'],
  },
  {
    cat: 'complete', sec: ['Autocompletado', 'Completion'], key: 'completionOnTyping', type: 'check',
    label: 'Sugerir mientras se escribe', en: 'Suggest while typing', after: EDIT,
    hint: ['Desactivado, las sugerencias solo aparecen al pulsar Ctrl+Espacio.',
      'When off, suggestions only appear on Ctrl+Space.'],
  },
  {
    cat: 'complete', sec: ['Autocompletado', 'Completion'], key: 'argLists', type: 'check',
    label: 'Abrir la lista al escribir la llave', en: 'Open the list on typing the brace',
    hint: ['Como VS Code: \\ref{ ofrece las etiquetas del proyecto con lo que etiquetan; \\input{, \\includegraphics{ o \\hoja{ las carpetas y archivos; \\hoja[ las hojas del libro; \\begin{, \\usepackage{ y \\textcolor{ sus listas.',
      'As in VS Code: \\ref{ offers the project\'s labels with what they label; \\input{, \\includegraphics{ or \\hoja{ the folders and files; \\hoja[ the workbook\'s sheets; \\begin{, \\usepackage{ and \\textcolor{ their lists.'],
  },
  {
    cat: 'complete', sec: ['Autocompletado', 'Completion'], key: 'valueHover', type: 'check',
    label: 'Ver el valor de \\celda y \\py al pasar el ratón', en: 'Show the value of \\celda and \\py on hover',
    hint: ['Una ventana con lo que se imprimirá: un rango como tabla, las celdas vacías o con error en naranja.',
      'A window with what will be printed: a range as a table, empty or error cells in orange.'],
  },
  {
    cat: 'complete', sec: ['Autocompletado', 'Completion'], key: 'completionCaseSensitive', type: 'check',
    label: 'Distinguir mayúsculas y minúsculas', en: 'Case sensitive', after: EDIT,
  },
  {
    cat: 'complete', sec: ['Autocompletado', 'Completion'], key: 'completionSelectFirst', type: 'check',
    label: 'Seleccionar la primera sugerencia', en: 'Select the first suggestion', after: EDIT,
  },
  {
    cat: 'complete', sec: ['Autocompletado', 'Completion'], key: 'completionIcons', type: 'check',
    label: 'Mostrar el icono del tipo de cada sugerencia', en: 'Show the type icon of each suggestion',
    after: EDIT,
  },

  /* ---------------- Resaltado de sintaxis ---------------- */
  {
    cat: 'syntax', sec: ['Paleta', 'Palette'], key: 'pyPalette', type: 'select',
    label: 'Paleta de Python', en: 'Python palette',
    opts: [
      ['classic', tr('VS Code clásico (Dark+ / Light+)', 'Classic VS Code (Dark+ / Light+)')],
      ['2026', tr('VS Code 2026 (el de fábrica actual)', 'VS Code 2026 (the current factory theme)')],
    ],
    hint: ['VS Code 1.138 cambió su tema de fábrica; la clásica es la que lleva estable desde 2015. Los colores que ajustes abajo se aplican encima de la paleta elegida.',
      'VS Code 1.138 changed its factory theme; the classic one has been stable since 2015. The colors you tune below apply on top of the chosen palette.'],
  },

  /* ---------------- Celdas Python ---------------- */
  {
    cat: 'cells', sec: ['Ejecución', 'Execution'], key: 'pyGhost', type: 'check',
    label: 'Mostrar el valor en vivo después de cada \\py{}', en: 'Show the live value after each \\py{}',
    after: EDIT,
    hint: ['Estilo Mathcad: el resultado aparece atenuado junto a la expresión, sin tocar el documento.',
      'Mathcad-style: the result appears greyed next to the expression, without touching the document.'],
  },
  {
    cat: 'cells', sec: ['Ejecución', 'Execution'], key: 'reactiveCells', type: 'check',
    label: 'Ejecución reactiva: al ejecutar una celda, ejecutar también las que dependen de ella',
    en: 'Reactive execution: running a cell also runs the cells that depend on it',
    hint: ['Como marimo: Pyx sabe qué variables define y usa cada celda. Al ejecutar una (Mayús+Intro) se ejecutan también las que usan lo que ha cambiado, y solo esas. Desactivado, se ejecuta solo esa celda (como en Jupyter) y las que dependen de ella se marcan como desactualizadas. La compilación siempre ejecuta únicamente lo necesario.',
      'Like marimo: Pyx knows which variables each cell defines and uses. Running one (Shift+Enter) also runs the cells that use what changed, and only those. Off, only that cell runs (as in Jupyter) and the ones that depend on it are marked out of date. Compiling always runs only what is needed.'],
  },
  {
    cat: 'cells', sec: ['Ejecución', 'Execution'], key: 'cellTimeout', type: 'range',
    label: 'Tiempo máximo por celda de Python', en: 'Time limit per Python cell',
    min: 0, max: 900, step: 15, unit: (v) => (v ? `${v} s` : '—'),
    hint: ['0 = sin límite (una simulación larga no es un cuelgue: el estado dice que Python está ejecutando y «Detener» la para). Con un límite, la celda que lo supera se interrumpe sola y la compilación sigue con el aviso.',
      '0 = no limit (a long simulation is not a hang: the status says Python is running and "Stop" stops it). With a limit, a cell that exceeds it is interrupted and the compile goes on with the warning.'],
  },
  {
    cat: 'cells', sec: ['Resultados', 'Results'], key: 'saveOutputs', type: 'check',
    label: 'Guardar los resultados dentro del documento', en: 'Store results inside the document',
    hint: ['Los resultados viajan dentro del .pltx: al reabrir el informe se ven los números, las tablas y las figuras sin volver a ejecutar nada (ni hace falta Python). Un resultado cuya celda haya cambiado se descarta y la celda se marca como desactualizada.',
      'Results travel inside the .pltx: reopening the report shows its numbers, tables and figures without re-running anything (Python is not even needed). A result whose cell has changed is discarded and the cell is marked out of date.'],
  },
  {
    cat: 'cells', sec: ['Preparación', 'Setup'], key: 'setupNeverAsk', type: 'check',
    label: 'No ofrecer preparar Python y LaTeX al arrancar', en: 'Do not offer to set up Python and LaTeX on start',
    hint: ['Cuando falta Python, LaTeX o una librería que el documento importa, Pyx ofrece instalarlos en su propia carpeta. Marca esto si prefieres ocuparte tú (es lo mismo que «No volver a preguntar» en ese diálogo).',
      'When Python, LaTeX or a library the document imports is missing, Pyx offers to install them in its own folder. Tick this to take care of it yourself (the same as "Do not ask again" in that dialog).'],
  },

  /* ---------------- Compilación ---------------- */
  {
    cat: 'compile', sec: ['Compilación en vivo', 'Live compilation'], type: 'check',
    label: 'Compilar al escribir', en: 'Compile on type',
    get: () => state.liveCompile,
    set: (v) => { state.liveCompile = v; setGeneral({ liveCompile: v }); },
  },
  {
    cat: 'compile', sec: ['Compilación en vivo', 'Live compilation'], key: 'liveDelay', type: 'range',
    label: 'Retardo del compilado en vivo', en: 'Live-compile delay',
    min: 400, max: 3000, step: 100, unit: (v) => `${(v / 1000).toFixed(1)} s`,
    hint: ['Lo que Pyx espera, tras la última pulsación, antes de compilar. Si el motor LaTeX tarda más que eso, espera lo que tardó la última vez (10 s como mucho): nunca se queda sin compilar.',
      'How long Pyx waits after the last keystroke before compiling. If the LaTeX engine takes longer than that, it waits as long as the engine took last time (10 s at most): it never stops compiling.'],
  },
  {
    cat: 'compile', sec: ['Motor', 'Engine'], key: 'defaultEngine', type: 'select',
    label: 'Motor LaTeX por defecto', en: 'Default LaTeX engine',
    opts: () => [
      ['', tr('Automático (el primero que haya instalado)', 'Automatic (the first one installed)')],
      ['xelatex', 'XeLaTeX'], ['pdflatex', 'pdfLaTeX'], ['lualatex', 'LuaLaTeX'], ['tectonic', 'Tectonic'],
    ],
    // The status bar shows the new engine at once (not the last compile's).
    after: () => state.documents.forEach((d) => { d.lastEngine = undefined; }),
    hint: ['El motor con el que se compila todo documento que no pida otro. Tiene prioridad, por este orden: el motor elegido para el documento abierto (más abajo), una línea «% !TeX program = pdflatex» en el documento raíz, lo que el documento necesite (órdenes de pdfTeX como \\pdfgentounicode → pdfLaTeX; fontspec o unicode-math → XeLaTeX; \\directlua → LuaLaTeX) y, por último, este. Un motor que no esté instalado se sustituye por uno que sí.',
      'The engine every document compiles with unless it asks for another. In order of priority: the engine chosen for the open document (below), a "% !TeX program = pdflatex" line in the root document, what the document needs (pdfTeX commands such as \\pdfgentounicode → pdfLaTeX; fontspec or unicode-math → XeLaTeX; \\directlua → LuaLaTeX) and, last, this one. An engine that is not installed is replaced by one that is.'],
  },
  {
    cat: 'compile', sec: ['Al guardar', 'On save'], key: 'compileOnSave', type: 'check',
    label: 'Compilar y mostrar el PDF al guardar (Ctrl+S)', en: 'Compile and show the PDF on save (Ctrl+S)',
    hint: ['Desactivado, guardar solo guarda; se compila con «Compilar y ver» o, si está activo, al escribir.',
      'Off, saving only saves; compile with "Compile & view" or, if enabled, as you type.'],
  },
  {
    cat: 'compile', sec: ['El PDF', 'The PDF'], key: 'autoSavePdf', type: 'check',
    label: 'Guardar el PDF junto al documento al compilar', en: 'Save the PDF next to the document on every compile',
    hint: ['Activado, cada compilación que da un PDF lo copia en la carpeta del documento principal con su mismo nombre («Informe.pltx» → «Informe.pdf»), siempre al día. Desactivado (como hasta ahora), el PDF vive en la carpeta de trabajo de Pyx y lo guardas tú cuando quieras con «Guardar una copia del PDF» del visor.',
      'On, every compile that gives a PDF copies it into the main document\'s folder with the same name («Report.pltx» → «Report.pdf»), always up to date. Off (as before), the PDF lives in Pyx\'s working folder and you save it whenever you want with the viewer\'s «Save a copy of the PDF».'],
  },
  {
    cat: 'compile', sec: ['Figuras y tablas', 'Figures and tables'], key: 'floatBarrier', type: 'check',
    label: 'Las figuras y tablas no pasan de su apartado', en: 'Figures and tables never drift past their section',
    hint: ['LaTeX coloca cada figura donde mejor le cabe, y una que no entra en la página puede acabar DESPUÉS del título del apartado siguiente (el texto «se adelanta» a la imagen). Con esto activado, antes de cada \\section, \\subsection y \\subsubsection se colocan todas las figuras y tablas pendientes (paquete placeins, \\FloatBarrier), de modo que el orden del PDF es el del documento. Desactívalo si prefieres el comportamiento estándar de LaTeX.',
      'LaTeX places each figure where it fits best, and one that does not fit on the page can end up AFTER the next section heading (the text "overtakes" the picture). With this on, every pending figure and table is placed before each \\section, \\subsection and \\subsubsection (the placeins package, \\FloatBarrier), so the PDF follows the order of the document. Turn it off for LaTeX\'s standard behaviour.'],
  },
  {
    cat: 'compile', sec: ['Velocidad', 'Speed'], key: 'warmEngine', type: 'check',
    label: 'Tener el preámbulo cargado de antemano (motor precalentado)',
    en: 'Keep the preamble loaded in advance (warm engine)',
    hint: ['Al terminar cada compilación, Pyx deja un motor LaTeX con el preámbulo (paquetes y fuentes) ya procesado, esperando. Si la siguiente compilación tiene el mismo preámbulo, solo se compone el cuerpo: en un informe típico pasa de ~0,7 s a ~0,1 s. Si el preámbulo, un .sty o el motor cambian, se compila de la forma normal. Ocupa algo de memoria mientras espera.',
      'After each compile, Pyx leaves a LaTeX engine with the preamble (packages and fonts) already processed, waiting. If the next compile has the same preamble, only the body is typeset: on a typical report ~0.7 s becomes ~0.1 s. If the preamble, a .sty or the engine changes, it compiles the usual way. Uses some memory while it waits.'],
  },
  {
    cat: 'compile', sec: ['Velocidad', 'Speed'], key: 'pdfCompress', type: 'select',
    label: 'Escritura del PDF (XeLaTeX)', en: 'Writing the PDF (XeLaTeX)',
    opts: () => [
      ['fast', tr('Rápida (recomendado)', 'Fast (recommended)')],
      ['max', tr('Archivo lo más pequeño posible', 'Smallest possible file')],
    ],
    hint: ['XeLaTeX vuelve a comprimir al máximo todo el PDF en cada compilación, figuras incluidas. Con «Rápida» usa una compresión ligera: en un informe real de 18 páginas con ocho figuras, cada pasada baja de 17,3 s a 13,5 s y el PDF solo crece un 3 %. Elige «lo más pequeño posible» si vas a entregar el PDF y cada megabyte cuenta.',
      'XeLaTeX recompresses the whole PDF at the maximum level on every compile, figures included. "Fast" uses light compression: on a real 18-page report with eight figures each pass drops from 17.3 s to 13.5 s and the PDF grows by only 3 %. Choose "smallest possible" if you are handing in the PDF and every megabyte counts.'],
  },
  {
    cat: 'compile', sec: ['Antes de compilar', 'Before compiling'], key: 'latexLint', type: 'check',
    label: 'Subrayar errores de LaTeX mientras escribes', en: 'Underline LaTeX errors as you type',
    hint: ['Como texlab: llaves sin cerrar, \\begin/\\end que no cuadran, etiquetas repetidas, \\ref a etiquetas que no existen y $ sin cerrar. Se ven al escribir, antes de que LaTeX los convierta en un error difícil de localizar.',
      'Like texlab: unclosed braces, mismatched \\begin/\\end, duplicate labels, \\ref to labels that do not exist and unclosed $. They show as you type, before LaTeX turns them into an error that is hard to locate.'],
  },
  {
    cat: 'compile', sec: ['Antes de compilar', 'Before compiling'], key: 'chktex', type: 'check',
    label: 'Avisos de estilo con ChkTeX', en: 'Style warnings with ChkTeX',
    hint: ['ChkTeX (incluido en MiKTeX y TeX Live) revisa la tipografía: espacios antes de la puntuación, \\ldots en vez de «...», espacios irrompibles antes de \\ref… Son muchos avisos, por eso viene desactivado.',
      'ChkTeX (shipped with MiKTeX and TeX Live) checks typography: spaces before punctuation, \\ldots instead of "...", non-breaking spaces before \\ref… They are many, which is why it is off by default.'],
  },
  {
    cat: 'compile', sec: ['Archivos', 'Files'], key: 'encoding', type: 'select',
    label: 'Codificación de los archivos', en: 'File encoding',
    opts: () => ENCODINGS.map((e) => [e, e === 'UTF-8 con BOM' ? tr('UTF-8 con BOM', 'UTF-8 with BOM') : e]),
    // Choosing an encoding here is an explicit request: the documents that
    // are open take it too (docStore keeps a format per document).
    after: () => import('../stores/docStore.js').then((m) => m.applyEncodingSetting()).catch(() => {}),
    hint: ['UTF-8 es la recomendada (y la que espera XeLaTeX). Cada archivo se guarda como se abrió: con su codificación (Pyx detecta UTF-8 y, si no, Windows-1252), su BOM y sus finales de línea (CRLF o LF). Esta opción es la de los documentos nuevos; al cambiarla se aplica también a los que están abiertos.',
      'UTF-8 is recommended (and what XeLaTeX expects). Each file is saved the way it was opened: its encoding (Pyx detects UTF-8 and, failing that, Windows-1252), its BOM and its line endings (CRLF or LF). This option is for new documents; changing it also applies to the ones that are open.'],
  },

  /* ---------------- Visor PDF ---------------- */
  {
    cat: 'pdf', sec: ['Vista', 'View'], type: 'select',
    label: 'Zoom al abrir un PDF', en: 'Zoom when a PDF opens',
    get: () => (gv('pdfFit') === 'none' ? String(gv('pdfZoom') || 1) : gv('pdfFit')),
    set: (v) => {
      const n = parseFloat(v);
      if (Number.isFinite(n)) { setGeneral({ pdfFit: 'none', pdfZoom: n }); setZoom(n); }
      else { setGeneral({ pdfFit: v }); setFit(v); }
    },
    opts: () => [
      ['width', tr('Ajustar al ancho', 'Fit width')],
      ['height', tr('Ajustar al alto', 'Fit height')],
      ['page', tr('Página completa', 'Whole page')],
      ['text', tr('Ajustar al texto', 'Fit text')],
      ['1', '100 %'], ['1.25', '125 %'], ['1.5', '150 %'],
    ],
  },
  {
    cat: 'pdf', sec: ['Vista', 'View'], key: 'pdfLayout', type: 'select',
    label: 'Cómo se ven las páginas', en: 'How pages are shown',
    opts: () => [
      ['continuous', tr('Continuo: una debajo de otra', 'Continuous: one below the other')],
      ['single', tr('Una página a la vez (la rueda pasa de página)', 'One page at a time (the wheel turns the page)')],
      ['spread', tr('Dos páginas: la primera a la izquierda, la siguiente a la derecha', 'Two pages: the first on the left, the next on the right')],
    ],
    hint: ['También desde el botón de páginas de la barra del visor.', 'Also from the pages button of the viewer\'s toolbar.'],
  },
  {
    cat: 'pdf', sec: ['Vista', 'View'], key: 'pdfFollowCursor', type: 'check',
    label: 'El PDF sigue lo que escribes', en: 'The PDF follows what you write',
    hint: ['Tras cada compilación en vivo, si el punto que estás editando no está a la vista, el visor se desplaza hasta él (sin destellos). No lo hace si lo último que tocaste fue el propio PDF.',
      'After each live compile, if the spot you are editing is out of view, the viewer scrolls to it (no flashing). It does not if the last thing you touched was the PDF itself.'],
  },
  {
    cat: 'pdf', sec: ['Vista', 'View'], key: 'pdfInvert', type: 'check',
    label: 'Invertir los colores (modo noche)', en: 'Invert colors (night mode)',
    after: (v) => setInvert(v),
  },
  {
    cat: 'pdf', sec: ['Notas \\todo', '\\todo notes'], key: 'todoLayout', type: 'select',
    label: 'Dónde van las notas al margen (todonotes)', en: 'Where margin notes go (todonotes)',
    opts: () => [
      ['wide', tr('Página más ancha: solo las páginas con notas crecen a la derecha', 'Wider page: only the pages with notes grow to the right')],
      ['margin', tr('En el margen: la página no cambia y las notas se estrechan para caber', 'In the margin: the page does not change and the notes narrow to fit')],
    ],
    after: () => import('../../compile/compiler.js').then((m) => m.compileActive(true)).catch(() => {}),
    hint: ['Como unos apuntes al lado del papel, o dentro de los límites de la página. El botón de notas del visor las muestra u oculta. También se puede fijar en el documento: \\usepackage[disable]{todonotes} las oculta siempre.',
      'Like notes beside the paper, or within the page\'s limits. The viewer\'s notes button shows or hides them. It can also be set in the document: \\usepackage[disable]{todonotes} always hides them.'],
  },
  {
    cat: 'pdf', sec: ['Ratón', 'Mouse'], key: 'pdfPanButton', type: 'select',
    label: 'Mover la página arrastrando con', en: 'Drag the page with',
    opts: () => PAN_OPTS(),
    hint: ['Mantén pulsado ese botón sobre el PDF y arrastra para desplazarte en cualquier dirección. La herramienta «Mover» (la mano) lo hace con el botón izquierdo. Con el botón derecho pulsado, la rueda sigue haciendo zoom.',
      'Hold that button over the PDF and drag to move in any direction. The "Pan" tool (the hand) does it with the left button. With the right button held, the wheel still zooms.'],
  },
  {
    cat: 'pdf', sec: ['Lupa', 'Magnifier'], key: 'loupeZoom', type: 'range',
    label: 'Aumento de la lupa', en: 'Magnifier zoom',
    min: 1.5, max: 16, step: 0.5, unit: (v) => `${(+v).toFixed(1)}×`,
    after: (v) => setLoupeZoom(+v),
  },
  {
    cat: 'pdf', sec: ['Tablas', 'Tables'], key: 'tableEdit', type: 'check',
    label: 'Editar las tablas desde el visor', en: 'Edit tables from the viewer',
    hint: ['Un clic en una celda del PDF abre la barra de la tabla: escribe el texto de la celda, añade o elimina filas y columnas, y alinea a la izquierda, al centro o a la derecha. El código se actualiza solo. Tab pasa a la celda siguiente y, en la última, añade una fila.',
      'A click on a cell of the PDF opens the table bar: type the text of the cell, add or delete rows and columns, and align left, centre or right. The code updates by itself. Tab goes to the next cell and, on the last one, adds a row.'],
  },
  {
    cat: 'pdf', sec: ['Sincronización', 'Synchronization'], key: 'selSyncPdfToCode', type: 'check',
    label: 'Seleccionar en el PDF marca lo mismo en el código', en: 'Selecting in the PDF marks the same in the code',
    hint: ['Al seleccionar una palabra, texto o fórmula en el visor, se selecciona lo equivalente en el editor (usa SyncTeX).',
      'When you select a word, text or formula in the viewer, the equivalent is selected in the editor (uses SyncTeX).'],
  },

  /* ---------------- Comprobación del lenguaje ---------------- */
  {
    cat: 'lang', sec: ['Corrector ortográfico', 'Spell checker'], key: 'spellCheck', type: 'check',
    label: 'Subrayar errores de ortografía (rojo)', en: 'Underline spelling errors (red)',
    after: () => broadcastSpellRefresh(),
  },
  {
    cat: 'lang', sec: ['Corrector ortográfico', 'Spell checker'], type: 'select',
    label: 'Idioma de revisión', en: 'Proofing language',
    get: () => spellLang(),
    set: (v) => {
      broadcastSpellRefresh(); // clear the old language's marks now
      setSpellLang(v).then(broadcastSpellRefresh);
    },
    opts: [['es', 'Español'], ['en', 'English']],
    hint: ['Hunspell, el mismo motor de Word/LibreOffice. Clic derecho sobre una palabra subrayada para ver sugerencias o agregarla a tu diccionario. Solo revisa el texto: los comandos LaTeX, las matemáticas y las celdas Python se ignoran.',
      'Hunspell, the same engine as Word/LibreOffice. Right-click an underlined word to see suggestions or add it to your dictionary. It only checks text: LaTeX commands, math and Python cells are ignored.'],
  },
  {
    cat: 'lang', sec: ['Gramática y estructura', 'Grammar and structure'], type: 'custom', custom: 'action',
    label: 'Lo silenciado con «No volver a marcar esto»', en: 'What «Do not flag this again» silenced',
    button: () => tr(`Volver a marcarlo (${silencedCount()})`, `Flag it again (${silencedCount()})`),
    enabled: () => silencedCount() > 0,
    run: () => { clearSilenced(); broadcastSpellRefresh(); },
  },
  {
    cat: 'lang', sec: ['Gramática y estructura', 'Grammar and structure'], type: 'custom', custom: 'action',
    label: 'Diccionario (palabras y reglas de gramática, un solo archivo)', en: 'Dictionary (words and grammar rules, one file)',
    button: () => tr('Abrir diccionario.txt', 'Open diccionario.txt'),
    enabled: () => true,
    run: () => openDictionaryFile(),
    hint: ['Tus palabras, las reglas de gramática en español e inglés (las de Pyx y las tuyas) y los avisos desactivados están en un único archivo de texto, en la carpeta de configuración de Pyx, junto a config.json. Edítalo como quieras: Pyx lo vuelve a leer al volver a la ventana. Cada regla es una línea: expresión => corrección | explicación.',
      'Your words, the Spanish and English grammar rules (Pyx\'s and yours) and the switched-off warnings are in a single text file, in Pyx\'s settings folder, next to config.json. Edit it as you like: Pyx reads it again when you come back to the window. Each rule is one line: expression => fix | explanation.'],
  },
  {
    cat: 'lang', sec: ['Gramática y estructura', 'Grammar and structure'], key: 'grammarCheck', type: 'check',
    label: 'Subrayar problemas de estructura (azul)', en: 'Underline structure problems (blue)',
    after: () => broadcastSpellRefresh(),
    hint: ['Sin conexión: palabras repetidas («el el»), espacios antes de la puntuación o que faltan después, mayúscula tras un punto, «a el»/«de el» y los signos de apertura ¿ ¡ que faltan. Pasa el ratón por el subrayado para ver el motivo.',
      'Offline: repeated words ("the the"), spaces before punctuation or missing after it, a capital after a full stop. Hover over the underline to see why.'],
  },
  {
    cat: 'lang', sec: ['Gramática y estructura', 'Grammar and structure'], key: 'languageTool', type: 'text',
    label: 'Servidor de LanguageTool', en: 'LanguageTool server', placeholder: 'http://localhost:8081',
    hint: ['Opcional: la revisión gramatical completa de LanguageTool (el motor de LibreOffice). Escribe la dirección de tu servidor (java -jar languagetool-server.jar --port 8081 → http://localhost:8081) o https://api.languagetool.org para el servidor público, que recibe el texto del documento. Vacío = desactivado. Sus avisos aparecen como diagnósticos (F8), con las correcciones propuestas.',
      'Optional: LanguageTool\'s full grammar check (LibreOffice\'s engine). Enter your server\'s address (java -jar languagetool-server.jar --port 8081 → http://localhost:8081) or https://api.languagetool.org for the public server, which receives the document\'s text. Empty = off. Its findings show as diagnostics (F8), with the proposed fixes.'],
  },
];
