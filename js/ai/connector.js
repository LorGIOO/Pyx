// The AI connector: Pyx as an MCP server (src-tauri/src/mcp.rs) and the
// one-click hook-up of each AI app (src-tauri/src/ai.rs) — it writes Pyx into
// the app's own configuration and opens it, so nobody edits files by hand.
// Hidden altogether with Configuración → General → «Conector de IA».
import { createSignal } from 'solid-js';
import { invoke, isTauri, choiceDialog } from '../core/platform.js';
import { general, setGeneral } from '../solid/stores/settingsStore.js';
import { t } from '../core/i18n.js';
import { clientById } from './catalog.js';

export const DEFAULT_PORT = 39327;
const [status, setStatus] = createSignal({ running: false });
export { status };

/** Is the connector offered at all (Configuración → General)? */
export const aiEnabled = () => general.aiConnector !== false;

/** Start the server with the saved port and token (a token is made the
 *  first time). */
export async function startMcp() {
  if (!isTauri() || !aiEnabled()) return { running: false };
  let token = general.mcpToken;
  if (!token) { token = await invoke('mcp_new_token'); setGeneral({ mcpToken: token }); }
  try {
    await invoke('mcp_start', { port: +general.mcpPort || DEFAULT_PORT, token });
  } catch (_) {
    // the usual port taken by something else: any free one
    await invoke('mcp_start', { port: 0, token });
  }
  const s = await invoke('mcp_status');
  setStatus(s);
  const { startMcpBridge } = await import('../mcp/tools.js');
  startMcpBridge();
  return s;
}
export async function stopMcp() {
  if (isTauri()) await invoke('mcp_stop').catch(() => {});
  setStatus({ running: false });
}
export async function refreshStatus() {
  if (isTauri()) setStatus(await invoke('mcp_status'));
  return status();
}
/** The server on or off (and remembered). */
export async function setServer(on) {
  setGeneral({ mcpEnabled: !!on });
  return on ? startMcp() : stopMcp();
}

/** At start-up: on if it was left on (or an app was connected). */
export function startAtLaunch() {
  if (aiEnabled() && general.mcpEnabled === true) setTimeout(() => { startMcp().catch(() => {}); }, 1500);
}

/** Configuración → General → «Conector de IA» changed. */
export async function connectorChanged(on) {
  if (!on) await stopMcp();
  else if (general.mcpEnabled === true) await startMcp();
}

async function projectFolder() {
  try {
    const cm = await import('../compile/compiler.js');
    const d = await cm.activeRootDir();
    if (d) return d;
  } catch (_) { /* none */ }
  try {
    const ps = await import('../solid/stores/projectStore.js');
    if (ps.projectFolder && ps.projectFolder()) return ps.projectFolder();
  } catch (_) { /* none */ }
  return null;
}

export const listClients = () => (isTauri() ? invoke('ai_clients') : Promise.resolve([]));

/** «Conectar y abrir»: the server on, Pyx written into the app's own
 *  configuration, the app (re)started. Returns a sentence for the person. */
export async function connectAndOpen(id) {
  const c = clientById(id) || { name: id };
  await setServer(true);
  // An app that reads its configuration only when it starts must restart.
  let wasOpen = false;
  try { wasOpen = await invoke('ai_running', { id }); } catch (_) { /* unknown */ }
  const info = (await listClients()).find((x) => x.id === id) || {};
  if (wasOpen && info.restart && !info.connected) {
    const ans = await choiceDialog(
      t(`${c.name} está abierto. Para que vea a Pyx hay que cerrarlo y volver a abrirlo. ¿Lo reinicio ahora?`, `${c.name} is open. To see Pyx it has to close and open again. Restart it now?`),
      { title: t('Conectar IA', 'Connect AI'), kind: 'info', yes: t('Reiniciar', 'Restart'), no: t('Más tarde', 'Later') },
    );
    if (ans === 'cancel') return null;
    if (ans === 'yes') await invoke('ai_quit', { id });
    else {
      await invoke('ai_connect', { id });
      return t(`Pyx ya está en la configuración de ${c.name}. Ciérralo del todo y vuelve a abrirlo cuando quieras.`, `Pyx is now in ${c.name}'s configuration. Quit it completely and open it again whenever you like.`);
    }
  }
  await invoke('ai_connect', { id });
  const folder = await projectFolder();
  let opened = false;
  try { opened = await invoke('ai_launch', { id, folder }); } catch (_) { /* could not open */ }
  return opened
    ? t(`Listo: ${c.name} se está abriendo con Pyx conectado. Pídele, por ejemplo, «revisa mi documento de Pyx y compílalo».`, `Done: ${c.name} is opening with Pyx connected. Ask it, for example, «review my Pyx document and compile it».`)
    : t(`Pyx está conectado a ${c.name}. Ábrelo y pídele, por ejemplo, «revisa mi documento de Pyx».`, `Pyx is connected to ${c.name}. Open it and ask, for example, «review my Pyx document».`);
}

export async function disconnect(id) {
  await invoke('ai_disconnect', { id });
}
export async function openClient(id) {
  return invoke('ai_launch', { id, folder: await projectFolder() });
}
