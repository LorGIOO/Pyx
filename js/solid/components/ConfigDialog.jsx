import { Show, For, createSignal, createEffect, onCleanup, onMount } from 'solid-js';
import {
  showConfig, setShowConfig, TOKENS, settings, setToken, resetAll, defaultColor,
  general, gv, setGeneral, resetGeneralSection, resetGeneralAll, GENERAL_SECTIONS,
} from '../stores/settingsStore.js';
import {
  searchActions, comboOf, setCombo, resetCombo, resetAllCombos, comboFromEvent, conflictsOf,
  actionLabel, groupLabel,
} from '../stores/keysStore.js';
import { THEMES, setTheme, DEFAULT_THEME, customBase, setCustomBase, resetCustomTheme, THEME_FILE } from '../stores/themeStore.js';
import { userDir } from '../../core/userfiles.js';
import { listFonts } from '../../core/platform.js';
import {
  broadcastSpellRefresh, setMinimapEnabled, applyEditorSettings,
} from '../../editor/setup.js';
import { dictionaryPath, reloadDictionary } from '../../editor/spellcheck.js';
import { setKernelPython } from '../../editor/cell-runner.js';
import { setLoupeZoom } from '../../pdf/preview.js';
import { setInvert } from '../stores/previewStore.js';
import { state, activeDoc } from '../../core/state.js';
// i18n `t` is imported as `tr` here: this file already uses `t` for token rows.
import { t as tr } from '../../core/i18n.js';
import { icons } from './ribbon/icons.js';
import { useDialogDrag } from './useDialogDrag.js';
import { PAN_OPTS, CATEGORIES, CUSTOM_CATS, FALLBACK_FONTS, FIELDS } from './config-fields.jsx';


/** The settings file: open its folder, export it, import one. */
// theme.css opens in Pyx itself: saving it applies the theme at once.
const [themeBase, setThemeBase] = createSignal(customBase());
export async function openDictionaryFile() {
  const P = await import('../../core/platform.js');
  const path = await dictionaryPath();
  if (!path) { P.messageDialog(tr('Solo en la aplicación de escritorio.', 'Desktop app only.')); return; }
  await reloadDictionary(); // makes sure the file exists, with Pyx's rules in it
  const { closeDialogs } = await import('../stores/dialogStore.js');
  const { openPath } = await import('../stores/docStore.js');
  closeDialogs();
  openPath(path);
}

async function editThemeFile() {
  const P = await import('../../core/platform.js');
  const { closeDialogs } = await import('../stores/dialogStore.js');
  const dir = await userDir();
  if (!dir) { P.messageDialog(tr('Solo en la aplicación de escritorio.', 'Desktop app only.')); return; }
  const { loadCustomTheme } = await import('../stores/themeStore.js');
  await loadCustomTheme(); // makes sure the file exists
  const sep = dir.includes('\\') ? '\\' : '/';
  const { openPath } = await import('../stores/docStore.js');
  closeDialogs();
  openPath(dir + sep + THEME_FILE);
}

async function configFileAction(what) {
  const P = await import('../../core/platform.js');
  const C = await import('../../core/config-file.js');
  try {
    if (what === 'open') {
      await P.revealInExplorer(await P.invoke('config_path'));
    } else if (what === 'export') {
      const to = await P.saveJsonDialog('pyx-config.json');
      if (to) await P.writeTextFile(to, C.exportConfigText());
    } else if (what === 'import') {
      const from = await P.openJsonDialog();
      if (!from) return;
      if (C.importConfigText(await P.readTextFile(from))) location.reload();
      else await P.messageDialog(tr('Ese archivo no es una configuración de Pyx.', 'That file is not a Pyx settings file.'), { title: tr('Importar', 'Import'), kind: 'error' });
    }
  } catch (e) {
    await P.messageDialog(String(e), { title: tr('Configuración', 'Settings'), kind: 'error' });
  }
}

