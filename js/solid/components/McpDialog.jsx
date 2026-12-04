// «Conectar IA» (Inicio): Pyx as an MCP server (src-tauri/src/mcp.rs,
// js/mcp/tools.js), and how to plug each assistant into it — one click for
// Claude Desktop, a line to paste for Claude Code, Codex or Cursor.
import { createSignal, Show, For, onMount } from 'solid-js';
import { t as tr } from '../../core/i18n.js';
import { registerDialog, closeDialogs } from '../stores/dialogStore.js';
import { invoke, isTauri, messageDialog } from '../../core/platform.js';
import { general, setGeneral } from '../stores/settingsStore.js';
import { listTools } from '../../mcp/tools.js';

const [open, setOpen] = createSignal(false);
registerDialog(open, () => setOpen(false));
export function openMcp() { closeDialogs(); setOpen(true); }

export const DEFAULT_PORT = 39327;
const [status, setStatus] = createSignal({ running: false });

/** Start the server with the saved port and token (a token is made the
 *  first time). Called at start-up when it was left on. */
export async function startMcp() {
  if (!isTauri()) return { running: false };
  let token = general.mcpToken;
  if (!token) { token = await invoke('mcp_new_token'); setGeneral({ mcpToken: token }); }
  try {
    await invoke('mcp_start', { port: +general.mcpPort || DEFAULT_PORT, token });
  } catch (e) {
    // the usual port taken by something else: any free one
    await invoke('mcp_start', { port: 0, token });
  }
  const s = await invoke('mcp_status');
  setStatus(s);
  const { startMcpBridge } = await import('../../mcp/tools.js');
  startMcpBridge();
  return s;
}
export async function stopMcp() {
  if (isTauri()) await invoke('mcp_stop');
  setStatus({ running: false });
}

const copy = (s) => { try { navigator.clipboard.writeText(s); } catch (_) { /* no clipboard */ } };

function Snippet(p) {
  const [done, setDone] = createSignal(false);
  return (
    <div class="mcp-snippet">
      <pre>{p.text}</pre>
      <button class="cfg-btn" onClick={() => { copy(p.text); setDone(true); setTimeout(() => setDone(false), 1500); }}>{done() ? tr('Copiado', 'Copied') : tr('Copiar', 'Copy')}</button>
    </div>
  );
}

