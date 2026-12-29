/* Text-mode symbols, accents and ligatures of LaTeX. */

export const SYMBOLS = {
  LaTeX: 'LaTeX', TeX: 'TeX', LaTeXe: 'LaTeX2ε', XeTeX: 'XeTeX', LuaTeX: 'LuaTeX', BibTeX: 'BibTeX', pdfLaTeX: 'pdfLaTeX',
  ldots: '…', dots: '…', textellipsis: '…', textbackslash: '\\', textasciitilde: '~', textasciicircum: '^', textbar: '|',
  textless: '<', textgreater: '>', textbullet: '•', textperiodcentered: '·', textendash: '–', textemdash: '—',
  textquoteleft: '‘', textquoteright: '’', textquotedblleft: '“', textquotedblright: '”', guillemotleft: '«', guillemotright: '»',
  guillemetleft: '«', guillemetright: '»', quotedblbase: '„', quotesinglbase: '‚', textexclamdown: '¡', textquestiondown: '¿',
  star: '⋆', ast: '∗', bullet: '•', S: '§', P: '¶', dag: '†', ddag: '‡', textdagger: '†', textdaggerdbl: '‡', copyright: '©', textcopyright: '©',
  textregistered: '®', texttrademark: '™', pounds: '£', textsterling: '£', euro: '€', texteuro: '€', EUR: '€', textyen: '¥',
  textdollar: '$', textcent: '¢', textdegree: '°', degree: '°', textcelsius: '°C', celsius: '°C', textmu: 'µ', textohm: 'Ω',
  textpm: '±', texttimes: '×', textdiv: '÷', textminus: '−', checkmark: '✓', textonehalf: '½', textonequarter: '¼',
  textthreequarters: '¾', textsuperscriptone: '¹', textordfeminine: 'ª', textordmasculine: 'º', textnumero: '№',
  textleftarrow: '←', textrightarrow: '→', textuparrow: '↑', textdownarrow: '↓', textvisiblespace: '␣', textunderscore: '_',
  ss: 'ß', SS: 'SS', o: 'ø', O: 'Ø', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', aa: 'å', AA: 'Å', l: 'ł', L: 'Ł', i: 'ı', j: 'ȷ',
  dh: 'ð', DH: 'Ð', th: 'þ', TH: 'Þ', ng: 'ŋ', NG: 'Ŋ', today: null,
  '$': '$', '%': '%', '&': '&', '#': '#', _: '_', '{': '{', '}': '}', ' ': ' ', '@': '', '/': '', '-': '­',
  ',': ' ', ';': ' ', ':': ' ', '!': '', quad: ' ', qquad: '  ', enspace: ' ', enskip: ' ',
  thinspace: ' ', negthinspace: '', nobreakspace: ' ', space: ' ', slash: '/', textslash: '/', lbrack: '[', rbrack: ']',
  textbraceleft: '{', textbraceright: '}', textasteriskcentered: '∗', textbardbl: '‖', textcircledP: '℗', textreferencemark: '※',
  textdiscount: '%', textperthousand: '‰', textpertenthousand: '‱', textlnot: '¬', textbrokenbar: '¦', textsection: '§',
  textparagraph: '¶', textblank: '␢', textinterrobang: '‽', textmho: '℧', textestimated: '℮', textcolonmonetary: '₡',
  textflorin: 'ƒ', textlira: '₤', textnaira: '₦', textpeso: '₱', textwon: '₩', textbaht: '฿', textrecipe: '℞',
  textleaf: '🍃', textmusicalnote: '♪', textopenbullet: '◦', textbigcircle: '◯', ding: null,
};

const ACCENT = { "'": '́', '`': '̀', '^': '̂', '"': '̈', '~': '̃', '=': '̄', '.': '̇', u: '̆', v: '̌', H: '̋', c: '̧', k: '̨', r: '̊', b: '̱', d: '̣', t: '͡' };
export const isAccent = (name) => Object.prototype.hasOwnProperty.call(ACCENT, name);

/** \'{e} → é (composed when Unicode has it). */
export function accent(name, base) {
  let b = base.replace(/^\\i$/, 'ı').replace(/^\\j$/, 'ȷ').trim();
  if (!b) b = ' ';
  return (b[0] + ACCENT[name]).normalize('NFC') + b.slice(1);
}

