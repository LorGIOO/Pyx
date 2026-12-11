// User-configurable keyboard shortcuts for APP actions (TeXstudio-style).
// LaTeX snippets are commands in themselves — only application actions live
// here. Overrides persist in localStorage; tooltips read comboOf() so the UI
// always shows the live binding.

import { createMutable } from 'solid-js/store';
import { createSignal } from 'solid-js';
import { t } from '../../core/i18n.js';

// `group` is a STABLE key (also used for display via groupLabel); `label`/`en`
// are the Spanish/English display strings (see actionLabel). `id`/`def` drive
// the shortcut logic and never change with language.
export const KEY_ACTIONS = [
  { id: 'file.new', group: 'Archivo', label: 'Nuevo documento', en: 'New document', def: 'Ctrl+N' },
  { id: 'file.open', group: 'Archivo', label: 'Abrir…', en: 'Open…', def: 'Ctrl+O' },
  { id: 'file.save', group: 'Archivo', label: 'Guardar', en: 'Save', def: 'Ctrl+S' },
  { id: 'file.close', group: 'Archivo', label: 'Cerrar pestaña', en: 'Close tab', def: 'Ctrl+W' },
  { id: 'file.saveAs', group: 'Archivo', label: 'Guardar como…', en: 'Save as…', def: 'Ctrl+Shift+S' },
  { id: 'file.word', group: 'Archivo', label: 'Guardar como Word (.docx)…', en: 'Save as Word (.docx)…', def: '' },
  { id: 'file.saveAll', group: 'Archivo', label: 'Guardar todo', en: 'Save all', def: 'Ctrl+Alt+S' },
  { id: 'file.openFolder', group: 'Archivo', label: 'Abrir carpeta de proyecto', en: 'Open project folder', def: 'Ctrl+Alt+O' },
  { id: 'file.compare', group: 'Archivo', label: 'Comparar versiones', en: 'Compare versions', def: '' },
  { id: 'file.settings', group: 'Archivo', label: 'Configuración', en: 'Settings', def: 'Ctrl+,' },
  { id: 'tabs.next', group: 'Archivo', label: 'Pestaña siguiente', en: 'Next tab', def: 'Ctrl+PageDown' },
  { id: 'tabs.prev', group: 'Archivo', label: 'Pestaña anterior', en: 'Previous tab', def: 'Ctrl+PageUp' },

  { id: 'edit.find', group: 'Edición', label: 'Buscar (editor o PDF, según el foco)', en: 'Find (editor or PDF, depending on focus)', def: 'Ctrl+F' },
  { id: 'edit.replace', group: 'Edición', label: 'Reemplazar (la palabra seleccionada, si la hay)', en: 'Replace (the selected word, if any)', def: 'Ctrl+R' },
  { id: 'edit.findProject', group: 'Edición', label: 'Buscar en todo el proyecto', en: 'Search the whole project', def: 'Ctrl+Shift+F' },
  { id: 'app.palette', group: 'Edición', label: 'Paleta de comandos (todas las acciones)', en: 'Command palette (every action)', def: 'Ctrl+Shift+P' },
  { id: 'edit.formatTable', group: 'Edición', label: 'Alinear la tabla en el código (todas, fuera de una)', en: 'Line the table up in the code (all, outside one)', def: 'Alt+Shift+F' },
  { id: 'insert.table', group: 'Edición', label: 'Insertar tabla (asistente)', en: 'Insert table (wizard)', def: 'Ctrl+Alt+Shift+T' },
  { id: 'insert.figure', group: 'Edición', label: 'Insertar imagen / figura', en: 'Insert image / figure', def: 'Ctrl+Alt+Shift+G' },
  { id: 'insert.file', group: 'Edición', label: 'Insertar archivo (Excel, cuaderno, PDF…)', en: 'Insert file (Excel, notebook, PDF…)', def: 'Ctrl+Alt+Shift+A' },

  { id: 'calc.runCell', group: 'Cálculo', label: 'Ejecutar la celda actual', en: 'Run the current cell', def: 'Ctrl+Enter' },
  { id: 'calc.runAdvance', group: 'Cálculo', label: 'Ejecutar celda y avanzar', en: 'Run cell and advance', def: 'Shift+Enter' },
  { id: 'calc.newCell', group: 'Cálculo', label: 'Nueva celda Python', en: 'New Python cell', def: 'Ctrl+Alt+C' },
  { id: 'calc.runAll', group: 'Cálculo', label: 'Ejecutar todas las celdas', en: 'Run all cells', def: 'Ctrl+Alt+Enter' },
  { id: 'calc.restart', group: 'Cálculo', label: 'Reiniciar el kernel', en: 'Restart the kernel', def: 'Ctrl+Alt+R' },
  { id: 'calc.interrupt', group: 'Cálculo', label: 'Interrumpir la ejecución', en: 'Interrupt execution', def: 'Ctrl+Alt+I' },

  { id: 'compile.run', group: 'Compilación', label: 'Compilar y ver', en: 'Compile & view', def: 'Ctrl+Shift+B' },
  { id: 'compile.fresh', group: 'Compilación', label: 'Recompilar desde cero (kernel nuevo, sin datos auxiliares)', en: 'Recompile from scratch (fresh kernel, no auxiliary files)', def: 'Ctrl+Alt+Shift+B' },
  { id: 'compile.stop', group: 'Compilación', label: 'Detener la compilación', en: 'Stop compiling', def: '' },
  { id: 'compile.live', group: 'Compilación', label: 'Compilar al escribir (alternar)', en: 'Compile on type (toggle)', def: '' },

  { id: 'view.forward', group: 'Vista', label: 'Ir a esta línea en el PDF (búsqueda directa)', en: 'Jump to this line in the PDF (forward search)', def: 'Ctrl+Alt+F' },
  { id: 'view.zen', group: 'Vista', label: 'Modo zen', en: 'Zen mode', def: 'Ctrl+Alt+Z' },
  { id: 'view.preview', group: 'Vista', label: 'Mostrar/ocultar el visor PDF', en: 'Show/hide the PDF viewer', def: 'Ctrl+Alt+P' },
  { id: 'view.terminal', group: 'Vista', label: 'Terminal', en: 'Terminal', def: 'Ctrl+Alt+T' },
  // The log had no shortcut: in zen mode (no ribbon) the only way to read an
  // error was to leave zen. The compile LED's menu shows this binding.
  { id: 'view.log', group: 'Vista', label: 'Mostrar/ocultar el registro de compilación', en: 'Show/hide the compile log', def: 'Ctrl+Alt+L' },
  { id: 'view.split', group: 'Vista', label: 'Dividir el editor', en: 'Split the editor', def: 'Ctrl+Alt+D' },
  { id: 'view.sidebar', group: 'Vista', label: 'Mostrar/ocultar la barra lateral', en: 'Show/hide the side bar', def: 'Ctrl+Alt+B' },
  { id: 'view.ribbon', group: 'Vista', label: 'Mostrar/ocultar la cinta de herramientas', en: 'Show/hide the ribbon', def: 'Ctrl+F1' },
  { id: 'view.explorer', group: 'Vista', label: 'Panel: Explorador', en: 'Panel: Explorer', def: 'Ctrl+Shift+E' },
  { id: 'view.structure', group: 'Vista', label: 'Panel: Estructura', en: 'Panel: Structure', def: 'Ctrl+Shift+O' },
  { id: 'view.toc', group: 'Vista', label: 'Panel: Índice (TOC)', en: 'Panel: Outline (TOC)', def: 'Ctrl+Shift+U' },
  { id: 'view.symbols', group: 'Vista', label: 'Panel: Símbolos', en: 'Panel: Symbols', def: 'Ctrl+Shift+Y' },
  { id: 'view.pdfLayout', group: 'Vista', label: 'Visor: continuo → una página → dos páginas', en: 'Viewer: continuous → one page → two pages', def: '' },
  { id: 'view.pdfNight', group: 'Vista', label: 'Visor: modo noche', en: 'Viewer: night mode', def: '' },
  // The AI connector (hidden, with its shortcuts, when it is off: Configuración → General).
  { id: 'tools.mcp', group: 'Vista', ai: true, label: 'Conectar una IA (Claude, ChatGPT, local…)', en: 'Connect an AI (Claude, ChatGPT, local…)', def: 'Ctrl+Alt+M' },
  { id: 'ai.chat', group: 'Vista', ai: true, label: 'Chat con IA (panel lateral)', en: 'AI chat (side panel)', def: 'Ctrl+Alt+A' },
  { id: 'ai.locate', group: 'Vista', ai: true, label: 'IA: ir a donde está editando', en: 'AI: go to where it is editing', def: 'Ctrl+Alt+J' },
  { id: 'ai.marks', group: 'Vista', ai: true, label: 'IA: ver u ocultar sus cambios', en: 'AI: show or hide its changes', def: 'Ctrl+Alt+K' },
  { id: 'ai.next', group: 'Vista', ai: true, label: 'IA: siguiente cambio', en: 'AI: next change', def: '' },
  { id: 'ai.prev', group: 'Vista', ai: true, label: 'IA: cambio anterior', en: 'AI: previous change', def: '' },
  { id: 'ai.accept', group: 'Vista', ai: true, label: 'IA: aceptar todos sus cambios', en: 'AI: accept all its changes', def: '' },
  { id: 'ai.revert', group: 'Vista', ai: true, label: 'IA: revertir todos sus cambios', en: 'AI: revert all its changes', def: '' },
  { id: 'help.manual', group: 'Vista', label: 'Manual de usuario', en: 'User manual', def: 'F1' },
];

