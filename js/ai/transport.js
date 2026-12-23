// One request to a language model, whoever serves it: the OpenAI API
// (LM Studio, Jan, llama.cpp, vLLM and the providers on the internet) or
// Ollama's own, the only door where Pyx can ask for a context that fits — on
// most computers Ollama's default (4k tokens) is smaller than Pyx's
// instructions, and it cuts the conversation without a word.
//
// In the app the request goes through Rust (src-tauri/src/ai/stream.rs): the
// page cannot reach http://localhost, nor the providers that refuse browsers.
import { invoke, isTauri, onAppEvent } from '../core/platform.js';
import { t } from '../core/i18n.js';

/* ---------------- HTTP ---------------- */

let reqId = 1;
const flying = new Map(); // id → { onLine, done }
let listening = null;
const listen = () => (listening ||= Promise.all([
  onAppEvent('ai:chunk', ({ id, data }) => flying.get(id)?.onLine(data)),
  onAppEvent('ai:done', (p) => { flying.get(p.id)?.done(p); flying.delete(p.id); }),
]));

/** POST json. A streamed answer comes line by line to `onLine`; any other,
 *  whole. → {status, body}. `signal` ends it at once. */
async function post(url, headers, json, { onLine = () => {}, signal } = {}) {
  signal?.throwIfAborted();
  const body = JSON.stringify(json);
  if (isTauri()) {
    await listen();
    const id = reqId++;
    return new Promise((resolve, reject) => {
      const stop = () => { flying.delete(id); invoke('ai_http_cancel', { id }).catch(() => {}); reject(signal.reason); };
      const end = (fn, v) => { signal?.removeEventListener('abort', stop); fn(v); };
      flying.set(id, { onLine, done: (p) => (p.error ? end(reject, new Error(p.error)) : end(resolve, p)) });
      signal?.addEventListener('abort', stop, { once: true });
      invoke('ai_http_stream', { id, url, headers, body }).catch((e) => { flying.delete(id); end(reject, e); });
    });
  }
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body, signal });
  if (!res.ok || !/event-stream|ndjson/.test(res.headers.get('content-type') || '')) return { status: res.status, body: await res.text() };
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let pending = '';
  for (;;) {
    const { value, done } = await reader.read();
    const lines = (pending + dec.decode(value, { stream: !done })).split('\n');
    pending = done ? '' : lines.pop();
    lines.forEach(onLine);
    if (done) return { status: res.status, body: '' };
  }
}

/* ---------------- endpoints ---------------- */

export const trimBase = (b) => String(b || '').trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
export const isLocal = (base) => /^http:/i.test(base);
const auth = (key) => (key ? { Authorization: `Bearer ${key}` } : {});

/** The chat models an endpoint offers. Throws with the server's own reason. */
export const modelsOf = (base, key) => invoke('ai_models', { base: trimBase(base), key: key || '' });

const known = new Map();
/** What Ollama says of a model: {ctx, tools, vision, thinks}; null: not Ollama. */
export async function ollamaInfo(base, model, signal) {
  if (!isLocal(base)) return null;
  const id = `${base} ${model}`;
  if (!known.has(id)) {
    const { status, body } = await post(`${base.replace(/\/v1$/, '')}/api/show`, {}, { model }, { signal });
    let j = {};
    try { j = JSON.parse(body); } catch (_) { /* another server */ }
    if (status !== 200 || !j?.model_info) { known.set(id, null); return null; }
    const has = (c) => !j.capabilities || j.capabilities.includes(c);
    const ctx = Object.entries(j.model_info).find(([k]) => k.endsWith('.context_length'));
    known.set(id, { ctx: ctx ? +ctx[1] : 8192, tools: has('tools'), thinks: !!j.capabilities?.includes('thinking'), vision: !!j.capabilities?.includes('vision') });
  }
  return known.get(id);
}

/* ---------------- one answer ---------------- */

/** The messages as Ollama's API wants them (Pyx keeps them as OpenAI's). */
export function toOllama(messages) {
  const names = new Map();
  return messages.map(({ role, content, tool_calls: calls, tool_call_id: id, thinking }) => {
    const parts = Array.isArray(content) ? content : [{ type: 'text', text: content || '' }];
    const out = { role, content: parts.filter((p) => p.type === 'text').map((p) => p.text).join('\n') };
    const images = parts.filter((p) => p.type === 'image_url').map((p) => p.image_url.url.replace(/^data:[^,]*,/, ''));
    if (images.length) out.images = images;
    if (thinking) out.thinking = thinking;
    if (calls) out.tool_calls = calls.map((c) => { names.set(c.id, c.function.name); return { function: { name: c.function.name, arguments: JSON.parse(c.function.arguments) } }; });
    if (id) out.tool_name = names.get(id);
    return out;
  });
}