/** Ligatures of the text font: -- — `` '' « » ?` !` */
export function ligatures(s, { spanishQuotes = false } = {}) {
  let t = s
    .replace(/---/g, '—').replace(/--/g, '–')
    .replace(/``/g, '“').replace(/''/g, '”').replace(/`/g, '‘').replace(/'/g, '’')
    .replace(/!‘/g, '¡').replace(/\?‘/g, '¿')
    .replace(/~/g, ' ');
  if (spanishQuotes) t = t.replace(/<</g, '«').replace(/>>/g, '»');
  return t;
}

/** \today in the document's language. */
export function today(lang, d = new Date()) {
  const es = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  const en = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const fr = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
  const de = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
  const pt = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  const it = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
  const D = d.getDate(), M = d.getMonth(), Y = d.getFullYear();
  if (/^(spanish|catalan|galician|basque|es)/.test(lang)) return `${D} de ${es[M]} de ${Y}`;
  if (/^(portug|brazil|pt)/.test(lang)) return `${D} de ${pt[M]} de ${Y}`;
  if (/^(french|fr)/.test(lang)) return `${D} ${fr[M]} ${Y}`;
  if (/^(german|ngerman|de)/.test(lang)) return `${D}. ${de[M]} ${Y}`;
  if (/^(italian|it)/.test(lang)) return `${D} ${it[M]} ${Y}`;
  if (/^british|^UKenglish/.test(lang)) return `${D} ${en[M]} ${Y}`;
  return `${en[M]} ${D}, ${Y}`;
}

/** Word's language tag for a babel/polyglossia language. */
export function wordLang(lang) {
  const map = {
    spanish: 'es-ES', mexican: 'es-MX', english: 'en-US', american: 'en-US', USenglish: 'en-US', british: 'en-GB', UKenglish: 'en-GB',
    french: 'fr-FR', german: 'de-DE', ngerman: 'de-DE', italian: 'it-IT', portuguese: 'pt-PT', brazilian: 'pt-BR', catalan: 'ca-ES',
    galician: 'gl-ES', basque: 'eu-ES', dutch: 'nl-NL', polish: 'pl-PL', russian: 'ru-RU', swedish: 'sv-SE',
  };
  return map[lang] || (lang && /^[a-z]{2}-[A-Z]{2}$/.test(lang) ? lang : 'es-ES');
}

/** Default names when the PDF does not show them (babel's own). */
export function defaultNames(lang) {
  if (/^(spanish|es|mexican)/.test(lang)) return { figure: 'Figura', table: 'Cuadro', contents: 'Índice', ref: 'Referencias', bib: 'Bibliografía', lof: 'Índice de figuras', lot: 'Índice de cuadros', abstract: 'Resumen', chapter: 'Capítulo', appendix: 'Apéndice', part: 'Parte', proof: 'Demostración', equation: 'ecuación', section: 'sección' };
  if (/^(french|fr)/.test(lang)) return { figure: 'Figure', table: 'Table', contents: 'Table des matières', ref: 'Références', bib: 'Bibliographie', lof: 'Table des figures', lot: 'Liste des tableaux', abstract: 'Résumé', chapter: 'Chapitre', appendix: 'Annexe', part: 'Partie', proof: 'Démonstration', equation: 'équation', section: 'section' };
  if (/^(german|ngerman|de)/.test(lang)) return { figure: 'Abbildung', table: 'Tabelle', contents: 'Inhaltsverzeichnis', ref: 'Literatur', bib: 'Literaturverzeichnis', lof: 'Abbildungsverzeichnis', lot: 'Tabellenverzeichnis', abstract: 'Zusammenfassung', chapter: 'Kapitel', appendix: 'Anhang', part: 'Teil', proof: 'Beweis', equation: 'Gleichung', section: 'Abschnitt' };
  if (/^(portug|brazil|pt)/.test(lang)) return { figure: 'Figura', table: 'Tabela', contents: 'Sumário', ref: 'Referências', bib: 'Bibliografia', lof: 'Lista de Figuras', lot: 'Lista de Tabelas', abstract: 'Resumo', chapter: 'Capítulo', appendix: 'Apêndice', part: 'Parte', proof: 'Demonstração', equation: 'equação', section: 'seção' };
  if (/^(italian|it)/.test(lang)) return { figure: 'Figura', table: 'Tabella', contents: 'Indice', ref: 'Riferimenti bibliografici', bib: 'Bibliografia', lof: 'Elenco delle figure', lot: 'Elenco delle tabelle', abstract: 'Sommario', chapter: 'Capitolo', appendix: 'Appendice', part: 'Parte', proof: 'Dimostrazione', equation: 'equazione', section: 'sezione' };
  return { figure: 'Figure', table: 'Table', contents: 'Contents', ref: 'References', bib: 'Bibliography', lof: 'List of Figures', lot: 'List of Tables', abstract: 'Abstract', chapter: 'Chapter', appendix: 'Appendix', part: 'Part', proof: 'Proof', equation: 'Equation', section: 'Section' };
}
