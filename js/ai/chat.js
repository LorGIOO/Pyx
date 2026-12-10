// The chat of Pyx with a local model (Ollama, LM Studio, Jan, llama.cpp,
// vLLM, LocalAI…) or any OpenAI-compatible endpoint: the same tools as the
// MCP server (js/mcp/tools.js), so a local model reads, edits, compiles and
// runs Python exactly as Claude or Codex do — with its own caret and marks.
//
// http://localhost goes through Rust (src-tauri/src/ai.rs: the page's CSP
// cannot reach it); https:// through the page's own fetch.
import { invoke, isTauri, onAppEvent } from '../core/platform.js';
import { listTools, callTool } from '../mcp/tools.js';

/* ---------------- transport ---------------- */

let reqId = 1;
const handlers = new Map(); // id → { onData, done }
let listening = null;
function listen() {
  if (listening) return listening;
  listening = Promise.all([
    onAppEvent('ai:chunk', ({ id, data }) => { const h = handlers.get(id); if (h) h.onData(data); }),
    onAppEvent('ai:done', (p) => { const h = handlers.get(p.id); if (h) { handlers.delete(p.id); h.done(p); } }),
  ]);
  return listening;
}

/** POST json; `onData` gets each SSE `data:` line. Resolves {status, body}.
 *  `signal` stops it. */
export async function postStream(url, headers, body, onData, signal) {
  if (/^http:\/\//i.test(url)) {
    if (!isTauri()) throw new Error('Los servidores locales solo se alcanzan desde la app de escritorio.');
    await listen();
    const id = reqId++;
    return new Promise((resolve, reject) => {
      handlers.set(id, {
        onData,
        done: (p) => (p.error && !signal?.aborted ? reject(new Error(p.error)) : resolve({ status: p.status, body: p.body || '' })),
      });
      if (signal) signal.addEventListener('abort', () => { invoke('ai_http_cancel', { id }); }, { once: true });
      invoke('ai_http_stream', { id, url, headers, body: JSON.stringify(body) }).catch((e) => { handlers.delete(id); reject(e); });
    });
  }
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal });
  const ct = res.headers.get('content-type') || '';
  if (!res.ok || !ct.includes('event-stream') || !res.body) return { status: res.status, body: await res.text() };
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let pending = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    pending += dec.decode(value, { stream: true });
    let i;
    while ((i = pending.indexOf('\n')) >= 0) {
      const line = pending.slice(0, i).trim();
      pending = pending.slice(i + 1);
      if (line.startsWith('data:')) onData(line.slice(5).trim());
    }
  }
  return { status: res.status, body: '' };
}

/* ---------------- endpoints ---------------- */

const trimBase = (b) => String(b || '').trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
/** The models an endpoint offers (https ones; http ones are probed in Rust). */
export async function modelsOf(base, apiKey) {
  const b = trimBase(base);
  if (/^http:\/\//i.test(b)) {
    const found = await invoke('ai_probe_local', { extra: [b] });
    const hit = (found || []).find((f) => trimBase(f.base) === b);
    return hit ? hit.models : [];
  }
  const res = await fetch(`${b}/models`, { headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {} });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  const j = await res.json();
  return (j.data || j.models || []).map((m) => m.id || m.name).filter(Boolean);
}

/* ---------------- the conversation ---------------- */

export const SYSTEM = (lang) => (lang === 'en'
  ? 'You are an assistant working INSIDE Pyx, a LaTeX editor with Python cells (.pltx documents: %#python … %#end cells, \\py{expr} prints a value into the text, \\celda reads Excel). Each message from the person comes with the current context of the app (active document, cursor, the SELECTED text, the cell and section it is in, the last errors). How to work: understand the whole document first (read_document), then change ONLY what is asked with edit_document (the EXACT text); if asked to improve the selection, edit those lines and nothing else. Compile to check (compile), and read what failed with get_problems, get_log (errors_only) and list_cells; point at a line with point_at. pyx_guide has the syntax and every function of Pyx, and pyx_app where the manual, the examples and the settings folder are. The person may be typing in the same document at the same time: read again before each change. Do not save unless asked. Answer briefly, in the person\'s language.'
  : 'Eres un asistente que trabaja DENTRO de Pyx, un editor LaTeX con celdas de Python (documentos .pltx: celdas %#python … %#end, \\py{expr} escribe un valor en el texto, \\celda lee Excel). Cada mensaje de la persona llega con el contexto actual de la app (documento activo, cursor, el TEXTO SELECCIONADO, la celda y la sección donde está, los últimos errores). Forma de trabajar: entiende primero el documento entero (read_document) y cambia SOLO lo que se pide con edit_document (el texto EXACTO); si te piden mejorar lo seleccionado, edita esas líneas y nada más. Compila para comprobar (compile) y lee lo que falló con get_problems, get_log (errors_only) y list_cells; señala una línea con point_at. pyx_guide tiene la sintaxis y todas las funciones de Pyx, y pyx_app dónde están el manual, los ejemplos y la carpeta de configuración. La persona puede estar escribiendo en el mismo documento a la vez: vuelve a leer antes de cada cambio. No guardes salvo que te lo pidan. Responde breve, en el idioma de la persona.');

