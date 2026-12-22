// The turn of a model inside Pyx: it answers, calls the same tools as the MCP
// server (js/mcp/tools.js), sees their results and answers again, so a local
// model reads, edits, compiles and runs Python exactly as Claude or Codex do.
// The Word export asks it questions through here too (tools: false).
import { listTools, callTool } from '../mcp/tools.js';
import { t } from '../core/i18n.js';
import { ask, ollamaInfo, trimBase, isLocal } from './transport.js';

export const SYSTEM = (lang) => (lang === 'en'
  ? 'You are the assistant INSIDE Pyx, a LaTeX editor with Python cells. The person\'s last message comes with the current context of the app (document, cursor, SELECTED text, cell, section, last errors) and its text: «this» or «the selection» is there. Do the work with the tools, do not describe it: edit_document to change ONLY what is asked (copy the EXACT text, without line numbers), read_document for the rest of the text or another file, compile to check, get_log (errors_only) and list_cells to see what failed. The person may be typing in the same document: read again before another change. If a tool answers ERROR, correct the call. Never say something is done if its tool did not confirm it. Do not save unless asked. pyx_guide has the full syntax. Answer briefly, in the person\'s language.'
  : 'Eres el asistente que trabaja DENTRO de Pyx, un editor LaTeX con celdas de Python. El último mensaje de la persona llega con el contexto actual de la app (documento, cursor, TEXTO SELECCIONADO, celda, sección, últimos errores) y su texto: «esto» o «lo seleccionado» está ahí. Haz el trabajo con las herramientas, no lo describas: edit_document para cambiar SOLO lo que se pide (copia el texto EXACTO, sin los números de línea), read_document para el resto del texto u otro archivo, compile para comprobar, get_log (errors_only) y list_cells para ver qué falló. La persona puede estar escribiendo en el mismo documento: vuelve a leer antes de otro cambio. Si una herramienta responde ERROR, corrige la llamada. No digas que algo está hecho si su herramienta no lo ha confirmado. No guardes salvo que te lo pidan. pyx_guide tiene toda la sintaxis. Responde breve, en el idioma de la persona.');

/* ---------------- fitting in the model's memory ---------------- */

/** The context Pyx asks of a local model, unless the person sets another. */
export const LOCAL_CTX = 16384;
const CLOUD_CTX = 128000;
const CHARS = 3; // per token, on the safe side for Spanish, LaTeX and JSON

const sizeOf = (m) => (Array.isArray(m.content)
  ? m.content.reduce((n, p) => n + (p.type === 'text' ? p.text.length : 1500 * CHARS), 0)
  : (m.content || '').length) + (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0) + 20;
const total = (list) => list.reduce((n, m) => n + sizeOf(m), 0);

/** A copy of the conversation that fits in `max` characters: old results of
 *  tools go first, then whole old turns; the instructions and what is being
 *  asked now always stay. */
export function fit(messages, max) {
  const out = messages.map((m) => ({ ...m }));
  let over = total(out) - max;
  const shorten = (m, keep) => {
    const before = sizeOf(m);
    m.content = `${String(m.content).slice(0, keep)}\n…(${t('recortado: pídelo otra vez si lo necesitas', 'cut: ask for it again if you need it')})`;
    over -= before - sizeOf(m);
  };
  const results = out.filter((m) => m.role === 'tool' && m.content.length > 300);
  for (const m of results.slice(0, -2)) if (over > 0) shorten(m, 120);
  const first = out.findIndex((m) => m.role !== 'system');
  while (over > 0) {
    const next = out.findIndex((m, i) => i > first && m.role === 'user' && !m.fromTool);
    if (next < 0) break;
    over -= total(out.splice(first, next - first));
  }
  for (const m of results.slice(-2)) if (over > 0) shorten(m, Math.max(300, m.content.length - over - 100));
  return out.map(({ fromTool, ...m }) => m);
}

/* ---------------- one turn ---------------- */

const MAX_ROUNDS = 40;
// Not in the chat: its context already says it.
const REDUNDANT = new Set(['pyx_state']);

/**
 * Run one turn. `messages` (OpenAI format) grows, and is always left ready
 * for the next one, whatever happens: every call has its result.
 * cb: { onStart(), onThink(), onText(fullText), onNoTools(), onNote(text),
 *       onTool({id, name, args, state: 'run'|'ok'|'error', result}) }
 */
