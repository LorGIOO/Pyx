// Every tool of Pyx and its keyboard shortcut, rebindable in Configuración →
// Atajos. This is the list; what each tool DOES is in js/solid/tools.js, which
// also adds the entries of the ribbon's menus (sections, environments…).
// Overrides persist in localStorage; tooltips read them through withKey(), so
// the UI always shows the live binding.

import { createMutable } from 'solid-js/store';
import { createSignal } from 'solid-js';
import { t } from '../../core/i18n.js';

// `group` is a STABLE key (also used for display via groupLabel); `label`/`en`
// are the Spanish/English display strings (see actionLabel). `id`/`def` drive
// the shortcut logic and never change with language.
//   editor  acts on the text at the cursor: its shortcut only answers while
//           the editor has the keyboard
//   tex     editor, and inserts LaTeX: does nothing inside a Python cell
//   native  the browser does it better on its own shortcut (a paste event
//           carries images; a scripted paste does not)
export const KEY_ACTIONS = [
  { id: 'file.new', group: 'Archivo', label: 'Nuevo documento', en: 'New document', def: 'Ctrl+N' },
  { id: 'file.menu', group: 'Archivo', label: 'Abrir el menú Archivo', en: 'Open the File menu', def: 'Alt+F' },
  { id: 'file.open', group: 'Archivo', label: 'Abrir…', en: 'Open…', def: 'Ctrl+O' },
  { id: 'file.save', group: 'Archivo', label: 'Guardar', en: 'Save', def: 'Ctrl+S' },
  { id: 'file.close', group: 'Archivo', label: 'Cerrar pestaña', en: 'Close tab', def: 'Ctrl+W' },
  { id: 'file.saveAs', group: 'Archivo', label: 'Guardar como…', en: 'Save as…', def: 'Ctrl+Shift+S' },
  { id: 'file.word', group: 'Archivo', label: 'Guardar como Word (.docx)…', en: 'Save as Word (.docx)…', def: 'Ctrl+Alt+Shift+D' },
  { id: 'file.pdf', group: 'Archivo', label: 'Exportar el PDF…', en: 'Export the PDF…', def: 'Ctrl+Alt+Shift+P' },
  { id: 'file.saveAll', group: 'Archivo', label: 'Guardar todo', en: 'Save all', def: 'Ctrl+Alt+S' },
  { id: 'file.openFolder', group: 'Archivo', label: 'Abrir carpeta de proyecto', en: 'Open project folder', def: 'Ctrl+Alt+O' },
  { id: 'file.compare', group: 'Archivo', label: 'Comparar versiones', en: 'Compare versions', def: 'Ctrl+Alt+V' },
  { id: 'file.settings', group: 'Archivo', label: 'Configuración', en: 'Settings', def: 'Ctrl+,' },
  { id: 'tabs.next', group: 'Archivo', label: 'Pestaña siguiente', en: 'Next tab', def: 'Ctrl+PageDown' },
  { id: 'tabs.prev', group: 'Archivo', label: 'Pestaña anterior', en: 'Previous tab', def: 'Ctrl+PageUp' },

  { id: 'edit.undo', group: 'Edición', editor: true, label: 'Deshacer', en: 'Undo', def: 'Ctrl+Z' },
  { id: 'edit.redo', group: 'Edición', editor: true, label: 'Rehacer', en: 'Redo', def: 'Ctrl+Y' },
  { id: 'edit.cut', group: 'Edición', editor: true, native: true, label: 'Cortar', en: 'Cut', def: 'Ctrl+X' },
  { id: 'edit.copy', group: 'Edición', editor: true, native: true, label: 'Copiar', en: 'Copy', def: 'Ctrl+C' },
  { id: 'edit.paste', group: 'Edición', editor: true, native: true, label: 'Pegar', en: 'Paste', def: 'Ctrl+V' },
  { id: 'edit.find', group: 'Edición', label: 'Buscar (editor o PDF, según el foco)', en: 'Find (editor or PDF, depending on focus)', def: 'Ctrl+F' },
  { id: 'edit.replace', group: 'Edición', label: 'Reemplazar (la palabra seleccionada, si la hay)', en: 'Replace (the selected word, if any)', def: 'Ctrl+R' },
  { id: 'edit.findProject', group: 'Edición', label: 'Buscar en todo el proyecto', en: 'Search the whole project', def: 'Ctrl+Shift+F' },
  { id: 'app.palette', group: 'Edición', label: 'Paleta de comandos (todas las acciones)', en: 'Command palette (every action)', def: 'Ctrl+Shift+P' },
  { id: 'edit.formatTable', group: 'Tabla', editor: true, label: 'Alinear la tabla en el código (todas, fuera de una)', en: 'Line the table up in the code (all, outside one)', def: 'Alt+Shift+F' },
  { id: 'edit.comment', group: 'Edición', editor: true, label: 'Comentar o descomentar', en: 'Comment or uncomment', def: 'Ctrl+T' },
  { id: 'edit.moveUp', group: 'Edición', editor: true, label: 'Subir la línea o la celda', en: 'Move the line or cell up', def: 'Alt+ArrowUp' },
  { id: 'edit.moveDown', group: 'Edición', editor: true, label: 'Bajar la línea o la celda', en: 'Move the line or cell down', def: 'Alt+ArrowDown' },
  { id: 'edit.cursorUp', group: 'Edición', editor: true, label: 'Otro cursor en la línea de arriba', en: 'Another cursor on the line above', def: 'Ctrl+Alt+ArrowUp' },
  { id: 'edit.cursorDown', group: 'Edición', editor: true, label: 'Otro cursor en la línea de abajo', en: 'Another cursor on the line below', def: 'Ctrl+Alt+ArrowDown' },
  { id: 'edit.back', group: 'Edición', editor: true, label: 'Volver a la posición anterior', en: 'Back to the previous position', def: 'Alt+ArrowLeft' },
  { id: 'edit.forward', group: 'Edición', editor: true, label: 'Ir a la posición siguiente', en: 'Forward to the next position', def: 'Alt+ArrowRight' },
  { id: 'edit.bookmark', group: 'Edición', editor: true, label: 'Poner o quitar un marcador', en: 'Toggle a bookmark', def: 'Ctrl+F2' },
  { id: 'edit.bookmarkNext', group: 'Edición', editor: true, label: 'Marcador siguiente', en: 'Next bookmark', def: 'F2' },
  { id: 'edit.bookmarkPrev', group: 'Edición', editor: true, label: 'Marcador anterior', en: 'Previous bookmark', def: 'Shift+F2' },
  { id: 'edit.problemNext', group: 'Edición', editor: true, label: 'Problema siguiente', en: 'Next problem', def: 'F8' },
  { id: 'edit.problemPrev', group: 'Edición', editor: true, label: 'Problema anterior', en: 'Previous problem', def: 'Shift+F8' },
  { id: 'edit.problems', group: 'Edición', editor: true, label: 'Lista de problemas', en: 'List of problems', def: 'Ctrl+Shift+M' },

  { id: 'format.bold', group: 'Formato', editor: true, tex: true, label: 'Negrita', en: 'Bold', def: 'Ctrl+B' },
  { id: 'format.italic', group: 'Formato', editor: true, tex: true, label: 'Cursiva', en: 'Italic', def: 'Ctrl+I' },
  { id: 'format.underline', group: 'Formato', editor: true, tex: true, label: 'Subrayado', en: 'Underline', def: 'Ctrl+U' },
  { id: 'format.strike', group: 'Formato', editor: true, tex: true, label: 'Tachado', en: 'Strikethrough', def: 'Alt+Shift+X' },
  { id: 'format.sub', group: 'Formato', editor: true, tex: true, label: 'Subíndice de texto', en: 'Text subscript', def: 'Alt+Shift+J' },
  { id: 'format.sup', group: 'Formato', editor: true, tex: true, label: 'Superíndice de texto', en: 'Text superscript', def: 'Alt+Shift+H' },
  { id: 'format.upper', group: 'Formato', editor: true, label: 'MAYÚSCULAS', en: 'UPPERCASE', def: 'Alt+Shift+U' },
  { id: 'format.lower', group: 'Formato', editor: true, label: 'minúsculas', en: 'lowercase', def: 'Alt+Shift+L' },
  { id: 'format.sentence', group: 'Formato', editor: true, label: 'Tipo oración (solo la inicial)', en: 'Sentence case (first letter only)', def: '' },
  { id: 'format.title', group: 'Formato', editor: true, label: 'Cada Palabra En Mayúscula', en: 'Capitalize Each Word', def: '' },
  { id: 'format.toggle', group: 'Formato', editor: true, label: 'aLTERNAR mAYÚS/minús', en: 'tOGGLE cASE', def: '' },
  { id: 'format.env', group: 'Formato', editor: true, tex: true, label: 'Envolver en un entorno…', en: 'Wrap in an environment…', def: 'Alt+Shift+B' },

  { id: 'insert.table', group: 'Insertar', label: 'Insertar tabla (asistente)', en: 'Insert table (wizard)', def: 'Ctrl+Alt+Shift+T' },
  { id: 'insert.figure', group: 'Insertar', label: 'Insertar imagen / figura', en: 'Insert image / figure', def: 'Ctrl+Alt+Shift+G' },
  { id: 'insert.file', group: 'Insertar', label: 'Insertar archivo (Excel, cuaderno, PDF…)', en: 'Insert file (Excel, notebook, PDF…)', def: 'Ctrl+Alt+Shift+A' },

  { id: 'table.addRow', group: 'Tabla', editor: true, label: 'Añadir fila', en: 'Add row', def: 'Ctrl+Alt+Shift+F' },
  { id: 'table.addCol', group: 'Tabla', editor: true, label: 'Añadir columna', en: 'Add column', def: 'Ctrl+Alt+Shift+C' },
  { id: 'table.delRow', group: 'Tabla', editor: true, label: 'Eliminar fila', en: 'Delete row', def: 'Ctrl+Alt+Shift+X' },
  { id: 'table.delCol', group: 'Tabla', editor: true, label: 'Eliminar columna', en: 'Delete column', def: 'Ctrl+Alt+Shift+Y' },
  { id: 'table.hline', group: 'Tabla', editor: true, label: 'Línea horizontal', en: 'Horizontal line', def: 'Ctrl+Alt+Shift+H' },
  { id: 'table.left', group: 'Tabla', editor: true, label: 'Columna a la izquierda', en: 'Column to the left', def: 'Ctrl+Alt+Shift+L' },
  { id: 'table.center', group: 'Tabla', editor: true, label: 'Columna centrada', en: 'Column centred', def: 'Ctrl+Alt+Shift+M' },
  { id: 'table.right', group: 'Tabla', editor: true, label: 'Columna a la derecha', en: 'Column to the right', def: 'Ctrl+Alt+Shift+R' },

  { id: 'math.inline', group: 'Matemáticas', editor: true, tex: true, label: 'Fórmula en línea $…$', en: 'Inline formula $…$', def: 'Alt+M' },
  { id: 'math.paren', group: 'Matemáticas', editor: true, tex: true, label: 'Fórmula en línea (…)', en: 'Inline formula (…)', def: 'Alt+Shift+M' },
  { id: 'math.display', group: 'Matemáticas', editor: true, tex: true, label: 'Fórmula independiente […]', en: 'Display formula […]', def: 'Alt+E' },
  { id: 'math.sub', group: 'Matemáticas', editor: true, tex: true, label: 'Subíndice', en: 'Subscript', def: 'Alt+B' },
  { id: 'math.sup', group: 'Matemáticas', editor: true, tex: true, label: 'Superíndice', en: 'Superscript', def: 'Alt+P' },
  { id: 'math.sqrt', group: 'Matemáticas', editor: true, tex: true, label: 'Raíz', en: 'Root', def: 'Alt+R' },
  { id: 'math.frac', group: 'Matemáticas', editor: true, tex: true, label: 'Fracción', en: 'Fraction', def: 'Alt+Q' },
  { id: 'math.dfrac', group: 'Matemáticas', editor: true, tex: true, label: 'Fracción grande (dfrac)', en: 'Large fraction (dfrac)', def: 'Alt+Shift+D' },
  { id: 'math.array', group: 'Matemáticas', editor: true, tex: true, label: 'Matriz (array)', en: 'Array', def: 'Alt+A' },

  { id: 'calc.runCell', group: 'Cálculo', editor: true, label: 'Ejecutar la celda actual', en: 'Run the current cell', def: 'Ctrl+Enter' },
  { id: 'calc.runAdvance', group: 'Cálculo', editor: true, label: 'Ejecutar celda y avanzar', en: 'Run cell and advance', def: 'Shift+Enter' },
  { id: 'calc.newCell', group: 'Cálculo', editor: true, label: 'Nueva celda Python', en: 'New Python cell', def: 'Ctrl+Alt+C' },
  { id: 'calc.runAll', group: 'Cálculo', label: 'Ejecutar todas las celdas', en: 'Run all cells', def: 'Ctrl+Alt+Enter' },
  { id: 'calc.restart', group: 'Cálculo', label: 'Reiniciar el kernel', en: 'Restart the kernel', def: 'Ctrl+Alt+R' },
  { id: 'calc.interrupt', group: 'Cálculo', label: 'Interrumpir la ejecución', en: 'Interrupt execution', def: 'Ctrl+Alt+I' },
  { id: 'calc.clear', group: 'Cálculo', label: 'Limpiar las salidas', en: 'Clear the outputs', def: 'Ctrl+Alt+X' },
  { id: 'calc.hide', group: 'Cálculo', label: 'Ocultar o mostrar las salidas', en: 'Hide or show the outputs', def: 'Ctrl+Alt+H' },
  { id: 'calc.collapse', group: 'Cálculo', label: 'Minimizar o expandir todas las celdas', en: 'Collapse or expand every cell', def: 'Ctrl+Alt+G' },

  { id: 'compile.run', group: 'Compilación', label: 'Compilar y ver', en: 'Compile & view', def: 'Ctrl+Shift+B' },
  { id: 'compile.fresh', group: 'Compilación', label: 'Recompilar desde cero (kernel nuevo, sin datos auxiliares)', en: 'Recompile from scratch (fresh kernel, no auxiliary files)', def: 'Ctrl+Alt+Shift+B' },
  { id: 'compile.stop', group: 'Compilación', label: 'Detener la compilación', en: 'Stop compiling', def: 'Ctrl+Alt+Shift+S' },
  { id: 'compile.live', group: 'Compilación', label: 'Compilar al escribir (alternar)', en: 'Compile on type (toggle)', def: 'Ctrl+Alt+W' },

  { id: 'view.forward', group: 'Vista', label: 'Ir a esta línea en el PDF (búsqueda directa)', en: 'Jump to this line in the PDF (forward search)', def: 'Ctrl+Alt+F' },
  { id: 'view.zen', group: 'Vista', label: 'Modo zen', en: 'Zen mode', def: 'Ctrl+Alt+Z' },
  { id: 'view.preview', group: 'Vista', label: 'Mostrar/ocultar el visor PDF', en: 'Show/hide the PDF viewer', def: 'Ctrl+Alt+P' },
  { id: 'view.terminal', group: 'Vista', label: 'Terminal', en: 'Terminal', def: 'Ctrl+Alt+T' },
  // The log had no shortcut: in zen mode (no ribbon) the only way to read an
  // error was to leave zen. The compile LED's menu shows this binding.
  { id: 'view.log', group: 'Vista', label: 'Mostrar/ocultar el registro de compilación', en: 'Show/hide the compile log', def: 'Ctrl+Alt+L' },
  { id: 'view.split', group: 'Vista', label: 'Dividir el editor', en: 'Split the editor', def: 'Ctrl+Alt+D' },
  { id: 'view.closePane', group: 'Vista', label: 'Cerrar el panel del editor', en: 'Close the editor pane', def: 'Ctrl+Alt+N' },
  { id: 'view.detach', group: 'Vista', label: 'Sacar la pestaña a otra ventana / devolverla', en: 'Move the tab to its own window / back', def: 'Ctrl+Alt+Shift+W' },
  { id: 'view.sidebar', group: 'Vista', label: 'Mostrar/ocultar la barra lateral', en: 'Show/hide the side bar', def: 'Ctrl+Alt+B' },
  { id: 'view.ribbon', group: 'Vista', label: 'Mostrar/ocultar la cinta de herramientas', en: 'Show/hide the ribbon', def: 'Ctrl+F1' },
  { id: 'view.explorer', group: 'Vista', label: 'Panel: Explorador', en: 'Panel: Explorer', def: 'Ctrl+Shift+E' },
  { id: 'view.structure', group: 'Vista', label: 'Panel: Estructura', en: 'Panel: Structure', def: 'Ctrl+Shift+O' },
  { id: 'view.toc', group: 'Vista', label: 'Panel: Índice (TOC)', en: 'Panel: Outline (TOC)', def: 'Ctrl+Shift+U' },
  { id: 'view.symbols', group: 'Vista', label: 'Panel: Símbolos', en: 'Panel: Symbols', def: 'Ctrl+Shift+Y' },
  { id: 'view.history', group: 'Vista', label: 'Panel: Historial de cambios', en: 'Panel: History of changes', def: 'Ctrl+Shift+H' },

  { id: 'view.pdfLayout', group: 'Visor', label: 'Continuo → una página → dos páginas', en: 'Continuous → one page → two pages', def: 'Alt+Y' },
  { id: 'view.pdfNight', group: 'Visor', label: 'Modo noche', en: 'Night mode', def: 'Alt+I' },
  { id: 'pdf.first', group: 'Visor', label: 'Primera página', en: 'First page', def: 'Ctrl+Alt+Home' },
  { id: 'pdf.prev', group: 'Visor', label: 'Página anterior', en: 'Previous page', def: 'Alt+PageUp' },
  { id: 'pdf.next', group: 'Visor', label: 'Página siguiente', en: 'Next page', def: 'Alt+PageDown' },
  { id: 'pdf.last', group: 'Visor', label: 'Última página', en: 'Last page', def: 'Ctrl+Alt+End' },
  { id: 'pdf.zoomIn', group: 'Visor', label: 'Acercar', en: 'Zoom in', def: 'Ctrl++' },
  { id: 'pdf.zoomOut', group: 'Visor', label: 'Alejar', en: 'Zoom out', def: 'Ctrl+-' },
  { id: 'pdf.zoom100', group: 'Visor', label: 'Zoom al 100 %', en: 'Zoom to 100%', def: 'Alt+0' },
  { id: 'pdf.fit', group: 'Visor', label: 'Ajustar a la página o al ancho', en: 'Fit the page or the width', def: 'Alt+W' },
  { id: 'pdf.select', group: 'Visor', label: 'Seleccionar texto', en: 'Select text', def: 'Alt+S' },
  { id: 'pdf.pan', group: 'Visor', label: 'Mover (mano)', en: 'Pan (hand)', def: 'Alt+H' },
  { id: 'pdf.outline', group: 'Visor', label: 'Marcadores del PDF', en: 'PDF bookmarks', def: 'Alt+O' },
  { id: 'pdf.todo', group: 'Visor', label: 'Mostrar u ocultar las notas \\todo', en: 'Show or hide the \\todo notes', def: 'Alt+Shift+O' },
  { id: 'pdf.max', group: 'Visor', label: 'Ampliar el visor', en: 'Maximize the viewer', def: 'Alt+Z' },
  { id: 'pdf.detach', group: 'Visor', label: 'Sacar el visor a otra ventana', en: 'Move the viewer to its own window', def: 'Alt+Shift+W' },
  { id: 'pdf.external', group: 'Visor', label: 'Abrir el PDF en otra aplicación', en: 'Open the PDF in another application', def: 'Alt+X' },
  { id: 'pdf.comments', group: 'Visor', label: 'Lista de comentarios', en: 'List of comments', def: 'Alt+L' },
  { id: 'pdf.hideComments', group: 'Visor', label: 'Mostrar u ocultar los comentarios en las páginas', en: 'Show or hide the comments on the pages', def: 'Alt+V' },
  { id: 'annot.bar', group: 'Visor', label: 'Anotar: abrir o cerrar la barra', en: 'Annotate: open or close the bar', def: 'Alt+G' },
  { id: 'annot.select', group: 'Visor', label: 'Anotar: seleccionar y editar marcas', en: 'Annotate: select and edit marks', def: 'Alt+1' },
  { id: 'annot.texthl', group: 'Visor', label: 'Anotar: resaltar texto', en: 'Annotate: highlight text', def: 'Alt+2' },
  { id: 'annot.underline', group: 'Visor', label: 'Anotar: subrayar texto', en: 'Annotate: underline text', def: 'Alt+3' },
  { id: 'annot.strike', group: 'Visor', label: 'Anotar: tachar texto', en: 'Annotate: strike out text', def: 'Alt+4' },
  { id: 'annot.pen', group: 'Visor', label: 'Anotar: lápiz', en: 'Annotate: pen', def: 'Alt+5' },
  { id: 'annot.highlight', group: 'Visor', label: 'Anotar: rotulador', en: 'Annotate: marker', def: 'Alt+6' },
  { id: 'annot.line', group: 'Visor', label: 'Anotar: línea', en: 'Annotate: line', def: 'Alt+J' },
  { id: 'annot.arrow', group: 'Visor', label: 'Anotar: flecha', en: 'Annotate: arrow', def: 'Alt+Shift+G' },
  { id: 'annot.rect', group: 'Visor', label: 'Anotar: recuadro', en: 'Annotate: rectangle', def: 'Alt+Shift+K' },
  { id: 'annot.ellipse', group: 'Visor', label: 'Anotar: elipse', en: 'Annotate: ellipse', def: 'Alt+Shift+P' },
  { id: 'annot.tbox', group: 'Visor', label: 'Anotar: cuadro de texto', en: 'Annotate: text box', def: 'Alt+7' },
  { id: 'annot.note', group: 'Visor', label: 'Anotar: comentario', en: 'Annotate: comment', def: 'Alt+8' },
  { id: 'annot.eraser', group: 'Visor', label: 'Anotar: borrador', en: 'Annotate: eraser', def: 'Alt+9' },
  { id: 'annot.laser', group: 'Visor', label: 'Anotar: láser', en: 'Annotate: laser', def: 'Alt+Shift+Y' },
  { id: 'annot.ruler', group: 'Visor', label: 'Anotar: regla', en: 'Annotate: ruler', def: 'Alt+Shift+S' },
  { id: 'annot.setsquare', group: 'Visor', label: 'Anotar: escuadra', en: 'Annotate: set square', def: 'Alt+Shift+I' },
  { id: 'annot.protractor', group: 'Visor', label: 'Anotar: transportador', en: 'Annotate: protractor', def: 'Alt+Shift+T' },

  // The AI connector (hidden, with its shortcuts, when it is off: Configuración → General).
  { id: 'tools.mcp', group: 'IA', ai: true, label: 'Conectar una IA (Claude, ChatGPT, local…)', en: 'Connect an AI (Claude, ChatGPT, local…)', def: 'Ctrl+Alt+M' },
  { id: 'ai.chat', group: 'IA', ai: true, label: 'Chat con IA (panel lateral)', en: 'AI chat (side panel)', def: 'Ctrl+Alt+A' },
  { id: 'ai.locate', group: 'IA', ai: true, label: 'IA: ir a donde está editando', en: 'AI: go to where it is editing', def: 'Ctrl+Alt+J' },
  { id: 'ai.marks', group: 'IA', ai: true, label: 'IA: ver u ocultar sus cambios', en: 'AI: show or hide its changes', def: 'Ctrl+Alt+K' },
  { id: 'ai.next', group: 'IA', ai: true, label: 'IA: siguiente cambio', en: 'AI: next change', def: 'Ctrl+Alt+Shift+N' },
  { id: 'ai.prev', group: 'IA', ai: true, label: 'IA: cambio anterior', en: 'AI: previous change', def: 'Ctrl+Alt+Shift+K' },
  { id: 'ai.accept', group: 'IA', ai: true, label: 'IA: aceptar todos sus cambios', en: 'AI: accept all its changes', def: 'Ctrl+Alt+Shift+Enter' },
  { id: 'ai.revert', group: 'IA', ai: true, label: 'IA: revertir todos sus cambios', en: 'AI: revert all its changes', def: 'Ctrl+Alt+Shift+Backspace' },
  { id: 'help.manual', group: 'Vista', label: 'Manual de usuario', en: 'User manual', def: 'F1' },
];
// Macros 1 to 9 (the Python tab's list).
for (let i = 1; i <= 9; i++) KEY_ACTIONS.push({ id: `macro.${i}`, group: 'Cálculo', editor: true, label: `Macro ${i}`, en: `Macro ${i}`, def: `Alt+Shift+${i}` });

