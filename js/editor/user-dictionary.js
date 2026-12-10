/* Pyx's dictionary: ONE plain-text file the user owns (diccionario.txt, in
 * Pyx's settings folder next to config.json — inside the program's folder on
 * a normal Windows install).
 *
 * It holds everything the offline proofreader knows that can be changed:
 *   [palabras]       words added with «Añadir al diccionario» (or by hand);
 *   [gramática es]   wording rules for Spanish   expression => fix | why
 *   [gramática en]   wording rules for English
 *   [desactivadas]   kinds of warning not to show («No volver a marcar»).
 * Pyx ships its rules INTO the file the first time, so the user sees all of
 * them and can edit, delete or add any; later versions only append the rules
 * they add (never one the user deleted or switched off).
 *
 * Pure: parsing and writing only. No editor, no disk (spellcheck.js reads and
 * writes the file). */

export const DICT_FILE = 'diccionario.txt';
/** Bumped when the built-in rules below grow. */
export const BASE_VERSION = 2;

// The built-in rules, in the file's own syntax. Each expression is matched as
// whole words, without minding capitals; `a|b` gives alternatives.
export const BASE_RULES = {
  es: [
    'en base a => con base en | Mejor «con base en», «a partir de» o «según»',
    'de acuerdo a => de acuerdo con | En español de España se prefiere «de acuerdo con»',
    'a nivel de | Si no hay niveles, mejor «en», «en cuanto a» o «respecto a»',
    'en relación a => en relación con | Se dice «en relación con» o «con relación a»',
    'con respecto de => con respecto a | Se dice «con respecto a» o «respecto de»',
    'bajo mi punto de vista => desde mi punto de vista | Se dice «desde mi punto de vista»',
    'bajo el punto de vista => desde el punto de vista | Se dice «desde el punto de vista»',
    'es por eso que => por eso | Más directo: «por eso»',
    'es por ello que => por ello | Más directo: «por ello»',
    'subir arriba => subir | Redundancia: «subir»',
    'bajar abajo => bajar | Redundancia: «bajar»',
    'volver a repetir => repetir | Redundancia: «repetir» (o «volver a hacer»)',
    'prever con antelación => prever | Redundancia: «prever»',
    'a día de hoy => hoy | Más sencillo: «hoy» o «actualmente»',
    'habían (muchos|muchas|varios|varias|algunos|algunas|dos|tres) | «Haber» impersonal va en singular: «había»',
    'hubieron (muchos|muchas|varios|varias|algunos|algunas|dos|tres) | «Haber» impersonal va en singular: «hubo»',
    'han habido => ha habido | «Haber» impersonal va en singular: «ha habido»',
    'detrás (mío|mía|tuyo|tuya|suyo|suya|nuestro|nuestra) | Se dice «detrás de mí», «detrás de él»…',
    'delante (mío|mía|tuyo|tuya|suyo|suya|nuestro|nuestra) | Se dice «delante de mí», «delante de él»…',
    'más mejor|más peor|más mayor que | Comparativo doble',
    'preveer => prever | Se escribe «prever»',
    'a parte de | Si significa «además de», se escribe «aparte de»',
    'sobretodo => sobre todo | Si significa «especialmente», se escribe «sobre todo»',
    'osea => o sea | Se escribe «o sea»',
    'aveces => a veces | Se escribe «a veces»',
    'apesar => a pesar | Se escribe «a pesar»',
    'atravez|a travez|através => a través | Se escribe «a través»',
    'enserio => en serio | Se escribe «en serio»',
    'porsupuesto => por supuesto | Se escribe «por supuesto»',
    // added in base 2
    '(pienso|creo|opino|considero|supongo|imagino) de que | Dequeísmo: sobra «de» («pienso que»)',
    'es (posible|probable|seguro|necesario) de que | Dequeísmo: sobra «de»',
    'haber si => a ver si | Se escribe «a ver si»',
    '(he|has|ha|hemos|habéis|han|había|habían) echo | «Hecho» (de hacer) lleva h',
    'haiga => haya | Se escribe «haya»',
    '(dijistes|hicistes|fuistes|vinistes|tuvistes|estuvistes|pusistes|vistes|distes) | La segunda persona del pretérito no lleva -s final («dijiste»)',
    'contra más => cuanto más | En la lengua cuidada: «cuanto más»',
    'sin en cambio => en cambio | Se dice «en cambio» o «sin embargo»',
    'a grosso modo => grosso modo | La locución latina va sin «a»: «grosso modo»',
    'de motu propio => motu proprio | Se escribe «motu proprio», sin «de»',
    'cónyugue => cónyuge | Se escribe «cónyuge»',
    'nadies => nadie | Se escribe «nadie»',
    'cocretar|concretizar => concretar | Se escribe «concretar»',
    'inflingir => infligir | Se escribe «infligir»',
    'en olor de multitudes => en loor de multitudes | La expresión es «en loor de multitudes»',
    'bajo esta perspectiva => desde esta perspectiva | Se dice «desde esta perspectiva»',
    'como muy => muy | «Como» sobra delante de «muy»',
  ],
  en: [
    '(could|should|would|must|might) of | After a modal verb: «have», not «of»',
    'alot => a lot | «a lot» is two words',
    'atleast => at least | «at least» is two words',
    'aswell => as well | «as well» is two words',
    'infact => in fact | «in fact» is two words',
    'eachother => each other | «each other» is two words',
    '(more|less|better|worse|rather|other|greater|larger|smaller|higher|lower|faster|slower) then | Comparisons take «than»',
    'irregardless => regardless | «regardless»',
    'each others => each other\'s | «each other\'s»',
    'in regards to => with regard to | «with regard to» or «regarding»',
    'for all intensive purposes => for all intents and purposes | «for all intents and purposes»',
    'could care less => couldn\'t care less | The idiom is «couldn\'t care less»',
    'it\'s self => itself | «itself» is one word',
    'the reason is because => the reason is that | «the reason is that»',
    'different than => different from | In formal writing: «different from»',
    'try and => try to | In formal writing: «try to»',
    'centre around|center around => centre on | «centre on» or «revolve around»',
    'very unique => unique | «unique» does not take «very»',
    'past history => history | Redundancy: «history»',
    'end result => result | Redundancy: «result»',
    'free gift => gift | Redundancy: «gift»',
    'in order to => to | Shorter: «to»',
    'due to the fact that => because | Shorter: «because»',
  ],
};

