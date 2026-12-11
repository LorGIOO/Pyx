import RibbonGroup from '../RibbonGroup.jsx';
import RibbonButton from '../RibbonButton.jsx';
import { icons } from '../icons.js';
import { state } from '../../../../core/state.js';
import { t } from '../../../../core/i18n.js';
import { openDocument, saveActive, saveActiveAs, saveActiveAsWord, closeActive } from '../../../stores/docStore.js';
import { openNewDoc } from '../../NewDocDialog.jsx';
import { openProjectFolder, closeProjectFolder, projectFolder } from '../../../stores/projectStore.js';
import { openCompare } from '../../CompareDialog.jsx';

export default function FileTab() {
  const hasDoc = () => state.documents.length > 0;
  return (
    <>
      <RibbonGroup id="file" icon={icons.open} label={t('Archivo', 'File')}>
        <RibbonButton icon={icons.newDoc} label={t('Nuevo', 'New')} onClick={openNewDoc} />
        <RibbonButton icon={icons.open} label={t('Abrir', 'Open')} onClick={() => openDocument()} />
        <RibbonButton icon={icons.folder} label={t('Abrir carpeta', 'Open folder')} onClick={() => openProjectFolder()} />
        <RibbonButton icon={icons.clear} label={t('Cerrar carpeta', 'Close folder')} disabled={!projectFolder()} onClick={() => closeProjectFolder()} />
      </RibbonGroup>
      <RibbonGroup id="save" icon={icons.save} label={t('Guardar', 'Save')}>
        <RibbonButton icon={icons.save} label={t('Guardar', 'Save')} disabled={!hasDoc()} onClick={() => saveActive()} />
        <RibbonButton icon={icons.saveAs} label={t('Guardar como', 'Save as')} disabled={!hasDoc()} onClick={() => saveActiveAs()} />
        <RibbonButton icon={icons.word} label="Word" disabled={!hasDoc()}
          title={t('Guardar el documento compilado como Word (.docx), con su formato, índices, fórmulas y referencias', 'Save the compiled document as Word (.docx), with its formatting, contents, equations and references')}
          onClick={() => saveActiveAsWord()} />
      </RibbonGroup>
      <RibbonGroup id="review" icon={icons.compare} label={t('Revisar', 'Review')}>
        <RibbonButton icon={icons.compare} label={t('Comparar versiones', 'Compare versions')} disabled={!hasDoc()}
          title={t('Un documento con los cambios entre una versión anterior y la actual (como latexdiff)', 'A document with the changes between an older version and the current one (like latexdiff)')}
          onClick={() => openCompare()} />
      </RibbonGroup>
      <RibbonGroup id="session" icon={icons.clear} label={t('Sesión', 'Session')}>
        <RibbonButton icon={icons.clear} label={t('Cerrar', 'Close')} disabled={!hasDoc()} onClick={() => closeActive()} />
      </RibbonGroup>
    </>
  );
}