export default function ConfigDialog() {
  const drag = useDialogDrag();
  const [cat, setCat] = createSignal('general');
  const [query, setQuery] = createSignal('');
  const [confirmReset, setConfirmReset] = createSignal(false);
  const [capturing, setCapturing] = createSignal(null); // action id being rebound
  const [taken, setTaken] = createSignal({}); // the last rebind, and the tools that lost the combination
  const [fonts, setFonts] = createSignal(FALLBACK_FONTS);
  const [fontQuery, setFontQuery] = createSignal('');
  const [fontOpen, setFontOpen] = createSignal(false);
  const [pyPath, setPyPath] = createSignal(gv('pythonPath') || '');
  // Type-to-filter, Word-style: shows matching families, each in its own face.
  const filteredFonts = () => {
    const q = fontQuery().trim().toLowerCase();
    const list = fonts();
    return (q ? list.filter((f) => f.toLowerCase().includes(q)) : list).slice(0, 80);
  };

  // Enumerate the installed system fonts once (so the picker shows them all,
  // like Word) — keeping the current selection available even if absent.
  //
  // The first time Configuración is OPENED, not when the app starts: this
  // component is mounted with the window, and the enumeration starts a
  // PowerShell process (hundreds of milliseconds, and CPU, at every launch)
  // for a list most sessions never look at.
  let fontsAsked = false;
  createEffect(() => {
    if (!showConfig() || fontsAsked) return;
    fontsAsked = true;
    listFonts().then((list) => {
      if (Array.isArray(list) && list.length) {
        const cur = gv('fontFamily');
        const all = cur && !list.includes(cur) ? [cur, ...list] : list;
        setFonts(all);
      }
    }).catch(() => { fontsAsked = false; /* try again next time it opens */ });
  });
  onMount(() => {
    // The magnifier keeps its zoom in a module variable, so the saved value is
    // pushed once at startup (the viewer itself has no access to settings).
    try { setLoupeZoom(+gv('loupeZoom') || 3); } catch (_) {}
  });

  // While capturing, the NEXT key combination becomes the binding (Esc
  // cancels). Capture-phase + stopImmediatePropagation so the pressed combo
  // never triggers the action itself mid-capture.
  createEffect(() => {
    const id = capturing();
    if (!id) return;
    const onKey = (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === 'Escape') { setCapturing(null); return; }
      const combo = comboFromEvent(e);
      if (!combo) return; // bare modifier — keep waiting
      setTaken({ id, from: setCombo(id, combo) });
      setCapturing(null);
    };
    window.addEventListener('keydown', onKey, { capture: true });
    onCleanup(() => window.removeEventListener('keydown', onKey, { capture: true }));
  });

  const colorVal = (t) => (settings[t.key] && settings[t.key].color) || defaultColor(t);
  const engines = () => (state.env.engines && state.env.engines.length ? state.env.engines : ['xelatex', 'pdflatex', 'lualatex', 'tectonic']);
  // '' = no choice of its own: the default engine (or what the document needs).
  const setEngine = (e) => { const d = activeDoc(); if (d) { d.engine = e.target.value || undefined; d.lastEngine = undefined; } };

  /* ---------- generic option rows ---------- */
  const fLabel = (f) => tr(f.label, f.en || f.label);
  const fValue = (f) => (f.get ? f.get() : gv(f.key));
  const fSet = (f, v) => {
    if (f.set) f.set(v);
    else setGeneral({ [f.key]: v });
    if (f.after) f.after(v);
  };

  // The search box looks across EVERY category, so an option is findable even
  // when you do not remember which page it lives on.
  const searching = () => query().trim().length > 0;
  const matches = () => {
    const q = query().trim().toLowerCase();
    return FIELDS().filter((f) => fLabel(f).toLowerCase().includes(q)
      || (f.hint ? tr(f.hint[0], f.hint[1]).toLowerCase().includes(q) : false));
  };
  const rows = () => (searching() ? matches() : FIELDS().filter((f) => f.cat === cat()));

  const keyRows = () => searchActions(searching() ? query() : '');

  // Rows grouped under their section heading, in declaration order.
  const groups = () => {
    const out = [];
    for (const f of rows()) {
      const head = searching()
        ? `${CATEGORIES().find((c) => c.id === f.cat)?.label} › ${tr(f.sec[0], f.sec[1])}`
        : tr(f.sec[0], f.sec[1]);
      const last = out[out.length - 1];
      if (last && last.head === head) last.items.push(f);
      else out.push({ head, items: [f] });
    }
    return out;
  };

  // Word-style searchable font list: type to filter, each family in its face.
  const FontPicker = () => (
    <div class="cfg-fontpick">
      <input class="cfg-select" type="text" spellcheck={false}
        style={{ 'font-family': `"${gv('fontFamily')}"` }}
        value={fontOpen() ? fontQuery() : gv('fontFamily')}
        placeholder={tr('Escribe para buscar una tipografía…', 'Type to search a font…')}
        onFocus={() => { setFontQuery(''); setFontOpen(true); }}
        onInput={(e) => { setFontQuery(e.target.value); setFontOpen(true); }}
        onBlur={() => setTimeout(() => setFontOpen(false), 160)} />
      <Show when={fontOpen()}>
        <div class="cfg-font-list">
          <For each={filteredFonts()}>
            {(f) => (
              <div class="cfg-font-item" style={{ 'font-family': `"${f}"` }}
                onMouseDown={() => { setGeneral({ fontFamily: f }); setFontQuery(f); setFontOpen(false); }}>
                {f}
              </div>
            )}
          </For>
        </div>
      </Show>
    </div>
  );

  const Field = (props) => {
    const f = props.f;
    // An option that depends on another one (`when`) is shown greyed and inert
    // while its condition is false, the way VSCode greys a setting its parent
    // switch has turned off — never hidden, so you can still see it is there.
    const off = () => (f.when ? !f.when() : false);
    return (
      <>
        <div class={`cfg-row${off() ? ' disabled' : ''}`}>
          <span class="cfg-label">{fLabel(f)}</span>
          <Show when={f.type === 'check'}>
            <input type="checkbox" checked={!!fValue(f)} disabled={off()}
              onChange={(e) => fSet(f, e.target.checked)} />
          </Show>
          <Show when={f.type === 'select'}>
            <select class="cfg-select" value={fValue(f)} disabled={off()} onChange={(e) => fSet(f, e.target.value)}>
              <For each={typeof f.opts === 'function' ? f.opts() : f.opts}>
                {(o) => <option value={o[0]}>{o[1]}</option>}
              </For>
            </select>
          </Show>
          <Show when={f.type === 'text'}>
            <input class="cfg-select cfg-wide" type="text" spellcheck={false} value={fValue(f) || ''}
              placeholder={f.placeholder || ''} disabled={off()} onChange={(e) => fSet(f, e.target.value.trim())} />
          </Show>
          <Show when={f.type === 'range'}>
            <input type="range" min={f.min} max={f.max} step={f.step} value={fValue(f)} disabled={off()}
              onInput={(e) => fSet(f, parseFloat(e.target.value))} />
            <span class="cfg-val">{f.unit ? f.unit(fValue(f)) : fValue(f)}</span>
          </Show>
          <Show when={f.custom === 'font'}>{FontPicker()}</Show>
          <Show when={f.custom === 'action'}>
            <button class="cfg-btn" disabled={f.enabled ? !f.enabled() : false} onClick={() => f.run()}>{f.button()}</button>
          </Show>
          <Show when={f.custom === 'theme'}>
            <div class="cfg-theme-row">
              <For each={THEMES}>
                {(th) => (
                  <button
                    class={`cfg-theme ink-${th.ink}${state.theme === th.id ? ' active' : ''}`}
                    onClick={() => setTheme(th.id)}
                    style={{ background: `linear-gradient(135deg, ${th.swatches[0]} 0 50%, ${th.swatches[1]} 50% 100%)` }}
                    title={th.label()}
                  ><span class="cfg-theme-name">{th.label()}</span></button>
                )}
              </For>
            </div>
            {/* «Personalizado»: one stylesheet, theme.css, in Pyx's folder. */}
            <Show when={state.theme === 'custom'}>
              <div class="cfg-theme-custom">
                <label class="cfg-inline">
                  <span>{tr('Base', 'Base')}</span>
                  <select class="cfg-select" value={themeBase()} onChange={(e) => { setCustomBase(e.target.value); setThemeBase(e.target.value); }}>
                    <option value="light">{tr('Claro', 'Light')}</option>
                    <option value="dark">{tr('Oscuro', 'Dark')}</option>
                  </select>
                </label>
                <button class="ctl-btn" onClick={() => editThemeFile()}>{tr('Editar theme.css', 'Edit theme.css')}</button>
                <button class="ctl-btn" onClick={async () => {
                  const P = await import('../../core/platform.js');
                  if (await P.askDialog(tr('¿Volver a empezar theme.css con los colores del tema base? Se pierden tus cambios.', 'Start theme.css again from the base theme\'s colours? Your changes are lost.'),
                    { title: tr('Tema personalizado', 'Custom theme'), kind: 'warning' })) resetCustomTheme();
                }}>{tr('Empezar de nuevo', 'Start over')}</button>
              </div>
            </Show>
          </Show>
        </div>
        <Show when={f.hint}>
          <p class="cfg-hint">{tr(f.hint[0], f.hint[1])}</p>
        </Show>
      </>
    );
  };

  // One tool and its shortcut.
  const KeyRow = (props) => {
    const id = props.a.id;
    const clash = () => conflictsOf(id).map(actionLabel).join(', ');
    return (
      <>
        <div class="cfg-keys-row">
          <span class="cfg-label">{actionLabel(props.a)}</span>
          <span class="cfg-kbd-default">{props.a.def || '—'}</span>
          <span class={`cfg-kbd${capturing() === id ? ' capturing' : ''}${clash() ? ' conflict' : ''}`}
            title={clash() ? `${tr('En conflicto con', 'Conflicts with')}: ${clash()}` : undefined}>
            {capturing() === id ? tr('Pulsa la combinación…', 'Press the combination…') : (comboOf(id) || '—')}
          </span>
          <span class="cfg-actions">
            <button class="cfg-btn" onClick={() => setCapturing(id)}>{tr('Cambiar', 'Change')}</button>
            <button class="cfg-btn icon" title={tr('Quitar el atajo', 'Remove the shortcut')} onClick={() => setCombo(id, '')}>⌀</button>
            <button class="cfg-btn icon" title={tr('Restablecer el atajo por defecto', 'Reset to default shortcut')} onClick={() => resetCombo(id)}>↺</button>
          </span>
        </div>
        <Show when={taken().id === id && taken().from.length}>
          <p class="cfg-hint">{tr('Antes era el atajo de', 'It used to be the shortcut of')}: {taken().from.map(actionLabel).join(', ')}.</p>
        </Show>
      </>
    );
  };

  /* ---------- reset ---------- */
  // What "Restablecer esta sección" means depends on the page: colors and
  // shortcuts have their own stores.
  const resetSection = () => {
    const c = cat();
    // Colors and shortcuts live in their own stores; the palette choice is a
    // general setting, so the syntax page resets both.
    if (c === 'syntax') { resetAll(); resetGeneralSection('syntax'); return; }
    if (c === 'keys') { resetAllCombos(); return; }
    resetGeneralSection(c);
    // The theme is NOT in the general store — it lives in `state.theme` and in
    // localStorage — so resetting the page it is on left the chips exactly as
    // they were while everything around them went back to default.
    if (c === 'general') setTheme(DEFAULT_THEME);
    afterBulkReset();
  };
  const resetEverything = () => {
    resetGeneralAll();
    resetAll();
    resetAllCombos();
    setTheme(DEFAULT_THEME);
    afterBulkReset();
  };
  // Re-push the values that live outside the CSS layer.
  const afterBulkReset = () => {
    applyEditorSettings();
    setMinimapEnabled(gv('minimap') === true);
    setInvert(gv('pdfInvert') === true);
    try { setLoupeZoom(+gv('loupeZoom') || 3); } catch (_) {}
    setPyPath(gv('pythonPath') || '');
    broadcastSpellRefresh();
    state.liveCompile = gv('liveCompile') !== false;
  };

  // TeXstudio-style format row: text color, background, B(old), I(talic),
  // U(nderline), S(trike) and wavy.
  const Row = (props) => {
    const t = props.t;
    const s = () => settings[t.key] || {};
    const Chk = (p) => (
      <label class="cfg-chk" title={p.title}>
        <input type="checkbox" checked={!!s()[p.k]} onChange={(e) => setToken(t.key, { [p.k]: e.target.checked })} />
        {' '}{p.children}
      </label>
    );
    return (
      <div class="cfg-row">
        <span class="cfg-label">{tr(t.label, t.en || t.label)}</span>
        <input type="color" title={tr('Color de letra', 'Text color')} value={colorVal(t)}
          onInput={(e) => setToken(t.key, { color: e.target.value })} />
        {/* "No background" is the normal state for almost every token, but an
            <input type="color"> has no way to say so: with `bg` unset it fell
            back to #000000 and drew a solid black chip, indistinguishable from
            a token whose background really IS black. The wrapper puts a slash
            over the chip while it is unset, and the title says which it is. */}
        <span class={`cfg-bg-wrap${s().bg ? '' : ' empty'}`}>
          <input type="color" class="cfg-bg" value={s().bg || '#000000'}
            title={s().bg
              ? tr(`Color de fondo: ${s().bg}`, `Background color: ${s().bg}`)
              : tr('Sin fondo — pulsa para poner uno', 'No background — click to set one')}
            onInput={(e) => setToken(t.key, { bg: e.target.value })} />
        </span>
        <button class="cfg-clear pyx-ico" disabled={!s().bg}
          title={tr('Quitar fondo', 'Remove background')}
          innerHTML={icons.circleSlash}
          onClick={() => setToken(t.key, { bg: null })}></button>
        <Chk k="bold" title={tr('Negrita', 'Bold')}>N</Chk>
        <Chk k="italic" title={tr('Cursiva', 'Italic')}><i>C</i></Chk>
        <Chk k="underline" title={tr('Subrayado', 'Underline')}><u>S</u></Chk>
        <Chk k="strike" title={tr('Tachado', 'Strikethrough')}><s>T</s></Chk>
        <Chk k="wavy" title={tr('Subrayado ondulado', 'Wavy underline')}>∿</Chk>
      </div>
    );
  };

  return (
    <Show when={showConfig()}>
      <div class="cfg-overlay">
        <div class="cfg-modal" style={drag.style()}>
          <div class="cfg-titlebar" onPointerDown={drag.start}>
            <span>{tr('Configuración', 'Settings')}</span>
            <button class="cfg-close" title={tr('Cerrar', 'Close')} onClick={() => setShowConfig(false)}>✕</button>
          </div>

          <div class="cfg-main">
            <div class="cfg-sidebar">
              <input class="cfg-search" type="search" spellcheck={false}
                placeholder={tr('Buscar una opción…', 'Search an option…')}
                value={query()} onInput={(e) => setQuery(e.target.value)} />
              <For each={CATEGORIES()}>
                {(c) => (
                  <div class={`cfg-cat${cat() === c.id && !searching() ? ' active' : ''}`}
                    onClick={() => { setQuery(''); setCat(c.id); }}>{c.label}</div>
                )}
              </For>
            </div>

            <div class="cfg-body">
              {/* Search results: every matching option, wherever it lives. */}
              <Show when={searching() && !groups().length}>
                <p class="cfg-hint">{tr('Ninguna opción coincide con la búsqueda.', 'No option matches the search.')}</p>
              </Show>

              {/* Hand-built blocks that belong to a category, not to the list. */}
              <Show when={!searching() && cat() === 'cells'}>
                <div class="cfg-section">{tr('Intérprete', 'Interpreter')}</div>
                <div class="cfg-row">
                  <span class="cfg-label">{tr('Ruta de Python', 'Python path')}</span>
                  <input class="cfg-select cfg-wide" type="text" spellcheck={false}
                    placeholder={tr('vacío = detección automática', 'empty = automatic detection')}
                    value={pyPath()} onInput={(e) => setPyPath(e.target.value)} />
                  <button class="cfg-btn" onClick={() => setKernelPython(pyPath().trim())}>
                    {tr('Aplicar', 'Apply')}
                  </button>
                </div>
                <p class="cfg-hint">
                  {tr('Intérprete en uso', 'Interpreter in use')}: {state.env.python || tr('sin detectar', 'not detected')}
                  {' · '}{tr('Estado del kernel', 'Kernel status')}: {state.kernelStatus}
                </p>
                <div class="cfg-row">
                  <span class="cfg-label">{tr('Python de Pyx', 'Pyx\'s Python')}</span>
                  <button class="cfg-btn" onClick={() => import('./SetupDialog.jsx').then((m) => m.openSetup({ python: true }))}>
                    {tr('Preparar o actualizar…', 'Set up or update…')}
                  </button>
                </div>
                <p class="cfg-hint">
                  {tr('Crea, con uv, un Python propio de Pyx con numpy, scipy, sympy, pandas, matplotlib, handcalcs y pint, sin tocar el sistema. Pasa a ser el intérprete que usa Pyx.',
                    'Creates, with uv, Pyx\'s own Python with numpy, scipy, sympy, pandas, matplotlib, handcalcs and pint, without touching the system. It becomes the interpreter Pyx uses.')}
                </p>
              </Show>

              <Show when={!searching() && cat() === 'general'}>
                <div class="cfg-section">{tr('Actualizaciones', 'Updates')}</div>
                <div class="cfg-row">
                  <span class="cfg-label">{tr('Versión instalada', 'Installed version')}: <b>Pyx {__APP_VERSION__}</b></span>
                  <button class="ctl-btn primary" disabled={state.updateBusy}
                    onClick={() => import('../../core/updates.js').then((m) => m.updateNow())}>
                    {state.updateBusy ? tr('Actualizando…', 'Updating…') : tr('Buscar actualizaciones', 'Check for updates')}
                  </button>
                </div>
                <p class="cfg-hint">
                  {state.updateStatus || tr('Si hay una versión nueva, Pyx la descarga, comprueba que es la publicada (SHA-256), la instala y se vuelve a abrir solo, en Windows y Linux (AppImage). Solo pregunta si hay documentos sin guardar.',
                    'If there is a new version, Pyx downloads it, checks it is the published one (SHA-256), installs it and reopens by itself, on Windows and Linux (AppImage). It only asks if there are unsaved documents.')}
                </p>
                <div class="cfg-section">{tr('Archivo de configuración', 'Settings file')}</div>
                <div class="cfg-row" style={{ gap: '6px', 'flex-wrap': 'wrap' }}>
                  <button class="ctl-btn" onClick={() => configFileAction('open')}>{tr('Abrir la carpeta', 'Open the folder')}</button>
                  <button class="ctl-btn" onClick={() => configFileAction('export')}>{tr('Exportar…', 'Export…')}</button>
                  <button class="ctl-btn" onClick={() => configFileAction('import')}>{tr('Importar…', 'Import…')}</button>
                </div>
                <p class="cfg-hint">
                  {tr('Toda la configuración se guarda sola, legible, en config.json, en la carpeta «config» de la instalación de Pyx (o, si esa carpeta no admite escritura, en la de tu usuario), con una copia en la de tu usuario. En la misma carpeta están theme.css (el tema personalizado), las plantillas de tablas, figuras y archivos, macros.json y symbols.json. Exportada, la configuración se lleva a otro ordenador.',
                    'All settings are saved automatically, readable, in config.json, in the «config» folder of Pyx\'s installation (or, if that folder cannot be written, in your user folder), with a copy in your user folder. The same folder holds theme.css (the custom theme), the table, figure and file templates, macros.json and symbols.json. Exported, the settings move to another computer.')}
                </p>
              </Show>

              <Show when={!searching() && cat() === 'compile'}>
                <div class="cfg-section">{tr('Motor del documento abierto', 'Engine of the open document')}</div>
                <div class="cfg-row">
                  <span class="cfg-label">{tr('Motor de este documento', 'Engine for this document')}</span>
                  <select class="cfg-select" disabled={!activeDoc()}
                    value={activeDoc()?.engine || ''} onChange={setEngine}>
                    <option value="">{tr('El de por defecto (o el que el documento necesite)', 'The default one (or the one the document needs)')}</option>
                    <For each={engines()}>{(e) => <option value={e}>{e}</option>}</For>
                  </select>
                </div>
                <p class="cfg-hint">
                  {state.env.latex
                    ? `${tr('Motores detectados', 'Detected engines')}: ${engines().join(', ')}.`
                    : tr('No se detectó LaTeX en el sistema. Instala MiKTeX o TeX Live, o Tectonic: un único programa que descarga solo los paquetes que cada documento necesita.',
                      'No LaTeX found on the system. Install MiKTeX or TeX Live, or Tectonic: a single program that downloads only the packages each document needs.')}
                  {' '}{tr('El motor se aplica al documento activo.', 'The engine applies to the active document.')}
                </p>
                <Show when={!(state.env.engines || []).includes('tectonic')}>
                  <div class="cfg-row">
                    <span class="cfg-label">Tectonic</span>
                    <button class="cfg-btn" onClick={() => import('./SetupDialog.jsx').then((m) => m.openSetup({ latex: true }))}>
                      {tr('Descargar Tectonic…', 'Download Tectonic…')}
                    </button>
                  </div>
                </Show>
              </Show>

              {/* The declarative option rows. */}
              <For each={groups()}>
                {(g) => (
                  <>
                    <div class="cfg-section">{g.head}</div>
                    <For each={g.items}>{(f) => <Field f={f} />}</For>
                  </>
                )}
              </For>

              <Show when={!searching() && cat() === 'keys'}>
                <div class="cfg-section">{tr('Ratón en el visor PDF', 'Mouse in the PDF viewer')}</div>
                <div class="cfg-row">
                  <span class="cfg-label">{tr('Mover la página arrastrando con', 'Drag the page with')}</span>
                  <select class="cfg-select" value={general.pdfPanButton || 'right'}
                    onChange={(e) => setGeneral({ pdfPanButton: e.currentTarget.value })}>
                    <For each={PAN_OPTS()}>{([v, l]) => <option value={v}>{l}</option>}</For>
                  </select>
                </div>
                <p class="cfg-hint">
                  {tr('Mantén pulsado ese botón sobre el PDF y arrastra para moverte en cualquier dirección. La rueda, girándola, sigue desplazando arriba y abajo; con Ctrl (o con el botón derecho pulsado) hace zoom.',
                    'Hold that button over the PDF and drag to move in any direction. Turning the wheel still scrolls up and down; with Ctrl (or the right button held) it zooms.')}
                </p>
                <p class="cfg-hint">
                  {tr(
                    'Cada herramienta de Pyx puede tener su atajo. Pulsa «Cambiar» y teclea la combinación nueva; Esc cancela. Si ya era de otra herramienta, pasa a esta. El buscador de arriba encuentra una herramienta por su nombre o por su combinación.',
                    'Every tool of Pyx can have a shortcut. Press "Change" and type the new combination; Esc cancels. If another tool had it, it moves to this one. The search box above finds a tool by its name or by its combination.',
                  )}
                </p>
              </Show>

              <Show when={(searching() || cat() === 'keys') && keyRows().length}>
                <div class="cfg-keys-head">
                  <span>{tr('Acción', 'Action')}</span>
                  <span>{tr('Predeterminado', 'Default')}</span>
                  <span>{tr('Actual', 'Current')}</span>
                  <span></span>
                </div>
                <For each={[...new Set(keyRows().map((a) => a.group))]}>
                  {(g) => (
                    <>
                      <div class="cfg-section">{searching() ? `${tr('Atajos de teclado', 'Keyboard shortcuts')} › ` : ''}{groupLabel(g)}</div>
                      <For each={keyRows().filter((a) => a.group === g)}>{(a) => <KeyRow a={a} />}</For>
                    </>
                  )}
                </For>
              </Show>

              <Show when={!searching() && cat() === 'syntax'}>
                <p class="cfg-hint">{tr('Personaliza color y estilo de cada elemento, como en TeXstudio. Se aplica y guarda al instante.', 'Customize the color and style of each element, like in TeXstudio. Applied and saved instantly.')}</p>
                <div class="cfg-section">LaTeX</div>
                <For each={TOKENS.filter((t) => t.group === 'LaTeX')}>{(t) => <Row t={t} />}</For>
                <div class="cfg-section">Python</div>
                <For each={TOKENS.filter((t) => t.group === 'Python')}>{(t) => <Row t={t} />}</For>
              </Show>
            </div>
          </div>

          <div class="cfg-footer">
            <Show when={!searching() && (CUSTOM_CATS.includes(cat()) || GENERAL_SECTIONS[cat()])}>
              <button onClick={resetSection}>{tr('Restablecer esta sección', 'Reset this section')}</button>
            </Show>
            <button class={confirmReset() ? 'danger' : ''}
              onClick={() => {
                if (!confirmReset()) {
                  setConfirmReset(true);
                  setTimeout(() => setConfirmReset(false), 4000);
                  return;
                }
                setConfirmReset(false);
                resetEverything();
              }}>
              {confirmReset()
                ? tr('¿Seguro? Pulsa otra vez', 'Sure? Click again')
                : tr('Restablecer todo', 'Reset everything')}
            </button>
            <button class="primary" onClick={() => setShowConfig(false)}>{tr('Cerrar', 'Close')}</button>
          </div>
        </div>
      </div>
    </Show>
  );
}