// Reasoning models: what they think is not the answer.
const THINK = /<think(?:ing)?>[\s\S]*?(?:<\/think(?:ing)?>|$)/g;
// Some leave out the opening tag: all before the closing one is thought.
const THOUGHT = /^[\s\S]*<\/think(?:ing)?>/;
const said = (raw) => raw.replace(THINK, '').replace(THOUGHT, '');
const REASONING = ['reasoning_content', 'reasoning', 'thinking'];
// A call the server did not recognise and left in the text (llama.cpp, vLLM
// without their tool parser).
const CALL_TEXT = /<tool_call>\s*(\{[\s\S]*?\})\s*(?:<\/tool_call>|$)/g;

let callSeq = 1;
/** Reads an answer, line by line or whole. `raw` is all its text. */
export function answerReader({ onText, onThink } = {}) {
  const a = { raw: '', text: '', calls: [], reasoning: {}, finish: '', error: '' };
  const call = (tc) => {
    const f = tc.function || {};
    // Some servers give every call the same index; others, none at all.
    let c = tc.index == null ? (f.name ? null : a.calls.at(-1)) : a.calls.findLast((x) => x.index === tc.index);
    if (c && f.name && tc.id && tc.id !== c.id) c = null;
    if (!c) a.calls.push(c = { index: tc.index, id: tc.id || `pyx_${callSeq++}`, name: '', args: '' });
    c.name ||= f.name || '';
    if (f.arguments) c.args += typeof f.arguments === 'string' ? f.arguments : JSON.stringify(f.arguments);
    if (tc.extra_content) c.extra = tc.extra_content; // Gemini wants its signature back
  };
  a.line = (line) => {
    let j;
    try { j = JSON.parse(String(line).replace(/^data:/, '')); } catch (_) { return; } // «event:», «[DONE]», a comment
    if (j?.error) a.error = typeof j.error === 'string' ? j.error : j.error.message || JSON.stringify(j.error);
    const choice = j?.choices?.[0];
    const d = choice ? choice.delta || choice.message : j?.message;
    a.finish = choice?.finish_reason || j?.done_reason || a.finish;
    if (!d) return;
    for (const k of REASONING) if (typeof d[k] === 'string' && d[k]) { a.reasoning[k] = (a.reasoning[k] || '') + d[k]; onThink?.(); }
    (d.tool_calls || []).forEach(call);
    if (typeof d.content !== 'string' || !d.content) return;
    a.raw += d.content;
    const text = said(a.raw).replace(CALL_TEXT, '').trimStart();
    if (text === a.text) { onThink?.(); return; }
    onText?.(a.text = text);
  };
  a.end = () => {
    if (!a.calls.length) {
      for (const m of said(a.raw).matchAll(CALL_TEXT)) {
        try { const c = JSON.parse(m[1]); call({ function: { name: c.name, arguments: c.arguments || {} } }); } catch (_) { /* not a call */ }
      }
    }
    a.calls = a.calls.filter((c) => c.name);
    return a;
  };
  return a;
}

/** Ask for one answer → the reader's {text, calls, reasoning, finish}.
 *  `ollama`: ollamaInfo()'s, if it is one. Throws {status, message}. */
export async function ask({ base, model, apiKey, messages, tools, ctx, think, ollama, signal, onText, onThink }) {
  const a = answerReader({ onText, onThink });
  const body = { model, stream: true, messages: ollama ? toOllama(messages) : messages, ...(tools?.length ? { tools } : {}) };
  if (ollama) body.options = { num_ctx: ctx };
  if (ollama?.thinks) body.think = !!think || !!ollama.always;
  const url = ollama ? `${base.replace(/\/v1$/, '')}/api/chat` : `${base}/chat/completions`;
  const res = await post(url, auth(apiKey), body, { onLine: a.line, signal });
  if (res.body) a.line(res.body); // answered all at once, or an error
  if (res.status >= 400 || a.error) throw Object.assign(new Error(a.error || String(res.body).slice(0, 400)), { status: res.status });
  // Told not to think, it did so aloud (qwen3:4b): from now on, let it, apart.
  if (body.think === false && THOUGHT.test(a.raw)) ollama.always = true;
  return a.end();
}

/** An AI failure in the person's words (the server's own, kept behind). */
export function explainError(e) {
  const m = String(e?.message || e || '').slice(0, 300);
  const why = {
    401: t('La clave no es válida o falta. Revísala en los ajustes del modelo.', 'The key is wrong or missing. Check it in the model settings.'),
    402: t('La cuenta del proveedor no tiene saldo.', 'The provider account has no credit.'),
    403: t('Esta clave no da acceso a ese modelo.', 'This key has no access to that model.'),
    404: t('Ese modelo o esa dirección no existen. Elige otro en los ajustes del modelo.', 'That model or address does not exist. Choose another in the model settings.'),
    429: t('El proveedor ha limitado las peticiones. Espera un poco y vuelve a intentarlo.', 'The provider is limiting requests. Wait a little and try again.'),
  }[e?.status] || (e?.status >= 500 ? t('El servidor del modelo ha fallado. Vuelve a intentarlo o elige un modelo más pequeño.', 'The model server failed. Try again or choose a smaller model.') : '');
  return [why, m].filter(Boolean).join('\n') || t('Error desconocido.', 'Unknown error.');
}