/** What the warnings of the built-in mechanical checks are called (for [desactivadas]). */
export const MECHANICAL_RULES = [
  'Palabra repetida', 'Sobra el espacio antes de', 'Falta un espacio después de', 'Después de un punto, mayúscula',
  'Sobra el espacio después de', 'Signo de puntuación repetido', 'Entre el número y la unidad va un espacio',
  'Tras «etc.» no van puntos suspensivos', 'Se escribe «al» / «del»', 'Falta el signo de apertura', 'Artículo «a/an»',
];

const SECTION = { palabras: 'words', words: 'words', 'gramática es': 'es', 'gramatica es': 'es', 'grammar es': 'es',
  'gramática en': 'en', 'gramatica en': 'en', 'grammar en': 'en', desactivadas: 'off', disabled: 'off' };

/** Parse the file. Lines before any [section] are words (the old format). */
export function parseDictionary(text) {
  const d = { words: [], es: [], en: [], off: [], base: 0, hadRules: false };
  let into = 'words';
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    const base = /^#\s*reglas-base:\s*(\d+)/i.exec(line);
    if (base) { d.base = +base[1]; continue; }
    if (!line || line.startsWith('#')) continue;
    const sec = /^\[(.+)\]$/.exec(line);
    if (sec) {
      into = SECTION[sec[1].trim().toLowerCase()] || 'skip';
      if (into === 'es' || into === 'en') d.hadRules = true;
      continue;
    }
    if (into !== 'skip' && !d[into].includes(line)) d[into].push(line);
  }
  return d;
}

