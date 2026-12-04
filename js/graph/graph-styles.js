// The house styles of the graphs (Configuración → Gráficos, and the style
// panel of a graph): defined once, used by every graph by NAME. They live in
// `graficos/estilos.json` in Pyx's folder; Pyx puts them in the preamble of
// the documents it compiles (latex-bridge.js), so changing one changes every
// graph at the next compile — and each .tikz carries a copy only for when it
// is compiled outside Pyx.
//
// A style may inherit from another and change only what differs:
//   { name: 'abaco', parent: 'base', height: '9cm', grid: 'both' }

import { readUserFile, writeUserFile } from '../core/userfiles.js';
import { DEFAULT_STYLE, stylePreamble } from './graph-model.js';

const FILE = 'graficos/estilos.json';
let cache = null;

export async function loadStyles() {
  if (cache) return cache;
  let list = [];
  try { list = JSON.parse((await readUserFile(FILE)) || '[]'); } catch (_) { list = []; }
  if (!Array.isArray(list)) list = [];
  if (!list.some((s) => s.name === 'base')) list.unshift({ ...DEFAULT_STYLE });
  cache = list;
  return cache;
}

export async function saveStyles(list) {
  cache = list;
  await writeUserFile(FILE, JSON.stringify(list, null, 2));
}

/** A style with what it inherits filled in. */
export function resolveStyle(list, name = 'base', depth = 0) {
  const s = list.find((x) => x.name === name) || list.find((x) => x.name === 'base') || DEFAULT_STYLE;
  if (!s.parent || depth > 5) return { ...DEFAULT_STYLE, ...s };
  return { ...resolveStyle(list, s.parent, depth + 1), ...s, name: s.name };
}

export async function graphStyle(name = 'base') {
  return resolveStyle(await loadStyles(), name);
}

/** Every style for a document's preamble (what latex-bridge injects). */
export async function stylesPreamble() {
  const list = await loadStyles();
  return list.map((s) => stylePreamble(resolveStyle(list, s.name))).join('\n');
}
