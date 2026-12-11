import { Show, createSignal, createEffect, onCleanup } from 'solid-js';
import { state, activeDoc } from '../../core/state.js';
import { t } from '../../core/i18n.js';
import { general } from '../stores/settingsStore.js';
import { wordCount } from '../stores/structureStore.js';
import { icons } from './ribbon/icons.js';
import { cancelCompile } from '../../compile/compiler.js';
import { compileStatus } from '../stores/compileStatus.js';
import { showContextMenu } from './ContextMenu.jsx';
import { comboOf } from '../stores/keysStore.js';
import { aiTick, marksShown } from '../../editor/ai-marks.js';
import { aiDocsNow } from '../../ai/marks-commands.js';

// The compile item is drawn from compileStatus — the same answer the compile
// LED gives in zen mode, so the two never say different things. Only the
// verdicts get a colour and a glyph; work in progress is plain text.
// codicons: pass, warning, error.
const VERDICT = {
  ok: { color: '#16a34a', icon: icons.pass },
  warn: { color: '#d97706', icon: icons.warn },
  error: { color: '#dc2626', icon: icons.error },
};

// The interpreter is reported as a full path, and a path in a 24px bar pushed
// everything after it — the compile state, Ln/Col — out of a narrow window.
// The bar shows the file; the tooltip has the path. Every Python is called
// python.exe, though, so for those the folder that tells them apart (the
// version directory, the virtualenv) is kept in front of it.
function shortExe(path) {
  if (!path) return '—';
  const parts = String(path).split(/[\\/]/).filter(Boolean);
  const file = parts.pop() || String(path);
  if (!/^python[\d.]*(\.exe)?$/i.test(file)) return file;
  while (parts.length && /^(scripts|bin)$/i.test(parts[parts.length - 1])) parts.pop();
  const dir = parts.pop();
  return dir && !/^[a-z]:$/i.test(dir) ? `${dir} › ${file}` : file;
}

/** 59 s → «59 s»; 61 s → «1 min 1 s»; 3 723 s → «1 h 2 min 3 s». */
function formatElapsed(sec) {
  const n = Math.max(0, Math.floor(sec));
  const h = Math.floor(n / 3600), m = Math.floor((n % 3600) / 60), s = n % 60;
  if (h) return `${h} h ${m} min ${s} s`;
  if (m) return `${m} min ${s} s`;
  return `${s} s`;
}

// How long the compile in flight has taken, ticking every second, and how
// long the last one took. Shown when the mouse is over the compile item.
const [compileStart, setCompileStart] = createSignal(0);
const [now, setNow] = createSignal(Date.now());
const [lastTook, setLastTook] = createSignal(0);

const kernelLabel = () => ({
  idle: t('Kernel inactivo', 'Kernel idle'),
  starting: t('Iniciando kernel…', 'Starting kernel…'),
  ready: t('Kernel listo', 'Kernel ready'),
  busy: t('Ejecutando…', 'Running…'),
  error: t('Kernel: error', 'Kernel: error'),
});

