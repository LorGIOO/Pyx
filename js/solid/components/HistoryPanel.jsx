// «Historial de cambios» (side panel): the project's timeline, day by day.
// A click shows what a change replaced and what it put (HistoryPane.jsx).
import { createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { t } from '../../core/i18n.js';
import { state, activeDoc } from '../../core/state.js';
import { samePath } from '../../core/paths.js';
import { collabHooks } from '../../collab/hooks.js';
import {
  dateText, historyFiles, historyLabel, historyLoading, loadHistory, onlyFile, setOnlyFile, showChange, timeline,
} from '../stores/historyStore.js';

const PAGE = 200;

/** What a change was, when it was not simply a save. */
export const changeKind = (v) => ({
  base: t('Primera versión que Pyx conoce', 'First version Pyx knows'),
  external: t('Cambiado con otro programa', 'Changed with another program'),
  deleted: t('Archivo eliminado', 'File deleted'),
  restored: v.of ? t(`Vuelta a la versión del ${dateText(v.of)}`, `Back to the version of ${dateText(v.of)}`) : '',
}[v.kind] || '');

const dayOf = (ms) => {
  const ago = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(ms).setHours(0, 0, 0, 0)) / 864e5);
  if (ago === 0) return t('Hoy', 'Today');
  if (ago === 1) return t('Ayer', 'Yesterday');
  return dateText(ms, { dateStyle: 'full' });
};

export default function HistoryPanel() {
  const [shown, setShown] = createSignal(PAGE);
  const all = createMemo(() => timeline());
  const days = createMemo(() => {
    const out = [];
    for (const c of all().slice(0, shown())) {
      const day = dayOf(c.v.t);
      if (!out.length || out[out.length - 1].day !== day) out.push({ day, changes: [] });
      out[out.length - 1].changes.push(c);
    }
    return out;
  });
  const changed = createMemo(() => historyFiles()
    .filter((f) => f.versions.length > 1 || (onlyFile() && samePath(f.path, onlyFile())))
    .map((f) => f.path).sort((a, b) => a.localeCompare(b)));
  const open = () => { const d = activeDoc(); return d && d.kind === 'history' ? d.payload : {}; };

  onMount(() => {
    loadHistory();
    let timer = 0;
    const saved = () => { clearTimeout(timer); timer = setTimeout(() => loadHistory(false), 400); };
    const back = () => loadHistory(); // another program may have written meanwhile
    window.addEventListener('pyx:file-saved', saved);
    window.addEventListener('focus', back);
    // A guest's files are saved on the host's machine: nothing tells us.
    const poll = setInterval(() => { if (collabHooks.history) loadHistory(); }, 15000);
    onCleanup(() => {
      clearTimeout(timer);
      clearInterval(poll);
      window.removeEventListener('pyx:file-saved', saved);
      window.removeEventListener('focus', back);
    });
  });

  return (
    <div class="hist">
      <div class="psearch-row">
        <select class="hist-filter" value={onlyFile() || ''} onChange={(e) => { setOnlyFile(e.target.value || null); setShown(PAGE); }}>
          <option value="">{t('Todos los archivos', 'All files')}</option>
          <For each={changed()}>{(p) => <option value={p} selected={!!onlyFile() && samePath(p, onlyFile())}>{historyLabel(p)}</option>}</For>
        </select>
        <button class="psearch-btn" title={t('Actualizar', 'Refresh')} onClick={() => loadHistory()}>↻</button>
      </div>
      <div class="psearch-list">
        <For each={days()} fallback={<div class="side-empty">{historyLoading()
          ? t('Leyendo el historial…', 'Reading the history…')
          : t('Todavía no hay cambios. Cada vez que se guarde un archivo del proyecto aparecerá aquí.', 'No changes yet. Every time a file of the project is saved it will show here.')}</div>}>
          {(d) => (
            <>
              <div class="hist-day">{d.day}</div>
              <For each={d.changes}>
                {(c) => (
                  <button class={`hist-item ${c.v.kind}`} classList={{ active: open().path === c.path && open().id === c.v.id }}
                    title={c.path} onClick={() => showChange(c.path, c.v.id)}>
                    <span class="hist-head">
                      <span class="hist-time">{dateText(c.v.t, { timeStyle: 'short' })}</span>
                      <span class="hist-file">{historyLabel(c.path)}</span>
                      <span class="hist-add">+{c.v.add}</span>
                      <Show when={c.v.kind !== 'base'}><span class="hist-del">−{c.v.del}</span></Show>
                    </span>
                    <Show when={changeKind(c.v) || c.v.by.length}>
                      <span class="hist-note">{[changeKind(c.v), c.v.by.join(', ')].filter(Boolean).join(' · ')}</span>
                    </Show>
                    <Show when={c.v.text}><span class="hist-text">{c.v.line}: {c.v.text}</span></Show>
                  </button>
                )}
              </For>
            </>
          )}
        </For>
        <Show when={all().length > shown()}>
          <button class="psearch-btn hist-more" onClick={() => setShown(shown() + PAGE)}>{t('Ver más antiguos', 'Show older')}</button>
        </Show>
      </div>
    </div>
  );
}
