// What an AI assistant connected through MCP (src-tauri/src/mcp.rs) can do
// inside Pyx — the same things a person does, through the same code paths:
// read and edit the documents (through the editor, so the change is seen at
// once, with the AI's caret and its marks — js/editor/ai-marks.js — while
// the person goes on typing), compile and read the problems,
// run Python in the document's kernel, read Excel, look at a page of the
// PDF.
//
// Each tool is { name, description, inputSchema, run(args) → content }.
// `content` is MCP's: [{ type: 'text', text }] or [{ type: 'image', data,
// mimeType }]. A thrown error goes back as isError, with its message.

import { onAppEvent, invoke, isTauri, readDir, readTextFile, writeTextFile, sheetValues, pathExists, historyNote } from '../core/platform.js';
import { state } from '../core/state.js';
import { joinPath, dirOf, samePath } from '../core/paths.js';
import { diffChanges } from '../ai/diff.js';
import { projectRoot } from '../core/project-root.js';

const TOOLS = new Map();
/** Add a tool. */
export function registerTool(tool) { TOOLS.set(tool.name, tool); }
export function listTools() {
  return [...TOOLS.values()].map(({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, ...(annotations ? { annotations } : {}) }));
}

// Who is calling (its name and colour, for the caret and the marks): the
// MCP client's name, or the local model of the chat.
let caller = { name: 'IA', color: '#8b5cf6' };
const callerInfo = () => caller;

/** Run a tool as the bridge does (also what the tests use and the chat).
 *  `who` = the AI's name (Claude, Codex, Ollama · qwen…). */
export async function callTool(name, args = {}, who = null) {
  const tool = TOOLS.get(name);
  if (!tool) throw new Error(`Herramienta desconocida: ${name}`);
  if (who) {
    const { aiColor } = await import('../editor/ai-marks.js');
    caller = { name: who, color: aiColor(who) };
  }
  return tool.run(args || {});
}

const text = (t) => [{ type: 'text', text: typeof t === 'string' ? t : JSON.stringify(t, null, 2) }];
const isAbs = (p) => /^([a-zA-Z]:[\\/]|\/|\\\\)/.test(p || '');

async function projectDir() {
  const root = await projectRoot();
  if (root) return root;
  const d = state.documents[state.activeIndex];
  return d && d.path ? dirOf(d.path) : null;
}
async function resolvePath(p) {
  if (!p) return null;
  if (isAbs(p)) return p;
  const base = await projectDir();
  if (!base) throw new Error('No hay proyecto abierto: da una ruta absoluta.');
  return joinPath(base, p);
}
function docByPath(path) {
  return state.documents.find((d) => !d.kind && d.path && samePath(d.path, path));
}
async function targetDoc(path) {
  if (!path) {
    const d = state.documents[state.activeIndex];
    if (!d || d.kind) throw new Error('No hay ningún documento activo. Indica «path».');
    return d;
  }
  const abs = await resolvePath(path);
  let d = docByPath(abs);
  if (!d) {
    // in a tab of its own, behind: the person stays where they are
    const ds = await import('../solid/stores/docStore.js');
    await ds.openPath(abs, { background: true });
    d = docByPath(abs);
  }
  if (!d) throw new Error(`No se pudo abrir ${abs}`);
  return d;
}
async function docText(d) {
  const { getDocContent } = await import('../editor/setup.js');
  return getDocContent(d.id) || '';
}
const aiName = () => (callerInfo() && callerInfo().name) || 'IA';
async function aiApply(d, changes) {
  const { applyAiChanges } = await import('../editor/setup.js');
  if (!applyAiChanges(d.id, changes, callerInfo())) throw new Error('El documento ya no está abierto.');
  if (d.path) historyNote(d.path, { by: aiName() }); // the next save is the AI's
}
const waitIdle = async (max = 600000) => {
  const t0 = Date.now();
  await new Promise((r) => setTimeout(r, 80));
  while ((state.compiling || state.compileQueued || state.pdfLoading) && Date.now() - t0 < max) await new Promise((r) => setTimeout(r, 120));
};