/** The expression of a rule line (what decides whether two lines are the same rule). */
export const ruleExpr = (line) => line.split('|')[0].split('=>')[0].trim().toLowerCase();

/** Add the built-in rules the file does not have yet. The first time, all of
 *  them; after that, only those of newer bases — a rule the user deleted
 *  stays deleted. Returns true when something was added. */
export function mergeBaseRules(d) {
  if (d.base >= BASE_VERSION && d.hadRules) return false;
  let added = false;
  const firstTime = !d.hadRules;
  for (const lang of ['es', 'en']) {
    const have = new Set(d[lang].map(ruleExpr));
    BASE_RULES[lang].forEach((line, i) => {
      // base 1 had the first 29 Spanish rules and none in English
      const since = lang === 'es' && i < 29 ? 1 : 2;
      if (!firstTime && since <= d.base) return;
      if (have.has(ruleExpr(line))) return;
      d[lang].push(line);
      added = true;
    });
  }
  d.base = BASE_VERSION;
  d.hadRules = true;
  return added || firstTime;
}

export function serializeDictionary(d) {
  const sortWords = [...d.words].sort((a, b) => a.localeCompare(b));
  return [
    '# Diccionario de Pyx: un solo archivo para la ortografía y la gramática.',
    '# Lo puedes editar con cualquier editor de texto; Pyx lo vuelve a leer al volver a la ventana.',
    '# Las líneas que empiezan por # se ignoran.',
    `# reglas-base: ${d.base || BASE_VERSION}`,
    '',
    '[palabras]',
    '# Palabras que el corrector debe dar por buenas, una por línea.',
    ...sortWords,
    '',
    '[gramática es]',
    '# Una regla por línea:   expresión => corrección | explicación',
    '# Sin «=>» solo avisa. La expresión se busca como palabras completas, sin',
    '# distinguir mayúsculas; a|b da alternativas y (a|b) agrupa.',
    ...d.es,
    '',
    '[gramática en]',
    ...d.en,
    '',
    '[desactivadas]',
    '# Avisos que no quieres ver, tal como empieza el aviso (p. ej. «Palabra repetida»).',
    `# Avisos automáticos: ${MECHANICAL_RULES.join(' · ')}`,
    ...d.off,
    '',
  ].join('\n');
}

const B = '(?<![\\p{L}\\p{N}])';
const E = '(?![\\p{L}\\p{N}])';

/** Rule lines → [{ re, message, fix, key }]. A line that is not a valid
 *  expression is skipped (and reported by `badRules`). */
export function compileRules(lines) {
  const out = [];
  for (const line of lines || []) {
    const r = compileRule(line);
    if (r) out.push(r);
  }
  return out;
}

export function compileRule(line) {
  // «expression => fix | why»: the explanation follows the last « | » (with
  // spaces), so «a|b» inside the expression is still an alternative.
  let head = line, why = '';
  const sp = line.lastIndexOf(' | ');
  if (sp >= 0) { head = line.slice(0, sp); why = line.slice(sp + 3).trim(); }
  const [expr, fix] = head.split('=>').map((s) => s && s.trim());
  if (!expr) return null;
  try {
    // A user expression is a regular expression; groups become non-capturing.
    const src = expr.replace(/\((?!\?)/g, '(?:');
    const re = new RegExp(`${B}(?:${src})${E}`, 'giu');
    if (re.test('')) return null; // would match nothing real
    re.lastIndex = 0;
    const message = why || (fix ? `Mejor «${fix}»` : `Revisa «${expr}»`);
    // switched off by its expression, the way it is written in the file
    return { re, message, fix: fix || undefined, rule: expr };
  } catch (_) {
    return null;
  }
}

/** Lines whose expression could not be read (to tell the user). */
export const badRules = (lines) => (lines || []).filter((l) => !compileRule(l));
