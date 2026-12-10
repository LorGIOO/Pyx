// «Conectar IA» (Inicio → IA, Ctrl+Alt+M): pick your AI and press one
// button. Pyx writes itself into that app's own configuration and opens it
// (js/ai/connector.js, src-tauri/src/ai.rs) — nobody edits files by hand.
// Local models are chatted with right inside Pyx (the «IA» side panel).
import { createSignal, createResource, Show, For } from 'solid-js';
import { t as tr } from '../../core/i18n.js';
import { registerDialog, closeDialogs } from '../stores/dialogStore.js';
import { isTauri, openExternal, messageDialog, invoke } from '../../core/platform.js';
import { general, setGeneral } from '../stores/settingsStore.js';
import { CLIENTS, LOCAL_DOWNLOADS } from '../../ai/catalog.js';
import { status, setServer, refreshStatus, connectAndOpen, disconnect, openClient, listClients, DEFAULT_PORT } from '../../ai/connector.js';
import { listTools } from '../../mcp/tools.js';

const [open, setOpen] = createSignal(false);
registerDialog(open, () => setOpen(false));
export function openAiDialog() { closeDialogs(); setOpen(true); }

// The window moves by its title bar, as the other dialogs.
function useDrag() {
  const [pos, setPos] = createSignal(null);
  const start = (e) => {
    if (e.target.closest('.cfg-close')) return;
    e.preventDefault();
    const rect = e.currentTarget.parentElement.getBoundingClientRect();
    const offX = e.clientX - rect.left, offY = e.clientY - rect.top;
    const move = (ev) => setPos({ x: ev.clientX - offX, y: ev.clientY - offY });
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return { start, style: () => (pos() ? { left: `${pos().x}px`, top: `${pos().y}px`, transform: 'none' } : undefined) };
}

const copy = (s) => { try { navigator.clipboard.writeText(s); } catch (_) { /* no clipboard */ } };

function Snippet(p) {
  const [done, setDone] = createSignal(false);
  return (
    <div class="ai-snippet">
      <pre>{p.text}</pre>
      <button class="ctl-btn small" onClick={() => { copy(p.text); setDone(true); setTimeout(() => setDone(false), 1500); }}>{done() ? tr('Copiado', 'Copied') : tr('Copiar', 'Copy')}</button>
    </div>
  );
}

function Badge(p) {
  return <span class={`ai-badge ai-badge-${p.kind}`}>{p.children}</span>;
}

function Dialog() {
  const [clients, { refetch }] = createResource(() => listClients().catch(() => []));
  const [locals, { refetch: reprobe }] = createResource(() => (isTauri() ? invoke('ai_probe_local', { extra: [] }).catch(() => []) : Promise.resolve([])));
  const [installedLocal] = createResource(() => (isTauri() ? invoke('ai_local_installed').catch(() => []) : Promise.resolve([])));
  const [busy, setBusy] = createSignal('');
  const [msg, setMsg] = createSignal('');
  const [exe] = createResource(() => (isTauri() ? invoke('mcp_exe_path') : Promise.resolve('Pyx.exe')));
  refreshStatus().catch(() => {});
  const info = (id) => (clients() || []).find((c) => c.id === id) || {};
  const drag = useDrag();

  const run = async (id, fn) => {
    setBusy(id); setMsg('');
    try {
      const m = await fn();
      if (m) setMsg(m);
      await refetch();
    } catch (e) {
      messageDialog(String((e && e.message) || e), { title: tr('Conectar IA', 'Connect AI'), kind: 'error' });
    } finally { setBusy(''); }
  };
  const startLocal = (id) => run(id, async () => {
    await invoke('ai_start_local', { id });
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 500));
      const found = await invoke('ai_probe_local', { extra: [] });
      if ((found || []).some((f) => f.id === id)) break;
    }
    await reprobe();
    return '';
  });
  const chatWith = async (svc, model) => {
    setGeneral({ aiChat: { ...(general.aiChat || {}), base: svc.base, model: model || svc.models[0] || '', label: svc.name } });
    setOpen(false);
    const { openAiChat } = await import('../../ai/chat-store.js');
    openAiChat();
  };

  const url = () => status().url || `http://127.0.0.1:${general.mcpPort || DEFAULT_PORT}/mcp`;
  const jsonStdio = () => JSON.stringify({ mcpServers: { pyx: { command: exe() || 'Pyx.exe', args: ['--mcp-stdio'] } } }, null, 2);
  const jsonHttp = () => JSON.stringify({ mcpServers: { pyx: { url: url(), headers: { Authorization: `Bearer ${general.mcpToken || '…'}` } } } }, null, 2);

  return (
    <div class="cfg-overlay">
      <div class="cfg-modal ai-modal" style={drag.style()}>
        <div class="cfg-titlebar" onPointerDown={drag.start}>
          <span>{tr('Conectar una IA', 'Connect an AI')}</span>
          <button class="cfg-close" title={tr('Cerrar', 'Close')} onClick={() => setOpen(false)}>✕</button>
        </div>
        <div class="ai-body">
          <p class="ai-lead">{tr(
            'Elige tu asistente y pulsa un botón: Pyx se configura en él y lo abre. La IA trabaja en tus documentos a la vez que tú — verás su cursor y lo que cambia, para aceptarlo o revertirlo.',
            'Pick your assistant and press one button: Pyx sets itself up in it and opens it. The AI works on your documents while you do — you will see its cursor and what it changes, to accept or revert it.')}</p>

          <div class="ai-section-title">{tr('Asistentes', 'Assistants')}</div>
          <div class="ai-grid">
            <For each={CLIENTS}>{(c) => {
              const st = () => info(c.id);
              return (
                <div class={`ai-card${st().connected ? ' is-on' : ''}`}>
                  <div class="ai-card-head">
                    <span class="ai-mono" style={{ '--c': c.color }}>{c.mono}</span>
                    <div class="ai-card-name">
                      <b>{c.name}</b>
                      <Show when={!clients.loading} fallback={<Badge kind="wait">…</Badge>}>
                        <Show when={st().connected} fallback={<Show when={st().installed} fallback={<Badge kind="off">{tr('No instalado', 'Not installed')}</Badge>}><Badge kind="ok">{tr('Instalado', 'Installed')}</Badge></Show>}>
                          <Badge kind="on">{tr('Conectado', 'Connected')}</Badge>
                        </Show>
                      </Show>
                    </div>
                  </div>
                  <div class="ai-card-desc">{c.desc()}</div>
                  <div class="ai-card-actions">
                    <Show when={st().installed || st().connected} fallback={
                      <button class="ctl-btn" onClick={() => openExternal(c.url)}>{tr('Descargar', 'Download')}</button>
                    }>
                      <Show when={st().connected} fallback={
                        <button class="ctl-btn primary" disabled={!!busy()} onClick={() => run(c.id, () => connectAndOpen(c.id))}>
                          {busy() === c.id ? tr('Conectando…', 'Connecting…') : tr('Conectar y abrir', 'Connect and open')}
                        </button>
                      }>
                        <Show when={st().canLaunch}>
                          <button class="ctl-btn primary" disabled={!!busy()} onClick={() => run(c.id, async () => { await setServer(true); await openClient(c.id); return ''; })}>{tr('Abrir', 'Open')}</button>
                        </Show>
                        <button class="ctl-btn" disabled={!!busy()} title={tr('Quitar Pyx de su configuración', 'Remove Pyx from its configuration')}
                          onClick={() => run(c.id, async () => { await disconnect(c.id); return tr(`Pyx se ha quitado de ${c.name}.`, `Pyx was removed from ${c.name}.`); })}>{tr('Desconectar', 'Disconnect')}</button>
                      </Show>
                    </Show>
                  </div>
                </div>
              );
            }}</For>
          </div>
          <p class="ai-note">{tr(
            'La app de ChatGPT solo admite conectores remotos por internet, y Pyx trabaja en tu ordenador: con tu cuenta de ChatGPT se usa Codex, su agente.',
            'The ChatGPT app only takes remote connectors over the internet, and Pyx works on your computer: with your ChatGPT account, Codex — its agent — is used.')}</p>

          <div class="ai-section-title">
            {tr('Modelos locales · chat dentro de Pyx', 'Local models · chat inside Pyx')}
            <button class="ctl-btn small" onClick={() => reprobe()}>{locals.loading ? tr('Buscando…', 'Searching…') : tr('Buscar de nuevo', 'Search again')}</button>
          </div>
          <Show when={(locals() || []).length} fallback={
            <div class="ai-empty">
              <span>{locals.loading ? tr('Buscando servicios de IA en este ordenador…', 'Looking for AI services on this computer…') : tr('No hay ningún servicio de IA local en marcha (Ollama, LM Studio, Jan, llama.cpp, vLLM, LocalAI…).', 'No local AI service is running (Ollama, LM Studio, Jan, llama.cpp, vLLM, LocalAI…).')}</span>
              <div class="ai-row">
                <For each={installedLocal() || []}>{(x) => (
                  <button class="ctl-btn primary" disabled={!!busy()} onClick={() => startLocal(x.id)}>{busy() === x.id ? tr('Iniciando…', 'Starting…') : tr(`Iniciar ${x.name}`, `Start ${x.name}`)}</button>
                )}</For>
                <Show when={!(installedLocal() || []).length}>
                  <For each={LOCAL_DOWNLOADS}>{(x) => <button class="ctl-btn" onClick={() => openExternal(x.url)}>{tr(`Descargar ${x.name}`, `Get ${x.name}`)}</button>}</For>
                </Show>
              </div>
            </div>
          }>
            <div class="ai-locals">
              <For each={locals()}>{(svc) => {
                const [model, setModel] = createSignal(svc.models[0] || '');
                return (
                  <div class="ai-local">
                    <span class="ai-dot" />
                    <b>{svc.name}</b>
                    <span class="ai-local-url">{svc.base.replace(/^http:\/\//, '')}</span>
                    <Show when={svc.models.length} fallback={<span class="ai-note">{tr('sin modelos cargados', 'no models loaded')}</span>}>
                      <select class="cfg-select" value={model()} onChange={(e) => setModel(e.target.value)}>
                        <For each={svc.models}>{(m) => <option value={m}>{m}</option>}</For>
                      </select>
                    </Show>
                    <button class="ctl-btn primary" disabled={!svc.models.length} onClick={() => chatWith(svc, model())}>{tr('Chatear en Pyx', 'Chat in Pyx')}</button>
                  </div>
                );
              }}</For>
            </div>
          </Show>
          <p class="ai-note">{tr(
            'Cualquier servidor compatible con la API de OpenAI sirve, también remoto (https) con su clave: escríbelo en el panel IA → Ajustes.',
            'Any server compatible with the OpenAI API works, also a remote one (https) with its key: enter it in the AI panel → Settings.')}</p>

          <details class="ai-advanced">
            <summary>{tr('Avanzado', 'Advanced')}</summary>
            <label class="ai-switch">
              <input type="checkbox" checked={status().running} onChange={(e) => setServer(e.target.checked)} />
              <span>{status().running ? tr(`Servidor MCP activo en ${url()}`, `MCP server on at ${url()}`) : tr('Servidor MCP apagado', 'MCP server off')}</span>
            </label>
            <p class="ai-note">{tr('Para otra app con MCP, por stdio (recomendado: abre Pyx si está cerrado):', 'For another MCP app, over stdio (recommended: it opens Pyx if closed):')}</p>
            <Snippet text={jsonStdio()} />
            <p class="ai-note">{tr('O por HTTP, con el token (solo este ordenador):', 'Or over HTTP, with the token (this computer only):')}</p>
            <Snippet text={jsonHttp()} />
            <div class="ai-row">
              <button class="ctl-btn" onClick={async () => { const tk = await invoke('mcp_new_token'); setGeneral({ mcpToken: tk }); if (status().running) await setServer(true); setMsg(tr('Token nuevo: vuelve a configurar las apps que usan HTTP.', 'New token: set up again the apps that use HTTP.')); }}>{tr('Cambiar el token', 'Change the token')}</button>
            </div>
            <details class="ai-tools">
              <summary>{tr('Qué puede hacer la IA', 'What the AI can do')} ({listTools().length})</summary>
              <ul><For each={listTools()}>{(x) => <li><b>{x.title || x.name}</b> — {x.description}</li>}</For></ul>
            </details>
          </details>
        </div>
        <div class="cfg-footer ai-footer">
          <Show when={msg()}><span class="ai-msg">{msg()}</span></Show>
          <button class="ctl-btn primary" onClick={() => setOpen(false)}>{tr('Cerrar', 'Close')}</button>
        </div>
      </div>
    </div>
  );
}

export default function AiDialog() {
  return <Show when={open()}><Dialog /></Show>;
}