registerTool({
  name: 'pyx_state',
  title: 'Estado de Pyx',
  description: 'Resumen breve: documentos abiertos, carpeta del proyecto, última compilación y PDF. Para el contexto completo (selección, celda, sección, errores) usa pyx_context.',
  inputSchema: { type: 'object', properties: {} },
  annotations: { readOnlyHint: true },
  async run() {
    return text({
      project: await projectDir(),
      active: state.documents[state.activeIndex]?.path || null,
      documents: state.documents.filter((d) => !d.kind).map((d) => ({ path: d.path || `(sin guardar) ${d.fileName}`, modified: !!d.modified })),
      lastCompile: state.lastCompileOk === true ? 'ok' : state.lastCompileOk === 'warn' ? 'pdf con avisos/errores' : state.lastCompileOk === false ? 'falló' : 'sin compilar',
      pdf: state.lastPdfPath || null,
      kernel: state.kernelStatus,
    });
  },
});

registerTool({
  name: 'list_files',
  title: 'Listar archivos',
  description: 'Carpetas y archivos de una carpeta (relativa al proyecto o absoluta; por defecto, la del proyecto).',
  inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Carpeta' } } },
  annotations: { readOnlyHint: true },
  async run({ path }) {
    const dir = path ? await resolvePath(path) : await projectDir();
    const items = await readDir(dir);
    return text(items.map((i) => (i.is_dir ? `${i.name}/` : i.name)).join('\n') || '(vacía)');
  },
});

registerTool({
  name: 'read_document',
  title: 'Leer documento',
  description: 'El texto de un documento (.pltx, .tex, .bib, .py…): el abierto en Pyx con sus cambios sin guardar, o el del disco. Sin «path», el activo. Con from_line/to_line, solo esas líneas. Las líneas van numeradas.',
  inputSchema: { type: 'object', properties: { path: { type: 'string' }, from_line: { type: 'integer' }, to_line: { type: 'integer' } } },
  annotations: { readOnlyHint: true },
  async run({ path, from_line, to_line }) {
    let content;
    const abs = path ? await resolvePath(path) : null;
    const open = abs ? docByPath(abs) : state.documents[state.activeIndex];
    if (open && !open.kind) content = await docText(open);
    else if (abs && /\.pltx$/i.test(abs)) content = (await invoke('pltx_read', { path: abs, restore: false })).source || '';
    else if (abs) content = await readTextFile(abs);
    else throw new Error('No hay documento activo.');
    const lines = content.split('\n');
    const a = Math.max(1, from_line || 1), b = Math.min(lines.length, to_line || lines.length);
    if (open && !open.kind && from_line) {
      // the AI's caret shows where it is reading
      const { moveAiCaret } = await import('../editor/setup.js');
      let pos = 0;
      for (let k = 0; k < a - 1; k++) pos += lines[k].length + 1;
      moveAiCaret(open.id, pos, callerInfo());
    }
    return text(lines.slice(a - 1, b).map((l, i) => `${String(a + i).padStart(5)}  ${l}`).join('\n'));
  },
});

registerTool({
  name: 'edit_document',
  title: 'Editar documento',
  description: 'Sustituye en un documento un fragmento EXACTO (old_text, que debe aparecer una sola vez salvo replace_all) por new_text. El documento se abre en Pyx (en segundo plano) si no lo está; el cambio se ve al momento, con tu cursor y marcado para que la persona lo acepte o lo revierta, mientras ella sigue escribiendo: vuelve a leer antes de otro cambio. No guarda: usa save_document.',
  inputSchema: {
    type: 'object',
    properties: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' }, replace_all: { type: 'boolean' } },
    required: ['old_text', 'new_text'],
  },
  async run({ path, old_text: oldText, new_text: newText, replace_all: all }) {
    const d = await targetDoc(path);
    const content = await docText(d);
    const hits = [];
    for (let i = content.indexOf(oldText); i >= 0 && oldText; i = content.indexOf(oldText, i + oldText.length)) hits.push(i);
    if (!hits.length) throw new Error('old_text no aparece en el documento (copia el texto exacto con read_document).');
    if (hits.length > 1 && !all) throw new Error(`old_text aparece ${hits.length} veces: amplíalo para que sea único, o usa replace_all.`);
    const changes = (all ? hits : [hits[0]]).map((from) => ({ from, to: from + oldText.length, insert: newText }));
    await aiApply(d, changes);
    return text(`Hecho: ${changes.length} cambio(s) en ${d.path || d.fileName}. Sin guardar todavía.`);
  },
});

