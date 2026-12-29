// Is a word in a Hunspell dictionary (.aff + .dic)?
//
// The dictionary keeps 57 000 Spanish stems and the endings each one takes.
// Writing out every form in advance (what nspell does) froze the window for
// most of a second at start and kept 650 000 words in memory; here the word
// asked about is taken apart instead: «calcularíamos» → calcular + its rule.

/** The rules of an .aff, by the letters they add: { suf, pre: Map(add → [rule]) }. */
function readRules(aff) {
  const rules = { suf: new Map(), pre: new Map(), cross: new Set(), after: new Set(), options: {}, maxSuf: 0, maxPre: 0 };
  for (const raw of aff.split('\n')) {
    const p = raw.trim().split(/\s+/);
    if (p[0] !== 'SFX' && p[0] !== 'PFX') { if (p[1] && p[0][0] !== '#') rules.options[p[0]] = p[1]; continue; }
    const suffix = p[0] === 'SFX';
    if (p.length < 5) { if (p[2] === 'Y') rules.cross.add(p[1]); continue; } // the header of the rule
    const [added, next = ''] = p[3].split('/');
    const add = added === '0' ? '' : added;
    const to = suffix ? rules.suf : rules.pre;
    if (!to.has(add)) to.set(add, []);
    for (const f of next) rules.after.add(f);
    to.get(add).push({
      flag: p[1], suffix, next, remove: p[2] === '0' ? '' : p[2],
      when: p[4] === '.' ? null : new RegExp(suffix ? `${p[4]}$` : `^${p[4]}`),
    });
    if (suffix) rules.maxSuf = Math.max(rules.maxSuf, add.length); else rules.maxPre = Math.max(rules.maxPre, add.length);
  }
  return rules;
}

/** The stems of a .dic: Map(word → its flags, one letter each). */
function readStems(dic) {
  const stems = new Map();
  for (const line of dic.split('\n').slice(1)) {
    const end = line.search(/[\t#]/) === 0 ? 0 : line.length;
    const m = /^((?:[^/\\]|\\.)+)(?:\/(\S*))?/.exec(line.slice(0, end).trimEnd());
    if (!m) continue;
    const word = m[1].replace(/\\\//g, '/').trim();
    stems.set(word, (stems.get(word) || '') + (m[2] || ''));
  }
  return stems;
}

export function hunspell(aff, dic) {
  const { suf, pre, cross, after, options, maxSuf, maxPre } = readRules(aff);
  const stems = readStems(dic);
  const partial = options.ONLYINCOMPOUND;

  /** Every rule that may have written the end (or the beginning) of `word`:
   *  use(word before the rule, rule). Stops at the first `true`. `wants`: only
   *  the rules that allow that one after them. */
  const undoSide = (word, suffix, use, wants) => {
    const table = suffix ? suf : pre;
    for (let n = Math.min(suffix ? maxSuf : maxPre, word.length); n >= 0; n--) {
      const list = table.get(suffix ? word.slice(word.length - n) : word.slice(0, n));
      if (!list) continue;
      const rest = suffix ? word.slice(0, word.length - n) : word.slice(n);
      for (const r of list) {
        if (wants && !r.next.includes(wants)) continue;
        const base = suffix ? rest + r.remove : r.remove + rest;
        if ((!r.when || r.when.test(base)) && use(base, r)) return true;
      }
    }
    return false;
  };
  /** The same, through the rules a rule allows after it (-ción, then -es). */
  const undo = (word, suffix, use, wants = '', depth = 0) => undoSide(word, suffix, (base, r) => use(base, r)
    || (depth < 3 && after.has(r.flag) && (undo(base, true, use, r.flag, depth + 1) || undo(base, false, use, r.flag, depth + 1))), wants);

  const has = (word, flag) => { const f = stems.get(word); return f !== undefined && f.includes(flag); };
  const derived = (word) => {
    // a prefix AND a suffix of the same stem
    const both = (base, r) => has(base, r.flag) || (cross.has(r.flag)
      && undo(base, !r.suffix, (root, q) => q.suffix !== r.suffix && cross.has(q.flag) && has(root, r.flag) && has(root, q.flag)));
    return undo(word, true, both) || undo(word, false, both);
  };
  const known = (word) => {
    const flags = stems.get(word);
    return flags !== undefined ? !(partial && flags.includes(partial)) : derived(word);
  };
  return {
    add(word) { if (!stems.has(word)) stems.set(word, ''); },
    /** As written, or written in capitals or at the start of a sentence. */
    correct(text) {
      const word = text.replace(/’/g, "'");
      if (known(word)) return true;
      const lower = word.toLowerCase();
      if (word === lower) return false;
      return known(lower) || (word === word.toUpperCase() && known(word[0] + lower.slice(1)));
    },
  };
}