// The command palette (Ctrl+Mayús+P): every action, typed for.
export const [paletteOpen, setPaletteOpen] = createSignal(false);

// Display label for an action / a group, in the active language.
export const actionLabel = (a) => t(a.label, a.en || a.label);
export const groupLabel = (g) => ({
  Archivo: t('Archivo', 'File'),
  Edición: t('Edición', 'Edit'),
  Cálculo: t('Cálculo', 'Python'),
  Compilación: t('Compilación', 'Compile'),
  Vista: t('Vista', 'View'),
  Insertar: t('Insertar', 'Insert'),
}[g] || g);

// id -> combo string override ('' = sin atajo). Reactive so the config UI and
// tooltips update live.
const overrides = createMutable(load());
function load() {
  try { return JSON.parse(localStorage.getItem('pyx-keys') || '{}'); } catch (_) { return {}; }
}
function persist() {
  try { localStorage.setItem('pyx-keys', JSON.stringify(overrides)); } catch (_) {}
}

export function comboOf(id) {
  if (id in overrides) return overrides[id];
  const a = KEY_ACTIONS.find((x) => x.id === id);
  return a ? a.def : '';
}
export function setCombo(id, combo) {
  overrides[id] = combo;
  persist();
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

/** Normalize a KeyboardEvent to 'Ctrl+Alt+Shift+Key' (null for bare modifiers). */
export function comboFromEvent(e) {
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return null;
  const parts = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  let k = e.key;
  // AltGr (Ctrl+Alt on Windows) typing a character — @ # [ ] { } \ € — is
  // text, never a shortcut.
  if (e.ctrlKey && e.altKey && k.length === 1 && !/[A-Za-z0-9]/.test(k)) return null;
  if (k === ' ') k = 'Space';
  else if (k === 'Escape') k = 'Esc';
  else if (k.length === 1) k = k.toUpperCase();
  parts.push(k);
  return parts.join('+');
}

/** First action whose live combo matches, or null. */
export function findAction(combo) {
  if (!combo) return null;
  const a = KEY_ACTIONS.find((x) => comboOf(x.id) === combo);
  return a ? a.id : null;
}

// Handlers are registered by the app shell (main.jsx) / editor extension to
// avoid import cycles. A handler returning false means "not handled here".
const HANDLERS = {};
export function registerKeyHandlers(map) {
  Object.assign(HANDLERS, map);
}
export function runAction(id, ...args) {
  const h = HANDLERS[id];
  return h ? h(...args) !== false : false;
}