const openaiTools = () => listTools().map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } }));

const contentText = (content) => (content || []).map((c) => (c.type === 'text' ? c.text : c.type === 'image' ? '[imagen: el modelo no la ve]' : '')).join('\n');

/**
 * Run one turn: the model answers, calls tools, sees their results, answers
 * again… until it stops calling tools. `messages` (OpenAI format) grows.
 * cb: { onText(fullText), onTool({name, args, state:'run'|'ok'|'error', result}), onStart() }
 */
export async function runTurn({ base, model, apiKey, messages, name, signal, cb = {}, tools = true }) {
  const url = `${trimBase(base)}/chat/completions`;
  const headers = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
  let useTools = tools;
  for (let round = 0; round < 16; round++) {
    if (signal?.aborted) return;
    let text = '';
    const calls = [];
    cb.onStart && cb.onStart();
    const body = { model, messages, stream: true, ...(useTools ? { tools: openaiTools(), tool_choice: 'auto' } : {}) };
    const onData = (d) => {
      if (!d || d === '[DONE]') return;
      let j;
      try { j = JSON.parse(d); } catch (_) { return; }
      const ch = j.choices && j.choices[0];
      if (!ch) return;
      const delta = ch.delta || ch.message || {};
      if (delta.content) { text += delta.content; cb.onText && cb.onText(text); }
      for (const tc of delta.tool_calls || []) {
        const k = tc.index ?? calls.length;
        const c = calls[k] || (calls[k] = { id: tc.id || `call_${round}_${k}`, name: '', args: '' });
        if (tc.id) c.id = tc.id;
        if (tc.function?.name) c.name += tc.function.name;
        if (tc.function?.arguments) c.args += typeof tc.function.arguments === 'string' ? tc.function.arguments : JSON.stringify(tc.function.arguments);
      }
    };
    let res;
    try {
      res = await postStream(url, headers, body, onData, signal);
    } catch (e) {
      if (signal?.aborted) return;
      throw e;
    }
    if (signal?.aborted) return;
    if (res.status >= 400) {
      // a model without tool calling: go on without the tools, once
      if (useTools && /tool|function/i.test(res.body)) { useTools = false; cb.onNoTools && cb.onNoTools(); round--; continue; }
      throw new Error(`${res.status}: ${String(res.body).slice(0, 400)}`);
    }
    if (res.body && !text && !calls.length) {
      // the server answered all at once (no streaming)
      try { onData(res.body); } catch (_) { /* not JSON */ }
    }
    const real = calls.filter((c) => c && c.name);
    messages.push({ role: 'assistant', content: text || (real.length ? null : ''), ...(real.length ? { tool_calls: real.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.args || '{}' } })) } : {}) });
    if (!real.length) return;
    for (const c of real) {
      if (signal?.aborted) return;
      let args = {};
      try { args = c.args ? JSON.parse(c.args) : {}; } catch (_) { /* bad JSON: no args */ }
      cb.onTool && cb.onTool({ id: c.id, name: c.name, args, state: 'run' });
      let out;
      try {
        out = contentText(await callTool(c.name, args, name));
        cb.onTool && cb.onTool({ id: c.id, name: c.name, args, state: 'ok', result: out });
      } catch (e) {
        out = `ERROR: ${(e && e.message) || e}`;
        cb.onTool && cb.onTool({ id: c.id, name: c.name, args, state: 'error', result: out });
      }
      messages.push({ role: 'tool', tool_call_id: c.id, content: out.slice(0, 60000) });
    }
  }
}
