// One change of a file, before and after side by side, with the way back to
// either (historyStore.js). Lines that did not change are folded.
import { createMemo, createResource, For, Show } from 'solid-js';
import { t } from '../../../core/i18n.js';
import { samePath } from '../../../core/paths.js';
import { diffRows } from '../../../ai/diff.js';
import { dateText, historyFiles, historyLabel, restoreVersion, showChange, versionText } from '../../stores/historyStore.js';
import { changeKind } from '../HistoryPanel.jsx';

export default function HistoryPane(props) {
  const versions = () => (historyFiles().find((f) => samePath(f.path, props.path)) || { versions: [] }).versions;
  const at = () => versions().findIndex((v) => v.id === props.id);
  const after = () => versions()[at()];
  const before = () => versions()[at() - 1];
  // Only what is shown decides when to read again, not every refresh.
  const key = createMemo(() => (after() ? `${props.path}\n${before() ? before().id : ''}\n${after().id}` : ''));
  const [rows] = createResource(key, async () => {
    const [a, b] = await Promise.all([before(), after()].map((v) => (v ? versionText(props.path, v.id) : '')));
    return a == null || b == null ? null : diffRows(a, b);
  });

  const Side = (p) => (
    <div class="hist-side">
      <b>{p.title}</b>
      <Show when={p.v} fallback={<span class="hist-note">{after() && after().kind !== 'base' ? t('Lo anterior a la sesión compartida no se muestra.', 'What was there before the shared session is not shown.') : '—'}</span>}>
        <span>{dateText(p.v.t)}</span>
        <span class="hist-note">{[changeKind(p.v), p.v.by.join(', ')].filter(Boolean).join(' · ')}</span>
        <Show when={p.v.kind !== 'deleted' && p.v !== versions()[versions().length - 1]}>
          <button class="viewer-btn" title={t('Solo cambia este archivo', 'Only this file changes')}
            onClick={() => restoreVersion(props.path, p.v)}>{t('Volver a esta versión', 'Go back to this version')}</button>
        </Show>
      </Show>
    </div>
  );
  const Cell = (p) => (
    <>
      <span class="hist-ln">{p.c ? p.c.n : ''}</span>
      <span class={`hist-code${p.c ? (p.changed ? ` ${p.side}` : '') : ' none'}`}>
        <Show when={p.c}><For each={p.c.parts}>{(s) => (s.hot ? <mark>{s.text}</mark> : s.text)}</For></Show>
      </span>
    </>
  );

  return (
    <div class="viewer-tab hist-diff">
      <div class="viewer-toolbar">
        <button class="viewer-btn" disabled={at() < 2} onClick={() => showChange(props.path, before().id)}>‹ {t('Cambio anterior', 'Previous change')}</button>
        <button class="viewer-btn" disabled={at() < 0 || at() >= versions().length - 1}
          onClick={() => showChange(props.path, versions()[at() + 1].id)}>{t('Cambio siguiente', 'Next change')} ›</button>
        <span class="hist-file" title={props.path}>{historyLabel(props.path)}</span>
      </div>
      <Show when={after()} fallback={<div class="side-empty">{t('Esa versión ya no se conserva.', 'That version is no longer kept.')}</div>}>
        <div class="hist-sides">
          <Side title={t('Antes', 'Before')} v={before()} />
          <Side title={t('Después', 'After')} v={after()} />
        </div>
        <div class="hist-grid">
          <For each={rows()} fallback={<div class="hist-gap">{rows.loading ? '…' : t('No hay diferencias que mostrar.', 'No differences to show.')}</div>}>
            {(r) => (
              <Show when={!r.gap} fallback={<div class="hist-gap">⋯ {t(`${r.gap} líneas sin cambios`, `${r.gap} unchanged lines`)}</div>}>
                <Cell c={r.a} side="del" changed={r.changed} />
                <Cell c={r.b} side="add" changed={r.changed} />
              </Show>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}