// The AI's presence: who, and how many changes are still marked.
function aiSummary() {
  aiTick();
  void state.documents.length;
  const list = aiDocsNow();
  if (!list.length) return null;
  const n = list.reduce((k, x) => k + x.marks.length, 0);
  const who = list.map((x) => x.caret).filter(Boolean).sort((a, b) => b.at - a.at)[0] || list.find((x) => x.marks.length)?.marks[0];
  const name = who ? who.name : t('IA', 'AI');
  return {
    color: who ? who.color : null,
    text: n ? t(`${name} · ${n} cambio${n === 1 ? '' : 's'}`, `${name} · ${n} change${n === 1 ? '' : 's'}`) : name,
  };
}
function aiMenu(e) {
  const run = (name, ...a) => () => import('../../ai/marks-commands.js').then((m) => m[name](...a));
  showContextMenu(e, [
    { label: t('Ir a donde está la IA', 'Go to where the AI is'), icon: icons.ai, shortcut: comboOf('ai.locate'), onClick: run('locateAi') },
    { label: marksShown() ? t('Ocultar sus cambios', 'Hide its changes') : t('Ver sus cambios', 'Show its changes'), icon: icons.find, shortcut: comboOf('ai.marks'), onClick: run('toggleAiMarks') },
    { label: t('Siguiente cambio', 'Next change'), icon: icons.arrowDown, onClick: run('nextAiChange', 1) },
    { separator: true },
    { label: t('Aceptar todos los cambios', 'Accept all changes'), icon: icons.check, onClick: run('acceptAllAi') },
    { label: t('Revertir todos los cambios', 'Revert all changes'), icon: icons.undo, danger: true, onClick: run('revertAllAi') },
    { separator: true },
    { label: t('Chat con IA', 'AI chat'), icon: icons.chat, shortcut: comboOf('ai.chat'), onClick: () => { state.sidePanelHidden = false; state.sidePanelTab = 'ai'; } },
    { label: t('Conectar una IA…', 'Connect an AI…'), icon: icons.ai, shortcut: comboOf('tools.mcp'), onClick: () => import('./AiDialog.jsx').then((m) => m.openAiDialog()) },
  ]);
}