registerTool({
  name: 'write_document',
  title: 'Escribir documento',
  description: 'Crea un documento nuevo en el disco o reemplaza TODO el texto de uno (abierto o no) y lo abre en Pyx. Solo se marcan las líneas que cambian. Para cambios parciales usa edit_document.',
  inputSchema: { type: 'object', properties: { path: { type: 'string' }, text: { type: 'string' } }, required: ['path', 'text'] },
  async run({ path, text: body }) {
    const abs = await resolvePath(path);
    let open = docByPath(abs);
    if (!open && (await pathExists(abs))) {
      const ds = await import('../solid/stores/docStore.js');
      await ds.openPath(abs, { background: true });
      open = docByPath(abs);
    }
    if (open) {
      const changes = diffChanges(await docText(open), body);
      if (changes.length) await aiApply(open, changes);
      return text(`Reemplazado el texto de ${abs}: ${changes.length} bloque(s) cambiado(s), sin guardar.`);
    }
    await historyNote(abs, { by: aiName() });
    if (/\.pltx$/i.test(abs)) await invoke('pltx_write', { path: abs, source: body, outputs: null });
    else await writeTextFile(abs, body);
    const ds = await import('../solid/stores/docStore.js');
    await ds.openPath(abs, { background: true });
    return text(`Escrito y abierto: ${abs}`);
  },
});

registerTool({
  name: 'save_document',
  title: 'Guardar documento',
  description: 'Guarda un documento abierto (sin «path», el activo).',
  inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
  async run({ path }) {
    const d = await targetDoc(path);
    const ds = await import('../solid/stores/docStore.js');
    await ds.saveDocument(d, { interactive: false });
    return text(`Guardado: ${d.path || d.fileName}`);
  },
});

registerTool({
  name: 'compile',
  title: 'Compilar',
  description: 'Compila el documento activo (ejecuta sus celdas de Python, lee sus celdas de Excel y genera el PDF) y devuelve el resultado: si hay PDF, los errores y avisos con su archivo y línea. fresh=true recompila desde cero.',
  inputSchema: { type: 'object', properties: { fresh: { type: 'boolean' } } },
  async run({ fresh }) {
    const cm = await import('../compile/compiler.js');
    await waitIdle();
    await cm.compileActive(true, { force: true, fresh: !!fresh });
    await waitIdle();
    const { problems } = await import('../solid/stores/problemsStore.js');
    const list = (problems() || []).slice(0, 40).map((p) => `${p.severity || p.level || ''} ${p.file ? `${String(p.file).split(/[\\/]/).pop()}:` : ''}${p.line || ''} ${p.message || p.text || ''}`.trim());
    const avisos = (String(state.lastLog || '').match(/===== Avisos de Pyx =====[\s\S]*?\n\n/) || [''])[0].trim();
    return text({
      result: state.lastCompileOk === true ? 'PDF generado sin errores' : state.lastCompileOk === 'warn' ? 'PDF generado, con errores o avisos' : 'sin PDF',
      pdf: state.lastPdfPath || null,
      reason: state.compileReason || undefined,
      problems: list,
      pyxWarnings: avisos || undefined,
    });
  },
});

registerTool({
  name: 'get_problems',
  title: 'Problemas',
  description: 'Errores y avisos de la última compilación (archivo, línea y mensaje).',
  inputSchema: { type: 'object', properties: {} },
  annotations: { readOnlyHint: true },
  async run() {
    const { problems } = await import('../solid/stores/problemsStore.js');
    return text((problems() || []).slice(0, 80));
  },
});

registerTool({
  name: 'run_python',
  title: 'Ejecutar Python',
  description: 'Ejecuta código en el kernel de Python del documento (el mismo espacio de nombres que sus celdas: las variables calculadas están disponibles). Devuelve la salida, el resultado de la última expresión y las figuras como imágenes.',
  inputSchema: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] },
  async run({ code }) {
    if (!isTauri()) throw new Error('Solo en la app de escritorio.');
    const cr = await import('../editor/cell-runner.js');
    const cwd = await projectDir();
    const res = await cr.withKernelLock(() => cr.runCellCode(code, { cwd }));
    const out = [];
    const body = [res.stdout, res.result != null ? `→ ${typeof res.result === 'string' ? res.result : JSON.stringify(res.result)}` : '', res.stderr].filter(Boolean).join('\n');
    out.push({ type: 'text', text: (res.ok ? '' : 'ERROR\n') + (body || '(sin salida)') });
    for (const img of (res.images || []).slice(0, 4)) {
      const data = typeof img === 'string' ? img : img.data || img.png;
      if (data) out.push({ type: 'image', data: String(data).replace(/^data:image\/\w+;base64,/, ''), mimeType: 'image/png' });
    }
    return out;
  },
});

