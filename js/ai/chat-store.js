// The conversation of the «IA» side panel (js/solid/components/AiChat.jsx):
// it lives here, not in the component, so closing the panel or switching
// tabs keeps it.
import { createSignal } from 'solid-js';
import { createStore, produce } from 'solid-js/store';
import { state } from '../core/state.js';
import { general, setGeneral } from '../solid/stores/settingsStore.js';
import { lang as getLang } from '../core/i18n.js';
import { runTurn, SYSTEM } from './chat.js';

// What the panel shows: { role: 'user'|'assistant'|'tool'|'error'|'note', text, name?, state? }
const [items, setItems] = createStore([]);
export { items };
const [busy, setBusy] = createSignal(false);
export { busy };
let history = [];
let controller = null;

/** Open the «IA» panel. */
export function openAiChat() { state.sidePanelTab = 'ai'; }

export const chatConfig = () => general.aiChat || {};
export const setChatConfig = (patch) => setGeneral({ aiChat: { ...chatConfig(), ...patch } });
/** The AI's name, for its caret and marks («Ollama · qwen2.5»). */
export const chatName = () => {
  const c = chatConfig();
  const m = String(c.model || '').split('/').pop().replace(/:latest$/, '');
  return c.label ? `${c.label.split(' ')[0]}${m ? ` · ${m}` : ''}` : (m || 'IA');
};

export function clearChat() {
  stopChat();
  history = [];
  setItems([]);
}
export function stopChat() {
  if (controller) controller.abort();
  controller = null;
  setBusy(false);
}

/** What the person has in front of them, appended to each message (they do
 *  not see it): document, cursor, selection, cell, section, errors. */
async function contextNote(en) {
  try {
    const { callTool } = await import('../mcp/tools.js');
    const res = await callTool('pyx_context', {});
    const ctx = JSON.parse(res[0].text);
    delete ctx.outline; delete ctx.openDocuments;
    if (ctx.cell) { delete ctx.cell.headerLine; delete ctx.cell.endLine; }
    let s = JSON.stringify(ctx);
    if (s.length > 8000) s = s.slice(0, 8000) + '…';
    return `\n\n[${en ? 'Pyx context (automatic)' : 'Contexto de Pyx (automático)'}: ${s}]`;
  } catch (_) {
    return '';
  }
}

export async function sendChat(text) {
  const c = chatConfig();
  if (!text.trim() || busy()) return;
  if (!c.base || !c.model) {
    setItems(items.length, { role: 'error', text: getLang() === 'en' ? 'Choose a model first (Settings above).' : 'Elige primero un modelo (Ajustes, arriba).' });
    return;
  }
  const en = getLang() === 'en';
  if (!history.length) {
    // The first message of a conversation: the model studies Pyx before
    // answering — the guide bundled with the app (resources/skill: the golden
    // rules and the essential syntax), so it does not invent the syntax.
    let guide = null;
    try { guide = await (await import('../mcp/tools.js')).readGuide('resumen'); } catch (_) { guide = null; }
    history.push({
      role: 'system',
      content: SYSTEM(getLang()) + (guide
        ? `\n\n${en ? '# Pyx guide (study it before answering; pyx_guide gives the rest)' : '# Guía de Pyx (estúdiala antes de responder; pyx_guide da el resto)'}\n\n${guide.replace(/^---[\s\S]*?---\n/, '')}`
        : ''),
    });
    if (guide) setItems(items.length, { role: 'note', text: en ? 'The AI has read the Pyx guide (syntax, rules and functions) before answering.' : 'La IA ha leído la guía de Pyx (sintaxis, reglas y funciones) antes de responder.' });
  }
  history.push({ role: 'user', content: text + (await contextNote(en)) });
  setItems(items.length, { role: 'user', text });
  setBusy(true);
  controller = new AbortController();
  let cur = -1; // the assistant item being written
  try {
    await runTurn({
      base: c.base, model: c.model, apiKey: c.key || '', messages: history, name: chatName(), signal: controller.signal,
      cb: {
        onStart: () => { cur = -1; },
        onText: (t) => {
          if (cur < 0) { cur = items.length; setItems(cur, { role: 'assistant', text: '' }); }
          setItems(cur, 'text', t);
        },
        onTool: (ev) => {
          const at = items.findIndex((x) => x.role === 'tool' && x.callId === ev.id);
          if (at < 0) setItems(items.length, { role: 'tool', callId: ev.id, name: ev.name, args: ev.args, state: ev.state });
          else setItems(produce((arr) => { arr[at].state = ev.state; arr[at].result = ev.result; }));
          cur = -1;
        },
        onNoTools: () => setItems(items.length, { role: 'note', text: getLang() === 'en' ? 'This model cannot use tools: it can answer, but not edit or compile. Try qwen2.5, llama3.1, mistral-nemo…' : 'Este modelo no sabe usar herramientas: puede responder, pero no editar ni compilar. Prueba qwen2.5, llama3.1, mistral-nemo…' }),
      },
    });
  } catch (e) {
    setItems(items.length, { role: 'error', text: String((e && e.message) || e) });
  } finally {
    controller = null;
    setBusy(false);
  }
}
