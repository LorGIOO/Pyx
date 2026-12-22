import RibbonGroup from '../RibbonGroup.jsx';
import RibbonButton from '../RibbonButton.jsx';
import { icons } from '../icons.js';
import { state } from '../../../../core/state.js';
import { t } from '../../../../core/i18n.js';
import { mainPanes } from '../../../stores/docStore.js';

export default function ViewTab() {
  return (
    <>
      <RibbonGroup id="editor" icon={icons.splitV} label={t('Editor', 'Editor')}>
        <RibbonButton icon={icons.splitV} label={t('Dividir editor', 'Split editor')} disabled={!state.documents.length}
          cmd="view.split"
          title={t('Divide el editor verticalmente (también: arrastra una pestaña al borde derecho de un panel)', 'Split the editor vertically (also: drag a tab to the right edge of a pane)')} />
        <RibbonButton icon={icons.preview} label={t('Cerrar panel', 'Close pane')} disabled={mainPanes().length <= 1}
          cmd="view.closePane" />
        <RibbonButton icon={icons.newWindow} label={t('Ventana aparte', 'Own window')} disabled={!state.documents.length}
          active={!!state.panes.find((p) => p.id === state.activePaneId)?.detached}
          cmd="view.detach"
          title={t('Saca la pestaña a una ventana independiente, o la devuelve (también: arrastra la pestaña fuera de Pyx)', 'Move the tab to a window of its own, or back (also: drag the tab out of Pyx)')} />
        <RibbonButton icon={icons.zen} label={t('Modo zen', 'Zen mode')} active={state.zenMode}
          cmd="view.zen"
          title={t('Solo pestañas + editor + visor; todo con teclado. Esc para salir', 'Only tabs + editor + viewer; all keyboard-driven. Esc to exit')} />
      </RibbonGroup>

      <RibbonGroup id="panels" icon={icons.sidebar} label={t('Paneles', 'Panels')}>
        <RibbonButton icon={icons.preview} label={t('Vista previa', 'Preview')} active={state.previewVisible}
          cmd="view.preview" />
        <div class="ribbon-btn-stack">
          <RibbonButton size="small" icon={icons.sidebar} label={t('Panel lateral', 'Side panel')} active={!state.sidePanelHidden}
            cmd="view.sidebar"
            title={t('Mostrar u ocultar el panel lateral (estructura, símbolos, archivos…)', 'Show or hide the side panel (structure, symbols, files…)')} />
          <RibbonButton size="small" icon={icons.log} label={t('Registro', 'Log')} active={state.logVisible}
            title={t('Registro de la compilación: errores, avisos y tiempos', 'Compile log: errors, warnings and timings')}
            cmd="view.log" />
          <RibbonButton size="small" icon={icons.terminal} label={t('Terminal', 'Terminal')} active={state.terminalVisible}
            cmd="view.terminal"
            title={t('Terminal para instalar paquetes (pip install ...) y ejecutar comandos', 'Terminal to install packages (pip install ...) and run commands')} />
        </div>
      </RibbonGroup>
    </>
  );
}