// The command palette (Ctrl+Mayús+P): every action, typed for.
export const [paletteOpen, setPaletteOpen] = createSignal(false);

// Display label for an action / a group, in the active language.
export const actionLabel = (a) => (a.text ? a.text() : t(a.label, a.en || a.label));
export const groupLabel = (g) => ({
  Archivo: t('Archivo', 'File'),
  Edición: t('Edición', 'Edit'),
  Cálculo: t('Cálculo', 'Python'),
  Compilación: t('Compilación', 'Compile'),
  Vista: t('Vista', 'View'),
  Insertar: t('Insertar', 'Insert'),
  Formato: t('Formato', 'Format'),
  Tabla: t('Tabla', 'Table'),
  Matemáticas: t('Matemáticas', 'Math'),
  Visor: t('Visor PDF', 'PDF viewer'),
  IA: t('IA', 'AI'),
  LaTeX: t('Menús de LaTeX', 'LaTeX menus'),
}[g] || g);

const fold = (s) => String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
/** Actions matching every word of `q` — name in either language, group or
 *  shortcut; accents and case ignored. */
export function searchActions(q) {
  const words = fold(q).split(/\s+/).filter(Boolean);
  return KEY_ACTIONS.filter((a) => {
    const hay = fold(`${actionLabel(a)} ${a.label || ''} ${a.en || ''} ${groupLabel(a.group)} ${comboOf(a.id)}`);
    return words.every((w) => hay.includes(w));
  });
}