registerTool({
  name: 'read_excel',
  title: 'Leer Excel',
  description: 'Valores de un libro de Excel (.xlsx/.xlsm) o un CSV, como los lee \\celda: un rango («B2:D10»), una celda («E4»), una celda de otra hoja («Datos!B2») o un nombre definido.',
  inputSchema: { type: 'object', properties: { book: { type: 'string' }, sheet: { type: 'string' }, range: { type: 'string' } }, required: ['book', 'range'] },
  annotations: { readOnlyHint: true },
  async run({ book, sheet, range }) {
    const abs = await resolvePath(book);
    const [v] = await sheetValues(abs, sheet || null, [range]);
    if (!v || !v.ok) throw new Error((v && v.error) || 'No se pudo leer');
    return text({ grid: v.grid, formats: v.formats, warning: v.error || undefined });
  },
});

registerTool({
  name: 'pdf_page',
  title: 'Ver una página del PDF',
  description: 'Una página del PDF que muestra Pyx, como imagen, para comprobar cómo ha quedado (maquetación, tablas, figuras). Página 1 por defecto.',
  inputSchema: { type: 'object', properties: { page: { type: 'integer' }, scale: { type: 'number', description: '1 = 72 ppp; 2 por defecto' } } },
  annotations: { readOnlyHint: true },
  async run({ page, scale }) {
    const pv = await import('../pdf/preview.js');
    const data = await pv.renderPageImage(Math.max(1, page || 1), Math.min(4, Math.max(0.5, scale || 2)));
    if (!data) throw new Error('No hay PDF a la vista (compila primero).');
    return [{ type: 'image', data, mimeType: 'image/png' }];
  },
});

registerTool({
  name: 'open_document',
  title: 'Abrir documento',
  description: 'Abre un archivo en Pyx (un documento, una imagen, un PDF).',
  inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  async run({ path }) {
    const abs = await resolvePath(path);
    if (!(await pathExists(abs))) throw new Error(`No existe ${abs}`);
    const ds = await import('../solid/stores/docStore.js');
    await ds.openPath(abs);
    return text(`Abierto: ${abs}`);
  },
});

/* ---------------- context: what the person is doing, and the app itself ---------------- */

const SECTION_RE = /\\(part|chapter|section|subsection|subsubsection|paragraph)\*?\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/;
/** The outline of a text: [{ line, level, title }]. */
function outlineOf(content) {
  const out = [];
  content.split('\n').forEach((l, i) => {
    if (/^\s*%/.test(l)) return;
    const m = SECTION_RE.exec(l);
    if (m) out.push({ line: i + 1, level: m[1], title: m[2] });
  });
  return out;
}

