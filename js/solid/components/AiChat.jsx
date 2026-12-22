// The «IA» side panel: chat with a local model (or any OpenAI-compatible
// endpoint) that works in your documents with the same tools as Claude or
// Codex — its caret and its marks show up in the editor while you type.
import { createSignal, createResource, Show, For, onMount } from 'solid-js';
import { t as tr } from '../../core/i18n.js';
import { invoke, isTauri } from '../../core/platform.js';
import { items, busy, sendChat, stopChat, clearChat, chatConfig, setChatConfig, chatName } from '../../ai/chat-store.js';
import { modelsOf } from '../../ai/chat.js';
import { openAiDialog } from './AiDialog.jsx';
import { withKey } from '../stores/keysStore.js';
import { locateAi, toggleAiMarks, acceptAllAi, revertAllAi } from '../../ai/marks-commands.js';
import { marksShown } from '../../editor/ai-marks.js';

const TOOL_LABEL = {
  pyx_state: ['Mira el estado de Pyx', 'Checks Pyx\'s state'],
  list_files: ['Lista archivos', 'Lists files'],
  read_document: ['Lee el documento', 'Reads the document'],
  edit_document: ['Edita el documento', 'Edits the document'],
  write_document: ['Escribe el documento', 'Writes the document'],
  save_document: ['Guarda', 'Saves'],
  compile: ['Compila', 'Compiles'],
  get_problems: ['Lee los errores', 'Reads the errors'],
  run_python: ['Ejecuta Python', 'Runs Python'],
  read_excel: ['Lee Excel', 'Reads Excel'],
  pdf_page: ['Mira el PDF', 'Looks at the PDF'],
  open_document: ['Abre un archivo', 'Opens a file'],
};
const toolLabel = (n) => (TOOL_LABEL[n] ? tr(...TOOL_LABEL[n]) : n);
const shortPath = (p) => (p ? String(p).split(/[\\/]/).pop() : '');