/** The id of a ribbon-menu entry (data/latex-snippets.js): what it inserts,
 *  which is the same in every language. */
export const snippetId = (item) => `tex:${item.wrap ? item.wrap.join('…') : item.ins}`;

// id -> combo string override ('' = sin atajo). Reactive so the config UI and
// tooltips update live.
const overrides = createMutable(load());
function load() {
  try { return JSON.parse(localStorage.getItem('pyx-keys') || '{}'); } catch (_) { return {}; }
}
function persist() {
  try { localStorage.setItem('pyx-keys', JSON.stringify(overrides)); } catch (_) {}
}

const byId = (id) => KEY_ACTIONS.find((a) => a.id === id);
export function comboOf(id) {
  if (id in overrides) return overrides[id];
  return byId(id)?.def || '';
}
/** A tooltip with the tool's shortcut at the end, if it has one. */
export const withKey = (text, id) => (id && comboOf(id) ? `${text} (${comboOf(id)})` : text);

/** Bind `combo` to an action. One combination, one tool: whoever had it loses
 *  it. Returns the actions that did. */
export function setCombo(id, combo) {
  overrides[id] = combo;
  const lost = conflictsOf(id);
  for (const a of lost) overrides[a.id] = '';
  persist();
  return lost;
}
export function resetCombo(id) {
  delete overrides[id];
  persist();
}
export function resetAllCombos() {
  for (const k of Object.keys(overrides)) delete overrides[k];
  persist();
}
export function conflictsOf(id) {
  const c = comboOf(id);
  if (!c) return [];
  return KEY_ACTIONS.filter((a) => a.id !== id && comboOf(a.id) === c);
}