export default function StatusBar() {
  // the clock of the compile in flight
  let tick = null;
  createEffect(() => {
    if (state.compiling) {
      if (!compileStart()) setCompileStart(Date.now());
      setNow(Date.now());
      if (!tick) tick = setInterval(() => setNow(Date.now()), 1000);
    } else {
      if (compileStart()) setLastTook((Date.now() - compileStart()) / 1000);
      setCompileStart(0);
      clearInterval(tick); tick = null;
    }
  });
  onCleanup(() => clearInterval(tick));

  // Word count, TeXstudio-style (prose only). Computed off the typing path (see
  // scheduleDerived) so a thousand-page project never stalls a keystroke.
  const words = wordCount;
  return (
    <div class="status-bar">
      {/* Narrow window: the secondary items step aside one by one (container
          queries in status-bar.css) so the compile state and Ln/Col, at the
          other end, are never the ones pushed out. */}
      <div class="status-item status-kernel" title={kernelLabel()[state.kernelStatus] || state.kernelStatus}>
        <span class={`status-dot ${state.kernelStatus}`}></span>
        <span class="label">{kernelLabel()[state.kernelStatus] || state.kernelStatus}</span>
      </div>

      <div class="status-item status-path status-python" title={state.env.python || ''}>
        <span class="label">Python:</span>
        <span class="value">{shortExe(state.env.python)}</span>
      </div>
      {/* The engine the active document compiles with: what its last compile
          used, else what it would use (its own choice, the default, the first
          installed). It used to show the first engine installed, whatever the
          settings said. */}
      <div class="status-item status-path status-engine"
        title={t('Motor LaTeX de este documento (Configuración → Compilación)', 'LaTeX engine of this document (Settings → Compilation)')}>
        <span class="label">{t('Motor:', 'Engine:')}</span>
        <span class="value">{activeDoc()?.lastEngine || activeDoc()?.engine || general.defaultEngine || shortExe(state.env.latex)}</span>
      </div>
      <Show when={state.missingModules.length}>
        <button class="status-item status-missing" type="button"
          title={t('El documento importa paquetes que este Python no tiene. Pulsa para instalarlos.', 'The document imports packages this Python lacks. Click to install them.')}
          onClick={() => import('./SetupDialog.jsx').then((m) => m.openSetup({ packages: state.missingModules.map(m.pypiName) }))}>
          ⚠ {t('Falta', 'Missing')}: {state.missingModules.join(', ')}
        </button>
      </Show>

      <Show when={general.aiConnector !== false && (state.mcpActivity || aiSummary())}>
        <button class="status-item status-mcp" type="button"
          title={t('La IA en tus documentos: clic para localizarla, ver u ocultar sus cambios, aceptarlos o revertirlos', 'The AI in your documents: click to locate it, show or hide its changes, accept or revert them')}
          onClick={aiMenu}>
          <span class="status-ai-dot" style={{ '--c': aiSummary()?.color || 'var(--theme-accent)' }} classList={{ busy: !!state.mcpActivity }} />
          {state.mcpActivity || aiSummary()?.text}
        </button>
      </Show>

      <Show when={state.exportStatus}>
        <div class="status-item status-export">{state.exportStatus}</div>
      </Show>

      <div class="status-spacer"></div>
      <Show when={state.update}>
        <button class="status-item status-update" type="button" disabled={state.updateBusy || state.updateDownloading}
          title={state.updateReady === state.update.latest
            ? t(`Pyx ${state.update.latest} está descargado y comprobado: se instala al cerrar Pyx, o ahora con un clic.`, `Pyx ${state.update.latest} is downloaded and verified: it installs when Pyx closes, or now with a click.`)
            : t(`Hay una versión nueva de Pyx (${state.update.latest}). Pulsa para actualizar.`, `A new Pyx is out (${state.update.latest}). Click to update.`)}
          onClick={() => import('../../core/updates.js').then((m) => m.installUpdate())}>
          {state.updateBusy
            ? t('Instalando…', 'Installing…')
            : state.updateDownloading
              ? t(`Descargando Pyx ${state.update.latest}…`, `Downloading Pyx ${state.update.latest}…`)
              : state.updateReady === state.update.latest
                ? `⬆ ${t('Reiniciar para actualizar a', 'Restart to update to')} ${state.update.latest}`
                : `⬆ ${t('Actualizar a', 'Update to')} ${state.update.latest}`}
        </button>
      </Show>

      {/* Why the last compile left no new PDF on screen, when it did not.
          Said in words here as well as in the LED's tooltip: "Compilado" with
          a PDF that has not changed is the one thing this bar must never show
          without an explanation. It may be cut short (the tooltip has it
          all); the state next to it may not. */}
      <Show when={state.compileReason && !state.compiling && !state.pdfLoading}>
        <div class="status-item status-reason" title={state.compileReason}>
          <span class="value">{state.compileReason}</span>
        </div>
      </Show>
      <Show when={compileStatus().kind !== 'idle'}>
        <div class="status-item status-keep status-timed">
          <div class="status-pop" role="tooltip">
            <Show when={compileStatus().detail}><div>{compileStatus().detail}</div></Show>
            <Show when={state.compiling && compileStart()} fallback={
              <Show when={lastTook()}><div class="status-pop-time">{t('Última compilación: ', 'Last compile: ')}{formatElapsed(lastTook())}</div></Show>}>
              <div class="status-pop-time">{t('Tiempo: ', 'Time: ')}{formatElapsed((now() - compileStart()) / 1000)}</div>
            </Show>
          </div>
          <span class="value" style={{ color: VERDICT[compileStatus().kind]?.color }}>
            <Show when={VERDICT[compileStatus().kind]}>
              <span class="pyx-ico status-ico" innerHTML={VERDICT[compileStatus().kind].icon}></span>
            </Show>
            {compileStatus().label}
          </span>
          <Show when={state.compiling}>
            <button class="status-btn" type="button"
              title={t('Detener la compilación (se conserva el PDF anterior)', 'Stop compiling (the previous PDF is kept)')}
              onClick={() => cancelCompile()}>
              <span class="pyx-ico status-ico" innerHTML={icons.stop}></span>
            </button>
          </Show>
        </div>
      </Show>

      <div class="status-item status-words" title={t('Palabras del texto (sin comandos, comentarios ni celdas)', 'Words of prose (no commands, comments or cells)')}>
        <span class="value">{words().toLocaleString()}</span>
        <span class="label">{t('palabras', 'words')}</span>
      </div>

      <div class="status-item status-keep">
        <span class="label">Ln</span>
        <span class="value">{state.cursor.line}</span>
        <span class="label">Col</span>
        <span class="value">{state.cursor.col}</span>
      </div>
    </div>
  );
}