function Settings(p) {
  const c = chatConfig();
  const [base, setBase] = createSignal(c.base || 'http://127.0.0.1:11434/v1');
  const [key, setKey] = createSignal(c.key || '');
  const [model, setModel] = createSignal(c.model || '');
  const [models, setModels] = createSignal([]);
  const [err, setErr] = createSignal('');
  const [found] = createResource(() => (isTauri() ? invoke('ai_probe_local', { extra: [] }).catch(() => []) : Promise.resolve([])));
  const load = async () => {
    setErr('');
    try {
      const m = await modelsOf(base(), key());
      setModels(m);
      if (!m.includes(model())) setModel(m[0] || '');
      if (!m.length) setErr(tr('El servidor responde, pero no tiene modelos.', 'The server answers but has no models.'));
    } catch (e) { setErr(String((e && e.message) || e)); setModels([]); }
  };
  onMount(() => { if (c.base) load(); });
  const pick = (svc) => { setBase(svc.base); setModels(svc.models); setModel(svc.models[0] || ''); };
  const save = () => {
    const svc = (found() || []).find((f) => f.base === base());
    setChatConfig({ base: base().trim(), key: key().trim(), model: model(), label: svc ? svc.name : base().replace(/^https?:\/\//, '').split(/[/:]/)[0] });
    p.onDone();
  };
  return (
    <div class="aichat-settings">
      <Show when={(found() || []).length}>
        <div class="aichat-label">{tr('En este ordenador', 'On this computer')}</div>
        <div class="aichat-chips">
          <For each={found()}>{(svc) => (
            <button class={`aichat-chip${base() === svc.base ? ' active' : ''}`} onClick={() => pick(svc)}>{svc.name} <span>({svc.models.length})</span></button>
          )}</For>
        </div>
      </Show>
      <label class="aichat-label">{tr('Dirección (compatible con OpenAI)', 'Address (OpenAI-compatible)')}</label>
      <div class="aichat-line">
        <input class="cfg-select" value={base()} onInput={(e) => setBase(e.target.value)} placeholder="http://127.0.0.1:11434/v1" />
        <button class="ctl-btn small" onClick={load}>{tr('Probar', 'Test')}</button>
      </div>
      <label class="aichat-label">{tr('Clave (solo si el servicio la pide)', 'Key (only if the service asks for one)')}</label>
      <input class="cfg-select" type="password" value={key()} onInput={(e) => setKey(e.target.value)} placeholder="sk-…" />
      <label class="aichat-label">{tr('Modelo', 'Model')}</label>
      <Show when={models().length} fallback={<input class="cfg-select" value={model()} onInput={(e) => setModel(e.target.value)} placeholder="qwen2.5:7b" />}>
        <select class="cfg-select" value={model()} onChange={(e) => setModel(e.target.value)}>
          <For each={models()}>{(m) => <option value={m}>{m}</option>}</For>
        </select>
      </Show>
      <Show when={err()}><div class="aichat-err">{err()}</div></Show>
      <div class="aichat-line aichat-end">
        <button class="ctl-btn" onClick={() => p.onDone()}>{tr('Cancelar', 'Cancel')}</button>
        <button class="ctl-btn primary" disabled={!model() || !base()} onClick={save}>{tr('Usar', 'Use')}</button>
      </div>
      <p class="aichat-hint">{tr('Para editar y compilar, el modelo tiene que saber usar herramientas (qwen2.5, llama3.1, mistral-nemo, gpt-oss…).', 'To edit and compile, the model must support tools (qwen2.5, llama3.1, mistral-nemo, gpt-oss…).')}</p>
    </div>
  );
}

export default function AiChat() {
  const [text, setText] = createSignal('');
  const [showSettings, setShowSettings] = createSignal(!chatConfig().model);
  let listEl;
  const scroll = () => queueMicrotask(() => { if (listEl) listEl.scrollTop = listEl.scrollHeight; });
  const send = () => { const v = text(); if (!v.trim()) return; setText(''); sendChat(v).then(scroll); scroll(); };
  return (
    <div class="aichat">
      <div class="aichat-bar">
        <button class="aichat-model" title={tr('Cambiar de modelo', 'Change model')} onClick={() => setShowSettings(!showSettings())}>
          <span class="ai-dot" classList={{ off: !chatConfig().model }} />
          <span>{chatConfig().model ? chatName() : tr('Elegir modelo', 'Choose a model')}</span>
          <span class="aichat-caret">▾</span>
        </button>
        <button class="ctl-btn small" title={tr('Nueva conversación', 'New conversation')} onClick={clearChat}>{tr('Nueva', 'New')}</button>
      </div>
      <div class="aichat-tools">
        <button class="ctl-btn small" title={withKey(tr('Ir a donde está la IA', 'Go to where the AI is'), 'ai.locate')} onClick={() => locateAi()}>{tr('Localizar', 'Locate')}</button>
        <button class={`ctl-btn small${marksShown() ? ' is-on' : ''}`} title={tr('Ver u ocultar lo que cambió la IA', 'Show or hide what the AI changed')} onClick={() => toggleAiMarks()}>{marksShown() ? tr('Ocultar marcas', 'Hide marks') : tr('Ver marcas', 'Show marks')}</button>
        <button class="ctl-btn small" title={tr('Aceptar todos los cambios de la IA', 'Accept all the AI\'s changes')} onClick={() => acceptAllAi()}>{tr('Aceptar', 'Accept')}</button>
        <button class="ctl-btn small" title={tr('Revertir todos los cambios de la IA', 'Revert all the AI\'s changes')} onClick={() => revertAllAi()}>{tr('Revertir', 'Revert')}</button>
      </div>
      <Show when={showSettings()}><Settings onDone={() => setShowSettings(false)} /></Show>
      <div class="aichat-list" ref={listEl}>
        <Show when={!items.length}>
          <div class="aichat-empty">
            <p>{tr('Pide algo sobre tu documento: «revisa la ortografía de la introducción», «añade una tabla con los resultados de la celda 2», «compila y arregla los errores».', 'Ask something about your document: «check the spelling of the introduction», «add a table with the results of cell 2», «compile and fix the errors».')}</p>
            <p>{tr('¿Prefieres Claude o ChatGPT?', 'Prefer Claude or ChatGPT?')} <a href="#" onClick={(e) => { e.preventDefault(); openAiDialog(); }}>{tr('Conéctalos aquí', 'Connect them here')}</a>.</p>
          </div>
        </Show>
        <For each={items}>{(it) => (
          <Show when={it.role === 'tool'} fallback={
            <div class={`aichat-msg aichat-${it.role}`}>{it.text}</div>
          }>
            <div class={`aichat-toolcall is-${it.state}`} title={it.result ? String(it.result).slice(0, 600) : ''}>
              <span class="aichat-toolicon">{it.state === 'run' ? '◌' : it.state === 'error' ? '✕' : '✓'}</span>
              {toolLabel(it.name)}{it.args && it.args.path ? ` · ${shortPath(it.args.path)}` : ''}
            </div>
          </Show>
        )}</For>
        <Show when={busy() && !(items.length && items[items.length - 1].role === 'assistant')}>
          <div class="aichat-typing"><span /><span /><span /></div>
        </Show>
      </div>
      <div class="aichat-input">
        <textarea rows="3" value={text()} placeholder={tr('Escribe a la IA… (Intro envía, Mayús+Intro salta de línea)', 'Write to the AI… (Enter sends, Shift+Enter new line)')}
          onInput={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } }} />
        {/* A round arrow inside the box (as in ChatGPT/Claude), a square
            while it answers. */}
        <Show when={busy()} fallback={
          <button class="aichat-send" disabled={!text().trim()} onClick={send} title={tr('Enviar (Intro)', 'Send (Enter)')} aria-label={tr('Enviar', 'Send')}>
            <svg viewBox="0 0 16 16" width="14" height="14"><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>
          </button>}>
          <button class="aichat-send stop" onClick={stopChat} title={tr('Detener', 'Stop')} aria-label={tr('Detener', 'Stop')}>
            <svg viewBox="0 0 16 16" width="12" height="12"><rect x="3.5" y="3.5" width="9" height="9" rx="1.5" fill="currentColor" /></svg>
          </button>
        </Show>
      </div>
    </div>
  );
}
