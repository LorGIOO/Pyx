import { BASE_RULES, compileRules } from './user-dictionary.js';
// Grammar and style checks for the prose of a LaTeX document.
//
// Two layers, like the spell checker:
//   * LOCAL rules, always on and offline: repeated words, spaces around
//     punctuation, a missing capital after a full stop, and, in Spanish,
//     "a el"/"de el" and an opening ¿ ¡ that is missing. They run on the
//     masked line (spell-mask.js: commands, math and comments blanked out at
//     the same offsets), so `\ref{a} a` or `$a$ a` never trip them.
//   * LanguageTool (the engine LibreOffice uses; LGPL), optional: a server is
//     set in Configuración → Idioma — your own (`java -jar languagetool-
//     server.jar`, http://localhost:8081) or the public one, which receives
//     the text. Its findings arrive as lint diagnostics, with their fixes.

// Common abbreviations after which a lower-case word is fine.
const ABBR = /(?:\b(?:p|ej|etc|pág|págs|cf|vs|aprox|núm|art|fig|ec|cap|sr|sra|dr|dra|e\.g|i\.e|et al|approx|no|eq|figs|resp))\.\s+$/i;

// The wording rules (Spanish and English) live in the user's dictionary file
// (user-dictionary.js): Pyx ships its own there and the user edits them.
// Without that file — tests, the browser build — the built-in ones apply.
const builtIn = {};
const builtInRules = (lang) => (builtIn[lang] ??= compileRules(BASE_RULES[lang] || []));

// «a apple» / «an car»: the sound decides, not the letter. Words that start
// with a vowel letter but a consonant sound, and the other way round.
const A_BEFORE = /^(?:uni|use|usu|uti|ure|uro|eu|one|once|ubiq|u\b)/i;
const AN_BEFORE = /^(?:hour|honest|honou?r|heir|herb\b)/i;

/**
 * Local findings on one masked line. Each carries a `kind`: 'style' for
 * wording (shown in green), nothing for punctuation and spacing (blue).
 * @returns {{from:number, to:number, message:string, fix?:string}[]}
 */
