import RibbonGroup from '../RibbonGroup.jsx';
import RibbonButton from '../RibbonButton.jsx';
import RibbonDropdown from '../RibbonDropdown.jsx';
import { icons } from '../icons.js';
import { t } from '../../../../core/i18n.js';
import {
  runSnippet, LEFT_DELIMS, RIGHT_DELIMS,
  MATH_ENVIRONMENTS, MATH_FUNCTIONS, MATH_THEOREMS, MATH_FONTS, MATH_STACK, MATH_ACCENTS,
  MATH_OVERUNDER, HSPACES, VSPACES,
} from '../../../../data/latex-snippets.js';

// Reduction order on a narrow window (ribbonLayout.js). Modo and Básico go
// straight from full size to collapsed, never to icons only: "$…$" and
// "\(…\)" share one icon, and so do \frac and \dfrac — without their text
// they would be pairs of identical buttons.
export const MATH_LAYOUT = {
  steps: [
    ['symbols', 'medium'],
    ['envs', 'medium'],
    ['symbols', 'collapsed'],
    ['envs', 'collapsed'],
    ['delims', 'collapsed'],
    ['basic', 'collapsed'],
    ['mode', 'collapsed'],
  ],
};

export default function MathTab() {
  return (
    <>
      <RibbonGroup id="mode" icon={icons.mInline} label={t('Modo', 'Mode')}>
        <div class="ribbon-btn-stack">
          <RibbonButton size="small" icon={icons.mInline} label={t('En línea', 'Inline') + '  $…$'} cmd="math.inline" />
          <RibbonButton size="small" icon={icons.mInline} label={t('En línea', 'Inline') + '  \\(…\\)'} cmd="math.paren" />
          <RibbonButton size="small" icon={icons.mDisplay} label={t('Independiente', 'Display') + '  \\[…\\]'} cmd="math.display" />
        </div>
      </RibbonGroup>

      <RibbonGroup id="basic" icon={icons.mFrac} label={t('Básico', 'Basic')}>
        <div class="ribbon-btn-stack">
          <RibbonButton size="small" icon={icons.mSub} label={t('Subíndice', 'Subscript') + '  _{}'} cmd="math.sub" />
          <RibbonButton size="small" icon={icons.mSup} label={t('Superíndice', 'Superscript') + '  ^{}'} cmd="math.sup" />
          <RibbonButton size="small" icon={icons.mSqrt} label={t('Raíz', 'Root') + '  √'} cmd="math.sqrt" />
        </div>
        <div class="ribbon-btn-stack">
          <RibbonButton size="small" icon={icons.mFrac} label={t('Fracción', 'Fraction')} cmd="math.frac" />
          <RibbonButton size="small" icon={icons.mFrac} label="dfrac" cmd="math.dfrac" />
          <RibbonButton size="small" icon={icons.mArray} label="array" cmd="math.array" />
        </div>
      </RibbonGroup>

      <RibbonGroup id="delims" icon={icons.brackets} label={t('Delimitadores', 'Delimiters')}>
        <div class="ribbon-dd-row">
          <RibbonDropdown compact label="(" title={t('Delimitador izquierdo (inserta \\left…)', 'Left delimiter (inserts \\left…)')} items={LEFT_DELIMS()} onPick={runSnippet} />
          <RibbonDropdown compact label=")" title={t('Delimitador derecho (inserta \\right…)', 'Right delimiter (inserts \\right…)')} items={RIGHT_DELIMS()} onPick={runSnippet} />
        </div>
      </RibbonGroup>

      <RibbonGroup id="envs" icon={icons.mDisplay} label={t('Entornos', 'Environments')}>
        <div class="ribbon-dd-stack">
          <RibbonDropdown caption={t('Ecuaciones', 'Equations')} title={t('Entornos de ecuación', 'Equation environments')} items={MATH_ENVIRONMENTS()} onPick={runSnippet} />
          <RibbonDropdown caption={t('Definiciones', 'Definitions')} title={t('Teoremas y definiciones', 'Theorems and definitions')} items={MATH_THEOREMS()} onPick={runSnippet} />
        </div>
      </RibbonGroup>

      <RibbonGroup id="symbols" icon={icons.math} label={t('Símbolos y estilos', 'Symbols and styles')}>
        <div class="ribbon-dd-stack">
          <RibbonDropdown caption={t('Funciones', 'Functions')} title={t('Funciones matemáticas (\\sin, \\log…)', 'Math functions (\\sin, \\log…)')} items={MATH_FUNCTIONS()} onPick={runSnippet} />
          <RibbonDropdown caption={t('Estilos', 'Styles')} title={t('Estilos de letra matemáticos', 'Math font styles')} items={MATH_FONTS()} onPick={runSnippet} />
          <RibbonDropdown caption={t('Operadores', 'Operators')} title={t('Operadores grandes con límites (∑ ∏ ∫)', 'Large operators with limits (∑ ∏ ∫)')} items={MATH_STACK()} onPick={runSnippet} />
        </div>
        <div class="ribbon-dd-stack">
          {/* "Stacked" = over/under constructs — NOT the side-panel symbols. */}
          <RibbonDropdown caption={t('Apilados', 'Stacked')} title={t('Símbolos apilables: sobre/bajo, llaves, flechas…', 'Stackable symbols: over/under, braces, arrows…')} items={MATH_OVERUNDER()} onPick={runSnippet} />
          <RibbonDropdown caption={t('Acentos', 'Accents')} title={t('Acentos matemáticos', 'Math accents')} items={MATH_ACCENTS()} onPick={runSnippet} />
        </div>
        <div class="ribbon-dd-stack">
          <RibbonDropdown caption={t('Espacio ↔', 'Space ↔')} title={t('Espaciado horizontal', 'Horizontal spacing')} items={HSPACES()} onPick={runSnippet} />
          <RibbonDropdown caption={t('Espacio ↕', 'Space ↕')} title={t('Espaciado vertical y saltos', 'Vertical spacing and breaks')} items={VSPACES()} onPick={runSnippet} />
        </div>
      </RibbonGroup>
    </>
  );
}