export async function runTurn({ base, model, apiKey, messages, name, signal, cb = {}, tools = true, ctx = 0, think = false }) {
  base = trimBase(base);
  const stopped = signal && new Promise((_, no) => { signal.addEventListener('abort', () => no(signal.reason), { once: true }); });
  stopped?.catch(() => {});
  const orStop = (p) => (stopped ? Promise.race([p, stopped]) : p);
  // what earlier turns thought: only the turn in course may need it back
  for (const m of messages) { delete m.reasoning_content; delete m.reasoning; delete m.thinking; }
  let partial = '';
  try {
    const ollama = await ollamaInfo(base, model, signal);
    let size = +ctx || (isLocal(base) ? LOCAL_CTX : CLOUD_CTX);
    if (!tools) size = Math.max(size, Math.min(32768, Math.ceil(total(messages) / CHARS) + 4096));
    if (ollama) size = Math.min(size, ollama.ctx);
    let useTools = tools && ollama?.tools !== false;
    if (tools && !useTools) cb.onNoTools?.();
    let sees = ollama ? ollama.vision : !isLocal(base);
    let last = '', repeated = 0;
    const failed = new Map(); // call → times
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const list = useTools ? listTools().filter((x) => !REDUNDANT.has(x.name) && (sees || x.name !== 'pdf_page'))
        .map((x) => ({ type: 'function', function: { name: x.name, description: x.description, parameters: x.inputSchema } })) : [];
      partial = '';
      cb.onStart?.();
      let a;
      try {
        // a quarter of the memory is for the answer
        const room = size * CHARS * 0.75 - (list.length ? JSON.stringify(list).length : 0);
        a = await ask({
          base, model, apiKey, tools: list, ctx: size, think, ollama, signal, messages: fit(messages, room),
          onThink: cb.onThink, onText: (x) => { partial = x; cb.onText?.(x); },
        });
      } catch (e) {
        if (signal?.aborted || !(e.status >= 400 && e.status < 500) || partial) throw e;
        // What this model cannot take, said by its server: without it, go on.
        if (/context|too long|too large|maximum.*tokens|n_ctx/i.test(e.message) && size > 4096) { size /= 2; continue; }
        if (sees && /image|vision|multimodal/i.test(e.message)) {
          sees = false;
          messages.splice(0, messages.length, ...messages.filter((m) => !m.fromTool));
          continue;
        }
        if (useTools && /tool|function/i.test(e.message)) { useTools = false; cb.onNoTools?.(); continue; }
        throw e;
      }
      partial = '';
      if (!a.text && !a.calls.length) throw new Error(t('El modelo no ha respondido nada. Prueba otra vez, con una petición más corta o con otro modelo.', 'The model answered nothing. Try again, with a shorter request or another model.'));
      messages.push({
        role: 'assistant', content: a.text, ...(a.calls.length ? a.reasoning : {}),
        ...(a.calls.length ? { tool_calls: a.calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: validJson(c.args) }, ...(c.extra ? { extra_content: c.extra } : {}) })) } : {}),
      });
      if (a.finish === 'length') cb.onNote?.(t('La respuesta se ha cortado: el modelo llegó a su límite. Escribe «sigue» para que continúe.', 'The answer was cut: the model reached its limit. Write «go on» to continue.'));
      if (!a.calls.length) return;
      const images = [];
      for (const c of a.calls) {
        const same = `${c.name} ${c.args}`;
        repeated = same === last ? repeated + 1 : 0;
        last = same;
        if (repeated >= 3 || failed.get(same) >= 2) throw new Error(t('El modelo repite la misma acción sin avanzar. Pídeselo de otra forma o prueba otro modelo.', 'The model repeats the same action and gets nowhere. Ask in another way or try another model.'));
        const ev = { id: Symbol(c.id), name: c.name, args: {} };
        let out;
        try {
          ev.args = parseArgs(c.args);
          cb.onTool?.({ ...ev, state: 'run' });
          const content = await orStop(callTool(c.name, ev.args, name));
          out = content.map((x) => (x.type === 'text' ? x.text : sees ? '(imagen adjunta)' : '(imagen: este modelo no ve imágenes)')).join('\n');
          if (sees) for (const x of content) if (x.type === 'image') images.push({ type: 'image_url', image_url: { url: `data:${x.mimeType};base64,${x.data}` } });
          cb.onTool?.({ ...ev, state: 'ok', result: out });
        } catch (e) {
          if (signal?.aborted) throw e;
          failed.set(same, (failed.get(same) || 0) + 1);
          out = `ERROR: ${e?.message || e}`;
          cb.onTool?.({ ...ev, state: 'error', result: out });
        }
        const keep = Math.min(60000, Math.floor(size * CHARS * 0.35));
        messages.push({ role: 'tool', tool_call_id: c.id, content: out.length > keep ? `${out.slice(0, keep)}\n…(${t('recortado: pide menos de una vez, p. ej. con from_line y to_line', 'cut: ask for less at a time, e.g. with from_line and to_line')})` : out });
      }
      // only the person's side may carry images
      if (images.length) messages.push({ role: 'user', fromTool: true, content: [{ type: 'text', text: '(imágenes de las herramientas)' }, ...images] });
    }
    throw new Error(t(`El modelo lleva ${MAX_ROUNDS} pasos seguidos y se ha parado. Escribe «sigue» si va por buen camino.`, `The model took ${MAX_ROUNDS} steps in a row and was stopped. Write «go on» if it is on the right track.`));
  } catch (e) {
    if (!signal?.aborted) throw e;
  } finally {
    const at = messages.findLastIndex((m) => m.role === 'assistant');
    const done = messages.slice(at + 1).filter((m) => m.role === 'tool').length;
    for (const c of messages[at]?.tool_calls?.slice(done) || []) messages.push({ role: 'tool', tool_call_id: c.id, content: '(detenido)' });
    const end = messages.at(-1);
    if (partial || end?.role === 'tool' || end?.fromTool || (signal?.aborted && end?.role === 'user')) messages.push({ role: 'assistant', content: partial || '(interrumpido)' });
  }
}

/** The arguments of a call. LaTeX brings bars that JSON does not know
 *  («\py», «\section»): they are meant as they are. */
function parseArgs(s) {
  let v;
  try { v = JSON.parse(s || '{}'); } catch (e) {
    try { v = JSON.parse(s.replace(/\\(["\\/bfnrt]|u[\da-f]{4})|\\/gi, (m, known) => (known ? m : '\\\\'))); } catch (_) {
      throw new Error(`los argumentos no son JSON válido (${e.message}). Repite la llamada con el JSON completo.`);
    }
  }
  return v && typeof v === 'object' ? v : {};
}
const validJson = (s) => { try { return JSON.stringify(parseArgs(s)); } catch (_) { return '{}'; } };
