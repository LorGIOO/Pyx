// The «IA» side panel: chat with a local model (or any OpenAI-compatible
// endpoint) that works in your documents with the same tools as Claude or
// Codex — its caret and its marks show up in the editor while you type.
import { createSignal, createResource, createEffect, Show, For, Index, onMount } from 'solid-js';
import { t as tr } from '../../core/i18n.js';
import { state } from '../../core/state.js';
import { invoke, isTauri, openExternal } from '../../core/platform.js';
import { items, busy, draft, setDraft, sendChat, retryChat, stopChat, clearChat, chatConfig, setModel, keyFor, chatName } from '../../ai/chat-store.js';
import { modelsOf, trimBase, isLocal } from '../../ai/transport.js';
import { LOCAL_CTX } from '../../ai/chat.js';
import { PROVIDERS } from '../../ai/catalog.js';
import { openAiDialog } from './AiDialog.jsx';
import { withKey } from '../stores/keysStore.js';
import { locateAi, toggleAiMarks, acceptAllAi, revertAllAi } from '../../ai/marks-commands.js';
import { marksShown, aiColor } from '../../editor/ai-marks.js';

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
  pyx_context: ['Mira qué tienes delante', 'Looks at what you have open'],
  get_log: ['Lee el registro', 'Reads the log'],
  list_cells: ['Mira las celdas', 'Looks at the cells'],
  point_at: ['Señala una línea', 'Points at a line'],
  pyx_app: ['Mira las carpetas de Pyx', 'Looks at Pyx\'s folders'],
  pyx_guide: ['Consulta la guía de Pyx', 'Consults the Pyx guide'],
};
const toolLabel = (n) => (TOOL_LABEL[n] ? tr(...TOOL_LABEL[n]) : n);
const shortPath = (p) => (p ? String(p).split(/[\\/]/).pop() : '');

