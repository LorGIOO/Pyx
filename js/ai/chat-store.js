// The conversation of the «IA» side panel (js/solid/components/AiChat.jsx):
// it lives here, not in the component, so closing the panel or switching
// tabs keeps it.
import { createSignal } from 'solid-js';
import { createStore } from 'solid-js/store';
import { state } from '../core/state.js';
import { general, setGeneral } from '../solid/stores/settingsStore.js';
import { lang as getLang, t } from '../core/i18n.js';
import { runTurn, SYSTEM } from './chat.js';
import { explainError } from './transport.js';

// What the panel shows: { role: 'user'|'assistant'|'tool'|'error'|'note', text, name?, state?, retry? }
const [items, setItems] = createStore([]);
export { items };
const [busy, setBusy] = createSignal(false);
export { busy };
// What is being written to the AI: here, so it survives a closed panel and
// the editor's menu can start a request.
const [draft, setDraft] = createSignal('');
export { draft, setDraft };
let history = [];
let controller = null;
const add = (it) => { setItems(items.length, it); return items.length - 1; };

/** Open the «IA» panel, with `text` already written if given. */
export function openAiChat(text) {
  if (text) setDraft(text);
  state.sidePanelHidden = false;
  state.sidePanelTab = 'ai';
}

/* ---------------- the model ---------------- */

export const chatConfig = () => general.aiChat || {};
/** The key saved for an address: each provider has its own, and one never
 *  gets another's. */
export const keyFor = (base) => {
  const c = chatConfig();
  return c.keys?.[base] ?? (base === c.base ? c.key || '' : '');
};
/** Use a model from now on: {base, model, label, key?, ctx?, think?}. */
export function setModel({ base, model, label, key = keyFor(base), ctx = 0, think = false }) {
  const { keys, key: old, base: before } = chatConfig();
  setGeneral({ aiChat: { base, model, label, key, ctx, think, keys: { ...(old ? { [before]: old } : {}), ...keys, [base]: key } } });
}
/** The AI's name, for its caret and marks («Ollama · qwen2.5»). */
export const chatName = () => {
  const c = chatConfig();
  const m = String(c.model || '').split('/').pop().replace(/:latest$/, '');
  return c.label ? `${c.label.split(' ')[0]}${m ? ` · ${m}` : ''}` : (m || 'IA');
};

/* ---------------- the conversation ---------------- */

export function clearChat() {
  stopChat();
  history = [];
  setItems([]);
}
export function stopChat() {
  if (!controller) return;
  controller.abort();
  // what the AI left running stops with it
  const at = items.findLastIndex((x) => x.role === 'tool' && x.state === 'run');
  if (at < 0) return;
  setItems(at, 'state', 'error');
  const { name } = items[at];
  if (name === 'run_python') import('../editor/cell-runner.js').then((m) => m.interruptKernel());
  if (name === 'compile') import('../compile/compiler.js').then((m) => m.cancelCompile());
}

/** What the person has in front of them, for the message being sent (they do
 *  not see it): document, cursor, selection, cell, section, errors, and the
 *  text itself (around the cursor, if it is long): small models then change
 *  it at once instead of losing themselves looking for it. */
async function contextNote() {
  try {
    const { callTool } = await import('../mcp/tools.js');
    const { outline, ...ctx } = JSON.parse((await callTool('pyx_context'))[0].text);
    const app = `[${t('Contexto de Pyx (automático)', 'Pyx context (automatic)')}: ${JSON.stringify(ctx).slice(0, 8000)}]\n\n`;
    const request = `[${t('Petición', 'Request')}]\n`;
    if (!ctx.active) return app + request;
    const long = ctx.active.lines > 150, line = ctx.cursor?.line || 1;
    const [near] = await callTool('read_document', { numbered: false, ...(long ? { from_line: line - 60, to_line: line + 60 } : {}) });
    return `${app}[${long ? t('Texto del documento cerca del cursor', 'Document text near the cursor') : t('Texto del documento', 'Document text')}]\n${near.text.slice(0, 8000)}\n\n${request}`;
  } catch (_) {
    return '';
  }
}

// What a model must know to write Pyx: these parts of the guide bundled with
// the app. The rest is for assistants of another kind, and a small model has
// little memory (pyx_guide gives it if needed).
const GUIDE_PARTS = /^## (Reglas de oro|Sintaxis esencial|Lo que solo llega al PDF)/;
async function instructions() {
  const { readGuide } = await import('../mcp/tools.js');
  const guide = await readGuide('resumen').catch(() => null);
  const parts = (guide || '').split(/^(?=## )/m).filter((p) => GUIDE_PARTS.test(p));
  return [SYSTEM(getLang()), ...parts].join('\n\n');
}

export async function sendChat(text) {
  const c = chatConfig();
  if (!text.trim() || busy() || !c.model) return false;
  const conversation = history;
  const stop = controller = new AbortController();
  const live = () => conversation === history && !stop.signal.aborted;
  setBusy(true);
  add({ role: 'user', text });
  let cur = -1; // the assistant item being written
  const msg = { role: 'user', content: text };
  try {
    if (!conversation.length) conversation.push({ role: 'system', content: await instructions() });
    msg.content = await contextNote() + text;
    conversation.push(msg);
    await runTurn({
      base: c.base, model: c.model, apiKey: c.key || '', ctx: c.ctx, think: c.think, messages: conversation, name: chatName(), signal: stop.signal,
      cb: {
        onStart: () => { cur = -1; },
        onText: (x) => {
          if (!live()) return;
          if (cur < 0) cur = add({ role: 'assistant', text: x });
          else setItems(cur, 'text', x);
        },
        onTool: ({ id, name, args, state: st, result }) => {
          if (!live()) return;
          const at = items.findIndex((x) => x.callId === id);
          if (at < 0) add({ role: 'tool', callId: id, name, args, state: st, result });
          else setItems(at, { state: st, result });
        },
        onNote: (x) => live() && add({ role: 'note', text: x }),
        onNoTools: () => live() && add({ role: 'note', text: t('Este modelo no sabe usar herramientas: responde, pero no edita ni compila. Puedes insertar tú su código con un botón, o elegir otro modelo (qwen3, gpt-oss, llama3.1…).', 'This model cannot use tools: it answers, but does not edit or compile. You can insert its code with a button, or choose another model (qwen3, gpt-oss, llama3.1…).') }),
      },
    });
  } catch (e) {
    if (live()) add({ role: 'error', text: explainError(e), retry: text });
  } finally {
    // the context was of that moment: only the last message carries it
    msg.content = text;
    if (conversation.at(-1) === msg) conversation.pop(); // never answered
    if (controller === stop) { controller = null; setBusy(false); }
  }
  return true;
}
/** Send again a message that failed. */
export function retryChat(item) {
  const at = items.indexOf(item);
  const text = item.retry;
  // from its bubble on
  const from = items.findLastIndex((x, i) => i < at && x.role === 'user' && x.text === text);
  if (busy() || from < 0) return;
  setItems((list) => list.slice(0, from));
  sendChat(text);
}