function Dialog() {
  const [exe, setExe] = createSignal('Pyx.exe');
  const [msg, setMsg] = createSignal('');
  onMount(async () => {
    if (!isTauri()) return;
    setExe(await invoke('mcp_exe_path'));
    setStatus(await invoke('mcp_status'));
  });
  const on = () => status().running;
  const url = () => status().url || `http://127.0.0.1:${general.mcpPort || DEFAULT_PORT}/mcp`;
  const token = () => general.mcpToken || '…';
  const toggle = async (v) => {
    setGeneral({ mcpEnabled: v });
    if (v) await startMcp(); else await stopMcp();
  };
  const addClaude = async () => {
    try {
      if (!on()) await toggle(true);
      const file = await invoke('mcp_add_claude_desktop');
      setMsg(tr(`Añadido a Claude Desktop (${file}). Cierra Claude Desktop del todo y vuelve a abrirlo: Pyx aparecerá en sus herramientas.`, `Added to Claude Desktop (${file}). Quit Claude Desktop completely and open it again: Pyx will be among its tools.`));
    } catch (e) {
      messageDialog(String((e && e.message) || e), { title: 'Claude Desktop', kind: 'error' });
    }
  };
  const newToken = async () => {
    const tk = await invoke('mcp_new_token');
    setGeneral({ mcpToken: tk });
    if (on()) await startMcp();
    setMsg(tr('Token nuevo: vuelve a configurar los clientes que usan HTTP (los de stdio lo leen solos).', 'New token: configure again the clients that use HTTP (the stdio ones read it by themselves).'));
  };
  const claudeCode = () => `claude mcp add --transport http pyx ${url()} --header "Authorization: Bearer ${token()}"`;
  const jsonHttp = () => JSON.stringify({ mcpServers: { pyx: { url: url(), headers: { Authorization: `Bearer ${token()}` } } } }, null, 2);
  const jsonStdio = () => JSON.stringify({ mcpServers: { pyx: { command: exe(), args: ['--mcp-stdio'] } } }, null, 2);
  const codex = () => `[mcp_servers.pyx]\ncommand = ${JSON.stringify(exe())}\nargs = ["--mcp-stdio"]`;

  return (
    <div class="cfg-overlay">
      <div class="cfg-modal wz-modal mcp-modal">
        <div class="cfg-titlebar">
          <span>{tr('Conectar una IA (MCP)', 'Connect an AI (MCP)')}</span>
          <button class="cfg-close" title={tr('Cerrar', 'Close')} onClick={() => setOpen(false)}>✕</button>
        </div>
        <div class="wz-body mcp-body">
          <p class="wz-hint">{tr(
            'Con el servidor MCP activo, un asistente de IA (Claude, ChatGPT/Codex, Cursor, VS Code…) trabaja dentro de Pyx: lee y edita tus documentos, compila y lee los errores, ejecuta Python en el kernel del documento, lee Excel, mira las páginas del PDF y crea, calca y consulta gráficos. Solo este ordenador puede conectarse, y con el token.',
            'With the MCP server on, an AI assistant (Claude, ChatGPT/Codex, Cursor, VS Code…) works inside Pyx: it reads and edits your documents, compiles and reads the errors, runs Python in the document\'s kernel, reads Excel, looks at the PDF\'s pages and creates, traces and queries graphs. Only this computer can connect, and with the token.')}</p>
          <label class="mcp-switch">
            <input type="checkbox" checked={on()} onChange={(e) => toggle(e.target.checked)} />
            <span>{on() ? tr(`Servidor activo en ${url()}`, `Server on at ${url()}`) : tr('Servidor apagado', 'Server off')}</span>
          </label>

          <h4>Claude Desktop</h4>
          <div class="wz-row"><button class="primary" onClick={addClaude}>{tr('Añadir Pyx a Claude Desktop', 'Add Pyx to Claude Desktop')}</button>
            <span class="wz-hint">{tr('Escribe la configuración por ti (guarda una copia de la anterior).', 'Writes the configuration for you (keeps a copy of the previous one).')}</span></div>

          <h4>Claude Code</h4>
          <Snippet text={claudeCode()} />

          <h4>{tr('ChatGPT (Codex)', 'ChatGPT (Codex)')}</h4>
          <p class="wz-hint">{tr('En ~/.codex/config.toml:', 'In ~/.codex/config.toml:')}</p>
          <Snippet text={codex()} />
          <p class="wz-hint">{tr('La app de ChatGPT solo admite servidores remotos por HTTPS («Modo desarrollador» → Conectores); Pyx es local, así que con ChatGPT usa Codex, o expón el puerto con un túnel bajo tu responsabilidad.', 'The ChatGPT app only takes remote servers over HTTPS (Developer mode → Connectors); Pyx is local, so with ChatGPT use Codex, or expose the port through a tunnel at your own risk.')}</p>

          <h4>{tr('Cursor, VS Code, Windsurf y otros', 'Cursor, VS Code, Windsurf and others')}</h4>
          <p class="wz-hint">{tr('Por HTTP:', 'Over HTTP:')}</p>
          <Snippet text={jsonHttp()} />
          <p class="wz-hint">{tr('O por stdio (lanzan Pyx en modo puente; Pyx tiene que estar abierto):', 'Or over stdio (they launch Pyx as a bridge; Pyx must be open):')}</p>
          <Snippet text={jsonStdio()} />

          <div class="wz-row"><button class="cfg-btn" onClick={newToken}>{tr('Cambiar el token', 'Change the token')}</button>
            <span class="wz-hint">{tr('Si lo has compartido por error.', 'If you shared it by mistake.')}</span></div>
          <Show when={msg()}><p class="wz-hint wz-edited">{msg()}</p></Show>

          <details class="mcp-tools">
            <summary>{tr('Qué puede hacer la IA', 'What the AI can do')} ({listTools().length})</summary>
            <ul><For each={listTools()}>{(x) => <li><b>{x.name}</b> — {x.description}</li>}</For></ul>
          </details>
        </div>
        <div class="cfg-footer">
          <button class="primary" onClick={() => setOpen(false)}>{tr('Cerrar', 'Close')}</button>
        </div>
      </div>
    </div>
  );
}

export default function McpDialog() {
  return <Show when={open()}><Dialog /></Show>;
}
