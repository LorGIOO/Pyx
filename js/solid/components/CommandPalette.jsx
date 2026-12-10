// The command palette (Ctrl+Mayús+P), as in VS Code: every action of Pyx,
// found by typing a few letters of its name, with its shortcut beside it —
// the way to reach anything without the mouse, and to learn the shortcuts.
import { createSignal, createEffect, For, Show, onCleanup } from 'solid-js';
import { general } from '../stores/settingsStore.js';
import { KEY_ACTIONS, actionLabel, groupLabel, comboOf, runAction, paletteOpen, setPaletteOpen } from '../stores/keysStore.js';
import { registerDialog } from '../stores/dialogStore.js';
import { t } from '../../core/i18n.js';

const fold = (s) => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

/** Actions matching every word of `q` (accents and case ignored). */
export function filterActions(q, actions = KEY_ACTIONS) {
  const words = fold(q).split(/\s+/).filter(Boolean);
  return actions.filter((a) => {
    const hay = fold(`${actionLabel(a)} ${a.label} ${a.en || ''} ${groupLabel(a.group)} ${comboOf(a.id)}`);
    return words.every((w) => hay.includes(w));
  });
}

export default function CommandPalette() {
  const [q, setQ] = createSignal('');
  const [sel, setSel] = createSignal(0);
  let input;
  const off = registerDialog(paletteOpen, () => setPaletteOpen(false));
  onCleanup(off);
  // the AI's commands only while the connector is on
  const list = () => filterActions(q()).filter((a) => !a.ai || general.aiConnector !== false);
  createEffect(() => {
    if (paletteOpen()) { setQ(''); setSel(0); setTimeout(() => input && input.focus(), 0); }
  });
  const run = (a) => {
    setPaletteOpen(false);
    setTimeout(() => runAction(a.id), 0);
  };
  const onKey = (e) => {
    const n = list().length;
    if (e.key === 'ArrowDown') { e.preventDefault(); setSel((sel() + 1) % Math.max(1, n)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((sel() - 1 + n) % Math.max(1, n)); }
    else if (e.key === 'Enter') { e.preventDefault(); const a = list()[sel()]; if (a) run(a); }
    else if (e.key === 'Escape') { e.preventDefault(); setPaletteOpen(false); }
  };
  return (
    <Show when={paletteOpen()}>
      <div class="palette-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setPaletteOpen(false); }}>
        <div class="palette">
          <input ref={input} class="palette-input" type="text" spellcheck={false} value={q()}
            placeholder={t('Escribe lo que quieres hacer… (Ctrl+Mayús+P)', 'Type what you want to do… (Ctrl+Shift+P)')}
            onInput={(e) => { setQ(e.target.value); setSel(0); }} onKeyDown={onKey} />
          <div class="palette-list">
            <For each={list()} fallback={<div class="palette-empty">{t('Nada coincide', 'Nothing matches')}</div>}>
              {(a, i) => (
                <div class={`palette-item${i() === sel() ? ' sel' : ''}`} onMouseEnter={() => setSel(i())} onClick={() => run(a)}>
                  <span class="palette-group">{groupLabel(a.group)}</span>
                  <span class="palette-label">{actionLabel(a)}</span>
                  <Show when={comboOf(a.id)}><kbd class="palette-key">{comboOf(a.id)}</kbd></Show>
                </div>
              )}
            </For>
          </div>
        </div>
      </div>
    </Show>
  );
}