export function grammarHits(masked, lang = 'es', rules = null) {
  const out = [];
  let m;
  // Repeated word ("el el"), case-insensitive, whole words.
  const rep = /(?<![\p{L}\p{N}])(\p{L}{2,})(\s+)(\1)(?![\p{L}\p{N}])/giu;
  while ((m = rep.exec(masked))) {
    const from = m.index + m[1].length + m[2].length;
    out.push({ from, to: from + m[3].length, message: `Palabra repetida: «${m[3]}»`, fix: '', kind: 'style' });
  }
  // A space before , ; : ! ? ("hola ,", "pilares ,y") — and before a full
  // stop that ends a sentence ("fin ." but not "a .5").
  const before = /(?<=\p{L}|\p{N}|[)\]])( +)([,;:!?]|\.(?=\s|$))/gu;
  while ((m = before.exec(masked))) {
    out.push({ from: m.index, to: m.index + m[1].length, message: `Sobra el espacio antes de «${m[2]}»`, fix: '' });
  }
  // No space after , ; before a letter ("a,b", "pilares ,y" — but 1,5 is a number).
  const after = /(?<!\p{N})([,;])(?=\p{L})/gu;
  while ((m = after.exec(masked))) {
    // key=value lists and other code: «small,sf», «a=1,b» — not a sentence
    const tok = /\S*$/.exec(masked.slice(0, m.index))[0] + /^\S*/.exec(masked.slice(m.index))[0];
    if (/[=_/\\{}]/.test(tok)) continue;
    out.push({ from: m.index, to: m.index + 1, message: `Falta un espacio después de «${m[1]}»`, fix: `${m[1]} ` });
  }
  // Lower case after a full stop that ends a sentence.
  const cap = /([.!?])(\s+)(\p{Ll})/gu;
  while ((m = cap.exec(masked))) {
    const head = masked.slice(0, m.index + 1 + m[2].length);
    if (ABBR.test(head) || /\.\.\.\s+$/.test(head) || /\d\.\s+$/.test(head)) continue;
    const from = m.index + 1 + m[2].length;
    out.push({ from, to: from + 1, message: 'Después de un punto, mayúscula', fix: m[3].toUpperCase() });
  }
  // (Two spaces in a row are not flagged: LaTeX makes one of them, and a
  // table lined up in the code has them on purpose.)
  // A space just inside brackets: "( texto )".
  const inOpen = /([(\[¿¡])( +)(?=\S)/g;
  while ((m = inOpen.exec(masked))) {
    out.push({ from: m.index + 1, to: m.index + 1 + m[2].length, message: `Sobra el espacio después de «${m[1]}»`, fix: '' });
  }
  const inClose = /(?<=\S)( +)([)\]])/g;
  while ((m = inClose.exec(masked))) {
    out.push({ from: m.index, to: m.index + m[1].length, message: `Sobra el espacio antes de «${m[2]}»`, fix: '' });
  }
  // Doubled punctuation: ",,", ";;", ".." (but "..." is an ellipsis).
  const dbl = /(?<![.,;:])([,;:])\1+|(?<!\.)\.\.(?!\.)/g;
  while ((m = dbl.exec(masked))) {
    if (/[/\\]/.test(masked[m.index + m[0].length] || '') || /[/\\]/.test(masked[m.index - 1] || '')) continue; // ../carpeta
    out.push({ from: m.index, to: m.index + m[0].length, message: 'Signo de puntuación repetido', fix: m[0][0] });
  }
  // No space after a full stop, colon, ! or ? before a capital ("fin.Inicio").
  const glued = /(?<=\p{Ll})([.:!?])(?=\p{Lu}\p{Ll})/gu;
  while ((m = glued.exec(masked))) {
    out.push({ from: m.index, to: m.index + 1, message: `Falta un espacio después de «${m[1]}»`, fix: `${m[1]} ` });
  }
  // A number glued to its unit: "25kN", "3m" → "25 kN" (SI: always a space).
  const unit = /(?<![\p{L}\p{N}.,])(\d+(?:[.,]\d+)?)(km|hm|dam|dm|cm|mm|µm|nm|kg|mg|kN|MN|GN|MPa|GPa|kPa|Pa|kW|MW|GW|kWh|Hz|kHz|MHz|kV|mA|ml|cl|dl|hl|m|g|N|W|V|A|s|h|l|L|t)(?![\p{L}\p{N}])/gu;
  while ((m = unit.exec(masked))) {
    out.push({ from: m.index, to: m.index + m[0].length, message: `Entre el número y la unidad va un espacio: «${m[1]} ${m[2]}»`, fix: `${m[1]} ${m[2]}` });
  }
  if (lang === 'es') {
    // "etc..." — the abbreviation already says it.
    const etc = /(?<![\p{L}])etc\.{2,}/giu;
    while ((m = etc.exec(masked))) {
      out.push({ from: m.index, to: m.index + m[0].length, message: 'Tras «etc.» no van puntos suspensivos', fix: 'etc.', rule: 'Tras «etc.» no van puntos suspensivos' });
    }
    // "a el" → "al", "de el" → "del" ("de él" with an accent is correct).
    const contr = /(?<![\p{L}])(a|de)(\s+)(el)(?![\p{L}])/gu;
    while ((m = contr.exec(masked))) {
      const fix = m[1] === 'a' ? 'al' : 'del';
      out.push({ from: m.index, to: m.index + m[0].length, message: `Se escribe «${fix}»`, fix, rule: 'Se escribe «al» / «del»' });
    }
    // A question or exclamation that closes without opening (¿…? ¡…!).
    for (const [open, close] of [['¿', '?'], ['¡', '!']]) {
      let start = 0;
      for (let i = 0; i < masked.length; i++) {
        const ch = masked[i];
        if ('.;:'.includes(ch) || (ch === close && i > start)) {
          if (ch === close) {
            // «okgreen!80!black», «n!»: glued to letters or digits, not a sentence
            if (close === '!' && /[\p{L}\p{N}]/u.test(masked[i + 1] || '')) { start = i + 1; continue; }
            const sentence = masked.slice(start, i);
            if (!sentence.includes(open) && /\p{L}/u.test(sentence)) {
              out.push({ from: i, to: i + 1, message: `Falta el signo de apertura «${open}»` });
            }
          }
          start = i + 1;
        }
      }
    }
  }
  if (lang === 'en') {
    const art = /(?<![\p{L}\p{N}])(a|an|A|An)(\s+)([\p{L}][\p{L}'-]*)/gu;
    while ((m = art.exec(masked))) {
      const [, det, sp, word] = m;
      // an abbreviation (an MRI, a USB) is read letter by letter: not judged
      if (/^\p{Lu}{2,}/u.test(word)) continue;
      const vowel = /^[aeiouAEIOU]/.test(word);
      const wantAn = (vowel && !A_BEFORE.test(word)) || AN_BEFORE.test(word);
      const isAn = det.length === 2;
      if (wantAn === isAn) continue;
      const fix = (det[0] === 'A' ? 'A' : 'a') + (wantAn ? 'n' : '');
      out.push({ from: m.index, to: m.index + det.length, message: `«${fix}» before «${word}»`, fix, rule: 'Artículo «a/an»' });
      art.lastIndex = m.index + det.length + sp.length;
    }
  }
  // Wording rules — green. From the user's dictionary file, or the built-in ones.
  for (const r of rules || builtInRules(lang)) {
    r.re.lastIndex = 0;
    while ((m = r.re.exec(masked))) {
      if (!m[0]) { r.re.lastIndex++; continue; }
      out.push({ from: m.index, to: m.index + m[0].length, message: r.message, fix: r.fix, kind: 'style', rule: r.rule });
    }
  }
  return out.sort((a, b) => a.from - b.from);
}

/* ---------------- LanguageTool ---------------- */

const LT_LANG = { es: 'es', en: 'en-US' };
// What LaTeX's own spacing and our masking make noisy.
export const LT_DISABLED = ['WHITESPACE_RULE', 'COMMA_PARENTHESIS_WHITESPACE', 'UPPERCASE_SENTENCE_START',
  'MORFOLOGIK_RULE_EN_US', 'MORFOLOGIK_RULE_ES', 'ES_UNPAIRED_BRACKETS', 'EN_UNPAIRED_BRACKETS',
  'DOUBLE_PUNCTUATION', 'PUNCTUATION_PARAGRAPH_END'];

/** LanguageTool's matches → lint diagnostics at document offsets. */
export function ltDiagnostics(matches, base) {
  return (matches || []).filter((m) => m && m.length > 0).map((m) => ({
    from: base + m.offset,
    to: base + m.offset + m.length,
    severity: 'info',
    source: 'LanguageTool',
    message: m.message + (m.rule && m.rule.id ? ` (${m.rule.id})` : ''),
    actions: (m.replacements || []).slice(0, 4).map((r) => ({
      name: r.value === '' ? '(quitar)' : `«${r.value}»`,
      apply: (view, from, to) => view.dispatch({ changes: { from, to, insert: r.value } }),
    })),
  }));
}

export const ltLanguage = (spellLang) => LT_LANG[spellLang] || spellLang || 'es';