/** Normalize a KeyboardEvent to 'Ctrl+Alt+Shift+Key'. Null when it cannot be a
 *  shortcut: a bare modifier, or a key that writes or moves the cursor. */
export function comboFromEvent(e) {
  if (['Control', 'Alt', 'Shift', 'Meta', 'AltGraph', 'Dead'].includes(e.key)) return null;
  if (!e.ctrlKey && !e.metaKey && !e.altKey
    && !/^F\d+$/.test(e.key) && !(e.shiftKey && e.key === 'Enter')) return null;
  // Alt + number pad types a character by its code (Alt+0169 → ©).
  if (e.altKey && !e.ctrlKey && /^Numpad\d$/.test(e.code)) return null;
  const parts = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  let k = e.key;
  // AltGr (Ctrl+Alt on Windows) typing a character — @ # [ ] { } \ € — is
  // text, never a shortcut.
  if (e.ctrlKey && e.altKey && k.length === 1 && !/[A-Za-z0-9]/.test(k)) return null;
  // Alt+Shift+1 arrives as «!»: the key is the digit.
  if (e.altKey && e.shiftKey && !e.ctrlKey && /^Digit\d$/.test(e.code)) k = e.code.slice(5);
  if (k === ' ') k = 'Space';
  else if (k === 'Escape') k = 'Esc';
  else if (k.length === 1) k = k.toUpperCase();
  parts.push(k);
  return parts.join('+');
}

/** The action a combo runs, or null. One the user chose wins over a default. */
export function findAction(combo) {
  if (!combo) return null;
  const hits = KEY_ACTIONS.filter((a) => comboOf(a.id) === combo);
  return hits.find((a) => a.id in overrides) || hits[0] || null;
}

// Handlers are registered by js/solid/tools.js, to avoid import cycles. A handler returning false means "not handled here".
export const HANDLERS = {};
export function registerKeyHandlers(map) {
  Object.assign(HANDLERS, map);
}
export function runAction(id, ...args) {
  const h = HANDLERS[id];
  return h ? h(...args) !== false : false;
}