function Settings(p) {
  const c = chatConfig();
  const [base, setBase] = createSignal(c.base || 'http://127.0.0.1:11434/v1');
  const [key, setKey] = createSignal(c.key || '');
  const [model, setModelName] = createSignal(c.model || '');
  const [ctx, setCtx] = createSignal(c.ctx || '');
  const [think, setThink] = createSignal(!!c.think);
  const [models, setModels] = createSignal([]);
  const [msg, setMsg] = createSignal('');
  const [found] = createResource(() => (isTauri() ? invoke('ai_probe_local').catch(() => []) : Promise.resolve([])));
  const provider = () => PROVIDERS.find((x) => x.base === base());
  let asked = 0;
  const load = async () => {
    const mine = ++asked;
    setMsg(tr('Preguntando al servidor…', 'Asking the server…'));
    let list = [], why = '';
    try {
      list = await modelsOf(base(), key().trim());
      if (!list.length) why = tr('El servidor responde, pero no tiene modelos.', 'The server answers but has no models.');
    } catch (e) { why = String((e && e.message) || e); }
    if (mine !== asked) return; // another address was chosen meanwhile
    setModels(list); setMsg(why);
    if (list.length && !list.includes(model())) setModelName(list[0]);
  };
  onMount(() => { if (c.base) load(); });
  const pick = (address) => {
    asked++;
    setBase(address); setKey(keyFor(address)); setModels([]); setModelName(address === c.base ? c.model : ''); setMsg('');
    if (isLocal(address) || key()) load();
  };
  const save = () => {
    const b = trimBase(base());
    const label = (found() || []).find((f) => f.base === b)?.name || provider()?.name || b.replace(/^https?:\/\//, '').split(/[/:]/)[0];
    setModel({ base: b, model: model().trim(), label, key: key().trim(), ctx: Math.max(0, Math.trunc(+ctx())) || 0, think: think() });
    p.onDone();
  };
  const Chips = (q) => (
    <Show when={q.list.length}>
      <div class="aichat-label">{q.title}</div>
      <div class="aichat-chips">
        <For each={q.list}>{(x) => (
          <button class={`aichat-chip${base() === x.base ? ' active' : ''}`} onClick={() => pick(x.base)}>{x.name}<Show when={x.models?.length}> <span>({x.models.length})</span></Show></button>
        )}</For>
      </div>
    </Show>
  );
  return (
    <div class="aichat-settings">
      <Chips title={tr('En este ordenador', 'On this computer')} list={found() || []} />
      <Chips title={tr('En internet, con tu clave', 'On the internet, with your key')} list={PROVIDERS} />
      <label class="aichat-label">{tr('Dirección (compatible con OpenAI)', 'Address (OpenAI-compatible)')}</label>
      <input class="cfg-select" value={base()} onInput={(e) => setBase(e.target.value)} placeholder="http://127.0.0.1:11434/v1" />
      <label class="aichat-label">
        {tr('Clave (solo si el servicio la pide)', 'Key (only if the service asks for one)')}
        <Show when={provider()}> · <a href="#" onClick={(e) => { e.preventDefault(); openExternal(provider().url); }}>{tr('Conseguir una', 'Get one')}</a></Show>
      </label>
      <div class="aichat-line">
        <input class="cfg-select" type="password" value={key()} onInput={(e) => setKey(e.target.value)} placeholder="sk-…" />
        <button class="ctl-btn small" onClick={load}>{tr('Ver modelos', 'List models')}</button>
      </div>
      <label class="aichat-label">{tr('Modelo', 'Model')}</label>
      <Show when={models().length} fallback={<input class="cfg-select" value={model()} onInput={(e) => setModelName(e.target.value)} placeholder="qwen3:8b" />}>
        <select class="cfg-select" value={model()} onChange={(e) => setModelName(e.target.value)}>
          <For each={models()}>{(m) => <option value={m} selected={m === model()}>{m}</option>}</For>
        </select>
      </Show>
      <Show when={isLocal(base())}>
        <label class="aichat-label" title={tr('Más memoria permite trabajar con documentos más largos, pero ocupa más RAM.', 'More memory lets it work with longer documents, but takes more RAM.')}>{tr('Memoria de la conversación (tokens)', 'Conversation memory (tokens)')}</label>
        <input class="cfg-select" type="number" min="4096" step="4096" value={ctx()} onInput={(e) => setCtx(e.target.value)} placeholder={String(LOCAL_CTX)} />
        <label class="aichat-line"><input type="checkbox" checked={think()} onChange={(e) => setThink(e.target.checked)} /> {tr('Pensar antes de responder (más lento; en Ollama)', 'Think before answering (slower; in Ollama)')}</label>
      </Show>
      <Show when={msg()}><div class="aichat-err">{msg()}</div></Show>
      <div class="aichat-line aichat-end">
        <button class="ctl-btn" onClick={() => p.onDone()}>{tr('Cancelar', 'Cancel')}</button>
        <button class="ctl-btn primary" disabled={!model() || !base()} onClick={save}>{tr('Usar', 'Use')}</button>
      </div>
      <p class="aichat-hint">{tr('Para editar y compilar, el modelo tiene que saber usar herramientas (qwen3, gpt-oss, llama3.1, mistral-nemo…).', 'To edit and compile, the model must support tools (qwen3, gpt-oss, llama3.1, mistral-nemo…).')}</p>
    </div>
  );
}

/** Put an answer's code in the document, in place of the selection: marked,
 *  like everything the AI writes, to accept or revert. */
async function insertCode(code) {
  const { getView, applyAiChanges } = await import('../../editor/setup.js');
  const d = state.documents[state.activeIndex];
  if (!d || d.kind) return;
  const { from, to } = getView().state.selection.main;
  applyAiChanges(d.id, { from, to, insert: code }, { name: chatName(), color: aiColor(chatName()) });
}

/** An answer: its code in boxes to insert or copy, bold and `code` in the text. */
function Answer(p) {
  // odd pieces are code: «lang\n…»
  const pieces = () => p.text.split(/^ *```/m);
  const inline = (s) => s.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/).map((x, i) => (i % 2 ? (x[0] === '`' ? <code>{x.slice(1, -1)}</code> : <b>{x.slice(2, -2)}</b>) : x));
  return (
    <div class="aichat-msg aichat-assistant">
      <Index each={pieces()}>{(piece, i) => {
        const code = () => piece().replace(/^[^\n]*\n?/, '').trimEnd();
        return (
          <Show when={i % 2} fallback={<span>{inline(piece().trim())}</span>}>
            <pre class="aichat-code">{code()}</pre>
            <div class="aichat-line">
              <button class="ctl-btn small" title={tr('Ponerlo en el documento, donde está el cursor', 'Put it in the document, at the cursor')} onClick={() => insertCode(code())}>{tr('Insertar', 'Insert')}</button>
              <button class="ctl-btn small" onClick={() => navigator.clipboard.writeText(code())}>{tr('Copiar', 'Copy')}</button>
            </div>
          </Show>
        );
      }}</Index>
    </div>
  );
}

// What people ask most, one click away.
const QUICK = [
  ['Mejorar lo seleccionado', 'Improve the selection', 'Mejora la redacción de lo seleccionado sin cambiar lo que dice.', 'Improve the wording of the selection without changing what it says.'],
  ['Arreglar los errores', 'Fix the errors', 'Compila el documento y corrige los errores que salgan.', 'Compile the document and fix the errors that come up.'],
  ['Revisar esta celda', 'Review this cell', 'Revisa la celda de Python donde está el cursor: explica qué hace y corrige lo que esté mal.', 'Review the Python cell at the cursor: explain what it does and correct what is wrong.'],
  ['Resumir el documento', 'Summarise the document', 'Lee el documento y resúmelo en unas líneas, sin cambiar nada.', 'Read the document and summarise it in a few lines, without changing anything.'],
];

export default function AiChat() {
  const [showSettings, setShowSettings] = createSignal(!chatConfig().model);
  let listEl, inputEl;
  // Follow the answer as it grows, unless the person went up to read.
  let follow = true;
  createEffect(() => {
    void [items.length, items.at(-1)?.text, busy()];
    if (follow) queueMicrotask(() => { listEl.scrollTop = listEl.scrollHeight; });
  });
  // A request started from the editor's menu: ready to be finished.
  createEffect(() => { if (draft() && document.activeElement !== inputEl) { inputEl.focus(); inputEl.setSelectionRange(draft().length, draft().length); } });
  const send = (what = draft()) => {
    if (busy() || !what.trim()) return;
    if (!chatConfig().model) { setShowSettings(true); return; }
    if (what === draft()) setDraft('');
    follow = true;
    sendChat(what);
  };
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
      <div class="aichat-list" ref={listEl} onScroll={() => { follow = listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight < 40; }}>
        <Show when={!items.length}>
          <div class="aichat-empty">
            <p>{tr('Pide algo sobre tu documento: la IA ve lo que tienes abierto y seleccionado, y lo que cambie quedará marcado para aceptarlo o revertirlo.', 'Ask something about your document: the AI sees what you have open and selected, and what it changes will be marked to accept or revert.')}</p>
            <div class="aichat-chips"><For each={QUICK}>{([es, en, ask, askEn]) => <button class="aichat-chip" onClick={() => send(tr(ask, askEn))}>{tr(es, en)}</button>}</For></div>
            <p>{tr('¿Prefieres Claude o ChatGPT?', 'Prefer Claude or ChatGPT?')} <a href="#" onClick={(e) => { e.preventDefault(); openAiDialog(); }}>{tr('Conéctalos aquí', 'Connect them here')}</a>.</p>
          </div>
        </Show>
        <For each={items}>{(it) => (
          <Show when={it.role === 'tool'} fallback={
            <Show when={it.role !== 'assistant'} fallback={<Show when={it.text}><Answer text={it.text} /></Show>}>
              <div class={`aichat-msg aichat-${it.role}`}>{it.text}
                <Show when={it.retry}><button class="ctl-btn small" onClick={() => retryChat(it)}>{tr('Reintentar', 'Try again')}</button></Show>
              </div>
            </Show>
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
        <textarea rows="3" ref={inputEl} value={draft()} placeholder={tr('Escribe a la IA… (Intro envía, Mayús+Intro salta de línea)', 'Write to the AI… (Enter sends, Shift+Enter new line)')}
          onInput={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } }} />
        {/* A round arrow inside the box (as in ChatGPT/Claude), a square
            while it answers. */}
        <Show when={busy()} fallback={
          <button class="aichat-send" disabled={!draft().trim()} onClick={() => send()} title={tr('Enviar (Intro)', 'Send (Enter)')} aria-label={tr('Enviar', 'Send')}>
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