/** A cell's last result as text (stdout, value, error), shortened. */
function outputText(out, max = 1500) {
  if (!out) return null;
  const parts = [];
  if (out.stdout) parts.push(String(out.stdout));
  if (out.result != null && out.result !== '') parts.push('→ ' + (typeof out.result === 'string' ? out.result : JSON.stringify(out.result)));
  if (out.stderr) parts.push('ERROR:\n' + String(out.stderr));
  if (Array.isArray(out.images) && out.images.length) parts.push(`(${out.images.length} figura(s))`);
  const t = parts.join('\n').replace(/\x1b\[[0-9;]*m/g, '');
  return t.length > max ? t.slice(0, max) + '\n…' : t;
}

async function cellsOf(d) {
  const { parseCellsText, cellKey } = await import('../editor/cell-parse.js');
  const { getOutput } = await import('../editor/cell-outputs.js');
  const content = await docText(d);
  return parseCellsText(content).map((c) => {
    const out = getOutput(d.id, cellKey(c));
    return {
      index: c.index + 1,
      lines: `${c.headerLine}-${c.endLine}`,
      headerLine: c.headerLine, endLine: c.endLine,
      code: c.code,
      ran: !!out && !out.running,
      ok: out ? out.ok !== false && !out.stderr : null,
      output: outputText(out),
    };
  });
}

registerTool({
  name: 'pyx_context',
  title: 'Contexto actual',
  description: 'TODO lo que la persona tiene delante, de una vez: documento activo, línea del cursor, el TEXTO SELECCIONADO (con sus líneas), la celda de Python y la sección donde está, el índice del documento, el resultado de la última compilación con sus primeros errores y el estado del kernel. Llámala al empezar y cada vez que te pidan algo sobre «esto», «lo seleccionado», «esta celda» o «este error». Luego lee el documento entero (read_document) para entender el contexto antes de editar solo lo pedido.',
  inputSchema: { type: 'object', properties: {} },
  annotations: { readOnlyHint: true },
  async run() {
    const d = state.documents[state.activeIndex];
    const out = {
      app: 'Pyx', project: await projectDir(),
      openDocuments: state.documents.filter((x) => !x.kind).map((x) => ({ path: x.path || `(sin guardar) ${x.fileName}`, modified: !!x.modified })),
      kernel: state.kernelStatus,
      lastCompile: state.lastCompileOk === true ? 'ok' : state.lastCompileOk === 'warn' ? 'pdf con avisos/errores' : state.lastCompileOk === false ? 'falló' : 'sin compilar',
      pdf: state.lastPdfPath || null,
    };
    if (d && !d.kind) {
      const content = await docText(d);
      const { getViewOfDoc } = await import('../editor/setup.js');
      const v = getViewOfDoc(d.id);
      out.active = { path: d.path || `(sin guardar) ${d.fileName}`, lines: content.split('\n').length, modified: !!d.modified };
      if (v) {
        const sel = v.state.selection.main;
        const lineA = v.state.doc.lineAt(sel.from), lineB = v.state.doc.lineAt(sel.to);
        out.cursor = { line: v.state.doc.lineAt(sel.head).number, column: sel.head - v.state.doc.lineAt(sel.head).from + 1 };
        if (!sel.empty) {
          const t = v.state.sliceDoc(sel.from, sel.to);
          out.selection = { fromLine: lineA.number, toLine: lineB.number, text: t.length > 6000 ? t.slice(0, 6000) + '\n…(recortado: lee esas líneas con read_document)' : t };
        }
        const outline = outlineOf(content);
        const cur = out.cursor.line;
        const sec = [...outline].reverse().find((o) => o.line <= cur);
        if (sec) out.section = sec;
        out.outline = outline.slice(0, 80);
        const cells = await cellsOf(d);
        const cell = cells.find((c) => cur >= c.headerLine && cur <= c.endLine);
        if (cell) out.cell = cell;
        out.cells = cells.length;
        const failed = cells.filter((c) => c.ok === false).map((c) => ({ index: c.index, lines: c.lines, output: c.output }));
        if (failed.length) out.cellsWithErrors = failed.slice(0, 5);
      }
    }
    try {
      const { problems } = await import('../solid/stores/problemsStore.js');
      const list = problems() || [];
      if (list.length) out.problems = list.slice(0, 12).map((p) => `${p.severity || p.level || ''} ${p.file ? `${String(p.file).split(/[\\/]/).pop()}:` : ''}${p.line || ''} ${p.message || p.text || ''}`.trim());
    } catch (_) { /* none */ }
    const avisos = (String(state.lastLog || '').match(/===== Avisos de Pyx =====[\s\S]*?\n\n/) || [''])[0].trim();
    if (avisos) out.pyxWarnings = avisos.slice(0, 2000);
    return text(out);
  },
});

registerTool({
  name: 'get_log',
  title: 'Registro de compilación',
  description: 'El registro completo de la última compilación (avisos de Pyx, tiempos y el .log de LaTeX). errors_only=true devuelve solo los errores con unas líneas de contexto, para localizar y corregir el fallo; grep filtra por un texto.',
  inputSchema: { type: 'object', properties: { errors_only: { type: 'boolean' }, grep: { type: 'string' }, tail: { type: 'integer', description: 'Últimas N líneas' } } },
  annotations: { readOnlyHint: true },
  async run({ errors_only: errs, grep, tail }) {
    const log = String(state.lastLog || '');
    if (!log) return text('No hay registro: todavía no se ha compilado (usa compile).');
    let lines = log.split('\n');
    if (errs) {
      const avisosBlock = (log.match(/===== Avisos de Pyx =====[\s\S]*?\n\n/) || [''])[0];
      lines = log.replace(avisosBlock, '').split('\n');
      const keep = new Set();
      lines.forEach((l, i) => {
        if (/^!|^l\.\d+|Error|error:|Undefined control sequence|Missing|Emergency stop|Traceback|Fatal/i.test(l)) for (let k = Math.max(0, i - 2); k <= Math.min(lines.length - 1, i + 4); k++) keep.add(k);
      });
      const picked = [...keep].sort((a, b) => a - b).map((i) => lines[i]);
      if (!picked.length && !avisosBlock) return text('Sin errores en el registro.');
      lines = [avisosBlock.trim(), ...picked].filter(Boolean);
    }
    if (grep) { const g = grep.toLowerCase(); lines = lines.filter((l) => l.toLowerCase().includes(g)); }
    if (tail) lines = lines.slice(-Math.max(1, tail));
    const t = lines.join('\n');
    return text(t.length > 60000 ? '…' + t.slice(-60000) : t);
  },
});

registerTool({
  name: 'list_cells',
  title: 'Celdas de Python',
  description: 'Las celdas de Python (%#python … %#end) de un documento (sin «path», el activo): número, líneas, código y su última salida o error. Para revisar o cambiar «la celda 3», léela aquí y edítala con edit_document.',
  inputSchema: { type: 'object', properties: { path: { type: 'string' }, index: { type: 'integer', description: 'Solo esta celda (1 = la primera)' } } },
  annotations: { readOnlyHint: true },
  async run({ path, index }) {
    const d = await targetDoc(path);
    const cells = await cellsOf(d);
    const pick = index ? cells.filter((c) => c.index === index) : cells;
    if (!pick.length) return text(index ? `No hay celda ${index} (el documento tiene ${cells.length}).` : 'El documento no tiene celdas de Python.');
    return text(pick.map(({ headerLine, endLine, ...c }) => c));
  },
});

registerTool({
  name: 'point_at',
  title: 'Señalar una línea',
  description: 'Lleva tu cursor (visible para la persona, con tu nombre) a una línea de un documento y, si quieres, deja una nota breve junto a él («aquí falta la unidad»). Úsala para señalar dónde está un error o lo que vas a cambiar.',
  inputSchema: { type: 'object', properties: { path: { type: 'string' }, line: { type: 'integer' }, note: { type: 'string' }, reveal: { type: 'boolean', description: 'Llevar también la vista de la persona a esa línea' } }, required: ['line'] },
  async run({ path, line, note, reveal }) {
    const d = await targetDoc(path);
    const content = await docText(d);
    const lines = content.split('\n');
    const ln = Math.max(1, Math.min(lines.length, line));
    let pos = 0;
    for (let k = 0; k < ln - 1; k++) pos += lines[k].length + 1;
    const { moveAiCaret } = await import('../editor/setup.js');
    const who = callerInfo();
    moveAiCaret(d.id, pos, note ? { ...who, name: `${who.name} · ${String(note).slice(0, 80)}` } : who);
    if (reveal) {
      try { (await import('../ai/marks-commands.js')).locateAi(); } catch (_) { /* no view */ }
    }
    return text(`Señalada la línea ${ln} de ${d.path || d.fileName}.`);
  },
});

/** Pyx's own folders. */
async function appPaths() {
  if (!isTauri()) return { version: state.appVersion || null, note: 'Fuera de la app de escritorio no hay carpetas.' };
  try { return await invoke('app_paths'); } catch (_) { return {}; }
}

registerTool({
  name: 'pyx_app',
  title: 'La app y sus carpetas',
  description: 'Cómo está organizada Pyx en este equipo: versión, carpeta de instalación, el manual de usuario (PDF), los ejemplos, la guía para IAs (sintaxis y funciones), y la carpeta de configuración (config.json, theme.css, plantillas de tablas/figuras, macros, símbolos) con lo que contiene cada archivo. Puedes leer esos archivos con read_document y, si la persona lo pide, cambiarlos con write_document o edit_document.',
  inputSchema: { type: 'object', properties: {} },
  annotations: { readOnlyHint: true },
  async run() {
    const p = await appPaths();
    let configFiles = [];
    if (p.config) {
      try {
        const walk = async (dir, rel = '', depth = 0) => {
          for (const it of await readDir(dir)) {
            const r = rel ? `${rel}/${it.name}` : it.name;
            if (it.is_dir) { if (depth < 2) await walk(joinPath(dir, it.name), r, depth + 1); } else configFiles.push(r);
          }
        };
        await walk(p.config);
      } catch (_) { configFiles = []; }
    }
    return text({
      ...p,
      configFiles,
      whatIsWhat: {
        'config/config.json': 'todos los ajustes de Configuración (se reescribe al cambiar uno)',
        'config/theme.css': 'el tema «Personalizado» (CSS)',
        'config/templates/tables/*.tex': 'plantillas del asistente de tablas',
        'config/templates/figures/*.tex': 'plantillas de figuras',
        'config/templates/files/*.tex': 'cómo se inserta un archivo arrastrado',
        'config/macros.json': 'macros de la persona',
        'config/symbols.json': 'símbolos propios del panel de símbolos',
        'skill/SKILL.md y skill/referencia/*.md': 'la guía de Pyx para IAs: léela con pyx_guide',
        'manual': 'manual de usuario completo en PDF (español e inglés)',
        'ejemplos / examples': 'proyectos de ejemplo (memoria de cálculo, handcalcs, cuadernos, tablas, Excel)',
      },
      web: 'https://lorgioo.github.io/Pyx-web/ (manual en HTML: /manual/)',
    });
  },
});

const GUIDE_TOPICS = {
  resumen: 'SKILL.md', sintaxis: 'referencia/sintaxis.md', funciones: 'referencia/funciones.md',
  problemas: 'referencia/problemas.md', app: 'referencia/app.md', kernel: 'referencia/kernel.md',
  ejemplos: 'referencia/ejemplos.md', desarrollo: 'referencia/desarrollo.md',
  word: 'referencia/word-con-ia.md',
};
/** One topic of the guide for AIs bundled with Pyx (null if not found). */
export async function readGuide(topic = 'resumen') {
  const rel = GUIDE_TOPICS[topic] || GUIDE_TOPICS.resumen;
  const p = await appPaths();
  if (p.skill) {
    try { return await readTextFile(joinPath(p.skill, rel)); } catch (_) { /* fall through */ }
  }
  try {
    const r = await fetch(`https://lorgioo.github.io/Pyx-web/skill/pyx/${rel}`);
    if (r.ok) return await r.text();
  } catch (_) { /* offline */ }
  return null;
}

registerTool({
  name: 'pyx_guide',
  title: 'Guía de Pyx',
  description: 'La guía de Pyx para IAs, para escribir código que funcione a la primera: «resumen» (reglas de oro y sintaxis esencial: léelo antes de escribir nada), «sintaxis» (celdas, \\py, \\pyif, handcalcs, \\celda), «funciones» (todas las funciones de la app), «problemas» (diagnóstico de errores), «app», «kernel», «ejemplos», «desarrollo» y «word» (exportar a Word tú mismo: leer todo el proyecto, convertir y revisar contra el PDF).',
  inputSchema: { type: 'object', properties: { topic: { type: 'string', enum: Object.keys(GUIDE_TOPICS) } } },
  annotations: { readOnlyHint: true },
  async run({ topic }) {
    const t = await readGuide(topic || 'resumen');
    if (!t) throw new Error('La guía no está disponible en este equipo.');
    return text(t);
  },
});

/* ---------------- the bridge with mcp.rs ---------------- */

let started = false;
/** Answer the calls mcp.rs passes on (once, at start-up). */
export function startMcpBridge() {
  if (started || !isTauri()) return;
  started = true;
  // the tools, for the stdio bridge to answer «tools/list» while Pyx is
  // closed (the AI app sees them before Pyx opens)
  invoke('mcp_cache_tools', { tools: listTools() }).catch(() => {});
  onAppEvent('mcp:call', async (msg) => {
    const { id, method, params, client } = msg || {};
    let result;
    try {
      if (method === 'tools/list') result = { tools: listTools() };
      else if (method === 'tools/call') {
        const tool = TOOLS.get(params && params.name);
        if (!tool) throw new Error(`Herramienta desconocida: ${params && params.name}`);
        state.mcpActivity = `${client ? `${client} · ` : ''}${tool.title || tool.name}…`;
        const content = await callTool(tool.name, params && params.arguments, client || 'IA');
        result = { content };
      } else throw new Error(`Método no admitido: ${method}`);
    } catch (e) {
      result = method === 'tools/call'
        ? { content: [{ type: 'text', text: String((e && e.message) || e) }], isError: true }
        : { tools: [] };
    } finally {
      state.mcpActivity = '';
    }
    invoke('mcp_reply', { id, result }).catch(() => {});
  });
}
